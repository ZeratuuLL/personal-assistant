#!/bin/bash
# Build any checkout's iPhone app as a separate test app, installed beside the released one. See README.md.
# Usage: build-test.sh [checkout] [version]   By default this checkout and its own version.
# Pass the version the change is meant to be released as.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "${1:-$here/../..}" && pwd)
copy="$here/dist/test-app"  # the prepared sources stay here after the build
ipa="$here/dist/AssistantTest.ipa"

rm -rf "$copy" "$ipa"
mkdir -p "$copy"
rsync -a --exclude dist "$checkout/packages/ios/" "$copy/"

plist="$copy/Info.plist"
plutil -replace CFBundleIdentifier -string app.personalassistant.ios.test "$plist"
plutil -replace CFBundleDisplayName -string "Assistant Test" "$plist"
plutil -replace CFBundleName -string AssistantTest "$plist"
# UTC date and time as two numbers, so that every build is newer than the last, whatever the
# checkout. A build.sh that stamps its own build number does it the same way.
now=$(date -u +%y%m%d.%H%M%S)
plutil -replace CFBundleVersion -string "${now%.*}.$((10#${now#*.}))" "$plist"
cp "$here/test-icon.png" "$copy/Assets.xcassets/AppIcon.appiconset/icon.png"

bash "$copy/build.sh" ${2:+"$2"} >"$copy/build.log" || { cat "$copy/build.log"; exit 1; }
mv "$copy/dist/PersonalAssistant.ipa" "$ipa"
sleep 1  # a build started right after this one gets a later second, and so a higher number

built="$copy/dist/build/Payload/PersonalAssistant.app/Info.plist"
echo "$ipa"
echo "Bundle ID $(plutil -extract CFBundleIdentifier raw "$built")"
echo "Version $(plutil -extract CFBundleShortVersionString raw "$built"), build $(plutil -extract CFBundleVersion raw "$built")"
echo "Built from $(git -C "$checkout" rev-parse HEAD)"
if [ -n "$(git -C "$checkout" status --porcelain -- packages/ios)" ]; then echo "with uncommitted changes in packages/ios"; fi
