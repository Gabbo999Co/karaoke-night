#!/bin/sh
# Crea l'installer per Windows anche da Linux senza wine:
# l'uninstaller viene estratto dall'installer invece di eseguirlo.
set -e
cd "$(dirname "$0")/.."
F=node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js
grep -q KN_NO_WINE "$F" || sed -i 's/if ((0, macosVersion_1.isMacOsCatalina)()) {/if (process.env.KN_NO_WINE || (0, macosVersion_1.isMacOsCatalina)()) {/' "$F"
rm -rf dist-setup
KN_NO_WINE=1 npx electron-builder --win nsis --x64 --publish never
