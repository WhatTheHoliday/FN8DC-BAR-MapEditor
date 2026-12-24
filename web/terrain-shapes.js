import { rampLayout, rampOutline, splineEdgeNoise, splinePath } from '/brush.js';
import { symmetryPoint, symmetryTransforms } from '/mirror.js';
import { resizeGroundTiles } from '/ground-paint.js';
import { restoreDetailTexel, restoreTexel } from '/texture.js';

function shapeTransforms(map, plan) {
  return [null, ...symmetryTransforms(map, plan.mirror)];
}

function copyPoint(point, transform) {
  return transform ? symmetryPoint(point, transform) : point;
}

function rampLayouts(map, plan) {
  return shapeTransforms(map, plan).map(transform => {
    const start = copyPoint(plan.start, transform);
    return { start, layout: rampLayout(start, copyPoint(plan.end, transform), plan.settings, transform) };
  });
}

function shapeSplinePath(map, plan) {
  return splinePath(plan.knots, plan.settings.interpolation, map.heightStep / 4);
}

export function terrainShapeLines(map, shape) {
  if (shape.brush === 'projection') {
    if (!shape.bounds) return [];
    const step = map.heightStep;
    const { x0, z0, x1, z1 } = shape.bounds;
    const left = Math.max(0, (x0 - .5) * step), right = Math.min(map.worldX, (x1 + .5) * step);
    const top = Math.max(0, (z0 - .5) * step), bottom = Math.min(map.worldZ, (z1 + .5) * step);
    return [[{ x: left, z: top }, { x: right, z: top }, { x: right, z: bottom },
      { x: left, z: bottom }, { x: left, z: top }]];
  }
  if (shape.brush === 'ramp') {
    return rampLayouts(map, shape.ramp).flatMap(({ layout }) => {
      if (!layout) return [];
      const points = rampOutline(layout).map(([x, z]) => ({ x, z }));
      return [[...points, points[0]]];
    });
  }

  let path = shapeSplinePath(map, shape.spline);
  if (path.length === 1) {
    const [{ x, z }] = path;
    const r = map.heightStep * 2;
    path = [{ x: x - r, z }, { x, z: z - r }, { x: x + r, z }, { x, z: z + r }, { x: x - r, z }];
  }
  return shapeTransforms(map, shape.spline).map(transform => path.map(point => copyPoint(point, transform)));
}

