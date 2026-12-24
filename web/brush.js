import { t } from './i18n.js';
export const BRUSHES = {
  raise: { label: t('Anheben'), color: '#b5f6c6' },
  lower: { label: t('Absenken'), color: '#f6ae91' },
  smooth: { label: t('Glätten'), color: '#b1d6ff' },
  texture: { label: t('Textur'), color: '#f2d89b' },
  level: { label: t('Nivellieren'), color: '#dcc4ff' },
  'slope-mask': { label: t('Felsmaske malen'), color: '#a5dcff' },
  'slope-erase': { label: t('Felsmaske radieren'), color: '#edb4f7' },
  'beach-mask': { label: t('Strand zulassen'), color: '#e8cb85' },
  'beach-erase': { label: t('Strand aussparen'), color: '#edb4f7' },
};

function broadFalloff(distance, radius, core) {
  return falloffWeight(distance, radius, Math.max(core, .54));
}

function clusterRelief(lobes, background, shoulder, distance = Math.hypot) {
  return (x, z) => {
    let peak = 0;
    for (const [cx, cz, width, depth, height] of lobes) {
      const offset = distance((x - cx) / width, (z - cz) / depth);
      peak = Math.max(peak, height * falloffWeight(offset, 1, shoulder));
    }
    return background + (1 - background) * peak;
  };
}

function hexDistance(x, z) {
  const width = Math.abs(x);
  return Math.max(width, .5 * width + Math.sqrt(.75) * Math.abs(z));
}

export const BRUSH_SHAPES = {
  round: { label: t('Rund') },
  square: { label: t('Quadrat'), edge: (x, z) => Math.SQRT1_2 / Math.max(Math.abs(x), Math.abs(z)) },
  diamond: { label: t('Raute'), edge: (x, z) => 1 / (Math.abs(x) + Math.abs(z)) },
  oval: { label: 'Oval', edge: (x, z) => 1 / Math.hypot(x, z / .55) },
  ridge: { label: t('Grat'), spacing: .17, edge: (x, z) => 1 / Math.hypot(x, z / .30) },
  mountain: {
    label: t('Gebirge'), spacing: .22,
    edge(x, z) {
      const angle = Math.atan2(z, x);
      return .76 + .12 * Math.cos(3 * angle + .4) + .08 * Math.cos(5 * angle - 1) + .04 * Math.cos(8 * angle + .8);
    },
    relief(x, z) {
      return .66 + .21 * Math.cos(11 * x + 3 * z + 1) + .13 * Math.cos(16 * z - 4 * x);
    },
  },
  crater: {
    label: t('Krater'), spacing: .19,
    edge(x, z) {
      const angle = Math.atan2(z, x);
      return .88 + .07 * Math.cos(3 * angle) + .05 * Math.sin(5 * angle + .4);
    },
    falloff(distance) {
      return falloffWeight(Math.abs(distance - .60), .40, .075);
    },
  },
  terraces: {
    label: t('Felsstufen'),
    edge(x, z) {
      const angle = Math.atan2(z, x);
      return .86 + .08 * Math.cos(4 * angle + .5) + .06 * Math.sin(7 * angle);
    },
    falloff(distance) {
      return .30 * falloffWeight(distance, 1, .84) +
        .34 * falloffWeight(distance, .69, .60) +
        .36 * falloffWeight(distance, .38, .31);
    },
  },
  gullies: {
    label: t('Rinnen'), spacing: .17,
    edge: (x, z) => 1 / Math.hypot(x, z / .66),
    relief(x, z) {
      const wave = .5 + .5 * Math.cos(23 * z + 3.2 * Math.sin(5.2 * x) + 2 * x);
      return .18 + .82 * wave ** 2;
    },
  },
  spire: {
    label: t('Felsnadel'),
    edge(x, z) {
      const angle = Math.atan2(z, x);
      return .85 + .09 * Math.cos(3 * angle) + .06 * Math.sin(4 * angle + .5);
    },
    falloff(distance, radius, core) {
      return .34 * falloffWeight(distance, radius, core) + .66 * falloffWeight(distance, .37, core * .37);
    },
  },
  mesa: {
    label: t('Tafelberg'),
    edge(x, z) {
      const angle = Math.atan2(z, x);
      return .85 + .08 * Math.cos(3 * angle + 1) + .04 * Math.sin(7 * angle) + .03 * Math.cos(11 * angle);
    },
    falloff: (distance, radius) => falloffWeight(distance, radius, .70),
  },
  twinPeaks: {
    label: t('Doppelgipfel'), spacing: .23,
    edge: (x, z) => 1 / Math.hypot(x, z / .65),
    falloff: broadFalloff,
    relief: clusterRelief([
      [-.34, -.07, .42, .39, 1],
      [ .34,  .04, .38, .32, .82],
    ], .20, .09),
  },
  scree: {
    label: t('Geröllfeld'), spacing: .22,
    edge: () => 1,
    falloff: broadFalloff,
    relief: clusterRelief([
      [-.56, -.34, .18, .16, .63],
      [-.23, -.45, .22, .18, .82],
      [ .24, -.51, .16, .19, .74],
      [ .57, -.23, .19, .17, .86],
      [-.57,  .15, .16, .22, .74],
      [-.12,  .02, .25, .20, 1],
      [ .24,  .17, .17, .15, .62],
      [ .51,  .36, .22, .18, .92],
      [-.39,  .48, .23, .16, .85],
      [ .01,  .55, .19, .21, .71],
    ], .07, .10),
  },
  crescentDune: {
    label: t('Sicheldüne'), spacing: .20,
    edge: (x, z) => 1 / Math.hypot(x, z / .78),
    falloff: broadFalloff,
    relief(x, z) {
      const ridge = .23 - .96 * x ** 2 + .06 * x;
      const offset = z - ridge;
      return falloffWeight(Math.abs(offset), offset > 0 ? .13 : .34, .026);
    },
  },
  alluvialFan: {
    label: t('Schuttfächer'), spacing: .22,
    edge: () => 1,
    falloff: broadFalloff,
    relief(x, z) {
      const apex = x + .77;
      const width = .08 + .63 * Math.max(0, apex) / 1.7;
      const centerline = .06 * x;
      const spread = falloffWeight(Math.abs(z - centerline), width, width * .27);
      const fade = falloffWeight(Math.abs(x - .13), .90, .43);
      const channels = .5 + .5 * Math.cos(22 * Math.atan2(z - centerline, apex));
      return spread * fade * (.55 + .45 * channels ** 2);
    },
  },
  escarpment: {
    label: t('Bruchkante'), spacing: .20,
    edge: (x, z) => 1 / Math.hypot(x, z / .71),
    falloff: broadFalloff,
    relief(x, z) {
      const edge = .07 * Math.sin(7 * x) + .04 * Math.sin(17 * x + 1);
      return falloffWeight(Math.max(0, z - edge + .10), .17, 0);
    },
  },
  crossFissures: {
    label: t('Spaltenkreuz'),
    edge(x, z) {
      const angle = Math.atan2(z, x);
      return .87 + .08 * Math.cos(5 * angle + .5) + .05 * Math.sin(8 * angle);
    },
    falloff: broadFalloff,
    relief(x, z) {
      const first = Math.abs(z - .41 * x + .045 * Math.sin(13 * x));
      const second = Math.abs(x + .62 * z + .055 * Math.sin(14 * z + .5));
      const crack = Math.max(falloffWeight(first, .115, .022), falloffWeight(second, .13, .035));
      return 1 - .92 * crack;
    },
  },
  lavaTongue: {
    label: t('Lavazunge'), spacing: .17,
    edge: (x, z) => 1 / Math.hypot(x, z / .79),
    falloff: broadFalloff,
    relief(x, z) {
      const channel = .29 * Math.sin(4 * x) + .07 * Math.sin(8 * x + .5);
      const width = .12 + .10 * (x + 1);
      return falloffWeight(Math.abs(z - channel), width, width * .41) * (.83 + .17 * Math.cos(15 * x));
    },
  },
  basalt: {
    label: t('Basaltsäulen'), spacing: .23,
    edge: () => 1,
    falloff: broadFalloff,
    relief: clusterRelief([
      [ .00,  .00, .29, .31, 1],
      [-.32, -.19, .24, .26, .76],
      [ .30, -.21, .20, .27, .88],
      [-.36,  .26, .23, .24, .63],
      [ .29,  .27, .23, .22, .74],
      [ .01,  .49, .20, .23, .49],
    ], .14, .54, hexDistance),
  },
};

