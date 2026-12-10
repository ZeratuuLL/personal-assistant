#!/bin/bash
# Build, sign, and optionally install the split bundles (revision K2):
#   PersonalAssistantKeychainAccessor.app   immutable native credential app
#   PersonalAssistantWorker.app   replaceable browser worker (own Node + entry.js)
#
# --install performs the INITIAL install of both bundles, or a ROUTINE worker-only
# update that leaves the installed accessor's bytes untouched. --upgrade-accessor is a
# deliberate native upgrade that may require OS reauthorization (authorize).
# Never touches the Keychain, trust settings, or signing identities. No Python.
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
usage: build-install.sh --worker DIR [--identity NAME] [--node PATH] [--output DIR]
                        [--install] [--upgrade-accessor] [--dev]

  --worker DIR      parent-built worker directory containing entry.js (required);
                    optional manifest.json: {"sources":["alaska"],"accessorProtocol":{"minimum":4,"maximum":4}}
  --identity NAME   code-signing identity name or SHA-1 (required unless --dev)
  --node PATH       Node executable to copy into the worker bundle; it must run when
                    copied alone (self-contained). Default is the first existing of
                    /opt/homebrew/bin/node, /usr/local/bin/node
  --output DIR      where to leave built bundles when not installing
  --install         initial install of both bundles, or routine worker-only update
  --upgrade-accessor  with --install: rebuild and replace the native accessor too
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
    --upgrade-accessor) UPGRADE=1; shift ;;
    --dev) DEV=1; shift ;;
    *) usage ;;
  esac
done

PACKAGE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ACCESSOR_ID="com.personal-assistant.keychain-accessor"
WORKER_ID="com.personal-assistant.credential-worker"
ACCESSOR_APP="PersonalAssistantKeychainAccessor.app"
WORKER_APP="PersonalAssistantWorker.app"
ACCESSOR_EXE="PersonalAssistantKeychainAccessor"
ACCESSOR_PROTOCOL=4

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
  if ! requirement="$(designated_requirement "$1")"; then
    [ "${3:-}" != "require-certificate" ] || fail "no designated requirement for $1"
    printf '%s\n' "ad-hoc"
    return 0
  fi
  if [ "${3:-}" = "require-certificate" ]; then
    case "$requirement" in *cdhash*) fail "ad-hoc (cdhash) signature refused for $1" ;; esac
    [ -n "$(leaf_hash "$requirement")" ] || fail "designated requirement lacks a certificate leaf for $1"
  fi
  printf '%s\n' "$requirement"
}

[ -n "$WORKER_DIR" ] || usage
[ -f "$WORKER_DIR/entry.js" ] || fail "worker directory must contain entry.js: $WORKER_DIR"
not_symlink "$WORKER_DIR/entry.js"
[ "$UPGRADE" = 0 ] || [ "$INSTALL" = 1 ] || fail "--upgrade-accessor requires --install"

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

# Worker manifest: declared sources and the accessor protocol range it supports.
SOURCES="alaska"; PROTO_MIN=4; PROTO_MAX=4
if [ -f "$WORKER_DIR/manifest.json" ]; then
  not_symlink "$WORKER_DIR/manifest.json"
  MANIFEST="$("$NODE_CANDIDATE" -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const sources = m.sources;
    const range = m.accessorProtocol || {};
    const min = range.minimum, max = range.maximum;
    if (!Array.isArray(sources) || !sources.length || sources.length > 32 || !sources.every(s => typeof s === "string" && /^[a-z0-9_-]{1,32}$/.test(s))) process.exit(3);
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) process.exit(3);
    process.stdout.write(sources.join(",") + " " + min + " " + max);' -- "$WORKER_DIR/manifest.json")" \
    || fail "worker manifest.json is malformed"
  SOURCES="${MANIFEST%% *}"; rest="${MANIFEST#* }"; PROTO_MIN="${rest%% *}"; PROTO_MAX="${rest#* }"
fi
IFS=',' read -r -a SOURCE_LIST <<< "$SOURCES"
for s in "${SOURCE_LIST[@]}"; do valid_name "$s" || fail "invalid source name in manifest: $s"; done
[ "$PROTO_MIN" -le "$ACCESSOR_PROTOCOL" ] && [ "$ACCESSOR_PROTOCOL" -le "$PROTO_MAX" ] \
  || fail "this accessor source is protocol $ACCESSOR_PROTOCOL; worker supports $PROTO_MIN..$PROTO_MAX"

