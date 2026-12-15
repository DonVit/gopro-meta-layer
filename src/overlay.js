import { hasPosition, maxGpsGap } from './telemetry.js';

const palette = {
  background: '211910', muted: 'B6A99D', white: 'FFFFFF',
  route: 'AA9680', accent: 'DFFD63', status: '94D8FF',
  grid: '655545', speed: 'F5D469', elevation: 'A0D5FF',
};

const tick = seconds => Math.ceil(seconds * 100 - 1e-7);
const point = (x, y) => `${Math.round(x * 8)} ${Math.round(y * 8)}`;
const position = (x, y) => `\\pos(${x},${y})`;
const movement = (...coordinates) => `\\move(${coordinates.map(value => value.toFixed(2)).join(',')})`;
const padding = value => String(value).padStart(2, '0');

function timestamp(ticks) {
  return `${Math.floor(ticks / 360000)}:${padding(Math.floor(ticks / 6000) % 60)}:${padding(Math.floor(ticks / 100) % 60)}.${padding(ticks % 100)}`;
}

function dialogue(layer, start, end, content) {
  return `Dialogue: ${layer},${timestamp(start)},${timestamp(end)},Default,,0,0,0,,${content}\n`;
}

function drawing(path, color, alpha = '00', placement = position(0, 0)) {
  return `{\\an7${placement}\\bord0\\shad0\\1c&H${color}&\\alpha&H${alpha}&\\p4}${path}{\\p0}`;
}

function rectangle(x, y, w, h) {
  return `m ${point(x, y)} l ${point(x + w, y)} ${point(x + w, y + h)} ${point(x, y + h)}`;
}

function circle(x, y, radius) {
  const edge = Array.from({ length: 12 }, (_, index) => {
    const angle = index * Math.PI / 6;
    return point(x + radius * Math.cos(angle), y + radius * Math.sin(angle));
  });
  return `m ${edge[0]} l ${edge.slice(1).join(' ')}`;
}

// ASS fills closed shapes. Draw a narrow polygon for each segment of an open route.
function stroke(a, b, radius) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.125) return '';
  const x = radius * dy / distance;
  const y = -radius * dx / distance;
  return `m ${point(a.x + x, a.y + y)} l ${point(b.x + x, b.y + y)} ${point(b.x - x, b.y - y)} ${point(a.x - x, a.y - y)} `;
}

export function routeSegments(samples, start, end) {
  const segments = [];
  let previous;
  let lastLongitude;
  for (const sample of samples) {
    if (sample.time < start || sample.time >= end) continue;
    if (!hasPosition(sample)) {
      previous = undefined;
      continue;
    }
    if (!previous || sample.time - previous.time > maxGpsGap) segments.push([]);
    const longitude = lastLongitude === undefined ? sample.longitude
      : sample.longitude + 360 * Math.round((lastLongitude - sample.longitude) / 360);
    segments.at(-1).push({ ...sample, longitude });
    lastLongitude = longitude;
    previous = sample;
  }
  return segments;
}

function project(segments, box) {
  const bounds = { left: Infinity, right: -Infinity, top: -Infinity, bottom: Infinity };
  for (const segment of segments) {
    for (const { latitude, longitude } of segment) {
      bounds.left = Math.min(bounds.left, longitude);
      bounds.right = Math.max(bounds.right, longitude);
      bounds.top = Math.max(bounds.top, latitude);
      bounds.bottom = Math.min(bounds.bottom, latitude);
    }
  }
  const latitudeCenter = (bounds.top + bounds.bottom) / 2;
  const longitudeCenter = (bounds.left + bounds.right) / 2;
  const longitudeScale = Math.max(0.00001, Math.cos(latitudeCenter * Math.PI / 180));
  const scale = Math.min(
    box.width / Math.max(0.00005, (bounds.right - bounds.left) * longitudeScale),
    box.height / Math.max(0.00005, bounds.top - bounds.bottom),
  );
  return segments.map(segment => segment.map(sample => ({
    ...sample,
    x: box.x + box.width / 2 + (sample.longitude - longitudeCenter) * longitudeScale * scale,
    y: box.y + box.height / 2 + (latitudeCenter - sample.latitude) * scale,
  })));
}