export const BRUSH_LIBRARY_KEY = 'brush-library/v1';
export const LEVEL_BRUSH_CORE = .35;

export function createBrushPath(start, distance) {
  const samples = [{ x: start.x, z: start.z, along: 0 }];
  let first = 0;
  let heading = null;
  return point => {
    const previous = samples.at(-1);
    const moved = Math.hypot(point.x - previous.x, point.z - previous.z);
    if (!moved) return heading;
    const along = previous.along + moved;
    samples.push({ x: point.x, z: point.z, along });
    const behind = along - distance;
    if (behind < 0) return heading;
    while (samples[first + 1].along <= behind) first++;
    const a = samples[first], b = samples[first + 1];
    const fraction = (behind - a.along) / (b.along - a.along);
    const dx = point.x - (a.x + (b.x - a.x) * fraction);
    const dz = point.z - (a.z + (b.z - a.z) * fraction);
    if (first >= 128) {
      samples.splice(0, first);
      first = 0;
    }
    if (Math.hypot(dx, dz) < .001) return heading;
    const next = Math.atan2(dz, dx) * 180 / Math.PI;
    if (heading === null) heading = next;
    else {
      // Take the short turn and limit abrupt flips when the path doubles back.
      const turn = (next - heading + 540) % 360 - 180;
      const limit = 180 * moved / Math.min(distance, 32);
      heading = (heading + Math.max(-limit, Math.min(limit, turn)) + 540) % 360 - 180;
    }
    return heading;
  };
}

export async function readBrushPng(file) {
  const header = new DataView(await file.slice(0, 24).arrayBuffer());
  if (header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) {
    throw new Error(t('Wähle eine gültige PNG-Datei für die Pinselform.'));
  }
  const sourceWidth = header.getUint32(16), sourceHeight = header.getUint32(20);
  if (!sourceWidth || !sourceHeight || sourceWidth > 8192 || sourceHeight > 8192 ||
      sourceWidth * sourceHeight > 16 * 1024 * 1024 || file.size > 64 * 1024 * 1024) {
    throw new Error(t('Die PNG-Pinselform ist zu groß. Verwende höchstens 16 Megapixel und 8192 Pixel pro Seite.'));
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new Error(t('Die PNG-Pinselform konnte nicht gelesen werden.'));
  });
  try {
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.max(1, Math.round(image.width * scale));
    const height = canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    const mask = Uint8Array.from({ length: width * height }, (_, i) => {
      const offset = i * 4;
      const gray = .2126 * data[offset] + .7152 * data[offset + 1] + .0722 * data[offset + 2];
      return Math.round(gray * data[offset + 3] / 255);
    });
    if (!mask.some(Boolean)) throw new Error(t('Die PNG-Pinselform enthält keine wirksamen hellen Stellen.'));
    return { label: (file.name.replace(/\.png$/i, '').trim() || t('Eigene Pinselform')).slice(0, 80), width, height, mask };
  } finally {
    image.close();
  }
}

