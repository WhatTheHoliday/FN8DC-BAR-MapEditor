import { t } from './i18n.js';
export const MIRROR_REGIONS = {
  west: { label: t('Westen'), x: -1, z: 0 },
  east: { label: t('Osten'), x: 1, z: 0 },
  north: { label: t('Norden'), x: 0, z: -1 },
  south: { label: t('Süden'), x: 0, z: 1 },
  nw: { label: t('Nordwest'), x: -1, z: -1 },
  ne: { label: t('Nordost'), x: 1, z: -1 },
  sw: { label: t('Südwest'), x: -1, z: 1 },
  se: { label: t('Südost'), x: 1, z: 1 },
};

export const MAX_RING_PLAYERS = 32;
const TAU = Math.PI * 2;
const northEdge = count => -Math.PI / 2 - Math.PI / count;
const positiveAngle = angle => (angle + TAU) % TAU;
const direction = angle => [Math.cos(angle), Math.sin(angle)];

export function mirrorNormal(angle) {
  if (angle === 90) return [-1, 0];
  const radians = angle * Math.PI / 180;
  return [-Math.sin(radians), Math.cos(radians)];
}

function centeredTransform(x, z, nx, nz, point) {
  if (point) return [-x, -z];
  const twiceDistance = 2 * (x * nx + z * nz);
  return [x - twiceDistance * nx, z - twiceDistance * nz];
}

function centeredSource(x, z, nx, nz, side, point) {
  const distance = (x * nx + z * nz) * side;
  return distance >= -1e-8 && (!point || Math.abs(distance) > 1e-8 || (x * nz - z * nx) * side >= 0);
}

export function symmetryCopies({ x, z }, { worldX, worldZ }, { mode, count, angle }) {
  if (mode === 'axis' || mode === 'point') {
    const cx = worldX / 2, cz = worldZ / 2;
    const [nx, nz] = mirrorNormal(angle);
    const [dx, dz] = centeredTransform(x - cx, z - cz, nx, nz, mode === 'point');
    const orientation = mode === 'point' ? { flips: 3 } : { flips: 1, turn: 180 - 2 * angle };
    return [{ x, z, flips: 0 }, { x: cx + dx, z: cz + dz, ...orientation }];
  }
  if (mode === 'ring') {
    const cx = worldX / 2, cz = worldZ / 2;
    return Array.from({ length: count }, (_, i) => {
      if (!i) return { x, z, turn: 0 };
      const [cos, sin] = direction(i * TAU / count);
      return { x: cx + (x - cx) * cos - (z - cz) * sin,
        z: cz + (x - cx) * sin + (z - cz) * cos, turn: i * 360 / count };
    });
  }
  const result = [];
  for (const flipZ of mode === 'half-x' ? [0] : [0, 2]) {
    for (const flipX of mode === 'half-z' ? [0] : [0, 1]) {
      result.push({ x: flipX ? worldX - x : x, z: flipZ ? worldZ - z : z, flips: flipX | flipZ });
    }
  }
  return result;
}

// Derive the affine transforms from the same orbit used for individual placements.
export function symmetryTransforms(map, settings) {
  if (!settings) return [];
  const { worldX, worldZ } = map;
  const origins = symmetryCopies({ x: 0, z: 0 }, map, settings);
  const xAxes = symmetryCopies({ x: worldX, z: 0 }, map, settings);
  const zAxes = symmetryCopies({ x: 0, z: worldZ }, map, settings);
  return origins.slice(1).map(({ x, z }, i) => ({
    x, z,
    xx: (xAxes[i + 1].x - x) / worldX, zx: (xAxes[i + 1].z - z) / worldX,
    xz: (zAxes[i + 1].x - x) / worldZ, zz: (zAxes[i + 1].z - z) / worldZ,
  }));
}

export function symmetryPoint(point, transform) {
  const { x, z, xx, xz, zx, zz } = transform;
  return { ...point, x: x + xx * point.x + xz * point.z, z: z + zx * point.x + zz * point.z };
}

