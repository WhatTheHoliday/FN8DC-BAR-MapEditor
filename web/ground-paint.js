import { mirrorNormal } from '/mirror.js';
import { blendPaintOwner, paintOwnerCoverage } from '/texture.js';

export const GROUND_TILE = 256;
const KEY_STRIDE = 256;
export const groundKey = (x, z) => z * KEY_STRIDE + x;
export const groundTilePosition = key => [key % KEY_STRIDE, Math.floor(key / KEY_STRIDE)];

export function paintGroundTiles(tiles, map, center, radius, strength, step, sample, previous, dirty, owns, ownership) {
  const x0 = Math.max(0, Math.ceil((center.x - radius) / step - .5));
  const z0 = Math.max(0, Math.ceil((center.z - radius) / step - .5));
  const x1 = Math.min(map.worldX / step - 1, Math.floor((center.x + radius) / step - .5));
  const z1 = Math.min(map.worldZ / step - 1, Math.floor((center.z + radius) / step - .5));
  const weightAt = (x, z) => {
    const weight = center.weight(x, z);
    return owns && weight && !owns(x, z, weight) ? 0 : weight * strength / 16;
  };
  return paintGroundRegion(tiles, { x0, z0, x1, z1 }, step, sample, weightAt, previous, dirty, ownership);
}

function paintGroundRegion(tiles, { x0, z0, x1, z1 }, step, sample, weightAt, previous, dirty, ownership) {
  const tileCells = GROUND_TILE / step;
  const rgba = new Uint8ClampedArray(4);
  let changed = false;
  for (let tz = Math.floor(z0 / tileCells); tz <= Math.floor(z1 / tileCells); tz++) {
    for (let tx = Math.floor(x0 / tileCells); tx <= Math.floor(x1 / tileCells); tx++) {
      const key = groundKey(tx, tz);
      let tile = tiles.get(key);
      let owners = ownership?.tiles.get(key);
      const left = tx * tileCells, top = tz * tileCells;
      for (let z = Math.max(z0, top); z <= Math.min(z1, top + tileCells - 1); z++) {
        const worldZ = (z + .5) * step;
        for (let x = Math.max(x0, left); x <= Math.min(x1, left + tileCells - 1); x++) {
          const worldX = (x + .5) * step;
          const weight = weightAt(worldX, worldZ);
          if (!weight) continue;
          sample(worldX, worldZ, rgba);
          const opacity = Math.round(rgba[3] * Math.min(1, weight));
          if (!opacity) continue;
          changed = true;
          if (!previous.has(key)) {
            previous.set(key, tile ?? null);
            tile = tile?.slice() ?? new Uint8ClampedArray(GROUND_TILE ** 2 * 4);
            tiles.set(key, tile);
          }
          if ((owners || ownership?.id) && !ownership.previous.has(key)) {
            ownership.previous.set(key, owners ?? null);
            owners = owners?.slice() ?? new Uint8ClampedArray(GROUND_TILE ** 2 * 4);
            ownership.tiles.set(key, owners);
          }
          dirty.add(key);
          const px = (x - left) * step, pz = (z - top) * step;
          for (let row = pz; row < pz + step; row++) {
            for (let col = px; col < px + step; col++) {
              const offset = (row * GROUND_TILE + col) * 4;
              if (owners) {
                const prior = owners[offset] | owners[offset + 1] << 8 | owners[offset + 2] << 16;
                const packed = blendPaintOwner(prior, ownership.id, opacity / 255);
                owners[offset] = packed & 255;
                owners[offset + 1] = packed >>> 8 & 255;
                owners[offset + 2] = packed >>> 16;
                owners[offset + 3] = 255;
              }
              const oldWeight = tile[offset + 3] * (1 - opacity / 255);
              const total = opacity + oldWeight;
              for (let c = 0; c < 3; c++) tile[offset + c] = (rgba[c] * opacity + tile[offset + c] * oldWeight) / total;
              tile[offset + 3] = total;
            }
          }
        }
      }
    }
  }
  return changed;
}

