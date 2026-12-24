import { t } from './i18n.js';
import { mirrorNormal } from '/mirror.js';

export function mapImagePreviewProjection(image, operations) {
  const values = new Float32Array(operations.length * 8);
  let [width, depth] = image.size;
  const contain = image.fit === 'contain';
  for (const [index, operation] of operations.entries()) {
    const at = index * 8;
    let type, parameters;
    switch (operation.kind) {
      case 'transform': {
        const { x, z, rotation, scale } = operation.pose;
        const radians = rotation * Math.PI / 180;
        type = 1;
        parameters = [x, z, Math.cos(radians) / scale, Math.sin(radians) / scale];
        break;
      }
      case 'resize':
        type = 2;
        parameters = [...operation.shift, Number(contain), 0];
        break;
      case 'mirror':
        type = 3;
        parameters = [...operation.axes, 0, 0];
        break;
      case 'axis':
      case 'point':
        type = 4;
        parameters = [...mirrorNormal(operation.angle), operation.side, Number(operation.kind === 'point')];
        break;
      case 'ring':
        type = 5;
        parameters = [operation.count, operation.source, 0, 0];
        break;
      default:
        throw new Error(t('Unbekannte Kartenbild-Ausrichtung.'));
    }
    values.set([type, width, depth, 0, ...parameters], at);
    if (operation.kind === 'resize') [width, depth] = operation.size;
  }

  const [frameWidth, frameDepth] = image.size;
  const scale = contain ? Math.min(frameWidth / image.width, frameDepth / image.height) : 1;
  const fitted = contain ? [image.width * scale, image.height * scale] : image.size;
  return { values, count: operations.length, frame: image.size, fitted };
}

export async function loadMapImagePreview(file, width, height, maxSide, maxLayers, current) {
  // Keep each allocation below the size some WebGL drivers allow for one texture.
  const maxTextureBytes = 768 * 1024 ** 2;
  if (Math.max(width, height) <= maxSide && width * height * 4 * (4 / 3) <= maxTextureBytes) {
    const bitmap = await createImageBitmap(file, { premultiplyAlpha: 'premultiply' });
    return { bitmap, width: bitmap.width, height: bitmap.height };
  }

  // A texture array keeps every original pixel even when one GPU texture cannot
  // span the image. One-pixel gutters keep linear sampling continuous at tile edges.
  const tileSize = Math.min(2048, maxSide - 2);
  const columns = Math.ceil(width / tileSize), rows = Math.ceil(height / tileSize);
  const edge = tileSize + 2;
  const bytesPerTile = edge ** 2 * 4;
  const layersPerTexture = Math.min(maxLayers, Math.floor(maxTextureBytes / (bytesPerTile * (4 / 3))));
  const layerCount = columns * rows;
  if (layerCount > layersPerTexture * 2) throw new Error(t('Das Kartenbild benötigt zu viele Texturkacheln für die Grafikkarte.'));
  const source = new Image();
  const url = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      source.onload = resolve;
      source.onerror = reject;
      source.src = url;
    });
    if (!current()) return null;

    const tiles = [];
    for (let first = 0; first < layerCount; first += layersPerTexture) {
      const layers = Math.min(layersPerTexture, layerCount - first);
      tiles.push({ layers, data: new Uint8Array(bytesPerTile * layers) });
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = edge;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    for (let z = 0; z < rows; z++) {
      for (let x = 0; x < columns; x++) {
        if (!current()) return null;
        const left = x * tileSize - 1, top = z * tileSize - 1;
        const startX = Math.max(0, left), startZ = Math.max(0, top);
        const tileWidth = Math.min(width, left + edge) - startX;
        const tileHeight = Math.min(height, top + edge) - startZ;
        context.clearRect(0, 0, edge, edge);
        context.drawImage(source, startX, startZ, tileWidth, tileHeight,
          startX - left, startZ - top, tileWidth, tileHeight);
        const rgba = context.getImageData(0, 0, edge, edge).data;
        for (let i = 0; i < rgba.length; i += 4) {
          const alpha = rgba[i + 3];
          if (alpha === 0 || alpha === 255) continue;
          for (let channel = 0; channel < 3; channel++) rgba[i + channel] = Math.round(rgba[i + channel] * alpha / 255);
        }
        const layer = z * columns + x;
        tiles[Math.floor(layer / layersPerTexture)].data.set(rgba, (layer % layersPerTexture) * bytesPerTile);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    return { tiles, width, height, tileSize, columns };
  } finally {
    source.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
