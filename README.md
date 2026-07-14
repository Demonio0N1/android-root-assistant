# Android Root Assistant 📱🔓

Asistente **local** (macOS y Linux) que **detecta el teléfono que conectas por USB**,
muestra el camino de root correcto para ese equipo y **verifica cada paso en vivo**.
También te dice **si el teléfono ya tiene root**. Todo corre en tu máquina; nada
irreversible se ejecuta sin tu clic y tu confirmación.

> ⚠️ **Aviso**: rootear **borra el teléfono**, **anula la garantía** y en Samsung
> **quema Knox de forma permanente** (Samsung Pay, Secure Folder, apps bancarias).
> Hazlo bajo tu propia responsabilidad y solo en equipos tuyos. No hay "root
> universal de un clic": cada marca es distinta y muchos equipos de operadora no se
> pueden desbloquear.

## Requisitos

- **Node.js ≥ 18**
- **adb** y **fastboot** (Android platform-tools)
- **git**, **python3** (para el buscador de firmware) — los instala `setup.sh`
- **Heimdall** (solo para flashear Samsung) — la app lo compila/instala con un botón

## Instalación

```bash
git clone https://github.com/TU_USUARIO/android-root-assistant.git
cd android-root-assistant
./setup.sh          # instala adb, GNSF y el entorno Python
npm start           # o ./start.sh   → abre http://127.0.0.1:8712
```

En **macOS** también puedes hacer doble clic en `Iniciar Asistente.command`.

## Plataformas

- **macOS** (probado en Apple Silicon). Selector de archivos con `osascript`.
- **Linux** (GNOME/KDE). Selector de archivos con `zenity` o `kdialog`
  (`sudo apt install zenity`). En Linux, Heimdall suele venir en los repos:
  `sudo apt install heimdall-flash` (o `pacman -S heimdall` / `dnf install heimdall`).

## Qué hace

- Detecta modo Android (adb), Bootloader (fastboot) y Download (Samsung)
- Lee modelo, versión de Android, estado de OEM Unlock, Knox, **desbloqueo del bootloader** y **si ya está rooteado** (Magisk/KernelSU) — sin pedir permisos en el teléfono
- Marca ✅ cada paso conforme lo cumples (en vivo, cada ~2.5 s), con instrucciones detalladas y avisos en los puntos delicados
- Automatiza: reinicios, instalar Magisk, `adb push`/`pull`, flasheo con Heimdall, `fastboot flashing unlock`, compilar Heimdall
- Selector de archivos nativo para elegir el AP / boot parcheado

## Familias soportadas

- **Fastboot** (Pixel, Xiaomi, OnePlus, Motorola, Nothing…): flujo casi automático.
- **Samsung**: flujo completo de 10 pasos con Heimdall (Mac) + Magisk, verificado en vivo.

## Flujo Samsung (lo que aprendimos, ya automatizado)

1. Conectar + Depuración USB — verificado (adb autorizado)
2. Activar OEM Unlock — verificado (`sys.oem_unlock_allowed`)
3. **Buscar + descargar firmware** — detecta modelo/región/versión solo (GNSF); descarga vía samfw/Bifrost (Samsung rompió la descarga por terminal)
4. **Instalar Magisk** — baja el APK e instala por adb (botón)
5. **Enviar el AP** al teléfono — `adb push` automático (botón)
6. Parchear en Magisk (en el teléfono) + **traer el `magisk_patched`** y extraer **boot + vbmeta + recovery** (botón `adb pull` + tar)
7. **Desbloquear el bootloader** — verificado EN VIVO (`orange` / `flash.locked=0`). OJO: en Samsung NO basta el toggle de ajustes; hay que hacer el HOLD de Vol Arriba → confirmar (borra + Knox)
8. **Flashear** con `heimdall flash --BOOT --RECOVERY --VBMETA` (todas las que existan), entrando por `adb reboot download` (entrada limpia) como primer comando
9. **Arrancar con root** según el tipo de equipo (ver abajo) — factory reset si sale "integrity_failed"
10. **Verificar root** — prueba `su` (botón)

### Notas técnicas descubiertas (a la mala)

- **`vbmeta` es obligatorio**: Magisk parchea el `vbmeta.img` (flags AVB byte@123 = `0x03` = verificación desactivada). Si solo flasheas boot/recovery sin el vbmeta parcheado → "integrity_failed" y arranca sin root.
- **"Ramdisk: No" (p.ej. Galaxy A30)**: Magisk va en la partición **RECOVERY**, no boot. Para arrancar CON root: apagar → **Vol Arriba + Power** → **soltar TODO en la pantalla naranja de advertencia** (soltar en el logo = arranque normal sin root; seguir apretando Vol Arriba = menú recovery). Hay que hacerlo **cada** arranque; un arranque normal no tiene root y puede restaurar el recovery stock.
- **"Ramdisk: Yes"**: Magisk va en boot; el arranque normal ya tiene root.
- **Prueba de root**: `su` devuelve "Permission denied" (existe, falta conceder) en vez de "not found"; `/data/adb/` es "Permission denied" (solo root).
- **Heimdall**: en macOS ya no hay flasher Samsung listo (Odin=Windows, el cask de Heimdall fue deshabilitado, Thor=Linux), así que la app **compila el CLI desde fuente** (botón "Compilar/instalar Heimdall"). En Linux normalmente basta `sudo apt install heimdall-flash`.
- Heimdall (sobre todo en macOS) falla el "protocol init" si entras a Download por botones o corres `detect` antes; por eso la app entra por `adb reboot download` y flashea como primer comando. El `ERROR: Failed to receive session end confirmation` es cosmético; el `upload successful` es lo que cuenta.

## Créditos

Este asistente orquesta herramientas de código abierto de terceros:

- [Magisk](https://github.com/topjohnwu/Magisk) (topjohnwu) — root
- [Heimdall](https://github.com/Benjamin-Dobell/Heimdall) (Benjamin Dobell) — flasheo Samsung
- [GNSF](https://github.com/keklick1337/gnsf) — buscador de firmware Samsung
- [Bifrost](https://github.com/zacharee/SamloaderKotlin) (zacharee) y [samfw.com](https://samfw.com) — descarga de firmware
- Android platform-tools (`adb`/`fastboot`)

## Licencia

MIT — ver [LICENSE](LICENSE).
