// Typed contracts for every native Capacitor plugin implemented in ios/App/App/Plugins.
// Method names and payload shapes must match the Swift implementations exactly.
import type { PluginListenerHandle } from '@capacitor/core';
import type { SqlStatement, SqlValue } from '@/database/driver';

export interface ZinoSQLitePlugin {
  open(o: { name: string }): Promise<void>;
  run(o: { sql: string; params: SqlValue[] }): Promise<{ changes: number }>;
  query(o: { sql: string; params: SqlValue[] }): Promise<{ rows: Record<string, SqlValue>[] }>;
  transaction(o: { statements: SqlStatement[] }): Promise<void>;
  close(): Promise<void>;
}

export interface ZinoKeychainPlugin {
  set(o: { id: string; secret: string }): Promise<void>;
  has(o: { id: string }): Promise<{ exists: boolean }>;
  delete(o: { id: string }): Promise<void>;
  list(): Promise<{ ids: string[] }>;
}

export interface HttpAuth {
  /** Keychain id of the secret. The secret is injected natively and never returned to JS. */
  keyId: string;
  /** Header name, e.g. "Authorization" or "x-api-key". Omit when using queryParam. */
  header?: string;
  /** Prefix such as "Bearer ". */
  prefix?: string;
  /** Put the key in this URL query parameter instead of a header (e.g. Gemini `key`). */
  queryParam?: string;
  /** Send HTTP Basic auth `basicUser:secret` (git over HTTPS). */
  basicUser?: string;
}

export interface MultipartPart {
  name: string;
  value?: string;
  base64?: string;
  filePath?: string;
  filename?: string;
  contentType?: string;
}

export interface HttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  /** Binary request body (base64). */
  bodyBase64?: string;
  multipart?: MultipartPart[];
  auth?: HttpAuth;
  /** 'text' (default), 'base64' for binary, or 'file' to save to `saveToPath` (app data relative). */
  responseType?: 'text' | 'base64' | 'file';
  saveToPath?: string;
  timeoutMs?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Absolute file path when responseType = 'file'. */
  filePath?: string;
}

