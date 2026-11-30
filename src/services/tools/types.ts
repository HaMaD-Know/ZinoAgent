import type { Capability, ToolResultPayload } from '@/types';

export type Tier = 'read' | 'reversible' | 'confirm' | 'online-consent';
export type ToolSource =
  | 'files' | 'terminal' | 'browser' | 'scene' | 'image' | 'threeD' | 'video' | 'assets' | 'memory' | 'skills' | 'plugin' | 'mcp';
export type ToolRenderer = 'text' | 'files' | 'image' | 'model3d' | 'video' | 'terminal' | 'browser' | 'json' | 'diff';

export interface ToolContext {
  chatId: string;
  messageId?: string;
  /** True when the model that will read the result is a cloud model. */
  online: boolean;
  modelCapabilities: Capability[];
  signal?: AbortSignal;
  progress?: (text: string) => void;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  parameters: Record<string, unknown>;
  source: ToolSource;
  /** Static tier or computed from the arguments (e.g. many items → confirm). */
  tier: Tier | ((args: Record<string, unknown>) => Tier);
  /** True if the result exposes private local content (file text, page text, screenshots). */
  privateResult?: boolean;
  requires?: Capability[];
  renderer: ToolRenderer;
  /** Short human description used in approval cards and the audit log. */
  describe: (args: Record<string, unknown>) => string;
  available?: (ctx: ToolContext) => boolean;
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResultPayload>;
  /** Plugin / MCP id that owns the tool. */
  ownerId?: string;
}

export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra });
export const num = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'number', description, ...extra });
export const bool = (description: string) => ({ type: 'boolean', description });
export const arr = (items: Record<string, unknown>, description: string) => ({ type: 'array', items, description });

export const ok = (content: string, data?: unknown, assetIds?: string[]): ToolResultPayload => ({ ok: true, content, data, assetIds });
export const fail = (content: string): ToolResultPayload => ({ ok: false, content });