function bitmapBrush({ width, height, mask }) {
  const halfX = width / Math.hypot(width, height), halfZ = height / Math.hypot(width, height);
  return {
    sample(x, z) {
      if (Math.abs(x) > halfX || Math.abs(z) > halfZ) return 0;
      const sx = (x / halfX + 1) * .5 * (width - 1), sz = (z / halfZ + 1) * .5 * (height - 1);
      const column = Math.floor(sx), row = Math.floor(sz);
      const base = row * width + column;
      const right = column < width - 1 ? 1 : 0, below = row < height - 1 ? width : 0;
      const top = mask[base] + (mask[base + right] - mask[base]) * (sx - column);
      const bottom = mask[base + below] + (mask[base + below + right] - mask[base + below]) * (sx - column);
      return (top + (bottom - top) * (sz - row)) / 255;
    },
    // Sample all four corners exactly, even for narrow images.
    outline(angle) {
      const segment = angle * 2 / Math.PI;
      const fraction = Math.min(4, segment);
      if (fraction <= 1) return [halfX, (2 * fraction - 1) * halfZ];
      if (fraction <= 2) return [(3 - 2 * fraction) * halfX, halfZ];
      if (fraction <= 3) return [-halfX, (5 - 2 * fraction) * halfZ];
      return [(2 * fraction - 7) * halfX, -halfZ];
    },
  };
}

export function createBrushStamp(center, radius, shape, rotation, contrast = 100) {
  const profile = typeof shape === 'string' ? BRUSH_SHAPES[shape] : shape;
  const { edge, relief, mask, falloff = falloffWeight } = profile;
  const exponent = contrast / 100;
  // Keep the black, gray and white points fixed while adjusting the midtones on each side.
  const adjust = contrast === 100 ? weight => weight : weight => weight < .5
    ? .5 * (2 * weight) ** exponent
    : 1 - .5 * (2 * (1 - weight)) ** exponent;
  if (!edge && !mask) {
    return {
      ...center,
      weight: (x, z, core = 0) => adjust(brushWeight(x, z, center, radius, radius * core)),
    };
  }
  const bitmap = mask ? bitmapBrush(profile) : null;
  const { x, z, turn = 0, flips = 0 } = center;
  const angle = (rotation + turn) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const flipX = flips & 1 ? -1 : 1, flipZ = flips & 2 ? -1 : 1;
  // Transform the local brush axes with the same reflection or rotation as its center.
  const ux = cos * flipX, uz = sin * flipZ;
  const vx = -sin * flipX, vz = cos * flipZ;
  return {
    ...center,
    weight(worldX, worldZ, core = 0) {
      const dx = (worldX - x) / radius, dz = (worldZ - z) / radius;
      if (bitmap) return adjust(bitmap.sample(dx * ux + dz * uz, dx * vx + dz * vz));
      const distance = Math.hypot(dx, dz);
      if (distance >= 1) return 0;
      const localX = dx * ux + dz * uz, localZ = dx * vx + dz * vz;
      const extent = distance ? edge(localX / distance, localZ / distance) : 1;
      return adjust(falloff(distance / extent, 1, core) * (relief ? relief(localX, localZ) : 1));
    },
    outline(angle) {
      const [ax, az] = bitmap ? bitmap.outline(angle) : [Math.cos(angle), Math.sin(angle)];
      const length = radius * (bitmap ? 1 : edge(ax, az));
      return [x + length * (ax * ux + az * vx), z + length * (ax * uz + az * vz)];
    },
  };
}

