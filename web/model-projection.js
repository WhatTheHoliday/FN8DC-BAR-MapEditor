import { combineBounds } from '/brush.js';

function positionBounds(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis];
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  return { min, max };
}

function projectionBounds({ min, max }, matrix, map, padding) {
  const { cellsX, cellsZ, heightStep: step } = map;
  function limits(axis) {
    let low = matrix[12 + axis], high = low;
    for (let i = 0; i < 3; i++) {
      const a = matrix[i * 4 + axis] * min[i], b = matrix[i * 4 + axis] * max[i];
      low += Math.min(a, b);
      high += Math.max(a, b);
    }
    return [Math.floor((low - padding) / step), Math.ceil((high + padding) / step)];
  }
  const [left, right] = limits(0), [top, bottom] = limits(2);
  const x0 = Math.max(0, left), z0 = Math.max(0, top);
  const x1 = Math.min(cellsX, right), z1 = Math.min(cellsZ, bottom);
  return x0 <= x1 && z0 <= z1 ? { x0, z0, x1, z1 } : null;
}

function transformPosition(positions, offset, matrix, target, out) {
  const x = positions[offset], y = positions[offset + 1], z = positions[offset + 2];
  target[out] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
  target[out + 1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
  target[out + 2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
}

function rasterizeSurface(positions, matrix, top, area, step, sampleX, sampleZ) {
  const triangle = matrix ? new Float64Array(9) : positions;
  for (let offset = 0; offset < positions.length; offset += 9) {
    let start = offset;
    if (matrix) {
      for (let k = 0; k < 9; k += 3) transformPosition(positions, offset + k, matrix, triangle, k);
      start = 0;
    }
    const ax = triangle[start], ay = triangle[start + 1], az = triangle[start + 2];
    const bx = triangle[start + 3], by = triangle[start + 4], bz = triangle[start + 5];
    const cx = triangle[start + 6], cy = triangle[start + 7], cz = triangle[start + 8];
    const abx = bx - ax, abz = bz - az, acx = cx - ax, acz = cz - az;
    const determinant = abx * acz - abz * acx;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) continue;
    const x0 = Math.max(area.x0, Math.ceil((Math.min(ax, bx, cx) - sampleX) / step - 1e-8));
    const x1 = Math.min(area.x1, Math.floor((Math.max(ax, bx, cx) - sampleX) / step + 1e-8));
    const z0 = Math.max(area.z0, Math.ceil((Math.min(az, bz, cz) - sampleZ) / step - 1e-8));
    const z1 = Math.min(area.z1, Math.floor((Math.max(az, bz, cz) - sampleZ) / step + 1e-8));
    const inv = 1 / determinant;
    for (let z = z0; z <= z1; z++) {
      const dz = z * step + sampleZ - az;
      const row = (z - area.z0) * area.width - area.x0;
      for (let x = x0; x <= x1; x++) {
        const dx = x * step + sampleX - ax;
        const u = (dx * acz - dz * acx) * inv;
        const v = (abx * dz - abz * dx) * inv;
        if (u < -1e-8 || v < -1e-8 || u + v > 1 + 1e-8) continue;
        const height = ay + (by - ay) * u + (cy - ay) * v;
        const index = row + x;
        if (height > top[index]) top[index] = height;
      }
    }
  }
}

export function projectGeometry(positions, matrix, heights, map, mode, transitionWidth = 0, copies = [], {
  interactive = false, previewSampleBudget = Infinity, source = positionBounds(positions),
} = {}) {
  const { cellsX, cellsZ, minHeight, maxHeight, heightStep } = map;
  const stride = cellsX + 1;
  const quantize = 65535 / (maxHeight - minHeight);
  const padding = transitionWidth > 0 ? transitionWidth * 3 / 8 : 0;
  const transforms = [];
  let area = null;
  let hits = 0, raised = 0, lowered = 0, clipped = 0;
  for (const transform of [matrix, ...copies]) {
    const bounds = projectionBounds(source, transform, map, padding);
    if (!bounds) continue;
    transforms.push(transform);
    area = combineBounds(area, bounds);
  }
  if (!area) return { heights, bounds: null, hits, raised, lowered, clipped };
  area.width = area.x1 - area.x0 + 1;
  const size = area.width * (area.z1 - area.z0 + 1);
  const softenDuringDrag = size <= previewSampleBudget;
  const offsets = padding === 0 || (interactive && !softenDuringDrag) ? [0]
    : (interactive ? [-3 / 8, 3 / 8] : [-3 / 8, -1 / 8, 1 / 8, 3 / 8]).map(offset => offset * transitionWidth);
  const softened = offsets.length > 1;
  const sampleCount = offsets.length ** 2;
  const top = new Float64Array(size).fill(-Infinity);
  const covered = softened ? new Uint8Array(size) : null;
  const sums = softened ? new Float64Array(size) : null;

  // Transform each mesh once when the cache fits, then reuse it for all transition samples.
  const cache = softened && positions.length * transforms.length * Float64Array.BYTES_PER_ELEMENT <= 96 * 1024 ** 2;
  const meshes = transforms.map(transform => {
    if (!cache) return { positions, matrix: transform };
    const transformed = new Float64Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) transformPosition(positions, i, transform, transformed, i);
    return { positions: transformed, matrix: null };
  });
  for (const zOffset of offsets) {
    for (const xOffset of offsets) {
      for (const mesh of meshes) rasterizeSurface(mesh.positions, mesh.matrix, top, area, heightStep, xOffset, zOffset);
      if (!softened) continue;
      for (let i = 0; i < size; i++) {
        if (!Number.isFinite(top[i])) continue;
        sums[i] += (top[i] - minHeight) * quantize;
        covered[i]++;
        top[i] = -Infinity;
      }
    }
  }

  const bounds = { x0: cellsX, z0: cellsZ, x1: 0, z1: 0 };
  for (let z = area.z0; z <= area.z1; z++) {
    for (let x = area.x0; x <= area.x1; x++) {
      const local = (z - area.z0) * area.width + x - area.x0;
      if (softened ? covered[local] === 0 : !Number.isFinite(top[local])) continue;
      hits++;
      const index = z * stride + x;
      const original = heights[index];
      const projected = Math.round(softened
        ? (sums[local] + original * (sampleCount - covered[local])) / sampleCount
        : (top[local] - minHeight) * quantize);
      if ((mode === 'raise' && projected <= original) || (mode === 'lower' && projected >= original)) continue;
      const next = Math.max(0, Math.min(65535, projected));
      if (next !== projected) clipped++;
      if (next === original) continue;
      heights[index] = next;
      if (next > original) raised++;
      else lowered++;
      bounds.x0 = Math.min(bounds.x0, x);
      bounds.x1 = Math.max(bounds.x1, x);
      bounds.z0 = Math.min(bounds.z0, z);
      bounds.z1 = Math.max(bounds.z1, z);
    }
  }
  return { heights, bounds: raised || lowered ? bounds : null, hits, raised, lowered, clipped };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let preview;
  self.addEventListener('message', ({ data }) => {
    if (!data.retain) {
      const result = projectGeometry(data.positions, data.matrix, data.heights, data.map, data.mode, data.transitionWidth, data.copies);
      self.postMessage(result, [result.heights.buffer]);
      return;
    }
    if (data.positions) {
      preview = { positions: data.positions, baseline: data.heights, map: data.map,
        working: data.heights.slice(), source: positionBounds(data.positions) };
    }
    const { positions, baseline, working, map, source } = preview;
    const { heights, ...result } = projectGeometry(positions, data.matrix, working, map, data.mode, data.transitionWidth,
      data.copies, { source, interactive: data.interactive, previewSampleBudget: data.previewSampleBudget });
    const bounds = result.bounds;
    if (!bounds) {
      self.postMessage(result);
      return;
    }
    const width = bounds.x1 - bounds.x0 + 1, stride = map.cellsX + 1;
    const patch = new Uint16Array(width * (bounds.z1 - bounds.z0 + 1));
    for (let z = bounds.z0; z <= bounds.z1; z++) {
      const at = z * stride + bounds.x0;
      patch.set(heights.subarray(at, at + width), (z - bounds.z0) * width);
      working.set(baseline.subarray(at, at + width), at);
    }
    self.postMessage({ ...result, patch }, [patch.buffer]);
  });
}
