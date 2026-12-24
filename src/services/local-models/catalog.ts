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
  /** More files the model needs (text encoder, VAE). Files that are already installed are not downloaded again. */
  extra?: { name: string; hf: { repo: string; file: string }; approxBytes: number; license: string }[];
  /** Archive that must be extracted after download (Core ML packages). */
  unzip?: boolean;
  format: 'gguf' | 'coreml-sd' | 'gguf-gen';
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
  {
    id: 'sd15-q8', category: 'image', name: 'Stable Diffusion 1.5 (GGUF, Q8)', format: 'gguf-gen',
    description: 'Classic image model in one file. 512×512, text → image and image → image. Also makes the picture for text → 3D.',
    hf: { repo: 'second-state/stable-diffusion-v1-5-GGUF', file: 'stable-diffusion-v1-5-pruned-emaonly-Q8_0.gguf' }, approxBytes: 1_763_578_176,
    license: 'CreativeML Open RAIL-M', attribution: 'Runway / CompVis; GGUF by Second State',
  },
  {
    id: 'sdxs-512-q8', category: 'image', name: 'SDXS 512 (GGUF, Q8, one step)', format: 'gguf-gen',
    description: 'Very fast one-step image model. Lower quality; good for a first test and for quick 3D ideas.',
    hf: { repo: 'concedo/sdxs-512-tinySDdistilled-GGUF', file: 'sdxs-512-tinySDdistilled_Q8_0.gguf' }, approxBytes: 682_847_200,
    license: 'OpenRAIL++', attribution: 'IDKiro (SDXS); GGUF by concedo',
  },
  {
    id: 'triposr-q8', category: 'threeD', name: 'TripoSR (GGUF, Q8)', format: 'gguf-gen',
    description: 'Turns one picture into a coloured 3D model (GLB). Best with a single, clear object. Simple shapes and soft colours, no detailed textures.',
    hf: { repo: 'oxide-lab/TripoSR-GGUF', file: 'triposr-q8_0.gguf' }, approxBytes: 449_715_456,
    license: 'MIT', attribution: 'Stability AI and Tripo AI; GGUF by oxide-lab',
  },
  {
    id: 'trellis2-q4', category: 'threeD', name: 'TRELLIS.2 (GGUF, Q4)', format: 'gguf-gen',
    description: 'Turns one picture into a detailed 3D model with a real texture. Much finer shapes than TripoSR, but far slower, and colours can differ from the picture. Experimental on 8 GB. Downloads seven files.',
    hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/shape_flow_512.gguf' }, approxBytes: 730_520_576,
    license: 'MIT; image encoder: DINOv3 License (Meta)', attribution: 'Microsoft; image encoder by Meta; GGUF by ilintar',
    extra: [
      { name: 'TRELLIS.2 image encoder (DINOv3)', hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/dinov3.gguf' }, approxBytes: 172_662_976, license: 'DINOv3 License' },
      { name: 'TRELLIS.2 structure model', hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/ss_flow.gguf' }, approxBytes: 730_496_672, license: 'MIT' },
      { name: 'TRELLIS.2 structure decoder', hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/ss_dec.gguf' }, approxBytes: 147_379_392, license: 'MIT' },
      { name: 'TRELLIS.2 shape decoder', hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/shape_dec.gguf' }, approxBytes: 845_423_552, license: 'MIT' },
      { name: 'TRELLIS.2 texture model', hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/tex_flow_512.gguf' }, approxBytes: 730_548_224, license: 'MIT' },
      { name: 'TRELLIS.2 texture decoder', hf: { repo: 'ilintar/trellis2-gguf', file: 'q4/tex_dec.gguf' }, approxBytes: 845_414_272, license: 'MIT' },
    ],
  },
  {
    id: 'wan21-13b-q4', category: 'video', name: 'Wan 2.1 text → video 1.3B (GGUF, Q4)', format: 'gguf-gen',
    description: 'Short, small, slow clips. Experimental on 8 GB: start with 1 second. Few steps are faster but blurry. Downloads three files.',
    hf: { repo: 'samuelchristlie/Wan2.1-T2V-1.3B-GGUF', file: 'Wan2.1-T2V-1.3B-Q4_K_M.gguf' }, approxBytes: 982_716_640,
    license: 'Apache-2.0', attribution: 'Wan-AI (Alibaba); GGUF by samuelchristlie and city96, VAE by Comfy-Org',
    extra: [
      { name: 'UMT5-XXL text encoder (Q3)', hf: { repo: 'city96/umt5-xxl-encoder-gguf', file: 'umt5-xxl-encoder-Q3_K_S.gguf' }, approxBytes: 2_858_489_696, license: 'Apache-2.0' },
      { name: 'Wan 2.1 VAE', hf: { repo: 'Comfy-Org/Wan-2.1', file: 'split_files/vae/wan_2.1_vae.safetensors' }, approxBytes: 253_815_318, license: 'Apache-2.0' },
    ],
  },
];

type HfFile = Pick<CatalogEntry, 'hf'>;
export const catalogBytes = (e: CatalogEntry) => e.approxBytes + (e.extra ?? []).reduce((s, x) => s + x.approxBytes, 0);
export const hfResolveUrl = (e: HfFile) => `https://huggingface.co/${e.hf.repo}/resolve/main/${e.hf.file.split('/').map(encodeURIComponent).join('/')}`;
/** Lists the folder that holds the file. */
export const hfTreeUrl = (e: HfFile) => `https://huggingface.co/api/models/${e.hf.repo}/tree/main${e.hf.file.includes('/') ? `/${e.hf.file.split('/').slice(0, -1).join('/')}` : ''}`;
