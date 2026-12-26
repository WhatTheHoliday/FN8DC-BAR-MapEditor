import { language, locale, localizePage, reloadInLanguage, t } from './i18n.js';
import { loadMapImagePreview, mapImagePreviewProjection } from '/map-image-preview.js';
import { captureShapePatch, detachShape, heightPatchFields, mergeShapeUndo, paintPatchFields, protectShapeChanges, resizeTerrainShape, restoreShapePatch, terrainShapePicker } from '/terrain-shapes.js';
import { groundTilePosition, mirrorGroundTiles, paintGroundCoverage, paintGroundTiles, repaintGroundTiles, resizeGroundTiles, restoreGroundTiles } from '/ground-paint.js';
import { createViewport } from '/terrain.js';
import { BRUSHES, BRUSH_LIBRARY_KEY, BRUSH_SHAPES, LEVEL_BRUSH_CORE, brushBounds, brushThumbnail, combineBounds, createBrushPath, createBrushStamp, createFeatureScatter, decodeHeights, encodeBytes, encodeHeights, heightExtents, insertSplineKnot, paint, rampLayout, rampOutline, readBrushPng, remapHeights, sculptRamp, sculptSpline, splineControl, splinePath } from '/brush.js';
import { ANCHORS, TEXTURE_LIBRARY_KEY, collectTextureRecipes, openProjects, projectColors, projectDraft, resizeColors, resizeHeights, resizeLayout, resizeMask, withSize } from '/resize.js';
import { DEFAULT_BEACH, DEFAULT_CUSTOM_DETAIL_PERIOD, DEFAULT_CUSTOM_DETAIL_STRENGTH, DEFAULT_SLOPE_ROCK, DEFAULT_TEXTURE_TILING, MATERIALS, TEXTURE_TILE_CELLS, affectedTexels, applyBeachTexture, applyMexTexture, applySeabedTexture, applySlopeRock, beachAffectedBounds, compositeMapImage, createMapImageProjector, detailRaster, encodeTexture, groundMaterialSampler, makeBaseGrain, makeDetailMask, makeGroundColors, mapDetailRaster, normalizeDetailMask, paintProjectionSlopeMask, paintProjectionTexture, paintRampTexture, paintSplineTexture, paintTerrainBrushTexture, paintTexture, paintTextureMask, readDetailTexture, readMapImagePreview, readTextureImage, repaintTextureColors, resizeMapImage, resizeTextureTile, restoreDetailTexel, restoreTexel, rotateTextureMaterial, updateSculptPreview, waterPreviewSurface } from '/texture.js';
import { STANDARD_TEXTURE_GROUPS, makeStandardMaterials, materialBaseGrain, restoreTextureRecipes, setupTextureCreator, textureRecipe } from '/texture-creator.js';
import { createModelTool } from '/model-tool.js';
import { MAX_RING_PLAYERS, MIRROR_REGIONS, centeredMirrorPoints, centeredMirrorRaster, mirrorNormal, mirrorPoints, mirrorRaster, mirrorTiles, originalTiles, resizeTiles, ringDirections, ringPoints, ringRaster, symmetryCopies, symmetryHeading, symmetryPoint, symmetryTransforms } from '/mirror.js';
import { setupMovementOverlay } from '/movement.js';
import { fitsRelativeHeights, flatHeights, initialMapKey, newMapDraftKey, newMapMetadata, setupNewMapDialog, waterLevelBounds } from '/new-map.js';
import { addRangeNumberFields, rangeValue, setRangeValue } from '/range-number.js';
import { backgroundMetal, checkMexSpots, MEX_CHECKS } from '/mex-check.js';

const $ = id => document.getElementById(id);
localizePage();
const languageSelect = $('editor-language');
languageSelect.value = language;
let prepareLanguageChange = async () => true;
let canImportMap = () => true;
languageSelect.addEventListener('change', async () => {
  const nextLanguage = languageSelect.value;
  if (nextLanguage === language) return;
  languageSelect.disabled = true;
  if (await prepareLanguageChange()) {
    if (reloadInLanguage(nextLanguage)) return;
    status(t('Der Editor konnte die Spracheinstellung nicht speichern.'), true);
  }
  languageSelect.value = language;
  languageSelect.disabled = false;
});
addRangeNumberFields();
const maskBrushLayers = { 'slope-mask': 'slope', 'slope-erase': 'slope', 'beach-mask': 'beach', 'beach-erase': 'beach' };
const maskNames = { slope: t('Felsmaske'), beach: t('Strandmaske') };
const isMaskBrush = mode => Object.hasOwn(maskBrushLayers, mode);
const isTextureEdit = mode => mode === 'texture' || mode === 'mex-texture';
const isHeightBrush = mode => Object.hasOwn(BRUSHES, mode) && !isTextureEdit(mode) && !isMaskBrush(mode);
const draftKey = 'bar-map-editor/kiesbecken-v0.1/metal-spots';
const legacyHeightDraftKey = 'bar-map-editor/kiesbecken-v0.1/heights';
const heightDraftKey = 'bar-map-editor/kiesbecken-v0.1/heights-v2';
const brushShapeKey = 'bar-map-editor/brush-shape';
const list = $('spot-list');
const exportButton = $('export');
const importButton = $('import-map');
const importFile = $('import-file');
const { elements } = $('position-form');
const toolButtons = Object.fromEntries(['select', 'place', 'start', 'feature', ...Object.keys(BRUSHES), 'ramp', 'spline', 'model', 'map-image'].map(mode => [mode, $(`${mode}-tool`)]));
const DEFAULT_IMAGE_POSE = { x: 0, z: 0, rotation: 0, scale: 1 };
const placement = { place: 'metal', start: 'start', feature: 'feature' };
const markerNames = { metal: t('Metallspot'), start: t('Startposition'), feature: t('Objekt') };
const featureBrushes = { brush: { color: '#b5e5bb' }, erase: { color: '#f6ae91' } };
const featureModes = ['single', 'brush', 'erase'];

function loadHeights(original, map) {
  try {
    const saved = localStorage.getItem(heightDraftKey);
    const legacy = saved ? null : localStorage.getItem(legacyHeightDraftKey);
    if (saved || legacy) {
      const heights = decodeHeights(Uint8Array.from(atob(saved ?? legacy), char => char.charCodeAt(0)), original.length);
      return legacy ? remapHeights(heights, { ...map, maxHeight: map.legacyMaxHeight }, map) : heights;
    }
  } catch (error) {
    console.warn(t('Der lokale Geländeentwurf konnte nicht geladen werden.'), error);
  }
  return original.slice();
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').dataset.error = error;
}

async function get(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error ?? t`Laden fehlgeschlagen (${response.status}).`);
  }
  return response;
}

const barSettingsDialog = $('bar-settings-dialog');
const barSettingsForm = $('bar-settings-form');
const barPath = $('bar-data-path');
const barSettingsError = $('bar-settings-error');
const saveBarSettings = barSettingsForm.querySelector('button[type="submit"]');
let onBarDataChanged = () => {};

function showBarSettingsError(message) {
  barSettingsError.textContent = message;
  barSettingsError.hidden = !message;
}

$('bar-settings').addEventListener('click', async () => {
  showBarSettingsError('');
  barPath.disabled = saveBarSettings.disabled = true;
  barSettingsDialog.showModal();
  try {
    const { barData } = await (await get('/api/editor-settings')).json();
    barPath.value = barData;
  } catch (error) {
    showBarSettingsError(error.message);
  } finally {
    barPath.disabled = saveBarSettings.disabled = false;
    if (barSettingsDialog.open) barPath.focus();
  }
});
$('close-bar-settings').addEventListener('click', () => barSettingsDialog.close());
barPath.addEventListener('input', () => showBarSettingsError(''));
barSettingsForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (saveBarSettings.disabled) return;
  saveBarSettings.disabled = true;
  showBarSettingsError('');
  try {
    const response = await fetch('/api/editor-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ barData: barPath.value }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    barPath.value = result.barData;
    barSettingsDialog.close();
    onBarDataChanged();
    status(t('BAR-Installationspfad gespeichert.'));
  } catch (error) {
    showBarSettingsError(error.message);
  } finally {
    saveBarSettings.disabled = false;
  }
});

importButton.addEventListener('click', () => { if (canImportMap()) importFile.click(); });
importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  importFile.value = '';
  if (!file || !canImportMap()) return;
  if (!file.name.toLowerCase().endsWith('.sd7') || file.size > 256 * 1024 * 1024) {
    status(t('Wähle eine SD7-Datei mit höchstens 256 MiB.'), true);
    return;
  }
  importButton.disabled = true;
  importButton.querySelector('span').textContent = t('Import läuft …');
  status(t`${file.name} wird geöffnet.`);
  try {
    const response = await fetch('/api/import', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    location.assign(`/?map=${result.id}`);
  } catch (error) {
    status(error.message || t('Die SD7-Datei konnte nicht geöffnet werden.'), true);
    importButton.disabled = false;
    importButton.querySelector('span').textContent = t('SD7 öffnen');
  }
});

