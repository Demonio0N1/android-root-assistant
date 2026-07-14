// ===== Asistente de Root — lógica de UI =====
const $ = (id) => document.getElementById(id);
let STATE = null;
const manual = JSON.parse(localStorage.getItem('rootManual') || '{}');
const picked = {}; // archivos elegidos por paso
let FW = null;       // firmware detectado (lo que hay que descargar)
let FW_FOR = null;   // serial para el que ya se detectó
let ROOT = null;     // resultado de la última verificación de root
const PROG = {};     // banderas de progreso de la sesión (AP enviado, etc.)
function saveManual() { localStorage.setItem('rootManual', JSON.stringify(manual)); }

// ---- API ----
async function fetchState() {
  try {
    const r = await fetch('/api/state');
    STATE = await r.json();
  } catch { STATE = { mode: 'error', tools: {}, notes: ['No se pudo hablar con el servidor local.'] }; }
  render();
}
async function action(name, body = {}) {
  logConsole(`\n$ ${name}...`);
  const r = await fetch('/api/action', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: name, ...body }),
  }).then((x) => x.json()).catch((e) => ({ ok: false, combined: String(e) }));
  logConsole((r.combined || r.out || r.err || (r.ok ? 'ok' : 'error')).trim());
  // captura de resultados que otros pasos necesitan
  if (name === 'pull-patched' && r.bootPatched) picked.bootPatched = r.bootPatched;
  if (name === 'push-file' && r.ok) PROG.apPushed = true;
  if (name === 'check-root') ROOT = r;
  await fetchState();
  return r;
}
function logConsole(t) {
  const c = $('console'); c.style.display = 'block';
  c.textContent += (c.textContent ? '\n' : '') + t;
  c.scrollTop = c.scrollHeight;
}
// POST sin efectos (no escribe consola ni recarga estado) — para autodetección
async function post(name, body = {}) {
  return fetch('/api/action', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: name, ...body }),
  }).then((x) => x.json()).catch((e) => ({ ok: false, combined: String(e) }));
}
// Detecta el firmware correcto UNA vez por teléfono, en cuanto está conectado
async function ensureFwLoaded() {
  const s = STATE; if (!s || s.mode !== 'android') return;
  if ((s.device || {}).family !== 'samsung') return;
  if (FW_FOR === s.serial) return;      // ya detectado para este equipo
  FW_FOR = s.serial;
  FW = { loading: true }; render();
  FW = await post('firmware-check'); render();
}

// ---- device banner ----
function renderDevice() {
  const dot = $('dot'), name = $('devname'), meta = $('devmeta'), badges = $('badges');
  badges.innerHTML = '';
  const s = STATE;
  if (!s || s.mode === 'none' || s.mode === 'error') {
    dot.className = 'dot'; name.textContent = 'Esperando teléfono…';
    meta.textContent = 'Conéctalo por USB y activa la Depuración USB en Opciones de desarrollador';
    return;
  }
  if (s.mode === 'unauthorized') {
    dot.className = 'dot warnc'; name.textContent = 'Teléfono conectado — sin autorizar';
    meta.textContent = 'Acepta el aviso en la pantalla del teléfono (marca "Siempre permitir")';
    return;
  }
  if (s.mode === 'download') {
    dot.className = 'dot on'; name.textContent = 'Modo Download (Samsung)';
    meta.textContent = 'Listo para flashear con Heimdall/Odin';
    return;
  }
  if (s.mode === 'fastboot') {
    dot.className = 'dot on'; name.textContent = (s.device?.model || 'Dispositivo') + ' — modo Bootloader/Fastboot';
    meta.textContent = 'Familia: ' + (s.device?.family || '?');
    const u = s.fastboot?.unlocked;
    badges.innerHTML = badge(u === true ? 'Bootloader DESBLOQUEADO' : u === false ? 'Bootloader bloqueado' : 'Estado desconocido', u === true ? 'ok' : u === false ? 'warn' : '');
    return;
  }
  // android
  const d = s.device || {};
  dot.className = 'dot on';
  if (d.rooted) {
    name.innerHTML = (d.model || 'Android') + ' <span style="color:var(--ok)">· CON ROOT ✓</span>';
    meta.textContent = `Este teléfono YA está rooteado (${d.rootVersion || 'root activo'}) · Android ${d.android}`;
  } else {
    name.textContent = d.model || 'Android';
    meta.textContent = `${d.manufacturer || ''} · Android ${d.android} (API ${d.sdk}) · ${d.codename}`;
  }
  const eligible = d.oemSupported !== false;
  badges.innerHTML = [
    d.rooted ? badge('✓ ROOT DETECTADO — ' + (d.rootVersion || 'activo'), 'ok') : '',
    badge('Familia: ' + familyLabel(d.family), ''),
    badge(d.oemAllowed ? 'OEM Unlock: ACTIVADO' : 'OEM Unlock: apagado', d.oemAllowed ? 'ok' : 'warn'),
    d.knoxTripped ? badge('Knox ya quemado', 'err') : '',
    !eligible ? badge('No parece desbloqueable', 'err') : '',
  ].join('');
}
function badge(t, cls) { return t ? `<span class="badge ${cls}">${t}</span>` : ''; }
function familyLabel(f) {
  return ({ samsung: 'Samsung', pixel: 'Google Pixel', xiaomi: 'Xiaomi', oneplus: 'OnePlus', motorola: 'Motorola', nothing: 'Nothing', 'generic-fastboot': 'Fastboot genérico' })[f] || f || '?';
}

