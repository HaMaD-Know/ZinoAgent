import type { Chat, ChatMessage, ModelRef } from '@/types';
import type { ChatResult, ProviderMessage, StreamDelta } from '@/providers/types';
import { chatsRepo, messagesRepo } from '@/database/repos/chats';
import { contextRepo } from '@/database/repos/context';
import { providers } from '../provider-manager';
import { chatAdapter } from '@/providers/registry';
import { maxOutputFor } from '@/providers/effort';
import { assembleContext, compact, type CompleteFn } from '../context-engine/engine';
import { estimatingCounter, familyForProvider, type TokenCounter } from '../context-engine/tokenizer';
import { toolRegistry, validateArgs } from '../tools/registry';
import { audit, authorize, cancelPendingFor, requestApproval } from '../permissions';
import type { ToolContext } from '../tools/types';
import { skills } from '../skills';
import { assets } from '../asset-manager';
import { chooseAuto, concreteEffort, findOption, offlineEffort, resolveEffortSetting, retrievalDepthOnline, type ModelOption } from './models';
import { localChat, localComplete } from './local-chat';
import { Llama } from '@/native';
import { settingsNow, useApp } from '@/state/app';
import { streams } from '@/state/streams';
import { AppError, toAppError } from '@/lib/errors';
import { log } from '@/lib/log';
import { modelKey } from '../settings';
import { isAutoRef } from '@/types';
import { events } from '@/lib/events';

/** Context limit actually usable with this model (never inflated by summarisation). */
function contextLimitOf(o: ModelOption): number {
  return o.contextLength ?? (o.source === 'offline' ? settingsNow().llama.defaultContext : 32_000);
}

async function counterFor(o: ModelOption): Promise<TokenCounter> {
  if (o.source === 'offline' && o.status === 'ready') {
    const probe = await Llama.countTokens({ text: 'test' }).catch(() => ({ count: null }));
    if (probe.count != null)
      return {
        family: 'llama',
        exact: true,
        count: async (t) => (await Llama.countTokens({ text: t })).count ?? Math.ceil(t.length / 3.7),
      };
  }
  return estimatingCounter(familyForProvider(o.source === 'offline' ? 'llama' : o.providerKind));
}

async function toProviderMessages(msgs: ChatMessage[], o: ModelOption): Promise<ProviderMessage[]> {
  const vision = o.capabilities.includes('vision');
  const out: ProviderMessage[] = [];
  for (const m of msgs) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      out.push({ role: 'tool', content: m.content, toolCallId: m.toolCallId, toolName: m.toolName, toolIsError: m.toolResult ? !m.toolResult.ok : false });
      // Screenshots are shown to vision models as a follow-up image message.
      if (vision && m.toolName === 'browser_screenshot' && m.assetIds?.length) {
        const imgs = (await assets.many(m.assetIds)).filter((a) => a.kind === 'image');
        if (imgs.length) out.push({ role: 'user', content: '[Screenshot returned by browser_screenshot]', images: await Promise.all(imgs.map(async (a) => ({ mime: a.mime, base64: await assets.base64(a) }))) });
      }
      continue;
    }
    const pm: ProviderMessage = { role: m.role, content: m.content, toolCalls: m.toolCalls };
    if (m.role === 'assistant' && m.providerRaw && o.source === 'online' && m.providerRaw.providerKind === o.providerKind) pm.raw = m.providerRaw;
    if (m.role === 'user' && m.assetIds?.length && vision) {
      const imgs = (await assets.many(m.assetIds)).filter((a) => a.kind === 'image');
      pm.images = [];
      for (const a of imgs) pm.images.push({ mime: a.mime, base64: await assets.base64(a) });
    } else if (m.role === 'user' && m.assetIds?.length) {
      const list = (await assets.many(m.assetIds)).map((a) => `${a.name} (${a.kind}, asset id ${a.id})`).join(', ');
      pm.content = `${m.content}\n\n[Attached assets: ${list}]`;
    }
    out.push(pm);
  }
  return out;
}

