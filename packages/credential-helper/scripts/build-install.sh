#!/bin/bash
# Build, sign, and optionally install the split bundles (revision K2):
#   PersonalAssistantHelper.app   immutable native credential app
#   PersonalAssistantWorker.app   replaceable browser worker (own Node + entry.js)
#
# --install performs the INITIAL install of both bundles, or a ROUTINE worker-only
# update that leaves the installed helper's bytes untouched. --upgrade-helper is a
# deliberate native upgrade that may require OS reauthorization (authorize).
# Never touches the Keychain, trust settings, or signing identities. No Python.
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: build-install.sh --worker DIR [--identity NAME] [--node PATH] [--output DIR]
                        [--install] [--upgrade-helper] [--dev]

  --worker DIR      parent-built worker directory containing entry.js (required);
                    optional manifest.json: {"sources":["alaska"],"helperProtocol":{"minimum":1,"maximum":1}}
  --identity NAME   code-signing identity name or SHA-1 (required unless --dev)
  --node PATH       Node executable to copy into the worker bundle; default is the
                    first existing of /opt/homebrew/bin/node, /usr/local/bin/node
  --output DIR      where to leave built bundles when not installing
  --install         initial install of both bundles, or routine worker-only update
  --upgrade-helper  with --install: rebuild and replace the native helper too
  --dev             permit ad-hoc signing for a local, non-installed build
EOF
  exit 2
}

WORKER_DIR=""; IDENTITY=""; NODE_ARG=""; OUTPUT_DIR=""; INSTALL=0; UPGRADE=0; DEV=0
while [ $# -gt 0 ]; do
  case "$1" in
    --worker) WORKER_DIR="${2:-}"; shift 2 ;;
    --identity) IDENTITY="${2:-}"; shift 2 ;;
    --node) NODE_ARG="${2:-}"; shift 2 ;;
    --output) OUTPUT_DIR="${2:-}"; shift 2 ;;
    --install) INSTALL=1; shift ;;
    --upgrade-helper) UPGRADE=1; shift ;;
    --dev) DEV=1; shift ;;
    *) usage ;;
  esac
done

PACKAGE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
HELPER_ID="com.personal-assistant.credential-helper"
WORKER_ID="com.personal-assistant.credential-worker"
HELPER_APP="PersonalAssistantHelper.app"
WORKER_APP="PersonalAssistantWorker.app"
HELPER_EXE="PersonalAssistantHelper"
HELPER_PROTOCOL=2

fail() { echo "build-install: $*" >&2; exit 1; }
say() { echo "build-install: $*" >&2; }
not_symlink() { [ ! -L "$1" ] || fail "refusing symlinked path: $1"; }
single_line_absolute() {
  case "$1" in /*) ;; *) return 1 ;; esac
  case "$1" in *$'\n'*|*$'\r'*|*"/../"*|*"/./"*|*/..) return 1 ;; esac
  [ "$(printf '%s' "$1" | LC_ALL=C tr -d '[:print:]' | wc -c)" -eq 0 ]
}
valid_name() { case "$1" in ''|*[!a-z0-9_-]*) return 1 ;; esac; [ "${#1}" -le 32 ]; }

# codesign writes its report to stderr on some versions; read both streams and
# scan lines in-process so no grep in a pipe can trip pipefail.
designated_requirement() {
  local text line
  text="$(codesign -d -r- "$1" 2>&1 || true)"
  while IFS= read -r line; do
    case "$line" in designated*) printf '%s\n' "${line#designated => }"; return 0 ;; esac
  done <<< "$text"
  return 1
}
leaf_hash() {  # from a designated requirement; empty when not certificate-based
  local rest="${1#*certificate leaf = H\"}"
  [ "$rest" != "$1" ] || { printf ''; return 0; }
  printf '%s' "${rest%%\"*}"
}
identifier_of() {
  local text line
  text="$(codesign -d -vv "$1" 2>&1 || true)"
  while IFS= read -r line; do
    case "$line" in Identifier=*) printf '%s\n' "${line#Identifier=}"; return 0 ;; esac
  done <<< "$text"
  return 1
}
verify_signed() {  # verify_signed <bundle> <identifier> [require-certificate]
  codesign --verify --strict --deep --verbose=2 "$1" 2>/dev/null || fail "signature invalid: $1"
  [ "$(identifier_of "$1")" = "$2" ] || fail "identifier mismatch for $1 (expected $2)"
  local requirement
  requirement="$(designated_requirement "$1")" || fail "no designated requirement for $1"
  if [ "${3:-}" = "require-certificate" ]; then
    case "$requirement" in *cdhash*) fail "ad-hoc (cdhash) signature refused for $1" ;; esac
    [ -n "$(leaf_hash "$requirement")" ] || fail "designated requirement lacks a certificate leaf for $1"
  fi
  printf '%s\n' "$requirement"
}

