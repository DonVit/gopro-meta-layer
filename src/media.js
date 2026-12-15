import { spawn } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { chooseGpsStream, readGpsPacket, recordingClock } from './telemetry.js';

async function mediaTool(name, override) {
  const windows = process.platform === 'win32';
  if (override === undefined && !windows) return { name, executable: name };

  if (override !== undefined) {
    if (!override.trim()) throw new Error(`--${name} requires the path to an executable.`);
    const executable = path.resolve(override);
    if (windows && path.extname(executable).toLowerCase() !== '.exe') {
      throw new Error(`--${name} requires the path to a native .exe file: "${executable}".`);
    }
    let file;
    try {
      file = await stat(executable);
    } catch (error) {
      throw new Error(`Cannot access the --${name} executable at "${executable}" (${error.code ?? error.message}).`, { cause: error });
    }
    if (!file.isFile()) throw new Error(`The --${name} path is not a file: "${executable}".`);
    return { name, executable };
  }

  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!directory) continue;
    const executable = path.resolve(directory, `${name}.exe`);
    const file = await stat(executable).catch(() => undefined);
    if (file?.isFile()) return { name, executable };
  }
  throw new Error(`Could not find ${name}.exe on PATH. Add your FFmpeg bin folder to PATH or pass --${name} with the full .exe path.`);
}

function launchError({ name, executable }, error) {
  const command = executable === name ? name : `${name} at "${executable}"`;
  let hint = '';
  if (error.code === 'ENOENT') {
    hint = ` Verify the installation and PATH, or pass --${name} with the executable path.`;
  } else if (error.code === 'EPERM' || error.code === 'EACCES') {
    const check = process.platform === 'win32'
      ? `& '${executable.replaceAll("'", "''")}' -version`
      : `the same executable with -version`;
    hint = ` Check whether it can run directly using ${check}. Use --${name} to select a different installed executable if needed.`;
  }
  return new Error(`Could not start ${command} (${error.code ?? error.message}).${hint}`, { cause: error });
}

function run(tool, args, { signal, cwd, progress } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(tool.executable, args, { signal, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(launchError(tool, error));
      return;
    }
    const output = [];
    let stderr = '';
    let spawnError;
    if (progress) {
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (line.startsWith('out_time_us=')) progress(Number(line.slice(12)) / 1e6);
      });
    } else {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', data => output.push(data));
    }
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-16_000); });
    child.on('error', error => { spawnError = error; });
    child.on('close', (code, exitSignal) => {
      if (signal?.aborted) return reject(signal.reason);
      if (spawnError) return reject(launchError(tool, spawnError));
      if (code !== 0) {
        return reject(new Error(`${tool.name} failed (${exitSignal ?? `exit ${code}`})${stderr.trim() ? `\n${stderr.trim()}` : '.'}`));
      }
      resolve(output.join(''));
    });
  });
}

const optionalNumber = value => value != null && Number.isFinite(Number(value)) ? Number(value) : undefined;

function displayDimensions(video) {
  const aspect = (video.sample_aspect_ratio ?? '1:1').split(':').map(Number);
  let rasterWidth = video.width;
  let rasterHeight = video.height;
  let width = video.width * ((aspect[0] / aspect[1]) || 1);
  let height = video.height;
  const rotation = video.side_data_list?.find(entry => typeof entry.rotation === 'number')?.rotation ?? 0;
  if (Math.abs(rotation % 180) === 90) {
    [width, height] = [height, width];
    [rasterWidth, rasterHeight] = [rasterHeight, rasterWidth];
  }
  return { width, height, rasterWidth, rasterHeight };
}

