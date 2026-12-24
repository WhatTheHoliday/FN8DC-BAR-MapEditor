import { t } from './i18n.js';
import { projectDraft } from '/resize.js';
import { standardTextureOptions } from '/texture-creator.js';
import { DEFAULT_TEXTURE_TILING } from '/texture.js';

const NEW_MAP_METAL_FACTOR = 2;
const NEW_MAP_SPOT_STRENGTH = 72;

export const initialMapKey = id => `new-map/${id}/settings`;
export const newMapDraftKey = id => `new-map/${id}/draft`;

export function waterLevelBounds(minHeight, maxHeight, current = 0) {
  // Keep the sea-level reference and any saved water plane reachable.
  return { min: Math.min(minHeight, 0, current), max: Math.max(maxHeight, 0, current) };
}

export function fitsRelativeHeights(minHeight, maxHeight, waterLevel) {
  const low = Math.fround(minHeight - waterLevel), high = Math.fround(maxHeight - waterLevel);
  return Number.isFinite(low) && Number.isFinite(high) && low < high;
}

export function newMapMetadata(defaults, settings) {
  const { width, depth, minHeight, maxHeight, waterLevel, withStarts } = settings;
  const worldX = width * defaults.sizeUnit, worldZ = depth * defaults.sizeUnit;
  const starts = worldX >= worldZ
    ? [[worldX / 4, worldZ / 2], [3 * worldX / 4, worldZ / 2]]
    : [[worldX / 2, worldZ / 4], [worldX / 2, 3 * worldZ / 4]];
  return {
    ...defaults, ...settings.mapText, width, depth, minHeight, maxHeight, waterLevel,
    textureSource: [0, 0, 0, 0, worldX / defaults.heightStep - 1, worldZ / defaults.heightStep - 1],
    starts: withStarts ? starts : [], metalSpots: [],
  };
}

export function flatHeights(map, elevation) {
  const sample = Math.round((elevation - map.minHeight) / (map.maxHeight - map.minHeight) * 65535);
  return new Uint16Array((map.cellsX + 1) * (map.cellsZ + 1)).fill(sample);
}

export function setupNewMapDialog(defaults, db, canOpen, status) {
  const button = document.getElementById('new-map');
  const dialog = document.getElementById('new-map-dialog');
  const form = document.getElementById('new-map-form');
  const error = document.getElementById('new-map-error');
  const submit = form.querySelector('button[type="submit"]');
  const field = name => form.elements.namedItem(name);
  const number = name => field(name).valueAsNumber;
  field('width').max = field('depth').max = defaults.maxSize;
  const water = field('waterLevel');
  function updateWaterBounds() {
    const min = number('minHeight'), max = number('maxHeight');
    if (Number.isFinite(min) && Number.isFinite(max) && min < max) {
      Object.assign(water, waterLevelBounds(min, max));
    }
  }
  updateWaterBounds();
  for (const name of ['minHeight', 'maxHeight']) field(name).addEventListener('input', updateWaterBounds);
  field('maxMetal').value = NEW_MAP_METAL_FACTOR;
  field('extractorRadius').value = defaults.defaultExtractorRadius;
  field('minWind').value = defaults.defaultMinWind;
  field('maxWind').value = defaults.defaultMaxWind;
  field('material').replaceChildren(...standardTextureOptions());

  button.disabled = false;
  button.addEventListener('click', () => {
    if (!canOpen()) return;
    error.hidden = true;
    dialog.showModal();
  });
  document.getElementById('close-new-map').addEventListener('click', () => dialog.close());
  form.addEventListener('input', () => { error.hidden = true; });
  form.addEventListener('invalid', ({ target }) => {
    const details = target.closest('details');
    if (details) details.open = true;
  }, true);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const mapText = Object.fromEntries(['name', 'shortName', 'description'].map(key => [key, field(key).value.trim()]));
    const minHeight = number('minHeight'), maxHeight = number('maxHeight');
    const elevation = number('elevation'), waterLevel = number('waterLevel');
    const maxMetal = number('maxMetal'), extractorRadius = number('extractorRadius');
    const minWind = number('minWind'), maxWind = number('maxWind');
    let problem = '';
    if (!mapText.name) problem = t('Gib einen Kartennamen ein.');
    else if (!fitsRelativeHeights(minHeight, maxHeight, waterLevel)) {
      problem = t('Das Höhenminimum muss unter dem Maximum liegen und in das SMF-Format passen.');
    } else if (elevation < minHeight || elevation > maxHeight) {
      problem = t('Die Grundhöhe muss innerhalb des Höhenbereichs liegen.');
    } else if (!Number.isFinite(Math.fround(maxMetal)) || !Number.isFinite(Math.fround(extractorRadius))) {
      problem = t('Metallfaktor und Extraktorradius müssen in das SMF-Format passen.');
    } else if (minWind > maxWind || !Number.isFinite(Math.fround(maxWind))) {
      problem = t('Der Mindestwind darf den Höchstwind nicht überschreiten. Beide Werte müssen ins Format passen.');
    }
    if (problem) {
      error.textContent = problem;
      error.hidden = false;
      return;
    }
    submit.disabled = true;
    try {
      const id = crypto.randomUUID();
      await projectDraft(db, {
        mapText, width: number('width'), depth: number('depth'), minHeight, maxHeight, elevation, waterLevel,
        material: field('material').value, withStarts: field('withStarts').checked,
        newSpotStrength: NEW_MAP_SPOT_STRENGTH,
        groundResolution: 8, materialVersion: 2, groundTiling: DEFAULT_TEXTURE_TILING,
        mexLayoutVersion: defaults.mexLayoutVersion,
        mapSetup: { author: field('author').value.trim(), maxMetal, extractorRadius, minWind, maxWind },
      }, initialMapKey(id));
      status(t('Neue Karte wird geöffnet …'));
      location.assign(`/?project=${id}`);
    } catch (reason) {
      console.warn(t('Die neue Karte konnte nicht gespeichert werden.'), reason);
      error.textContent = t('Der Browser konnte die neue Karte nicht lokal speichern.');
      error.hidden = false;
      submit.disabled = false;
    }
  });
}
