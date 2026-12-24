import * as THREE from 'three';

function triangleIndices(data, offset, count, primitive, vertices) {
  const indices = [];
  let stripLength = 0, a, b;
  const quad = [];
  for (let i = 0; i < count; i++) {
    const index = data.getInt32(offset + i * 4, true);
    if (primitive === 1 && index === -1) {
      stripLength = 0;
      continue;
    }
    if (index < 0 || index >= vertices) throw new Error('Invalid S3O vertex index');
    if (primitive === 0) {
      indices.push(index);
      continue;
    }
    if (primitive === 1) {
      if (stripLength >= 2 && a !== b && b !== index && a !== index) {
        if (stripLength % 2) indices.push(b, a, index);
        else indices.push(a, b, index);
      }
      a = b;
      b = index;
      stripLength++;
      continue;
    }
    quad.push(index);
    if (quad.length === 4) {
      const [v0, v1, v2, v3] = quad;
      indices.push(v0, v1, v2, v0, v2, v3);
      quad.length = 0;
    }
  }
  return indices;
}

export function readS3O(buffer, material) {
  const data = new DataView(buffer);
  const magic = new TextDecoder().decode(buffer.slice(0, 12));
  if (buffer.byteLength < 52 || magic !== 'Spring unit\0' || data.getInt32(12, true) !== 0) {
    throw new Error('Invalid S3O header');
  }
  const checkedRange = (offset, bytes) => {
    if (bytes < 0 || (bytes > 0 && (offset < 52 || offset + bytes > data.byteLength))) {
      throw new Error('Invalid S3O offset');
    }
  };
  const visited = new Set();
  function readPiece(offset, depth = 0) {
    checkedRange(offset, 52);
    if (visited.has(offset) || depth > 80 || visited.size >= 4096) throw new Error('Invalid S3O hierarchy');
    visited.add(offset);
    const int = field => data.getInt32(offset + field * 4, true);
    const children = int(1), vertices = int(3), primitive = int(6), count = int(7);
    if (primitive < 0 || primitive > 2 || children > 4096) throw new Error('Invalid S3O piece');
    checkedRange(int(2), children * 4);
    checkedRange(int(4), vertices * 32);
    checkedRange(int(8), count * 4);
    const group = new THREE.Group();
    group.position.set(data.getFloat32(offset + 40, true), data.getFloat32(offset + 44, true), data.getFloat32(offset + 48, true));
    if (!group.position.toArray().every(Number.isFinite)) throw new Error('Invalid S3O piece position');
    if (vertices && count) {
      const positions = new Float32Array(vertices * 3);
      const normals = new Float32Array(vertices * 3);
      const uvs = new Float32Array(vertices * 2);
      for (let i = 0; i < vertices; i++) {
        const start = int(4) + i * 32;
        for (let axis = 0; axis < 3; axis++) {
          const value = data.getFloat32(start + axis * 4, true);
          if (!Number.isFinite(value)) throw new Error('Invalid S3O vertex');
          positions[i * 3 + axis] = value;
          const normal = data.getFloat32(start + 12 + axis * 4, true);
          normals[i * 3 + axis] = Number.isFinite(normal) ? normal : 0;
        }
        for (let axis = 0; axis < 2; axis++) {
          const uv = data.getFloat32(start + 24 + axis * 4, true);
          uvs[i * 2 + axis] = Number.isFinite(uv) ? uv : 0;
        }
      }
      const indices = triangleIndices(data, int(8), count, primitive, vertices);
      if (indices.length >= 3) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geometry.setIndex(indices);
        group.add(new THREE.Mesh(geometry, material));
      }
    }
    for (let i = 0; i < children; i++) group.add(readPiece(data.getInt32(int(2) + 4 * i, true), depth + 1));
    return group;
  }
  const root = readPiece(data.getInt32(36, true));
  const bounds = new THREE.Box3().setFromObject(root);
  if (bounds.isEmpty()) throw new Error('Empty S3O model');
  return { root, size: bounds.getSize(new THREE.Vector3()) };
}

export function createFeatureModels(importId) {
  const models = new Map(), textures = new Map();
  const textureLoader = new THREE.TextureLoader();
  const api = importId ? `/api/import/${importId}/feature` : '/api/feature';

  async function load(type) {
    const url = `${api}/${encodeURIComponent(type)}`;
    const response = await fetch(`${url}/model.s3o`);
    if (!response.ok) return null;
    const textureId = response.headers.get('X-Feature-Texture');
    if (textureId && !textures.has(textureId)) {
      textures.set(textureId, textureLoader.loadAsync(`${url}/texture.png`).then(texture => {
        texture.flipY = false;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.anisotropy = 4;
        return texture;
      }).catch(() => null));
    }
    const [buffer, texture] = await Promise.all([response.arrayBuffer(), textures.get(textureId)]);
    const color = texture ? '#ffffff' : '#a9aaa5';
    const material = new THREE.MeshStandardMaterial({
      map: texture ?? null, color, alphaTest: .5, roughness: .88,
      emissiveMap: texture ?? null, emissive: color, emissiveIntensity: .6,
    });
    const { root, size } = readS3O(buffer, material);
    const ghost = root.clone(true);
    const ghostMaterial = material.clone();
    ghostMaterial.transparent = true;
    ghostMaterial.opacity = .68;
    ghostMaterial.alphaTest = .33;
    ghostMaterial.depthWrite = false;
    ghost.traverse(piece => {
      if (piece.isMesh) piece.material = ghostMaterial;
    });
    return { root, ghost, size };
  }

  return {
    get(type) {
      if (!models.has(type)) models.set(type, load(type).catch(() => null));
      return models.get(type);
    },
    async dispose() {
      const assets = await Promise.all(models.values());
      const resources = new Set(await Promise.all(textures.values()));
      for (const asset of assets) {
        if (!asset) continue;
        for (const group of [asset.root, asset.ghost]) {
          group.traverse(piece => {
            if (!piece.isMesh) return;
            resources.add(piece.material);
            resources.add(piece.geometry);
          });
        }
      }
      for (const resource of resources) resource?.dispose();
    },
  };
}