/** Resolves the chat's model (Auto included). Returns null when the user must decide. */
export async function resolveChatModel(chat: Chat, prompt: string): Promise<ModelOption> {
  const s = settingsNow();
  const ref: ModelRef | null = chat.modelRef ?? s.studioModels.chat;
  if (!ref || isAutoRef(ref)) {
    const choice = await chooseAuto('chat', { prompt });
    if (choice.option) return choice.option;
    if (choice.needsPermission) {
      const o = choice.needsPermission;
      const r = await requestApproval({
        chatId: chat.id,
        kind: 'generic',
        title: `Auto wants to use ${o.providerName} · ${o.modelName}`,
        detail: `${choice.reason} Your message and the conversation would be sent to ${o.providerName}${o.paid ? ', which may charge your account' : ''}. You can approve this provider for Auto in Settings.`,
        rememberable: true,
      });
      if (r.decision === 'deny') throw new AppError('consentRequired', 'Auto did not find an on-device model and you declined the online model.');
      if (r.remember)
        useApp.getState().updateSettings((st) => ({ ...st, auto: { allowOnline: true, approvedProviderIds: [...new Set([...st.auto.approvedProviderIds, o.ref.providerId])] } }));
      return o;
    }
    throw new AppError('unsupportedModel', `${choice.reason} Install a model in Models or add a provider in Settings.`);
  }
  const o = await findOption('chat', ref);
  if (!o) throw new AppError('unsupportedModel', 'The selected model is no longer available. Choose another model.');
  if (o.status === 'unavailable') throw new AppError('unsupportedModel', o.statusText ?? 'This model cannot run on this device.');
  if (o.source === 'online' && !useApp.getState().online) throw new AppError('offline', `You are offline. ${o.providerName} needs internet.`);
  return o;
}

export interface SendInput {
  chatId: string;
  text: string;
  assetIds?: string[];
}

/**
 * Runs one user turn: persists the message, builds context with SmartContextEngine (compacting
 * when needed), streams the model reply, executes tool calls through the permission gate, and
 * loops until the model answers without tools.
 */
export async function sendMessage(input: SendInput): Promise<void> {
  const chat = await chatsRepo.get(input.chatId);
  if (!chat) throw new AppError('notFound', 'Chat not found.');
  if (streams.isActive(chat.id)) throw new AppError('invalidArgument', 'A reply is already being generated in this chat.');
  const ctl = new AbortController();
  streams.begin(chat.id, ctl);
  const userMsg = await messagesRepo.add({ chatId: chat.id, role: 'user', content: input.text, assetIds: input.assetIds?.length ? input.assetIds : undefined });
  for (const id of input.assetIds ?? []) await assets.attachToMessage(id, chat.id, userMsg.id);
  events.emit('chats:changed', undefined);
  try {
    await runLoop(chat, input.text, ctl);
  } finally {
    cancelPendingFor(chat.id);
    streams.end(chat.id);
    events.emit('chats:changed', undefined);
  }
}

/** Regenerates the last assistant answer (keeps the old one in history). */
export async function regenerate(chatId: string) {
  const chat = await chatsRepo.get(chatId);
  if (!chat) return;
  const msgs = await messagesRepo.list(chatId);
  const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
  if (!lastUser) return;
  const ctl = new AbortController();
  streams.begin(chatId, ctl);
  try {
    await runLoop(chat, lastUser.content, ctl);
  } finally {
    cancelPendingFor(chatId);
    streams.end(chatId);
    events.emit('chats:changed', undefined);
  }
}

