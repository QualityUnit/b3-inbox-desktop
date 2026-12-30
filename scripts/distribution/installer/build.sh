#!/bin/bash
# Build from a reviewed, stapled desktop archive. Keep all signing files outside the repo.
set -euo pipefail
cd "$(dirname "$0")"
zip=${1:?Absolute path to desktop zip}
hash=${2:?Reviewed SHA256}
dest=${3:?New absolute DMG path}
[[ "$zip" = /* && "$dest" = /*.dmg && ! -e "$dest" && "$hash" =~ ^[0-9a-f]{64}$ ]]
id="Developer ID Application: Quality Unit s.r.o. (G9H2Z8LHX9)"
work=$(mktemp -d "$HOME/Library/Developer/b3-dmg.XXXXXX")
trap 'rm -rf "$work"' EXIT
app="$work/stage/Install b3.inbox.app"
res="$app/Contents/Resources"
mkdir -p "$res" "$app/Contents/MacOS"
cp "$zip" "$res/Desktop.zip"
printf '%s  %s\n' "$hash" "$res/Desktop.zip" | shasum -a256 -c -
cp ../../../branding/b3-inbox.icns "$res/"
cp ../../../src/ui/assets/bub/{checklist,celebrate,puzzled,gear}.png "$res/"
swiftc -O -target arm64-apple-macos13.0 -parse-as-library Install.swift Wizard.swift -o "$app/Contents/MacOS/Install"
cat > "$app/Contents/Info.plist" <<PLIST
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Install b3.inbox</string>
<key>CFBundleIdentifier</key><string>com.qualityunit.b3inbox.installer</string>
<key>CFBundleExecutable</key><string>Install</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>b3-inbox.icns</string>
<key>CFBundleShortVersionString</key><string>0.1.8</string>
<key>CFBundleVersion</key><string>8</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>PayloadSHA256</key><string>$hash</string>
</dict></plist>
PLIST
chmod -R u+rwX,go+rX "$work/stage"
codesign --options runtime --timestamp --sign "$id" "$app"
codesign --verify --strict --deep "$app"
hdiutil create -volname 'Install b3.inbox' -srcfolder "$work/stage" -format UDZO -fs HFS+ "$work/setup.dmg"
codesign --timestamp --sign "$id" "$work/setup.dmg"
xcrun notarytool submit "$work/setup.dmg" --keychain-profile b3-inbox-qualityunit --wait --output-format json > "$work/result.json"
cat "$work/result.json"
test "$(plutil -extract status raw "$work/result.json")" = Accepted
xcrun stapler staple "$work/setup.dmg"
xcrun stapler validate "$work/setup.dmg"
spctl -a -t open --context context:primary-signature -vv "$work/setup.dmg"
mv "$work/setup.dmg" "$dest"
shasum -a256 "$dest"
