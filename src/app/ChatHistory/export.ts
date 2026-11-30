import type { Chat, ChatMessage } from '@/types';
import { messagesRepo } from '@/database/repos/chats';
import { assets } from '@/services/asset-manager';

export function chatToMarkdown(chat: Chat, msgs: ChatMessage[]): string {
  const lines = [`# ${chat.title}`, '', `Exported from ZinoAgent on ${new Date().toLocaleString()}`, ''];
  for (const m of msgs) {
    if (m.role === 'tool') {
      lines.push(`> **Tool ${m.toolName}**: ${m.content.slice(0, 2000).replace(/\n/g, '\n> ')}`, '');
      continue;
    }
    lines.push(`## ${m.role === 'user' ? 'You' : 'Assistant'} — ${new Date(m.createdAt).toLocaleString()}`, '');
    if (m.content) lines.push(m.content, '');
    for (const c of m.toolCalls ?? []) lines.push(`- called \`${c.name}\` ${JSON.stringify(c.arguments)}`);
    if (m.assetIds?.length) lines.push(`Assets: ${m.assetIds.join(', ')}`, '');
  }
  return lines.join('\n');
}

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));

/** Exports a chat as Markdown or JSON into the Assets library (kind “export”) and returns the asset. */
export async function exportChat(chat: Chat, format: 'md' | 'json') {
  const msgs = await messagesRepo.list(chat.id);
  const body =
    format === 'md'
      ? chatToMarkdown(chat, msgs)
      : JSON.stringify({ chat, messages: msgs.map((m) => ({ ...m, providerRaw: undefined })) }, null, 2);
  const name = `${chat.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'chat'}.${format}`;
  return assets.fromBase64(b64(body), { name, kind: 'export', mime: format === 'md' ? 'text/markdown' : 'application/json', chatId: chat.id, metadata: { export: format } });
}
