import type { GenerationTask } from '@/types';

/** Typed in-app event bus that keeps the dock, studios, assets and dashboards live. */
export interface AppEvents {
  'task:update': GenerationTask;
  'asset:created': { assetId: string; chatId: string | null };
  'asset:changed': { assetId: string };
  'asset:deleted': { assetId: string };
  'model:state': { category: string; state: string; modelId?: string };
  'resource:pressure': { level: 'normal' | 'warning' | 'critical' };
  'resource:thermal': { state: string };
  'download:update': { id: string };
  'terminal:output': { chatId: string; text: string; kind: 'out' | 'err' | 'cmd' | 'ai' };
  'browser:navigate': { chatId: string; url: string };
  'scene:open': { chatId: string; assetId: string };
  'scene:changed': { chatId: string };
  'dock:open': { chatId: string; tab: NonNullable<import('@/types').DockState['tab']> };
  'chats:changed': void;
  'providers:changed': void;
  'models:changed': void;
  'skills:changed': void;
  'plugins:changed': void;
  'files:changed': { folderId?: string };
}

type Handler<T> = (payload: T) => void;

class EventBus {
  private handlers = new Map<keyof AppEvents, Set<Handler<unknown>>>();
  on<K extends keyof AppEvents>(event: K, handler: Handler<AppEvents[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(handler as Handler<unknown>);
    return () => set!.delete(handler as Handler<unknown>);
  }
  emit<K extends keyof AppEvents>(event: K, payload: AppEvents[K]): void {
    this.handlers.get(event)?.forEach((h) => {
      try {
        h(payload);
      } catch (e) {
        console.error('[events]', event, e);
      }
    });
  }
}

export const events = new EventBus();
