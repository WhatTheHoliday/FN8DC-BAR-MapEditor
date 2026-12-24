import { locale, t } from './i18n.js';
import { randomAt, smooth } from '/brush.js';
import { BASE_PATTERN_DEFAULTS, BASE_PATTERN_PARAMETERS, CREATOR_PATTERNS, CUSTOM_DETAIL_SIZE, DEFAULT_TEXTURE_TILING, MATERIALS, TEXTURE_TILE_CELLS, resizeTextureTile, tileRockSampler } from '/texture.js';

const BASE_SIZE = 512;
const BASE_GRID = TEXTURE_TILE_CELLS;
const SOURCE_DETAIL_SIZE = 256;
const DETAIL_STRENGTH = .65;
const DETAIL_PERIODS = [71, 125, 83, 143];
const DETAIL_STRENGTHS = [86, 89, 74, 95];
const hexColor = rgb => '#' + rgb.map(value => value.toString(16).padStart(2, '0')).join('');
const rgbColor = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16));
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const lerp = (a, b, weight) => a + (b - a) * weight;
const wrap = (value, size) => (value % size + size) % size;

const setting = (label, initial, min, max, step = 1, unit = '') => ({ label, initial, min, max, step, unit });
const ratio = (label, initial, min = 0, max = 300) => setting(label, initial, min, max, 1, ' %');
const wave = (label, initial) => setting(label, initial, -64, 96);
const detailFreq = (label, initial) => setting(label, initial, 1, 120);
const DETAIL_PATTERNS = [t('Grashalme'), t('Sandrippel'), t('Erdkörnung'), t('Gestein'), t('Basistextur als Relief'), t('Feinstruktur der Basis')];
const DETAIL_PARAMETERS = [
  {
    bladeX: wave(t('Halme längs'), 43), bladeZ: wave(t('Halme quer'), 17), bladeAmount: setting(t('Halmhöhe'), 8, 0, 60),
    clumpFreq: detailFreq(t('Büscheldichte'), 9), clumpAmount: setting(t('Büschelrelief'), 11, 0, 60),
    clumpWarp: setting(t('Halmverzerrung durch Büschel'), 5, 0, 24, .1),
    gritFreq: detailFreq(t('Störungsdichte'), 38), gritWarp: setting(t('Halmstörung'), 1, 0, 12, .1),
    grainFreq: detailFreq(t('Korndichte'), 105), grainAmount: setting(t('Kornrelief'), 5, 0, 60),
  },
  {
    rippleX: wave(t('Rippeln längs'), 3), rippleZ: wave(t('Rippeln quer'), 11), rippleAmount: setting(t('Rippelhöhe'), 12, 0, 60),
    overtone: setting(t('Relief der Leeseite'), 5, -60, 60),
    overtoneRatio: setting(t('Leeseitenfrequenz'), 2, 1, 8),
    overtonePhase: setting(t('Leeseitenphase (rad)'), .75, -3.2, 3.2, .05),
    warpFreq: detailFreq(t('Verzerrungsdichte'), 4), warpAmount: setting(t('Rippelverzerrung'), .24, 0, 3, .01),
    grainFreq: detailFreq(t('Korndichte'), 105), grainAmount: setting(t('Kornrelief'), 2, 0, 60),
  },
  {
    clumpFreq: detailFreq(t('Klumpendichte'), 9), clumpAmount: setting(t('Klumpenrelief'), 10, 0, 60),
    gritFreq: detailFreq(t('Staubdichte'), 38), gritAmount: setting(t('Staubrelief'), 8, 0, 60),
    grainFreq: detailFreq(t('Korndichte'), 105), grainAmount: setting(t('Kornrelief'), 7, 0, 60),
    pitCutoff: setting(t('Porenschwelle'), .4, -1, 1, .01), pitAmount: setting(t('Porentiefe'), 12, 0, 80),
  },
  {
    cells: setting(t('Steine je Achse'), 7, 1, 40), scatter: setting(t('Zellversatz'), .7, 0, 1, .01),
    seamWidth: setting(t('Rissbreite'), .19, .01, 1, .01), seamDepth: setting(t('Risstiefe'), 28, -80, 90),
    seamCurve: setting(t('Rissprofil'), 2, .25, 6, .05),
    faceAmount: setting(t('Relief pro Stein'), 6, 0, 60),
    stoneFreq: detailFreq(t('Verwitterungsdichte'), 12), stoneAmount: setting(t('Verwitterungstiefe'), 10, 0, 80),
    gritFreq: detailFreq(t('Korndichte'), 38), gritAmount: setting(t('Kornrelief'), 8, 0, 60),
  },
  {},
  {
    radius: setting(t('Strukturgröße'), 4, 1, 16, .5),
    amount: ratio(t('Relief aus Feinstruktur'), 100),
  },
];

// Keep standard detail IDs stable across palette changes and separate from user texture IDs.
const STANDARD_DETAIL_IDS = { grass: 65535, earth: 65534, sand: 65533, beach: 65532, seabed: 65531, rock: 65530, metal: 65529 };

const ROCK_VARIANT_PARAMS = {
  cellsX: .37, cellsZ: .31, shearX: .13, shearZ: .095, scatter: .87, warpX: .56, warpZ: .48,
  warpAmount: .9, seamWidth: .1, faceAmount: 17, surfaceX: 1.36, surfaceZ: 1.04, grainDensity: 1.85,
  seamlessCracks: 0, fractureVariation: 0,
};

const STANDARD_STYLES = {
  grass: {
    color: '#66764b', seed: 126, accentColor: '#7c7b50', accentAmount: 22, accentWidth: 29,
    baseParams: { broadDensity: .092, broadAmount: 10, patchDensity: .72, patchAmount: 12,
      grainDensity: 1.65, grainAmount: 12, bladeDensity: 1.85, bladeAmount: 30 },
    radius: 2, amount: 126, strength: 70,
  },
  earth: {
    color: '#8b7058', seed: 51, accentColor: '#a18c72', accentAmount: 34, accentWidth: 28,
    baseParams: { broadX: .12, broadZ: .105, broadAmount: 12, patchX: 1.05, patchZ: 1.18, patchAmount: 18,
      grainDensity: 1.93, grainAmount: 23, gritDensity: 2.4, gritAmount: 145 },
    radius: 2, amount: 166, strength: 80,
  },
  sand: {
    color: '#c4ae88', seed: 48, accentColor: '#d3bd96', accentAmount: 20,
    baseParams: { duneDensity: .98, duneAmount: 2, leeAmount: 1, warpX: .085, warpZ: .12, warpAmount: 2,
      bendDensity: .28, bendAmount: .65, rippleRatio: 5.2, rippleJitter: .3, rippleWarp: 1.35, rippleAmount: 3,
      grainDensity: 2.15, grainAmount: 22 },
    radius: 1.5, amount: 152, strength: 72,
  },
  beach: {
    color: '#c5b697', seed: 33, accentColor: '#ded3b7', accentAmount: 26,
    baseParams: { broadX: .077, broadZ: .062, broadAmount: 12, patchX: .76, patchZ: .68, patchAmount: 10,
      grainDensity: 2.15, grainAmount: 20, shellCutoff: .86, shellAmount: 210, pebbleCutoff: .12, pebbleAmount: 155,
      tintAmount: 5, shellTint: .26 },
    radius: 1.5, amount: 156, strength: 72,
  },
  seabed: {
    color: '#807d68', seed: 73, accentColor: '#a0987a', accentAmount: 24,
    baseParams: { rippleDensity: 2.2, warpDensity: .125, warpAmount: 2.5, bendDensity: .26, bendAmount: 1,
      rippleAmount: 2, rippleMod: 4, siltDensity: .082, siltAmount: 13, sedimentDensity: .93, sedimentAmount: 12,
      pebbleDensity: 2.2, pebbleCutoff: .28, pebbleAmount: 98, grainDensity: 1.85, grainAmount: 25 },
    radius: 2, amount: 155, strength: 77,
  },
  rock: {
    color: '#797a75', seed: 22, accentColor: '#999383', accentAmount: 22, accentWidth: 38,
    baseParams: { cellsX: .169, cellsZ: .278, shearX: 0, shearZ: 0, scatter: .95, warpX: .24, warpZ: .31,
      warpAmount: .61, seamWidth: .1, seamDark: 19, faceLift: 21, faceAmount: 11,
      surfaceX: .84, surfaceZ: .66, surfaceAmount: 18, grainDensity: 1.73, grainAmount: 12,
      seamlessCracks: 1, fractureDensity: .38, fractureVariation: .65 },
    radius: 2, amount: 116, strength: 76,
  },
  metal: {
    color: '#666c6d', seed: 92, accentColor: '#8b8374', accentAmount: 27, accentWidth: 38,
    baseParams: { warpDensity: .19, warpAmount: 5, veinX: .53, veinZ: .38, veinTilt: .11, veinWidth: .058, veinAmount: 35,
      branchX: 1.16, branchZ: .81, branchAmount: .44, pocketBase: .52, pocketAmount: .75,
      fleckDensity: 2.05, fleckCutoff: .25, fleckAmount: 130, matrixX: .61, matrixZ: .55, matrixAmount: 17,
      grainDensity: 2.05, grainAmount: 25, oxideBias: .09, oxideRed: 27, oxideGreen: 10, oxideBlue: -19 },
    radius: 1.5, amount: 166, strength: 76,
  },
};