// ---- pasos ----
function stepsFor(s) {
  if (!s) return [];
  const d = s.device || {};
  const connected = ['android', 'unauthorized', 'fastboot', 'download'].includes(s.mode);
  const inAndroid = s.mode === 'android';

  // paso "conectar"
  const connect = {
    t: 'Conectar el teléfono y activar la Depuración USB',
    d: 'En el <b>teléfono</b>:' +
       '<ol>' +
       '<li><b>Ajustes → Acerca del teléfono → Información de software</b>. Toca <b>"Número de compilación" 7 veces</b> (te pedirá el PIN). Verás "Ya eres desarrollador".</li>' +
       '<li>Vuelve a <b>Ajustes → Opciones de desarrollador</b> y activa <b>Depuración USB</b>.</li>' +
       '<li>Conecta el teléfono al Mac con el cable USB.</li>' +
       '<li>En el teléfono saldrá <b>"¿Permitir depuración USB?"</b> → marca <span class="ok">"Siempre permitir desde este equipo"</span> y toca <b>Permitir</b>.</li>' +
       '</ol>',
    warn: 'Usa un <b>cable de datos</b> (no uno solo de carga) y un puerto USB de tu Mac, no un hub. Si no aparece el aviso, desconecta y reconecta el cable.',
    status: inAndroid ? 'done' : (connected ? 'active' : 'active'),
    live: inAndroid ? 'Teléfono autorizado y comunicando ✓' : s.mode === 'unauthorized' ? 'Conectado — falta que toques "Permitir" en el teléfono' : 'Esperando conexión…',
  };

  const oem = {
    t: 'Activar "Desbloqueo de OEM"',
    d: 'En el <b>teléfono</b>, dentro de <b>Ajustes → Opciones de desarrollador</b>, activa <b>Desbloqueo de OEM</b>.' +
       '<br>Esto NO desbloquea nada todavía — solo da <i>permiso</i> para hacerlo más adelante (paso 7). Sin esto, el desbloqueo del bootloader es imposible.',
    warn: 'Si el interruptor aparece <span class="bad">gris o no está</span>: conéctate a WiFi, deja pasar tiempo (Samsung a veces lo bloquea hasta 7 días en equipos nuevos) y vuelve a intentar. No sigas hasta que puedas activarlo.',
    status: !inAndroid ? 'todo' : (d.oemAllowed ? 'done' : 'active'),
    live: !inAndroid ? 'Se verifica al conectar el teléfono' : d.oemAllowed ? 'Detectado ACTIVADO ✓' : 'Aún apagado — actívalo en el teléfono',
  };

  const family = s.mode === 'fastboot' ? (d.family) : d.family;

  if (family === 'samsung') return samsungSteps(s, connect, oem);
  return fastbootSteps(s, connect, oem);
}

