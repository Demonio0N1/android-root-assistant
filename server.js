// ===== Asistente de Root — servidor local (Node, sin dependencias) =====
// Detecta el teléfono Android conectado por USB (adb / fastboot / modo Download
// de Samsung), decide el camino de root correcto para ESE equipo, y verifica en
// vivo cada paso consultando el teléfono. La UI (public/) hace polling a /api/state.
//
// No hace nada destructivo por su cuenta: los pasos irreversibles (desbloqueo de
// bootloader, flasheo) solo se ejecutan cuando tú pulsas el botón y confirmas.

const http = require('http');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Buscador de firmware (GNSF) empaquetado dentro de la app.
const GNSF_PY = path.join(__dirname, 'tools', 'gnsf', 'gnsf.py');
const GNSF_PYTHON = path.join(__dirname, 'tools', 'venv', 'bin', 'python');
const FW_DIR = path.join(os.homedir(), 'Downloads', 'firmware-android');

// Plataforma (funciona en macOS y Linux).
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';

// Asegura que las herramientas de línea de comandos estén en el PATH aunque la
// app se lance con doble clic (donde el PATH es mínimo).
const EXTRA_PATH = [
  '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/local/sbin', '/usr/sbin',
  path.join(__dirname, 'tools', 'bin'),                                   // heimdall compilado local
  path.join(os.homedir(), 'Library/Android/sdk/platform-tools'),          // macOS
  path.join(os.homedir(), 'Android/Sdk/platform-tools'),                  // Linux
];
process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), ...EXTRA_PATH])].filter(Boolean).join(':');

// Abridor de URLs/archivos según el sistema.
const OPENER = IS_MAC ? 'open' : 'xdg-open';

const PORT = 8712;
const PUBLIC = path.join(__dirname, 'public');

// ---- helpers ----
function run(cmd, args, timeout = 12000, cwd = undefined) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, cwd }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (err.code ?? -1) : 0,
        out: (stdout || '').toString(),
        err: (stderr || '').toString(),
        combined: ((stdout || '') + (stderr || '')).toString(),
      });
    });
  });
}

async function toolExists(cmd) {
  const r = await run('/bin/sh', ['-lc', `command -v ${cmd} 2>/dev/null || true`]);
  return r.out.trim().length > 0;
}

// ---- Samsung download-mode detection (no aparece en adb ni fastboot) ----
async function samsungDownloadMode() {
  // heimdall es lo más fiable si está instalado
  if (await toolExists('heimdall')) {
    const r = await run('heimdall', ['detect'], 5000);
    if (/device detected/i.test(r.combined)) return true;
  }
  // Fallback: buscar un dispositivo Samsung (VID 04e8) por USB. En modo Download
  // el teléfono se enumera como Samsung pero no responde a adb/fastboot.
  // macOS: system_profiler · Linux: lsusb.
  const usb = IS_MAC
    ? await run('system_profiler', ['SPUSBDataType'], 8000)
    : await run('/bin/sh', ['-lc', 'lsusb 2>/dev/null'], 8000);
  const t = usb.combined.toLowerCase();
  const samsungPresent = t.includes('samsung') || /04e8/.test(t) ||
    t.includes('gadget serial') || t.includes('mobile_download');
  return { maybe: samsungPresent };
}

async function getProps(serial) {
  const r = await run('adb', ['-s', serial, 'shell', 'getprop']);
  const props = {};
  for (const m of r.out.matchAll(/\[([^\]]+)\]:\s*\[([^\]]*)\]/g)) props[m[1]] = m[2];
  return props;
}

function familyOf(man, brand) {
  const s = (man + ' ' + brand).toLowerCase();
  if (s.includes('samsung')) return 'samsung';
  if (s.includes('google') || s.includes('pixel')) return 'pixel';
  if (s.includes('xiaomi') || s.includes('redmi') || s.includes('poco')) return 'xiaomi';
  if (s.includes('oneplus')) return 'oneplus';
  if (s.includes('motorola') || s.includes('lenovo')) return 'motorola';
  if (s.includes('nothing')) return 'nothing';
  return 'generic-fastboot';
}

