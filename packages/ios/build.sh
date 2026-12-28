#!/bin/bash
# Build the iPhone app as an unsigned .ipa. Needs only Xcode's iOS SDK: no simulator or
# device support download, Apple account or signing identity. See README.md.
# Usage: build.sh [version]   Without one, the version in Info.plist is used.
set -euo pipefail
cd "$(dirname "$0")"

name=PersonalAssistant
ipa="$PWD/dist/$name.ipa"
work=dist/build
app="$work/Payload/$name.app"
minimum=$(plutil -extract MinimumOSVersion raw Info.plist)

rm -rf "$work" "$ipa"
mkdir -p "$app"
xcrun --sdk iphoneos swiftc Sources/*.swift -target "arm64-apple-ios$minimum" \
  -swift-version 5 -parse-as-library -O -whole-module-optimization -module-name "$name" -o "$app/$name"
xcrun --sdk iphoneos strip -Sx "$app/$name"

xcrun actool Assets.xcassets --compile "$app" --platform iphoneos --minimum-deployment-target "$minimum" \
  --target-device iphone --target-device ipad --app-icon AppIcon \
  --output-partial-info-plist "$work/icons.plist" --warnings --errors >"$work/actool.log" || { cat "$work/actool.log"; exit 1; }

cp Info.plist "$app/Info.plist"
/usr/libexec/PlistBuddy -c "Merge $work/icons.plist" "$app/Info.plist" >/dev/null
# What Xcode records about the SDK; iOS reads it to decide compatibility behaviour.
sdk=$(xcrun --sdk iphoneos --show-sdk-version)
plutil -replace DTPlatformName -string iphoneos "$app/Info.plist"
plutil -replace DTPlatformVersion -string "$sdk" "$app/Info.plist"
plutil -replace DTSDKName -string "iphoneos$sdk" "$app/Info.plist"
plutil -replace DTSDKBuild -string "$(xcrun --sdk iphoneos --show-sdk-build-version)" "$app/Info.plist"
if [ $# -gt 0 ]; then plutil -replace CFBundleShortVersionString -string "$1" "$app/Info.plist"; fi
# UTC date and time as two numbers, so that every build is newer than the one before.
now=$(date -u +%y%m%d.%H%M%S)
plutil -replace CFBundleVersion -string "${now%.*}.$((10#${now#*.}))" "$app/Info.plist"
echo "Version $(plutil -extract CFBundleShortVersionString raw "$app/Info.plist"), build $(plutil -extract CFBundleVersion raw "$app/Info.plist")"
plutil -convert binary1 "$app/Info.plist"
printf 'APPL????' >"$app/PkgInfo"

(cd "$work" && zip -qry "$ipa" Payload)
echo "$ipa"