function samsungSteps(s, connect, oem) {
  const d = s.device || {};
  const fwOk = manual.firmware || picked.ap;
  const magiskInstalled = d.magiskApp;
  const apPushed = PROG.apPushed;
  const bootReady = !!picked.bootPatched;
  const unlocked = d.unlocked;
  const rooted = !!(ROOT && ROOT.rooted);
  const list = [connect, oem];

  // 3 — firmware (panel automático)
  list.push({
    t: 'Descargar el firmware oficial (la app ya sabe cuál)',
    d: 'La app <b>ya detectó</b> tu modelo, región y versión exacta (los ves en el recuadro azul de abajo). Solo descárgalo:' +
       '<ol>' +
       '<li>Pulsa <b>"Descargar en samfw.com"</b> — se abre el navegador con TU versión exacta ya elegida.</li>' +
       '<li>En esa página baja hasta el botón <b>Download</b> (la versión gratis es lenta pero funciona; no necesita cuenta). Guarda el <b>.zip</b> en tu carpeta de <b>Descargas</b>.</li>' +
       '<li><b>Descomprime</b> el .zip (doble clic). Adentro hay 4-5 archivos: BL, <b>AP</b>, CP, CSC, HOME_CSC.</li>' +
       '<li>Cuando lo tengas, pulsa <b>"Ya lo descargué"</b>.</li>' +
       '</ol>',
    warn: 'El archivo que importa es el <b>AP_...tar.md5</b> (el más grande, ~4 GB). Verifica que el bootloader del recuadro azul diga <b>igual o mayor</b> al de tu teléfono — nunca uno menor (podría dañarlo).',
    status: oem.status === 'done' ? (fwOk ? 'done' : 'active') : 'todo',
    live: fwOk ? 'Firmware listo ✓' : 'Detectando la versión correcta…',
    fw: true,
    manualKey: 'firmware',
  });

  // 4 — instalar app Magisk (automático)
  list.push({
    t: 'Instalar la app Magisk en el teléfono',
    d: 'Pulsa el botón: la app <b>baja el APK oficial de Magisk</b> (desde GitHub) y lo instala en tu teléfono por USB. <b>No tienes que tocar el teléfono.</b> Cuando termine, verás abajo "Magisk instalado ✓".',
    warn: 'Si falla la instalación: desbloquea la pantalla del teléfono y vuelve a pulsar. Si pide permiso para "instalar apps por USB", acéptalo en el teléfono.',
    status: fwOk ? (magiskInstalled ? 'done' : 'active') : 'todo',
    live: magiskInstalled ? 'Magisk instalado en el teléfono ✓' : 'Pulsa "Instalar Magisk"',
    actions: fwOk && !magiskInstalled ? [{ label: '⬇ Instalar Magisk', action: 'install-magisk' }] : [],
  });

  // 5 — enviar AP al teléfono (automático)
  list.push({
    t: 'Enviar el archivo AP al teléfono',
    d: 'La app copia el AP a la carpeta <b>Download</b> del teléfono, sola:' +
       '<ol>' +
       '<li>Pulsa <b>"📂 Elegir archivo…"</b> → se abre el Finder de macOS.</li>' +
       '<li>Ve a tu carpeta de Descargas → carpeta del firmware → selecciona el <b>AP_...tar.md5</b>.</li>' +
       '<li>Pulsa <b>"📤 Enviar al teléfono"</b> y espera (son ~4 GB, varios minutos). <b>No desconectes el cable.</b></li>' +
       '</ol>',
    warn: 'El diálogo del Finder puede abrirse <b>detrás</b> de la ventana del navegador. Si pulsas y no lo ves, búscalo en el Dock o minimiza el navegador.',
    status: magiskInstalled ? (apPushed ? 'done' : 'active') : 'todo',
    live: apPushed ? 'AP enviado al teléfono ✓' : (picked.ap ? 'AP elegido — pulsa "Enviar al teléfono"' : 'Elige el AP abajo'),
    browse: 'ap', browseHint: 'Elige el AP_...tar.md5 (el archivo más grande)',
    actions: [{ label: '📤 Enviar al teléfono', action: 'push-file', fileKey: 'ap' }],
  });

  // 6 — parchear en Magisk (manual en el tel.) + traer resultado (automático)
  list.push({
    t: 'Parchear el AP con Magisk (en el teléfono)',
    d: 'Aquí SÍ tocas el <b>teléfono</b>, en la app Magisk. Es lo que le da el root al archivo:' +
       '<ol>' +
       '<li>Abre la app <b>Magisk</b>. Arriba, junto a "Magisk", toca <b>Instalar / Install</b>.</li>' +
       '<li>Elige <b>"Seleccionar y parchear un archivo" / "Select and Patch a File"</b>.</li>' +
       '<li>Ve a la carpeta <b>Download</b> y toca el <b>AP_...tar.md5</b>.</li>' +
       '<li>Toca <b>"Let\'s Go" / Adelante</b> (o desliza la flecha) → espera ~1 minuto.</li>' +
       '<li>Cuando termine (crea un <b>magisk_patched_...tar</b>), vuelve aquí y pulsa <b>"📥 Traer boot parcheado"</b> — la app lo trae sola y extrae boot + recovery + vbmeta.</li>' +
       '</ol>',
    status: apPushed ? (bootReady ? 'done' : 'active') : 'todo',
    live: bootReady ? 'Archivos con root listos en la Mac ✓' : 'Cuando Magisk termine, pulsa "Traer boot parcheado"',
    actions: apPushed ? [{ label: '📥 Traer boot parcheado', action: 'pull-patched' }] : [],
  });

  // 7 — desbloquear bootloader (verificado EN VIVO)
  list.push({
    t: 'Desbloquear el bootloader',
    d: 'Este es el paso <b>irreversible</b>. Hazlo con calma:' +
       '<ol>' +
       '<li><b>Apaga</b> el teléfono por completo y <b>desconecta el cable</b>.</li>' +
       '<li>Mantén <span class="kbd">Vol Arriba</span> + <span class="kbd">Vol Abajo</span> juntos y <b>conecta el cable USB</b> → sale una pantalla azul de advertencia.</li>' +
       '<li>Ahí, <b class="ok">MANTÉN PRESIONADO Vol Arriba</b> unos 3-5 segundos (un HOLD largo) hasta que aparezca <b>"Unlock bootloader?"</b>.</li>' +
       '<li>Confirma con <span class="kbd">Vol Arriba</span> → se borra todo, se reinicia solo.</li>' +
       '<li>Reconfigura: <b>conéctate a WiFi</b> y espera ~2 min (Samsung confirma el desbloqueo), salta la cuenta de Google, y <b>repite los pasos 1 y 2</b> (activar Depuración USB y OEM Unlock).</li>' +
       '</ol>',
    warn: '<b class="bad">❌ Un TOQUE de Vol Arriba</b> solo entra a modo Download (NO desbloquea). <b class="ok">✅ Hay que MANTENERLO</b> hasta ver "Unlock bootloader?". Activar "OEM Unlock" en ajustes NO basta por sí solo.',
    warnErr: true,
    status: bootReady ? (unlocked ? 'done' : 'active') : 'todo',
    live: unlocked ? '✓ Bootloader DESBLOQUEADO (estado "orange") — verificado' : (bootReady ? 'Aún bloqueado — hazlo en el teléfono (la app lo detecta solo)' : 'Primero termina los pasos anteriores'),
    danger: true,
  });

  // 8 — flashear (automático) — boot + recovery + vbmeta
  list.push({
    t: 'Flashear el root (automático)',
    d: 'Todo automático. Pulsa <b>"⚡ Flashear con root"</b> y la app sola:' +
       '<ol>' +
       '<li>Reinicia el teléfono a la pantalla <b>Download</b> por software (verás "Downloading… Do not turn off"; es normal).</li>' +
       '<li>Flashea con Heimdall <b>boot + recovery + vbmeta</b> a la vez (así funciona en cualquier tipo de equipo).</li>' +
       '</ol>' +
       '<b>No toques ni desconectes el teléfono</b> mientras trabaja (~1 min).',
    warn: 'Si ves el botón <b>"Compilar/instalar Heimdall"</b>, púlsalo primero (tarda 1-2 min: es la herramienta de flasheo, no viene lista en Mac). El mensaje "Failed to receive session end confirmation" al final es <b>normal</b> — lo que cuenta es "upload successful".',
    status: (unlocked && bootReady) ? (rooted ? 'done' : 'active') : 'todo',
    live: rooted ? 'Flasheado ✓' : (!s.tools.heimdall ? 'Falta Heimdall — instálalo con el botón' : (unlocked && bootReady ? 'Listo para flashear' : 'Espera: bootloader desbloqueado + archivos listos')),
    actions: [
      !s.tools.heimdall ? { label: '🔧 Compilar/instalar Heimdall', action: 'install-heimdall', ghost: true } : null,
      (unlocked && bootReady) ? { label: '⚡ Flashear con root', action: 'flash-boot-samsung', danger: true, confirm: 'Se flasheará boot + recovery + vbmeta con root. ¿Continuar?' } : null,
    ].filter(Boolean),
    danger: true,
  });

  // 9 — cómo arrancar con root (¡clave para "Ramdisk: No"!)
  list.push({
    t: 'Arrancar CON root (lee bien según tu equipo)',
    d: 'Primero mira en la app <b>Magisk</b> el valor <b>"Ramdisk"</b> (arriba). Define cómo arrancas:' +
       '<ol>' +
       '<li><b>Si dice "Ramdisk: Yes"</b> → arranca normal (mantén Vol Abajo+Power para reiniciar). Ya tienes root. Si sale la pantalla roja <b>"integrity_failed / data may be corrupt"</b>, elige <b>Factory data reset</b> → <b>Reboot system now</b>, reconfigura y reactiva Depuración USB.</li>' +
       '<li><b>Si dice "Ramdisk: No"</b> (como el Galaxy A30): el arranque normal <b>NO</b> tiene root. Cada vez que quieras root: <b>apaga</b> → mantén <span class="kbd">Vol Arriba</span> + <span class="kbd">Power</span> → y suelta según el aviso de abajo.</li>' +
       '</ol>',
    warn: 'Solo para <b>"Ramdisk: No"</b> — el momento de soltar lo es TODO:<br>' +
          '<b class="ok">✅ Suelta TODO en la pantalla NARANJA de advertencia</b> = arranca con root.<br>' +
          '<b class="bad">❌ Soltar en el logo "SAMSUNG"</b> = arranca sin root.<br>' +
          '<b class="bad">❌ Seguir apretando Vol Arriba</b> = entra al menú de recovery.<br>' +
          'Si te equivocas, no pasa nada: apaga y repite. Hay que hacerlo en <b>cada</b> arranque.',
    status: rooted ? 'done' : 'todo',
    live: rooted ? '✓ Arrancó con root' : 'Tras flashear',
  });

  // 10 — verificar root
  list.push({
    t: 'Verificar el root 🎉',
    d: 'Pulsa <b>"✓ Verificar root"</b>. La app pide un acceso root de prueba:' +
       '<ol>' +
       '<li><b>Mira el teléfono</b>: puede salir un aviso de Magisk pidiendo permiso → toca <b class="ok">Conceder / Grant</b> (tienes ~10 seg).</li>' +
       '<li>Si la app muestra <b>"uid=0"</b> → ¡tienes root! 🎉</li>' +
       '</ol>' +
       'Confírmalo también abriendo <b>Magisk</b>: debe decir <b>"Instalado 30.x"</b> (ya no "No disponible") y aparece el botón "Desinstalar Magisk".',
    status: rooted ? 'done' : 'active',
    live: rooted ? '¡ROOT ACTIVO Y VERIFICADO! 🎉' : (ROOT ? (ROOT.detail || 'Aún no — revisa el teléfono') : 'Pulsa "Verificar root"'),
    actions: [{ label: '✓ Verificar root', action: 'check-root' }],
  });

  return list;
}