function buildDevice(props) {
  const man = props['ro.product.manufacturer'] || props['ro.product.brand'] || '';
  const family = familyOf(man, props['ro.product.brand'] || '');
  const oemAllowed = props['sys.oem_unlock_allowed'] === '1';
  const oemSupported = props['ro.oem_unlock_supported'] !== '0';
  const knoxTripped = props['ro.boot.warranty_bit'] === '1' || props['ro.warranty_bit'] === '1';
  return {
    manufacturer: man,
    model: props['ro.product.model'] || '?',
    codename: props['ro.product.device'] || props['ro.product.name'] || '?',
    android: props['ro.build.version.release'] || '?',
    sdk: props['ro.build.version.sdk'] || '?',
    bootloader: props['ro.bootloader'] || '?',
    family,
    oemAllowed,
    oemSupported,
    knoxTripped,
    flashLocked: props['ro.boot.flash.locked'],
    verifiedboot: props['ro.boot.verifiedbootstate'],
  };
}

// ---- estado completo del dispositivo ----
async function getState() {
  const state = {
    ts: Date.now(),
    tools: {
      adb: await toolExists('adb'),
      fastboot: await toolExists('fastboot'),
      heimdall: await toolExists('heimdall'),
    },
    mode: 'none',        // none | android | unauthorized | fastboot | download
    device: null,
    fastboot: null,
    notes: [],
  };

  // 1) adb
  if (state.tools.adb) {
    const adb = await run('adb', ['devices', '-l']);
    const lines = adb.out.split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
    let dev = null, unauth = false;
    for (const l of lines) {
      const parts = l.split(/\s+/);
      const serial = parts[0];
      const word = parts[1];
      if (word === 'device') dev = serial;
      else if (word === 'unauthorized') unauth = true;
    }
    if (dev) {
      state.mode = 'android';
      state.serial = dev;
      state.device = buildDevice(await getProps(dev));
      // estado de desbloqueo (orange/flash.locked=0) y app Magisk instalada
      state.device.unlocked = state.device.flashLocked === '0' || state.device.verifiedboot === 'orange';
      const mag = await run('adb', ['-s', dev, 'shell', 'pm', 'list', 'packages', 'com.topjohnwu.magisk']);
      state.device.magiskApp = /com\.topjohnwu\.magisk/.test(mag.out);
      // ¿YA tiene root? — `su -v/-V` da la versión SIN pedir permiso (no intrusivo).
      const suv = (await run('adb', ['-s', dev, 'shell', 'su -V 2>/dev/null; su -v 2>/dev/null'])).out;
      state.device.rooted = /MAGISK/i.test(suv) || /^\s*\d{4,}\s*$/m.test(suv) || /\bKernelSU\b/i.test(suv);
      const vmatch = suv.match(/(\d+\.\d+)\s*:\s*MAGISK/i);
      state.device.rootVersion = vmatch ? ('Magisk ' + vmatch[1]) : (state.device.rooted ? (/KernelSU/i.test(suv) ? 'KernelSU' : 'root') : null);
    } else if (unauth) {
      state.mode = 'unauthorized';
      state.notes.push('Teléfono conectado pero sin autorizar: acepta el aviso "Permitir depuración USB" en la pantalla del teléfono (marca "Siempre permitir").');
    }
  }

  // 2) fastboot (bootloader mode)
  if (state.mode === 'none' && state.tools.fastboot) {
    const fb = await run('fastboot', ['devices'], 6000);
    const fbLines = fb.combined.split('\n').map((l) => l.trim()).filter(Boolean);
    if (fbLines.length) {
      state.mode = 'fastboot';
      const serial = fbLines[0].split(/\s+/)[0];
      state.serial = serial;
      const getvar = async (v) => {
        const r = await run('fastboot', ['getvar', v], 6000);
        const m = r.combined.match(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*(.+)'));
        return m ? m[1].trim() : null;
      };
      const unlocked = await getvar('unlocked');
      state.fastboot = {
        unlocked: unlocked ? /yes|true/i.test(unlocked) : null,
        product: await getvar('product'),
      };
      state.device = { family: familyOf(state.fastboot.product || '', ''), model: state.fastboot.product || 'bootloader' };
    }
  }

  // 3) Samsung download mode
  if (state.mode === 'none') {
    const dm = await samsungDownloadMode();
    if (dm === true) { state.mode = 'download'; state.notes.push('Modo Download detectado (Heimdall).'); }
    else if (dm && dm.maybe) { state.mode = 'download'; state.notes.push('Posible modo Download de Samsung detectado por USB.'); }
  }

  return state;
}

// ---- identidad del dispositivo para buscar firmware (Samsung) ----
async function deviceIds() {
  const serial = (await run('adb', ['get-serialno'])).out.trim();
  const r = await run('adb', ['shell', 'getprop']);
  const props = {};
  for (const m of r.out.matchAll(/\[([^\]]+)\]:\s*\[([^\]]*)\]/g)) props[m[1]] = m[2];
  const csc = props['persist.audio.sales_code'] || props['persist.sys.prev_omcnwcode'] ||
    props['ril.sales_code'] || '';
  return {
    serial: serial && serial !== 'unknown' ? serial : '',
    model: props['ro.product.model'] || '',
    csc,
    country: props['ro.csc.country_code'] || '',
  };
}

