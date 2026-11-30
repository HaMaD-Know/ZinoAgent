import { describe, expect, it } from 'vitest';
import { db, migrate, recoverAfterRestart } from '@/database/db';
import { chatsRepo, messagesRepo } from '@/database/repos/chats';
import { MIGRATIONS } from '@/database/migrations';

describe('database', () => {
  it('applies migrations idempotently', async () => {
    const v = await migrate(db());
    expect(v).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
    const rows = await db().query<{ version: number }>('SELECT version FROM schema_migrations');
    expect(rows.length).toBe(MIGRATIONS.length);
  });

  it('stores chats, messages and cascades deletes', async () => {
    const c = await chatsRepo.create({ title: 'Garage project' });
    await messagesRepo.add({ chatId: c.id, role: 'user', content: 'hello' });
    await messagesRepo.add({ chatId: c.id, role: 'assistant', content: 'hi', toolCalls: [{ id: 't1', name: 'files_list', arguments: { path: '' } }] });
    const msgs = await messagesRepo.list(c.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[1].toolCalls?.[0].name).toBe('files_list');
    await chatsRepo.update(c.id, { pinned: true, title: 'Renamed', titleIsAuto: false });
    expect((await chatsRepo.get(c.id))?.pinned).toBe(true);
    const found = await chatsRepo.list({ search: 'hello' });
    expect(found.map((x) => x.id)).toContain(c.id);
    await chatsRepo.remove(c.id);
    expect(await messagesRepo.list(c.id)).toEqual([]);
  });

  it('folders, archive and restart recovery', async () => {
    const f = await chatsRepo.createFolder('Hot Wheels');
    const c = await chatsRepo.create({ folderId: f.id });
    await chatsRepo.update(c.id, { archived: true });
    expect((await chatsRepo.list()).length).toBe(0);
    expect((await chatsRepo.list({ archived: true })).length).toBe(1);
    await chatsRepo.deleteFolder(f.id);
    expect((await chatsRepo.get(c.id))?.folderId).toBeNull();
    const m = await messagesRepo.add({ chatId: c.id, role: 'assistant', content: '', status: 'streaming' });
    await recoverAfterRestart(db());
    const after = (await messagesRepo.list(c.id)).find((x) => x.id === m.id)!;
    expect(after.status).toBe('error');
  });
});