const EXTRA_STYLES = {
  'dry-grass': { label: t('Trockenes Gras'), group: 'variants', pattern: 'grass', detailId: 65528, style: {
    color: '#968752', seed: 463, accentColor: '#b3a26c', accentAmount: 34,
    baseParams: { broadDensity: .076, broadAmount: 12, patchDensity: .65, patchAmount: 14,
      bladeDensity: 1.68, bladeAmount: 32, grainAmount: 15 },
    radius: 1.5, amount: 140, strength: 73,
  } },
  'damp-earth': { label: t('Feuchte Erde'), group: 'variants', pattern: 'earth', detailId: 65527, style: {
    color: '#615044', seed: 251, accentColor: '#796651', accentAmount: 27,
    baseParams: { broadAmount: 12, patchX: 1.03, patchZ: .87, patchAmount: 16, gritDensity: 2.25, gritAmount: 100,
      grainDensity: 1.95, grainAmount: 21 },
    radius: 2, amount: 166, strength: 80,
  } },
  'dune-sand': { label: t('Dünensand'), group: 'variants', pattern: 'sand', detailId: 65526, style: {
    color: '#c9a674', seed: 126, accentColor: '#ddbd88', accentAmount: 23, angle: 22,
    baseParams: { duneDensity: .7, duneAmount: 5, leeAmount: 2, warpAmount: 1.5, bendAmount: .75,
      rippleRatio: 6.1, rippleAmount: 4, grainDensity: 2, grainAmount: 22 },
    radius: 2, amount: 146, strength: 73,
  } },
  'pebble-beach': { label: t('Kieselstrand'), group: 'variants', pattern: 'beach', detailId: 65525, style: {
    color: '#a29c8a', seed: 206, accentColor: '#c6bda8', accentAmount: 22,
    baseParams: { broadAmount: 11, patchAmount: 12, grainDensity: 1.65, grainAmount: 20,
      shellCutoff: .79, shellAmount: 235, pebbleCutoff: .25, pebbleAmount: 135 },
    overlayPattern: 'earth', overlayColor: '#9c917d', overlaySeed: 108, overlayScale: 140, blend: 39,
    overlayParams: { broadAmount: 7, patchAmount: 12, gritDensity: 2.1, gritAmount: 135, patchX: 1.15, patchZ: .92 },
    radius: 2, amount: 167, strength: 78,
  } },
  'silt-bed': { label: t('Schlickgrund'), group: 'variants', pattern: 'seabed', detailId: 65524, style: {
    color: '#666553', seed: 215, accentColor: '#94896c', accentAmount: 21, angle: 18,
    baseParams: { rippleDensity: 1.75, rippleAmount: 2, rippleMod: 4, siltAmount: 12,
      sedimentDensity: .78, sedimentAmount: 12, pebbleDensity: 2.25, pebbleCutoff: .33, pebbleAmount: 78, grainAmount: 22 },
    radius: 2.5, amount: 147, strength: 72,
  } },
  'slate-rock': { label: t('Schieferfels'), group: 'variants', pattern: 'rock', detailId: 65523, style: {
    color: '#666e74', seed: 104, accentColor: '#818a88', accentAmount: 24, angle: 25, stretch: 61,
    baseParams: { ...ROCK_VARIANT_PARAMS, cellsX: .145, cellsZ: .61, shearX: .13, shearZ: .055, warpAmount: .65,
      seamWidth: .082, seamDark: 18, faceLift: 17, surfaceX: .69, surfaceZ: 1.35, surfaceAmount: 23, grainAmount: 24 },
    radius: 2, amount: 156, strength: 76,
  } },
  'oxidized-ore': { label: t('Oxidiertes Erz'), group: 'variants', pattern: 'metal', detailId: 65522, style: {
    color: '#626061', seed: 139, accentColor: '#96806f', accentAmount: 28,
    baseParams: { veinX: .38, veinZ: .55, veinWidth: .066, veinAmount: 31, pocketAmount: .7,
      matrixAmount: 18, oxideBias: .21, oxideRed: 42, oxideGreen: 16, oxideBlue: -21, fleckAmount: 130, oxideX: .33, oxideZ: .37 },
    radius: 2, amount: 158, strength: 75,
  } },
  'forest-floor': { label: t('Waldboden'), group: 'biomes', pattern: 'earth', detailId: 65521, style: {
    color: '#675341', seed: 327, accentColor: '#92754d', accentAmount: 39, accentWidth: 27,
    baseParams: { patchX: .96, patchZ: 1.21, patchAmount: 17, gritDensity: 2, gritAmount: 140, grainAmount: 21 },
    overlayPattern: 'grass', overlayColor: '#757050', overlaySeed: 317, overlayScale: 87, blend: 31, blendMode: 'mask',
    overlayParams: { broadDensity: .105, broadAmount: 24, patchDensity: .86, patchAmount: 13, bladeAmount: 0 },
    radius: 2, amount: 155, strength: 75,
  } },
  'moss-ground': { label: t('Moosboden'), group: 'biomes', pattern: 'rock', detailId: 65520, style: {
    color: '#585950', seed: 34, accentColor: '#797461', accentAmount: 21,
    baseParams: { ...ROCK_VARIANT_PARAMS, seamDark: 14, faceLift: 16, faceAmount: 17, surfaceAmount: 22, grainAmount: 27 },
    overlayPattern: 'grass', overlayColor: '#6d7d4a', overlaySeed: 683, overlayScale: 139, blend: 77, blendMode: 'mask',
    maskLevel: -3, overlayParams: { broadDensity: .079, broadAmount: 37, patchDensity: .76, patchAmount: 14,
      bladeAmount: 8, grainDensity: 1.7, grainAmount: 25 },
    radius: 2, amount: 149, strength: 75,
  } },
  'red-desert': { label: t('Roter Wüstensand'), group: 'biomes', pattern: 'sand', detailId: 65519, style: {
    color: '#b67b50', seed: 730, accentColor: '#d8a16c', accentAmount: 34, angle: 64,
    baseParams: { duneDensity: .87, duneAmount: 4, leeAmount: 1, warpAmount: 2.5, bendAmount: 1.15,
      rippleRatio: 5.5, rippleAmount: 4, grainDensity: 2.1, grainAmount: 23 },
    radius: 1.5, amount: 155, strength: 71,
  } },
  'volcanic-basalt': { label: t('Vulkanischer Basalt'), group: 'biomes', pattern: 'rock', detailId: 65518, style: {
    color: '#494849', seed: 778, accentColor: '#6c655c', accentAmount: 27,
    baseParams: { ...ROCK_VARIANT_PARAMS, cellsX: .56, cellsZ: .49, scatter: .9, warpAmount: 1.05, seamWidth: .086, seamDark: 14, faceLift: 12,
      faceAmount: 19, surfaceX: 1.48, surfaceZ: 1.27, surfaceAmount: 30, grainDensity: 1.98, grainAmount: 34 },
    radius: 2.5, amount: 169, strength: 80,
  } },
  'tundra': { label: t('Steinige Tundra'), group: 'biomes', pattern: 'earth', detailId: 65517, style: {
    color: '#77796a', seed: 821, accentColor: '#9a9682', accentAmount: 24,
    baseParams: { broadAmount: 11, patchX: .88, patchZ: .78, patchAmount: 13, gritDensity: 1.86, gritAmount: 160 },
    overlayPattern: 'grass', overlayColor: '#7c7654', overlaySeed: 382, overlayScale: 130,
    blend: 45, blendMode: 'mask', maskLevel: 3,
    overlayParams: { broadDensity: .09, broadAmount: 33, patchDensity: .77, patchAmount: 14, bladeAmount: 14, bladeDensity: 1.7 },
    radius: 2, amount: 150, strength: 75,
  } },
  'salt-crust': { label: t('Salzkruste'), group: 'biomes', pattern: 'rock', detailId: 65516, style: {
    color: '#c5bdae', seed: 902, accentColor: '#ddd7c9', accentAmount: 32, accentWidth: 30,
    baseParams: { ...ROCK_VARIANT_PARAMS, cellsX: .57, cellsZ: .55, scatter: .9, warpAmount: .68, seamWidth: .075, seamDark: 21, faceLift: 15,
      faceAmount: 13, surfaceX: 1.39, surfaceZ: 1.26, surfaceAmount: 16, grainDensity: 2.1, grainAmount: 22 },
    radius: 2, amount: 150, strength: 73,
  } },
  'spring-meadow': { label: t('Frühlingswiese'), group: 'seasons', pattern: 'grass', detailId: 65515, style: {
    color: '#627d4d', seed: 939, accentColor: '#87974f', accentAmount: 27,
    baseParams: { broadAmount: 11, patchDensity: .76, patchAmount: 13, bladeDensity: 1.94, bladeAmount: 36 },
    radius: 1.5, amount: 133, strength: 74,
  } },
  'summer-meadow': { label: t('Sommerwiese'), group: 'seasons', pattern: 'grass', detailId: 65514, style: {
    color: '#7b8046', seed: 949, accentColor: '#a29b58', accentAmount: 29,
    baseParams: { broadDensity: .086, broadAmount: 13, patchDensity: .69, patchAmount: 15, bladeDensity: 1.74, bladeAmount: 31 },
    radius: 2, amount: 140, strength: 73,
  } },
  'autumn-leaves': { label: t('Herbstlaub'), group: 'seasons', pattern: 'earth', detailId: 65513, style: {
    color: '#77553c', seed: 962, accentColor: '#bb8150', accentAmount: 51, accentPivot: 3, accentWidth: 32,
    baseParams: { broadAmount: 13, patchX: 1.17, patchZ: 1.03, patchAmount: 22, gritDensity: 1.98, gritAmount: 167 },
    overlayPattern: 'grass', overlayColor: '#ad753b', overlaySeed: 223, overlayScale: 161, blend: 40, blendMode: 'mask',
    maskLevel: 4, overlayParams: { broadDensity: .14, broadAmount: 23, patchDensity: .94, patchAmount: 16, bladeAmount: 23, bladeDensity: 1.88 },
    radius: 2, amount: 157, strength: 76,
  } },
  'frost-grass': { label: t('Reifgras'), group: 'seasons', pattern: 'grass', detailId: 65512, style: {
    color: '#7c8776', seed: 242, accentColor: '#c0c6b8', accentAmount: 46, accentPivot: 3, accentWidth: 23,
    baseParams: { broadDensity: .13, broadAmount: 11, patchDensity: .78, patchAmount: 13, bladeDensity: 1.86,
      bladeAmount: 32, grainAmount: 19 },
    radius: 1.5, amount: 149, strength: 70,
  } },
  'winter-snow': { label: t('Winterschnee'), group: 'seasons', pattern: 'sand', detailId: 65511, style: {
    color: '#dce3e5', seed: 994, accentColor: '#eef1ec', accentAmount: 33, angle: 38,
    baseParams: { duneDensity: .58, duneAmount: 2, leeAmount: 1, warpAmount: 1.7, bendAmount: .55,
      rippleRatio: 5.6, rippleAmount: 2, grainDensity: 2.35, grainAmount: 18 },
    radius: 1.5, amount: 139, strength: 62,
  } },
};

