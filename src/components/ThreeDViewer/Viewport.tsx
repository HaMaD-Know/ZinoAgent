import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Box, Grid3x3, Maximize2, Minimize2, Sun, Move3d, RotateCw, Scaling, Focus } from 'lucide-react';

export type ViewMode = 'textured' | 'solid' | 'wireframe';
export type Lighting = 'studio' | 'daylight' | 'dark';
export type GizmoMode = 'translate' | 'rotate' | 'scale' | null;

interface Props {
  root: THREE.Object3D | null;
  revision?: number;
  selected?: THREE.Object3D | null;
  onSelect?: (o: THREE.Object3D | null) => void;
  onTransformEnd?: (o: THREE.Object3D, before: { p: THREE.Vector3; r: THREE.Euler; s: THREE.Vector3 }) => void;
  editable?: boolean;
  compact?: boolean;
  animations?: THREE.AnimationClip[];
}

/** Three.js viewport: touch orbit/zoom/pan, view modes, lighting, gizmos, fullscreen. Never mutates materials for view modes. */
export function Viewport({ root, revision = 0, selected, onSelect, onTransformEnd, editable, compact, animations }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<{
    renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; gizmo: TransformControls;
    grid: THREE.GridHelper; content: THREE.Group; overrides: Record<string, THREE.Material>; hemi: THREE.HemisphereLight; dir: THREE.DirectionalLight;
    env: THREE.Texture; mixer: THREE.AnimationMixer | null; raf: number; clock: THREE.Clock; dirty: boolean;
  } | null>(null);
  const [mode, setMode] = useState<ViewMode>('textured');
  const [lighting, setLighting] = useState<Lighting>('studio');
  const [grid, setGrid] = useState(true);
  const [gizmo, setGizmo] = useState<GizmoMode>(null);
  const [full, setFull] = useState(false);
  const [glError, setGlError] = useState<string | null>(null);
  const fitted = useRef(false);
  const fitRef = useRef<() => void>(() => undefined);

  // init
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: false });
    } catch (e) {
      setGlError(`WebGL is unavailable: ${(e as Error).message}`);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.001, 10000);
    camera.position.set(2, 1.5, 2.5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.screenSpacePanning = true;
    const hemi = new THREE.HemisphereLight(0xffffff, 0x666666, 0.6);
    const dir = new THREE.DirectionalLight(0xffffff, 1.6);
    dir.position.set(3, 5, 4);
    scene.add(hemi, dir);
    const g = new THREE.GridHelper(10, 20, 0x888888, 0x444444);
    (g.material as THREE.Material).transparent = true;
    (g.material as THREE.Material).opacity = 0.35;
    scene.add(g);
    const content = new THREE.Group();
    scene.add(content);
    const gizmoCtl = new TransformControls(camera, renderer.domElement);
    scene.add(gizmoCtl.getHelper());
    gizmoCtl.addEventListener('dragging-changed', (e) => (controls.enabled = !(e as unknown as { value: boolean }).value));
    const overrides = {
      solid: new THREE.MeshStandardMaterial({ color: 0xbfbfbf, roughness: 0.7, metalness: 0.05 }),
      wireframe: new THREE.MeshBasicMaterial({ color: 0x4aa3ff, wireframe: true }),
    };
    const clock = new THREE.Clock();
    const c = { renderer, scene, camera, controls, gizmo: gizmoCtl, grid: g, content, overrides, hemi, dir, env, mixer: null as THREE.AnimationMixer | null, raf: 0, clock, dirty: true };
    ctx.current = c;
    const resize = () => {
      const w = el.clientWidth || 300;
      const h = el.clientHeight || 200;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (!fitted.current && w > 50 && h > 50 && c.content.children.length) {
        fitted.current = true;
        fitRef.current();
      }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    const loop = () => {
      c.raf = requestAnimationFrame(loop);
      const dt = clock.getDelta();
      c.mixer?.update(dt);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();
    // tap to select
    let down = { x: 0, y: 0 };
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!onSelectRef.current || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || gizmoCtl.dragging) return;
      const r = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObjects(content.children, true).find((h) => h.object.visible);
      onSelectRef.current(hit ? hit.object : null);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);
    return () => {
      cancelAnimationFrame(c.raf);
      ro.disconnect();
      controls.dispose();
      gizmoCtl.dispose();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.dispose();
      env.dispose();
      el.removeChild(renderer.domElement);
      ctx.current = null;
    };
  }, []);

  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onEndRef = useRef(onTransformEnd);
  onEndRef.current = onTransformEnd;

  // content
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    c.content.clear();
    c.mixer = null;
    if (!root) return;
    c.content.add(root);
    if (animations?.length) {
      c.mixer = new THREE.AnimationMixer(root);
      c.mixer.clipAction(animations[0]).play();
    }
    fitted.current = false;
    fit();
    return () => {
      c.content.remove(root);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  const fit = () => {
    const c = ctx.current;
    if (!c || !root) return;
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = sphere.radius || 1;
    const size = r * 2;
    const center = sphere.center;
    // Distance so the bounding sphere fits both vertically and horizontally.
    const vFov = THREE.MathUtils.degToRad(c.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * c.camera.aspect);
    const dist = (r / Math.sin(Math.min(vFov, hFov) / 2)) * 1.1;
    c.controls.target.copy(center);
    c.camera.position.copy(center).add(new THREE.Vector3(0.6, 0.45, 0.75).normalize().multiplyScalar(dist));
    c.camera.near = dist / 1000;
    c.camera.far = dist * 100;
    c.camera.updateProjectionMatrix();
    c.grid.scale.setScalar(Math.max(0.05, size / 5));
    c.grid.position.y = box.min.y;
  };
  fitRef.current = fit;

  // view mode / lighting / grid
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    c.scene.overrideMaterial = mode === 'textured' ? null : c.overrides[mode];
    c.grid.visible = grid;
    const dark = lighting === 'dark';
    c.scene.background = new THREE.Color(dark ? 0x101012 : lighting === 'daylight' ? 0xdfe8f2 : 0x2a2a2e);
    c.scene.environment = lighting === 'dark' ? null : c.env;
    c.hemi.intensity = dark ? 0.25 : 0.6;
    c.dir.intensity = lighting === 'daylight' ? 2.4 : dark ? 0.9 : 1.6;
  }, [mode, lighting, grid]);

  // gizmo
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    const g = c.gizmo;
    if (editable && gizmo && selected && selected !== root) {
      g.attach(selected);
      g.setMode(gizmo);
    } else g.detach();
    let before: { p: THREE.Vector3; r: THREE.Euler; s: THREE.Vector3 } | null = null;
    const down = () => selected && (before = { p: selected.position.clone(), r: selected.rotation.clone(), s: selected.scale.clone() });
    const up = () => {
      if (selected && before) onEndRef.current?.(selected, before);
      before = null;
    };
    g.addEventListener('mouseDown', down);
    g.addEventListener('mouseUp', up);
    return () => {
      g.removeEventListener('mouseDown', down);
      g.removeEventListener('mouseUp', up);
    };
  }, [gizmo, selected, editable, root, revision]);

  return (
    <div className="viewer" ref={host} style={full ? { position: 'fixed', inset: 0, zIndex: 120, height: '100vh' } : undefined}>
      {glError && <div className="error-box" style={{ position: 'absolute', inset: 16 }}>{glError}</div>}
      <div className="viewer-tools">
        <div className="seg" style={{ boxShadow: 'var(--shadow)' }}>
          {(['textured', 'solid', 'wireframe'] as ViewMode[]).map((m) => (
            <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)} title={m}>
              {m === 'textured' ? 'Textured' : m === 'solid' ? 'Solid' : 'Wire'}
            </button>
          ))}
        </div>
        {!compact && (
          <button className="btn icon sm" title="Lighting" onClick={() => setLighting((l) => (l === 'studio' ? 'daylight' : l === 'daylight' ? 'dark' : 'studio'))}>
            <Sun size={14} />
          </button>
        )}
        {!compact && (
          <button className={`btn icon sm ${grid ? 'active' : ''}`} title="Grid" onClick={() => setGrid((g) => !g)}>
            <Grid3x3 size={14} />
          </button>
        )}
        {editable && (
          <>
            <button className={`btn icon sm ${gizmo === 'translate' ? 'active' : ''}`} title="Move" onClick={() => setGizmo((g) => (g === 'translate' ? null : 'translate'))}>
              <Move3d size={14} />
            </button>
            <button className={`btn icon sm ${gizmo === 'rotate' ? 'active' : ''}`} title="Rotate" onClick={() => setGizmo((g) => (g === 'rotate' ? null : 'rotate'))}>
              <RotateCw size={14} />
            </button>
            <button className={`btn icon sm ${gizmo === 'scale' ? 'active' : ''}`} title="Scale" onClick={() => setGizmo((g) => (g === 'scale' ? null : 'scale'))}>
              <Scaling size={14} />
            </button>
          </>
        )}
        <span className="grow" />
        <button className="btn icon sm" title="Fit to view" onClick={fit}>
          <Focus size={14} />
        </button>
        <button className="btn icon sm" title={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => setFull((f) => !f)}>
          {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
      {!root && !glError && (
        <div className="empty" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
          <div>
            <Box size={28} />
            <div className="small">No model loaded</div>
          </div>
        </div>
      )}
    </div>
  );
}