// Build once per shape revision so pointer movement never resamples curves.
export function terrainShapePicker(map, shape) {
  const plan = shape[shape.brush];
  if (shape.brush === 'projection') {
    const { bounds } = shape;
    if (!bounds) return () => Infinity;
    const stride = map.cellsX + 1, step = map.heightStep;
    return point => {
      const col = point.x / step, row = point.z / step;
      if (col < bounds.x0 - 1 || col > bounds.x1 + 1 || row < bounds.z0 - 1 || row > bounds.z1 + 1) return Infinity;
      let nearest = Infinity;
      for (let z = Math.max(0, Math.floor(row)); z <= Math.min(map.cellsZ, Math.ceil(row)); z++) {
        for (let x = Math.max(0, Math.floor(col)); x <= Math.min(map.cellsX, Math.ceil(col)); x++) {
          if (shape.before.heights.has(z * stride + x)) {
            nearest = Math.min(nearest, ((col - x) ** 2 + (row - z) ** 2) * step ** 2);
          }
        }
      }
      return nearest;
    };
  }
  if (shape.brush === 'ramp') {
    const ramps = rampLayouts(map, plan);
    return point => {
      let nearest = Infinity;
      for (const { start, layout } of ramps) {
        if (!layout) continue;
        const dx = point.x - start.x, dz = point.z - start.z;
        const along = dx * layout.ux + dz * layout.uz;
        const side = dz * layout.ux - dx * layout.uz;
        if (layout.weightAt(along, side) > 0) {
          nearest = Math.min(nearest, side ** 2 + Math.max(0, -along, along - layout.length) ** 2);
        }
      }
      return nearest;
    };
  }

  const { width, edgeWidth, scaleEdge, noiseEnabled, noiseStrength, noiseScale, noiseContrast } = plan.settings;
  const path = shapeSplinePath(map, plan);
  const amplitude = noiseEnabled && noiseContrast > 0 ? noiseStrength : 0;
  const edgeAt = scale => edgeWidth * (scaleEdge ? scale : 1);
  const copies = shapeTransforms(map, plan).map(transform => {
    const points = path.map(point => copyPoint(point, transform));
    if (points.length === 1) points.push(points[0]);
    const segments = points.slice(1).map((b, i) => {
      const a = points[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const maxScale = Math.max(a.widthScale, b.widthScale);
      const reach = width / 2 * maxScale + edgeAt(maxScale) + amplitude;
      return { a, b, dx, dz, lengthSquared: dx * dx + dz * dz,
        x0: Math.min(a.x, b.x) - reach, x1: Math.max(a.x, b.x) + reach,
        z0: Math.min(a.z, b.z) - reach, z1: Math.max(a.z, b.z) + reach };
    });
    return { transform, segments };
  });
  return ({ x, z }) => {
    let nearest = Infinity;
    for (const { transform, segments } of copies) {
      let displacement;
      for (const { a, b, dx, dz, lengthSquared, x0, x1, z0, z1 } of segments) {
        if (x < x0 || x > x1 || z < z0 || z > z1) continue;
        const px = x - a.x, pz = z - a.z;
        const t = lengthSquared ? Math.max(0, Math.min(1, (px * dx + pz * dz) / lengthSquared)) : 0;
        const distance = (px - t * dx) ** 2 + (pz - t * dz) ** 2;
        if (distance >= nearest) continue;
        const scale = a.widthScale + (b.widthScale - a.widthScale) * t;
        const core = width / 2 * scale;
        displacement ??= amplitude ? amplitude * splineEdgeNoise(x, z, noiseScale, noiseContrast, transform) : 0;
        const reach = Math.max(core * .25, core + displacement) + edgeAt(scale);
        if (distance <= reach ** 2) nearest = distance;
      }
    }
    return nearest;
  };
}

export const heightPatchFields = ['heights'];
export const paintPatchFields = ['colors', 'detail', 'slope', 'ground', 'groundOwners'];
const fields = [...heightPatchFields, ...paintPatchFields];

function detailWord(weights, offset) {
  return weights ? weights[offset] | weights[offset + 1] << 8 | weights[offset + 2] << 16 | weights[offset + 3] << 24 : 0;
}

const access = {
  heights: { read: (state, i) => state.heights[i], write: (state, i, value) => { state.heights[i] = value; } },
  colors: {
    read: ({ colors }, i) => colors[i] << 16 | colors[i + 1] << 8 | colors[i + 2],
    write: ({ colors }, i, value) => restoreTexel(colors, i, value),
  },
  detail: {
    read: ({ detail, length }, i, template) => Array.isArray(template) ?
      [detailWord(detail, i), detailWord(detail, length + i), length,
        template[3] === undefined ? undefined : detailWord(detail, length * 2 + i)] : detailWord(detail, i),
    write: ({ detail }, i, value) => { if (detail) restoreDetailTexel(detail, i, value); },
  },
  slope: {
    read: ({ mask }, i) => mask?.[i] ?? 255,
    write: (state, i, value) => {
      if (!state.mask && value !== 255) state.mask = new Uint8Array(state.length / 4).fill(255);
      if (state.mask) state.mask[i] = value;
    },
  },
};

function tileAccess(field) {
  return {
    read: ({ ground }, key) => ground[field].get(key) ?? null,
    write: ({ ground }, key, tile) => {
      if (tile) ground[field].set(key, tile);
      else ground[field].delete(key);
      ground.dirty.add(key);
    },
  };
}

access.ground = tileAccess('tiles');
access.groundOwners = tileAccess('owners');

function equal(a, b) {
  return Array.isArray(a) ? a.every((value, i) => value === b[i]) : a === b;
}

export function captureShapePatch(state, ...patches) {
  const snapshot = { createdSlopeMask: !state.mask };
  for (const field of fields) {
    const values = snapshot[field] = new Map();
    const { read } = access[field];
    for (const patch of patches) {
      for (const [key, template] of patch?.[field] ?? []) {
        // A later operation may track additional detail planes.
        const existing = values.get(key);
        if (!values.has(key) || (field === 'detail' && Array.isArray(template) &&
            (!Array.isArray(existing) || (existing[3] === undefined && template[3] !== undefined)))) {
          values.set(key, read(state, key, template));
        }
      }
    }
  }
  return snapshot;
}

export function restoreShapePatch(state, patch) {
  for (const field of fields) {
    for (const [key, value] of patch[field]) access[field].write(state, key, value);
  }
  if (patch.createdSlopeMask) state.mask = null;
}

function tileWords(tile) {
  return tile && new Uint32Array(tile.buffer, tile.byteOffset, tile.byteLength / 4);
}

function detachTile(before, after, current) {
  if (current === after) return { baseline: before };
  if (after === before) return { baseline: current };
  const b = tileWords(before), a = tileWords(after), c = tileWords(current);
  const words = new Uint32Array((b ?? a ?? c).length);
  let replacement = false, guarded = false;
  const blocked = new Uint8Array(words.length);
  for (let i = 0; i < words.length; i++) {
    const original = b?.[i] ?? 0, applied = a?.[i] ?? 0, present = c?.[i] ?? 0;
    words[i] = present === applied ? original : present;
    replacement ||= words[i] !== present;
    if (original !== applied && present !== applied) {
      blocked[i] = 1;
      guarded = true;
    }
  }
  return {
    baseline: replacement ? (words.some(Boolean) ? new Uint8ClampedArray(words.buffer) : null) : current,
    blocked: guarded ? { blocked, words: c } : null,
  };
}

// Remove only the part of the old shape that still exists in the terrain.
export function detachShape(state, shape, selectedFields) {
  const guarded = {};
  if (!shape) return guarded;
  for (const field of selectedFields) {
    const { read, write } = access[field];
    const protectedValues = guarded[field] = new Map();
    for (const [key, before] of shape.before[field] ?? []) {
      const after = shape.after[field].get(key);
      const current = read(state, key, after);
      if (field === 'ground' || field === 'groundOwners') {
        const { baseline, blocked } = detachTile(before, after, current);
        if (baseline !== current) write(state, key, baseline);
        if (blocked) protectedValues.set(key, blocked);
      } else if (!equal(before, after)) {
        if (equal(current, after)) write(state, key, before);
        else protectedValues.set(key, current);
      }
    }
  }
  return guarded;
}

export function protectShapeChanges(state, patch, guarded) {
  for (const field of Object.keys(guarded)) {
    const { read, write } = access[field];
    for (const [key, value] of guarded[field]) {
      if (!patch[field]?.has(key)) continue;
      if (field === 'ground' || field === 'groundOwners') {
        const tile = read(state, key);
        const words = tileWords(tile);
        if (!words) continue;
        // The coverage painter has already made a copy of this tile.
        for (let i = 0; i < value.blocked.length; i++) {
          if (value.blocked[i]) words[i] = value.words?.[i] ?? 0;
        }
      } else {
        write(state, key, patch[field].get(key));
        patch[field].delete(key);
      }
    }
  }
}

export function mergeShapeUndo(earliest, latest) {
  for (const field of fields) {
    for (const [key, value] of latest[field]) {
      if (!earliest[field].has(key)) earliest[field].set(key, value);
      else if (field === 'detail' && Array.isArray(value)) {
        const old = earliest[field].get(key);
        earliest[field].set(key, Array.isArray(old) ?
          [old[0], old[1], old[2], old[3] ?? value[3]] : [old, value[1], value[2], value[3]]);
      }
    }
  }
}

export function resizeTerrainShape(shape, map, next, sx, sz) {
  const dx = sx * map.heightStep, dz = sz * map.heightStep;
  const shift = point => ({ ...point, x: point.x + dx, z: point.z + dz });
  const point = p => ({
    ...shift(p), ...(p.in && { in: shift(p.in) }), ...(p.out && { out: shift(p.out) }),
  });
  const plan = shape[shape.brush];
  const points = shape.brush === 'projection' ? null :
    (shape.brush === 'ramp' ? [plan.start, plan.end] : plan.knots).map(point);
  if (points && (points.every(p => p.x < 0) || points.every(p => p.z < 0) ||
      points.every(p => p.x > next.worldX) || points.every(p => p.z > next.worldZ))) return null;

  function resizePatch(patch) {
    const result = { ...patch };
    for (const field of ['heights', 'slope', 'colors', 'detail']) {
      const vertex = Number(field === 'heights');
      const scale = field === 'colors' || field === 'detail' ? 4 : 1;
      const stride = map.cellsX + vertex, nextStride = next.cellsX + vertex;
      const values = result[field] = new Map();
      for (const [index, value] of patch[field] ?? []) {
        const x = index / scale % stride + sx, z = Math.floor(index / scale / stride) + sz;
        if (x >= 0 && z >= 0 && x < nextStride && z < next.cellsZ + vertex) {
          values.set((z * nextStride + x) * scale, field === 'detail' && Array.isArray(value) ?
            [value[0], value[1], next.cellsX * next.cellsZ * 4, value[3]] : value);
        }
      }
    }
    result.ground = resizeGroundTiles(patch.ground, next, dx, dz);
    result.groundOwners = resizeGroundTiles(patch.groundOwners, next, dx, dz);
    return result;
  }

  const b = shape.bounds;
  const bounds = b && b.x1 + sx >= 0 && b.z1 + sz >= 0 && b.x0 + sx <= next.cellsX && b.z0 + sz <= next.cellsZ ? {
    x0: Math.max(0, b.x0 + sx), z0: Math.max(0, b.z0 + sz),
    x1: Math.min(next.cellsX, b.x1 + sx), z1: Math.min(next.cellsZ, b.z1 + sz),
  } : null;
  let shifted;
  if (shape.brush === 'projection') {
    shifted = { ...plan, transform: shift(plan.transform) };
    if (plan.pose) {
      const [x, y, z] = plan.pose.position;
      shifted.pose = { ...plan.pose, position: [x + dx, y, z + dz] };
    }
  } else {
    shifted = shape.brush === 'ramp' ? { ...plan, start: points[0], end: points[1] } : { ...plan, knots: points };
  }
  return { ...shape, bounds, [shape.brush]: shifted, before: resizePatch(shape.before), after: resizePatch(shape.after) };
}
