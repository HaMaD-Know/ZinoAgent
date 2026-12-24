# Development log

## 3.0 — full remake on Capacitor + React + TypeScript (this branch)

The user decided on a full remake following the master specification. The SwiftUI 2.0 app was removed (it is still in git history), and its proven native pieces were ported into Capacitor plugins:
- the llama.cpp b12020 C API runtime
- the bookmark logic
- the Keychain code
- the resource monitor
- the Core ML diffusion engine

**Stages**
1. **Foundation**
   - Vite/React/TS, typed core contracts, error model with recovery text, event bus.
   - SQLite layer: driver contract with a native driver and sql.js (web/tests), versioned migrations, restart recovery.
2. **Providers**
   - Native transport with SSE.
   - Adapters for OpenAI, Anthropic, Gemini, OpenAI-compatible, Stability, Meshy, Tripo, Runway.
   - Effort mapping that sends only real API parameters; capability detection from model-list payloads.
3. **SmartContextEngine**
   - Calibrated and exact tokenizers, adaptive batching that never splits a tool call from its result.
   - Structured summaries with deterministic verification, repair, and verbatim preservation; LLM judge pass.
   - BM25 recall, compaction threshold, multi-level summaries, long-term memory.
4. **Tools**
   - ToolRegistry and PermissionGate with an audit log.
   - File manager with journal/undo.
   - Terminal: sandboxed shell, JS worker, Pyodide, isomorphic-git.
   - Per-chat native browser.
   - Editable 3D scene documents with versioned GLB export.
   - Generation runner: local queue, thermal pause, resumable online jobs.
   - Skills (SKILL.md), plugins (declarative manifests and MCP over Streamable HTTP), GitHub/Cloudflare built-ins.
5. **UI**
   - Agent workspace with the Terminal/Browser/3D/Files/Context dock, saved per chat.
   - Inline 3D cards with editing in the chat.
   - Studios, Models (catalog with HF SHA-256), Assets, Settings.
6. **Native**
   - `native/zino-native` Swift package with 10 plugins, auto-linked by `cap sync` (SPM) and registered through `packageClassList`.
   - Capacitor iOS project with deployment target 17.
7. **CI**
   - Ubuntu web job and macOS iOS job: llama.xcframework cache, plugin registration check, simulator app, unsigned IPA, signed IPA when secrets exist.

**Fixes found by running the app**
- isomorphic-git needs `Buffer` (polyfill added, git loaded lazily).
- React 19 + zustand selectors returning new arrays caused render loops (`useShallow`).
- React StrictMode ran bootstrap twice and created two databases (bootstrap is now guarded).
- A studio model whose provider list had not been fetched yet looked "unavailable" (now fetched once on demand).
- The 3D camera fit now accounts for the viewport aspect ratio.

## 3.1: Grok and on-device GGUF generation

- **Grok:** adapter on the Responses API (chat, images, video), Grok Build preset, typed model IDs for every provider.
- **ZinoGen** (`native/zinogen`): one framework with stable-diffusion.cpp for images and Wan video, and a new C++/ggml port of TripoSR. The Python original was run on the same picture to check the port.
- **Model sets:** files are recognised by tensor names and shapes, because labels in model files are often missing. New tables `model_files` and `model_components`.
- **Correction:** 3.0 said that no on-device 3D or video model can run on iPadOS. That was too strong. Engines for GGUF files exist; what limits them on 8 GB is memory and speed.
- **TRELLIS.2** (`native/zinotrellis`): the plan expected it to be too big, because it peaked at 5.6 GB on a Mac with textures. With Q4 files at 512 resolution, loading one network at a time, it peaked at 2.0 GB here, so it is included.
  - `compute.cpp` replaces one file of trellis.cpp to run every calculation in short pieces. That makes Cancel work inside a step and keeps GPU jobs short.
  - Same picture, seed and settings as the original program: identical vertices and triangle count.
  - With 2 steps the test chair had large missing parts. With the normal 12 steps it was complete.