export const STANDARD_TEXTURE_GROUPS = { standard: t('Standardtexturen'), variants: t('Varianten'), biomes: t('Biome'), seasons: t('Jahreszeiten') };

export const STANDARD_TEXTURES = Object.fromEntries([
  ...Object.entries(MATERIALS).map(([id, material]) => [id, {
    label: material.label, pattern: id, group: 'standard', detailId: STANDARD_DETAIL_IDS[id],
  }]),
  ...Object.entries(EXTRA_STYLES).map(([id, { style, ...metadata }]) => [id, metadata]),
]);

export function standardTextureOptions() {
  return Object.entries(STANDARD_TEXTURE_GROUPS).map(([group, label]) => {
    const options = document.createElement('optgroup');
    options.label = label;
    for (const [id, material] of Object.entries(STANDARD_TEXTURES)) {
      if (material.group === group) options.append(new Option(material.label, id));
    }
    return options;
  });
}

function initialValues(controls) {
  return Object.fromEntries(Object.entries(controls).map(([key, spec]) => [key, spec.initial]));
}

const DETAIL_DEFAULTS = DETAIL_PARAMETERS.map(initialValues);

function recipeDefaults(pattern) {
  const { rgb, detail } = CREATOR_PATTERNS[pattern];
  return {
    pattern, color: hexColor(rgb), seed: 0, scale: 100, contrast: 100, grain: 100, angle: 0, stretch: 100,
    baseParams: { ...BASE_PATTERN_DEFAULTS[pattern] },
    accentColor: '#d1ae81', accentAmount: 0, accentPivot: 0, accentWidth: 45,
    overlayPattern: 'none', overlayParams: {}, overlayColor: '#a27855', overlaySeed: 1,
    overlayScale: 100, overlayAngle: 0, overlayContrast: 100, blendMode: 'mix', blend: 50, maskLevel: 0,
    detailPattern: detail, detailParams: { ...DETAIL_DEFAULTS[detail] },
    detailOverlay: 'none', detailOverlayParams: {}, detailBlend: 50,
    detailSeed: 0, detailNoiseSeed: 0, detailWarp: 0, detailBands: 1, detailRepeat: 1,
    detailContrast: 100, detailCurve: 100, detailInvert: false,
    period: DETAIL_PERIODS[detail], strength: DETAIL_STRENGTHS[detail], rotation: 0,
  };
}

export function texturePreset(id, period = BASE_SIZE) {
  const pattern = STANDARD_TEXTURES[id]?.pattern ?? id;
  const defaults = recipeDefaults(pattern);
  const style = STANDARD_STYLES[pattern];
  if (!style) return defaults;
  const extra = EXTRA_STYLES[id]?.style;
  const { baseParams, radius, amount, ...values } = { ...style, ...extra };
  return { ...defaults, scale: 145, ...values, period,
    baseParams: { ...defaults.baseParams, ...style.baseParams, ...baseParams },
    overlayParams: { ...BASE_PATTERN_DEFAULTS[values.overlayPattern], ...values.overlayParams },
    detailPattern: 5, detailParams: { radius, amount },
  };
}

function shade(value, channel) {
  return typeof value === 'number' ? value : value[channel];
}

