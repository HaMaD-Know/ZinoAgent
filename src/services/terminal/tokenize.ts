/** Shell-like tokenizer: quotes, escapes, and heredoc-free. */
export function tokenizeCommand(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      cur += line[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) throw new Error('Unterminated quote');
  if (has || cur) out.push(cur);
  return out;
}

export function parseFlags(args: string[], withValue: string[] = []): { flags: Record<string, string | true>; rest: string[] } {
  const flags: Record<string, string | true> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--') && a.length > 2) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (withValue.includes(k)) flags[k] = args[++i] ?? '';
      else flags[k] = true;
    } else if (a.startsWith('-') && a.length > 1 && !/^-\d/.test(a)) {
      const k = a.slice(1);
      if (withValue.includes(k)) flags[k] = args[++i] ?? '';
      else for (const c of k) flags[c] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}