[ -n "$WORKER_DIR" ] || usage
[ -f "$WORKER_DIR/entry.js" ] || fail "worker directory must contain entry.js: $WORKER_DIR"
not_symlink "$WORKER_DIR/entry.js"
[ "$UPGRADE" = 0 ] || [ "$INSTALL" = 1 ] || fail "--upgrade-helper requires --install"

REQUIRE_CERT=""
if [ "$INSTALL" = 1 ]; then
  [ -n "$IDENTITY" ] && [ "$IDENTITY" != "-" ] || fail "--install requires a real signing identity (ad-hoc rejected)"
  REQUIRE_CERT="require-certificate"
elif [ -z "$IDENTITY" ]; then
  if [ "$DEV" = 1 ]; then IDENTITY="-"; else fail "provide --identity, or --dev for an ad-hoc development build"; fi
fi

# A fixed candidate Node resolves paths and is the default worker executable.
NODE_CANDIDATE=""
for candidate in "$NODE_ARG" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [ -x "$candidate" ]; then NODE_CANDIDATE="$candidate"; break; fi
done
[ -n "$NODE_CANDIDATE" ] || fail "no executable Node found; provide --node PATH"
NODE_SOURCE="${NODE_ARG:-$NODE_CANDIDATE}"
[ -e "$NODE_SOURCE" ] || fail "Node executable not found: $NODE_SOURCE"
NODE_EXEC="$("$NODE_CANDIDATE" -e 'process.stdout.write(require("fs").realpathSync(process.argv[1]))' -- "$NODE_SOURCE")" \
  || fail "could not resolve the real path of $NODE_SOURCE"
single_line_absolute "$NODE_EXEC" || fail "resolved Node path is not a clean absolute path"
[ -f "$NODE_EXEC" ] && [ -x "$NODE_EXEC" ] && [ ! -L "$NODE_EXEC" ] || fail "Node is not a regular executable: $NODE_EXEC"

HOME_DIR="$("$NODE_CANDIDATE" -e 'process.stdout.write(require("os").userInfo().homedir)')" || fail "could not resolve the home directory"
single_line_absolute "$HOME_DIR" || fail "home directory is not a clean absolute path"
[ -d "$HOME_DIR" ] || fail "home directory does not exist: $HOME_DIR"
DEVICE_ROOT="$HOME_DIR/Library/Application Support/Personal Assistant"

# Worker manifest: declared sources and the helper protocol range it supports.
SOURCES="alaska"; PROTO_MIN=1; PROTO_MAX=1
if [ -f "$WORKER_DIR/manifest.json" ]; then
  not_symlink "$WORKER_DIR/manifest.json"
  MANIFEST="$("$NODE_CANDIDATE" -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const sources = m.sources;
    const range = m.helperProtocol || {};
    const min = range.minimum, max = range.maximum;
    if (!Array.isArray(sources) || !sources.length || sources.length > 32 || !sources.every(s => typeof s === "string" && /^[a-z0-9_-]{1,32}$/.test(s))) process.exit(3);
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) process.exit(3);
    process.stdout.write(sources.join(",") + " " + min + " " + max);' -- "$WORKER_DIR/manifest.json")" \
    || fail "worker manifest.json is malformed"
  SOURCES="${MANIFEST%% *}"; rest="${MANIFEST#* }"; PROTO_MIN="${rest%% *}"; PROTO_MAX="${rest#* }"
fi
IFS=',' read -r -a SOURCE_LIST <<< "$SOURCES"
for s in "${SOURCE_LIST[@]}"; do valid_name "$s" || fail "invalid source name in manifest: $s"; done
[ "$PROTO_MIN" -le "$HELPER_PROTOCOL" ] && [ "$HELPER_PROTOCOL" -le "$PROTO_MAX" ] \
  || fail "this helper source is protocol $HELPER_PROTOCOL; worker supports $PROTO_MIN..$PROTO_MAX"