export function symmetryHeading(rotation, { flips, turn }) {
  const rotated = rotation - (turn ?? 0);
  const heading = flips & 1 ? -rotated : rotated;
  return (Math.round(flips & 2 ? 180 - heading : heading) % 360 + 360) % 360;
}

export function centeredMirrorPoints(points, map, { kind, angle, side }, snap) {
  const [nx, nz] = mirrorNormal(angle);
  const source = points.filter(({ x, z }) => centeredSource(x - map.worldX / 2, z - map.worldZ / 2, nx, nz, side, kind === 'point'));
  const occupied = new Set(source.map(({ x, z }) => `${x},${z}`));
  const result = [...source];
  for (const point of source) {
    const copy = symmetryCopies(point, map, { mode: kind, angle })[1];
    if (Math.hypot(copy.x - point.x, copy.z - point.z) < 1e-8) continue;
    if (copy.x < -1e-8 || copy.z < -1e-8 || copy.x > map.worldX + 1e-8 || copy.z > map.worldZ + 1e-8) continue;
    const position = snap(copy.x, copy.z);
    const key = `${position.x},${position.z}`;
    if (occupied.has(key)) continue;
    occupied.add(key);
    const profileFlip = kind === 'point' ? 3 : angle === 0 ? 2 : angle === 90 ? 1 : 0;
    result.push({ ...point, ...position, copy: true, turn: copy.turn, reflection: copy.flips, flips: (point.flips ?? 0) ^ profileFlip });
  }
  return result;
}

export function centeredMirrorRaster(samples, width, depth, channels, { kind, angle, side }, radius, categorical = false) {
  const cx = (width - 1) / 2, cz = (depth - 1) / 2;
  const [nx, nz] = mirrorNormal(angle);
  const result = new samples.constructor(samples.length);
  const point = kind === 'point';
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx, dz = z - cz;
      const distance = dx * nx + dz * nz;
      const source = centeredSource(dx, dz, nx, nz, side, point);
      const index = (z * width + x) * channels;
      const t = radius ? Math.max(0, 1 - Math.abs(distance) / radius) : 0;
      const blend = .5 * t * t * (3 - 2 * t);
      if (source && !blend) {
        for (let c = 0; c < channels; c++) result[index + c] = samples[index + c];
        continue;
      }
      const [rx, rz] = centeredTransform(dx, dz, nx, nz, point);
      // Extend the source along rays from the center when a reflected corner falls outside the map.
      const fit = 1 / Math.max(1, Math.abs(rx) / (cx || 1), Math.abs(rz) / (cz || 1));
      const sx = Math.max(0, Math.min(width - 1, cx + rx * fit));
      const sz = Math.max(0, Math.min(depth - 1, cz + rz * fit));
      if (categorical) {
        const sample = (Math.round(sz) * width + Math.round(sx)) * channels;
        result.set(samples.subarray(sample, sample + channels), index);
        continue;
      }
      const u = Math.floor(sx), v = Math.floor(sz);
      const left = (v * width + u) * channels;
      const right = u < width - 1 ? channels : 0;
      const below = v < depth - 1 ? width * channels : 0;
      for (let c = 0; c < channels; c++) {
        const i = left + c;
        const top = samples[i] + (samples[i + right] - samples[i]) * (sx - u);
        const bottom = samples[i + below] + (samples[i + below + right] - samples[i + below]) * (sx - u);
        const reflected = top + (bottom - top) * (sz - v);
        const first = source ? samples[index + c] : reflected;
        const second = source ? reflected : samples[index + c];
        result[index + c] = Math.round(first + (second - first) * blend);
      }
    }
  }
  return result;
}

export function ringDirections(count) {
  const step = TAU / count;
  return Array.from({ length: count }, (_, i) => ({
    edge: direction(northEdge(count) + i * step),
    center: direction(-Math.PI / 2 + i * step),
  }));
}

function ringPhase(x, z, count) {
  return positiveAngle(Math.atan2(z, x) - northEdge(count));
}