function routePolylines(segments) {
  return segments.map(segment => {
    const vertices = [segment[0]];
    for (let index = 1; index < segment.length - 1; index++) {
      const current = segment[index];
      const last = vertices.at(-1);
      if (Math.hypot(current.x - last.x, current.y - last.y) >= 1.5) vertices.push(current);
    }
    if (segment.length > 1) vertices.push(segment.at(-1));
    return vertices;
  });
}

const lerp = (a, b, amount) => a + (b - a) * amount;

function toPoint(a, b, time) {
  if (!b || time <= a.time) return a;
  const amount = Math.min(1, (time - a.time) / (b.time - a.time));
  return { x: lerp(a.x, b.x, amount), y: lerp(a.y, b.y, amount) };
}

function polylinePath(vertices, radius) {
  let path = `${circle(vertices[0].x, vertices[0].y, radius)} `;
  for (let index = 1; index < vertices.length; index++) {
    path += stroke(vertices[index - 1], vertices[index], radius);
  }
  return path;
}

function* positionSpans(segments, end) {
  const first = segments[0][0];
  const before = Math.min(end, tick(first.time));
  if (before > 0) yield { sample: first, start: 0, stop: before, status: 'FIRST GPS' };
  for (const [segmentIndex, segment] of segments.entries()) {
    for (let index = 0; index < segment.length; index++) {
      const sample = segment[index];
      const next = segment[index + 1];
      const start = Math.max(0, tick(sample.time));
      const stop = Math.min(end, next ? tick(next.time) : tick(sample.time) + 1);
      if (stop > start) yield { sample, next, start, stop };
    }
    const last = segment.at(-1);
    const next = segments[segmentIndex + 1]?.[0];
    const start = Math.max(0, tick(last.time) + 1);
    const stop = next ? Math.min(end, tick(next.time)) : end;
    if (stop > start) yield { sample: last, start, stop, status: 'LAST GPS' };
  }
}

function* markerEvents(segments, end, { statusX, statusY, clipBox }) {
  const radius = 10;
  const clip = clipBox ? `\\clip(${clipBox.x},${clipBox.y},${clipBox.x + clipBox.width},${clipBox.y + clipBox.height})` : '';
  const rings = [radius, 8, 5.5].map(size => circle(radius, radius, size));

  for (const { sample, next, start, stop, status } of positionSpans(segments, end)) {
    const a = toPoint(sample, next, start / 100);
    const b = toPoint(sample, next, stop / 100);
    // Draw in a local box so libass can position the marker's top-left corner.
    const place = movement(a.x - radius, a.y - radius, b.x - radius, b.y - radius) + clip;
    const colors = [palette.background, palette.white, status ? palette.status : palette.accent];
    for (const [index, shape] of rings.entries()) {
      yield dialogue(index + 3, start, stop, drawing(shape, colors[index], '00', place));
    }
    if (status) yield dialogue(5, start, stop, label(status, statusX, statusY, 9, palette.status, true, 9));
  }
}

function* trailEvents(polylines, end) {
  let path = '';
  let segmentIndex = 0;
  let vertexIndex = 0;
  let lastPath = '';
  let start = 0;
  // Reuse completed geometry. Only extend the current segment while travelling.
  for (let now = 0; now <= end; now = Math.min(now + 25, end)) {
    const time = now / 100;
    let tail = '';
    while (segmentIndex < polylines.length) {
      const segment = polylines[segmentIndex];
      const vertex = segment[vertexIndex];
      if (vertex.time > time) {
        if (vertexIndex > 0) {
          const previous = segment[vertexIndex - 1];
          tail = stroke(previous, toPoint(previous, vertex, time), 1.4);
        }
        break;
      }
      path += vertexIndex === 0
        ? `${circle(vertex.x, vertex.y, 1.4)} `
        : stroke(segment[vertexIndex - 1], vertex, 1.4);
      vertexIndex++;
      if (vertexIndex === segment.length) {
        segmentIndex++;
        vertexIndex = 0;
      }
    }
    const current = path + tail;
    if (current !== lastPath || now === end) {
      if (lastPath && now > start) yield dialogue(2, start, now, drawing(lastPath, palette.accent));
      lastPath = current;
      start = now;
    }
    if (now === end) break;
  }
}

