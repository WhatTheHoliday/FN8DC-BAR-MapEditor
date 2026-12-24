import { t } from './i18n.js';
import { brushBounds, brushWeight, encodeBytes, noise, randomAt, smooth, visitRampCoverage, visitSplineCopies } from '/brush.js';

export const TEXTURE_TILE_CELLS = 64;
export const DEFAULT_TEXTURE_TILING = 2;

export const MATERIALS = {
  grass: { label: t('Gras'), color: '#8daa63', rgb: [97, 135, 69], detail: 0, variation: grassVariation },
  earth: { label: t('Erde'), color: '#b08561', rgb: [146, 104, 69], detail: 2, variation: earthVariation },
  sand: { label: 'Sand', color: '#debf86', rgb: [198, 168, 109], detail: 1, variation: sandVariation },
  beach: { label: t('Strandsand'), color: '#d8c49f', rgb: [213, 192, 154], detail: 1, variation: beachSandVariation },
  seabed: { label: t('Meeresgrund'), color: '#7d806e', rgb: [122, 124, 101], detail: 1, variation: seabedVariation },
  rock: { label: t('Fels'), color: '#a2aab0', rgb: [117, 121, 127], detail: 3, variation: rockVariation },
  metal: { label: t('Metall'), color: '#888d91', rgb: [103, 107, 111], detail: 3, variation: metalVariation },
};

export const DEFAULT_SLOPE_ROCK = { enabled: true, min: 25, max: 90, transition: 10, material: 'rock' };
const detailPalette = [MATERIALS.grass, MATERIALS.sand, MATERIALS.earth, MATERIALS.rock];

function detailForColor(r, g, b) {
  let detail = 3, closest = Infinity;
  for (const material of detailPalette) {
    const [red, green, blue] = material.rgb;
    const distance = ((r - g) - (red - green)) ** 2 + ((g - b) - (green - blue)) ** 2 +
      .08 * (r + g + b - red - green - blue) ** 2;
    if (distance < closest) {
      detail = material.detail;
      closest = distance;
    }
  }
  return detail;
}

// The second plane tracks the dominant material with a dedicated detail tile and its coverage.
export function detailRaster(painted, length, trackCustom, trackBase = false) {
  const size = Math.max(length * (trackBase ? 3 : trackCustom ? 2 : 1), painted?.length ?? 0);
  if (painted?.length === size) return painted;
  const raster = new Uint8ClampedArray(size);
  if (painted) raster.set(painted.subarray(0, size));
  return raster;
}

export function mapDetailRaster(weights, length, transform, transformCustom = transform) {
  const ordinary = transform(weights.subarray(0, length));
  if (weights.length === length) return ordinary;
  const mapped = new Uint8ClampedArray(ordinary.length * weights.length / length);
  mapped.set(ordinary);
  for (let offset = length; offset < weights.length; offset += length) {
    mapped.set(transformCustom(weights.subarray(offset, offset + length)), ordinary.length * offset / length);
  }
  return mapped;
}

function packDetail(weights, offset) {
  return weights[offset] | weights[offset + 1] << 8 | weights[offset + 2] << 16 | weights[offset + 3] << 24;
}

// One material and its surviving opacity, with the upper byte reserved for callers.
export function blendPaintOwner(packed, materialId, opacity) {
  const previous = packed & 65535;
  const remainder = (packed >>> 16 & 255) * (1 - opacity);
  const incoming = materialId ? 255 * opacity : 0;
  const keep = previous !== materialId && remainder > incoming;
  const coverage = Math.round(previous === materialId ? remainder + incoming : Math.max(remainder, incoming));
  const id = coverage ? (keep ? previous : materialId) : 0;
  return id | coverage << 16;
}

function blendDetail(detail, offset, channel, opacity, length, materialId = 0, trackBase = false) {
  if (!detail?.weights || !opacity) return false;
  const { weights, before } = detail;
  const old = before && packDetail(weights, offset);
  const customOffset = length + offset;
  const tracksCustom = weights.length > length;
  const oldCustom = tracksCustom ? packDetail(weights, customOffset) : 0;
  const baseOffset = 2 * length + offset;
  const tracksBase = trackBase && weights.length > 2 * length;
  const oldBase = tracksBase ? packDetail(weights, baseOffset) : undefined;
  let changed = false;
  for (let i = 0; i < 4; i++) {
    const value = weights[offset + i];
    const next = Math.round(value + ((i === channel ? 255 : 0) - value) * opacity);
    if (next === value) continue;
    weights[offset + i] = next;
    changed = true;
  }
  if (tracksCustom) {
    const neutral = Math.round((oldCustom >>> 24) * (1 - opacity));
    const packed = blendPaintOwner(oldCustom, materialId, opacity) | neutral << 24;
    if (packed !== oldCustom) {
      restoreDetailTexel(weights, customOffset, packed);
      changed = true;
    }
  }
  if (tracksBase) {
    const next = blendPaintOwner(oldBase, materialId, opacity);
    if (next !== oldBase) {
      restoreDetailTexel(weights, baseOffset, next);
      changed = true;
    }
  }
  if (changed && before && !before.has(offset)) before.set(offset, tracksCustom ? [old, oldCustom, length, oldBase] : old);
  return changed;
}

export function restoreDetailTexel(weights, offset, packed) {
  if (Array.isArray(packed)) {
    const [ordinary, custom, length, base] = packed;
    restoreDetailTexel(weights, length + offset, custom);
    if (base !== undefined) restoreDetailTexel(weights, 2 * length + offset, base);
    packed = ordinary;
  }
  for (let channel = 0; channel < 4; channel++) weights[offset + channel] = (packed >>> (channel * 8)) & 255;
}

export function makeDetailMask(painted, colors, unpainted, baseMaterial, weights, region, baseDetailId) {
  weights ??= painted?.slice() ?? new Uint8ClampedArray(colors.length);
  const length = colors.length;
  const stride = region ? region.stride * 4 : length;
  const x0 = region ? region.x0 * 4 : 0, x1 = region ? (region.x1 + 1) * 4 : length;
  const z0 = region?.z0 ?? 0, z1 = region?.z1 ?? 0;
  for (let z = z0; z <= z1; z++) {
    const start = z * stride + x0, end = z * stride + x1;
    if (painted) weights.set(painted.subarray(start, end), start);
    else weights.fill(0, start, end);
    if (weights.length > length) {
      if (painted?.length > length) weights.set(painted.subarray(length + start, length + end), length + start);
      else weights.fill(0, length + start, length + end);
    }
    for (let i = start; i < end; i += 4) {
      const neutral = weights[length + i + 3] ?? 0;
      const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3] + neutral;
      if (sum >= 255) continue;
      const useBase = sum > 0 ||
        (colors[i] === unpainted[i] && colors[i + 1] === unpainted[i + 1] && colors[i + 2] === unpainted[i + 2]);
      const base = useBase ? unpainted : colors;
      const channel = useBase && baseMaterial !== undefined ? baseMaterial : detailForColor(base[i], base[i + 1], base[i + 2]);
      const remaining = 255 - sum;
      weights[i + channel] += remaining;
      const owner = length + i;
      if (baseDetailId && useBase && weights.length > length) {
        const previousId = weights[owner] | weights[owner + 1] << 8;
        if (previousId === baseDetailId || remaining > weights[owner + 2]) {
          const coverage = previousId === baseDetailId ? remaining + weights[owner + 2] : remaining;
          weights[owner] = baseDetailId & 255;
          weights[owner + 1] = baseDetailId >>> 8;
          weights[owner + 2] = coverage;
        }
      }
    }
  }
  return weights;
}

export function normalizeDetailMask(weights, coverage) {
  for (let i = 0; i < weights.length; i += 4) {
    const sum = weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3];
    const maximum = 255 - (coverage?.[i + 3] ?? 0);
    if (!sum || sum === maximum) continue;
    let input = 0, output = 0;
    for (let channel = 0; channel < 4; channel++) {
      input += weights[i + channel];
      const next = Math.round(input * maximum / sum);
      weights[i + channel] = next - output;
      output = next;
    }
  }
}

