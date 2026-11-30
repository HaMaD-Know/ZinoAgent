/** Small BM25 index used for smart history retrieval over summaries and original messages. */
export interface Doc {
  id: string;
  text: string;
}

const STOP = new Set('the a an and or but if then of to in on at for with by is are was were be been it this that these those i you we they he she me my your our its as from not no yes do does did can could would should will just so what which who how when where why'.split(' '));

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s._-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[._-]+|[._-]+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export function bm25(docs: Doc[], query: string, k1 = 1.4, b = 0.75): { id: string; score: number }[] {
  const q = [...new Set(tokenize(query))];
  if (!q.length || !docs.length) return [];
  const toks = docs.map((d) => tokenize(d.text));
  const avg = toks.reduce((a, t) => a + t.length, 0) / docs.length || 1;
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = docs.length;
  return docs
    .map((d, i) => {
      const tf = new Map<string, number>();
      for (const w of toks[i]) tf.set(w, (tf.get(w) ?? 0) + 1);
      let score = 0;
      for (const term of q) {
        const f = tf.get(term);
        if (!f) continue;
        const idf = Math.log(1 + (N - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
        score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * toks[i].length) / avg));
      }
      return { id: d.id, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b2) => b2.score - a.score);
}

/** Decides whether a question needs full original batches (complex) or summaries suffice (simple). */
export function isComplexQuery(q: string): boolean {
  const s = q.toLowerCase();
  if (/\b(exact(ly)?|verbatim|quote|original|word for word|precise|what did (i|you|we) (say|write|decide)|earlier|before|previous(ly)?|we discussed|remind me|go back|recall)\b/.test(s)) return true;
  return s.length > 280;
}
