import type { HttpAuth } from '@/native';
import type { ProviderConfig } from '../types';
import { AppError } from '@/lib/errors';

export function requireKey(p: ProviderConfig, optional = false): string | null {
  if (!p.activeKeyId) {
    if (optional) return null;
    throw new AppError('invalidApiKey', `${p.name}: no API key configured. Add one in Settings → Providers.`);
  }
  return p.activeKeyId;
}

export function bearer(p: ProviderConfig, optional = false): HttpAuth | undefined {
  const keyId = requireKey(p, optional);
  return keyId ? { keyId, header: 'Authorization', prefix: 'Bearer ' } : undefined;
}

export function baseUrl(p: ProviderConfig, fallback: string): string {
  const u = (p.baseUrl ?? '').trim() || fallback;
  if (!u) throw new AppError('invalidArgument', `${p.name}: base URL is required.`);
  return u.replace(/\/+$/, '');
}

export function safeJson(s: string): Record<string, unknown> {
  if (!s || !s.trim()) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v };
  } catch {
    throw new AppError('providerError', 'The model produced malformed tool arguments.');
  }
}

export function dataUrl(mime: string, b64: string) {
  return `data:${mime};base64,${b64}`;
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        rej(new AppError('cancelled', 'Cancelled'));
      },
      { once: true },
    );
  });
}
