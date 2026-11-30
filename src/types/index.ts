// Core shared types for ZinoAgent. Every subsystem imports from here so the
// contracts between UI, services, providers and native plugins stay in one place.

export type Category = 'chat' | 'image' | 'threeD' | 'video';
export const CATEGORIES: Category[] = ['chat', 'image', 'threeD', 'video'];
export const CATEGORY_LABEL: Record<Category, string> = {
  chat: 'Chat',
  image: 'Image',
  threeD: '3D',
  video: 'Video',
};

export type Capability =
  | 'chat'
  | 'reasoning'
  | 'vision'
  | 'toolCalling'
  | 'image'
  | 'imageEdit'
  | 'imageToImage'
  | 'textTo3D'
  | 'imageTo3D'
  | 'textToVideo'
  | 'imageToVideo';

export type ModelSource = 'offline' | 'online';

/** Pointer to a model, either an installed local model or a provider model. */
export interface ModelRef {
  source: ModelSource;
  /** For online: provider instance id. For offline: the local engine id (e.g. 'llama'). */
  providerId: string;
  modelId: string;
}

export const AUTO_MODEL: ModelRef = { source: 'offline', providerId: 'auto', modelId: 'auto' };
export const isAutoRef = (r: ModelRef | null | undefined) => !!r && r.providerId === 'auto';

export type EffortLevel = 'minimal' | 'low' | 'medium' | 'high' | 'maximum' | 'auto';
export const EFFORT_LEVELS: EffortLevel[] = ['minimal', 'low', 'medium', 'high', 'maximum', 'auto'];

export type CompatibilityStatus = 'compatible' | 'limited' | 'experimental' | 'unsupported';

export interface Compatibility {
  status: CompatibilityStatus;
  reasons: string[];
  estimatedRamBytes?: number;
}

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResultPayload {
  ok: boolean;
  /** Plain text for the model. */
  content: string;
  /** Structured data for UI renderers. */
  data?: unknown;
  /** Assets produced by the tool (rendered inline). */
  assetIds?: string[];
}

export interface ChatMessage {
  id: string;
  chatId: string;
  role: Role;
  content: string;
  /** Reasoning/thinking text returned by the provider (displayed collapsed, never re-sent). */
  reasoning?: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  toolResult?: ToolResultPayload;
  assetIds?: string[];
  modelRef?: ModelRef;
  createdAt: number;
  tokenCount?: number;
  tokenExact?: boolean;
  batchId?: string | null;
  status?: 'complete' | 'streaming' | 'error' | 'cancelled';
  error?: string;
  /**
   * Provider-native assistant content (e.g. Anthropic content blocks incl. thinking) replayed
   * unchanged on later turns with the same provider so reasoning/tool state stays valid.
   */
  providerRaw?: { providerKind: string; modelId: string; content: unknown };
}

export interface ChatFolder {
  id: string;
  name: string;
  createdAt: number;
}

export interface DockState {
  tab: 'terminal' | 'browser' | 'threeD' | 'files' | 'context' | null;
  width: number;
  terminalCwd?: string;
  browserUrl?: string;
  sceneAssetId?: string;
}

export interface ChatSettings {
  effort?: EffortLevel;
  systemPrompt?: string;
  enabledSkills?: string[];
  /** Plugins/MCP servers switched off for this chat (all enabled plugins are on by default). */
  disabledPlugins?: string[];
  dock?: DockState;
  allowOnlineFileContent?: boolean;
}

export interface Chat {
  id: string;
  title: string;
  titleIsAuto: boolean;
  folderId: string | null;
  pinned: boolean;
  archived: boolean;
  modelRef: ModelRef | null;
  settings: ChatSettings;
  createdAt: number;
  updatedAt: number;
}

export type AssetKind = 'image' | 'model3d' | 'video' | 'file' | 'export';

export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  /** Path relative to the app's asset root (native) or key in web storage. */
  path: string;
  mime: string;
  sizeBytes: number;
  chatId: string | null;
  messageId: string | null;
  taskId: string | null;
  parentAssetId: string | null;
  version: number;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface GenerationTask {
  id: string;
  category: Exclude<Category, 'chat'>;
  modelRef: ModelRef;
  status: TaskStatus;
  progress: number;
  message: string;
  params: Record<string, unknown>;
  /** Provider-side job id for resumable polling. */
  remoteJobId?: string | null;
  resultAssetIds: string[];
  chatId: string | null;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  tokensPerSecond?: number;
}
