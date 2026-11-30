import type { Category } from '@/types';

/**
 * Trusted download catalog. Files come from the publishers' Hugging Face repositories; the
 * expected SHA-256 and size are fetched from the Hugging Face API at download time and verified
 * after download. Model files are data only — nothing in a repository is executed.
 */
export interface CatalogEntry {
  id: string;
  category: Category;
  name: string;
  description: string;
  hf: { repo: string; file: string };
  approxBytes: number;
  license: string;
  attribution: string;
  /** Archive that must be extracted after download (Core ML packages). */
  unzip?: boolean;
  format: 'gguf' | 'coreml-sd';
  recommendedContext?: number;
}

export const CATALOG: CatalogEntry[] = [
  {
    id: 'qwen3-4b-q4km', category: 'chat', name: 'Qwen3 4B (Q4_K_M)', format: 'gguf',
    description: 'Strong general model with reasoning and tool use. Good default for 8 GB iPads.',
    hf: { repo: 'unsloth/Qwen3-4B-GGUF', file: 'Qwen3-4B-Q4_K_M.gguf' }, approxBytes: 2_497_281_312,
    license: 'Apache-2.0', attribution: 'Qwen team (Alibaba Cloud); GGUF by Unsloth', recommendedContext: 8192,
  },
  {
    id: 'llama-3.2-3b-q4km', category: 'chat', name: 'Llama 3.2 3B Instruct (Q4_K_M)', format: 'gguf',
    description: 'Fast, compact assistant model.',
    hf: { repo: 'bartowski/Llama-3.2-3B-Instruct-GGUF', file: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf' }, approxBytes: 2_019_377_696,
    license: 'Llama 3.2 Community License', attribution: 'Meta; GGUF by bartowski', recommendedContext: 8192,
  },
  {
    id: 'qwen2.5-3b-q4km', category: 'chat', name: 'Qwen2.5 3B Instruct (Q4_K_M)', format: 'gguf',
    description: 'Reliable instruction following and JSON output.',
    hf: { repo: 'Qwen/Qwen2.5-3B-Instruct-GGUF', file: 'qwen2.5-3b-instruct-q4_k_m.gguf' }, approxBytes: 2_104_932_768,
    license: 'Qwen Research License', attribution: 'Qwen team (Alibaba Cloud)', recommendedContext: 8192,
  },
  {
    id: 'gemma-3-4b-q4km', category: 'chat', name: 'Gemma 3 4B IT (Q4_K_M)', format: 'gguf',
    description: 'Google Gemma 3, good writing quality.',
    hf: { repo: 'bartowski/google_gemma-3-4b-it-GGUF', file: 'google_gemma-3-4b-it-Q4_K_M.gguf' }, approxBytes: 2_489_758_112,
    license: 'Gemma Terms of Use', attribution: 'Google DeepMind; GGUF by bartowski', recommendedContext: 8192,
  },
  {
    id: 'phi-4-mini-q4km', category: 'chat', name: 'Phi-4 mini Instruct (Q4_K_M)', format: 'gguf',
    description: 'Microsoft Phi-4 mini, strong at reasoning for its size.',
    hf: { repo: 'bartowski/microsoft_Phi-4-mini-instruct-GGUF', file: 'microsoft_Phi-4-mini-instruct-Q4_K_M.gguf' }, approxBytes: 2_491_874_688,
    license: 'MIT', attribution: 'Microsoft; GGUF by bartowski', recommendedContext: 8192,
  },
  {
    id: 'sd-2-1-base-palettized', category: 'image', name: 'Stable Diffusion 2.1 base (Core ML, palettized)', format: 'coreml-sd',
    description: 'Apple’s compiled Core ML build for the Neural Engine (split_einsum_v2). 512×512.',
    hf: { repo: 'apple/coreml-stable-diffusion-2-1-base-palettized', file: 'coreml-stable-diffusion-2-1-base-palettized_split_einsum_v2_compiled.zip' },
    approxBytes: 1_141_379_936, unzip: true,
    license: 'CreativeML Open RAIL++-M', attribution: 'Stability AI; Core ML conversion by Apple',
  },
];

export const hfResolveUrl = (e: CatalogEntry) => `https://huggingface.co/${e.hf.repo}/resolve/main/${encodeURIComponent(e.hf.file)}`;
export const hfTreeUrl = (e: CatalogEntry) => `https://huggingface.co/api/models/${e.hf.repo}/tree/main`;