export async function readMapImagePreview(file, map) {
  const maximum = map.maxSize * map.sizeUnit;
  const fileLimit = 8 * maximum ** 2 + 16 * 1024 ** 2;
  if (file.size > fileLimit) throw new Error(t('Das Kartenbild ist als Datei zu groß.'));

  // Read the original, oriented dimensions before allocating the small preview bitmap.
  const source = new Image();
  const url = URL.createObjectURL(file);
  let bitmap;
  try {
    await new Promise((resolve, reject) => {
      source.onload = resolve;
      source.onerror = () => reject(new Error(t('Das Kartenbild konnte nicht gelesen werden.')));
      source.src = url;
    });
    const width = source.naturalWidth, height = source.naturalHeight;
    if (!width || !height || width * height > maximum ** 2) {
      throw new Error(t`Das Kartenbild darf höchstens ${maximum * maximum} Pixel enthalten.`);
    }
    const scale = Math.min(1, map.cellsX / width, map.cellsZ / height);
    bitmap = await createImageBitmap(source, {
      resizeWidth: Math.max(1, Math.round(width * scale)),
      resizeHeight: Math.max(1, Math.round(height * scale)),
      resizeQuality: 'high',
    });
    return { width, height, rawColors: fitMapImage(bitmap, map, width, height) };
  } finally {
    bitmap?.close();
    source.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export function fitMapImage(bitmap, { cellsX, cellsZ }, sourceWidth = bitmap.width, sourceHeight = bitmap.height) {
  const canvas = document.createElement('canvas');
  canvas.width = cellsX;
  canvas.height = cellsZ;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const scale = Math.min(cellsX / sourceWidth, cellsZ / sourceHeight);
  const width = sourceWidth * scale, depth = sourceHeight * scale;
  ctx.drawImage(bitmap, (cellsX - width) / 2, (cellsZ - depth) / 2, width, depth);
  return ctx.getImageData(0, 0, cellsX, cellsZ).data;
}

export function resizeMapImage(pixels, { cellsX, cellsZ }, next, shiftX, shiftZ) {
  const resized = new Uint8ClampedArray(next.cellsX * next.cellsZ * 4);
  const x0 = Math.max(0, -shiftX), x1 = Math.min(cellsX, next.cellsX - shiftX);
  const z0 = Math.max(0, -shiftZ), z1 = Math.min(cellsZ, next.cellsZ - shiftZ);
  for (let z = z0; z < z1; z++) {
    const start = (z * cellsX + x0) * 4;
    const end = (z * cellsX + x1) * 4;
    resized.set(pixels.subarray(start, end), ((z + shiftZ) * next.cellsX + x0 + shiftX) * 4);
  }
  return resized;
}

export function createMapImageProjector(pixels, { cellsX, cellsZ, heightStep }) {
  const source = document.createElement('canvas');
  source.width = cellsX;
  source.height = cellsZ;
  source.getContext('2d').putImageData(new ImageData(pixels, cellsX, cellsZ), 0, 0);
  const canvas = document.createElement('canvas');
  canvas.width = cellsX;
  canvas.height = cellsZ;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return ({ x, z, rotation, scale }) => {
    ctx.resetTransform();
    ctx.clearRect(0, 0, cellsX, cellsZ);
    ctx.translate(cellsX / 2 + x / heightStep, cellsZ / 2 + z / heightStep);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(source, -cellsX / 2, -cellsZ / 2);
    return ctx.getImageData(0, 0, cellsX, cellsZ).data;
  };
}

export function compositeMapImage(image, underlay) {
  const colors = image.slice();
  for (let i = 0; i < colors.length; i += 4) {
    if (image[i + 3] === 255) continue;
    const opacity = image[i + 3] / 255;
    for (let channel = 0; channel < 3; channel++) {
      colors[i + channel] = image[i + channel] * opacity + underlay[i + channel] * (1 - opacity);
    }
    colors[i + 3] = 255;
  }
  return colors;
}

export async function readTextureImage(file) {
  const image = await createImageBitmap(file);
  try {
    // Sample one tile at the resolution of the terrain color grid.
    const scale = 64 / Math.max(image.width, image.height);
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.max(1, Math.round(image.width * scale));
    const height = canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    const { data: pixels } = ctx.getImageData(0, 0, width, height);
    const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const color = `rgb(${pixels[center]}, ${pixels[center + 1]}, ${pixels[center + 2]})`;
    const label = file.name.replace(/\.[^.]+$/, '').trim() || t('Eigene Textur');
    const highScale = Math.min(1, 8192 / Math.max(image.width, image.height));
    let highRes;
    if (highScale > scale) {
      canvas.width = Math.max(1, Math.round(image.width * highScale));
      canvas.height = Math.max(1, Math.round(image.height * highScale));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      highRes = { width: canvas.width, height: canvas.height, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
    }
    return { label, color, width, height, pixels, highRes };
  } finally {
    image.close();
  }
}

export const CUSTOM_DETAIL_SIZE = 128;
export const DEFAULT_CUSTOM_DETAIL_PERIOD = 128;
export const DEFAULT_CUSTOM_DETAIL_STRENGTH = 100;

export async function readDetailTexture(file) {
  const image = await createImageBitmap(file);
  try {
    const size = CUSTOM_DETAIL_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, size, size);
    const colors = context.getImageData(0, 0, size, size).data;
    const pixels = Uint8Array.from({ length: size * size }, (_, i) => {
      const offset = i * 4;
      const luminance = .2126 * colors[offset] + .7152 * colors[offset + 1] + .0722 * colors[offset + 2];
      return Math.round(128 + (luminance - 128) * colors[offset + 3] / 255);
    });
    return { label: file.name, pixels };
  } finally {
    image.close();
  }
}

export function resizeTextureTile(material, cells) {
  const scale = cells / Math.max(material.width, material.height);
  if (scale === 1) return material;
  const periodX = Math.max(1, material.width * scale);
  const periodZ = Math.max(1, material.height * scale);
  const width = Math.round(periodX);
  const height = Math.round(periodZ);

  const source = document.createElement('canvas');
  source.width = material.width;
  source.height = material.height;
  source.getContext('2d').putImageData(new ImageData(material.pixels, source.width, source.height), 0, 0);

  const tile = document.createElement('canvas');
  tile.width = width;
  tile.height = height;
  const ctx = tile.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return { ...material, width, height, periodX, periodZ, pixels: ctx.getImageData(0, 0, width, height).data };
}

export function rotateTextureMaterial(material, degrees) {
  if (degrees % 360 === 0) return material.rotation ? { ...material, rotation: null } : material;
  const radians = degrees * Math.PI / 180;
  let cos = Math.cos(radians), sin = Math.sin(radians);
  if (degrees % 90 === 0) {
    cos = Math.round(cos);
    sin = Math.round(sin);
  }
  return { ...material, rotation: { cos, sin } };
}

// Add only the scales the current paint grid can resolve. The coarse noise is
// interpolated independently, so none of these bands snaps to terrain cells.
function fineGrain(x, z, seed, resolution, sample = noise) {
  let grain = 0;
  if (resolution >= 2) grain += sample(x * 2, z * 2, seed + 100, 2) * .55;
  if (resolution >= 4) grain += sample(x * 4, z * 4, seed + 200, 4) * .34;
  if (resolution >= 8) grain += sample(x * 8, z * 8, seed + 300, 8) * .22;
  return grain;
}

const BASE_GRAIN_SIZE = 256;
const BASE_GRAIN_PRESETS = {
  grass: [1, 17], earth: [2, 19], sand: [3, 8], beach: [37, 13],
  seabed: [33, 12], rock: [4, 19], metal: [20, 36],
};

const wrapCell = (cell, period) => (cell % period + period) % period;

function periodicNoise(x, z, seed, periodX, periodZ) {
  const left = Math.floor(x), top = Math.floor(z);
  const x0 = wrapCell(left, periodX), z0 = wrapCell(top, periodZ);
  const x1 = (x0 + 1) % periodX, z1 = (z0 + 1) % periodZ;
  const u = smooth(x - left), v = smooth(z - top);
  const a = randomAt(x0, z0, seed), b = randomAt(x1, z0, seed);
  const c = randomAt(x0, z1, seed), d = randomAt(x1, z1, seed);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v - .5;
}

export function makeBaseGrain(material, step) {
  const [seed, amount] = BASE_GRAIN_PRESETS[material];
  const size = BASE_GRAIN_SIZE;
  const pixels = new Uint8Array(size * size);
  function periodicSample(x, z, seed, frequency) {
    const period = size * frequency / step;
    return periodicNoise(x, z, seed, period, period);
  }
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const grain = fineGrain((x + .5) / step - .5, (z + .5) / step - .5, seed, step, periodicSample);
      pixels[z * size + x] = Math.round(128 + amount * grain);
    }
  }
  return { size, pixels };
}

