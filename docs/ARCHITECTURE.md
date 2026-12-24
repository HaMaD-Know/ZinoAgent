# Architecture

```
src/
  app/            Screens: Agent (chat + dock), Images, ThreeDStudio, VideoStudio, Models, Assets, Settings, ChatHistory (export)
  components/     ModelSelector, EffortSelector, ContextMonitor, MemoryDashboard, ThreeDViewer (Viewport/Editor/Preview),
                  FileExplorer, AssetView, GenerationProgress, Approval, ui (dialogs, menus, toasts, hooks)
  services/
    ai-router/    model options + Auto, effort resolution, agent loop (agent.ts), on-device chat with tool protocol
    context-engine/ tokenizer, adaptive batching, summary prompts, verification, BM25 retrieval, assembly + compaction
    tools/        ToolRegistry, tool types, built-in tool families (files, memory, generation, assets, skills)
    permissions/  PermissionGate: read / reversible / confirm / online-consent + audit log
    terminal/     sandboxed shell, JS worker, Pyodide, isomorphic-git, terminal_run tool
    browser/      per-chat native browser + browser_* tools
    scene/        editable 3D scene documents + scene_* tools (versioned GLB export)
    generation/   image/3D/video job runner (local queue, online submit/poll, resumable)
    skills/ plugins/ (manifests + MCP) provider-manager/ local-models/ download-manager/ asset-manager/ file-manager/ resources
  providers/      transport (native HTTP, SSE), effort mapping, adapters: openai, anthropic, gemini, compatible, stability, meshy, tripo, runway
  database/       driver contract, native + sql.js drivers, migrations, repositories
  native/         typed Capacitor plugin contracts + honest web fallbacks
native/zino-native/  Swift package (Capacitor plugin) — linked automatically by `cap sync`
ios/              Capacitor 8 SPM Xcode project (deployment target 17.0)
```

## How the pieces connect

```
 UI (Agent / Studios / Assets / Settings)
   │                         ▲  EventBus (task, asset, scene, dock, model, resource events)
   ▼                         │
 ai-router.agent ──► SmartContextEngine ──► provider adapter / on-device llama
   │   ▲
   │   └── tool results ◄── PermissionGate ◄── ToolRegistry ◄── files · terminal · browser · scene ·
   │                                                         image/3D/video generation · memory · skills · plugins · MCP
   ▼
 SQLite (chats, messages, batches, summaries, memory, providers, models, tasks, assets, journal, skills, plugins, audit)
 Keychain (secrets only) · App storage (models, assets) · Authorised folders (security-scoped bookmarks)
```

- **One tool registry.** Every capability registers a typed tool (JSON schema, tier, renderer, handler). Online adapters translate it to each provider's own tool format. On-device models use a documented `<tool_call>{json}</tool_call>` protocol (the Hermes/Qwen format), and calls are parsed strictly. The registry only exposes tools that fit the model; for example, screenshot tools need vision.
- **One permission gate.** `read` runs automatically. `reversible` runs automatically and is journaled. `confirm` asks in chat. Private content heading to a cloud model (file text, page text, screenshots, attachments) asks for consent, which can be remembered per chat. Every decision is written to `tool_audit`.
- **One asset store.** Every output is an asset linked to chat → message → task → parent version. 3D edits save a new version; originals are never modified.
- **The studios and the chat share services.** "Generate" in a studio and the `image_generate`/`model3d_generate`/`video_generate` tools both call `generation.start()` with the studio's model selection.

## Agent loop

1. The user message is saved, and the model is resolved: the chat's model, else the studio default, else Auto. Auto never picks an unapproved online model; it asks instead.
2. Effort is resolved in this order: chat → model override → studio → offline/online → global. `auto` is a local heuristic.
3. `assembleContext()` sends recent messages verbatim and summaries for batched history, and recalls original batches for complex questions. If usage is at or above the threshold, it runs `compact()` (summarise → verify → retry → preserve verbatim) and then reassembles.
4. Streaming reply → tool calls → validate arguments → PermissionGate → handler → tool message (with assets) → loop, up to the configured maximum number of rounds.
5. Auto-title on the first exchange.

## Native plugins (`native/zino-native/ios/Sources/ZinoNativePlugins`)

| Plugin (JS name) | Swift |
|---|---|
| ZinoSQLite | system SQLite, WAL, bound parameters, transactions |
| ZinoKeychain | `kSecClassGenericPassword`, `AfterFirstUnlockThisDeviceOnly`; never returns secrets to JS |
| ZinoHTTP | URLSession requests/SSE streaming/multipart/binary; injects Keychain secrets by id |
| ZinoFiles | document picker, security-scoped bookmarks (stale refresh), NSFileCoordinator, path-boundary checks, trash, SHA-256, PDFKit text, app storage, share sheet |
| ZinoLlama | llama.cpp b12020 C API: streaming GGUF header reader, load/unload, chat templates, streaming generation, cancel, exact token counts, benchmark |
| ZinoDiffusion | Apple ml-stable-diffusion 1.1.1: SD/SDXL, txt2img, img2img, progress, cancel |
| ZinoGgufGen | GGUF/safetensors images, video and 3D through `ZinoGen.framework` (`native/zinogen`) and `ZinoTrellis.framework` (`native/zinotrellis`): inspect, generate with progress and measured memory, cancel. Loads a model for one generation and frees it. Background removal with Vision, MP4 with AVFoundation |
| ZinoGenModels | explains why other 3D/video model packages cannot run |
| ZinoDownload | resumable downloads, size + SHA-256 verification, zip extraction |
| ZinoBrowser | WKWebView overlay per chat, readable text, links, find, snapshot, local folder preview |
| ZinoResources | phys_footprint, os_proc_available_memory, memory-pressure source, thermal state, storage, cache clearing |

The plugins are a local npm package with a `capacitor.ios` entry. `npx cap sync ios` adds the Swift package to `ios/App/CapApp-SPM/Package.swift` and lists every `@objc(...)` plugin class in `packageClassList`, which CI verifies.

## Database

The schema is versioned in `src/database/migrations`. The tables are: chats, chat_folders, messages (originals are never deleted), batches, summaries (with original message ids and batch id, level, verification), memory_records, models, providers, provider_keys (masked hint only), provider_models, generation_tasks (resumable `remote_job_id`), assets (versions), file_operations (undo journal), settings, downloads, skills, skill_files, plugins, plugin_tools, tool_audit.

After a restart, recovery marks interrupted local tasks and streaming messages, pauses downloads, and resumes polling online jobs.
