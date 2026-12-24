import type { GenFileInfo } from '@/native';
import type { Category } from '@/types';

/**
 * Works out what a .gguf / .safetensors file is for by looking at its tensor names and shapes.
 * Labels inside model files are often missing or wrong, so names and shapes decide.
 */
export type FileRole = 'checkpoint' | 'diffusion' | 'highNoise' | 'clipL' | 'clipG' | 't5' | 'llm' | 'clipVision' | 'vae' | 'tinyVae' | 'mesh'
  | 'imageEncoder' | 'structure' | 'structureDecoder' | 'shapeDecoder' | 'texture' | 'textureDecoder';

export const ROLE_LABEL: Record<FileRole, string> = {
  checkpoint: 'Main model', diffusion: 'Main model', highNoise: 'High-noise model', clipL: 'Text encoder (CLIP-L)', clipG: 'Text encoder (CLIP-G)',
  t5: 'Text encoder (T5)', llm: 'Text encoder (language model)', clipVision: 'Image encoder (CLIP vision)', vae: 'VAE (picture decoder)',
  tinyVae: 'Tiny VAE (fast decoder)', mesh: '3D model',
  imageEncoder: 'Image encoder', structure: 'Structure model', structureDecoder: 'Structure decoder', shapeDecoder: 'Shape decoder', texture: 'Texture model', textureDecoder: 'Texture decoder',
};
export const MAIN_ROLES: FileRole[] = ['checkpoint', 'diffusion', 'mesh'];

export interface PartNeed {
  role: FileRole;
  /** Which variants fit, e.g. a Wan 2.1 model needs the Wan 2.1 VAE. */
  kind: string;
  optional?: boolean;
  hint: string;
}

export interface Family {
  label: string;
  category: Exclude<Category, 'chat'>;
  parts: PartNeed[];
  /** Working memory on top of the largest file, a rough guess until the model has really run. */
  workBytes: number;
  sizes: { w: number; h: number }[];
  steps?: { min: number; max: number; default: number };
  guidance?: { min: number; max: number; default: number };
  imageInput?: 'optional' | 'required';
  textInput?: boolean;
  negativePrompt?: boolean;
  fps?: number;
  /** Seconds offered in the video studio. */
  durations?: number[];
  flowShift?: number;
}

const GB = 1024 ** 3;
const clipL: PartNeed = { role: 'clipL', kind: 'clip-l', hint: 'clip_l' };
const clipG: PartNeed = { role: 'clipG', kind: 'clip-g', hint: 'clip_g' };
const t5: PartNeed = { role: 't5', kind: 't5xxl', hint: 't5xxl' };
const vae = (kind: string, hint: string): PartNeed => ({ role: 'vae', kind, hint });
const px = (...s: [number, number][]) => s.map(([w, h]) => ({ w, h }));
const SQUARE_512 = px([512, 512], [384, 384], [512, 768], [768, 512]);
const MEGA = px([1024, 1024], [768, 768], [512, 512], [832, 1216], [1216, 832]);
const WAN_SIZES = px([480, 272], [272, 480], [384, 384], [640, 368], [832, 480], [480, 832]);
const wan = (label: string, extra: Partial<Family>): Family => ({
  label, category: 'video', workBytes: 0.9 * GB, sizes: WAN_SIZES, steps: { min: 4, max: 50, default: 20 }, guidance: { min: 1, max: 12, default: 6 },
  textInput: true, negativePrompt: true, fps: 16, durations: [1, 2, 3, 5], flowShift: 3, parts: [{ role: 't5', kind: 'umt5', hint: 'umt5-xxl' }, vae('wan21', 'wan_2.1_vae')], ...extra,
});