# Decide the mode before staging anything.
MODE="build"
INSTALLED_HELPER="$DEVICE_ROOT/$HELPER_APP"
if [ "$INSTALL" = 1 ]; then
  for sensitive in "$HOME_DIR/Library" "$HOME_DIR/Library/Application Support" "$DEVICE_ROOT"; do
    if [ -e "$sensitive" ]; then not_symlink "$sensitive"; fi
  done
  if [ "$UPGRADE" = 1 ]; then MODE="upgrade"
  elif [ -e "$INSTALLED_HELPER" ]; then MODE="routine"
  else MODE="initial"; fi
  mkdir -p "$DEVICE_ROOT"; chmod 700 "$DEVICE_ROOT"
  STAGE="$(mktemp -d "$DEVICE_ROOT/.staging.XXXXXX")"
else
  STAGE="$(mktemp -d "${TMPDIR:-/tmp}/pa-helper-build.XXXXXX")"
fi
chmod 700 "$STAGE"
trap 'rm -rf "$STAGE"' EXIT
say "mode: $MODE"

INSTALLED_LEAF=""; INSTALLED_PROTOCOL=""
if [ "$MODE" = "routine" ]; then
  # Inspect the installed helper; never rebuild or touch its bytes.
  not_symlink "$INSTALLED_HELPER"
  HELPER_REQ="$(verify_signed "$INSTALLED_HELPER" "$HELPER_ID" require-certificate)"
  INSTALLED_LEAF="$(leaf_hash "$HELPER_REQ")"
  INSTALLED_PROTOCOL="$(plutil -extract PAHelperProtocolVersion raw -o - "$INSTALLED_HELPER/Contents/Info.plist" 2>/dev/null || true)"
  case "$INSTALLED_PROTOCOL" in ''|*[!0-9]*) fail "installed helper declares no protocol version; use --upgrade-helper deliberately" ;; esac
  [ "$PROTO_MIN" -le "$INSTALLED_PROTOCOL" ] && [ "$INSTALLED_PROTOCOL" -le "$PROTO_MAX" ] \
    || fail "installed helper is protocol $INSTALLED_PROTOCOL; this worker supports $PROTO_MIN..$PROTO_MAX (use --upgrade-helper deliberately)"
  say "installed helper kept: protocol $INSTALLED_PROTOCOL, leaf $INSTALLED_LEAF"
fi

