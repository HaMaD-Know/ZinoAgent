# Privacy & security

- **Keys:** API keys and tokens are stored only in the iOS Keychain (this device, after first unlock). The database keeps a label and a masked hint. JavaScript never reads a secret: the native HTTP plugin attaches it by Keychain id. Logs are passed through a redactor. In the web preview, keys are held in memory for the session only.
- **No telemetry.** Requests go only to providers you configure.
- **Files:** the app works only inside folders you pick in the Files app (security-scoped bookmarks). Paths are normalised in TypeScript and checked again in Swift against the folder root, including symlinks.
  - Nothing is overwritten.
  - Deletions go to `.zino_trash`.
  - Every change is journaled and can be undone after a state check.
  - Large batches and deletions ask first.
- **Cloud consent:** before file text, web page text or screenshots, or attachments go to an online model, ZinoAgent asks. You can allow it once or for the current chat. Cloud models never get direct file access; the native executor performs every operation.
- **No arbitrary execution:** there is no shell. The terminal is a fixed command interpreter. JavaScript runs in an isolated Web Worker with a timeout and no app bridge. Python runs in WebAssembly (Pyodide). Plugins are declarative HTTP manifests. Downloaded models are data only.
- **No silent switching:** Auto never moves from on-device to cloud, or to a paid provider, without permission. Quality is never lowered automatically.
- **Storage:** models and assets live in Library/Application Support, excluded from iCloud backup. "Clear caches" removes only temporary files.
