import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overlayEvents, overlayLayout, routeSegments } from '../src/overlay.js';
import { planTerrain } from '../src/terrain.js';

const fix = (time, latitude, longitude) => ({ time, latitude, longitude, speed: 2, elevation: 2200 });

test('the terrain crop keeps points in view in north-up Mercator order', () => {
  const segments = [[fix(0, 45.296, 6.575), fix(1, 45.300, 6.585)]];
  const { map } = overlayLayout(1920, 1080);
  const terrain = planTerrain(segments, map);
  const [first, second] = segments[0].map(terrain.project);
  assert.ok(first.x < second.x && first.y > second.y);
  for (const point of [first, second]) {
    assert.ok(point.x >= map.x + 13 && point.x <= map.x + map.width - 13);
    assert.ok(point.y >= map.y + 13 && point.y <= map.y + map.height - 13);
  }
  assert.ok(terrain.tiles.length > 0 && terrain.tiles.length <= 6);
  assert.ok(terrain.tiles.every(tile => tile.url.startsWith('https://tile.opentopomap.org/')));
});

test('the terrain view crosses the antimeridian using adjacent wrapped tiles', () => {
  const samples = [fix(0, 29, 179.99), fix(1, 29, -179.99)];
  const segments = routeSegments(samples, 0, 2);
  const { map } = overlayLayout(1920, 1080);
  const terrain = planTerrain(segments, map);
  const [first, second] = segments[0].map(terrain.project);
  assert.ok(first.x < second.x);
  const coordinates = terrain.tiles.map(({ url }) => new URL(url).pathname.split('/').slice(1).map(Number));
  assert.ok(coordinates.some(([, column]) => column === 0));
  assert.ok(coordinates.some(([zoom, column]) => column === 2 ** zoom - 1));
});

test('terrain comes first on the left and its marker covers the full timeline', () => {
  const samples = [fix(0.5, 45.296, 6.575), fix(1, 45.300, 6.585), { time: 2 }, fix(4, 45.302, 6.587)];
  const options = { width: 1920, height: 1080, start: 0, end: 5, samples };
  const standard = overlayLayout(options.width, options.height);
  const layout = overlayLayout(options.width, options.height, true);
  assert.equal(layout.map.x, standard.recording.x);
  assert.ok(layout.map.x + layout.map.width < layout.recording.x);
  assert.ok(layout.metrics.x + layout.metrics.width < layout.charts.x);
  const portrait = overlayLayout(1080, 1920, true);
  assert.equal(portrait.map.x, portrait.recording.x);
  assert.ok(portrait.map.y + portrait.map.height + portrait.map.footer < portrait.recording.y);

  const terrain = planTerrain(routeSegments(samples, 0, 5), layout.map);
  const normal = [...overlayEvents(options)];
  const withTerrain = [...overlayEvents({ ...options, terrain })];
  assert.ok(normal.every(line => !line.includes('TERRAIN MAP')));
  assert.ok(withTerrain.some(line => line.includes('TERRAIN MAP')));
  assert.ok(withTerrain.some(line => line.includes('© OpenTopoMap · CC BY-SA 3.0')));
  const terrainMarkers = withTerrain.filter(line => line.startsWith('Dialogue: 5,') && line.includes('\\clip'));
  assert.deepEqual(terrainMarkers.map(line => line.split(',').slice(1, 3)), [
    ['0:00:00.00', '0:00:00.50'], ['0:00:00.50', '0:00:01.00'], ['0:00:01.00', '0:00:01.01'],
    ['0:00:01.01', '0:00:04.00'], ['0:00:04.00', '0:00:04.01'], ['0:00:04.01', '0:00:05.01'],
  ]);
  assert.ok(terrainMarkers[0].includes('\\1c&H94D8FF&'));
  assert.ok(terrainMarkers[1].includes('\\1c&HDFFD63&'));
  assert.ok(terrainMarkers[3].includes('\\1c&H94D8FF&'));
});