export const FAMILIES = {
  sdxs: { label: 'SDXS (one step)', category: 'image', workBytes: 0.5 * GB, sizes: SQUARE_512, steps: { min: 1, max: 4, default: 1 }, guidance: { min: 1, max: 4, default: 1 }, textInput: true, parts: [clipL, vae('sd', 'SD VAE')] },
  sd1: { label: 'Stable Diffusion 1.x', category: 'image', workBytes: 0.8 * GB, sizes: SQUARE_512, steps: { min: 1, max: 60, default: 20 }, guidance: { min: 1, max: 15, default: 7 }, textInput: true, negativePrompt: true, imageInput: 'optional', parts: [clipL, vae('sd', 'SD VAE')] },
  sd2: { label: 'Stable Diffusion 2.x', category: 'image', workBytes: 0.9 * GB, sizes: SQUARE_512, steps: { min: 1, max: 60, default: 20 }, guidance: { min: 1, max: 15, default: 7 }, textInput: true, negativePrompt: true, imageInput: 'optional', parts: [{ role: 'clipL', kind: 'openclip-h', hint: 'OpenCLIP-H text encoder' }, vae('sd', 'SD VAE')] },
  sdxl: { label: 'Stable Diffusion XL', category: 'image', workBytes: 1.6 * GB, sizes: MEGA, steps: { min: 1, max: 60, default: 20 }, guidance: { min: 1, max: 15, default: 6 }, textInput: true, negativePrompt: true, imageInput: 'optional', parts: [clipL, clipG, vae('sd', 'SDXL VAE')] },
  sd3: { label: 'Stable Diffusion 3.x', category: 'image', workBytes: 1.5 * GB, sizes: MEGA, steps: { min: 4, max: 60, default: 28 }, guidance: { min: 1, max: 12, default: 4.5 }, textInput: true, negativePrompt: true, imageInput: 'optional', parts: [clipL, clipG, { ...t5, optional: true }, vae('flux', 'SD3 VAE')] },
  flux: { label: 'FLUX.1', category: 'image', workBytes: 1.5 * GB, sizes: MEGA, steps: { min: 1, max: 50, default: 20 }, guidance: { min: 1, max: 5, default: 1 }, textInput: true, imageInput: 'optional', parts: [clipL, t5, vae('flux', 'FLUX ae')] },
  flux2klein: { label: 'FLUX.2 Klein', category: 'image', workBytes: 1.5 * GB, sizes: MEGA, steps: { min: 1, max: 50, default: 4 }, guidance: { min: 1, max: 8, default: 1 }, textInput: true, parts: [{ role: 'llm', kind: 'llm-2560', hint: 'Qwen3 4B' }, vae('flux2', 'FLUX.2 VAE')] },
  zimage: { label: 'Z-Image', category: 'image', workBytes: 1.5 * GB, sizes: MEGA, steps: { min: 1, max: 50, default: 8 }, guidance: { min: 1, max: 8, default: 1 }, textInput: true, parts: [{ role: 'llm', kind: 'llm-2560', hint: 'Qwen3 4B' }, vae('flux', 'FLUX ae')] },
  wanT2V: wan('Wan text → video', {}),
  wanT2VSmall: wan('Wan 2.1 text → video 1.3B', { workBytes: 0.6 * GB }),
  wanI2V: wan('Wan 2.1 image → video', { imageInput: 'required', parts: [{ role: 't5', kind: 'umt5', hint: 'umt5-xxl' }, vae('wan21', 'wan_2.1_vae'), { role: 'clipVision', kind: 'clip-h', hint: 'clip_vision_h' }] }),
  wan22I2V: wan('Wan 2.2 image → video', { imageInput: 'required', parts: [{ role: 't5', kind: 'umt5', hint: 'umt5-xxl' }, vae('wan21', 'wan_2.1_vae'), { role: 'highNoise', kind: 'wan22I2V', hint: 'the matching high-noise file' }] }),
  wan22TI2V: wan('Wan 2.2 text/image → video 5B', { imageInput: 'optional', fps: 24, flowShift: 5, workBytes: 1.2 * GB, parts: [{ role: 't5', kind: 'umt5', hint: 'umt5-xxl' }, vae('wan22', 'wan2.2_vae')] }),
  triposr: { label: 'TripoSR', category: 'threeD', workBytes: 0.9 * GB, sizes: [], imageInput: 'required', parts: [] },
  trellis2: {
    label: 'TRELLIS.2', category: 'threeD', workBytes: 1.4 * GB, sizes: [], imageInput: 'required', steps: { min: 4, max: 25, default: 12 },
    parts: [
      { role: 'imageEncoder', kind: 'dinov3', hint: 'dinov3' }, { role: 'structure', kind: 'trellis2', hint: 'ss_flow' }, { role: 'structureDecoder', kind: 'trellis2', hint: 'ss_dec' },
      { role: 'shapeDecoder', kind: 'trellis2', hint: 'shape_dec' }, { role: 'texture', kind: 'trellis2', hint: 'tex_flow_512' }, { role: 'textureDecoder', kind: 'trellis2', hint: 'tex_dec' },
    ],
  },
} satisfies Record<string, Family>;
export type FamilyId = keyof typeof FAMILIES;
export const family = (id: string): Family => FAMILIES[id as FamilyId] as Family;

export interface FilePart {
  role: FileRole | null;
  /** Family id for main models, variant name for parts. */
  kind: string;
  label: string;
  /** Parts already inside this file. */
  contains: FileRole[];
  /** Why the file cannot be used, when role is null. */
  reason?: string;
}

