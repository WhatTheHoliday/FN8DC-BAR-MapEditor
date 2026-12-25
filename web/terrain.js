import { locale, t } from './i18n.js';
import { GROUND_TILE, groundTilePosition } from '/ground-paint.js';
import { CUSTOM_DETAIL_SIZE, DEFAULT_CUSTOM_DETAIL_PERIOD, DEFAULT_CUSTOM_DETAIL_STRENGTH } from '/texture.js';
import { symmetryPoint } from '/mirror.js';
import * as THREE from 'three';
import { OrbitControls } from '/vendor/OrbitControls.js';
import { TransformControls } from '/vendor/TransformControls.js';
import { createFeatureModels } from '/feature-models.js';
import { MEX_CHECKS } from '/mex-check.js';
import { combineBounds } from '/brush.js';
import { terrainShapeLines } from '/terrain-shapes.js';
import { MAX_RING_PLAYERS } from '/mirror.js';
import { footprintSampler, movementCell, MOVEMENT_COLORS } from '/movement.js';

const HEIGHT_SCALE = 1.65;
const METAL_MARKER_SIZE = 68;
const SELECTED_METAL_MARKER_SIZE = 78;

// Distant mirror copies invalidate separate rows in the packed GPU textures.
function rasterRows(bounds, depth) {
  if (!bounds) return Array.from({ length: depth }, (_, z) => z);
  const rows = new Set();
  for (const { z0, z1 } of Array.isArray(bounds) ? bounds : [bounds]) {
    for (let z = Math.max(0, z0); z <= Math.min(depth - 1, z1); z++) rows.add(z);
  }
  return [...rows];
}

const fullRasterUploads = new WeakSet();
function useRowUploads(texture, bounds, rowCount, depth) {
  if (fullRasterUploads.has(texture)) return false;
  if (bounds && rowCount <= Math.max(64, depth / 2)) return true;
  // Keep the full upload if another region changes before the renderer runs.
  texture.clearUpdateRanges();
  fullRasterUploads.add(texture);
  texture.onUpdate = () => fullRasterUploads.delete(texture);
  return false;
}

function makeWater() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const pixels = ctx.createImageData(size, size);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const u = x * 2 * Math.PI / size, v = z * 2 * Math.PI / size;
      const wave = Math.sin(2 * u + 5 * v + 1.1 * Math.sin(u - v));
      const light = 7 * wave + 7 * Math.max(0, Math.sin(5 * u - 3 * v)) ** 4;
      const offset = (z * size + x) * 4;
      pixels.data[offset] = 52 + light;
      pixels.data[offset + 1] = 153 + light;
      pixels.data[offset + 2] = 193 + light;
      pixels.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: .63,
    depthWrite: false, depthFunc: THREE.LessDepth, side: THREE.DoubleSide });
  const water = new THREE.Mesh(geometry, material);
  water.renderOrder = 1;
  water.visible = false;
  return water;
}

