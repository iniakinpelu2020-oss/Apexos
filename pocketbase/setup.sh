#!/usr/bin/env bash
# Apex suite server bootstrap.
#
# Downloads PocketBase (if it is not here yet), applies the Apex migrations and
# starts the server on every network interface, so phones on the same hotspot
# can reach it at http://<your-lan-ip>:8090.
#
#   bash pocketbase/setup.sh
#
# Optional:
#   PB_VERSION=0.30.0   pin a PocketBase version
#   PORT=8090           use another port
set -euo pipefail

cd "$(dirname "$0")"

PORT="${PORT:-8090}"

if [ ! -x ./pocketbase ]; then
  echo "PocketBase is not here yet. Fetching the latest release…"

  tag="${PB_VERSION:-}"
  if [ -z "${tag}" ]; then
    tag="$(curl -fsSL https://api.github.com/repos/pocketbase/pocketbase/releases/latest \
      | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -n 1)"
  fi
  if [ -z "${tag}" ]; then
    echo "Could not read the latest version. Set PB_VERSION, for example: PB_VERSION=0.30.0 bash setup.sh" >&2
    exit 1
  fi

  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  case "${arch}" in
    x86_64 | amd64) arch="amd64" ;;
    aarch64 | arm64) arch="arm64" ;;
    armv7l) arch="armv7" ;;
  esac

  file="pocketbase_${tag}_${os}_${arch}.zip"
  echo "Downloading ${file}…"
  curl -fsSLO "https://github.com/pocketbase/pocketbase/releases/download/v${tag}/${file}"
  unzip -o "${file}" pocketbase >/dev/null
  rm -f "${file}"
  chmod +x ./pocketbase
fi

echo "Applying migrations…"
./pocketbase migrate up

lan=""
if command -v ipconfig >/dev/null 2>&1; then
  lan="$(ipconfig getifaddr en0 2>/dev/null || true)"
fi
if [ -z "${lan}" ] && command -v hostname >/dev/null 2>&1; then
  lan="$(hostname -I 2>/dev/null | awk '{print $1}')"
fi

echo
echo "This computer:  http://127.0.0.1:${PORT}"
if [ -n "${lan}" ]; then
  echo "Same network:   http://${lan}:${PORT}"
fi
echo "Dashboard:      http://127.0.0.1:${PORT}/_/"
echo "First admin:    ./pocketbase superuser create you@example.com 'a-long-password'"
echo
echo "Press Ctrl+C to stop the server."
echo

exec ./pocketbase serve --http="0.0.0.0:${PORT}"