export function ringRaster(samples, width, depth, channels, { count, source }, radius, categorical = false) {
  const step = TAU / count;
  const rotations = Array.from({ length: count }, (_, i) => direction((source - i) * step));
  const edges = [0, 1].map(offset => direction(northEdge(count) + (source + offset) * step));
  const halfSector = Math.sin(step / 2);
  const cx = (width - 1) / 2, cz = (depth - 1) / 2;
  const result = new samples.constructor(samples.length);

  function sample(x, z, channel) {
    // Extend the edge of the source along the same ray when a rotated corner reaches beyond it.
    const scale = 1 / Math.max(1, Math.abs(x) / cx, Math.abs(z) / cz);
    const sx = Math.min(width - 1, Math.max(0, cx + x * scale));
    const sz = Math.min(depth - 1, Math.max(0, cz + z * scale));
    if (categorical) return samples[(Math.round(sz) * width + Math.round(sx)) * channels + channel];
    const x0 = Math.floor(sx), z0 = Math.floor(sz);
    const start = (z0 * width + x0) * channels + channel;
    const right = x0 < width - 1 ? channels : 0;
    const below = z0 < depth - 1 ? width * channels : 0;
    const top = samples[start] + (samples[start + right] - samples[start]) * (sx - x0);
    const bottom = samples[start + below] + (samples[start + below + right] - samples[start + below]) * (sx - x0);
    return top + (bottom - top) * (sz - z0);
  }

  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const dx = x - cx, dz = z - cz;
      const angle = ringPhase(dx, dz, count);
      const sector = Math.min(count - 1, Math.floor(angle / step));
      const [cos, sin] = rotations[sector];
      const sx = dx * cos - dz * sin, sz = dx * sin + dz * cos;
      const offset = (z * width + x) * channels;
      const phase = angle - sector * step;
      const side = Number(phase > step / 2);
      const distance = radius ? Math.hypot(dx, dz) : 0;
      const blendWidth = Math.min(radius, distance * halfSector);
      const edgeDistance = distance && distance * Math.sin(side ? step - phase : phase);
      let weight = 0, bx = 0, bz = 0;
      if (edgeDistance < blendWidth) {
        const [ex, ez] = edges[side];
        const parallel = sx * ex + sz * ez;
        const [ox, oz] = edges[1 - side];
        const t = 1 - edgeDistance / blendWidth;
        weight = .5 * t * t * (3 - 2 * t);
        bx = parallel * ox + edgeDistance * oz * (side ? -1 : 1);
        bz = parallel * oz - edgeDistance * ox * (side ? -1 : 1);
      }
      for (let c = 0; c < channels; c++) {
        const value = sample(sx, sz, c);
        result[offset + c] = Math.round(weight ? value + (sample(bx, bz, c) - value) * weight : value);
      }
    }
  }
  return result;
}

export function ringPoints(points, { worldX, worldZ }, { count, source }, snap) {
  const result = [], occupied = new Set();
  const cx = worldX / 2, cz = worldZ / 2, step = TAU / count;
  const rotations = Array.from({ length: count }, (_, i) => direction(i * step));
  for (const point of points) {
    const dx = point.x - cx, dz = point.z - cz;
    if ((dx || dz) && Math.floor(ringPhase(dx, dz, count) / step) !== source) continue;
    const copies = [], keys = new Set();
    for (let i = 0; i < (dx || dz ? count : 1); i++) {
      const [cos, sin] = rotations[i];
      const x = cx + dx * cos - dz * sin, z = cz + dx * sin + dz * cos;
      if (x < 0 || z < 0 || x >= worldX || z >= worldZ) break;
      const position = snap(x, z);
      const key = `${position.x},${position.z}`;
      if (occupied.has(key) || keys.has(key)) break;
      keys.add(key);
      copies.push({ ...point, ...position, copy: i !== 0, turn: i * 360 / count });
    }
    // Keep complete rings when a rotated point fits on every side of the map and its placement grid.
    if (copies.length !== (dx || dz ? count : 1)) continue;
    for (const key of keys) occupied.add(key);
    result.push(...copies);
  }
  return result;
}

const opposite = (value, mid, side) => (value - mid) * side < 0;

function mirrorIndex(index, length, side) {
  return opposite(index, (length - 1) / 2, side) ? length - 1 - index : index;
}