function fastbootSteps(s, connect, oem) {
  const d = s.device || {};
  const inFastboot = s.mode === 'fastboot';
  const unlocked = s.fastboot?.unlocked === true;
  const patchOk = manual.magisk || picked.magisk;
  const list = [connect, oem];

  list.push({
    t: 'Reiniciar al bootloader (fastboot)',
    d: 'Desde Android con OEM Unlock activo, reinicia al modo bootloader.',
    status: oem.status === 'done' ? (inFastboot ? 'done' : 'active') : 'todo',
    live: inFastboot ? 'En modo fastboot ✓' : 'Pulsa el botón cuando el OEM Unlock esté activo',
    actions: s.mode === 'android' ? [{ label: 'Reiniciar al bootloader', action: 'reboot-bootloader' }] : [],
  });

  list.push({
    t: 'Desbloquear el bootloader — irreversible (borra el teléfono)',
    d: 'Ejecuta el desbloqueo. El teléfono te pedirá <b>confirmar con los botones de volumen</b> (eso no se puede automatizar, es seguridad).',
    status: inFastboot ? (unlocked ? 'done' : 'active') : 'todo',
    live: unlocked ? 'Bootloader desbloqueado ✓' : inFastboot ? 'Aún bloqueado — pulsa desbloquear y confirma en el teléfono' : 'Espera al modo fastboot',
    actions: inFastboot && !unlocked ? [{ label: 'Desbloquear bootloader', action: 'fastboot-unlock', danger: true, confirm: 'Esto BORRARÁ el teléfono. ¿Continuar?' }] : [],
    danger: true,
  });

  list.push({
    t: 'Parchear boot.img con Magisk',
    d: 'Extrae el <b>boot.img</b> de tu firmware, párchealo en la app Magisk (Install → Select and Patch a File) y trae el <b>magisk_patched.img</b> a la Mac.',
    status: unlocked ? (patchOk ? 'done' : 'active') : 'todo',
    live: patchOk ? 'boot parcheado localizado ✓' : 'Localiza el magisk_patched.img abajo',
    browse: 'magisk', browseHint: 'Busca <b>magisk_patched_....img</b>',
    manualKey: 'magisk',
  });

  list.push({
    t: 'Flashear el boot parcheado (root)',
    d: 'Escribe el boot parcheado. Al reiniciar, abre Magisk para terminar la instalación.',
    status: patchOk && unlocked ? 'active' : 'todo',
    live: picked.magisk ? ('Archivo: ' + picked.magisk.split('/').pop()) : 'Primero elige el magisk_patched.img',
    actions: picked.magisk ? [{ label: 'Flashear boot', action: 'flash-boot', danger: true, file: picked.magisk, confirm: '¿Flashear ' + picked.magisk.split('/').pop() + ' en la partición boot?' }] : [],
    danger: true,
  });
  return list;
}

