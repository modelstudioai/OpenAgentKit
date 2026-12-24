#!/bin/sh
set -eu

script_dir="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
run_dir="$(mktemp -d "${TMPDIR:-/tmp}/kit-model-market.XXXXXX")"
trap 'rm -rf "$run_dir"' EXIT
trap 'test -z "${market_pid:-}" || kill "$market_pid" 2>/dev/null || true; exit 130' INT TERM

app="$run_dir/OAKModelMarketDemo.app"
plist="$app/Contents/Info.plist"
executable="$app/Contents/MacOS/OAKModelMarketDemo"

mkdir -p "$app/Contents/MacOS"
plutil -create xml1 "$plist"
plutil -insert CFBundleIdentifier -string io.openagentkit.model-market-demo "$plist"
plutil -insert CFBundleName -string OAKModelMarketDemo "$plist"
plutil -insert CFBundleExecutable -string OAKModelMarketDemo "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
swiftc -parse-as-library "$script_dir/freefall-model-market.swift" -o "$executable"
codesign --force --options runtime --sign - "$app"
codesign --verify --strict "$app"
"$executable" "$@" &
market_pid=$!
wait "$market_pid"