export function brushThumbnail(profile) {
  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const image = context.createImageData(size, size);
  const stamp = createBrushStamp({ x: size / 2, z: size / 2 }, size / 2 - 2, profile, 0);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const value = 14 + 236 * stamp.weight(x + .5, z + .5);
      const offset = (z * size + x) * 4;
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = value;
      image.data[offset + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL('image/png');
}

export function decodeHeights(bytes, count) {
  if (bytes.byteLength !== count * 2) throw new Error(t('Das Höhenraster ist unvollständig.'));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint16Array.from({ length: count }, (_, index) => view.getUint16(index * 2, true));
}

export function encodeHeights(heights) {
  const bytes = new Uint8Array(heights.length * 2);
  const view = new DataView(bytes.buffer);
  heights.forEach((value, index) => view.setUint16(index * 2, value, true));
  return encodeBytes(bytes);
}

export function heightExtents(heights, { minHeight, maxHeight }) {
  let low = 65535, high = 0;
  for (const sample of heights) {
    low = Math.min(low, sample);
    high = Math.max(high, sample);
  }
  const scale = (maxHeight - minHeight) / 65535;
  return [minHeight + low * scale, minHeight + high * scale];
}

export function remapHeights(heights, previous, next) {
  const oldScale = (previous.maxHeight - previous.minHeight) / 65535;
  const newScale = 65535 / (next.maxHeight - next.minHeight);
  const offset = previous.minHeight - next.minHeight;
  return Uint16Array.from(heights, sample => Math.max(0, Math.min(65535,
    Math.round((offset + sample * oldScale) * newScale))));
}

export function encodeBytes(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function combineBounds(first, second) {
  if (!first || !second) return first ?? second;
  return {
    x0: Math.min(first.x0, second.x0), z0: Math.min(first.z0, second.z0),
    x1: Math.max(first.x1, second.x1), z1: Math.max(first.z1, second.z1),
  };
}

export function brushBounds(map, point, radius, perPixel = false) {
  const { cellsX, cellsZ, heightStep: step } = map;
  const offset = perPixel ? .5 : 0;
  const limit = perPixel ? 1 : 0;
  return {
    x0: Math.max(0, Math.ceil((point.x - radius) / step - offset)),
    z0: Math.max(0, Math.ceil((point.z - radius) / step - offset)),
    x1: Math.min(cellsX - limit, Math.floor((point.x + radius) / step - offset)),
    z1: Math.min(cellsZ - limit, Math.floor((point.z + radius) / step - offset)),
  };
}

export function rampLayout(start, end, {
  width, startWidthPercent = 100, endWidthPercent = 100, hardness, startBlend, endBlend,
  noiseEnabled, noiseStrength = 0, noiseScale = 128, noiseContrast = 100,
}, transform = null) {
  const dx = end.x - start.x, dz = end.z - start.z;
  const length = Math.hypot(dx, dz);
  if (!length) return null;
  const ux = dx / length, uz = dz / length;
  const startHalfWidth = width / 2 * (startWidthPercent / 100);
  const endHalfWidth = width / 2 * (endWidthPercent / 100);
  const shoulderRatio = 1 - hardness / 100;
  const amplitude = noiseEnabled && noiseContrast > 0 ? noiseStrength : 0;
  const pointAt = (along, side) => [
    start.x + ux * along - uz * side,
    start.z + uz * along + ux * side,
  ];
  const weightAt = (along, side, paintSample) => {
    const fraction = Math.max(0, Math.min(1, along / length));
    const halfWidth = startHalfWidth + (endHalfWidth - startHalfWidth) * fraction;
    const shoulder = halfWidth * shoulderRatio;
    const distance = Math.abs(side);
    const endDistance = Math.max(0, -along, along - length);
    const blend = along < 0 ? startBlend : endBlend;
    if (endDistance > (blend ? blend + amplitude : 0) || distance > halfWidth + shoulder + amplitude) return 0;
    if (!endDistance && distance <= Math.max(halfWidth * .25, halfWidth - amplitude)) {
      if (paintSample) paintSample.transition = 0;
      return 1;
    }
    const displacement = amplitude ? amplitude * splineEdgeNoise(
      start.x + ux * along - uz * side, start.z + uz * along + ux * side, noiseScale, noiseContrast, transform,
    ) : 0;
    const sideDistance = distance - Math.max(-halfWidth * .75, displacement);
    // Keep both height anchors in place while varying the length of the blend beyond them.
    const localBlend = blend ? Math.max(blend * .25, blend + displacement) : 0;
    if (endDistance > localBlend || sideDistance > halfWidth + shoulder) return 0;
    const lateral = sideDistance <= halfWidth ? 1 : falloffWeight(sideDistance - halfWidth, shoulder, 0);
    const longitudinal = endDistance ? falloffWeight(endDistance, localBlend, 0) : 1;
    if (paintSample) {
      const sideProgress = sideDistance > halfWidth && shoulder ? (sideDistance - halfWidth) / shoulder : 0;
      const endProgress = endDistance ? endDistance / localBlend : 0;
      paintSample.transition = transitionMix(Math.max(sideProgress, endProgress));
    }
    return lateral * longitudinal;
  };
  return { length, ux, uz, startHalfWidth, endHalfWidth, shoulderRatio, startBlend, endBlend, amplitude, pointAt, weightAt };
}

export function rampOutline(layout, includeTransition = false, padding = 0) {
  const { length, startHalfWidth, endHalfWidth, shoulderRatio, startBlend, endBlend, pointAt } = layout;
  const shoulder = includeTransition ? shoulderRatio : 0;
  const start = startHalfWidth + startHalfWidth * shoulder + padding;
  const end = endHalfWidth + endHalfWidth * shoulder + padding;
  const stations = [[0, start], [length, end]];
  if (includeTransition && startBlend) stations.unshift([-startBlend - padding, start]);
  if (includeTransition && endBlend) stations.push([length + endBlend + padding, end]);
  return [
    ...stations.map(([along, side]) => pointAt(along, -side)),
    ...stations.reverse().map(([along, side]) => pointAt(along, side)),
  ];
}

export function rampBounds({ cellsX, cellsZ, heightStep: step }, layout, perPixel = false) {
  const corners = rampOutline(layout, true, layout.amplitude);
  const xs = corners.map(([x]) => x), zs = corners.map(([, z]) => z);
  const offset = perPixel ? .5 : 0;
  const limit = perPixel ? 1 : 0;
  return {
    x0: Math.max(0, Math.ceil(Math.min(...xs) / step - offset)),
    z0: Math.max(0, Math.ceil(Math.min(...zs) / step - offset)),
    x1: Math.min(cellsX - limit, Math.floor(Math.max(...xs) / step - offset)),
    z1: Math.min(cellsZ - limit, Math.floor(Math.max(...zs) / step - offset)),
  };
}

// Choose the strongest copy at each sample so overlapping copies never apply a stroke twice.
function visitTerrainCopies(map, items, sample, visit, perPixel) {
  if (items.length === 1) return sample(items[0], visit);
  const stride = map.cellsX + (perPixel ? 0 : 1);
  const coverage = new Map();
  let bounds = null;
  for (const item of items) {
    bounds = combineBounds(bounds, sample(item, (x, z, weight, profile, transition) => {
      const index = z * stride + x;
      if (weight > (coverage.get(index)?.weight ?? 0)) coverage.set(index, { weight, profile, transition });
    }));
  }
  for (const [index, { weight, profile, transition }] of coverage) {
    visit(index % stride, Math.floor(index / stride), weight, profile, transition);
  }
  return bounds;
}

export function visitRampCoverage(map, ramps, visit, perPixel = false) {
  return visitTerrainCopies(map, ramps, ({ start, layout }, sample) => {
    const { heightStep: step } = map;
    const { length, ux, uz, weightAt } = layout;
    const offset = perPixel ? .5 : 0;
    const paintSample = perPixel ? { transition: 0 } : null;
    const bounds = rampBounds(map, layout, perPixel);
    if (bounds.x1 < bounds.x0 || bounds.z1 < bounds.z0) return null;
    for (let z = bounds.z0; z <= bounds.z1; z++) {
      const dz = (z + offset) * step - start.z;
      for (let x = bounds.x0; x <= bounds.x1; x++) {
        const dx = (x + offset) * step - start.x;
        const along = dx * ux + dz * uz;
        const side = dz * ux - dx * uz;
        const weight = weightAt(along, side, paintSample);
        if (!weight) continue;
        sample(x, z, weight, Math.max(0, Math.min(1, along / length)), paintSample?.transition ?? 0);
      }
    }
    return bounds;
  }, visit, perPixel);
}

export function sculptRamp(heights, map, start, end, layout, ramps = [{ start, layout }]) {
  const { cellsX, minHeight, maxHeight } = map;
  const gain = 65535 / (maxHeight - minHeight);
  const first = (start.height - minHeight) * gain;
  const rise = (end.height - start.height) * gain;
  const stride = cellsX + 1;
  const before = new Map();
  const bounds = visitRampCoverage(map, ramps, (x, z, weight, fraction) => {
    const target = first + rise * fraction;
    const index = z * stride + x, current = heights[index];
    const next = Math.max(0, Math.min(65535, Math.round(current + (target - current) * weight)));
    if (next === current) return;
    before.set(index, current);
    heights[index] = next;
  });
  return { before, bounds: before.size ? bounds : null };
}

function segmentDistanceSquared(x, z, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = dx * dx + dz * dz;
  const t = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / length)) : 0;
  return (x - a.x - t * dx) ** 2 + (z - a.z - t * dz) ** 2;
}

