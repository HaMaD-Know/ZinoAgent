import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  ZinoBrowserPlugin,
  ZinoDiffusionPlugin,
  ZinoDownloadPlugin,
  ZinoFilesPlugin,
  ZinoGenModelsPlugin,
  ZinoGgufGenPlugin,
  ZinoHTTPPlugin,
  ZinoKeychainPlugin,
  ZinoLlamaPlugin,
  ZinoResourcesPlugin,
  ZinoSQLitePlugin,
} from './definitions';
import { WebKeychain } from './web-keychain';
import { WebHttp } from './web-http';
import { WebFiles } from './web-files';
import { unavailablePlugin, WebResources } from './web-unavailable';

export const isNative = () => Capacitor.isNativePlatform();

export const ZinoSQLite = registerPlugin<ZinoSQLitePlugin>('ZinoSQLite', {
  web: () => unavailablePlugin<ZinoSQLitePlugin>('Native SQLite'),
});
export const Keychain = registerPlugin<ZinoKeychainPlugin>('ZinoKeychain', { web: () => new WebKeychain() });
export const Http = registerPlugin<ZinoHTTPPlugin>('ZinoHTTP', { web: () => new WebHttp() });
export const Files = registerPlugin<ZinoFilesPlugin>('ZinoFiles', { web: () => new WebFiles() });
export const Llama = registerPlugin<ZinoLlamaPlugin>('ZinoLlama', {
  web: () =>
    unavailablePlugin<ZinoLlamaPlugin>('Offline llama.cpp inference', {
      runtimeInfo: async () => ({ compiledIn: false, metal: false }),
      status: async () => ({ loadedModelId: null, contextLength: 0, generating: false }),
      countTokens: async () => ({ count: null }),
    }),
});
export const Diffusion = registerPlugin<ZinoDiffusionPlugin>('ZinoDiffusion', {
  web: () =>
    unavailablePlugin<ZinoDiffusionPlugin>('Core ML image generation', { runtimeInfo: async () => ({ compiledIn: false }) }),
});
export const GenModels = registerPlugin<ZinoGenModelsPlugin>('ZinoGenModels', {
  web: () => unavailablePlugin<ZinoGenModelsPlugin>('Local 3D/video model runtime'),
});
export const GgufGen = registerPlugin<ZinoGgufGenPlugin>('ZinoGgufGen', {
  web: () => unavailablePlugin<ZinoGgufGenPlugin>('On-device GGUF image, video and 3D generation', { runtimeInfo: async () => ({ compiledIn: false }) }),
});
export const Download = registerPlugin<ZinoDownloadPlugin>('ZinoDownload', {
  web: () => unavailablePlugin<ZinoDownloadPlugin>('Model downloads'),
});
export const Browser = registerPlugin<ZinoBrowserPlugin>('ZinoBrowser', {
  web: () => unavailablePlugin<ZinoBrowserPlugin>('The in-app browser'),
});
export const Resources = registerPlugin<ZinoResourcesPlugin>('ZinoResources', { web: () => new WebResources() });

export * from './definitions';
