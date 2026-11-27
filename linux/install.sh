#!/bin/sh
set -e
cd "$(dirname "$0")/.."
[ -d web/dist ] || npm run build
mkdir -p ~/.local/share/lumvi ~/.local/bin ~/.local/share/applications ~/.local/share/icons/hicolor/scalable/apps
rm -rf ~/.local/share/lumvi/web && cp -r web/dist ~/.local/share/lumvi/web
install -m755 linux/lumvi ~/.local/bin/lumvi
# absolute Exec: WM sessions often lack ~/.local/bin in PATH
sed "s|^Exec=.*|Exec=$HOME/.local/bin/lumvi|" linux/lumvi.desktop > ~/.local/share/applications/lumvi.desktop
cp web/public/icon.svg ~/.local/share/icons/hicolor/scalable/apps/lumvi.svg
echo "Lumvi instalat: rulează 'lumvi' sau caută-l în meniu."
