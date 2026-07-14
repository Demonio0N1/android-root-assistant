#!/usr/bin/env bash
# Inicia el Asistente de Root (macOS y Linux). Deja esta ventana abierta.
cd "$(dirname "$0")"
if [ ! -d tools/venv ] || [ ! -d tools/gnsf ]; then
  echo "Primera vez: configurando dependencias…"
  bash setup.sh
fi
echo "Iniciando Asistente de Root en http://127.0.0.1:8712 …"
echo "Para cerrarlo: Ctrl+C."
node server.js
