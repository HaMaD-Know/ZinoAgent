# ZinoAgent 3.0

An AI workspace for iPad (target: iPad Pro M2, 8 GB). Chat, files, terminal, browser and 3D all
work together in each conversation. Chat, image, 3D and video models can run on the device or through
cloud APIs you configure. You build it from Windows: GitHub Actions turns it into an iPad app.

**Stack:** Capacitor 8 · React 19 · TypeScript · native Swift plugins · SQLite · llama.cpp (Metal) ·
Apple Core ML Stable Diffusion · Three.js · Model Context Protocol.

## What's inside

| Area | What it does |
|---|---|
| **Agent** | Chat with history, folders, pins, archive, export, search and a ⋯ menu on every chat. A right-hand **dock** holds **Terminal · Browser · 3D · Files · Context**, saved per chat. |
| **3D in chat** | Generated or imported models appear inline as interactive cards. **Edit** opens them in the chat's 3D dock: outliner, move/rotate/scale gizmos, materials, primitives and undo/redo. The AI can make the same edits ("make the wheels chrome"). Saving creates a new version; the original is never overwritten. |
| **Terminal** | A sandboxed workspace shell for files, `js`, optional `python` (Pyodide), `git` (isomorphic-git), `curl`, `open`/`serve`, and plugin commands. The AI's commands appear in green. |
| **Browser** | A native WKWebView in the dock. The AI can open and read pages, list links and take screenshots (asking first before page content goes to a cloud model). |
| **Studios** | Image, 3D and Video studios. Each one shows only the options the selected model actually supports, plus progress, cancel, history, Assets, export and **Continue in chat**. |
| **Models** | Four separate on-device model libraries, a trusted catalog with checksum-verified downloads, pause/resume, compatibility checks, load/unload, real benchmarks, and a RAM/thermal dashboard. |
| **Providers** | Chat: OpenAI, Anthropic, Gemini, OpenAI-compatible (OpenRouter, Ollama, LM Studio…). Image: OpenAI, Gemini/Imagen, Stability, compatible. 3D: Meshy, Tripo. Video: Veo, Sora, Runway. xAI Grok covers chat, images and video, with a Grok Build preset. Each provider can hold several keys, all stored in the iOS Keychain. |
| **SmartContextEngine** | Adaptive batching, verified summaries, original messages preserved, smart recall and automatic compaction at a configurable 85–90% of the context. Includes a context dashboard. |
| **Skills & plugins** | SKILL.md skills (import, write or auto-activate), remote **MCP** servers, and declarative `zino-plugin.json` plugins. GitHub and Cloudflare are built in. |
| **Everything connected** | All tools live in one registry, go through one permission gate, and write into one asset store, tied together by an event bus. A wiring test fails if any tool is half-connected. |

## Quick start (Windows)

```bash
npm install
npm run dev        # web preview at http://localhost:5173 (native features show an honest "needs the iPad build")
npm test           # unit + integration tests
npm run e2e        # end-to-end chat → 3D → edit → version → Assets → terminal scenario (needs `npm run dev`)
```

To get the iPad app, push to GitHub and download the artifact from **Actions** (see [docs/BUILD.md](docs/BUILD.md)).

## Documentation

- [docs/BUILD.md](docs/BUILD.md): building with GitHub Actions, the simulator build vs an unsigned IPA vs a signed IPA, and signing secrets
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): modules, data flow, native plugins and the database
- [docs/MODELS_AND_PROVIDERS.md](docs/MODELS_AND_PROVIDERS.md): which model files work and which API credentials are needed
- [docs/PLUGINS.md](docs/PLUGINS.md): skills (SKILL.md), MCP servers and the `zino-plugin.json` format
- [docs/PRIVACY.md](docs/PRIVACY.md): keys, consent and file safety
- [docs/STATUS.md](docs/STATUS.md): feature status (implemented / tested / needs configuration / experimental)
- [docs/DEVLOG.md](docs/DEVLOG.md): development log
