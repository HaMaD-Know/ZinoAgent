import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { create } from 'zustand';
import type { Asset } from '@/types';
import { assets } from '../asset-manager';
import { events } from '@/lib/events';
import { AppError } from '@/lib/errors';
import { extname } from '../file-manager/paths';

export interface SceneDoc {
  chatId: string;
  assetId: string;
  assetName: string;
  root: THREE.Object3D;
  animations: THREE.AnimationClip[];
  undo: Command[];
  redo: Command[];
  dirty: boolean;
  ids: Map<string, THREE.Object3D>;
  revision: number;
}

interface Command {
  label: string;
  apply(): void;
  revert(): void;
}

export interface NodeInfo {
  id: string;
  name: string;
  type: string;
  visible: boolean;
  depth: number;
  triangles: number;
  materials: string[];
  children: number;
}

export const useScenes = create<{ docs: Record<string, SceneDoc>; selection: Record<string, string | null> }>(() => ({ docs: {}, selection: {} }));

const b64ToBuf = (b64: string) => {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
};
const bufToB64 = (buf: ArrayBuffer) => {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

export async function parseModel(data: ArrayBuffer, ext: string): Promise<{ root: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  if (ext === 'glb' || ext === 'gltf') {
    const g = await new GLTFLoader().parseAsync(ext === 'gltf' ? new TextDecoder().decode(data) : data, '');
    return { root: g.scene, animations: g.animations };
  }
  if (ext === 'obj') return { root: new OBJLoader().parse(new TextDecoder().decode(data)), animations: [] };
  if (ext === 'stl') {
    const geo = new STLLoader().parse(data);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xb0b0b0, metalness: 0.1, roughness: 0.6 }));
    mesh.name = 'STL mesh';
    const g = new THREE.Group();
    g.add(mesh);
    return { root: g, animations: [] };
  }
  throw new AppError('unsupportedFormat', `.${ext} models are not supported in the viewer (use GLB, GLTF, OBJ or STL).`);
}

function assignIds(doc: SceneDoc) {
  doc.ids.clear();
  let n = 0;
  doc.root.traverse((o) => {
    if (o === doc.root) return;
    const id = (o.userData.zinoId as string) ?? `n${++n}`;
    o.userData.zinoId = id;
    doc.ids.set(id, o);
  });
}

export function triangleCount(o: THREE.Object3D): number {
  let t = 0;
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (m.isMesh && m.geometry) {
      const g = m.geometry;
      t += g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
    }
  });
  return Math.round(t);
}

function materialsOf(o: THREE.Object3D): THREE.Material[] {
  const m = (o as THREE.Mesh).material;
  return m ? (Array.isArray(m) ? m : [m]) : [];
}

function changed(doc: SceneDoc) {
  doc.revision++;
  doc.dirty = true;
  useScenes.setState((s) => ({ docs: { ...s.docs, [doc.chatId]: { ...doc } } }));
  events.emit('scene:changed', { chatId: doc.chatId });
}

function run(doc: SceneDoc, c: Command) {
  c.apply();
  doc.undo.push(c);
  if (doc.undo.length > 200) doc.undo.shift();
  doc.redo = [];
  changed(doc);
}

const parseColor = (c: string) => {
  try {
    return new THREE.Color(c.trim());
  } catch {
    throw new AppError('invalidArgument', `“${c}” is not a colour (use #rrggbb or a CSS colour name).`);
  }
};

/**
 * Editable 3D scenes, one per chat. The same document is rendered by the ThreeDEditor in the
 * chat dock / 3D Studio and edited by AI scene tools. Saving exports a new GLB asset version;
 * the original asset is never modified.
 */