function parseFw(text) {
  return {
    firmware: (text.match(/Firmware:\s*(\S+)/) || [])[1] || null,
    bootloader: (text.match(/Bootloader type:\s*(\S+)/) || [])[1] || null,
    date: (text.match(/Date:\s*([\d.]+)/) || [])[1] || null,
  };
}

const FW_LINKS = {
  bifrost: 'https://github.com/zacharee/SamloaderKotlin/releases/latest',
  samfw: (model, csc, ver) => `https://samfw.com/firmware/${model}/${csc}` + (ver ? `/${ver}` : ''),
};

// ---- acciones (solo bajo click del usuario) ----
// ---- helpers para el flujo de root Samsung ----
const SAMFW_DIR = path.join(os.homedir(), 'Downloads', 'SAMFW');
const BOOT_PATCHED = path.join(SAMFW_DIR, 'boot_patched.img');
const VBMETA_PATCHED = path.join(SAMFW_DIR, 'vbmeta_patched.img');
const RECOVERY_PATCHED = path.join(SAMFW_DIR, 'recovery_patched.img');
const APP_BIN = path.join(__dirname, 'tools', 'bin');
async function adbProp(key) { return (await run('adb', ['shell', 'getprop', key])).out.trim(); }
function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function doAction(name, body) {
  switch (name) {
    case 'reboot-bootloader':
      return await run('adb', ['reboot', 'bootloader']);
    case 'reboot-download':
      return await run('adb', ['reboot', 'download']);
    case 'reboot-system':
      { const st = await getState();
        if (st.mode === 'fastboot') return await run('fastboot', ['reboot']);
        return await run('adb', ['reboot']); }
    case 'fastboot-unlock':
      { // intenta ambos comandos; el teléfono pedirá confirmación física
        const a = await run('fastboot', ['flashing', 'unlock'], 60000);
        if (a.ok) return a;
        return await run('fastboot', ['oem', 'unlock'], 60000); }
    case 'install-heimdall':
      { if (await toolExists('heimdall') || fs.existsSync(path.join(APP_BIN, 'heimdall')))
          return { ok: true, combined: 'Heimdall ya está disponible.' };
        // En Linux, Heimdall suele venir en los repos → probamos el gestor de paquetes
        // (sin sudo el server no puede instalarlo, así que damos la orden si falla el build).
        // En macOS/Linux sin paquete: compilamos el CLI desde fuente.
        const D = path.join(__dirname, 'tools', 'Heimdall');
        const linkFlags = IS_MAC
          ? '-DCMAKE_EXE_LINKER_FLAGS="-framework CoreFoundation -framework IOKit -framework Security -framework Foundation -lobjc"'
          : '';
        const deps = IS_MAC
          ? 'brew list libusb >/dev/null 2>&1 || brew install libusb; brew list cmake >/dev/null 2>&1 || brew install cmake'
          : ':'; // en Linux se asume cmake/libusb-1.0-dev/g++ ya instalados (ver README)
        const script = [
          'set -e',
          deps,
          `rm -rf "${D}"`,
          `git clone --depth 1 https://github.com/Benjamin-Dobell/Heimdall.git "${D}"`,
          `mkdir -p "${D}/build" && cd "${D}/build"`,
          `cmake .. -DDISABLE_FRONTEND=ON -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 ${linkFlags}`,
          'cmake --build . --target heimdall',
          `mkdir -p "${APP_BIN}"`,
          `cp bin/heimdall "${APP_BIN}/heimdall"`,
          'echo BUILD_OK',
        ].join('\n');
        const r = await run('/bin/sh', ['-lc', script], 900000);
        const ok = /BUILD_OK/.test(r.combined) && fs.existsSync(path.join(APP_BIN, 'heimdall'));
        if (!ok && IS_LINUX) {
          return { ok: false, combined: 'No se pudo compilar Heimdall. En Linux instálalo con tu gestor de paquetes:\n' +
            '  Debian/Ubuntu:  sudo apt install heimdall-flash\n' +
            '  Arch:           sudo pacman -S heimdall\n' +
            '  Fedora:         sudo dnf install heimdall\n' +
            'O instala las dependencias de compilación:  sudo apt install cmake libusb-1.0-0-dev build-essential\n\n' + r.combined.slice(-400) };
        }
        return { ok, combined: r.combined.slice(-600) }; }
    case 'heimdall-detect':
      return await run('heimdall', ['detect'], 8000);
    case 'tools-status':
      return { ok: true, adb: await toolExists('adb'), fastboot: await toolExists('fastboot'), heimdall: (await toolExists('heimdall')) || fs.existsSync(path.join(APP_BIN, 'heimdall')) };
    case 'install-magisk':
      { // baja el APK más nuevo de Magisk y lo instala por adb
        const api = await run('/bin/sh', ['-lc', 'curl -s https://api.github.com/repos/topjohnwu/Magisk/releases/latest'], 30000);
        let url = ''; try { const j = JSON.parse(api.out); const a = (j.assets || []).find((x) => /^Magisk-v.*\.apk$/.test(x.name)); url = a && a.browser_download_url; } catch {}
        if (!url) return { ok: false, combined: 'No pude obtener el APK de Magisk desde GitHub.' };
        const apk = path.join(os.tmpdir(), 'Magisk-latest.apk');
        await run('/bin/sh', ['-lc', `curl -sL -o "${apk}" "${url}"`], 180000);
        const inst = await run('adb', ['install', '-r', apk], 180000);
        return { ok: /Success/i.test(inst.combined), combined: inst.combined.trim() }; }
    case 'push-file':
      { const f = body && body.file;
        if (!f || !fs.existsSync(f)) return { ok: false, combined: 'Archivo no encontrado: ' + f };
        const r = await run('adb', ['push', f, '/sdcard/Download/'], 900000);
        return { ok: /pushed/i.test(r.combined), combined: r.combined.trim() }; }
    case 'pull-patched':
      { // busca magisk_patched*.tar en el teléfono, lo trae y extrae boot.img
        fs.mkdirSync(SAMFW_DIR, { recursive: true });
        const found = await run('adb', ['shell', 'ls /sdcard/Download/magisk_patched*.tar 2>/dev/null']);
        const remote = found.out.trim().split(/\s+/).filter(Boolean).pop();
        if (!remote) return { ok: false, combined: 'No encontré magisk_patched*.tar en el teléfono. ¿Ya parcheaste el AP en la app Magisk?' };
        const local = path.join(SAMFW_DIR, path.basename(remote));
        const pull = await run('adb', ['pull', remote, local], 900000);
        if (!/pulled/i.test(pull.combined)) return { ok: false, combined: pull.combined.trim() };
        // extrae boot.img SIEMPRE y vbmeta.img si existe (Magisk le desactiva la
        // verificación AVB → sin esto el boot parcheado es rechazado, "integrity_failed").
        // Extrae boot, vbmeta y recovery (los que existan). En equipos "Ramdisk: No"
        // Magisk va en RECOVERY; en "Ramdisk: Yes" va en BOOT. Flasheamos ambos +
        // vbmeta (verificación AVB desactivada) para cubrir los dos casos.
        fs.rmSync(BOOT_PATCHED, { force: true }); fs.rmSync(VBMETA_PATCHED, { force: true }); fs.rmSync(RECOVERY_PATCHED, { force: true });
        const ex = await run('/bin/sh', ['-lc', `cd "${SAMFW_DIR}" && ` +
          `(tar xf "${local}" boot.img 2>/dev/null && mv -f boot.img "${BOOT_PATCHED}" || true) && ` +
          `(tar xf "${local}" vbmeta.img 2>/dev/null && mv -f vbmeta.img "${VBMETA_PATCHED}" || true) && ` +
          `(tar xf "${local}" recovery.img 2>/dev/null && mv -f recovery.img "${RECOVERY_PATCHED}" || true) && echo EXTRACT_OK`], 180000);
        const hasBoot = fs.existsSync(BOOT_PATCHED), hasVb = fs.existsSync(VBMETA_PATCHED), hasRec = fs.existsSync(RECOVERY_PATCHED);
        const ok = /EXTRACT_OK/.test(ex.combined) && (hasBoot || hasRec);
        const parts = [hasBoot && 'boot', hasVb && 'vbmeta', hasRec && 'recovery'].filter(Boolean).join(' + ');
        return { ok, bootPatched: ok ? BOOT_PATCHED : null, vbmeta: hasVb, recovery: hasRec, combined: ok ? ('extraído: ' + parts + ' ✓') : ex.combined.trim() }; }
    case 'check-unlock':
      { const vbs = await adbProp('ro.boot.verifiedbootstate');
        const locked = await adbProp('ro.boot.flash.locked');
        return { ok: true, unlocked: locked === '0' || vbs === 'orange', verifiedboot: vbs, flashLocked: locked }; }
    case 'flash-boot-samsung':
      { // método probado: adb reboot download → esperar → heimdall flash como PRIMER comando
        const heim = (await toolExists('heimdall')) ? 'heimdall' : path.join(APP_BIN, 'heimdall');
        if (!fs.existsSync(heim) && !(await toolExists('heimdall'))) return { ok: false, combined: 'Falta Heimdall. Instálalo primero.' };
        // Flashea todas las imágenes parcheadas que existan: BOOT (Ramdisk:Yes),
        // RECOVERY (Ramdisk:No) y VBMETA (verificación AVB desactivada). Cubre ambos casos.
        const args = ['flash'];
        if (body && body.file && fs.existsSync(body.file)) args.push('--BOOT', body.file);
        else {
          if (fs.existsSync(BOOT_PATCHED)) args.push('--BOOT', BOOT_PATCHED);
          if (fs.existsSync(RECOVERY_PATCHED)) args.push('--RECOVERY', RECOVERY_PATCHED);
        }
        if (fs.existsSync(VBMETA_PATCHED)) args.push('--VBMETA', VBMETA_PATCHED);
        args.push('--no-reboot');
        if (args.length <= 2) return { ok: false, combined: 'No hay imágenes parcheadas. Primero trae el magisk_patched (paso anterior).' };
        // entrada limpia a Download (evita el fallo de protocol init de Heimdall en macOS)
        await run('adb', ['reboot', 'download']);
        for (let i = 0; i < 40; i++) { const st = await run('adb', ['get-state']); if (!/device/.test(st.out)) break; await wait(1000); }
        await wait(12000);
        let r, ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          r = await run(heim, args, 240000);
          ok = /(BOOT|RECOVERY) upload successful/.test(r.combined);
          if (!ok) await wait(4000); // reintento por la inestabilidad de Heimdall en macOS
        }
        const lines = (r.combined || '').split('\n').filter((l) => /protocol|upload|success|error|100%|failed|session/i.test(l)).join('\n');
        return { ok, combined: (ok ? '✓ Flasheado (boot/recovery + vbmeta).\n' : '⚠ No se completó — confirma que el teléfono llegó a la pantalla Download.\n') + (lines || (r.combined || '').slice(-400)) }; }
    case 'check-root':
      { const wb = (await adbProp('ro.boot.warranty_bit')) || (await adbProp('ro.warranty_bit'));
        const su = await run('adb', ['shell', 'su -c id 2>/dev/null || echo NOSU'], 15000);
        const pkg = await run('adb', ['shell', 'pm list packages com.topjohnwu.magisk']);
        const rooted = /uid=0/.test(su.combined);
        return { ok: true, rooted, warrantyBit: wb, magiskApp: /magisk/.test(pkg.out), detail: rooted ? 'su devolvió uid=0 ✓' : (/NOSU/.test(su.combined) ? 'su no disponible aún (¿ya arrancó con el boot parcheado? acepta el aviso de Magisk en el teléfono)' : su.combined.trim()) }; }
    case 'open-url':
      { const u = (body && body.url) || ''; if (!/^https?:\/\//.test(u)) return { ok: false, combined: 'url inválida' };
        return await run('/bin/sh', ['-lc', `${OPENER} "${u.replace(/"/g, '')}"`]); }
    case 'pick-file':
      { // Diálogo nativo para elegir archivo — macOS (osascript) o Linux (zenity/kdialog).
        const prompt = ((body && body.prompt) || 'Selecciona un archivo').replace(/["\\]/g, '');
        const home = os.homedir().replace(/["\\]/g, '');
        if (IS_MAC) {
          const r = await run('osascript', [
            '-e', `set theFile to choose file with prompt "${prompt}" default location (POSIX file "${home}/Downloads")`,
            '-e', 'POSIX path of theFile',
          ], 300000);
          if (!r.ok) return { ok: false, canceled: true, combined: 'Selección cancelada.' };
          return { ok: true, path: r.out.trim() };
        }
        // Linux: zenity (GNOME) o kdialog (KDE)
        let r = await run('/bin/sh', ['-lc', `zenity --file-selection --title="${prompt}" --filename="${home}/Downloads/" 2>/dev/null`], 300000);
        if (!r.out.trim()) r = await run('/bin/sh', ['-lc', `kdialog --getopenfilename "${home}/Downloads/" 2>/dev/null`], 300000);
        const p = r.out.trim();
        if (!p) return { ok: false, canceled: true, combined: 'Selección cancelada (en Linux instala zenity: sudo apt install zenity).' };
        return { ok: true, path: p }; }
    case 'firmware-check':
      { const ids = await deviceIds();
        const region = (body && body.region) || ids.csc || 'TPA';
        if (!ids.model) return { ok: false, combined: 'Conecta el teléfono en modo Android para detectar el modelo.' };
        const r = await run(GNSF_PYTHON, [GNSF_PY, '-m', ids.model, '-r', region, 'check'], 40000, path.dirname(GNSF_PY));
        const fw = parseFw(r.combined);
        return { ok: !!fw.firmware, model: ids.model, region, serial: ids.serial, country: ids.country, ...fw, raw: r.combined.trim() }; }
    case 'firmware-download':
      { const ids = await deviceIds();
        const region = (body && body.region) || ids.csc || 'TPA';
        if (!ids.serial) return { ok: false, combined: 'Conecta el teléfono en modo Android (se necesita su número de serie).' };
        fs.mkdirSync(FW_DIR, { recursive: true });
        const logPath = path.join(__dirname, 'firmware-download.log');
        try { fs.writeFileSync(logPath, ''); } catch {}
        const args = [GNSF_PY, '-m', ids.model, '-r', region, '-s', ids.serial, 'download', '-O', FW_DIR];
        const child = spawn(GNSF_PYTHON, args, { cwd: path.dirname(GNSF_PY), detached: true });
        const logStream = fs.createWriteStream(logPath, { flags: 'a' });
        child.stdout.pipe(logStream); child.stderr.pipe(logStream);
        const readLog = () => { try { return fs.readFileSync(logPath, 'utf8'); } catch { return ''; } };
        const encFiles = () => { try { return fs.readdirSync(FW_DIR).filter((f) => /\.enc\d/i.test(f)); } catch { return []; } };
        const outcome = await new Promise((resolve) => {
          let done = false; const finish = (v) => { if (!done) { done = true; resolve(v); } };
          const iv = setInterval(() => {
            const log = readLog();
            if (/Traceback|decryptnonce|UnicodeDecodeError|Forbidden|401|403|Invalid|Error/i.test(log)) {
              try { process.kill(-child.pid); } catch {} clearInterval(iv); finish({ blocked: true });
            } else if (encFiles().length) { clearInterval(iv); finish({ downloading: true, file: encFiles()[0] }); }
          }, 800);
          setTimeout(() => { clearInterval(iv); finish({ pending: true }); }, 14000);
        });
        const fwVer = parseFw(readLog()).firmware;
        if (outcome.blocked) {
          return { ok: false, fusBlocked: true, model: ids.model, region,
            combined: 'La descarga automática está bloqueada: Samsung cambió su autenticación (nonce) y rompió las herramientas de terminal. Usa Bifrost o samfw con la versión exacta (ya la detectamos).',
            links: { bifrost: FW_LINKS.bifrost, samfw: FW_LINKS.samfw(ids.model, region, fwVer ? fwVer.split('/')[0] : '') } };
        }
        return { ok: true, ...outcome, dir: FW_DIR, model: ids.model, region }; }
    case 'flash-boot':
      { const f = body && body.file;
        if (!f || !fs.existsSync(f)) return { ok: false, combined: 'Archivo no encontrado: ' + f };
        return await run('fastboot', ['flash', 'boot', f], 120000); }
    case 'list-files':
      { const dir = (body && body.dir) || path.join(os.homedir(), 'Downloads');
        try {
          const items = fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isFile() && /\.(img|tar|md5|tar\.md5|lz4|bin)$/i.test(e.name))
            .map((e) => ({ name: e.name, path: path.join(dir, e.name) }));
          const dirs = fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isDirectory()).map((e) => ({ name: e.name, path: path.join(dir, e.name) }));
          return { ok: true, dir, dirs, files: items };
        } catch (e) { return { ok: false, combined: String(e) }; } }
    default:
      return { ok: false, combined: 'Acción desconocida: ' + name };
  }
}

// ---- servidor ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/api/state') {
      const s = await getState();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(s));
    }
    if (url.pathname === '/api/action' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        let body = {}; try { body = JSON.parse(raw || '{}'); } catch {}
        const result = await doAction(body.action, body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      });
      return;
    }
    // static
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(PUBLIC, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      return res.end(fs.readFileSync(file));
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    res.writeHead(500); res.end(String(e));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const link = `http://127.0.0.1:${PORT}`;
  console.log('\n  Asistente de Root corriendo en ' + link + '\n');
  // abre el navegador automáticamente
  run('/bin/sh', ['-lc', `${OPENER} ${link} 2>/dev/null || true`]);
});
