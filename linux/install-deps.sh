#!/bin/sh
# Installs what Klisha needs on Ubuntu or Debian to be built and to run. Run it with sudo.
# Blood takes headers only from /usr and /usr/local, so they cannot lie anywhere else.
set -eu
# An old list names packages that the servers no longer have.
apt-get update
apt-get install -y --no-install-recommends clang-19 curl unzip ffmpeg libmpv2 libwayland-dev libxkbcommon-dev libxcb1-dev libxcb-randr0-dev \
  libharfbuzz-dev libfontconfig-dev libfreetype-dev libdbus-1-dev mesa-vulkan-drivers

# Blood draws with wgpu-native 29, which Ubuntu does not have.
version=v29.0.0.0
sum=cf614af80f23c6364a13f6569e7ae4ca7367ebf6062e3d3d6e80e205264636b4
if [ ! -e /usr/local/include/webgpu/wgpu.h ] || [ ! -e /usr/local/lib/libwgpu_native.so ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "https://github.com/gfx-rs/wgpu-native/releases/download/$version/wgpu-linux-x86_64-release.zip" -o "$tmp/wgpu.zip"
  echo "$sum  $tmp/wgpu.zip" | sha256sum -c - >/dev/null
  unzip -q "$tmp/wgpu.zip" -d "$tmp/wgpu"
  mkdir -p /usr/local/include/webgpu /usr/local/lib
  install -m 644 "$tmp"/wgpu/include/webgpu/*.h /usr/local/include/webgpu/
  install -m 755 "$tmp/wgpu/lib/libwgpu_native.so" /usr/local/lib/
fi
ldconfig
echo "All there"
