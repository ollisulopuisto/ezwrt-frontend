#!/bin/sh
# Builds two versions of the firmware for a virtual router with OpenWrt's Image
# Builder, and tests setup, ad blocking, an update and a reset on it.
# Needs Docker and QEMU. Uses KVM where it can.
set -e
here=$(cd "$(dirname "$0")" && pwd); family=$(cd "$here/../.." && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
export UPDATE_URL=http://10.0.2.2:8099 KEYS="$work/keys" EXTRA_FILES="$here/files" RELEASED=0
export PACKAGES="kmod-mac80211-hwsim wpad-basic-mbedtls iwinfo" MAKE_OPTIONS="ROOTFS_PARTSIZE=160"
# As vm.mjs names the virtual computer.
export BOARD=${BOARD:-test-router}
mkdir -p "$work/card/files/etc/family"; cp "$here/../card" "$work/card/files/etc/family/card"

cd "$work"
# In the first one, the radios appear when everything else has started.
mkdir late; cp -R "$here/files/." "$here/late/." late/
# The key first, and then both at the same time.
EXTRA_FILES="$work/late" VERSION=1 sh "$family/build-image.sh" x86/64 generic card >one.log 2>&1 & one=$!
until [ -s keys/update.pub ] || ! kill -0 $one 2>/dev/null; do sleep 1; done
VERSION=2 sh "$family/build-image.sh" x86/64 generic >two.log 2>&1 || { cat two.log; exit 1; }
wait $one || { cat one.log; exit 1; }
gunzip -c card/*squashfs-combined.img.gz >disk 2>/dev/null || [ -s disk ]
DISK="$work/disk" RELEASES="$work/releases/generic" node --test --test-reporter=spec "$here/life.test.mjs" || { tail -c 3000 disk.log; exit 1; }