const parameter = (label, initial, min, max, step = 1) => ({ label, initial, min, max, step });
const frequency = (label, initial) => parameter(label, initial, .005, 4, .001);
const amplitude = (label, initial, min = 0, max = 180) => parameter(label, initial, min, max);
const fraction = (label, initial, min = 0, max = 1) => parameter(label, initial, min, max, .005);
const grainParameters = (initial, density = 1) => ({
  grainDensity: frequency(t('Korndichte'), density),
  grainAmount: amplitude(t('Kornstärke'), initial),
});

export const BASE_PATTERN_PARAMETERS = {
  grass: {
    broadDensity: frequency(t('Dichte der Grasflächen'), .055), broadAmount: amplitude(t('Kontrast der Grasflächen'), 43),
    patchDensity: frequency(t('Büscheldichte'), .23), patchAmount: amplitude(t('Büschelstärke'), 23),
    bladeDensity: frequency(t('Halmdichte'), 1.65), bladeAmount: amplitude(t('Feine Grashalme'), 0),
    ...grainParameters(17),
  },
  earth: {
    broadX: frequency(t('Fleckendichte X'), .09), broadZ: frequency(t('Fleckendichte Y'), .07),
    broadAmount: amplitude(t('Fleckenkontrast'), 38),
    patchX: frequency(t('Krümeldichte X'), .38), patchZ: frequency(t('Krümeldichte Y'), .31),
    patchAmount: amplitude(t('Krümelstärke'), 25),
    gritDensity: frequency(t('Kieseldichte'), 1.9), gritAmount: amplitude(t('Feine Kiesel'), 0),
    ...grainParameters(19),
  },
  sand: {
    duneDensity: frequency(t('Dünendichte'), .53),
    duneAmount: amplitude(t('Dünenhöhe'), 22), leeAmount: amplitude(t('Leeseite'), 11, -85, 85),
    leeFrequency: parameter(t('Leeseitenfrequenz'), 2, .5, 6, .05),
    leePhase: parameter(t('Leeseitenphase (rad)'), .6, -3.2, 3.2, .05),
    warpX: frequency(t('Verzerrungsdichte längs'), .045), warpZ: frequency(t('Verzerrungsdichte quer'), .065),
    warpAmount: amplitude(t('Dünenverzerrung'), 6, 0, 20),
    bendDensity: frequency(t('Krümmungsdichte'), .16), bendAmount: parameter(t('Krümmung'), 1.1, 0, 12, .05),
    rippleRatio: parameter(t('Rippeln pro Düne'), 2.45, .25, 12, .05),
    rippleJitter: frequency(t('Rippelstörungsdichte'), .13),
    rippleWarp: parameter(t('Rippelverzerrung'), 2, 0, 20, .1),
    rippleAmount: amplitude(t('Rippelhöhe'), 5), ...grainParameters(8),
  },
  beach: {
    broadX: frequency(t('Große Flecken X'), .046), broadZ: frequency(t('Große Flecken Y'), .041),
    broadAmount: amplitude(t('Kontrast großer Flecken'), 28),
    patchX: frequency(t('Kleine Flecken X'), .17), patchZ: frequency(t('Kleine Flecken Y'), .19),
    patchAmount: amplitude(t('Kontrast kleiner Flecken'), 14), ...grainParameters(13),
    shellCutoff: fraction(t('Schwelle für Muscheln'), .94), shellAmount: amplitude(t('Muschelhelligkeit'), 180, 0, 600),
    pebbleCutoff: fraction(t('Schwelle für Kiesel'), .055), pebbleAmount: amplitude(t('Kieselschatten'), 220, 0, 600),
    tintX: frequency(t('Farbfleckendichte X'), .06), tintZ: frequency(t('Farbfleckendichte Y'), .053),
    tintAmount: amplitude(t('Farbvariation'), 5, -120, 120), shellTint: fraction(t('Muschelfärbung'), .3, -1, 1),
  },
  seabed: {
    rippleDensity: frequency(t('Strömungsrippeldichte'), 1.65), warpDensity: frequency(t('Verzerrungsdichte'), .085),
    warpAmount: amplitude(t('Rippelverzerrung'), 4, 0, 20),
    bendDensity: frequency(t('Krümmungsdichte'), .19), bendAmount: parameter(t('Krümmung'), 1, 0, 12, .05),
    rippleAmount: amplitude(t('Rippelhöhe'), 5),
    rippleModDensity: frequency(t('Rippelvariation – Dichte'), .12),
    rippleMod: amplitude(t('Rippelvariation – Höhe'), 6),
    siltDensity: frequency(t('Schlickdichte'), .057), siltAmount: amplitude(t('Schlickkontrast'), 36),
    sedimentDensity: frequency(t('Sedimentdichte'), .26), sedimentAmount: amplitude(t('Sedimentkontrast'), 16),
    pebbleDensity: frequency(t('Kieseldichte'), 1), pebbleCutoff: fraction(t('Kieselschwelle'), .36, -.5, .5),
    pebbleAmount: amplitude(t('Kieselhelligkeit'), 110, 0, 600),
    tintDensity: frequency(t('Farbfleckendichte'), .04), tintAmount: amplitude(t('Farbvariation'), 12, -120, 120),
    ...grainParameters(12),
  },
  rock: {
    cellsX: frequency(t('Steindichte X'), .14), cellsZ: frequency(t('Steindichte Y'), .12),
    shearX: fraction(t('Scherung X'), .045, -.4, .4), shearZ: fraction(t('Scherung Y'), .04, -.4, .4),
    scatter: fraction(t('Zellversatz'), .6, 0, .95),
    warpX: frequency(t('Verzerrungsdichte X'), .19), warpZ: frequency(t('Verzerrungsdichte Y'), .16),
    warpAmount: parameter(t('Zellverzerrung'), .8, 0, 6, .05),
    seamWidth: parameter(t('Rissbreite'), .32, .005, 2, .005),
    seamDark: amplitude(t('Rissschatten'), 36, -120, 160),
    faceLift: amplitude(t('Flächenhelligkeit'), 51, -100, 180),
    faceAmount: amplitude(t('Farbvariation pro Stein'), 30),
    surfaceX: frequency(t('Verwitterungsdichte X'), .31), surfaceZ: frequency(t('Verwitterungsdichte Y'), .28),
    surfaceAmount: amplitude(t('Verwitterungskontrast'), 39), ...grainParameters(19),
    seamlessCracks: parameter(t('Nahtlose Risse bei Ausrichtung und Scherung 0'), 0, 0, 1),
    fractureDensity: frequency(t('Dichte der Rissvariation'), .38),
    fractureVariation: fraction(t('Variation der Risstiefe'), 0),
  },
  metal: {
    warpDensity: frequency(t('Verzerrungsdichte'), .1), warpAmount: amplitude(t('Aderverzerrung'), 7, 0, 36),
    veinX: frequency(t('Aderdichte X'), .21), veinZ: frequency(t('Aderdichte Y'), .16),
    veinTilt: fraction(t('Aderscherung'), .06, -.6, .6), veinWidth: fraction(t('Aderbreite'), .16, .005),
    veinAmount: amplitude(t('Aderhelligkeit'), 86, -120, 200),
    branchX: frequency(t('Verzweigungsdichte X'), .42), branchZ: frequency(t('Verzweigungsdichte Y'), .39),
    branchAmount: fraction(t('Verzweigungsstärke'), .32, 0, 2),
    pocketX: frequency(t('Lagerstättendichte X'), .08), pocketZ: frequency(t('Lagerstättendichte Y'), .09),
    pocketBase: fraction(t('Grundanteil der Adern'), .65, 0, 2),
    pocketAmount: fraction(t('Lagerstättenvariation'), .7, 0, 2),
    fleckDensity: frequency(t('Einschlussdichte'), 1), fleckCutoff: fraction(t('Einschlussschwelle'), .35, -.5, .5),
    fleckAmount: amplitude(t('Einschlusshelligkeit'), 85, 0, 420),
    matrixX: frequency(t('Grundgesteinsdichte X'), .15), matrixZ: frequency(t('Grundgesteinsdichte Y'), .13),
    matrixAmount: amplitude(t('Grundgesteinskontrast'), 36), ...grainParameters(15),
    oxideX: frequency(t('Oxidationsdichte X'), .18), oxideZ: frequency(t('Oxidationsdichte Y'), .19),
    oxideBias: fraction(t('Oxidationsanteil'), .12, -.5, .5),
    oxideRed: amplitude(t('Oxidation – Rot'), 35, -160, 160),
    oxideGreen: amplitude(t('Oxidation – Grün'), 14, -160, 160),
    oxideBlue: amplitude(t('Oxidation – Blau'), -18, -160, 160),
  },
  noise: {
    densityX: frequency(t('Rauschdichte X'), .12), densityZ: frequency(t('Rauschdichte Y'), .12),
    octaves: parameter(t('Oktaven'), 4, 1, 7), lacunarity: parameter(t('Frequenzfaktor'), 2, 1, 4, .05),
    persistence: fraction(t('Oktavenstärke'), .5), amount: amplitude(t('Rauschkontrast'), 72, 0, 255),
    ridges: fraction(t('Gratanteil'), 0), warpDensity: frequency(t('Verzerrungsdichte'), .08),
    warpAmount: amplitude(t('Verzerrung'), 0, 0, 40),
  },
  grid: {
    densityX: frequency(t('Rasterdichte X'), .1), densityZ: frequency(t('Rasterdichte Y'), .16),
    stagger: fraction(t('Zeilenversatz'), .5), grout: fraction(t('Fugenbreite'), .08, 0, .45),
    edge: fraction(t('Kantenweichheit'), .04, .005, .45), depth: amplitude(t('Fugenschatten'), 64, -180, 180),
    checker: amplitude(t('Wechselkontrast'), 0, -180, 180), tileAmount: amplitude(t('Variation pro Zelle'), 20),
    warpDensity: frequency(t('Verzerrungsdichte'), .08), warpAmount: amplitude(t('Verzerrung'), 0, 0, 40),
  },
  flat: {},
};