function label(value, x, y, size, color, bold = false, alignment = 7) {
  return `{\\an${alignment}${position(x, y)}\\fs${size}\\1c&H${color}&\\b${Number(bold)}}${value}`;
}

function* recordingEvents(segments, panel, end, clock) {
  const { x, y, width } = panel;
  const left = x + 10;
  const right = x + width - 10;
  yield dialogue(1, 0, end, label('DATE & TIME', left, y + 8, 10, palette.muted, true));
  if (clock) {
    yield dialogue(1, 0, end, label(clock.source, right, y + 9, 9, palette.muted, false, 9));
    for (let start = 0; start < end;) {
      const second = Math.floor((clock.offset + start * 10) / 1000);
      const stop = Math.min(end, Math.max(start + 1, Math.ceil(((second + 1) * 1000 - clock.offset) / 10)));
      const [date, time] = new Date(second * 1000).toISOString().split('T');
      yield dialogue(2, start, stop, label(date, left, y + 23, 14, palette.white, true));
      yield dialogue(2, start, stop, label(time.slice(0, 8), left, y + 40, 14, palette.white, true));
      start = stop;
    }
  } else {
    yield dialogue(1, 0, end, label('TIME UNAVAILABLE', left, y + 26, 11, palette.muted));
  }

  yield dialogue(1, 0, end, label('POSITION', left, y + 62, 10, palette.muted, true));
  yield dialogue(1, 0, end, label('LAT', left, y + 78, 10, palette.muted));
  yield dialogue(1, 0, end, label('LON', left, y + 95, 10, palette.muted));
  for (const { sample, start, stop, status } of positionSpans(segments, end)) {
    // Route longitudes are unwrapped for drawing. Normalize them again for display.
    const longitude = ((sample.longitude + 180) % 360 + 360) % 360 - 180;
    const lat = `${Math.abs(sample.latitude).toFixed(5)}° ${sample.latitude < 0 ? 'S' : 'N'}`;
    const lon = `${Math.abs(longitude).toFixed(5)}° ${longitude < 0 ? 'W' : 'E'}`;
    yield dialogue(2, start, stop, label(lat, right, y + 76, 13, palette.white, true, 9));
    yield dialogue(2, start, stop, label(lon, right, y + 93, 13, palette.white, true, 9));
    if (status) yield dialogue(2, start, stop, label(status, right, y + 63, 9, palette.status, true, 9));
  }
}

function metricReadings(segments, key) {
  const readings = [];
  let haveFullElevation = false;
  const isApproximate = sample => key === 'elevation' && sample?.elevationApproximate === true;
  for (const segment of segments) {
    for (let index = 0; index < segment.length; index++) {
      const sample = segment[index];
      if (!Number.isFinite(sample[key])) continue;
      const approximate = isApproximate(sample);
      if (approximate && haveFullElevation) continue;
      if (key === 'elevation' && !approximate) haveFullElevation = true;
      const next = segment[index + 1];
      const canInterpolate = Number.isFinite(next?.[key]) && approximate === isApproximate(next);
      const start = tick(sample.time);
      readings.push({
        sample, next: canInterpolate ? next : undefined,
        start, stop: canInterpolate ? tick(next.time) : start + 1, approximate,
      });
    }
  }
  return readings;
}