async function runLoop(chatIn: Chat, prompt: string, ctl: AbortController) {
  const s = settingsNow();
  let chat = chatIn;
  let option: ModelOption;
  try {
    option = await resolveChatModel(chat, prompt);
  } catch (e) {
    const err = toAppError(e);
    await messagesRepo.add({ chatId: chat.id, role: 'assistant', content: '', status: 'error', error: `${err.message} ${err.recovery}` });
    return;
  }
  if (!chat.modelRef) {
    await chatsRepo.update(chat.id, { modelRef: option.ref });
    chat = (await chatsRepo.get(chat.id))!;
  }
  const effortSetting = resolveEffortSetting(s, 'chat', option.ref, chat.settings.effort);
  const effort = concreteEffort(effortSetting, prompt, 1);
  const offCfg = offlineEffort(effort);
  const counter = await counterFor(option);
  const contextLimit = contextLimitOf(option);
  const complete: CompleteFn =
    option.source === 'offline'
      ? (sys, user, max) => localComplete(option.ref.modelId, sys, user, max)
      : async (sys, user, max) => {
          const p = await providers.require(option.ref.providerId);
          const r = await chatAdapter(p.kind).streamChat(p, {
            model: option.ref.modelId, system: sys, messages: [{ role: 'user', content: user }], tools: [], effort: 'minimal',
            effortSupport: option.effort, maxOutputTokens: Math.max(max, 512), signal: ctl.signal, onDelta: () => undefined,
          });
          return r.text;
        };

  for (let round = 0; round < s.agent.maxToolRounds; round++) {
    if (ctl.signal.aborted) break;
    const toolCtx: ToolContext = { chatId: chat.id, online: option.source === 'online', modelCapabilities: option.capabilities, signal: ctl.signal };
    const disabledPlugins = new Set(chat.settings.disabledPlugins ?? []);
    const tools = option.capabilities.includes('toolCalling') ? toolRegistry.available(toolCtx, (t) => !t.ownerId || !disabledPlugins.has(t.ownerId)) : [];
    const activeSkills = await skills.active(chat.settings, prompt);
    const system =
      (chat.settings.systemPrompt || s.agent.systemPrompt) +
      `\n\nToday is ${new Date().toDateString()}. You are running ${option.source === 'offline' ? 'on-device (offline)' : `online via ${option.providerName}`}.` +
      skills.promptBlock(activeSkills);

    let messages = await messagesRepo.list(chat.id);
    let summaries = await contextRepo.summaries(chat.id);
    const memory = await contextRepo.memory(chat.id);
    const toolsTokens = toolRegistry.tokens(tools);
    const retrievalDepth = option.source === 'offline' ? offCfg.retrievalDepth : retrievalDepthOnline(effort);
    const ctxSettings = { ...s.context, verifySummaries: s.context.verifySummaries && (option.source === 'online' || offCfg.verificationPasses > 0) };
    const threshold = s.context.thresholdOverrides[modelKey(option.ref)];
    let asm = await assembleContext({ chatId: chat.id, systemPrompt: system, toolsTokens, messages, summaries, memory, contextLimit, counter, settings: ctxSettings, thresholdOverride: threshold, retrievalDepth });
    if (asm.needsCompaction) {
      streams.patch(chat.id, { status: 'Compacting conversation history…' });
      try {
        const rep = await compact({ chatId: chat.id, messages, summaries, contextLimit, counter, settings: ctxSettings, complete, onProgress: (t) => streams.patch(chat.id, { status: t }) });
        log.info('context', `Compacted ${rep.batchesCreated} batches: ${rep.tokensBefore} → ${rep.tokensAfter} tokens`);
        messages = await messagesRepo.list(chat.id);
        summaries = await contextRepo.summaries(chat.id);
        asm = await assembleContext({ chatId: chat.id, systemPrompt: system, toolsTokens, messages, summaries, memory, contextLimit, counter, settings: ctxSettings, thresholdOverride: threshold, retrievalDepth });
      } catch (e) {
        log.warn('context', `Compaction failed: ${toAppError(e).message}`);
      }
    }
    const used = asm.breakdown.total;
    if (used >= contextLimit) {
      await messagesRepo.add({ chatId: chat.id, role: 'assistant', content: '', status: 'error', error: `The conversation (${used} tokens) exceeds this model's ${contextLimit}-token context even after compaction. Start a new chat or choose a model with a larger context.` });
      return;
    }
    const maxOut = option.source === 'offline' ? Math.min(offCfg.maxTokens, Math.max(128, contextLimit - used - 16)) : Math.min(maxOutputFor(effort, option.maxOutput), Math.max(256, contextLimit - used));
    const pmsgs = await toProviderMessages(asm.messages, option);

    // Consent before sending attachments (images/files) to an online model.
    if (option.source === 'online' && s.privacy.confirmAttachmentsOnline && round === 0) {
      const last = asm.messages[asm.messages.length - 1];
      if (last?.role === 'user' && last.assetIds?.length) {
        const r = await requestApproval({ chatId: chat.id, kind: 'online-consent', title: `Send ${last.assetIds.length} attachment(s) to ${option.providerName}?`, detail: 'Attached files leave the device only with your permission.', rememberable: false });
        if (r.decision === 'deny') {
          for (const m of pmsgs) if (m.images) delete m.images;
        }
      }
    }

    streams.patch(chat.id, { status: option.source === 'offline' ? `${option.modelName} is thinking…` : `Waiting for ${option.providerName}…`, text: '', reasoning: '' });
    const onDelta = (d: StreamDelta) => {
      if (d.type === 'text') streams.append(chat.id, 'text', d.text);
      else if (d.type === 'reasoning') streams.append(chat.id, 'reasoning', d.text);
      else if (d.type === 'toolCallStart') streams.patch(chat.id, { toolActivity: `Preparing ${d.name}…` });
      else streams.patch(chat.id, { status: d.text });
    };

    let result: ChatResult;
    try {
      if (option.source === 'offline') {
        result = await localChat({ modelId: option.ref.modelId, system: asm.system, messages: pmsgs, tools: toolRegistry.specs(tools), effort: { ...offCfg, maxTokens: maxOut }, signal: ctl.signal, onDelta });
      } else {
        const p = await providers.require(option.ref.providerId);
        result = await chatAdapter(p.kind).streamChat(p, {
          model: option.ref.modelId, system: asm.system, messages: pmsgs, tools: toolRegistry.specs(tools), effort, effortSupport: option.effort,
          maxOutputTokens: maxOut, signal: ctl.signal, onDelta,
        });
      }
    } catch (e) {
      const err = toAppError(e);
      const partial = (await import('@/state/streams')).useStreams.getState().live[chat.id]?.text ?? '';
      await messagesRepo.add({
        chatId: chat.id, role: 'assistant', content: partial, modelRef: option.ref,
        status: err.code === 'cancelled' ? 'cancelled' : 'error', error: err.code === 'cancelled' ? undefined : `${err.message} ${err.recovery}`,
      });
      return;
    }

    const outTokens = result.usage.outputTokens;
    const assistant = await messagesRepo.add({
      chatId: chat.id,
      role: 'assistant',
      content: result.text,
      reasoning: result.reasoning || undefined,
      toolCalls: result.toolCalls.length ? result.toolCalls : undefined,
      modelRef: option.ref,
      providerRaw: result.raw,
      tokenCount: outTokens,
      tokenExact: outTokens != null && counter.exact,
      status: 'complete',
      error: result.stopReason === 'max_tokens' || result.stopReason === 'length' || result.stopReason === 'MAX_TOKENS' ? 'Stopped at the output limit for this effort level.' : undefined,
    });
    streams.patch(chat.id, { text: '', reasoning: '', messageId: assistant.id });
    log.info('agent', `${option.modelName}: ${result.usage.inputTokens ?? '?'} in / ${result.usage.outputTokens ?? '?'} out (${result.appliedEffort})`);

    if (!result.toolCalls.length) break;

    // Execute tool calls through the single permission pipeline.
    for (const call of result.toolCalls) {
      if (ctl.signal.aborted) break;
      const def = toolRegistry.get(call.name);
      let payload;
      if (!def) payload = { ok: false, content: `Unknown tool “${call.name}”.` };
      else {
        const invalid = validateArgs(def.parameters, call.arguments);
        if (invalid) payload = { ok: false, content: `Invalid arguments: ${invalid}` };
        else {
          const auth = await authorize(def, call.arguments, toolCtx, { files: s.privacy.confirmFileContentOnline, browser: s.privacy.confirmBrowserContentOnline });
          if (auth.decision === 'deny') {
            payload = { ok: false, content: 'The user declined this action.' };
            await audit(chat.id, call.name, call.arguments, auth.tier, 'denied', null, def.describe(call.arguments));
          } else {
            streams.patch(chat.id, { toolActivity: def.describe(call.arguments) });
            try {
              payload = await def.handler(call.arguments, { ...toolCtx, messageId: assistant.id, progress: (t) => streams.patch(chat.id, { toolActivity: t }) });
            } catch (e) {
              const err = toAppError(e);
              payload = { ok: false, content: `${err.message} ${err.recovery}` };
            }
            await audit(chat.id, call.name, call.arguments, auth.tier, 'allowed', payload.ok, def.describe(call.arguments));
          }
        }
      }
      await messagesRepo.add({
        chatId: chat.id, role: 'tool', content: payload.content.slice(0, 60_000), toolCallId: call.id, toolName: call.name, toolResult: payload,
        assetIds: payload.assetIds,
      });
      for (const id of payload.assetIds ?? []) await assets.attachToMessage(id, chat.id, assistant.id);
    }
    streams.patch(chat.id, { toolActivity: null });
  }

  if (s.agent.autoTitle) void autoTitle(chat.id, complete).catch(() => undefined);
}

/** Suggests a title from the first exchange; never overrides a user-chosen title. */
async function autoTitle(chatId: string, complete: CompleteFn) {
  const chat = await chatsRepo.get(chatId);
  if (!chat || !chat.titleIsAuto || chat.title !== 'New chat') return;
  const msgs = (await messagesRepo.list(chatId)).filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content));
  if (msgs.length < 2) return;
  const text = msgs.slice(0, 2).map((m) => `${m.role}: ${m.content.slice(0, 600)}`).join('\n');
  let title = '';
  try {
    title = (await complete('Reply with a short chat title (max 6 words). No quotes, no punctuation at the end.', text, 24)).split('\n')[0];
  } catch {
    title = msgs[0].content.slice(0, 48);
  }
  title = title.replace(/^["'“]|["'”.]$/g, '').trim().slice(0, 60) || msgs[0].content.slice(0, 48);
  await chatsRepo.update(chatId, { title, titleIsAuto: true });
}
