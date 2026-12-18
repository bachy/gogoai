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
StartupWMClass=chrome-127.0.0.1__-Default
EOD
# Sous Wayland, Chromium ignore --class : la fenêtre --app s'identifie comme
# « chrome-127.0.0.1__-Default ». Ce second fichier, caché du menu, donne l'icône SVG
# à cette fenêtre (Alt+Tab, barre des tâches) au lieu du favicon agrandi.
cat > ~/.local/share/applications/chrome-127.0.0.1__-Default.desktop <<EOD
[Desktop Entry]
Type=Application
Name=gogoai
Exec=$DIR/bin/gogoai
Icon=$DIR/web/public/icon.svg
NoDisplay=true
StartupWMClass=chrome-127.0.0.1__-Default
EOD
command -v kbuildsycoca6 >/dev/null && kbuildsycoca6 >/dev/null 2>&1
echo "installé : ~/.local/share/applications/gogoai.desktop (+ fichier caché pour l'icône de fenêtre)"