// ---- render pasos ----
function computeStatuses(steps) {
  // el primer paso no-"done" es "active"; los demás no-done quedan "todo"
  let activeSet = false;
  for (const st of steps) {
    if (st.status === 'done') continue;
    if (!activeSet) { st.status = 'active'; activeSet = true; }
    else st.status = 'todo';
  }
  return steps;
}

function render() {
  renderDevice();
  renderNotes();
  const steps = computeStatuses(stepsFor(STATE));
  const c = $('steps'); c.innerHTML = '';
  steps.forEach((st, i) => {
    try { c.appendChild(renderStep(st, i)); }
    catch (e) {
      const err = document.createElement('div');
      err.className = 'step'; err.innerHTML = `<div class="mark">!</div><div class="body"><div class="t">${st.t || 'Paso'}</div><div class="note err" style="margin-top:6px">Error al mostrar este paso: ${e.message}</div></div>`;
      c.appendChild(err);
    }
  });
  ensureFwLoaded();
}

function renderNotes() {
  const n = $('notes'); n.innerHTML = '';
  const s = STATE; if (!s) return;
  const d = s.device;
  // ✅ Si el teléfono YA tiene root, avísalo bien grande arriba de todo.
  if (d && d.rooted) {
    n.innerHTML += `<div class="note ok"><b>✅ Este teléfono YA tiene root.</b> Detectado ${d.rootVersion || 'root activo'} — no necesitas volver a rootearlo. (Si buscabas verificarlo, listo.)</div>`;
  }
  if (!s.tools?.adb) n.innerHTML += `<div class="note err">Falta <b>adb</b>. Instálalo: macOS <code>brew install --cask android-platform-tools</code> · Linux <code>sudo apt install adb</code></div>`;
  (s.notes || []).forEach((m) => n.innerHTML += `<div class="note">${m}</div>`);
  if (d && d.family === 'samsung' && s.mode === 'android' && !d.rooted)
    n.innerHTML += `<div class="note">Samsung: desbloquear el bootloader <b>quema Knox de forma permanente</b> (adiós Samsung Pay, Secure Folder y garantía).</div>`;
}

