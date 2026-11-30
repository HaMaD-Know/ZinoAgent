// isomorphic-git expects Node's Buffer; WKWebView does not provide it.
import { Buffer } from 'buffer';
const g = globalThis as unknown as { Buffer?: typeof Buffer };
if (!g.Buffer) g.Buffer = Buffer;
