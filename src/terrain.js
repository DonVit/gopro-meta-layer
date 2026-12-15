import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const tileSize = 256;
const maxZoom = 16;
const mercatorLimit = 85.0511287798;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function mercator(latitude, longitude) {
  const radians = Math.max(-mercatorLimit, Math.min(mercatorLimit, latitude)) * Math.PI / 180;
  return { x: (longitude + 180) / 360, y: (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 };
}

export function planTerrain(segments, box) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const segment of segments) {
    for (const { latitude, longitude } of segment) {
      const { x, y } = mercator(latitude, longitude);
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x);
      bounds.bottom = Math.max(bounds.bottom, y);
    }
  }
  if (!Number.isFinite(bounds.left)) throw new Error('The terrain map needs at least one usable GPS position.');

  const spanX = bounds.right - bounds.left;
  const spanY = bounds.bottom - bounds.top;
  if (spanX > 1) throw new Error('The clip covers too much longitude for a single terrain map.');
  const availableWidth = box.width - 30;
  const availableHeight = box.height - 30;
  const fitZoom = Math.log2(Math.min(availableWidth / (tileSize * spanX), availableHeight / (tileSize * spanY)));
  const zoom = Math.max(0, Math.min(maxZoom, Math.floor(fitZoom)));
  const columns = 2 ** zoom;
  const worldSize = tileSize * columns;
  const fitScale = Math.max(1, spanX * worldSize / availableWidth, spanY * worldSize / availableHeight);
  const width = Math.ceil(box.width * fitScale);
  const height = Math.min(worldSize, Math.ceil(box.height * fitScale));
  const x = Math.floor((bounds.left + bounds.right) * worldSize / 2 - width / 2);
  const y = Math.max(0, Math.min(worldSize - height,
    Math.floor((bounds.top + bounds.bottom) * worldSize / 2 - height / 2)));
  const left = Math.floor(x / tileSize);
  const top = Math.floor(y / tileSize);
  const right = Math.floor((x + width - 1) / tileSize);
  const bottom = Math.floor((y + height - 1) / tileSize);
  const tiles = [];

  for (let row = top; row <= bottom; row++) {
    for (let column = left; column <= right; column++) {
      const wrappedColumn = ((column % columns) + columns) % columns;
      tiles.push({
        file: `terrain-${zoom}-${wrappedColumn}-${row}.png`,
        url: `https://tile.opentopomap.org/${zoom}/${wrappedColumn}/${row}.png`,
        x: (column - left) * tileSize, y: (row - top) * tileSize,
      });
    }
  }

  return {
    tiles, crop: { x: x - left * tileSize, y: y - top * tileSize, width, height }, box,
    project(sample) {
      const projected = mercator(sample.latitude, sample.longitude);
      return {
        ...sample,
        x: box.x + (projected.x * worldSize - x) * box.width / width,
        y: box.y + (projected.y * worldSize - y) * box.height / height,
      };
    },
  };
}

export async function downloadTerrain(terrain, directory, signal) {
  const tiles = new Map(terrain.tiles.map(tile => [tile.file, tile]));
  // Each clip uses a small fixed map. Fetch each tile once, before starting FFmpeg.
  for (const { file, url } of tiles.values()) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'gopro-meta-layer/0.1.9 (terrain video overlay)', Accept: 'image/png' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }
      const image = Buffer.from(await response.arrayBuffer());
      if (image.length < 24 || !image.subarray(0, 8).equals(pngSignature) ||
          image.readUInt32BE(16) !== tileSize || image.readUInt32BE(20) !== tileSize) {
        throw new Error('expected a 256 × 256 PNG tile');
      }
      await writeFile(path.join(directory, file), image, { signal });
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(`Could not load terrain from OpenTopoMap (${error.cause?.code ?? error.message}). Try again when connected.`, { cause: error });
    }
  }
}
