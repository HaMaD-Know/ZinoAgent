# Models and providers

## On-device (offline)

| Library | Format | Runtime | Notes |
|---|---|---|---|
| Chat | `.gguf` (v2/v3) | llama.cpp b12020 + Metal | Q4_K_M / Q5_K_M quants of 1–8B models fit an 8 GB iPad. Compatibility uses the real GGUF header (architecture, quantization, layers, KV heads) and the live memory available to the app. |
| Image (GGUF) | `.gguf` or `.safetensors`: Stable Diffusion 1.x, 2.x, XL, 3.x, SDXS, FLUX.1, FLUX.2 Klein, Z-Image | ZinoGen: stable-diffusion.cpp + Metal | SD 1.x and SDXS are the realistic choices on 8 GB. FLUX, SD 3.x and Z-Image are recognised, but may not fit in memory. |
| Image (Core ML) | compiled Core ML Stable Diffusion folder (`TextEncoder.mlmodelc`, `Unet.mlmodelc` or chunks, `VAEDecoder.mlmodelc`, `vocab.json`, `merges.txt`; optional `VAEEncoder.mlmodelc` for img2img) as a folder or `.zip` | apple/ml-stable-diffusion 1.1.1 (Neural Engine) | SD 1.x/2.x at 512 px work well. SDXL is marked limited. |
| 3D | TripoSR `.gguf` | ZinoGen: a C++/ggml port of TripoSR + Metal | One picture → coloured GLB. The background is removed on the iPad (Apple Vision). Text → 3D first makes a picture with an on-device image model. Other 3D model types (Hunyuan3D…) have no engine in the app yet and are refused with the reason. |
| 3D, detailed | TRELLIS.2 `.gguf` (512 version, seven files) | ZinoTrellis: trellis.cpp + Metal | Experimental. One picture → detailed GLB with a real texture. Far slower than TripoSR. The 1024 version is not used. |
| Video | Wan 2.1 / 2.2 `.gguf` or `.safetensors` | ZinoGen: stable-diffusion.cpp + Metal | Experimental. Wan 2.1 1.3B is the only realistic size on 8 GB: short, small and slow clips. The 14B models are marked as too big. |

**A GGUF file is only a container.** It runs when the app has an engine for the model type inside it. The app reads the tensor names and shapes to find the type, and says what it found when it cannot run it.

### Models made of several files

Many image and video models need a separate text encoder and VAE. Import the files in any order, together or one by one, in the Image, 3D or Video tab. The app works out what each file is, puts matching files together and lists what is still missing. One file can serve several models; deleting a model keeps the files another model still uses.

| Model | Also needs |
|---|---|
| Wan 2.1 text → video | `umt5-xxl` encoder, `wan_2.1_vae` |
| Wan 2.1 image → video | the same + `clip_vision_h` |
| Wan 2.2 A14B image → video | `umt5-xxl`, `wan_2.1_vae`, the matching high-noise file |
| Wan 2.2 TI2V 5B | `umt5-xxl`, `wan2.2_vae` |
| Stable Diffusion, all-in-one file | nothing |
| TRELLIS.2 (main file `shape_flow_512`) | `dinov3`, `ss_flow`, `ss_dec`, `shape_dec`, `tex_flow_512`, `tex_dec` |
| FLUX.1 | `clip_l`, `t5xxl`, `ae` (VAE) |
| Z-Image | Qwen3 4B, `ae` (VAE) |
| FLUX.2 Klein 4B | Qwen3 4B, FLUX.2 VAE |

### What "experimental" and "compatible" mean

A GGUF image, video or 3D model is **experimental** until it has finished a generation on your iPad. The app then stores the time and peak memory it measured and shows **compatible**, or **limited** if it came close to the memory limit. Before that, memory figures are estimates.

If generation fails on the GPU, turn off **Use GPU** for that model in Models. It is slower. Keep the app open while it works: iPadOS stops GPU work in the background.

**Trusted catalog** (Models → catalog). Expected size and SHA-256 come from the publisher's Hugging Face repository (Git LFS) and are verified after download:
Qwen3 4B, Llama 3.2 3B, Qwen2.5 3B, Gemma 3 4B, Phi-4 mini (all Q4_K_M GGUF), Apple's Core ML Stable Diffusion 2.1 base (palettized, split_einsum_v2), Stable Diffusion 1.5 Q8 and SDXS 512 Q8 (GGUF), TripoSR Q8 (GGUF), TRELLIS.2 Q4 (GGUF, seven files), and Wan 2.1 1.3B Q4 with its text encoder and VAE. You can also import any file from the Files app, or download from an https URL with an optional checksum.

Benchmarks (Models → Benchmark) are measured on your device. ZinoAgent ships no benchmark figures.

## Online providers

| Category | Provider | Credential | Effort control actually sent |
|---|---|---|---|
| Chat | OpenAI | API key (platform.openai.com) | `reasoning_effort` on o-series / GPT-5 reasoning models; output budget otherwise |
| Chat | Anthropic | API key (platform.claude.com) | `output_config.effort` plus adaptive thinking (read from the Models API capability tree); thinking budget on older models |
| Chat | Google Gemini | API key (aistudio.google.com) | `thinkingConfig.thinkingBudget` (2.5) / `thinkingLevel` (3.x) |
| Chat | xAI Grok, and a **Grok Build** preset for `grok-build-0.1` | API key (console.x.ai) | `reasoning.effort`, using the levels each model reports |
| Chat | OpenAI-compatible (OpenRouter, Ollama, LM Studio, vLLM, Groq…) | optional key + base URL | `reasoning_effort` only if the server reports support |
| Image | OpenAI (gpt-image-1, dall-e-3), Gemini image models / Imagen, Stability AI, compatible | API key | — |
| 3D | Meshy (text/image→3D, refine, retexture), Tripo3D (text/image→3D, retexture) | API key | — |
| Image, Video | xAI Grok | API key (console.x.ai) | — |
| Video | Google Veo (Gemini API), OpenAI Sora (`/v1/videos`), Runway | API key | — |

Each provider has: multiple keys (stored in the Keychain), test connection, model list fetch/refresh, a default model, an enable toggle and a "paid" flag. Auto mode never uses a paid or online provider unless you approved it.

Grok Build works with a normal xAI API key. Signing in with a Grok Build subscription is not supported: no documented way for other apps to do that was found. Every provider also has an **Add model ID** field for models that are missing from its list.

Live calls depend on your keys and accounts. They were not run in CI; the tests use recorded response shapes. If a provider changes its API, the adapter reports the provider's own error message.
