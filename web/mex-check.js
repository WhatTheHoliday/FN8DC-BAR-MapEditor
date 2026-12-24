import { t } from './i18n.js';
// BAR tests whether a T1 extractor on the build grid can cover the entire deposit.
const T1_HALF_FOOTPRINT = 32;
const T1_HEIGHT_WARNING = 40 * Math.tan(Math.PI / 6);

export const MEX_CHECKS = {
  ok: { icon: '✓', level: 'ok', message: t('Snapping und Area Mex voraussichtlich verfügbar.') },
  terrain: { icon: '!', level: 'review', message: t('Das Bauraster passt. Das Gefälle an den Bauplätzen prüfen.') },
  joined: { icon: '!', level: 'review', message: t('BAR kann diese Metallfläche mit einer benachbarten Ablagerung zu einem Spot zusammenfassen.') },
  split: { icon: '!', level: 'review', message: t('BAR erkennt diese Ablagerung als mehrere getrennte Metallspots.') },
  empty: { icon: '×', level: 'blocked', message: t('Der Spot liefert kein Metall.') },
  edge: { icon: '×', level: 'blocked', message: t('BAR erfasst diese Metallzellen am äußersten Kartenrand nicht.') },
  uncovered: { icon: '×', level: 'blocked', message: t('Kein T1-Bauplatz deckt die gesamte Metallfläche ab.') },
  metalmap: { icon: '×', level: 'blocked', message: t('Eine zu breite Metallfläche deaktiviert die Spot-Automatik von BAR auf dieser Karte.') },
  pending: { icon: '…', level: 'review' },
};

function visitProfile(spot, { points, peak }, cell, visit) {
  const strength = spot.strength ?? peak;
  for (const [dx, dz, value] of points) {
    if (Math.round(value * strength / peak) > 0) {
      visit(Math.floor(spot.x / cell) + (spot.flips & 1 ? -dx : dx),
        Math.floor(spot.z / cell) + (spot.flips & 2 ? -dz : dz));
    }
  }
}

export function backgroundMetal(raw, baseMap, profiles) {
  if (!raw) return null;
  const cell = baseMap.metalCell;
  const width = baseMap.worldX / cell;
  for (const [index, [x, z]] of baseMap.metalSpots.entries()) {
    const column = Math.floor(x / cell), row = Math.floor(z / cell);
    for (const [dx, dz] of profiles[index]) raw[(row + dz) * width + column + dx] = 0;
  }
  return { raw, width };
}

function terrainLooksBuildable(x, z, step, elevationAt) {
  let low = Infinity;
  let high = -Infinity;
  for (let row = z - T1_HALF_FOOTPRINT; row <= z + T1_HALF_FOOTPRINT; row += step) {
    for (let column = x - T1_HALF_FOOTPRINT; column <= x + T1_HALF_FOOTPRINT; column += step) {
      const height = elevationAt({ x: column, z: row });
      low = Math.min(low, height);
      high = Math.max(high, height);
      if (high - low > T1_HEIGHT_WARNING) return false;
    }
  }
  return true;
}

function checkDeposit(deposit, map, radius, elevationAt) {
  const cell = map.metalCell;
  const half = cell / 2;
  const radiusSquared = radius ** 2;
  const minZ = Math.max(T1_HALF_FOOTPRINT, deposit.bottom * cell + half - radius);
  const maxZ = Math.min(map.worldZ - T1_HALF_FOOTPRINT, deposit.top * cell + half + radius);
  let checkedTerrain = 0;
  for (let z = Math.ceil(minZ / cell) * cell; z <= maxZ; z += cell) {
    let left = T1_HALF_FOOTPRINT, right = map.worldX - T1_HALF_FOOTPRINT;
    for (const [row, [first, last]] of deposit.rows) {
      const horizontalSquared = radiusSquared - (z - (row * cell + half)) ** 2;
      if (horizontalSquared <= 0) {
        left = Infinity;
        break;
      }
      const reach = Math.sqrt(horizontalSquared);
      // Deposit cells on the circle itself do not count as covered.
      left = Math.max(left, (Math.floor((last * cell + half - reach) / cell) + 1) * cell);
      right = Math.min(right, (Math.ceil((first * cell + half + reach) / cell) - 1) * cell);
      if (left > right) break;
    }
    for (let x = left; x <= right; x += cell) {
      if (!elevationAt || terrainLooksBuildable(x, z, map.heightStep, elevationAt)) return 'ok';
      if (++checkedTerrain >= 160) return 'terrain';
    }
  }
  return checkedTerrain ? 'terrain' : 'uncovered';
}