export function splineControl(knots, index, side, manual = true) {
  const knot = knots[index];
  if (manual && knot[side]) return knot[side];
  const left = knots[index - 1], right = knots[index + 1];
  const a = left ?? knot, b = right ?? knot;
  const dx = b.x - a.x, dz = b.z - a.z;
  const reach = Math.min(left ? Math.hypot(knot.x - left.x, knot.z - left.z) : Infinity,
    right ? Math.hypot(right.x - knot.x, right.z - knot.z) : Infinity);
  const length = Math.hypot(dx, dz);
  const scale = length ? (side === 'in' ? -1 : 1) * reach / (3 * length) : 0;
  return { x: knot.x + dx * scale, z: knot.z + dz * scale };
}

function interpolatePoint(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

function splitCubic(a, b, c, d, t) {
  const ab = interpolatePoint(a, b, t), bc = interpolatePoint(b, c, t), cd = interpolatePoint(c, d, t);
  const abc = interpolatePoint(ab, bc, t), bcd = interpolatePoint(bc, cd, t);
  return { ab, abc, point: interpolatePoint(abc, bcd, t), bcd, cd };
}

function splineWidthAt(a, b, t) {
  const first = a.widthScale ?? 1, last = b.widthScale ?? 1;
  return first + (last - first) * t * t * (3 - 2 * t);
}

function splineHeightAt(knots, segment, t) {
  const a = knots[segment], b = knots[segment + 1];
  if (!Number.isFinite(a.height) || !Number.isFinite(b.height)) return;
  const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const rise = b.height - a.height;
  if (!rise) return a.height;
  const grade = rise / length;
  // Use monotone tangents so a waypoint keeps the grade continuous without overshooting its height.
  function tangent(knot, neighbor, direction) {
    if (!Number.isFinite(neighbor?.height)) return rise;
    const adjacentLength = Math.hypot(neighbor.x - knot.x, neighbor.z - knot.z) || 1;
    const adjacent = direction * (neighbor.height - knot.height) / adjacentLength;
    if (adjacent * grade <= 0) return 0;
    const w = 2 * length + adjacentLength, v = length + 2 * adjacentLength;
    return length * (w + v) / (w / adjacent + v / grade);
  }
  const start = tangent(a, knots[segment - 1], -1), end = tangent(b, knots[segment + 2], 1);
  return a.height + rise * smooth(t) + t * (1 - t) * (start * (1 - t) - end * t);
}

export function insertSplineKnot(knots, interpolation, segment, t) {
  const a = knots[segment], d = knots[segment + 1];
  if (!a || !d || !(t > 0 && t < 1)) return knots;
  const result = knots.slice();
  const widthScale = splineWidthAt(a, d, t);
  const profile = { widthScale, height: splineHeightAt(knots, segment, t) };
  if (interpolation === 'linear') {
    result.splice(segment + 1, 0, { ...interpolatePoint(a, d, t), ...profile });
    return result;
  }
  const bezier = interpolation === 'bezier';
  const b = splineControl(knots, segment, 'out', bezier);
  const c = splineControl(knots, segment + 1, 'in', bezier);
  const { ab, abc, point, bcd, cd } = splitCubic(a, b, c, d, t);
  if (bezier) {
    const left = { ...a, out: ab }, right = { ...d, in: cd };
    // Keep auto-generated tangents on the neighboring segments as they were before the split.
    if (segment > 0) left.in = splineControl(knots, segment, 'in');
    if (segment + 2 < knots.length) right.out = splineControl(knots, segment + 1, 'out');
    result.splice(segment, 2, left, { ...point, ...profile, in: abc, out: bcd }, right);
  } else result.splice(segment + 1, 0, { ...point, ...profile });
  return result;
}

export function splinePath(knots, interpolation, tolerance, knotHeights = false, heightSamples = 32) {
  if (!knots.length) return [];
  const points = [{ ...knots[0], widthScale: knots[0].widthScale ?? 1, segment: 0, t: 0 }];
  const toleranceSquared = tolerance ** 2;
  function profileSteps(segment) {
    const a = knots[segment], b = knots[segment + 1];
    if (knotHeights) return heightSamples;
    return (a.widthScale ?? 1) !== (b.widthScale ?? 1) ? 16 : 1;
  }
  function push(point, segment, t) {
    const sample = { ...point, segment, t, widthScale: splineWidthAt(knots[segment], knots[segment + 1], t) };
    if (knotHeights) sample.height = splineHeightAt(knots, segment, t);
    points.push(sample);
  }
  function flatten(a, b, c, d, depth, segment, from, to, steps) {
    // Keep the sampled position close at the same parameter, even with collinear handles.
    const bLinear = interpolatePoint(a, d, 1 / 3), cLinear = interpolatePoint(a, d, 2 / 3);
    const error = Math.max((b.x - bLinear.x) ** 2 + (b.z - bLinear.z) ** 2,
      (c.x - cLinear.x) ** 2 + (c.z - cLinear.z) ** 2);
    if (depth >= 10 || error <= toleranceSquared && to - from <= 1 / steps) {
      push(d, segment, to);
      return;
    }
    const { ab, abc, point, bcd, cd } = splitCubic(a, b, c, d, .5);
    const t = (from + to) / 2;
    flatten(a, ab, abc, point, depth + 1, segment, from, t, steps);
    flatten(point, bcd, cd, d, depth + 1, segment, t, to, steps);
  }
  const manual = interpolation === 'bezier';
  for (let i = 1; i < knots.length; i++) {
    const steps = profileSteps(i - 1);
    if (interpolation === 'linear') {
      for (let j = 1; j <= steps; j++) push(interpolatePoint(knots[i - 1], knots[i], j / steps), i - 1, j / steps);
      continue;
    }
    flatten(knots[i - 1], splineControl(knots, i - 1, 'out', manual),
      splineControl(knots, i, 'in', manual), knots[i], 0, i - 1, 0, 1, steps);
  }
  return points;
}

export function randomAt(x, z, seed) {
  const hash = Math.imul(Math.floor(x) + seed * 97, 374761393) + Math.imul(Math.floor(z), 668265263);
  const mixed = Math.imul(hash ^ (hash >>> 13), 1274126177);
  return ((mixed ^ (mixed >>> 16)) >>> 0) / 4294967296;
}

export function smooth(t) {
  return t * t * (3 - 2 * t);
}

export function noise(x, z, seed) {
  const left = Math.floor(x), top = Math.floor(z);
  const u = smooth(x - left), v = smooth(z - top);
  const a = randomAt(left, top, seed), b = randomAt(left + 1, top, seed);
  const c = randomAt(left, top + 1, seed), d = randomAt(left + 1, top + 1, seed);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v - .5;
}

export function splineEdgeNoise(x, z, scale, contrast, transform) {
  if (transform) {
    const { x: originX, z: originZ, xx, xz, zx, zz } = transform;
    const dx = x - originX, dz = z - originZ;
    x = xx * dx + zx * dz;
    z = xz * dx + zz * dz;
  }
  x /= scale;
  z /= scale;
  const value = .72 * noise(x, z, 24) + .28 * noise(2 * x, 2 * z, 25);
  return Math.max(-1, Math.min(1, value * contrast / 50));
}

export function visitSplineCoverage(map, path, {
  width, edgeWidth, scaleEdge, noiseEnabled, noiseStrength, noiseScale, noiseContrast,
}, visit, perPixel = false, transform = null) {
  if (path.length < 2) return null;
  const { cellsX, cellsZ, heightStep: step } = map;
  const core = width / 2;
  const amplitude = noiseEnabled && noiseContrast > 0 ? noiseStrength : 0;
  const edgeAt = scale => scaleEdge ? edgeWidth * scale : edgeWidth;
  const profileRadius = scale => core * scale + edgeAt(scale) + amplitude;
  const offset = perPixel ? .5 : 0, limit = perPixel ? 1 : 0;
  function boundsFor(minX, minZ, maxX, maxZ, radius) {
    return {
      x0: Math.max(0, Math.ceil((minX - radius) / step - offset)),
      z0: Math.max(0, Math.ceil((minZ - radius) / step - offset)),
      x1: Math.min(cellsX - limit, Math.floor((maxX + radius) / step - offset)),
      z1: Math.min(cellsZ - limit, Math.floor((maxZ + radius) / step - offset)),
    };
  }
  let bounds = null;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const radius = profileRadius(Math.max(a.widthScale ?? 1, b.widthScale ?? 1));
    bounds = combineBounds(bounds, boundsFor(Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z), radius));
  }
  const stride = bounds.x1 - bounds.x0 + 1, rows = bounds.z1 - bounds.z0 + 1;
  if (stride <= 0 || rows <= 0) return null;
  // Keep the strongest coverage where parts of the spline overlap.
  const edgeProgress = new Float32Array(stride * rows).fill(Infinity);
  const variation = amplitude ? new Float32Array(stride * rows).fill(NaN) : null;
  function edgeDisplacement(index, x, z) {
    if (Number.isNaN(variation[index])) {
      variation[index] = amplitude * splineEdgeNoise((x + offset) * step, (z + offset) * step, noiseScale, noiseContrast, transform);
    }
    return variation[index];
  }
  function markSegment(a, b) {
    const dx = b.x - a.x, dz = b.z - a.z, length = dx * dx + dz * dz;
    const first = a.widthScale ?? 1, last = b.widthScale ?? 1;
    const { x0, x1, z0, z1 } = boundsFor(Math.min(a.x, b.x), Math.min(a.z, b.z),
      Math.max(a.x, b.x), Math.max(a.z, b.z), profileRadius(Math.max(first, last)));
    for (let z = z0; z <= z1; z++) {
      const pz = (z + offset) * step - a.z;
      const row = (z - bounds.z0) * stride - bounds.x0;
      for (let x = x0; x <= x1; x++) {
        const index = row + x;
        if (edgeProgress[index] === 0) continue;
        const px = (x + offset) * step - a.x;
        const t = length ? Math.max(0, Math.min(1, (px * dx + pz * dz) / length)) : 0;
        const scale = first + (last - first) * t;
        const baseCore = core * scale, localEdge = edgeAt(scale);
        const distanceSquared = (px - dx * t) ** 2 + (pz - dz * t) ** 2;
        const edge = localEdge * Math.min(1, edgeProgress[index]);
        let localCore = baseCore;
        if (variation) {
          if (distanceSquared > (baseCore + edge + amplitude) ** 2) continue;
          localCore = Math.max(baseCore * .25, baseCore + edgeDisplacement(index, x, z));
        }
        const reach = localCore + edge;
        if (distanceSquared <= reach * reach) {
          edgeProgress[index] = distanceSquared <= localCore * localCore ? 0 : (Math.sqrt(distanceSquared) - localCore) / localEdge;
        }
      }
    }
  }
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    const first = a.widthScale ?? 1, last = b.widthScale ?? 1;
    const span = Math.max(profileRadius(Math.max(first, last)), step * 8);
    const parts = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / span));
    let start = a;
    for (let part = 1; part <= parts; part++) {
      const t = part / parts;
      const end = part === parts ? b : { x: a.x + dx * t, z: a.z + dz * t, widthScale: first + (last - first) * t };
      markSegment(start, end);
      start = end;
    }
  }
  for (let z = bounds.z0; z <= bounds.z1; z++) {
    const row = (z - bounds.z0) * stride - bounds.x0;
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      const progress = edgeProgress[row + x];
      if (progress >= 1) continue;
      const weight = falloffWeight(progress, 1, 0);
      const transition = transitionMix(progress);
      if (weight) visit(x, z, weight, transition);
    }
  }
  return bounds;
}