export function paintGroundCoverage(ground, map, bounds, coverage, layers, previous, previousOwners) {
  if (!coverage.size || !bounds) return null;
  const { cellsX, cellsZ, heightStep: step } = map;
  const { x0, z0, x1, z1 } = bounds;
  const width = x1 - x0 + 1, height = z1 - z0 + 1;
  const masks = layers.map(layer => layer && new Float32Array(width * height));
  const affectedTiles = new Set();
  for (const [index, weights] of coverage) {
    const x = index % cellsX, z = Math.floor(index / cellsX);
    const offset = (z - z0) * width + x - x0;
    for (let i = 0; i < layers.length; i++) if (masks[i]) masks[i][offset] = weights[i];
    const left = Math.max(0, (x - 1) * step), right = Math.min(map.worldX - 1, (x + 2) * step - 1);
    const top = Math.max(0, (z - 1) * step), bottom = Math.min(map.worldZ - 1, (z + 2) * step - 1);
    for (let tz = Math.floor(top / GROUND_TILE); tz <= Math.floor(bottom / GROUND_TILE); tz++) {
      for (let tx = Math.floor(left / GROUND_TILE); tx <= Math.floor(right / GROUND_TILE); tx++) {
        affectedTiles.add(groundKey(tx, tz));
      }
    }
  }

  const affected = {
    x0: Math.max(0, x0 - 1), z0: Math.max(0, z0 - 1),
    x1: Math.min(cellsX - 1, x1 + 1), z1: Math.min(cellsZ - 1, z1 + 1),
  };
  const pixels = {
    x0: affected.x0 * step, z0: affected.z0 * step,
    x1: (affected.x1 + 1) * step - 1, z1: (affected.z1 + 1) * step - 1,
  };
  const maxX = cellsX - 1, maxZ = cellsZ - 1;
  const at = (mask, col, row) => col >= 0 && col < width && row >= 0 && row < height ? mask[row * width + col] : 0;
  const sampleMask = (mask, x, z) => {
    const u = Math.max(0, Math.min(maxX, x / step - .5));
    const v = Math.max(0, Math.min(maxZ, z / step - .5));
    const left = Math.floor(u) - x0, top = Math.floor(v) - z0;
    const dx = u - Math.floor(u), dz = v - Math.floor(v);
    return (at(mask, left, top) * (1 - dx) + at(mask, left + 1, top) * dx) * (1 - dz) +
      (at(mask, left, top + 1) * (1 - dx) + at(mask, left + 1, top + 1) * dx) * dz;
  };
  const alpha = new Uint8ClampedArray(4);
  for (const [index, layer] of layers.entries()) {
    if (!layer) continue;
    const weightAt = (x, z) => {
      const weight = sampleMask(masks[index], x, z);
      if (!weight || index !== 0 || !layers[1]) return weight;
      const edge = sampleMask(masks[1], x, z);
      if (!edge) return weight;
      layers[1].sample(x, z, alpha);
      return weight / (1 - edge * alpha[3] / 255);
    };
    const ownership = { tiles: ground.owners, id: layer.id, previous: previousOwners };
    // A diagonal can have a large bounding rectangle but touch relatively few tiles.
    for (const key of affectedTiles) {
      const [x, z] = groundTilePosition(key).map(value => value * GROUND_TILE);
      paintGroundRegion(ground.tiles, {
        x0: Math.max(x, pixels.x0), z0: Math.max(z, pixels.z0),
        x1: Math.min(x + GROUND_TILE - 1, pixels.x1), z1: Math.min(z + GROUND_TILE - 1, pixels.z1),
      }, 1, layer.sample, weightAt, previous, ground.dirty, ownership);
    }
  }
  return previous.size ? affected : null;
}

export function repaintGroundTiles(tiles, ownership, detail, map, id, oldSample, newSample) {
  const result = new Map(tiles);
  const oldColor = new Uint8ClampedArray(4), newColor = new Uint8ClampedArray(4);
  const stride = map.cellsX * 4, length = stride * map.cellsZ, step = map.heightStep;
  const legacyDetail = detail?.subarray(length, 2 * length);
  const legacyCoverage = (x, z) => x >= 0 && x < map.cellsX && z >= 0 && z < map.cellsZ &&
    paintOwnerCoverage(legacyDetail, z * stride + x * 4, id);
  for (const [key, tile] of tiles) {
    const [tileX, tileZ] = groundTilePosition(key);
    const owners = ownership.get(key);
    let output;
    for (let z = 0; z < GROUND_TILE; z++) {
      const worldZ = tileZ * GROUND_TILE + z + .5;
      const cellZ = Math.floor(worldZ / step);
      for (let x = 0; x < GROUND_TILE; x++) {
        const offset = (z * GROUND_TILE + x) * 4;
        const alpha = tile[offset + 3];
        if (!alpha) continue;
        const worldX = tileX * GROUND_TILE + x + .5;
        const known = owners?.[offset + 3];
        const cellX = Math.floor(worldX / step);
        const coverage = known ? paintOwnerCoverage(owners, offset, id) : legacyCoverage(cellX, cellZ);
        // A fine brush edge can extend beyond the last legacy terrain sample.
        // Require the old pigment to match there before replacing the pixel.
        const nearLegacyPaint = !known && !coverage && (
          legacyCoverage(cellX - 1, cellZ) || legacyCoverage(cellX + 1, cellZ) ||
          legacyCoverage(cellX, cellZ - 1) || legacyCoverage(cellX, cellZ + 1)
        );
        if (!coverage && !nearLegacyPaint) continue;
        oldSample(worldX, worldZ, oldColor);
        const matches = Math.abs(tile[offset] - oldColor[0]) <= 1 &&
          Math.abs(tile[offset + 1] - oldColor[1]) <= 1 && Math.abs(tile[offset + 2] - oldColor[2]) <= 1;
        if (!coverage && !matches) continue;
        newSample(worldX, worldZ, newColor);
        const replace = matches || coverage >= alpha;
        const weight = coverage / alpha;
        output ??= tile.slice();
        for (let c = 0; c < 3; c++) {
          output[offset + c] = replace ? newColor[c] : tile[offset + c] + (newColor[c] - oldColor[c]) * weight;
        }
      }
    }
    if (output) result.set(key, output);
  }
  return result;
}

