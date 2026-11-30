# Feature status

Legend: **Implemented**: code is complete and wired into the UI. **Tested**: covered by automated tests (Vitest unit/integration, the Playwright end-to-end scenario, and the CI compile). **Needs config**: needs your API keys, models or signing. **Experimental**: works, but with known limits. **Not verified on device**: needs a physical iPad run that has not been done.

No benchmark numbers or device measurements are claimed here. The app measures them on your iPad (Models → Benchmark, Resources).

| Feature | Status | Notes |
|---|---|---|
| Navigation, responsive iPad layout, light/dark | Implemented · Tested (screenshots, e2e) | Portrait collapses the sidebar to icons. |
| SQLite + migrations + restart recovery | Implemented · Tested | sql.js in tests/preview; native SQLite plugin on iPad. |
| Chat history: new, rename, search, pin, archive, folders, export MD/JSON, delete with confirmation, ⋯ menu, auto titles | Implemented · Tested (repo tests, e2e) | |
| Per-chat restore: model, effort, dock tab, terminal cwd, browser URL, open 3D model, summaries, assets | Implemented | |
| Chat providers: OpenAI, Anthropic, Gemini, OpenAI-compatible | Implemented · Tested (recorded streams) · Needs config | No live calls without your keys. |
| Multiple keys per provider, Keychain storage, test, model fetch, default model, capabilities | Implemented · Tested (web) · Needs config | |
| Unified model selector (offline + online), search, capabilities, compatibility, context, RAM, errors, defaults, per studio | Implemented · Tested (e2e) | |
| Auto mode (never online/paid without permission) | Implemented · Tested | |
| Effort levels (offline + online, global/offline/online/studio/model/chat) | Implemented · Tested (mapping) | Only parameters each API really supports are sent. |
| SmartContextEngine: adaptive batches, verification, originals preserved, recall, compaction 85–90%, multi-level, memory, dashboard | Implemented · Tested | Exact token counts with a loaded GGUF; otherwise labelled “estimated”. |
| Offline chat (llama.cpp + Metal), GGUF inspect, load/unload, streaming, cancel, benchmark, tool calls | Implemented · Compiles for device and simulator in CI · Not verified on device | Real speed and memory depend on the model; measure with Benchmark. |
| Model catalog, Files import, URL download, pause/resume/retry/cancel, size + SHA-256 verification, licences | Implemented · Not verified on device | |
| Offline image (Core ML Stable Diffusion txt2img/img2img) | Implemented · Compiles for device and simulator in CI · Not verified on device | |
| Offline 3D / video generation | Experimental (inspect only) | No runnable iPadOS runtime for these models exists today. Packages are inspected and labelled honestly; use online providers. |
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
| GitHub Actions: web checks, simulator build, unsigned IPA, signed IPA with secrets | Implemented · Tested in CI | Run [46463868441](https://github.com/HaMaD-Know/ZinoAgent/actions/runs/46463868441): web job ✅, llama.xcframework (b12020, Metal) built and cached ✅, all 10 native plugins registered ✅, Swift packages resolved ✅, **iOS Simulator build succeeded** ✅, **unsigned device archive + IPA** ✅ (5.6 MB). The signed IPA was skipped because no signing secrets are configured. |
