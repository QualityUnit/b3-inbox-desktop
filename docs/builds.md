# Desktop preview builds

Run **Desktop preview packages** from GitHub Actions on a trusted branch. Select desktop or linux-windows. The workflow retains artifacts for seven days. It does not publish releases, deploy a relay or use production signing keys.

## Desktop

Use Node 24 and run `npm ci` followed by `npm run package:desktop` from the repository root on each target OS. Output goes to `artifacts/`. Packages include the Electron runtime and the native encrypted SQLite library for the runner architecture. Each packaged runtime opens an in-memory SQLCipher database and creates an FTS5 table before archiving.

| Platform | Default target | Local use |
| --- | --- | --- |
| Linux | x64 glibc | Extract the tarball and run `./b3-inbox` inside the extracted folder. Use a graphical session with a working GNOME Keyring or KWallet and Chromium sandbox support. |
| Windows | x64 | Extract the entire ZIP and run `b3.inbox.exe`. The app uses Windows credential protection. |
| macOS | Apple Silicon | Extract the ZIP and open `b3.inbox.app`. The build has an ad hoc signature and requires Keychain access. |

The Windows executable has no publisher signature and the Mac build has no notarization. Follow organization policies for running test software. Do not disable sandboxing or credential protection. A build check does not exercise OS key storage or real helpdesk access. Use **Try demo inbox** first.