function layerSampler(pattern, params, scale, angle, seed, contrast, grain, stretch = 100) {
  const { variation } = CREATOR_PATTERNS[pattern];
  const span = BASE_GRID * scale / 100;
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const xSpan = span * stretch / 100;
  const dx = seed ? randomAt(0, 0, seed) * 4096 : 0;
  const dz = seed ? randomAt(1, 0, seed) * 4096 : 0;
  if (pattern === 'rock' && params.seamlessCracks && angle % 360 === 0 && !params.shearX && !params.shearZ) {
    const sample = tileRockSampler(params, xSpan, span);
    return (u, v, _ux, _vz, tone) => {
      const x = u * xSpan + dx - .5, z = v * span + dz - .5;
      const coarse = grain === contrast ? 0 : sample(x, z, 1) * (contrast - grain);
      tone.fill(sample(x, z, 8) * grain + coarse);
    };
  }
  return (u, v, ux, vz, tone) => {
    tone.fill(0);
    for (let row = 0; row <= Number(vz > 0); row++) {
      const z = (v - row) * span;
      for (let column = 0; column <= Number(ux > 0); column++) {
        const x = (u - column) * xSpan;
        const px = x * cos + z * sin + dx - .5;
        const pz = z * cos - x * sin + dz - .5;
        const weight = (column ? ux : 1 - ux) * (row ? vz : 1 - vz);
        const full = variation(px, pz, 8, params);
        const coarse = grain === contrast ? full : variation(px, pz, 1, params);
        for (let channel = 0; channel < 3; channel++) {
          tone[channel] += weight * (shade(full, channel) * grain + shade(coarse, channel) * (contrast - grain));
        }
      }
    }
  };
}

export function generateBase(settings, size = BASE_SIZE) {
  const { pattern, baseParams, scale, angle = 0, stretch = 100, seed, contrast, grain } = settings;
  const primary = layerSampler(pattern, baseParams, scale, angle, seed, contrast / 100, grain / 100, stretch);
  const rgb = rgbColor(settings.color), accent = rgbColor(settings.accentColor ?? settings.color);
  const accentAmount = (settings.accentAmount ?? 0) / 100;
  const accentWidth = settings.accentWidth ?? 45, accentPivot = settings.accentPivot ?? 0;
  const { overlayPattern, overlayParams, overlayScale, overlayAngle, overlaySeed, overlayContrast, blendMode } = settings;
  const blend = (settings.blend ?? 0) / 100;
  const overlay = blend && overlayPattern && overlayPattern !== 'none' ?
    layerSampler(overlayPattern, overlayParams, overlayScale, overlayAngle, overlaySeed, overlayContrast / 100, overlayContrast / 100) : null;
  const overlayRgb = overlay ? rgbColor(settings.overlayColor) : null;
  const pixels = new Uint8ClampedArray(size * size * 4);
  const tone = [0, 0, 0], other = [0, 0, 0];

  for (let z = 0; z < size; z++) {
    const v = (z + .5) / size, vz = smooth(Math.max(0, 4 * v - 3));
    for (let x = 0; x < size; x++) {
      const u = (x + .5) / size, ux = smooth(Math.max(0, 4 * u - 3));
      const offset = (z * size + x) * 4;
      primary(u, v, ux, vz, tone);
      if (overlay) overlay(u, v, ux, vz, other);
      const tint = accentAmount ? accentAmount * smooth(clamp(.5 + (tone[1] - accentPivot) / accentWidth)) : 0;
      const mask = overlay && blendMode === 'mask' ? smooth(clamp(.5 + (other[1] - settings.maskLevel) / 30)) : 1;
      for (let channel = 0; channel < 3; channel++) {
        const base = lerp(rgb[channel], accent[channel], tint) + tone[channel];
        let value = base;
        if (overlay) {
          const upper = overlayRgb[channel] + other[channel];
          let combined = upper;
          if (blendMode === 'add') combined = base + upper - 128;
          if (blendMode === 'multiply') combined = base * upper / 255;
          if (blendMode === 'lighten') combined = Math.max(base, upper);
          if (blendMode === 'darken') combined = Math.min(base, upper);
          value = lerp(base, combined, blend * mask);
        }
        pixels[offset + channel] = value;
      }
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

function sampleDetail(pixels, size, stride, channel, x, z) {
  const left = Math.floor(x), top = Math.floor(z);
  const a = wrap(left, size), b = (a + 1) % size;
  const c = wrap(top, size), d = (c + 1) % size;
  const u = x - left, v = z - top;
  return (pixels[(c * size + a) * stride + channel] * (1 - u) + pixels[(c * size + b) * stride + channel] * u) * (1 - v) +
    (pixels[(d * size + a) * stride + channel] * (1 - u) + pixels[(d * size + b) * stride + channel] * u) * v;
}

function periodicField(grid, frequency, salt, seed) {
  const values = Array.from({ length: frequency }, (_, z) => Array.from({ length: frequency }, (_, x) =>
    (!seed ? grid[z]?.[x] : undefined) ?? 2 * randomAt(x + salt * 23, z, seed) - 1));
  const indices = Array.from({ length: SOURCE_DETAIL_SIZE }, (_, pixel) => {
    const position = pixel * frequency / SOURCE_DETAIL_SIZE;
    const index = Math.floor(position);
    return [index, (index + 1) % frequency, smooth(position - index)];
  });
  return (x, z) => {
    const [a, b, u] = indices[x], [c, d, v] = indices[z];
    return lerp(lerp(values[c][a], values[c][b], u), lerp(values[d][a], values[d][b], u), v);
  };
}

function detailRelief(pattern, p, source, seed) {
  const field = (name, density, salt) => periodicField(source[name], density, salt, seed);
  const grain = p.grainFreq && field('grain', p.grainFreq, 61);
  if (pattern === 0) {
    const clumps = field('clumps', p.clumpFreq, 62), grit = field('grit', p.gritFreq, 63);
    return (x, z, u, v) => {
      const clump = clumps(x, z);
      const blades = Math.sin(2 * Math.PI * (p.bladeX * u + p.bladeZ * v) + clump * p.clumpWarp + grit(x, z) * p.gritWarp);
      return p.clumpAmount * clump + p.bladeAmount * blades + p.grainAmount * grain(x, z);
    };
  }
  if (pattern === 1) {
    const warp = field('warp', p.warpFreq, 64);
    return (x, z, u, v) => {
      const ripple = 2 * Math.PI * (p.rippleX * u + p.rippleZ * v + p.warpAmount * warp(x, z));
      return p.rippleAmount * Math.sin(ripple) + p.overtone * Math.sin(ripple * p.overtoneRatio + p.overtonePhase) + p.grainAmount * grain(x, z);
    };
  }
  if (pattern === 2) {
    const clumps = field('clumps', p.clumpFreq, 62), grit = field('grit', p.gritFreq, 63);
    return (x, z) => {
      const dust = grit(x, z);
      return p.clumpAmount * clumps(x, z) + p.gritAmount * dust + p.grainAmount * grain(x, z) -
        p.pitAmount * Math.max(0, -dust - p.pitCutoff);
    };
  }
  const stone = field('stone', p.stoneFreq, 65), grit = field('grit', p.gritFreq, 63);
  const points = Array.from({ length: p.cells }, (_, z) => Array.from({ length: p.cells }, (_, x) =>
    (!seed ? source.points[z]?.[x] : undefined) ??
    [.15 + .7 * randomAt(x, z, seed + 66), .15 + .7 * randomAt(x, z, seed + 67), 2 * randomAt(x, z, seed + 68) - 1]));
  const scatter = p.scatter / .7;
  return (x, z, u, v) => {
    const sx = u * p.cells, sz = v * p.cells;
    const left = Math.floor(sx), top = Math.floor(sz);
    let first = Infinity, second = Infinity, face = 0;
    for (let row = top - 1; row <= top + 1; row++) {
      for (let col = left - 1; col <= left + 1; col++) {
        const [px, pz, height] = points[wrap(row, p.cells)][wrap(col, p.cells)];
        const dx = sx - col - (.5 + (px - .5) * scatter);
        const dz = sz - row - (.5 + (pz - .5) * scatter);
        const distance = dx * dx + dz * dz;
        if (distance < first) {
          second = first;
          first = distance;
          face = height;
        } else second = Math.min(second, distance);
      }
    }
    const seam = Math.max(0, 1 - (second - first) / p.seamWidth);
    return p.stoneAmount * stone(x, z) + p.gritAmount * grit(x, z) + p.faceAmount * face - p.seamDepth * seam ** p.seamCurve;
  };
}

function detailSampler(pattern, params, seed, assets, getBase) {
  const size = SOURCE_DETAIL_SIZE;
  if (pattern >= 4) {
    const base = getBase();
    const baseSize = Math.sqrt(base.length / 4);
    const scale = baseSize / size;
    const remap = value => (value + .5) * scale - .5;
    if (pattern === 4) {
      return (x, z) => .2126 * sampleDetail(base, baseSize, 4, 0, remap(x), remap(z)) +
        .7152 * sampleDetail(base, baseSize, 4, 1, remap(x), remap(z)) +
        .0722 * sampleDetail(base, baseSize, 4, 2, remap(x), remap(z));
    }
    const luminance = new Float32Array(baseSize * baseSize);
    for (let i = 0; i < luminance.length; i++) {
      const offset = i * 4;
      luminance[i] = .2126 * base[offset] + .7152 * base[offset + 1] + .0722 * base[offset + 2];
    }
    const tone = (x, z) => sampleDetail(luminance, baseSize, 1, 0, remap(x), remap(z));
    const { radius, amount } = { ...DETAIL_DEFAULTS[5], ...params };
    return (x, z) => {
      const local = (tone(x - radius, z) + tone(x + radius, z) + tone(x, z - radius) + tone(x, z + radius)) / 4;
      return 128 + (tone(x, z) - local) * amount / 100;
    };
  }
  const { atlas, source } = assets;
  const defaults = DETAIL_DEFAULTS[pattern];
  const p = { ...defaults, ...params };
  if (!seed && Object.keys(defaults).every(key => defaults[key] === p[key])) {
    return (x, z) => sampleDetail(atlas, size, 4, pattern, x, z);
  }
  const relief = detailRelief(pattern, p, source, seed);
  const pixels = new Uint8ClampedArray(size * size);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) pixels[z * size + x] = 127.5 + relief(x, z, x / size, z / size);
  }
  return (x, z) => sampleDetail(pixels, size, 1, 0, x, z);
}

export function generateDetail(settings, assets, basePixels) {
  const size = CUSTOM_DETAIL_SIZE;
  const ratio = SOURCE_DETAIL_SIZE / size;
  const { detailSeed, detailPattern, detailContrast, detailParams, detailOverlay, detailOverlayParams, detailInvert } = settings;
  const warp = settings.detailWarp ?? (detailSeed ? 9 : 0);
  const repeat = settings.detailRepeat ?? 1, bands = settings.detailBands ?? 1;
  const curve = (settings.detailCurve ?? 100) / 100;
  const blend = (settings.detailBlend ?? 0) / 100;
  const phaseX = detailSeed ? randomAt(2, 0, detailSeed) * SOURCE_DETAIL_SIZE : 0;
  const phaseZ = detailSeed ? randomAt(3, 0, detailSeed) * SOURCE_DETAIL_SIZE : 0;
  const getBase = () => basePixels ??= generateBase(settings, SOURCE_DETAIL_SIZE);
  const seed = settings.detailNoiseSeed ?? 0;
  const sample = detailSampler(detailPattern, detailParams, seed, assets, getBase);
  const overlay = blend && detailOverlay !== undefined && detailOverlay !== 'none' ?
    detailSampler(Number(detailOverlay), detailOverlayParams, seed, assets, getBase) : null;
  const pixels = new Uint8ClampedArray(size * size);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const u = 2 * Math.PI * bands * x / size, v = 2 * Math.PI * bands * z / size;
      const sx = (x + .5) * repeat * ratio - .5 + phaseX + Math.sin(v + phaseX) * warp;
      const sz = (z + .5) * repeat * ratio - .5 + phaseZ + Math.sin(u + phaseZ) * warp;
      const value = sample(sx, sz);
      const tone = (overlay ? lerp(value, overlay(sx, sz), blend) : value) - 128;
      const shaped = curve === 1 ? tone : Math.sign(tone) * 128 * (Math.abs(tone) / 128) ** curve;
      pixels[z * size + x] = 128 + shaped * detailContrast / 100 * (detailInvert ? -1 : 1);
    }
  }
  return new Uint8Array(pixels.buffer);
}

