import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseGpsStream, readGpsPacket, recordingClock } from '../src/telemetry.js';
import { overlayEvents, overlayLayout, routeSegments } from '../src/overlay.js';

function record(key, type, size, payload) {
  const buffer = Buffer.alloc(8 + Math.ceil(payload.length / 4) * 4);
  buffer.write(key);
  buffer.write(type, 4);
  buffer[5] = size;
  buffer.writeUInt16BE(payload.length / size, 6);
  payload.copy(buffer, 8);
  return buffer;
}

function int32(values) {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeInt32BE(value, index * 4));
  return buffer;
}

function gpsDevice(fields) {
  return record('DEVC', '\0', 1, record('STRM', '\0', 1, Buffer.concat(fields)));
}

test('GPS5 scales each signed field and spaces samples within the MP4 packet', () => {
  const packet = gpsDevice([
    record('GPSF', 'L', 4, int32([3])),
    record('GPSU', 'U', 16, Buffer.from('170417173103.000')),
    record('SCAL', 'l', 4, int32([10_000_000, 10_000_000, 1000, 1000, 1000])),
    record('GPS5', 'l', 20, int32([470_000_000, -280_000_000, -10_000, 12_500, 12_500,
      470_000_001, -280_000_000, 100_000, 0, 0])),
  ]);
  const candidates = new Map();
  readGpsPacket(packet, 1.1, 0.4, candidates);
  const { samples } = chooseGpsStream(candidates, 0, 5);
  assert.deepEqual(samples[0], {
    time: 1.1, latitude: 47, longitude: -28, recordedAt: Date.UTC(2017, 3, 17, 17, 31, 3), elevation: -10, speed: 12.5,
  });
  assert.ok(Math.abs(samples[1].time - 1.3) < 1e-9);
  assert.equal(samples[1].speed, 0);
  assert.equal(samples[1].elevation, 100);
  assert.equal(samples[1].recordedAt, undefined);
});

test('GPS9 reads the mixed binary layout and handles each sample’s fix', () => {
  const sample = fix => Buffer.concat([
    int32([470_000_000, 280_000_000, 100_000, 12_500, 12_500, 7777, 3600_000]),
    Buffer.from([0, 90, 0, fix]),
  ]);
  const packet = gpsDevice([
    record('TYPE', 'c', 6, Buffer.from('l[7]SS')),
    record('SCAL', 'l', 4, int32([10_000_000, 10_000_000, 1000, 1000, 1000, 1, 1000, 100, 1])),
    record('GPS9', '?', 32, Buffer.concat([sample(0), sample(2), sample(3)])),
  ]);
  const candidates = new Map();
  readGpsPacket(packet, 0, 3, candidates);
  const { kind, samples } = chooseGpsStream(candidates, 0, 3);
  assert.equal(kind, 'GPS9');
  assert.deepEqual(samples[0], { time: 0 });
  assert.deepEqual(samples[1], {
    time: 1, latitude: 47, longitude: 28, recordedAt: Date.UTC(2000, 0, 1 + 7777, 1),
    elevation: 100, elevationApproximate: true, speed: 12.5,
  });
  assert.equal(samples[2].elevation, 100);
});

test('truncated telemetry and a GPS5 packet without a fix cannot produce a route', () => {
  const packet = gpsDevice([
    record('GPSF', 'L', 4, int32([0])),
    record('SCAL', 'l', 4, int32([1])),
    record('GPS5', 'l', 20, int32([47, 28, 100, 12, 12])),
  ]);
  const candidates = new Map();
  readGpsPacket(packet.subarray(0, -1), 0, 1, candidates);
  assert.equal(candidates.size, 0);
  readGpsPacket(packet, 0, 1, candidates);
  assert.equal(chooseGpsStream(candidates, 0, 1), undefined);
});

test('route segments split at invalid fixes and gaps and fit across the antimeridian', () => {
  const fix = (time, longitude) => ({ time, latitude: 46, longitude });
  const segments = routeSegments([fix(0, 179.9), fix(1, -179.9), { time: 1.25 },
    fix(1.5, -179.8), fix(5, -179.7)], 0, 7);
  assert.deepEqual(segments.map(segment => segment.map(point => point.longitude)), [[179.9, 180.1], [180.2], [180.3]]);
});

