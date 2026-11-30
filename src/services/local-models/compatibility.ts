import type { Compatibility, CompatibilityStatus } from '@/types';
import type { GgufInfo } from '@/native';

/** Architectures known to run in llama.cpp b12020 with Metal (verified family list). */
export const LLAMA_SUPPORTED = new Set([
  'llama', 'llama4', 'mistral', 'mistral3', 'qwen2', 'qwen2moe', 'qwen3', 'qwen3moe', 'gemma', 'gemma2', 'gemma3', 'gemma3n',
  'phi2', 'phi3', 'phimoe', 'starcoder2', 'stablelm', 'deepseek', 'deepseek2', 'granite', 'granitemoe', 'olmo', 'olmo2',
  'smollm3', 'exaone', 'internlm2', 'command-r', 'cohere2', 'falcon', 'glm4', 'minicpm', 'minicpm3', 'baichuan', 'gpt-oss',
  'bitnet', 'mamba', 'rwkv6', 'rwkv7', 'jamba', 'nemotron', 'ernie4_5', 'hunyuan-dense', 'lfm2', 'seed_oss', 'apertus',
]);
/** Non-chat GGUF payloads that must never be offered as chat models. */
const NOT_CHAT = new Set(['clip', 'bert', 'nomic-bert', 'jina-bert-v2', 't5encoder', 'wavtokenizer-dec', 'mllama-vision']);

/** File-type ids from llama.cpp (LLAMA_FTYPE_*) → quant label. */
const FTYPE: Record<number, string> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1', 10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M',
  13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M', 16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS',
  21: 'Q2_K_S', 22: 'IQ3_XS', 23: 'IQ3_XXS', 24: 'IQ1_S', 25: 'IQ4_NL', 26: 'IQ3_S', 27: 'IQ3_M', 28: 'IQ2_S',
  29: 'IQ2_M', 30: 'IQ4_XS', 31: 'IQ1_M', 32: 'BF16', 36: 'TQ1_0', 37: 'TQ2_0', 38: 'MXFP4_MOE',
};
export const quantLabel = (g: GgufInfo) => g.quantization ?? (g.fileType != null ? FTYPE[g.fileType] ?? `ftype ${g.fileType}` : 'unknown');

/** KV cache bytes for a context length (f16 K and V). */
export function kvCacheBytes(g: GgufInfo, ctx: number): number {
  const layers = g.layerCount ?? 32;
  const emb = g.embeddingLength ?? 3072;
  const heads = g.headCount ?? 32;
  const kvHeads = g.headCountKv ?? heads;
  const headDim = emb / heads;
  return 2 * layers * ctx * kvHeads * headDim * 2;
}

export function estimateLlamaRam(g: GgufInfo, ctx: number): number {
  return g.sizeBytes + kvCacheBytes(g, ctx) + 350 * 1024 ** 2; // weights + KV + compute buffers/overhead
}

/**
 * Memory an iPad app can realistically use. iPadOS decides the real limit; we use the
 * live `os_proc_available_memory` when known, else a conservative share of physical RAM.
 */
export function usableAppMemory(physical: number, available?: number): number {
  if (available && available > 0) return available;
  return physical > 0 ? physical * 0.55 : 4 * 1024 ** 3;
}

export function ggufCompatibility(g: GgufInfo, ctx: number, physical: number, available?: number): Compatibility {
  const reasons: string[] = [];
  let status: CompatibilityStatus = 'compatible';
  const arch = (g.architecture || '').toLowerCase();
  const worst = (s: CompatibilityStatus) => {
    const order: CompatibilityStatus[] = ['compatible', 'limited', 'experimental', 'unsupported'];
    if (order.indexOf(s) > order.indexOf(status)) status = s;
  };
  if (!arch) {
    worst('unsupported');
    reasons.push('The GGUF header has no general.architecture — not a usable model file.');
  } else if (NOT_CHAT.has(arch)) {
    worst('unsupported');
    reasons.push(`“${arch}” is an encoder/projector, not a chat model.`);
  } else if (!LLAMA_SUPPORTED.has(arch)) {
    worst('experimental');
    reasons.push(`Architecture “${arch}” is not on the verified list for this llama.cpp build; loading may fail.`);
  }
  if (g.version < 2) {
    worst('unsupported');
    reasons.push(`GGUF v${g.version} is too old.`);
  }
  if (!g.hasChatTemplate) {
    worst('limited');
    reasons.push('No embedded chat template; a generic template will be used.');
  }
  const q = quantLabel(g);
  if (/^(F32|F16|BF16)$/.test(q)) {
    worst('limited');
    reasons.push(`${q} weights are large and slow on iPad; a Q4/Q5 quant is recommended.`);
  }
  const ram = estimateLlamaRam(g, ctx);
  const usable = usableAppMemory(physical, available);
  if (ram > usable * 1.05) {
    worst('unsupported');
    reasons.push(`Needs ≈${(ram / 1024 ** 3).toFixed(1)} GB at ${ctx} context; about ${(usable / 1024 ** 3).toFixed(1)} GB is usable. Lower the context or use a smaller quant.`);
  } else if (ram > usable * 0.8) {
    worst('limited');
    reasons.push(`Uses ≈${(ram / 1024 ** 3).toFixed(1)} GB — close to the app’s memory limit; other models will be unloaded.`);
  }
  if (g.contextLength && ctx > g.contextLength) {
    worst('limited');
    reasons.push(`Requested context ${ctx} exceeds the trained context ${g.contextLength}; it will be capped.`);
  }
  return { status, reasons, estimatedRamBytes: ram };
}

export function sizeCompatibility(sizeBytes: number, estimatedRam: number, physical: number, available?: number): Compatibility {
  const usable = usableAppMemory(physical, available);
  if (estimatedRam > usable * 1.05)
    return { status: 'unsupported', reasons: [`Needs ≈${(estimatedRam / 1024 ** 3).toFixed(1)} GB RAM; ≈${(usable / 1024 ** 3).toFixed(1)} GB usable.`], estimatedRamBytes: estimatedRam };
  if (estimatedRam > usable * 0.8)
    return { status: 'limited', reasons: ['Close to the memory limit; other models will be unloaded first.'], estimatedRamBytes: estimatedRam };
  void sizeBytes;
  return { status: 'compatible', reasons: [], estimatedRamBytes: estimatedRam };
}
