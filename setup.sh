#!/usr/bin/env bash
# Configura las herramientas necesarias en macOS o Linux:
#   - adb / fastboot (Android platform-tools)
#   - GNSF (buscador de firmware Samsung) + entorno Python
# Heimdall (flasheo Samsung) se compila/instala desde la app con un botón.
set -e
cd "$(dirname "$0")"

OS="$(uname -s)"
echo "==> Sistema detectado: $OS"

have() { command -v "$1" >/dev/null 2>&1; }

install_pkg() {
  # instala un paquete con el gestor disponible
  if have brew; then brew install "$@"
  elif have apt-get; then sudo apt-get update && sudo apt-get install -y "$@"
  elif have dnf; then sudo dnf install -y "$@"
  elif have pacman; then sudo pacman -S --noconfirm "$@"
  else echo "!! Instala manualmente: $*"; fi
}

echo "==> Verificando adb / fastboot…"
if ! have adb; then
  if [ "$OS" = "Darwin" ]; then
    have brew || { echo "Instala Homebrew primero: https://brew.sh"; exit 1; }
    brew install --cask android-platform-tools
  else
    install_pkg android-tools-adb android-tools-fastboot || install_pkg android-tools
  fi
fi

echo "==> Verificando Python 3…"
have python3 || install_pkg python3

echo "==> Descargando GNSF (buscador de firmware Samsung)…"
rm -rf tools/gnsf
git clone --depth 1 https://github.com/keklick1337/gnsf.git tools/gnsf

echo "==> Creando entorno Python e instalando dependencias…"
python3 -m venv tools/venv
tools/venv/bin/pip install --quiet --upgrade pip
tools/venv/bin/pip install --quiet -r tools/gnsf/requirements.txt

# Dependencias para compilar Heimdall (Linux) — opcional, la app lo hace también.
if [ "$OS" = "Linux" ]; then
  echo "==> (Opcional) Para el flasheo Samsung necesitarás Heimdall."
  echo "    Fácil:   sudo apt install heimdall-flash   (o pacman -S heimdall / dnf install heimdall)"
  echo "    O deja que la app lo compile (requiere: cmake libusb-1.0-0-dev build-essential)."
fi

echo ""
echo "✅ Listo. Inicia con:"
echo "     npm start        (o ./start.sh)"
echo "   Se abrirá en el navegador: http://127.0.0.1:8712"
