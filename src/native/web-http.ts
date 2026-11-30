import { WebPlugin } from '@capacitor/core';
import type { HttpRequest, HttpResponse, ZinoHTTPPlugin } from './definitions';
import { webSecretStore } from './web-keychain';
import { AppError } from '@/lib/errors';

function base64FromBytes(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function bytesFromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function buildFetchInit(o: HttpRequest, signal?: AbortSignal): { url: string; init: RequestInit } {
  let url = o.url;
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.auth) {
    const secret = webSecretStore.get(o.auth.keyId);
    if (!secret) throw new AppError('invalidApiKey', 'No API key stored for this provider in this session.');
    if (o.auth.basicUser != null) {
      headers['Authorization'] = 'Basic ' + btoa(`${o.auth.basicUser}:${secret}`);
    } else if (o.auth.queryParam) {
      const u = new URL(url);
      u.searchParams.set(o.auth.queryParam, secret);
      url = u.toString();
    } else {
      headers[o.auth.header ?? 'Authorization'] = (o.auth.prefix ?? '') + secret;
    }
  }
  let body: BodyInit | undefined = o.bodyBase64 != null ? (bytesFromBase64(o.bodyBase64) as BlobPart as BodyInit) : o.body;
  if (o.multipart) {
    const fd = new FormData();
    for (const p of o.multipart) {
      if (p.value != null) fd.append(p.name, p.value);
      else if (p.base64 != null)
        fd.append(p.name, new Blob([bytesFromBase64(p.base64) as BlobPart], { type: p.contentType ?? 'application/octet-stream' }), p.filename ?? 'file');
    }
    body = fd;
    delete headers['Content-Type'];
  }
  return { url, init: { method: o.method ?? 'GET', headers, body, signal } };
}

/** Web-preview HTTP: uses fetch (subject to CORS). The iPad build uses SecureHTTPPlugin.swift. */
export class WebHttp extends WebPlugin implements ZinoHTTPPlugin {
  private controllers = new Map<string, AbortController>();

  async request(o: HttpRequest): Promise<HttpResponse> {
    const ctl = new AbortController();
    const timer = o.timeoutMs ? setTimeout(() => ctl.abort(), o.timeoutMs) : null;
    try {
      const { url, init } = buildFetchInit(o, ctl.signal);
      const res = await fetch(url, init);
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
      let body: string;
      if (o.responseType === 'base64' || o.responseType === 'file') {
        body = base64FromBytes(new Uint8Array(await res.arrayBuffer()));
      } else body = await res.text();
      return { status: res.status, headers, body };
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError('network', `Network request failed: ${(e as Error).message}. In the web preview this may be blocked by CORS.`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async stream(o: HttpRequest & { streamId: string }) {
    const ctl = new AbortController();
    this.controllers.set(o.streamId, ctl);
    const { url, init } = buildFetchInit(o, ctl.signal);
    void (async () => {
      try {
        const res = await fetch(url, init);
        const hdrs: Record<string, string> = {};
        res.headers.forEach((v, k) => (hdrs[k.toLowerCase()] = v));
        this.notifyListeners('response', { streamId: o.streamId, status: res.status, headers: hdrs });
        if (!res.ok || !res.body) {
          const body = await res.text();
          this.notifyListeners('end', { streamId: o.streamId, status: res.status, body });
          return;
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          this.notifyListeners('chunk', { streamId: o.streamId, data: dec.decode(value, { stream: true }) });
        }
        this.notifyListeners('end', { streamId: o.streamId, status: res.status });
      } catch (e) {
        const aborted = (e as Error).name === 'AbortError';
        this.notifyListeners('end', {
          streamId: o.streamId,
          status: 0,
          error: aborted ? 'cancelled' : `Network error: ${(e as Error).message} (web preview may be blocked by CORS)`,
        });
      } finally {
        this.controllers.delete(o.streamId);
      }
    })();
  }

  async cancel(o: { streamId: string }) {
    this.controllers.get(o.streamId)?.abort();
  }
}