function splineProfileSampler(path, maxBlendDistance) {
  path = path.filter((point, index) => !index || point.x !== path[index - 1].x || point.z !== path[index - 1].z);
  if (path.length === 1) return () => path[0].height;
  const segments = path.slice(1).map((b, i) => {
    const a = path[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    return { a, b, dx, dz, lengthSquared: dx * dx + dz * dz };
  });
  // A bounding box for each group of segments limits the nearest-centerline search on long splines.
  function group(start, end) {
    if (end - start <= 8) {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let i = start; i <= end; i++) {
        const { x, z } = path[i];
        x0 = Math.min(x0, x); z0 = Math.min(z0, z);
        x1 = Math.max(x1, x); z1 = Math.max(z1, z);
      }
      return { x0, z0, x1, z1, start, end };
    }
    const middle = Math.floor((start + end) / 2);
    const left = group(start, middle), right = group(middle, end);
    return { ...combineBounds(left, right), left, right };
  }
  const root = group(0, segments.length);
  return (x, z) => {
    let bestDistance = Infinity, height;
    function boxDistance({ x0, z0, x1, z1 }) {
      return Math.max(x0 - x, 0, x - x1) ** 2 + Math.max(z0 - z, 0, z - z1) ** 2;
    }
    function search(node, distance) {
      if (distance >= bestDistance) return;
      if (node.left) {
        const leftDistance = boxDistance(node.left), rightDistance = boxDistance(node.right);
        if (leftDistance <= rightDistance) {
          search(node.left, leftDistance);
          search(node.right, rightDistance);
        } else {
          search(node.right, rightDistance);
          search(node.left, leftDistance);
        }
        return;
      }
      for (let i = node.start; i < node.end; i++) {
        const { a, b, dx, dz, lengthSquared } = segments[i];
        const px = x - a.x, pz = z - a.z;
        const t = lengthSquared ? Math.max(0, Math.min(1, (px * dx + pz * dz) / lengthSquared)) : 0;
        const squared = (px - dx * t) ** 2 + (pz - dz * t) ** 2;
        if (squared < bestDistance) {
          bestDistance = squared;
          height = a.height + (b.height - a.height) * t;
        }
      }
    }
    search(root, 0);
    if (!maxBlendDistance || bestDistance === 0) return height;

    // Wide shoulders can meet around the inside of a bend. Blend distinct
    // nearest points so the height stays continuous where their influence meets.
    const nearest = Math.sqrt(bestDistance);
    const blendDistance = Math.min(maxBlendDistance, nearest * .65);
    const limitSquared = (nearest + blendDistance) ** 2;
    let sum = 0, total = 0;
    function blend(node) {
      if (boxDistance(node) >= limitSquared) return;
      if (node.left) {
        blend(node.left);
        blend(node.right);
        return;
      }
      for (let i = node.start; i < node.end; i++) {
        const { a, b, dx, dz, lengthSquared } = segments[i];
        const px = x - a.x, pz = z - a.z;
        const projection = px * dx + pz * dz;
        // A shared endpoint is a candidate only if both adjoining segments recede from the sample.
        if (projection <= 0 && i > 0) {
          const previous = segments[i - 1];
          if (px * previous.dx + pz * previous.dz < 0) continue;
        }
        if (projection >= lengthSquared && i < segments.length - 1) continue;
        const t = Math.max(0, Math.min(1, projection / lengthSquared));
        const squared = (px - dx * t) ** 2 + (pz - dz * t) ** 2;
        if (squared >= limitSquared) continue;
        const gap = Math.max(0, Math.sqrt(squared) - nearest);
        const weight = 1 - smooth(gap / blendDistance);
        sum += (a.height + (b.height - a.height) * t) * weight;
        total += weight;
      }
    }
    blend(root);
    return total ? sum / total : height;
  };
}

