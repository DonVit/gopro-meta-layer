#!/usr/bin/env node
import { constants, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { inspectMedia, renderMedia } from './media.js';
import { musicStyles, prepareMusic } from './music.js';
import { overlayEvents, overlayLayout, routeSegments } from './overlay.js';
import { downloadTerrain, planTerrain } from './terrain.js';

const help = `Usage: gopro-meta-layer <input.mp4> [options]

Render speed, elevation and route from the MP4's embedded GoPro GPS telemetry.

  -o, --output <path>        Default: <input-stem>-overlay.mp4 beside the input
      --units <units>       metric (km/h and m, default) or imperial (mph and ft)
      --force               Replace a separate output after a successful render
      --terrain-map         Add a translucent topographic map (downloads map tiles)
      --music <style>       Add generated instrumental: ${musicStyles.join(', ')}
      --ffprobe <path>      Use the specified FFprobe executable
      --ffmpeg <path>       Use the specified FFmpeg executable
  -h, --help                Show this message

Requires Node.js 22 or newer, FFmpeg, FFprobe and the FFmpeg ass filter.
`;

function commandLine(args) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      units: { type: 'string', default: 'metric' },
      force: { type: 'boolean' },
      'terrain-map': { type: 'boolean' },
      music: { type: 'string' },
      ffprobe: { type: 'string' },
      ffmpeg: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new Error('Supply one input MP4. Run with --help for usage.');
  if (!['metric', 'imperial'].includes(values.units)) throw new Error('--units must be metric or imperial.');
  const musicStyle = values.music?.trim().toLowerCase();
  if (musicStyle !== undefined && !musicStyles.includes(musicStyle)) {
    throw new Error(`--music must be one of: ${musicStyles.join(', ')}.`);
  }

  const inputPath = path.resolve(positionals[0]);
  const inputName = path.parse(inputPath);
  const output = values.output === undefined ? path.join(inputName.dir, `${inputName.name}-overlay.mp4`)
    : path.resolve(values.output);
  if (inputName.ext.toLowerCase() !== '.mp4' || path.extname(output).toLowerCase() !== '.mp4') {
    throw new Error('Input and output filenames must have an .mp4 extension.');
  }
  return {
    inputPath, output, imperial: values.units === 'imperial', force: values.force,
    ffprobePath: values.ffprobe, ffmpegPath: values.ffmpeg, terrainMap: values['terrain-map'], musicStyle,
  };
}

const normalizeCase = name => process.platform === 'win32' ? name.toLowerCase() : name;

async function checkOutput(input, inputStat, output, force) {
  if (normalizeCase(input) === normalizeCase(output)) throw new Error('The output path points to the input MP4.');
  let entry;
  try {
    entry = await lstat(output, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Output is not a regular file: ${output}`);
  if (entry.ino && inputStat.dev === entry.dev && inputStat.ino === entry.ino) {
    throw new Error('The output path points to the input MP4.');
  }
  if (!force) throw new Error(`Output already exists: ${output}. Use --force to replace it.`);
}

async function publish(rendered, output, force) {
  if (force) {
    await rename(rendered, output);
    return;
  }
  try {
    // Create the output atomically without replacing a file created by another run.
    await link(rendered, output);
  } catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS', 'EXDEV'].includes(error.code)) throw error;
    // SD cards and similar volumes may not support hard links. Exclusive copy still protects existing files.
    await copyFile(rendered, output, constants.COPYFILE_EXCL);
  }
}

async function main(args, signal) {
  const options = commandLine(args);
  if (options.help) {
    process.stdout.write(help);
    return;
  }
  const { inputPath, output, force, imperial, ffprobePath, ffmpegPath, terrainMap, musicStyle } = options;
  let input;
  let inputStat;
  try {
    input = await realpath(inputPath);
    inputStat = await stat(input, { bigint: true });
  } catch (error) {
    throw new Error(`Cannot read input MP4: ${inputPath} (${error.code ?? error.message}).`, { cause: error });
  }
  if (!inputStat.isFile()) throw new Error(`Input is not a regular file: ${inputPath}`);
  await checkOutput(input, inputStat, output, force);
  const media = await inspectMedia(input, signal, ffprobePath);
  console.error(`Using embedded ${media.gps.kind} telemetry.`);

  const workspace = await mkdtemp(path.join(path.dirname(output), '.gopro-meta-layer-'));
  let currentPercent = -1;
  try {
    const rendered = path.join(workspace, 'rendered.mp4');
    let terrain;
    let segments;
    if (terrainMap) {
      const { map, screenWidth, screenHeight } = overlayLayout(media.width, media.height, true);
      segments = routeSegments(media.gps.samples, media.start, media.end);
      terrain = { ...planTerrain(segments, map), screenWidth, screenHeight };
      console.error('Downloading the terrain map from OpenTopoMap.');
      await downloadTerrain(terrain, workspace, signal);
    }
    await pipeline(
      Readable.from(overlayEvents({ ...media, imperial, terrain, segments, samples: media.gps.samples })),
      createWriteStream(path.join(workspace, 'overlay.ass')),
      { signal },
    );
    let music;
    if (musicStyle) {
      console.error(`Generating ${musicStyle} background music.`);
      music = await prepareMusic(musicStyle, workspace, signal);
    }
    await renderMedia({ input, output: rendered, cwd: workspace, media, signal, ffmpegPath, terrain, music, progress: time => {
      if (!Number.isFinite(time)) return;
      const percent = Math.max(0, Math.min(100, Math.floor(time / media.end * 100)));
      if (percent <= currentPercent || (!process.stderr.isTTY && percent < currentPercent + 10)) return;
      currentPercent = percent;
      process.stderr.write(process.stderr.isTTY ? `\rRendering ${percent}%` : `Rendering ${percent}%\n`);
    } });
    signal.throwIfAborted();
    await checkOutput(input, inputStat, output, force);
    signal.throwIfAborted();
    await publish(rendered, output, force);
  } finally {
    if (process.stderr.isTTY && currentPercent >= 0) process.stderr.write('\n');
    await rm(workspace, { recursive: true, force: true, maxRetries: 4 });
  }
  console.log(`Created ${output}`);
}

const controller = new AbortController();
const cancel = () => controller.abort(new Error('Render cancelled.'));
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
try {
  await main(process.argv.slice(2), controller.signal);
} catch (error) {
  console.error(`gopro-meta-layer: ${controller.signal.aborted ? controller.signal.reason.message : error.message}`);
  process.exitCode = controller.signal.aborted ? 130 : 1;
} finally {
  process.removeListener('SIGINT', cancel);
  process.removeListener('SIGTERM', cancel);
}
