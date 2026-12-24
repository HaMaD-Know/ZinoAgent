# Building ZinoAgent without a Mac

Everything happens in `.github/workflows/ios-build.yml` on GitHub's `macos-15` runners.

## 1. What runs

1. **web** (Ubuntu): `npm ci` → `npm run typecheck` → `npm test` → `npm run build`.
2. **zinogen** (macOS, two parallel jobs: device and simulator): builds `ZinoGen.framework` (GGUF images, video, TripoSR) from `native/zinogen` and stable-diffusion.cpp, and `ZinoTrellis.framework` (TRELLIS.2) from `native/zinotrellis` and trellis.cpp. Both use pinned commits. Cached until those sources change.
3. **ios** (macOS):
   - selects the latest stable Xcode
   - runs `npm ci` and `npm run build`
   - builds or restores `llama.xcframework` from llama.cpp tag `b12020` (Metal, device + simulator; cached after the first run)
   - runs `npx cap sync ios`, which copies the web build and links `native/zino-native` into `ios/App/CapApp-SPM`
   - joins the device and simulator builds into two `.xcframework`s
   - checks that all 11 native plugins are registered
   - resolves Swift packages (Capacitor, apple/ml-stable-diffusion 1.1.1, ZIPFoundation)
   - builds and uploads artifacts

The first run takes longer because it compiles llama.cpp and ZinoGen; later runs restore them from the cache.

## 2. Build modes

Go to **Actions → ZinoAgent iOS Build & IPA → Run workflow** and pick a mode:

| Mode | Output | Can you install it on an iPad? |
|---|---|---|
| `simulator` | `ZinoAgent-Simulator-App` (.app.zip) | **No.** It only proves the app compiles. It runs in Xcode's simulator on a Mac. |
| `unsigned-device` | `ZinoAgent-Unsigned-IPA-Requires-Resigning` | **Only after re-signing** with your Apple ID, using Sideloadly or AltStore from Windows. |
| `development-ipa` | `ZinoAgent-Signed-IPA` | **Yes**, on devices listed in the provisioning profile. |
| `distribution-ipa` | `ZinoAgent-Signed-IPA` (ad-hoc / release-testing / app-store) | **Yes**, according to the export method. |
| `all` (default, also runs on every push) | simulator + unsigned IPA + signed IPA when secrets exist | as above |

## 3. Signing (for an installable IPA)

You need an Apple Developer account (paid, for Ad Hoc/TestFlight), or a free account plus Sideloadly for the unsigned IPA.

1. Create an App ID (for example `com.yourname.zinoagent`) in the Apple Developer portal.
2. Create an **Apple Development** (or **Apple Distribution**) certificate. Export it with its private key as a `.p12` with a password. You can do this from Windows with OpenSSL; Apple's documentation covers the CSR steps.
3. Register your iPad's UDID and create a provisioning profile for the App ID that includes the iPad.
4. Base64-encode the files. In PowerShell:
   `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.p12")) | Set-Clipboard`
5. Add the **Repository secrets** (Settings → Secrets and variables → Actions):

| Secret | Value |
|---|---|
| `IOS_CERTIFICATE_P12_BASE64` | base64 of the .p12 |
| `IOS_CERTIFICATE_PASSWORD` | the .p12 password |
| `IOS_PROVISIONING_PROFILE_BASE64` | base64 of the .mobileprovision |
| `APPLE_TEAM_ID` | your 10-character team ID |
| `IOS_BUNDLE_IDENTIFIER` | (optional) the App ID's bundle id; defaults to `com.zinoagent.app` |
| `IOS_EXPORT_METHOD` | (optional, distribution) `release-testing` (ad hoc), `app-store-connect` |

Never commit certificates, profiles or keys; `.gitignore` blocks `*.p12`, `*.mobileprovision`, `*.key` and `.env`.

6. Run the workflow with `development-ipa`, download the artifact, and install it with Apple Configurator, Xcode on any Mac, or Diawi/TestFlight depending on the method.

### Installing the unsigned IPA from Windows

Download `ZinoAgent-Unsigned-IPA-Requires-Resigning`, unzip it to get `ZinoAgent-unsigned.ipa`, and use **Sideloadly** (or AltStore) with your Apple ID to sign and install it. Apps signed with a free Apple ID expire after 7 days.

## 4. Local development on Windows

```bash
npm install
npm run dev          # web preview; on-device inference, Files picker, Keychain and WKWebView need the iPad build
npm test
npm run e2e          # requires the dev server running on :5174 (E2E_URL to override)
```

## 5. Notes

- Deployment target: iPadOS/iOS 17.0.
- Larger on-device models: Apple's `com.apple.developer.kernel.increased-memory-limit` entitlement can raise the app's memory limit. It needs the capability enabled on your App ID and in the provisioning profile, so it is not enabled by default. For a signed IPA, tick **increased_memory** when you start the workflow; it stops with a clear message if your profile lacks the capability. Recommended for video.
- ZinoGen and ZinoTrellis are separate frameworks that export only `zg_*` and `zt_*` functions, so their copies of ggml cannot clash with each other or with the one in llama.cpp. The build script fails if anything else is exported.
- To test the engines without an iPad: `cmake -S native/zinogen -B build -DZG_SD_DIR=<stable-diffusion.cpp checkout> -DZG_TOOLS=ON`, then `zinogen-cli` (usage at the top of `native/zinogen/tools/cli.cpp`). The same works for `native/zinotrellis` with `ZT_DIR` and `ZT_TOOLS`.
- If a "job was not acquired by Runner" error appears, GitHub had no free macOS machine. Re-run the workflow.
- If a native build fails, the job summary lists the first `error:` lines, and `xcodebuild-logs` contains the full logs.