build_helper() {
  local app="$STAGE/$HELPER_APP"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  say "compiling helper"
  xcrun swiftc -O -swift-version 5 -module-name PersonalAssistantHelper \
    -framework AppKit -framework Security \
    "$PACKAGE_DIR"/Sources/Core/*.swift "$PACKAGE_DIR"/Sources/App/*.swift \
    -o "$app/Contents/MacOS/$HELPER_EXE"
  cp "$PACKAGE_DIR/Info.plist.template" "$app/Contents/Info.plist"
  plutil -lint "$app/Contents/Info.plist" >/dev/null
  say "signing helper as '$IDENTITY'"
  codesign --force --sign "$IDENTITY" --identifier "$HELPER_ID" --timestamp=none "$app"
  HELPER_REQ="$(verify_signed "$app" "$HELPER_ID" "$REQUIRE_CERT")"
  say "helper $HELPER_REQ"
}

build_worker() {
  local app="$STAGE/$WORKER_APP"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/worker"
  say "packaging worker (node: $NODE_EXEC; sources: $SOURCES; helper protocol $PROTO_MIN..$PROTO_MAX)"
  cp "$NODE_EXEC" "$app/Contents/MacOS/node"
  chmod 755 "$app/Contents/MacOS/node"
  cp "$PACKAGE_DIR/Worker-Info.plist.template" "$app/Contents/Info.plist"
  plutil -replace PAWorkerProtocolMinimum -integer "$PROTO_MIN" "$app/Contents/Info.plist"
  plutil -replace PAWorkerProtocolMaximum -integer "$PROTO_MAX" "$app/Contents/Info.plist"
  local json="["; local first=1
  for s in "${SOURCE_LIST[@]}"; do
    if [ "$first" = 1 ]; then first=0; else json="$json,"; fi
    json="$json\"$s\""
  done
  json="$json]"
  plutil -replace PAWorkerSources -json "$json" "$app/Contents/Info.plist"
  plutil -lint "$app/Contents/Info.plist" >/dev/null
  cp -R "$WORKER_DIR"/. "$app/Contents/Resources/worker/"
  # Preserve public capability metadata inside the signed worker resources.
  [ -f "$app/Contents/Resources/worker/entry.js" ] || fail "packaged worker lost entry.js"
  local links
  links="$(find "$app" -type l -print -quit)"
  [ -z "$links" ] || fail "packaged worker contains symlinks; refusing to seal them: $links"
  say "signing worker as '$IDENTITY'"
  codesign --force --sign "$IDENTITY" --identifier "$WORKER_ID" --timestamp=none "$app"
  WORKER_REQ="$(verify_signed "$app" "$WORKER_ID" "$REQUIRE_CERT")"
  say "worker $WORKER_REQ"
}

HELPER_REQ=""; WORKER_REQ=""
case "$MODE" in
  build|initial|upgrade) build_helper; build_worker ;;
  routine) build_worker ;;
esac

# Both bundles must be signed by the same certificate.
if [ "$INSTALL" = 1 ]; then
  helper_leaf="${INSTALLED_LEAF:-$(leaf_hash "$HELPER_REQ")}"
  worker_leaf="$(leaf_hash "$WORKER_REQ")"
  [ -n "$helper_leaf" ] && [ "$helper_leaf" = "$worker_leaf" ] \
    || fail "worker signer ($worker_leaf) differs from helper signer ($helper_leaf)"
fi

install_bundle() {  # install_bundle <staged> <target> ; sets LAST_BACKUP
  local staged="$1" target="$2" backup=""
  if [ -e "$target" ]; then
    not_symlink "$target"
    backup="$target.backup-$(date +%Y%m%d%H%M%S)-$$"
    mv "$target" "$backup"
    say "previous bundle preserved at $backup"
  fi
  if ! mv "$staged" "$target"; then
    if [ -n "$backup" ] && [ -e "$backup" ] && [ ! -e "$target" ]; then
      mv "$backup" "$target" && say "install failed; previous bundle restored"
    fi
    return 1
  fi
  LAST_BACKUP="$backup"
  return 0
}

LAST_BACKUP=""
case "$MODE" in
  build)
    [ -n "$OUTPUT_DIR" ] || OUTPUT_DIR="$PACKAGE_DIR/.build"
    mkdir -p "$OUTPUT_DIR"
    rm -rf "$OUTPUT_DIR/$HELPER_APP" "$OUTPUT_DIR/$WORKER_APP"
    mv "$STAGE/$HELPER_APP" "$OUTPUT_DIR/$HELPER_APP"
    mv "$STAGE/$WORKER_APP" "$OUTPUT_DIR/$WORKER_APP"
    say "built (not installed) $OUTPUT_DIR/$HELPER_APP and $OUTPUT_DIR/$WORKER_APP"
    ;;
  routine)
    install_bundle "$STAGE/$WORKER_APP" "$DEVICE_ROOT/$WORKER_APP" || fail "could not install the worker bundle"
    say "installed $DEVICE_ROOT/$WORKER_APP; helper untouched"
    ;;
  initial|upgrade)
    install_bundle "$STAGE/$HELPER_APP" "$DEVICE_ROOT/$HELPER_APP" || fail "could not install the helper bundle"
    HELPER_BACKUP="$LAST_BACKUP"
    if ! install_bundle "$STAGE/$WORKER_APP" "$DEVICE_ROOT/$WORKER_APP"; then
      # Roll the helper back too so the installed pair stays consistent.
      if [ -n "$HELPER_BACKUP" ] && [ -e "$HELPER_BACKUP" ]; then
        rm -rf "$DEVICE_ROOT/$HELPER_APP"
        mv "$HELPER_BACKUP" "$DEVICE_ROOT/$HELPER_APP" && say "helper restored after worker install failure"
      else
        rm -rf "$DEVICE_ROOT/$HELPER_APP"
      fi
      fail "could not install the worker bundle"
    fi
    say "installed $DEVICE_ROOT/$HELPER_APP and $DEVICE_ROOT/$WORKER_APP"
    if [ "$MODE" = "upgrade" ]; then
      say "native helper replaced: macOS will require reauthorization; run 'authorize SOURCE PROFILE' for each enrolled profile"
    fi
    ;;
esac
