#!/bin/sh
# Compila el programa de Windows y prepara descarga/ (el .zip y version.json).
# Uso: ./publicar.sh "qué cambia". Después, commit y push a main.
set -e
cd "$(dirname "$0")"
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o dist/TFT-Ayudante.exe .
python3 - "$1" <<'PY'
import hashlib, json, re, sys, zipfile
exe = open('dist/TFT-Ayudante.exe', 'rb').read()
version = re.search(r'const version = "([^"]+)"', open('update.go', encoding='utf-8').read()).group(1)
with zipfile.ZipFile('descarga/TFT-Ayudante.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('TFT-Ayudante.exe', exe)
    z.write('LEEME.txt')
json.dump({'version': version, 'sha256': hashlib.sha256(exe).hexdigest(), 'notes': sys.argv[1]},
          open('descarga/version.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('Lista la versión', version)
PY