function renderStep(st, i) {
  const el = document.createElement('div');
  el.className = 'step ' + st.status;
  const mark = st.status === 'done' ? '✓' : (i + 1);
  el.innerHTML = `
    <div class="mark">${mark}</div>
    <div class="body">
      <div class="t">${st.t}</div>
      <div class="d">${st.d}</div>
      ${st.warn ? `<div class="stepwarn ${st.warnErr ? 'err' : ''}">${st.warn}</div>` : ''}
      <div class="live">${st.live || ''}</div>
    </div>`;
  const body = el.querySelector('.body');

  // acciones
  if (st.actions && st.actions.length) {
    const wrap = document.createElement('div'); wrap.className = 'actions';
    st.actions.forEach((a) => {
      const b = document.createElement('button');
      b.className = 'act' + (a.danger ? ' danger' : a.ghost ? ' ghost' : '');
      b.textContent = a.label;
      const fileArg = a.file || (a.fileKey ? picked[a.fileKey] : undefined);
      if (a.fileKey && !fileArg) { b.disabled = true; b.title = 'Primero elige el archivo'; }
      b.onclick = async () => {
        if (a.confirm && !confirm(a.confirm)) return;
        b.disabled = true; const orig = b.textContent; b.textContent = '⏳ trabajando…';
        await action(a.action, fileArg ? { file: fileArg } : {});
        b.disabled = false; b.textContent = orig;
      };
      wrap.appendChild(b);
    });
    body.appendChild(wrap);
  }

  // panel de firmware — muestra AUTOMÁTICO qué descargar
  if (st.fw) {
    const info = document.createElement('div');
    info.style.cssText = 'margin-top:12px;background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:16px';
    if (!FW || FW.loading) {
      info.innerHTML = '<div style="color:var(--dim)">🔎 Detectando el firmware correcto de tu teléfono…</div>';
    } else if (FW.firmware) {
      const safe = /U?8/i.test(FW.bootloader || '');
      const pda = FW.firmware.split('/')[0];
      info.innerHTML =
        '<div style="font-size:12px;letter-spacing:.5px;color:var(--accent);font-weight:700;margin-bottom:10px">⬇ DESCARGA EXACTAMENTE ESTO</div>' +
        fwRow('Modelo', FW.model) +
        fwRow('Región (CSC)', FW.region) +
        fwRow('Versión', pda) +
        `<div style="font:11.5px/1.5 ui-monospace,Menlo,monospace;color:var(--dim);margin-top:10px;word-break:break-all">Versión completa: ${FW.firmware}</div>` +
        `<div style="color:${safe ? 'var(--ok)' : 'var(--err)'};font-size:13px;margin-top:8px">${safe ? '✓ Compatible con tu teléfono — seguro (mismo bootloader ' + (FW.bootloader || '') + ')' : '⚠ Revisa el bootloader antes de flashear'}</div>`;
    } else {
      info.innerHTML = '<div class="note err" style="margin:0">No se pudo detectar el firmware. Conecta el teléfono en modo Android y pulsa "Buscar de nuevo".</div>';
    }
    body.appendChild(info);

    const row = document.createElement('div'); row.className = 'actions'; row.style.marginTop = '10px';
    const pda = FW && FW.firmware ? FW.firmware.split('/')[0] : '';
    const samfwUrl = FW && FW.firmware ? `https://samfw.com/firmware/${FW.model}/${FW.region}/${pda}` : 'https://samfw.com';
    row.appendChild(mkbtn('Descargar en samfw.com', false, false, () => post('open-url', { url: samfwUrl })));
    row.appendChild(mkbtn('Descargar con Bifrost', false, true, () => post('open-url', { url: 'https://github.com/zacharee/SamloaderKotlin/releases/latest' })));
    row.appendChild(mkbtn('🔄 Buscar de nuevo', false, true, async () => { FW_FOR = null; await ensureFwLoaded(); }));
    if (st.manualKey) row.appendChild(mkbtn(manual[st.manualKey] ? 'Descargado ✓ (deshacer)' : 'Ya lo descargué', false, true, () => { manual[st.manualKey] = !manual[st.manualKey]; saveManual(); render(); }));
    body.appendChild(row);
  }

  // selector de archivo nativo (macOS) + confirmar manual
  if (st.browse) {
    const wrap = document.createElement('div'); wrap.className = 'actions';
    const hint = (st.browseHint || 'Selecciona el archivo').replace(/<[^>]+>/g, '');
    const bb = mkbtn('📂 Elegir archivo…', false, true, async (b) => {
      b.textContent = 'Abriendo selector…';
      const r = await post('pick-file', { prompt: hint });
      b.textContent = '📂 Elegir archivo…';
      if (r && r.ok && r.path) { picked[st.browse] = r.path; render(); }
    });
    wrap.appendChild(bb);
    if (st.manualKey) {
      const mb = mkbtn(manual[st.manualKey] ? 'Hecho ✓ (deshacer)' : 'Marcar como hecho', false, true, () => {
        manual[st.manualKey] = !manual[st.manualKey]; saveManual(); render();
      });
      wrap.appendChild(mb);
    }
    body.appendChild(wrap);
    if (picked[st.browse]) {
      const p = document.createElement('div');
      p.style.cssText = 'font-size:12.5px;color:var(--ok);margin-top:8px;word-break:break-all';
      p.textContent = '📄 ' + picked[st.browse].split('/').pop();
      body.appendChild(p);
    }
  }
  return el;
}