function* metricEvents(readings, panel, end, { key, valueY, size, multiplier }) {
  let index = -1;
  let previousValue;
  let previousStatus;
  let valueStart = 0;
  let statusStart = 0;
  for (let now = 0; now <= end; now++) {
    while (readings[index + 1]?.start <= now) index++;
    const reading = readings[index];
    let value = readings.length ? 'WAITING' : 'NO DATA';
    let status = '';
    if (reading) {
      const { sample, next, stop, approximate } = reading;
      const live = now < stop;
      let measured = sample[key];
      if (live && next) {
        const progress = Math.max(0, Math.min(1, (now / 100 - sample.time) / (next.time - sample.time)));
        measured = lerp(measured, next[key], progress);
      }
      value = Math.round(measured * multiplier);
      if (approximate) status = live ? '2D GPS' : 'LAST 2D';
      else if (!live) status = 'LAST GPS';
    }
    if (value !== previousValue || now === end) {
      if (now > valueStart) {
        const numeric = typeof previousValue === 'number';
        yield dialogue(2, valueStart, now, label(previousValue, panel.x + 10, panel.y + valueY + (numeric ? 0 : 9),
          numeric ? size : 13, numeric ? palette.white : palette.muted, true));
      }
      previousValue = value;
      valueStart = now;
    }
    if (status !== previousStatus || now === end) {
      if (previousStatus && now > statusStart) {
        yield dialogue(2, statusStart, now,
          label(previousStatus, panel.x + panel.width - 10, panel.y + valueY + 19, 9, palette.status, true, 9));
      }
      previousStatus = status;
      statusStart = now;
    }
  }
}

function chartPoints(points) {
  // Keep each column's first, last and extreme values so sharp changes survive compression.
  const result = [];
  for (let first = 0; first < points.length;) {
    const column = Math.floor(points[first].x);
    let top = first;
    let bottom = first;
    let next = first + 1;
    while (next < points.length && Math.floor(points[next].x) === column) {
      if (points[next].y < points[top].y) top = next;
      if (points[next].y > points[bottom].y) bottom = next;
      next++;
    }
    for (const index of new Set([first, top, bottom, next - 1].sort((a, b) => a - b))) {
      result.push(points[index]);
    }
    first = next;
  }
  return result;
}

function elapsedLabel(seconds) {
  if (seconds < 1) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  return minutes < 60 ? `${minutes}:${padding(whole % 60)}`
    : `${Math.floor(minutes / 60)}:${padding(minutes % 60)}:${padding(whole % 60)}`;
}

