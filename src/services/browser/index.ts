import { create } from 'zustand';
import { Browser, isNative, type Rect } from '@/native';
import { events } from '@/lib/events';
import { AppError } from '@/lib/errors';
import type { ToolDef } from '../tools/types';
import { fail, obj, ok, str } from '../tools/types';
import { assets } from '../asset-manager';

export interface BrowserTab {
  viewId: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  progress: number;
}

export const useBrowser = create<{ tabs: Record<string, BrowserTab> }>(() => ({ tabs: {} }));
const viewIdFor = (chatId: string) => `chat-${chatId}`;
const created = new Set<string>();
let listening = false;

function listen() {
  if (listening || !isNative()) return;
  listening = true;
  void Browser.addListener('state', (d) => {
    const chatId = d.viewId.replace(/^chat-/, '');
    useBrowser.setState((s) => ({ tabs: { ...s.tabs, [chatId]: { ...s.tabs[chatId], ...d } } }));
  });
}

export function normalizeUrl(input: string): string {
  const t = input.trim();
  if (/^(https?|file|capacitor):\/\//i.test(t) || t.startsWith('blob:')) return t;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

const blankTab = (chatId: string): BrowserTab => ({ viewId: viewIdFor(chatId), url: '', title: '', loading: false, canGoBack: false, canGoForward: false, progress: 0 });

function setTab(chatId: string, p: Partial<BrowserTab>) {
  useBrowser.setState((s) => ({
    tabs: { ...s.tabs, [chatId]: { ...blankTab(chatId), ...(s.tabs[chatId] ?? {}), ...p } },
  }));
}

/** Per-chat in-app browser. On iPad it is a native WKWebView laid over the dock panel. */
export const browser = {
  tab: (chatId: string) => useBrowser.getState().tabs[chatId],
  async attach(chatId: string, rect: Rect) {
    listen();
    const viewId = viewIdFor(chatId);
    const url = this.tab(chatId)?.url || 'about:blank';
    if (!isNative()) {
      setTab(chatId, { url });
      return;
    }
    if (!created.has(viewId)) {
      await Browser.open({ viewId, url, rect });
      created.add(viewId);
    } else {
      await Browser.setRect({ viewId, rect });
      await Browser.setVisible({ viewId, visible: true });
    }
  },
  async setRect(chatId: string, rect: Rect) {
    if (isNative() && created.has(viewIdFor(chatId))) await Browser.setRect({ viewId: viewIdFor(chatId), rect });
  },
  async hide(chatId: string) {
    if (isNative() && created.has(viewIdFor(chatId))) await Browser.setVisible({ viewId: viewIdFor(chatId), visible: false });
  },
  /** Make sure a (possibly hidden) view exists so tools work even when the tab is closed. */
  async ensure(chatId: string) {
    listen();
    const viewId = viewIdFor(chatId);
    if (isNative() && !created.has(viewId)) {
      await Browser.open({ viewId, url: 'about:blank', rect: { x: 0, y: 0, width: 1024, height: 768 } });
      await Browser.setVisible({ viewId, visible: false });
      created.add(viewId);
    }
  },
  async navigate(chatId: string, input: string) {
    const url = normalizeUrl(input);
    setTab(chatId, { url, loading: true });
    if (!isNative()) return;
    await this.ensure(chatId);
    const m = url.match(/#zino-folder=([^&]+)/);
    await Browser.navigate({ viewId: viewIdFor(chatId), url: url.replace(/#zino-folder=.*$/, ''), allowReadAccessTo: m ? decodeURIComponent(m[1]) : undefined });
  },
  async waitForLoad(chatId: string, timeoutMs = 20_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 300));
      if (!this.tab(chatId)?.loading) return;
    }
  },
  back: (chatId: string) => isNative() && Browser.back({ viewId: viewIdFor(chatId) }),
  forward: (chatId: string) => isNative() && Browser.forward({ viewId: viewIdFor(chatId) }),
  reload: (chatId: string) => isNative() && Browser.reload({ viewId: viewIdFor(chatId) }),
  async close(chatId: string) {
    const v = viewIdFor(chatId);
    if (isNative() && created.has(v)) await Browser.close({ viewId: v });
    created.delete(v);
  },
  async readText(chatId: string, maxChars = 20_000) {
    if (!isNative()) throw new AppError('nativeUnavailable', 'Reading pages requires the iPad build (the web preview cannot read other sites).');
    await this.ensure(chatId);
    return Browser.readText({ viewId: viewIdFor(chatId), maxChars });
  },
  async links(chatId: string) {
    if (!isNative()) throw new AppError('nativeUnavailable', 'Requires the iPad build.');
    return (await Browser.links({ viewId: viewIdFor(chatId) })).links;
  },
  async screenshot(chatId: string) {
    if (!isNative()) throw new AppError('nativeUnavailable', 'Screenshots require the iPad build.');
    await this.ensure(chatId);
    return Browser.screenshot({ viewId: viewIdFor(chatId) });
  },
};

events.on('browser:navigate', ({ chatId, url }) => void browser.navigate(chatId, url).catch(() => undefined));

const openFirst = async (chatId: string, url?: unknown) => {
  if (url) {
    await browser.navigate(chatId, String(url));
    events.emit('dock:open', { chatId, tab: 'browser' });
    await browser.waitForLoad(chatId);
  }
};

export const browserTools: ToolDef[] = [
  {
    name: 'browser_open', title: 'Open web page', source: 'browser', tier: 'read', renderer: 'browser',
    description: 'Open a URL (or search terms) in this chat’s Browser tab and wait for it to load.',
    parameters: obj({ url: str('URL or search terms') }, ['url']),
    describe: (a) => `Open ${a.url}`,
    handler: async (a, c) => {
      await openFirst(c.chatId, a.url);
      const t = browser.tab(c.chatId);
      return ok(`Opened ${t?.url ?? a.url}${t?.title ? ` — “${t.title}”` : ''}. Use browser_read to read it.`);
    },
  },
  {
    name: 'browser_read', title: 'Read web page', source: 'browser', tier: 'read', privateResult: true, renderer: 'text',
    description: 'Read the visible text of the page in the Browser tab (optionally open a URL first).',
    parameters: obj({ url: str('Optional URL to open first') }),
    describe: (a) => `Read page ${a.url ?? 'in Browser tab'}`,
    handler: async (a, c) => {
      await openFirst(c.chatId, a.url);
      const r = await browser.readText(c.chatId, 30_000);
      return ok(`# ${r.title}\n${r.url}\n\n${r.text}`);
    },
  },
  {
    name: 'browser_links', title: 'List page links', source: 'browser', tier: 'read', renderer: 'json',
    description: 'List links on the current page.',
    parameters: obj({}), describe: () => 'List links on the page',
    handler: async (_a, c) => {
      const l = await browser.links(c.chatId);
      return ok(l.slice(0, 200).map((x) => `${x.text.slice(0, 80)} → ${x.href}`).join('\n') || 'No links.');
    },
  },
  {
    name: 'browser_screenshot', title: 'Screenshot page', source: 'browser', tier: 'read', privateResult: true, renderer: 'image', requires: ['vision'],
    description: 'Take a screenshot of the Browser tab so you can see the page layout.',
    parameters: obj({ url: str('Optional URL to open first') }),
    describe: () => 'Screenshot the Browser tab',
    handler: async (a, c) => {
      await openFirst(c.chatId, a.url);
      const s = await browser.screenshot(c.chatId);
      const t = browser.tab(c.chatId);
      const asset = await assets.fromBase64(s.base64, { name: `Screenshot ${t?.title ?? ''}.png`.trim(), mime: 'image/png', chatId: c.chatId, messageId: c.messageId, metadata: { url: t?.url, source: 'browser' } });
      return ok(`Screenshot of ${t?.url} (${s.width}×${s.height}) attached.`, { asset }, [asset.id]);
    },
  },
];

export { fail };