export function restoreGroundTiles(tiles, previous) {
  for (const [key, tile] of previous) {
    if (tile) tiles.set(key, tile);
    else tiles.delete(key);
  }
}

export function resizeGroundTiles(tiles, map, shiftX, shiftZ) {
  const result = new Map();
  for (const [key, tile] of tiles) {
    const [oldX, oldZ] = groundTilePosition(key);
    const x = oldX + shiftX / GROUND_TILE, z = oldZ + shiftZ / GROUND_TILE;
    if (x >= 0 && z >= 0 && x < map.worldX / GROUND_TILE && z < map.worldZ / GROUND_TILE) result.set(groundKey(x, z), tile);
  }
  return result;
}

export function mirrorGroundTiles(tiles, { worldX, worldZ }, region, ring, centered) {
  if (!tiles.size) return tiles;
  const result = new Map();
  const columns = worldX / GROUND_TILE, rows = worldZ / GROUND_TILE;
  if (!ring && !centered) {
    for (const [key, source] of tiles) {
      const [x, z] = groundTilePosition(key);
      if (region.x && (x < columns / 2) !== (region.x < 0) || region.z && (z < rows / 2) !== (region.z < 0)) continue;
      for (const flipX of region.x ? [false, true] : [false]) {
        for (const flipZ of region.z ? [false, true] : [false]) {
          const dest = groundKey(flipX ? columns - 1 - x : x, flipZ ? rows - 1 - z : z);
          if (!flipX && !flipZ) {
            result.set(dest, source);
            continue;
          }
          const output = new Uint32Array(GROUND_TILE ** 2), input = new Uint32Array(source.buffer);
          for (let row = 0; row < GROUND_TILE; row++) {
            const start = (flipZ ? GROUND_TILE - 1 - row : row) * GROUND_TILE;
            for (let col = 0; col < GROUND_TILE; col++) {
              output[row * GROUND_TILE + col] = input[start + (flipX ? GROUND_TILE - 1 - col : col)];
            }
          }
          result.set(dest, new Uint8ClampedArray(output.buffer));
        }
      }
    }
    return result;
  }

  const cx = (worldX - 1) / 2, cz = (worldZ - 1) / 2;
  const tau = 2 * Math.PI;
  const step = ring && tau / ring.count;
  const rotations = ring && Array.from({ length: ring.count }, (_, i) => {
    const angle = (ring.source - i) * step;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const [nx, nz] = centered ? mirrorNormal(centered.angle) : [0, 0];
  const point = centered?.kind === 'point';
  const sources = new Map(Array.from(tiles, ([key, tile]) => [key, new Uint32Array(tile.buffer)]));
  for (let tz = 0; tz < rows; tz++) {
    for (let tx = 0; tx < columns; tx++) {
      let output;
      for (let z = 0; z < GROUND_TILE; z++) {
        for (let x = 0; x < GROUND_TILE; x++) {
          const dx = tx * GROUND_TILE + x - cx, dz = tz * GROUND_TILE + z - cz;
          let rx = dx, rz = dz;
          if (ring) {
            const angle = (Math.atan2(dz, dx) + Math.PI / 2 + step / 2 + tau) % tau;
            const [cos, sin] = rotations[Math.min(ring.count - 1, Math.floor(angle / step))];
            rx = dx * cos - dz * sin;
            rz = dx * sin + dz * cos;
          } else {
            const distance = (dx * nx + dz * nz) * centered.side;
            const keep = distance >= -1e-8 && (!point || Math.abs(distance) > 1e-8 || (dx * nz - dz * nx) * centered.side >= 0);
            if (!keep) {
              rx = point ? -dx : dx - 2 * distance * centered.side * nx;
              rz = point ? -dz : dz - 2 * distance * centered.side * nz;
            }
          }
          const fit = 1 / Math.max(1, Math.abs(rx) / cx, Math.abs(rz) / cz);
          const sx = Math.round(cx + rx * fit), sz = Math.round(cz + rz * fit);
          const value = sources.get(groundKey(Math.floor(sx / GROUND_TILE), Math.floor(sz / GROUND_TILE)))
            ?.[sz % GROUND_TILE * GROUND_TILE + sx % GROUND_TILE];
          if (!value) continue;
          output ??= new Uint32Array(GROUND_TILE ** 2);
          output[z * GROUND_TILE + x] = value;
        }
      }
      if (output) result.set(groundKey(tx, tz), new Uint8ClampedArray(output.buffer));
    }
  }
  return result;
}
