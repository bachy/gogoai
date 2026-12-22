#!/bin/bash
# Downloads the default KataGo network (b18c384nbt, 98 MB) to katago/b18.bin.gz.
# Other networks: https://katagotraining.org/networks/
set -e
cd "$(dirname "$0")/.."
OUT=katago/b18.bin.gz
URL=https://media.katagotraining.org/uploaded/networks/models/kata1/kata1-b18c384nbt-s9996604416-d4316597426.bin.gz
if [ -e "$OUT" ] || [ -L "$OUT" ]; then echo "$OUT already exists, nothing to do"; exit 0; fi
curl -fL --progress-bar -o "$OUT.part" "$URL"
gzip -t "$OUT.part"
mv "$OUT.part" "$OUT"
echo "saved to $OUT"