function makeMarker(color, label = '', selected = false) {
  const icon = document.createElement('canvas');
  icon.width = icon.height = 96;
  const ctx = icon.getContext('2d');
  ctx.translate(48, 48);
  ctx.shadowColor = '#111a15';
  ctx.shadowBlur = 12;
  const points = label ? [[0, -34], [34, 0], [0, 34], [-34, 0]] :
    [[0, -35], [30, -18], [30, 18], [0, 35], [-30, 18], [-30, -18]];
  ctx.beginPath();
  points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
  ctx.closePath();
  if (label) {
    ctx.fillStyle = selected ? color : '#18201b';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = selected ? 8 : 6;
    ctx.strokeStyle = selected ? '#fff1cb' : color;
    ctx.stroke();
    ctx.fillStyle = selected ? '#362815' : color;
    ctx.font = `bold ${label.length > 2 ? 22 : 34}px Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, 1);
  } else {
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#18201b';
    ctx.lineWidth = selected ? 11 : 9;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = selected ? '#fff1cb' : color;
    ctx.lineWidth = selected ? 7 : 5;
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(icon);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, alphaTest: .14 });
}

function makeMetalLabel({ strength, estimate, mex }) {
  const image = document.createElement('canvas');
  image.height = 72;
  const ctx = image.getContext('2d');
  const strengthFont = '650 44px Consolas, monospace';
  const rateFont = '600 41px Segoe UI, sans-serif';
  const rate = `≈ ${estimate} M/s`;
  const check = MEX_CHECKS[mex] ?? MEX_CHECKS.pending;
  const badge = `Mex ${check.icon}`;
  ctx.font = strengthFont;
  const divider = Math.ceil(ctx.measureText(String(strength)).width) + 34;
  ctx.font = rateFont;
  const badgeDivider = divider + Math.ceil(ctx.measureText(rate).width) + 34;
  image.width = badgeDivider + Math.ceil(ctx.measureText(badge).width) + 34;
  ctx.beginPath();
  ctx.roundRect(5, 5, image.width - 10, 62, 18);
  ctx.fillStyle = '#171d19';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#ca9253';
  ctx.stroke();
  ctx.font = strengthFont;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffe1a3';
  ctx.fillText(String(strength), 20, 38);
  ctx.fillStyle = '#657067';
  ctx.fillRect(divider, 19, 3, 34);
  ctx.fillRect(badgeDivider, 19, 3, 34);
  ctx.font = rateFont;
  ctx.fillStyle = '#eef4e9';
  ctx.fillText(rate, divider + 15, 38);
  ctx.fillStyle = { ok: '#a5e8bc', review: '#ffcb82', blocked: '#ffab9d' }[check.level];
  ctx.fillText(badge, badgeDivider + 15, 38);
  const texture = new THREE.CanvasTexture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  return new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, alphaTest: .14 });
}

let standardDetailTile;

function groundPaintPreview(map, empty) {
  const columns = map.worldX / GROUND_TILE, rows = map.worldZ / GROUND_TILE;
  const tintSlotOffset = 0x10000;
  const uniforms = {
    editorPaintOn: { value: false },
    editorBrushTintOn: { value: false },
    editorBrushTint: { value: new THREE.Vector3() },
    editorBaseGrainOn: { value: false },
    editorBaseGrain: { value: empty },
    editorAutomaticOn: { value: false },
    editorShapePaintOn: { value: false },
    editorTextureStrokeMode: { value: 0 },
    editorAutomaticAtlas: { value: empty },
    editorAutomaticRects: { value: Array.from({ length: 6 }, () => new THREE.Vector4()) },
    editorAutomaticTransforms: { value: Array.from({ length: 6 }, () => new THREE.Vector4()) },
    editorAutomaticPreview: { value: new THREE.Vector4(-1, -1, -1, -1) },
    editorWaterPreviewOn: { value: false },
    editorWaterElevation: { value: 0 },
    editorWaterHeight: { value: new THREE.Vector3(map.minHeight, (map.maxHeight - map.minHeight) / 65535, map.heightStep) },
    editorWaterShore: { value: new THREE.Vector4() },
    editorWaterLimits: { value: new THREE.Vector4() },
    editorSculptPreviewOn: { value: false },
    editorSculptRock: { value: new THREE.Vector4() },
    editorSculptBeachSlope: { value: new THREE.Vector2() },
    editorBaseGrainSize: { value: 1 },
    editorPaintIndex: { value: empty },
    editorPaintAtlas: { value: empty },
    editorPaintBase: { value: empty },
    editorPaintGrid: { value: new THREE.Vector2(columns, rows) },
    editorPaintSide: { value: 1 },
    editorPaintTile: { value: GROUND_TILE },
  };
  let lookup, atlas, base, slots, free, nextSlot, side, tileSize;
  let grainTexture, automaticAtlas, automaticSources = [];
  let sculptSource = null;

  function setWaterRules(rule, low, high) {
    uniforms.editorWaterShore.value.set(rule.land, rule.water, rule.transition, rule.strength / 100);
    uniforms.editorWaterLimits.value.set(low, high, rule.maxHeight ?? map.maxHeight - map.minHeight,
      rule.maxHeight == null ? 0 : Math.min(rule.maxHeight, rule.transition));
  }

  function setSculptPreview(pixels, bounds, rules) {
    if (!base) return;
    uniforms.editorSculptPreviewOn.value = Boolean(rules);
    if (rules) {
      const { beach, slopeRock, waterLevel } = rules;
      uniforms.editorWaterElevation.value = waterLevel;
      setWaterRules(beach, map.minHeight, map.maxHeight);
      uniforms.editorWaterShore.value.w *= Number(beach.enabled);
      uniforms.editorSculptBeachSlope.value.set(beach.maxSlope, Math.min(beach.maxSlope, beach.slopeTransition));
      uniforms.editorSculptRock.value.set(slopeRock.min, slopeRock.max, slopeRock.transition, Number(slopeRock.enabled));
    }
    if (sculptSource !== pixels) bounds = null;
    sculptSource = pixels;
    updateBrushPlane(pixels, bounds, rules?.colors);
  }

  function updateBrushPlane(pixels, bounds, colors) {
    const changedRows = rasterRows(bounds, map.cellsZ);
    const partial = useRowUploads(base, bounds, changedRows.length, map.cellsZ);
    const stride = map.cellsX * 4;
    for (const z of changedRows) {
      const offset = (2 * (map.cellsZ + z) + 1) * stride;
      base.image.data.set(pixels.subarray(z * stride, (z + 1) * stride), offset);
      if (partial) base.addUpdateRange(offset, stride);
      if (colors) {
        const row = z * stride * 2;
        const data = base.image.data;
        for (let i = 0; i < stride; i += 4) {
          const source = z * stride + i;
          data[row + i] = colors[source];
          data[row + i + 1] = colors[source + 1];
          data[row + i + 2] = colors[source + 2];
        }
        if (partial) base.addUpdateRange(row, stride);
      }
    }
    base.needsUpdate = true;
  }

  function updateAutomaticAtlas(layers, maxSize) {
    const sources = layers.map(layer => layer?.source);
    // Keep an unused preview material cached when the four automatic layers match.
    if (sources.length > automaticSources.length || sources.some((source, i) => source !== automaticSources[i])) {
      const columns = layers.length > 4 ? 3 : 2;
      const limit = Math.floor(maxSize / columns);
      const sizes = sources.map(source => {
        if (!source) return [0, 0];
        const scale = Math.min(1, limit / Math.max(source.width, source.height));
        return [Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale))];
      });
      const widths = Array.from({ length: columns }, (_, x) => Math.max(sizes[x][0], sizes[x + columns][0]));
      const width = Math.max(1, widths.reduce((total, size) => total + size, 0));
      const row = Math.max(...sizes.slice(0, columns).map(size => size[1]));
      const height = Math.max(1, row + Math.max(...sizes.slice(columns).map(size => size[1])));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      for (const [i, source] of sources.entries()) {
        const [w, h] = sizes[i];
        const x = widths.slice(0, i % columns).reduce((total, size) => total + size, 0);
        const z = i < columns ? 0 : row;
        uniforms.editorAutomaticRects.value[i].set(x / width, z / height, w / width, h / height);
        if (!source) continue;
        const tile = document.createElement('canvas');
        tile.width = source.width;
        tile.height = source.height;
        tile.getContext('2d').putImageData(new ImageData(source.pixels, source.width, source.height), 0, 0);
        context.drawImage(tile, x, z, w, h);
      }
      automaticAtlas?.dispose();
      automaticAtlas = new THREE.CanvasTexture(canvas);
      automaticAtlas.flipY = false;
      automaticAtlas.generateMipmaps = false;
      automaticAtlas.minFilter = automaticAtlas.magFilter = THREE.NearestFilter;
      uniforms.editorAutomaticAtlas.value = automaticAtlas;
      automaticSources = sources;
    }
    for (const [i, layer] of layers.entries()) {
      if (!layer) continue;
      const { source, rotation, period } = layer;
      const angle = THREE.MathUtils.degToRad(rotation);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const density = Math.max(source.width, source.height) / period;
      uniforms.editorAutomaticTransforms.value[i].set(cos * density / source.width, sin * density / source.width,
        -sin * density / source.height, cos * density / source.height);
    }
  }

  function set(tiles, colors, coverage, dirty, bounds, maxSize, grain, grainMask, automatic, tint, shape, water) {
    uniforms.editorPaintOn.value = tiles.size > 0;
    uniforms.editorBaseGrainOn.value = Boolean(grain && grainMask);
    uniforms.editorAutomaticOn.value = Boolean(automatic);
    uniforms.editorShapePaintOn.value = Boolean(shape);
    uniforms.editorBrushTintOn.value = Boolean(tint?.tiles.size);
    if (water) {
      const { rule, low, high } = water;
      uniforms.editorWaterPreviewOn.value = true;
      setWaterRules(rule, low, high);
    }
    if (water || shape) sculptSource = null;
    if (!tiles.size && !uniforms.editorBaseGrainOn.value && !automatic && !shape && !uniforms.editorBrushTintOn.value) return;
    if (automatic || shape) {
      const layers = automatic?.layers ?? [null, null, null, null];
      updateAutomaticAtlas(shape ? [...layers, ...shape.layers] : layers, maxSize);
    }
    if (!base) {
      base = new THREE.DataTexture(new Uint8Array(colors.length * 4), map.cellsX * 2, map.cellsZ * 2);
      base.minFilter = base.magFilter = THREE.LinearFilter;
      uniforms.editorPaintBase.value = base;
      bounds = null;
    }
    const changedRows = rasterRows(bounds, map.cellsZ);
    const data = base.image.data, stride = map.cellsX * 4, packedStride = stride * 2;
    const partial = useRowUploads(base, bounds, changedRows.length, map.cellsZ);
    for (const z of changedRows) {
      const at = z * stride, row = z * packedStride, maskRow = (map.cellsZ + z) * packedStride;
      data.set(colors.subarray(at, at + stride), row);
      const reference = automatic?.surface ?? shape?.surface;
      if (reference) data.set(reference.subarray(at, at + stride), row + stride);
      if (automatic?.mask) data.set(automatic.mask.subarray(at, at + stride), maskRow);
      else if (automatic) data.fill(0, maskRow, maskRow + stride);
      // The water and shape previews occupy the same plane and are never active together.
      const preview = water?.pixels ?? shape?.mask;
      if (preview) data.set(preview.subarray(at, at + stride), maskRow + stride);
      for (let x = 0; x < map.cellsX; x++) {
        const i = at / 4 + x;
        data[row + x * 4 + 3] = coverage?.[i] ?? 0;
        data[row + stride + x * 4 + 3] = grainMask?.[i] ?? 0;
      }
      if (partial) {
        base.addUpdateRange(row, packedStride);
        if (automatic) base.addUpdateRange(maskRow, stride);
        if (preview) base.addUpdateRange(maskRow + stride, stride);
      }
    }
    base.needsUpdate = true;

    if (uniforms.editorBaseGrainOn.value) {
      if (!grainTexture) {
        grainTexture = new THREE.DataTexture(grain.pixels, grain.size, grain.size, THREE.RedFormat);
        grainTexture.wrapS = grainTexture.wrapT = THREE.RepeatWrapping;
        grainTexture.generateMipmaps = true;
        grainTexture.minFilter = THREE.LinearMipmapLinearFilter;
        grainTexture.magFilter = THREE.LinearFilter;
        grainTexture.needsUpdate = true;
        uniforms.editorBaseGrain.value = grainTexture;
        uniforms.editorBaseGrainSize.value = grain.size;
      }
    }
    const atlasTiles = tint?.tiles.size ? new Map(tiles) : tiles;
    const tintKeys = [];
    if (tint?.tiles.size) {
      uniforms.editorBrushTint.value.fromArray(tint.color);
      for (const [key, tile] of tint.tiles) {
        const slot = tintSlotOffset + key;
        atlasTiles.set(slot, tile);
        tintKeys.push(slot);
      }
    }
    if (!atlasTiles.size) return;

    const missing = !slots || [...atlasTiles.keys()].some(key => !slots.has(key));
    const removed = slots ? [...slots.keys()].filter(key => !atlasTiles.has(key)) : [];
    // Keep an atlas slot for each painted tile. Reduce only the display sampling if
    // an extensive painted area exceeds the GPU's texture dimensions.
    let rebuilt = false;
    if (!atlas || atlasTiles.size > side ** 2) {
      atlas?.dispose();
      lookup?.dispose();
      const capacity = columns * rows + tintKeys.length;
      side = Math.min(Math.ceil(Math.sqrt(capacity)), 2 ** Math.ceil(Math.log2(Math.sqrt(atlasTiles.size))));
      tileSize = Math.min(GROUND_TILE, 2 ** Math.floor(Math.log2(maxSize / side)));
      const size = side * tileSize;
      atlas = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size);
      lookup = new THREE.DataTexture(new Uint8Array(columns * rows * 4), columns, rows);
      slots = new Map();
      free = [];
      nextSlot = 1;
      uniforms.editorPaintAtlas.value = atlas;
      uniforms.editorPaintIndex.value = lookup;
      uniforms.editorPaintSide.value = side;
      uniforms.editorPaintTile.value = tileSize;
      rebuilt = true;
    }
    // The lookup holds the ground tile in RG and the optional brush tint tile in BA.
    function lookupOffset(key) {
      const tintTile = key >= tintSlotOffset;
      const [x, z] = groundTilePosition(tintTile ? key - tintSlotOffset : key);
      return (z * columns + x) * 4 + (tintTile ? 2 : 0);
    }
    if (!rebuilt) for (const key of removed) {
      const offset = lookupOffset(key);
      lookup.image.data.fill(0, offset, offset + 2);
      free.push(slots.get(key));
      slots.delete(key);
    }
    const added = [];
    if (missing || rebuilt) {
      for (const key of atlasTiles.keys()) {
        if (slots.has(key)) continue;
        const slot = free.pop() ?? nextSlot++;
        slots.set(key, slot);
        added.push(key);
        lookup.image.data.set([slot & 255, slot >> 8], lookupOffset(key));
      }
    }
    if (removed.length || added.length || rebuilt) lookup.needsUpdate = true;
    const updated = rebuilt || !dirty ? atlasTiles.keys() : new Set([...dirty, ...added, ...tintKeys]);
    let uploaded = false;
    const atlasWidth = side * tileSize, hop = GROUND_TILE / tileSize;
    for (const key of updated) {
      const tile = atlasTiles.get(key);
      if (!tile) continue;
      uploaded = true;
      const slot = slots.get(key) - 1;
      const left = slot % side * tileSize, top = Math.floor(slot / side) * tileSize;
      for (let z = 0; z < tileSize; z++) {
        const offset = ((top + z) * atlasWidth + left) * 4;
        const source = z * hop * GROUND_TILE * 4;
        if (hop === 1) atlas.image.data.set(tile.subarray(source, source + tileSize * 4), offset);
        else for (let x = 0; x < tileSize; x++) {
          const pixel = source + x * hop * 4;
          atlas.image.data.set(tile.subarray(pixel, pixel + 4), offset + x * 4);
        }
        if (!rebuilt) atlas.addUpdateRange(offset, tileSize * 4);
      }
    }
    if (uploaded) atlas.needsUpdate = true;
  }
  return { uniforms, set, setSculptPreview, setTextureStroke(pixels, bounds, layer, automatic, maxSize) {
    if (layer) updateAutomaticAtlas([...(automatic?.layers ?? [null, null, null, null]), layer, null], maxSize);
    uniforms.editorShapePaintOn.value = false;
    uniforms.editorTextureStrokeMode.value = layer ? 1 : 2;
    if (bounds.length) updateBrushPlane(pixels, bounds);
  }, clearTextureStroke() {
    uniforms.editorTextureStrokeMode.value = 0;
  }, setWaterLevel(level) {
    uniforms.editorWaterElevation.value = level;
  }, clearWaterPreview() {
    if (!uniforms.editorWaterPreviewOn.value) return false;
    uniforms.editorWaterPreviewOn.value = false;
    return true;
  }, setPreview(bounds) {
    uniforms.editorAutomaticPreview.value.set(
      bounds ? bounds.x0 / map.cellsX : -1, bounds ? bounds.z0 / map.cellsZ : -1,
      bounds ? (bounds.x1 + 1) / map.cellsX : -1, bounds ? (bounds.z1 + 1) / map.cellsZ : -1,
    );
  }, dispose() {
    for (const texture of [lookup, atlas, base, grainTexture, automaticAtlas]) texture?.dispose();
  } };
}

function terrainImagePreview(map, empty) {
  const { cellsX, cellsZ } = map;
  const emptyTiles = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  emptyTiles.needsUpdate = true;
  const uniforms = {
    editorFullImageOn: { value: false },
    editorFullImage: { value: empty },
    editorFullImageTiles: { value: emptyTiles },
    editorFullImageMoreTiles: { value: emptyTiles },
    editorFullImageTileSplit: { value: 0 },
    editorFullImageGrid: { value: new THREE.Vector4() },
    editorImageReference: { value: empty },
    editorImageOperations: { value: empty },
    editorImageOperationCount: { value: 0 },
    editorImageFrame: { value: new THREE.Vector2() },
    editorImageFitted: { value: new THREE.Vector2() },
  };
  let originals = [];
  let reference, operations, previousUnderlay, previousProjection, previousImage;

  function clear() {
    for (const texture of [...originals, reference, operations]) texture?.dispose();
    originals = [];
    reference = operations = previousUnderlay = previousProjection = previousImage = null;
    uniforms.editorFullImageOn.value = false;
    uniforms.editorFullImageTiles.value = uniforms.editorFullImageMoreTiles.value = emptyTiles;
    uniforms.editorFullImage.value = uniforms.editorImageReference.value = uniforms.editorImageOperations.value = empty;
  }

  function set(renderer, image, projection, unpainted, underlay, colors, coverage, bounds, automatic) {
    if (!image) {
      clear();
      return;
    }
    if (previousImage !== image) {
      previousImage = image;
      for (const texture of originals) texture.dispose();
      if (image.tiles) {
        const edge = image.tileSize + 2;
        originals = image.tiles.map(({ data, layers }) => {
          const texture = new THREE.DataArrayTexture(data, edge, edge, layers);
          for (let layer = 0; layer < layers; layer++) texture.addLayerUpdate(layer);
          return texture;
        });
        uniforms.editorFullImageTiles.value = originals[0];
        uniforms.editorFullImageMoreTiles.value = originals[1] ?? emptyTiles;
        uniforms.editorFullImageTileSplit.value = image.tiles[0].layers;
        uniforms.editorFullImage.value = empty;
      } else {
        originals = [new THREE.Texture(image.bitmap)];
        uniforms.editorFullImage.value = originals[0];
        uniforms.editorFullImageTiles.value = uniforms.editorFullImageMoreTiles.value = emptyTiles;
      }
      uniforms.editorFullImageGrid.value.set(image.width, image.height, image.tileSize ?? 0, image.columns ?? 0);
      const gl = renderer.getContext();
      for (const texture of originals) {
        texture.flipY = false;
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.needsUpdate = true;
        renderer.initTexture(texture);
        if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) throw new Error(t('Das Kartenbild passt nicht in den Grafikspeicher.'));
      }
    }

    if (projection !== previousProjection) {
      previousProjection = projection;
      const { count, values, frame, fitted } = projection;
      uniforms.editorImageFrame.value.fromArray(frame);
      uniforms.editorImageFitted.value.fromArray(fitted);
      uniforms.editorImageOperationCount.value = count;
      if (count) {
        if (operations?.image.height !== count) {
          operations?.dispose();
          operations = new THREE.DataTexture(values.slice(), 2, count, THREE.RGBAFormat, THREE.FloatType);
          uniforms.editorImageOperations.value = operations;
        } else operations.image.data.set(values);
        operations.needsUpdate = true;
      }
    }

    // The left and right halves hold the reference and the underlay in one sampler.
    if (!reference) {
      reference = new THREE.DataTexture(new Uint8Array(colors.length * 2), cellsX * 2, cellsZ);
      reference.minFilter = reference.magFilter = THREE.LinearFilter;
      uniforms.editorImageReference.value = reference;
      bounds = null;
    }

    if (underlay !== previousUnderlay) {
      previousUnderlay = underlay;
      bounds = null;
    }
    const changedRows = rasterRows(bounds, cellsZ);
    const data = reference.image.data;
    const stride = cellsX * 4;
    for (const row of changedRows) {
      const start = row * stride;
      data.set(unpainted.subarray(start, start + stride), start * 2);
      if (!bounds) data.set(underlay.subarray(start, start + stride), start * 2 + stride);
      for (let i = start; i < start + stride; i += 4) {
        const unmodified = unpainted[i] === colors[i] && unpainted[i + 1] === colors[i + 1] && unpainted[i + 2] === colors[i + 2];
        data[start + i + 3] = unmodified ? automatic ? 255 : 255 - coverage[i / 4] : 0;
      }
    }
    if (useRowUploads(reference, bounds, changedRows.length, cellsZ)) {
      for (const row of changedRows) reference.addUpdateRange(row * stride * 2, stride);
    }
    reference.needsUpdate = true;
    uniforms.editorFullImageOn.value = true;
  }
  return { uniforms, set, dispose() {
    clear();
    emptyTiles.dispose();
  } };
}

function terrainDetailPreview(material, map) {
  const { cellsX, cellsZ, worldX, worldZ } = map;
  const empty = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  empty.needsUpdate = true;
  const neutral = new THREE.DataTexture(Uint8Array.of(128), 1, 1, THREE.RedFormat);
  neutral.needsUpdate = true;
  const groundPaint = groundPaintPreview(map, empty);
  const mapImage = terrainImagePreview(map, empty);
  const uniforms = {
    ...groundPaint.uniforms,
    ...mapImage.uniforms,
    editorDetailsOn: { value: false },
    editorDetailWorld: { value: new THREE.Vector2(worldX, worldZ) },
    editorDetailWeights: { value: empty },
    editorDetailTiles: { value: empty },
    editorCustomWeights: { value: empty },
    editorCustomAtlas: { value: neutral },
    editorCustomSettings: { value: empty },
    editorAtlasSize: { value: new THREE.Vector2(1, 1) },
    editorAtlasGrid: { value: new THREE.Vector2(1, 1) },
    editorAtlasColumns: { value: 1 },
  };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_pars_fragment>', `
      #include <map_pars_fragment>
      uniform bool editorDetailsOn, editorPaintOn, editorBaseGrainOn, editorFullImageOn;
      uniform sampler2D editorFullImage, editorImageReference, editorImageOperations;
      uniform highp sampler2DArray editorFullImageTiles, editorFullImageMoreTiles;
      uniform float editorFullImageTileSplit;
      uniform vec4 editorFullImageGrid;
      uniform int editorImageOperationCount;
      uniform vec2 editorImageFrame, editorImageFitted;
      uniform sampler2D editorPaintIndex, editorPaintAtlas, editorPaintBase;
      uniform bool editorBrushTintOn;
      uniform vec3 editorBrushTint;
      uniform sampler2D editorBaseGrain, editorAutomaticAtlas;
      uniform bool editorAutomaticOn, editorShapePaintOn, editorWaterPreviewOn;
      uniform int editorTextureStrokeMode;
      uniform bool editorSculptPreviewOn;
      uniform vec4 editorSculptRock;
      uniform vec2 editorSculptBeachSlope;
      uniform float editorWaterElevation;
      uniform vec3 editorWaterHeight;
      uniform vec4 editorWaterShore, editorWaterLimits;
      uniform vec4 editorAutomaticRects[6], editorAutomaticTransforms[6], editorAutomaticPreview;
      uniform vec2 editorPaintGrid;
      uniform float editorPaintSide, editorPaintTile, editorBaseGrainSize;
      uniform vec2 editorDetailWorld, editorAtlasSize, editorAtlasGrid;
      uniform sampler2D editorDetailWeights, editorDetailTiles, editorCustomWeights, editorCustomAtlas;
      uniform sampler2D editorCustomSettings;
      uniform float editorAtlasColumns;

      // The paint raster packs base, reference and four automation masks into one sampler.
      vec4 editorPaintPlane(vec2 uv, vec2 corner) {
        vec2 edge = 1.0 / vec2(textureSize(editorPaintBase, 0));
        return texture2D(editorPaintBase, (clamp(uv, edge, 1.0 - edge) + corner) * 0.5);
      }

      vec4 editorMaterialSample(int slot, vec2 world) {
        vec4 rect = editorAutomaticRects[slot];
        if (rect.z == 0.0) return vec4(0.0);
        vec4 transform = editorAutomaticTransforms[slot];
        vec2 pos = fract(vec2(dot(world, transform.xy), dot(world, transform.zw)));
        return texture2D(editorAutomaticAtlas, rect.xy + pos * rect.zw);
      }

      vec3 editorAutomaticColor(vec3 base, vec4 opacity, vec2 world) {
        for (int i = 0; i < 4; i++) {
          if (opacity[i] <= 0.0) continue;
          vec4 tile = editorMaterialSample(i, world);
          base = mix(base, tile.rgb, opacity[i] * tile.a);
        }
        return base;
      }

      vec4 editorWaterCell(ivec2 cell, ivec2 cells) {
        return texelFetch(editorPaintBase, cells + clamp(cell, ivec2(0), cells - 1), 0);
      }

      float editorWaterRelativeHeight(vec4 sampleData) {
        return editorWaterHeight.x + dot(sampleData.rg, vec2(255.0, 65280.0)) * editorWaterHeight.y - editorWaterElevation;
      }

      // Sample nearby waterline crossings during motion. The committed shoreline uses the exact distance transform.
      float editorWaterShoreDistance(ivec2 cell, ivec2 cells, float relativeHeight, float extent, bool sculpting) {
        const vec2 rays[8] = vec2[8](vec2(1, 0), vec2(0, 1), vec2(-1, 0), vec2(0, -1),
          vec2(.7071, .7071), vec2(-.7071, .7071), vec2(-.7071, -.7071), vec2(.7071, -.7071));
        float distance = extent;
        for (int ring = 1; ring <= 2; ring++) {
          float radius = extent * float(ring) * .5;
          for (int ray = 0; ray < 8; ray++) {
            ivec2 offset = ivec2(round(rays[ray] * radius / editorWaterHeight.z));
            vec4 neighbor = editorWaterCell(cell + offset, cells);
            float other = editorWaterRelativeHeight(neighbor);
            float variation = neighbor.a * 63.75;
            bool crossing = sculpting ? neighbor.a * 255.0 >= 63.5 : variation > 0.0 && abs(other) <= variation;
            if (relativeHeight * other < 0.0 || crossing) {
              float opposite = relativeHeight * other < 0.0 ? abs(other) : 0.0;
              float fraction = abs(relativeHeight) / max(abs(relativeHeight) + opposite, .0001);
              float test = length(vec2(clamp(cell + offset, ivec2(0), cells - 1) - cell)) * editorWaterHeight.z;
              distance = min(test * fraction, distance);
            }
          }
        }
        return distance;
      }

      vec2 editorWaterOpacity(vec2 uv) {
        ivec2 cells = textureSize(editorPaintBase, 0) / 2;
        ivec2 cell = clamp(ivec2(uv * vec2(cells)), ivec2(0), cells - 1);
        vec4 terrain = editorWaterCell(cell, cells);
        float coverage = terrain.b * editorWaterShore.w;
        if (coverage <= 0.0 || editorWaterElevation <= editorWaterLimits.x) return vec2(0.0);
        float relativeHeight = editorWaterRelativeHeight(terrain);
        float bed = coverage * smoothstep(0.0, 2.0 * editorWaterHeight.z, -relativeHeight);
        if (editorAutomaticRects[1].z <= 0.0) bed = 0.0;
        float extent = relativeHeight < 0.0 ? editorWaterShore.y : editorWaterShore.x;
        if (extent <= 0.0 || relativeHeight > editorWaterLimits.z || editorWaterElevation > editorWaterLimits.y ||
            abs(relativeHeight) > extent + 2.0 * editorWaterHeight.z) {
          return vec2(bed, 0.0);
        }
        float variation = terrain.a * 63.75;
        float distance = variation > 0.0 && abs(relativeHeight) <= variation ? 0.0 :
          editorWaterShoreDistance(cell, cells, relativeHeight, extent, false);
        if (distance >= extent) return vec2(bed, 0.0);
        float transition = editorWaterShore.z;
        float shore = transition > 0.0 ? smoothstep(0.0, transition, extent - distance) : 1.0;
        float heightFade = editorWaterLimits.w;
        if (heightFade > 0.0) shore *= smoothstep(0.0, heightFade, editorWaterLimits.z - relativeHeight);
        return vec2(bed, shore * coverage);
      }

      // Height and raw masks are packed on the CPU; material coverage is evaluated here.
      bool editorSculptOpacity(vec2 uv, out vec3 opacity) {
        ivec2 cells = textureSize(editorPaintBase, 0) / 2;
        ivec2 cell = clamp(ivec2(uv * vec2(cells)), ivec2(0), cells - 1);
        vec4 terrain = editorWaterCell(cell, cells);
        float slopeByte = floor(terrain.b * 255.0 + 0.5);
        if (slopeByte < 128.0) return false;
        float angle = (slopeByte - 128.0) * (90.0 / 127.0);
        float masks = floor(terrain.a * 255.0 + 0.5);
        float rockMask = mod(floor(masks / 8.0), 8.0) / 7.0;
        float edge = max(editorSculptRock.x - angle, angle - editorSculptRock.y);
        float rock = edge <= 0.0 ? 1.0 : editorSculptRock.z > 0.0 ?
          1.0 - smoothstep(0.0, editorSculptRock.z, edge) : 0.0;
        opacity = vec3(rock * rockMask * editorSculptRock.w, 0.0, 0.0);

        float coverage = mod(masks, 8.0) / 7.0 * editorWaterShore.w;
        if (coverage <= 0.0 || editorWaterElevation <= editorWaterLimits.x) return true;
        if (angle > editorSculptBeachSlope.x) return true;
        float slopeFade = editorSculptBeachSlope.y;
        if (slopeFade > 0.0) coverage *= smoothstep(0.0, slopeFade, editorSculptBeachSlope.x - angle);
        float relativeHeight = editorWaterRelativeHeight(terrain);
        if (editorAutomaticRects[1].z > 0.0) {
          opacity.g = coverage * smoothstep(0.0, 2.0 * editorWaterHeight.z, -relativeHeight);
        }
        float extent = relativeHeight < 0.0 ? editorWaterShore.y : editorWaterShore.x;
        if (editorAutomaticRects[2].z <= 0.0 || extent <= 0.0 || relativeHeight > editorWaterLimits.z ||
            editorWaterElevation > editorWaterLimits.y || abs(relativeHeight) > extent + 2.0 * editorWaterHeight.z) return true;
        float distance = masks >= 64.0 ? 0.0 : editorWaterShoreDistance(cell, cells, relativeHeight, extent, true);
        if (distance >= extent) return true;
        float transition = editorWaterShore.z;
        float shore = transition > 0.0 ? smoothstep(0.0, transition, extent - distance) : 1.0;
        float heightFade = editorWaterLimits.w;
        if (heightFade > 0.0) shore *= smoothstep(0.0, heightFade, editorWaterLimits.z - relativeHeight);
        opacity.b = shore * coverage;
        return true;
      }

      vec3 editorShapeColor(vec3 base, vec2 opacity, vec2 world) {
        vec4 edge = opacity.y > 0.0 ? editorMaterialSample(5, world) : vec4(0.0);
        float edgeAlpha = opacity.y * edge.a;
        if (opacity.x > 0.0) {
          vec4 main = editorMaterialSample(4, world);
          float mainWeight = min(1.0, opacity.x / max(0.00001, 1.0 - edgeAlpha));
          base = mix(base, main.rgb, mainWeight * main.a);
        }
        return mix(base, edge.rgb, edgeAlpha);
      }

      vec4 editorGroundAtlasSample(vec2 uv, vec2 packedSlot) {
        vec2 indices = floor(packedSlot * 255.0 + 0.5);
        float index = indices.r + 256.0 * indices.g - 1.0;
        if (index < 0.0) return vec4(0.0);
        vec2 atlasTile = vec2(mod(index, editorPaintSide), floor(index / editorPaintSide));
        vec2 localPixel = floor(fract(uv * editorPaintGrid) * editorPaintTile);
        return texture2D(editorPaintAtlas,
          (atlasTile * editorPaintTile + localPixel + 0.5) / (editorPaintSide * editorPaintTile));
      }

      vec3 editorMapImageChange(vec2 uv) {
        float texel = 1.0 / float(textureSize(editorImageReference, 0).x);
        vec2 referenceUv = vec2(clamp(uv.x * 0.5, texel * 0.5, 0.5 - texel * 0.5), uv.y);
        vec4 reference = texture2D(editorImageReference, referenceUv);
        if (reference.a <= 0.0) return vec3(0.0);
        vec2 p = uv * editorDetailWorld;
        bool inside = true;
        for (int i = editorImageOperationCount - 1; i >= 0; i--) {
          float row = (float(i) + 0.5) / float(editorImageOperationCount);
          vec3 operation = texture2D(editorImageOperations, vec2(0.25, row)).rgb;
          vec4 args = texture2D(editorImageOperations, vec2(0.75, row));
          vec2 frame = operation.yz, center = frame * 0.5;
          if (operation.x == 1.0) {
            vec2 d = p - center - args.xy;
            p = center + vec2(args.z * d.x + args.w * d.y, args.z * d.y - args.w * d.x);
          } else if (operation.x == 2.0) {
            p -= args.xy;
            if (args.z == 0.0) p = clamp(p, vec2(0.5), frame - 0.5);
          } else if (operation.x == 3.0) {
            if (args.x != 0.0) p.x = args.x < 0.0 ? min(p.x, frame.x - p.x) : max(p.x, frame.x - p.x);
            if (args.y != 0.0) p.y = args.y < 0.0 ? min(p.y, frame.y - p.y) : max(p.y, frame.y - p.y);
          } else if (operation.x == 4.0) {
            vec2 d = p - center;
            float distance = dot(d, args.xy);
            float side = distance * args.z;
            float along = (d.x * args.y - d.y * args.x) * args.z;
            if (side < 0.0 || (args.w > 0.0 && side == 0.0 && along < 0.0)) {
              p = center + (args.w > 0.0 ? -d : d - 2.0 * distance * args.xy);
            }
          } else if (operation.x == 5.0) {
            vec2 d = p - center;
            float stepAngle = 6.28318530718 / args.x;
            float sector = floor(mod(atan(d.y, d.x) + 1.57079632679 + stepAngle * 0.5, 6.28318530718) / stepAngle);
            float turn = (args.y - sector) * stepAngle;
            float c = cos(turn), s = sin(turn);
            p = center + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
          }
          if (any(lessThan(p, vec2(0.0))) || any(greaterThanEqual(p, frame))) {
            inside = false;
            break;
          }
        }
        vec2 source = (p - editorImageFrame * 0.5) / editorImageFitted + 0.5;
        vec4 photo = vec4(0.0);
        if (inside && all(greaterThanEqual(source, vec2(0.0))) && all(lessThan(source, vec2(1.0)))) {
          if (editorFullImageGrid.z > 0.0) {
            vec2 pixel = clamp(source * editorFullImageGrid.xy, vec2(0.5), editorFullImageGrid.xy - 0.5);
            vec2 tile = floor(pixel / editorFullImageGrid.z);
            vec2 fromTile = (pixel - tile * editorFullImageGrid.z + 1.0) / (editorFullImageGrid.z + 2.0);
            float layer = tile.y * editorFullImageGrid.w + tile.x;
            vec2 tileScale = editorFullImageGrid.xy / (editorFullImageGrid.z + 2.0);
            vec2 dx = dFdx(source) * tileScale, dy = dFdy(source) * tileScale;
            if (layer < editorFullImageTileSplit) photo = textureGrad(editorFullImageTiles, vec3(fromTile, layer), dx, dy);
            else photo = textureGrad(editorFullImageMoreTiles, vec3(fromTile, layer - editorFullImageTileSplit), dx, dy);
          } else photo = texture2D(editorFullImage, source);
        }
        vec3 underlay = texture2D(editorImageReference, referenceUv + vec2(0.5, 0.0)).rgb;
        return (photo.rgb + underlay * (1.0 - photo.a) - reference.rgb) * reference.a;
      }
    `).replace('#include <map_fragment>', `
      #include <map_fragment>
      vec2 uv = vec2(vMapUv.x, 1.0 - vMapUv.y);
      float detailVisibility = 1.0;
      if (editorPaintOn || editorBaseGrainOn || editorFullImageOn || editorAutomaticOn || editorShapePaintOn || editorTextureStrokeMode != 0) {
        vec4 paint = editorPaintOn ? editorGroundAtlasSample(uv, texture2D(editorPaintIndex, uv).rg) : vec4(0.0);
        vec4 base = editorPaintPlane(uv, vec2(0.0));
        vec4 reference = editorPaintPlane(uv, vec2(1.0, 0.0));
        vec3 extra = editorFullImageOn ? editorMapImageChange(uv) * (1.0 - paint.a) : vec3(0.0);
        if (editorBaseGrainOn) {
          float grain = texture2D(editorBaseGrain, uv * editorDetailWorld / editorBaseGrainSize).r - 128.0 / 255.0;
          extra += vec3(grain * reference.a * (1.0 - paint.a));
        }
        bool preview = all(greaterThanEqual(uv, editorAutomaticPreview.xy)) && all(lessThanEqual(uv, editorAutomaticPreview.zw));
        vec4 opacity = editorAutomaticOn && !preview ? editorPaintPlane(uv, vec2(0.0, 1.0)) : vec4(0.0);
        if (editorWaterPreviewOn) {
          vec2 previous = opacity.gb;
          opacity.gb = editorWaterOpacity(uv);
          detailVisibility = 1.0 - clamp(max(previous.x + previous.y, opacity.g + opacity.b), 0.0, 1.0);
        }
        bool sculpting = false;
        if (editorSculptPreviewOn) {
          vec3 sculptOpacity;
          sculpting = editorSculptOpacity(uv, sculptOpacity);
          if (sculpting) {
            detailVisibility = 1.0 - clamp(max(dot(opacity.rgb, vec3(1.0)), dot(sculptOpacity, vec3(1.0))), 0.0, 1.0);
            opacity.rgb = sculptOpacity;
          }
        }
        bool shapePaint = editorShapePaintOn || editorTextureStrokeMode == 1;
        vec4 strokePaint = shapePaint || editorTextureStrokeMode == 2 ? editorPaintPlane(uv, vec2(1.0)) : vec4(0.0);
        vec2 shape = shapePaint ? strokePaint.rg : vec2(0.0);
        bool mixedStroke = editorTextureStrokeMode == 2 && strokePaint.a > 0.0;
        vec3 change;
        if (editorWaterPreviewOn || sculpting || mixedStroke || any(greaterThan(opacity, vec4(0.0))) || any(greaterThan(shape, vec2(0.0)))) {
          vec2 world = uv * editorDetailWorld;
          vec3 shaded = editorShapeColor(mix(base.rgb, paint.rgb, paint.a) + extra, shape, world);
          if (mixedStroke) shaded = shaded * (1.0 - strokePaint.a) + strokePaint.rgb;
          vec3 original = editorTextureStrokeMode != 0 && !editorAutomaticOn ? base.rgb : reference.rgb;
          change = editorAutomaticColor(shaded, opacity, world) - original;
        } else {
          change = (paint.rgb - base.rgb) * paint.a * (1.0 - base.a) + extra * (editorAutomaticOn ? 1.0 - base.a : 1.0);
        }
        vec4 srgb = sRGBTransferOETF(diffuseColor);
        srgb.rgb = clamp(srgb.rgb + change, 0.0, 1.0);
        diffuseColor.rgb = sRGBTransferEOTF(srgb).rgb;
      }
      if (editorDetailsOn && detailVisibility > 0.0) {
        vec2 world = uv * editorDetailWorld;
        vec4 weights = texture2D(editorDetailWeights, uv);
        vec3 custom = texture2D(editorCustomWeights, uv).rgb;
        float slot = floor(custom.r * 255.0 + 0.5) + 256.0 * floor(custom.g * 255.0 + 0.5);
        float change = 0.0;
        if (slot > 0.0 && custom.b > 0.0) {
          float index = slot - 1.0;
          vec2 tile = vec2(mod(index, editorAtlasColumns), floor(index / editorAtlasColumns));
          vec2 settingsUv = (tile + 0.5) / editorAtlasGrid * vec2(1.0, 0.5);
          vec4 settings = floor(texture2D(editorCustomSettings, settingsUv) * 255.0 + 0.5);
          float period = max(1.0, settings.r + 256.0 * settings.g);
          float strength = (settings.b + 256.0 * settings.a) / 100.0;
          vec2 angleBytes = floor(texture2D(editorCustomSettings, settingsUv + vec2(0.0, 0.5)).rg * 255.0 + 0.5);
          float angle = radians(angleBytes.r + 256.0 * angleBytes.g);
          float cosine = cos(angle), sine = sin(angle);
          vec2 rotated = vec2(cosine * world.x + sine * world.y, cosine * world.y - sine * world.x);
          vec2 pixel = tile * 130.0 + 1.0 + fract(rotated / period) * 128.0;
          change = (texture2D(editorCustomAtlas, pixel / editorAtlasSize).r - 128.0 / 255.0) * 0.65 * custom.b * strength;
          weights *= 1.0 - custom.b * min(1.0, strength);
        }
        vec4 tones = vec4(
          texture2D(editorDetailTiles, world * 0.014).r,
          texture2D(editorDetailTiles, world * 0.008).g,
          texture2D(editorDetailTiles, world * 0.012).b,
          texture2D(editorDetailTiles, world * 0.007).a);
        change += dot(weights * vec4(0.56, 0.58, 0.48, 0.62), tones - vec4(0.5));
        float pixelSpan = max(length(dFdx(world)), length(dFdy(world)));
        vec4 srgb = sRGBTransferOETF(diffuseColor);
        srgb.rgb = clamp(srgb.rgb + detailVisibility * change * (1.0 - smoothstep(1.0, 12.0, pixelSpan)), 0.0, 1.0);
        diffuseColor.rgb = sRGBTransferEOTF(srgb).rgb;
      }
      if (editorBrushTintOn) {
        float amount = editorGroundAtlasSample(uv, texture2D(editorPaintIndex, uv).ba).a;
        vec4 srgb = sRGBTransferOETF(diffuseColor);
        srgb.rgb = mix(srgb.rgb, editorBrushTint, amount);
        diffuseColor.rgb = sRGBTransferEOTF(srgb).rgb;
      }
    `);
  };

  let packed, weights, atlas, parameters, slots, previousTiles;
  function updateTile(id, { period = DEFAULT_CUSTOM_DETAIL_PERIOD, strength = DEFAULT_CUSTOM_DETAIL_STRENGTH, rotation = 0 }) {
    const slot = slots?.get(id);
    if (!slot) return false;
    const offset = (slot - 1) * 4;
    const angle = rotation % 360;
    const data = parameters.image.data;
    data.set([period & 255, period >> 8, strength & 255, strength >> 8], offset);
    data.set([angle & 255, angle >> 8], data.length / 2 + offset);
    parameters.needsUpdate = true;
    return true;
  }
  function set(weightsRaster, tiles, redraw, maxSize, region) {
    uniforms.editorDetailsOn.value = Boolean(weightsRaster);
    if (!weightsRaster) return;
    if (!standardDetailTile) {
      standardDetailTile = new THREE.TextureLoader().load('/api/detail-tiles.png', redraw);
      standardDetailTile.flipY = false;
      standardDetailTile.wrapS = standardDetailTile.wrapT = THREE.RepeatWrapping;
    }
    uniforms.editorDetailTiles.value = standardDetailTile;
    const length = cellsX * cellsZ * 4;
    if (!weights) {
      weights = new THREE.DataTexture(new Uint8Array(length), cellsX, cellsZ);
      weights.magFilter = weights.minFilter = THREE.LinearFilter;
      uniforms.editorDetailWeights.value = weights;
    }
    const changedRows = rasterRows(region, cellsZ);
    const rowLength = cellsX * 4;
    const partial = useRowUploads(weights, region, changedRows.length, cellsZ);
    for (const row of changedRows) {
      const start = row * rowLength;
      weights.image.data.set(weightsRaster.subarray(start, start + rowLength), start);
      if (partial) weights.addUpdateRange(start, rowLength);
    }
    weights.needsUpdate = true;
    const changedTiles = tiles !== previousTiles;
    if (changedTiles) {
      previousTiles = tiles;
      atlas?.dispose();
      parameters?.dispose();
      const size = CUSTOM_DETAIL_SIZE, stride = size + 2;
      const limit = Math.max(1, Math.floor(maxSize / stride));
      const count = Math.min(tiles.size, limit ** 2);
      const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
      const rows = Math.max(1, Math.ceil(count / columns));
      const width = columns * stride, height = rows * stride;
      // The upper address range of this texture stores one angle per atlas tile.
      parameters = new THREE.DataTexture(new Uint8Array(columns * rows * 8), columns, rows * 2);
      uniforms.editorCustomSettings.value = parameters;
      uniforms.editorAtlasGrid.value.set(columns, rows);
      const pixels = new Uint8Array(width * height).fill(128);
      slots = new Map();
      for (const [id, tile] of tiles) {
        const index = slots.size;
        if (index >= count) break;
        slots.set(id, index + 1);
        updateTile(id, tile);
        const x0 = index % columns * stride, z0 = Math.floor(index / columns) * stride;
        for (let z = 0; z < stride; z++) {
          const sourceRow = (z + size - 1) % size * size;
          const targetRow = (z0 + z) * width + x0;
          for (let x = 0; x < stride; x++) pixels[targetRow + x] = tile.pixels[sourceRow + (x + size - 1) % size];
        }
      }
      atlas = new THREE.DataTexture(pixels, width, height, THREE.RedFormat);
      atlas.magFilter = atlas.minFilter = THREE.LinearFilter;
      atlas.needsUpdate = true;
      uniforms.editorCustomAtlas.value = atlas;
      uniforms.editorAtlasSize.value.set(width, height);
      uniforms.editorAtlasColumns.value = columns;
    }
    if (!slots.size || weightsRaster.length === length) {
      uniforms.editorCustomWeights.value = empty;
      return;
    }
    const fullPack = !packed || changedTiles || !region;
    packed ??= new THREE.DataTexture(new Uint8Array(length), cellsX, cellsZ);
    const target = packed.image.data;
    const source = weightsRaster.subarray(length);
    const packPartial = useRowUploads(packed, fullPack ? null : region, changedRows.length, cellsZ);
    for (const row of fullPack && region ? rasterRows(null, cellsZ) : changedRows) {
      const start = row * rowLength;
      const end = start + rowLength;
      for (let i = start; i < end; i += 4) {
        const slot = slots.get(source[i] | source[i + 1] << 8) ?? 0;
        target[i] = slot & 255;
        target[i + 1] = slot >> 8;
        target[i + 2] = slot ? source[i + 2] : 0;
      }
      if (packPartial) packed.addUpdateRange(start, rowLength);
    }
    packed.needsUpdate = true;
    uniforms.editorCustomWeights.value = packed;
  }
  return { set, updateTile, groundPaint, mapImage, dispose() {
    mapImage.dispose();
    groundPaint.dispose();
    for (const texture of [empty, neutral, packed, weights, atlas, parameters]) texture?.dispose();
  } };
}

function terrainMesh(map, heights, baseColors) {
  const { worldX, worldZ, cellsX, cellsZ, heightStep: step, minHeight, maxHeight } = map;
  const geometry = new THREE.PlaneGeometry(worldX, worldZ, cellsX, cellsZ);
  geometry.rotateX(-Math.PI / 2).translate(worldX / 2, 0, worldZ / 2);
  const positions = geometry.attributes.position.setUsage(THREE.DynamicDrawUsage);
  const normals = geometry.attributes.normal.setUsage(THREE.DynamicDrawUsage);
  const stride = cellsX + 1;
  const normal = new THREE.Vector3();
  let previewHeights = null, previewColors = null, previewBounds = null, fullResolutionPreview = false;
  let brushPreview = null;
  let maskOverlay = null;
  let movementOverlay = null, movementWaterLevel = 0;
  const sampleHeight = (index, raster = previewHeights ?? heights) => minHeight + raster[index] * (maxHeight - minHeight) / 65535;
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3(0, minHeight * HEIGHT_SCALE, 0),
    new THREE.Vector3(worldX, maxHeight * HEIGHT_SCALE, worldZ));
  geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());

  // Shade the supplied diffuse map so relief and contour intervals are legible in the editor.
  const canvas = document.createElement('canvas');
  canvas.width = cellsX;
  canvas.height = cellsZ;
  const ctx = canvas.getContext('2d');
  const image = new ImageData(baseColors.slice(), cellsX, cellsZ);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const ground = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: texture, roughness: .98 }));
  const detailPreview = terrainDetailPreview(ground.material, map);

  function updateSurface(bounds, heightsChanged = true) {
    const displayedColors = previewColors ?? baseColors;
    const [footprintX, footprintZ] = movementOverlay?.footprint ?? [0, 0];
    const radiusX = Math.floor(footprintX / (2 * step)), radiusZ = Math.floor(footprintZ / (2 * step));
    const x0 = Math.max(0, bounds.x0 - 1 - radiusX), z0 = Math.max(0, bounds.z0 - 1 - radiusZ);
    const x1 = Math.min(cellsX, bounds.x1 + 1 + radiusX), z1 = Math.min(cellsZ, bounds.z1 + 1 + radiusZ);
    const movementAt = radiusX || radiusZ ? footprintSampler(
      { x0, z0, x1: Math.min(cellsX - 1, x1), z1: Math.min(cellsZ - 1, z1) },
      cellsX, cellsZ, radiusX, radiusZ, (x, z) => {
        const i = z * stride + x;
        const a = sampleHeight(i), b = sampleHeight(i + 1), c = sampleHeight(i + stride), d = sampleHeight(i + stride + 1);
        return movementCell(movementOverlay, movementWaterLevel - (a + b + c + d) / 4, step, a, b, c, d);
      },
    ) : null;
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const index = z * stride + x;
        const height = sampleHeight(index);
        const right = sampleHeight(index + (x < cellsX ? 1 : 0));
        const bottom = sampleHeight(index + (z < cellsZ ? stride : 0));
        if (heightsChanged) {
          positions.setY(index, height * HEIGHT_SCALE);
          const left = sampleHeight(index - (x > 0 ? 1 : 0));
          const top = sampleHeight(index - (z > 0 ? stride : 0));
          const dx = (left - right) * HEIGHT_SCALE / (x === 0 || x === cellsX ? step : step * 2);
          const dz = (top - bottom) * HEIGHT_SCALE / (z === 0 || z === cellsZ ? step : step * 2);
          normal.set(dx, 1, dz).normalize();
          normals.setXYZ(index, normal.x, normal.y, normal.z);
        }

        if (x === cellsX || z === cellsZ) continue;
        const slope = Math.hypot(right - height, bottom - height);
        const ridge = Math.min(1, slope / 3.2);
        const contourDistance = Math.abs(height - Math.round(height / 10) * 10);
        const stroke = Math.max(0, 1 - contourDistance / Math.max(.35, slope * .65));
        const noise = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
        const grain = (noise - Math.floor(noise) - .5) * 13;
        const tone = grain + ridge * 24 - stroke * Math.min(19, slope * 13);
        const pixel = (z * cellsX + x) * 4;
        const color = brushPreview && x >= brushPreview.bounds.x0 && x <= brushPreview.bounds.x1 &&
          z >= brushPreview.bounds.z0 && z <= brushPreview.bounds.z1 ? brushPreview.colors : displayedColors;
        image.data[pixel] = color[pixel] + tone + 6;
        image.data[pixel + 1] = color[pixel + 1] + tone - 3;
        image.data[pixel + 2] = color[pixel + 2] + tone + 4;
        if (maskOverlay) {
          const tint = (1 - maskOverlay[z * cellsX + x] / 255) * .44;
          image.data[pixel] += (109 - image.data[pixel]) * tint;
          image.data[pixel + 1] += (75 - image.data[pixel + 1]) * tint;
          image.data[pixel + 2] += (195 - image.data[pixel + 2]) * tint;
        }
        if (movementOverlay) {
          let state;
          if (movementAt) state = movementAt(x, z);
          else {
            const corner = sampleHeight(index + stride + 1);
            const depth = movementWaterLevel - (height + right + bottom + corner) / 4;
            state = movementCell(movementOverlay, depth, step, height, right, bottom, corner);
          }
          if (state) {
            const tint = MOVEMENT_COLORS[state];
            for (let c = 0; c < 3; c++) image.data[pixel + c] += (tint[c] - image.data[pixel + c]) * .72;
          }
        }
      }
    }
    if (heightsChanged) {
      if (x0 === 0 && x1 === cellsX) {
        const start = z0 * stride * 3, count = (z1 - z0 + 1) * stride * 3;
        positions.addUpdateRange(start, count);
        normals.addUpdateRange(start, count);
      } else {
        const count = (x1 - x0 + 1) * 3;
        for (let z = z0; z <= z1; z++) {
          const start = (z * stride + x0) * 3;
          positions.addUpdateRange(start, count);
          normals.addUpdateRange(start, count);
        }
      }
      positions.needsUpdate = true;
      normals.needsUpdate = true;
    }
    ctx.putImageData(image, 0, 0, x0, z0, Math.min(cellsX - 1, x1) - x0 + 1,
      Math.min(cellsZ - 1, z1) - z0 + 1);
    texture.needsUpdate = true;
  }
  updateSurface({ x0: 0, z0: 0, x1: cellsX, z1: cellsZ });

  function heightAt(x, z, displayed = true) {
    const column = THREE.MathUtils.clamp(x / step, 0, cellsX);
    const row = THREE.MathUtils.clamp(z / step, 0, cellsZ);
    const left = Math.min(cellsX - 1, Math.floor(column));
    const top = Math.min(cellsZ - 1, Math.floor(row));
    const fx = column - left;
    const fz = row - top;
    const i = top * stride + left;
    const raster = displayed ? previewHeights ?? heights : heights;
    const a = sampleHeight(i, raster), b = sampleHeight(i + 1, raster);
    const c = sampleHeight(i + stride, raster), d = sampleHeight(i + stride + 1, raster);
    // Match the triangles in PlaneGeometry, including its diagonal between b and c.
    const height = fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
    return height * HEIGHT_SCALE;
  }

  const wallPositions = [];
  const outline = [];
  const corners = [[0, 0], [worldX, 0], [worldX, worldZ], [0, worldZ], [0, 0]];
  for (let side = 0; side < 4; side++) {
    const [x0, z0] = corners[side];
    const [x1, z1] = corners[side + 1];
    const count = side % 2 === 0 ? cellsX : cellsZ;
    for (let i = 0; i < count; i++) {
      const t = i / count, next = (i + 1) / count;
      const x = THREE.MathUtils.lerp(x0, x1, t), z = THREE.MathUtils.lerp(z0, z1, t);
      const nx = THREE.MathUtils.lerp(x0, x1, next), nz = THREE.MathUtils.lerp(z0, z1, next);
      const y = heightAt(x, z), ny = heightAt(nx, nz);
      wallPositions.push(x, y, z, nx, ny, nz, x, 0, z, nx, ny, nz, nx, 0, nz, x, 0, z);
      outline.push(new THREE.Vector3(x, y + .8, z));
    }
  }
  const wall = new THREE.BufferGeometry();
  wall.setAttribute('position', new THREE.Float32BufferAttribute(wallPositions, 3));
  wall.computeVertexNormals();
  const rim = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(outline),
    new THREE.LineBasicMaterial({ color: '#91a088', transparent: true, opacity: .46 }));
  const sides = new THREE.Mesh(wall, new THREE.MeshStandardMaterial({ color: '#384139', side: THREE.DoubleSide }));

  function updateHeights(bounds) {
    updateSurface(bounds);
    if (bounds.x0 > 0 && bounds.z0 > 0 && bounds.x1 < cellsX && bounds.z1 < cellsZ) return;
    const edge = rim.geometry.attributes.position;
    const side = wall.attributes.position;
    for (let i = 0; i < edge.count; i++) edge.setY(i, heightAt(edge.getX(i), edge.getZ(i)) + .8);
    for (let i = 0; i < side.count; i += 6) {
      const y = edge.getY(i / 6) - .8;
      const next = edge.getY((i / 6 + 1) % edge.count) - .8;
      side.setY(i, y);
      side.setY(i + 1, next);
      side.setY(i + 3, next);
    }
    edge.needsUpdate = side.needsUpdate = true;
    wall.computeVertexNormals();
    wall.computeBoundingSphere();
    rim.geometry.computeBoundingSphere();
  }
  const entry = new THREE.Vector3();
  const cornersAtRay = Array.from({ length: 4 }, () => new THREE.Vector3());
  const firstHit = new THREE.Vector3(), secondHit = new THREE.Vector3();

  function intersect(ray, raster) {
    // Visit only the cells crossed by the ray, in order from the camera.
    if (geometry.boundingBox.containsPoint(ray.origin)) entry.copy(ray.origin);
    else if (!ray.intersectBox(geometry.boundingBox, entry)) return null;
    const sx = Math.sign(ray.direction.x), sz = Math.sign(ray.direction.z);
    let x = THREE.MathUtils.clamp(Math.floor((entry.x + sx * .00001) / step), 0, cellsX - 1);
    let z = THREE.MathUtils.clamp(Math.floor((entry.z + sz * .00001) / step), 0, cellsZ - 1);
    const tx = sx ? step / Math.abs(ray.direction.x) : Infinity;
    const tz = sz ? step / Math.abs(ray.direction.z) : Infinity;
    let nextX = sx ? ((x + (sx > 0 ? 1 : 0)) * step - entry.x) / ray.direction.x : Infinity;
    let nextZ = sz ? ((z + (sz > 0 ? 1 : 0)) * step - entry.z) / ray.direction.z : Infinity;
    const [a, b, c, d] = cornersAtRay;
    while (x >= 0 && x < cellsX && z >= 0 && z < cellsZ) {
      const i = z * stride + x;
      a.fromBufferAttribute(positions, i);
      b.fromBufferAttribute(positions, i + 1);
      c.fromBufferAttribute(positions, i + stride);
      d.fromBufferAttribute(positions, i + stride + 1);
      if (raster) {
        a.y = sampleHeight(i, raster) * HEIGHT_SCALE;
        b.y = sampleHeight(i + 1, raster) * HEIGHT_SCALE;
        c.y = sampleHeight(i + stride, raster) * HEIGHT_SCALE;
        d.y = sampleHeight(i + stride + 1, raster) * HEIGHT_SCALE;
      }
      const first = ray.intersectTriangle(a, c, b, false, firstHit);
      const second = ray.intersectTriangle(b, c, d, false, secondHit);
      if (first && second) return (first.distanceToSquared(ray.origin) <= second.distanceToSquared(ray.origin) ? first : second).clone();
      if (first || second) return (first || second).clone();
      if (!sx && !sz) break;
      if (nextX < nextZ) { nextX += tx; x += sx; }
      else { nextZ += tz; z += sz; }
    }
    return null;
  }
  function setPreview(result, colors) {
    const previous = previewBounds;
    const next = result?.bounds;
    const affected = combineBounds(previous, next);
    if (!affected) return false;
    previewHeights = result?.heights ?? null;
    previewColors = colors ?? null;
    previewBounds = result?.bounds ?? null;
    fullResolutionPreview = Boolean(result?.fullResolution);
    detailPreview.groundPaint.setPreview(combineBounds(fullResolutionPreview ? null : previewBounds, brushPreview?.bounds));
    const separate = previous && next && (previous.x1 < next.x0 || next.x1 < previous.x0 ||
      previous.z1 < next.z0 || next.z1 < previous.z0);
    if (separate) {
      updateHeights(previous);
      updateHeights(next);
    } else updateHeights(affected);
    return true;
  }

  function setMaskOverlay(mask) {
    if (maskOverlay === mask) return false;
    maskOverlay = mask;
    updateSurface({ x0: 0, z0: 0, x1: cellsX - 1, z1: cellsZ - 1 }, false);
    return true;
  }

  function setMovementOverlay(overlay, waterLevel) {
    const changed = movementOverlay !== overlay || (overlay && movementWaterLevel !== waterLevel);
    movementOverlay = overlay;
    movementWaterLevel = waterLevel;
    if (changed) updateSurface({ x0: 0, z0: 0, x1: cellsX - 1, z1: cellsZ - 1 }, false);
  }

  function setBrushPreview(bounds, colors) {
    const previous = brushPreview?.bounds;
    brushPreview = bounds ? { bounds, colors } : null;
    detailPreview.groundPaint.setPreview(combineBounds(fullResolutionPreview ? null : previewBounds, bounds));
    if (previous && bounds && previous.x0 <= bounds.x1 && bounds.x0 <= previous.x1 &&
      previous.z0 <= bounds.z1 && bounds.z0 <= previous.z1) {
      updateSurface(combineBounds(previous, bounds), false);
    } else {
      if (previous) updateSurface(previous, false);
      if (bounds) updateSurface(bounds, false);
    }
    return Boolean(previous || bounds);
  }

  return { ground, rim, sides, heightAt, updateHeights, setPreview, detailPreview, setMaskOverlay, setMovementOverlay, setBrushPreview, intersect,
    updateColors: bounds => updateSurface(bounds, false) };
}

export function createViewport(container, compass, importId) {
  const scene = new THREE.Scene();
  let map;
  let surface;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', t('Interaktive 3D-Karte'));
  canvas.tabIndex = 0;
  container.prepend(canvas);

  const camera = new THREE.PerspectiveCamera(42, 1, 5, 20000);
  // Let the gizmo claim its handles before OrbitControls receives the same pointerdown.
  const gizmo = new TransformControls(camera, canvas);
  gizmo.setMode('translate');
  gizmo.setSpace('world');
  gizmo.enabled = false;
  gizmo.detach();
  scene.add(gizmo.getHelper());
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 250;
  controls.maxDistance = 12500;
  controls.maxPolarAngle = Math.PI * .47;
  controls.minPolarAngle = 0.0001;
  controls.zoomSpeed = 1.05;
  controls.screenSpacePanning = true;
  scene.add(new THREE.HemisphereLight('#f0e9ce', '#677962', 2.10));
  const sun = new THREE.DirectionalLight('#fff0cc', 2.05);
  sun.position.set(-900, 1100, -700);
  scene.add(sun);

  const grid = new THREE.GridHelper(4096, 32, '#506458', '#43564b');
  grid.material.transparent = true;
  grid.material.opacity = .22;
  const water = makeWater();
  const projectionLayer = new THREE.Group();
  projectionLayer.scale.y = HEIGHT_SCALE;
  // Keep the gizmo outside the vertically exaggerated preview layer so rotation and scale use true model axes.
  const gizmoTarget = new THREE.Object3D();
  const imageTarget = new THREE.Object3D();
  let projectionModel = null;
  let projectionEvents = null;
  let gizmoEnabled = false;
  let projectionMode = 'translate';
  let imageMode = 'translate';
  let imageEvents = null;
  const scaleAtDragStart = new THREE.Vector3();
  let waterLevel = 0;
  let movementOverlay = null;
  scene.add(grid, water, projectionLayer, gizmoTarget, imageTarget);

  const metalMaterial = makeMarker('#f5bb68');
  const selectedMaterial = makeMarker('#f5bb68', '', true);
  let showMetalLabels = true;
  let showStartMarkers = true;
  const ghostMaterials = { metal: makeMarker('#f5bb68', '', true), start: makeMarker('#99ccff', '+', true) };
  const featureMaterials = {};
  const featureGhosts = {};
  for (const [kind, [color, glyph]] of Object.entries({
    tree: ['#9ace8f', '▲'], rock: ['#c5c6ce', '◆'], crystal: ['#e3a8ef', '✦'],
    geo: ['#ff9b72', '♨'], prop: ['#87d9d4', '■'],
  })) {
    featureMaterials[kind] = [makeMarker(color, glyph), makeMarker(color, glyph, true)];
    featureGhosts[kind] = makeMarker(color, glyph, true);
    featureGhosts[kind].opacity = .56;
  }
  for (const material of Object.values(ghostMaterials)) material.opacity = .56;
  const ghost = new THREE.Sprite(ghostMaterials.metal);
  ghost.visible = false;
  ghost.renderOrder = 2;
  ghost.scale.setScalar(METAL_MARKER_SIZE);
  scene.add(ghost);
  const markers = { metal: new Map(), start: new Map(), feature: new Map() };
  let featureAssets = createFeatureModels(importId);
  let showFeatureModels = true;
  let featureGhostState = null;
  let featureGhostAsset = null;
  const ghostCopies = [];
  let ghostCopyPositions = [];
  const featureGhostLayer = new THREE.Group();
  featureGhostLayer.name = 'feature-placement-preview';
  featureGhostLayer.visible = false;
  const ghostDirection = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 5, 0), 55, '#c5e8ce', 13, 9);
  featureGhostLayer.add(ghostDirection);
  const featureDirection = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 105, '#c5e8ce', 30, 22);
  featureDirection.visible = false;
  scene.add(featureDirection, featureGhostLayer);
  const metalLabels = new Map();
  const labelPosition = new THREE.Vector3();
  const labelHeight = 18;
  const labelPitch = labelHeight + 2;
  const brushPositions = new THREE.Float32BufferAttribute(new Float32Array(MAX_RING_PLAYERS * 64 * 6), 3);
  const brushGeometry = new THREE.BufferGeometry().setAttribute('position', brushPositions);
  const brushRing = new THREE.LineSegments(brushGeometry, new THREE.LineBasicMaterial({ depthWrite: false }));
  brushRing.visible = false;
  brushRing.renderOrder = 2;
  brushRing.frustumCulled = false;
  scene.add(brushRing);
  const terrainOutlines = new Map();
  const terrainOutlineLayer = new THREE.Group();
  scene.add(terrainOutlineLayer);
  const outlineMaterials = {};
  for (const [brush, color] of Object.entries({ ramp: '#f1d8ae', spline: '#c4e5ee', projection: '#cbd2ff' })) {
    outlineMaterials[brush] = Object.fromEntries(Object.entries({ dim: .17, idle: .36, hover: .8 }).map(([state, opacity]) => [
      state, new THREE.LineBasicMaterial({ color, opacity, transparent: true, depthWrite: false }),
    ]));
  }
  let outlineMode, activeOutline, hoveredOutline;
  const rampHandles = ['start', 'end'].map((endpoint, i) => {
    const material = makeMarker(i ? '#f2d89b' : '#a9dbff', i ? 'E' : 'S');
    material.sizeAttenuation = false;
    material.depthTest = false;
    const sprite = new THREE.Sprite(material);
    sprite.name = `ramp-handle-${endpoint}`;
    sprite.userData.endpoint = endpoint;
    sprite.scale.setScalar(.061);
    sprite.renderOrder = 8;
    sprite.visible = false;
    scene.add(sprite);
    return sprite;
  });
  const splineLine = new THREE.Line(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: '#b7e5ff', depthTest: false, depthWrite: false }));
  const splineTangents = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: '#c4b8ff', depthTest: false, depthWrite: false }));
  const splineCopies = new THREE.LineSegments(new THREE.BufferGeometry(), splineLine.material);
  splineCopies.renderOrder = 7;
  splineCopies.frustumCulled = false;
  splineCopies.visible = false;
  splineLine.name = 'spline-line';
  splineLine.renderOrder = splineTangents.renderOrder = 7;
  splineLine.frustumCulled = splineTangents.frustumCulled = false;
  splineLine.visible = splineTangents.visible = false;
  scene.add(splineLine, splineCopies, splineTangents);
  const splineMaterials = { knot: makeMarker('#a9dbff', '•'), active: makeMarker('#f2d89b', '+', true),
    selected: makeMarker('#a9dbff', '•', true), control: makeMarker('#c4b8ff', '·'), width: makeMarker('#89e3d3', '↔') };
  for (const material of Object.values(splineMaterials)) {
    material.sizeAttenuation = false;
    material.depthTest = false;
  }
  const splineHandles = [];
  let splineLineSamples = [];
  const splineProjection = new THREE.Vector3();
  const splineElevation = container.querySelector('#spline-elevation');
  const splineElevationGrip = container.querySelector('#spline-elevation-grip');
  const splineElevationValue = container.querySelector('#spline-elevation-value');
  const heightFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  let splineElevationKnot = null;

  function positionSplineElevation() {
    if (!splineElevationKnot) {
      splineElevation.hidden = true;
      return;
    }
    const { x, z } = splineElevationKnot;
    splineProjection.set(x, surface.heightAt(x, z) + 6, z).project(camera);
    splineElevation.hidden = Math.abs(splineProjection.x) > 1 || Math.abs(splineProjection.y) > 1 || Math.abs(splineProjection.z) > 1;
    if (splineElevation.hidden) return;
    const left = (splineProjection.x + 1) * canvas.clientWidth / 2;
    const top = (1 - splineProjection.y) * canvas.clientHeight / 2;
    splineElevation.style.transform = `translate(${left}px, ${top}px)`;
    splineElevation.toggleAttribute('data-label-left', left > canvas.clientWidth - 105);
  }

  function drawSplineLine(line, points) {
    line.visible = points.length > 1;
    if (!line.visible) return;
    line.geometry.dispose();
    line.geometry = new THREE.BufferGeometry().setFromPoints(points.map(({ x, z }) =>
      new THREE.Vector3(x, surface.heightAt(x, z) + 4, z)));
  }

  function createTerrainOutline(shape) {
    const positions = [];
    const bounds = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    const inside = (x, z) => x >= 0 && z >= 0 && x <= map.worldX && z <= map.worldZ;
    for (const path of terrainShapeLines(map, shape)) {
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        const dx = b.x - a.x, dz = b.z - a.z;
        const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (map.heightStep / 2)));
        let x = a.x, z = a.z;
        for (let j = 1; j <= steps; j++) {
          const nx = a.x + dx * j / steps, nz = a.z + dz * j / steps;
          if (inside(x, z) && inside(nx, nz)) {
            positions.push(x, 0, z, nx, 0, nz);
            bounds.x0 = Math.min(bounds.x0, x, nx);
            bounds.z0 = Math.min(bounds.z0, z, nz);
            bounds.x1 = Math.max(bounds.x1, x, nx);
            bounds.z1 = Math.max(bounds.z1, z, nz);
          }
          x = nx;
          z = nz;
        }
      }
    }
    const position = new THREE.Float32BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
    const geometry = new THREE.BufferGeometry().setAttribute('position', position);
    const outline = new THREE.LineSegments(geometry, outlineMaterials[shape.brush].dim);
    outline.name = `terrain-outline-${shape.brush}-${shape.id}`;
    outline.userData = { shape, bounds };
    fitTerrainOutline(outline);
    return outline;
  }

  function fitTerrainOutline(outline) {
    const position = outline.geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      position.setY(i, surface.heightAt(position.getX(i), position.getZ(i), false) + 2.5);
    }
    position.needsUpdate = true;
    outline.geometry.computeBoundingSphere();
  }

  function styleTerrainOutline(outline) {
    const { shape } = outline.userData;
    outline.visible = shape.id !== activeOutline;
    const clickable = outlineMode === 'select' || outlineMode === shape.brush;
    const style = shape.id === hoveredOutline && clickable ? 'hover' : clickable ? 'idle' : 'dim';
    outline.material = outlineMaterials[shape.brush][style];
  }

  function putOnGround(marker, x, z) {
    const height = surface.heightAt(x, z);
    marker.position.set(x, height + (marker.userData.ref?.kind === 'feature' ? 26 : 35), z);
    const model = marker.userData.featureModel;
    if (model) {
      model.position.set(x, height, z);
      model.rotation.y = THREE.MathUtils.degToRad(marker.userData.rotation);
      model.updateMatrixWorld(true);
    }
    if (marker.userData.ref?.kind === 'feature' && marker.userData.selected) {
      featureDirection.position.set(x, height + 12, z);
      const angle = THREE.MathUtils.degToRad(marker.userData.rotation);
      featureDirection.setDirection(new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle)));
    }
    marker.updateMatrixWorld();
  }

  function updateMarkerHeights() {
    for (const group of Object.values(markers)) {
      for (const marker of group.values()) putOnGround(marker, marker.position.x, marker.position.z);
    }
    updateFeatureGhost();
  }

  function updateFeatureModel(marker) {
    const { type, ref } = marker.userData;
    const existing = marker.userData.featureModel;
    if (existing) existing.visible = showFeatureModels;
    marker.visible = !showFeatureModels || !existing;
    if (!showFeatureModels || marker.userData.modelRequested) return;
    marker.userData.modelRequested = true;
    const assets = featureAssets;
    assets.get(type).then(asset => {
      if (!asset || assets !== featureAssets || markers.feature.get(ref.id) !== marker) return;
      const model = asset.root.clone(true);
      model.name = `feature-${type}`;
      model.traverse(part => {
        if (part.isMesh) part.userData.ref = ref;
      });
      marker.userData.featureModel = model;
      scene.add(model);
      putOnGround(marker, marker.position.x, marker.position.z);
      model.visible = showFeatureModels;
      marker.visible = !showFeatureModels;
      requestRender();
    });
  }

  function updateFeatureGhost() {
    const state = featureGhostState;
    const model = featureGhostAsset?.model;
    const showModel = Boolean(state && showFeatureModels && featureGhostAsset?.type === state.type && model);
    if (model) model.visible = showModel;
    featureGhostLayer.visible = Boolean(state);
    for (let i = 0; i < ghostCopies.length; i++) {
      const replica = ghostCopies[i];
      const copy = ghostCopyPositions[i];
      replica.group.visible = Boolean(copy);
      if (!copy) continue;
      const replicaSource = showModel ? model : null;
      if (replica.source !== replicaSource) {
        if (replica.model) replica.group.remove(replica.model);
        replica.source = replicaSource;
        replica.model = replicaSource?.clone(true);
        if (replica.model) replica.group.add(replica.model);
      }
      if (replica.model) replica.model.visible = showModel;
      replica.sprite.visible = !showModel;
      replica.sprite.material = ghost.material;
      replica.sprite.scale.copy(ghost.scale);
      replica.group.position.set(copy.x, surface.heightAt(copy.x, copy.z), copy.z);
      replica.group.rotation.y = THREE.MathUtils.degToRad(copy.rotation ?? 0);
    }
    if (!state) return;
    ghost.visible = !showModel;
    ghostDirection.setLength(showModel ? featureGhostAsset.arrowLength : 55, 13, 9);
    featureGhostLayer.position.set(state.x, surface.heightAt(state.x, state.z), state.z);
    featureGhostLayer.rotation.y = THREE.MathUtils.degToRad(state.rotation);
  }

  function loadFeatureGhost(type) {
    const candidate = { type, model: null };
    if (featureGhostAsset?.model) featureGhostLayer.remove(featureGhostAsset.model);
    featureGhostAsset = candidate;
    featureAssets.get(type).then(asset => {
      if (!asset || featureGhostAsset !== candidate) return;
      candidate.model = asset.ghost;
      candidate.arrowLength = THREE.MathUtils.clamp(Math.max(asset.size.x, asset.size.z) * .75 + 15, 30, 95);
      featureGhostLayer.add(candidate.model);
      updateFeatureGhost();
      requestRender();
    });
  }

  function metalLabelMaterial(readout) {
    const key = `${readout.strength}/${readout.estimate}/${readout.mex}`;
    if (!metalLabels.has(key)) metalLabels.set(key, makeMetalLabel(readout));
    return metalLabels.get(key);
  }

  function placeMetalLabel(rows, left, right, center, height) {
    const minY = labelHeight / 2;
    const maxY = height - minY;
    const origin = Math.min(maxY, Math.max(minY, center));
    for (let step = 0; step * labelPitch < height; step++) {
      for (const offset of step === 0 ? [0] : [-step * labelPitch, step * labelPitch]) {
        const y = origin + offset;
        if (y < minY || y > maxY) continue;
        const row = Math.floor(y / labelPitch);
        const overlaps = [row - 1, row, row + 1].some(index => rows.get(index)?.some(label =>
          Math.abs(label.y - y) < labelPitch && label.left < right + 2 && label.right + 2 > left));
        if (overlaps) continue;
        if (!rows.has(row)) rows.set(row, []);
        rows.get(row).push({ left, right, y });
        return y;
      }
    }
    return origin;
  }

  function sizeMetalLabels() {
    if (!showMetalLabels || !markers.metal.size) return;
    camera.updateMatrixWorld();
    const widthPx = canvas.clientWidth, heightPx = Math.max(1, canvas.clientHeight);
    const projectionScale = 2 / (camera.projectionMatrix.elements[5] * heightPx);
    const rows = new Map();
    const ordered = [...markers.metal.values()].sort((a, b) => b.userData.label.renderOrder - a.userData.label.renderOrder);
    for (const marker of ordered) {
      const label = marker.userData.label;
      const depth = -labelPosition.copy(marker.position).applyMatrix4(camera.matrixWorldInverse).z;
      label.visible = depth > camera.near;
      if (!label.visible) continue;
      const worldPerPixel = depth * projectionScale;
      const scale = worldPerPixel / marker.scale.x;
      const { width, height } = label.material.map.image;
      const labelWidth = labelHeight * width / height;
      label.scale.set(labelWidth * scale, labelHeight * scale, 1);
      labelPosition.applyMatrix4(camera.projectionMatrix);
      const x = (labelPosition.x + 1) * widthPx / 2, y = (1 - labelPosition.y) * heightPx / 2;
      const gap = marker.scale.x * .39 / worldPerPixel + 3;
      const flip = x + gap + labelWidth > widthPx && x - gap - labelWidth >= 0;
      label.center.x = flip ? 1 + gap / labelWidth : -gap / labelWidth;
      const left = flip ? x - gap - labelWidth : x + gap;
      const visible = x >= 0 && x <= widthPx && y >= 0 && y <= heightPx;
      const resolvedY = visible ? placeMetalLabel(rows, left, left + labelWidth, y, heightPx) : y;
      label.center.y = .5 + (resolvedY - y) / labelHeight;
    }
  }

  let frame = 0;
  function requestRender() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      sizeMetalLabels();
      positionSplineElevation();
      renderer.render(scene, camera);
      compass.style.setProperty('--north', `${-controls.getAzimuthalAngle()}rad`);
    });
  }
  controls.addEventListener('change', requestRender);
  gizmo.addEventListener('change', requestRender);
  gizmo.addEventListener('dragging-changed', ({ value }) => {
    controls.enabled = !value;
    const events = gizmo.object === imageTarget ? imageEvents : projectionEvents;
    if (value) {
      scaleAtDragStart.copy(gizmo.object.scale);
      events?.start();
    }
    else if (gizmo.enabled) {
      canvas.dataset.cursor = 'place';
      events?.end?.();
    }
  });
  gizmo.addEventListener('objectChange', () => {
    const mode = gizmo.getMode();
    if (gizmo.object === imageTarget) {
      if (mode === 'scale') {
        const axis = gizmo.axis === 'Z' ? 'z' : 'x';
        const value = imageTarget.scale[axis];
        imageTarget.scale.setScalar(Number.isFinite(value) ? THREE.MathUtils.clamp(value, .01, 32) : scaleAtDragStart.x);
      }
      const { x, z } = imageTarget.position;
      const { y, w } = imageTarget.quaternion;
      imageEvents?.move({ x: x - map.worldX / 2, z: z - map.worldZ / 2,
        rotation: THREE.MathUtils.euclideanModulo(THREE.MathUtils.radToDeg(-2 * Math.atan2(y, w)), 360),
        scale: imageTarget.scale.x });
      return;
    }
    if (mode === 'translate') {
      projectionModel.position.copy(gizmoTarget.position);
      projectionModel.position.y /= HEIGHT_SCALE;
    } else if (mode === 'rotate') projectionModel.quaternion.copy(gizmoTarget.quaternion);
    else {
      for (const axis of ['x', 'y', 'z']) {
        // Keep a positive scale when a drag crosses the pivot.
        const value = gizmoTarget.scale[axis];
        gizmoTarget.scale[axis] = Number.isFinite(value) ? Math.max(scaleAtDragStart[axis] * .001, value) : projectionModel.scale[axis];
      }
      projectionModel.scale.copy(gizmoTarget.scale);
    }
    projectionModel.updateMatrix();
    projectionEvents?.move(mode, projectionModel);
  });

  function endGizmoDrag() {
    if (gizmo.dragging) gizmo.pointerUp(null);
  }
  canvas.addEventListener('pointercancel', endGizmoDrag);
  canvas.addEventListener('lostpointercapture', endGizmoDrag);
  window.addEventListener('blur', endGizmoDrag);

  function syncGizmoTransform() {
    if (!projectionModel || gizmo.dragging) return;
    gizmoTarget.position.copy(projectionModel.position);
    gizmoTarget.position.y *= HEIGHT_SCALE;
    gizmoTarget.quaternion.copy(projectionModel.quaternion);
    gizmoTarget.scale.copy(projectionModel.scale);
    gizmoTarget.updateMatrixWorld();
  }

  function configureGizmo(mode, isImage) {
    gizmo.axis = null;
    gizmo.setMode(mode);
    gizmo.setSpace(mode === 'scale' ? 'local' : 'world');
    gizmo.showX = gizmo.showZ = !isImage || mode !== 'rotate';
    gizmo.showY = !isImage || mode === 'rotate';
  }

  function syncProjectionGizmo() {
    const target = imageEvents ? imageTarget : gizmoEnabled && projectionModel ? gizmoTarget : undefined;
    if (target === gizmo.object) return;
    endGizmoDrag();
    if (target) {
      if (target === gizmoTarget) syncGizmoTransform();
      configureGizmo(target === imageTarget ? imageMode : projectionMode, target === imageTarget);
      gizmo.attach(target);
      gizmo.enabled = true;
    } else {
      gizmo.detach();
      gizmo.enabled = false;
    }
    requestRender();
  }

  function setWaterLevel(level, preview = false) {
    waterLevel = level;
    water.position.y = level * HEIGHT_SCALE;
    water.visible = level > map.minHeight;
    surface.detailPreview.groundPaint.setWaterLevel(level);
    if (!preview) surface.setMovementOverlay(movementOverlay, waterLevel);
    requestRender();
  }

  let topDown = false;
  function setView(top) {
    topDown = top;
    controls.enableRotate = !top;
    controls.mouseButtons.LEFT = top ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.touches.ONE = top ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    const x = map.worldX / 2, z = map.worldZ / 2;
    const scale = Math.max(map.worldX, map.worldZ) / 2048;
    controls.maxDistance = 12500 * Math.max(1, scale);
    controls.cursor.set(x, 75, z);
    controls.maxTargetRadius = Math.max(x, z) * 1.35;
    camera.far = 20000 * Math.max(1, scale);
    camera.updateProjectionMatrix();
    controls.target.set(x, top ? 76 : 12, z);
    const fit = scale * Math.max(1, (top ? 1.12 : 1.20) / camera.aspect);
    if (top) camera.position.set(x, 76 + 3274 * fit, z + .8);
    else camera.position.set(x + 1690 * fit, 12 + 2083 * fit, z + 2140 * fit);
    controls.update();
    camera.updateMatrixWorld();
    requestRender();
  }

  let firstResize = true;
  new ResizeObserver(() => {
    camera.aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight, false);
    if (firstResize) {
      firstResize = false;
      setView(topDown);
    }
    requestRender();
  }).observe(container);

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const headingPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  const headingTarget = new THREE.Vector3();
  function aim(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    if (Math.abs(pointer.x) > 1 || Math.abs(pointer.y) > 1) return false;
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    return true;
  }

  return {
    canvas, setView, setWaterLevel, redraw: requestRender,
    get projectionHandleActive() { return gizmo.enabled && gizmo.axis !== null; },
    get projectionDragging() { return gizmo.dragging; },
    get mapImageDragging() { return gizmo.dragging && gizmo.object === imageTarget; },
    setMapImageGizmo(pose, mode, events) {
      if (gizmo.dragging) return;
      imageEvents = pose ? events : null;
      imageMode = mode;
      if (pose) {
        const x = map.worldX / 2 + pose.x, z = map.worldZ / 2 + pose.z;
        imageTarget.position.set(x, surface.heightAt(x, z) + 4, z);
        imageTarget.rotation.set(0, -THREE.MathUtils.degToRad(pose.rotation), 0);
        imageTarget.scale.setScalar(pose.scale);
        imageTarget.updateMatrixWorld();
        if (gizmo.object === imageTarget) configureGizmo(mode, true);
      }
      syncProjectionGizmo();
      requestRender();
    },
    setProjectionModel(model, events) {
      endGizmoDrag();
      projectionLayer.clear();
      projectionLayer.add(model);
      projectionModel = model;
      projectionEvents = events;
      syncGizmoTransform();
      syncProjectionGizmo();
      requestRender();
    },
    enableProjectionGizmo(enabled) {
      gizmoEnabled = enabled;
      syncProjectionGizmo();
    },
    updateProjectionTransform() {
      syncGizmoTransform();
      requestRender();
    },
    setProjectionMode(mode) {
      projectionMode = mode;
      if (gizmo.dragging || gizmo.object === imageTarget) return;
      configureGizmo(mode, false);
      requestRender();
    },
    setMap(next, heights, colors, preserveView = false) {
      const replacement = terrainMesh(next, heights, colors);
      if (surface) {
        surface.detailPreview.dispose();
        for (const mesh of [surface.ground, surface.rim, surface.sides]) {
          scene.remove(mesh);
          mesh.geometry.dispose();
          mesh.material.map?.dispose();
          mesh.material.dispose();
        }
      }
      map = next;
      surface = replacement;
      for (const outline of terrainOutlines.values()) fitTerrainOutline(outline);
      scene.add(surface.ground, surface.rim, surface.sides);
      grid.position.set(map.worldX / 2, -15, map.worldZ / 2);
      const scale = Math.max(map.worldX, map.worldZ) / 2048;
      grid.scale.set(scale, 1, scale);
      water.position.set(map.worldX / 2, water.position.y, map.worldZ / 2);
      water.scale.set(map.worldX, 1, map.worldZ);
      water.material.map.repeat.set(map.worldX / 384, map.worldZ / 384);
      setWaterLevel(waterLevel);
      if (!preserveView) setView(topDown);
    },
    elevationAt(point) {
      return surface.heightAt(point.x, point.z, false) / HEIGHT_SCALE;
    },
    setGroundPaint(tiles, colors, coverage, dirty, bounds, grain, grainMask, automatic, tint, shape, water) {
      surface.detailPreview.groundPaint.set(tiles, colors, coverage, dirty, bounds, renderer.capabilities.maxTextureSize,
        grain, grainMask, automatic, tint, shape, water);
      requestRender();
    },
    clearWaterPreview() {
      if (surface.detailPreview.groundPaint.clearWaterPreview()) requestRender();
    },
    setSculptPreview(pixels, bounds, rules) {
      surface.detailPreview.groundPaint.setSculptPreview(pixels, bounds, rules);
      requestRender();
    },
    updateTextureStrokePreview(mask, bounds, layer, automatic) {
      surface.detailPreview.groundPaint.setTextureStroke(mask, bounds, layer, automatic, renderer.capabilities.maxTextureSize);
      requestRender();
    },
    clearTextureStrokePreview() {
      surface.detailPreview.groundPaint.clearTextureStroke();
      requestRender();
    },
    get maxMapImageTextureSize() { return renderer.capabilities.maxTextureSize; },
    get maxMapImageTextureLayers() {
      const gl = renderer.getContext();
      return gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
    },
    setFullMapImage(...settings) {
      surface.detailPreview.mapImage.set(renderer, ...settings);
      requestRender();
    },
    updateDetailTile(id, tile) {
      if (surface.detailPreview.updateTile(id, tile)) requestRender();
    },
    setDetailPreview(weights, tiles, bounds) {
      surface.detailPreview.set(weights, tiles, requestRender, renderer.capabilities.maxTextureSize, bounds);
      requestRender();
    },
    setTerrainPreview(result, colors) {
      if (surface.setPreview(result, colors)) {
        updateMarkerHeights();
        requestRender();
      }
    },
    setSlopeMaskOverlay(mask) {
      if (surface.setMaskOverlay(mask)) requestRender();
    },
    setMovementOverlay(overlay) {
      movementOverlay = overlay;
      water.material.opacity = overlay ? .24 : .63;
      surface.setMovementOverlay(overlay, waterLevel);
      requestRender();
    },
    setTextureBrushPreview(bounds, colors) {
      if (surface.setBrushPreview(bounds, colors)) requestRender();
    },
    updateTerrain(bounds, heightsChanged = true) {
      const regions = Array.isArray(bounds) ? bounds : [bounds];
      if (heightsChanged) {
        for (const region of regions) surface.updateHeights(region);
        const step = map.heightStep;
        for (const outline of terrainOutlines.values()) {
          const { x0, x1, z0, z1 } = outline.userData.bounds;
          if (regions.some(region => !region ||
              x0 <= (region.x1 + 1) * step && x1 >= (region.x0 - 1) * step &&
              z0 <= (region.z1 + 1) * step && z1 >= (region.z0 - 1) * step)) fitTerrainOutline(outline);
        }
        updateMarkerHeights();
      } else for (const region of regions) surface.updateColors(region);
      requestRender();
    },
    showBrush(point, radius, color, copies = [point]) {
      brushRing.visible = Boolean(point);
      if (point) {
        let count = 0;
        for (const center of copies) {
          const position = center.outline ?? (angle => [center.x + Math.cos(angle) * radius, center.z + Math.sin(angle) * radius]);
          let [x, z] = position(0);
          for (let i = 1; i <= 64; i++) {
            const [nx, nz] = position(i * Math.PI / 32);
            if (Math.min(x, z, nx, nz) >= 0 && Math.max(x, nx) <= map.worldX && Math.max(z, nz) <= map.worldZ) {
              brushPositions.setXYZ(count++, x, surface.heightAt(x, z) + 4, z);
              brushPositions.setXYZ(count++, nx, surface.heightAt(nx, nz) + 4, nz);
            }
            x = nx;
            z = nz;
          }
        }
        brushPositions.needsUpdate = true;
        brushGeometry.setDrawRange(0, count);
        brushRing.material.color.set(color);
      }
      requestRender();
    },
    setOverlayVisibility({ shapes, mex, mexLabels, starts }) {
      terrainOutlineLayer.visible = shapes;
      // The label is a child of the marker, so hide only the marker's material.
      metalMaterial.visible = selectedMaterial.visible = mex;
      showMetalLabels = mexLabels;
      showStartMarkers = starts;
      for (const marker of markers.start.values()) marker.visible = starts;
      if (!mexLabels) {
        for (const marker of markers.metal.values()) marker.userData.label.visible = false;
      }
      requestRender();
    },
    setTerrainShapeOverlays(shapes, mode, active) {
      outlineMode = mode;
      activeOutline = active;
      const keep = new Set();
      for (const shape of shapes) {
        keep.add(shape.id);
        let outline = terrainOutlines.get(shape.id);
        if (shape.id === activeOutline) {
          if (outline) styleTerrainOutline(outline);
          continue;
        }
        if (outline?.userData.shape !== shape) {
          if (outline) {
            outline.removeFromParent();
            outline.geometry.dispose();
          }
          outline = createTerrainOutline(shape);
          terrainOutlines.set(shape.id, outline);
          terrainOutlineLayer.add(outline);
        }
        styleTerrainOutline(outline);
      }
      for (const [id, outline] of terrainOutlines) {
        if (keep.has(id)) continue;
        outline.removeFromParent();
        outline.geometry.dispose();
        terrainOutlines.delete(id);
      }
      requestRender();
    },
    setTerrainShapeHover(id) {
      if (hoveredOutline === id) return;
      const previous = terrainOutlines.get(hoveredOutline);
      hoveredOutline = id;
      const current = terrainOutlines.get(id);
      if (previous) styleTerrainOutline(previous);
      if (current) styleTerrainOutline(current);
      if (previous || current) requestRender();
    },
    showRampHandles(start, end) {
      for (const [index, point] of [start, end].entries()) {
        const handle = rampHandles[index];
        handle.visible = Boolean(point);
        if (point) handle.position.set(point.x, surface.heightAt(point.x, point.z) + 3, point.z);
      }
      requestRender();
    },
    rampHandleAt(event) {
      if (!aim(event)) return null;
      const hit = raycaster.intersectObjects(rampHandles.filter(handle => handle.visible), false)[0];
      return hit?.object.userData.endpoint ?? null;
    },
    showSpline(path = [], handles = [], tangents = [], elevationKnot = null, transforms = []) {
      splineElevationKnot = elevationKnot;
      if (elevationKnot) splineElevationValue.textContent = heightFormat.format(elevationKnot.height);
      const line = [];
      if (path.length) line.push(path[0]);
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 24));
        const from = a.segment === b.segment ? a.t : 0;
        for (let j = 1; j <= steps; j++) {
          const fraction = j / steps;
          line.push({ x: a.x + (b.x - a.x) * fraction, z: a.z + (b.z - a.z) * fraction,
            segment: b.segment, t: from + (b.t - from) * fraction });
        }
      }
      splineLineSamples = line;
      drawSplineLine(splineLine, line);
      const segments = [];
      for (const transform of transforms) {
        const points = line.map(point => symmetryPoint(point, transform));
        for (let i = 1; i < points.length; i++) segments.push(points[i - 1], points[i]);
      }
      drawSplineLine(splineCopies, segments);
      drawSplineLine(splineTangents, tangents);
      for (let i = 0; i < handles.length; i++) {
        const handle = handles[i];
        let sprite = splineHandles[i];
        if (!sprite) {
          sprite = new THREE.Sprite(splineMaterials.knot);
          sprite.renderOrder = 9;
          splineHandles.push(sprite);
          scene.add(sprite);
        }
        const marker = handle.kind === 'knot' ? (handle.active ? 'active' : handle.selected ? 'selected' : 'knot') :
          handle.kind === 'width' ? 'width' : 'control';
        sprite.name = `spline-${handle.kind}-${handle.index}${handle.kind === 'width' ? `-${handle.side}` : ''}`;
        sprite.material = splineMaterials[marker];
        sprite.scale.setScalar(handle.kind === 'knot' ? .054 : .044);
        sprite.position.set(handle.x, surface.heightAt(handle.x, handle.z) + 6, handle.z);
        sprite.userData.handle = handle;
        sprite.visible = true;
      }
      for (let i = handles.length; i < splineHandles.length; i++) splineHandles[i].visible = false;
      requestRender();
    },
    splineHandleAt(event) {
      if (!aim(event)) return null;
      if (!splineElevation.hidden && splineElevationKnot) {
        const { left, right, top, bottom } = splineElevationGrip.getBoundingClientRect();
        if (event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom) {
          return splineElevationKnot;
        }
      }
      const hit = raycaster.intersectObjects(splineHandles.filter(handle => handle.visible), false)[0];
      return hit?.object.userData.handle ?? null;
    },
    splineHeightPerPixel({ x, z }) {
      camera.updateMatrixWorld();
      const depth = -splineProjection.set(x, surface.heightAt(x, z) + 6, z).applyMatrix4(camera.matrixWorldInverse).z;
      // Keep the handle responsive even when the vertical axis points toward the camera.
      const vertical = Math.max(.5, Math.abs(camera.matrixWorld.elements[5]));
      return Math.min(8, 2 * depth / (camera.projectionMatrix.elements[5] * canvas.clientHeight * HEIGHT_SCALE * vertical));
    },
    splineSegmentAt(event) {
      if (!splineLine.visible || !aim(event)) return null;
      const rect = canvas.getBoundingClientRect();
      const cursorX = event.clientX - rect.left, cursorY = event.clientY - rect.top;
      const positions = splineLine.geometry.attributes.position;
      function project(index) {
        splineProjection.fromBufferAttribute(positions, index).applyMatrix4(camera.matrixWorldInverse);
        const depth = -splineProjection.z;
        if (depth < camera.near || depth > camera.far) return null;
        splineProjection.applyMatrix4(camera.projectionMatrix);
        return { x: (splineProjection.x + 1) * rect.width / 2, y: (1 - splineProjection.y) * rect.height / 2, depth };
      }
      let closest = 9 ** 2, hit = null;
      let a = project(0);
      for (let i = 1; i < splineLineSamples.length; i++) {
        const b = project(i);
        if (a && b) {
          const dx = b.x - a.x, dy = b.y - a.y;
          const length = dx * dx + dy * dy;
          if (length) {
            const alpha = THREE.MathUtils.clamp(((cursorX - a.x) * dx + (cursorY - a.y) * dy) / length, 0, 1);
            const distance = (cursorX - a.x - alpha * dx) ** 2 + (cursorY - a.y - alpha * dy) ** 2;
            if (distance < closest) {
              const sample = splineLineSamples[i], previous = splineLineSamples[i - 1];
              const from = previous.segment === sample.segment ? previous.t : 0;
              const fraction = alpha * a.depth / ((1 - alpha) * b.depth + alpha * a.depth);
              hit = { segment: sample.segment, t: from + (sample.t - from) * fraction };
              closest = distance;
            }
          }
        }
        a = b;
      }
      return hit;
    },
    groundPoint(event, raster) {
      return aim(event) ? surface.intersect(raycaster.ray, raster) : null;
    },
    headingAt(point, event) {
      if (!aim(event)) return null;
      headingPlane.constant = -surface.heightAt(point.x, point.z);
      if (!raycaster.ray.intersectPlane(headingPlane, headingTarget)) return null;
      const dx = headingTarget.x - point.x, dz = headingTarget.z - point.z;
      if (Math.hypot(dx, dz) < 1) return null;
      return (Math.round(THREE.MathUtils.radToDeg(Math.atan2(dx, dz))) + 360) % 360;
    },
    markerAt(event, groundPoint, kind) {
      if (!aim(event)) return null;
      const kinds = kind ? [kind] : Object.keys(markers);
      const candidates = kinds.filter(key => (key !== 'metal' || metalMaterial.visible) && (key !== 'start' || showStartMarkers))
        .flatMap(key => [...markers[key].values()].filter(marker => !marker.userData.readOnly).map(marker =>
          marker.visible ? marker : marker.userData.featureModel));
      const hit = raycaster.intersectObjects(candidates, true).find(result => result.object.userData.ref);
      if (!hit || (groundPoint && hit.distance > camera.position.distanceTo(groundPoint))) return null;
      return hit.object.userData.ref;
    },
    setMarkers(kind, positions, selected) {
      const group = markers[kind];
      const [size, selectedSize] = kind === 'metal' ? [METAL_MARKER_SIZE, SELECTED_METAL_MARKER_SIZE] :
        kind === 'start' ? [94, 126] : [72, 96];
      if (kind === 'feature') featureDirection.visible = selected != null;
      const present = new Set(positions.map(point => point.id));
      for (const [id, marker] of group) {
        if (present.has(id)) continue;
        scene.remove(marker);
        if (marker.userData.featureModel) scene.remove(marker.userData.featureModel);
        group.delete(id);
        if (kind === 'start') {
          for (const material of marker.userData.materials) {
            material.map.dispose();
            material.dispose();
          }
        }
      }
      const currentLabels = new Set();
      for (const { id, x, z, readout, icon, rotation, type, readOnly } of positions) {
        const material = readout ? metalLabelMaterial(readout) : null;
        let marker = group.get(id);
        if (!marker) {
          const color = id % 2 === 0 ? '#99ccff' : '#c1b6ff';
          const materials = kind === 'start'
            ? [makeMarker(color, String(id + 1)), makeMarker(color, String(id + 1), true)]
            : kind === 'feature' ? featureMaterials[icon] : [metalMaterial, selectedMaterial];
          marker = new THREE.Sprite(materials[0]);
          marker.renderOrder = 2;
          marker.userData = { ref: { kind, id }, materials, readOnly };
          if (kind === 'metal') {
            const label = new THREE.Sprite(material);
            label.renderOrder = 3;
            marker.userData.label = label;
            marker.add(label);
          }
          group.set(id, marker);
          scene.add(marker);
        }
        if (kind === 'start') marker.visible = showStartMarkers;
        const active = id === selected;
        marker.material = marker.userData.materials[Number(active)];
        marker.scale.setScalar(active ? selectedSize : size);
        if (kind === 'feature') {
          Object.assign(marker.userData, { rotation, type, selected: active });
          updateFeatureModel(marker);
        }
        if (kind === 'metal') {
          const label = marker.userData.label;
          label.material = material;
          label.visible = showMetalLabels;
          label.renderOrder = active ? 4 : 3;
          currentLabels.add(material);
        }
        putOnGround(marker, x, z);
      }
      if (kind === 'metal') {
        for (const [key, material] of metalLabels) {
          if (currentLabels.has(material)) continue;
          material.map.dispose();
          material.dispose();
          metalLabels.delete(key);
        }
      }
      requestRender();
    },
    moveMarker({ kind, id }, x, z) {
      const marker = markers[kind].get(id);
      putOnGround(marker, x, z);
      requestRender();
    },
    setFeatureDisplay(models) {
      showFeatureModels = models;
      for (const marker of markers.feature.values()) updateFeatureModel(marker);
      if (models && featureGhostState && featureGhostAsset?.type !== featureGhostState.type) {
        loadFeatureGhost(featureGhostState.type);
      }
      updateFeatureGhost();
      requestRender();
    },
    reloadFeatureModels() {
      const previous = featureAssets;
      featureAssets = createFeatureModels(importId);
      if (featureGhostAsset?.model) featureGhostLayer.remove(featureGhostAsset.model);
      featureGhostAsset = null;
      for (const marker of markers.feature.values()) {
        if (marker.userData.featureModel) scene.remove(marker.userData.featureModel);
        delete marker.userData.featureModel;
        delete marker.userData.modelRequested;
        updateFeatureModel(marker);
      }
      if (showFeatureModels && featureGhostState) loadFeatureGhost(featureGhostState.type);
      updateFeatureGhost();
      requestRender();
      previous.dispose();
    },
    featureSize(type) {
      return featureAssets.get(type).then(asset => asset?.size);
    },
    showGhost(point, kind, feature, copies = []) {
      ghost.visible = Boolean(point);
      featureGhostState = point && kind === 'feature' ? { ...point, ...feature } : null;
      ghostCopyPositions = point ? copies : [];
      while (ghostCopies.length < ghostCopyPositions.length) {
        const group = new THREE.Group();
        const sprite = new THREE.Sprite(ghostMaterials.metal);
        sprite.position.y = 35;
        sprite.renderOrder = 2;
        group.add(sprite);
        scene.add(group);
        ghostCopies.push({ group, sprite });
      }
      if (point) {
        ghost.material = kind === 'feature' ? featureGhosts[feature.icon] : ghostMaterials[kind];
        ghost.scale.setScalar(kind === 'metal' ? METAL_MARKER_SIZE : kind === 'feature' ? 72 : 90);
        putOnGround(ghost, point.x, point.z);
      }
      if (featureGhostState && showFeatureModels && featureGhostAsset?.type !== feature.type) loadFeatureGhost(feature.type);
      updateFeatureGhost();
      requestRender();
    },
  };
}
