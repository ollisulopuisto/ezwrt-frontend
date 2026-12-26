#!/bin/sh
# Builds the firmware for a model with OpenWrt's own Image Builder, in Docker.
#
#   sh family-router/build-image.sh <target> <profile> [card folder]
#   sh family-router/build-image.sh ath79/generic tplink_archer-c7-v2
#
# With a card folder from make-card.mjs, it builds the first image for that one
# router. Without, it builds an update for every router of the model, and signs
# it. Upload everything in releases/<profile>/ to UPDATE_URL.
#
# Routers install it within a week, each on its own day. RELEASED=0 makes all of
# them do it the next night, for an urgent hole.
#
# keys/update.key signs updates. Whoever has it controls every router sold, and
# without it no router can ever be updated again. Keep a copy offline.
set -e
OPENWRT=${OPENWRT:-25.12.7}
VERSION=${VERSION:-$(date -u +%y%m%d%H)}
PACKAGES="uhttpd uhttpd-mod-ubus rpcd ip-bridge jshn usign adblock ca-bundle libustream-mbedtls $PACKAGES"
[ $# -ge 2 ] || { sed -n '2,16s/^# \{0,1\}//p' "$0"; exit 1; }
target=$1 profile=$2 card=$3
[ -n "$UPDATE_URL" ] || { echo "Set UPDATE_URL to the folder on the web that will hold the updates." >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd); keys=${KEYS:-$PWD/keys}
[ -z "$card" ] || [ -r "$card/files/etc/family/card" ] || { echo "No card in $card" >&2; exit 1; }
out=${card:-releases/$profile}; mkdir -p "$out" "$keys"; chmod 700 "$keys"; out=$(cd "$out" && pwd)

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir "$work/files" "$work/out"; cp -R "$here/files/." "$work/files/"
[ -z "$card" ] || cp -R "$card/files/." "$work/files/"
[ -z "$EXTRA_FILES" ] || cp -R "$EXTRA_FILES/." "$work/files/"
mkdir -p "$work/files/usr/share/family-router"
printf '%s\n' "$VERSION" >"$work/files/usr/share/family-router/version"
printf '%s\n' "${UPDATE_URL%/}" >"$work/files/usr/share/family-router/update.url"

builder="openwrt/imagebuilder:$(echo "$target" | tr / -)-v$OPENWRT"
# As root, because the keys and the card are readable by their owner only.
build() { docker run --rm --user root --network host $DOCKER_OPTIONS -v "$work:/work" -v "$keys:/keys" -e PACKAGES="$PACKAGES" "$builder" sh -ec "$1"; }
build '
  sign=staging_dir/host/bin/usign
  [ -s /keys/update.key ] || $sign -G -c "Family router updates" -s /keys/update.key -p /keys/update.pub
  cp /keys/update.pub /work/files/usr/share/family-router/
  chown -R 0:0 /work/files; chmod -R u=rwX,go=rX /work/files
  [ ! -e /work/files/etc/family/card ] || chmod 600 /work/files/etc/family/card
  # Only the kinds that a router uses.
  sed -i -E "s/^CONFIG_(TARGET_ROOTFS_(EXT4FS|TARGZ)|GRUB_EFI_IMAGES)=y/# &/" .config
  make image PROFILE="'"$profile"'" PACKAGES="$PACKAGES" FILES=/work/files BIN_DIR=/work/out '"$MAKE_OPTIONS"' >/work/log 2>&1 || { tail -30 /work/log; exit 1; }
  chmod -R a+rX /work/out
'
if [ -n "$card" ]; then
  cp "$work"/out/*.bin "$work"/out/*.img* "$out/" 2>/dev/null || true
  echo "Made the first image for $(basename "$card") in $out"
  exit
fi
VERSION=$VERSION BOARD=$BOARD RELEASED=$RELEASED PROFILE=$profile node "$here/release-note.mjs" "$work/out" "$out"
for note in "$out"/*.json; do
  cp "$note" "$work/note"
  build '$PWD/staging_dir/host/bin/usign -S -m /work/note -s /keys/update.key -x /work/sig; chmod a+r /work/sig'
  cp "$work/sig" "$note.sig"
done
echo "Made update $VERSION in $out"