test('route marker and readouts hold their latest GPS values through a gap', () => {
  const fix = (time, longitude) => ({ time, latitude: 46, longitude, speed: 12.5, elevation: 100 });
  const samples = [fix(1, 28), fix(2, 28.1), { time: 2.1 }, fix(4, 28.2), fix(5, 28.3)];
  for (const [imperial, speed, elevation] of [[false, 45, 100], [true, 28, 328]]) {
    const events = [...overlayEvents({ width: 1920, height: 1080, start: 0, end: 6, samples, imperial })];
    assert.ok(events.some(line => line.endsWith(`}${speed}\n`)));
    assert.ok(events.some(line => line.endsWith(`}${elevation}\n`)));
    assert.ok(events.some(line => line.endsWith('}WAITING\n')));
    const held = events.filter(line => line.endsWith('}LAST GPS\n'));
    assert.equal(held.filter(line => line.startsWith('Dialogue: 2,0:00:02.01,0:00:04.00,')).length, 3);
    const marker = events.filter(line => line.startsWith('Dialogue: 4,'));
    assert.deepEqual(marker.map(line => line.split(',').slice(1, 3)), [
      ['0:00:00.00', '0:00:01.00'], ['0:00:01.00', '0:00:02.00'], ['0:00:02.00', '0:00:02.01'],
      ['0:00:02.01', '0:00:04.00'], ['0:00:04.00', '0:00:05.00'], ['0:00:05.00', '0:00:05.01'],
      ['0:00:05.01', '0:00:06.01'],
    ]);
    const coordinates = line => line.match(/\\move\(([^)]*)\)/)[1].split(',');
    const initial = coordinates(marker[1]).slice(0, 2);
    const lastBeforeGap = coordinates(marker[2]).slice(2);
    assert.deepEqual(coordinates(marker[0]), [...initial, ...initial]);
    assert.deepEqual(coordinates(marker[3]), [...lastBeforeGap, ...lastBeforeGap]);
    assert.ok(events.some(line => line.startsWith('Dialogue: 5,0:00:00.00,0:00:01.00,') && line.endsWith('}FIRST GPS\n')));
    assert.ok(held.some(line => line.startsWith('Dialogue: 5,0:00:02.01,0:00:04.00,')));
  }
});

test('the base route joins fixes across a gap with a solid segment', () => {
  const samples = [
    { time: 0, latitude: 46, longitude: 28, speed: 0, elevation: null },
    { time: 1 },
    { time: 4, latitude: 46, longitude: 28.1, speed: 0, elevation: null },
  ];
  const events = [...overlayEvents({ width: 1280, height: 720, start: 0, end: 5, samples })];
  const baseRoute = events.find(line => line.startsWith('Dialogue: 1,') && line.includes('\\p4'));
  const shapes = baseRoute.split('{\\p0}')[0].match(/m [-\d ]+ l [-\d ]+/g);
  assert.equal(shapes.length, 2);
  assert.match(shapes[1].trim(), /^m (\d+) (\d+) l (\d+) \2 \3 (\d+) \1 \4$/);
  assert.ok(events.some(line => line.endsWith('}0\n')));
  assert.ok(events.some(line => line.endsWith('}NO DATA\n')));
});

test('2D elevation is labeled and a later 3D reading takes priority', () => {
  const fix = (time, elevation, approximate = false) => ({
    time, latitude: 46, longitude: 28, speed: 7, elevation, elevationApproximate: approximate,
  });
  const samples = [fix(0, 100, true), fix(1, 100, true), { time: 1.5 }, fix(4, 125), fix(5, 175, true), fix(6, 135)];
  const events = [...overlayEvents({ width: 1280, height: 720, start: 0, end: 7, samples })];
  assert.ok(events.some(line => line.endsWith('}2D GPS\n')));
  assert.ok(events.some(line => line.startsWith('Dialogue: 2,0:00:01.01,0:00:04.00,') && line.endsWith('}LAST 2D\n')));
  assert.ok(events.some(line => line.startsWith('Dialogue: 2,0:00:04.00,0:00:06.00,') && line.endsWith('}125\n')));
  assert.ok(events.every(line => !line.endsWith('}175\n')));
});

