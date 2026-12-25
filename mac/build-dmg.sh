#!/bin/sh
# Packs Klisha.app into a disk image with the Applications folder beside it: build-dmg.sh [name.dmg]
# installer.DS_Store is how the Finder lays out that window.
set -eu
cd "$(dirname "$0")/.."
out=${1:-Klisha.dmg}
tmp=$(mktemp -d "$PWD/.build.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
ditto Klisha.app "$tmp/Klisha.app"
ln -s /Applications "$tmp/Applications"
cp mac/installer.DS_Store "$tmp/.DS_Store"
hdiutil create -quiet -ov -volname Klisha -srcfolder "$tmp" -fs HFS+ -format UDZO "$out"
echo "Built $out"