export async function inspectMedia(input, signal, ffprobePath) {
  const ffprobe = await mediaTool('ffprobe', ffprobePath);
  const result = await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', '-i', input], { signal });
  const { streams = [], format = {} } = JSON.parse(result);
  const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video || !['h264', 'hevc'].includes(video.codec_name)) {
    throw new Error('Expected a GoPro MP4 with an H.264 or HEVC video stream.');
  }
  if (['smpte2084', 'arib-std-b67'].includes(video.color_transfer)) {
    throw new Error('HDR video is currently unsupported. Use an original GoPro SDR recording.');
  }
  if (!['yuv420p', 'yuvj420p', 'yuv420p10le'].includes(video.pix_fmt)) {
    throw new Error(`Unsupported video pixel format: ${video.pix_fmt ?? 'unknown'}.`);
  }
  const audioTracks = streams.filter(stream => stream.codec_type === 'audio');
  const audio = audioTracks.find(stream => stream.disposition?.default) ?? audioTracks[0];
  const tracks = streams.filter(stream => stream.codec_tag_string === 'gpmd');
  if (tracks.length === 0) throw new Error('No GoPro GPMF telemetry track (gpmd) was found in this MP4.');

  const origin = optionalNumber(format.start_time) ?? 0;
  const start = (optionalNumber(video.start_time) ?? origin) - origin;
  const duration = optionalNumber(video.duration);
  const end = duration > 0 ? start + duration : optionalNumber(format.duration);
  if (!(end > start) || !(video.width > 0 && video.height > 0)) {
    throw new Error('Could not determine the video dimensions and playback duration.');
  }
  const file = await open(input, 'r');
  const candidates = new Map();
  try {
    const { size: fileSize } = await file.stat();
    for (const track of tracks) {
      const result = await run(ffprobe, [
        '-v', 'error', '-select_streams', String(track.index), '-show_packets',
        '-show_entries', 'packet=pts_time,duration_time,pos,size', '-of', 'json', '-i', input,
      ], { signal });
      const { packets = [] } = JSON.parse(result);
      const sources = new Map();
      for (const [index, packet] of packets.entries()) {
        signal.throwIfAborted();
        const time = optionalNumber(packet.pts_time);
        const nextTime = optionalNumber(packets[index + 1]?.pts_time);
        const trackEnd = (optionalNumber(track.start_time) ?? origin) + (optionalNumber(track.duration) ?? end);
        const length = optionalNumber(packet.duration_time) || ((nextTime ?? trackEnd) - time);
        const size = Number(packet.size);
        const position = Number(packet.pos);
        if (time === undefined || !(length > 0) ||
            !Number.isSafeInteger(size) || size < 8 || size > 16 * 1024 * 1024 ||
            !Number.isSafeInteger(position) || position < 0 || position > fileSize - size) continue;
        const sampleBuffer = Buffer.alloc(size);
        let read = 0;
        while (read < size) {
          const { bytesRead } = await file.read(sampleBuffer, read, size - read, position + read);
          if (!bytesRead) break;
          read += bytesRead;
        }
        if (read === size) readGpsPacket(sampleBuffer, time - origin, length, sources);
      }
      for (const [id, source] of sources) candidates.set(`${track.index}:${id}`, source);
    }
  } finally {
    await file.close();
  }

  const gps = chooseGpsStream(candidates, start, end);
  if (!gps) throw new Error('The GoPro telemetry track has no usable GPS position samples during this video.');
  const clock = recordingClock(gps.samples, start, end, [video.tags?.creation_time, format.tags?.creation_time]);
  return { ...displayDimensions(video), video, audio, start, end, gps, clock };
}

function terrainFilter(terrain, video, media) {
  const { tiles, box, crop, screenWidth, screenHeight } = terrain;
  const scaleX = media.rasterWidth / screenWidth;
  const scaleY = media.rasterHeight / screenHeight;
  const width = Math.max(2, Math.round(box.width * scaleX));
  const height = Math.max(2, Math.round(box.height * scaleY));
  const x = Math.round(box.x * scaleX);
  const y = Math.round(box.y * scaleY);
  const layers = tiles.map((_, index) => `[${index + 1}:v]format=rgb24[t${index}]`);
  if (tiles.length > 1) {
    const inputs = tiles.map((_, index) => `[t${index}]`).join('');
    const positions = tiles.map(tile => `${tile.x}_${tile.y}`).join('|');
    layers.push(`${inputs}xstack=inputs=${tiles.length}:layout=${positions}[mosaic]`);
  }
  const source = tiles.length > 1 ? '[mosaic]' : '[t0]';
  layers.push(`${source}crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1,` +
    `scale=${width}:${height}:flags=lanczos,format=rgba,colorchannelmixer=aa=0.76[terrain]`);
  layers.push(`[0:${video.index}][terrain]overlay=x=${x}:y=${y}:format=auto,ass=overlay.ass[view]`);
  return layers.join(';');
}