test('time charts bridge gaps and follow the video timeline in the selected units', () => {
  const fix = (time, speed, elevation) => ({ time, latitude: 46, longitude: 28 + time / 100, speed, elevation });
  const samples = [fix(1, 0, 100), fix(2, 10, 120), { time: 2.1 }, fix(4, 12, 122), fix(5, 6, 112)];
  const events = [...overlayEvents({ width: 1920, height: 1080, start: 1, end: 6, samples, imperial: true })];
  for (const text of ['CURRENT SPEED', 'CURRENT ELEVATION', 'SPEED (mph)', 'ELEVATION (ft)', '0:00', '0:05']) {
    assert.ok(events.some(line => line.endsWith(`}${text}\n`)));
  }
  const cursors = events.filter(line => line.startsWith('Dialogue: 3,0:00:01.00,0:00:06.01,') && line.includes('\\move'));
  assert.equal(cursors.length, 2);
  for (const cursor of cursors) {
    const [, startX, startY, endX, endY] = cursor.match(/\\move\(([\d.]+),([\d.]+),([\d.]+),([\d.]+)\)/);
    assert.ok(Number(endX) > Number(startX));
    assert.equal(startY, endY);
  }
  for (const color of ['F5D469', 'A0D5FF']) {
    const trace = events.find(line => line.includes(`\\1c&H${color}&\\alpha&H00&\\p4`));
    assert.equal(trace.match(/\bm /g).length, 4, 'each of the two traces has a dot and one segment');
    const bridge = events.find(line => line.includes(`\\1c&H${color}&\\alpha&H72&\\p4`));
    assert.equal(bridge.match(/\bm /g).length, 1, 'one solid line joins the recorded traces');
  }
  const marker = events.find(line => line.startsWith('Dialogue: 4,') && line.includes('\\move'));
  assert.ok(marker.includes('\\1c&HFFFFFF&'));
});

test('the charts move above the route in a portrait video', () => {
  const samples = [{ time: 0, latitude: 46, longitude: 28, speed: 0, elevation: 100 }];
  const events = [...overlayEvents({ width: 1080, height: 1920, start: 0, end: 5, samples })];
  function location(title) {
    const event = events.find(line => line.endsWith(`}${title}\n`));
    return event.match(/\\pos\((\d+),(\d+)\)/).slice(1).map(Number);
  }
  const [routeX, routeY] = location('ROUTE');
  const [chartX, chartY] = location('ELEVATION (m)');
  assert.ok(Math.abs(routeX - chartX) < 5);
  assert.ok(chartY < routeY);
});

test('the recording clock uses GPS first and anchors MP4 creation time to the video start', () => {
  const utc = Date.UTC(2025, 0, 2, 23, 59, 59, 500);
  const samples = [{ time: 1, recordedAt: utc + 1000 }, { time: 2, recordedAt: utc + 2000 },
    { time: 3, recordedAt: utc + 5000 }];
  assert.deepEqual(recordingClock(samples, 1, 4, ['2024-01-01T00:00:00Z']), { offset: utc, source: 'GPS UTC' });
  assert.deepEqual(recordingClock([], 1, 4, [null, '2025-01-03T01:00:00+01:00']),
    { offset: Date.UTC(2025, 0, 3) - 1000, source: 'MP4 UTC' });
  assert.equal(recordingClock([], 1, 4, ['2025-01-03T01:00:00']), undefined);
});

test('the recording widget rolls over at midnight and shows valid coordinates across the antimeridian', () => {
  const samples = [
    { time: 0.5, latitude: -45.12345, longitude: 179.9 },
    { time: 1, latitude: -45.12346, longitude: -179.9 },
  ];
  const options = { width: 1280, height: 720, start: 0, end: 2, samples };
  const clock = { offset: Date.UTC(2025, 0, 2, 23, 59, 59, 500), source: 'GPS UTC' };
  const events = [...overlayEvents({ ...options, clock })];
  assert.ok(events.some(line => line.endsWith('}2025-01-02\n')));
  assert.ok(events.some(line => line.startsWith('Dialogue: 2,0:00:00.50,0:00:01.50,') && line.endsWith('}00:00:00\n')));
  assert.ok(events.some(line => line.endsWith('}2025-01-03\n')));
  assert.ok(events.some(line => line.endsWith('}45.12345° S\n')));
  assert.ok(events.some(line => line.startsWith('Dialogue: 2,0:00:01.01,0:00:02.01,') && line.endsWith('}179.90000° W\n')));
  assert.ok([...overlayEvents(options)].some(line => line.endsWith('}TIME UNAVAILABLE\n')));
});

test('the clock and speed panels sit side by side without covering the route or charts', () => {
  for (const [width, height] of [[1920, 1080], [1080, 1080], [1080, 1920]]) {
    for (const showTerrain of [false, true]) {
      const { recording, metrics, route, charts } = overlayLayout(width, height, showTerrain);
      assert.equal(recording.y, metrics.y);
      assert.ok(recording.x + recording.width < metrics.x);
      for (const panel of [route, charts]) {
        assert.ok(panel.x >= metrics.x + metrics.width || panel.y + panel.height <= metrics.y);
      }
    }
  }
});
