#!/bin/bash
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
: "${1:?Supply the absolute path of a verified CI app archive}"
: "${2:?Supply the expected SHA-256 from the reviewed build}"
[[ "$1" == /* && "$2" =~ ^[0-9a-f]{64}$ ]]
work=$(mktemp -d "$HOME/Library/Developer/b3-sign.XXXXXX")
cd "$work"
cp "$1" input.zip
printf '%s  input.zip\n' "$2" | shasum -a 256 -c -
ditto -x -k input.zip .
test "$(plutil -extract CFBundleIdentifier raw b3.inbox.app/Contents/Info.plist)" = com.qualityunit.agentinbox
node "$here/mac.mjs"
codesign --verify --strict --deep -R='anchor apple generic and identifier "com.qualityunit.agentinbox" and certificate leaf[subject.OU] = "G9H2Z8LHX9"' b3.inbox.app
ditto -c -k --keepParent b3.inbox.app submit.zip
xcrun notarytool submit submit.zip --keychain-profile b3-inbox-qualityunit --wait --output-format json > result.json
test "$(plutil -extract status raw result.json)" = Accepted
xcrun stapler staple b3.inbox.app
xcrun stapler validate b3.inbox.app
spctl --assess --type execute --verbose=2 b3.inbox.app
ditto -c -k --keepParent b3.inbox.app b3-inbox-macos-arm64.zip
shasum -a 256 "$work/b3-inbox-macos-arm64.zip"