export const BASE_PATTERN_DEFAULTS = Object.fromEntries(Object.entries(BASE_PATTERN_PARAMETERS).map(([pattern, controls]) =>
  [pattern, Object.fromEntries(Object.entries(controls).map(([key, spec]) => [key, spec.initial]))]));

export const CREATOR_PATTERNS = {
  ...MATERIALS,
  noise: { label: t('Mehrstufiges Rauschen'), rgb: [122, 114, 102], detail: 2, variation: noiseVariation },
  grid: { label: t('Raster und Pflaster'), rgb: [133, 129, 121], detail: 3, variation: gridVariation },
  flat: { label: t('Uni'), rgb: [128, 128, 128], detail: 2, variation: () => 0 },
};

function grainVariation(x, z, seed, resolution, { grainDensity, grainAmount }) {
  const u = x * grainDensity, v = z * grainDensity;
  return (noise(u, v, seed) + fineGrain(u, v, seed, resolution)) * grainAmount;
}

function grassVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.grass) {
  let blades = 0;
  if (p.bladeAmount && resolution > 1) {
    const u = x * p.bladeDensity, v = z * p.bladeDensity;
    const bend = noise(x * .24, z * .31, 51);
    const first = noise(2.3 * u + .8 * v, .54 * v + bend, 52);
    const second = noise(1.7 * u - 1.3 * v, .37 * u + .61 * v + bend, 53);
    blades = (Math.max(0, first - .04) * 1.4 + second * .45 - .09) * p.bladeAmount;
  }
  return noise(x * p.broadDensity, z * p.broadDensity, 1) * p.broadAmount +
    noise(x * p.patchDensity, z * p.patchDensity, 5) * p.patchAmount + grainVariation(x, z, 1, resolution, p) + blades;
}

function earthVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.earth) {
  const grit = p.gritAmount && resolution > 1 ? noise(x * p.gritDensity, z * p.gritDensity, 54) : 0;
  const stones = Math.max(0, grit - .18) ** 2 * (p.gritAmount ?? 0);
  return noise(x * p.broadX, z * p.broadZ, 2) * p.broadAmount +
    noise(x * p.patchX, z * p.patchZ, 6) * p.patchAmount + grainVariation(x, z, 2, resolution, p) + stones;
}

function sandVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.sand) {
  const wind = x * .87 + z * .5;
  const crosswind = z * .87 - x * .5;
  const phase = wind * p.duneDensity + noise(wind * p.warpX, crosswind * p.warpZ, 3) * p.warpAmount +
    Math.sin(crosswind * p.bendDensity) * p.bendAmount;
  const dunes = Math.sin(phase) * p.duneAmount + Math.sin(p.leeFrequency * phase + p.leePhase) * p.leeAmount;
  const ripples = Math.sin(phase * p.rippleRatio + noise(x * p.rippleJitter, z * p.rippleJitter, 7) * p.rippleWarp) * p.rippleAmount;
  return dunes + ripples + grainVariation(x, z, 3, resolution, p);
}

function beachSandVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.beach) {
  const patches = noise(x * p.broadX, z * p.broadZ, 35) * p.broadAmount + noise(x * p.patchX, z * p.patchZ, 36) * p.patchAmount;
  const sample = noise(x * p.grainDensity, z * p.grainDensity, 37) + .5;
  const shells = Math.max(0, sample - p.shellCutoff) * p.shellAmount;
  const pebbles = Math.max(0, p.pebbleCutoff - sample) * p.pebbleAmount;
  const tint = noise(x * p.tintX, z * p.tintZ, 38) * p.tintAmount;
  const light = patches + grainVariation(x, z, 37, resolution, p) + shells - pebbles;
  return [light + tint, light, light - tint + shells * p.shellTint];
}

function seabedVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.seabed) {
  const across = x * .58 + z * .81;
  const along = x * .81 - z * .58;
  const phase = across * p.rippleDensity + noise(x * p.warpDensity, z * p.warpDensity, 29) * p.warpAmount +
    Math.sin(along * p.bendDensity) * p.bendAmount;
  const ripple = Math.sin(phase) * (p.rippleAmount + p.rippleMod * (noise(x * p.rippleModDensity, z * p.rippleModDensity, 30) + .5));
  const sediment = noise(x * p.siltDensity, z * p.siltDensity, 31) * p.siltAmount +
    noise(x * p.sedimentDensity, z * p.sedimentDensity, 32) * p.sedimentAmount;
  const pebble = Math.max(0, noise(x * p.pebbleDensity, z * p.pebbleDensity, 33) - p.pebbleCutoff) * p.pebbleAmount;
  const tint = noise(x * p.tintDensity, z * p.tintDensity, 34) * p.tintAmount;
  const shade = sediment + ripple + pebble + fineGrain(x * p.grainDensity, z * p.grainDensity, 33, resolution) * p.grainAmount;
  return [shade - tint, shade + tint, shade + tint * .6];
}

export function tileRockSampler(p, width, height) {
  const columns = Math.max(1, Math.round(width * p.cellsX));
  const rows = Math.max(1, Math.round(height * p.cellsZ));
  function field(freqX, freqZ, seed) {
    const nx = Math.max(1, Math.round(width * freqX)), nz = Math.max(1, Math.round(height * freqZ));
    return (x, z) => periodicNoise(x / width * nx, z / height * nz, seed, nx, nz);
  }
  const warpX = field(p.warpX, p.warpX, 4), warpZ = field(p.warpZ, p.warpZ, 8);
  const surface = field(p.surfaceX, p.surfaceZ, 12);
  const fractures = p.fractureVariation && field(p.fractureDensity, p.fractureDensity, 55);
  const grain = field(p.grainDensity, p.grainDensity, 4);
  const grain2 = field(2 * p.grainDensity, 2 * p.grainDensity, 104);
  const grain4 = field(4 * p.grainDensity, 4 * p.grainDensity, 204);
  const grain8 = field(8 * p.grainDensity, 8 * p.grainDensity, 304);
  return (x, z, resolution) => {
    const u = x / width * columns + warpX(x, z) * p.warpAmount;
    const v = z / height * rows + warpZ(x, z) * p.warpAmount;
    const fine = resolution > 1 ? .55 * grain2(x, z) + .34 * grain4(x, z) + .22 * grain8(x, z) : 0;
    const relief = surface(x, z) * p.surfaceAmount + (grain(x, z) + fine) * p.grainAmount;
    const wear = fractures ? fractureWear(fractures(x, z), p.fractureVariation) : 0;
    return shadeRock(u, v, p, relief, wear, columns, rows);
  };
}

function rockVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.rock) {
  const u = x * p.cellsX + z * p.shearX + noise(x * p.warpX, z * p.warpX, 4) * p.warpAmount;
  const v = z * p.cellsZ - x * p.shearZ + noise(x * p.warpZ, z * p.warpZ, 8) * p.warpAmount;
  const surface = noise(x * p.surfaceX, z * p.surfaceZ, 12) * p.surfaceAmount + grainVariation(x, z, 4, resolution, p);
  const wear = p.fractureVariation ? fractureWear(noise(x * p.fractureDensity, z * p.fractureDensity, 55), p.fractureVariation) : 0;
  return shadeRock(u, v, p, surface, wear);
}

function fractureWear(value, amount) {
  return smooth(Math.max(0, Math.min(1, .5 + 2.2 * value))) * amount;
}

function shadeRock(u, v, p, surface, wear, columns, rows) {
  const left = Math.floor(u), top = Math.floor(v), inset = (1 - p.scatter) / 2;
  let closest = Infinity, next = Infinity, face = 0;
  for (let row = top - 1; row <= top + 1; row++) {
    for (let col = left - 1; col <= left + 1; col++) {
      const sampleX = columns ? wrapCell(col, columns) : col;
      const sampleZ = rows ? wrapCell(row, rows) : row;
      const dx = col + inset + randomAt(sampleX, sampleZ, 9) * p.scatter - u;
      const dz = row + inset + randomAt(sampleX, sampleZ, 10) * p.scatter - v;
      const distance = dx * dx + dz * dz;
      if (distance < closest) {
        next = closest;
        closest = distance;
        face = randomAt(sampleX, sampleZ, 11) - .5;
      } else {
        next = Math.min(next, distance);
      }
    }
  }
  const seam = smooth(Math.min(1, (next - closest) / p.seamWidth));
  return (seam + (1 - seam) * wear) * (p.faceLift + face * p.faceAmount + surface) - p.seamDark;
}

function metalVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.metal) {
  const u = x + noise(x * p.warpDensity, z * p.warpDensity, 13) * p.warpAmount;
  const v = z + noise(x * p.warpDensity, z * p.warpDensity, 14) * p.warpAmount;
  const contour = noise(u * p.veinX + v * p.veinTilt, v * p.veinZ, 15) + noise(u * p.branchX, v * p.branchZ, 16) * p.branchAmount;
  const pockets = p.pocketBase + noise(x * p.pocketX, z * p.pocketZ, 17) * p.pocketAmount;
  const vein = smooth(Math.max(0, 1 - Math.abs(contour) / p.veinWidth)) * Math.max(0, pockets);
  const flecks = Math.max(0, noise(x * p.fleckDensity, z * p.fleckDensity, 18) - p.fleckCutoff) * p.fleckAmount;
  const grain = noise(x * p.matrixX, z * p.matrixZ, 19) * p.matrixAmount + grainVariation(x, z, 20, resolution, p);
  const tone = grain + vein * p.veinAmount + flecks;
  const oxidation = Math.max(0, noise(u * p.oxideX, v * p.oxideZ, 21) + p.oxideBias) * Math.max(0, 1 - vein);
  return [tone + oxidation * p.oxideRed, tone + oxidation * p.oxideGreen, tone + oxidation * p.oxideBlue];
}

function noiseVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.noise) {
  let u = (x + noise(x * p.warpDensity, z * p.warpDensity, 42) * p.warpAmount) * p.densityX;
  let v = (z + noise(x * p.warpDensity, z * p.warpDensity, 43) * p.warpAmount) * p.densityZ;
  let tone = 0, amplitude = 1, weight = 0;
  for (let octave = 0; octave < p.octaves; octave++) {
    const value = noise(u, v, 47 + octave);
    const ridge = .5 - 2 * Math.abs(value);
    tone += (value + (ridge - value) * p.ridges) * amplitude;
    weight += amplitude;
    u *= p.lacunarity;
    v *= p.lacunarity;
    amplitude *= p.persistence;
  }
  return tone / weight * p.amount;
}

function gridVariation(x, z, resolution, p = BASE_PATTERN_DEFAULTS.grid) {
  const v = (z + noise(x * p.warpDensity, z * p.warpDensity, 48) * p.warpAmount) * p.densityZ;
  const row = Math.floor(v);
  const u = (x + noise(x * p.warpDensity, z * p.warpDensity, 49) * p.warpAmount) * p.densityX + (row & 1) * p.stagger;
  const col = Math.floor(u);
  const edge = Math.min(u - col, col + 1 - u, v - row, row + 1 - v);
  const face = smooth(Math.min(1, Math.max(0, (edge - p.grout) / p.edge)));
  const tone = (randomAt(col, row, 50) - .5) * p.tileAmount + ((col + row & 1) - .5) * p.checker;
  return tone * face - p.depth * (1 - face);
}

function accumulateOpacity(detail, offset, opacity) {
  const coverage = detail?.coverage;
  if (!coverage) return;
  const index = offset / 4;
  coverage[index] += (255 - coverage[index]) * opacity;
}

function blendMaterial(target, base, offset, x, z, material, opacity, detail, trackBase = false) {
  if (detail?.automation) {
    const index = offset + detail.layer;
    const mask = detail.automation;
    mask[index] += (255 - mask[index]) * opacity;
  }
  if (material.pixels) {
    const index = textureSampleIndex(material, x, z);
    const weight = opacity * material.pixels[index + 3] / 255;
    accumulateOpacity(detail, offset, weight);
    for (let channel = 0; channel < 3; channel++) {
      const value = base[offset + channel];
      target[offset + channel] = value + (material.pixels[index + channel] - value) * weight;
    }
    return detail && blendDetail(detail, offset,
      material.detail ?? detailForColor(material.pixels[index], material.pixels[index + 1], material.pixels[index + 2]),
      weight, target.length, material.detailId, trackBase);
  }
  if (material.rotation) {
    const { cos, sin } = material.rotation;
    const u = x + .5, v = z + .5;
    x = u * cos + v * sin - .5;
    z = v * cos - u * sin - .5;
  }
  accumulateOpacity(detail, offset, opacity);
  const pigment = material.variation(x, z);
  for (let channel = 0; channel < 3; channel++) {
    const value = base[offset + channel];
    const variation = typeof pigment === 'number' ? pigment : pigment[channel];
    target[offset + channel] = value + (material.rgb[channel] + variation - value) * opacity;
  }
  return blendDetail(detail, offset, material.detail, opacity, target.length, 0, trackBase);
}

function textureSampleIndex(material, x, z) {
  if (material.rotation) {
    // Sample the inverse rotation of the texel center.
    const { cos, sin } = material.rotation;
    const u = x + .5, v = z + .5;
    x = u * cos + v * sin - .5;
    z = v * cos - u * sin - .5;
  }
  const column = tileSample(x, material.width, material.periodX);
  const row = tileSample(z, material.height, material.periodZ);
  return (row * material.width + column) * 4;
}

export function groundMaterialSampler(material, period, degrees, step, resolution = 1) {
  const source = material.highRes ?? material;
  const scale = period / Math.max(source.width, source.height) / step;
  const tile = rotateTextureMaterial({ ...source, periodX: source.width * scale, periodZ: source.height * scale }, degrees);
  if (tile.pixels) return (worldX, worldZ, rgba) => {
    const index = textureSampleIndex(tile, worldX / step - .5, worldZ / step - .5);
    for (let channel = 0; channel < 4; channel++) rgba[channel] = tile.pixels[index + channel];
  };
  const { cos = 1, sin = 0 } = tile.rotation ?? {};
  return (worldX, worldZ, rgba) => {
    const x = (worldX * cos + worldZ * sin) / step - .5;
    const z = (worldZ * cos - worldX * sin) / step - .5;
    const variation = tile.variation(x, z, resolution);
    for (let channel = 0; channel < 3; channel++) {
      rgba[channel] = tile.rgb[channel] + (typeof variation === 'number' ? variation : variation[channel]);
    }
    rgba[3] = 255;
  };
}

