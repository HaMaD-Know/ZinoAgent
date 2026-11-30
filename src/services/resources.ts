import { create } from 'zustand';
import { Resources, type ResourceSnapshot } from '@/native';
import { events } from '@/lib/events';
import { log } from '@/lib/log';
import type { Category } from '@/types';

export interface LoadedHeavy {
  category: Category;
  modelId: string;
  name: string;
  estimatedRamBytes: number;
  loadedAt: number;
  lastUsedAt: number;
}

interface ResourceState {
  snapshot: ResourceSnapshot | null;
  loaded: LoadedHeavy[];
  activeTasks: { id: string; label: string; category: Category }[];
  history: { t: number; footprint: number; available: number }[];
  set(s: ResourceSnapshot): void;
}

export const useResources = create<ResourceState>((set, get) => ({
  snapshot: null,
  loaded: [],
  activeTasks: [],
  history: [],
  set(s) {
    const h = [...get().history, { t: Date.now(), footprint: s.appFootprint, available: s.availableMemory }].slice(-120);
    set({ snapshot: s, history: h });
  },
}));

type Unloader = () => Promise<void>;
const unloaders = new Map<Category, Unloader>();

export const resourceManager = {
  registerUnloader(c: Category, f: Unloader) {
    unloaders.set(c, f);
  },
  markLoaded(h: Omit<LoadedHeavy, 'loadedAt' | 'lastUsedAt'>) {
    const t = Date.now();
    useResources.setState((s) => ({ loaded: [...s.loaded.filter((x) => x.category !== h.category), { ...h, loadedAt: t, lastUsedAt: t }] }));
    events.emit('model:state', { category: h.category, state: 'loaded', modelId: h.modelId });
  },
  markUnloaded(c: Category) {
    useResources.setState((s) => ({ loaded: s.loaded.filter((x) => x.category !== c) }));
    events.emit('model:state', { category: c, state: 'unloaded' });
  },
  touch(c: Category) {
    useResources.setState((s) => ({ loaded: s.loaded.map((x) => (x.category === c ? { ...x, lastUsedAt: Date.now() } : x)) }));
  },
  /** Models that must be unloaded before loading a heavy model in `c` (one-heavy-model policy). */
  conflicts(c: Category, oneHeavy: boolean): LoadedHeavy[] {
    return oneHeavy ? useResources.getState().loaded.filter((x) => x.category !== c) : [];
  },
  async unload(c: Category) {
    const f = unloaders.get(c);
    if (f) await f();
    this.markUnloaded(c);
  },
  async unloadAllExcept(c?: Category) {
    for (const l of useResources.getState().loaded) if (l.category !== c) await this.unload(l.category);
  },
  /** True if any generation/inference is running — used to warn before switching models. */
  busy(c?: Category) {
    return useResources.getState().activeTasks.some((t) => !c || t.category === c);
  },
  beginTask(id: string, label: string, category: Category) {
    useResources.setState((s) => ({ activeTasks: [...s.activeTasks, { id, label, category }] }));
  },
  endTask(id: string) {
    useResources.setState((s) => ({ activeTasks: s.activeTasks.filter((t) => t.id !== id) }));
  },
  async refresh() {
    try {
      useResources.getState().set(await Resources.snapshot());
    } catch (e) {
      log.warn('resources', `snapshot failed: ${(e as Error).message}`);
    }
  },
};

let started = false;
export function startResourceMonitoring(idleMinutes: () => number) {
  if (started) return;
  started = true;
  void resourceManager.refresh();
  setInterval(() => void resourceManager.refresh(), 5000);
  void Resources.addListener('pressure', (d) => {
    events.emit('resource:pressure', d);
    void resourceManager.refresh();
    if (d.level === 'critical') {
      // Free memory by unloading idle heavy models; active work is never interrupted silently.
      const busyCats = new Set(useResources.getState().activeTasks.map((t) => t.category));
      for (const l of useResources.getState().loaded) if (!busyCats.has(l.category)) void resourceManager.unload(l.category);
      log.warn('resources', 'Critical memory pressure: unloaded idle models.');
    }
  }).catch(() => undefined);
  void Resources.addListener('thermal', (d) => {
    events.emit('resource:thermal', d);
    void resourceManager.refresh();
  }).catch(() => undefined);
  setInterval(() => {
    const mins = idleMinutes();
    if (mins <= 0) return;
    const busyCats = new Set(useResources.getState().activeTasks.map((t) => t.category));
    for (const l of useResources.getState().loaded)
      if (!busyCats.has(l.category) && Date.now() - l.lastUsedAt > mins * 60_000) {
        log.info('resources', `Unloading idle ${l.name}`);
        void resourceManager.unload(l.category);
      }
  }, 60_000);
}