export function visitSplineCopies(map, copies, settings, visit, perPixel = false) {
  return visitTerrainCopies(map, copies, (copy, sample) =>
    visitSplineCoverage(map, copy.path, settings, (x, z, weight, transition) =>
      sample(x, z, weight, copy.profileAt, transition), perPixel, copy.transform),
  (x, z, weight, profileAt, transition) => visit(x, z, weight, transition, profileAt), perPixel);
}

export function sculptSpline(heights, map, path, settings, copies = [{ path }]) {
  const before = new Map();
  const fixed = settings.heightMode === 'target';
  const knotHeights = settings.heightMode === 'knots';
  if (path.length < 2 || (fixed ? !Number.isFinite(settings.targetHeight) : !knotHeights && !settings.height)) {
    return { before, bounds: null };
  }
  const scale = 65535 / (map.maxHeight - map.minHeight);
  const delta = settings.height * scale;
  const target = Math.max(0, Math.min(65535, (settings.targetHeight - map.minHeight) * scale));
  const stride = map.cellsX + 1;
  // The footprint can come from a wide section farther along the spline. Its height must still follow the nearest section.
  const blendDistance = settings.edgeWidth > 0 ? Math.max(map.heightStep * 4, settings.edgeWidth / 2) : 0;
  const profiles = knotHeights ? copies.map(copy => ({
    ...copy, profileAt: splineProfileSampler(copy.path, blendDistance),
  })) : copies;
  const bounds = visitSplineCopies(map, profiles, settings, (x, z, weight, transition, profileAt) => {
    const index = z * stride + x, current = heights[index];
    const change = profileAt ? (profileAt(x * map.heightStep, z * map.heightStep) - map.minHeight) * scale - current :
      fixed ? target - current : delta;
    const next = Math.max(0, Math.min(65535, Math.round(current + change * weight)));
    if (next === current) return;
    before.set(index, current);
    heights[index] = next;
  });
  return { before, bounds: before.size ? bounds : null };
}

