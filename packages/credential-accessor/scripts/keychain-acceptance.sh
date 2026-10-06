#!/bin/bash
# Split-bundle (K2) Keychain acceptance. PERFORMS REAL KEYCHAIN OPERATIONS on one
# uniquely named test item only. Requires an existing local code-signing
# identity and a Node executable. Never locks the keychain, never changes default
# or search-list settings, never touches flight credentials. Run by explicit
# credential setup before installation, not by ordinary repository tests.
#
#   scripts/keychain-acceptance.sh --identity SHA1-or-name [--node PATH] [--keep-outputs]
#
# Proves, with an acceptance helper packaged like the production helper:
#   1. build A seeds and reads its own item through the full worker gate;
#   2. after an independently signed WORKER update, the SAME native binary
#      (unchanged cdhash) still reads without any prompt;
#   3. an unsealed edit, a differently signed (ad-hoc) worker, and a wrong worker
#      identifier are refused before any Keychain access;
#   4. a changed native build B (same identity, same path) is denied without a
#      prompt; the item is NOT reauthorized here (no OS authorization test);
#   5. cleanup by the ORIGINAL creator A runs from an EXIT trap even on failure.
set -euo pipefail

IDENTITY=""; NODE_ARG=""; KEEP_OUTPUTS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --identity) IDENTITY="${2:-}"; shift 2 ;;
    --node) NODE_ARG="${2:-}"; shift 2 ;;
    --keep-outputs) KEEP_OUTPUTS=1; shift ;;
    *) echo "usage: keychain-acceptance.sh --identity NAME [--node PATH] [--keep-outputs]" >&2; exit 2 ;;
  esac
done
[ -n "$IDENTITY" ] && [ "$IDENTITY" != "-" ] || { echo "a real signing identity is required (ad-hoc rejected)" >&2; exit 2; }

