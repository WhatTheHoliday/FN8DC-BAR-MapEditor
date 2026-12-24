import { t } from './i18n.js';
import { symmetryTransforms } from '/mirror.js';
import { rangeValue, setRangeValue } from '/range-number.js';
import * as THREE from 'three';

const AXES = ['x', 'y', 'z'];
const SOFT_PREVIEW_CELLS = 32768;

function continuousAngles(rotation, previous) {
  const [x, y, z] = AXES.map(axis => THREE.MathUtils.radToDeg(rotation[axis]));
  // XYZ Euler angles have two equivalent branches, which switch at a 90° middle angle.
  const candidates = [[x, y, z], [x + 180, 180 - y, z + 180]].map(angles =>
    angles.map((angle, i) => angle + 360 * Math.round((previous[i] - angle) / 360)));
  const distance = angles => angles.reduce((sum, angle, i) => sum + (angle - previous[i]) ** 2, 0);
  return distance(candidates[0]) <= distance(candidates[1]) ? candidates[0] : candidates[1];
}

async function loadModel(file) {
  if (/\.obj$/i.test(file.name)) {
    const { OBJLoader } = await import('/vendor/loaders/OBJLoader.js');
    return new OBJLoader().parse(await file.text());
  }
  if (!/\.glb$/i.test(file.name)) throw new Error(t('Wähle ein 3D-Modell im Format GLB oder OBJ.'));
  const { GLTFLoader } = await import('/vendor/loaders/GLTFLoader.js');
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(url => {
    if (/^(data:|blob:)/i.test(url)) return url;
    throw new Error(t('Die GLB-Datei muss ihre Geometrie eingebettet enthalten.'));
  });
  const loader = new GLTFLoader(manager);
  loader.register(parser => ({
    name: 'terrain-model-preview',
    beforeRoot() {
      // The height projection needs only triangles. Avoid decoding material textures.
      for (const mesh of parser.json.meshes ?? []) {
        for (const primitive of mesh.primitives) delete primitive.material;
      }
    },
  }));
  return (await loader.parseAsync(await file.arrayBuffer(), '')).scene;
}

function makePreview(source) {
  const parts = [];
  const geometries = new Set(), materials = new Set();
  source.updateMatrixWorld(true);
  source.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of [].concat(object.material ?? [])) materials.add(material);
  });
  try {
    let vertices = 0;
    source.traverseVisible(mesh => {
      if (!mesh.isMesh || !mesh.geometry.attributes.position) return;
      const { index, attributes, drawRange } = mesh.geometry;
      const count = index?.count ?? attributes.position.count;
      const start = drawRange.start;
      const end = Math.min(count, start + drawRange.count);
      const length = Math.floor((end - start) / 3) * 3;
      if (length <= 0) return;
      const instances = mesh.isInstancedMesh ? mesh.count : 1;
      vertices += length * instances;
      if (vertices > 3_000_000) throw new Error(t('Das Modell enthält über eine Million Dreiecke. Verringere die Polygonzahl für die Höhenprojektion.'));
      parts.push({ mesh, index, start, length, instances });
    });
    if (!vertices) throw new Error(t('Die Datei enthält keine sichtbaren Dreiecksflächen.'));
    const positions = new Float32Array(vertices * 3);
    const point = new THREE.Vector3();
    const origin = new THREE.Vector3();
    const instance = new THREE.Matrix4(), matrix = new THREE.Matrix4();
    const box = new THREE.Box3();
    let offset = 0;
    for (const { mesh, index, start, length, instances } of parts) {
      for (let j = 0; j < instances; j++) {
        matrix.copy(mesh.matrixWorld);
        if (mesh.isInstancedMesh) {
          mesh.getMatrixAt(j, instance);
          matrix.multiply(instance);
        }
        for (let i = start; i < start + length; i++) {
          mesh.getVertexPosition(index ? index.getX(i) : i, point).applyMatrix4(matrix);
          if (![point.x, point.y, point.z].every(Number.isFinite)) throw new Error(t('Das Modell enthält ungültige Koordinaten.'));
          if (offset === 0) origin.copy(point);
          point.sub(origin);
          point.toArray(positions, offset);
          offset += 3;
          box.expandByPoint(point);
        }
      }
    }
    const size = box.getSize(new THREE.Vector3());
    if (!Number.isFinite(size.length()) || size.length() === 0) throw new Error(t('Das Modell hat keine nutzbare Größe.'));
    const pivot = box.getCenter(new THREE.Vector3());
    pivot.y = box.min.y;
    // Shift to the model's bottom center so placement and uniform scaling share a pivot.
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] -= pivot.x;
      positions[i + 1] -= pivot.y;
      positions[i + 2] -= pivot.z;
    }
    return projectionModel(positions, size);
  } finally {
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
  }
}

