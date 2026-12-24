export const ANCHORS = {
  center: [.5, .5], nw: [0, 0], ne: [1, 0], sw: [0, 1], se: [1, 1],
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function withSize(map, width, depth) {
  const worldX = width * map.sizeUnit, worldZ = depth * map.sizeUnit;
  return { ...map, width, depth, worldX, worldZ, cellsX: worldX / map.heightStep, cellsZ: worldZ / map.heightStep };
}

export function resizeLayout(map, spots, width, depth, anchor) {
  const next = withSize(map, width, depth);
  const [ax, az] = ANCHORS[anchor];
  const dx = (next.worldX - map.worldX) * ax, dz = (next.worldZ - map.worldZ) * az;
  const inside = (x, z) => x >= 0 && x < next.worldX && z >= 0 && z < next.worldZ;
  const shifted = spots.map(spot => ({ ...spot, x: spot.x + dx, z: spot.z + dz }))
    .filter(spot => inside(spot.x, spot.z));
  const shiftedStarts = map.starts.map(([x, z]) => [x + dx, z + dz]);
  const inset = 64;
  const cropped = shiftedStarts.map(([x, z]) => !inside(x, z));
  next.starts = shiftedStarts.map(([x, z], i) => cropped[i] ? [
    clamp(x, inset, next.worldX - inset), clamp(z, inset, next.worldZ - inset),
  ] : [x, z]);
  const distance = ([x, z], [otherX, otherZ]) => Math.hypot(x - otherX, z - otherZ);
  if (next.starts.length >= 2 && (cropped[0] || cropped[1]) && distance(next.starts[0], next.starts[1]) < inset * 2) {
    const index = cropped[1] ? 1 : 0;
    const reference = next.starts[1 - index];
    const corners = [[inset, inset], [inset, next.worldZ - inset],
      [next.worldX - inset, inset], [next.worldX - inset, next.worldZ - inset]];
    next.starts[index] = corners.reduce((best, point) => distance(point, reference) > distance(best, reference) ? point : best);
  }
  const occupied = new Set(next.starts.filter((_, i) => !cropped[i]).map(point => point.join(',')));
  next.starts = next.starts.map(([x, z], i) => {
    if (!cropped[i]) return [x, z];
    while (occupied.has(`${x},${z}`)) {
      x = (x + 1) % next.worldX;
      if (x === 0) z = (z + 1) % next.worldZ;
    }
    occupied.add(`${x},${z}`);
    return [x, z];
  });

  const [ox, oz, left, top, right, bottom] = map.textureSource;
  const sx = dx / map.heightStep, sz = dz / map.heightStep;
  const x = ox - sx, z = oz - sz;
  const minX = clamp(x, left, right), minZ = clamp(z, top, bottom);
  const maxX = clamp(x + next.cellsX - 1, left, right), maxZ = clamp(z + next.cellsZ - 1, top, bottom);
  next.textureSource = [clamp(x, minX - next.cellsX, maxX + 1), clamp(z, minZ - next.cellsZ, maxZ + 1),
    minX, minZ, maxX, maxZ];
  if (map.contentSource) {
    const [oldX, oldZ, left, top, right, bottom] = map.contentSource;
    const shiftX = oldX + sx, shiftZ = oldZ + sz;
    const x0 = Math.max(left, -shiftX), z0 = Math.max(top, -shiftZ);
    const x1 = Math.min(right, next.cellsX - shiftX), z1 = Math.min(bottom, next.cellsZ - shiftZ);
    next.contentSource = x0 < x1 && z0 < z1 ? [shiftX, shiftZ, x0, z0, x1, z1] : [0, 0, 0, 0, 0, 0];
  }
  return { map: next, spots: shifted, sx, sz, croppedStarts: cropped.filter(Boolean).length };
}

export function resizeHeights(samples, old, next, sx, sz) {
  const stride = next.cellsX + 1, oldStride = old.cellsX + 1;
  const heights = new Uint16Array(stride * (next.cellsZ + 1));
  for (let z = 0; z <= next.cellsZ; z++) {
    const sourceRow = clamp(z - sz, 0, old.cellsZ) * oldStride;
    const targetRow = z * stride;
    for (let x = 0; x <= next.cellsX; x++) heights[targetRow + x] = samples[sourceRow + clamp(x - sx, 0, old.cellsX)];
  }
  return heights;
}

export function resizeColors(samples, old, next, sx, sz, preserveAlpha = false) {
  return projectColors(samples, {
    ...next, textureSource: [-sx, -sz, 0, 0, old.cellsX - 1, old.cellsZ - 1],
  }, old.cellsX, preserveAlpha);
}

export function resizeMask(mask, old, next, sx, sz) {
  const resized = new Uint8Array(next.cellsX * next.cellsZ);
  for (let z = 0; z < next.cellsZ; z++) {
    const sourceRow = clamp(z - sz, 0, old.cellsZ - 1) * old.cellsX;
    const targetRow = z * next.cellsX;
    for (let x = 0; x < next.cellsX; x++) {
      resized[targetRow + x] = mask[sourceRow + clamp(x - sx, 0, old.cellsX - 1)];
    }
  }
  return resized;
}

export function projectColors(base, map, originalWidth, preserveAlpha = false) {
  const [ox, oz, left, top, right, bottom] = map.textureSource;
  const colors = new Uint8ClampedArray(map.cellsX * map.cellsZ * 4);
  for (let z = 0; z < map.cellsZ; z++) {
    const sourceRow = clamp(z + oz, top, bottom) * originalWidth;
    for (let x = 0; x < map.cellsX; x++) {
      const source = (sourceRow + clamp(x + ox, left, right)) * 4;
      const target = (z * map.cellsX + x) * 4;
      colors[target] = base[source];
      colors[target + 1] = base[source + 1];
      colors[target + 2] = base[source + 2];
      colors[target + 3] = preserveAlpha ? base[source + 3] : 255;
    }
  }
  return colors;
}

export function openProjects() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('bar-map-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const TEXTURE_LIBRARY_KEY = 'texture-library/v1';

export function collectTextureRecipes(db, readRecipe) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('projects', 'readonly');
    const recipes = {};
    const request = transaction.objectStore('projects').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      for (const [id, texture] of Object.entries(cursor.value?.customTextures ?? {})) {
        const recipe = readRecipe(id, texture);
        if (recipe && !Object.hasOwn(recipes, id)) recipes[id] = recipe;
      }
      cursor.continue();
    };
    transaction.oncomplete = () => resolve(recipes);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function projectDraft(db, value, key = 'kiesbecken-v0.1', libraryEntry) {
  return new Promise((resolve, reject) => {
    const updating = value !== undefined;
    const transaction = db.transaction('projects', updating ? 'readwrite' : 'readonly');
    const store = transaction.objectStore('projects');
    let result;
    const request = typeof value === 'function' || !updating ? store.get(key) : store.put(value, key);
    request.onsuccess = () => {
      result = request.result;
      if (typeof value === 'function') {
        result = value(result);
        store.put(result, key);
      }
    };
    if (libraryEntry) {
      const library = store.get(TEXTURE_LIBRARY_KEY);
      library.onsuccess = () => {
        const current = library.result ?? {};
        const changes = typeof libraryEntry === 'function' ? libraryEntry(current) :
          Object.fromEntries(Object.entries(libraryEntry).filter(([id]) => current[id] !== null));
        result = { ...current, ...changes };
        store.put(result, TEXTURE_LIBRARY_KEY);
      };
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error);
  });
}
