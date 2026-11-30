import { create } from 'zustand';
import { DEFAULT_SETTINGS, saveSettings, type AppSettings } from '@/services/settings';
import type { Category, ModelRef } from '@/types';

interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
  detail?: string;
}

interface AppState {
  ready: boolean;
  bootError: string | null;
  settings: AppSettings;
  online: boolean;
  toasts: Toast[];
  setReady(s: AppSettings): void;
  setBootError(e: string): void;
  updateSettings(fn: (s: AppSettings) => AppSettings): void;
  setStudioModel(c: Category, ref: ModelRef | null): void;
  setOnline(v: boolean): void;
  toast(kind: Toast['kind'], text: string, detail?: string): void;
  dismissToast(id: number): void;
}

let tid = 0;
export const useApp = create<AppState>((set, get) => ({
  ready: false,
  bootError: null,
  settings: DEFAULT_SETTINGS,
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  toasts: [],
  setReady: (settings) => set({ ready: true, settings }),
  setBootError: (bootError) => set({ bootError }),
  updateSettings(fn) {
    const next = fn(get().settings);
    set({ settings: next });
    void saveSettings(next);
  },
  setStudioModel(c, ref) {
    get().updateSettings((s) => ({ ...s, studioModels: { ...s.studioModels, [c]: ref } }));
  },
  setOnline: (online) => set({ online }),
  toast(kind, text, detail) {
    const id = ++tid;
    set({ toasts: [...get().toasts, { id, kind, text, detail }] });
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const settingsNow = () => useApp.getState().settings;