function previewPixels(base, detail, settings, size, mode, worldSize) {
  if (mode === 'base') return base;
  if (mode === 'detail') {
    const pixels = new Uint8ClampedArray(detail.length * 4);
    for (let i = 0; i < detail.length; i++) {
      pixels.fill(detail[i], i * 4, i * 4 + 3);
      pixels[i * 4 + 3] = 255;
    }
    return pixels;
  }
  const pixels = base.slice();
  const angle = settings.rotation * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const period = worldSize / size / settings.period * CUSTOM_DETAIL_SIZE;
  const strength = DETAIL_STRENGTH * settings.strength / 100;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const sx = ((x + .5) * cos + (z + .5) * sin) * period - .5;
      const sz = ((z + .5) * cos - (x + .5) * sin) * period - .5;
      const light = (sampleDetail(detail, CUSTOM_DETAIL_SIZE, 1, 0, sx, sz) - 128) * strength;
      const offset = (z * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) pixels[offset + channel] += light;
    }
  }
  return pixels;
}

function usesBaseDetail(settings) {
  return settings.detailPattern >= 4 || Number(settings.detailOverlay) >= 4;
}

function makeMaterial(label, settings, assets) {
  const highRes = { width: BASE_SIZE, height: BASE_SIZE, pixels: generateBase(settings) };
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = BASE_SIZE;
  canvas.getContext('2d').putImageData(new ImageData(highRes.pixels, BASE_SIZE, BASE_SIZE), 0, 0);
  const small = document.createElement('canvas');
  small.width = small.height = BASE_GRID;
  const context = small.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, 0, 0, BASE_GRID, BASE_GRID);
  const { period, strength, rotation } = settings;
  return {
    label, color: settings.color, width: BASE_GRID, height: BASE_GRID,
    pixels: context.getImageData(0, 0, BASE_GRID, BASE_GRID).data, highRes,
    generator: settings,
    detailTile: { label: t('Prozedurales Detail'),
      pixels: generateDetail(settings, assets, settings.detailPattern === 5 || settings.detailOverlay === '5' ? highRes.pixels : null),
      period, strength, rotation },
  };
}

export function makeStandardMaterials(heightStep) {
  return Object.fromEntries(Object.entries(STANDARD_TEXTURES).map(([id, source]) => {
    const settings = texturePreset(id, BASE_GRID * heightStep / DEFAULT_TEXTURE_TILING);
    let generated;
    const generate = () => generated ??= makeMaterial(source.label, settings);
    return [id, {
      label: source.label, color: settings.color, group: source.group, width: BASE_GRID, height: BASE_GRID,
      detail: MATERIALS[source.pattern].detail, detailId: source.detailId,
      get pixels() { return generate().pixels; },
      get highRes() { return generate().highRes; },
      get detailTile() { return generate().detailTile; },
    }];
  }));
}

export function materialBaseGrain({ width, pixels, highRes }, size = highRes.width) {
  const source = resizeTextureTile(highRes, size).pixels;
  const grain = new Uint8ClampedArray(size * size);
  const scale = width / size;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const px = (x + .5) * scale - .5, pz = (z + .5) * scale - .5;
      const offset = (z * size + x) * 4;
      const red = source[offset] - sampleDetail(pixels, width, 4, 0, px, pz);
      const green = source[offset + 1] - sampleDetail(pixels, width, 4, 1, px, pz);
      const blue = source[offset + 2] - sampleDetail(pixels, width, 4, 2, px, pz);
      grain[offset / 4] = 128 + .2126 * red + .7152 * green + .0722 * blue;
    }
  }
  return { size, pixels: new Uint8Array(grain.buffer) };
}

