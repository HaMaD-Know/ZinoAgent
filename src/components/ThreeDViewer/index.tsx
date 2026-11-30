import { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import { Eye, EyeOff, Trash2, Copy, Undo2, Redo2, Save, Pencil, Plus, ChevronRight, ChevronDown, Info } from 'lucide-react';
import { Viewport } from './Viewport';
import { scenes, useScenes, parseModel, triangleCount } from '@/services/scene';
import { assets } from '@/services/asset-manager';
import type { Asset } from '@/types';
import { useAction, promptDialog, Spinner, selectDialog, ErrorBox } from '../ui';
import { events } from '@/lib/events';
import { num } from '@/lib/format';
import { extname } from '@/services/file-manager/paths';

/** Read-only interactive preview used inline in chat messages and in Assets. */
export function ModelPreview({ asset, height = 260, onEdit }: { asset: Asset; height?: number; onEdit?: () => void }) {
  const [root, setRoot] = useState<THREE.Object3D | null>(null);
  const [anims, setAnims] = useState<THREE.AnimationClip[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const b64 = await assets.base64(asset);
        const bin = atob(b64);
        const u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const r = await parseModel(u.buffer, extname(asset.path));
        if (alive) (setRoot(r.root), setAnims(r.animations));
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [asset.id, asset.path]);
  const tris = useMemo(() => (root ? triangleCount(root) : 0), [root]);
  return (
    <div className="asset-card">
      <div className="model-inline" style={{ height }}>
        {err ? <div className="error-box" style={{ margin: 12 }}>{err}</div> : root ? <Viewport root={root} compact animations={anims} /> : <div className="empty"><Spinner /></div>}
      </div>
      <div className="bar">
        <span className="ellipsis grow" title={asset.name}>{asset.name}</span>
        <span className="faint">v{asset.version}{tris ? ` · ${num(tris)} tris` : ''}</span>
        {onEdit && (
          <button className="btn sm" onClick={onEdit}>
            <Pencil size={13} /> Edit
          </button>
        )}
      </div>
    </div>
  );
}

/** Full editor bound to a chat's scene document — shared by the Agent dock and 3D Studio. */
export function ThreeDEditor({ chatId, onSaved }: { chatId: string; onSaved?: (a: Asset) => void }) {
  const doc = useScenes((s) => s.docs[chatId]);
  const selId = useScenes((s) => s.selection[chatId] ?? null);
  const { busy, run } = useAction();
  const [, force] = useState(0);
  useEffect(() => events.on('scene:changed', (e) => e.chatId === chatId && force((x) => x + 1)), [chatId]);
  const selected = selId && doc ? doc.ids.get(selId) ?? null : null;

  if (!doc)
    return (
      <div className="empty">
        <h3>No 3D model open</h3>
        <div className="small">Generate one in chat, open a model from Assets, or ask the agent to import a GLB/GLTF/OBJ/STL from your folder.</div>
        <button className="btn" style={{ marginTop: 12 }} onClick={() => void openFromAssets(chatId)}>
          Open from Assets
        </button>
      </div>
    );

  const nodes = scenes.nodes(doc);
  const stats = scenes.stats(doc);
  const mat = selected && (selected as THREE.Mesh).isMesh ? ([] as THREE.Material[]).concat((selected as THREE.Mesh).material)[0] as THREE.MeshStandardMaterial : null;

  return (
    <div className="col" style={{ flex: 1, minHeight: 0, gap: 0 }}>
      <div className="row" style={{ padding: '6px 8px', borderBottom: '1px solid var(--border)', gap: 4 }}>
        <span className="ellipsis grow small" style={{ fontWeight: 600 }} title={doc.assetName}>
          {doc.assetName} {doc.dirty && <span className="badge warn">edited</span>}
        </span>
        <button className="btn icon sm ghost" title="Undo" disabled={!doc.undo.length} onClick={() => scenes.undo(chatId)}>
          <Undo2 size={15} />
        </button>
        <button className="btn icon sm ghost" title="Redo" disabled={!doc.redo.length} onClick={() => scenes.redo(chatId)}>
          <Redo2 size={15} />
        </button>
        <button
          className="btn icon sm ghost"
          title="Add shape"
          onClick={async () => {
            const k = await selectDialog('Add', ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'light'].map((v) => ({ value: v, label: v })));
            if (k) scenes.select(chatId, scenes.addPrimitive(chatId, { kind: k, size: Math.max(0.05, Math.max(stats.size.x, stats.size.y, stats.size.z) * 0.2) }));
          }}
        >
          <Plus size={15} />
        </button>
        <button className="btn sm primary" disabled={busy} title="Save as a new version (original kept)" onClick={() => void run(async () => onSaved?.(await scenes.save(chatId)), 'Saved new version to Assets')}>
          {busy ? <Spinner size={13} /> : <Save size={13} />} Save
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 220 }}>
        <Viewport
          root={doc.root}
          revision={doc.revision}
          editable
          animations={doc.animations}
          selected={selected}
          onSelect={(o) => {
            let n: THREE.Object3D | null = o;
            while (n && !n.userData.zinoId) n = n.parent;
            scenes.select(chatId, n?.userData.zinoId ?? null);
          }}
          onTransformEnd={(o, before) => {
            const after = { p: o.position.toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z].map(THREE.MathUtils.radToDeg), s: o.scale.toArray() };
            o.position.copy(before.p);
            o.rotation.copy(before.r);
            o.scale.copy(before.s);
            scenes.setTransform(chatId, o.userData.zinoId, { position: after.p, rotationDeg: after.r, scale: after.s });
          }}
        />
      </div>
      <div className="small faint row wrap" style={{ padding: '4px 10px', gap: 10, borderTop: '1px solid var(--border)' }}>
        <span>{num(stats.meshes)} meshes</span>
        <span>{num(stats.triangles)} tris</span>
        <span>{num(stats.vertices)} verts</span>
        <span>{stats.materials} materials</span>
        <span>{stats.textures} textures</span>
        <span>{stats.size.x}×{stats.size.y}×{stats.size.z}</span>
      </div>
      <div className="row" style={{ maxHeight: '38%', minHeight: 120, borderTop: '1px solid var(--border)', alignItems: 'stretch', gap: 0 }}>
        <Outliner chatId={chatId} nodes={nodes} selId={selId} />
        <div className="grow scroll" style={{ padding: 10, borderLeft: '1px solid var(--border)', fontSize: 13 }}>
          {!selected ? (
            <div className="faint row"><Info size={14} /> Tap a part or a node to inspect and edit it.</div>
          ) : (
            <Inspector chatId={chatId} node={selected} material={mat} />
          )}
        </div>
      </div>
    </div>
  );
}