export function brushWeight(x, z, point, radius, core = 0) {
  return falloffWeight(Math.hypot(x - point.x, z - point.z), radius, core);
}

function transitionMix(progress) {
  return 1 - falloffWeight(progress, .35, 0);
}

function falloffWeight(outerDistance, radius, core) {
  if (core >= radius) return Number(outerDistance < radius);
  const distance = Math.max(0, outerDistance - core);
  const falloff = Math.max(0, 1 - distance / (radius - core));
  return falloff * falloff * (3 - 2 * falloff);
}

export function createFeatureScatter({ worldX, worldZ }, existing, density) {
  const cellSize = 100 / Math.sqrt(density);
  const spacingSquared = (cellSize * .45) ** 2;
  const occupied = new Map();
  const candidates = new Map();
  const cellKey = (x, z) => `${x},${z}`;
  const cellAt = value => Math.floor(value / cellSize);

  function occupy(point) {
    const key = cellKey(cellAt(point.x), cellAt(point.z));
    if (!occupied.has(key)) occupied.set(key, []);
    occupied.get(key).push(point);
  }

  function available(point) {
    const { x, z } = point;
    if (x < 0 || z < 0 || x >= worldX || z >= worldZ) return false;
    const column = cellAt(x), row = cellAt(z);
    for (let j = row - 1; j <= row + 1; j++) {
      for (let i = column - 1; i <= column + 1; i++) {
        const nearby = occupied.get(cellKey(i, j));
        if (nearby?.some(other => (other.x - x) ** 2 + (other.z - z) ** 2 < spacingSquared)) return false;
      }
    }
    return true;
  }

  for (const point of existing) occupy(point);
  return function scatter(point, radius, limit, first = false) {
    const result = [];
    if (limit <= 0) return result;
    const right = cellAt(Math.min(worldX - 1, point.x + radius));
    const bottom = cellAt(Math.min(worldZ - 1, point.z + radius));
    for (let z = cellAt(Math.max(0, point.z - radius)); z <= bottom; z++) {
      for (let x = cellAt(Math.max(0, point.x - radius)); x <= right; x++) {
        const key = cellKey(x, z);
        if (!candidates.has(key)) {
          // Jitter one candidate per cell. Keep it stable as the brush sweeps across the cell.
          candidates.set(key, {
            x: Math.round((x + .2 + Math.random() * .6) * cellSize),
            z: Math.round((z + .2 + Math.random() * .6) * cellSize),
          });
        }
        const candidate = candidates.get(key);
        if (!candidate || (candidate.x - point.x) ** 2 + (candidate.z - point.z) ** 2 > radius ** 2) continue;
        candidates.set(key, null);
        if (!available(candidate)) continue;
        occupy(candidate);
        result.push(candidate);
        if (result.length === limit) return result;
      }
    }
    if (first && !result.length && available(point)) {
      occupy(point);
      result.push(point);
    }
    return result;
  };
}

export function paint(heights, map, point, mode, radius, strength, before, targetHeight, sampling = {}) {
  if (mode === 'level' && !Number.isFinite(targetHeight)) return null;
  const { cellsX, cellsZ, heightStep: step } = map;
  const stride = cellsX + 1;
  const bounds = brushBounds(map, point, radius);
  const { x0, z0, x1, z1 } = bounds;
  const values = sampling.values ?? (mode === 'smooth' ? heights.slice() : heights);
  const samplesPerUnit = 65535 / (map.maxHeight - map.minHeight);
  const delta = strength * samplesPerUnit;
  const target = mode === 'level' ? Math.round((targetHeight - map.minHeight) * samplesPerUnit) : null;
  const core = mode === 'level' ? LEVEL_BRUSH_CORE : 0;
  let changed = false;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const worldX = x * step, worldZ = z * step;
      const weight = point.weight ? point.weight(worldX, worldZ, core) : brushWeight(worldX, worldZ, point, radius, radius * core);
      if (weight === 0 || sampling.owns && !sampling.owns(worldX, worldZ, weight)) continue;
      const index = z * stride + x;
      const old = values[index];
      let next;
      if (mode === 'smooth') {
        let sum = 0;
        let count = 0;
        for (let dz = Math.max(0, z - 2); dz <= Math.min(cellsZ, z + 2); dz++) {
          for (let dx = Math.max(0, x - 2); dx <= Math.min(cellsX, x + 2); dx++) {
            sum += values[dz * stride + dx];
            count++;
          }
        }
        next = old + (sum / count - old) * Math.min(1, weight * strength / 16);
      } else if (mode === 'level') {
        const difference = target - old;
        const adjustment = Math.max(1, Math.round(Math.abs(difference) * weight * strength / 16));
        next = old + Math.sign(difference) * Math.min(Math.abs(difference), adjustment);
      } else {
        next = old + delta * weight * (mode === 'raise' ? 1 : -1);
      }
      next = Math.max(0, Math.min(65535, Math.round(next)));
      if (old === next) continue;
      if (!before.has(index)) before.set(index, old);
      heights[index] = next;
      sampling.changedWeights?.set(index, weight);
      changed = true;
    }
  }
  return changed ? bounds : null;
}