const DIFFUSION_PREFIXES = ['model.diffusion_model.', 'diffusion_model.', 'transformer.', 'unet.', ''];
/** Model types that exist as GGUF but have no engine in this app: tensor name → readable name. */
const KNOWN_UNSUPPORTED: [RegExp, string][] = [
  [/^(sparse_structure|slat_flow|shape_slat|tex_slat|ss_flow)|\.slat_/, 'TRELLIS (3D)'],
  [/(^|\.)vace_blocks\./, 'Wan VACE (video editing)'],
  [/(^|\.)casual_audio_encoder\./, 'Wan sound-to-video'],
  [/(^|\.)audio_adaln_single|av_ca_/, 'LTX audio-video'],
  [/(^|\.)scale_shift_table$/, 'LTX video or PixArt'],
  [/(^|\.)geo_decoder\.|(^|\.)conditioner\.main_image_encoder\./, 'Hunyuan3D'],
];

export function classify(f: GenFileInfo): FilePart {
  const t = f.tensors;
  const names = Object.keys(t);
  const has = (n: string) => n in t;
  const any = (s: string) => names.some((n) => n.startsWith(s));
  const arch = f.architecture.toLowerCase();
  const no = (reason: string): FilePart => ({ role: null, kind: arch || 'unknown', label: arch || 'Unknown', contains: [], reason });
  const part = (role: FileRole, kind: string, label: string): FilePart => ({ role, kind, label, contains: [] });
  if (!names.length) return no('The file has no model weights.');

  if (arch === 'triposr') return part('mesh', 'triposr', 'TripoSR');
  if (has('image_tokenizer.model.embeddings.cls_token') && has('tokenizer.embeddings')) return no('This is a TripoSR model, but not in the GGUF layout the app reads. Use a TripoSR .gguf file.');
  if (arch === 'dinov3-vitl16') return part('imageEncoder', 'dinov3', 'DINOv3 image encoder');
  if (arch.startsWith('trellis2-')) return trellisPart(f, part, no);
  for (const [re, label] of KNOWN_UNSUPPORTED) if (names.some((n) => re.test(n))) return no(`This is a ${label} model. The app has no engine for that type yet.`);

  const main = diffusionFamily(t);
  if (main) {
    const contains: FileRole[] = [];
    if (any('first_stage_model.') || any('vae.')) contains.push('vae');
    if (any('cond_stage_model.') || any('text_encoders.clip_l.') || any('conditioner.embedders.0.')) contains.push('clipL');
    if (any('conditioner.embedders.1.') || any('text_encoders.clip_g.')) contains.push('clipG');
    if (any('text_encoders.t5xxl.')) contains.push('t5');
    return { role: main.prefix ? 'checkpoint' : 'diffusion', kind: main.id, label: FAMILIES[main.id].label, contains };
  }

  // Text encoders
  const emb = t['token_embd.weight'] ?? t['shared.weight'] ?? t['encoder.embed_tokens.weight'];
  if (arch === 't5encoder' || arch === 't5' || has('encoder.block.0.layer.0.SelfAttention.q.weight')) {
    if (!emb) return no('This T5 file has no word table.');
    if (Math.min(...emb) !== 4096) return no('This T5 text encoder has the wrong size. Models here need T5-XXL or UMT5-XXL.');
    return Math.max(...emb) > 100_000 ? part('t5', 'umt5', 'UMT5-XXL text encoder') : part('t5', 't5xxl', 'T5-XXL text encoder');
  }
  const clip = names.find((n) => n.endsWith('text_model.embeddings.token_embedding.weight') || n === 'token_embedding.weight');
  if (clip) {
    const dim = Math.min(...t[clip]);
    if (dim === 768) return part('clipL', 'clip-l', 'CLIP-L text encoder');
    if (dim === 1280) return part('clipG', 'clip-g', 'CLIP-G text encoder');
    if (dim === 1024) return part('clipL', 'openclip-h', 'OpenCLIP-H text encoder');
  }
  if (names.some((n) => n.includes('vision_model.embeddings.patch_embedding') || n === 'visual.proj')) return part('clipVision', 'clip-h', 'CLIP vision image encoder');

  // Picture decoders
  const strip = (n: string) => n.replace(/^(first_stage_model|vae)\./, '');
  const byShort = new Map(names.map((n) => [strip(n), t[n]]));
  const wanDecoder = byShort.get('decoder.conv1.weight');
  if (wanDecoder && byShort.has('conv2.weight') && byShort.has('encoder.conv1.weight')) {
    const z = Math.min(...(byShort.get('conv2.weight') ?? [0]).slice(0, 2));
    if (z === 16) return part('vae', 'wan21', 'Wan 2.1 VAE');
    if (z === 48) return part('vae', 'wan22', 'Wan 2.2 VAE');
  }
  const convIn = byShort.get('decoder.conv_in.weight');
  if (convIn) {
    const z = convIn[1];
    if (z === 4) return part('vae', 'sd', 'Stable Diffusion VAE');
    if (z === 16) return part('vae', 'flux', 'FLUX / SD3 VAE');
    if (z === 32) return part('vae', 'flux2', 'FLUX.2 VAE');
  }

  // Language models used as text encoders
  if (f.container === 'gguf' && has('token_embd.weight') && any('blk.0.')) {
    const dim = Math.min(...t['token_embd.weight']);
    return part('llm', `llm-${dim}`, `${f.name ?? arch} language model`);
  }
  return no(arch ? `The app has no engine for “${arch}” models.` : 'The app does not recognise this model type.');
}