function materialAlpha(material, x, z) {
  return material.pixels ? material.pixels[textureSampleIndex(material, x, z) + 3] / 255 : 1;
}

function tileSample(cell, samples, period = samples) {
  const remainder = (cell + .5) % period;
  const wrapped = remainder < 0 ? remainder + period : remainder;
  return Math.min(samples - 1, Math.floor(wrapped / period * samples));
}

export function makeGroundColors({ cellsX, cellsZ }, material) {
  const colors = new Uint8ClampedArray(cellsX * cellsZ * 4);
  for (let z = 0; z < cellsZ; z++) {
    for (let x = 0; x < cellsX; x++) {
      const offset = (z * cellsX + x) * 4;
      blendMaterial(colors, colors, offset, x, z, material, 1);
      colors[offset + 3] = 255;
    }
  }
  return colors;
}

function irregularRadius(point, radius, irregularity) {
  const rotation = point.x * .013 + point.z * .027;
  const cos = Math.cos(rotation), sin = Math.sin(rotation);
  const seedX = point.x * .017, seedZ = point.z * .017;
  return (x, z) => {
    const dx = x - point.x, dz = z - point.z;
    const distance = Math.hypot(dx, dz);
    if (!distance) return radius;
    const u = dx / distance, v = dz / distance;
    const lateral = u * sin - v * cos;
    const roughness = noise(seedX + u * 2.7, seedZ + v * 2.7, 22) + .5;
    const inset = .32 * lateral ** 2 + .34 * roughness;
    return radius * (1 - inset * irregularity / 100);
  };
}

function paintTexel(colors, offset, x, z, material, opacity, before, detail, detailOnly) {
  const r = colors[offset], g = colors[offset + 1], b = colors[offset + 2];
  const detailChanged = blendMaterial(colors, colors, offset, x, z, material, opacity, detail, !detailOnly);
  if (detailOnly) {
    colors[offset] = r;
    colors[offset + 1] = g;
    colors[offset + 2] = b;
    return detailChanged;
  }
  if (!detailChanged && r === colors[offset] && g === colors[offset + 1] && b === colors[offset + 2]) return false;
  if (before && !before.has(offset)) before.set(offset, (r << 16) | (g << 8) | b);
  return true;
}

export function paintOwnerCoverage(owners, offset, id) {
  return owners && (owners[offset] | owners[offset + 1] << 8) === id ? owners[offset + 2] : 0;
}

export function repaintTextureColors(colors, detail, unpainted, { cellsX }, oldMaterial, newMaterial) {
  const length = colors.length;
  if (!detail || detail.length <= length) return colors;
  const legacy = detail.length === 2 * length;
  const plane = (legacy ? 1 : 2) * length;
  let result;
  for (let i = 0; i < length; i += 4) {
    const coverage = paintOwnerCoverage(detail, plane + i, oldMaterial.detailId);
    if (!coverage) continue;
    if (legacy && colors[i] === unpainted[i] && colors[i + 1] === unpainted[i + 1] && colors[i + 2] === unpainted[i + 2]) continue;
    const x = i / 4 % cellsX, z = Math.floor(i / 4 / cellsX);
    const previous = textureSampleIndex(oldMaterial, x, z), next = textureSampleIndex(newMaterial, x, z);
    const opaque = coverage === 255 || coverage >= 250 &&
      colors[i] === oldMaterial.pixels[previous] && colors[i + 1] === oldMaterial.pixels[previous + 1] &&
      colors[i + 2] === oldMaterial.pixels[previous + 2];
    result ??= colors.slice();
    for (let channel = 0; channel < 3; channel++) {
      result[i + channel] = opaque ? newMaterial.pixels[next + channel] :
        colors[i + channel] + (newMaterial.pixels[next + channel] - oldMaterial.pixels[previous + channel]) * coverage / 255;
    }
  }
  return result ?? colors;
}

export function paintTexture(colors, map, point, radius, strength, material, before, {
  bounds = brushBounds(map, point, radius, true), owns, detail, detailOnly = false, hardness = 0, irregularity = 0,
} = {}) {
  const { x0, z0, x1, z1 } = bounds;
  const { heightStep: step, cellsX } = map;
  const localRadius = irregularity ? irregularRadius(point, radius, irregularity) : null;
  let changed = false;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const worldX = (x + .5) * step, worldZ = (z + .5) * step;
      const extent = localRadius ? localRadius(worldX, worldZ) : radius;
      const weight = point.weight ? point.weight(worldX, worldZ) :
        brushWeight(worldX, worldZ, point, extent, extent * hardness / 100);
      if (!weight || owns && !owns(worldX, worldZ, weight)) continue;
      const opacity = Math.min(1, weight * strength / 16);
      const offset = (z * cellsX + x) * 4;
      if (paintTexel(colors, offset, x, z, material, opacity, before, detail, detailOnly)) changed = true;
    }
  }
  return changed ? bounds : null;
}

export function paintTextureMask(mask, map, point, radius, strength, erase, before, owns) {
  const bounds = brushBounds(map, point, radius, true);
  const { x0, z0, x1, z1 } = bounds;
  const { heightStep: step, cellsX } = map;
  const goal = erase ? 0 : 255;
  let changed = false;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const index = z * cellsX + x;
      const worldX = (x + .5) * step, worldZ = (z + .5) * step;
      const weight = point.weight ? point.weight(worldX, worldZ) : brushWeight(worldX, worldZ, point, radius);
      if (!weight || owns && !owns(worldX, worldZ, weight)) continue;
      if (paintSlopeTexel(mask, index, Math.min(1, weight * strength / 16), goal, before)) changed = true;
    }
  }
  return changed ? bounds : null;
}

function paintSlopeTexel(mask, index, opacity, goal, before) {
  const old = mask[index];
  const next = Math.round(old + (goal - old) * opacity);
  if (next === old) return false;
  if (before && !before.has(index)) before.set(index, old);
  mask[index] = next;
  return true;
}

export function affectedTexels({ cellsX, cellsZ }, bounds) {
  // A changed vertex also influences the texels in the preceding row and column.
  return {
    x0: bounds ? Math.max(0, bounds.x0 - 1) : 0,
    z0: bounds ? Math.max(0, bounds.z0 - 1) : 0,
    x1: bounds ? Math.min(cellsX - 1, bounds.x1) : cellsX - 1,
    z1: bounds ? Math.min(cellsZ - 1, bounds.z1) : cellsZ - 1,
  };
}

function visitProjectionTexels(map, heights, next, bounds, visit) {
  const { x0, z0, x1, z1 } = affectedTexels(map, bounds);
  const stride = map.cellsX + 1;
  const changed = index => heights[index] !== next[index];
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const vertex = z * stride + x;
      // Weight vertices by their contribution to the two terrain triangles.
      const coverage = changed(vertex) + 2 * changed(vertex + 1) +
        2 * changed(vertex + stride) + changed(vertex + stride + 1);
      if (coverage) visit(z * map.cellsX + x, x, z, coverage / 6);
    }
  }
}

export function paintProjectionTexture(colors, map, heights, next, bounds, material, before, detail) {
  visitProjectionTexels(map, heights, next, bounds, (index, x, z, opacity) => {
    paintTexel(colors, index * 4, x, z, material, opacity, before, detail);
  });
}

export function paintTerrainBrushTexture(colors, { cellsX, cellsZ }, changedWeights, material, strength, before, detail) {
  const stride = cellsX + 1;
  const coverage = new Map();
  const add = (index, weight) => coverage.set(index, (coverage.get(index) ?? 0) + weight);
  for (const [vertex, weight] of changedWeights) {
    const x = vertex % stride, z = Math.floor(vertex / stride);
    const cell = z * cellsX + x;
    // Distribute each changed vertex across its adjacent terrain triangles.
    if (x < cellsX && z < cellsZ) add(cell, weight);
    if (x > 0 && z < cellsZ) add(cell - 1, 2 * weight);
    if (x < cellsX && z > 0) add(cell - cellsX, 2 * weight);
    if (x > 0 && z > 0) add(cell - cellsX - 1, weight);
  }
  for (const [index, weight] of coverage) {
    paintTexel(colors, index * 4, index % cellsX, Math.floor(index / cellsX), material, Math.min(1, weight * strength / (6 * 16)),
      before, detail);
  }
}

