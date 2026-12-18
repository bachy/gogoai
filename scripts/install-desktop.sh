#!/bin/bash
# Installe le raccourci « gogoai » dans le menu (KDE, GNOME…).
DIR="$(cd "$(dirname "$0")/.." && pwd)"
cat > ~/.local/share/applications/gogoai.desktop <<EOD
[Desktop Entry]
Type=Application
Name=gogoai
Comment=Revue de parties de go avec Claude et KataGo
Exec=$DIR/bin/gogoai
Icon=$DIR/web/public/icon.svg
Terminal=false
Categories=Game;BoardGame;
StartupWMClass=gogoai
EOD
echo "installé : ~/.local/share/applications/gogoai.desktop"