# Decide the mode before staging anything.
MODE="build"
INSTALLED_ACCESSOR="$DEVICE_ROOT/$ACCESSOR_APP"
if [ "$INSTALL" = 1 ]; then
  for sensitive in "$HOME_DIR/Library" "$HOME_DIR/Library/Application Support" "$DEVICE_ROOT"; do
    if [ -e "$sensitive" ]; then not_symlink "$sensitive"; fi
  done
  if [ "$UPGRADE" = 1 ]; then MODE="upgrade"
  elif [ -e "$INSTALLED_ACCESSOR" ]; then MODE="routine"
  else MODE="initial"; fi
  mkdir -p "$DEVICE_ROOT"; chmod 700 "$DEVICE_ROOT"
  STAGE="$(mktemp -d "$DEVICE_ROOT/.staging.XXXXXX")"
else
  STAGE="$(mktemp -d "${TMPDIR:-/tmp}/pa-accessor-build.XXXXXX")"
fi
chmod 700 "$STAGE"
# This shell owns the runtime probe (stage_node). Every exit kills and reaps it
# before its staged files are removed. HUP, INT and TERM end the run: nothing
# after the interrupted step is started. While the probe's process ID is being
# recorded, a signal is only noted and takes effect once the ID is recorded.
PROBE_PID=""; PROBE_ARMING=0; CANCELLED=""
cleanup() {
  if [ -n "$PROBE_PID" ]; then
    kill -KILL "$PROBE_PID" 2>/dev/null || true
    wait "$PROBE_PID" 2>/dev/null || true
    PROBE_PID=""
  fi
  rm -rf "$STAGE"
}
cancel() { CANCELLED="$1"; [ "$PROBE_ARMING" = 1 ] || exit "$1"; }
trap cleanup EXIT
trap 'cancel 129' HUP
trap 'cancel 130' INT
trap 'cancel 143' TERM
say "mode: $MODE"

INSTALLED_LEAF=""; INSTALLED_PROTOCOL=""
if [ "$MODE" = "routine" ]; then
  # Inspect the installed accessor; never rebuild or touch its bytes.
  not_symlink "$INSTALLED_ACCESSOR"
  ACCESSOR_REQ="$(verify_signed "$INSTALLED_ACCESSOR" "$ACCESSOR_ID" require-certificate)"
  INSTALLED_LEAF="$(leaf_hash "$ACCESSOR_REQ")"
  INSTALLED_PROTOCOL="$(plutil -extract PAAccessorProtocolVersion raw -o - "$INSTALLED_ACCESSOR/Contents/Info.plist" 2>/dev/null || true)"
  case "$INSTALLED_PROTOCOL" in ''|*[!0-9]*) fail "installed accessor declares no protocol version; use --upgrade-accessor deliberately" ;; esac
  [ "$PROTO_MIN" -le "$INSTALLED_PROTOCOL" ] && [ "$INSTALLED_PROTOCOL" -le "$PROTO_MAX" ] \
    || fail "installed accessor is protocol $INSTALLED_PROTOCOL; this worker supports $PROTO_MIN..$PROTO_MAX (use --upgrade-accessor deliberately)"
  say "installed accessor kept: protocol $INSTALLED_PROTOCOL, leaf $INSTALLED_LEAF"
fi