// ---- fila etiqueta/valor para el panel de firmware ----
function fwRow(label, val) {
  return `<div style="display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px solid var(--line)">` +
    `<span style="color:var(--dim)">${label}</span>` +
    `<span style="font-weight:700;font-size:16px">${val || '?'}</span></div>`;
}

// ---- botón helper ----
function mkbtn(label, danger, ghost, onclick) {
  const b = document.createElement('button');
  b.className = 'act' + (danger ? ' danger' : ghost ? ' ghost' : '');
  b.textContent = label;
  b.onclick = async () => { b.disabled = true; try { await onclick(b); } finally { b.disabled = false; } };
  return b;
}

// ---- resultado de firmware ----
function renderFwResult(holder, r) {
  holder.innerHTML = '';
  const box = document.createElement('div');
  box.style.cssText = 'margin-top:10px;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:12px 14px';

  if (r.firmware) {
    const safe = /U?8/i.test(r.bootloader || '');
    box.innerHTML =
      `<div style="font-weight:600">Firmware correcto para tu ${r.model || ''}:</div>` +
      `<div style="font:12.5px/1.6 ui-monospace,Menlo,monospace;color:#b9c7ff;margin-top:4px">${r.firmware}</div>` +
      `<div style="color:var(--dim);font-size:13px;margin-top:6px">Región ${r.region || '?'} · Bootloader ${r.bootloader || '?'} · ${r.date || ''}</div>` +
      `<div class="${safe ? '' : 'note err'}" style="font-size:13px;margin-top:6px;color:${safe ? 'var(--ok)' : 'var(--err)'}">${safe ? '✓ Bootloader compatible con tu teléfono (seguro, sin anti-rollback)' : '⚠ Revisa el bootloader antes de flashear'}</div>`;
  }

  if (r.fusBlocked) {
    const n = document.createElement('div'); n.className = 'note';
    n.style.marginTop = '10px';
    n.innerHTML = r.combined;
    box.appendChild(n);
  } else if (r.downloading) {
    const n = document.createElement('div'); n.style.cssText = 'color:var(--ok);font-size:13px;margin-top:8px';
    n.textContent = '⬇ Descargando en ' + (r.dir || '~/Downloads/firmware-android') + ' (' + (r.file || '') + ')…';
    box.appendChild(n);
  } else if (r.pending) {
    const n = document.createElement('div'); n.style.cssText = 'color:var(--dim);font-size:13px;margin-top:8px';
    n.textContent = 'Iniciando descarga… revisa la carpeta ~/Downloads/firmware-android';
    box.appendChild(n);
  }

  // botones de descarga (Bifrost / samfw) — siempre útiles como respaldo
  const links = r.links || {};
  const bifrost = links.bifrost || 'https://github.com/zacharee/SamloaderKotlin/releases/latest';
  const samfw = links.samfw || (r.model && r.region ? `https://samfw.com/firmware/${r.model}/${r.region}${r.firmware ? '/' + r.firmware.split('/')[0] : ''}` : 'https://samfw.com');
  const row = document.createElement('div'); row.className = 'actions'; row.style.marginTop = '10px';
  row.appendChild(mkbtn('Descargar con Bifrost', false, true, () => action('open-url', { url: bifrost })));
  row.appendChild(mkbtn('Abrir en samfw.com', false, true, () => action('open-url', { url: samfw })));
  box.appendChild(row);

  holder.appendChild(box);
}