function paintShapeTexel(colors, index, x, z, opacity, transition, { main, edge }, before, detail, groundCoverage) {
  const edgeOpacity = edge ? opacity * transition : 0;
  const edgeWeight = edgeOpacity ? edgeOpacity * materialAlpha(edge, x, z) : 0;
  const mainWeight = main ? opacity * (edge ? 1 - transition : 1) : 0;
  if (mainWeight || edgeOpacity) groundCoverage.set(index, [mainWeight, edgeOpacity]);
  if (mainWeight) {
    // Compensate for the layer drawn on top to retain the intended mix.
    paintTexel(colors, index * 4, x, z, main, mainWeight / (1 - edgeWeight), before, detail, true);
  }
  if (edgeOpacity) paintTexel(colors, index * 4, x, z, edge, edgeOpacity, before, detail, true);
  return edgeWeight || mainWeight && materialAlpha(main, x, z);
}

export function paintRampTexture(colors, map, ramps, pigments, before, detail, groundCoverage) {
  const bounds = visitRampCoverage(map, ramps, (x, z, opacity, _profile, transition) => {
    paintShapeTexel(colors, z * map.cellsX + x, x, z, opacity, transition, pigments, before, detail, groundCoverage);
  }, true);
  return groundCoverage.size ? bounds : null;
}

export function paintSplineTexture(colors, map, path, settings, pigments, before, detailWeights, mask, copies, groundCoverage, prepared) {
  const detail = { weights: detailWeights, before: before.detail };
  function apply(index, opacity, transition) {
    const x = index % map.cellsX, z = Math.floor(index / map.cellsX);
    if (paintShapeTexel(colors, index, x, z, opacity, transition, pigments, before.colors, detail, groundCoverage)) {
      paintSlopeTexel(mask, index, 1, 0, before.slope);
    }
  }
  let bounds;
  if (prepared) {
    const { footprint, paintBounds } = prepared;
    for (let i = 0; i < footprint.length; i += 3) apply(footprint[i], footprint[i + 1], footprint[i + 2]);
    bounds = paintBounds;
  } else {
    bounds = visitSplineCopies(map, copies, settings, (x, z, opacity, transition) =>
      apply(z * map.cellsX + x, opacity, transition), true);
  }
  return groundCoverage.size || before.slope.size ? bounds : null;
}

export function paintProjectionSlopeMask(mask, map, heights, next, bounds, before) {
  visitProjectionTexels(map, heights, next, bounds, index => {
    paintSlopeTexel(mask, index, 1, 0, before);
  });
}

export function applyMexTexture(target, map, spots, { radius, strength, hardness, irregularity }, material, bounds, detail) {
  const area = affectedTexels(map, bounds);
  for (const spot of spots) {
    const stamp = brushBounds(map, spot, radius, true);
    if (stamp.x0 > area.x1 || stamp.x1 < area.x0 || stamp.z0 > area.z1 || stamp.z1 < area.z0) continue;
    const clipped = bounds ? {
      x0: Math.max(area.x0, stamp.x0), z0: Math.max(area.z0, stamp.z0),
      x1: Math.min(area.x1, stamp.x1), z1: Math.min(area.z1, stamp.z1),
    } : stamp;
    paintTexture(target, map, spot, radius, strength, material, undefined, { bounds: clipped, detail, hardness, irregularity });
  }
}

const RADIANS_PER_DEGREE = Math.PI / 180;
const slopeAtAngle = angle => angle >= 90 ? Infinity : Math.tan(angle * RADIANS_PER_DEGREE) ** 2;

function texelSlopeSquared(a, b, c, d, scale) {
  const dx = (b + d - a - c) * scale;
  const dz = (c + d - a - b) * scale;
  return dx * dx + dz * dz;
}

export function applySlopeRock(base, target, heights, map, rule, bounds = null, mask = null, material = MATERIALS.rock, detail) {
  if (!rule.enabled && !bounds) {
    target.set(base);
    return;
  }
  const { cellsX, heightStep, minHeight, maxHeight } = map;
  const { x0, z0, x1, z1 } = affectedTexels(map, bounds);
  const stride = cellsX + 1;
  const slopeScale = (maxHeight - minHeight) / (65535 * 2 * heightStep);
  const min = slopeAtAngle(rule.min), max = slopeAtAngle(rule.max);
  const lower = rule.min - rule.transition <= 0 ? -Infinity : slopeAtAngle(rule.min - rule.transition);
  const upper = slopeAtAngle(Math.min(90, rule.max + rule.transition));
  for (let z = z0; z <= z1; z++) {
    const start = (z * cellsX + x0) * 4;
    const end = (z * cellsX + x1 + 1) * 4;
    target.set(base.subarray(start, end), start);
    if (!rule.enabled) continue;
    for (let x = x0; x <= x1; x++) {
      const index = z * cellsX + x;
      const coverage = mask ? mask[index] / 255 : 1;
      if (!coverage) continue;
      const i = z * stride + x;
      const a = heights[i], b = heights[i + 1], c = heights[i + stride], d = heights[i + stride + 1];
      const slope = texelSlopeSquared(a, b, c, d, slopeScale);
      let opacity = 1;
      if (slope < min || slope > max) {
        if (!rule.transition || slope <= lower || slope >= upper) continue;
        const angle = Math.atan(Math.sqrt(slope)) / RADIANS_PER_DEGREE;
        const edgeDistance = Math.max(rule.min - angle, angle - rule.max, 0);
        const feather = Math.max(0, 1 - edgeDistance / rule.transition);
        opacity = feather * feather * (3 - 2 * feather);
      }
      blendMaterial(target, base, index * 4, x, z, material, opacity * coverage, detail);
    }
  }
}

export const DEFAULT_BEACH = Object.freeze({
  enabled: true, material: 'beach', land: 120, water: 112, transition: 100, strength: 100, maxSlope: 35, slopeTransition: 10,
  maxHeight: 45, seabedEnabled: true, seabedMaterial: 'seabed',
});

export function beachAffectedBounds(map, bounds, beach) {
  if (!bounds || !beach.enabled || !beach.strength) return bounds;
  const padding = Math.ceil(Math.max(beach.land, beach.water) / map.heightStep) + 1;
  return {
    x0: Math.max(0, bounds.x0 - padding), z0: Math.max(0, bounds.z0 - padding),
    x1: Math.min(map.cellsX, bounds.x1 + padding), z1: Math.min(map.cellsZ, bounds.z1 + padding),
  };
}

function beachSlopeMask(rule, slopeScale) {
  const maxSlope = rule.maxSlope ?? DEFAULT_BEACH.maxSlope;
  const transition = Math.min(maxSlope, rule.slopeTransition ?? DEFAULT_BEACH.slopeTransition);
  const steepest = slopeAtAngle(maxSlope), fadeStart = slopeAtAngle(maxSlope - transition);
  return (a, b, c, d) => {
    const slope = texelSlopeSquared(a, b, c, d, slopeScale);
    if (slope > steepest) return 0;
    return transition && slope > fadeStart ?
      smooth(Math.max(0, (maxSlope - Math.atan(Math.sqrt(slope)) / RADIANS_PER_DEGREE) / transition)) : 1;
  };
}

