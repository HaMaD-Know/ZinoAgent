# Feature status

Legend: **Implemented**: code is complete and wired into the UI. **Tested**: covered by automated tests (Vitest unit/integration, the Playwright end-to-end scenario, and the CI compile). **Needs config**: needs your API keys, models or signing. **Experimental**: works, but with known limits. **Not verified on device**: needs a physical iPad run that has not been done.

No iPad measurements are claimed here. Engine tests that ran on a Linux computer are labelled as such. The app measures them on your iPad (Models → Benchmark, Resources).

| Feature | Status | Notes |
|---|---|---|
| Navigation, responsive iPad layout, light/dark | Implemented · Tested (screenshots, e2e) | Portrait collapses the sidebar to icons. |
| SQLite + migrations + restart recovery | Implemented · Tested | sql.js in tests/preview; native SQLite plugin on iPad. |
| Chat history: new, rename, search, pin, archive, folders, export MD/JSON, delete with confirmation, ⋯ menu, auto titles | Implemented · Tested (repo tests, e2e) | |
| Per-chat restore: model, effort, dock tab, terminal cwd, browser URL, open 3D model, summaries, assets | Implemented | |
| xAI Grok: chat (Responses API), images, video, model lists, effort; Grok Build preset; typed model IDs | Implemented · Tested (recorded responses) · Needs config | Not called with a real key yet. |
| Chat providers: OpenAI, Anthropic, Gemini, OpenAI-compatible | Implemented · Tested (recorded streams) · Needs config | No live calls without your keys. |
| Multiple keys per provider, Keychain storage, test, model fetch, default model, capabilities | Implemented · Tested (web) · Needs config | |
| Unified model selector (offline + online), search, capabilities, compatibility, context, RAM, errors, defaults, per studio | Implemented · Tested (e2e) | |
| Auto mode (never online/paid without permission) | Implemented · Tested | |
| Effort levels (offline + online, global/offline/online/studio/model/chat) | Implemented · Tested (mapping) | Only parameters each API really supports are sent. |
| SmartContextEngine: adaptive batches, verification, originals preserved, recall, compaction 85–90%, multi-level, memory, dashboard | Implemented · Tested | Exact token counts with a loaded GGUF; otherwise labelled “estimated”. |
| Offline chat (llama.cpp + Metal), GGUF inspect, load/unload, streaming, cancel, benchmark, tool calls | Implemented · Compiles for device and simulator in CI · Not verified on device | Real speed and memory depend on the model; measure with Benchmark. |
| Model catalog, Files import, URL download, pause/resume/retry/cancel, size + SHA-256 verification, licences | Implemented · Not verified on device | |
| Offline image (Core ML Stable Diffusion txt2img/img2img) | Implemented · Compiles for device and simulator in CI · Not verified on device | |
| GGUF model sets: recognise files by content, group main model + text encoder + VAE, share files, show missing parts | Implemented · Tested (headers of the real catalog files) | |
| Offline GGUF images (Stable Diffusion family) | Implemented · Engine tested on Linux CPU with a real model (SDXS) · Not verified on device | |
| Offline 3D: picture → GLB (TripoSR GGUF), text → 3D in two steps | Implemented · Engine tested on Linux CPU against the original Python version · Not verified on device | Same picture, 128³ grid, Q8 weights: average surface distance 0.06% of the object's size, every triangle edge closed, colours within 1.6% on average. |
| Offline 3D, detailed: picture → textured GLB (TRELLIS.2 GGUF, seven files) | Experimental · Engine tested on Linux CPU against the original program · Not verified on device | Test chair at 12 steps, 512 resolution, 60,000 triangles: complete and much finer than TripoSR, but the cream fabric came out peach. Peak memory 2.0 GB. It took 2 h 20 min on a 4-core Linux CPU without a GPU; that says nothing about iPad speed. |
| Offline video (Wan GGUF) | Experimental · Engine tested on Linux CPU with Wan 2.1 1.3B Q4 · Not verified on device | Test clip: 17 frames, 320×192, 8 steps. It followed the prompt but was blurry; more steps and a larger size look better and take longer. Peak memory 3.1 GB in a separate one-step run. Those are Linux CPU figures, not iPad figures. |
| Online image: OpenAI, Gemini/Imagen, Stability, compatible | Implemented · Needs config | |
| Online 3D: Meshy (text/image/refine/retexture), Tripo (text/image/retexture) | Implemented · Tested (mocked e2e + runner test) · Needs config | |
| Online video: Veo, Sora, Runway | Implemented · Needs config | Resumable polling across restarts. |
| Image / 3D / Video studios (only supported options shown, progress, cancel, history, export, continue in chat) | Implemented · Tested (screenshots) | |
| 3D inline in chat + in-chat editor (outliner, gizmos, materials, primitives, undo/redo, versioned save) and AI scene tools | Implemented · Tested (unit + e2e) | GLB/GLTF(embedded)/OBJ/STL viewing. FBX/USDZ are not parsed by Three.js. |
| Terminal (sandboxed shell, JS worker, Pyodide, git, curl, plugin commands) and `terminal_run` tool | Implemented · Tested (shell) | Not bash: iPadOS forbids running processes. Python needs internet once. Git push needs a token. |
| In-app browser (native WKWebView), browser tools, local preview | Implemented · Not verified on device | The web preview uses an iframe (many sites block it). |
| AI file manager: authorised folders, list/search/read (PDF text)/organise/rename/move/copy/trash/duplicates/storage, undo journal, path safety | Implemented · Tested (virtual FS) · Not verified on device | |
| PermissionGate (auto / confirm / online consent) + audit log | Implemented · Tested | |
| Skills (SKILL.md import/editor/auto activation) | Implemented · Tested | |
| Plugins: declarative manifests, GitHub & Cloudflare built-ins, remote MCP (Streamable HTTP) | Implemented · Tested (manifests) · Needs config | MCP was not tested against a live server here. |
| Unified Assets library (search/sort/filter/preview/rename/delete/export/versions/source chat/metadata) | Implemented · Tested (e2e) | |
| RAM / thermal / pressure monitoring, idle unload, one-heavy-model, thermal queue pause, cache clearing | Implemented · Not verified on device | |
| GitHub Actions: web checks, simulator build, unsigned IPA, signed IPA with secrets | Implemented · Tested in CI | Run [51622173479](https://github.com/HaMaD-Know/ZinoAgent/actions/runs/51622173479): web job ✅, ZinoGen and ZinoTrellis built for device and simulator ✅, all 11 app plugins registered ✅, **iOS Simulator build** ✅, **unsigned device archive + IPA** ✅ (25 MB; 3.0 was 5.6 MB, the growth is mostly the ZinoGen engine). The signed IPA was skipped because no signing secrets are configured. |