// ---- explorador ----
async function browseFiles(key, holder, hint, dir) {
  const r = await action('list-files', dir ? { dir } : {});
  if (!r.ok) { holder.innerHTML = `<div class="note err">${r.combined}</div>`; return; }
  const box = document.createElement('div');
  box.innerHTML = `<div class="d" style="margin:8px 0 4px">${hint || ''} — <span style="color:var(--dim)">${r.dir}</span></div>`;
  const list = document.createElement('div'); list.className = 'filelist';
  // subir un nivel + carpetas
  const up = r.dir.split('/').slice(0, -1).join('/') || '/';
  addRow(list, '⬆︎ ..', () => browseFiles(key, holder, hint, up));
  (r.dirs || []).forEach((dd) => addRow(list, '📁 ' + dd.name, () => browseFiles(key, holder, hint, dd.path)));
  (r.files || []).forEach((f) => addRow(list, '📄 ' + f.name, () => {
    picked[key] = f.path; render();
  }, picked[key] === f.path));
  box.appendChild(list); holder.innerHTML = ''; holder.appendChild(box);
}
function addRow(list, label, onClick, isPicked) {
  const row = document.createElement('div');
  row.innerHTML = `<span>${label}</span>${isPicked ? '<span class="picked">elegido ✓</span>' : ''}`;
  row.onclick = onClick; list.appendChild(row);
}

// ---- loop ----
fetchState();
setInterval(fetchState, 2500);
