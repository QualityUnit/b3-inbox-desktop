#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../mobile"
export EXPO_NO_TELEMETRY=1 CI=1 NODE_ENV=production
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
out=$(mktemp -d "$HOME/Library/Android/b3-release.XXXXXX")
node_modules/.bin/expo prebuild --no-install --platform android
cd android
# Keep the upload key out of Gradle and the generated Android project.
cat >"$out/unsigned.gradle" <<'GRADLE'
allprojects { project ->
  project.plugins.withId('com.android.application') {
    project.androidComponents.finalizeDsl { dsl ->
      dsl.buildTypes.release.signingConfig = null
    }
  }
}
GRADLE
./gradlew --init-script "$out/unsigned.gradle" :app:bundleRelease -PreactNativeArchitectures=arm64-v8a,x86_64 -PndkVersion=28.2.13676358 --max-workers=3 --no-daemon
bundle=app/build/outputs/bundle/release/app-release.aab
test -s "$bundle"
if unzip -Z1 "$bundle" | grep -Ei '^META-INF/.*\.(RSA|DSA|EC|SF)$' >/dev/null;then echo "Unexpected signature on build";exit 1;fi
store="$HOME/Library/Application Support/b3.inbox-signing/android-upload.p12"
test -f "$store"
signed="$out/b3-inbox.aab"
export B3_UPLOAD_PASSWORD="$(security find-generic-password -s com.b3inbox.upload -a android -w)"
test -n "$B3_UPLOAD_PASSWORD"
jarsigner -keystore "$store" -storepass:env B3_UPLOAD_PASSWORD -signedjar "$signed" "$bundle" b3-upload
keytool -exportcert -keystore "$store" -storepass:env B3_UPLOAD_PASSWORD -alias b3-upload -file "$out/upload.der"
jarsigner -verify -strict -keystore "$store" -storepass:env B3_UPLOAD_PASSWORD "$signed" b3-upload
unset B3_UPLOAD_PASSWORD
echo "Verified signed Play bundle $signed"
