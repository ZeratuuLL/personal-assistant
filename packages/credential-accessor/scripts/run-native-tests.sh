#!/bin/bash
# Compile and run the pure/native tests. No Keychain access, UI, or browsers.
# Synthetic bundles inside the tests are ad-hoc signed with codesign only.
# Test binaries and scratch files live under /tmp/pa-keychain-native-tests
# (override with PA_NATIVE_TEST_DIR).
set -euo pipefail
PACKAGE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${PA_NATIVE_TEST_DIR:-/tmp/pa-keychain-native-tests}"
mkdir -p "$OUT"
chmod 700 "$OUT"
CORE=("$PACKAGE_DIR"/Sources/Core/*.swift)

echo "native tests: linting plist templates" >&2
plutil -lint "$PACKAGE_DIR/Info.plist.template" >/dev/null
plutil -lint "$PACKAGE_DIR/Worker-Info.plist.template" >/dev/null

echo "native tests: compiling helper executable (unbundled, link check only)" >&2
xcrun swiftc -swift-version 5 -suppress-warnings -module-name PersonalAssistantKeychainAccessor \
  -framework AppKit -framework Security \
  "${CORE[@]}" "$PACKAGE_DIR"/Sources/App/*.swift \
  -o "$OUT/PersonalAssistantKeychainAccessor-unbundled"

echo "native tests: compiling keychain acceptance tool (link check only, not run)" >&2
xcrun swiftc -swift-version 5 -suppress-warnings -module-name KeychainAcceptance \
  -framework Security \
  "${CORE[@]}" "$PACKAGE_DIR"/Tests/KeychainAcceptance/main.swift \
  -o "$OUT/keychain-acceptance-linkcheck"

echo "native tests: compiling test binary" >&2
xcrun swiftc -swift-version 5 -suppress-warnings -module-name HelperNativeTests \
  -framework Security \
  "${CORE[@]}" "$PACKAGE_DIR"/Tests/Support.swift "$PACKAGE_DIR"/Tests/main.swift \
  -o "$OUT/helper-native-tests"

echo "native tests: running" >&2
"$OUT/helper-native-tests"
