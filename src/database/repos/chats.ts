import { db, j, pj } from '../db';
import type { Chat, ChatFolder, ChatMessage, ChatSettings, ModelRef } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';

interface ChatRow {
  id: string; title: string; title_is_auto: number; folder_id: string | null; pinned: number; archived: number;
  model_ref: string | null; settings_json: string; created_at: number; updated_at: number;
}
const toChat = (r: ChatRow): Chat => ({
  id: r.id,
  title: r.title,
  titleIsAuto: !!r.title_is_auto,
  folderId: r.folder_id,
  pinned: !!r.pinned,
  archived: !!r.archived,
  modelRef: pj<ModelRef | null>(r.model_ref, null),
  settings: pj<ChatSettings>(r.settings_json, {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

interface MsgRow {
  id: string; chat_id: string; seq: number; role: string; content: string; reasoning: string | null;
  tool_calls: string | null; tool_call_id: string | null; tool_name: string | null; tool_result: string | null;
  asset_ids: string | null; model_ref: string | null; token_count: number | null; token_exact: number;
  batch_id: string | null; status: string; error: string | null; provider_raw: string | null; created_at: number;
}
export const toMessage = (r: MsgRow): ChatMessage => ({
  id: r.id,
  chatId: r.chat_id,
  role: r.role as ChatMessage['role'],
  content: r.content,
  reasoning: r.reasoning ?? undefined,
  toolCalls: pj(r.tool_calls, undefined),
  toolCallId: r.tool_call_id ?? undefined,
  toolName: r.tool_name ?? undefined,
  toolResult: pj(r.tool_result, undefined),
  assetIds: pj(r.asset_ids, undefined),
  modelRef: pj(r.model_ref, undefined),
  tokenCount: r.token_count ?? undefined,
  tokenExact: !!r.token_exact,
  batchId: r.batch_id,
  status: r.status as ChatMessage['status'],
  error: r.error ?? undefined,
  providerRaw: pj(r.provider_raw, undefined),
  createdAt: r.created_at,
});

export const chatsRepo = {
  async list(opts: { archived?: boolean; search?: string } = {}): Promise<Chat[]> {
    const params: (string | number)[] = [opts.archived ? 1 : 0];
    let sql = 'SELECT * FROM chats WHERE archived = ?';
    if (opts.search?.trim()) {
      sql += ` AND (title LIKE ? OR id IN (SELECT chat_id FROM messages WHERE content LIKE ?))`;
      const q = `%${opts.search.trim()}%`;
      params.push(q, q);
    }
    sql += ' ORDER BY pinned DESC, updated_at DESC';
    return (await db().query<ChatRow>(sql, params)).map(toChat);
  },
  async get(id: string): Promise<Chat | null> {
    const r = await db().query<ChatRow>('SELECT * FROM chats WHERE id = ?', [id]);
    return r[0] ? toChat(r[0]) : null;
  },
  async create(init: Partial<Chat> = {}): Promise<Chat> {
    const t = now();
    const chat: Chat = {
      id: uid('chat'),
      title: init.title ?? 'New chat',
      titleIsAuto: init.titleIsAuto ?? true,
      folderId: init.folderId ?? null,
      pinned: false,
      archived: false,
      modelRef: init.modelRef ?? null,
      settings: init.settings ?? {},
      createdAt: t,
      updatedAt: t,
    };
    await db().run(
      `INSERT INTO chats(id,title,title_is_auto,folder_id,pinned,archived,model_ref,settings_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [chat.id, chat.title, chat.titleIsAuto ? 1 : 0, chat.folderId, 0, 0, j(chat.modelRef), j(chat.settings), t, t],
    );
    events.emit('chats:changed', undefined);
    return chat;
  },
  async update(id: string, patch: Partial<Omit<Chat, 'id' | 'createdAt'>>, touch = false): Promise<void> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const map: Record<string, [string, (v: never) => string | number | null]> = {
      title: ['title', (v: string) => v],
      titleIsAuto: ['title_is_auto', (v: boolean) => (v ? 1 : 0)],
      folderId: ['folder_id', (v: string | null) => v],
      pinned: ['pinned', (v: boolean) => (v ? 1 : 0)],
      archived: ['archived', (v: boolean) => (v ? 1 : 0)],
      modelRef: ['model_ref', (v: ModelRef | null) => j(v)],
      settings: ['settings_json', (v: ChatSettings) => j(v)],
    };
    for (const [k, v] of Object.entries(patch)) {
      const m = map[k];
      if (!m) continue;
      sets.push(`${m[0]} = ?`);
      params.push(m[1](v as never));
    }
    if (touch || sets.length) {
      sets.push('updated_at = ?');
      params.push(touch ? now() : (await this.get(id))?.updatedAt ?? now());
    }
    if (!sets.length) return;
    params.push(id);
    await db().run(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`, params);
    events.emit('chats:changed', undefined);
  },
  async patchSettings(id: string, patch: Partial<ChatSettings>) {
    const c = await this.get(id);
    if (!c) return;
    await this.update(id, { settings: { ...c.settings, ...patch } });
  },
  async remove(id: string) {
    await db().run('DELETE FROM chats WHERE id = ?', [id]);
    events.emit('chats:changed', undefined);
  },
  async folders(): Promise<ChatFolder[]> {
    const r = await db().query<{ id: string; name: string; created_at: number }>('SELECT * FROM chat_folders ORDER BY name');
    return r.map((x) => ({ id: x.id, name: x.name, createdAt: x.created_at }));
  },
  async createFolder(name: string): Promise<ChatFolder> {
    const f = { id: uid('fld'), name: name.trim() || 'Folder', createdAt: now() };
    await db().run('INSERT INTO chat_folders(id,name,created_at) VALUES (?,?,?)', [f.id, f.name, f.createdAt]);
    events.emit('chats:changed', undefined);
    return f;
  },
  async renameFolder(id: string, name: string) {
    await db().run('UPDATE chat_folders SET name = ? WHERE id = ?', [name, id]);
    events.emit('chats:changed', undefined);
  },
  async deleteFolder(id: string) {
    await db().transaction([
      { sql: 'UPDATE chats SET folder_id = NULL WHERE folder_id = ?', params: [id] },
      { sql: 'DELETE FROM chat_folders WHERE id = ?', params: [id] },
    ]);
    events.emit('chats:changed', undefined);
  },
};

export const messagesRepo = {
  async list(chatId: string): Promise<ChatMessage[]> {
    return (await db().query<MsgRow>('SELECT * FROM messages WHERE chat_id = ? ORDER BY seq', [chatId])).map(toMessage);
  },
  async byIds(ids: string[]): Promise<ChatMessage[]> {
    if (!ids.length) return [];
    const q = ids.map(() => '?').join(',');
    return (await db().query<MsgRow>(`SELECT * FROM messages WHERE id IN (${q}) ORDER BY seq`, ids)).map(toMessage);
  },
  async add(m: Omit<ChatMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: number }): Promise<ChatMessage> {
    const msg: ChatMessage = { ...m, id: m.id ?? uid('msg'), createdAt: m.createdAt ?? now() };
    const seqRow = await db().query<{ s: number | null }>('SELECT MAX(seq) AS s FROM messages WHERE chat_id = ?', [m.chatId]);
    const seq = (seqRow[0]?.s ?? 0) + 1;
    await db().run(
      `INSERT INTO messages(id,chat_id,seq,role,content,reasoning,tool_calls,tool_call_id,tool_name,tool_result,asset_ids,
        model_ref,token_count,token_exact,batch_id,status,error,provider_raw,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        msg.id, msg.chatId, seq, msg.role, msg.content, msg.reasoning ?? null,
        msg.toolCalls ? j(msg.toolCalls) : null, msg.toolCallId ?? null, msg.toolName ?? null,
        msg.toolResult ? j(msg.toolResult) : null, msg.assetIds ? j(msg.assetIds) : null,
        msg.modelRef ? j(msg.modelRef) : null, msg.tokenCount ?? null, msg.tokenExact ? 1 : 0,
        msg.batchId ?? null, msg.status ?? 'complete', msg.error ?? null,
        msg.providerRaw ? j(msg.providerRaw) : null, msg.createdAt,
      ],
    );
    await db().run('UPDATE chats SET updated_at = ? WHERE id = ?', [now(), m.chatId]);
    return msg;
  },
  async update(id: string, patch: Partial<ChatMessage>) {
    const cols: Record<string, (v: never) => string | number | null> = {
      content: (v: string) => v,
      reasoning: (v: string | undefined) => v ?? null,
      toolCalls: (v: unknown) => (v ? j(v) : null),
      toolResult: (v: unknown) => (v ? j(v) : null),
      assetIds: (v: unknown) => (v ? j(v) : null),
      tokenCount: (v: number | undefined) => v ?? null,
      tokenExact: (v: boolean) => (v ? 1 : 0),
      batchId: (v: string | null) => v ?? null,
      status: (v: string) => v,
      error: (v: string | undefined) => v ?? null,
      providerRaw: (v: unknown) => (v ? j(v) : null),
    };
    const names: Record<string, string> = {
      content: 'content', reasoning: 'reasoning', toolCalls: 'tool_calls', toolResult: 'tool_result',
      assetIds: 'asset_ids', tokenCount: 'token_count', tokenExact: 'token_exact', batchId: 'batch_id',
      status: 'status', error: 'error', providerRaw: 'provider_raw',
    };
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!cols[k]) continue;
      sets.push(`${names[k]} = ?`);
      params.push(cols[k](v as never));
    }
    if (!sets.length) return;
    params.push(id);
    await db().run(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`, params);
  },
  async remove(id: string) {
    await db().run('DELETE FROM messages WHERE id = ?', [id]);
  },
};
