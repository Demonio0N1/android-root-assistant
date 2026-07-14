#!/bin/bash
# Doble clic para iniciar el Asistente de Root.
cd "$(dirname "$0")"
echo "Iniciando Asistente de Root..."
echo "Se abrirá en tu navegador. Deja esta ventana abierta mientras lo usas."
echo "Para cerrarlo: pulsa Ctrl+C aquí o cierra esta ventana."
echo ""
node server.js
