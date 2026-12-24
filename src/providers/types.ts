import type { Capability, Category, EffortLevel, ToolCall, TokenUsage } from '@/types';

export type ProviderKind =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openai-compatible'
  | 'stability'
  | 'meshy'
  | 'tripo'
  | 'runway'
  | 'xai';

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  category: Category;
  name: string;
  baseUrl: string | null;
  enabled: boolean;
  /** Paid providers are never used by Auto mode without explicit approval. */
  paid: boolean;
  defaultModel: string | null;
  /** provider_keys.id — also the Keychain item id. */
  activeKeyId: string | null;
  status: 'untested' | 'ok' | 'error';
  statusMessage: string | null;
  lastTestedAt: number | null;
  config: Record<string, unknown>;
}

/** How (and whether) a model exposes reasoning effort. Only real API knobs are listed. */
export type EffortSupport =
  | { kind: 'none'; note?: string }
  | { kind: 'openai_reasoning_effort'; levels: string[] }
  | { kind: 'anthropic_effort'; levels: string[]; adaptiveThinking: boolean }
  | { kind: 'anthropic_budget' }
  | { kind: 'gemini_budget'; min: number; max: number; canDisable: boolean }
  | { kind: 'gemini_level'; levels: string[] }
  | { kind: 'xai_effort'; levels: string[] }
  /** Offline llama.cpp: effort maps to token budget, sampling, retrieval depth and verification passes. */
  | { kind: 'local' };

export interface ProviderModelInfo {
  id: string;
  displayName: string;
  capabilities: Capability[];
  contextLength?: number;
  maxOutput?: number;
  effort: EffortSupport;
  info?: Record<string, unknown>;
}

export interface ProviderImage {
  mime: string;
  base64: string;
}

/** Normalised conversation message passed to chat adapters. */
export interface ProviderMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  images?: ProviderImage[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  toolIsError?: boolean;
  /** Provider-native content replayed unchanged when the same provider+model produced it. */
  raw?: { providerKind: string; modelId: string; content: unknown };
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema object. */
  parameters: Record<string, unknown>;
}

export type StreamDelta =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'toolCallStart'; id: string; name: string }
  | { type: 'status'; text: string };

export interface ChatRequest {
  model: string;
  system: string;
  messages: ProviderMessage[];
  tools: ToolSpec[];
  effort: EffortLevel;
  effortSupport: EffortSupport;
  maxOutputTokens: number;
  signal?: AbortSignal;
  onDelta: (d: StreamDelta) => void;
}

export interface ChatResult {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  stopReason: string;
  raw?: { providerKind: string; modelId: string; content: unknown };
  /** What effort setting was actually sent (shown to the user, never faked). */
  appliedEffort: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

export interface BaseAdapter {
  kind: ProviderKind;
  label: string;
  categories: Category[];
  defaultBaseUrl: string;
  /** Hosts that require the user to supply a base URL. */
  needsBaseUrl?: boolean;
  keyOptional?: boolean;
  keyHelp: string;
  docsUrl: string;
  testConnection(p: ProviderConfig): Promise<TestResult>;
  /** Auth used to download authenticated job outputs. */
  downloadAuth?(p: ProviderConfig): import('@/native').HttpAuth | undefined;
  listModels(p: ProviderConfig, category: Category): Promise<ProviderModelInfo[]>;
  /** What is known about a model id the user typed that the provider's list does not contain. */
  customModel?(id: string, category: Category): ProviderModelInfo | null;
}

export interface ChatAdapter extends BaseAdapter {
  streamChat(p: ProviderConfig, req: ChatRequest): Promise<ChatResult>;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  negativePrompt?: string;
  mode: 'text' | 'image' | 'edit';
  inputImage?: ProviderImage;
  maskImage?: ProviderImage;
  width: number;
  height: number;
  aspectRatio: string;
  quality: 'low' | 'medium' | 'high' | 'auto';
  seed?: number;
  count: number;
  signal?: AbortSignal;
  onProgress?: (p: number, msg: string) => void;
}

export interface ImageOption {
  sizes?: { w: number; h: number }[];
  aspectRatios?: string[];
  qualities?: string[];
  seed: boolean;
  negativePrompt: boolean;
  maxCount: number;
  modes: ('text' | 'image' | 'edit')[];
}

export interface ImageAdapter extends BaseAdapter {
  imageOptions(model: string): ImageOption;
  generateImage(p: ProviderConfig, req: ImageRequest): Promise<{ images: ProviderImage[]; seed?: number; revisedPrompt?: string }>;
}

/** Long-running jobs (3D, video) — submit then poll; resumable after restart via remoteJobId. */
export interface JobStatus {
  state: 'queued' | 'running' | 'succeeded' | 'failed';
  progress: number;
  message?: string;
  /** Download descriptors of outputs when succeeded. */
  outputs?: { url: string; mime: string; name: string; authenticated?: boolean }[];
  error?: string;
}

export interface ThreeDRequest {
  model: string;
  mode: 'text' | 'image' | 'refine' | 'retexture';
  prompt: string;
  inputImage?: ProviderImage;
  /** For refine/retexture: previous remote job id. */
  sourceJobId?: string;
  geometryQuality: 'low' | 'medium' | 'high' | 'ultra';
  targetPolycount?: number;
  textureResolution: 512 | 1024 | 2048 | 4096;
  pbr: boolean;
  texture: boolean;
  signal?: AbortSignal;
}

export interface ThreeDOptions {
  modes: ThreeDRequest['mode'][];
  polycount: { min: number; max: number } | null;
  textureResolutions: number[];
  pbr: boolean;
  formats: string[];
}

export interface ThreeDAdapter extends BaseAdapter {
  threeDOptions(model: string): ThreeDOptions;
  submit3D(p: ProviderConfig, req: ThreeDRequest): Promise<{ jobId: string }>;
  poll3D(p: ProviderConfig, jobId: string): Promise<JobStatus>;
}

export interface VideoRequest {
  model: string;
  mode: 'text' | 'image';
  prompt: string;
  negativePrompt?: string;
  inputImage?: ProviderImage;
  durationSeconds: number;
  resolution: string;
  aspectRatio: string;
  fps?: number;
  signal?: AbortSignal;
}

export interface VideoOptions {
  modes: ('text' | 'image')[];
  durations: number[];
  resolutions: string[];
  aspectRatios: string[];
  fps: number[] | null;
  negativePrompt: boolean;
}

export interface VideoAdapter extends BaseAdapter {
  videoOptions(model: string): VideoOptions;
  submitVideo(p: ProviderConfig, req: VideoRequest): Promise<{ jobId: string }>;
  pollVideo(p: ProviderConfig, jobId: string): Promise<JobStatus>;
}

export type AnyAdapter = ChatAdapter | ImageAdapter | ThreeDAdapter | VideoAdapter;

export const isChatAdapter = (a: BaseAdapter): a is ChatAdapter => 'streamChat' in a;
export const isImageAdapter = (a: BaseAdapter): a is ImageAdapter => 'generateImage' in a;
export const isThreeDAdapter = (a: BaseAdapter): a is ThreeDAdapter => 'submit3D' in a;
export const isVideoAdapter = (a: BaseAdapter): a is VideoAdapter => 'submitVideo' in a;
