#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../mobile"
export EXPO_NO_TELEMETRY=1 CI=1 NODE_ENV=production COCOAPODS_DISABLE_STATS=true
team="${B3_IOS_TEAM_ID:?Set B3_IOS_TEAM_ID to the Apple Developer team}"
[[ "$team" =~ ^[A-Z0-9]{10}$ ]]
out=$(mktemp -d "$HOME/Library/Developer/Xcode/b3-export.XXXXXX")
node_modules/.bin/expo prebuild --no-install --platform ios
cd ios
pod install
xcodebuild -workspace b3inbox.xcworkspace -scheme b3inbox -configuration Release -destination 'generic/platform=iOS' -jobs 4 -allowProvisioningUpdates -archivePath "$out/b3inbox.xcarchive" DEVELOPMENT_TEAM="$team" CODE_SIGN_STYLE=Automatic archive
cat > "$out/export.plist" <<PLIST
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>export</string>
<key>signingStyle</key><string>automatic</string>
<key>teamID</key><string>$team</string>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$out/b3inbox.xcarchive" -exportPath "$out/export" -exportOptionsPlist "$out/export.plist" -allowProvisioningUpdates
ditto -x -k "$out/export/b3inbox.ipa" "$out/verify"
node ../../scripts/verify-mobile.mjs ios "$out/verify/Payload/b3inbox.app"
echo "Verified iOS and iPadOS export in $out/export"