// Pack terrain data into the same RGBA plane used by the water-level preview.
export function updateSculptPreview(pixels, heights, map, waterLevel, slopeMask, beachMask, area, active) {
  const { cellsX, heightStep, minHeight, maxHeight } = map;
  const stride = cellsX + 1, scale = (maxHeight - minHeight) / 65535;
  const water = (waterLevel - minHeight) / scale;
  const slopeScale = scale / (2 * heightStep);
  for (let z = area.z0; z <= area.z1; z++) {
    for (let x = area.x0; x <= area.x1; x++) {
      const cell = z * cellsX + x, vertex = z * stride + x;
      const a = heights[vertex], b = heights[vertex + 1], c = heights[vertex + stride], d = heights[vertex + stride + 1];
      const average = Math.round((a + b + c + d) / 4);
      const offset = cell * 4;
      pixels[offset] = average & 255;
      pixels[offset + 1] = average >>> 8;
      const angle = active ? Math.atan(Math.sqrt(texelSlopeSquared(a, b, c, d, slopeScale))) / RADIANS_PER_DEGREE : 0;
      pixels[offset + 2] = active ? 128 + Math.round(angle * 127 / 90) : 0;
      const coast = Math.min(a, b, c, d) < water && Math.max(a, b, c, d) >= water;
      const rock = active ? Math.round((slopeMask?.[cell] ?? 255) * 7 / 255) : 0;
      const shore = active ? Math.round((beachMask?.[cell] ?? 255) * 7 / 255) : 0;
      pixels[offset + 3] = (coast ? 64 : 0) + rock * 8 + shore;
    }
  }
}

// Pack the water-independent data once for a water-level gesture.
export function waterPreviewSurface(heights, { cellsX, cellsZ, heightStep, minHeight, maxHeight }, rule, mask) {
  const scale = (maxHeight - minHeight) / 65535;
  const slopeOpacity = beachSlopeMask(rule, scale / (2 * heightStep));
  const stride = cellsX + 1;
  const pixels = new Uint8ClampedArray(cellsX * cellsZ * 4);
  let low = 65535, high = 0;
  for (let z = 0; z < cellsZ; z++) {
    for (let x = 0; x < cellsX; x++) {
      const index = z * cellsX + x, vertex = z * stride + x;
      const a = heights[vertex], b = heights[vertex + 1], c = heights[vertex + stride], d = heights[vertex + stride + 1];
      const min = Math.min(a, b, c, d), max = Math.max(a, b, c, d);
      low = Math.min(low, min);
      high = Math.max(high, max);
      const average = Math.round((a + b + c + d) / 4);
      const offset = index * 4;
      pixels[offset] = average & 255;
      pixels[offset + 1] = average >>> 8;
      pixels[offset + 2] = slopeOpacity(a, b, c, d) * (mask?.[index] ?? 255);
      pixels[offset + 3] = 4 * scale * Math.max(average - min, max - average);
    }
  }
  return { pixels, low: minHeight + low * scale, high: minHeight + high * scale };
}

export function applySeabedTexture(target, heights, map, rule, waterLevel, bounds = null, pigment = MATERIALS.seabed, detail, mask = null) {
  const { cellsX, heightStep, minHeight, maxHeight } = map;
  if (!rule.enabled || !rule.seabedEnabled || !rule.strength || waterLevel <= minHeight) return;
  const { x0, z0, x1, z1 } = affectedTexels(map, bounds);
  const heightScale = (maxHeight - minHeight) / 65535;
  const water = (waterLevel - minHeight) / heightScale;
  const slopeOpacity = beachSlopeMask(rule, heightScale / (2 * heightStep));
  const stride = cellsX + 1;
  const feather = heightStep * 2;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const index = z * cellsX + x;
      const coverage = mask ? mask[index] / 255 : 1;
      if (!coverage) continue;
      const i = z * stride + x;
      const a = heights[i], b = heights[i + 1], c = heights[i + stride], d = heights[i + stride + 1];
      const depth = (water - (a + b + c + d) / 4) * heightScale;
      if (depth <= 0) continue;
      const opacity = Math.min(1, smooth(Math.min(1, depth / feather)) * slopeOpacity(a, b, c, d) * coverage * rule.strength / 100);
      if (opacity) blendMaterial(target, target, index * 4, x, z, pigment, opacity, detail);
    }
  }
}

export function applyBeachTexture(target, heights, map, rule, waterLevel, bounds = null, pigment = MATERIALS.beach, detail, mask = null) {
  const { cellsX, cellsZ, heightStep, minHeight, maxHeight } = map;
  const reach = Math.max(rule.land, rule.water);
  if (!rule.enabled || !rule.strength || !reach || waterLevel <= minHeight || waterLevel > maxHeight) return;
  const area = affectedTexels(map, bounds);
  const padding = Math.ceil(reach / heightStep);
  const left = Math.max(0, area.x0 - padding), right = Math.min(cellsX - 1, area.x1 + padding);
  const top = Math.max(0, area.z0 - padding), bottom = Math.min(cellsZ - 1, area.z1 + padding);
  const width = right - left + 1, depth = bottom - top + 1, stride = cellsX + 1;
  const heightScale = (maxHeight - minHeight) / 65535;
  const water = (waterLevel - minHeight) / heightScale;
  const slopeOpacity = beachSlopeMask(rule, heightScale / (2 * heightStep));
  const heightLimit = rule.maxHeight ?? Infinity;
  const heightTransition = Math.min(heightLimit, rule.transition);
  const horizontal = new Float32Array(width * depth);
  let hasCoast = false;
  // Start at cells crossed by the waterline and find the nearest crossing along each row.
  for (let z = 0; z < depth; z++) {
    const row = z * width, terrain = (z + top) * stride + left;
    let shore = -Infinity;
    for (let x = 0; x < width; x++) {
      const i = terrain + x;
      const a = heights[i], b = heights[i + 1], c = heights[i + stride], d = heights[i + stride + 1];
      if (Math.min(a, b, c, d) < water && Math.max(a, b, c, d) >= water) {
        shore = x;
        hasCoast = true;
      }
      horizontal[row + x] = (x - shore) ** 2;
    }
    shore = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (horizontal[row + x] === 0) shore = x;
      horizontal[row + x] = Math.min(horizontal[row + x], (x - shore) ** 2);
    }
  }
  if (!hasCoast) return;

  // The lower envelope of squared distances adds the vertical distance without a search per texel.
  const rows = new Int32Array(depth);
  const edges = new Float64Array(depth + 1);
  for (let x = area.x0; x <= area.x1; x++) {
    const column = x - left;
    let last = -1;
    for (let z = 0; z < depth; z++) {
      const value = horizontal[z * width + column];
      if (!Number.isFinite(value)) continue;
      let edge = -Infinity;
      while (last >= 0) {
        const previous = rows[last];
        edge = (value - horizontal[previous * width + column] + z * z - previous * previous) / (2 * (z - previous));
        if (edge > edges[last]) break;
        last--;
      }
      rows[++last] = z;
      edges[last] = last === 0 ? -Infinity : edge;
    }
    if (last < 0) continue;
    edges[last + 1] = Infinity;
    let nearest = 0;
    for (let z = area.z0; z <= area.z1; z++) {
      const row = z - top;
      while (edges[nearest + 1] < row) nearest++;
      const index = z * cellsX + x;
      const coverage = mask ? mask[index] / 255 : 1;
      if (!coverage) continue;
      const seed = rows[nearest];
      const distance = Math.sqrt(horizontal[seed * width + column] + (row - seed) ** 2) * heightStep;
      const i = z * stride + x;
      const a = heights[i], b = heights[i + 1], c = heights[i + stride], d = heights[i + stride + 1];
      const relativeHeight = ((a + b + c + d) / 4 - water) * heightScale;
      if (relativeHeight > heightLimit) continue;
      const extent = relativeHeight < 0 ? rule.water : rule.land;
      if (!extent || distance >= extent) continue;
      const angleBlend = slopeOpacity(a, b, c, d);
      if (!angleBlend) continue;
      const shoreBlend = rule.transition ? smooth(Math.min(1, (extent - distance) / rule.transition)) : 1;
      const heightBlend = heightTransition ? smooth(Math.min(1, (heightLimit - relativeHeight) / heightTransition)) : 1;
      blendMaterial(target, target, index * 4, x, z, pigment,
        Math.min(1, shoreBlend * angleBlend * heightBlend * coverage * rule.strength / 100), detail);
    }
  }
}

export function restoreTexel(colors, offset, rgb) {
  colors[offset] = rgb >>> 16;
  colors[offset + 1] = (rgb >>> 8) & 255;
  colors[offset + 2] = rgb & 255;
}

export function encodeTexture(colors) {
  const rgb = new Uint8Array(colors.length / 4 * 3);
  for (let i = 0, target = 0; i < colors.length; i += 4, target += 3) {
    rgb[target] = colors[i];
    rgb[target + 1] = colors[i + 1];
    rgb[target + 2] = colors[i + 2];
  }
  return encodeBytes(rgb);
}
