export type ErrorCode =
  | 'invalidApiKey'
  | 'rateLimited'
  | 'network'
  | 'offline'
  | 'providerError'
  | 'unsupportedModel'
  | 'unsupportedFeature'
  | 'insufficientMemory'
  | 'insufficientStorage'
  | 'modelLoadFailed'
  | 'modelNotLoaded'
  | 'downloadCorrupt'
  | 'cancelled'
  | 'unsupportedFormat'
  | 'permissionDenied'
  | 'pathOutsideScope'
  | 'nameCollision'
  | 'notFound'
  | 'database'
  | 'nativeUnavailable'
  | 'invalidArgument'
  | 'consentRequired'
  | 'timeout'
  | 'unknown';

const RECOVERY: Record<ErrorCode, string> = {
  invalidApiKey: 'Check the key in Settings → Providers and run “Test connection”.',
  rateLimited: 'Wait a moment and retry, or switch to another key or provider.',
  network: 'Check your internet connection and retry.',
  offline: 'You are offline. Choose an offline model, or reconnect.',
  providerError: 'The provider returned an error. Retry, or try another model.',
  unsupportedModel: 'Pick a model marked Compatible in the model selector.',
  unsupportedFeature: 'This model does not support that option. Choose another model.',
  insufficientMemory: 'Unload other models in Models → Resources, lower the context length, or pick a smaller model.',
  insufficientStorage: 'Free storage in Models or Assets, then retry.',
  modelLoadFailed: 'The model could not be loaded. It may be corrupt or use an unsupported architecture.',
  modelNotLoaded: 'Load a model in Models first.',
  downloadCorrupt: 'The checksum did not match. Delete the download and retry.',
  cancelled: 'The operation was cancelled.',
  unsupportedFormat: 'This file format is not supported.',
  permissionDenied: 'Re-select the folder in Files so ZinoAgent can access it again.',
  pathOutsideScope: 'Only paths inside the authorised folder can be used.',
  nameCollision: 'An item with that name already exists. Choose a different name.',
  notFound: 'The item no longer exists. Refresh and try again.',
  database: 'A database error occurred. Restart the app; your data is kept on disk.',
  nativeUnavailable: 'This feature needs the iPad app build; it is not available in the web preview.',
  invalidArgument: 'Check the values you entered.',
  consentRequired: 'Your permission is needed before continuing.',
  timeout: 'The operation timed out. Retry.',
  unknown: 'Something went wrong. Retry.',
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly recovery: string;
  readonly status?: number;
  readonly detail?: string;
  constructor(code: ErrorCode, message: string, opts: { status?: number; detail?: string; recovery?: string } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = opts.status;
    this.detail = opts.detail;
    this.recovery = opts.recovery ?? RECOVERY[code];
  }
}

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string') {
    const code = (e as { code: string }).code as ErrorCode;
    const msg = (e as { message?: string }).message ?? String(code);
    if (code in RECOVERY) return new AppError(code, msg);
  }
  if (e instanceof DOMException && e.name === 'AbortError') return new AppError('cancelled', 'Cancelled');
  if (e instanceof Error) {
    if (e.name === 'AbortError') return new AppError('cancelled', 'Cancelled');
    return new AppError('unknown', e.message);
  }
  return new AppError('unknown', String(e));
}

/** Map an HTTP status from a provider into a typed error. */
export function httpError(status: number, body: string, provider: string): AppError {
  const snippet = extractErrorMessage(body);
  if (status === 401 || status === 403)
    return new AppError('invalidApiKey', `${provider}: authentication failed (${status}). ${snippet}`, { status });
  if (status === 429) return new AppError('rateLimited', `${provider}: rate limited. ${snippet}`, { status });
  if (status === 404) return new AppError('unsupportedModel', `${provider}: not found (404). ${snippet}`, { status });
  return new AppError('providerError', `${provider}: HTTP ${status}. ${snippet}`, { status });
}

export function extractErrorMessage(body: string): string {
  try {
    const j = JSON.parse(body);
    const m = j?.error?.message ?? j?.message ?? j?.error ?? j?.detail;
    if (typeof m === 'string') return m.slice(0, 400);
  } catch {
    /* not json */
  }
  return body.slice(0, 300);
}

/** Remove anything that looks like a secret before logging. */
export function redact(text: string): string {
  return text
    .replace(/(sk|pk|rk)-[A-Za-z0-9_\-]{12,}/g, '$1-•••')
    .replace(/AIza[0-9A-Za-z_\-]{20,}/g, 'AIza•••')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi, '$1•••')
    .replace(/(x-api-key|api[_-]?key|token)(["':=\s]+)[A-Za-z0-9._\-]{8,}/gi, '$1$2•••');
}