const SLIDERS = {
  scale: ratio(t('Strukturdichte'), 100, 10, 500),
  contrast: ratio(t('Kontrast'), 100, 0, 250),
  grain: ratio(t('Feinkörnung'), 100, 0, 350),
  angle: setting(t('Musterdrehung'), 0, 0, 360, 1, '°'),
  stretch: ratio(t('Dichte in X'), 100, 15, 350),
  accentAmount: ratio(t('Akzentanteil'), 0, 0, 100),
  accentPivot: setting(t('Helligkeitsschwelle der Akzentfarbe'), 0, -120, 120),
  accentWidth: setting(t('Farbübergang'), 45, 1, 200),
  overlayScale: ratio(t('Dichte der zweiten Ebene'), 100, 10, 500),
  overlayAngle: setting(t('Drehung der zweiten Ebene'), 0, 0, 360, 1, '°'),
  overlayContrast: ratio(t('Kontrast der zweiten Ebene'), 100, 0, 250),
  blend: ratio(t('Anteil der zweiten Ebene'), 50, 0, 100),
  maskLevel: setting(t('Schwelle der Strukturmaske'), 0, -100, 100),
  detailBlend: ratio(t('Anteil des zweiten Detailmusters'), 50, 0, 100),
  detailWarp: setting(t('Verzerrung des Detailmusters'), 0, 0, 64),
  detailBands: setting(t('Verzerrungswellen'), 1, 1, 8),
  detailRepeat: setting(t('Wiederholungen je Detailkachel'), 1, 1, 8),
  detailContrast: ratio(t('Reliefkontrast'), 100, 0, 350),
  detailCurve: ratio(t('Reliefkurve'), 100, 25, 300),
  strength: ratio(t('Detailstärke'), 100),
  rotation: setting(t('Detaildrehung'), 0, 0, 360, 1, '°'),
};

function rangeField(label, name, spec, value) {
  const caption = document.createElement('span');
  const controls = document.createElement('span');
  const input = document.createElement('input');
  const numeric = document.createElement('input');
  caption.textContent = spec.unit ? `${spec.label} (${spec.unit.trim()})` : spec.label;
  controls.className = 'texture-range-fields';
  input.type = 'range';
  numeric.type = 'number';
  input.name = name;
  for (const control of [input, numeric]) {
    control.min = spec.min;
    control.max = spec.max;
    control.step = spec.step;
    control.value = value;
  }
  input.setAttribute('aria-label', spec.label);
  numeric.setAttribute('aria-label', t`${spec.label} als Zahl${spec.unit ?? ''}`);
  input.addEventListener('input', () => { numeric.value = input.value; });
  numeric.addEventListener('input', () => {
    if (numeric.validity.valid && Number.isFinite(numeric.valueAsNumber)) input.value = numeric.value;
  });
  numeric.addEventListener('change', () => { numeric.value = input.value; });
  numeric.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    numeric.blur();
  });
  controls.append(input, numeric);
  label.replaceChildren(caption, controls);
  label.classList.add('texture-range');
  return value => {
    input.value = value;
    numeric.value = input.value;
  };
}

function recipeSettings(texture) {
  const { generator } = texture;
  const settings = recipeDefaults(generator.pattern);
  const number = (value, spec) => {
    if (!Number.isFinite(value)) return spec.initial;
    return clamp(spec.step === 1 ? Math.round(value) : value, spec.min, spec.max);
  };
  const parameters = (specs, values) => Object.fromEntries(Object.entries(specs).map(([key, spec]) =>
    [key, number(values?.[key], spec)]));
  const color = key => /^#[0-9a-f]{6}$/i.test(generator[key]) ? generator[key] : settings[key];
  const seed = key => number(generator[key], { initial: settings[key], min: 0, max: 2147483647, step: 1 });
  const detail = texture.detailTile ?? generator;
  const detailPattern = Number.isInteger(generator.detailPattern) && Object.hasOwn(DETAIL_PARAMETERS, generator.detailPattern)
    ? generator.detailPattern : settings.detailPattern;
  const detailOverlay = typeof generator.detailOverlay === 'string' && Object.hasOwn(DETAIL_PARAMETERS, generator.detailOverlay)
    ? generator.detailOverlay : 'none';
  const overlayPattern = Object.hasOwn(CREATOR_PATTERNS, generator.overlayPattern) ? generator.overlayPattern : 'none';

  for (const [key, spec] of Object.entries(SLIDERS)) settings[key] = number(generator[key], spec);
  return {
    ...settings,
    color: color('color'), accentColor: color('accentColor'), overlayColor: color('overlayColor'),
    seed: seed('seed'), overlaySeed: seed('overlaySeed'), detailSeed: seed('detailSeed'), detailNoiseSeed: seed('detailNoiseSeed'),
    baseParams: parameters(BASE_PATTERN_PARAMETERS[generator.pattern], generator.baseParams),
    overlayPattern, overlayParams: parameters(BASE_PATTERN_PARAMETERS[overlayPattern] ?? {}, generator.overlayParams),
    blendMode: ['mix', 'add', 'multiply', 'lighten', 'darken', 'mask'].includes(generator.blendMode) ? generator.blendMode : 'mix',
    detailPattern, detailParams: parameters(DETAIL_PARAMETERS[detailPattern], generator.detailParams),
    detailOverlay, detailOverlayParams: parameters(DETAIL_PARAMETERS[detailOverlay] ?? {}, generator.detailOverlayParams),
    detailWarp: generator.detailWarp === undefined && generator.detailSeed ? 9 : settings.detailWarp,
    detailInvert: generator.detailInvert === true,
    period: number(detail.period, { initial: settings.period, min: 1, max: 16384, step: 1 }),
    strength: number(detail.strength, { ...SLIDERS.strength, initial: DETAIL_STRENGTHS[CREATOR_PATTERNS[generator.pattern].detail] }),
    rotation: number(detail.rotation, SLIDERS.rotation),
  };
}

export function textureRecipe(id, texture) {
  if (!/^custom-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
      typeof texture?.label !== 'string' || !Object.hasOwn(CREATOR_PATTERNS, texture.generator?.pattern)) return null;
  const { period, strength, rotation } = texture.detailTile ?? texture.generator;
  return { label: texture.label.slice(0, 80), generator: { ...texture.generator, period, strength, rotation } };
}

let assetRequest;

function loadTextureAssets() {
  assetRequest ??= (async () => {
    const [raw, grids] = await Promise.all([fetch('/api/detail-tiles.rgba'), fetch('/api/detail-sources')]);
    if (!raw.ok || !grids.ok) throw new Error(t('Die Detailmuster konnten nicht geladen werden.'));
    const [bytes, source] = await Promise.all([raw.arrayBuffer(), grids.json()]);
    if (bytes.byteLength !== SOURCE_DETAIL_SIZE ** 2 * 4) throw new Error(t('Die Detailmuster sind ungültig.'));
    return { atlas: new Uint8Array(bytes), source };
  })().catch(error => {
    assetRequest = null;
    throw error;
  });
  return assetRequest;
}

