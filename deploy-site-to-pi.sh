#!/usr/bin/env bash
# Publish the full MDI site (root pages, built into public/) to the Raspberry Pi that serves
# milliondollaridea.online. Same layout and rollback copy as simple-site/deploy-to-pi.sh.
# Usage (from the repository root, with Tailscale connected): ./deploy-site-to-pi.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE_ID="$(date +%Y%m%d-%H%M%S)"
REMOTE_HOST="${MDI_PI_SSH_TARGET:-leosandal@raspberrypi}"
ARCHIVE="mdi-full-site-${RELEASE_ID}.tgz"
TEMP_DIR="$(mktemp -d)"
REMOTE_ARCHIVE="/tmp/${ARCHIVE}"
cleanup() { rm -rf "$TEMP_DIR"; }
trap cleanup EXIT

python3 "$ROOT/build_public.py"
test -s "$ROOT/public/index.html"
test -s "$ROOT/public/relay-film.mp4"
test -d "$ROOT/public/relay-screens"
# Never ship secrets or local-only files.
if find "$ROOT/public" \( -name '.env*' -o -name '*service-account*' -o -name '*.key' \) | grep -q .; then
  echo "Refusing to publish: a secret-looking file is in public/." >&2
  exit 1
fi
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$TEMP_DIR/$ARCHIVE" -C "$ROOT" public
scp "$TEMP_DIR/$ARCHIVE" "$REMOTE_HOST:$REMOTE_ARCHIVE"
ssh "$REMOTE_HOST" bash -s -- "$RELEASE_ID" "$REMOTE_ARCHIVE" <<'REMOTE'
set -euo pipefail
release_id="$1"
archive="$2"
base=/home/leosandal/mdi-site
release="$base/releases/$release_id"
mkdir -p "$release" "$base/public"
tar -xzf "$archive" -C "$release"
test -s "$release/public/index.html"
cp -a "$base/public" "$base/public.backup-$release_id"
rsync -a --delete "$release/public/" "$base/public/"
for path in / /events.html /founder-connect.html /pre-register.html /terms.html /privacy.html /refunds.html /contact.html /login.html /my-tickets.html /relay-screens/01-work.svg; do
  curl -fsS -o /dev/null "http://127.0.0.1:8080$path" || { echo "Route check failed: $path (rolling back)"; rsync -a --delete "$base/public.backup-$release_id/" "$base/public/"; exit 1; }
done
curl -fsS -r 0-1023 -o /dev/null "http://127.0.0.1:8080/relay-film.mp4"
rm -f "$archive"
printf 'Published full MDI site release %s; routes are responding. Rollback copy: %s\n' "$release_id" "$base/public.backup-$release_id"
REMOTE
