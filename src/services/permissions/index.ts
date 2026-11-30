import { create } from 'zustand';
import { db, j } from '@/database/db';
import { uid, now } from '@/lib/id';
import type { Tier, ToolContext, ToolDef } from '../tools/types';

export type Decision = 'allow' | 'deny';

export interface PendingApproval {
  id: string;
  chatId: string;
  kind: 'confirm' | 'online-consent' | 'generic';
  title: string;
  detail: string;
  toolName?: string;
  args?: Record<string, unknown>;
  /** Offer "allow for this chat" (online consent only). */
  rememberable: boolean;
  resolve: (d: { decision: Decision; remember: boolean }) => void;
}

interface PermState {
  pending: PendingApproval[];
  /** chatId → set of consent scopes remembered for this chat (e.g. "files", "browser"). */
  remembered: Record<string, string[]>;
}
export const usePermissions = create<PermState>(() => ({ pending: [], remembered: {} }));

/** Ask the user. The promise resolves when they tap Allow / Deny in the chat (or a dialog). */
export function requestApproval(p: Omit<PendingApproval, 'id' | 'resolve'>): Promise<{ decision: Decision; remember: boolean }> {
  return new Promise((resolve) => {
    const id = uid('appr');
    usePermissions.setState((s) => ({
      pending: [
        ...s.pending,
        {
          ...p,
          id,
          resolve: (d) => {
            usePermissions.setState((st) => ({ pending: st.pending.filter((x) => x.id !== id) }));
            resolve(d);
          },
        },
      ],
    }));
  });
}

export function cancelPendingFor(chatId: string) {
  for (const p of usePermissions.getState().pending.filter((x) => x.chatId === chatId)) p.resolve({ decision: 'deny', remember: false });
}

const consentScope = (t: ToolDef) => (t.source === 'plugin' || t.source === 'mcp' ? `${t.source}:${t.ownerId}` : t.source);

export function resolveTier(t: ToolDef, args: Record<string, unknown>): Tier {
  return typeof t.tier === 'function' ? t.tier(args) : t.tier;
}

/**
 * Single permission pipeline for every tool (files, terminal, browser, scene, generation,
 * plugins, MCP): read → auto; reversible → auto; confirm → ask; private data to an online
 * model → ask for consent (can be remembered per chat).
 */
export async function authorize(t: ToolDef, args: Record<string, unknown>, ctx: ToolContext, privacy: { files: boolean; browser: boolean }): Promise<{ decision: Decision; tier: Tier }> {
  const tier = resolveTier(t, args);
  if (tier === 'confirm') {
    const r = await requestApproval({ chatId: ctx.chatId, kind: 'confirm', title: t.title, detail: t.describe(args), toolName: t.name, args, rememberable: false });
    if (r.decision === 'deny') return { decision: 'deny', tier };
  }
  const needsConsent =
    ctx.online &&
    (tier === 'online-consent' || t.privateResult) &&
    !(t.source === 'browser' && !privacy.browser) &&
    !(t.source !== 'browser' && !privacy.files);
  if (needsConsent) {
    const scope = consentScope(t);
    const remembered = usePermissions.getState().remembered[ctx.chatId] ?? [];
    if (!remembered.includes(scope)) {
      const r = await requestApproval({
        chatId: ctx.chatId,
        kind: 'online-consent',
        title: 'Send private content to the online model?',
        detail: `${t.describe(args)} — the result will be sent to the cloud provider you selected.`,
        toolName: t.name,
        args,
        rememberable: true,
      });
      if (r.decision === 'deny') return { decision: 'deny', tier };
      if (r.remember)
        usePermissions.setState((s) => ({ remembered: { ...s.remembered, [ctx.chatId]: [...(s.remembered[ctx.chatId] ?? []), scope] } }));
    }
  }
  return { decision: 'allow', tier };
}

export async function audit(chatId: string | null, tool: string, args: Record<string, unknown>, tier: Tier, decision: string, ok: boolean | null, summary: string) {
  await db().run('INSERT INTO tool_audit(id,chat_id,tool,args_json,tier,decision,ok,summary,created_at) VALUES (?,?,?,?,?,?,?,?,?)', [
    uid('aud'), chatId, tool, j(args), tier, decision, ok == null ? null : ok ? 1 : 0, summary.slice(0, 500), now(),
  ]);
}

export async function auditLog(chatId?: string, limit = 200) {
  return db().query<{ id: string; chat_id: string | null; tool: string; args_json: string; tier: string; decision: string; ok: number | null; summary: string; created_at: number }>(
    `SELECT * FROM tool_audit ${chatId ? 'WHERE chat_id = ?' : ''} ORDER BY created_at DESC LIMIT ?`,
    chatId ? [chatId, limit] : [limit],
  );
}
