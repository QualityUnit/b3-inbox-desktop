#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../mobile"
out="$PWD/../artifacts"
mkdir -p "$out"
export EXPO_NO_TELEMETRY=1 CI=1 NODE_ENV=production COCOAPODS_DISABLE_STATS=true
case "${1:-}" in
  android)
    node_modules/.bin/expo prebuild --no-install --platform android
    cd android
    ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a -PndkVersion=28.2.13676358 --max-workers=3 --no-daemon
    cp app/build/outputs/apk/release/app-release.apk "$out/b3-inbox-android-arm64-test.apk"
    ;;
  ios)
    node_modules/.bin/expo prebuild --no-install --platform ios
    cd ios
    pod install
    for target in iphoneos iphonesimulator; do
      destination=generic/platform=iOS
      if [[ "$target" == iphonesimulator ]]; then destination="generic/platform=iOS Simulator"; fi
      xcodebuild -workspace b3inbox.xcworkspace -scheme b3inbox -configuration Release -destination "$destination" -derivedDataPath "$PWD/build" -jobs 4 CODE_SIGNING_ALLOWED=NO ARCHS=arm64 build
      ditto -c -k --keepParent "build/Build/Products/Release-$target/b3inbox.app" "$out/b3-inbox-$target-arm64-unsigned.zip"
    done
    ;;
  *) echo 'Choose ios or android' >&2; exit 1 ;;
esac
