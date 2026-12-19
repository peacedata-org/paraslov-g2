#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# By default only local simulation is reachable. LAN access requires two explicit IPv4s.
if [[ -n ${LAB_HOST:-} || -n ${LAB_PHONE:-} ]]; then
  for ip in "${LAB_HOST:-}" "${LAB_PHONE:-}"; do
    if [[ ! $ip =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) && $ip != 127.0.0.1 ]] || [[ ! $ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
      echo 'Set LAB_HOST and LAB_PHONE to private IPv4 addresses.' >&2; exit 1
    fi
  done
fi
bun run package:lab
(cd lab/raycaster && bun run package:even)
mkdir -p .pi/aad/qr
for name in lab foldwake; do
  port=5173; if [[ $name == foldwake ]]; then port=5174; fi
  url="http://${LAB_HOST:-127.0.0.1}:$port/"
  echo "$name: $url"
  if command -v qrencode >/dev/null; then
    qrencode -s 12 -m 4 -o ".pi/aad/qr/$name.png" "$url"
  else
    bun run evenhub qr --url "$url"
  fi
done

child=''
forwarded=''
cleanup() {
  if [[ -n $child ]]; then kill "$child" 2>/dev/null || true; fi
  if [[ -n $forwarded ]]; then
    adb -s "$LAB_SERIAL" reverse --remove tcp:17832 >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 0' INT TERM
bun scripts/serve.ts &
child=$!
if [[ -n ${LAB_SERIAL:-} ]]; then
  if adb -s "$LAB_SERIAL" reverse --no-rebind tcp:17832 tcp:17832; then
    forwarded=yes
    echo 'ADB reverse :17832 enabled for fixture traffic only.'
  else
    echo 'ADB reverse unavailable; other tests are independent.' >&2
  fi
fi
wait "$child"
