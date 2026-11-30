import { Http, type HttpAuth } from '@/native';
import { uid } from './id';

/**
 * A `fetch` implementation backed by the native HTTP plugin: streams bodies, injects Keychain
 * credentials natively and is not subject to CORS. Used by the MCP client.
 */
export function nativeFetch(auth?: HttpAuth): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).forEach((v, k) => (headers[k] = v));
    const body = typeof init?.body === 'string' ? init.body : init?.body ? await new Response(init.body).text() : undefined;
    const method = (init?.method ?? 'GET').toUpperCase() as 'GET';
    const streamId = uid('nf');
    const handles: Promise<{ remove: () => Promise<void> }>[] = [];
    const cleanup = () => handles.forEach((h) => h.then((x) => x.remove()).catch(() => undefined));
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      cancel() {
        void Http.cancel({ streamId });
        cleanup();
      },
    });
    return new Promise<Response>((resolve, reject) => {
      let resolved = false;
      handles.push(
        Http.addListener('response', (d) => {
          if (d.streamId !== streamId || resolved) return;
          resolved = true;
          resolve(new Response(d.status === 204 || d.status === 202 ? null : stream, { status: d.status, headers: d.headers }));
        }),
      );
      handles.push(
        Http.addListener('chunk', (d) => {
          if (d.streamId === streamId) controller.enqueue(enc.encode(d.data));
        }),
      );
      handles.push(
        Http.addListener('end', (d) => {
          if (d.streamId !== streamId) return;
          cleanup();
          if (!resolved) {
            resolved = true;
            if (d.error) reject(new TypeError(d.error));
            else resolve(new Response(d.body ?? '', { status: d.status }));
            return;
          }
          try {
            if (d.body) controller.enqueue(enc.encode(d.body));
            if (d.error && d.error !== 'cancelled') controller.error(new TypeError(d.error));
            else controller.close();
          } catch {
            /* already closed */
          }
        }),
      );
      init?.signal?.addEventListener('abort', () => void Http.cancel({ streamId }), { once: true });
      Http.stream({ url, method, headers, body, auth, streamId }).catch((e) => {
        cleanup();
        reject(e);
      });
    });
  }) as typeof fetch;
}
