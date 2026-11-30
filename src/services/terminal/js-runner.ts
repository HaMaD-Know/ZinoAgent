/**
 * Runs JavaScript in an isolated Web Worker: no DOM, no app bridge, no API keys, with a
 * timeout. Console output is captured and returned.
 */
export function runJs(code: string, timeoutMs = 10_000): Promise<{ output: string; error?: string }> {
  const workerSrc = `
    const out = [];
    const fmt = (a) => typeof a === 'string' ? a : (() => { try { return JSON.stringify(a, null, 2); } catch { return String(a); } })();
    const log = (...a) => out.push(a.map(fmt).join(' '));
    self.console = { log, info: log, warn: log, error: log, debug: log, table: log };
    self.onmessage = async (e) => {
      try {
        const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
        const r = await new AsyncFunction(e.data)();
        if (r !== undefined) out.push('=> ' + fmt(r));
        self.postMessage({ output: out.join('\\n') });
      } catch (err) {
        self.postMessage({ output: out.join('\\n'), error: String(err && err.stack || err) });
      }
    };`;
  if (typeof Worker === 'undefined') return Promise.resolve({ output: '', error: 'JavaScript runtime unavailable in this environment.' });
  const url = URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' }));
  const w = new Worker(url);
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      w.terminate();
      URL.revokeObjectURL(url);
      resolve({ output: '', error: `Timed out after ${timeoutMs / 1000}s` });
    }, timeoutMs);
    w.onmessage = (e) => {
      clearTimeout(t);
      w.terminate();
      URL.revokeObjectURL(url);
      resolve(e.data);
    };
    w.onerror = (e) => {
      clearTimeout(t);
      w.terminate();
      URL.revokeObjectURL(url);
      resolve({ output: '', error: e.message });
    };
    w.postMessage(code);
  });
}

const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v0.28.3/full/';
let pyWorker: Worker | null = null;
let pyReady: Promise<void> | null = null;
let seq = 0;
const pending = new Map<number, (r: { output: string; error?: string }) => void>();

/** Optional Python (Pyodide/WASM). Downloads ~10 MB on first use, then runs offline from cache. */
export function runPython(code: string, timeoutMs = 60_000): Promise<{ output: string; error?: string }> {
  if (typeof Worker === 'undefined') return Promise.resolve({ output: '', error: 'Python runtime unavailable in this environment.' });
  if (!pyWorker) {
    const src = `
      let py;
      self.onmessage = async (e) => {
        const { id, code } = e.data;
        try {
          if (!py) {
            const { loadPyodide } = await import('${PYODIDE}pyodide.mjs');
            py = await loadPyodide({ indexURL: '${PYODIDE}' });
          }
          if (id === 0) { self.postMessage({ id, output: 'ready' }); return; }
          let out = [];
          py.setStdout({ batched: (s) => out.push(s) });
          py.setStderr({ batched: (s) => out.push(s) });
          const r = await py.runPythonAsync(code);
          if (r !== undefined && r !== null) out.push(String(r));
          self.postMessage({ id, output: out.join('\\n') });
        } catch (err) { self.postMessage({ id, output: '', error: String(err) }); }
      };`;
    pyWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })), { type: 'module' });
    pyWorker.onmessage = (e) => {
      pending.get(e.data.id)?.(e.data);
      pending.delete(e.data.id);
    };
    pyReady = new Promise((res, rej) => {
      pending.set(0, (r) => (r.error ? rej(new Error(r.error)) : res()));
      pyWorker!.postMessage({ id: 0, code: '' });
    });
  }
  return (async () => {
    try {
      await pyReady;
    } catch (e) {
      pyWorker?.terminate();
      pyWorker = null;
      return { output: '', error: `Python runtime could not load (needs internet the first time): ${(e as Error).message}` };
    }
    const id = ++seq;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        pending.delete(id);
        pyWorker?.terminate();
        pyWorker = null;
        resolve({ output: '', error: `Timed out after ${timeoutMs / 1000}s (runtime restarted)` });
      }, timeoutMs);
      pending.set(id, (r) => {
        clearTimeout(t);
        resolve(r);
      });
      pyWorker!.postMessage({ id, code });
    });
  })();
}