PACKAGE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TOKEN="run-$(date +%Y%m%d%H%M%S)-$RANDOM"
OUT_ROOT="${PA_NATIVE_TEST_DIR:-/tmp/pa-keychain-native-tests}"
mkdir -p "$OUT_ROOT"; chmod 700 "$OUT_ROOT"
OUT="$(mktemp -d "$OUT_ROOT/acceptance-XXXXXX")"
chmod 700 "$OUT"
HELPER_ID="com.personal-assistant.keychain-accessor.acceptance"
WORKER_ID="com.personal-assistant.credential-worker"
HELPER_APP="$OUT/AcceptanceHelper.app"
WORKER_APP="$OUT/PersonalAssistantWorker.app"
CORE=("$PACKAGE_DIR"/Sources/Core/*.swift)
SRC="$PACKAGE_DIR/Tests/KeychainAcceptance/main.swift"
STATUS=0
SEEDED=0
MIGRATION_TOKENS=()

say() { echo "acceptance: $*" >&2; }
fail() { say "$*"; exit 1; }

# Build test workers for the protocol compiled into the acceptance helper. The
# plist template is a packaging default and can lag a native protocol upgrade.
HELPER_PROTOCOL="$(sed -n 's/^    public static let version = \([0-9][0-9]*\)$/\1/p' "$PACKAGE_DIR/Sources/Core/BundleCheck.swift")"
case "$HELPER_PROTOCOL" in ''|*[!0-9]*) fail "cannot determine native accessor protocol" ;; esac
[ "$HELPER_PROTOCOL" -gt 0 ] || fail "invalid native accessor protocol"

NODE_EXEC=""
for candidate in "$NODE_ARG" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then NODE_EXEC="$candidate"; break; fi
done
[ -n "$NODE_EXEC" ] || fail "no Node executable found; pass --node PATH"
NODE_EXEC="$("$NODE_EXEC" -e 'process.stdout.write(require("fs").realpathSync(process.argv[1]))' -- "$NODE_EXEC")"

helper_exe() { printf '%s' "$HELPER_APP/Contents/MacOS/AcceptanceHelper"; }

# Cleanup always runs with the ORIGINAL creator build A, restored if replaced.
cleanup() {
  local code=$?
  trap - EXIT
  if [ "$SEEDED" = 1 ]; then
    restore_creator
    local result cleanup_code
    if result="$("$(helper_exe)" cleanup "$TOKEN" 2>/dev/null)"; then cleanup_code=0; else cleanup_code=$?; fi
    if { [ "$result" = cleaned ] && [ "$cleanup_code" = 0 ]; } || { [ "$result" = not-found ] && [ "$cleanup_code" = 3 ]; }; then
      # A second exact-item delete must observe absence. No worker or credential read.
      if result="$("$(helper_exe)" cleanup "$TOKEN" 2>/dev/null)"; then cleanup_code=0; else cleanup_code=$?; fi
      if [ "$result" = not-found ] && [ "$cleanup_code" = 3 ]; then say "test item removal verified by creator A"
      else KEEP_OUTPUTS=1; code=1; say "test item absence could not be verified; retained $OUT"; fi
    else
      KEEP_OUTPUTS=1; code=1
      say "WARNING: test item personal-assistant.acceptance.$TOKEN could not be removed; creator A retained at $(helper_exe) for cleanup $TOKEN"
    fi
  fi
  restore_creator
  for token in ${MIGRATION_TOKENS[@]+"${MIGRATION_TOKENS[@]}"}; do
    local migration_result migration_code
    if migration_result="$("$(helper_exe)" migration-cleanup "$token" 2>/dev/null)"; then migration_code=0; else migration_code=$?; fi
    if [ "$migration_result" = cleaned ] && [ "$migration_code" = 0 ]; then
      say "migration test items removed: $token"
    else
      KEEP_OUTPUTS=1; code=1; say "WARNING: migration test items could not be removed for $token; retained $OUT"
    fi
  done
  [ "$KEEP_OUTPUTS" = 1 ] || rm -rf "$OUT"
  exit "$code"
}
trap cleanup EXIT

restore_creator() {
  # Restore the entire original signed bundle; never re-sign our only cleanup key.
  if [ -d "$OUT/CreatorA.app" ]; then
    rm -rf "$HELPER_APP"
    cp -R "$OUT/CreatorA.app" "$HELPER_APP"
  fi
}

build_helper() {  # build_helper <copy-name> [swiftc flags]
  local copy="$1"; shift
  mkdir -p "$HELPER_APP/Contents/MacOS"
  xcrun swiftc -O -swift-version 5 -suppress-warnings -module-name KeychainAcceptance -framework Security "$@" \
    "${CORE[@]}" "$SRC" -o "$(helper_exe)"
  cat > "$HELPER_APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>AcceptanceHelper</string>
<key>CFBundleIdentifier</key><string>$HELPER_ID</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>AcceptanceHelper</string>
<key>CFBundleVersion</key><string>1</string>
<key>PAAccessorProtocolVersion</key><integer>$HELPER_PROTOCOL</integer>
</dict></plist>
EOF
  codesign --force --sign "$IDENTITY" --identifier "$HELPER_ID" --timestamp=none "$HELPER_APP"
  codesign --verify --strict --verbose=2 "$HELPER_APP"
  cp "$(helper_exe)" "$OUT/$copy"
}

build_worker() {  # build_worker <entry-contents> [identity] [identifier]
  local entry="$1" identity="${2:-$IDENTITY}" identifier="${3:-$WORKER_ID}"
  rm -rf "$WORKER_APP"
  mkdir -p "$WORKER_APP/Contents/MacOS" "$WORKER_APP/Contents/Resources/worker"
  cp "$NODE_EXEC" "$WORKER_APP/Contents/MacOS/node"
  cp "$PACKAGE_DIR/Worker-Info.plist.template" "$WORKER_APP/Contents/Info.plist"
  plutil -replace PAWorkerAccessorProtocolMinimum -integer "$HELPER_PROTOCOL" "$WORKER_APP/Contents/Info.plist"
  plutil -replace PAWorkerAccessorProtocolMaximum -integer "$HELPER_PROTOCOL" "$WORKER_APP/Contents/Info.plist"
  printf '%s\n' "$entry" > "$WORKER_APP/Contents/Resources/worker/entry.js"
  codesign --force --sign "$identity" --identifier "$identifier" --timestamp=none "$WORKER_APP"
}

cdhash_of() {
  local text line
  text="$(codesign -d -vvv "$1" 2>&1 || true)"
  while IFS= read -r line; do case "$line" in CDHash=*) printf '%s' "${line#CDHash=}"; return 0 ;; esac; done <<< "$text"
  return 1
}

expect() {  # expect <label> <expected> <command...>
  local label="$1" expected="$2"; shift 2
  local actual code expected_code
  case "$expected" in
    access-denied) expected_code=5 ;; not-found) expected_code=3 ;; accessor-invalid) expected_code=12 ;; conflict) expected_code=17 ;; authorization-incomplete) expected_code=21 ;; *) expected_code=0 ;;
  esac
  if actual="$("$@" 2>/dev/null)"; then code=0; else code=$?; fi
  if [ "$actual" = "$expected" ] && [ "$code" = "$expected_code" ]; then
    echo "PASS $label: $actual"
  else
    echo "FAIL $label: expected '$expected' (exit $expected_code), got '${actual:-<no output>}' (exit $code)"
    STATUS=1
  fi
}

say "token $TOKEN; outputs in $OUT"
build_helper helper-A
cp -R "$HELPER_APP" "$OUT/CreatorA.app"
build_worker "// worker v1"
expect "A validates its sibling worker"           "helper-valid" "$(helper_exe)" inspect
SEEDED=1
expect "A seeds"                                   "seeded"       "$(helper_exe)" seed "$TOKEN"
expect "A reads through the worker gate"           "readable"     "$(helper_exe)" read "$TOKEN"
HASH_BEFORE="$(cdhash_of "$HELPER_APP")"

build_worker "// worker v2 (independent update)"
expect "same native binary reads after worker update" "readable"  "$(helper_exe)" read "$TOKEN"
HASH_AFTER="$(cdhash_of "$HELPER_APP")"
if [ -n "$HASH_BEFORE" ] && [ "$HASH_BEFORE" = "$HASH_AFTER" ]; then echo "PASS native cdhash unchanged across worker update: $HASH_AFTER"
else echo "FAIL native cdhash changed or unreadable: '$HASH_BEFORE' -> '$HASH_AFTER'"; STATUS=1; fi

printf '%s\n' "// unsealed edit" > "$WORKER_APP/Contents/Resources/worker/entry.js"
expect "unsealed worker edit refused"              "accessor-invalid" "$(helper_exe)" read "$TOKEN"
build_worker "// worker v3" "-"
expect "differently signed (ad-hoc) worker refused" "accessor-invalid" "$(helper_exe)" read "$TOKEN"
build_worker "// worker v4" "$IDENTITY" "com.example.other-worker"
expect "wrong worker identifier refused"           "accessor-invalid" "$(helper_exe)" read "$TOKEN"
build_worker "// worker v5 (restored)"
expect "restored worker reads again"               "readable"     "$(helper_exe)" read "$TOKEN"

# Negative native signature and protocol checks use the same real-item gate.
cp -R "$HELPER_APP" "$OUT/AdhocHelper.app"
codesign --force --sign - --identifier "$HELPER_ID" "$OUT/AdhocHelper.app"
expect "ad-hoc native copy refused" "accessor-invalid" "$OUT/AdhocHelper.app/Contents/MacOS/AcceptanceHelper" read "$TOKEN"
plutil -replace PAWorkerAccessorProtocolMinimum -integer "$((HELPER_PROTOCOL + 1))" "$WORKER_APP/Contents/Info.plist"
plutil -replace PAWorkerAccessorProtocolMaximum -integer "$((HELPER_PROTOCOL + 1))" "$WORKER_APP/Contents/Info.plist"
codesign --force --sign "$IDENTITY" --identifier "$WORKER_ID" --timestamp=none "$WORKER_APP"
expect "incompatible worker protocol refused" "accessor-invalid" "$(helper_exe)" read "$TOKEN"
build_worker "// worker v6 (compatible again)"

# Changed native build at the SAME path, same identity: denied without a prompt.
build_helper helper-B -DACCEPTANCE_BUILD_B
cmp -s "$OUT/helper-A" "$OUT/helper-B" && fail "build B must differ from build A"
expect "changed native build denied without prompt" "access-denied" "$(helper_exe)" read "$TOKEN"
restore_creator
expect "original build restored and readable"      "readable"     "$(helper_exe)" read "$TOKEN"

# Real disposable migration through Operations.migrate and a separate child.
MIGRATION_TOKEN="m$(date +%y%m%d%H%M%S)$RANDOM"
MIGRATION_CONFLICT_TOKEN="c$(date +%y%m%d%H%M%S)$RANDOM"
MIGRATION_TOKENS+=("$MIGRATION_TOKEN" "$MIGRATION_CONFLICT_TOKEN")
expect "legacy disposable item seeded"             "seeded"       "$(helper_exe)" migration-seed "$MIGRATION_TOKEN"
expect "legacy item migrates and verifies fresh"   "enrolled"     "$(helper_exe)" migration-run "$MIGRATION_TOKEN"
expect "completed migration is idempotent"         "enrolled"     "$(helper_exe)" migration-run "$MIGRATION_TOKEN"
build_helper helper-B-migration -DACCEPTANCE_BUILD_B
expect "changed accessor cannot verify migrated item" "authorization-incomplete" "$(helper_exe)" migration-verify "$MIGRATION_TOKEN"
restore_creator
expect "conflicting disposable items seeded"       "seeded"       "$(helper_exe)" migration-conflict-seed "$MIGRATION_CONFLICT_TOKEN"
expect "conflicting records are preserved"         "conflict"     "$(helper_exe)" migration-run "$MIGRATION_CONFLICT_TOKEN"

exit "$STATUS"