export function checkMexSpots(map, spots, profileFor, { radius, maxMetal, elevationAt, background }) {
  const checks = new Map(spots.map(({ id }) => [id, 'empty']));
  if (!spots.length || !(maxMetal > 0)) return checks;
  const cell = map.metalCell;
  const width = map.worldX / cell, depth = map.worldZ / cell;
  const raster = new Uint8Array(width * depth);
  let sourceWindow;
  if (background) {
    sourceWindow = map.contentSource.map(value => value * map.heightStep / cell);
    const [dx, dz, x0, z0, x1, z1] = sourceWindow;
    for (let z = z0; z < z1; z++) {
      const start = z * background.width + x0;
      raster.set(background.raw.subarray(start, start + x1 - x0), (z + dz) * width + x0 + dx);
    }
  }
  const spotCells = new Map();
  for (const spot of spots) {
    const cells = [];
    spotCells.set(spot.id, cells);
    let crop;
    if (sourceWindow && spot.source && !spot.flips && spot.strength == null) {
      const [dx, dz, x0, z0, x1, z1] = sourceWindow;
      const [x, z] = spot.source.map(value => Math.floor(value / cell));
      if (x + dx === Math.floor(spot.x / cell) && z + dz === Math.floor(spot.z / cell) &&
          x >= x0 && z >= z0 && x < x1 && z < z1) crop = [x0 + dx, z0 + dz, x1 + dx, z1 + dz];
    }
    visitProfile(spot, profileFor(spot), cell, (x, z) => {
      if (x < 0 || z < 0 || x >= width || z >= depth) return;
      if (crop && (x < crop[0] || z < crop[1] || x >= crop[2] || z >= crop[3])) return;
      if (x === 0 || z === 0 || x === width - 1 || z === depth - 1) {
        checks.set(spot.id, 'edge');
        return;
      }
      const index = z * width + x;
      raster[index] = 1;
      cells.push(index);
    });
  }

  const labels = new Int32Array(raster.length);
  const queue = new Int32Array(raster.length);
  const deposits = [null];
  // BAR scans only the interior metal cells and joins touching rows, including diagonals.
  for (let z = 1; z < depth - 1; z++) {
    raster[z * width] = raster[z * width + width - 1] = 0;
  }
  raster.fill(0, 0, width);
  raster.fill(0, (depth - 1) * width);
  for (let i = width; i < raster.length - width; i++) {
    if (!raster[i] || labels[i]) continue;
    const label = deposits.length;
    const deposit = { rows: new Map(), left: width, right: 0, top: depth, bottom: 0, spots: 0 };
    deposits.push(deposit);
    queue[0] = i;
    labels[i] = label;
    let length = 1;
    for (let p = 0; p < length; p++) {
      const index = queue[p], x = index % width, z = Math.floor(index / width);
      const row = deposit.rows.get(z) ?? [x, x];
      row[0] = Math.min(row[0], x);
      row[1] = Math.max(row[1], x);
      deposit.rows.set(z, row);
      deposit.left = Math.min(deposit.left, x);
      deposit.right = Math.max(deposit.right, x);
      deposit.top = Math.min(deposit.top, z);
      deposit.bottom = Math.max(deposit.bottom, z);
      if (Math.max(deposit.right - deposit.left, deposit.bottom - deposit.top) * cell > radius * 6) {
        return new Map(spots.map(({ id }) => [id, 'metalmap']));
      }
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const next = index + dz * width + dx;
          if (!raster[next] || labels[next]) continue;
          labels[next] = label;
          queue[length++] = next;
        }
      }
    }
  }

  const associations = new Map();
  for (const [id, indices] of spotCells) {
    const groups = [...new Set(indices.map(index => labels[index]))];
    associations.set(id, groups);
    for (const group of groups) deposits[group].spots++;
  }
  for (const [id, groups] of associations) {
    if (!groups.length) continue;
    const results = groups.map(group => {
      const deposit = deposits[group];
      deposit.check ??= checkDeposit(deposit, map, radius, elevationAt);
      return deposit.check;
    });
    const result = results.includes('uncovered') ? 'uncovered' : groups.length > 1 ? 'split' :
      deposits[groups[0]].spots > 1 ? 'joined' : results[0];
    checks.set(id, result);
  }
  return checks;
}
