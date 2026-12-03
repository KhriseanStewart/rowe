#!/usr/bin/env bash
# Installs the latest Rowe release on macOS.
#   curl -fsSL https://raw.githubusercontent.com/KhriseanStewart/rowe/main/scripts/install.sh | bash
# Pin a version with ROWE_VERSION=1.2.0.
set -euo pipefail

REPO="KhriseanStewart/rowe"
APP="rowe.app"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This script installs the macOS app. On Windows, use scripts/install.ps1." >&2
  exit 1
fi

case "$(uname -m)" in
  arm64) ARCH="arm64" ;;
  x86_64) ARCH="x64" ;;
  *) echo "Unsupported Mac architecture: $(uname -m)" >&2; exit 1 ;;
esac

VERSION="${ROWE_VERSION:-}"
if [[ -z "$VERSION" ]]; then
  LATEST="$(curl -sSL "https://api.github.com/repos/${REPO}/releases/latest" || true)"
  VERSION="$(printf '%s' "$LATEST" \
    | sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' | head -n 1)"
fi
VERSION="${VERSION#v}"
if [[ -z "$VERSION" ]]; then
  echo "No Rowe release is published yet: https://github.com/${REPO}/releases" >&2
  echo "Push a version tag (for example v1.0.0) to build one, then run this again." >&2
  exit 1
fi

DMG="rowe-${VERSION}-${ARCH}.dmg"
URL="https://github.com/${REPO}/releases/download/v${VERSION}/${DMG}"
WORK="$(mktemp -d)"
MOUNT="${WORK}/mount"
cleanup() {
  hdiutil detach "$MOUNT" -quiet >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "Downloading Rowe ${VERSION} for ${ARCH}..."
curl -fL --progress-bar -o "${WORK}/${DMG}" "$URL"

mkdir -p "$MOUNT"
hdiutil attach "${WORK}/${DMG}" -nobrowse -quiet -mountpoint "$MOUNT"

DEST="/Applications"
if [[ ! -w "$DEST" ]]; then
  DEST="${HOME}/Applications"
  mkdir -p "$DEST"
fi

if pgrep -xq rowe; then
  echo "Quitting the running Rowe..."
  osascript -e 'quit app "rowe"' >/dev/null 2>&1 || true
  sleep 2
fi

rm -rf "${DEST:?}/${APP}"
cp -R "${MOUNT}/${APP}" "$DEST/"
# The app is not notarized yet, so clear the download quarantine flag.
xattr -dr com.apple.quarantine "${DEST}/${APP}" 2>/dev/null || true

echo "Installed Rowe ${VERSION} to ${DEST}/${APP}"
open "${DEST}/${APP}"
