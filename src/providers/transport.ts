import { Http, type HttpRequest, type HttpResponse } from '@/native';
import { AppError, httpError } from '@/lib/errors';
import { uid } from '@/lib/id';

/**
 * Transport used by every provider adapter. In the app it goes through SecureHTTPPlugin
 * (Keychain injection, no CORS). Tests swap in a fake via setTransport().
 */
export interface Transport {
  request(req: HttpRequest): Promise<HttpResponse>;
  /** Streams raw text chunks. Resolves with final status (and body when non-2xx). */
  stream(req: HttpRequest, onChunk: (text: string) => void, signal?: AbortSignal): Promise<{ status: number; body?: string }>;
}

const nativeTransport: Transport = {
  request: (req) => Http.request(req),
  async stream(req, onChunk, signal) {
    const streamId = uid('st');
    return new Promise((resolve, reject) => {
      const handles: Promise<{ remove: () => Promise<void> }>[] = [];
      const cleanup = () => handles.forEach((h) => h.then((x) => x.remove()).catch(() => undefined));
      handles.push(
        Http.addListener('chunk', (d) => {
          if (d.streamId === streamId) onChunk(d.data);
        }),
      );
      handles.push(
        Http.addListener('end', (d) => {
          if (d.streamId !== streamId) return;
          cleanup();
          if (d.error === 'cancelled') reject(new AppError('cancelled', 'Cancelled'));
          else if (d.error) reject(new AppError('network', d.error));
          else resolve({ status: d.status, body: d.body });
        }),
      );
      if (signal) {
        if (signal.aborted) {
          cleanup();
          reject(new AppError('cancelled', 'Cancelled'));
          return;
        }
        signal.addEventListener('abort', () => void Http.cancel({ streamId }), { once: true });
      }
      Http.stream({ ...req, streamId }).catch((e) => {
        cleanup();
        reject(e);
      });
    });
  },
};

let current: Transport = nativeTransport;
export const setTransport = (t: Transport | null) => {
  current = t ?? nativeTransport;
};
export const transport = () => current;

export async function requestJson<T>(req: HttpRequest, provider: string): Promise<T> {
  const res = await current.request({
    ...req,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(req.headers ?? {}) },
  });
  if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.body, provider);
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new AppError('providerError', `${provider}: invalid JSON response`);
  }
}

/** Incremental Server-Sent Events parser. */
export class SSEParser {
  private buf = '';
  private event: string | null = null;
  private data: string[] = [];
  constructor(private onEvent: (event: string | null, data: string) => void) {}
  push(chunk: string) {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.search(/\r?\n/)) >= 0) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + (this.buf[idx] === '\r' ? 2 : 1));
      this.line(line);
    }
  }
  end() {
    if (this.buf) this.line(this.buf);
    this.buf = '';
    this.line('');
  }
  private line(line: string) {
    if (line === '') {
      if (this.data.length) this.onEvent(this.event, this.data.join('\n'));
      this.event = null;
      this.data = [];
      return;
    }
    if (line.startsWith(':')) return;
    const c = line.indexOf(':');
    const field = c < 0 ? line : line.slice(0, c);
    const value = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '');
    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
  }
}

export async function streamSSE(
  req: HttpRequest,
  provider: string,
  onEvent: (event: string | null, data: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  let cbError: unknown = null;
  const parser = new SSEParser((e, d) => {
    if (cbError) return;
    try {
      onEvent(e, d);
    } catch (err) {
      cbError = err;
    }
  });
  let errBody = '';
  const r = await current.stream(
    { ...req, headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(req.headers ?? {}) } },
    (t) => {
      parser.push(t);
      if (errBody.length < 20000) errBody += t;
    },
    signal,
  );
  if (r.status < 200 || r.status >= 300) throw httpError(r.status, r.body || errBody, provider);
  parser.end();
  if (cbError) throw cbError;
}
