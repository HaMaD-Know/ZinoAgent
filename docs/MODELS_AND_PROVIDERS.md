# Models and providers

## On-device (offline)

| Library | Format | Runtime | Notes |
|---|---|---|---|
| Chat | `.gguf` (v2/v3) | llama.cpp b12020 + Metal | Q4_K_M / Q5_K_M quants of 1–8B models fit an 8 GB iPad. Compatibility uses the real GGUF header (architecture, quantization, layers, KV heads) and the live memory available to the app. |
| Image | compiled Core ML Stable Diffusion folder (`TextEncoder.mlmodelc`, `Unet.mlmodelc` or chunks, `VAEDecoder.mlmodelc`, `vocab.json`, `merges.txt`; optional `VAEEncoder.mlmodelc` for img2img) as a folder or `.zip` | apple/ml-stable-diffusion 1.1.1 (Neural Engine) | SD 1.x/2.x at 512 px work well. SDXL is marked limited. |
| 3D | folder/zip with `zino-model.json` and Core ML weights | inspected only | No generally available text/image→3D model runs on iPadOS today. Desktop PyTorch/safetensors packages are reported as unsupported, with the reason. Use Meshy or Tripo. |
| Video | folder/zip with `zino-model.json` and Core ML weights | inspected only | Same as 3D. Use Veo, Sora or Runway. |

**Trusted catalog** (Models → catalog). Expected size and SHA-256 come from the publisher's Hugging Face repository (Git LFS) and are verified after download:
Qwen3 4B, Llama 3.2 3B, Qwen2.5 3B, Gemma 3 4B, Phi-4 mini (all Q4_K_M GGUF), and Apple's Core ML Stable Diffusion 2.1 base (palettized, split_einsum_v2). You can also import any file from the Files app, or download from an https URL with an optional checksum.

Benchmarks (Models → Benchmark) are measured on your device. ZinoAgent ships no benchmark figures.

## Online providers

| Category | Provider | Credential | Effort control actually sent |
|---|---|---|---|
| Chat | OpenAI | API key (platform.openai.com) | `reasoning_effort` on o-series / GPT-5 reasoning models; output budget otherwise |
| Chat | Anthropic | API key (platform.claude.com) | `output_config.effort` plus adaptive thinking (read from the Models API capability tree); thinking budget on older models |
| Chat | Google Gemini | API key (aistudio.google.com) | `thinkingConfig.thinkingBudget` (2.5) / `thinkingLevel` (3.x) |
| Chat | OpenAI-compatible (OpenRouter, Ollama, LM Studio, vLLM, Groq…) | optional key + base URL | `reasoning_effort` only if the server reports support |
| Image | OpenAI (gpt-image-1, dall-e-3), Gemini image models / Imagen, Stability AI, compatible | API key | — |
| 3D | Meshy (text/image→3D, refine, retexture), Tripo3D (text/image→3D, retexture) | API key | — |
| Video | Google Veo (Gemini API), OpenAI Sora (`/v1/videos`), Runway | API key | — |

Each provider has: multiple keys (stored in the Keychain), test connection, model list fetch/refresh, a default model, an enable toggle and a "paid" flag. Auto mode never uses a paid or online provider unless you approved it.

Live calls depend on your keys and accounts. They were not run in CI; the tests use recorded response shapes. If a provider changes its API, the adapter reports the provider's own error message.