export interface ZinoHTTPPlugin {
  request(o: HttpRequest): Promise<HttpResponse>;
  /** Starts a streaming request; chunks arrive as 'chunk' events with the same streamId. */
  stream(o: HttpRequest & { streamId: string }): Promise<void>;
  cancel(o: { streamId: string }): Promise<void>;
  addListener(e: 'chunk', f: (d: { streamId: string; data: string }) => void): Promise<PluginListenerHandle>;
  /** Emitted once when response headers arrive (before any chunk). */
  addListener(
    e: 'response',
    f: (d: { streamId: string; status: number; headers: Record<string, string> }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    e: 'end',
    f: (d: { streamId: string; status: number; error?: string; body?: string }) => void,
  ): Promise<PluginListenerHandle>;
}

export interface NativeFolder {
  id: string;
  name: string;
  accessible: boolean;
  stale?: boolean;
}

export interface NativeEntry {
  path: string; // relative to folder root, '/'-separated, no leading slash
  name: string;
  isDir: boolean;
  size: number;
  modified: number;
}

export interface ZinoFilesPlugin {
  pickFolder(): Promise<{ folder: NativeFolder | null }>;
  listFolders(): Promise<{ folders: NativeFolder[] }>;
  removeFolder(o: { folderId: string }): Promise<void>;
  list(o: { folderId: string; path: string; recursive?: boolean; limit?: number }): Promise<{ entries: NativeEntry[] }>;
  stat(o: { folderId: string; path: string }): Promise<{ entry: NativeEntry | null }>;
  readText(o: { folderId: string; path: string; maxBytes?: number }): Promise<{ text: string; truncated: boolean }>;
  readBase64(o: { folderId: string; path: string; maxBytes?: number }): Promise<{ base64: string }>;
  writeText(o: { folderId: string; path: string; text: string; createOnly: boolean }): Promise<void>;
  writeBase64(o: { folderId: string; path: string; base64: string; createOnly: boolean }): Promise<void>;
  mkdir(o: { folderId: string; path: string }): Promise<void>;
  move(o: { folderId: string; from: string; to: string }): Promise<void>;
  copy(o: { folderId: string; from: string; to: string }): Promise<void>;
  /** Moves into `<root>/.zino_trash/<stamp>/...` and returns the trash path. Never deletes permanently. */
  trash(o: { folderId: string; path: string }): Promise<{ trashPath: string }>;
  /** Permanent delete, natively restricted to paths inside a `.git` directory (git internals). */
  deleteGitInternal(o: { folderId: string; path: string }): Promise<void>;
  sha256(o: { folderId: string; path: string }): Promise<{ hash: string }>;
  /** Absolute file URL usable by the browser plugin / convertFileSrc. */
  resolveUrl(o: { folderId: string; path: string }): Promise<{ url: string }>;
  /** Pick files with the iOS picker and copy them into app storage under `destDir`. */
  importFiles(o: { types: string[]; destDir: string; multiple?: boolean; asDirectory?: boolean }): Promise<{
    files: { path: string; name: string; size: number }[];
  }>;
  /** Present the share/export sheet for an app-storage file. */
  exportFile(o: { path: string }): Promise<void>;
  /**
   * App-private storage (Library/Application Support/ZinoAgent, excluded from iCloud backup).
   * All paths are relative to that root and validated natively.
   */
  appInfo(): Promise<{ dataDir: string; freeBytes: number; totalBytes: number }>;
  appDirSize(o: { path: string }): Promise<{ bytes: number }>;
  appDelete(o: { path: string }): Promise<void>;
  appWriteBase64(o: { path: string; base64: string }): Promise<{ size: number }>;
  appReadBase64(o: { path: string }): Promise<{ base64: string }>;
  appWriteText(o: { path: string; text: string }): Promise<{ size: number }>;
  appReadText(o: { path: string }): Promise<{ text: string }>;
  appStat(o: { path: string }): Promise<{ exists: boolean; size: number; isDir: boolean }>;
  appCopy(o: { from: string; to: string }): Promise<void>;
  /** Absolute file:// URL (pass through Capacitor.convertFileSrc to display in the web view). */
  appFileUrl(o: { path: string }): Promise<{ url: string }>;
  /** Copies a file from an authorised folder into app storage. */
  importFromFolder(o: { folderId: string; path: string; destPath: string }): Promise<{ size: number }>;
  /** Copies an app-storage file into an authorised folder (export), never overwriting. */
  exportToFolder(o: { path: string; folderId: string; destPath: string }): Promise<{ path: string }>;
}

export interface GgufInfo {
  architecture: string;
  name?: string;
  quantization?: string;
  fileType?: number;
  contextLength?: number;
  parameterCount?: number;
  layerCount?: number;
  embeddingLength?: number;
  headCount?: number;
  headCountKv?: number;
  hasChatTemplate: boolean;
  version: number;
  sizeBytes: number;
}

export interface LlamaGenConfig {
  maxTokens: number;
  temperature: number;
  topP: number;
  topK: number;
  repeatPenalty: number;
  /** Optional GBNF grammar to constrain output. */
  grammar?: string;
  stop?: string[];
}

export interface ZinoLlamaPlugin {
  runtimeInfo(): Promise<{ compiledIn: boolean; metal: boolean }>;
  inspect(o: { path: string }): Promise<GgufInfo>;
  load(o: { path: string; contextLength: number; gpu: boolean; modelId: string }): Promise<{
    contextLength: number;
    trainedContextLength: number;
    gpuOffload: boolean;
    loadMs: number;
  }>;
  unload(): Promise<void>;
  status(): Promise<{ loadedModelId: string | null; contextLength: number; generating: boolean }>;
  generate(o: {
    requestId: string;
    messages: { role: string; content: string }[];
    config: LlamaGenConfig;
  }): Promise<{ text: string; promptTokens: number; completionTokens: number; tokensPerSecond: number; stopReason: string }>;
  cancel(o: { requestId: string }): Promise<void>;
  countTokens(o: { text: string }): Promise<{ count: number | null }>;
  benchmark(o: { promptTokens: number; genTokens: number }): Promise<{
    promptTokens: number;
    promptTps: number;
    genTokens: number;
    genTps: number;
  }>;
  addListener(e: 'token', f: (d: { requestId: string; text: string }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'loadProgress', f: (d: { progress: number }) => void): Promise<PluginListenerHandle>;
}

export interface DiffusionModelInfo {
  id: string;
  name: string;
  path: string;
  valid: boolean;
  missing: string[];
  isXL: boolean;
  supportsImageToImage: boolean;
  nativeSize: number;
  sizeBytes: number;
  estimatedRamBytes: number;
}

export interface ZinoDiffusionPlugin {
  runtimeInfo(): Promise<{ compiledIn: boolean }>;
  inspect(o: { path: string }): Promise<DiffusionModelInfo>;
  load(o: { path: string }): Promise<void>;
  unload(): Promise<void>;
  generate(o: {
    requestId: string;
    prompt: string;
    negativePrompt: string;
    steps: number;
    guidance: number;
    seed: number;
    initImagePath?: string;
    strength?: number;
    outputPath: string;
  }): Promise<{ path: string; width: number; height: number; seed: number }>;
  cancel(): Promise<void>;
  addListener(e: 'progress', f: (d: { requestId: string; step: number; total: number }) => void): Promise<PluginListenerHandle>;
}

export interface GenPackageInfo {
  valid: boolean;
  kind: 'threeD' | 'video';
  name: string;
  architecture: string;
  runtime: string;
  sizeBytes: number;
  reasons: string[];
  runnable: boolean;
}

/** Header of a .gguf / .safetensors file: tensor names with shapes in PyTorch order. */
export interface GenFileInfo {
  container: 'gguf' | 'safetensors';
  architecture: string;
  name?: string;
  /** The model's own settings as JSON, when the file has them (TRELLIS.2). */
  config?: string;
  /** ggml type id holding most of the weights. */
  mainType?: number;
  sizeBytes: number;
  tensors: Record<string, number[]>;
}

export interface GgufGenResult {
  path: string;
  seconds: number;
  peakMemoryBytes: number;
  width?: number;
  height?: number;
  seed?: number;
  frames?: number;
  fps?: number;
  vertices?: number;
  triangles?: number;
}

/** GGUF images, video and 3D through ZinoGen.framework (stable-diffusion.cpp, TripoSR) and ZinoTrellis.framework (TRELLIS.2). */
export interface ZinoGgufGenPlugin {
  runtimeInfo(): Promise<{ compiledIn: boolean; gpu?: boolean; engine?: string }>;
  inspectFile(o: { path: string }): Promise<GenFileInfo>;
  /** Loads the files, generates and frees everything again. */
  generate(o: {
    requestId: string;
    kind: 'image' | 'video' | 'mesh';
    /** File role → app-storage path. */
    files: Record<string, string>;
    gpu: boolean;
    outputPath: string;
    prompt?: string;
    negativePrompt?: string;
    width?: number;
    height?: number;
    steps?: number;
    guidance?: number;
    seed?: number;
    initImagePath?: string;
    strength?: number;
    frames?: number;
    fps?: number;
    flowShift?: number;
    /** TRELLIS.2: triangles after simplifying, and texture size in pixels. */
    triangles?: number;
    textureSize?: number;
    /** TripoSR: surface grid 64-320. */
    resolution?: number;
    removeBackground?: boolean;
  }): Promise<GgufGenResult>;
  cancel(o: { requestId: string }): Promise<void>;
  addListener(e: 'progress', f: (d: { requestId: string; stage: string; done: number; total: number }) => void): Promise<PluginListenerHandle>;
}

/** Local 3D / video model packages (zino-model.json manifest + Core ML assets). */
export interface ZinoGenModelsPlugin {
  inspect(o: { path: string; kind: 'threeD' | 'video' }): Promise<GenPackageInfo>;
  generate(o: { path: string; kind: 'threeD' | 'video'; params: Record<string, unknown>; outputPath: string }): Promise<{
    path: string;
  }>;
}

export interface ZinoDownloadPlugin {
  /** Downloads to app-data `destPath`, verifies SHA-256 when given, optionally extracts a zip into `unzipTo`. */
  start(o: {
    id: string;
    url: string;
    destPath: string;
    sha256?: string;
    expectedBytes?: number;
    unzipTo?: string;
    headers?: Record<string, string>;
  }): Promise<void>;
  pause(o: { id: string }): Promise<void>;
  resume(o: { id: string }): Promise<void>;
  cancel(o: { id: string }): Promise<void>;
  addListener(
    e: 'progress',
    f: (d: { id: string; received: number; total: number; bytesPerSecond: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(e: 'state', f: (d: { id: string; state: string; error?: string; path?: string }) => void): Promise<PluginListenerHandle>;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ZinoBrowserPlugin {
  open(o: { viewId: string; url: string; rect: Rect }): Promise<void>;
  setRect(o: { viewId: string; rect: Rect }): Promise<void>;
  setVisible(o: { viewId: string; visible: boolean }): Promise<void>;
  navigate(o: { viewId: string; url: string; allowReadAccessTo?: string }): Promise<void>;
  back(o: { viewId: string }): Promise<void>;
  forward(o: { viewId: string }): Promise<void>;
  reload(o: { viewId: string }): Promise<void>;
  close(o: { viewId: string }): Promise<void>;
  readText(o: { viewId: string; maxChars?: number }): Promise<{ title: string; url: string; text: string }>;
  links(o: { viewId: string }): Promise<{ links: { text: string; href: string }[] }>;
  find(o: { viewId: string; query: string }): Promise<{ matches: number }>;
  screenshot(o: { viewId: string }): Promise<{ base64: string; width: number; height: number }>;
  clearData(): Promise<void>;
  addListener(
    e: 'state',
    f: (d: { viewId: string; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; progress: number }) => void,
  ): Promise<PluginListenerHandle>;
}

export interface ResourceSnapshot {
  physicalMemory: number;
  appFootprint: number;
  availableMemory: number;
  thermalState: 'nominal' | 'fair' | 'serious' | 'critical' | 'unknown';
  memoryPressure: 'normal' | 'warning' | 'critical';
  lowPowerMode: boolean;
  processorCount: number;
  deviceModel: string;
  systemVersion: string;
  freeDiskBytes: number;
  totalDiskBytes: number;
}

export interface ZinoResourcesPlugin {
  snapshot(): Promise<ResourceSnapshot>;
  clearCaches(): Promise<{ freedBytes: number }>;
  addListener(e: 'pressure', f: (d: { level: 'normal' | 'warning' | 'critical' }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'thermal', f: (d: { state: string }) => void): Promise<PluginListenerHandle>;
}
