#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app="dist/b3.inbox.app"
if [[ -e "$app" ]]; then echo "Run npm run build first" >&2; exit 1; fi
# Resolve the pinned Electron runtime on a fresh checkout before copying its bundle.
node -e "require('electron')"
ditto node_modules/electron/dist/Electron.app "$app"
resources="$app/Contents/Resources"
rm "$resources/default_app.asar"
if [[ "${B3_TINYASR:-}" == 1 ]]; then node scripts/tinyasr-package.mjs "$resources"; fi
cp branding/b3-inbox.icns "$resources/electron.icns"
mkdir -p "$resources/app/dist"
cp package.json "$resources/app"
cp dist/mail-clients.json dist/attended.node dist/main.cjs dist/preload.cjs dist/index.html "$resources/app/dist/"
mkdir "$resources/app/dist/knowledge"
cp dist/knowledge/history.cjs "$resources/app/dist/knowledge/"
cp -R dist/assets "$resources/app/dist/"
cp node_modules/electron/dist/LICENSE* "$resources/app/"
cp LICENSE "$resources/app/AGPL-3.0.txt"
node notices.cjs > "$resources/app/THIRD-PARTY-NOTICES.txt"
# Ship the N-API module outside the esbuild bundle. Include only the
# architecture of this Electron distribution and its native module.
native=better-sqlite3-multiple-ciphers
arch=$(ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/Electron" -p 'process.arch')
target="$resources/app/node_modules/$native"
mkdir -p "$target/prebuilds"
cp -R "node_modules/$native/lib" "$target/"
cp "node_modules/$native/"{package.json,LICENSE} "$target/"
cp "node_modules/$native/prebuilds/darwin-$arch.node" "$target/prebuilds/"
node -e "require('./scripts/verify-desktop.cjs').inspect('dist')"
plist="$app/Contents/Info.plist"
plutil -replace NSMicrophoneUsageDescription -string "Use your microphone for dictation or audio when you start a call." "$plist"
plutil -replace NSCameraUsageDescription -string "Share video when you enable your camera in a team call." "$plist"
plutil -replace CFBundleIdentifier -string com.qualityunit.agentinbox "$plist"
plutil -replace CFBundleName -string "b3.inbox" "$plist"
plutil -replace CFBundleDisplayName -string "b3.inbox" "$plist"
plutil -replace CFBundleShortVersionString -string "$(node -p "require('./package.json').version")" "$plist"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
# Verify the signed app can load its own native module before distributing it.
ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/Electron" -e '
  const Database = require(process.argv[1])
  const db = new Database(":memory:")
  if (db.pragma("cipher=sqlcipher", {simple:true}) !== "sqlcipher") process.exit(1)
  db.exec("create virtual table probe using fts5(body)")
  db.close()
' "$PWD/$target"
