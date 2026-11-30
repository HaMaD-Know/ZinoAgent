import { db, j, pj } from '../db';
import type { Batch, MemoryRecord, Summary } from '@/services/context-engine/types';
import { uid, now } from '@/lib/id';

interface SummaryRow {
  id: string; chat_id: string; batch_id: string | null; level: number; parent_summary_ids: string | null;
  original_message_ids: string; content: string; token_count: number; verified: number; verification_notes: string | null;
  superseded_by: string | null; created_at: number;
}
const toSummary = (r: SummaryRow): Summary => ({
  id: r.id,
  chatId: r.chat_id,
  batchId: r.batch_id,
  level: r.level,
  parentSummaryIds: pj(r.parent_summary_ids, []),
  originalMessageIds: pj(r.original_message_ids, []),
  content: r.content,
  tokenCount: r.token_count,
  verified: !!r.verified,
  verificationNotes: r.verification_notes,
  supersededBy: r.superseded_by,
  createdAt: r.created_at,
});

export const contextRepo = {
  async batches(chatId: string): Promise<Batch[]> {
    const r = await db().query<{ id: string; chat_id: string; first_seq: number; last_seq: number; message_ids: string; token_count: number }>(
      'SELECT * FROM batches WHERE chat_id = ? ORDER BY first_seq',
      [chatId],
    );
    return r.map((x) => ({ id: x.id, chatId: x.chat_id, firstSeq: x.first_seq, lastSeq: x.last_seq, messageIds: pj(x.message_ids, []), tokenCount: x.token_count }));
  },
  async seqOf(messageIds: string[]): Promise<number[]> {
    if (!messageIds.length) return [];
    const r = await db().query<{ seq: number }>(`SELECT seq FROM messages WHERE id IN (${messageIds.map(() => '?').join(',')}) ORDER BY seq`, messageIds);
    return r.map((x) => x.seq);
  },
  /** Creates a batch and its summary atomically, linking originals to the batch (originals are kept). */
  async saveBatchWithSummary(chatId: string, messageIds: string[], tokens: number, s: Omit<Summary, 'id' | 'chatId' | 'batchId' | 'createdAt' | 'supersededBy'>) {
    const seqs = await this.seqOf(messageIds);
    const batchId = uid('batch');
    const summaryId = uid('sum');
    const t = now();
    await db().transaction([
      {
        sql: 'INSERT INTO batches(id,chat_id,first_seq,last_seq,message_ids,token_count,created_at) VALUES (?,?,?,?,?,?,?)',
        params: [batchId, chatId, seqs[0] ?? 0, seqs[seqs.length - 1] ?? 0, j(messageIds), tokens, t],
      },
      {
        sql: `INSERT INTO summaries(id,chat_id,batch_id,level,parent_summary_ids,original_message_ids,content,token_count,verified,verification_notes,superseded_by,model_ref,created_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL,?)`,
        params: [summaryId, chatId, batchId, s.level, j(s.parentSummaryIds), j(s.originalMessageIds), s.content, s.tokenCount, s.verified ? 1 : 0, s.verificationNotes, t],
      },
      ...messageIds.map((id) => ({ sql: 'UPDATE messages SET batch_id = ? WHERE id = ?', params: [batchId, id] })),
    ]);
    return { batchId, summaryId };
  },
  async saveHigherSummary(chatId: string, parents: Summary[], content: string, tokens: number, verified: boolean, notes: string) {
    const id = uid('sum');
    const level = Math.max(...parents.map((p) => p.level)) + 1;
    await db().transaction([
      {
        sql: `INSERT INTO summaries(id,chat_id,batch_id,level,parent_summary_ids,original_message_ids,content,token_count,verified,verification_notes,superseded_by,model_ref,created_at)
              VALUES (?,?,NULL,?,?,?,?,?,?,?,NULL,NULL,?)`,
        params: [id, chatId, level, j(parents.map((p) => p.id)), j(parents.flatMap((p) => p.originalMessageIds)), content, tokens, verified ? 1 : 0, notes, now()],
      },
      ...parents.map((p) => ({ sql: 'UPDATE summaries SET superseded_by = ? WHERE id = ?', params: [id, p.id] })),
    ]);
    return id;
  },
  async summaries(chatId: string, activeOnly = true): Promise<Summary[]> {
    const r = await db().query<SummaryRow>(
      `SELECT * FROM summaries WHERE chat_id = ? ${activeOnly ? 'AND superseded_by IS NULL' : ''} ORDER BY created_at`,
      [chatId],
    );
    return r.map(toSummary);
  },
  async memory(chatId: string | null): Promise<MemoryRecord[]> {
    const r = await db().query<{
      id: string; scope: string; chat_id: string | null; kind: string; content: string; source_message_ids: string | null;
      pinned: number; created_at: number; updated_at: number;
    }>(`SELECT * FROM memory_records WHERE scope = 'global' OR chat_id = ? ORDER BY pinned DESC, updated_at DESC`, [chatId]);
    return r.map((x) => ({
      id: x.id,
      scope: x.scope as MemoryRecord['scope'],
      chatId: x.chat_id,
      kind: x.kind as MemoryRecord['kind'],
      content: x.content,
      pinned: !!x.pinned,
      sourceMessageIds: pj(x.source_message_ids, []),
      createdAt: x.created_at,
      updatedAt: x.updated_at,
    }));
  },
  async addMemory(m: Pick<MemoryRecord, 'scope' | 'chatId' | 'kind' | 'content'> & { pinned?: boolean; sourceMessageIds?: string[] }) {
    const id = uid('mem');
    const t = now();
    await db().run(
      'INSERT INTO memory_records(id,scope,chat_id,kind,content,source_message_ids,pinned,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, m.scope, m.chatId, m.kind, m.content, j(m.sourceMessageIds ?? []), m.pinned ? 1 : 0, t, t],
    );
    return id;
  },
  async updateMemory(id: string, patch: { content?: string; pinned?: boolean }) {
    if (patch.content !== undefined) await db().run('UPDATE memory_records SET content = ?, updated_at = ? WHERE id = ?', [patch.content, now(), id]);
    if (patch.pinned !== undefined) await db().run('UPDATE memory_records SET pinned = ?, updated_at = ? WHERE id = ?', [patch.pinned ? 1 : 0, now(), id]);
  },
  async deleteMemory(id: string) {
    await db().run('DELETE FROM memory_records WHERE id = ?', [id]);
  },
};
