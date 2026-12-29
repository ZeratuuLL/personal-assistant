#!/bin/bash
# Compile the Foundation-only sources with their checks as a macOS program and run it.
set -euo pipefail
cd "$(dirname "$0")"
# Without this on the message box the app never asks for or finds a position, and nothing else fails.
grep -A 1 'TextField(running ?' Sources/ChatView.swift | grep -q '^ *\.findsLocation(for: draft\.text)$' ||
  { echo "FAILED: the message box in ChatView.swift must have .findsLocation(for: draft.text)"; exit 1; }
mkdir -p dist
xcrun swiftc -swift-version 5 Sources/API.swift Sources/Draft.swift Sources/LiveTurn.swift Sources/Location.swift Sources/Markdown.swift Sources/PictureCoder.swift Sources/Reminder.swift Sources/Voice.swift Tests/main.swift -o dist/checks
dist/checks