export async function restoreTextureRecipes(textures, recipes, used) {
  const missing = used.filter(id => !Object.hasOwn(textures, id));
  if (!missing.length) return;
  const assets = await loadTextureAssets();
  for (const id of missing) {
    const recipe = recipes[id];
    textures[id] = makeMaterial(recipe.label, recipeSettings(recipe), assets);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

export function setupTextureCreator({ getTextures, getLibrary, editLibraryEntry, getSelected, getTileSize, worldSize, canOpen, save }) {
  const dialog = document.getElementById('texture-creator');
  const form = dialog.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const canvas = dialog.querySelector('canvas');
  const info = dialog.querySelector('[role="status"]');
  const actions = [...dialog.querySelectorAll('button[type="submit"]')];
  const [saveButton, copyButton] = actions;
  const savedTextures = dialog.querySelector('[data-saved-textures]');
  const examples = dialog.querySelector('[data-examples]');
  examples.replaceWith(...standardTextureOptions());
  const gallery = dialog.querySelector('.texture-library-grid');
  const galleryScroll = dialog.querySelector('.texture-library-scroll');
  const libraryEmpty = dialog.querySelector('.texture-library-empty');
  const menu = document.getElementById('texture-library-menu');
  const editDialog = document.getElementById('texture-library-edit');
  const editForm = editDialog.querySelector('form');
  const editName = editForm.elements.namedItem('name');
  const editTitle = document.getElementById('texture-library-edit-title');
  const editNote = document.getElementById('texture-library-edit-note');
  const editError = editDialog.querySelector('[data-library-error]');
  const editCancel = editDialog.querySelector('[data-library-cancel]');
  const editConfirm = editDialog.querySelector('[data-library-confirm]');
  let menuItem, editingEntry;
  const thumbnailCache = new Map(), thumbnails = new Map(), visibleThumbnails = new Set();
  const thumbnailSize = 96;
  let thumbnailFrame = 0;
  const baseCache = { key: '', pixels: null }, detailCache = { key: '', pixels: null };
  let assets, previewTimer, saving = false, mode = 'combined';

  for (const [id, material] of Object.entries(CREATOR_PATTERNS)) {
    field('pattern').append(new Option(material.label, id));
    field('overlayPattern').append(new Option(material.label, id));
  }
  DETAIL_PATTERNS.forEach((label, index) => {
    field('detailPattern').append(new Option(label, index));
    field('detailOverlay').append(new Option(label, index));
  });
  const sliderSetters = Object.fromEntries(Object.entries(SLIDERS).map(([name, spec]) =>
    [name, rangeField(form.querySelector(`[data-slider="${name}"]`), name, spec, spec.initial)]));
  const groups = [
    { select: 'pattern', field: 'baseParams', controls: BASE_PATTERN_PARAMETERS, prefix: t('Basismuster') },
    { select: 'overlayPattern', field: 'overlayParams', controls: BASE_PATTERN_PARAMETERS, prefix: t('Zweite Ebene') },
    { select: 'detailPattern', field: 'detailParams', controls: DETAIL_PARAMETERS, prefix: t('Detailmuster') },
    { select: 'detailOverlay', field: 'detailOverlayParams', controls: DETAIL_PARAMETERS, prefix: t('Zweites Detailmuster') },
  ];

  function patternFields(group, stored = {}) {
    const id = field(group.select).value;
    const container = form.querySelector(`[data-parameters="${group.field}"]`);
    const controls = group.controls[id] ?? {};
    const details = container.closest('details');
    const label = field(group.select).selectedOptions[0]?.textContent;
    details.hidden = Object.keys(controls).length === 0;
    details.querySelector('summary').textContent = t`${group.prefix} bearbeiten · ${label}`;
    container.replaceChildren(...Object.entries(controls).map(([key, spec]) => {
      const row = document.createElement('label');
      rangeField(row, `${group.field}-${key}`, spec, stored?.[key] ?? spec.initial);
      return row;
    }));
  }

  const stringFields = ['color', 'accentColor', 'overlayPattern', 'overlayColor', 'blendMode', 'detailOverlay'];
  const numbers = [...Object.keys(SLIDERS), 'seed', 'overlaySeed', 'detailSeed', 'detailNoiseSeed', 'period'];
  function readSettings() {
    const pattern = field('pattern').value;
    const defaults = texturePreset(pattern);
    const settings = { pattern, detailPattern: Number(field('detailPattern').value), detailInvert: field('detailInvert').checked };
    for (const key of stringFields) settings[key] = field(key).value || defaults[key];
    for (const key of numbers) {
      const input = field(key);
      settings[key] = input.validity.valid && Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : defaults[key];
    }
    for (const group of groups) {
      const controls = group.controls[field(group.select).value] ?? {};
      settings[group.field] = Object.fromEntries(Object.keys(controls).map(key =>
        [key, field(`${group.field}-${key}`).valueAsNumber]));
    }
    return settings;
  }

  function render() {
    if (!dialog.open || !assets) return;
    const settings = readSettings();
    const size = settings.detailPattern === 5 || settings.detailOverlay === '5' ? BASE_SIZE : SOURCE_DETAIL_SIZE;
    const baseKey = JSON.stringify([size, Object.entries(settings).filter(([key]) =>
      !key.startsWith('detail') && !['period', 'strength', 'rotation'].includes(key))]);
    const fromBase = usesBaseDetail(settings);
    if ((mode !== 'detail' || fromBase) && baseCache.key !== baseKey) {
      baseCache.pixels = generateBase(settings, size);
      baseCache.key = baseKey;
    }
    const detailKey = JSON.stringify([Object.entries(settings).filter(([key]) => key.startsWith('detail')), fromBase ? baseKey : null]);
    if (mode !== 'base' && detailCache.key !== detailKey) {
      detailCache.pixels = generateDetail(settings, assets, fromBase ? baseCache.pixels : null);
      detailCache.key = detailKey;
    }
    const pixels = previewPixels(baseCache.pixels, detailCache.pixels, settings, size, mode, getTileSize(field('source').value) ?? worldSize);
    const dimension = mode === 'detail' ? CUSTOM_DETAIL_SIZE : size;
    canvas.width = canvas.height = dimension;
    canvas.getContext('2d').putImageData(new ImageData(pixels, dimension, dimension), 0, 0);
  }

  function refresh() {
    form.querySelector('[data-overlay-controls]').hidden = field('overlayPattern').value === 'none';
    form.querySelector('[data-mask-level]').hidden = field('blendMode').value !== 'mask';
    form.querySelector('[data-detail-blend]').hidden = field('detailOverlay').value === 'none';
    clearTimeout(previewTimer);
    previewTimer = setTimeout(render, 75);
  }

  function loadSource() {
    const id = field('source').value;
    const projectTexture = getTextures()[id];
    const texture = projectTexture ?? getLibrary()[id];
    const settings = texture ? recipeSettings(texture) : texturePreset(id === 'new' ? 'noise' : id, worldSize);
    for (const key of [...stringFields, ...numbers, 'pattern', 'detailPattern']) {
      if (sliderSetters[key]) sliderSetters[key](settings[key]);
      else field(key).value = settings[key];
    }
    field('detailInvert').checked = settings.detailInvert;
    for (const group of groups) patternFields(group, settings[group.field]);
    field('label').value = texture?.label ?? (id === 'new' ? t('Neue Textur') : t`${STANDARD_TEXTURES[id].label} – Variante`);
    saveButton.textContent = projectTexture ? t('Textur aktualisieren') : texture ? t('Zur Karte hinzufügen') : t('Zum Editor hinzufügen');
    copyButton.hidden = !texture;
    info.textContent = projectTexture ? t('Basis und Detail werden auf den mit dieser Textur bemalten Flächen aktualisiert.') : '';
    showLibrarySelection(id);
    refresh();
  }

  function drawThumbnail(canvas, pixels) {
    canvas.getContext('2d').putImageData(new ImageData(pixels, thumbnailSize, thumbnailSize), 0, 0);
  }

  function scheduleThumbnails() {
    if (!assets || !dialog.open || thumbnailFrame || !visibleThumbnails.size) return;
    thumbnailFrame = requestAnimationFrame(() => {
      thumbnailFrame = 0;
      const card = visibleThumbnails.values().next().value;
      if (!dialog.open || !card) return;
      visibleThumbnails.delete(card);
      observer.unobserve(card);
      const { id, settings, key, canvas, period } = thumbnails.get(card);
      try {
        const base = generateBase(settings, thumbnailSize);
        const detail = generateDetail(settings, assets);
        const pixels = previewPixels(base, detail, settings, thumbnailSize, 'combined', period);
        drawThumbnail(canvas, pixels);
        thumbnailCache.set(id, { key, pixels });
      } catch (error) {
        console.warn(t('Die Texturvorschau konnte nicht erzeugt werden.'), error);
      }
      scheduleThumbnails();
    });
  }

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!thumbnails.has(target)) continue;
      if (isIntersecting) visibleThumbnails.add(target);
      else visibleThumbnails.delete(target);
    }
    scheduleThumbnails();
  }, { root: galleryScroll });

  function showLibrarySelection(id) {
    for (const [card, thumbnail] of thumbnails) card.setAttribute('aria-pressed', String(thumbnail.id === id));
  }

  function showLibraryMenu(trigger, entry) {
    if (saving || (menu.matches(':popover-open') && menuItem?.trigger === trigger)) {
      if (menu.matches(':popover-open')) menu.hidePopover();
      return;
    }
    if (menu.matches(':popover-open')) menu.hidePopover();
    menuItem = { ...entry, trigger };
    menu.showPopover({ source: trigger });
    const bounds = trigger.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(bounds.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
    const below = bounds.bottom + 4;
    menu.style.top = `${below + menu.offsetHeight <= innerHeight - 8 ? below : Math.max(8, bounds.top - menu.offsetHeight - 4)}px`;
    trigger.setAttribute('aria-expanded', 'true');
    menu.querySelector('button').focus();
  }

  menu.addEventListener('beforetoggle', event => {
    if (event.newState === 'closed') menuItem?.trigger.setAttribute('aria-expanded', 'false');
  });
  galleryScroll.addEventListener('scroll', () => {
    if (menu.matches(':popover-open')) menu.hidePopover();
  });

  function showLibrary(entries) {
    observer.disconnect();
    cancelAnimationFrame(thumbnailFrame);
    thumbnailFrame = 0;
    visibleThumbnails.clear();
    thumbnails.clear();
    const ids = new Set(entries.map(([id]) => id));
    for (const id of thumbnailCache.keys()) if (!ids.has(id)) thumbnailCache.delete(id);

    gallery.replaceChildren(...entries.map(([id, texture]) => {
      const tile = document.createElement('div');
      tile.className = 'texture-library-tile';
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'texture-library-card';
      card.title = texture.label;
      const image = document.createElement('canvas');
      image.width = image.height = thumbnailSize;
      image.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.textContent = texture.label;
      card.append(image, name);
      card.addEventListener('click', () => {
        if (saving || field('source').value === id) return;
        field('source').value = id;
        loadSource();
      });
      const settings = recipeSettings(texture);
      const period = getTileSize(id) ?? worldSize;
      const key = JSON.stringify([settings, period]);
      const cached = thumbnailCache.get(id);
      thumbnails.set(card, { id, settings, key, canvas: image, period });
      image.style.backgroundColor = settings.color;
      if (cached?.key === key) drawThumbnail(image, cached.pixels);
      else observer.observe(card);

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'texture-library-tile-menu';
      trigger.dataset.textureId = id;
      trigger.setAttribute('aria-label', t`${texture.label} verwalten`);
      trigger.setAttribute('aria-controls', menu.id);
      trigger.setAttribute('aria-expanded', 'false');
      trigger.textContent = '⋯';
      trigger.addEventListener('click', () => showLibraryMenu(trigger, { id, label: texture.label }));
      tile.append(card, trigger);
      return tile;
    }));
    libraryEmpty.hidden = Boolean(entries.length);
  }

  function refreshLibrarySources(selected) {
    const library = getLibrary(), textures = getTextures();
    const sorted = entries => entries.sort(([, a], [, b]) => a.label.localeCompare(b.label, locale));
    const sources = Object.fromEntries(Object.entries({ ...library, ...textures }).filter(([id, texture]) => textureRecipe(id, texture)));
    savedTextures.replaceChildren(...sorted(Object.entries(sources)).map(([id, texture]) => new Option(texture.label, id)));
    field('source').value = Object.hasOwn(STANDARD_TEXTURES, selected) || Object.hasOwn(sources, selected) ? selected : 'new';
    showLibrary(sorted(Object.entries(library).map(([id, entry]) => {
      const texture = textures[id] ?? entry;
      return [id, { ...texture, label: entry.label }];
    }).filter(([id, texture]) => textureRecipe(id, texture))));
    showLibrarySelection(field('source').value);
  }

  for (const button of menu.querySelectorAll('[data-library-action]')) {
    button.addEventListener('click', () => {
      if (saving || !menuItem) return;
      const remove = button.dataset.libraryAction === 'delete';
      editingEntry = { ...menuItem, remove };
      menu.hidePopover();
      editTitle.textContent = remove ? t('Textur aus der Bibliothek löschen') : t('Textur umbenennen');
      editNote.hidden = !remove;
      editNote.textContent = t`„${editingEntry.label}“ aus der Bibliothek löschen? In Karten verwendete Kopien bleiben dort verfügbar.`;
      editName.closest('label').hidden = remove;
      editName.value = editingEntry.label;
      editConfirm.textContent = remove ? t('Löschen') : t('Speichern');
      editConfirm.className = remove ? 'secondary danger' : 'primary';
      editError.hidden = true;
      editDialog.showModal();
      if (remove) editCancel.focus();
      else {
        editName.focus();
        editName.select();
      }
    });
  }

  editCancel.addEventListener('click', () => { if (!saving) editDialog.close(); });
  editDialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  editDialog.addEventListener('close', () => {
    if (!editingEntry) return;
    const trigger = gallery.querySelector(`[data-texture-id="${editingEntry.id}"]`);
    (trigger ?? gallery.querySelector('button') ?? field('source')).focus({ preventScroll: true });
    editingEntry = null;
  });
  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !editingEntry || !canOpen()) return;
    const { id, label: oldLabel, remove } = editingEntry;
    const label = remove ? null : editName.value.trim();
    if (label === '') {
      editError.textContent = t('Gib der Textur einen Namen.');
      editError.hidden = false;
      editName.focus();
      return;
    }
    saving = true;
    editConfirm.disabled = editCancel.disabled = true;
    editError.hidden = true;
    try {
      if (!await editLibraryEntry(id, label)) throw new Error(t('Die Änderung konnte nicht gespeichert werden.'));
      const current = field('source').value;
      refreshLibrarySources(current);
      if (field('source').value !== current) loadSource();
      else if (!remove && id === current && field('label').value === oldLabel) field('label').value = label;
      info.textContent = remove ? t`Aus der Bibliothek gelöscht · ${oldLabel}` : t`Umbenannt · ${label}`;
      editDialog.close();
    } catch (error) {
      console.warn(t('Die Texturbibliothek konnte nicht geändert werden.'), error);
      editError.textContent = t('Die Änderung konnte nicht gespeichert werden.');
      editError.hidden = false;
    } finally {
      saving = false;
      editConfirm.disabled = editCancel.disabled = false;
    }
  });

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    observer.disconnect();
    cancelAnimationFrame(thumbnailFrame);
    thumbnailFrame = 0;
    visibleThumbnails.clear();
  });

  async function loadAssets() {
    actions.forEach(button => { button.disabled = true; });
    canvas.hidden = true;
    try {
      assets = await loadTextureAssets();
      actions.forEach(button => { button.disabled = false; });
      canvas.hidden = false;
      render();
      scheduleThumbnails();
    } catch (error) {
      info.textContent = error.message;
    }
  }

  function switchButtons(selector, dataKey, activate) {
    const buttons = [...dialog.querySelectorAll(selector)];
    for (const button of buttons) {
      button.addEventListener('click', () => {
        for (const candidate of buttons) candidate.setAttribute('aria-pressed', String(candidate === button));
        activate(button.dataset[dataKey], button);
      });
    }
  }

  switchButtons('[data-preview]', 'preview', (key, button) => {
    mode = key;
    canvas.setAttribute('aria-label', button.textContent);
    render();
  });
  switchButtons('[data-edit-layer]', 'editLayer', key => {
    for (const section of form.querySelectorAll('[data-layer]')) section.hidden = section.dataset.layer !== key;
  });
  function openCreator() {
    if (!canOpen() || dialog.open) return;
    refreshLibrarySources(getSelected());
    loadSource();
    dialog.showModal();
    loadAssets();
  }

  for (const button of document.querySelectorAll('[data-texture-creator-open]')) {
    button.addEventListener('click', openCreator);
    button.disabled = false;
  }
  for (const group of groups) {
    field(group.select).addEventListener('change', () => {
      patternFields(group);
      refresh();
    });
  }
  field('source').addEventListener('change', loadSource);
  form.addEventListener('input', refresh);
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  dialog.querySelector('[data-close]').addEventListener('click', () => { if (!saving) dialog.close(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !assets || !canOpen()) return;
    const label = field('label').value.trim();
    if (!label) {
      info.textContent = t('Gib der Textur einen Namen.');
      field('label').focus();
      return;
    }
    saving = true;
    actions.forEach(button => { button.disabled = true; });
    const source = field('source').value;
    const id = event.submitter !== copyButton && (getTextures()[source]?.generator || getLibrary()[source]) ? source : null;
    const settings = readSettings();
    info.textContent = t('Textur wird gespeichert …');
    try {
      const pigment = makeMaterial(label, settings, assets);
      if (await save(id, pigment)) dialog.close();
      else info.textContent = t('Die Textur konnte nicht im Kartenentwurf gespeichert werden.');
    } catch (error) {
      console.warn(t('Die Textur konnte nicht erstellt werden.'), error);
      info.textContent = t('Die Textur konnte nicht erstellt werden.');
    } finally {
      saving = false;
      actions.forEach(button => { button.disabled = false; });
    }
  });

  return dialog;
}