function* chartEvents(readings, panel, timeline, { key, title, unit, multiplier, nameY }) {
  const { start, end, duration } = timeline;
  const plot = { x: panel.x + 12, y: panel.y + nameY + 16, width: panel.width - 51, height: 33 };
  yield dialogue(1, 0, duration, label(`${title} (${unit})`, plot.x, panel.y + nameY, 10, palette.muted, true));
  const grid = [0, 0.5, 1].map(ratio =>
    rectangle(plot.x, plot.y + plot.height * ratio - 0.4, plot.width, 0.8)).join(' ');
  yield dialogue(1, 0, duration, drawing(grid, palette.grid));

  if (readings.length) {
    let low = Infinity;
    let high = -Infinity;
    for (const { sample } of readings) {
      const value = sample[key] * multiplier;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    const verticalPadding = Math.max(0, (4 - (high - low)) / 2);
    const minimum = Math.max(key === 'speed' ? 0 : -Infinity, Math.floor(low - verticalPadding));
    const maximum = Math.ceil(high + verticalPadding);
    const right = panel.x + panel.width - 10;
    yield dialogue(1, 0, duration, label(maximum, right, plot.y - 4, 9, palette.muted, false, 9));
    yield dialogue(1, 0, duration, label(minimum, right, plot.y + plot.height - 4, 9, palette.muted, false, 9));

    let points = [];
    let previousPoint;
    let bridgePath = '';
    const traces = { recorded: [], approximate: [] };
    for (const [index, reading] of readings.entries()) {
      const value = reading.sample[key] * multiplier;
      const chartPoint = {
        x: plot.x + plot.width * ((reading.sample.time - start) / (end - start)),
        y: plot.y + plot.height * ((maximum - value) / (maximum - minimum)),
      };
      if (points.length === 0 && previousPoint) bridgePath += stroke(previousPoint, chartPoint, 1);
      points.push(chartPoint);
      previousPoint = chartPoint;
      // A missing metric, a lost fix, or a change in fix quality ends this trace.
      if (reading.next === undefined || reading.next !== readings[index + 1]?.sample) {
        const quality = reading.approximate ? 'approximate' : 'recorded';
        traces[quality].push(polylinePath(chartPoints(points), 1));
        points = [];
      }
    }
    if (bridgePath) {
      yield dialogue(2, 0, duration, drawing(bridgePath, palette[key], '72'));
    }
    if (traces.recorded.length) {
      yield dialogue(2, 0, duration, drawing(traces.recorded.join(' '), palette[key]));
    }
    if (traces.approximate.length) {
      yield dialogue(2, 0, duration, drawing(traces.approximate.join(' '), palette[key], '60'));
    }
  } else {
    yield dialogue(1, 0, duration, label('NO DATA', plot.x + 5, plot.y + 10, 10, palette.muted));
  }

  const firstTick = Math.max(0, tick(start));
  const x = plot.x + plot.width * Math.min(1, Math.max(0, (firstTick / 100 - start) / (end - start)));
  const cursor = movement(x, plot.y - 2, plot.x + plot.width, plot.y - 2);
  yield dialogue(3, firstTick, duration, drawing(rectangle(-0.75, 0, 1.5, plot.height + 4), palette.white, '18', cursor));
}

export function overlayLayout(width, height, showTerrain = false) {
  const screenWidth = Math.max(352, Math.round(720 * width / height));
  const screenHeight = Math.round(screenWidth * height / width);
  const panelGap = 12;
  const recording = { x: 16, y: screenHeight - 130, width: 132, height: 114 };
  const metrics = { ...recording, x: recording.x + recording.width + panelGap };
  const readoutsRight = metrics.x + metrics.width;
  const route = { x: screenWidth - 194, y: screenHeight - 150, width: 178, height: 134 };
  if (route.x < readoutsRight + panelGap) route.y = recording.y - panelGap - route.height;

  const chartWidth = 224;
  const chartsFit = route.x - panelGap - chartWidth >= readoutsRight + panelGap;
  const charts = chartsFit
    ? { ...route, x: route.x - panelGap - chartWidth, width: chartWidth }
    : { ...route, y: route.y - panelGap - route.height };
  const mapX = recording.x;
  const mapMaxWidth = 260;
  const availableLeftWidth = Math.min(charts.x, route.x) - mapX - panelGap;
  const beside = availableLeftWidth >= mapMaxWidth + panelGap + (readoutsRight - recording.x);
  const mapWidth = Math.min(mapMaxWidth, availableLeftWidth);
  const mapHeight = Math.round(mapWidth * 0.63);
  const mapFooter = mapWidth >= 220 ? 25 : 34;
  const map = {
    x: mapX,
    y: beside ? screenHeight - 16 - mapHeight - mapFooter : recording.y - panelGap - mapHeight - mapFooter,
    width: mapWidth, height: mapHeight, footer: mapFooter,
  };
  if (showTerrain && beside) {
    recording.x = map.x + map.width + panelGap;
    metrics.x = recording.x + recording.width + panelGap;
  }
  return { screenWidth, screenHeight, metrics, recording, route, charts, map };
}

function* terrainEvents(terrain, segments, duration) {
  const map = terrain.box;
  const footer = map.y + map.height;
  const header = map.y - 19;
  yield dialogue(0, 0, duration, drawing(rectangle(map.x, header, map.width, 19), palette.background, '25'));
  yield dialogue(0, 0, duration, drawing(rectangle(map.x, footer, map.width, map.footer), palette.background, '25'));
  yield dialogue(1, 0, duration, label('TERRAIN MAP', map.x + 8, header + 5, 10, palette.white, true));
  const credits = map.footer === 25
    ? ['© OpenStreetMap contributors · DEM: SRTM, Sonny', '© OpenTopoMap · CC BY-SA 3.0']
    : ['© OpenStreetMap contributors', 'DEM: SRTM, Sonny', '© OpenTopoMap · CC BY-SA 3.0'];
  for (const [index, credit] of credits.entries()) {
    yield dialogue(1, 0, duration, label(credit, map.x + 6, footer + 4 + index * 9, 8, palette.white));
  }
  yield* markerEvents(segments.map(segment => segment.map(terrain.project)), duration,
    { statusX: map.x + map.width - 8, statusY: header + 6, clipBox: map });
}

export function* overlayEvents({ width, height, start, end, samples, imperial, terrain, clock,
  segments = routeSegments(samples, start, end) }) {
  const { screenWidth, screenHeight, metrics, recording, route, charts } = overlayLayout(width, height, Boolean(terrain));
  const duration = tick(end) + 1;
  const box = { x: route.x + 12, y: route.y + 30, width: route.width - 24, height: route.height - 43 };
  const projected = project(segments, box);
  const polylines = routePolylines(projected);
  const configurations = [
    { key: 'speed', title: 'SPEED', unit: imperial ? 'mph' : 'km/h',
      nameY: 8, valueY: 19, size: 34, multiplier: imperial ? 2.236936292 : 3.6 },
    { key: 'elevation', title: 'ELEVATION', unit: imperial ? 'ft' : 'm',
      nameY: 63, valueY: 75, size: 28, multiplier: imperial ? 3.280839895 : 1 },
  ];

  yield `[Script Info]\nScriptType: v4.00+\nPlayResX: ${screenWidth}\nPlayResY: ${screenHeight}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\nStyle: Default,Arial,14,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n`;
  for (const panel of [metrics, recording, route, charts]) {
    yield dialogue(0, 0, duration, drawing(rectangle(panel.x, panel.y, panel.width, panel.height), palette.background, '25'));
  }
  yield dialogue(1, 0, duration, label('ROUTE', route.x + 11, route.y + 8, 11, palette.muted, true));
  yield dialogue(1, 0, duration, label('N ↑', route.x + route.width - 28, route.y + 8, 11, palette.muted));
  // The base line bridges GPS gaps. The bright trail is kept to recorded positions.
  yield dialogue(1, 0, duration, drawing(polylinePath(polylines.flat(), 1.2), palette.route));
  yield dialogue(1, 0, duration, label('0:00', charts.x + 12, charts.y + 117, 9, palette.muted));
  yield dialogue(1, 0, duration, label(elapsedLabel(end - start), charts.x + charts.width - 39,
    charts.y + 117, 9, palette.muted, false, 9));
  for (const config of configurations) {
    yield dialogue(1, 0, duration, label(`CURRENT ${config.title}`, metrics.x + 11, metrics.y + config.nameY, 11, palette.muted, true));
    yield dialogue(1, 0, duration,
      label(config.unit, metrics.x + metrics.width - 10, metrics.y + config.valueY + 6, 12, palette.muted, false, 9));
    const readings = metricReadings(segments, config.key);
    yield* chartEvents(readings, charts, { start, end, duration }, config);
    yield* metricEvents(readings, metrics, duration, config);
  }
  yield* trailEvents(polylines, duration);
  yield* recordingEvents(segments, recording, duration, clock);
  yield* markerEvents(projected, duration, { statusX: route.x + route.width - 38, statusY: route.y + 9 });
  if (terrain) yield* terrainEvents(terrain, segments, duration);
}
