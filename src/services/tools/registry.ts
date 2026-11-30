import type { ToolSpec } from '@/providers/types';
import type { ToolContext, ToolDef } from './types';
import { estimateTokens } from '../context-engine/tokenizer';

const tools = new Map<string, ToolDef>();
const NAME = /^[a-z][a-z0-9_]{1,63}$/;

export const toolRegistry = {
  register(def: ToolDef) {
    if (!NAME.test(def.name)) throw new Error(`Invalid tool name ${def.name}`);
    tools.set(def.name, def);
  },
  registerAll(defs: ToolDef[]) {
    defs.forEach((d) => this.register(d));
  },
  unregisterOwner(ownerId: string) {
    for (const [k, v] of tools) if (v.ownerId === ownerId) tools.delete(k);
  },
  get: (name: string) => tools.get(name),
  all: () => [...tools.values()],
  /** Tools the selected model can actually use in this context. */
  available(ctx: ToolContext, filter?: (t: ToolDef) => boolean): ToolDef[] {
    return [...tools.values()].filter(
      (t) => (!t.requires || t.requires.every((c) => ctx.modelCapabilities.includes(c))) && (!t.available || t.available(ctx)) && (!filter || filter(t)),
    );
  },
  specs(defs: ToolDef[]): ToolSpec[] {
    return defs.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  },
  tokens(defs: ToolDef[]): number {
    return defs.reduce((a, t) => a + estimateTokens(t.name + t.description + JSON.stringify(t.parameters)) + 8, 0);
  },
};

/** Minimal JSON-schema validation for tool arguments (types, required, enums, no extras). */
export function validateArgs(schema: Record<string, unknown>, args: Record<string, unknown>): string | null {
  if (args && (args as { __invalid_json__?: boolean }).__invalid_json__) return 'Arguments were not valid JSON.';
  const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[]; items?: { type?: string } }>;
  for (const r of (schema.required as string[]) ?? []) if (args[r] === undefined || args[r] === null) return `Missing required argument “${r}”.`;
  for (const [k, v] of Object.entries(args)) {
    const p = props[k];
    if (!p) {
      if (schema.additionalProperties === false) return `Unknown argument “${k}”.`;
      continue;
    }
    if (v === null || v === undefined) continue;
    const t = p.type;
    const okType =
      !t ||
      (t === 'string' && typeof v === 'string') ||
      (t === 'number' && typeof v === 'number' && isFinite(v)) ||
      (t === 'integer' && Number.isInteger(v)) ||
      (t === 'boolean' && typeof v === 'boolean') ||
      (t === 'array' && Array.isArray(v)) ||
      (t === 'object' && typeof v === 'object' && !Array.isArray(v));
    if (!okType) return `Argument “${k}” must be ${t}.`;
    if (p.enum && !p.enum.includes(v)) return `Argument “${k}” must be one of ${p.enum.join(', ')}.`;
  }
  return null;
}
