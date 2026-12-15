const numericTypes = {
  b: [1, 'readInt8'], B: [1, 'readUInt8'],
  s: [2, 'readInt16BE'], S: [2, 'readUInt16BE'],
  l: [4, 'readInt32BE'], L: [4, 'readUInt32BE'],
  f: [4, 'readFloatBE'], d: [8, 'readDoubleBE'],
};

const gpsEpoch = Date.UTC(2000, 0, 1);
const secondsPerDay = 86_400;

function gps5Timestamp(bytes) {
  const parts = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?$/.exec(
    bytes.toString('ascii').split('\0', 1)[0].trim());
  if (!parts) return undefined;
  const [, year, month, day, hour, minute, second, fraction = ''] = parts;
  const iso = `20${year}-${month}-${day}T${hour}:${minute}:${second}.${fraction.padEnd(3, '0')}Z`;
  const time = Date.parse(iso);
  if (Number.isFinite(time) && new Date(time).toISOString() === iso) return time;
  return undefined;
}

function gps9Timestamp(days, seconds) {
  if (!Number.isInteger(days) || days <= 0 || !(seconds >= 0 && seconds < secondsPerDay)) return undefined;
  const time = gpsEpoch + (days * secondsPerDay + seconds) * 1000;
  return Number.isFinite(new Date(time).getTime()) ? time : undefined;
}

function* records(buffer) {
  for (let offset = 0; offset + 8 <= buffer.length;) {
    const key = buffer.toString('ascii', offset, offset + 4);
    if (key === '\0\0\0\0') return;
    const type = String.fromCharCode(buffer[offset + 4]);
    const size = buffer[offset + 5];
    const count = buffer.readUInt16BE(offset + 6);
    const start = offset + 8;
    const end = start + size * count;
    if (end > buffer.length) return;
    yield { key, type, size, count, bytes: buffer.subarray(start, end) };
    offset = start + Math.ceil((end - start) / 4) * 4;
  }
}

function fields(record, typeDefinition = '') {
  if (!record.size) return [];
  // GPMF complex layouts can repeat a type, for example l[5]Lss.
  const types = record.type === '?'
    ? Array.from(typeDefinition.matchAll(/([a-zA-Z])(?:\[(\d+)\])?/g), ([, type, count]) =>
      type.repeat(Math.min(Number(count ?? 1), record.size))).join('')
    : record.type.repeat(Math.floor(record.size / (numericTypes[record.type]?.[0] ?? 1)));
  let offset = 0;
  const columns = [];
  for (const type of types) {
    const format = numericTypes[type];
    if (!format || offset + format[0] > record.size) return [];
    columns.push({ offset, method: format[1] });
    offset += format[0];
  }
  return columns;
}

export function readGpsPacket(buffer, startTime, duration, streams) {
  let deviceNumber = 0;
  for (const device of records(buffer)) {
    if (device.key !== 'DEVC' || device.type !== '\0') continue;
    const contents = Array.from(records(device.bytes));
    const deviceId = contents.find(record => record.key === 'DVID');
    const id = deviceId?.bytes.toString('hex') || String(deviceNumber);
    deviceNumber++;
    const streamCounts = { GPS5: 0, GPS9: 0 };

    for (const stream of contents) {
      if (stream.key !== 'STRM' || stream.type !== '\0') continue;
      let scales = [];
      let typeDefinition = '';
      let fix;
      let utc;
      for (const record of records(stream.bytes)) {
        if (record.key === 'SCAL' || record.key === 'GPSF') {
          const values = [];
          const columns = fields(record);
          for (let row = 0; row < record.count; row++) {
            for (const { offset, method } of columns) {
              values.push(record.bytes[method](row * record.size + offset));
            }
          }
          if (record.key === 'SCAL') scales = values;
          else fix = values[0];
        } else if (record.key === 'TYPE') {
          typeDefinition = record.bytes.toString('ascii').replace(/\0.*$/s, '');
        } else if (record.key === 'GPSU') {
          utc = gps5Timestamp(record.bytes);
        } else if (record.key === 'GPS5' || record.key === 'GPS9') {
          const kind = record.key;
          const columns = fields(record, typeDefinition);
          if (columns.length < (kind === 'GPS9' ? 9 : 5) || !scales.length) continue;
          const streamId = `${id}:${kind}:${streamCounts[kind]++}`;
          if (!streams.has(streamId)) streams.set(streamId, { kind, samples: [] });
          const { samples } = streams.get(streamId);
          const value = (row, index) => {
            const { offset, method } = columns[index];
            return record.bytes[method](row * record.size + offset) /
              (scales.length === 1 ? scales[0] : scales[index] ?? 1);
          };
          for (let row = 0; row < record.count; row++) {
            const time = startTime + duration * row / record.count;
            const latitude = value(row, 0);
            const longitude = value(row, 1);
            const sampleFix = kind === 'GPS9' ? value(row, 8) : fix;
            if ((sampleFix !== undefined && sampleFix !== 2 && sampleFix !== 3) ||
                !(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) {
              samples.push({ time });
              continue;
            }
            const elevation = value(row, 2);
            const speed = value(row, 3);
            const recordedAt = kind === 'GPS9' ? gps9Timestamp(value(row, 5), value(row, 6)) : row === 0 ? utc : undefined;
            samples.push({
              time, latitude, longitude,
              ...(recordedAt === undefined ? {} : { recordedAt }),
              elevation: Number.isFinite(elevation) ? elevation : null,
              ...(sampleFix === 2 && Number.isFinite(elevation) ? { elevationApproximate: true } : {}),
              speed: Number.isFinite(speed) && speed >= 0 ? speed : null,
            });
          }
        }
      }
    }
  }
}

export const hasPosition = sample => sample.latitude !== undefined;
export const maxGpsGap = 2;

export function recordingClock(samples, start, end, creationTimes = []) {
  const offsets = samples.filter(sample => sample.time >= start && sample.time < end && Number.isFinite(sample.recordedAt))
    .map(sample => sample.recordedAt - sample.time * 1000).sort((a, b) => a - b);
  if (offsets.length) {
    // Estimate the wall-clock origin from the median to suppress jitter between GPS and video packets.
    const midpoint = Math.floor(offsets.length / 2);
    const offset = (offsets[midpoint] + offsets[Math.floor((offsets.length - 1) / 2)]) / 2;
    return { offset, source: 'GPS UTC' };
  }
  for (const value of creationTimes) {
    if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) continue;
    const time = Date.parse(value);
    if (Number.isFinite(time)) return { offset: time - start * 1000, source: 'MP4 UTC' };
  }
  return undefined;
}

export function chooseGpsStream(streams, videoStart, videoEnd) {
  let best;
  let bestCoverage = 0;
  for (const { kind, samples } of streams.values()) {
    const secondsWithFix = new Set();
    // Score each source on its coverage instead of favoring a higher sample rate.
    for (const sample of samples) {
      if (hasPosition(sample) && sample.time >= videoStart && sample.time < videoEnd) {
        secondsWithFix.add(Math.floor(sample.time));
      }
    }
    const coverage = secondsWithFix.size;
    if (coverage && (coverage > bestCoverage || (coverage === bestCoverage && kind === 'GPS9'))) {
      best = { kind, samples };
      bestCoverage = coverage;
    }
  }
  if (!best) return undefined;
  best.samples.sort((a, b) => a.time - b.time || Number(hasPosition(b)) - Number(hasPosition(a)));
  best.samples = best.samples.filter((sample, index, list) => !index || sample.time > list[index - 1].time);
  return best;
}