function musicFilter(music, inputIndex, media) {
  const { audio } = media;
  const start = Math.max(0, media.start);
  const duration = media.end - start;
  const fadeIn = Math.min(0.5, duration / 4);
  const fadeOut = Math.min(1.25, duration / 3);
  const bed = [
    `aloop=loop=-1:size=${music.frames}`,
    `atrim=duration=${duration.toFixed(6)}`,
    'asetpts=N/SR/TB',
    `afade=t=in:d=${fadeIn.toFixed(6)}`,
    `afade=t=out:st=${(duration - fadeOut).toFixed(6)}:d=${fadeOut.toFixed(6)}`,
    `volume=${audio ? 0.19 : 0.58}`,
  ];
  const delay = Math.round(start * music.sampleRate);
  if (delay) bed.push(`adelay=${delay}S:all=1`);
  const filter = `[${inputIndex}:a]${bed.join(',')}[${audio ? 'background' : 'sound'}]`;
  if (!audio) return filter;
  return `${filter};[0:${audio.index}]aresample=${music.sampleRate}:async=1:first_pts=0,` +
    'aformat=channel_layouts=stereo[original];[original][background]' +
    'amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.97:level=0:latency=1[sound]';
}

export async function renderMedia({ input, output, cwd, media, signal, progress, ffmpegPath, terrain, music }) {
  const ffmpeg = await mediaTool('ffmpeg', ffmpegPath);
  const { video, audio } = media;
  const tenBit = video.pix_fmt === 'yuv420p10le';
  const colorArgs = [];
  for (const [field, flag] of Object.entries({
    color_range: '-color_range', color_space: '-colorspace', color_transfer: '-color_trc', color_primaries: '-color_primaries',
  })) {
    if (video[field] && !['unknown', 'reserved', 'unspecified'].includes(video[field])) {
      colorArgs.push(flag, video[field]);
    }
  }
  let audioArgs = [];
  if (music) audioArgs = ['-map', '[sound]', '-c:a', 'aac', '-b:a', '192k'];
  else if (audio) audioArgs = ['-map', `0:${audio.index}`, '-c:a', audio.codec_name === 'aac' ? 'copy' : 'aac'];
  const videoArgs = tenBit
    ? ['-c:v', 'libx265', '-tag:v', 'hvc1', '-crf', '21']
    : ['-c:v', 'libx264', '-crf', '18'];
  const terrainInputs = terrain ? terrain.tiles.flatMap(tile => ['-i', tile.file]) : [];
  const musicInput = music ? ['-i', music.file] : [];
  const filters = [];
  if (terrain) filters.push(terrainFilter(terrain, video, media));
  if (music) filters.push(musicFilter(music, 1 + (terrain?.tiles.length ?? 0), media));
  const filterArgs = filters.length ? ['-filter_complex_threads', '1', '-filter_complex', filters.join(';')] : [];
  const overlayArgs = terrain
    ? ['-map', '[view]']
    : ['-map', `0:${video.index}`, '-vf', 'ass=overlay.ass'];
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-xerror', '-abort_on', 'empty_output_stream',
    '-nostats', '-progress', 'pipe:1',
    '-copyts', '-start_at_zero', '-i', input, ...terrainInputs, ...musicInput, ...filterArgs, ...overlayArgs, ...audioArgs,
    ...videoArgs, '-preset', 'fast', '-pix_fmt', video.pix_fmt, ...colorArgs,
    '-fps_mode:v', 'passthrough', '-enc_time_base:v', video.time_base ?? 'demux',
    '-movflags', '+faststart', output,
  ], { cwd, signal, progress });
}