/** The shape and texture networks look alike; their stored settings tell them apart. */
function trellisPart(f: GenFileInfo, part: (r: FileRole, k: string, l: string) => FilePart, no: (reason: string) => FilePart): FilePart {
  switch (f.architecture.toLowerCase()) {
    case 'trellis2-ss-flow': return part('structure', 'trellis2', 'TRELLIS.2 structure model');
    case 'trellis2-ss-dec': return part('structureDecoder', 'trellis2', 'TRELLIS.2 structure decoder');
    case 'trellis2-shape-dec': return part('shapeDecoder', 'trellis2', 'TRELLIS.2 shape decoder');
    case 'trellis2-tex-dec': return part('textureDecoder', 'trellis2', 'TRELLIS.2 texture decoder');
    case 'trellis2-slat-flow': {
      let args: { resolution?: number; in_channels?: number } = {};
      try {
        args = (JSON.parse(f.config ?? '{}') as { args?: typeof args }).args ?? {};
      } catch { /* handled below */ }
      if (args.resolution === 64) return no('This is the 1024 version of a TRELLIS.2 file. The app uses the smaller 512 version (shape_flow_512, tex_flow_512).');
      if (args.resolution !== 32) return no('This TRELLIS.2 file does not say which part it is. Use the files from the catalog.');
      return args.in_channels === 64 ? part('texture', 'trellis2', 'TRELLIS.2 texture model') : part('mesh', 'trellis2', 'TRELLIS.2');
    }
    default: return no('This part of TRELLIS.2 is not needed by the app.');
  }
}

function diffusionFamily(t: Record<string, number[]>): { id: FamilyId; prefix: string } | null {
  const names = Object.keys(t);
  for (const prefix of DIFFUSION_PREFIXES) {
    const get = (n: string) => t[prefix + n];
    const any = (s: string) => names.some((n) => n.startsWith(prefix + s));
    const patch = get('patch_embedding.weight');
    if (patch && any('blocks.0.cross_attn.')) {
      const dim = Math.max(...(get('blocks.0.modulation') ?? get('head.modulation') ?? [0]));
      // Some converters merge the first two dimensions into one.
      const channels = patch.length === 5 ? patch[1] : Math.max(...patch) / (dim || 1);
      if (channels === 48) return { id: 'wan22TI2V', prefix };
      if (channels === 36) return { id: any('img_emb.') ? 'wanI2V' : 'wan22I2V', prefix };
      if (channels === 16) return { id: dim <= 1536 ? 'wanT2VSmall' : 'wanT2V', prefix };
      return null;
    }
    if (get('cap_embedder.0.weight') && any('context_refiner.')) return { id: 'zimage', prefix };
    if (get('double_stream_modulation_img.lin.weight')) return any('single_blocks.47.') ? null : { id: 'flux2klein', prefix };
    if (any('double_blocks.0.')) return any('distilled_guidance_layer.') ? null : { id: 'flux', prefix };
    if (any('joint_blocks.0.')) return { id: 'sd3', prefix };
    if (get('input_blocks.0.0.weight')) {
      if (get('label_emb.0.0.weight')) return { id: 'sdxl', prefix };
      const attn = names.find((n) => n.startsWith(prefix) && n.endsWith('attn2.to_k.weight'));
      const context = attn ? t[attn][1] : 0;
      if (!any('middle_block.')) return { id: 'sdxs', prefix };
      if (context === 768) return { id: 'sd1', prefix };
      if (context === 1024) return { id: 'sd2', prefix };
    }
  }
  return null;
}

/** ggml type ids → names, for showing the quantisation of a file. */
const GGML_TYPE: Record<number, string> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 6: 'Q5_0', 7: 'Q5_1', 8: 'Q8_0', 10: 'Q2_K', 11: 'Q3_K', 12: 'Q4_K', 13: 'Q5_K', 14: 'Q6_K', 16: 'IQ2_XXS',
  17: 'IQ2_XS', 18: 'IQ3_XXS', 19: 'IQ1_S', 20: 'IQ4_NL', 21: 'IQ3_S', 22: 'IQ2_S', 23: 'IQ2_M', 30: 'BF16',
};
export const ggmlTypeName = (id?: number) => (id == null ? undefined : GGML_TYPE[id] ?? `type ${id}`);