async function init() {
  const params = new URLSearchParams(location.search);
  const importId = params.get('map');
  const projectId = params.get('project');
  if (importId && !/^[a-f0-9]{64}$/.test(importId)) throw new Error(t('Die Kartenadresse ist ungültig.'));
  if (projectId && (importId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(projectId))) {
    throw new Error(t('Die Projektadresse ist ungültig.'));
  }
  const api = importId ? `/api/import/${importId}` : '/api';
  $('open-kiesbecken').hidden = !importId && !projectId;
  const draftId = projectId ? newMapDraftKey(projectId) : importId ?? undefined;
  const [defaults, heightBytes, diffuse, metalBytes] = await Promise.all(projectId ? [
    get('/api/map').then(response => response.json()),
  ] : [
    get(`${api}/map`).then(response => response.json()),
    get(`${api}/heights`).then(response => response.arrayBuffer()),
    get(`${api}/diffuse.png`).then(response => response.blob()).then(blob => createImageBitmap(blob)),
    importId ? get(`${api}/metal`).then(response => response.arrayBuffer()) : null,
  ]);
  let projectDb, saved, newMap, customBrushes;
  try {
    projectDb = await openProjects();
    if (projectId) newMap = await projectDraft(projectDb, undefined, initialMapKey(projectId));
    saved = await projectDraft(projectDb, undefined, draftId);
    customBrushes = await projectDraft(projectDb, undefined, BRUSH_LIBRARY_KEY);
  } catch (error) {
    console.warn(t('Der lokale Kartenentwurf konnte nicht geöffnet werden.'), error);
  }
  if (projectId && !newMap) throw new Error(t('Dieses Projekt wurde in diesem Browser nicht gefunden.'));
  if (newMap && !newMap.mexLayoutVersion && newMap.mapSetup.extractorRadius === defaults.legacyExtractorRadius) {
    newMap = { ...newMap, mapSetup: { ...newMap.mapSetup, extractorRadius: defaults.defaultExtractorRadius } };
  }
  const metadata = newMap ? newMapMetadata(defaults, newMap) : defaults;
  function textureRecipes(textures) {
    return Object.fromEntries(Object.entries(textures ?? {}).flatMap(([id, texture]) => {
      const recipe = textureRecipe(id, texture);
      return recipe ? [[id, recipe]] : [];
    }));
  }
  let archiveRecipes = {}, textureLibrary = {};
  let archiveUsedTextures = [], archiveBrushSettings = {};
  if (importId && metadata.editorTextureLibrary) {
    try {
      const entries = await get(`${api}/textures.json`).then(response => response.json());
      archiveRecipes = textureRecipes(entries);
      // Earlier SD7s stored recipes without a usage flag.
      archiveUsedTextures = Object.keys(archiveRecipes).filter(id => entries[id].used !== false);
      archiveBrushSettings = Object.fromEntries(archiveUsedTextures.map(id => [id, entries[id].brush]));
    } catch (error) {
      console.warn(t('Die Texturbibliothek der SD7-Datei konnte nicht geladen werden.'), error);
    }
  }
  if (projectDb) {
    try {
      const current = await projectDraft(projectDb, undefined, TEXTURE_LIBRARY_KEY);
      const older = current === undefined ? await collectTextureRecipes(projectDb, textureRecipe) : {};
      const recovered = { ...older, ...textureRecipes(saved?.customTextures), ...archiveRecipes };
      const missing = Object.keys(recovered).some(id => !Object.hasOwn(current ?? {}, id));
      textureLibrary = current === undefined || missing ?
        await projectDraft(projectDb, existing => ({ ...recovered, ...existing }), TEXTURE_LIBRARY_KEY) : current;
    } catch (error) {
      console.warn(t('Die lokale Texturbibliothek konnte nicht geöffnet werden.'), error);
    }
  }
  const baseMap = withSize(metadata, metadata.width ?? metadata.size, metadata.depth ?? metadata.size);
  if (importId) baseMap.contentSource = [0, 0, 0, 0, baseMap.cellsX, baseMap.cellsZ];
  const minimumStarts = importId || newMap ? 0 : 2;
  const canEditHeights = metadata.editableHeights ?? true;
  const canEditStarts = metadata.editableStarts ?? true;
  if (importId) {
    $('map-origin').textContent = t('Importierte Karte');
  } else if (newMap) {
    $('map-origin').textContent = t('Eigenes Projekt');
  }
  const originalHeights = newMap ? flatHeights(baseMap, newMap.elevation)
    : decodeHeights(new Uint8Array(heightBytes), (baseMap.cellsX + 1) * (baseMap.cellsZ + 1));
  const standardMaterials = makeStandardMaterials(baseMap.heightStep);
  const groundTiling = newMap?.groundTiling ?? 1;
  const newBaseSource = newMap?.materialVersion === 2 ? standardMaterials[newMap.material] : null;
  const newBaseMaterial = newBaseSource ? resizeTextureTile(newBaseSource, TEXTURE_TILE_CELLS / groundTiling) : null;
  const referenceTileSize = TEXTURE_TILE_CELLS * baseMap.heightStep;
  const defaultTileSize = referenceTileSize / DEFAULT_TEXTURE_TILING;
  let baseColors;
  if (newMap) {
    baseColors = makeGroundColors(baseMap, newBaseMaterial ?? MATERIALS[newMap.material]);
  } else {
    const palette = document.createElement('canvas');
    palette.width = diffuse.width;
    palette.height = diffuse.height;
    const ctx = palette.getContext('2d');
    ctx.drawImage(diffuse, 0, 0);
    baseColors = ctx.getImageData(0, 0, palette.width, palette.height).data;
    diffuse.close();
  }
  let map = saved ? withSize({
    ...baseMap, starts: saved.starts, textureSource: saved.textureSource,
    contentSource: saved.contentSource ?? baseMap.contentSource,
    minHeight: saved.minHeight ?? baseMap.minHeight, maxHeight: saved.maxHeight ?? baseMap.maxHeight,
  }, saved.width, saved.depth) : baseMap;
  const startLinks = new WeakMap();
  for (const [index, point] of map.starts.entries()) {
    const link = saved?.startLinks?.[index];
    if (link) startLinks.set(point, link);
  }
  const originalMapText = {
    name: metadata.name, shortName: metadata.shortName, description: metadata.description,
    author: newMap ? newMap.mapSetup.author ?? '' : metadata.author ?? '',
  };
  let mapText = saved?.mapText ?? {};
  const originalResources = Object.fromEntries(Object.entries({ unitSpeedPercent: 100, ...metadata.mapResources }).map(([key, value]) =>
    [key, newMap?.mapSetup[key] ?? value]));
  let mapResources = saved?.mapResources ?? {};
  let heights = saved?.heights ?? (importId || newMap ? originalHeights.slice() : loadHeights(originalHeights, baseMap));
  if (!importId && !newMap && saved && !saved.heightEncoding && (saved.minHeight ?? baseMap.minHeight) === baseMap.minHeight &&
      (saved?.maxHeight ?? baseMap.legacyMaxHeight) === baseMap.legacyMaxHeight) {
    heights = remapHeights(heights, { minHeight: baseMap.minHeight, maxHeight: baseMap.legacyMaxHeight }, baseMap);
    map = { ...map, maxHeight: baseMap.maxHeight };
  }
  let mapImage = saved?.mapImage ?? null;
  let mapImageFullPreview = saved?.mapImageFullPreview ?? false;
  let fullMapImage = null, fullMapFile = null, pendingFullMapFile = null, fullMapLoad = 0, fullMapAbort;
  let nativePreview = saved?.nativePreview !== false;
  const nativeImage = importId ? {
    file: `${api}/diffuse-native.png`, width: baseMap.worldX, height: baseMap.worldZ,
    size: [baseMap.worldX, baseMap.worldZ], fit: 'stretch',
  } : null;
  let imageProjectionSource, imagePreviewProjection;
  let unpaintedColors = mapImage?.colors ?? projectColors(baseColors, map, baseMap.cellsX);
  let colors = saved?.colors ?? unpaintedColors.slice();
  const baseGrain = newMap?.groundResolution === 8 ?
    (newBaseMaterial ? materialBaseGrain(newBaseMaterial, newBaseMaterial.highRes.width / groundTiling) :
      makeBaseGrain(newMap.material, map.heightStep)) : null;
  let groundResolution = [1, 2, 4, 8].includes(saved?.groundResolution)
    ? saved.groundResolution : newMap?.groundResolution ?? 8;
  let groundTiles = saved?.groundTiles ?? new Map();
  let groundOwners = saved?.groundOwners ?? new Map();
  let groundOpacity, baseGrainMask, automaticMask, automaticPaint;
  const automaticResamples = new Map();
  const groundDirty = new Set();
  let groundHover = new Set(), groundHoverBounds = null;
  let detailPaint = saved?.detailPaint ?? null;
  if (saved?.detailPaint === undefined && metadata.editorDetailMask && !mapImage) {
    const response = await get(`${api}/details`);
    const source = new Uint8ClampedArray(await response.arrayBuffer());
    detailPaint = projectColors(source, map, baseMap.cellsX, true);
    // Imported editor masks can deliberately leave some coverage neutral after baking custom detail.
    const length = detailPaint.length;
    for (let i = 0; i < length; i += 4) {
      const remaining = 255 - detailPaint[i] - detailPaint[i + 1] - detailPaint[i + 2] - detailPaint[i + 3];
      if (remaining > 0) {
        detailPaint = detailRaster(detailPaint, length, true);
        detailPaint[length + i + 3] = remaining;
      }
    }
  }
  const defaultDetailExport = !importId || Boolean(metadata.editorDetailMask);
  let detailExport = saved?.detailExport ?? defaultDetailExport;
  let textureTiles = saved?.textureTiles ?? null;
  let placementOps = saved?.placementOps ?? null;
  let editedTexture = Boolean(saved?.colors);
  const customTextures = saved?.customTextures ?? {};
  try {
    await restoreTextureRecipes(customTextures, archiveRecipes, archiveUsedTextures);
  } catch (error) {
    console.warn(t('Die Texturen der SD7 konnten nicht für die Malpalette erzeugt werden.'), error);
    status(t('Die SD7-Texturen konnten nicht für die Malpalette geladen werden.'), true);
  }
  const materials = { ...standardMaterials, ...customTextures };
  for (const [index, [id, texture]] of Object.entries(customTextures).entries()) {
    texture.detailId = index + 1;
    if (textureLibrary[id]?.label) texture.label = textureLibrary[id].label;
  }
  let detailPreview = saved?.hideDetailPreview !== true;
  const standardByDetail = new Map(Object.values(standardMaterials).map(texture => [texture.detailId, texture]));
  const usedStandardDetails = new Set();
  if (newBaseMaterial) usedStandardDetails.add(newBaseMaterial.detailId);
  if (detailPaint?.length > colors.length) {
    for (let i = colors.length; i < 2 * colors.length; i += 4) {
      const id = detailPaint[i] | detailPaint[i + 1] << 8;
      if (standardByDetail.has(id)) usedStandardDetails.add(id);
    }
  }
  for (const shape of saved?.terrainShapes ?? []) {
    for (const patch of [shape.before, shape.after]) {
      for (const texel of patch?.detail?.values() ?? []) {
        const id = Array.isArray(texel) ? texel[1] & 65535 : 0;
        if (standardByDetail.has(id)) usedStandardDetails.add(id);
      }
    }
  }
  let detailTiles = customDetailTiles();
  let previewDetailWeights, previewDetailSurface;
  const terrainBrushMaterials = Object.fromEntries(Object.entries(saved?.terrainBrushMaterials ?? {}).filter(([mode, id]) =>
    isHeightBrush(mode) && Object.hasOwn(materials, id)));
  const terrainBrushMaterial = $('terrain-brush-material');
  const rampMaterial = $('ramp-material');
  const rampTransitionEnabled = $('ramp-transition-enabled');
  const rampTransitionMaterial = $('ramp-transition-material');
  let rampMaterialId = Object.hasOwn(materials, saved?.rampMaterial) ? saved.rampMaterial : '';
  const rampTransition = {
    enabled: saved?.rampTransition?.enabled === true,
    material: Object.hasOwn(materials, saved?.rampTransition?.material) ? saved.rampTransition.material : 'sand',
  };
  const defaultMexTexture = { enabled: !importId, material: 'metal', radius: 64, strength: 16, hardness: 80, irregularity: 65 };
  let mexTexture = { ...defaultMexTexture, ...saved?.mexTexture };
  if (!Object.hasOwn(materials, mexTexture.material)) mexTexture.material = defaultMexTexture.material;
  const tileSizes = { brush: { ...saved?.tileSizes?.brush }, slope: { ...saved?.tileSizes?.slope }, beach: { ...saved?.tileSizes?.beach } };
  const textureAngles = { brush: { ...saved?.textureAngles?.brush }, slope: { ...saved?.textureAngles?.slope }, beach: { ...saved?.textureAngles?.beach } };
  for (const [id, brush] of Object.entries(archiveBrushSettings)) {
    if (!brush || !Object.hasOwn(customTextures, id)) continue;
    if (Number.isInteger(brush.tileSize) && brush.tileSize >= map.heightStep * 2 && brush.tileSize <= map.heightStep * 1024) {
      tileSizes.brush[id] ??= brush.tileSize;
    }
    if (Number.isInteger(brush.rotation) && brush.rotation >= 0 && brush.rotation <= 360) {
      textureAngles.brush[id] ??= brush.rotation;
    }
  }
  let mexPigment = scaledMaterial('brush', mexTexture.material);
  const defaultSlopeRock = importId ? { ...DEFAULT_SLOPE_ROCK, enabled: false } : DEFAULT_SLOPE_ROCK;
  let slopeRock = { ...defaultSlopeRock, ...saved?.slopeRock };
  if (!Object.hasOwn(materials, slopeRock.material)) slopeRock.material = DEFAULT_SLOPE_ROCK.material;
  let slopeTexture = scaledMaterial('slope', slopeRock.material);
  let slopeMask = saved?.slopeMask?.length === map.cellsX * map.cellsZ ? saved.slopeMask : null;
  let beach = { ...DEFAULT_BEACH, ...saved?.beach };
  // Older drafts used dune sand as their automatic beach material.
  if (!saved?.beachMaterialVersion && beach.material === 'sand') beach.material = DEFAULT_BEACH.material;
  let beachMask = saved?.beachMask?.length === map.cellsX * map.cellsZ ? saved.beachMask : null;
  if (!Object.hasOwn(materials, beach.material)) beach.material = DEFAULT_BEACH.material;
  if (!Object.hasOwn(materials, beach.seabedMaterial)) beach.seabedMaterial = DEFAULT_BEACH.seabedMaterial;
  let beachTexture = scaledMaterial('beach', beach.material);
  let seabedTexture = scaledMaterial('beach', beach.seabedMaterial);
  const originalWaterLevel = metadata.waterLevel ?? 0;
  let waterLevel = saved?.waterLevel ?? originalWaterLevel;
  const cell = map.metalCell;
  const halfCell = cell / 2;
  const original = JSON.stringify(map.metalSpots);
  const importedProfiles = new Map((importId ? metadata.metalSpots : []).map((point, i) => [
    point.join(','), { peak: metadata.metalStrengths[i], points: metadata.metalProfiles[i] },
  ]));
  const defaultMetal = { peak: metadata.defaultSpotStrength, points: metadata.defaultMetalProfile };
  const metalBackground = backgroundMetal(metalBytes ? new Uint8Array(metalBytes) : null, baseMap, metadata.metalProfiles);
  let generatedProfileRadius;
  let generatedProfile;
  let nextId = 1;
  let spots = (saved?.spots ?? (importId || newMap ? baseMap.metalSpots : loadDraft())).map(([x, z], i) => ({
    id: nextId++, x, z, source: importId ? (saved ? saved.spotSources[i] : [x, z]) : null,
    flips: saved?.spotFlips?.[i] ?? 0,
    strength: saved?.metalStrengths?.[i] ?? null,
    link: saved?.spotLinks?.[i] ?? undefined,
  }));
  let surfaceColors = new Uint8ClampedArray(colors.length);
  renderSurface(surfaceColors, heights);
  let view;
  try {
    view = createViewport($('viewport'), $('compass'), importId);
    view.setMap(map, heights, surfaceColors);
    refreshGroundPaint();
    view.setWaterLevel(waterLevel);
  } catch (error) {
    console.error(error);
    throw new Error(t('Die 3D-Ansicht benötigt einen Browser mit aktiviertem WebGL 2.'));
  }

  const { canvas } = view;
  const reloadMovementProfiles = setupMovementOverlay(view, async () => (await get('/api/movement')).json());
  const featureCatalog = new Map(metadata.featureCatalog.flatMap(({ icon, items }) =>
    items.map(([id, label]) => [id, { label, icon }])));
  const nativeArchiveFeatures = (metadata.importedFeatures ?? []).filter(point => Number.isInteger(point.nativeSource));
  const luaArchiveFeatures = (metadata.importedFeatures ?? []).filter(point => Number.isInteger(point.luaSource));
  const scriptedArchiveFeatures = (metadata.importedFeatures ?? []).filter(point =>
    point.nativeSource === undefined && point.luaSource === undefined);
  let archiveFeaturePreview;
  const featureCategory = $('feature-category');
  const featureType = $('feature-type');
  const featureRotation = $('feature-rotation');
  const placementRotation = $('feature-placement-rotation');
  const featureDisplay = $('feature-display');
  const featureExtent = $('feature-extent');
  const featureBrushRadius = $('feature-brush-radius');
  const featureBrushDensity = $('feature-brush-density');
  const featureBrushRandom = $('feature-brush-random');
  const featureEraserRadius = $('feature-eraser-radius');
  const featureEraserScope = $('feature-eraser-scope');
  const featureBrushTypeList = $('feature-brush-types');
  const addFeatureBrushType = $('add-feature-brush-type');
  const featureBrushTypes = new Set();
  let featureMode = 'single';
  const featureViewKey = 'bar-map-editor/object-view';
  const featureMixKey = `bar-map-editor/object-mix/${draftId ?? 'kiesbecken-v0.1'}`;
  try {
    if (localStorage.getItem(featureViewKey) === 'symbols') featureDisplay.value = 'symbols';
    const mix = JSON.parse(localStorage.getItem(featureMixKey));
    if (Array.isArray(mix)) {
      for (const type of mix) if (featureCatalog.has(type)) featureBrushTypes.add(type);
    }
  } catch {
    // The preview also works with browser storage disabled.
  }
  view.setFeatureDisplay(featureDisplay.value === 'models');

  const overlayMenu = $('view-overlays');
  const overlaySummary = overlayMenu.querySelector('summary');
  const overlayKey = 'bar-map-editor/view-overlays';
  const overlayMaster = $('overlay-all');
  const overlayItems = $('overlay-items');
  const overlayInputs = {
    shapes: $('overlay-shapes'), mex: $('overlay-mex'), mexLabels: $('overlay-mex-labels'), starts: $('overlay-starts'),
  };
  let savedOverlays;
  try {
    savedOverlays = JSON.parse(localStorage.getItem(overlayKey));
  } catch {
    // All overlays are visible by default.
  }
  overlayMaster.checked = savedOverlays?.enabled !== false;
  for (const [key, input] of Object.entries(overlayInputs)) input.checked = savedOverlays?.[key] !== false;

  function applyOverlayVisibility() {
    const enabled = overlayMaster.checked;
    const items = Object.entries(overlayInputs).map(([key, input]) => [key, input.checked]);
    const visible = Object.fromEntries(items.map(([key, checked]) => [key, enabled && checked]));
    overlayItems.disabled = !enabled;
    view.setOverlayVisibility(visible);
    $('metal-legend').hidden = !visible.mex && !visible.mexLabels;
    $('metal-legend-text').textContent = visible.mexLabels ? t('Metallstärke · T1-Ertrag · Mex-Check') : 'Mex';
    $('start-legend').hidden = !visible.starts;
    return { enabled, ...Object.fromEntries(items) };
  }

  applyOverlayVisibility();
  overlayMenu.addEventListener('change', () => {
    const settings = applyOverlayVisibility();
    try {
      localStorage.setItem(overlayKey, JSON.stringify(settings));
    } catch {
      // The current view still works when storage is disabled.
    }
  });
  document.addEventListener('pointerdown', event => {
    if (overlayMenu.open && !overlayMenu.contains(event.target)) overlayMenu.open = false;
  }, true);
  overlayMenu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !overlayMenu.open) return;
    event.stopPropagation();
    overlayMenu.open = false;
    overlaySummary.focus();
  });

  const draftFeatures = saved?.features ?? [];
  const initialFeatures = [
    ...draftFeatures,
    ...(!saved?.editableNativeFeatures && nativeArchiveFeatures.length ? projectArchiveFeatures(nativeArchiveFeatures) : []),
    ...(!saved?.editableLuaFeatures && luaArchiveFeatures.length ? projectArchiveFeatures(luaArchiveFeatures) : []),
  ];
  let features = initialFeatures.map((point, index) =>
    ({ ...point, id: nextId++, link: saved?.featureLinks?.[index] ?? undefined }));
  for (const [i, group] of metadata.featureCatalog.entries()) featureCategory.add(new Option(group.label, i));
  function availableFeatureTypes(category) {
    const { items } = metadata.featureCatalog[category];
    return featureMode === 'brush' ? items.filter(([id]) => !featureBrushTypes.has(id)) : items;
  }

  function showFeatureTypes(preferred = '') {
    const items = availableFeatureTypes(featureCategory.selectedIndex);
    featureType.replaceChildren(...(items.length ? items.map(([id, label]) => new Option(label, id)) :
      [new Option(t('Keine verfügbaren Typen'), '')]));
    if (items.some(([id]) => id === preferred)) featureType.value = preferred;
    const eraseAll = featureMode === 'erase' && featureEraserScope.value === 'all';
    featureCategory.disabled = eraseAll;
    featureType.disabled = eraseAll || !items.length;
    addFeatureBrushType.disabled = !items.length;
    cancelPreview();
    showFeatureExtent();
  }
  let selected = null;
  let panelKind = 'metal';
  let tool = 'select';
  let material = Object.hasOwn(materials, saved?.brushMaterial) ? saved.brushMaterial :
    newMap?.material ?? archiveUsedTextures.find(id => Object.hasOwn(materials, id)) ?? 'grass';
  let brushTexture = scaledMaterial('brush', material);
  const levelTargetHeight = $('level-target-height');
  let levelHeight = null;
  let pickingLevel = false;
  let topDown = false;
  let gesture = null;
  let previewFrame = 0;
  let previewEvent;
  let texturePreviewPoint = null;
  let terrainBrushPreviewPoint = null;
  const shapeInput = $('brush-shape');
  const rotationInput = $('brush-rotation');
  const randomRotationInput = $('brush-random-rotation');
  const followDirectionInput = $('brush-follow-direction');
  const followOffsetInput = $('brush-follow-offset');
  const followDistanceInput = $('brush-follow-distance');
  const contrastInput = $('brush-contrast');
  let nextBrushRotation = null;
  let brushHeading = 0;
  let brushHeadingPoint = null;
  let hoverBrushPath = null;
  const importedShapes = document.createElement('optgroup');
  importedShapes.label = t('Importierte Pinselformen');
  const brushProfiles = { ...BRUSH_SHAPES, ...customBrushes };
  const brushThumbnails = new Map();
  function brushOption(id, profile) {
    const option = new Option('', id);
    const label = document.createElement('span');
    label.textContent = profile.label;
    const image = new Image(36, 36);
    if (!brushThumbnails.has(id)) brushThumbnails.set(id, brushThumbnail(profile));
    image.src = brushThumbnails.get(id);
    image.alt = '';
    option.append(image, label);
    return option;
  }
  for (const [id, shape] of Object.entries(BRUSH_SHAPES)) shapeInput.add(brushOption(id, shape));
  function showImportedBrushes() {
    const options = Object.entries(brushProfiles).filter(([, profile]) => profile.mask);
    importedShapes.replaceChildren(...options.map(([id, profile]) => brushOption(id, profile)));
    if (options.length && !importedShapes.isConnected) shapeInput.append(importedShapes);
  }
  showImportedBrushes();
  try {
    const preference = JSON.parse(localStorage.getItem(brushShapeKey));
    if (Object.hasOwn(brushProfiles, preference?.shape)) shapeInput.value = preference.shape;
    if (Number.isFinite(preference?.rotation)) setRangeValue(rotationInput, preference.rotation);
    randomRotationInput.checked = preference?.randomRotation === true;
    followDirectionInput.checked = !randomRotationInput.checked && preference?.followDirection === true;
    if (Number.isFinite(preference?.rotationOffset)) setRangeValue(followOffsetInput, preference.rotationOffset);
    else if (followDirectionInput.checked) {
      const previous = rangeValue(rotationInput);
      setRangeValue(followOffsetInput, previous > 180 ? previous - 360 : previous);
    }
    if (Number.isFinite(preference?.followDistance)) setRangeValue(followDistanceInput, preference.followDistance);
    if (Number.isFinite(preference?.contrast)) setRangeValue(contrastInput, preference.contrast);
  } catch {
    // Keep the default brush when browser preferences are unavailable.
  }
  let exporting = false;
  let projecting = false;
  let modelClick = null;
  let shapeClick = null;
  const shapePickers = new WeakMap();
  let waterAdjusting = null;
  let editedHeightmap = hasHeightChanges();
  let terrainFrame = 0;
  const pendingRegions = [];
  const textureBakeQueue = [], textureStrokeRegions = [];
  let bakingTexture = null, textureStrokePixels = null, mixedTexturePreview = false;
  const mapEditing = () => gesture || textureBakeQueue.length > 0;
  canImportMap = () => !mapEditing();
  let sculptPreviewPixels = null, settlingSculpt = false;
  let pendingHeightRefresh = false;
  const terrainUndo = [];
  let terrainShapes = saved?.terrainShapes ?? [];
  const activeShapes = { ramp: null, spline: null, projection: null };
  const terrainShapeNames = { ramp: t('Rampe'), spline: 'Spline', projection: t('Projektion') };
  let nextShapeId = terrainShapes.reduce((max, shape) => Math.max(max, shape.id), 0) + 1;
  let shapeControlEdit = null;
  let fullDraft = Boolean(saved || importId || newMap);
  let resizeUndo = null;
  let resizing = false;
  const resizeDialog = $('resize-dialog');
  const newMapDialog = $('new-map-dialog');
  const mapInfoDialog = $('map-info-dialog');
  const mapInfoForm = $('map-info-form');
  const spotStrength = $('spot-strength');
  const spotTarget = $('spot-target');
  const factorWarning = $('spot-factor-warning');
  const adjustMetalFactor = $('adjust-metal-factor');
  let factorSuggestion = null;
  let metalEditField = null;
  const yieldEstimate = $('spot-yield');
  const mirrorDialog = $('mirror-dialog');
  const mirrorForm = $('mirror-form');
  const mirrorMode = $('mirror-mode');
  let liveMirror = saved?.liveMirror ?? null;
  const liveOptions = { terrain: true, feature: true, metal: true, start: false, ...saved?.liveOptions };
  const liveInputs = Object.entries(liveOptions).map(([kind]) => [kind, $(`live-mirror-${kind}`)]);
  const liveMirrors = kind => liveMirror && liveOptions[kind];
  const liveTerrainMirror = () => liveMirrors('terrain') ? liveMirror : null;
  const mirrorRegions = $('mirror-regions');
  const mirrorFeatures = $('mirror-features');
  const mirrorBoxes = $('mirror-boxes');
  let mirrorSource = 'west';
  let ringSource = 0;
  let centeredSide = 1;
  const mirrorAngle = $('mirror-angle');
  const ringCountInput = $('mirror-ring-count');
  ringCountInput.max = MAX_RING_PLAYERS;
  const mirrorWidth = $('mirror-width');
  const mirrorStarts = $('mirror-starts');
  const resizeForm = $('resize-form');
  const widthInput = $('resize-width');
  const depthInput = $('resize-depth');
  const slopeButton = $('slope-rock');
  const automaticTextureSettings = $('automatic-textures-settings');
  const slopeSettings = $('slope-settings');
  const slopeEnabled = $('slope-enabled');
  const slopeMin = $('slope-min');
  const slopeMax = $('slope-max');
  const slopeTransition = $('slope-transition');
  const slopeMaterial = $('slope-material');
  const brushTileSize = $('brush-tile-size');
  const slopeTileSize = $('slope-tile-size');
  const brushTextureAngle = $('brush-texture-angle');
  const slopeTextureAngle = $('slope-texture-angle');
  const beachSettings = $('beach-settings');
  const beachEnabled = $('beach-enabled');
  const seabedEnabled = $('seabed-enabled');
  const beachMaterial = $('beach-material');
  const seabedMaterial = $('seabed-material');
  const beachMaxHeight = $('beach-max-height');
  const beachTileSize = $('beach-tile-size');
  const beachTextureAngle = $('beach-texture-angle');
  const beachFields = {
    land: $('beach-land'), water: $('beach-water'), transition: $('beach-transition'), strength: $('beach-strength'),
    maxSlope: $('beach-max-slope'), slopeTransition: $('beach-slope-transition'),
  };
  const waterButton = $('water-settings-toggle');
  const waterSettings = $('water-settings');
  const waterSlider = $('water-slider');
  const waterInput = $('water-level');
  const heightRangeButton = $('height-range-toggle');
  const heightRangeForm = $('height-range-settings');
  const settingsMenus = new Map([
    [slopeButton, automaticTextureSettings], [waterButton, waterSettings], [heightRangeButton, heightRangeForm],
  ]);
  let openSettingsPanel = null;
  const heightMin = $('height-min');
  const heightMax = $('height-max');
  const heightRangeStatus = $('height-range-status');
  const projectionMaterial = $('projection-material');
  const projectionSlopeMask = $('projection-slope-mask');
  const rampWidthDefaults = { startWidthPercent: 100, endWidthPercent: 100 };
  const rampFields = { width: $('ramp-width'), startWidthPercent: $('ramp-start-width'), endWidthPercent: $('ramp-end-width'),
    hardness: $('ramp-hardness'),
    startBlend: $('ramp-start-blend'), endBlend: $('ramp-end-blend'), noiseStrength: $('ramp-noise-strength'),
    noiseScale: $('ramp-noise-scale'), noiseContrast: $('ramp-noise-contrast') };
  const rampNoiseEnabled = $('ramp-noise-enabled');
  const rampNoise = { noiseEnabled: false, noiseStrength: 32, noiseScale: 128, noiseContrast: 100, ...saved?.rampNoise };
  const splineFields = { height: $('spline-height'), width: $('spline-width'), noiseStrength: $('spline-noise-strength'),
    noiseScale: $('spline-noise-scale'), noiseContrast: $('spline-noise-contrast') };
  const splineEdgeWidth = $('spline-edge-width');
  const splineScaleEdge = $('spline-scale-edge');
  const splineNoiseEnabled = $('spline-noise-enabled');
  const splineInterpolation = $('spline-interpolation');
  const splineHeightMode = $('spline-height-mode');
  const splineTargetHeight = $('spline-target-height');
  const splineKnotHeight = $('spline-knot-height');
  const splineMaterial = $('spline-material');
  const splineKnotWidth = $('spline-knot-width');
  const splineTransitionEnabled = $('spline-transition-enabled');
  const splineTransitionMaterial = $('spline-transition-material');
  let splineDraft = null;
  let modelPreview = null;
  let projectionEdit = null;

  function projectionBase() {
    const entry = selectedTerrainShape('projection');
    if (!entry) return { state: shapeState(), guarded: {} };
    if (projectionEdit?.entry !== entry) {
      const state = shapeState(true);
      const guarded = detachShape(state, entry, [...heightPatchFields, ...paintPatchFields]);
      projectionEdit = { entry, state, guarded };
    }
    return projectionEdit;
  }

  function restoreModelPreviewRows(target, source, area, channels) {
    if (!target) return;
    for (let z = area.z0; z <= area.z1; z++) {
      const start = (z * map.cellsX + area.x0) * channels;
      const end = (z * map.cellsX + area.x1 + 1) * channels;
      if (source) target.set(source.subarray(start, end), start);
      else target.fill(255, start, end);
    }
  }

  const modelTool = createModelTool({
    view, getMap: () => map, getHeights: () => projectionBase().state.heights,
    getMirror() {
      const entry = selectedTerrainShape('projection');
      return entry ? entry.projection.mirror : liveTerrainMirror();
    },
    status,
    canProject: () => !resizing && !gesture && !exporting && !view.projectionDragging,
    onProject: applyModelProjection, onUndo: undoTerrain,
    onResetSelection() {
      activeShapes.projection = null;
      projectionEdit = null;
      showTerrainShapeList('projection');
      updateTerrainShapeOverlays();
    },
    onPreview(result) {
      const entry = selectedTerrainShape('projection');
      const area = result && combineBounds(entry?.bounds, result.bounds);
      if (!area) {
        modelPreview = null;
        view.setTerrainPreview(null);
        return;
      }
      const { state, guarded } = projectionBase();
      const bounds = beachAffectedBounds(map, area, beach);
      modelPreview ??= { colors: surfaceColors.slice() };
      if (modelPreview.bounds) {
        const previous = affectedTexels(map, modelPreview.bounds);
        restoreModelPreviewRows(modelPreview.colors, surfaceColors, previous, 4);
        restoreModelPreviewRows(modelPreview.base, state.colors, previous, 4);
        restoreModelPreviewRows(modelPreview.slope, state.mask, previous, 1);
      }
      let base = state.colors;
      let mask = state.mask;
      if (result.bounds) {
        for (const [index, value] of guarded.heights ?? []) result.heights[index] = value;
        const before = { colors: new Map(), slope: new Map() };
        if (projectionMaterial.value) {
          modelPreview.base ??= state.colors.slice();
          base = modelPreview.base;
          paintProjectionTexture(base, map, state.heights, result.heights, result.bounds,
            scaledMaterial('brush', projectionMaterial.value), guarded.colors?.size ? before.colors : undefined);
        }
        if (projectionSlopeMask.checked && slopeRock.enabled) {
          modelPreview.slope ??= state.mask?.slice() ?? new Uint8Array(map.cellsX * map.cellsZ).fill(255);
          mask = modelPreview.slope;
          paintProjectionSlopeMask(mask, map, state.heights, result.heights, result.bounds, guarded.slope?.size ? before.slope : undefined);
        }
        protectShapeChanges({ colors: base, mask }, before, guarded);
      }
      modelPreview.bounds = bounds;
      renderSurface(modelPreview.colors, result.heights, bounds, base, spots, undefined, mask);
      view.setTerrainPreview({ ...result, bounds }, modelPreview.colors);
    },
    onGizmoDragStart() {
      shapeClick = null;
      modelClick = null;
      canvas.focus({ preventScroll: true });
      canvas.dataset.cursor = 'grabbing';
    },
    onBusy(busy) {
      projecting = busy;
      exportButton.disabled = busy || exporting || textureBakeQueue.length > 0;
      $('resize-map').disabled = busy || resizing;
      updateUndoButtons();
    },
  });

  function loadDraft() {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey));
      if (Array.isArray(saved) && saved.every(point => Array.isArray(point) && point.length === 2 &&
        point.every((axis, i) => Number.isInteger(axis) && axis >= 0 && axis < [map.worldX, map.worldZ][i] && axis % cell === halfCell)) &&
        new Set(saved.map(point => point.join(','))).size === saved.length) return saved;
    } catch (error) {
      console.warn(t('Der lokale Entwurf konnte nicht geladen werden.'), error);
    }
    return map.metalSpots;
  }

  function coordinates() {
    return spots.map(({ x, z }) => [x, z]);
  }

  function persist() {
    resizeUndo = null;
    discardMirrorUndo('spots');
    if (fullDraft) {
      saveProject();
      return;
    }
    try {
      localStorage.setItem(draftKey, JSON.stringify(coordinates()));
    } catch (error) {
      console.warn(t('Der Browser konnte den Entwurf nicht speichern.'), error);
    }
  }

  function markTextureEdited() {
    editedTexture = colors.some((value, i) => value !== unpaintedColors[i]);
    fullDraft = true;
  }

  function persistBrush(brush, includesTexture = isTextureEdit(brush)) {
    resizeUndo = null;
    if (includesTexture) markTextureEdited();
    if (isMaskBrush(brush) || brush === 'replace-texture-mask') {
      fullDraft = true;
    } else if (!isTextureEdit(brush)) {
      editedHeightmap = hasHeightChanges();
      updateMetalMarkers();
    }
    if (fullDraft) {
      saveProject();
      updateDraftStatus();
      return;
    }
    try {
      if (editedHeightmap) localStorage.setItem(heightDraftKey, encodeHeights(heights));
      else localStorage.removeItem(heightDraftKey);
      localStorage.removeItem(legacyHeightDraftKey);
    } catch (error) {
      console.warn(t('Der Browser konnte den Geländeentwurf nicht speichern.'), error);
    }
    updateDraftStatus();
  }

  function hasHeightChanges() {
    return map.width !== baseMap.width || map.depth !== baseMap.depth || heightRangeChanged() ||
      heights.some((value, i) => value !== originalHeights[i]);
  }

  function contentChanged() {
    return importId && map.contentSource.some((value, i) => value !== baseMap.contentSource[i]);
  }

  function currentPlacementOps() {
    if (placementOps) return placementOps;
    if (!contentChanged() && map.width === baseMap.width && map.depth === baseMap.depth) return [];
    const [dx, dz, ...bounds] = map.contentSource.map(value => value * map.heightStep);
    return [{ kind: 'resize', shift: [dx, dz], bounds, size: [map.worldX, map.worldZ] }];
  }

  function heightRangeChanged() {
    return map.minHeight !== baseMap.minHeight || map.maxHeight !== baseMap.maxHeight;
  }

  async function saveProject({
    textures = customTextures, brushMaterial = material,
    painted = editedTexture ? colors : null, paintedGround = groundTiles, libraryEntry,
  } = {}) {
    try {
      const savedLibrary = await projectDraft(projectDb, {
        width: map.width, depth: map.depth, starts: map.starts, textureSource: map.textureSource,
        minHeight: map.minHeight, maxHeight: map.maxHeight,
        mapText,
        mapResources, metalStrengths: spots.map(spot => spot.strength ?? null),
        features: featurePlacements(),
        ...(nativeArchiveFeatures.length && { editableNativeFeatures: true }),
        ...(luaArchiveFeatures.length && { editableLuaFeatures: true }),
        heightEncoding: 2, terrainShapes,
        heights, colors: painted, groundTiles: paintedGround, groundOwners, groundResolution, detailPaint, detailExport,
        hideDetailPreview: !detailPreview, mapImage, mapImageFullPreview, nativePreview, customTextures: textures,
        brushMaterial, terrainBrushMaterials, rampMaterial: rampMaterialId, rampTransition, rampNoise, tileSizes, textureAngles, mexTexture,
        slopeRock, slopeMask, beach, beachMaterialVersion: 1, beachMask, waterLevel, spots: coordinates(), liveMirror, liveOptions,
        spotLinks: spots.map(point => point.link), startLinks: map.starts.map(point => startLinks.get(point)),
        featureLinks: features.map(point => point.link),
        ...(importId && {
          spotSources: spots.map(spot => spot.source), spotFlips: spots.map(spot => spot.flips ?? 0),
          contentSource: map.contentSource, textureTiles, placementOps,
        }),
      }, draftId, libraryEntry);
      if (libraryEntry) textureLibrary = savedLibrary;
      return true;
    } catch (error) {
      console.warn(t('Der Browser konnte den Kartenentwurf nicht speichern.'), error);
      status(t('Der Browser konnte den Entwurf nicht speichern. Du kannst die Karte weiterhin exportieren.'), true);
      return false;
    }
  }

  function updateDraftStatus() {
    const changed = terrainShapes.length > 0 || editedHeightmap || editedTexture || groundTiles.size > 0 || mapImage !== null || slopeMask !== null || beachMask !== null ||
      Object.keys(defaultSlopeRock).some(key => slopeRock[key] !== defaultSlopeRock[key]) ||
      Object.keys(DEFAULT_BEACH).some(key => beach[key] !== DEFAULT_BEACH[key]) ||
      Object.keys(defaultMexTexture).some(key => mexTexture[key] !== defaultMexTexture[key]) ||
      waterLevel !== originalWaterLevel || JSON.stringify(coordinates()) !== original ||
      JSON.stringify(map.starts) !== JSON.stringify(baseMap.starts) ||
      JSON.stringify(map.textureSource) !== JSON.stringify(baseMap.textureSource) || contentChanged() || Boolean(textureTiles) ||
      Boolean(placementOps?.length) || !detailPreview || detailExport !== defaultDetailExport || Object.keys(customTextures).length > 0 ||
      Object.keys(mapText).length > 0 || Object.keys(mapResources).length > 0 ||
      spots.some(spot => spot.strength != null) || features.length > 0;
    $('draft-status').classList.toggle('changed', changed);
    $('draft-status').lastElementChild.textContent = changed ? t('Bearbeitete Karte') : newMap ? t('Entwurf') : t('Originalkarte');
  }

  function showMapText() {
    const name = mapText.name ?? (importId || newMap ? metadata.name : 'Kiesbecken');
    const shortName = mapText.shortName ?? originalMapText.shortName;
    $('map-title').textContent = name;
    $('map-short-title').textContent = shortName;
    $('map-short-label').hidden = !shortName;
    document.title = t`${name} · FN8DC BAR Karteneditor`;
    canvas.setAttribute('aria-label', t`Interaktive 3D-Karte von ${name}`);
  }

  const unitSpeedInput = $('info-unit-speed');
  function showUnitSpeed() {
    const percent = `${rangeValue(unitSpeedInput)} %`;
    $('info-unit-speed-value').value = percent;
    unitSpeedInput.setAttribute('aria-valuetext', percent);
  }
  unitSpeedInput.addEventListener('input', showUnitSpeed);
  $('edit-map-info').addEventListener('click', () => {
    if (mapEditing() || exporting || resizing || projecting) return;
    for (const [key, original] of Object.entries({ ...originalMapText, ...originalResources })) {
      const input = mapInfoForm.elements.namedItem(key);
      const value = mapText[key] ?? mapResources[key] ?? original;
      if (input === unitSpeedInput) setRangeValue(input, value);
      else input.value = value;
    }
    showUnitSpeed();
    $('map-info-error').hidden = true;
    mapInfoDialog.showModal();
  });
  $('close-map-info').addEventListener('click', () => mapInfoDialog.close());
  mapInfoForm.addEventListener('input', () => { $('map-info-error').hidden = true; });
  mapInfoForm.addEventListener('submit', async event => {
    event.preventDefault();
    const values = Object.fromEntries(Object.keys(originalMapText).map(key =>
      [key, mapInfoForm.elements.namedItem(key).value.trim()]));
    const resources = Object.fromEntries(Object.keys(originalResources).map(key =>
      [key, rangeValue(mapInfoForm.elements.namedItem(key))]));
    if (!values.name) {
      const error = $('map-info-error');
      error.textContent = t('Gib einen Kartennamen ein.');
      error.hidden = false;
      $('info-name').focus();
      return;
    }
    if (resources.minWind > resources.maxWind || Object.values(resources).some(value => !Number.isFinite(Math.fround(value)))) {
      const error = $('map-info-error');
      error.textContent = t('Der Mindestwind darf den Höchstwind nicht überschreiten. Die Werte müssen ins Format passen.');
      error.hidden = false;
      return;
    }
    const next = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
      value !== originalMapText[key].replace(/\r\n?/g, '\n').trim()));
    const resourceChanges = Object.fromEntries(Object.entries(resources).filter(([key, value]) => value !== originalResources[key]));
    if ('minWind' in resourceChanges || 'maxWind' in resourceChanges) {
      Object.assign(resourceChanges, { minWind: resources.minWind, maxWind: resources.maxWind });
    }
    if (JSON.stringify(next) === JSON.stringify(mapText) && JSON.stringify(resourceChanges) === JSON.stringify(mapResources)) {
      mapInfoDialog.close();
      return;
    }
    mapText = next;
    mapResources = resourceChanges;
    fullDraft = true;
    showMapText();
    showSpotYield();
    updateMetalMarkers();
    updateDraftStatus();
    mapInfoDialog.close();
    status(t('Kartenangaben werden gespeichert …'));
    if (await saveProject() && mapText === next && mapResources === resourceChanges) status(t('Kartenangaben gespeichert.'));
  });

  function markers(kind) {
    if (kind === 'start') return map.starts.map(([x, z], id) => ({ id, x, z, link: startLinks.get(map.starts[id]) }));
    return kind === 'feature' ? features : spots;
  }

  function markerPosition(ref) {
    if (!ref) return null;
    return markers(ref.kind).find(point => point.id === ref.id);
  }

  function markerLabel({ kind, id, type }) {
    if (kind === 'feature') return featureCatalog.get(type)?.label ?? type;
    return kind === 'start' ? `Start ${id + 1}` : `Spot ${id}`;
  }

  function featureHeading() {
    return ((Math.round(placementRotation.valueAsNumber || 0) % 360) + 360) % 360;
  }

  function showFeatureMix() {
    featureBrushTypeList.replaceChildren(...Array.from(featureBrushTypes, type => {
      const { label } = featureCatalog.get(type);
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.type = type;
      button.setAttribute('aria-label', t`${label} aus der Mischung entfernen`);
      button.title = button.getAttribute('aria-label');
      const name = document.createElement('span');
      name.textContent = label;
      const remove = document.createElement('span');
      remove.textContent = '×';
      remove.setAttribute('aria-hidden', 'true');
      button.append(name, remove);
      item.append(button);
      return item;
    }));
    featureBrushTypeList.hidden = featureBrushTypes.size === 0;
  }

  function saveFeatureMix() {
    showFeatureMix();
    try {
      localStorage.setItem(featureMixKey, JSON.stringify([...featureBrushTypes]));
    } catch {
      // The brush selection remains available for this session.
    }
  }

  function featurePlacement() {
    const type = featureType.value;
    return { type, icon: featureCatalog.get(type).icon, rotation: featureHeading() };
  }

  let featureExtentRequest = 0;
  function showFeatureExtent() {
    const request = ++featureExtentRequest;
    featureExtent.hidden = tool !== 'feature' || featureMode === 'erase' || featureDisplay.value !== 'models' || !featureType.value;
    if (featureExtent.hidden) return;
    const type = featureType.value;
    featureExtent.textContent = t('Modell wird geladen …');
    view.featureSize(type).then(size => {
      if (featureExtentRequest !== request || featureExtent.hidden) return;
      featureExtent.textContent = size
        ? t`${size.toArray().map(value => value.toLocaleString(locale, { maximumFractionDigits: 1 })).join(' × ')} · B × H × T`
        : t('Symbolvorschau · kein lokales Modell verfügbar');
    });
  }

  onBarDataChanged = () => {
    view.reloadFeatureModels();
    showFeatureExtent();
    reloadMovementProfiles();
  };

  function featurePlacements() {
    return features.map(({ x, z, type, rotation, nativeSource, luaSource }) => ({
      x, z, type, rotation, ...(nativeSource !== undefined && { nativeSource }),
      ...(luaSource !== undefined && { luaSource }),
    }));
  }

  function saveFeatures(message, keepMirrorUndo = false) {
    resizeUndo = null;
    if (!keepMirrorUndo) discardMirrorUndo('features');
    fullDraft = true;
    const pending = t`${message} · Speichert …`;
    status(pending);
    saveProject().then(saved => {
      if (saved && $('status').textContent === pending) status(t`${message} · Gespeichert`);
    });
  }

  function metalProfile(spot) {
    if (importId) return importedProfiles.get(spot.source?.join(',')) ?? defaultMetal;
    const radius = mapResources.extractorRadius ?? originalResources.extractorRadius;
    if (radius !== generatedProfileRadius) {
      const points = defaultMetal.points.filter(([dx, dz]) =>
        Math.hypot(Math.abs(dx) * cell + halfCell, Math.abs(dz) * cell + halfCell) < radius);
      generatedProfile = { ...defaultMetal, points: points.length ? points : [[0, 0, defaultMetal.peak]] };
      generatedProfileRadius = radius;
    }
    return generatedProfile;
  }

  function currentMetalFactor() {
    return mapResources.maxMetal ?? originalResources.maxMetal;
  }

  function metalUnits(spot, center, strength, { points, peak } = metalProfile(spot)) {
    const extractorRadius = mapResources.extractorRadius ?? originalResources.extractorRadius;
    let total = 0;
    for (const [dx, dz, value] of points) {
      const x = center.x + cell * (spot.flips & 1 ? -dx : dx);
      const z = center.z + cell * (spot.flips & 2 ? -dz : dz);
      if (x >= 0 && x < map.worldX && z >= 0 && z < map.worldZ && Math.hypot(dx, dz) * cell < extractorRadius) {
        total += Math.round(value * strength / peak);
      }
    }
    return total;
  }

  function metalReadout(spot, center = spot, value = spot.strength) {
    const profile = metalProfile(spot);
    const strength = value ?? profile.peak;
    const rate = metalUnits(spot, center, strength, profile) * currentMetalFactor() / 1000;
    const estimate = rate.toLocaleString(locale, {
      maximumFractionDigits: 2, notation: rate >= 1000 ? 'compact' : 'standard',
    });
    return { strength, estimate, rate };
  }

  function strengthForYield(spot, center, target, factor = currentMetalFactor(), preferredStrength) {
    const profile = metalProfile(spot);
    const rate = strength => metalUnits(spot, center, strength, profile) * factor / 1000;
    const capacity = metalUnits(spot, center, 255, profile);
    const maximum = capacity * factor / 1000;
    if (maximum === 0 && target > 0) return { strength: spot.strength ?? profile.peak, maximum, capacity };
    const goal = Math.min(maximum, target);
    let low = 0, high = 255;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (rate(mid) < goal) low = mid + 1;
      else high = mid;
    }
    const lower = Math.max(0, low - 1);
    let strength = goal - rate(lower) <= rate(low) - goal ? lower : low;
    if (preferredStrength !== undefined && Math.abs(rate(preferredStrength) - target) <= Math.abs(rate(strength) - target)) {
      strength = preferredStrength;
    }
    return { strength, maximum, capacity };
  }

  function factorForYield(target, capacity) {
    if (!capacity) return null;
    const factor = new Float32Array([target / capacity * 1000]);
    // Round up to the next representable engine value if rounding reduced capacity.
    if (capacity * factor[0] / 1000 < target) new Uint32Array(factor.buffer)[0]++;
    return Number.isFinite(factor[0]) ? factor[0] : null;
  }

  function readYieldTarget() {
    const input = spotTarget.value.trim();
    return input && /^[0-9]*(?:[.,][0-9]*)?$/.test(input) ? Number(input.replace(',', '.')) : NaN;
  }

  function metalEditPositions(spot, center) {
    const group = linkedGroup({ kind: 'metal', id: spot.id });
    if (center.x === spot.x && center.z === spot.z) return group?.members ?? [spot];
    if (group) return groupMove('metal', group, center);
    return occupied('metal', center, spot.id) ? null : [{ ...spot, ...center }];
  }

  function applyMetalValues(positions, { strength, target, factor = currentMetalFactor() }) {
    const byId = new Map(positions.map(point => [point.id, point]));
    const previousFactor = currentMetalFactor();
    const factorChanged = factor !== previousFactor;
    let changed = factorChanged;
    const nextSpots = spots.map(entry => {
      const position = byId.get(entry.id);
      if (!position && !factorChanged) return entry;
      const profile = metalProfile(entry);
      const previousStrength = entry.strength ?? profile.peak;
      const currentGoal = position ? target : metalUnits(entry, entry, previousStrength, profile) * previousFactor / 1000;
      const next = position && strength !== undefined ? strength :
        strengthForYield(entry, position ?? entry, currentGoal, factor, position ? undefined : previousStrength).strength;
      if (next !== previousStrength || (position && (position.x !== entry.x || position.z !== entry.z))) {
        changed = true;
        if (mexTexture.enabled && position && (position.x !== entry.x || position.z !== entry.z)) {
          refreshMexTexture([entry, position]);
        }
      }
      return { ...(position ?? entry), strength: next === profile.peak ? null : next };
    });
    if (changed) spots = nextSpots;
    return changed;
  }

  function showSpotYield() {
    const spot = selected?.kind === 'metal' ? markerPosition(selected) : null;
    yieldEstimate.value = '';
    factorSuggestion = null;
    factorWarning.hidden = adjustMetalFactor.hidden = true;
    spotTarget.setCustomValidity('');
    if (!spot) return;
    const useYieldTarget = metalEditField === 'yield';
    const target = useYieldTarget ? readYieldTarget() : null;
    if (useYieldTarget) {
      if (!Number.isFinite(target)) {
        spotTarget.setCustomValidity(t('Gib einen Ertrag ab 0 ein, zum Beispiel 2,5.'));
        return;
      }
    }
    if (!elements['spot-x'].validity.valid || !elements['spot-z'].validity.valid) return;
    const center = snapped('metal', elements['spot-x'].valueAsNumber, elements['spot-z'].valueAsNumber);
    if (useYieldTarget) {
      const positions = metalEditPositions(spot, center);
      if (!positions) {
        factorWarning.textContent = t('Mindestens eine Zielposition ist belegt oder liegt außerhalb der Karte.');
        factorWarning.hidden = false;
        spotTarget.setCustomValidity(factorWarning.textContent);
        return;
      }
      const { strength } = strengthForYield(spot, center, target);
      const capacity = Math.min(...positions.map(point => metalUnits(point, point, 255)));
      const maximum = capacity * currentMetalFactor() / 1000;
      spotStrength.value = strength;
      if (target > maximum) {
        const factor = factorForYield(target, capacity);
        const limit = maximum.toLocaleString(locale, { maximumFractionDigits: 2 });
        const notice = factor === null ? (capacity ?
          t('Der Zielertrag liegt außerhalb des unterstützten Metallfaktors.') :
          (positions.length > 1 ? t('Mindestens ein Spot der Gruppe kann mit dem aktuellen Extraktorradius kein Metall liefern.') :
            t('An dieser Position ist mit dem aktuellen Extraktorradius kein Ertrag möglich.'))) :
          t`Mit dem aktuellen Metallfaktor sind ${positions.length > 1 ? t('für alle Spots der Gruppe') : 'hier'} höchstens ≈ ${limit} M/s möglich. Erhöhe den Faktor für dieses Ziel.`;
        factorWarning.textContent = notice;
        factorWarning.hidden = false;
        spotTarget.setCustomValidity(notice);
        if (factor !== null) {
          factorSuggestion = { positions, target, factor };
          adjustMetalFactor.textContent = t`Faktor ≈ ${factor.toLocaleString(locale, { maximumSignificantDigits: 7 })} setzen`;
          adjustMetalFactor.hidden = false;
        }
        return;
      }
    }
    if (!spotStrength.validity.valid) return;
    const { estimate, rate } = metalReadout(spot, center, spotStrength.valueAsNumber);
    if (!useYieldTarget) {
      spotTarget.value = rate.toLocaleString(locale, { maximumFractionDigits: 2, useGrouping: false });
    }
    yieldEstimate.value = t`Geschätzt ≈ ${estimate} Metall/s`;
  }

  adjustMetalFactor.addEventListener('click', async () => {
    if (gesture || exporting || resizing || projecting || view.mapImageDragging) return;
    showSpotYield();
    if (!factorSuggestion) return;
    const { positions, target, factor } = factorSuggestion;
    applyMetalValues(positions, { target, factor });
    mapResources = { ...mapResources, maxMetal: factor };
    if (factor === originalResources.maxMetal) delete mapResources.maxMetal;
    discardMirrorUndo('spots');
    renderMarkers();
    if (await persistMapSettings()) status(t('Metallfaktor angepasst und Spot-Erträge umgerechnet.'));
  });

  function updateMetalMarkers(visibleSpots = spots) {
    const { extractorRadius, maxMetal } = { ...originalResources, ...mapResources };
    const checks = checkMexSpots(map, visibleSpots, metalProfile, { radius: Math.fround(extractorRadius), maxMetal,
      elevationAt: view.elevationAt, background: metalBackground });
    const positions = visibleSpots.map(spot => ({ ...spot, readout: { ...metalReadout(spot), mex: checks.get(spot.id) } }));
    view.setMarkers('metal', positions, selected?.kind === 'metal' ? selected.id : null);
    const explanation = $('spot-mex-check');
    const check = selected?.kind === 'metal' ? MEX_CHECKS[checks.get(selected.id)] : null;
    explanation.hidden = !check;
    if (check) {
      explanation.dataset.level = check.level;
      explanation.textContent = `${check.icon} ${check.message}`;
    }
  }

  function projectArchiveFeatures(source) {
    let points = source;
    let layout = baseMap;
    for (const op of currentPlacementOps()) {
      if (op.kind === 'resize') {
        const [dx, dz] = op.shift, [left, top, right, bottom] = op.bounds;
        points = points.filter(({ x, z }) => x >= left && z >= top && x < right && z < bottom)
          .map(point => ({ ...point, x: point.x + dx, z: point.z + dz }));
        const [worldX, worldZ] = op.size;
        layout = { worldX, worldZ };
      } else if (op.features) {
        const { worldX, worldZ } = layout;
        const snap = (x, z) => ({ x: Math.max(0, Math.min(worldX - 1, x)), z: Math.max(0, Math.min(worldZ - 1, z)) });
        const mirrored = op.kind === 'ring' ? ringPoints(points, layout, op, snap) :
          op.kind === 'axis' || op.kind === 'point' ? centeredMirrorPoints(points, layout, op, snap) :
          mirrorPoints(points, layout, { x: op.axes[0], z: op.axes[1] });
        points = mirrored.map(({ copy, turn, flips, reflection, ...point }) => copy ? {
          ...point, rotation: symmetryHeading(point.rotation, { flips: reflection ?? flips ?? 0, turn: turn ?? 0 }),
        } : point);
      }
    }
    return points;
  }

  function archiveFeatureMarkers() {
    if (!scriptedArchiveFeatures.length) return [];
    if (archiveFeaturePreview?.map === map && archiveFeaturePreview.ops === placementOps) return archiveFeaturePreview.points;
    const markers = projectArchiveFeatures(scriptedArchiveFeatures)
      .map((point, index) => ({ ...point, id: -index - 1, readOnly: true }));
    archiveFeaturePreview = { map, ops: placementOps, points: markers };
    return markers;
  }

  function updateFeatureMarkers() {
    view.setMarkers('feature', [...archiveFeatureMarkers(), ...features].map(point =>
      ({ ...point, icon: featureCatalog.get(point.type)?.icon ?? 'prop' })),
      selected?.kind === 'feature' ? selected.id : null);
  }

  function updateSelection() {
    const active = markerPosition(selected);
    const row = list.querySelector('[aria-pressed="true"]');
    if (row) row.setAttribute('aria-pressed', 'false');
    if (active) list.querySelector(`[data-id="${selected.id}"]`)?.setAttribute('aria-pressed', 'true');
    $('selection-hint').hidden = Boolean(active);
    $('position-form').hidden = !active;
    const isMetal = selected?.kind === 'metal' && Boolean(active);
    $('spot-strength-field').hidden = !isMetal;
    spotStrength.disabled = !isMetal;
    spotTarget.disabled = !isMetal;
    const isFeature = selected?.kind === 'feature' && Boolean(active);
    $('feature-rotation-field').hidden = !isFeature;
    featureRotation.disabled = !isFeature;
    if (isFeature) featureRotation.value = active.rotation;
    const positionX = elements['spot-x'], positionZ = elements['spot-z'];
    positionX.step = positionZ.step = isFeature ? 'any' : '1';
    positionX.max = Math.max(map.worldX - 1, isFeature ? active.x : 0);
    positionZ.max = Math.max(map.worldZ - 1, isFeature ? active.z : 0);
    metalEditField = null;
    const minimum = panelKind === 'start' && map.starts.length <= minimumStarts;
    const removeButton = $('remove-spot');
    removeButton.disabled = minimum;
    removeButton.setAttribute('aria-label', t`${markerNames[panelKind]} entfernen`);
    removeButton.title = minimum ? t('Für Kiesbecken sind mindestens zwei Startpositionen nötig.') :
      t`${markerNames[panelKind]} entfernen (Entf)`;
    $('delete-hint').hidden = !active || !minimum;
    if (active) {
      elements['spot-x'].value = active.x;
      elements['spot-z'].value = active.z;
    }
    if (isMetal) spotStrength.value = active.strength ?? metalProfile(active).peak;
    showSpotYield();
    updateMetalMarkers();
    view.setMarkers('start', markers('start'), selected?.kind === 'start' ? selected.id : null);
    updateFeatureMarkers();
  }

  function renderMarkers() {
    const activeRow = document.activeElement?.dataset.id;
    const entries = markers(panelKind);
    const title = { metal: t('Metallspots'), start: t('Startpositionen'), feature: t('Objekte') }[panelKind];
    $('spot-panel').dataset.kind = panelKind;
    $('mex-texture-settings').hidden = panelKind !== 'metal';
    $('spots-title').textContent = title;
    $('marker-heading').textContent = { metal: 'Spot', start: 'Start', feature: t('Objekt') }[panelKind];
    $('marker-icon').setAttribute('href', panelKind === 'metal' ? '#spot' : `#${panelKind}`);
    list.setAttribute('aria-label', t`${title} auf der Karte`);
    $('empty-list').textContent = { metal: t('Setze einen Metallspot auf der Karte.'),
      start: t('Setze eine Startposition auf der Karte.'), feature: t('Wähle ein Objekt und klicke auf das Gelände.') }[panelKind];
    const fragment = document.createDocumentFragment();
    for (const { id, x, z, type } of entries) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.id = id;
      button.setAttribute('aria-pressed', 'false');
      button.innerHTML = `<i class="${panelKind}-dot" aria-hidden="true"></i><span class="marker-label"></span><span class="mono">${x} / ${z}</span><svg aria-hidden="true"><use href="#arrow"/></svg>`;
      button.querySelector('.marker-label').textContent = markerLabel({ kind: panelKind, id, type });
      if (type) button.title = markerLabel({ kind: panelKind, id, type });
      item.append(button);
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    if (activeRow) list.querySelector(`[data-id="${activeRow}"]`)?.focus({ preventScroll: true });
    $('spot-count').textContent = entries.length;
    $('empty-list').hidden = entries.length > 0;
    const archiveCount = panelKind === 'feature' ? archiveFeatureMarkers().length : 0;
    $('archive-feature-count').hidden = !archiveCount;
    $('archive-feature-count').textContent = archiveCount ? t`${archiveCount} Objekte aus dem SD7-Archiv in der Vorschau` : '';
    list.hidden = entries.length === 0;
    updateUndoButtons();
    updateDraftStatus();
    updateSelection();
  }

  function select(ref, scroll = false) {
    selected = ref;
    if (ref && panelKind !== ref.kind) {
      panelKind = ref.kind;
      renderMarkers();
    } else updateSelection();
    if (scroll) list.querySelector(`[data-id="${ref.id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function snap(value, limit) {
    return Math.max(halfCell, Math.min(limit - halfCell, Math.floor(value / cell) * cell + halfCell));
  }

  function snapped(kind, x, z) {
    if (kind === 'metal') return { x: snap(x, map.worldX), z: snap(z, map.worldZ) };
    const round = (value, limit) => Math.max(0, Math.min(limit - 1, Math.round(value)));
    return { x: round(x, map.worldX), z: round(z, map.worldZ) };
  }

  function occupied(kind, point, except = null) {
    return markers(kind).some(marker => marker.id !== except && marker.x === point.x && marker.z === point.z);
  }

  const positionKey = ({ x, z }) => `${x},${z}`;

  function symmetryCopyFits(copy, { mode }) {
    if (mode === 'ring') return withinMap(copy);
    if (mode === 'axis') {
      return copy.x >= -1e-8 && copy.z >= -1e-8 && copy.x <= map.worldX + 1e-8 && copy.z <= map.worldZ + 1e-8;
    }
    return true;
  }

  function livePlacementCopies(kind, point, taken, rotation, settings = liveMirror) {
    const copies = [], used = new Set();
    for (const [index, copy] of symmetryCopies(point, map, settings).entries()) {
      if (!symmetryCopyFits(copy, settings)) return null;
      const position = snapped(kind, copy.x, copy.z);
      const key = positionKey(position);
      if (used.has(key)) continue;
      if (taken(position)) return null;
      used.add(key);
      if (kind === 'feature') position.rotation = symmetryHeading(rotation, copy);
      copies.push({ ...position, index });
    }
    return copies;
  }

  function withinMap({ x, z }) {
    return x >= 0 && z >= 0 && x < map.worldX && z < map.worldZ;
  }

  function linkedGroup(ref) {
    const { kind, id } = ref;
    if (!liveMirrors(kind)) return null;
    const points = markers(kind);
    const anchor = points.find(point => point.id === id);
    if (!anchor) return null;
    if (anchor.link) {
      const { group, index } = anchor.link;
      const members = points.filter(point => point.link?.group === group);
      return members.length > 1 ? { group, index, members } : null;
    }

    // Older drafts store the placements only. Recover complete, matching groups from their original seed.
    const candidates = points.filter(point => !point.link && (kind !== 'feature' || point.type === anchor.type));
    const byPosition = new Map(candidates.map(point => [positionKey(point), point]));
    const orbit = symmetryCopies(anchor, map, liveMirror);
    const tolerance = kind === 'metal' ? cell * 2 : 2;
    const seeds = [anchor, ...candidates.filter(point => point !== anchor && orbit.some(copy =>
      Math.abs(copy.x - point.x) <= tolerance && Math.abs(copy.z - point.z) <= tolerance))];
    for (const seed of seeds) {
      const copies = livePlacementCopies(kind, seed, () => false, seed.rotation);
      if (!copies || copies.length < 2) continue;
      const group = { ...liveMirror };
      const members = [];
      for (const copy of copies) {
        const member = byPosition.get(positionKey(copy));
        if (!member || (kind === 'feature' && member.rotation !== copy.rotation)) break;
        members.push({ ...member, link: { group, index: copy.index } });
      }
      const match = members.find(point => point.id === id);
      if (match && members.length === copies.length) return { group, index: match.link.index, members };
    }
    return null;
  }

  function groupMove(kind, selection, target, rotation) {
    if (!target) return null;
    const { group, index, members } = selection;
    const copies = symmetryCopies(target, map, group);
    const anchor = members.find(point => point.link.index === index);
    const movedAnchor = anchor.x !== target.x || anchor.z !== target.z;
    const ids = new Set(members.map(point => point.id));
    const taken = new Set(markers(kind).filter(point => !ids.has(point.id)).map(positionKey));
    const moved = [];
    for (const member of members) {
      const memberIndex = member.link.index;
      const relative = group.mode === 'ring' ? (memberIndex - index + group.count) % group.count : memberIndex ^ index;
      const copy = copies[relative];
      if (movedAnchor && !symmetryCopyFits(copy, group)) return null;
      const position = movedAnchor ? snapped(kind, copy.x, copy.z) : member;
      const key = positionKey(position);
      if (taken.has(key)) return null;
      taken.add(key);
      const next = { ...member, ...position };
      if (kind === 'feature' && rotation !== undefined) next.rotation = symmetryHeading(rotation, copy);
      moved.push(next);
    }
    return moved;
  }

  function placementLink(group, index) {
    return group ? { group, index } : undefined;
  }

  function startPair(point, previous) {
    const next = [point.x, point.z];
    const link = point.link ?? startLinks.get(previous);
    if (link) startLinks.set(next, link);
    for (const entry of terrainUndo) {
      if (entry.brush === 'place-start' && entry.before.delete(previous)) entry.before.add(next);
    }
    return next;
  }

  function saveStarts(starts, message) {
    discardMirrorUndo('starts');
    map = { ...map, starts };
    const pending = t`${message} · Speichert …`;
    status(pending);
    persistMapSettings().then(saved => {
      if (saved && map.starts === starts && $('status').textContent === pending) status(t`${message} · Gespeichert`);
    });
  }

  function place(kind, point, feature) {
    if (occupied(kind, point)) {
      status(t('Diese Position ist bereits belegt.'), true);
      return;
    }
    const live = liveMirrors(kind);
    const copies = live ? livePlacementCopies(kind, point, position => occupied(kind, position), feature?.rotation) : [point];
    if (!copies) {
      status(t('Für die gespiegelte Platzierung müssen alle Zielpositionen frei sein und innerhalb der Karte liegen.'), true);
      return;
    }
    if (kind === 'start' && map.starts.length + copies.length > map.maxStarts) {
      status(t`Recoil unterstützt bis zu ${map.maxStarts} Startpositionen pro Karte.`, true);
      return;
    }
    if (kind === 'feature' && features.length + copies.length > map.maxFeatures) {
      status(t`Pro Karte können bis zu ${map.maxFeatures} Objekte gesetzt werden.`, true);
      return;
    }
    const id = kind === 'start' ? map.starts.length : nextId++;
    const group = live && copies.length > 1 ? { ...liveMirror } : null;
    selected = { kind, id };
    const message = t`${markerLabel({ ...selected, type: feature?.type })} gesetzt · X ${point.x} / Z ${point.z}`;
    if (kind === 'start') {
      const placed = copies.map(({ x, z, index }) => startPair({ x, z, link: placementLink(group, index) }));
      if (live) rememberTerrain(new Set(placed), null, 'place-start');
      saveStarts([...map.starts, ...placed], placed.length > 1 ? t`${placed.length} Startpositionen symmetrisch gesetzt` : message);
    } else if (kind === 'feature') {
      if (live) {
        const placed = copies.map(({ index, ...position }, i) =>
          ({ ...position, type: feature.type, id: i ? nextId++ : id, link: placementLink(group, index) }));
        features.push(...placed);
        rememberTerrain(new Set(placed.map(entry => entry.id)), null, 'place-feature');
        saveFeatures(`${placed.length} ${placed.length === 1 ? t('Objekt gesetzt') : t('Objekte symmetrisch gesetzt')}`, true);
      } else {
        features.push({ id, ...point, type: feature.type, rotation: feature.rotation });
        saveFeatures(message);
      }
    } else {
      const placed = copies.map(({ index, ...position }, i) =>
        ({ id: i ? nextId++ : id, ...position, source: null, strength: newMap?.newSpotStrength ?? null, link: placementLink(group, index) }));
      spots.push(...placed);
      if (live) rememberTerrain(new Set(placed.map(entry => entry.id)), null, 'place-metal');
      if (mexTexture.enabled) for (const spot of placed) refreshMexTexture([spot]);
      persist();
      status(placed.length > 1 ? t`${placed.length} Metallspots symmetrisch gesetzt` : message);
    }
    renderMarkers();
    list.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  function move(ref, point, value, group = linkedGroup(ref)) {
    const { kind, id } = ref;
    const current = markerPosition(ref);
    if (!point || (!group && occupied(kind, point, id))) {
      updateSelection();
      if (point) status(t('Diese Position ist bereits belegt.'), true);
      return;
    }
    const moved = current.x !== point.x || current.z !== point.z;
    const rotationChanged = kind === 'feature' && value !== undefined && value !== current.rotation;
    if (!moved && !rotationChanged) return;
    const label = markerLabel({ ...ref, type: current.type });
    const message = moved ? t`${label} verschoben · X ${point.x} / Z ${point.z}` : t`${label} · Drehung ${value}°`;
    if (group && (moved || rotationChanged)) {
      const positions = groupMove(kind, group, point, rotationChanged ? value : undefined);
      if (!positions) {
        status(t('Die Gruppe bleibt an ihrer Position. Mindestens ein Ziel ist belegt oder liegt außerhalb der Karte.'), true);
        updateSelection();
        return;
      }
      const byId = new Map(positions.map(entry => [entry.id, entry]));
      const groupMessage = `${positions.length} ${kind === 'start' ? t('Startpositionen') : kind === 'metal' ? t('Metallspots') : t('Objekte')} ${moved ? 'symmetrisch verschoben' : 'symmetrisch gedreht'}`;
      if (kind === 'start') {
        saveStarts(map.starts.map((entry, index) => byId.has(index) ? startPair(byId.get(index), entry) : entry), groupMessage);
      } else if (kind === 'feature') {
        features = features.map(entry => byId.get(entry.id) ?? entry);
        saveFeatures(groupMessage);
      } else {
        if (mexTexture.enabled) {
          for (const entry of [...group.members, ...positions]) refreshMexTexture([entry]);
        }
        spots = spots.map(entry => byId.get(entry.id) ?? entry);
        persist();
        status(groupMessage);
      }
      renderMarkers();
      return;
    }
    if (kind === 'start') {
      const next = startPair(point, map.starts[id]);
      saveStarts(map.starts.map((entry, index) => index === id ? next : entry), message);
    } else if (kind === 'feature') {
      Object.assign(current, point);
      if (rotationChanged) current.rotation = value;
      saveFeatures(message);
    } else {
      if (mexTexture.enabled) refreshMexTexture([current, point]);
      Object.assign(current, point);
      persist();
      status(message);
    }
    renderMarkers();
  }

  function remove() {
    if (!selected || gesture) return;
    const ref = selected;
    const group = linkedGroup(ref);
    const ids = new Set(group ? group.members.map(point => point.id) : [ref.id]);
    const message = group ?
      t`${ids.size} ${ref.kind === 'start' ? t('Startpositionen') : ref.kind === 'metal' ? t('Metallspots') : t('Objekte')} symmetrisch entfernt` :
      t`${markerLabel({ ...ref, type: markerPosition(ref)?.type })} entfernt.`;
    if (ref.kind === 'start') {
      if (map.starts.length - ids.size < minimumStarts) {
        status(t`Die Karte braucht mindestens ${minimumStarts} Startpositionen.`, true);
        return;
      }
      saveStarts(map.starts.filter((_, index) => !ids.has(index)), message);
    } else if (ref.kind === 'feature') {
      features = features.filter(point => !ids.has(point.id));
      saveFeatures(message);
    } else {
      if (mexTexture.enabled) for (const spot of spots) if (ids.has(spot.id)) refreshMexTexture([spot]);
      spots = spots.filter(spot => !ids.has(spot.id));
      persist();
      status(message);
    }
    selected = null;
    renderMarkers();
  }

  function updateTools() {
    for (const [mode, button] of Object.entries(toolButtons)) {
      button.setAttribute('aria-pressed', mode === tool && (!openSettingsPanel || isMaskBrush(mode)));
    }
    for (const [button, panel] of settingsMenus) {
      panel.hidden = panel !== openSettingsPanel;
      button.setAttribute('aria-expanded', String(!panel.hidden));
    }
    $('map-settings-panel').hidden = !openSettingsPanel;
    $('view-mode').querySelector('span').textContent = topDown ? t('Draufsicht') : t('Perspektive');
    $('view-mode').setAttribute('aria-pressed', topDown);
    const hint = $('pointer-hint');
    if (tool === 'texture') hint.textContent = t('Klicken oder ziehen: Textur malen · Rechts ziehen: schwenken · Mausrad: zoomen');
    else if (isMaskBrush(tool)) hint.textContent = t`Klicken oder ziehen: ${BRUSHES[tool].label} · Rechts ziehen: schwenken · Mausrad: zoomen`;
    else if (BRUSHES[tool]) hint.textContent = t('Klicken oder ziehen: Gelände bearbeiten · Rechts ziehen: schwenken · Mausrad: zoomen');
    else if (tool === 'ramp') hint.textContent = t('Klicken: Rampe auswählen · Ziehen: Rampe setzen · Griffe S und E ziehen: Start und Ende verschieben');
    else if (tool === 'spline') hint.textContent = t('Spline anklicken: auswählen · Gelände anklicken: verlängern · Linie anklicken: Punkt einfügen · Ende anklicken: Zeichenrichtung wechseln · Entf: Punkt löschen · ↕ ziehen: Knotenhöhe ändern');
    else if (tool === 'place') hint.textContent = t('Klicken: Metallspot setzen · Ziehen: vorhandenen Spot verschieben');
    else if (tool === 'start') hint.textContent = t('Klicken: Startposition setzen · Ziehen: vorhandenen Start verschieben');
    else if (tool === 'feature') hint.textContent = {
      single: t('Klicken: Objekt setzen · Gedrückt ziehen: ausrichten · Vorhandenes Objekt ziehen: verschieben'),
      brush: t('Klicken oder ziehen: Objekte verteilen · Rechts ziehen: schwenken · Mausrad: zoomen'),
      erase: t('Klicken oder ziehen: Objekte entfernen · Rechts ziehen: schwenken · Mausrad: zoomen'),
    }[featureMode];
    else if (tool === 'model') hint.textContent = t('Gizmo ziehen: Modell bearbeiten · Vorhandene Projektion anklicken zum Auswählen');
    else if (tool === 'map-image') hint.textContent = t('Gizmo ziehen: Kartenbild ausrichten · Rechts ziehen: Ansicht schwenken');
    else hint.textContent = t`Klicken: Rampe, Spline oder Projektion auswählen · ${topDown ? t('Ziehen: schwenken') : t('Ziehen: drehen · Rechts ziehen: schwenken')} · Mausrad: zoomen`;
    canvas.dataset.cursor = tool === 'select' || tool === 'model' ? '' : 'place';
    $('brush-settings').hidden = !BRUSHES[tool];
    $('terrain-brush-material-control').hidden = !isHeightBrush(tool);
    if (isHeightBrush(tool)) terrainBrushMaterial.value = terrainBrushMaterials[tool] ?? '';
    showLevelBrush();
    const texturePanel = $('texture-palette');
    const openingTextures = tool === 'texture' && texturePanel.hidden;
    texturePanel.hidden = tool !== 'texture';
    if (openingTextures) revealSelectedTexture();
    $('spot-panel').hidden = Boolean(openSettingsPanel) || ['texture', 'model', 'map-image', 'ramp', 'spline'].includes(tool);
    $('map-image-panel').hidden = tool !== 'map-image';
    $('feature-picker').hidden = tool !== 'feature';
    $('feature-brush-settings').hidden = tool !== 'feature' || featureMode !== 'brush';
    $('feature-brush-mix').hidden = featureMode !== 'brush';
    $('feature-eraser-settings').hidden = tool !== 'feature' || featureMode !== 'erase';
    for (const mode of featureModes) $(`feature-${mode}-mode`).setAttribute('aria-pressed', mode === featureMode);
    placementRotation.parentElement.hidden = featureMode === 'erase';
    placementRotation.disabled = featureMode === 'erase' || (featureMode === 'brush' && featureBrushRandom.checked);
    modelTool.setActive(tool === 'model');
    showTerrainShapeList('projection');
    syncMapImageGizmo();
    showTextureMasks();
    showFeatureTypes(featureType.value);
    view.setTerrainShapeHover();
    updateTerrainShapeOverlays();
    showRampControls();
    showSplineControls();
  }

  function setTool(mode, keepSettings = false) {
    if (projecting || mapEditing() || view.mapImageDragging || toolButtons[mode]?.disabled) return;
    if (tool === 'model' && mode !== 'model') {
      modelTool.complete(() => activateTool(mode, keepSettings));
      return;
    }
    if (mode === 'model' && tool !== 'model') modelTool.discard();
    activateTool(mode, keepSettings);
  }

  function activateTool(mode, keepSettings = false) {
    if (!keepSettings && !isMaskBrush(mode)) openSettingsPanel = null;
    shapeClick = null;
    tool = mode;
    if (mode !== 'level') pickingLevel = false;
    if (placement[mode] && panelKind !== placement[mode]) {
      panelKind = placement[mode];
      selected = null;
      renderMarkers();
    }
    updateTools();
  }

  function hover(event, previewTexture = true) {
    const point = view.groundPoint(event);
    if (tool === 'spline') {
      const handle = view.splineHandleAt(event);
      const segment = !handle && view.splineSegmentAt(event);
      const shape = !handle && !segment && !event.altKey && !splineDraft && terrainShapeAt(point, 'spline');
      view.setTerrainShapeHover(shape ? shape.id : undefined);
      canvas.dataset.cursor = handle ? (handle.kind === 'height' ? 'height' : 'marker') :
        segment ? 'insert' : shape ? 'shape' : 'place';
      showRampCoordinates(rampPoint(point));
      return;
    }
    if (tool === 'ramp') {
      const handle = selectedRamp() && view.rampHandleAt(event);
      const shape = !handle && !event.altKey && terrainShapeAt(point, 'ramp');
      view.setTerrainShapeHover(shape ? shape.id : undefined);
      canvas.dataset.cursor = handle ? 'marker' : shape ? 'shape' : 'place';
      showRampCoordinates(rampPoint(point));
      return;
    }
    if (tool === 'model') {
      $('coordinates').textContent = point ? `X ${Math.round(point.x)}  Z ${Math.round(point.z)}` : 'X —  Z —';
      const shape = !view.projectionHandleActive && !event.altKey && terrainShapeAt(point, 'projection');
      view.setTerrainShapeHover(shape ? shape.id : undefined);
      canvas.dataset.cursor = view.projectionHandleActive ? 'marker' :
        shape ? 'shape' : point && modelTool.canPlaceOnMap && !projecting ? 'place' : '';
      return;
    }
    if (tool === 'map-image') {
      $('coordinates').textContent = point ? `X ${Math.round(point.x)}  Z ${Math.round(point.z)}` : 'X —  Z —';
      canvas.dataset.cursor = view.projectionHandleActive ? 'marker' : '';
      return;
    }
    if (wantsLevelSample(event)) {
      terrainBrushPreviewPoint = null;
      resetBrushHeading();
      clearGroundBrushPreview();
      view.showBrush(null);
      view.setTextureBrushPreview(null);
      $('coordinates').textContent = point ?
        `X ${Math.round(point.x)}  Z ${Math.round(point.z)}  H ${formatLevelHeight(view.elevationAt(point))}` : 'X —  Z —';
      return;
    }
    const brush = brushAppearance(tool);
    if (tool === 'feature' && featureMode !== 'single') {
      const radius = featureMode === 'erase' ? featureEraserRadius : featureBrushRadius;
      showBrush(point, featureBrushes[featureMode], radius.valueAsNumber);
      return;
    }
    if (brush) {
      terrainBrushPreviewPoint = point;
      if (followDirectionInput.checked) {
        if (event.type === 'pointermove') trackBrushHeading(point);
        else resetBrushHeading(point);
      }
      showBrush(point, brush, rangeValue($('brush-radius')));
      if (tool === 'texture' && previewTexture && !textureBakeQueue.length) {
        texturePreviewPoint = point;
        refreshTextureBrushPreview();
      } else if (tool !== 'texture' && previewTexture) {
        refreshHeightBrushPreview();
      }
      return;
    }
    const kind = placement[tool];
    const marker = openSettingsPanel ? null : view.markerAt(event, point, kind);
    const target = point && snapped(marker?.kind ?? kind ?? panelKind, point.x, point.z);
    $('coordinates').textContent = target ? `X ${target.x}  Z ${target.z}${depthLabel(point)}` : 'X —  Z —';
    const shape = !marker && !event.altKey && tool === 'select' && !openSettingsPanel && terrainShapeAt(point);
    view.setTerrainShapeHover(shape ? shape.id : undefined);
    canvas.dataset.cursor = marker ? 'marker' : shape ? 'shape' : kind ? 'place' : '';
    const canPlace = kind && (kind !== 'start' || map.starts.length < map.maxStarts) &&
      (kind !== 'feature' || features.length < map.maxFeatures);
    const feature = kind === 'feature' ? featurePlacement() : null;
    const preview = canPlace && !marker && target && !occupied(kind, target) ? target : null;
    if (feature) showFeaturePlacement(preview, feature);
    else if (preview && liveMirrors(kind)) {
      const copies = livePlacementCopies(kind, preview, position => occupied(kind, position));
      const fits = copies && (kind !== 'start' || map.starts.length + copies.length <= map.maxStarts);
      view.showGhost(fits ? preview : null, kind, null, fits ? copies.slice(1) : []);
    } else view.showGhost(preview, kind);
  }

  function brushAppearance(mode, pigment = material) {
    return mode === 'texture' ? materials[pigment] : BRUSHES[mode];
  }

  function formatLevelHeight(height) {
    return height.toLocaleString(locale, { maximumFractionDigits: 3, useGrouping: false });
  }

  function wantsLevelSample(event) {
    return tool === 'level' && (levelHeight === null || pickingLevel || event.shiftKey);
  }

  function showLevelBrush(syncHeight = true) {
    $('level-settings').hidden = tool !== 'level';
    levelTargetHeight.min = map.minHeight;
    levelTargetHeight.max = map.maxHeight;
    if (levelHeight !== null && (levelHeight < map.minHeight || levelHeight > map.maxHeight)) levelHeight = null;
    if (syncHeight) levelTargetHeight.value = levelHeight === null ? '' : Math.round(levelHeight * 1000) / 1000;
    $('pick-level-height').setAttribute('aria-pressed', pickingLevel);
    if (tool === 'level') {
      $('pointer-hint').textContent = levelHeight === null || pickingLevel ?
        t('Zielhöhe eingeben oder auf das Gelände klicken, um sie aufzunehmen.') :
        t('Ziehen: auf Zielhöhe malen · Umschalt+Klick: neue Höhe aufnehmen');
    }
  }

  function clearGroundBrushPreview() {
    if (groundHover.size) refreshGroundPaint(groundHoverBounds, spots, groundDirty);
  }

  function cancelPreview() {
    clearGroundBrushPreview();
    cancelAnimationFrame(previewFrame);
    previewFrame = 0;
    view.setTerrainShapeHover();
    view.showGhost(null);
    view.showBrush(null);
    texturePreviewPoint = null;
    terrainBrushPreviewPoint = null;
    resetBrushHeading();
    view.setTextureBrushPreview(null);
  }

  function aimFeaturePlacement(event) {
    const { point, featurePlacement: feature, startX, startY } = gesture;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) >= 4) {
      feature.rotation = view.headingAt(point, event) ?? feature.rotation;
    }
    showFeaturePlacement(point, feature);
    $('coordinates').textContent = `X ${point.x}  Z ${point.z} · ${feature.rotation}°`;
    canvas.dataset.cursor = 'place';
  }

  function showFeaturePlacement(point, feature) {
    if (!point || !liveMirrors('feature')) {
      view.showGhost(point, 'feature', feature);
      return;
    }
    const copies = livePlacementCopies('feature', point, position => occupied('feature', position), feature.rotation);
    if (copies && features.length + copies.length <= map.maxFeatures) view.showGhost(point, 'feature', feature, copies.slice(1));
    else view.showGhost(null);
  }

  function showBrush(point, brush, radius) {
    const kind = tool === 'feature' ? 'feature' : 'terrain';
    if (!point) view.showBrush(null);
    else {
      const settings = kind === 'feature' ? activeBrushShape() : gesture?.brush ? gesture : previewBrushShape();
      view.showBrush(point, radius, brush.color, brushStamps(point, radius, settings, kind));
    }
    $('coordinates').textContent = point ? `X ${Math.round(point.x)}  Z ${Math.round(point.z)}  H ${view.elevationAt(point).toFixed(1)}${depthLabel(point)}` : 'X —  Z —';
  }

  function depthLabel(point) {
    const depth = waterLevel - view.elevationAt(point);
    return depth > 0 ? t` · Wassertiefe ${depth.toFixed(1)}` : '';
  }

  function refreshTerrain(bounds, heightsChanged) {
    if (!bounds) return;
    projectionEdit = null;
    if (heightsChanged) bounds = beachAffectedBounds(map, bounds, beach);
    addTerrainRegion(pendingRegions, bounds);
    pendingHeightRefresh ||= heightsChanged;
    queueTerrainRender();
  }

  function addTerrainRegion(regions, bounds) {
    const area = ({ x0, x1, z0, z1 }) => (x1 - x0 + 1) * (z1 - z0 + 1);
    for (let i = regions.length - 1; i >= 0; i--) {
      const region = regions[i];
      if (region.x0 > bounds.x1 || region.x1 < bounds.x0 || region.z0 > bounds.z1 || region.z1 < bounds.z0) continue;
      const merged = combineBounds(region, bounds);
      // Avoid filling the space between overlapping copies around a ring.
      if (area(merged) > area(region) + area(bounds)) continue;
      bounds = merged;
      regions.splice(i, 1);
    }
    regions.push(bounds);
  }

  function queueTerrainRender() {
    if (!terrainFrame) terrainFrame = requestAnimationFrame(renderTerrain);
  }

  function renderTerrain() {
    terrainFrame = 0;
    const terrainChanged = pendingRegions.length > 0;
    if (pendingRegions.length) {
      const drag = gesture?.kind === 'metal' ? gesture.preview : null;
      const visibleSpots = mexTexture.enabled && drag
        ? spots.map(spot => drag.get(spot.id) ?? spot)
        : spots;
      const sculpting = Boolean(gesture?.sculptRegions && pendingHeightRefresh);
      if (sculpting) {
        for (const region of pendingRegions) addTerrainRegion(gesture.sculptRegions, region);
        renderSculptPreview(pendingRegions, true);
      }
      else if (groundTiles.size || groundDirty.size || groundHover.size || groundOpacity || baseGrain && !mapImage || automaticRules(visibleSpots).some(Boolean)) {
        refreshGroundPaint(pendingRegions, visibleSpots, groundDirty);
      }
      else for (const region of pendingRegions) renderSurface(surfaceColors, heights, region, colors, visibleSpots);
      if (!waterAdjusting) view.clearWaterPreview();
      view.updateTerrain(pendingRegions, pendingHeightRefresh);
      if (!sculpting) {
        refreshDetailPreview(pendingRegions);
        if (settlingSculpt) renderSculptPreview(pendingRegions, false);
        else if (pendingHeightRefresh) sculptPreviewPixels = null;
        settlingSculpt = false;
      }
      pendingRegions.length = 0;
      pendingHeightRefresh = false;
      if (texturePreviewPoint) refreshTextureBrushPreview();
      else if (!gesture && terrainBrushPreviewPoint && tool !== 'texture' && BRUSHES[tool]) refreshHeightBrushPreview();
      if (tool === 'ramp' && !gesture) showRampControls();
      if (tool === 'spline' && !gesture) showSplineControls();
    }
    if (textureStrokeRegions.length || terrainChanged && (textureBakeQueue.length || gesture?.textureStroke)) renderTextureStrokes();
    if (gesture?.brush) showBrush(gesture.point, brushAppearance(gesture.brush, gesture.material), gesture.radius);
  }

  function renderTextureStrokes() {
    const previews = textureBakeQueue.map(stroke => stroke.textureStroke);
    if (gesture?.textureStroke?.rows.size) previews.push(gesture.textureStroke);
    if (!previews.length) {
      view.clearTextureStrokePreview();
      textureStrokePixels = null;
      textureStrokeRegions.length = 0;
      return;
    }

    const layer = previews[0].layer;
    const mixed = previews.some(({ layer: other }) =>
      layer.source !== other.source || layer.period !== other.period || layer.rotation !== other.rotation);
    if (!textureStrokePixels) {
      textureStrokePixels = new Uint8Array(colors.length);
      if (!groundOpacity) groundPaintSurface(null, spots);
      view.setGroundPaint(groundTiles, colors, groundOpacity, groundDirty, null, mapImage ? null : baseGrain,
        baseGrainMask, automaticPaint, null, { surface: surfaceColors, layers: [layer, null] });
      groundDirty.clear();
    }
    if (mixed !== mixedTexturePreview) {
      for (const preview of previews) {
        for (const region of preview.regions) addTerrainRegion(textureStrokeRegions, region);
      }
    }
    const { cellsX, heightStep: step } = map;
    const rgba = new Uint8ClampedArray(4);
    for (const { x0, x1, z0, z1 } of textureStrokeRegions) {
      for (let z = z0; z <= z1; z++) {
        const layers = previews.flatMap(preview => {
          const row = preview.rows.get(z);
          return row ? [{ row, sample: preview.sample }] : [];
        });
        for (let x = x0; x <= x1; x++) {
          const offset = (z * cellsX + x) * 4;
          let red = 0, green = 0, blue = 0, alpha = 0;
          for (const { row, sample } of layers) {
            let amount = row[x] / 255;
            if (!amount) continue;
            if (mixed) {
              sample((x + .5) * step, (z + .5) * step, rgba);
              amount *= rgba[3] / 255;
              red = red * (1 - amount) + rgba[0] * amount;
              green = green * (1 - amount) + rgba[1] * amount;
              blue = blue * (1 - amount) + rgba[2] * amount;
            }
            alpha += (1 - alpha) * amount;
          }
          textureStrokePixels[offset] = Math.round(mixed ? red : alpha * 255);
          textureStrokePixels[offset + 1] = Math.round(green);
          textureStrokePixels[offset + 2] = Math.round(blue);
          textureStrokePixels[offset + 3] = Math.round(alpha * 255);
        }
      }
    }
    view.updateTextureStrokePreview(textureStrokePixels, textureStrokeRegions, mixed ? null : layer, automaticPaint);
    mixedTexturePreview = mixed;
    textureStrokeRegions.length = 0;
  }

  function renderSculptPreview(bounds, active) {
    if (!sculptPreviewPixels) {
      if (!active) return;
      sculptPreviewPixels = new Uint8Array(colors.length);
      updateSculptPreview(sculptPreviewPixels, heights, map, waterLevel, null, null, affectedTexels(map, null), false);
    }
    const regions = bounds.map(region => affectedTexels(map, region));
    for (const region of regions) {
      updateSculptPreview(sculptPreviewPixels, heights, map, waterLevel, slopeMask, beachMask, region, active);
    }
    const coating = active && gesture.coating;
    view.setSculptPreview(sculptPreviewPixels, regions, active ? { slopeRock, beach, waterLevel,
      colors: coating ? colors : null } : null);
    if (coating) updateFullMapImage(regions);
  }

  function renderSurface(target, samples, bounds = null, base = colors, visibleSpots = spots, detail, mask = slopeMask) {
    if (detail?.coverage) {
      const { x0, z0, x1, z1 } = affectedTexels(map, bounds);
      for (let z = z0; z <= z1 && x0 <= x1; z++) {
        const start = z * map.cellsX + x0, end = z * map.cellsX + x1 + 1;
        detail.coverage.fill(0, start, end);
        detail.automation?.fill(0, start * 4, end * 4);
      }
    }
    if (detail?.automation) detail.layer = 0;
    applySlopeRock(base, target, samples, map, slopeRock, bounds, mask, slopeTexture, detail);
    if (detail?.automation) detail.layer = 1;
    applySeabedTexture(target, samples, map, beach, waterLevel, bounds, seabedTexture, detail, beachMask);
    if (detail?.automation) detail.layer = 2;
    applyBeachTexture(target, samples, map, beach, waterLevel, bounds, beachTexture, detail, beachMask);
    if (detail?.automation) detail.layer = 3;
    if (mexTexture.enabled) applyMexTexture(target, map, visibleSpots, mexTexture, mexPigment, bounds, detail);
  }

  function automaticRules(visibleSpots) {
    const wet = beach.enabled && beach.strength && waterLevel > map.minHeight;
    return [
      slopeRock.enabled && ['slope', slopeRock.material],
      wet && beach.seabedEnabled && ['beach', beach.seabedMaterial],
      wet && waterLevel <= map.maxHeight && (beach.land || beach.water) && ['beach', beach.material],
      mexTexture.enabled && visibleSpots.length > 0 && ['brush', mexTexture.material],
    ];
  }

  function automaticLayer(mode, id) {
    const material = materials[id];
    let source = material.highRes ?? material;
    const period = getTileSize(mode, id);
    if (Math.max(source.width, source.height) > period) {
      const key = `${mode}:${id}`;
      const cached = automaticResamples.get(key);
      if (cached?.source === source && cached.period === period) source = cached.tile;
      else {
        const original = source;
        const scale = period / Math.max(original.width, original.height);
        const canvas = document.createElement('canvas'), scaled = document.createElement('canvas');
        canvas.width = original.width;
        canvas.height = original.height;
        canvas.getContext('2d').putImageData(new ImageData(original.pixels, original.width, original.height), 0, 0);
        const width = scaled.width = Math.max(1, Math.round(original.width * scale));
        const height = scaled.height = Math.max(1, Math.round(original.height * scale));
        const context = scaled.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(canvas, 0, 0, width, height);
        source = { width, height, pixels: context.getImageData(0, 0, width, height).data };
        automaticResamples.set(key, { source: original, period, tile: source });
      }
    }
    return { source, period, rotation: textureAngles[mode][id] ?? 0 };
  }

  function groundPaintSurface(bounds, visibleSpots) {
    if (groundOpacity?.length !== map.cellsX * map.cellsZ) {
      groundOpacity = new Uint8ClampedArray(map.cellsX * map.cellsZ);
      bounds = null;
    }
    const rules = automaticRules(visibleSpots);
    if (rules.some(Boolean)) {
      if (automaticMask?.length !== colors.length || !automaticPaint) {
        automaticMask = new Uint8ClampedArray(colors.length);
        bounds = null;
      }
      automaticPaint = { mask: automaticMask, surface: surfaceColors,
        layers: rules.map(rule => rule ? automaticLayer(...rule) : null) };
    } else {
      automaticPaint = null;
    }
    const coverage = { coverage: groundOpacity, automation: automaticPaint?.mask };
    if (Array.isArray(bounds)) return bounds.map(region => groundPaintRegion(region, visibleSpots, coverage));
    return groundPaintRegion(bounds, visibleSpots, coverage);
  }

  function groundPaintRegion(bounds, visibleSpots, coverage) {
    renderSurface(surfaceColors, heights, bounds, colors, visibleSpots, coverage);
    const area = affectedTexels(map, bounds);
    if (baseGrain && !mapImage) {
      if (baseGrainMask?.length !== groundOpacity.length) baseGrainMask = new Uint8Array(groundOpacity.length);
      for (let z = area.z0; z <= area.z1; z++) {
        for (let x = area.x0; x <= area.x1; x++) {
          const pixel = z * map.cellsX + x, i = pixel * 4;
          const original = colors[i] === unpaintedColors[i] && colors[i + 1] === unpaintedColors[i + 1] &&
            colors[i + 2] === unpaintedColors[i + 2];
          baseGrainMask[pixel] = original ? 255 : 0;
        }
      }
    }
    return bounds ? area : null;
  }

  function refreshGroundPaint(bounds = null, visibleSpots = spots, dirty = null) {
    if (!groundTiles.size && !groundDirty.size && !groundHover.size && !groundOpacity && !fullMapImage && !(baseGrain && !mapImage) &&
        !automaticRules(visibleSpots).some(Boolean)) return;
    if (groundHover.size) {
      bounds = Array.isArray(bounds) ? [...bounds, groundHoverBounds] :
        bounds ? combineBounds(bounds, groundHoverBounds) : null;
      if (dirty) for (const key of groundHover) dirty.add(key);
      groundHover.clear();
      groundHoverBounds = null;
    }
    bounds = groundPaintSurface(bounds, visibleSpots);
    view.setGroundPaint(groundTiles, colors, groundOpacity, dirty, bounds, mapImage ? null : baseGrain, baseGrainMask, automaticPaint);
    updateFullMapImage(bounds);
    groundDirty.clear();
  }

  function showGroundBrushPreview(point, radius, strength, sample, tint) {
    if (!groundOpacity) groundPaintSurface(null, spots);
    const preview = tint ? new Map() : new Map(groundTiles);
    const changed = new Set();
    paintGroundTiles(preview, map, point, radius, strength, 1, sample, new Map(), changed);
    const bounds = brushBounds(map, point, radius, true);
    const region = combineBounds(bounds, groundHoverBounds);
    const dirty = tint ? new Set() : new Set([...changed, ...groundHover]);
    groundHover = changed;
    groundHoverBounds = bounds;
    view.setGroundPaint(tint ? groundTiles : preview, colors, groundOpacity, dirty, region,
      mapImage ? null : baseGrain, baseGrainMask, automaticPaint, tint && { tiles: preview, color: tint });
  }

  function customDetailTiles() {
    const tiles = Array.from(usedStandardDetails, id => [id, standardByDetail.get(id).detailTile]);
    for (const texture of Object.values(customTextures)) {
      if (texture.detailTile) tiles.push([texture.detailId, texture.detailTile]);
    }
    return new Map(tiles);
  }

  function detailPaintRaster(previous = detailPaint) {
    const length = colors.length;
    const trackBase = Object.values(customTextures).some(texture => texture.generator);
    const raster = detailRaster(previous, length, true, trackBase);
    if (raster.length > 2 * length && previous?.length === 2 * length) {
      // Legacy detail ownership also includes high-resolution paint. Only seed the
      // base plane where the diffuse grid was actually changed.
      for (let i = 0; i < length; i += 4) {
        if (colors[i] === unpaintedColors[i] && colors[i + 1] === unpaintedColors[i + 1] && colors[i + 2] === unpaintedColors[i + 2]) continue;
        raster.set(previous.subarray(length + i, length + i + 3), 2 * length + i);
      }
    }
    return raster;
  }

  function paintedDetail(before) {
    detailPaint = detailPaintRaster();
    return { weights: detailPaint, before };
  }

  function baseDetailMask(target, region, painted = detailPaint, base = colors) {
    const baseMaterial = !mapImage && newMap ? (newBaseMaterial ?? MATERIALS[newMap.material])?.detail : undefined;
    const length = colors.length;
    target ??= detailRaster(null, length, true);
    return makeDetailMask(painted, base, unpaintedColors, baseMaterial, target, region, mapImage ? undefined : newBaseMaterial?.detailId);
  }

  function surfaceDetailMask(target, scratch, preview) {
    const { bounds = null, region = null } = preview ?? {};
    const weights = baseDetailMask(target, region);
    if (slopeRock.enabled || beach.enabled || mexTexture.enabled) {
      renderSurface(scratch ?? new Uint8ClampedArray(colors.length), heights, bounds, colors, spots, { weights });
    }
    normalizeSurfaceDetail(weights, region);
    return weights;
  }

  function normalizeSurfaceDetail(weights, region) {
    const length = colors.length;
    if (!region) {
      normalizeDetailMask(weights.subarray(0, length), weights.subarray(length));
      return;
    }
    for (let z = region.z0; z <= region.z1; z++) {
      const first = (z * map.cellsX + region.x0) * 4;
      const last = (z * map.cellsX + region.x1 + 1) * 4;
      normalizeDetailMask(weights.subarray(first, last), weights.subarray(length + first, length + last));
    }
  }

  function prepareDetailPreview(bounds) {
    if (!detailPreview) return null;
    const length = colors.length;
    const size = length * 2;
    if (previewDetailWeights?.length !== size) {
      previewDetailWeights = new Uint8ClampedArray(size);
      previewDetailSurface = new Uint8ClampedArray(length);
      bounds = null;
    }
    const region = bounds && { ...affectedTexels(map, bounds), stride: map.cellsX };
    if (region && (region.x0 > region.x1 || region.z0 > region.z1)) return null;
    return { bounds, region, weights: previewDetailWeights };
  }

  function refreshDetailPreview(bounds = null) {
    if (Array.isArray(bounds) && !detailPreview) return;
    if (Array.isArray(bounds) && previewDetailWeights?.length === colors.length * 2) {
      const regions = [];
      for (const area of bounds) {
        const detail = prepareDetailPreview(area);
        if (!detail) continue;
        surfaceDetailMask(detail.weights, previewDetailSurface, detail);
        regions.push(detail.region);
      }
      if (regions.length) view.setDetailPreview(previewDetailWeights, detailTiles, regions);
      return;
    }
    if (Array.isArray(bounds)) bounds = null;
    const detail = prepareDetailPreview(bounds);
    if (!detail) return;
    surfaceDetailMask(detail.weights, previewDetailSurface, detail);
    view.setDetailPreview(detail.weights, detailTiles, detail.region);
  }

  function portableTextureRecipes(recipes, weights) {
    const ids = new Map(Object.keys(recipes).map(id => [customTextures[id].detailId, id]));
    if (!ids.size) return recipes;
    const used = new Set(archiveUsedTextures.filter(id => Object.hasOwn(recipes, id)));
    const collect = (ownership, start = 0) => {
      for (let i = start; i < (ownership?.length ?? 0) && used.size < ids.size; i += 4) {
        if (!ownership[i + 2]) continue;
        const id = ids.get(ownership[i] | ownership[i + 1] << 8);
        if (id) used.add(id);
      }
    };
    // These planes track material ownership, including the separately painted fine tiles.
    collect(detailPaint, colors.length);
    collect(weights, colors.length);
    for (const tile of groundOwners.values()) collect(tile);
    return Object.fromEntries(Object.entries(recipes).map(([id, recipe]) => [id, {
      ...recipe,
      used: used.has(id),
      brush: { tileSize: getTileSize('brush', id), rotation: textureAngles.brush[id] ?? 0 },
    }]));
  }

  function exportDetails(weights) {
    const ordinary = weights.subarray(0, colors.length);
    const coverage = weights.subarray(colors.length);
    if (!detailTiles.size || !coverage.length) return { detailMask: encodeBytes(ordinary) };
    const used = new Set();
    for (let i = 0; i < coverage.length; i += 4) {
      const id = coverage[i] | coverage[i + 1] << 8;
      const tile = detailTiles.get(id);
      const strength = tile?.strength ?? DEFAULT_CUSTOM_DETAIL_STRENGTH;
      if (!coverage[i + 2] || !tile || !strength) {
        coverage.fill(0, i, i + 4);
        continue;
      }
      used.add(id);
      const remaining = 1 - coverage[i + 2] / 255 * Math.min(1, strength / 100);
      for (let channel = 0; channel < 4; channel++) ordinary[i + channel] = Math.round(ordinary[i + channel] * remaining);
    }
    return {
      detailMask: encodeBytes(ordinary),
      ...(used.size && {
        customDetail: { coverage: encodeBytes(coverage),
          tiles: Array.from(used, id => {
            const { pixels, period = DEFAULT_CUSTOM_DETAIL_PERIOD, strength = DEFAULT_CUSTOM_DETAIL_STRENGTH, rotation = 0 } = detailTiles.get(id);
            return [id, encodeBytes(pixels), period, strength, rotation];
          }) },
      }),
    };
  }

  function refreshMexTexture(points = spots, radius = mexTexture.radius) {
    let bounds = null;
    for (const point of points) bounds = combineBounds(bounds, brushBounds(map, point, radius, true));
    refreshTerrain(bounds, false);
  }

  function refreshTextureBrushPreview() {
    if (!texturePreviewPoint) {
      clearGroundBrushPreview();
      return;
    }
    const radius = rangeValue($('brush-radius'));
    const strength = rangeValue($('brush-strength'));
    const center = terrainBrushStamp(texturePreviewPoint, radius, previewBrushShape());
    showGroundBrushPreview(center, radius, strength, brushGroundSampler(map.heightStep));
  }

  function refreshHeightBrushPreview() {
    const point = terrainBrushPreviewPoint;
    if (!point) {
      clearGroundBrushPreview();
      return;
    }
    const radius = rangeValue($('brush-radius'));
    const opacity = .28 + .54 * Math.min(1, rangeValue($('brush-strength')) / 16);
    const stamp = terrainBrushStamp(point, radius, previewBrushShape());
    const core = tool === 'level' ? LEVEL_BRUSH_CORE : 0;
    const tint = BRUSHES[tool].color.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255);
    const center = { x: stamp.x, z: stamp.z, weight: (x, z) => stamp.weight(x, z, core) };
    showGroundBrushPreview(center, radius, opacity * 16, (x, z, rgba) => { rgba[3] = 255; }, tint);
  }

  function getTileSize(mode, id) {
    return tileSizes[mode][id] ?? defaultTileSize;
  }

  function scaledMaterial(mode, id) {
    const texture = materials[id];
    const detailId = texture.detailId;
    if (standardByDetail.has(detailId) && !usedStandardDetails.has(detailId)) {
      usedStandardDetails.add(detailId);
      detailTiles = new Map(detailTiles).set(detailId, texture.detailTile);
    }
    const tile = texture.pixels ? resizeTextureTile(texture, getTileSize(mode, id) / map.heightStep) : texture;
    return rotateTextureMaterial(tile, textureAngles[mode][id] ?? 0);
  }

  function brushGroundSampler(resolution = groundResolution) {
    const texture = materials[material];
    return groundMaterialSampler(texture, texture.pixels ? getTileSize('brush', material) : 0,
      textureAngles.brush[material] ?? 0, map.heightStep, resolution);
  }

  function showTiling(input, mode, id) {
    input.value = Number((referenceTileSize / getTileSize(mode, id)).toPrecision(8));
  }

  function setBrushMaterial(id) {
    material = id;
    brushTexture = scaledMaterial('brush', material);
    showTiling(brushTileSize, 'brush', material);
    brushTextureAngle.value = textureAngles.brush[material] ?? 0;
    showCustomDetail();
    if (texturePreviewPoint) refreshTextureBrushPreview();
  }

  function stampOwner(points, index, radius, shaped, core) {
    const center = points[index];
    const neighbors = points.map((other, i) => ({ other, i })).filter(({ other, i }) => i !== index &&
      (other.x - center.x) ** 2 + (other.z - center.z) ** 2 < 4 * radius ** 2);
    if (!neighbors.length) return undefined;
    // Apply the strongest overlapping stamp once per texel or vertex.
    return (x, z, weight) => {
      const score = shaped ? weight : -((x - center.x) ** 2 + (z - center.z) ** 2);
      return neighbors.every(({ other, i }) => {
        const otherScore = shaped ? other.weight(x, z, core) :
          -((x - other.x) ** 2 + (z - other.z) ** 2);
        return score > otherScore || (score === otherScore && index < i);
      });
    };
  }

  function recordTextureStamp(stroke, stamps) {
    const preview = stroke.textureStroke;
    preview.stamps.push(...stamps);
    const { heightStep: step, cellsX } = map;
    for (const { center, owns } of stamps) {
      const bounds = brushBounds(map, center, stroke.radius, true);
      let changed = false;
      for (let z = bounds.z0; z <= bounds.z1; z++) {
        for (let x = bounds.x0; x <= bounds.x1; x++) {
          const worldX = (x + .5) * step, worldZ = (z + .5) * step;
          const weight = center.weight(worldX, worldZ);
          if (!weight || owns && !owns(worldX, worldZ, weight)) continue;
          let row = preview.rows.get(z);
          if (!row) {
            row = new Uint8Array(cellsX);
            preview.rows.set(z, row);
          }
          const old = row[x];
          const next = Math.round(old + (255 - old) * Math.min(1, weight * stroke.strength / 16));
          if (old === next) continue;
          row[x] = next;
          changed = true;
        }
      }
      if (changed) {
        addTerrainRegion(preview.regions, bounds);
        addTerrainRegion(textureStrokeRegions, bounds);
      }
    }
    if (textureStrokeRegions.length) queueTerrainRender();
  }

  function stamp(stroke, point) {
    const { brush, radius, strength, before, shape, coating } = stroke;
    if (stroke.randomRotation && (point.x !== stroke.last?.x || point.z !== stroke.last?.z)) {
      stroke.rotation = Math.random() * 360;
    }
    const core = brush === 'level' ? LEVEL_BRUSH_CORE : 0;
    const points = brushStamps(point, radius, stroke);
    const stamps = points.map((center, index) => ({ center, owns: stampOwner(points, index, radius, shape !== 'round', core) }));
    if (stroke.textureStroke) {
      recordTextureStamp(stroke, stamps);
      stroke.last = point;
      return;
    }
    const changesHeight = isHeightBrush(brush);
    coating?.weights.clear();
    const values = brush === 'smooth' ? snapshotSmoothSamples(stroke, points) : undefined;
    const layer = maskBrushLayers[brush];
    const erase = brush.endsWith('-erase');
    const previousMask = layer ? textureMask(layer) : null;
    const mask = previousMask ?? (layer && (erase || layer === 'slope') ?
      new Uint8Array(map.cellsX * map.cellsZ).fill(erase ? 255 : 0) : null);
    for (const { center, owns } of stamps) {
      let bounds;
      if (changesHeight) {
        bounds = paint(heights, map, center, brush, radius, strength, before, stroke.targetHeight,
          { values, owns, changedWeights: coating?.weights });
      }
      else if (brush === 'texture') bounds = paintTexture(colors, map, center, radius, strength, stroke.texture, before, { owns, detail: stroke.detail });
      else if (mask) {
        bounds = paintTextureMask(mask, map, center, radius, strength, erase, before, owns);
        if (bounds && !textureMask(layer)) {
          setTextureMask(layer, mask);
          stroke.createdMask = true;
          bounds = textureMaskBounds();
          showTextureMasks();
        }
      }
      stroke.bounds = combineBounds(stroke.bounds, bounds);
      refreshTerrain(bounds, changesHeight);
    }
    if (coating?.weights.size) {
      coating.detail ??= paintedDetail(new Map());
      paintTerrainBrushTexture(colors, map, coating.weights, coating.pigment, strength, coating.before, coating.detail);
    }
    stroke.last = point;
  }

  function snapshotSmoothSamples(stroke, points) {
    // Take all snapshots before painting so overlapping copies use the same heights.
    const values = stroke.smoothSamples ??= new Uint16Array(heights.length);
    const stride = map.cellsX + 1;
    for (const point of points) {
      const { x0, z0, x1, z1 } = brushBounds(map, point, stroke.radius);
      const left = Math.max(0, x0 - 2), right = Math.min(map.cellsX, x1 + 2);
      for (let z = Math.max(0, z0 - 2); z <= Math.min(map.cellsZ, z1 + 2); z++) {
        const offset = z * stride;
        values.set(heights.subarray(offset + left, offset + right + 1), offset + left);
      }
    }
    return values;
  }

  function activeBrushShape() {
    return {
      shape: shapeInput.value, rotation: rangeValue(rotationInput), contrast: rangeValue(contrastInput),
      randomRotation: randomRotationInput.checked,
      followDirection: followDirectionInput.checked,
      rotationOffset: rangeValue(followOffsetInput),
      followDistance: rangeValue(followDistanceInput),
    };
  }

  function trackBrushHeading(point) {
    if (!point || !brushHeadingPoint) {
      resetBrushHeading(point);
      return;
    }
    if (!hoverBrushPath) {
      const distance = rangeValue(followDistanceInput);
      if (directionAfterDistance(brushHeadingPoint, point, distance) === null) return;
      hoverBrushPath = createBrushPath(brushHeadingPoint, distance);
    }
    brushHeading = hoverBrushPath(point) ?? brushHeading;
  }

  function resetBrushHeading(point = null) {
    brushHeadingPoint = point;
    hoverBrushPath = null;
  }

  function directionAfterDistance(from, to, distance) {
    if (!from || !to) return null;
    const dx = to.x - from.x, dz = to.z - from.z;
    return Math.hypot(dx, dz) < distance ? null : Math.atan2(dz, dx) * 180 / Math.PI;
  }

  function previewBrushShape() {
    const settings = activeBrushShape();
    settings.randomRotation &&= settings.shape !== 'round';
    settings.followDirection &&= settings.shape !== 'round';
    // Keep the preview and the first imprint at the same angle.
    if (settings.randomRotation) settings.rotation = nextBrushRotation ??= Math.random() * 360;
    if (settings.followDirection) settings.heading = brushHeading;
    return settings;
  }

  function terrainBrushStamp(point, radius, { shape, rotation, contrast, followDirection, heading, rotationOffset }) {
    const angle = followDirection ? heading + rotationOffset : rotation;
    return createBrushStamp(point, radius, brushProfiles[shape], angle, contrast);
  }

  function brushStamps(point, radius, settings, kind = 'terrain') {
    const copies = liveMirrors(kind) ? symmetryCopies(point, map, liveMirror) : [point];
    const round = kind === 'feature' || settings.shape === 'round';
    const points = round ? copies.filter((copy, i) => copies.findIndex(other =>
      Math.hypot(copy.x - other.x, copy.z - other.z) < .001) === i) : copies;
    return kind === 'feature' ? points : points.map(copy => terrainBrushStamp(copy, radius, settings));
  }

  function startStroke(pointer, point) {
    if (pendingRegions.length && (isHeightBrush(tool) || tool === 'texture')) {
      cancelAnimationFrame(terrainFrame);
      renderTerrain();
    }
    const stroke = {
      pointer, brush: tool, material, texture: brushTexture, point, last: point, before: new Map(), bounds: null,
      targetHeight: levelHeight,
      ...previewBrushShape(),
      radius: rangeValue($('brush-radius')), strength: rangeValue($('brush-strength')),
    };
    const profile = brushProfiles[stroke.shape];
    stroke.spacing = stroke.radius * (profile.mask ? .17 : profile.spacing ?? .3);
    if (tool === 'texture') {
      if (groundResolution !== 1 || groundTiles.size || textureBakeQueue.length) {
        const pigment = customTextures[material];
        stroke.ground = {
          previous: new Map(), step: map.heightStep / groundResolution, sample: brushGroundSampler(),
          ownership: { tiles: groundOwners, id: pigment?.generator ? pigment.detailId : 0, previous: new Map() },
        };
        const texture = materials[material];
        const fine = texture.highRes;
        const source = fine && Math.max(fine.width, fine.height) <= 512 ? fine : texture;
        const layer = { source, period: getTileSize('brush', material), rotation: textureAngles.brush[material] ?? 0 };
        stroke.textureStroke = { rows: new Map(), layer, sample: brushGroundSampler(map.heightStep), regions: [], stamps: [] };
      } else stroke.detail = paintedDetail(new Map());
    }
    const coating = terrainBrushMaterials[tool];
    if (coating) stroke.coating = { pigment: scaledMaterial('brush', coating), weights: new Map(), before: new Map() };
    if (isHeightBrush(tool) && !waterAdjusting && automaticPaint &&
        automaticPaint.layers.slice(0, 3).some(Boolean)) stroke.sculptRegions = [];
    nextBrushRotation = null;
    gesture = stroke;
    if (stroke.followDirection) {
      stroke.directionAnchor = point;
      stroke.last = null;
    } else stamp(stroke, point);
    showBrush(point, brushAppearance(stroke.brush, stroke.material), stroke.radius);
    stroke.timer = setInterval(() => {
      if (stroke.last && stroke.point) {
        stamp(stroke, stroke.point);
        if (stroke.followDirection) stroke.remaining = stroke.spacing;
      }
    }, 100);
  }

  function moveFollowingStroke(stroke, previous, point) {
    if (!point) {
      stroke.directionAnchor = null;
      stroke.directionPath = null;
      stroke.last = null;
      return;
    }
    let from = previous;
    if (!stroke.directionPath) {
      from = stroke.directionAnchor ??= point;
      const heading = directionAfterDistance(from, point, stroke.followDistance);
      if (heading === null) return;
      stroke.heading = heading;
      stroke.directionPath = createBrushPath(from, stroke.followDistance);
      // Start at the original press, once its direction is known.
      stamp(stroke, from);
      stroke.remaining = stroke.spacing;
    }
    const dx = point.x - from.x, dz = point.z - from.z;
    const length = Math.hypot(dx, dz);
    let offset = stroke.remaining;
    for (; offset <= length; offset += stroke.spacing) {
      const sample = { x: from.x + dx * offset / length, z: from.z + dz * offset / length };
      stroke.heading = stroke.directionPath(sample) ?? stroke.heading;
      stamp(stroke, sample);
    }
    stroke.remaining = offset - length;
    brushHeading = stroke.heading = stroke.directionPath(point) ?? stroke.heading;
  }

  function moveStroke(point) {
    const stroke = gesture;
    const previous = stroke.point;
    stroke.point = point;
    if (stroke.followDirection) moveFollowingStroke(stroke, previous, point);
    else if (!point) stroke.last = null;
    else if (stroke.last) {
      const { x, z } = stroke.last;
      const dx = point.x - x, dz = point.z - z;
      const distance = Math.hypot(dx, dz);
      for (let offset = stroke.spacing; offset <= distance; offset += stroke.spacing) {
        stamp(stroke, { x: x + dx * offset / distance, z: z + dz * offset / distance });
      }
    } else stamp(stroke, point);
    queueTerrainRender();
  }

  function finishStroke() {
    const stroke = gesture;
    clearInterval(stroke.timer);
    if (stroke.textureStroke?.stamps.length) {
      gesture = null;
      textureBakeQueue.push(stroke);
      updateTextureQueueStatus();
      bakeNextTextureStroke();
    } else commitBrushStroke(stroke);
  }

  function updateTextureQueueStatus() {
    exportButton.disabled = textureBakeQueue.length > 0 || exporting || projecting;
    updateUndoButtons();
    if (textureBakeQueue.length) {
      window.addEventListener('beforeunload', warnPendingTextureStrokes);
      status(textureBakeQueue.length === 1 ? t('Texturstrich wird übernommen …') :
        t`${textureBakeQueue.length} Texturstriche werden übernommen …`);
    } else window.removeEventListener('beforeunload', warnPendingTextureStrokes);
  }

  function warnPendingTextureStrokes(event) {
    event.preventDefault();
    event.returnValue = '';
  }

  function bakeNextTextureStroke() {
    if (bakingTexture || !textureBakeQueue.length) return;
    const stroke = bakingTexture = textureBakeQueue[0];
    const { textureStroke: preview, ground, radius, strength } = stroke;
    const tiles = new Map(groundTiles), owners = new Map(groundOwners);
    const ownership = { ...ground.ownership, tiles: owners };
    const dirty = new Set(), regions = [];
    const { port1, port2 } = new MessageChannel();
    const close = () => { port1.close(); port2.close(); };
    let index = 0;
    // Keep the preview visible and publish the tiles together when the stroke is complete.
    port1.onmessage = () => {
      if (bakingTexture !== stroke) {
        close();
        return;
      }
      const deadline = performance.now() + 8;
      do {
        const { center, owns } = preview.stamps[index++];
        if (paintGroundTiles(tiles, map, center, radius, strength, ground.step, ground.sample,
          ground.previous, dirty, owns, ownership)) {
          addTerrainRegion(regions, brushBounds(map, center, radius, true));
        }
      } while (index < preview.stamps.length && performance.now() < deadline);
      if (index < preview.stamps.length) {
        port2.postMessage(null);
        return;
      }
      close();
      for (const key of dirty) {
        groundTiles.set(key, tiles.get(key));
        if (ground.ownership.previous.has(key)) groundOwners.set(key, owners.get(key));
        groundDirty.add(key);
      }
      stroke.detail = paintedDetail(new Map());
      for (const { center, owns } of preview.stamps) {
        const bounds = paintTexture(colors, map, center, radius, strength, stroke.texture, stroke.before,
          { owns, detail: stroke.detail, detailOnly: true });
        if (bounds) addTerrainRegion(regions, bounds);
      }
      for (const region of regions) {
        refreshTerrain(region, false);
        stroke.bounds = combineBounds(stroke.bounds, region);
      }
      textureBakeQueue.shift();
      bakingTexture = null;
      invalidateTextureStroke(preview);
      commitBrushStroke(stroke);
      updateTextureQueueStatus();
      bakeNextTextureStroke();
    };
    port2.postMessage(null);
  }

  function invalidateTextureStroke(preview) {
    for (const region of preview.regions) addTerrainRegion(textureStrokeRegions, region);
    queueTerrainRender();
  }

  function undoPendingTextureStroke() {
    const stroke = textureBakeQueue.pop();
    if (bakingTexture === stroke) bakingTexture = null;
    invalidateTextureStroke(stroke.textureStroke);
    status(t('Texturstrich rückgängig gemacht.'));
    updateTextureQueueStatus();
  }

  function commitBrushStroke(stroke) {
    const { before, bounds, brush, material: pigment, createdMask, detail, coating, ground, sculptRegions } = stroke;
    if (gesture === stroke) gesture = null;
    if (!bounds) return;
    if (sculptRegions?.length) {
      // Rebuild every area touched since pointerdown, including earlier frames.
      for (const region of sculptRegions) addTerrainRegion(pendingRegions, region);
      settlingSculpt = true;
      queueTerrainRender();
    }
    const painted = Boolean(coating?.before.size);
    if (createdMask) rememberTerrain(null, bounds, 'replace-texture-mask', { layer: maskBrushLayers[brush] });
    else if (painted) rememberTerrain({ heights: before, colors: coating.before, detail: coating.detail.before },
      bounds, 'terrain-texture');
    else rememberTerrain(detail ? {
      colors: before, detail: detail.before, ground: ground?.previous, groundOwners: ground?.ownership.previous,
    } : before, bounds, brush);
    persistBrush(brush, painted || isTextureEdit(brush));
    if (isMaskBrush(brush)) status(t`${maskNames[maskBrushLayers[brush]]} bearbeitet.`);
    else if (brush === 'level') status(t`Gelände nivelliert · Zielhöhe ${formatLevelHeight(levelHeight)}`);
    else status(brush === 'texture' ? t`Textur gemalt · ${materials[pigment].label}` : t`Gelände bearbeitet · ${BRUSHES[brush].label}`);
  }

  function readRampSettings() {
    return { ...Object.fromEntries(Object.entries(rampFields).map(([field, input]) => [field, rangeValue(input)])),
      material: rampMaterial.value, noiseEnabled: rampNoiseEnabled.checked, transitionEnabled: rampTransitionEnabled.checked,
      transitionMaterial: rampTransitionMaterial.value };
  }

  function selectedTerrainShape(brush) {
    return terrainShapes.find(shape => shape.id === activeShapes[brush]) ?? null;
  }

  function terrainShapeAt(point, brush) {
    if (!point) return null;
    let hit = null, nearest = Infinity;
    for (let i = terrainShapes.length - 1; i >= 0; i--) {
      const shape = terrainShapes[i];
      if (brush && (shape.brush !== brush || shape.id === activeShapes[brush])) continue;
      let pick = shapePickers.get(shape);
      if (!pick) {
        pick = terrainShapePicker(map, shape);
        shapePickers.set(shape, pick);
      }
      const distance = pick(point);
      if (distance < nearest) {
        hit = shape;
        nearest = distance;
      }
    }
    return hit;
  }

  function updateTerrainShapeOverlays() {
    const shapeTool = tool === 'model' ? 'projection' : tool;
    const mode = openSettingsPanel || (tool === 'spline' && splineDraft) ? null : shapeTool;
    view.setTerrainShapeOverlays(terrainShapes, mode, activeShapes[shapeTool]);
  }

  function selectTerrainShape(brush, id) {
    if (brush === 'projection' && (modelTool.isLoading || view.projectionDragging)) {
      showTerrainShapeList(brush);
      return;
    }
    if (brush === 'projection' && tool === 'model') {
      if (id !== activeShapes.projection) modelTool.complete(() => activateTerrainShape(brush, id));
      return;
    }
    activateTerrainShape(brush, id);
  }

  function activateTerrainShape(brush, id) {
    shapeControlEdit = null;
    activeShapes[brush] = id;
    if (brush === 'spline') splineDraft = null;
    if (brush === 'projection') {
      projectionEdit = null;
      modelTool.loadProjection(selectedTerrainShape(brush)?.projection, true);
    }
    const mode = brush === 'projection' ? 'model' : brush;
    if (tool !== mode) {
      if (mode === 'model') activateTool(mode);
      else setTool(mode);
    } else {
      view.setTerrainShapeHover();
      updateTerrainShapeOverlays();
      if (brush === 'ramp') showRampControls();
      else if (brush === 'spline') showSplineControls();
      else showTerrainShapeList(brush);
    }
  }

  function showTerrainShapeList(brush) {
    const select = $(`edit-${brush}`);
    const label = terrainShapeNames[brush];
    const labels = [['', brush === 'spline' ? t('Neuer Spline') : t`Neue ${label}`]];
    for (const shape of terrainShapes) {
      if (shape.brush !== brush) continue;
      const point = brush === 'ramp' ? shape.ramp.start : brush === 'spline' ? shape.spline.knots[0] : shape.projection.transform;
      const name = brush === 'projection' ? `${shape.projection.name} · ` : '';
      labels.push([String(shape.id), `${label} ${shape.id} · ${name}X ${point.x}, Z ${point.z}`]);
    }
    if (select.options.length !== labels.length || labels.some(([id, label], i) =>
      select.options[i].value !== id || select.options[i].text !== label)) {
      select.replaceChildren(...labels.map(([id, label]) => new Option(label, id)));
    }
    select.value = activeShapes[brush] ?? '';
    const remove = $(`delete-${brush}`);
    remove.hidden = !select.value;
    remove.disabled = !select.value || projecting;
    if (brush === 'projection') {
      $('project-model').querySelector('span').textContent = select.value ? t('Projektion aktualisieren') : t('Gelände projizieren');
    }
  }

  for (const brush of ['ramp', 'spline', 'projection']) {
    $(`edit-${brush}`).addEventListener('change', event => {
      if (!gesture && !projecting && !resizing && !exporting) {
        selectTerrainShape(brush, Number(event.target.value) || null);
      } else showTerrainShapeList(brush);
    });
    $(`delete-${brush}`).addEventListener('click', () => deleteTerrainShape(brush));
  }

  function selectedRamp() {
    return selectedTerrainShape('ramp');
  }

  function showRampCoordinates(point) {
    $('coordinates').textContent = point ?
      `X ${point.x}  Z ${point.z}  H ${formatLevelHeight(point.height)}` : 'X —  Z —';
  }

  function rampPoint(point, raster = heights) {
    if (!point) return null;
    const step = map.heightStep;
    const column = Math.max(0, Math.min(map.cellsX, Math.round(point.x / step)));
    const row = Math.max(0, Math.min(map.cellsZ, Math.round(point.z / step)));
    const sample = raster[row * (map.cellsX + 1) + column];
    return { x: column * step, z: row * step, height: map.minHeight + sample * (map.maxHeight - map.minHeight) / 65535 };
  }

  function showRampGuide(start, end, settings, mirror) {
    view.showRampHandles(start, end);
    const layout = start && end && rampLayout(start, end, settings);
    const grade = $('ramp-grade');
    grade.hidden = !layout;
    if (!layout) {
      view.showBrush(start, map.heightStep, '#f2d89b');
      return;
    }
    const { length, shoulderRatio, startBlend, endBlend } = layout;
    const slope = Math.atan2(end.height - start.height, length) * 180 / Math.PI;
    grade.value = t`Steigung ${slope.toLocaleString(locale, { maximumFractionDigits: 1 })}°`;
    const outline = includeTransition => {
      const corners = rampOutline(layout, includeTransition);
      return { outline(angle) {
        const segment = angle * corners.length / (2 * Math.PI);
        const edge = Math.min(corners.length - 1, Math.floor(segment));
        const t = segment - edge;
        const [x, z] = corners[edge], [nx, nz] = corners[(edge + 1) % corners.length];
        return [x + (nx - x) * t, z + (nz - z) * t];
      } };
    };
    const guides = [start, end, outline(false)];
    if (shoulderRatio || startBlend || endBlend) guides.push(outline(true));
    const copies = symmetryTransforms(map, mirror).flatMap(transform => guides.map(guide =>
      guide.outline ? { outline(angle) {
        const [x, z] = guide.outline(angle);
        const point = symmetryPoint({ x, z }, transform);
        return [point.x, point.z];
      } } : symmetryPoint(guide, transform)));
    view.showBrush(start, map.heightStep, '#f2d89b', [...guides, ...copies]);
  }

  function showRampControls() {
    $('ramp-settings').hidden = tool !== 'ramp';
    if (tool !== 'ramp') {
      view.showRampHandles();
      $('ramp-grade').hidden = true;
      return;
    }
    if (gesture?.ramp) return;
    showTerrainShapeList('ramp');
    const entry = selectedRamp();
    for (const [field, input] of Object.entries(rampFields)) {
      const value = entry?.ramp.settings[field] ?? (entry ? rampWidthDefaults[field] : undefined) ?? rampNoise[field];
      if (value !== undefined) setRangeValue(input, value);
    }
    rampMaterial.value = entry?.ramp.settings.material ?? rampMaterialId;
    rampNoiseEnabled.checked = entry ? entry.ramp.settings.noiseEnabled === true : rampNoise.noiseEnabled;
    rampTransitionEnabled.checked = entry ? entry.ramp.settings.transitionEnabled === true : rampTransition.enabled;
    rampTransitionMaterial.value = entry?.ramp.settings.transitionMaterial ?? rampTransition.material;
    showRampValues();
    showRampGuide(entry?.ramp.start, entry?.ramp.end, entry?.ramp.settings, entry?.ramp.mirror);
  }

  function showRampValues() {
    $('ramp-noise-settings').hidden = !rampNoiseEnabled.checked;
    rampTransitionMaterial.disabled = !rampTransitionEnabled.checked ||
      (rangeValue(rampFields.hardness) >= 100 && !rangeValue(rampFields.startBlend) && !rangeValue(rampFields.endBlend));
    for (const [field, input] of Object.entries(rampFields)) {
      const percent = field === 'hardness' || field === 'noiseContrast' || Object.hasOwn(rampWidthDefaults, field);
      $(`${input.id}-value`).value = percent ? `${rangeValue(input)} %` : rangeValue(input);
      input.setAttribute('aria-valuetext', `${rangeValue(input)} ${percent ? t('Prozent') : t('Karteneinheiten')}`);
    }
  }

  function shapeGround(copy = false) {
    return copy ? { tiles: new Map(groundTiles), owners: new Map(groundOwners), dirty: new Set() } :
      { tiles: groundTiles, owners: groundOwners, dirty: groundDirty };
  }

  function shapeState(copy = false) {
    return {
      heights: copy ? heights.slice() : heights,
      colors: copy ? colors.slice() : colors,
      detail: copy ? detailPaint?.slice() : detailPaint,
      mask: copy ? slopeMask?.slice() : slopeMask,
      ground: shapeGround(copy),
      length: colors.length,
    };
  }

  function storeTerrainShape(brush, result, entry, state, heightOnly = false) {
    const id = entry?.id ?? nextShapeId++;
    const removing = !result || (brush === 'spline' && !result.spline.knots.length);
    const previous = shapeState();
    const before = captureShapePatch(previous,
      heightOnly ? { heights: entry.before.heights } : entry?.before,
      heightOnly ? { heights: result.before.heights } : result?.before);
    const bounds = combineBounds(entry?.bounds, result?.bounds);
    const position = entry ? terrainShapes.indexOf(entry) : terrainShapes.length;
    if (removing) terrainShapes.splice(position, 1);
    else {
      const after = heightOnly ? {
        ...entry.after, heights: captureShapePatch(state, { heights: result.before.heights }).heights,
      } : captureShapePatch(state, result.before);
      const shape = { ...result, id, brush, after };
      if (entry) terrainShapes[position] = shape;
      else terrainShapes.push(shape);
    }
    activeShapes[brush] = removing ? null : id;
    fullDraft = true;

    heights.set(state.heights);
    if (!heightOnly) {
      if (state.colors) colors = state.colors;
      if (state.detail) detailPaint = state.detail;
      slopeMask = state.mask ?? null;
      commitShapeGround(state.ground);
    }

    const top = terrainUndo.at(-1);
    if (shapeControlEdit && top?.control === shapeControlEdit && top.shapeId === id) {
      mergeShapeUndo(top.before, before);
      top.bounds = combineBounds(top.bounds, bounds);
      updateUndoButtons();
    } else {
      rememberTerrain(before, bounds, brush, { shapeId: id, previousShape: entry, position, control: shapeControlEdit });
    }
  }

  function restoreShapeGround(before, ground) {
    if (!before?.ground || !ground) return;
    restoreGroundTiles(ground.tiles, before.ground);
    if (before.groundOwners) restoreGroundTiles(ground.owners, before.groundOwners);
    for (const key of before.ground.keys()) ground.dirty.add(key);
  }

  function restoreTerrainPatch(before, raster, diffuse, detailWeights, ground) {
    for (const [index, value] of before.heights) raster[index] = value;
    for (const [offset, value] of before.colors) restoreTexel(diffuse, offset, value);
    for (const [offset, value] of before.detail) restoreDetailTexel(detailWeights, offset, value);
    restoreShapeGround(before, ground);
  }

  function hasShapePaint(before) {
    return Boolean(before?.colors.size || before?.ground?.size);
  }

  function shapePigment(id, usePreviewTile = false) {
    if (!id) return null;
    const texture = materials[id];
    if (!texture) return null;
    const layer = usePreviewTile ? automaticLayer('brush', id) : null;
    const sample = groundMaterialSampler(layer?.source ?? texture,
      layer?.period ?? (texture.pixels ? getTileSize('brush', id) : 0),
      layer?.rotation ?? textureAngles.brush[id] ?? 0, map.heightStep, map.heightStep);
    return { coarse: scaledMaterial('brush', id), sample, layer, id: texture.generator ? texture.detailId : 0 };
  }

  function splinePreviewPaint(drag, area) {
    const paint = drag.candidate?.previewPaint;
    if (!paint) return null;
    drag.splinePreviewMask ??= new Uint8ClampedArray(colors.length);
    const mask = drag.splinePreviewMask;
    for (let z = Math.max(0, area.z0); z <= Math.min(map.cellsZ - 1, area.z1); z++) {
      mask.fill(0, (z * map.cellsX + Math.max(0, area.x0)) * 4, (z * map.cellsX + Math.min(map.cellsX, area.x1 + 1)) * 4);
    }
    for (const [index, [main, edge]] of paint.coverage) {
      mask[index * 4] = main * 255;
      mask[index * 4 + 1] = edge * 255;
    }
    return { mask, surface: drag.previewColors, layers: paint.pigments.map(pigment => pigment?.layer ?? null) };
  }

  function renderShapePreview(drag, bounds, mask = slopeMask) {
    if (!bounds) {
      clearShapePreview(drag);
      return;
    }
    const area = combineBounds(drag.previewBounds, bounds);
    const base = drag.workingColors ?? colors;
    drag.previewColors ??= surfaceColors.slice();
    drag.previewOpacity ??= groundOpacity?.slice() ?? new Uint8ClampedArray(colors.length / 4);
    if (automaticPaint) drag.previewMask ??= automaticMask.slice();
    const automation = automaticPaint && { ...automaticPaint, surface: drag.previewColors, mask: drag.previewMask };
    const detail = prepareDetailPreview(area);
    const weights = detail && baseDetailMask(detail.weights, detail.region, drag.workingDetail ?? detailPaint, base);
    const surfaceBounds = detail ? detail.bounds : area;
    renderSurface(drag.previewColors, drag.working, surfaceBounds, base, spots,
      { coverage: drag.previewOpacity, automation: automation?.mask, weights }, mask);
    const ground = drag.ground;
    drag.previewGroundKeys ??= new Set();
    if (ground) {
      if (!drag.previewBounds) for (const key of drag.entry?.before.ground?.keys() ?? []) ground.dirty.add(key);
      for (const key of ground.dirty) drag.previewGroundKeys.add(key);
    }
    view.setGroundPaint(ground?.tiles ?? groundTiles, base, drag.previewOpacity, ground?.dirty ?? new Set(),
      surfaceBounds && affectedTexels(map, surfaceBounds),
      mapImage ? null : baseGrain, baseGrainMask, automation, null, splinePreviewPaint(drag, area));
    ground?.dirty.clear();
    view.setTerrainPreview({ heights: drag.working, bounds, fullResolution: true }, drag.previewColors);
    if (detail) {
      normalizeSurfaceDetail(weights, detail.region);
      view.setDetailPreview(weights, detailTiles, detail.region);
    }
    drag.previewBounds = bounds;
  }

  function clearShapePreview(drag) {
    view.setTerrainPreview(null);
    if (!drag.previewBounds) return;
    for (const key of drag.previewGroundKeys) groundDirty.add(key);
    refreshGroundPaint(drag.previewBounds, spots, groundDirty);
    refreshDetailPreview(drag.previewBounds);
    drag.previewBounds = null;
  }

  function commitShapeGround(ground) {
    if (!ground) return;
    groundTiles = ground.tiles;
    groundOwners = ground.owners;
    for (const key of ground.dirty) groundDirty.add(key);
  }

  function rampPigments(settings) {
    const main = shapePigment(settings.material);
    const hasTransition = settings.hardness < 100 || settings.startBlend > 0 || settings.endBlend > 0;
    const edge = settings.transitionEnabled && hasTransition ? shapePigment(settings.transitionMaterial) : null;
    return main || edge ? { main, edge } : null;
  }

  function applyRamp(ramp, layout, raster, diffuse, detailWeights, pigments, ground) {
    const ramps = [{ start: ramp.start, layout }, ...symmetryTransforms(map, ramp.mirror).map(transform => {
      const start = symmetryPoint(ramp.start, transform), end = symmetryPoint(ramp.end, transform);
      return { start, layout: rampLayout(start, end, ramp.settings, transform) };
    })];
    const heightEdit = sculptRamp(raster, map, ramp.start, ramp.end, layout, ramps);
    const before = { heights: heightEdit.before, colors: new Map(), detail: new Map(), ground: new Map(), groundOwners: new Map() };
    let textureBounds;
    if (pigments) {
      const { main, edge } = pigments;
      const coverage = new Map();
      const bounds = paintRampTexture(diffuse, map, ramps, { main: main?.coarse, edge: edge?.coarse }, before.colors,
        { weights: detailWeights, before: before.detail }, coverage);
      textureBounds = combineBounds(bounds, paintGroundCoverage(ground, map, bounds, coverage, [main, edge],
        before.ground, before.groundOwners));
    }
    return { ramp, before, bounds: combineBounds(heightEdit.bounds, textureBounds) };
  }

  function startRampDrag(event, ground, handle) {
    shapeControlEdit = null;
    const entry = handle ? selectedRamp() : null;
    const original = entry?.ramp ?? {
      start: rampPoint(ground), end: null, settings: readRampSettings(), mirror: liveTerrainMirror(),
    };
    const pigments = rampPigments(original.settings);
    const paints = pigments || hasShapePaint(entry?.before);
    const groundPaint = paints ? shapeGround(true) : null;
    const baseline = entry ? heights.slice() : heights;
    const workingColors = paints ? colors.slice() : null;
    const workingDetail = paints ? detailPaintRaster().slice() : null;
    const state = { heights: baseline, colors: workingColors, detail: workingDetail, ground: groundPaint, length: colors.length };
    const guarded = detachShape(state, entry, [...heightPatchFields, ...paintPatchFields]);
    const grabbed = entry && view.groundPoint(event, baseline);
    // Keep an off-center grip from moving the handle on the first update.
    const offset = grabbed ? { x: original[handle].x - grabbed.x, z: original[handle].z - grabbed.z } : { x: 0, z: 0 };
    gesture = { pointer: event.pointerId, ramp: true, entry, original, handle: handle ?? 'end', offset, baseline, guarded,
      working: baseline.slice(), workingColors, workingDetail, pigments, ground: groundPaint, point: original[handle ?? 'end'], frame: 0 };
    showRampGuide(original.start, original.end, original.settings, original.mirror);
    showRampCoordinates(gesture.point ?? original.start);
  }

  function updateRampDrag(drag, event) {
    const ground = view.groundPoint(event, drag.baseline);
    const point = ground && rampPoint({ x: ground.x + drag.offset.x, z: ground.z + drag.offset.z }, drag.baseline);
    if (point?.x === drag.point?.x && point?.z === drag.point?.z) return;
    drag.point = point;
    const { original, handle, entry, working, workingColors, workingDetail, pigments, ground: groundPaint } = drag;
    if (drag.candidate) restoreTerrainPatch(drag.candidate.before, working, workingColors, workingDetail, groundPaint);
    const ramp = { ...original, [handle]: point };
    const layout = ramp.start && ramp.end && rampLayout(ramp.start, ramp.end, ramp.settings);
    const changed = !entry || point?.x !== original[handle].x || point?.z !== original[handle].z;
    drag.candidate = changed && layout && layout.length >= map.heightStep ?
      applyRamp(ramp, layout, working, workingColors, workingDetail, pigments, groundPaint) : null;
    if (drag.candidate) protectShapeChanges({ heights: working, colors: workingColors, detail: workingDetail,
      ground: groundPaint, length: colors.length }, drag.candidate.before, drag.guarded);
    const bounds = drag.candidate ? beachAffectedBounds(map, combineBounds(entry?.bounds, drag.candidate.bounds), beach) : null;
    renderShapePreview(drag, bounds);
    const guide = drag.candidate ? ramp : original;
    showRampGuide(guide.start, guide.end, guide.settings, guide.mirror);
    showRampCoordinates(point);
  }

  function queueTerrainDrag(event, update) {
    const drag = gesture;
    drag.event = event;
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => {
      drag.frame = 0;
      update(drag, drag.event);
    });
  }

  function finishRamp(event) {
    const drag = gesture;
    cancelAnimationFrame(drag.frame);
    updateRampDrag(drag, event);
    gesture = null;
    const result = drag.candidate;
    if (result) {
      const paintedTexture = hasShapePaint(result.before) || hasShapePaint(drag.entry?.before);
      storeTerrainShape('ramp', result, drag.entry, { heights: drag.working, colors: drag.workingColors,
        detail: drag.workingDetail, ground: drag.ground, mask: slopeMask, length: colors.length });
      refreshTerrain(drag.previewBounds, true);
      persistBrush('ramp', paintedTexture);
      const { start, end } = result.ramp;
      status(t`Rampe ${drag.entry ? 'angepasst' : 'gesetzt'} · ${formatLevelHeight(start.height)} → ${formatLevelHeight(end.height)}`);
    } else if (!drag.entry) status(t('Ziehe zwischen zwei Geländepunkten, um eine Rampe zu setzen.'));
    clearShapePreview(drag);
    showRampControls();
  }

  function updateRampFromControls(event) {
    showRampValues();
    const entry = selectedRamp();
    if (!entry || tool !== 'ramp' || gesture || projecting || resizing || exporting) return false;
    const ramp = { ...entry.ramp, settings: readRampSettings() };
    const { start, end, settings } = ramp;
    const pigments = rampPigments(settings);
    const state = shapeState(true);
    if (pigments) state.detail = detailPaintRaster(state.detail);
    const guarded = detachShape(state, entry, [...heightPatchFields, ...paintPatchFields]);
    const result = applyRamp(ramp, rampLayout(start, end, settings), state.heights, state.colors, state.detail, pigments, state.ground);
    protectShapeChanges(state, result.before, guarded);
    if (event?.type === 'input') shapeControlEdit ??= {};
    storeTerrainShape('ramp', result, entry, state);
    if (hasShapePaint(entry.before) || hasShapePaint(result.before)) markTextureEdited();
    refreshTerrain(combineBounds(entry.bounds, result.bounds), true);
    showRampGuide(start, end, settings, ramp.mirror);
    return true;
  }

  for (const [field, input] of Object.entries(rampFields)) {
    input.addEventListener('input', updateRampFromControls);
    input.addEventListener('change', () => {
      shapeControlEdit = null;
      if (tool !== 'ramp' || gesture || projecting || resizing || exporting) return;
      if (Object.hasOwn(rampNoise, field)) rampNoise[field] = rangeValue(input);
      if (selectedRamp()) {
        persistBrush('ramp');
        status(t('Rampe angepasst.'));
      } else if (Object.hasOwn(rampNoise, field)) persistMapSettings();
    });
  }
  rampNoiseEnabled.addEventListener('change', () => {
    if (mapEditing() || projecting || resizing || exporting) return;
    rampNoise.noiseEnabled = rampNoiseEnabled.checked;
    if (updateRampFromControls()) {
      persistBrush('ramp');
      status(t('Rampe angepasst.'));
    } else persistMapSettings();
  });
  for (const input of [rampMaterial, rampTransitionEnabled, rampTransitionMaterial]) {
    input.addEventListener('change', () => {
      if (mapEditing() || projecting || resizing || exporting) return;
      if (input === rampMaterial) rampMaterialId = input.value;
      else if (input === rampTransitionEnabled) rampTransition.enabled = input.checked;
      else rampTransition.material = input.value;
      if (updateRampFromControls()) {
        persistBrush('ramp');
        status(t('Rampentextur angepasst.'));
      } else persistMapSettings();
    });
  }
  $('undo-ramp').addEventListener('click', undoTerrain);

  function readSplineSettings() {
    return { ...Object.fromEntries(Object.entries(splineFields).map(([field, input]) => [field, rangeValue(input)])),
      interpolation: splineInterpolation.value, material: splineMaterial.value, heightMode: splineHeightMode.value,
      targetHeight: splineTargetValue(splineTargetHeight.valueAsNumber),
      edgeWidth: splineEdgeWidth.validity.valid ? splineEdgeWidth.valueAsNumber :
        currentSpline()?.settings.edgeWidth ?? Number(splineEdgeWidth.defaultValue),
      scaleEdge: splineScaleEdge.checked,
      noiseEnabled: splineNoiseEnabled.checked,
      transitionEnabled: splineTransitionEnabled.checked, transitionMaterial: splineTransitionMaterial.value };
  }

  function splineTargetValue(value) {
    return Math.max(map.minHeight, Math.min(map.maxHeight, Number.isFinite(value) ? value : 0));
  }

  function selectedSpline() {
    return selectedTerrainShape('spline');
  }

  function currentSpline() {
    return splineDraft ?? selectedSpline()?.spline;
  }

  function showSplinePlan(plan, path) {
    if (!plan) {
      view.showSpline();
      return;
    }
    const { knots, selected, activeEnd, settings } = plan;
    const active = activeEnd === 'start' ? 0 : knots.length - 1;
    const handles = knots.map((knot, index) => ({
      ...knot, index, kind: 'knot', active: index === active, selected: index === selected,
    }));
    const tangents = [];
    if (settings.interpolation === 'bezier' && knots.length > 1) {
      for (const kind of ['in', 'out']) {
        if (kind === 'in' ? selected === 0 : selected === knots.length - 1) continue;
        const point = splineControl(knots, selected, kind);
        handles.push({ ...point, index: selected, kind });
        tangents.push(knots[selected], point);
      }
    }
    if (knots.length > 1) {
      const knot = knots[selected];
      const a = knots[selected - 1] ?? knot, b = knots[selected + 1] ?? knot;
      const incoming = settings.interpolation === 'bezier' && a !== knot ? splineControl(knots, selected, 'in') : a;
      const outgoing = settings.interpolation === 'bezier' && b !== knot ? splineControl(knots, selected, 'out') : b;
      let dx = outgoing.x - incoming.x, dz = outgoing.z - incoming.z;
      if (!dx && !dz) {
        dx = b.x - a.x || knot.x - a.x;
        dz = b.z - a.z || knot.z - a.z;
      }
      const length = Math.hypot(dx, dz);
      if (length) {
        const nx = -dz / length, nz = dx / length;
        const radius = settings.width * (knot.widthScale ?? 1) / 2;
        for (const side of [-1, 1]) {
          const point = { x: knot.x + side * nx * radius, z: knot.z + side * nz * radius };
          if (point.x < 0 || point.z < 0 || point.x > map.worldX || point.z > map.worldZ) continue;
          handles.push({ ...point, index: selected, kind: 'width', side, nx, nz });
          tangents.push(knot, point);
        }
      }
    }
    const knotHeights = settings.heightMode === 'knots';
    const elevationKnot = knotHeights ? { ...knots[selected], index: selected, kind: 'height' } : null;
    view.showSpline(path ?? splinePath(knots, settings.interpolation, map.heightStep / 4, knotHeights), handles, tangents, elevationKnot, symmetryTransforms(map, plan.mirror));
  }

  function showSplineValues() {
    $('spline-height-control').hidden = splineHeightMode.value !== 'offset';
    $('spline-target-height-control').hidden = splineHeightMode.value !== 'target';
    $('spline-knot-height-control').hidden = splineHeightMode.value !== 'knots';
    $('spline-knot-width-value').value = `${rangeValue(splineKnotWidth)} %`;
    splineKnotWidth.setAttribute('aria-valuetext', t`${rangeValue(splineKnotWidth)} Prozent`);
    splineTransitionMaterial.disabled = !splineTransitionEnabled.checked || splineEdgeWidth.valueAsNumber === 0;
    $('spline-noise-settings').hidden = !splineNoiseEnabled.checked;
    for (const [field, input] of Object.entries(splineFields)) {
      const prefix = field === 'height' && rangeValue(input) > 0 ? '+' : '';
      const percent = field === 'noiseContrast';
      $(`${input.id}-value`).value = `${prefix}${rangeValue(input)}${percent ? ' %' : ''}`;
      input.setAttribute('aria-valuetext', `${prefix}${rangeValue(input)} ${percent ? t('Prozent') : t('Karteneinheiten')}`);
    }
  }

  function showSplineControls() {
    $('spline-settings').hidden = tool !== 'spline';
    if (tool !== 'spline') {
      view.showSpline();
      return;
    }
    if (gesture?.spline) return;
    showTerrainShapeList('spline');
    const plan = currentSpline();
    splineTargetHeight.min = map.minHeight;
    splineTargetHeight.max = map.maxHeight;
    splineKnotHeight.min = map.minHeight;
    splineKnotHeight.max = map.maxHeight;
    if (plan) {
      for (const [field, input] of Object.entries(splineFields)) setRangeValue(input, plan.settings[field]);
      splineInterpolation.value = plan.settings.interpolation;
      splineMaterial.value = plan.settings.material;
      splineHeightMode.value = plan.settings.heightMode;
      splineEdgeWidth.value = plan.settings.edgeWidth;
      splineScaleEdge.checked = plan.settings.scaleEdge;
      splineNoiseEnabled.checked = plan.settings.noiseEnabled;
      splineTransitionEnabled.checked = plan.settings.transitionEnabled;
      splineTransitionMaterial.value = plan.settings.transitionMaterial;
    }
    splineKnotWidth.disabled = !plan;
    const knot = plan?.knots[plan.selected];
    setRangeValue(splineKnotWidth, Number(((knot?.widthScale ?? 1) * 100).toFixed(4)));
    splineKnotHeight.disabled = !knot;
    if (document.activeElement !== splineKnotHeight) {
      splineKnotHeight.value = knot ? Math.round(knot.height * 1000) / 1000 : '';
    }
    splineTargetHeight.value = splineTargetValue(plan?.settings.targetHeight ?? splineTargetHeight.valueAsNumber);
    $('new-spline').disabled = !plan;
    $('undo-spline').disabled = !splineDraft && (projecting || !terrainUndo.length);
    showSplineValues();
    showSplinePlan(plan);
  }

  function splinePigments(settings) {
    const main = shapePigment(settings.material, true);
    const edge = settings.edgeWidth > 0 && settings.transitionEnabled ? shapePigment(settings.transitionMaterial, true) : null;
    return main || edge ? { main, edge } : null;
  }

  function restoreSlopeMaskPatch(mask, before) {
    if (before.createdSlopeMask) return null;
    for (const [index, value] of before.slope) mask[index] = value;
    return mask;
  }

  function applySpline(plan, raster, diffuse, detailWeights, pigments, mask, ground, deferPaint = false, prepared) {
    const path = prepared?.path ?? splinePath(plan.knots, plan.settings.interpolation, map.heightStep / 4, plan.settings.heightMode === 'knots');
    const copies = prepared ? null : [{ path }, ...symmetryTransforms(map, plan.mirror).map(transform =>
      ({ path: path.map(point => symmetryPoint(point, transform)), transform }))];
    const terrain = prepared ? { before: new Map(), bounds: prepared.bounds } : sculptSpline(raster, map, path, plan.settings, copies);
    const before = { heights: terrain.before, colors: new Map(), detail: new Map(), ground: new Map(), groundOwners: new Map(),
      slope: new Map(), createdSlopeMask: false };
    let painted, previewPaint;
    if (pigments) {
      const workingMask = mask ?? new Uint8Array(map.cellsX * map.cellsZ).fill(255);
      const { main, edge } = pigments;
      const coverage = new Map();
      const bounds = paintSplineTexture(diffuse, map, path, plan.settings, { main: main?.coarse, edge: edge?.coarse },
        before, detailWeights, workingMask, copies, coverage, prepared);
      if (deferPaint) {
        previewPaint = { bounds, coverage, pigments: [main, edge] };
        // Linear filtering samples half a terrain cell beyond the recorded coverage.
        painted = bounds && { x0: bounds.x0 - 1, z0: bounds.z0 - 1, x1: bounds.x1 + 1, z1: bounds.z1 + 1 };
      } else {
        painted = combineBounds(bounds, paintGroundCoverage(ground, map, bounds, coverage, [main, edge],
          before.ground, before.groundOwners));
      }
      if (before.slope.size && !mask) {
        before.createdSlopeMask = true;
        mask = workingMask;
      }
    }
    return { spline: plan, before, bounds: combineBounds(terrain.bounds, painted), path, mask, previewPaint };
  }

  function setSpline(plan, entry = selectedSpline(), save = true) {
    if (!entry) plan = { ...plan, mirror: liveTerrainMirror() };
    const state = shapeState(true);
    const pigments = plan.knots.length > 1 ? splinePigments(plan.settings) : null;
    if (pigments) state.detail = detailPaintRaster(state.detail);
    const guarded = detachShape(state, entry, [...heightPatchFields, ...paintPatchFields]);
    const { path, mask, ...result } = applySpline(plan, state.heights, state.colors, state.detail, pigments, state.mask, state.ground);
    state.mask = mask;
    protectShapeChanges(state, result.before, guarded);
    splineDraft = null;
    storeTerrainShape('spline', result, entry, state);
    if (entry?.before.slope.size || result.before.slope.size) {
      fullDraft = true;
      showTextureMasks();
    }
    if (hasShapePaint(entry?.before) || hasShapePaint(result.before)) markTextureEdited();
    refreshTerrain(combineBounds(entry?.bounds, result.bounds), true);
    showSplineControls();
    if (save) persistBrush('spline');
  }

  function appendSplinePoint(point) {
    const plan = currentSpline();
    const knot = { x: point.x, z: point.z, height: point.height };
    if (!plan) {
      splineDraft = { knots: [knot], activeEnd: 'end', selected: 0, settings: readSplineSettings() };
      updateTerrainShapeOverlays();
      showSplineControls();
      return;
    }
    const atStart = plan.activeEnd === 'start';
    const other = atStart ? plan.knots[0] : plan.knots.at(-1);
    if (knot.x === other.x && knot.z === other.z) return;
    const knots = atStart ? [knot, ...plan.knots] : [...plan.knots, knot];
    setSpline({ ...plan, knots, selected: atStart ? 0 : knots.length - 1 });
    status(t`Spline · ${knots.length} Punkte`);
  }

  function selectSplineKnot(plan, index) {
    plan.selected = index;
    if (index === 0) plan.activeEnd = 'start';
    else if (index === plan.knots.length - 1) plan.activeEnd = 'end';
    showSplineControls();
    if (index === 0 || index === plan.knots.length - 1) status(t('Spline am gewählten Ende verlängern.'));
  }

  function deleteSplineKnot() {
    if (mapEditing() || projecting || resizing || exporting) return;
    const plan = currentSpline();
    if (!plan) return;
    const knots = plan.knots.filter((_, index) => index !== plan.selected);
    const entry = selectedSpline();
    if (splineDraft) {
      splineDraft = null;
      updateTerrainShapeOverlays();
      showSplineControls();
    } else {
      setSpline({ ...plan, knots, selected: Math.max(0, Math.min(plan.selected, knots.length - 1)) }, entry);
    }
    status(knots.length ? t`Punkt gelöscht · ${knots.length} verbleibend` : t('Letzten Spline-Punkt gelöscht.'));
  }

  function insertPointOnSpline(plan, { segment, t }) {
    if (t <= .005 || t >= .995) {
      selectSplineKnot(plan, segment + Number(t >= .995));
      return;
    }
    const knots = insertSplineKnot(plan.knots, plan.settings.interpolation, segment, t);
    setSpline({ ...plan, knots, selected: segment + 1 });
    status(t`Zwischenpunkt eingefügt · ${knots.length} Punkte`);
  }

  function startSplineGesture(event, ground, handle, segmentHit) {
    shapeControlEdit = null;
    const plan = currentSpline();
    const entry = selectedSpline();
    const baseline = handle && entry ? heights.slice() : heights;
    const guarded = handle ? detachShape({ heights: baseline }, entry, heightPatchFields) : {};
    const heightPerPixel = handle?.kind === 'height' ? view.splineHeightPerPixel(handle) : null;
    const grabbed = handle && heightPerPixel === null && view.groundPoint(event, baseline);
    const offset = grabbed ? { x: handle.x - grabbed.x, z: handle.z - grabbed.z } : { x: 0, z: 0 };
    gesture = { pointer: event.pointerId, spline: true, plan, entry, handle, segmentHit, baseline, guarded, offset, heightPerPixel, frame: 0,
      startX: event.clientX, startY: event.clientY, clickPoint: rampPoint(ground) };
  }

  function dragSplinePlan(plan, { index, kind, nx, nz }, position) {
    const knots = plan.knots.slice();
    const original = knots[index];
    const point = { x: position.x, z: position.z };
    if (kind === 'height') {
      knots[index] = { ...original, height: position.height };
    } else if (kind === 'knot') {
      knots[index] = { ...original, ...point };
      for (const side of ['in', 'out']) {
        if (original[side]) knots[index][side] = {
          x: original[side].x + point.x - original.x, z: original[side].z + point.z - original.z,
        };
      }
    } else if (kind === 'width') {
      const diameter = 2 * Math.abs((point.x - original.x) * nx + (point.z - original.z) * nz);
      const percent = Math.round(100 * diameter / plan.settings.width);
      const max = Math.max(Number(splineKnotWidth.max), (original.widthScale ?? 1) * 100);
      const clamped = Math.min(max, Math.max(Number(splineKnotWidth.min), percent));
      knots[index] = { ...original, widthScale: clamped / 100 };
    } else knots[index] = { ...original, [kind]: point };
    return { ...plan, knots, selected: index };
  }

  function updateSplineDrag(drag, event) {
    const dy = drag.startY - event.clientY;
    const heightDrag = drag.handle?.kind === 'height';
    drag.moved ||= (heightDrag ? Math.abs(dy) : Math.hypot(event.clientX - drag.startX, dy)) >= 4;
    if (!drag.moved || !drag.handle) return;
    const { handle, plan, entry } = drag;
    let target;
    if (heightDrag) {
      const change = Math.round(dy * drag.heightPerPixel * 10) / 10;
      target = { x: handle.x, z: handle.z, height: splineTargetValue(handle.height + change) };
    } else {
      const hit = view.groundPoint(event, drag.baseline);
      const offsetPoint = hit && { x: hit.x + drag.offset.x, z: hit.z + drag.offset.z };
      target = offsetPoint && (handle.kind === 'width' ? offsetPoint : rampPoint(offsetPoint, drag.baseline));
    }
    if (target?.x === drag.point?.x && target?.z === drag.point?.z && target?.height === drag.point?.height) return;
    drag.point = target;
    if (!target || (heightDrag ? target.height === handle.height : target.x === handle.x && target.z === handle.z)) {
      drag.requested = drag.pending = null;
      restoreSplinePreview(drag);
      clearShapePreview(drag);
      showSplinePlan(plan);
      return;
    }
    if (!drag.working) {
      drag.pigments = heightDrag ? null : splinePigments(plan.settings);
      drag.working = drag.baseline.slice();
      drag.workingMask = slopeMask;
      if (!heightDrag && (drag.pigments || hasShapePaint(entry?.before))) {
        drag.workingColors = colors.slice();
        drag.workingDetail = detailPaintRaster().slice();
        drag.ground = shapeGround(true);
        const state = { colors: drag.workingColors, detail: drag.workingDetail, ground: drag.ground,
          mask: slopeMask?.slice(), length: colors.length };
        Object.assign(drag.guarded, detachShape(state, entry, paintPatchFields));
        drag.workingMask = state.mask;
      }
    }
    drag.requested = dragSplinePlan(plan, handle, target);
    showSplinePlan(drag.requested);
    drag.pending = { plan: drag.requested, exact: false };
    runSplineJob(drag);
  }

  function restoreSplinePreview(drag) {
    if (!drag.candidate) return;
    restoreTerrainPatch(drag.candidate.before, drag.working, drag.workingColors, drag.workingDetail, drag.ground);
    drag.workingMask = restoreSlopeMaskPatch(drag.workingMask, drag.candidate.before);
    drag.candidate = null;
  }

  function showSplineResult(drag, job, prepared) {
    restoreSplinePreview(drag);
    drag.working = prepared?.heights ?? drag.baseline.slice();
    drag.candidate = applySpline(job.plan, drag.working, drag.workingColors, drag.workingDetail,
      drag.pigments, drag.workingMask, drag.ground, true, prepared);
    drag.workingMask = drag.candidate.mask;
    if (job.exact && prepared?.bounds) {
      const { x0, x1, z0, z1 } = prepared.bounds;
      const stride = map.cellsX + 1;
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const index = z * stride + x;
          if (drag.working[index] !== drag.baseline[index]) drag.candidate.before.heights.set(index, drag.baseline[index]);
        }
      }
    }
    // The preview worker omits the height undo patch until the final frame.
    for (const [index, value] of drag.guarded.heights ?? []) drag.working[index] = value;
    const bounds = beachAffectedBounds(map, combineBounds(drag.entry?.bounds, drag.candidate.bounds), beach);
    if (job.exact) {
      drag.finalBounds = bounds;
      return;
    }
    renderShapePreview(drag, bounds, drag.workingMask);
    if (drag.requested) showSplinePlan(drag.requested, drag.requested === job.plan ? drag.candidate.path : undefined);
  }

  function runSplineJob(drag) {
    if (drag.job || !drag.pending || gesture !== drag) return;
    const job = drag.job = drag.pending;
    drag.pending = null;
    const complete = prepared => {
      if (gesture !== drag) return;
      drag.job = null;
      if (drag.requested && (!drag.released || job.exact)) showSplineResult(drag, job, prepared);
      if (job.exact) commitSplineGesture(drag);
      else runSplineJob(drag);
    };
    if (drag.workerFailed) {
      complete();
      return;
    }
    const fail = error => {
      if (gesture !== drag) return;
      console.warn(t('Die Spline-Vorschau konnte nicht im Hintergrund berechnet werden.'), error);
      drag.worker?.terminate();
      drag.workerFailed = true;
      drag.pending ??= drag.job;
      drag.job = null;
      runSplineJob(drag);
    };
    try {
      if (!drag.worker) {
        drag.worker = new Worker('/spline-worker.js', { type: 'module' });
        drag.worker.addEventListener('error', event => { event.preventDefault(); fail(event.message); });
        drag.worker.postMessage({ map, baseline: drag.baseline });
      }
      drag.worker.onmessage = ({ data }) => data.error ? fail(data.error) : complete(data);
      drag.worker.postMessage({ ...job, paint: Boolean(drag.pigments) });
    } catch (error) {
      fail(error);
    }
  }

  function finishSplineGesture(event) {
    const drag = gesture;
    cancelAnimationFrame(drag.frame);
    updateSplineDrag(drag, event);
    if (drag.requested) {
      drag.released = true;
      drag.pending = { plan: drag.requested, exact: true };
      status(t('Spline wird übernommen …'));
      runSplineJob(drag);
    } else commitSplineGesture(drag);
  }

  function commitSplineGesture(drag) {
    drag.worker?.terminate();
    gesture = null;
    const plan = drag.candidate?.spline;
    if (plan && drag.entry) {
      const { path, mask, previewPaint, ...result } = drag.candidate;
      if (previewPaint) {
        const { bounds, coverage, pigments } = previewPaint;
        paintGroundCoverage(drag.ground, map, bounds, coverage, pigments, result.before.ground, result.before.groundOwners);
      }
      const heightDrag = drag.handle.kind === 'height';
      const painted = !heightDrag && (hasShapePaint(result.before) || hasShapePaint(drag.entry.before));
      const state = { heights: drag.working, colors: drag.workingColors, detail: drag.workingDetail,
        ground: drag.ground, mask, length: colors.length };
      protectShapeChanges(state, result.before, drag.guarded);
      if (heightDrag) {
        // Height changes keep the existing paint and its undo patch.
        result.before = { ...drag.entry.before, heights: result.before.heights };
        result.bounds = combineBounds(drag.entry.bounds, result.bounds);
      }
      storeTerrainShape('spline', result, drag.entry, state, heightDrag);
      if (!heightDrag && (drag.entry.before.slope.size || result.before.slope.size)) showTextureMasks();
      refreshTerrain(combineBounds(drag.previewBounds, drag.finalBounds), true);
      persistBrush('spline', painted);
      status(t('Spline angepasst.'));
    } else if (plan) splineDraft = plan;
    else if (!drag.moved) {
      if (drag.handle?.kind === 'knot') selectSplineKnot(drag.plan, drag.handle.index);
      else if (drag.segmentHit) insertPointOnSpline(drag.plan, drag.segmentHit);
      else if (!drag.handle && drag.clickPoint) appendSplinePoint(drag.clickPoint);
    }
    clearShapePreview(drag);
    showSplineControls();
  }

  function updateSplineFromControls(save, knotUpdate) {
    showSplineValues();
    const plan = currentSpline();
    if (!plan || tool !== 'spline' || gesture || projecting || resizing || exporting) return;
    const knots = knotUpdate ? plan.knots.map((knot, index) =>
      index === plan.selected ? { ...knot, ...knotUpdate } : knot) : plan.knots;
    const updated = { ...plan, knots, settings: readSplineSettings() };
    if (splineDraft) {
      splineDraft = updated;
      showSplineControls();
    } else {
      if (!save) shapeControlEdit ??= {};
      setSpline(updated, selectedSpline(), save);
    }
  }

  for (const input of [...Object.values(splineFields), splineTargetHeight, splineEdgeWidth, splineKnotHeight, splineKnotWidth]) {
    input.addEventListener('change', () => { shapeControlEdit = null; });
  }
  for (const input of Object.values(splineFields)) {
    input.addEventListener('input', () => updateSplineFromControls(false));
    input.addEventListener('change', () => { if (selectedSpline()) persistBrush('spline'); });
  }
  splineTargetHeight.addEventListener('input', () => {
    if (splineTargetHeight.validity.valid) updateSplineFromControls(false);
  });
  splineTargetHeight.addEventListener('change', () => {
    if (splineTargetHeight.reportValidity() && selectedSpline()) persistBrush('spline');
  });
  splineEdgeWidth.addEventListener('input', () => {
    if (splineEdgeWidth.validity.valid) updateSplineFromControls(false);
  });
  splineEdgeWidth.addEventListener('change', () => {
    if (splineEdgeWidth.reportValidity() && selectedSpline()) persistBrush('spline');
  });
  splineKnotHeight.addEventListener('input', () => {
    if (splineKnotHeight.validity.valid) updateSplineFromControls(false, { height: splineKnotHeight.valueAsNumber });
  });
  splineKnotHeight.addEventListener('change', () => {
    if (splineKnotHeight.reportValidity() && selectedSpline()) persistBrush('spline');
  });
  splineKnotWidth.addEventListener('input', () => updateSplineFromControls(false, { widthScale: rangeValue(splineKnotWidth) / 100 }));
  splineKnotWidth.addEventListener('change', () => { if (selectedSpline()) persistBrush('spline'); });
  for (const input of [splineInterpolation, splineMaterial, splineHeightMode, splineScaleEdge, splineNoiseEnabled,
    splineTransitionEnabled, splineTransitionMaterial]) {
    input.addEventListener('change', () => updateSplineFromControls(true));
  }
  $('new-spline').addEventListener('click', () => {
    if (mapEditing() || projecting || resizing || exporting) return;
    activeShapes.spline = null;
    shapeControlEdit = null;
    splineDraft = null;
    view.setTerrainShapeHover();
    updateTerrainShapeOverlays();
    showSplineControls();
    status(t('Klicke auf das Gelände, um einen neuen Spline anzusetzen.'));
  });
  function undoSpline() {
    if (gesture) return;
    if (splineDraft) {
      splineDraft = null;
      updateTerrainShapeOverlays();
      showSplineControls();
    } else undoTerrain();
  }
  $('undo-spline').addEventListener('click', undoSpline);

  function stampFeatures(stroke, point, first = false) {
    const points = stroke.scatter(point, stroke.radius, map.maxFeatures - features.length, first);
    let added = 0;
    for (const { x, z } of points) {
      const rotation = stroke.random ? Math.floor(Math.random() * 360) : stroke.rotation;
      const copies = liveMirrors('feature')
        ? livePlacementCopies('feature', { x, z }, position => stroke.occupied.has(positionKey(position)), rotation)
        : [{ x, z, rotation }];
      if (!copies || features.length + copies.length > map.maxFeatures) continue;
      if (!stroke.remainingTypes.length) {
        stroke.remainingTypes.push(...stroke.types);
        for (let i = stroke.remainingTypes.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [stroke.remainingTypes[i], stroke.remainingTypes[j]] = [stroke.remainingTypes[j], stroke.remainingTypes[i]];
        }
      }
      const type = stroke.remainingTypes.pop();
      const group = copies.length > 1 ? { ...liveMirror } : null;
      for (const { index, ...copy } of copies) {
        const id = nextId++;
        features.push({ ...copy, id, type, link: placementLink(group, index) });
        stroke.added.add(id);
        stroke.occupied?.add(positionKey(copy));
        added++;
      }
    }
    if (added) renderFeatureStroke(stroke);
  }

  function renderFeatureStroke(stroke) {
    if (stroke.frame) return;
    stroke.frame = requestAnimationFrame(() => {
      stroke.frame = 0;
      updateFeatureMarkers();
    });
  }

  function eraseFeatures(stroke, end) {
    const start = stroke.last ?? end;
    const starts = liveMirrors('feature') ? symmetryCopies(start, map, liveMirror) : [start];
    const ends = liveMirrors('feature') ? symmetryCopies(end, map, liveMirror) : [end];
    const segments = starts.map(({ x, z }, i) => {
      const dx = ends[i].x - x, dz = ends[i].z - z;
      return { x, z, dx, dz, lengthSquared: dx * dx + dz * dz };
    });
    const radiusSquared = stroke.radius ** 2;
    const hits = new Set(), groups = new Set();
    for (const point of features) {
      if (stroke.type && point.type !== stroke.type) continue;
      const hit = segments.some(({ x, z, dx, dz, lengthSquared }) => {
        const px = point.x - x, pz = point.z - z;
        const fraction = lengthSquared ? Math.max(0, Math.min(1, (px * dx + pz * dz) / lengthSquared)) : 0;
        return (px - dx * fraction) ** 2 + (pz - dz * fraction) ** 2 <= radiusSquared;
      });
      if (!hit) continue;
      hits.add(point.id);
      if (liveMirrors('feature') && point.link) groups.add(point.link.group);
    }
    if (!hits.size) return;
    features = features.filter(point => {
      if (!hits.has(point.id) && !groups.has(point.link?.group)) return true;
      stroke.removed.add(point.id);
      return false;
    });
    if (selected?.kind === 'feature' && stroke.removed.has(selected.id)) selected = null;
    renderFeatureStroke(stroke);
  }

  function startFeatureStroke(pointer, ground) {
    const point = snapped('feature', ground.x, ground.z);
    const erasing = featureMode === 'erase';
    const stroke = { pointer, featureBrush: featureMode, radius: rangeValue(erasing ? featureEraserRadius : featureBrushRadius),
      last: point, frame: 0 };
    gesture = stroke;
    if (erasing) {
      stroke.type = featureEraserScope.value === 'all' ? null : featureType.value;
      stroke.initial = features;
      stroke.removed = new Set();
      eraseFeatures(stroke, point);
    } else {
      stroke.types = featureBrushTypes.size ? [...featureBrushTypes] : [featureType.value];
      stroke.remainingTypes = [];
      stroke.random = featureBrushRandom.checked;
      stroke.rotation = featureHeading();
      stroke.scatter = createFeatureScatter(map, features, rangeValue(featureBrushDensity));
      if (liveMirrors('feature')) stroke.occupied = new Set(features.map(positionKey));
      stroke.added = new Set();
      stampFeatures(stroke, point, true);
    }
    showBrush(point, featureBrushes[stroke.featureBrush], stroke.radius);
  }

  function moveFeatureStroke(ground) {
    const stroke = gesture;
    const point = ground && snapped('feature', ground.x, ground.z);
    showBrush(point, featureBrushes[stroke.featureBrush], stroke.radius);
    if (!point) {
      stroke.last = null;
      return;
    }
    if (stroke.featureBrush === 'erase') {
      eraseFeatures(stroke, point);
      stroke.last = point;
      return;
    }
    if (stroke.last && features.length < map.maxFeatures) {
      const { x, z } = stroke.last;
      const dx = point.x - x, dz = point.z - z;
      const steps = Math.ceil(Math.hypot(dx, dz) / (stroke.radius * .35));
      for (let i = 1; i < steps && features.length < map.maxFeatures; i++) {
        stampFeatures(stroke, { x: x + dx * i / steps, z: z + dz * i / steps });
      }
    }
    stampFeatures(stroke, point);
    stroke.last = point;
  }

  function finishFeatureStroke() {
    const { frame, added, removed, initial } = gesture;
    cancelAnimationFrame(frame);
    gesture = null;
    if (removed) {
      if (!removed.size) {
        status(t('Im Radierbereich wurden keine passenden Objekte gefunden.'));
        return;
      }
      rememberTerrain({ initial, removed }, null, 'erase-feature');
      saveFeatures(t`${removed.size} ${removed.size === 1 ? t('Objekt') : t('Objekte')} entfernt`, true);
      renderMarkers();
      return;
    }
    const full = features.length >= map.maxFeatures;
    if (!added.size) {
      status(full ? t`Pro Karte können bis zu ${map.maxFeatures} Objekte gesetzt werden.` :
        t('In diesem Pinselbereich ist kein Platz für weitere Objekte.'), full);
      return;
    }
    rememberTerrain(added, null, 'feature');
    saveFeatures(t`${added.size} ${added.size === 1 ? t('Objekt') : t('Objekte')} verteilt${full ? t(' · Kartenlimit erreicht') : ''}`, true);
    renderMarkers();
  }

  function updateUndoButtons() {
    $('undo-terrain').disabled = projecting || !(terrainUndo.length || textureBakeQueue.length);
    $('undo-model').disabled = projecting || terrainUndo.length === 0;
    $('undo-ramp').disabled = projecting || terrainUndo.length === 0;
    showTerrainShapeList('projection');
    updateTerrainShapeOverlays();
    showRampControls();
    showSplineControls();
    $('undo-feature-brush').disabled = projecting || terrainUndo.at(-1)?.brush !== 'feature';
    $('undo-feature-eraser').disabled = projecting || terrainUndo.at(-1)?.brush !== 'erase-feature';
    $('paint-mex-textures').disabled = projecting || mexTexture.enabled || spots.length === 0;
    $('undo-mex-textures').disabled = projecting || terrainUndo.at(-1)?.brush !== 'mex-texture';
  }

  function rememberTerrain(before, bounds, brush, details) {
    terrainUndo.push({ before, bounds, brush, ...details });
    if (terrainUndo.length > 20) terrainUndo.shift();
    updateUndoButtons();
  }

  function discardMirrorUndo(field) {
    const index = terrainUndo.findLastIndex(entry => entry.brush === 'mirror' && entry.before[field]);
    if (index < 0) return;
    terrainUndo.splice(0, index + 1);
    updateUndoButtons();
  }

  function applyModelProjection({ heights: next, bounds }, projection) {
    const { entry, state: base, guarded } = projectionBase();
    if (!entry && !bounds) return null;
    const before = { heights: new Map(), colors: new Map(), detail: new Map(), slope: new Map(),
      ground: new Map(), groundOwners: new Map(), createdSlopeMask: false };
    const state = { ...base, heights: next, colors: base.colors.slice(), detail: base.detail?.slice(),
      mask: base.mask?.slice(), ground: shapeGround(true) };
    if (bounds) {
      const stride = map.cellsX + 1;
      for (let z = bounds.z0; z <= bounds.z1; z++) {
        for (let x = bounds.x0; x <= bounds.x1; x++) {
          const index = z * stride + x;
          if (base.heights[index] !== next[index]) before.heights.set(index, base.heights[index]);
        }
      }
      protectShapeChanges(state, before, guarded);
      if (projection.material && before.heights.size) {
        state.detail = detailPaintRaster(state.detail);
        paintProjectionTexture(state.colors, map, base.heights, next, bounds, scaledMaterial('brush', projection.material),
          before.colors, { weights: state.detail, before: before.detail });
      }
      if (projection.slopeMask && before.heights.size) {
        before.createdSlopeMask = !state.mask;
        state.mask ??= new Uint8Array(map.cellsX * map.cellsZ).fill(255);
        paintProjectionSlopeMask(state.mask, map, base.heights, next, bounds, before.slope);
      }
      protectShapeChanges(state, before, guarded);
    }
    if (!entry && !before.heights.size) return null;
    let raised = 0, lowered = 0;
    for (const [index, height] of before.heights) {
      if (next[index] > height) raised++;
      else lowered++;
    }
    const changed = combineBounds(entry?.bounds, bounds);
    storeTerrainShape('projection', { projection, before, bounds: before.heights.size ? bounds : null }, entry, state);
    projectionEdit = null;
    showTextureMasks();
    refreshTerrain(changed, true);
    persistBrush('projection', hasShapePaint(entry?.before) || hasShapePaint(before));
    return { raised, lowered, updated: Boolean(entry) };
  }

  function deleteTerrainShape(brush) {
    const mode = brush === 'projection' ? 'model' : brush;
    if (tool !== mode || mapEditing() || projecting || resizing || exporting ||
        (brush === 'projection' && (modelTool.isLoading || view.projectionDragging))) return;
    const entry = selectedTerrainShape(brush);
    if (!entry) return;

    const state = shapeState(true);
    detachShape(state, entry, [...heightPatchFields, ...paintPatchFields]);
    shapeControlEdit = null;
    if (brush === 'spline') splineDraft = null;
    storeTerrainShape(brush, null, entry, state);
    if (brush === 'projection') modelTool.discard();
    view.setTerrainShapeHover();
    showTextureMasks();
    refreshTerrain(entry.bounds, true);
    persistBrush(brush, hasShapePaint(entry.before));
    canvas.focus({ preventScroll: true });
    status(t`${terrainShapeNames[brush]} gelöscht.`);
  }

  function restoreErasedFeatures({ initial, removed }) {
    const current = new Map(features.map(point => [point.id, point]));
    const occupied = new Set(features.map(point => `${point.x},${point.z}`));
    const next = [];
    let restored = 0;
    for (const point of initial) {
      if (current.has(point.id)) {
        next.push(current.get(point.id));
        current.delete(point.id);
      } else if (removed.has(point.id)) {
        const key = `${point.x},${point.z}`;
        if (occupied.has(key) || features.length + restored >= map.maxFeatures) continue;
        occupied.add(key);
        next.push(point);
        restored++;
      }
    }
    features = [...next, ...current.values()];
    return restored;
  }

  function undoTerrain() {
    if (gesture || projecting || resizing || exporting || view.mapImageDragging) return;
    if (textureBakeQueue.length) {
      undoPendingTextureStroke();
      return;
    }
    if (!terrainUndo.length) return;
    shapeControlEdit = null;
    const { before, bounds, brush, layer, shapeId, previousShape, position } = terrainUndo.pop();
    if (shapeId) {
      const state = shapeState();
      restoreShapePatch(state, before);
      slopeMask = state.mask;
      const at = terrainShapes.findIndex(shape => shape.id === shapeId);
      const wasSelected = activeShapes[brush] === shapeId;
      if (previousShape) {
        if (at >= 0) terrainShapes[at] = previousShape;
        else terrainShapes.splice(position, 0, previousShape);
        activeShapes[brush] = shapeId;
      } else {
        if (at >= 0) terrainShapes.splice(at, 1);
        if (activeShapes[brush] === shapeId) activeShapes[brush] = null;
      }
      showTextureMasks();
      refreshTerrain(bounds, true);
      updateUndoButtons();
      persistBrush(brush, hasShapePaint(before));
      if (brush === 'projection' && (previousShape || wasSelected)) modelTool.loadProjection(previousShape?.projection);
      else modelTool.refreshPreview();
      status(brush === 'ramp' ? t('Rampenänderung rückgängig gemacht.') :
        brush === 'spline' ? t('Spline-Änderung rückgängig gemacht.') : t('Projektionsänderung rückgängig gemacht.'));
      return;
    }
    if (brush === 'update-texture') {
      for (const [key, tile] of before.groundTiles) if (tile !== groundTiles.get(key)) groundDirty.add(key);
      ({ colors, groundTiles, editedTexture } = before);
      installTexture(before.id, before.pigment, true);
      updateUndoButtons();
      persistMapSettings();
      status(t`Texturaktualisierung rückgängig gemacht · ${before.pigment.label}`);
      return;
    }
    if (brush === 'feature' || brush === 'place-feature' || brush === 'erase-feature') {
      let message;
      if (brush !== 'erase-feature') {
        features = features.filter(point => !before.has(point.id));
        if (selected?.kind === 'feature' && before.has(selected.id)) selected = null;
        message = brush === 'feature' ? t('Objektpinselstrich rückgängig gemacht.') : t('Symmetrische Platzierung rückgängig gemacht.');
      } else {
        const restored = restoreErasedFeatures(before);
        message = restored === before.removed.size ? t('Radierstrich rückgängig gemacht.') :
          t`${restored} von ${before.removed.size} Objekten wiederhergestellt · Position belegt oder Kartenlimit erreicht`;
      }
      updateUndoButtons();
      saveFeatures(message, true);
      renderMarkers();
      return;
    }
    if (brush === 'place-start') {
      const starts = map.starts.filter(point => !before.has(point));
      if (starts.length < minimumStarts) {
        status(t`Die Karte braucht mindestens ${minimumStarts} Startpositionen.`, true);
        return;
      }
      if (selected?.kind === 'start') selected = null;
      saveStarts(starts, t('Symmetrische Startpositionen rückgängig gemacht'));
      renderMarkers();
      return;
    }
    if (brush === 'place-metal') {
      const removed = spots.filter(spot => before.has(spot.id));
      spots = spots.filter(spot => !before.has(spot.id));
      if (selected?.kind === 'metal' && before.has(selected.id)) selected = null;
      if (mexTexture.enabled) for (const spot of removed) refreshMexTexture([spot]);
      persist();
      renderMarkers();
      status(t('Symmetrische Metallspots rückgängig gemacht.'));
      return;
    }
    if (brush === 'height-range') {
      terrainShapes = before.terrainShapes;
      heights = before.heights;
      applyHeightRange(before.minHeight, before.maxHeight);
      return;
    }
    if (brush === 'map-image') {
      mapImage = before.mapImage;
      detailPaint = before.detailPaint;
      refreshMap(before.painted, true).then(saved => {
        if (saved) status(t('Kartenbild rückgängig gemacht.'));
      });
      return;
    }
    if (brush === 'mirror') {
      heights = before.heights;
      slopeMask = before.slopeMask;
      beachMask = before.beachMask;
      mapImage = before.mapImage;
      detailPaint = before.detailPaint;
      groundTiles = before.groundTiles;
      groundOwners = before.groundOwners;
      textureTiles = before.textureTiles;
      placementOps = before.placementOps;
      if (before.spots) spots = before.spots;
      if (before.features) features = before.features;
      if (before.starts) map = { ...map, starts: before.starts };
      selected = null;
      refreshMap(before.painted, true).then(saved => {
        if (saved) status(t('Spiegelung rückgängig gemacht.'));
      });
      return;
    }
    if (brush === 'replace-texture-mask') {
      setTextureMask(layer, before);
      refreshTerrain(bounds, false);
      showTextureMasks();
      updateUndoButtons();
      persistBrush(brush);
      modelTool.refreshPreview();
      status(t`${maskNames[layer]} wiederhergestellt.`);
      return;
    }
    const isTexture = isTextureEdit(brush);
    const isMask = isMaskBrush(brush);
    const isProjection = brush === 'projection';
    const isCombined = isProjection || brush === 'terrain-texture';
    const textureChanged = isTexture || (isCombined && hasShapePaint(before));
    if (textureChanged) {
      for (const [index, value] of before.colors) restoreTexel(colors, index, value);
      for (const [index, packed] of before.detail) restoreDetailTexel(detailPaint, index, packed);
      if (before.ground) {
        restoreGroundTiles(groundTiles, before.ground);
        if (before.groundOwners) restoreGroundTiles(groundOwners, before.groundOwners);
        for (const key of before.ground.keys()) groundDirty.add(key);
      }
    }
    if (!isTexture) {
      const target = isMask ? textureMask(maskBrushLayers[brush]) : heights;
      for (const [index, value] of isCombined ? before.heights : before) target[index] = value;
    }
    if (isProjection) {
      slopeMask = restoreSlopeMaskPatch(slopeMask, before);
      if (before.createdSlopeMask || before.slope.size) showTextureMasks();
    }
    refreshTerrain(bounds, !isTexture && !isMask);
    updateUndoButtons();
    persistBrush(brush, textureChanged);
    modelTool.refreshPreview();
    if (brush === 'mex-texture') status(t('Bemalung der Mex-Positionen rückgängig gemacht.'));
    else if (brush === 'terrain-texture') status(t('Geländeänderung und Textur rückgängig gemacht.'));
    else status(brush === 'projection' ? t('Geländeprojektion rückgängig gemacht.') : t('Letzten Pinselstrich rückgängig gemacht.'));
  }

  function showDimensions() {
    elements['spot-x'].max = map.worldX - 1;
    elements['spot-z'].max = map.worldZ - 1;
    $('map-size').textContent = `${map.width} × ${map.depth}`;
  }

  function previewResize() {
    const anchor = resizeForm.elements.anchor.value;
    const valid = widthInput.validity.valid && depthInput.validity.valid;
    const width = valid ? widthInput.valueAsNumber : map.width;
    const depth = valid ? depthInput.valueAsNumber : map.depth;
    const changed = valid && (width !== map.width || depth !== map.depth);
    $('apply-resize').disabled = !changed;
    const layout = resizeLayout(map, spots, width, depth, anchor);
    const [dx, dz] = [layout.sx * map.heightStep, layout.sz * map.heightStep];
    layout.features = features.map(point => ({ ...point, x: point.x + dx, z: point.z + dz }))
      .filter(({ x, z }) => x >= 0 && z >= 0 && x < layout.map.worldX && z < layout.map.worldZ);
    const [ax, az] = ANCHORS[anchor];
    $('anchor-hint').textContent = anchor === 'center' ? t('Die Ränder verschieben sich gleichmäßig um die Mitte.') :
      t('Die gewählte Ecke bleibt fest. Die gegenüberliegenden Ränder verschieben sich.');

    const oldX = (width - map.width) * ax, oldZ = (depth - map.depth) * az;
    const fullWidth = Math.max(width, map.width), fullDepth = Math.max(depth, map.depth);
    const sketch = $('resize-sketch');
    const scale = Math.min((sketch.clientWidth - 20) / fullWidth, (sketch.clientHeight - 20) / fullDepth);
    const left = (sketch.clientWidth - fullWidth * scale) / 2 - Math.min(0, oldX) * scale;
    const top = (sketch.clientHeight - fullDepth * scale) / 2 - Math.min(0, oldZ) * scale;
    for (const [id, x, z, w, d] of [['resize-before', oldX, oldZ, map.width, map.depth], ['resize-after', 0, 0, width, depth]]) {
      Object.assign($(id).style, { left: `${left + x * scale}px`, top: `${top + z * scale}px`,
        width: `${w * scale}px`, height: `${d * scale}px` });
    }
    const removed = spots.length - layout.spots.length;
    const removedFeatures = features.length - layout.features.length;
    const effects = [];
    if (valid && (width < map.width || depth < map.depth)) effects.push(t('Gelände außerhalb der neuen Grenze wird abgeschnitten.'));
    if (removed) effects.push(removed === 1 ? t('1 Metallspot entfällt.') : t`${removed} Metallspots entfallen.`);
    if (removedFeatures) effects.push(removedFeatures === 1 ? t('1 Objekt entfällt.') : t`${removedFeatures} Objekte entfallen.`);
    if (layout.croppedStarts) effects.push(layout.croppedStarts === 1 ? t('1 Startposition wird nach innen versetzt.') : t`${layout.croppedStarts} Startpositionen werden nach innen versetzt.`);
    if (valid && (width > map.width || depth > map.depth)) effects.push(t('Neues Gelände übernimmt Höhe und Textur vom angrenzenden Rand.'));
    $('resize-effect').textContent = valid ? effects.join(' ') : t`Gerade Größen von 2 bis ${map.maxSize} sind möglich.`;
    $('resize-effect').classList.toggle('warning', removed > 0 || removedFeatures > 0 || layout.croppedStarts > 0 ||
      width < map.width || depth < map.depth);
    return changed ? layout : null;
  }

  function refreshMap(paintedColors, preserveView = false) {
    projectionEdit = null;
    cancelAnimationFrame(terrainFrame);
    terrainFrame = 0;
    pendingRegions.length = 0;
    textureStrokeRegions.length = 0;
    textureStrokePixels = null;
    mixedTexturePreview = false;
    pendingHeightRefresh = false;
    sculptPreviewPixels = null;
    settlingSculpt = false;
    groundHover.clear();
    groundHoverBounds = null;
    groundOpacity = baseGrainMask = automaticMask = automaticPaint = null;
    groundDirty.clear();
    cancelPreview();
    unpaintedColors = mapImage?.colors ?? projectColors(baseColors, map, baseMap.cellsX);
    colors = paintedColors ?? unpaintedColors.slice();
    editedTexture = paintedColors !== null && colors.some((value, i) => value !== unpaintedColors[i]);
    surfaceColors = new Uint8ClampedArray(colors.length);
    renderSurface(surfaceColors, heights);
    view.setMap(map, heights, surfaceColors, preserveView);
    refreshGroundPaint();
    refreshDetailPreview();
    showTextureMasks();
    modelTool.refreshPreview();
    editedHeightmap = hasHeightChanges();
    updateUndoButtons();
    showDimensions();
    showLevelBrush();
    showMapImage();
    renderMarkers();
    return saveProject();
  }

  async function finishResize(painted, message) {
    resizing = true;
    $('resize-map').disabled = true;
    resizeForm.inert = true;
    const saved = await refreshMap(painted);
    resizeDialog.close();
    resizeForm.inert = false;
    $('resize-map').disabled = false;
    resizing = false;
    if (saved) status(`${message} · ${map.width} × ${map.depth}`);
  }

  $('resize-map').addEventListener('click', () => {
    if (mapEditing() || projecting || exporting || view.mapImageDragging) return;
    widthInput.value = map.width;
    depthInput.value = map.depth;
    $('resize-current').textContent = t`Aktuell ${map.width} × ${map.depth} · Gerade Maße von 2 bis ${map.maxSize}`;
    $('undo-resize').hidden = !resizeUndo;
    resizeDialog.showModal();
    previewResize();
  });
  $('close-resize').addEventListener('click', () => resizeDialog.close());
  resizeForm.addEventListener('input', previewResize);
  new ResizeObserver(() => { if (resizeDialog.open) previewResize(); }).observe($('resize-sketch'));
  resizeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (resizing) return;
    const layout = previewResize();
    if (!layout) return;
    const shiftX = layout.sx * map.heightStep, shiftZ = layout.sz * map.heightStep;
    resizeUndo = { map, spots, features, heights, selected, slopeMask, beachMask, mapImage, detailPaint, groundTiles, groundOwners, textureTiles, placementOps,
      painted: editedTexture ? colors : null, shiftX, shiftZ,
      terrain: terrainUndo.splice(0), terrainShapes, activeShapes: { ...activeShapes } };
    const painted = editedTexture ? resizeColors(colors, map, layout.map, layout.sx, layout.sz) : null;
    heights = resizeHeights(heights, map, layout.map, layout.sx, layout.sz);
    if (slopeMask) slopeMask = resizeMask(slopeMask, map, layout.map, layout.sx, layout.sz);
    if (beachMask) beachMask = resizeMask(beachMask, map, layout.map, layout.sx, layout.sz);
    if (detailPaint) detailPaint = mapDetailRaster(detailPaint, colors.length,
      plane => resizeColors(plane, map, layout.map, layout.sx, layout.sz, true));
    if (mapImage) {
      const source = mapImage.rawColors ?? mapImage.colors;
      const raster = mapImage.fit === 'contain' ? resizeMapImage(source, map, layout.map, layout.sx, layout.sz) :
        resizeColors(source, map, layout.map, layout.sx, layout.sz, true);
      const underlay = mapImage.underlay ? resizeColors(mapImage.underlay, map, layout.map, layout.sx, layout.sz) : null;
      advanceMapImage(layout.map, raster,
        { kind: 'resize', size: [layout.map.worldX, layout.map.worldZ], shift: [shiftX, shiftZ] }, underlay);
    }
    if (textureTiles) textureTiles = resizeTiles(textureTiles, map, layout.map, layout.sx, layout.sz);
    if (importId && placementOps) {
      const { worldX, worldZ } = layout.map;
      const left = Math.max(0, -shiftX), top = Math.max(0, -shiftZ);
      const right = Math.min(map.worldX, worldX - shiftX), bottom = Math.min(map.worldZ, worldZ - shiftZ);
      const bounds = left < right && top < bottom ? [left, top, right, bottom] : [0, 0, 0, 0];
      placementOps = [...placementOps, { kind: 'resize', shift: [shiftX, shiftZ], bounds, size: [worldX, worldZ] }];
    }
    for (const [index, point] of layout.map.starts.entries()) {
      const link = startLinks.get(map.starts[index]);
      if (link) startLinks.set(point, link);
    }
    groundTiles = resizeGroundTiles(groundTiles, layout.map, shiftX, shiftZ);
    groundOwners = resizeGroundTiles(groundOwners, layout.map, shiftX, shiftZ);
    terrainShapes = terrainShapes.map(shape => resizeTerrainShape(shape, map, layout.map, layout.sx, layout.sz)).filter(Boolean);
    for (const brush of ['ramp', 'spline', 'projection']) if (!selectedTerrainShape(brush)) activeShapes[brush] = null;
    splineDraft = null;
    map = layout.map;
    spots = layout.spots;
    features = layout.features;
    modelTool.shift(shiftX, shiftZ);
    if (!markerPosition(selected)) selected = null;
    fullDraft = true;
    finishResize(painted, t('Kartengröße geändert'));
  });
  $('undo-resize').addEventListener('click', () => {
    if (!resizeUndo || resizing) return;
    ({ map, spots, features, heights, selected, slopeMask, beachMask, mapImage, detailPaint, groundTiles, groundOwners, textureTiles, placementOps } = resizeUndo);
    if (selected?.kind !== panelKind) selected = null;
    modelTool.shift(-resizeUndo.shiftX, -resizeUndo.shiftZ);
    const painted = resizeUndo.painted;
    terrainUndo.splice(0, terrainUndo.length, ...resizeUndo.terrain);
    terrainShapes = resizeUndo.terrainShapes;
    Object.assign(activeShapes, resizeUndo.activeShapes);
    resizeUndo = null;
    finishResize(painted, t('Vorherige Kartengröße wiederhergestellt'));
  });

  function mirrorOptions() {
    const ring = mirrorMode.value === 'ring' ? { count: ringCountInput.valueAsNumber, source: ringSource } : null;
    if (ring && !ringCountInput.validity.valid) return null;
    const centered = mirrorMode.value === 'axis' || mirrorMode.value === 'point' ?
      { kind: mirrorMode.value, angle: rangeValue(mirrorAngle), side: centeredSide } : null;
    const region = ring || centered ? { x: 0, z: 0 } : MIRROR_REGIONS[mirrorSource];
    const maxWidth = Math.min(region.x ? map.worldX / 2 : Infinity, region.z ? map.worldZ / 2 : Infinity);
    mirrorWidth.max = ring || centered ? Math.min(map.worldX, map.worldZ) / 2 : maxWidth;
    const width = rangeValue(mirrorWidth);
    const repeat = (points, kind) => {
      const snap = (x, z) => snapped(kind, x, z);
      if (centered) return centeredMirrorPoints(points, map, centered, snap);
      return ring ? ringPoints(points, map, ring, snap) : mirrorPoints(points, map, region);
    };
    const mirroredSpots = $('mirror-metal').checked ? repeat(spots, 'metal') : null;
    const mirroredFeatures = mirrorFeatures.checked ? repeat(features, 'feature') : null;
    const startPoints = map.starts.filter(([x, z]) => !ring || x !== map.worldX / 2 || z !== map.worldZ / 2)
      .map(([x, z]) => ({ x, z }));
    const reflectedStarts = mirrorStarts.checked ?
      repeat(startPoints, 'start').map(({ x, z }) => [x, z]) : null;
    const invalidStarts = reflectedStarts !== null &&
      (reflectedStarts.length < (ring?.count ?? minimumStarts) || reflectedStarts.length > map.maxStarts);
    return { ring, centered, region, width, mirroredSpots, mirroredFeatures, mirroredStarts: invalidStarts ? null : reflectedStarts, invalidStarts };
  }

  function previewMirror() {
    const options = mirrorOptions();
    const effect = $('mirror-effect');
    $('start-live-mirror').disabled = !options || !liveInputs.some(([, input]) => !input.disabled && input.checked);
    if (!options) {
      effect.textContent = t`Wähle 5 bis ${MAX_RING_PLAYERS} Sektoren.`;
      effect.classList.add('warning');
      $('apply-mirror').disabled = true;
      return;
    }
    const { ring, centered, region, width, mirroredSpots, mirroredFeatures, mirroredStarts, invalidStarts } = options;
    $('mirror-width-value').value = t`${width} Einheiten`;
    for (const button of mirrorRegions.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.source === String(ring ? ringSource : centered ? centeredSide : mirrorSource)));
    }
    drawMirrorBands(ring, centered, width);
    for (const [axis, extent, side] of [['x', map.worldX, region.x], ['z', map.worldZ, region.z]]) {
      const band = $(`mirror-band-${axis}`);
      const portion = width / extent * 100;
      band.hidden = !width || !side;
      Object.assign(band.style, axis === 'x'
        ? { left: `${50 - portion}%`, top: 0, width: `${2 * portion}%`, height: '100%' }
        : { left: 0, top: `${50 - portion}%`, width: '100%', height: `${2 * portion}%` });
    }
    const counts = [];
    if (mirroredSpots) counts.push(t`${mirroredSpots.length} Metallspots`);
    if (mirroredStarts) counts.push(t`${mirroredStarts.length} Startpositionen`);
    const tooManyFeatures = (mirroredFeatures?.length ?? 0) > map.maxFeatures;
    if (mirroredFeatures?.length) counts.push(tooManyFeatures ?
      t`Die Spiegelung ergibt mehr als ${map.maxFeatures} Objekte.` : t`${mirroredFeatures.length} Objekte`);
    if (invalidStarts) counts.push(ring ?
      t`Die vorhandenen Startpositionen bleiben erhalten. Zum Mitspiegeln braucht der Quellsektor einen Startpunkt abseits der Mitte, der sich rundum kopieren lässt. Insgesamt sind bis zu ${map.maxStarts} Startpunkte möglich.` :
      t`Startpositionen bleiben erhalten. Die Quelle muss ${minimumStarts} bis ${map.maxStarts} gültige Startpositionen für die ganze Karte ergeben.`);
    if (ring && mirroredStarts?.length > ring.count) counts.push(t`Für ${ring.count} Spieler reicht ein Startpunkt im Quellsektor.`);
    if ((ring || centered) && importId && !mapImage) counts.push(t('Die Kartentextur wird aus dem Editorraster neu aufgebaut.'));
    if ((ring || centered) && !canEditHeights) counts.push(t('Diese Karte lädt ihre Geländehöhen per Lua.'));
    effect.textContent = counts.join(' · ');
    effect.classList.toggle('warning', invalidStarts || tooManyFeatures);
    $('apply-mirror').disabled = tooManyFeatures;
  }

  function populateMirrorSources() {
    const isRing = mirrorMode.value === 'ring';
    const isCentered = mirrorMode.value === 'axis' || mirrorMode.value === 'point';
    $('mirror-angle-settings').hidden = !isCentered;
    $('mirror-ring-settings').hidden = !isRing;
    ringCountInput.disabled = !isRing;
    if (isRing) {
      if (!ringCountInput.validity.valid) {
        previewMirror();
        return;
      }
      const count = ringCountInput.valueAsNumber;
      ringSource = Math.min(ringSource, count - 1);
      const directions = ringDirections(count);
      const { worldX, worldZ } = map;
      const reach = Math.hypot(worldX, worldZ);
      const percent = ([x, z], distance) => `${50 + x * distance / worldX * 100}% ${50 + z * distance / worldZ * 100}%`;
      mirrorRegions.replaceChildren(...directions.map(({ edge, center }, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mirror-sector';
        button.dataset.source = i;
        const label = document.createElement('span');
        label.textContent = i + 1;
        button.setAttribute('aria-label', t`Sektor ${i + 1} als Quelle`);
        button.style.clipPath = `polygon(50% 50%, ${percent(edge, reach)}, ${percent(directions[(i + 1) % count].edge, reach)})`;
        const distance = .38 * Math.min(worldX / Math.abs(center[0]), worldZ / Math.abs(center[1]));
        [label.style.left, label.style.top] = percent(center, distance).split(' ');
        button.append(label);
        return button;
      }));
      previewMirror();
      return;
    }
    if (isCentered) {
      const angle = rangeValue(mirrorAngle);
      $('mirror-angle-label').textContent = mirrorMode.value === 'point' ? t('Winkel der Quellteilung') : t('Achsenwinkel');
      $('mirror-angle-value').value = `${angle}°`;
      const [nx, nz] = mirrorNormal(angle);
      const { worldX, worldZ } = map;
      const reach = Math.hypot(worldX, worldZ);
      const percent = (x, z) => `${50 + x / worldX * 100}% ${50 + z / worldZ * 100}%`;
      mirrorRegions.replaceChildren(...[1, -1].map((side, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mirror-sector';
        button.dataset.source = side;
        const label = document.createElement('span');
        label.textContent = t`Seite ${index + 1}`;
        button.setAttribute('aria-label', t`Seite ${index + 1} als Quelle`);
        const x = nz * reach, z = -nx * reach;
        const dx = nx * reach * side, dz = nz * reach * side;
        button.style.clipPath = `polygon(${[percent(x, z), percent(-x, -z), percent(-x + dx, -z + dz), percent(x + dx, z + dz)].join(', ')})`;
        const distance = .24 * Math.min(worldX / Math.abs(nx), worldZ / Math.abs(nz));
        [label.style.left, label.style.top] = percent(nx * distance * side, nz * distance * side).split(' ');
        button.append(label);
        return button;
      }));
      previewMirror();
      return;
    }
    const choices = {
      'half-x': ['west', 'east'], 'half-z': ['north', 'south'], quarter: ['nw', 'ne', 'sw', 'se'],
    }[mirrorMode.value];
    if (!choices.includes(mirrorSource)) mirrorSource = choices[0];
    mirrorRegions.replaceChildren(...choices.map(key => {
      const { label, x, z } = MIRROR_REGIONS[key];
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.source = key;
      button.textContent = label;
      Object.assign(button.style, {
        left: x === 1 ? '50%' : '0', top: z === 1 ? '50%' : '0',
        width: x ? '50%' : '100%', height: z ? '50%' : '100%',
      });
      return button;
    }));
    previewMirror();
  }

  function drawMirrorBands(ring, centered, width) {
    const canvas = $('mirror-ring-bands');
    canvas.hidden = !ring && !centered;
    if (canvas.hidden) return;
    const preview = $('mirror-map-preview');
    canvas.width = preview.width;
    canvas.height = preview.height;
    const ctx = canvas.getContext('2d');
    const scale = canvas.width / map.worldX;
    const reach = Math.hypot(map.worldX, map.worldZ) * scale;
    ctx.translate(canvas.width / 2, canvas.height / 2);
    const [nx, nz] = centered ? mirrorNormal(centered.angle) : [0, 0];
    const lines = ring ? ringDirections(ring.count) : [{ edge: [nz, -nx] }];
    for (const { edge: [x, z] } of lines) {
      ctx.beginPath();
      ctx.moveTo(centered ? -x * reach : 0, centered ? -z * reach : 0);
      ctx.lineTo(x * reach, z * reach);
      if (width) {
        ctx.strokeStyle = '#87b9de32';
        ctx.lineWidth = width * scale * 2;
        ctx.stroke();
      }
      ctx.strokeStyle = '#c9dccba0';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (centered?.kind === 'point') {
      ctx.beginPath();
      ctx.arc(0, 0, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#ffe1a3';
      ctx.fill();
    }
  }

  function drawMirrorMap() {
    if (terrainFrame) {
      cancelAnimationFrame(terrainFrame);
      renderTerrain();
    }
    const preview = $('mirror-map-preview');
    const { cellsX, cellsZ, worldX, worldZ, minHeight, maxHeight } = map;
    const extent = Math.max(cellsX, cellsZ);
    preview.width = Math.round(256 * cellsX / extent);
    preview.height = Math.round(256 * cellsZ / extent);
    preview.parentElement.style.setProperty('--map-ratio', worldX / worldZ);
    const context = preview.getContext('2d');
    const image = context.createImageData(preview.width, preview.height);
    const stride = cellsX + 1, scale = (maxHeight - minHeight) / 65535;
    for (let z = 0; z < preview.height; z++) {
      const sz = Math.floor(z * cellsZ / preview.height);
      for (let x = 0; x < preview.width; x++) {
        const sx = Math.floor(x * cellsX / preview.width);
        const i = sz * stride + sx;
        const light = Math.max(.67, Math.min(1.3, 1 + (2 * heights[i] - heights[i + 1] - heights[i + stride]) * scale / 12));
        const wet = minHeight + heights[i] * scale < waterLevel;
        const source = (sz * cellsX + sx) * 4, target = (z * preview.width + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          image.data[target + channel] = wet
            ? surfaceColors[source + channel] * .38 + [46, 116, 159][channel] * .62
            : surfaceColors[source + channel] * light;
        }
        image.data[target + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
    for (const [kind, color] of [['metal', '#ffd190'], ['start', '#b9dbff'], ['feature', '#99c4a4']]) {
      context.fillStyle = color;
      for (const { x, z } of markers(kind)) {
        context.beginPath();
        context.arc(x / worldX * preview.width, z / worldZ * preview.height, kind === 'metal' ? 1.5 : 2.4, 0, Math.PI * 2);
        context.fill();
      }
    }
  }

  $('mirror-map').addEventListener('click', () => {
    if (mapEditing() || projecting || resizing || exporting || view.mapImageDragging) return;
    $('undo-mirror').hidden = terrainUndo.at(-1)?.brush !== 'mirror';
    $('stop-live-mirror').hidden = !liveMirror;
    $('start-live-mirror').textContent = liveMirror ? t('Live-Einstellungen übernehmen') : t('Live einschalten');
    for (const [kind, input] of liveInputs) input.checked = !input.disabled && liveOptions[kind];
    drawMirrorMap();
    populateMirrorSources();
    mirrorDialog.showModal();
  });
  $('close-mirror').addEventListener('click', () => mirrorDialog.close());
  function showLiveMirror() {
    $('mirror-map').dataset.live = Boolean(liveMirror);
    $('mirror-map').querySelector('span').textContent = liveMirror ? t('Spiegeln · Live') : t('Spiegeln');
  }

  function setLiveMirror(settings) {
    liveMirror = settings;
    fullDraft = true;
    cancelPreview();
    modelTool.refreshPreview();
    showLiveMirror();
    showSpotYield();
    mirrorDialog.close();
    saveProject().then(saved => {
      if (saved && liveMirror === settings) status(settings ? t('Live-Spiegeln eingeschaltet.') : t('Live-Spiegeln ausgeschaltet.'));
    });
  }

  $('start-live-mirror').addEventListener('click', () => {
    if (ringCountInput.disabled || ringCountInput.validity.valid) {
      for (const [kind, input] of liveInputs) liveOptions[kind] = !input.disabled && input.checked;
      setLiveMirror(mirrorMode.value === 'ring' ? { mode: 'ring', count: ringCountInput.valueAsNumber } :
        { mode: mirrorMode.value, ...(mirrorMode.value === 'axis' || mirrorMode.value === 'point' ?
          { angle: rangeValue(mirrorAngle) } : {}) });
    }
  });
  $('stop-live-mirror').addEventListener('click', () => setLiveMirror(null));
  $('undo-mirror').addEventListener('click', () => {
    mirrorDialog.close();
    if (terrainUndo.at(-1)?.brush === 'mirror') undoTerrain();
  });
  mirrorMode.addEventListener('change', populateMirrorSources);
  ringCountInput.addEventListener('input', populateMirrorSources);
  mirrorAngle.addEventListener('input', populateMirrorSources);
  mirrorRegions.addEventListener('click', event => {
    const button = event.target.closest('button[data-source]');
    if (!button) return;
    if (mirrorMode.value === 'ring') ringSource = Number(button.dataset.source);
    else if (mirrorMode.value === 'axis' || mirrorMode.value === 'point') centeredSide = Number(button.dataset.source);
    else mirrorSource = button.dataset.source;
    previewMirror();
  });
  mirrorForm.addEventListener('input', ({ target }) => {
    if (target !== mirrorMode && target !== ringCountInput && target !== mirrorAngle) previewMirror();
  });
  mirrorForm.addEventListener('submit', event => {
    event.preventDefault();
    const options = mirrorOptions();
    if (!options || projecting || resizing || exporting || mapEditing()) return;
    const { ring, centered, region, width, mirroredSpots, mirroredFeatures, mirroredStarts } = options;
    if ((mirroredFeatures?.length ?? 0) > map.maxFeatures) return;
    rememberTerrain({
      heights, slopeMask, beachMask, mapImage, detailPaint, groundTiles, groundOwners, textureTiles, placementOps, painted: editedTexture ? colors : null,
      spots: mirroredSpots ? spots : null, starts: mirroredStarts ? map.starts : null,
      features: mirroredFeatures ? features : null,
    }, null, 'mirror');
    const radius = width / map.heightStep;
    const repeat = (raster, x, z, channels, smoothing = radius) => {
      if (centered) return centeredMirrorRaster(raster, x, z, channels, centered, smoothing);
      return ring ? ringRaster(raster, x, z, channels, ring, smoothing) : mirrorRaster(raster, x, z, channels, region, smoothing);
    };
    const operation = centered ?? (ring ? { kind: 'ring', ...ring } : { kind: 'mirror', axes: [region.x, region.z] });
    if (canEditHeights) heights = repeat(heights, map.cellsX + 1, map.cellsZ + 1, 1);
    const painted = repeat(colors, map.cellsX, map.cellsZ, 4);
    groundTiles = mirrorGroundTiles(groundTiles, map, region, ring, centered);
    groundOwners = mirrorGroundTiles(groundOwners, map, region, ring, centered);
    const mappedDetail = mapImage ? detailPaint :
      baseDetailMask(detailPaint?.length > 2 * colors.length ? detailPaint.slice() : undefined);
    if (mappedDetail) detailPaint = mapDetailRaster(mappedDetail, colors.length,
      plane => repeat(plane, map.cellsX, map.cellsZ, 4), plane => centered
        ? centeredMirrorRaster(plane, map.cellsX, map.cellsZ, 4, centered, 0, true)
        : ring ? ringRaster(plane, map.cellsX, map.cellsZ, 4, ring, 0, true)
          : mirrorRaster(plane, map.cellsX, map.cellsZ, 4, region, 0));
    if (mapImage) {
      const underlay = mapImage.underlay ? repeat(mapImage.underlay, map.cellsX, map.cellsZ, 4) : null;
      advanceMapImage(map, repeat(mapImage.rawColors ?? mapImage.colors, map.cellsX, map.cellsZ, 4, 0), operation, underlay);
    }
    if (slopeMask) slopeMask = repeat(slopeMask, map.cellsX, map.cellsZ, 1);
    if (beachMask) beachMask = repeat(beachMask, map.cellsX, map.cellsZ, 1);
    if (importId && (ring || centered || textureTiles || !placementOps?.some(op => ['ring', 'axis', 'point'].includes(op.kind)))) {
      textureTiles = ring || centered ? null : mirrorTiles(textureTiles ?? originalTiles(map, baseMap), map, region);
    }
    if (importId && (ring || centered || mirrorFeatures.checked || mirrorBoxes.checked)) {
      placementOps = [...currentPlacementOps(), {
        ...operation, features: mirrorFeatures.checked, startBoxes: mirrorBoxes.checked,
      }];
    }
    if (mirroredSpots) spots = mirroredSpots.map(({ copy, turn, reflection, link, ...point }) => copy ? { ...point, id: nextId++ } : point);
    if (mirroredFeatures) features = mirroredFeatures.map(({ copy, flips, turn, reflection, link, ...point }) => {
      if (!copy) return point;
      return { ...point, id: nextId++, rotation: symmetryHeading(point.rotation, { flips: reflection ?? flips, turn }) };
    });
    if (mirroredStarts) map = { ...map, starts: mirroredStarts };
    resizeUndo = null;
    selected = null;
    fullDraft = true;
    mirrorDialog.close();
    status(t('Spiegelung wird gespeichert …'));
    refreshMap(painted, true).then(saved => {
      if (saved) status(t('Karte gespiegelt · Entwurf gespeichert'));
    });
  });

  function showSlopeSettings() {
    slopeButton.dataset.enabled = slopeRock.enabled || beach.enabled;
    $('transition-value').value = `${slopeRock.transition}°`;
  }

  function textureMaskBounds() {
    return { x0: 0, z0: 0, x1: map.cellsX - 1, z1: map.cellsZ - 1 };
  }

  function textureMask(layer) {
    return layer === 'slope' ? slopeMask : beachMask;
  }

  function setTextureMask(layer, mask) {
    if (layer === 'slope') slopeMask = mask;
    else beachMask = mask;
  }

  function showTextureMasks() {
    view.setSlopeMaskOverlay(isMaskBrush(tool) ? textureMask(maskBrushLayers[tool]) : null);
    $('fill-slope-mask').disabled = slopeMask === null;
    $('fill-beach-mask').disabled = beachMask === null;
    $('slope-mask-hint').textContent = slopeMask ? t('Violett markiert ausgesparte Bereiche.') :
      t('Malen beginnt mit leerer Maske. Radieren spart Flächen aus.');
    $('beach-mask-hint').textContent = beachMask ? t('Violett markiert ausgesparte Bereiche.') :
      t('Die Maske gilt für Strand und Meeresgrund. Mit Maske leeren kannst du nur ausgewählte Stellen zulassen.');
  }

  function replaceTextureMask(layer, clear) {
    if (mapEditing() || projecting || resizing || exporting) return;
    const mask = textureMask(layer);
    if (clear ? mask && !mask.some(Boolean) : !mask) return;
    const bounds = textureMaskBounds();
    rememberTerrain(mask, bounds, 'replace-texture-mask', { layer });
    setTextureMask(layer, clear ? new Uint8Array(map.cellsX * map.cellsZ) : null);
    refreshTerrain(bounds, false);
    showTextureMasks();
    persistBrush('replace-texture-mask');
    modelTool.refreshPreview();
    status(clear ? t`${maskNames[layer]} geleert.` : t`${maskNames[layer]} gilt wieder für die ganze Karte.`);
  }

  function persistMapSettings() {
    resizeUndo = null;
    fullDraft = true;
    return saveProject();
  }

  function showHeightRange() {
    heightMin.value = map.minHeight;
    heightMax.value = map.maxHeight;
    heightRangeStatus.value = '';
  }

  async function applyHeightRange(minHeight, maxHeight) {
    const updatedMap = { ...map, minHeight, maxHeight };
    map = updatedMap;
    resizeUndo = null;
    fullDraft = true;
    showHeightRange();
    updateWaterBounds();
    showWaterSettings();
    status(t('Höhenbereich wird gespeichert …'));
    const saved = await refreshMap(editedTexture ? colors : null, true);
    if (saved && map === updatedMap) {
      status(t`Höhenbereich gespeichert · ${minHeight} bis ${maxHeight}`);
    }
  }

  for (const [button, panel] of settingsMenus) {
    button.addEventListener('click', () => {
      if (mapEditing() || projecting || resizing || exporting || view.mapImageDragging) return;
      openSettingsPanel = openSettingsPanel === panel ? null : panel;
      if (openSettingsPanel === heightRangeForm) showHeightRange();
      cancelPreview();
      if (selected) select(null);
      setTool('select', true);
    });
  }
  heightRangeForm.addEventListener('input', () => { heightRangeStatus.value = ''; });
  heightRangeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!canEditHeights || mapEditing() || projecting || resizing || exporting) return;
    const min = heightMin.valueAsNumber, max = heightMax.valueAsNumber;
    if (min === map.minHeight && max === map.maxHeight) return;
    const [low, high] = heightExtents(heights, map);
    let error = '';
    if (!fitsRelativeHeights(min, max, waterLevel)) {
      error = t('Das Minimum muss kleiner als das Maximum sein und der Bereich muss ins SMF-Format passen.');
    } else if (min > low || max < high) {
      error = t`Der Bereich muss das vorhandene Gelände abdecken (${Math.floor(low * 100) / 100} bis ${Math.ceil(high * 100) / 100}).`;
    }
    if (error) {
      heightRangeStatus.value = error;
      heightRangeStatus.dataset.error = 'true';
      return;
    }
    const nextRange = { minHeight: min, maxHeight: max };
    const next = remapHeights(heights, map, nextRange);
    rememberTerrain({ heights, terrainShapes, minHeight: map.minHeight, maxHeight: map.maxHeight }, null, 'height-range');
    const remapPatch = patch => {
      const samples = remapHeights(Array.from(patch.heights.values()), map, nextRange);
      return { ...patch, heights: new Map(Array.from(patch.heights.keys(), (key, i) => [key, samples[i]])) };
    };
    terrainShapes = terrainShapes.map(shape => ({ ...shape, before: remapPatch(shape.before), after: remapPatch(shape.after) }));
    heights = next;
    applyHeightRange(min, max);
  });

  function readSlopeSettings() {
    if (!slopeMin.validity.valid || !slopeMax.validity.valid || slopeMin.valueAsNumber > slopeMax.valueAsNumber) return false;
    updateSlopeRock({ enabled: slopeEnabled.checked, min: slopeMin.valueAsNumber,
      max: slopeMax.valueAsNumber, transition: rangeValue(slopeTransition), material: slopeMaterial.value });
    return true;
  }

  function showBeachSettings(source) {
    beachEnabled.checked = beach.enabled;
    seabedEnabled.checked = beach.seabedEnabled;
    beachMaterial.value = beach.material;
    seabedMaterial.value = beach.seabedMaterial;
    if (source !== beachMaxHeight) beachMaxHeight.value = beach.maxHeight ?? '';
    for (const [key, input] of Object.entries(beachFields)) {
      setRangeValue(input, beach[key]);
      const degrees = key === 'maxSlope' || key === 'slopeTransition';
      const suffix = degrees ? '°' : key === 'strength' ? ' %' : '';
      $(`${input.id}-value`).value = `${rangeValue(input)}${suffix}`;
      input.setAttribute('aria-valuetext', `${rangeValue(input)} ${degrees ? t('Grad') : key === 'strength' ? t('Prozent') : t('Karteneinheiten')}`);
    }
    showTiling(beachTileSize, 'beach', beach.material);
    beachTextureAngle.value = textureAngles.beach[beach.material] ?? 0;
  }

  function updateBeach(next, source) {
    if (Object.keys(next).every(key => next[key] === beach[key])) return;
    const materialChanged = beach.material !== next.material;
    const seabedChanged = beach.seabedMaterial !== next.seabedMaterial;
    const wasEnabled = beach.enabled;
    beach = next;
    if (materialChanged) beachTexture = scaledMaterial('beach', beach.material);
    if (seabedChanged) seabedTexture = scaledMaterial('beach', beach.seabedMaterial);
    showBeachSettings(source);
    showSlopeSettings();
    if (wasEnabled || beach.enabled) refreshAutomaticTextures();
    updateDraftStatus();
  }

  function updateSlopeRock(next) {
    if (Object.keys(next).every(key => next[key] === slopeRock[key])) return;
    const materialChanged = slopeRock.material !== next.material;
    slopeRock = next;
    if (materialChanged) {
      slopeTexture = scaledMaterial('slope', slopeRock.material);
      showTiling(slopeTileSize, 'slope', slopeRock.material);
      slopeTextureAngle.value = textureAngles.slope[slopeRock.material] ?? 0;
    }
    showSlopeSettings();
    refreshAutomaticTextures();
    updateDraftStatus();
  }

  function refreshAutomaticTextures() {
    refreshTerrain({ x0: 0, z0: 0, x1: map.cellsX - 1, z1: map.cellsZ - 1 }, false);
    modelTool.refreshPreview();
  }

  slopeEnabled.checked = slopeRock.enabled;
  slopeMin.value = slopeRock.min;
  slopeMax.value = slopeRock.max;
  setRangeValue(slopeTransition, slopeRock.transition);
  showBeachSettings();
  showSlopeSettings();
  const chooseSlope = $('show-slope-settings');
  const chooseBeach = $('show-beach-settings');
  for (const button of [chooseSlope, chooseBeach]) {
    button.addEventListener('click', () => {
      if (gesture) return;
      const showBeach = button === chooseBeach;
      if (isMaskBrush(tool) && maskBrushLayers[tool] !== (showBeach ? 'beach' : 'slope')) {
        cancelPreview();
        setTool('select', true);
      }
      slopeSettings.hidden = showBeach;
      beachSettings.hidden = !showBeach;
      chooseSlope.setAttribute('aria-pressed', String(!showBeach));
      chooseBeach.setAttribute('aria-pressed', String(showBeach));
    });
  }
  beachSettings.addEventListener('input', ({ target }) => {
    if (target === beachTileSize || target === beachTextureAngle) return;
    const maxHeight = beachMaxHeight.validity.valid ? beachMaxHeight.value === '' ? null : beachMaxHeight.valueAsNumber : beach.maxHeight;
    updateBeach({ enabled: beachEnabled.checked, material: beachMaterial.value,
      seabedEnabled: seabedEnabled.checked, seabedMaterial: seabedMaterial.value,
      maxHeight, ...Object.fromEntries(Object.entries(beachFields).map(([key, input]) => [key, rangeValue(input)])) }, target);
  });
  beachSettings.addEventListener('change', ({ target }) => {
    if (target === beachMaxHeight && !target.validity.valid) {
      showBeachSettings();
      status(t('Die maximale Strandhöhe muss mindestens 0 betragen.'), true);
      return;
    }
    if (target !== beachTileSize && target !== beachTextureAngle) persistMapSettings();
  });
  $('reset-beach').addEventListener('click', () => {
    updateBeach({ ...DEFAULT_BEACH });
    persistMapSettings();
  });
  for (const layer of ['slope', 'beach']) {
    $(`clear-${layer}-mask`).addEventListener('click', () => replaceTextureMask(layer, true));
    $(`fill-${layer}-mask`).addEventListener('click', () => replaceTextureMask(layer, false));
  }
  slopeSettings.addEventListener('input', ({ target }) => {
    if (target !== slopeTileSize && target !== slopeTextureAngle) readSlopeSettings();
  });
  slopeSettings.addEventListener('change', ({ target }) => {
    if (target === slopeTileSize || target === slopeTextureAngle) return;
    if (!readSlopeSettings()) {
      slopeMin.value = slopeRock.min;
      slopeMax.value = slopeRock.max;
      status(t('Der Winkelbereich muss zwischen 0° und 90° liegen. „Von“ darf nicht größer als „Bis“ sein.'), true);
      return;
    }
    persistMapSettings();
  });
  $('reset-slope').addEventListener('click', () => {
    slopeMin.value = DEFAULT_SLOPE_ROCK.min;
    slopeMax.value = DEFAULT_SLOPE_ROCK.max;
    setRangeValue(slopeTransition, DEFAULT_SLOPE_ROCK.transition);
    readSlopeSettings();
    persistMapSettings();
  });

  function showWaterSettings(source) {
    // Keep an edited number field's caret in place while mirroring the slider.
    if (source !== waterInput) waterInput.value = waterLevel;
    if (source !== waterSlider) waterSlider.value = waterLevel;
    waterButton.dataset.enabled = waterLevel !== 0;
    $('water-legend').hidden = waterLevel <= map.minHeight;
  }

  function updateWaterBounds() {
    const bounds = waterLevelBounds(map.minHeight, map.maxHeight, waterLevel);
    Object.assign(waterSlider, bounds);
    Object.assign(waterInput, bounds);
  }

  function readWaterLevel(input) {
    const level = input.valueAsNumber;
    if (input !== waterSlider || level === Number(input.min) || level === Number(input.max)) return level;
    return Math.max(Number(input.min), Math.min(Number(input.max), Math.round(level * 100) / 100));
  }

  function beginWaterAdjustment() {
    if (terrainFrame) {
      cancelAnimationFrame(terrainFrame);
      renderTerrain();
    }
    const texture = Boolean(beach.enabled && beach.strength && (beach.seabedEnabled || beach.land || beach.water));
    waterAdjusting = { texture };
    if (!texture) return;

    cancelPreview();
    groundOpacity ??= new Uint8ClampedArray(map.cellsX * map.cellsZ);
    const rules = automaticRules(spots);
    rules[1] = beach.seabedEnabled && ['beach', beach.seabedMaterial];
    rules[2] = (beach.land || beach.water) && ['beach', beach.material];
    const automatic = { surface: surfaceColors, mask: automaticPaint?.mask,
      layers: rules.map(rule => rule ? automaticLayer(...rule) : null) };
    const water = { rule: beach, ...waterPreviewSurface(heights, map, beach, beachMask) };
    view.setGroundPaint(groundTiles, colors, groundOpacity, groundDirty, null, mapImage ? null : baseGrain,
      baseGrainMask, automatic, null, null, water);
    groundDirty.clear();
    if (!automaticPaint) updateFullMapImage(null, true);
  }

  function finishWaterAdjustment() {
    if (!waterAdjusting) return false;
    const { texture } = waterAdjusting;
    waterAdjusting = null;
    sculptPreviewPixels = null;
    view.setWaterLevel(waterLevel);
    if (texture) refreshAutomaticTextures();
    updateDraftStatus();
    return true;
  }

  updateWaterBounds();
  showWaterSettings();
  waterSettings.addEventListener('input', ({ target }) => {
    if (!target.validity.valid || gesture || projecting || resizing || exporting) return;
    const level = readWaterLevel(target);
    if (level === waterLevel || !fitsRelativeHeights(map.minHeight, map.maxHeight, level)) return;
    if (!waterAdjusting) beginWaterAdjustment();
    waterLevel = level;
    showWaterSettings(target);
    view.setWaterLevel(waterLevel, true);
  });
  waterSettings.addEventListener('change', ({ target }) => {
    const valid = target.validity.valid;
    if (!valid || !fitsRelativeHeights(map.minHeight, map.maxHeight, readWaterLevel(target))) {
      status(valid ? t('Bei diesem Wasserstand passt der relative Höhenbereich nicht ins SMF-Format.') :
        t`Der Wasserstand muss zwischen ${waterInput.min} und ${waterInput.max} liegen.`, true);
    }
    finishWaterAdjustment();
    showWaterSettings();
    persistMapSettings();
  });
  waterSlider.addEventListener('pointercancel', () => {
    if (finishWaterAdjustment()) persistMapSettings();
  });

  canvas.addEventListener('pointerdown', event => {
    if ((tool === 'texture' || BRUSHES[tool] && followDirectionInput.checked) &&
        (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey)) cancelPreview();
    const sampleLevel = wantsLevelSample(event);
    if (gesture || projecting || resizing || !event.isPrimary || event.button !== 0 || (event.shiftKey && !sampleLevel) ||
        event.ctrlKey || event.metaKey) return;
    if (tool === 'map-image' || (openSettingsPanel && tool === 'select')) return;
    view.setTerrainShapeHover();
    if (tool === 'model') {
      const shape = !exporting && !event.altKey && !view.projectionHandleActive && terrainShapeAt(view.groundPoint(event), 'projection');
      const click = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
      if (shape) shapeClick = { ...click, shape };
      else if (modelTool.canPlaceOnMap) modelClick = click;
      return;
    }
    const ground = view.groundPoint(event);
    const brush = BRUSHES[tool];
    const placingRamp = tool === 'ramp';
    const placingSpline = tool === 'spline';
    const rampHandle = placingRamp && selectedRamp() ? view.rampHandleAt(event) : null;
    const splineHandle = placingSpline && currentSpline() ? view.splineHandleAt(event) : null;
    const splineHit = placingSpline && !splineHandle ? view.splineSegmentAt(event) : null;
    const paintFeatures = tool === 'feature' && featureMode !== 'single';
    const kind = placement[tool];
    const marker = brush || paintFeatures || placingRamp || placingSpline ? null : view.markerAt(event, ground, kind);
    if (!exporting && !marker && !event.altKey && !rampHandle && !splineHandle && !splineHit &&
        (tool === 'select' || placingRamp || (placingSpline && !splineDraft))) {
      const shape = terrainShapeAt(ground, tool === 'select' ? undefined : tool);
      if (shape) shapeClick = { shape, pointer: event.pointerId, x: event.clientX, y: event.clientY };
    }
    if (!marker && !rampHandle && !splineHandle && !splineHit &&
        ((!brush && !kind && !placingRamp && !placingSpline) || !ground)) return;

    // Handle editing on the capture phase before OrbitControls handles camera gestures.
    event.stopImmediatePropagation();
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    cancelPreview();
    if (sampleLevel) {
      levelHeight = Math.max(map.minHeight, Math.min(map.maxHeight, view.elevationAt(ground)));
      pickingLevel = false;
      showLevelBrush();
      hover(event);
      status(t`Zielhöhe aufgenommen · ${formatLevelHeight(levelHeight)}`);
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    if (placingRamp) {
      startRampDrag(event, ground, rampHandle);
      return;
    }
    if (placingSpline) {
      startSplineGesture(event, ground, splineHandle, splineHit);
      return;
    }
    if (paintFeatures) {
      startFeatureStroke(event.pointerId, ground);
      return;
    }
    if (brush) {
      startStroke(event.pointerId, ground);
      return;
    }
    if (!marker && kind === 'feature') {
      const point = snapped(kind, ground.x, ground.z);
      if (occupied(kind, point)) {
        status(t('Diese Position ist bereits belegt.'), true);
        return;
      }
      if (features.length >= map.maxFeatures) {
        status(t`Pro Karte können bis zu ${map.maxFeatures} Objekte gesetzt werden.`, true);
        return;
      }
      gesture = { pointer: event.pointerId, point, startX: event.clientX, startY: event.clientY,
        featurePlacement: featurePlacement() };
      aimFeaturePlacement(event);
      return;
    }
    const position = markerPosition(marker);
    const offsetX = position && ground ? position.x - ground.x : 0;
    const offsetZ = position && ground ? position.z - ground.z : 0;
    gesture = { marker, kind: marker?.kind ?? kind, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, offsetX, offsetZ };
    if (marker) select(marker, true);
  }, true);

  function dragTarget(event) {
    const ground = view.groundPoint(event);
    return ground && snapped(gesture.kind, ground.x + gesture.offsetX, ground.z + gesture.offsetZ);
  }

  function previewMarkerDrag(target) {
    const drag = gesture;
    if (drag.group === undefined) drag.group = linkedGroup(drag.marker);
    drag.target = target;
    if (drag.markerFrame) return;
    drag.markerFrame = requestAnimationFrame(() => {
      drag.markerFrame = 0;
      if (gesture !== drag) return;
      const { marker, group, target: point } = drag;
      const current = markerPosition(marker);
      const originals = group?.members ?? [current];
      let positions = originals;
      if (group) positions = groupMove(marker.kind, group, point) ?? originals;
      else if (point && !occupied(marker.kind, point, marker.id)) positions = [{ ...current, ...point }];
      const shown = positions.find(entry => entry.id === marker.id);
      $('coordinates').textContent = `X ${shown.x}  Z ${shown.z}`;
      const previous = drag.preview ?? new Map(originals.map(entry => [entry.id, entry]));
      const changes = positions.filter(entry => {
        const old = previous.get(entry.id);
        return old.x !== entry.x || old.z !== entry.z;
      });
      if (!changes.length) return;
      drag.preview = new Map(positions.map(entry => [entry.id, entry]));
      if (marker.kind === 'metal') {
        if (mexTexture.enabled) for (const entry of changes) refreshMexTexture([previous.get(entry.id), entry]);
        updateMetalMarkers(spots.map(spot => drag.preview.get(spot.id) ?? spot));
      } else {
        for (const entry of changes) view.moveMarker({ kind: marker.kind, id: entry.id }, entry.x, entry.z);
      }
    });
  }

  function clearMarkerDrag(drag) {
    cancelAnimationFrame(drag.markerFrame);
    if (drag.kind !== 'metal' || !mexTexture.enabled || !drag.preview) return;
    for (const spot of spots) {
      const preview = drag.preview.get(spot.id);
      if (preview && (preview.x !== spot.x || preview.z !== spot.z)) refreshMexTexture([preview, spot]);
    }
  }

  function queueHover(event) {
    previewEvent = event;
    if (!previewFrame) previewFrame = requestAnimationFrame(() => {
      previewFrame = 0;
      if (!gesture) hover(previewEvent);
    });
  }

  const movedFromClick = (event, click) => Math.hypot(event.clientX - click.x, event.clientY - click.y) >= 4;

  canvas.addEventListener('pointermove', event => {
    if (shapeClick?.pointer === event.pointerId && movedFromClick(event, shapeClick)) shapeClick = null;
    if (gesture?.pointer === event.pointerId) {
      if (gesture.ramp) {
        queueTerrainDrag(event, updateRampDrag);
        return;
      }
      if (gesture.spline) {
        if (!gesture.released) queueTerrainDrag(event, updateSplineDrag);
        return;
      }
      if (gesture.featurePlacement) {
        aimFeaturePlacement(event);
        return;
      }
      if (gesture.featureBrush) {
        moveFeatureStroke(view.groundPoint(event));
        return;
      }
      if (gesture.brush) {
        moveStroke(view.groundPoint(event));
        return;
      }
      gesture.dragged ||= Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) >= 4;
      if (gesture.marker && gesture.dragged) {
        previewMarkerDrag(dragTarget(event));
        canvas.dataset.cursor = 'grabbing';
      }
      return;
    }
    if (event.buttons) return;
    queueHover(event);
  });
  canvas.addEventListener('wheel', event => { if (BRUSHES[tool] && !gesture) queueHover(event); }, { passive: true });

  canvas.addEventListener('pointerup', event => {
    if (shapeClick?.pointer === event.pointerId) {
      const click = shapeClick;
      shapeClick = null;
      if (!movedFromClick(event, click) && !projecting && !resizing && !exporting) {
        cancelGesture(event);
        cancelPreview();
        if (selected) select(null);
        selectTerrainShape(click.shape.brush, click.shape.id);
        canvas.focus({ preventScroll: true });
        return;
      }
    }
    if (modelClick?.pointer === event.pointerId) {
      const { x, y } = modelClick;
      modelClick = null;
      if (tool === 'model' && !projecting && Math.hypot(event.clientX - x, event.clientY - y) < 4) {
        const point = view.groundPoint(event);
        if (point) modelTool.place(point);
      }
      return;
    }
    if (gesture?.pointer !== event.pointerId) return;
    if (gesture.ramp) {
      finishRamp(event);
      return;
    }
    if (gesture.spline) {
      finishSplineGesture(event);
      return;
    }
    if (gesture.featurePlacement) {
      aimFeaturePlacement(event);
      const { point, featurePlacement: feature } = gesture;
      gesture = null;
      place('feature', point, feature);
      hover(event);
      return;
    }
    if (gesture.featureBrush) {
      moveFeatureStroke(view.groundPoint(event));
      finishFeatureStroke();
      hover(event);
      return;
    }
    if (gesture.brush) {
      finishStroke();
      if (!gesture) hover(event, false);
      return;
    }
    const { marker, kind, dragged, group } = gesture;
    const target = dragTarget(event);
    clearMarkerDrag(gesture);
    gesture = null;
    if (!marker && target && !dragged) place(kind, target);
    else if (marker && dragged) {
      move(marker, target, undefined, group);
      updateSelection();
    }
    hover(event);
  });

  function cancelGesture(event) {
    if (shapeClick?.pointer === event.pointerId) shapeClick = null;
    if (modelClick?.pointer === event.pointerId) modelClick = null;
    if (gesture?.pointer !== event.pointerId) return;
    if (gesture.ramp) {
      const drag = gesture;
      cancelAnimationFrame(drag.frame);
      gesture = null;
      clearShapePreview(drag);
      showRampControls();
      return;
    }
    if (gesture.spline) {
      const drag = gesture;
      if (drag.released && event.type === 'lostpointercapture') return;
      cancelAnimationFrame(drag.frame);
      drag.worker?.terminate();
      gesture = null;
      clearShapePreview(drag);
      showSplineControls();
      return;
    }
    if (gesture.featureBrush) {
      finishFeatureStroke();
      cancelPreview();
      return;
    }
    if (gesture.brush) {
      finishStroke();
      cancelPreview();
      return;
    }
    clearMarkerDrag(gesture);
    gesture = null;
    updateSelection();
    updateTools();
  }
  canvas.addEventListener('pointercancel', cancelGesture);
  canvas.addEventListener('lostpointercapture', cancelGesture);
  canvas.addEventListener('pointerleave', () => {
    if (gesture?.featurePlacement || tool === 'ramp' || tool === 'spline') {
      cancelAnimationFrame(previewFrame);
      previewFrame = 0;
      view.setTerrainShapeHover();
      return;
    }
    cancelPreview();
    $('coordinates').textContent = 'X —  Z —';
  });

  window.addEventListener('blur', () => {
    if (finishWaterAdjustment()) persistMapSettings();
    modelClick = null;
    shapeClick = null;
    if (gesture) cancelGesture({ pointerId: gesture.pointer });
    else cancelPreview();
  });

  for (const [mode, button] of Object.entries(toolButtons)) {
    button.addEventListener('click', () => setTool((mode === 'model' || mode === 'map-image') && tool === mode ? 'select' : mode));
  }
  $('pick-level-height').addEventListener('click', () => {
    if (tool !== 'level' || gesture || projecting || resizing) return;
    pickingLevel = !pickingLevel;
    cancelPreview();
    showLevelBrush();
  });
  levelTargetHeight.addEventListener('input', () => {
    if (!levelTargetHeight.validity.valid) return;
    levelHeight = levelTargetHeight.value === '' ? null : levelTargetHeight.valueAsNumber;
    pickingLevel = false;
    cancelPreview();
    showLevelBrush(false);
  });
  levelTargetHeight.addEventListener('blur', () => {
    if (!levelTargetHeight.validity.valid) {
      showLevelBrush();
      status(t`Gib eine Zielhöhe zwischen ${formatLevelHeight(map.minHeight)} und ${formatLevelHeight(map.maxHeight)} ein.`, true);
    }
  });
  const mexTextureForm = $('mex-texture-form');
  const mexTextureEnabled = $('mex-texture-enabled');
  const mexTextureMaterial = $('mex-texture-material');
  const mexTextureRadius = $('mex-texture-radius');
  const mexTextureStrength = $('mex-texture-strength');
  const mexTextureHardness = $('mex-texture-hardness');
  const mexTextureHardnessValue = $('mex-texture-hardness-value');
  const mexTextureShape = $('mex-texture-shape');
  const mexTextureShapeValue = $('mex-texture-shape-value');
  mexTextureEnabled.checked = mexTexture.enabled;
  mexTextureRadius.value = mexTexture.radius;
  mexTextureStrength.value = mexTexture.strength;
  setRangeValue(mexTextureHardness, mexTexture.hardness);
  mexTextureHardnessValue.value = `${mexTexture.hardness} %`;
  setRangeValue(mexTextureShape, mexTexture.irregularity);
  mexTextureShapeValue.value = `${mexTexture.irregularity} %`;

  function readMexTexture() {
    const next = {
      enabled: mexTextureEnabled.checked, material: mexTextureMaterial.value,
      radius: mexTextureRadius.valueAsNumber, strength: mexTextureStrength.valueAsNumber,
      hardness: rangeValue(mexTextureHardness),
      irregularity: rangeValue(mexTextureShape),
    };
    const previous = mexTexture;
    if (Object.keys(next).every(key => next[key] === previous[key])) return;
    mexTexture = next;
    mexTextureHardnessValue.value = `${next.hardness} %`;
    mexTextureShapeValue.value = `${next.irregularity} %`;
    if (next.material !== previous.material) mexPigment = scaledMaterial('brush', next.material);
    if (previous.enabled || next.enabled) {
      refreshMexTexture(spots, Math.max(previous.radius, next.radius));
      modelTool.refreshPreview();
    }
    updateUndoButtons();
    updateDraftStatus();
  }

  mexTextureForm.addEventListener('input', () => {
    if (mexTextureForm.checkValidity()) readMexTexture();
  });
  mexTextureForm.addEventListener('change', () => {
    if (!mexTextureRadius.validity.valid) mexTextureRadius.value = mexTexture.radius;
    if (!mexTextureStrength.validity.valid) mexTextureStrength.value = mexTexture.strength;
    readMexTexture();
    fullDraft = true;
    saveProject();
  });

  mexTextureForm.addEventListener('submit', event => {
    event.preventDefault();
    if (mapEditing() || exporting || resizing || projecting || view.mapImageDragging || mexTexture.enabled || !spots.length) return;
    readMexTexture();
    const { radius, strength, irregularity } = mexTexture;
    const before = new Map();
    const detail = paintedDetail(new Map());
    let bounds = null;
    let painted = 0;
    for (const spot of spots) {
      const stampBounds = paintTexture(colors, map, spot, radius, strength, mexPigment, before, { detail, irregularity });
      if (stampBounds) painted++;
      bounds = combineBounds(bounds, stampBounds);
    }
    if (!bounds) {
      status(t('Die gewählte Textur ist unter den Mex bereits aufgetragen.'));
      return;
    }
    rememberTerrain({ colors: before, detail: detail.before }, bounds, 'mex-texture');
    refreshTerrain(bounds, false);
    persistBrush('mex-texture');
    status(t`Mex-Textur gemalt · ${painted} von ${spots.length} Spots`);
  });
  $('undo-mex-textures').addEventListener('click', () => {
    if (terrainUndo.at(-1)?.brush === 'mex-texture') undoTerrain();
  });

  const materialRows = new Map();
  const materialGroups = new Map();
  const materialSelects = [slopeMaterial, beachMaterial, seabedMaterial, mexTextureMaterial, projectionMaterial,
    terrainBrushMaterial, rampMaterial, rampTransitionMaterial, splineMaterial, splineTransitionMaterial];

  function addMaterialOption(id, pigment) {
    const label = document.createElement('label');
    label.title = pigment.label;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'terrain-material';
    input.value = id;
    input.checked = id === material;
    input.addEventListener('change', () => { if (input.checked) setBrushMaterial(input.value); });
    const swatch = document.createElement('span');
    swatch.textContent = pigment.label;
    swatch.style.setProperty('--swatch', pigment.color);
    label.append(input, swatch);
    const group = pigment.group ?? 'custom';
    if (!materialGroups.has(group)) {
      const fieldset = document.createElement('fieldset');
      fieldset.className = 'texture-material-group';
      const legend = document.createElement('legend');
      legend.textContent = STANDARD_TEXTURE_GROUPS[group] ?? t('Eigene Texturen');
      fieldset.append(legend);
      $('texture-materials').append(fieldset);
      materialGroups.set(group, fieldset);
    }
    materialGroups.get(group).append(label);
    materialRows.set(id, label);
    slopeMaterial.add(new Option(pigment.label, id, false, id === slopeRock.material));
    beachMaterial.add(new Option(pigment.label, id, false, id === beach.material));
    seabedMaterial.add(new Option(pigment.label, id, false, id === beach.seabedMaterial));
    mexTextureMaterial.add(new Option(pigment.label, id, false, id === mexTexture.material));
    projectionMaterial.add(new Option(pigment.label, id));
    terrainBrushMaterial.add(new Option(pigment.label, id));
    rampMaterial.add(new Option(pigment.label, id));
    rampTransitionMaterial.add(new Option(pigment.label, id));
    splineMaterial.add(new Option(pigment.label, id));
    splineTransitionMaterial.add(new Option(pigment.label, id, id === 'sand', id === 'sand'));
  }

  function revealSelectedTexture() {
    const options = $('texture-materials');
    const row = options.querySelector('input:checked')?.parentElement;
    if (!row || !options.clientHeight) return;
    const visible = options.getBoundingClientRect();
    const selectedRow = row.getBoundingClientRect();
    if (selectedRow.top < visible.top) options.scrollTop += selectedRow.top - visible.top;
    else if (selectedRow.bottom > visible.bottom) options.scrollTop += selectedRow.bottom - visible.bottom;
  }
  for (const [id, pigment] of Object.entries(materials)) addMaterialOption(id, pigment);
  terrainBrushMaterial.addEventListener('change', () => {
    if (mapEditing() || !isHeightBrush(tool)) return;
    const id = terrainBrushMaterial.value;
    if (id) terrainBrushMaterials[tool] = id;
    else delete terrainBrushMaterials[tool];
    persistMapSettings();
  });
  for (const [mode, input, angleInput] of [
    ['brush', brushTileSize, brushTextureAngle],
    ['slope', slopeTileSize, slopeTextureAngle],
    ['beach', beachTileSize, beachTextureAngle],
  ]) {
    const selectedMaterial = () => mode === 'brush' ? material : mode === 'slope' ? slopeRock.material : beach.material;
    input.min = TEXTURE_TILE_CELLS / 1024;
    input.max = TEXTURE_TILE_CELLS / 2;
    input.step = 'any';
    showTiling(input, mode, selectedMaterial());
    angleInput.value = textureAngles[mode][selectedMaterial()] ?? 0;
    function applyTileSize() {
      const id = selectedMaterial();
      if (!input.validity.valid || !materials[id].pixels) return;
      const size = Math.round(referenceTileSize / input.valueAsNumber);
      if (size === getTileSize(mode, id)) return;
      tileSizes[mode][id] = size;
      if (mode === 'brush') {
        brushTexture = scaledMaterial(mode, id);
        if (id === mexTexture.material) {
          mexPigment = brushTexture;
          if (mexTexture.enabled) refreshMexTexture();
        }
        if (texturePreviewPoint) refreshTextureBrushPreview();
      }
      else refreshAutomaticMaterial();
      persistMapSettings();
    }
    input.addEventListener('input', applyTileSize);
    input.addEventListener('change', () => {
      if (input.validity.valid) applyTileSize();
      else status(t('Gib einen Tiling-Wert von 0,0625 bis 32 ein.'), true);
      showTiling(input, mode, selectedMaterial());
    });
    function applyTextureAngle() {
      if (!angleInput.validity.valid) return;
      const id = selectedMaterial();
      const angle = angleInput.valueAsNumber;
      if (angle === (textureAngles[mode][id] ?? 0)) return;
      textureAngles[mode][id] = angle;
      if (mode === 'brush') {
        brushTexture = rotateTextureMaterial(brushTexture, angle);
        if (id === mexTexture.material) {
          mexPigment = brushTexture;
          if (mexTexture.enabled) refreshMexTexture();
        }
        if (texturePreviewPoint) refreshTextureBrushPreview();
      }
      else refreshAutomaticMaterial();
      persistMapSettings();
    }
    angleInput.addEventListener('input', applyTextureAngle);
    angleInput.addEventListener('change', () => {
      if (angleInput.validity.valid) applyTextureAngle();
      else {
        angleInput.value = textureAngles[mode][selectedMaterial()] ?? 0;
        status(t('Gib für die Texturdrehung einen Winkel von 0 bis 360 Grad ein.'), true);
      }
    });
    function refreshAutomaticMaterial() {
      if (mode === 'slope') slopeTexture = scaledMaterial(mode, selectedMaterial());
      else {
        beachTexture = scaledMaterial(mode, beach.material);
        seabedTexture = scaledMaterial(mode, beach.seabedMaterial);
      }
      refreshAutomaticTextures();
    }
  }

  const textureFile = $('terrain-texture-file');
  const mapImageFile = $('map-image-file');
  const importMapImage = $('import-map-image');
  const imageForm = $('map-image-form');
  const imageModes = $('map-image-modes');
  const fullMapPreviewInput = $('map-image-full-preview');
  const fullMapPreviewStatus = $('map-image-preview-status');
  const nativePreviewInput = $('native-texture-preview');
  const nativePreviewStatus = $('native-texture-preview-status');
  fullMapPreviewInput.checked = mapImageFullPreview;
  nativePreviewInput.checked = nativePreview;
  const poseFields = Object.fromEntries(Object.keys(DEFAULT_IMAGE_POSE).map(key => [key, $(`map-image-${key}`)]));
  let imageMode = 'translate';
  let imageDrag;
  let imagePoseFrame = 0;
  let pendingImagePose;
  let projector;
  let projectorSource;
  let underlayMap;
  let underlayColors;

  function imageUnderlay(target = map) {
    if (target === map && mapImage?.underlay) return mapImage.underlay;
    if (underlayMap !== target) {
      underlayMap = target;
      underlayColors = projectColors(baseColors, target, baseMap.cellsX);
    }
    return underlayColors;
  }

  function mapImageOperations() {
    return mapImage.pose && !sameImagePose(mapImage.pose, DEFAULT_IMAGE_POSE) ?
      [...mapImage.operations, { kind: 'transform', pose: mapImage.pose }] : mapImage.operations;
  }

  function canShowNativeImage() {
    return nativeImage && !mapImage && !textureTiles && !placementOps?.length && !contentChanged() &&
      map.width === baseMap.width && map.depth === baseMap.depth;
  }

  function fullImageSource() {
    if (mapImage) return mapImageFullPreview ? mapImage : null;
    return nativePreview && canShowNativeImage() ? nativeImage : null;
  }

  function updateFullMapImage(bounds, automatic = Boolean(automaticPaint)) {
    const source = fullImageSource();
    if (!fullMapImage || fullMapFile !== source?.file) return;
    if (imageProjectionSource !== source) {
      imageProjectionSource = source;
      imagePreviewProjection = mapImagePreviewProjection(source, source === nativeImage ? [] : mapImageOperations());
    }
    try {
      view.setFullMapImage(fullMapImage, imagePreviewProjection, source.colors ?? unpaintedColors,
        source === nativeImage ? unpaintedColors : imageUnderlay(), colors, groundOpacity, bounds, automatic);
    } catch (error) {
      showFullMapPreviewFailure(source);
    }
  }

  function showFullMapPreviewStatus(message, source) {
    const output = source === nativeImage ? nativePreviewStatus : fullMapPreviewStatus;
    output.textContent = message;
    output.hidden = !message;
  }

  function releaseFullMapImage() {
    fullMapLoad++;
    fullMapAbort?.abort();
    fullMapAbort = null;
    pendingFullMapFile = null;
    if (!fullMapImage) return;
    view.setFullMapImage(null);
    fullMapImage.bitmap?.close();
    fullMapImage = fullMapFile = null;
    if (!groundTiles.size && !groundHover.size && !(baseGrain && !mapImage) && !automaticPaint) groundOpacity = null;
  }

  function showFullMapPreviewFailure(source) {
    releaseFullMapImage();
    showFullMapPreviewStatus(t('Originaltextur konnte nicht geladen werden. Schnelle Vorschau aktiv.'), source);
  }

  async function syncFullMapImage() {
    nativePreviewInput.parentElement.hidden = !canShowNativeImage();
    if (nativePreviewInput.parentElement.hidden || !nativePreview) showFullMapPreviewStatus('', nativeImage);
    if (!mapImage || !mapImageFullPreview) showFullMapPreviewStatus('');
    const source = fullImageSource();
    const file = source?.file;
    if (!file) {
      releaseFullMapImage();
      return;
    }
    if (fullMapImage && fullMapFile === file) {
      refreshGroundPaint();
      return;
    }
    if (pendingFullMapFile === file) return;
    releaseFullMapImage();
    const load = fullMapLoad;
    pendingFullMapFile = file;
    showFullMapPreviewStatus(t('Originaltextur wird geladen …'), source);
    try {
      const current = () => load === fullMapLoad && fullImageSource()?.file === file;
      fullMapAbort = new AbortController();
      const blob = source === nativeImage ? await get(file, { signal: fullMapAbort.signal }).then(response => response.blob()) : file;
      if (!current()) return;
      const image = await loadMapImagePreview(blob, source.width, source.height,
        view.maxMapImageTextureSize, view.maxMapImageTextureLayers, current);
      if (!current() || !image) {
        image?.bitmap?.close();
        return;
      }
      fullMapImage = image;
      fullMapFile = file;
      refreshGroundPaint();
      if (fullMapImage === image) showFullMapPreviewStatus(t`Originalauflösung · ${image.width} × ${image.height} Pixel`, source);
    } catch (error) {
      if (load !== fullMapLoad) return;
      showFullMapPreviewFailure(source);
    } finally {
      if (load === fullMapLoad) {
        fullMapAbort = null;
        pendingFullMapFile = null;
      }
    }
  }

  nativePreviewInput.addEventListener('change', () => {
    nativePreview = nativePreviewInput.checked;
    syncFullMapImage();
    persistMapSettings();
  });

  fullMapPreviewInput.addEventListener('change', () => {
    mapImageFullPreview = fullMapPreviewInput.checked;
    syncFullMapImage();
    persistMapSettings();
  });

  function advanceMapImage(nextMap, raster, operation, underlay) {
    const operations = [...mapImageOperations(), operation];
    mapImage = { ...mapImage, operations, pose: null, sourceColors: raster, underlay,
      rawColors: mapImage.rawColors ? raster : null,
      colors: mapImage.rawColors ? compositeMapImage(raster, underlay ?? imageUnderlay(nextMap)) : raster };
  }

  function sameImagePose(first, second) {
    return Object.keys(DEFAULT_IMAGE_POSE).every(key => first[key] === second[key]);
  }

  function showImagePose() {
    const pose = mapImage?.pose ?? DEFAULT_IMAGE_POSE;
    for (const [key, input] of Object.entries(poseFields)) input.value = Number(pose[key].toFixed(4));
  }

  function syncMapImageGizmo() {
    view.setMapImageGizmo(tool === 'map-image' && mapImage ? mapImage.pose ?? DEFAULT_IMAGE_POSE : null, imageMode, imageEvents);
  }

  function imageSnapshot() {
    return { mapImage, detailPaint, painted: editedTexture ? colors : null };
  }

  function applyImagePose(pose, before) {
    if (sameImagePose(pose, mapImage.pose ?? DEFAULT_IMAGE_POSE)) return;
    if (sameImagePose(pose, before.mapImage.pose ?? DEFAULT_IMAGE_POSE)) {
      mapImage = before.mapImage;
      colors = before.painted ?? mapImage.colors.slice();
    } else {
      const source = before.mapImage.sourceColors ?? before.mapImage.colors;
      if (projectorSource !== source) {
        projectorSource = source;
        projector = createMapImageProjector(source, map);
      }
      const rawColors = sameImagePose(pose, DEFAULT_IMAGE_POSE) ? source : projector(pose);
      const base = compositeMapImage(rawColors, imageUnderlay());
      mapImage = { ...before.mapImage, pose, sourceColors: source, rawColors, colors: base };
      colors = base.slice();
      if (before.painted) {
        const previousBase = before.mapImage.colors;
        for (let i = 0; i < colors.length; i += 4) {
          if (before.painted[i] === previousBase[i] && before.painted[i + 1] === previousBase[i + 1] &&
              before.painted[i + 2] === previousBase[i + 2]) continue;
          colors[i] = before.painted[i];
          colors[i + 1] = before.painted[i + 1];
          colors[i + 2] = before.painted[i + 2];
        }
      }
    }
    unpaintedColors = mapImage.colors;
    editedTexture = colors.some((value, i) => value !== unpaintedColors[i]);
    if (fullMapImage || groundTiles.size || automaticPaint) refreshGroundPaint();
    else renderSurface(surfaceColors, heights);
    view.updateTerrain({ x0: 0, z0: 0, x1: map.cellsX - 1, z1: map.cellsZ - 1 }, false);
    showImagePose();
  }

  function finishImagePose(before) {
    syncMapImageGizmo();
    if (mapImage === before.mapImage) return;
    rememberTerrain(before, null, 'map-image');
    persistMapSettings().then(saved => { if (saved) status(t('Kartenbild ausgerichtet.')); });
  }

  function flushImagePose() {
    if (imagePoseFrame) cancelAnimationFrame(imagePoseFrame);
    imagePoseFrame = 0;
    if (pendingImagePose) applyImagePose(pendingImagePose, imageDrag);
    pendingImagePose = null;
  }

  const imageEvents = {
    start() {
      imageDrag = imageSnapshot();
      canvas.focus({ preventScroll: true });
    },
    move(pose) {
      const limit = map.maxSize * map.sizeUnit * 4;
      pose.x = Math.min(limit, Math.max(-limit, pose.x));
      pose.z = Math.min(limit, Math.max(-limit, pose.z));
      pendingImagePose = pose;
      if (!imagePoseFrame) imagePoseFrame = requestAnimationFrame(flushImagePose);
    },
    end() {
      flushImagePose();
      finishImagePose(imageDrag);
      imageDrag = null;
    },
  };

  for (const key of ['x', 'z']) {
    const limit = map.maxSize * map.sizeUnit * 4;
    poseFields[key].min = -limit;
    poseFields[key].max = limit;
  }
  imageModes.addEventListener('click', event => {
    const button = event.target.closest('button[data-mode]');
    if (!button || view.mapImageDragging) return;
    imageMode = button.dataset.mode;
    for (const item of imageModes.querySelectorAll('button')) item.setAttribute('aria-pressed', item === button);
    syncMapImageGizmo();
  });
  function applyPoseFields() {
    if (!mapImage || exporting || view.mapImageDragging || !imageForm.reportValidity()) return;
    const pose = { ...(mapImage.pose ?? DEFAULT_IMAGE_POSE) };
    for (const [key, field] of Object.entries(poseFields)) {
      // Avoid replacing exact gizmo coordinates with their rounded display values.
      if (field.valueAsNumber !== Number(pose[key].toFixed(4))) pose[key] = field.valueAsNumber;
    }
    if (pose.rotation === 360) pose.rotation = 0;
    const before = imageSnapshot();
    applyImagePose(pose, before);
    finishImagePose(before);
  }
  imageForm.addEventListener('change', applyPoseFields);
  imageForm.addEventListener('submit', event => { event.preventDefault(); applyPoseFields(); });
  $('reset-map-image-pose').addEventListener('click', () => {
    if (!mapImage || exporting || view.mapImageDragging) return;
    const before = imageSnapshot();
    applyImagePose(DEFAULT_IMAGE_POSE, before);
    finishImagePose(before);
  });

  function showMapImage() {
    toolButtons['map-image'].hidden = !mapImage;
    if (!mapImage && tool === 'map-image') setTool('select');
    importMapImage.lastChild.textContent = mapImage ? t('Kartenbild ersetzen') : t('Kartenbild importieren');
    importMapImage.title = mapImage ? t`${mapImage.file.name} · ${mapImage.width} × ${mapImage.height} Pixel` :
      t('Bild mit unverändertem Seitenverhältnis auf der Karte einpassen');
    showImagePose();
    syncMapImageGizmo();
    syncFullMapImage();
  }
  importMapImage.addEventListener('click', () => {
    if (!mapEditing() && !exporting && !resizing && !projecting && !view.mapImageDragging) mapImageFile.click();
  });
  mapImageFile.addEventListener('change', async () => {
    const file = mapImageFile.files[0];
    mapImageFile.value = '';
    if (!file || importMapImage.disabled) return;
    importMapImage.disabled = true;
    try {
      if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw new Error(t('Wähle ein Kartenbild im PNG-, JPEG- oder WebP-Format.'));
      const imageMap = map;
      const { width, height, rawColors } = await readMapImagePreview(file, imageMap);
      if (mapEditing() || exporting || resizing || projecting || map.cellsX !== imageMap.cellsX || map.cellsZ !== imageMap.cellsZ) {
        throw new Error(t('Warte, bis die aktuelle Kartenbearbeitung abgeschlossen ist.'));
      }
      const underlay = mapImage ? mapImage.underlay : editedTexture ? colors.slice() : null;
      rememberTerrain(imageSnapshot(), null, 'map-image');
      detailPaint = null;
      mapImage = { file, width, height, size: [map.worldX, map.worldZ], operations: [],
        fit: 'contain', underlay, rawColors, sourceColors: rawColors, colors: compositeMapImage(rawColors, underlay ?? imageUnderlay()) };
      fullDraft = true;
      resizeUndo = null;
      if (await refreshMap(null, true)) status(t`Kartenbild importiert · ${width} × ${height} Pixel`);
    } catch (error) {
      status(error.name === 'InvalidStateError' ? t('Wähle ein Kartenbild im PNG-, JPEG- oder WebP-Format.') : error.message, true);
    } finally {
      importMapImage.disabled = false;
    }
  });
  const importBrushTexture = $('import-brush-texture');
  const groundResolutionInput = $('ground-paint-resolution');
  groundResolutionInput.value = groundResolution;
  groundResolutionInput.addEventListener('change', () => {
    groundResolution = Number(groundResolutionInput.value);
    if (groundHover.size) refreshGroundPaint(groundHoverBounds, spots, groundDirty);
    refreshTextureBrushPreview();
    persistMapSettings();
  });
  const detailExportInput = $('detail-texture-export');
  detailExportInput.checked = detailExport;
  detailExportInput.title = importId ? t('Beim Export die Detailtexturen der importierten Karte durch die Editor-Detailtexturen ersetzen.') : '';
  detailExportInput.addEventListener('change', () => {
    detailExport = detailExportInput.checked;
    persistMapSettings();
    updateDraftStatus();
  });
  const detailPreviewInput = $('detail-preview');
  detailPreviewInput.checked = detailPreview;
  detailPreviewInput.addEventListener('change', () => {
    detailPreview = detailPreviewInput.checked;
    if (detailPreview) refreshDetailPreview();
    else {
      view.setDetailPreview(null);
      previewDetailWeights = previewDetailSurface = null;
    }
    persistMapSettings();
  });
  const detailFile = $('detail-texture-file');
  const importDetail = $('import-detail-texture');
  const detailAdjustments = {
    period: { input: $('detail-tile-period'), initial: DEFAULT_CUSTOM_DETAIL_PERIOD },
    strength: { input: $('detail-tile-strength'), initial: DEFAULT_CUSTOM_DETAIL_STRENGTH },
    rotation: { input: $('detail-tile-rotation'), initial: 0 },
  };
  let detailTarget = null;
  function showCustomDetail() {
    const texture = customTextures[material];
    $('custom-detail-settings').hidden = !texture;
    const tile = texture?.detailTile;
    importDetail.hidden = Boolean(texture?.generator);
    $('remove-detail-texture').hidden = !tile || Boolean(texture?.generator);
    $('detail-texture-name').textContent = tile?.label ?? '';
    $('custom-detail-adjustments').hidden = !tile;
    for (const [key, { input, initial }] of Object.entries(detailAdjustments)) input.value = tile?.[key] ?? initial;
  }
  for (const [key, { input, initial }] of Object.entries(detailAdjustments)) {
    input.addEventListener('input', () => {
      const texture = customTextures[material];
      if (!texture?.detailTile || !input.validity.valid) return;
      texture.detailTile[key] = input.valueAsNumber;
      view.updateDetailTile(texture.detailId, texture.detailTile);
    });
    input.addEventListener('change', () => {
      const tile = customTextures[material]?.detailTile;
      if (!tile) return;
      input.value = tile[key] ?? initial;
      persistMapSettings();
    });
  }
  importDetail.addEventListener('click', () => {
    if (!customTextures[material] || mapEditing() || exporting || resizing || projecting) return;
    detailTarget = material;
    detailFile.click();
  });
  detailFile.addEventListener('change', async () => {
    const file = detailFile.files[0], target = customTextures[detailTarget];
    detailFile.value = '';
    if (!file || !target || importDetail.disabled) return;
    importDetail.disabled = true;
    try {
      const { period = DEFAULT_CUSTOM_DETAIL_PERIOD, strength = DEFAULT_CUSTOM_DETAIL_STRENGTH, rotation = 0 } = target.detailTile ?? {};
      target.detailTile = { ...await readDetailTexture(file), period, strength, rotation };
      showCustomDetail();
      detailTiles = customDetailTiles();
      refreshDetailPreview();
      persistMapSettings();
      status(t`Detailtextur geladen · ${target.label}`);
    } catch (error) {
      status(t('Die Detailtextur konnte nicht gelesen werden.'), true);
    } finally {
      importDetail.disabled = false;
    }
  });
  $('remove-detail-texture').addEventListener('click', () => {
    if (mapEditing() || exporting || resizing || projecting || !customTextures[material]) return;
    delete customTextures[material].detailTile;
    showCustomDetail();
    detailTiles = customDetailTiles();
    refreshDetailPreview();
    persistMapSettings();
  });
  showCustomDetail();
  refreshDetailPreview();
  function updateMaterialOption(id, pigment) {
    const row = materialRows.get(id);
    const swatch = row.querySelector('span');
    row.title = swatch.textContent = pigment.label;
    swatch.style.setProperty('--swatch', pigment.color);
    for (const select of materialSelects) {
      const option = [...select.options].find(option => option.value === id);
      if (option) option.textContent = pigment.label;
    }
  }

  function installTexture(id, pigment, update) {
    customTextures[id] = materials[id] = pigment;
    if (update) updateMaterialOption(id, pigment);
    else addMaterialOption(id, pigment);

    detailTiles = customDetailTiles();
    materialRows.get(id).querySelector('input').checked = true;
    setBrushMaterial(id);
    revealSelectedTexture();
    if (id === slopeRock.material) slopeTexture = scaledMaterial('slope', id);
    if (id === beach.material) beachTexture = scaledMaterial('beach', id);
    if (id === beach.seabedMaterial) seabedTexture = scaledMaterial('beach', id);
    if (id === mexTexture.material) mexPigment = brushTexture;
    if (update) refreshAutomaticTextures();
    else refreshDetailPreview();
    fullDraft = true;
    resizeUndo = null;
    updateDraftStatus();
  }

  function activeTextureLibrary() {
    return Object.fromEntries(Object.entries({ ...textureLibrary, ...archiveRecipes })
      .filter(([id, entry]) => entry && textureLibrary[id] !== null)
      .map(([id, entry]) => [id, { ...entry, label: textureLibrary[id]?.label ?? entry.label }]));
  }

  async function editLibraryEntry(id, label) {
    const entry = activeTextureLibrary()[id];
    if (!entry || !projectDb) return false;
    // Keep an explicit deletion so opening an older project or SD7 cannot restore the entry.
    const change = current => ({
      [id]: label === null || current[id] === null ? null : { ...(current[id] ?? entry), label },
    });
    const projectTexture = customTextures[id];
    if (label !== null && projectTexture) {
      const updated = { ...projectTexture, label };
      const textures = { ...customTextures, [id]: updated };
      if (!await saveProject({ textures, libraryEntry: change })) return false;
      customTextures[id] = materials[id] = updated;
      updateMaterialOption(id, updated);
    } else {
      textureLibrary = await projectDraft(projectDb, current => ({ ...current, ...change(current ?? {}) }), TEXTURE_LIBRARY_KEY);
    }
    if (label === null) delete archiveRecipes[id];
    return true;
  }

  const textureCreator = setupTextureCreator({
    getTextures: () => customTextures,
    getLibrary: activeTextureLibrary,
    editLibraryEntry,
    getSelected: () => material,
    getTileSize: id => Object.hasOwn(materials, id) ? getTileSize('brush', id) : null,
    worldSize: defaultTileSize,
    canOpen: () => !gesture && !exporting && !resizing && !projecting,
    async save(existingId, pigment) {
      const id = existingId ?? `custom-${crypto.randomUUID()}`;
      pigment.detailId = customTextures[id]?.detailId ?? Object.keys(customTextures).length + 1;
      const textures = { ...customTextures, [id]: pigment };
      const previous = customTextures[id];
      let painted = colors, paintedGround = groundTiles;
      if (previous?.highRes.pixels.some((value, i) => value !== pigment.highRes.pixels[i])) {
        const period = getTileSize('brush', id), angle = textureAngles.brush[id] ?? 0;
        const step = map.heightStep;
        const previousBase = scaledMaterial('brush', id);
        const nextBase = rotateTextureMaterial(resizeTextureTile(pigment, period / step), angle);
        painted = repaintTextureColors(colors, detailPaint, unpaintedColors, map, previousBase, nextBase);
        paintedGround = repaintGroundTiles(groundTiles, groundOwners, detailPaint, map, pigment.detailId,
          groundMaterialSampler(previous, period, angle, step), groundMaterialSampler(pigment, period, angle, step));
      }
      const hasPaint = editedTexture || painted !== colors;
      const libraryEntry = { [id]: textureRecipe(id, pigment) };
      if (!await saveProject({ textures, brushMaterial: id, painted: hasPaint ? painted : null, paintedGround, libraryEntry })) return false;
      delete archiveRecipes[id];

      if (previous) rememberTerrain({ id, pigment: previous, colors, groundTiles, editedTexture }, null, 'update-texture');
      for (const [key, tile] of paintedGround) if (tile !== groundTiles.get(key)) groundDirty.add(key);
      colors = painted;
      groundTiles = paintedGround;
      editedTexture = hasPaint;
      installTexture(id, pigment, Boolean(previous));
      status(`${previous ? t('Textur aktualisiert') : existingId ? t('Textur zur Karte hinzugefügt') : t('Textur erstellt')} · ${pigment.label}`);
      return true;
    },
  });
  const textureImportTargets = {
    brush: { button: importBrushTexture, size: brushTileSize },
    slope: { button: $('import-slope-texture'), size: slopeTileSize },
    beach: { button: $('import-beach-texture'), size: beachTileSize },
  };
  let textureImportMode = 'brush';
  for (const [mode, { button }] of Object.entries(textureImportTargets)) {
    button.addEventListener('click', () => {
      if (mapEditing() || exporting || resizing || projecting) return;
      textureImportMode = mode;
      textureFile.click();
    });
  }
  textureFile.addEventListener('change', async () => {
    const file = textureFile.files[0];
    textureFile.value = '';
    if (!file || importBrushTexture.disabled) return;
    const mode = textureImportMode;
    for (const { button } of Object.values(textureImportTargets)) button.disabled = true;
    try {
      const pigment = await readTextureImage(file);
      const id = `custom-${crypto.randomUUID()}`;
      pigment.detailId = Object.keys(customTextures).length + 1;
      customTextures[id] = materials[id] = pigment;
      if (mode === 'brush') setBrushMaterial(id);
      addMaterialOption(id, pigment);
      if (mode === 'brush') revealSelectedTexture();
      if (mode === 'slope') {
        slopeMaterial.value = id;
        updateSlopeRock({ ...slopeRock, material: id });
      } else if (mode === 'beach') {
        updateBeach({ ...beach, material: id });
      }
      fullDraft = true;
      updateDraftStatus();
      if (await saveProject()) status(t`Textur importiert · ${pigment.label}`);
      const { button, size } = textureImportTargets[mode];
      if ([document.body, button, textureFile].includes(document.activeElement) && size.getClientRects().length) {
        size.focus({ preventScroll: true });
        size.select();
      }
    } catch (error) {
      console.warn(t('Die Textur konnte nicht gelesen werden.'), error);
      status(t('Die Textur konnte nicht geöffnet werden. Wähle eine PNG-, JPEG- oder WebP-Datei.'), true);
    } finally {
      for (const { button } of Object.values(textureImportTargets)) button.disabled = false;
    }
  });
  for (const setting of ['radius', 'strength']) {
    const input = $(`brush-${setting}`);
    input.addEventListener('input', () => {
      $(`${setting}-value`).value = rangeValue(input);
      updateBrushPreview();
    });
  }
  function updateBrushPreview() {
    if (mapEditing() || !terrainBrushPreviewPoint || !BRUSHES[tool]) return;
    showBrush(terrainBrushPreviewPoint, brushAppearance(tool), rangeValue($('brush-radius')));
    if (texturePreviewPoint) refreshTextureBrushPreview();
    else if (tool !== 'texture') refreshHeightBrushPreview();
  }

  function showBrushShape() {
    const { shape, rotation, contrast, randomRotation, followDirection, followDistance, rotationOffset } = activeBrushShape();
    $('brush-rotation-control').hidden = shape === 'round' || followDirection;
    $('brush-random-rotation-control').hidden = shape === 'round';
    $('brush-follow-direction-control').hidden = shape === 'round';
    $('brush-follow-distance-control').hidden = shape === 'round' || !followDirection;
    $('brush-follow-offset-control').hidden = shape === 'round' || !followDirection;
    const offsetLabel = `${rotationOffset > 0 ? '+' : ''}${rotationOffset}`;
    $('brush-follow-offset-value').value = `${offsetLabel}°`;
    followOffsetInput.setAttribute('aria-valuetext', t`${offsetLabel} Grad`);
    $('brush-follow-distance-value').value = followDistance;
    followDistanceInput.setAttribute('aria-valuetext', t`${followDistance} Karteneinheiten`);
    rotationInput.disabled = randomRotation;
    $('brush-rotation-value').value = `${rotation}°`;
    rotationInput.setAttribute('aria-valuetext', t`${rotation} Grad`);
    $('brush-contrast-value').value = `${contrast} %`;
    contrastInput.setAttribute('aria-valuetext', t`${contrast} Prozent`);
  }

  function updateBrushShape() {
    showBrushShape();
    updateBrushPreview();
    try {
      localStorage.setItem(brushShapeKey, JSON.stringify(activeBrushShape()));
    } catch {
      // The selected shape stays available during this session.
    }
  }
  shapeInput.addEventListener('change', updateBrushShape);
  rotationInput.addEventListener('input', updateBrushShape);
  followOffsetInput.addEventListener('input', updateBrushShape);
  for (const [mode, other] of [[randomRotationInput, followDirectionInput], [followDirectionInput, randomRotationInput]]) {
    mode.addEventListener('change', () => {
      if (mode.checked) other.checked = false;
      nextBrushRotation = null;
      resetBrushHeading();
      updateBrushShape();
    });
  }
  followDistanceInput.addEventListener('input', () => {
    resetBrushHeading(terrainBrushPreviewPoint);
    updateBrushShape();
  });
  contrastInput.addEventListener('input', updateBrushShape);
  const brushShapeImport = $('import-brush-shape');
  const brushShapeFile = $('brush-shape-file');
  brushShapeImport.addEventListener('click', () => brushShapeFile.click());
  brushShapeFile.addEventListener('change', async () => {
    const file = brushShapeFile.files[0];
    brushShapeFile.value = '';
    if (!file || brushShapeImport.disabled) return;
    brushShapeImport.disabled = true;
    try {
      const profile = await readBrushPng(file);
      const id = `png-${crypto.randomUUID()}`;
      let persisted = false;
      try {
        const library = await projectDraft(projectDb, previous => ({ ...previous, [id]: profile }), BRUSH_LIBRARY_KEY);
        Object.assign(brushProfiles, library);
        persisted = true;
      } catch {
        brushProfiles[id] = profile;
      }
      showImportedBrushes();
      shapeInput.value = id;
      updateBrushShape();
      status(persisted ? t`Pinselform importiert · ${profile.label}` :
        t('Pinselform importiert. Der Browser konnte sie nur für diese Sitzung behalten.'), !persisted);
    } catch (error) {
      status(error.message || t('Die Pinselform konnte nicht importiert werden.'), true);
    } finally {
      brushShapeImport.disabled = false;
    }
  });
  showBrushShape();
  $('undo-terrain').addEventListener('click', undoTerrain);
  $('view-mode').addEventListener('click', () => {
    topDown = !topDown;
    view.setView(topDown);
    updateTools();
  });
  $('reset-view').addEventListener('click', () => view.setView(topDown));
  list.addEventListener('click', event => {
    const button = event.target.closest('button[data-id]');
    if (button && !gesture) select({ kind: panelKind, id: Number(button.dataset.id) });
  });
  $('remove-spot').addEventListener('click', remove);
  for (const mode of featureModes) {
    $(`feature-${mode}-mode`).addEventListener('click', () => {
      if (gesture) return;
      featureMode = mode;
      updateTools();
    });
  }
  for (const input of [featureBrushRadius, featureBrushDensity, featureEraserRadius]) {
    input.addEventListener('input', () => { $(`${input.id}-value`).value = rangeValue(input); });
  }
  featureEraserScope.addEventListener('change', updateTools);
  featureBrushRandom.addEventListener('change', () => {
    placementRotation.disabled = featureMode === 'brush' && featureBrushRandom.checked;
  });
  $('undo-feature-brush').addEventListener('click', () => {
    if (terrainUndo.at(-1)?.brush === 'feature') undoTerrain();
  });
  $('undo-feature-eraser').addEventListener('click', () => {
    if (terrainUndo.at(-1)?.brush === 'erase-feature') undoTerrain();
  });
  featureCategory.addEventListener('change', () => showFeatureTypes());
  featureType.addEventListener('change', () => {
    cancelPreview();
    showFeatureExtent();
  });
  addFeatureBrushType.addEventListener('click', () => {
    if (mapEditing() || !featureType.value) return;
    const nextType = featureType.options[featureType.selectedIndex + 1]?.value;
    featureBrushTypes.add(featureType.value);
    const currentCategory = featureCategory.selectedIndex;
    const categoryCount = metadata.featureCatalog.length;
    for (let offset = 0; offset < categoryCount; offset++) {
      const category = (currentCategory + offset) % categoryCount;
      if (!availableFeatureTypes(category).length) continue;
      featureCategory.selectedIndex = category;
      break;
    }
    showFeatureTypes(nextType);
    saveFeatureMix();
    if (addFeatureBrushType.disabled) featureCategory.focus();
  });
  featureBrushTypeList.addEventListener('click', event => {
    const button = event.target.closest('button[data-type]');
    if (!button || gesture) return;
    featureBrushTypes.delete(button.dataset.type);
    showFeatureTypes(featureType.value);
    saveFeatureMix();
    if (addFeatureBrushType.disabled) featureCategory.focus();
    else addFeatureBrushType.focus();
  });
  placementRotation.addEventListener('change', () => { placementRotation.value = featureHeading(); });
  featureDisplay.addEventListener('change', () => {
    view.setFeatureDisplay(featureDisplay.value === 'models');
    showFeatureExtent();
    try {
      localStorage.setItem(featureViewKey, featureDisplay.value);
    } catch {
      // The active view remains available for this session.
    }
  });
  $('position-form').addEventListener('input', ({ target }) => {
    if (target === spotTarget || target === spotStrength) metalEditField = target === spotTarget ? 'yield' : 'strength';
    showSpotYield();
  });
  $('position-form').addEventListener('submit', event => {
    event.preventDefault();
    if (selected !== null && !gesture) {
      const { kind } = selected;
      const x = elements['spot-x'].valueAsNumber, z = elements['spot-z'].valueAsNumber;
      const current = markerPosition(selected);
      const center = kind === 'feature' && current?.x === x && current.z === z ? { x, z } : snapped(kind, x, z);
      if (kind === 'metal' && metalEditField) {
        if (metalEditField === 'yield') {
          showSpotYield();
          if (!spotTarget.reportValidity()) return;
        }
        const positions = metalEditPositions(markerPosition(selected), center);
        if (!positions) {
          status(t('Mindestens eine Zielposition ist belegt oder liegt außerhalb der Karte.'), true);
          updateSelection();
          return;
        }
        const request = metalEditField === 'yield' ? { target: readYieldTarget() } : { strength: spotStrength.valueAsNumber };
        if (applyMetalValues(positions, request)) {
          fullDraft = true;
          persist();
          renderMarkers();
          const field = request.target === undefined ? t('Metallstärke') : t('T1-Zielertrag');
          status(positions.length > 1 ? t`${field} für ${positions.length} Metallspots gesetzt.` : t`${field} gesetzt.`);
          return;
        }
      } else {
        move(selected, center, kind === 'feature' ? featureRotation.valueAsNumber % 360 : undefined);
      }
      updateSelection();
    }
  });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (gesture?.featurePlacement || gesture?.ramp || gesture?.spline)) {
      event.preventDefault();
      const { pointer } = gesture;
      cancelGesture({ pointerId: pointer });
      if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
      return;
    }
    if (gesture || projecting || resizeDialog.open || mirrorDialog.open || mapInfoDialog.open || newMapDialog.open ||
        barSettingsDialog.open || textureCreator.open || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement ||
        event.target instanceof Element && event.target.closest('#brush-shape')) return;
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === 'z' && tool === 'spline') {
      event.preventDefault();
      undoSpline();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === 'z' &&
        (BRUSHES[tool] || tool === 'model' || tool === 'ramp' || isMaskBrush(terrainUndo.at(-1)?.brush) ||
          ['feature', 'place-feature', 'place-metal', 'place-start', 'erase-feature', 'height-range', 'mirror', 'map-image', 'update-texture', 'mex-texture', 'replace-texture-mask', 'ramp', 'spline', 'terrain-texture'].includes(terrainUndo.at(-1)?.brush)) && (terrainUndo.length || textureBakeQueue.length)) {
      event.preventDefault();
      undoTerrain();
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const shortcut = { m: 'place', s: 'start', f: 'feature', v: 'select', t: 'texture', 1: 'raise', 2: 'lower', 3: 'smooth', 4: 'level', 5: 'ramp', 6: 'spline' }[key];
    if (shortcut) setTool(shortcut);
    if (event.key === 'Escape') {
      if (tool === 'level' && pickingLevel) {
        pickingLevel = false;
        showLevelBrush();
        return;
      }
      if (tool === 'model') {
        if (view.projectionDragging) return;
        modelTool.discard();
        activateTool('select');
      } else setTool('select');
      select(null);
    }
    if (event.key === 'Delete' && tool === 'spline') {
      event.preventDefault();
      if (!event.repeat) deleteSplineKnot();
    } else if (event.key === 'Delete' && tool !== 'model' && tool !== 'texture' && tool !== 'map-image') remove();
  });

  async function encodeAutomaticPaint(paint) {
    if (!paint?.mask.some(Boolean)) return null;
    const files = [];
    const mask = encodeBytes(paint.mask), base = encodeTexture(colors);
    const layers = await Promise.all(paint.layers.map(async layer => {
      if (!layer) return null;
      const { source, period, rotation } = layer;
      const canvas = document.createElement('canvas');
      canvas.width = source.width;
      canvas.height = source.height;
      canvas.getContext('2d').putImageData(new ImageData(source.pixels, source.width, source.height), 0, 0);
      const file = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!file) throw new Error(t('Eine automatische Textur konnte nicht für den Export vorbereitet werden.'));
      return { file, period, rotation };
    }));
    const encodedLayers = layers.map(layer => {
      if (!layer) return null;
      files.push(layer.file);
      return { length: layer.file.size, period: layer.period, rotation: layer.rotation };
    });
    return { files, metadata: { layers: encodedLayers, mask, base } };
  }

  exportButton.addEventListener('click', async () => {
    if (exporting || projecting || mapEditing() || view.mapImageDragging) return;
    if (finishWaterAdjustment()) persistMapSettings();
    if (terrainFrame) {
      cancelAnimationFrame(terrainFrame);
      renderTerrain();
    }
    exporting = true;
    exportButton.disabled = true;
    exportButton.querySelector('span').textContent = t('Export läuft …');
    status(t('Die Karte wird für BAR gepackt.'));
    try {
      const placementResampled = placementOps?.some(operation => ['ring', 'axis', 'point'].includes(operation.kind));
      const imageOperations = mapImage ? mapImageOperations() : [];
      const finePaint = Array.from(groundTiles);
      const projectRecipes = textureRecipes(customTextures);
      const automatic = [
        slopeRock.enabled && slopeRock.material, beach.enabled && beach.material,
        beach.enabled && beach.seabedEnabled && beach.seabedMaterial, mexTexture.enabled && mexTexture.material,
      ].some(id => id && Object.hasOwn(projectRecipes, id));
      const weights = detailExport || automatic ? surfaceDetailMask() : null;
      const recipes = portableTextureRecipes(projectRecipes, weights);
      const grain = !mapImage && baseGrain;
      if (finePaint.length || grain || automaticPaint) refreshGroundPaint();
      const automaticExport = await encodeAutomaticPaint(automaticPaint);
      const binary = Boolean(mapImage || finePaint.length || automaticExport);
      const placements = featurePlacements();
      const newFeatures = placements.filter(point => point.nativeSource === undefined && point.luaSource === undefined);
      const metadata = JSON.stringify({
          size: [map.width, map.depth], starts: map.starts, textureSource: map.textureSource,
          ...(Object.keys(recipes).length && { textureLibrary: recipes }),
          metalSpots: coordinates(), heightmap: newMap || editedHeightmap || contentChanged() ? encodeHeights(heights) : null,
          ...((newMap || heightRangeChanged()) && { heightRange: [map.minHeight, map.maxHeight] }),
          ...(Object.keys(mapText).length && { mapText }),
          ...(Object.keys(mapResources).length && { mapResources }),
          ...(spots.some(spot => spot.strength != null) && { metalStrengths: spots.map(spot => spot.strength ?? null) }),
          ...(newFeatures.length && { features: newFeatures }),
          ...(nativeArchiveFeatures.length && { nativeFeatures: placements.filter(point => point.nativeSource !== undefined) }),
          ...(luaArchiveFeatures.length && { luaFeatures: placements.filter(point => point.luaSource !== undefined) }),
          texture: newMap || editedTexture || slopeRock.enabled || beach.enabled || (mexTexture.enabled && spots.length) || textureTiles || mapImage || placementResampled || detailExport && detailTiles.size || finePaint.length ? encodeTexture(surfaceColors) : null, waterLevel,
          ...(detailExport && exportDetails(weights)),
          ...(automaticExport && { automaticPaint: automaticExport.metadata, imageBytes: mapImage?.file.size ?? 0 }),
          ...(grain && { baseGrain: { size: grain.size, pixels: encodeBytes(grain.pixels), mask: encodeBytes(baseGrainMask) } }),
          ...(finePaint.length && {
            paintTiles: finePaint.map(([key]) => groundTilePosition(key)),
            ...(!automaticExport && { paintBase: encodeTexture(colors), paintOpacity: encodeBytes(groundOpacity) }),
            imageBytes: mapImage?.file.size ?? 0,
          }),
          ...(mapImage && {
            mapImage: { size: mapImage.size, operations: imageOperations, fit: mapImage.fit },
            ...(mapImage.rawColors && { mapImageUnderlay: encodeTexture(imageUnderlay()) }),
            ...((editedTexture || slopeRock.enabled || beach.enabled || (mexTexture.enabled && spots.length) ||
              imageOperations.some(operation => ['ring', 'axis', 'point'].includes(operation.kind))) && { mapImageBase: encodeTexture(mapImage.colors) }),
          }),
          ...(newMap && { newMap: true, mapText: { ...originalMapText, ...mapText }, mapSetup: newMap.mapSetup }),
          ...(importId && {
            importId, metalSources: spots.map(spot => spot.source), metalFlips: spots.map(spot => spot.flips ?? 0),
            contentSource: map.contentSource, ...(textureTiles && { textureTiles: Array.from(textureTiles) }),
            ...(placementOps && { placementOps }),
          }),
      });
      const response = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
        body: binary ? new Blob([metadata, '\n', ...(mapImage ? [mapImage.file] : []),
          ...finePaint.map(([, tile]) => tile), ...(automaticExport?.files ?? [])]) : metadata,
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const filename = response.headers.get('Content-Disposition')?.match(/filename="([a-z0-9_.]+)"/i)?.[1] ?? 'kiesbecken.sd7';
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      const preview = response.headers.get('X-BAR-Map-Preview');
      const previewStatus = preview === 'available' ? t(' · BAR-Vorschau bereit') :
        preview === 'unavailable' ? t(' · BAR-Vorschau konnte lokal nicht gespeichert werden') : '';
      status(t`Download gestartet · ${filename}${previewStatus}`);
    } catch (error) {
      status(error.message || t('Der SD7-Export ist fehlgeschlagen.'), true);
    } finally {
      exporting = false;
      exportButton.disabled = false;
      exportButton.querySelector('span').textContent = t('SD7 exportieren');
    }
  });

  widthInput.max = depthInput.max = map.maxSize;
  showMapText();
  showDimensions();
  showMapImage();
  $('canvas-message').hidden = true;
  $('compass').hidden = false;
  exportButton.disabled = false;
  importMapImage.disabled = false;
  $('resize-map').disabled = false;
  $('edit-map-info').disabled = false;
  setupNewMapDialog(defaults, projectDb, () => !mapEditing() && !exporting && !resizing && !projecting, status);
  $('mirror-map').disabled = false;
  if (liveMirror) {
    mirrorMode.value = liveMirror.mode;
    if (liveMirror.mode === 'ring') ringCountInput.value = liveMirror.count;
    if (liveMirror.mode === 'axis' || liveMirror.mode === 'point') setRangeValue(mirrorAngle, liveMirror.angle);
  }
  showLiveMirror();
  $('mirror-boxes-option').hidden = !importId;
  mirrorStarts.disabled = !canEditStarts;
  $('live-mirror-start').disabled = !canEditStarts;
  if (!canEditStarts) mirrorStarts.checked = false;
  heightRangeButton.disabled = !canEditHeights;
  if (!canEditHeights) heightRangeButton.title = t('Diese Karte lädt ihre Höhengrenzen per Lua.');
  if (!canEditStarts) {
    $('start-tool').disabled = true;
    $('start-tool').title = t('Diese Karte lädt ihre Startpositionen per Lua.');
  }
  if (!canEditHeights) {
    for (const id of ['raise-tool', 'lower-tool', 'smooth-tool', 'level-tool', 'ramp-tool', 'spline-tool', 'model-tool', 'water-settings-toggle']) {
      $(id).disabled = true;
      $(id).title = t('Diese Karte hat keinen festen, bearbeitbaren Höhenbereich.');
    }
  }
  showFeatureMix();
  updateTools();
  renderMarkers();
  prepareLanguageChange = async () => {
    if (mapEditing() || exporting || resizing || projecting || modelTool.isLoading) {
      status(t('Warte, bis die aktuelle Kartenbearbeitung abgeschlossen ist.'), true);
      return false;
    }
    if (modelTool.hasTransientModel && !window.confirm(t('Der Sprachwechsel lädt den Editor neu. Das geladene Projektionsmodell muss danach erneut geöffnet werden.'))) {
      return false;
    }
    return !fullDraft || await saveProject();
  };
}

init().catch(error => {
  $('canvas-message').textContent = error.message || t('Die Karte konnte nicht geladen werden.');
  status(t('Der Editor konnte nicht vollständig geladen werden.'), true);
});