export const scenes = {
  doc: (chatId: string) => useScenes.getState().docs[chatId] ?? null,
  require(chatId: string): SceneDoc {
    const d = this.doc(chatId);
    if (!d) throw new AppError('invalidArgument', 'No 3D model is open in this chat. Use scene_open with an asset id first.');
    return d;
  },
  node(doc: SceneDoc, ref: string): THREE.Object3D {
    const byId = doc.ids.get(ref);
    if (byId) return byId;
    const byName: THREE.Object3D[] = [];
    doc.root.traverse((o) => o !== doc.root && o.name.toLowerCase() === ref.toLowerCase() && byName.push(o));
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) throw new AppError('invalidArgument', `Several nodes are named “${ref}”; use the node id (${byName.map((o) => o.userData.zinoId).join(', ')}).`);
    if (ref === 'root' || ref === '') return doc.root;
    throw new AppError('notFound', `Node “${ref}” not found. Call scene_list_nodes.`);
  },

  async open(chatId: string, asset: Asset): Promise<SceneDoc> {
    if (asset.kind !== 'model3d') throw new AppError('unsupportedFormat', `${asset.name} is not a 3D model.`);
    const data = b64ToBuf(await assets.base64(asset));
    return this.openBuffer(chatId, asset, data);
  },
  async openBuffer(chatId: string, asset: Pick<Asset, 'id' | 'name' | 'path'>, data: ArrayBuffer): Promise<SceneDoc> {
    const { root, animations } = await parseModel(data, extname(asset.path));
    const wrapper = new THREE.Group();
    wrapper.name = 'Scene';
    wrapper.add(root);
    const doc: SceneDoc = { chatId, assetId: asset.id, assetName: asset.name, root: wrapper, animations, undo: [], redo: [], dirty: false, ids: new Map(), revision: 0 };
    assignIds(doc);
    useScenes.setState((s) => ({ docs: { ...s.docs, [chatId]: doc }, selection: { ...s.selection, [chatId]: null } }));
    events.emit('scene:changed', { chatId });
    return doc;
  },
  close(chatId: string) {
    useScenes.setState((s) => {
      const docs = { ...s.docs };
      delete docs[chatId];
      return { docs };
    });
  },
  select(chatId: string, id: string | null) {
    useScenes.setState((s) => ({ selection: { ...s.selection, [chatId]: id } }));
  },

  nodes(doc: SceneDoc): NodeInfo[] {
    const out: NodeInfo[] = [];
    const walk = (o: THREE.Object3D, depth: number) => {
      for (const c of o.children) {
        out.push({
          id: c.userData.zinoId, name: c.name || c.type, type: (c as THREE.Mesh).isMesh ? 'Mesh' : (c as THREE.Light).isLight ? 'Light' : c.type,
          visible: c.visible, depth, triangles: triangleCount(c), materials: materialsOf(c).map((m) => m.name || m.type), children: c.children.length,
        });
        walk(c, depth + 1);
      }
    };
    walk(doc.root, 0);
    return out;
  },

  stats(doc: SceneDoc) {
    let meshes = 0;
    let vertices = 0;
    const mats = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    doc.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      meshes++;
      vertices += m.geometry.attributes.position?.count ?? 0;
      for (const mat of materialsOf(m)) {
        mats.add(mat);
        for (const v of Object.values(mat)) if ((v as THREE.Texture)?.isTexture) textures.add(v as THREE.Texture);
      }
    });
    const box = new THREE.Box3().setFromObject(doc.root);
    const size = box.getSize(new THREE.Vector3());
    return {
      meshes, vertices, triangles: triangleCount(doc.root), materials: mats.size, textures: textures.size, animations: doc.animations.length,
      size: { x: +size.x.toFixed(4), y: +size.y.toFixed(4), z: +size.z.toFixed(4) },
    };
  },

  setTransform(chatId: string, ref: string, t: { position?: number[]; rotationDeg?: number[]; scale?: number[] | number; relative?: boolean }) {
    const doc = this.require(chatId);
    const o = this.node(doc, ref);
    const before = { p: o.position.clone(), r: o.rotation.clone(), s: o.scale.clone() };
    const rel = !!t.relative;
    run(doc, {
      label: `Transform ${o.name}`,
      apply() {
        if (t.position) rel ? o.position.add(new THREE.Vector3(...t.position)) : o.position.set(t.position[0], t.position[1], t.position[2]);
        if (t.rotationDeg) {
          const r = t.rotationDeg.map(THREE.MathUtils.degToRad);
          rel ? o.rotation.set(o.rotation.x + r[0], o.rotation.y + r[1], o.rotation.z + r[2]) : o.rotation.set(r[0], r[1], r[2]);
        }
        if (t.scale !== undefined) {
          const s = typeof t.scale === 'number' ? [t.scale, t.scale, t.scale] : t.scale;
          rel ? o.scale.multiply(new THREE.Vector3(...s)) : o.scale.set(s[0], s[1], s[2]);
        }
      },
      revert() {
        o.position.copy(before.p);
        o.rotation.copy(before.r);
        o.scale.copy(before.s);
      },
    });
    return o;
  },

  setMaterial(chatId: string, ref: string, p: { color?: string; metalness?: number; roughness?: number; emissive?: string; opacity?: number; wireframe?: boolean }) {
    const doc = this.require(chatId);
    const o = this.node(doc, ref);
    const meshes: THREE.Mesh[] = [];
    o.traverse((x) => (x as THREE.Mesh).isMesh && meshes.push(x as THREE.Mesh));
    if (!meshes.length) throw new AppError('invalidArgument', `“${o.name}” has no meshes.`);
    const originals = meshes.map((m) => m.material);
    run(doc, {
      label: `Material ${o.name}`,
      apply() {
        for (const m of meshes) {
          // Clone so shared materials elsewhere are not affected; textures (maps, UVs) are kept.
          const cloned = materialsOf(m).map((mat) => {
            const c = mat.clone() as THREE.MeshStandardMaterial;
            if (p.color && 'color' in c) c.color = parseColor(p.color);
            if (p.metalness !== undefined && 'metalness' in c) c.metalness = Math.min(1, Math.max(0, p.metalness));
            if (p.roughness !== undefined && 'roughness' in c) c.roughness = Math.min(1, Math.max(0, p.roughness));
            if (p.emissive && 'emissive' in c) c.emissive = parseColor(p.emissive);
            if (p.opacity !== undefined) {
              c.opacity = Math.min(1, Math.max(0, p.opacity));
              c.transparent = c.opacity < 1;
            }
            if (p.wireframe !== undefined && 'wireframe' in c) c.wireframe = p.wireframe;
            return c;
          });
          m.material = Array.isArray(m.material) ? cloned : cloned[0];
        }
      },
      revert() {
        meshes.forEach((m, i) => (m.material = originals[i]));
      },
    });
    return meshes.length;
  },

  addPrimitive(chatId: string, p: { kind: string; name?: string; size?: number; position?: number[]; color?: string; parent?: string }) {
    const doc = this.require(chatId);
    const s = p.size ?? 0.1;
    const geos: Record<string, () => THREE.BufferGeometry> = {
      box: () => new THREE.BoxGeometry(s, s, s),
      sphere: () => new THREE.SphereGeometry(s / 2, 32, 16),
      cylinder: () => new THREE.CylinderGeometry(s / 2, s / 2, s, 32),
      cone: () => new THREE.ConeGeometry(s / 2, s, 32),
      torus: () => new THREE.TorusGeometry(s / 2, s / 6, 16, 48),
      plane: () => new THREE.PlaneGeometry(s, s),
    };
    if (p.kind === 'light') {
      const light = new THREE.PointLight(p.color ? parseColor(p.color) : 0xffffff, 2, 0);
      light.name = p.name ?? 'Point light';
      if (p.position) light.position.set(p.position[0], p.position[1], p.position[2]);
      return this.insert(doc, light, p.parent);
    }
    const g = geos[p.kind];
    if (!g) throw new AppError('invalidArgument', `Unknown primitive “${p.kind}”. Use box, sphere, cylinder, cone, torus, plane or light.`);
    const mesh = new THREE.Mesh(g(), new THREE.MeshStandardMaterial({ color: p.color ? parseColor(p.color) : 0xcccccc, roughness: 0.5, metalness: 0.1 }));
    mesh.name = p.name ?? p.kind[0].toUpperCase() + p.kind.slice(1);
    if (p.position) mesh.position.set(p.position[0], p.position[1], p.position[2]);
    return this.insert(doc, mesh, p.parent);
  },

  insert(doc: SceneDoc, obj: THREE.Object3D, parentRef?: string) {
    const parent = parentRef ? this.node(doc, parentRef) : doc.root.children[0] ?? doc.root;
    run(doc, {
      label: `Add ${obj.name}`,
      apply() {
        parent.add(obj);
        assignIds(doc);
      },
      revert() {
        parent.remove(obj);
        assignIds(doc);
      },
    });
    return obj.userData.zinoId as string;
  },

  remove(chatId: string, ref: string) {
    const doc = this.require(chatId);
    const o = this.node(doc, ref);
    if (o === doc.root) throw new AppError('invalidArgument', 'Cannot delete the scene root.');
    const parent = o.parent!;
    const idx = parent.children.indexOf(o);
    run(doc, {
      label: `Delete ${o.name}`,
      apply() {
        parent.remove(o);
      },
      revert() {
        parent.children.splice(idx, 0, o);
        o.parent = parent;
      },
    });
  },

  duplicate(chatId: string, ref: string, offset?: number[]) {
    const doc = this.require(chatId);
    const o = this.node(doc, ref);
    const copy = o.clone(true);
    copy.traverse((x) => delete x.userData.zinoId);
    copy.name = `${o.name} copy`;
    if (offset) copy.position.add(new THREE.Vector3(...offset));
    const parent = o.parent ?? doc.root;
    run(doc, {
      label: `Duplicate ${o.name}`,
      apply() {
        parent.add(copy);
        assignIds(doc);
      },
      revert() {
        parent.remove(copy);
        assignIds(doc);
      },
    });
    return copy.userData.zinoId as string;
  },

  rename(chatId: string, ref: string, name: string) {
    const doc = this.require(chatId);
    const o = this.node(doc, ref);
    const old = o.name;
    run(doc, { label: `Rename ${old}`, apply: () => void (o.name = name), revert: () => void (o.name = old) });
  },

  setVisible(chatId: string, ref: string, visible: boolean) {
    const doc = this.require(chatId);
    const o = this.node(doc, ref);
    const old = o.visible;
    run(doc, { label: `${visible ? 'Show' : 'Hide'} ${o.name}`, apply: () => void (o.visible = visible), revert: () => void (o.visible = old) });
  },

  undo(chatId: string) {
    const doc = this.require(chatId);
    const c = doc.undo.pop();
    if (!c) return null;
    c.revert();
    doc.redo.push(c);
    changed(doc);
    return c.label;
  },
  redo(chatId: string) {
    const doc = this.require(chatId);
    const c = doc.redo.pop();
    if (!c) return null;
    c.apply();
    doc.undo.push(c);
    changed(doc);
    return c.label;
  },

  async exportGlb(doc: SceneDoc): Promise<ArrayBuffer> {
    const target = doc.root.children.length === 1 ? doc.root.children[0] : doc.root;
    const r = await new GLTFExporter().parseAsync(target, { binary: true, animations: doc.animations, onlyVisible: false });
    return r as ArrayBuffer;
  },

  /** Saves the edited scene as a NEW asset version (parent = the asset it was opened from). */
  async save(chatId: string, name?: string, messageId?: string | null): Promise<Asset> {
    const doc = this.require(chatId);
    const buf = await this.exportGlb(doc);
    const src = await assets.get(doc.assetId);
    const base = (name ?? doc.assetName).replace(/\.(glb|gltf|obj|stl)$/i, '');
    const a = await assets.fromBase64(bufToB64(buf), {
      name: `${base}.glb`, mime: 'model/gltf-binary', kind: 'model3d', chatId, messageId: messageId ?? null, parentAssetId: src ? doc.assetId : null,
      metadata: { ...(src?.metadata ?? {}), editedFrom: doc.assetId, edits: doc.undo.map((c) => c.label).slice(-50), stats: this.stats(doc) },
    });
    doc.assetId = a.id;
    doc.assetName = a.name;
    doc.dirty = false;
    changed(doc);
    doc.dirty = false;
    return a;
  },
};

events.on('scene:open', ({ chatId, assetId }) => {
  void assets.get(assetId).then((a) => a && scenes.open(chatId, a)).catch(() => undefined);
});
