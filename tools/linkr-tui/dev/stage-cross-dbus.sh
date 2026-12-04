#!/usr/bin/env sh
# Stage the target's libdbus for a Linux cross build, and print the environment
# a build of that target wants.
#
# A Linux target that is not the host cannot link against the host's libdbus:
# `libdbus-sys` asks pkg-config for the target's flags, the answer has to be
# the target's own `.pc` files, and they live in the dev package for that
# architecture — which the runner's sources carry for a few architectures and
# not the rest. The ARM packages are on the ports archive, the i386 ones on
# the main archive, and this is the one recipe that knows which is which.
#
# Usage:
#   dev/stage-cross-dbus.sh <target> [stage]
#   dev/stage-cross-dbus.sh aarch64-unknown-linux-gnu /tmp/arm64-dbus
#   dev/stage-cross-dbus.sh i686-unknown-linux-gnu >> "$GITHUB_ENV"
#
# The environment is printed rather than exported, because a shell script
# cannot export into the shell that called it. It is in `$GITHUB_ENV`'s shape —
# one `NAME=value` a line, spaces and all — so CI appends it and every later
# step sees it. By hand, read the three names off the output and set them in
# the shell that builds:
#
#   dev/stage-cross-dbus.sh aarch64-unknown-linux-gnu
#   PKG_CONFIG_ALLOW_CROSS=1 PKG_CONFIG_LIBDIR=... cargo build --target ...
#
# `--allow-shlib-undefined` is added for i386 only: its `.deb`s are built from
# a package set the main archive trims, and the i386 libdbus links libraries
# (systemd's, among them) that are not all present in the stage — the check
# the flag relaxes is about the shared library's own links, not this binary's,
# and without it the link fails on symbols nobody here calls.
set -eu

target=${1:?usage: stage-cross-dbus.sh <target> [stage]}
case "$target" in
  x86_64-unknown-linux-gnu)
    arch=amd64; multiarch=x86_64-linux-gnu; base=https://archive.ubuntu.com/ubuntu ;;
  aarch64-unknown-linux-gnu)
    arch=arm64; multiarch=aarch64-linux-gnu; base=https://ports.ubuntu.com/ubuntu-ports ;;
  armv7-unknown-linux-gnueabihf)
    arch=armhf; multiarch=arm-linux-gnueabihf; base=https://ports.ubuntu.com/ubuntu-ports ;;
  i686-unknown-linux-gnu)
    arch=i386; multiarch=i386-linux-gnu; base=https://archive.ubuntu.com/ubuntu ;;
  *)
    echo "error: $target has no staged DBus here" >&2
    exit 1 ;;
esac

stage=${2:-/tmp/linkr-cross-$arch}
mkdir -p "$stage"

# The Ubuntu pool directory is not a package index. Its listing can be
# unavailable even while the packages are downloadable, and mixing releases
# can select incompatible libdbus and systemd packages. Ask APT for one signed
# suite and architecture, without changing the host's sources or package state.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/lists/partial" "$work/packages/partial"
printf 'deb [arch=%s signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] %s noble main\n' \
  "$arch" "$base" > "$work/sources.list"

target_apt() {
  apt-get -o "Dir::Etc::sourcelist=$work/sources.list" \
    -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$work/lists" \
    -o Dir::State::status=/dev/null -o Dir::Cache::pkgcache="" \
    -o Dir::Cache::srcpkgcache="" -o "APT::Architecture=$arch" \
    -o Acquire::Retries=3 "$@"
}

target_apt update >&2
(
  cd "$work/packages"
  target_apt download "libdbus-1-dev:$arch" "libsystemd-dev:$arch" >&2
)
# Resolve transitive runtime libraries as well. The ARM linkers check the
# crypto, capability and compression symbols used by libsystemd itself.
target_apt -o Debug::NoLocking=1 -o "Dir::Cache::archives=$work/packages" \
  --yes --download-only --no-install-recommends install \
  "libdbus-1-3:$arch" "libsystemd0:$arch" >&2
for deb in "$work/packages/"*.deb; do
  # Use the compiler sysroot's C and GCC runtimes for the actual link.
  case "${deb##*/}" in libc6_*|libgcc-s1_*) continue ;; esac
  dpkg-deb -x "$deb" "$stage"
done

pc="$stage/usr/lib/$multiarch/pkgconfig"
sed -i -E "s#^(prefix|exec_prefix|libdir|includedir)=/usr#\1=$stage/usr#" \
  "$pc/dbus-1.pc" "$pc/libsystemd.pc" 2>/dev/null || \
  sed -i -E "s#^(prefix|exec_prefix|libdir|includedir)=/usr#\1=$stage/usr#" \
    "$pc/dbus-1.pc"

# The env, in GITHUB_ENV's shape: one `NAME=value` per line.
echo "PKG_CONFIG_ALLOW_CROSS=1"
echo "PKG_CONFIG_LIBDIR=$pc"
flags="-C link-arg=-Wl,-rpath-link,$stage/usr/lib/$multiarch:$stage/lib/$multiarch"
if [ "$arch" = i386 ]; then
  flags="$flags -C link-arg=-Wl,--allow-shlib-undefined"
fi
echo "CARGO_TARGET_$(printf '%s' "$target" | tr 'a-z-' 'A-Z_')_RUSTFLAGS=$flags"