function smoothAxis(raster, channels, lines, length, lineStride, sampleStride, radius) {
  const mid = (length - 1) / 2;
  const first = Math.max(0, Math.ceil(mid - radius));
  const last = Math.min(length - 1, Math.floor(mid + radius));
  const weights = Float64Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
    const t = Math.abs(first + i - mid) / radius;
    return t * t * (3 - 2 * t);
  });
  for (let line = 0; line < lines; line++) {
    for (let channel = 0; channel < channels; channel++) {
      const start = line * lineStride + first * sampleStride + channel;
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += raster[start + i * sampleStride];
      const mean = sum / weights.length;
      for (let i = 0; i < weights.length; i++) {
        const index = start + i * sampleStride;
        const weight = weights[i];
        raster[index] = Math.round(mean * (1 - weight) + raster[index] * weight);
      }
    }
  }
}

export function mirrorRaster(samples, width, depth, channels, region, radius) {
  const stride = width * channels;
  const mirrored = new samples.constructor(samples.length);
  for (let z = 0; z < depth; z++) {
    const sourceRow = mirrorIndex(z, depth, region.z) * stride;
    for (let x = 0; x < width; x++) {
      const source = sourceRow + mirrorIndex(x, width, region.x) * channels;
      const target = z * stride + x * channels;
      for (let channel = 0; channel < channels; channel++) mirrored[target + channel] = samples[source + channel];
    }
  }
  if (radius > 0) {
    if (region.x) smoothAxis(mirrored, channels, depth, width, stride, channels, radius);
    if (region.z) smoothAxis(mirrored, channels, width, depth, channels, stride, radius);
  }
  return mirrored;
}

export function originalTiles(map, baseMap) {
  const [offsetX, offsetZ, left, top, right, bottom] = map.textureSource;
  const width = map.cellsX / 4, stride = baseMap.cellsX / 4;
  return Uint32Array.from({ length: width * map.cellsZ / 4 }, (_, i) => {
    const x = Math.floor(Math.max(left, Math.min(right, i % width * 4 + offsetX)) / 4);
    const z = Math.floor(Math.max(top, Math.min(bottom, Math.floor(i / width) * 4 + offsetZ)) / 4);
    return (z * stride + x) * 4;
  });
}

export function mirrorTiles(tiles, { cellsX, cellsZ }, region) {
  const width = cellsX / 4, depth = cellsZ / 4;
  return Uint32Array.from(tiles, (_, i) => {
    const x = i % width, z = Math.floor(i / width);
    const sx = mirrorIndex(x, width, region.x), sz = mirrorIndex(z, depth, region.z);
    return tiles[sz * width + sx] ^ (sx !== x ? 1 : 0) ^ (sz !== z ? 2 : 0);
  });
}

export function resizeTiles(tiles, old, next, sx, sz) {
  const width = next.cellsX / 4, depth = next.cellsZ / 4;
  const oldWidth = old.cellsX / 4, oldDepth = old.cellsZ / 4;
  return Uint32Array.from({ length: width * depth }, (_, i) => {
    const x = Math.max(0, Math.min(oldWidth - 1, i % width - sx / 4));
    const z = Math.max(0, Math.min(oldDepth - 1, Math.floor(i / width) - sz / 4));
    return tiles[z * oldWidth + x];
  });
}

export function mirrorPoints(points, { worldX, worldZ }, region) {
  const source = points.filter(({ x, z }) => !opposite(x, worldX / 2, region.x) && !opposite(z, worldZ / 2, region.z));
  const result = [];
  const occupied = new Set();
  for (const flipZ of region.z ? [0, 2] : [0]) {
    for (const flipX of region.x ? [0, 1] : [0]) {
      for (const point of source) {
        const x = flipX ? Math.min(worldX - 1, worldX - point.x) : point.x;
        const z = flipZ ? Math.min(worldZ - 1, worldZ - point.z) : point.z;
        const key = `${x},${z}`;
        if (occupied.has(key)) continue;
        occupied.add(key);
        result.push({ ...point, x, z, flips: (point.flips ?? 0) ^ (flipX | flipZ), copy: Boolean(flipX || flipZ) });
      }
    }
  }
  return result;
}