function Outliner({ chatId, nodes, selId }: { chatId: string; nodes: ReturnType<typeof scenes.nodes>; selId: string | null }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const hiddenBy: number[] = [];
  return (
    <div className="outliner" style={{ width: '45%', padding: 6 }}>
      {nodes.map((n, i) => {
        while (hiddenBy.length && hiddenBy[hiddenBy.length - 1] >= n.depth) hiddenBy.pop();
        if (hiddenBy.length) return null;
        if (collapsed.has(n.id)) hiddenBy.push(n.depth);
        void i;
        return (
          <div key={n.id} className={`node ${selId === n.id ? 'sel' : ''}`} style={{ paddingLeft: 6 + n.depth * 12 }} onClick={() => scenes.select(chatId, n.id)}>
            {n.children ? (
              <span onClick={(e) => (e.stopPropagation(), setCollapsed((s) => { const x = new Set(s); x.has(n.id) ? x.delete(n.id) : x.add(n.id); return x; }))}>
                {collapsed.has(n.id) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
              </span>
            ) : (
              <span style={{ width: 12 }} />
            )}
            <span className="ellipsis grow" style={{ opacity: n.visible ? 1 : 0.45 }}>{n.name}</span>
            <button className="btn icon sm ghost" style={{ height: 22, width: 22 }} onClick={(e) => (e.stopPropagation(), scenes.setVisible(chatId, n.id, !n.visible))}>
              {n.visible ? <Eye size={12} /> : <EyeOff size={12} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Inspector({ chatId, node, material }: { chatId: string; node: THREE.Object3D; material: THREE.MeshStandardMaterial | null }) {
  const id = node.userData.zinoId as string;
  const deg = [node.rotation.x, node.rotation.y, node.rotation.z].map((r) => +THREE.MathUtils.radToDeg(r).toFixed(1));
  const vec = (label: string, v: number[], set: (n: number[]) => void) => (
    <div className="row" style={{ gap: 4, marginBottom: 6 }}>
      <span style={{ width: 54 }} className="faint">{label}</span>
      {v.map((x, i) => (
        <input key={`${label}${i}${x}`} className="input" style={{ height: 28, padding: '0 6px', fontSize: 12.5 }} defaultValue={+x.toFixed(4)} inputMode="decimal"
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (!Number.isFinite(n) || n === x) return;
            const nv = [...v];
            nv[i] = n;
            set(nv);
          }} />
      ))}
    </div>
  );
  const maps = material ? Object.entries(material).filter(([, v]) => (v as THREE.Texture)?.isTexture).map(([k]) => k) : [];
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <strong className="grow ellipsis">{node.name || node.type}</strong>
        <button className="btn icon sm ghost" title="Rename" onClick={async () => { const n = await promptDialog('Rename node', node.name); if (n) scenes.rename(chatId, id, n); }}><Pencil size={13} /></button>
        <button className="btn icon sm ghost" title="Duplicate" onClick={() => scenes.select(chatId, scenes.duplicate(chatId, id))}><Copy size={13} /></button>
        <button className="btn icon sm ghost" title="Delete" onClick={() => (scenes.remove(chatId, id), scenes.select(chatId, null))}><Trash2 size={13} /></button>
      </div>
      {vec('Position', node.position.toArray(), (p) => scenes.setTransform(chatId, id, { position: p }))}
      {vec('Rotation°', deg, (r) => scenes.setTransform(chatId, id, { rotationDeg: r }))}
      {vec('Scale', node.scale.toArray(), (s) => scenes.setTransform(chatId, id, { scale: s }))}
      <div className="faint tiny" style={{ marginBottom: 8 }}>{num(triangleCount(node))} triangles</div>
      {material && (
        <div className="col" style={{ gap: 6 }}>
          <div className="row"><span className="faint" style={{ width: 54 }}>Material</span><span className="ellipsis">{material.name || material.type}</span></div>
          {'color' in material && (
            <div className="row">
              <span className="faint" style={{ width: 54 }}>Colour</span>
              <input type="color" defaultValue={`#${material.color.getHexString()}`} onChange={(e) => scenes.setMaterial(chatId, id, { color: e.target.value })} />
            </div>
          )}
          {'metalness' in material && (
            <div className="row"><span className="faint" style={{ width: 54 }}>Metal</span>
              <input type="range" min={0} max={1} step={0.05} defaultValue={material.metalness} onChange={(e) => scenes.setMaterial(chatId, id, { metalness: Number(e.target.value) })} /></div>
          )}
          {'roughness' in material && (
            <div className="row"><span className="faint" style={{ width: 54 }}>Rough</span>
              <input type="range" min={0} max={1} step={0.05} defaultValue={material.roughness} onChange={(e) => scenes.setMaterial(chatId, id, { roughness: Number(e.target.value) })} /></div>
          )}
          <div className="row"><span className="faint" style={{ width: 54 }}>Opacity</span>
            <input type="range" min={0.05} max={1} step={0.05} defaultValue={material.opacity} onChange={(e) => scenes.setMaterial(chatId, id, { opacity: Number(e.target.value) })} /></div>
          {maps.length > 0 && <div className="tiny faint">Textures kept: {maps.join(', ')}</div>}
        </div>
      )}
    </div>
  );
}

export async function openFromAssets(chatId: string) {
  const list = await assets.list({ kind: 'model3d' });
  if (!list.length) return;
  const id = await selectDialog('Open 3D model', list.map((a) => ({ value: a.id, label: `${a.name} (v${a.version})` })));
  if (!id) return;
  const a = list.find((x) => x.id === id)!;
  await scenes.open(chatId, a);
}

export { ErrorBox };