build_accessor() {
  local app="$STAGE/$ACCESSOR_APP"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  say "compiling accessor"
  xcrun swiftc -O -swift-version 5 -module-name PersonalAssistantKeychainAccessor \
    -framework AppKit -framework Security \
    "$PACKAGE_DIR"/Sources/Core/*.swift "$PACKAGE_DIR"/Sources/App/*.swift \
    -o "$app/Contents/MacOS/$ACCESSOR_EXE"
  cp "$PACKAGE_DIR/Info.plist.template" "$app/Contents/Info.plist"
  plutil -lint "$app/Contents/Info.plist" >/dev/null
  say "signing accessor as '$IDENTITY'"
  codesign --force --sign "$IDENTITY" --identifier "$ACCESSOR_ID" --timestamp=none "$app"
  ACCESSOR_REQ="$(verify_signed "$app" "$ACCESSOR_ID" "$REQUIRE_CERT")"
  say "accessor $ACCESSOR_REQ"
}

# The worker bundle carries only the Node executable. Copy it to its place in the
# staged bundle and run it there with an empty environment, before anything is
# signed or installed: a Node that needs libraries beside its original location
# cannot start from the bundle. The probe is killed after 10 seconds. It is a
# child of this shell (see cleanup above). Standard error is discarded for the
# whole step, so neither the loader's message nor the shell's notice about the
# dead probe reaches the caller. build_worker packages these same staged bytes.
stage_node() {
  local node="$STAGE/$WORKER_APP/Contents/MacOS/node" waited=0 status=0
  mkdir -p "$STAGE/$WORKER_APP/Contents/MacOS"
  cp "$NODE_EXEC" "$node"
  chmod 755 "$node"
  {
    PROBE_ARMING=1
    /usr/bin/env -i "$node" -e 'process.exit(0)' </dev/null >/dev/null &
    PROBE_PID=$!
    PROBE_ARMING=0
    [ -z "$CANCELLED" ] || exit "$CANCELLED"
    while kill -0 "$PROBE_PID"; do
      if [ "$waited" -ge 50 ]; then kill -KILL "$PROBE_PID" || true; break; fi
      sleep 0.2
      waited=$((waited + 1))
    done
    wait "$PROBE_PID" || status=$?
    PROBE_PID=""
  } 2>/dev/null
  [ "$status" = 0 ] \
    || fail "the Node copied from $NODE_EXEC does not run on its own inside the worker bundle; pass --node PATH to a self-contained Node executable. Nothing was signed or installed."
}

build_worker() {
  local app="$STAGE/$WORKER_APP"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/worker"
  say "packaging worker (node: $NODE_EXEC; sources: $SOURCES; accessor protocol $PROTO_MIN..$PROTO_MAX)"
  [ -f "$app/Contents/MacOS/node" ] && [ ! -L "$app/Contents/MacOS/node" ] || fail "staged worker Node is missing"
  cp "$PACKAGE_DIR/Worker-Info.plist.template" "$app/Contents/Info.plist"
  plutil -replace PAWorkerAccessorProtocolMinimum -integer "$PROTO_MIN" "$app/Contents/Info.plist"
  plutil -replace PAWorkerAccessorProtocolMaximum -integer "$PROTO_MAX" "$app/Contents/Info.plist"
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

stage_node

ACCESSOR_REQ=""; WORKER_REQ=""
case "$MODE" in
  build|initial|upgrade) build_accessor; build_worker ;;
  routine) build_worker ;;
esac

# Both bundles must be signed by the same certificate.
if [ "$INSTALL" = 1 ]; then
  accessor_leaf="${INSTALLED_LEAF:-$(leaf_hash "$ACCESSOR_REQ")}"
  worker_leaf="$(leaf_hash "$WORKER_REQ")"
  [ -n "$accessor_leaf" ] && [ "$accessor_leaf" = "$worker_leaf" ] \
    || fail "worker signer ($worker_leaf) differs from accessor signer ($accessor_leaf)"
fi

# No backup is kept: a bad bundle is replaced by installing again from a fixed checkout.
install_bundle() {  # install_bundle <staged> <target>
  local staged="$1" target="$2"
  if [ -e "$target" ]; then
    not_symlink "$target"
    rm -rf "$target" || return 1
    [ ! -e "$target" ] || return 1
  fi
  mv "$staged" "$target"
}

case "$MODE" in
  build)
    [ -n "$OUTPUT_DIR" ] || OUTPUT_DIR="$PACKAGE_DIR/.build"
    mkdir -p "$OUTPUT_DIR"
    rm -rf "$OUTPUT_DIR/$ACCESSOR_APP" "$OUTPUT_DIR/$WORKER_APP"
    mv "$STAGE/$ACCESSOR_APP" "$OUTPUT_DIR/$ACCESSOR_APP"
    mv "$STAGE/$WORKER_APP" "$OUTPUT_DIR/$WORKER_APP"
    say "built (not installed) $OUTPUT_DIR/$ACCESSOR_APP and $OUTPUT_DIR/$WORKER_APP"
    ;;
  routine)
    install_bundle "$STAGE/$WORKER_APP" "$DEVICE_ROOT/$WORKER_APP" || fail "could not install the worker bundle"
    say "installed $DEVICE_ROOT/$WORKER_APP; accessor untouched"
    ;;
  initial|upgrade)
    install_bundle "$STAGE/$ACCESSOR_APP" "$DEVICE_ROOT/$ACCESSOR_APP" || fail "could not install the accessor bundle"
    install_bundle "$STAGE/$WORKER_APP" "$DEVICE_ROOT/$WORKER_APP" || fail "could not install the worker bundle"
    say "installed $DEVICE_ROOT/$ACCESSOR_APP and $DEVICE_ROOT/$WORKER_APP"
    if [ "$MODE" = "upgrade" ]; then
      say "native accessor replaced: macOS will require migration; run 'migrate SOURCE PROFILE' for each enrolled profile"
    fi
    ;;
esac
