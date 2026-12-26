#!/bin/sh
# Builds Klisha.app next to package.blood.
set -eu
cd "$(dirname "$0")/.."
PATH="$HOME/.blood/bin:$PATH"
final=Klisha.app
tmp=$(mktemp -d "$PWD/.build.XXXXXX")
app="$tmp/Klisha.app"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$tmp/icon.iconset"
blood build klisha.main -o "$app/Contents/MacOS/klisha" &
build=$!
if [ "$final/Contents/Resources/icon.icns" -nt mac/icon.png ]; then
  cp -p "$final/Contents/Resources/icon.icns" "$app/Contents/Resources/"
else
  cp mac/icon.png "$tmp/icon.png"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$tmp/icon.png" --out "$tmp/icon.iconset/icon_${s}x${s}.png" >/dev/null
    d=$((s * 2))
    sips -z $d $d "$tmp/icon.png" --out "$tmp/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$tmp/icon.iconset" -o "$app/Contents/Resources/icon.icns"
fi
cp mac/Info.plist "$app/Contents/Info.plist"
# A build of one's own counts as the release it comes after, so that only a later one is offered as an update.
if [ "$(plutil -extract CFBundleVersion raw mac/Info.plist)" = 1 ]; then
  git fetch -q --tags || true
  if tag=$(git describe --tags --abbrev=0 --match 'v*'); then plutil -replace CFBundleVersion -string "${tag##*.}" "$app/Contents/Info.plist"; fi
fi
wait $build
codesign --force --sign - "$app"
# Swapped in whole, so a copy that is running keeps its own files.
if [ -e "$final" ]; then mv "$final" "$tmp/old.app"; fi
mv "$app" "$final"
echo "Built $PWD/$final"
