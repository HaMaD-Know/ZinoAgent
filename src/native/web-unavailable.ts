import { WebPlugin } from '@capacitor/core';
import { AppError } from '@/lib/errors';
import type { ResourceSnapshot, ZinoResourcesPlugin } from './definitions';

/** Creates a web stand-in whose methods reject honestly with `nativeUnavailable`. */
export function unavailablePlugin<T>(feature: string, overrides: Record<string, unknown> = {}): T {
  const base = new WebPlugin();
  return new Proxy(base, {
    get(target, prop, recv) {
      if (prop in overrides) return overrides[prop as string];
      if (prop in target) return Reflect.get(target, prop, recv);
      if (prop === 'then') return undefined;
      return async () => {
        throw new AppError('nativeUnavailable', `${feature} requires the iPad build (not available in the web preview).`);
      };
    },
  }) as unknown as T;
}

export class WebResources extends WebPlugin implements ZinoResourcesPlugin {
  async snapshot(): Promise<ResourceSnapshot> {
    const perf = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
    const est = (await navigator.storage?.estimate?.().catch(() => ({}))) ?? {};
    const devMem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
    return {
      physicalMemory: devMem ? devMem * 1024 ** 3 : 0,
      appFootprint: perf?.usedJSHeapSize ?? 0,
      availableMemory: perf ? perf.jsHeapSizeLimit - perf.usedJSHeapSize : 0,
      thermalState: 'unknown',
      memoryPressure: 'normal',
      lowPowerMode: false,
      processorCount: navigator.hardwareConcurrency ?? 0,
      deviceModel: 'Web preview',
      systemVersion: navigator.userAgent.slice(0, 80),
      freeDiskBytes: ((est as StorageEstimate).quota ?? 0) - ((est as StorageEstimate).usage ?? 0),
      totalDiskBytes: (est as StorageEstimate).quota ?? 0,
    };
  }
  async clearCaches() {
    return { freedBytes: 0 };
  }
}