function projectionModel(positions, size) {
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  const dense = positions.length / 3 > 180000;
  const fill = new THREE.MeshStandardMaterial({ color: '#81b8f1', opacity: .73, transparent: true,
    side: THREE.DoubleSide, depthWrite: false, roughness: .88, forceSinglePass: dense });
  const edges = new THREE.MeshBasicMaterial({ color: '#b2d8ff', wireframe: true, opacity: .20,
    transparent: true, depthTest: false, depthWrite: false });
  const preview = new THREE.Group();
  const skin = new THREE.Mesh(geometry, fill);
  skin.renderOrder = 3;
  preview.add(skin);
  if (!dense) {
    const wire = new THREE.Mesh(geometry, edges);
    wire.renderOrder = 4;
    preview.add(wire);
  }
  return { preview, positions, size, dispose() { geometry.dispose(); fill.dispose(); edges.dispose(); } };
}

export function createModelTool({
  view, getMap, getHeights, getMirror, canProject, onProject, onPreview, onResetSelection, onBusy, status, onUndo, onGizmoDragStart,
}) {
  const $ = id => document.getElementById(id);
  const form = $('model-form');
  const input = $('model-file');
  const action = $('project-model');
  const cancel = $('cancel-projection');
  const transition = $('projection-transition');
  const projectionMode = $('projection-mode');
  const projectionMaterial = $('projection-material');
  const projectionSlopeMask = $('projection-slope-mask');
  const previewEnabled = $('projection-preview');
  const previewStatus = $('projection-preview-status');
  const fields = Object.fromEntries(['x', 'y', 'z', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'].map(key => [key, $(`model-${key}`)]));
  const uniformScale = $('model-scale');
  const scaleFields = [fields.sx, fields.sy, fields.sz];
  const modeButtons = [...$('model-modes').querySelectorAll('button[data-mode]')];
  const modeHints = {
    translate: t('Ziehe einen Pfeil oder eine Ebene. Ein Klick aufs Gelände setzt X und Z.'),
    rotate: t('Ziehe einen farbigen Ring, um das Modell um die jeweilige Achse zu drehen.'),
    scale: t('Ziehe einen farbigen Achsengriff oder skaliere proportional am weißen Mittelgriff.'),
  };
  let model = null;
  let loading = false;
  let projector = null;
  let previewWorker = null;
  let previewTimer = 0;
  let nextLivePreview = 0;
  let previewGeneration = 0;
  let queuedPreview = null;
  let runningPreview = null;
  let previewRaster = null;
  let previewBounds = null;
  let previewResult = null;
  let active = false;
  let pending = false;
  let editingSaved = false;
  let mode = 'translate';

  function setMode(next) {
    if (view.projectionDragging) return;
    mode = next;
    view.setProjectionMode(mode);
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    $('model-gizmo-hint').textContent = modeHints[mode];
  }

  for (const button of modeButtons) button.addEventListener('click', () => setMode(button.dataset.mode));

  function syncUniformScale() {
    const [x, y, z] = scaleFields.map(field => field.valueAsNumber);
    uniformScale.value = x === y && y === z ? x : '';
  }

  function validScales() {
    return scaleFields.every(field => field.valueAsNumber > 0) &&
      (uniformScale.value === '' || uniformScale.valueAsNumber > 0);
  }

  function transformValues() {
    return Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.valueAsNumber]));
  }

  function readTransform() {
    const values = transformValues();
    if (!model || !Object.values(values).every(Number.isFinite) || !validScales()) return false;
    const { x, y, z, rx, ry, rz, sx, sy, sz } = values;
    model.preview.position.set(x, y, z);
    model.preview.rotation.set(...[rx, ry, rz].map(angle => THREE.MathUtils.degToRad(angle % 360)));
    model.preview.scale.set(sx, sy, sz);
    model.preview.updateMatrix();
    view.updateProjectionTransform();
    return true;
  }

  function projectionRequest(map, interactive = false) {
    const matrix = model.preview.matrix;
    const copies = symmetryTransforms(map, getMirror()).map(({ x, z, xx, xz, zx, zz }) =>
      new THREE.Matrix4().set(xx, 0, xz, x, 0, 1, 0, 0, zx, 0, zz, z, 0, 0, 0, 1).multiply(matrix).elements);
    return { matrix: matrix.elements, copies, interactive,
      mode: projectionMode.value, transitionWidth: rangeValue(transition) };
  }

  function runProjection(onResult, onError) {
    const positions = model.positions.slice();
    const heights = getHeights().slice();
    const worker = new Worker('/model-projection.js', { type: 'module' });
    worker.addEventListener('message', ({ data }) => onResult(worker, data));
    worker.addEventListener('error', () => onError(worker));
    try {
      const map = getMap();
      worker.postMessage({ positions, heights, map, ...projectionRequest(map) }, [positions.buffer, heights.buffer]);
    } catch (error) {
      worker.terminate();
      throw error;
    }
    return worker;
  }

  function invalidatePreview() {
    clearTimeout(previewTimer);
    previewTimer = 0;
    nextLivePreview = 0;
    previewGeneration++;
    queuedPreview = null;
    previewResult = null;
  }

  function stopPreviewJob() {
    invalidatePreview();
    previewWorker?.terminate();
    previewWorker = null;
    runningPreview = null;
    previewRaster = null;
    previewBounds = null;
  }

  function syncModelVisibility() {
    if (!model) return;
    const visible = active && !previewEnabled.checked;
    if (model.preview.visible === visible) return;
    model.preview.visible = visible;
    view.redraw();
  }

  function showPreview(result, message = '') {
    onPreview(result);
    syncModelVisibility();
    previewStatus.value = message;
    previewStatus.hidden = !message;
    view.redraw();
  }

  function clearPreview() {
    stopPreviewJob();
    showPreview(null);
  }

  function restorePreviewRows(baseline, stride) {
    if (!previewBounds) return;
    for (let z = previewBounds.z0; z <= previewBounds.z1; z++) {
      const first = z * stride + previewBounds.x0;
      const last = z * stride + previewBounds.x1 + 1;
      previewRaster.set(baseline.subarray(first, last), first);
    }
    previewBounds = null;
  }

  function receivePreview(result, job) {
    const { bounds, patch } = result;
    const map = getMap();
    const stride = map.cellsX + 1;
    const baseline = getHeights();
    restorePreviewRows(baseline, stride);
    if (bounds) {
      const width = bounds.x1 - bounds.x0 + 1;
      const height = bounds.z1 - bounds.z0 + 1;
      previewRaster ??= baseline.slice();
      for (let z = 0; z < height; z++) {
        previewRaster.set(patch.subarray(z * width, (z + 1) * width), (bounds.z0 + z) * stride + bounds.x0);
      }
      previewBounds = bounds;
    }
    const projected = { ...result, heights: previewRaster ?? baseline };
    if (!job.interactive) previewResult = projected;
    showPreview(projected, job.interactive ? t('Live-Vorschau …') : bounds ? t('Vorschau bereit.') :
      result.hits ? t('Die Projektion ändert das Gelände hier nicht.') : t('Das Modell überdeckt keine Punkte im Höhenraster.'));
  }

  function runQueuedPreview() {
    if (previewTimer || runningPreview || !queuedPreview) return;
    const delay = queuedPreview.interactive ? nextLivePreview - performance.now() : 0;
    if (delay > 0) {
      schedulePreview(delay);
      return;
    }
    const job = runningPreview = queuedPreview;
    queuedPreview = null;
    try {
      const map = getMap();
      const request = { retain: true, previewSampleBudget: SOFT_PREVIEW_CELLS, ...projectionRequest(map, job.interactive) };
      if (previewWorker) {
        previewWorker.postMessage(request);
        return;
      }

      const worker = previewWorker = new Worker('/model-projection.js', { type: 'module' });
      worker.addEventListener('message', ({ data }) => {
        if (worker !== previewWorker) return;
        const finished = runningPreview;
        runningPreview = null;
        if (finished.generation === previewGeneration || (finished.interactive && queuedPreview?.interactive)) {
          const start = performance.now();
          receivePreview(data, finished);
          if (finished.interactive) {
            const rendered = performance.now();
            nextLivePreview = rendered + Math.min(150, rendered - start);
          }
        }
        runQueuedPreview();
      });
      worker.addEventListener('error', () => {
        if (worker !== previewWorker) return;
        stopPreviewJob();
        showPreview(null, t('Vorschau konnte nicht berechnet werden.'));
      });
      const positions = model.positions.slice();
      const heights = getHeights().slice();
      worker.postMessage({ ...request, positions, heights, map }, [positions.buffer, heights.buffer]);
    } catch (error) {
      console.error(error);
      stopPreviewJob();
      showPreview(null, t('Vorschau konnte nicht gestartet werden.'));
    }
  }

  function schedulePreview(delay) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      previewTimer = 0;
      runQueuedPreview();
    }, delay);
  }

  function queuePreview(interactive = false) {
    syncModelVisibility();
    const invalid = interactive ? action.disabled : !form.checkValidity() || !validScales();
    if (!active || !previewEnabled.checked || !model || loading || projector || invalid || (!pending && !editingSaved)) {
      clearPreview();
      return;
    }
    previewResult = null;
    queuedPreview = { generation: ++previewGeneration, interactive };
    if (!interactive || previewStatus.hidden) {
      previewStatus.value = t('Vorschau wird berechnet …');
      previewStatus.hidden = false;
    }
    if (interactive && previewTimer) return;
    schedulePreview(interactive ? 45 : 110);
  }

  function attachModel(next, name) {
    view.setProjectionModel(next.preview, {
      start() {
        onGizmoDragStart();
        invalidatePreview();
        syncModelVisibility();
      },
      end: () => queuePreview(),
      move(transform, preview) {
        if (transform === 'rotate') {
          const previous = AXES.map(axis => fields[`r${axis}`].valueAsNumber || 0);
          const angles = continuousAngles(preview.rotation, previous);
          AXES.forEach((axis, i) => { fields[`r${axis}`].value = Number(angles[i].toFixed(6)); });
        } else {
          for (const axis of AXES) {
            if (transform === 'translate') fields[axis].value = Number(preview.position[axis].toFixed(2));
            else fields[`s${axis}`].value = Number(preview.scale[axis].toPrecision(8));
          }
        }
        if (transform === 'scale') syncUniformScale();
        action.disabled = !form.checkValidity() || !validScales();
        pending = true;
        if (previewEnabled.checked) queuePreview(true);
      },
    });
    model?.dispose();
    model = { ...next, name };
    form.hidden = false;
    const count = next.positions.length / 9;
    $('model-file-info').textContent = `${name} · ${count} ${count === 1 ? t('Dreieck') : t('Dreiecke')}`;
  }

  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    loading = input.disabled = action.disabled = true;
    clearPreview();
    status(t('3D-Modell wird geladen …'));
    try {
      const next = makePreview(await loadModel(file));
      onResetSelection();
      editingSaved = false;
      pending = true;
      attachModel(next, file.name);
      const map = getMap();
      const x = map.worldX / 2, z = map.worldZ / 2;
      const scale = Math.min(Math.min(map.worldX, map.worldZ) / 4 / Math.max(next.size.x, next.size.z),
        (map.maxHeight - map.minHeight) / 2 / next.size.y);
      fields.x.value = x;
      fields.y.value = view.elevationAt({ x, z }).toFixed(2);
      fields.z.value = z;
      fields.rx.value = fields.ry.value = fields.rz.value = 0;
      for (const field of scaleFields) field.value = scale.toPrecision(6);
      syncUniformScale();
      syncModelVisibility();
      readTransform();
      status(t('3D-Modell ist als Höhenvorlage geladen.'));
    } catch (error) {
      status(error.message || t('Das 3D-Modell konnte nicht geladen werden.'), true);
    } finally {
      input.value = '';
      loading = input.disabled = action.disabled = false;
      queuePreview();
    }
  });
  form.addEventListener('input', ({ target }) => {
    if (target !== previewEnabled) pending = true;
    if (target === projectionMaterial || target === projectionSlopeMask) {
      if (previewResult?.bounds) showPreview(previewResult, previewStatus.value);
      else if (!runningPreview && !queuedPreview) queuePreview();
      return;
    }
    if (target === transition || target === previewEnabled || target === projectionMode) {
      if (target === transition) $('projection-transition-value').value = t`${rangeValue(transition)} Einheiten`;
      queuePreview();
      return;
    }
    if (target === uniformScale && uniformScale.valueAsNumber > 0) {
      for (const field of scaleFields) field.value = uniformScale.value;
    } else if (scaleFields.includes(target)) syncUniformScale();
    action.disabled = !readTransform();
    queuePreview();
  });

  function finish() {
    projector.terminate();
    projector = null;
    form.inert = input.disabled = false;
    cancel.hidden = true;
    view.enableProjectionGizmo(active);
    onBusy(false);
  }

  function applyProjection(data) {
    const plan = {
      name: model.name, positions: model.positions,
      size: [model.size.x, model.size.y, model.size.z], transform: transformValues(),
      pose: { position: model.preview.position.toArray(), rotation: model.preview.quaternion.toArray(),
        scale: model.preview.scale.toArray() },
      mode: projectionMode.value, transitionWidth: rangeValue(transition),
      material: projectionMaterial.value, slopeMask: projectionSlopeMask.checked, mirror: getMirror(),
    };
    const applied = onProject(data, plan);
    const result = applied ?
      t`${applied.updated ? t('Projektion aktualisiert · ') : ''}${applied.raised} Rasterpunkte angehoben · ${applied.lowered} abgesenkt.` :
      t('Das Modell überdeckt keine veränderbaren Punkte im Höhenraster.');
    status(data.clipped && applied ? t`${result} ${data.clipped} Punkte liegen außerhalb des Höhenbereichs.` : result, !applied);
  }

  function endSession(afterComplete) {
    pending = false;
    editingSaved = false;
    clearPreview();
    onResetSelection();
    afterComplete?.();
  }

  function complete(afterComplete) {
    if (projector || loading || !canProject()) return;
    if (!pending || !model) {
      endSession(afterComplete);
      return;
    }
    if (!form.checkValidity() || !validScales()) {
      status(t('Prüfe Position, Drehung und Skalierung, um die Projektion abzuschließen.'), true);
      form.reportValidity();
      return;
    }
    const ready = previewResult;
    if (ready) {
      applyProjection(ready);
      endSession(afterComplete);
      return;
    }
    clearPreview();
    try {
      projector = runProjection((worker, data) => {
        if (projector !== worker) return;
        finish();
        applyProjection(data);
        endSession(afterComplete);
      }, worker => {
        if (projector !== worker) return;
        finish();
        status(t('Die Höhenprojektion konnte nicht abgeschlossen werden.'), true);
      });
    } catch (error) {
      console.error(error);
      status(t('Die Höhenprojektion konnte nicht gestartet werden.'), true);
      return;
    }
    form.inert = input.disabled = true;
    view.enableProjectionGizmo(false);
    cancel.hidden = false;
    onBusy(true);
    status(t('Modelloberfläche wird auf das Höhenraster projiziert …'));
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    complete();
  });
  cancel.addEventListener('click', () => {
    if (!projector) return;
    finish();
    queuePreview();
    status(t('Höhenprojektion abgebrochen.'));
  });
  $('undo-model').addEventListener('click', onUndo);

  return {
    complete,
    discard() { endSession(); },
    get isLoading() { return loading; },
    get hasTransientModel() { return Boolean(model && (!editingSaved || pending)); },
    loadProjection(plan, enablePreview = false) {
      pending = false;
      editingSaved = Boolean(plan);
      clearPreview();
      if (plan) {
        if (model?.positions !== plan.positions) {
          attachModel(projectionModel(plan.positions, new THREE.Vector3(...plan.size)), plan.name);
        }
        for (const [key, value] of Object.entries(plan.transform)) fields[key].value = value;
        projectionMode.value = plan.mode;
        setRangeValue(transition, plan.transitionWidth);
        $('projection-transition-value').value = t`${plan.transitionWidth} Einheiten`;
        projectionMaterial.value = plan.material;
        if (!projectionMaterial.value) projectionMaterial.value = '';
        projectionSlopeMask.checked = plan.slopeMask;
        if (enablePreview) previewEnabled.checked = true;
        syncUniformScale();
        action.disabled = !readTransform();
        if (plan.pose) {
          model.preview.position.fromArray(plan.pose.position);
          model.preview.quaternion.fromArray(plan.pose.rotation);
          model.preview.scale.fromArray(plan.pose.scale);
          model.preview.updateMatrix();
          view.updateProjectionTransform();
        }
      }
      queuePreview();
    },
    get canPlaceOnMap() { return mode === 'translate' && Boolean(model); },
    setActive(enabled) {
      const changed = active !== enabled;
      active = enabled;
      $('model-panel').hidden = !active;
      if (changed) {
        if (active) queuePreview();
        else clearPreview();
      }
      view.enableProjectionGizmo(active && !projector);
      view.redraw();
    },
    place(point) {
      fields.x.value = point.x.toFixed(2);
      fields.z.value = point.z.toFixed(2);
      action.disabled = !readTransform();
      pending = true;
      queuePreview();
    },
    shift(x, z) {
      if (!model) return;
      fields.x.value = model.preview.position.x + x;
      fields.z.value = model.preview.position.z + z;
      action.disabled = !readTransform();
    },
    refreshPreview() {
      if (!active || !previewEnabled.checked || !model) return;
      clearPreview();
      queuePreview();
    },
  };
}
