// ── Fecha local segura (evita bug UTC que adelanta el día después de las 7pm) ──
function fechaHoy() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

/* ============================================================
   FIREBASE SETUP — INSTRUCCIONES
   ============================================================
   1. Ve a console.firebase.google.com
   2. Crea un proyecto → Firestore Database → Modo producción
   3. Ve a Configuración → Tus apps → Agrega app web (</>)
   4. Copia el objeto firebaseConfig que te da Firebase
   5. Reemplaza los valores REEMPLAZA_* en el bloque <script type="module">
      que está al inicio de este archivo (justo después del <title>)
   6. En Firestore → Reglas → pega esto:
      rules_version = '2';
      service cloud.firestore {
        match /databases/{database}/documents {
          match /{document=**} {
            allow read, write: if true;
          }
        }
      }
   7. ¡Listo! Los datos se sincronizan automáticamente en la nube.
      LocalStorage sigue funcionando como respaldo offline.
   ============================================================ */


// ── Clave de localStorage específica por usuario (evita fuga de datos entre perfiles) ──
function dbKey() {
  const u = window.__CURRENT_USER;
  if (!u || u.isAdmin) return 'finanzas_pro_v2_admin';
  return 'finanzas_pro_v2_' + u.id;
}

/* ============================================================
   STATE & STORAGE
   ============================================================ */
const STATE = {
  db: null,
  currentPage: 'dashboard',
  ingEditId: null,
  gasEditId: null,
};

/* ============================================================
   FIREBASE — Capa de datos
   loadDb()  → carga de Firestore (o localStorage como fallback)
   saveDb()  → guarda en Firestore Y localStorage (doble respaldo)
   ============================================================ */

// ── Fallback: cargar datos desde localStorage ──
function loadDbLocal() {
  const raw = localStorage.getItem(dbKey());
  STATE.db = raw ? JSON.parse(raw) : {
    ingresos: [], gastos: [], deudas: [], pass: [],
    prestamos: [], gastosFijos: [], inversiones: [], ventasInv: [], billeteras: [], transferencias: [],
    recordatorios: [], pendientes: []
  };
  if (!STATE.db.prestamos)      STATE.db.prestamos      = [];
  if (!STATE.db.gastosFijos)    STATE.db.gastosFijos    = [];
  if (!STATE.db.inversiones)    STATE.db.inversiones    = [];
  if (!STATE.db.ventasInv)      STATE.db.ventasInv      = [];
  if (!STATE.db.billeteras)     STATE.db.billeteras     = [];
  if (!STATE.db.transferencias) STATE.db.transferencias = [];
  if (!STATE.db.recordatorios)  STATE.db.recordatorios  = [];
  if (!STATE.db.pendientes)     STATE.db.pendientes     = [];
}

// ── Cargar datos ──
// Si este dispositivo ya tiene una copia local de los datos de ESTE usuario
// (la clave de localStorage es por usuario, así que nunca se ven datos de
// otro), se pinta al instante y la nube se sincroniza en segundo plano.
// Solo la primera vez (sin copia local) se muestra la pantalla de carga.
// Antes siempre se esperaba la nube con un mínimo forzado de 3,5 s y las 12
// colecciones se descargaban una por una: en datos móviles tardaba 6 s o más.
let _saveEpoch = 0;          // sube cada vez que el usuario guarda algo
let _syncEnCurso = null;
function hayCacheLocal() { return !!localStorage.getItem(dbKey()); }
const PENDING_KEY = () => 'fp_pending_sync_' + dbKey();

async function loadDb(silent = false) {
  loadDbLocal();
  const conCache = hayCacheLocal();

  if (!silent && conCache) {
    // Pintar ya con la copia local; sincronizar sin bloquear
    _syncEnCurso = _sincronizarFirebase(true).catch(err => console.error('Sync en segundo plano:', err));
    return;
  }

  if (!silent) showLoadingOverlay('Cargando tus datos...');
  try {
    await Promise.race([
      _sincronizarFirebase(silent),
      new Promise(resolve => setTimeout(resolve, silent ? 10000 : 15000)),
    ]);
  } catch (err) {
    console.error('Sincronización interrumpida, continuando con datos locales:', err);
  }
  if (!silent) hideLoadingOverlay();
}

async function _sincronizarFirebase(silent = false) {
  // Sin red en el teléfono: no tiene sentido esperar a Firebase
  if (!estaConectado() && navigator.onLine === false) {
    if (!silent) { try { toast('Sin conexión — mostrando datos guardados en este dispositivo', 'info'); } catch(e) {} }
    return;
  }
  // Esperar a que Firebase termine de autenticarse (máx. 10 s)
  if (!estaConectado()) {
    await new Promise(resolve => {
      const t = setTimeout(resolve, 10000);
      window.addEventListener('firebase-auth-ready', () => { clearTimeout(t); resolve(); }, { once: true });
    });
  }

  if (!window.__FB?.ready) {
    if (!silent) { try { toast('Sin conexión — mostrando datos guardados en este dispositivo', 'info'); } catch(e) {} }
    return;
  }

  try {
    // Cambios hechos sin conexión en una sesión anterior: se suben primero
    // para no pisarlos con la copia (más vieja) de la nube.
    if (localStorage.getItem(PENDING_KEY()) && hayCacheLocal() && STATE.db) {
      const cols = ['ingresos','gastos','deudas','pass','prestamos','gastosFijos','inversiones','ventasInv','billeteras','transferencias','recordatorios','pendientes'];
      await Promise.all(cols.map(col => window.__FB.saveCollection(col, STATE.db[col] || [])));
      localStorage.removeItem(PENDING_KEY());
      _pendingSync = false;
      console.log('Cambios sin conexión sincronizados');
      return;
    }

    const epochInicio = _saveEpoch;
    const data = await window.__FB.loadAll();
    // Si el usuario guardó algo mientras descargábamos, su versión local es la
    // más nueva (ya se subió a la nube): no la reemplazamos con la descarga.
    if (_saveEpoch !== epochInicio) return;

    const dbRemote = {
      ingresos:       data.ingresos       || [],
      gastos:         data.gastos         || [],
      deudas:         data.deudas         || [],
      pass:           data.pass           || [],
      prestamos:      data.prestamos      || [],
      gastosFijos:    data.gastosFijos    || [],
      inversiones:    data.inversiones    || [],
      ventasInv:      data.ventasInv      || [],
      billeteras:     data.billeteras     || [],
      transferencias: data.transferencias || [],
      recordatorios:  data.recordatorios  || [],
      pendientes:     data.pendientes     || [],
    };
    if (JSON.stringify(STATE.db) !== JSON.stringify(dbRemote)) {
      STATE.db = dbRemote;
      localStorage.setItem(dbKey(), JSON.stringify(dbRemote));
      if (typeof renderAll === 'function' && document.readyState !== 'loading') renderAll();
      console.log('Sincronizado con Firestore');
    }
    // PIN sync — solo el del administrador vive en fp_pin_hash. (Antes, al
    // entrar como otro usuario, su PIN se copiaba encima del PIN del admin
    // en este dispositivo y el admin quedaba sin poder entrar.)
    const _esAdminPin = !window.__CURRENT_USER || window.__CURRENT_USER.isAdmin;
    try {
      if (_esAdminPin && window.__FB.loadPin) {
        const hashRemoto = await window.__FB.loadPin();
        if (hashRemoto && hashRemoto.length === 64) localStorage.setItem('fp_pin_hash', hashRemoto);
        else if (!hashRemoto && localStorage.getItem('fp_pin_hash')) await window.__FB.savePin(localStorage.getItem('fp_pin_hash')).catch(()=>{});
      }
    } catch(e) {}
  } catch(err) {
    console.error('Error sincronizando Firebase:', err);
  }
}

// ── Guardar (Firebase + localStorage como doble respaldo) ──
// Rastrea qué colecciones han cambiado para sync selectivo
const _dirtyCollections = new Set();
function markDirty(col) { _dirtyCollections.add(col); }

/* ── Helper: registrar gasto aplicando 4x1000 si la billetera lo cobra ── */
function registrarGastoConGMF({ id, fecha, hora, monto, desc, cat, billeteraId, ...extra }) {
  const _ts = Date.now();
  STATE.db.gastos.push({ id: id || uid(), fecha, hora: hora || horaActual(), monto, desc, cat, billeteraId, ts: _ts, ...extra });
  const bill = getBilleteras().find(b => b.id === billeteraId);
  if (bill?.cobra4x1000 && monto > 0) {
    const gmf = Math.round(monto * 0.004);
    STATE.db.gastos.push({
      id: uid(), fecha, hora: hora || horaActual(), monto: gmf,
      desc: `4x1000 sobre ${fmt(monto)}`, cat: 'Impuestos',
      billeteraId, ts: _ts + 1, autoGenerado: true
    });
  }
}

/* ── Overlay de carga global ── */
function showLoading() {
  let ov = document.getElementById('loading-overlay');
  if (ov) { ov.style.display = 'flex'; return; }
  ov = document.createElement('div');
  ov.id = 'loading-overlay';
  ov.innerHTML = '<div class="loading-spinner"></div>';
  document.body.appendChild(ov);
}
function hideLoading() {
  const ov = document.getElementById('loading-overlay');
  if (ov) ov.style.display = 'none';
}

async function saveDb(coleccionesEspecificas = null) {
  // ── Aviso inmediato y NO bloqueante: "Guardando..." ──
  // Esto se muestra ANTES de tocar la red, así el usuario ve feedback al instante
  // y puede seguir usando la app mientras se guarda en segundo plano.
  showSavingToast();
  _saveEpoch++;

  // Siempre guardar en localStorage primero (respaldo inmediato)
  localStorage.setItem(dbKey(), JSON.stringify(STATE.db));

  // Si Firebase ya está listo, guardar inmediatamente
  // Si no, esperar hasta 8 segundos a que se conecte
  if (!estaConectado()) {
    showSavingDot();
    const connected = await esperarFirebase(8000);
    if (!connected) {
      // Guardar en cola pendiente para sincronizar cuando vuelva la conexión
      _pendingSync = true;
      localStorage.setItem(PENDING_KEY(), '1');
      showSaveError({ message: 'Sin conexión — datos guardados localmente' });
      resolveSavingToast(true, '⚠️ Guardado localmente (sin conexión)');
      return false;
    }
  }

  showSavingDot();
  try {
    const toSave = coleccionesEspecificas ||
      ['ingresos','gastos','deudas','pass','prestamos','gastosFijos','inversiones','ventasInv','billeteras','transferencias','recordatorios','pendientes'];
    await Promise.all(
      toSave.map(col => window.__FB.saveCollection(col, STATE.db[col] || []))
    );
    _pendingSync = false;
    localStorage.removeItem(PENDING_KEY());
    showSaveSuccess();
    resolveSavingToast(true);
    return true;
  } catch (err) {
    console.error('Error guardando en Firebase:', err);
    _pendingSync = true;
    localStorage.setItem(PENDING_KEY(), '1');
    showSaveError(err);
    resolveSavingToast(false);
    return false;
  }
}

/* ============================================================
   TOAST DE GUARDADO — no bloqueante
   Se muestra al instante ("Guardando...") y se transforma en
   "Guardado" (o "Error al guardar") cuando la operación termina.
   Mientras tanto la app sigue 100% usable — esto es solo un aviso,
   no una capa que bloquee la pantalla.
   ============================================================ */
let _savingToastEl = null;
let _savingToastCount = 0; // soporta varios guardados encimados sin duplicar el toast
let _savingToastShownAt = 0;
function showSavingToast() {
  _savingToastCount++;
  if (_savingToastEl) return; // ya hay uno visible, no duplicar
  const c = document.getElementById('toast-container');
  if (!c) return;
  const el = document.createElement('div');
  el.className = 'toast info toast-saving';
  el.innerHTML = `<span class="toast-ico"><span class="toast-spinner"></span></span><span class="toast-txt">Guardando…</span>`;
  c.appendChild(el);
  _savingToastEl = el;
  _savingToastShownAt = Date.now();
}
function resolveSavingToast(ok = true, customMsg = null) {
  _savingToastCount = Math.max(0, _savingToastCount - 1);
  if (_savingToastCount > 0) return; // todavía hay otro guardado en curso, esperar a que termine
  const el = _savingToastEl;
  if (!el) return;
  // El guardado ahora es tan rápido (guarda solo lo que cambió, no toda la
  // colección) que el aviso podía aparecer y desaparecer en menos de un
  // parpadeo. Lo dejamos visible al menos 450ms para que siempre se note.
  const transcurrido = Date.now() - _savingToastShownAt;
  const espera = Math.max(0, 450 - transcurrido);
  setTimeout(() => {
    _savingToastEl = null;
    const c = el.parentNode;
    // Si la acción ya mostró su propio aviso de éxito, "Guardando" se va sin repetir
    const yaAvisado = ok && !customMsg && c && [...c.children].some(t => t !== el && !t._saliendo && t.classList.contains('success'));
    el.remove();
    if (!yaAvisado) toast(customMsg || (ok ? 'Guardado' : 'Error al guardar'), ok ? 'success' : 'error');
  }, espera);
}

// Espera a que Firebase esté listo, con timeout en ms
let _pendingSync = false;
function esperarFirebase(timeoutMs = 8000) {
  if (estaConectado()) return Promise.resolve(true);
  return new Promise(resolve => {
    const t = setTimeout(() => { resolve(false); }, timeoutMs);
    window.addEventListener('firebase-auth-ready', () => {
      clearTimeout(t);
      resolve(true);
    }, { once: true });
  });
}

// Cuando Firebase se conecta, sincronizar datos pendientes automáticamente
window.addEventListener('firebase-auth-ready', async () => {
  if (_pendingSync && STATE.db) {
    console.log('Firebase conectado — sincronizando datos pendientes...');
    toast('☁️ Sincronizando datos con la nube...', 'info');
    try {
      const cols = ['ingresos','gastos','deudas','pass','prestamos','gastosFijos','inversiones','ventasInv','billeteras','transferencias','recordatorios','pendientes'];
      await Promise.all(cols.map(col => window.__FB.saveCollection(col, STATE.db[col] || [])));
      _pendingSync = false;
      localStorage.removeItem(PENDING_KEY());
      toast('Datos sincronizados correctamente', 'success');
    } catch(e) {
      console.error('Error en sync pendiente:', e);
    }
  }
});

// ── Indicador visual de guardado ──
let _saveTimer = null;
function showSavingDot() {
  // Mostrar un pequeño punto de guardado en el topbar
  const dot = document.getElementById('fb-badge-dot');
  const txt = document.getElementById('fb-badge-txt');
  const badge = document.getElementById('fb-badge-topbar');
  if (!badge || !window.__FB?.ready) return;
  badge.style.display = 'flex';
  if (dot) dot.style.background = '#d97706';
  if (txt) txt.textContent = 'Guardando...';
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => {
    if (dot) dot.style.background = '#059669';
    if (txt) txt.textContent = 'Guardado';
    setTimeout(() => { badge.style.display = 'none'; }, 2000);
  }, 800);
}

// ── Feedback visual de guardado exitoso ──
function showSaveSuccess() {
  const dot   = document.getElementById('fb-badge-dot');
  const txt   = document.getElementById('fb-badge-txt');
  const badge = document.getElementById('fb-badge-topbar');
  if (!badge) return;
  clearTimeout(_saveTimer);
  badge.style.display = 'flex';
  if (dot) dot.style.background = '#059669';
  if (txt) txt.textContent = '✓ Guardado';
  _saveTimer = setTimeout(() => { badge.style.display = 'none'; }, 2500);
}

// ── Alerta de error al guardar en Firebase ──
let _saveErrorTimer = null;
function showSaveError(err) {
  const dot   = document.getElementById('fb-badge-dot');
  const txt   = document.getElementById('fb-badge-txt');
  const badge = document.getElementById('fb-badge-topbar');
  if (badge) {
    clearTimeout(_saveTimer);
    badge.style.display = 'flex';
    if (dot) dot.style.background = '#ef4444';
    if (txt) txt.textContent = '✕ Error al guardar';
  }

  // Toast con mensaje claro
  const esRed = err && (err.message?.includes('network') || err.code === 'unavailable' || err.message?.includes('Failed to fetch'));
  const msg = esRed
    ? '⚠️ Sin conexión — el dato se guardó localmente y se sincronizará cuando vuelva internet.'
    : '❌ No se pudo guardar en la nube. Revisa tu conexión e intenta de nuevo.';
  toast(msg, 'error');

  // Resetear badge después de 4 segundos
  clearTimeout(_saveErrorTimer);
  _saveErrorTimer = setTimeout(() => {
    if (badge) badge.style.display = 'none';
  }, 4000);
}

// ── Verificar conexión antes de cualquier escritura ──
function estaConectado() {
  return window.__FB && window.__FB.ready && window.__fbAuthReady === true;
}

function mostrarAvisoSinConexion() {
  // Quitar aviso anterior si existe
  const existing = document.getElementById('offline-block-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'offline-block-modal';
  modal.style.cssText = `
    position:fixed;inset:0;z-index:99999;
    background:rgba(0,0,0,0.6);
    display:flex;align-items:center;justify-content:center;
    padding:20px;
  `;
  modal.innerHTML = `
    <div style="
      background:#1e293b;border-radius:16px;padding:32px 28px;
      max-width:380px;width:100%;text-align:center;
      box-shadow:0 20px 60px rgba(0,0,0,0.5);
      border:1px solid #334155;
    ">
      <div style="font-size:2.8rem;margin-bottom:12px;">📡</div>
      <h2 style="color:#f8fafc;font-size:1.2rem;margin-bottom:10px;">Sin conexión</h2>
      <p style="color:#94a3b8;font-size:.9rem;line-height:1.6;margin-bottom:24px;">
        No hay conexión con la nube en este momento.<br>
        <strong style="color:#f8fafc;">No puedes hacer cambios</strong> hasta que se restablezca la conexión para evitar pérdida de datos.
      </p>
      <div style="display:flex;gap:10px;justify-content:center;">
        <button onclick="intentarReconectar()" style="
          background:#3b82f6;color:white;border:none;
          padding:10px 20px;border-radius:8px;
          font-size:.9rem;font-weight:600;cursor:default;
        ">🔄 Reintentar</button>
        <button onclick="document.getElementById('offline-block-modal').remove()" style="
          background:#334155;color:#94a3b8;border:none;
          padding:10px 20px;border-radius:8px;
          font-size:.9rem;cursor:default;
        ">Cerrar</button>
      </div>
    </div>
  "`;
  document.body.appendChild(modal);
}

async function intentarReconectar() {
  const modal = document.getElementById('offline-block-modal');
  if (modal) {
    modal.querySelector('h2').textContent = 'Reconectando...';
    modal.querySelector('p').textContent = 'Verificando conexión con Firebase...';
    modal.querySelector('button').disabled = true;
  }
  // Esperar un momento y verificar
  await new Promise(r => setTimeout(r, 1500));
  if (estaConectado()) {
    if (modal) modal.remove();
    toast(' Conexión restablecida', 'success');
    updateFbStatus(true);
  } else {
    if (modal) {
      modal.querySelector('h2').textContent = 'Sin conexión';
      modal.querySelector('p').innerHTML = 'Sigue sin conexión con la nube.<br><strong style="color:#f8fafc;">No puedes hacer cambios</strong> hasta que se restablezca.';
      modal.querySelector('button').disabled = false;
    }
  }
}

// ── Guardar un solo item de una colección (más rápido que batch) ──
async function saveItem(colName, item) {
  if (!estaConectado()) { await esperarFirebase(5000); }
  if (!estaConectado()) { mostrarAvisoSinConexion(); return false; }

  // Actualizar STATE primero (UI inmediata)
  const arr = STATE.db[colName] || [];
  const idx = arr.findIndex(i => i.id === item.id);
  if (idx !== -1) arr[idx] = item; else arr.push(item);
  STATE.db[colName] = arr;

  // Guardar localStorage
  localStorage.setItem(dbKey(), JSON.stringify(STATE.db));
  showSavingDot();

  // Guardar en Firebase
  try {
    await window.__FB.save(colName, item);
    showSaveSuccess();
    return true;
  } catch(err) {
    // Revertir el cambio en STATE si Firebase falló
    if (arr.findIndex(i => i.id === item.id) !== -1) {
      STATE.db[colName] = arr.filter(i => i.id !== item.id);
      localStorage.setItem(dbKey(), JSON.stringify(STATE.db));
    }
    console.error('Firebase saveItem error:', err);
    showSaveError(err);
    return false;
  }
}

// ── Eliminar un item de una colección ──
async function deleteItem(colName, id) {
  if (!estaConectado()) { mostrarAvisoSinConexion(); return false; }

  const backup = [...(STATE.db[colName] || [])];
  STATE.db[colName] = backup.filter(i => i.id !== id);
  localStorage.setItem(dbKey(), JSON.stringify(STATE.db));
  showSavingDot();

  try {
    await window.__FB.remove(colName, id);
    showSaveSuccess();
    return true;
  } catch(err) {
    // Revertir si Firebase falló
    STATE.db[colName] = backup;
    localStorage.setItem(dbKey(), JSON.stringify(STATE.db));
    console.error('Firebase deleteItem error:', err);
    showSaveError(err);
    return false;
  }
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

// Convierte "03:45 PM" → "15:45" para input[type=time]
function horaToInputTime(horaStr) {
  if (!horaStr) return '';
  try {
    const match = horaStr.match(/(\d+):(\d+)\s*(AM|PM)?/i);
    if (!match) return '';
    let h = parseInt(match[1]);
    const m = String(parseInt(match[2])).padStart(2,'0');
    const ampm = (match[3]||'').toUpperCase();
    if (ampm === 'PM' && h !== 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return String(h).padStart(2,'0') + ':' + m;
  } catch { return ''; }
}

// Convierte "15:45" → "03:45 PM" para almacenar
function inputTimeToHora(val) {
  if (!val) return horaActual();
  try {
    const [hStr, mStr] = val.split(':');
    let h = parseInt(hStr);
    const m = mStr;
    const ampm = h >= 12 ? 'PM' : 'AM';
    if (h > 12) h -= 12;
    if (h === 0) h = 12;
    return String(h).padStart(2,'0') + ':' + m + ' ' + ampm;
  } catch { return horaActual(); }
}

// Convierte "03:45 PM" a minutos totales para comparación
function convertirHora(horaStr) {
  if (!horaStr) return 0;
  try {
    // Normalizar formato colombiano: "05:34 a. m." -> "05:34 AM"
    const normalizado = horaStr.replace(/a\.\s*m\./i, 'AM').replace(/p\.\s*m\./i, 'PM');
    const match = normalizado.match(/(\d+):(\d+)\s*(AM|PM)?/i);
    if (!match) return 0;
    let h = parseInt(match[1]);
    const m = parseInt(match[2]);
    const ampm = (match[3]||'').toUpperCase();
    if (ampm === 'PM' && h !== 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return h * 60 + m;
  } catch { return 0; }
}

// Captura la hora actual del dispositivo
function horaActual() {
  return new Date().toLocaleTimeString('es-CO', {
    hour: '2-digit', minute: '2-digit', hour12: true
  });
}

// Convierte un valor de <input type="time"> (HH:MM, 24h) al formato interno "hh:mm a. m./p. m."
function horaInputToInterno(hhmm) {
  if (!hhmm) return horaActual();
  const [hStr, mStr] = hhmm.split(':');
  let h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10);
  const ampm = h >= 12 ? 'p. m.' : 'a. m.';
  let h12 = h % 12;
  if (h12 === 0) h12 = 12;
  return `${String(h12).padStart(2,'0')}:${String(m).padStart(2,'0')} ${ampm}`;
}

// Convierte el formato interno "hh:mm a. m./p. m." al valor de <input type="time"> (HH:MM, 24h)
function horaInternoToInput(horaStr) {
  if (!horaStr) return '';
  const normalizado = horaStr.replace(/a\.\s*m\./i, 'AM').replace(/p\.\s*m\./i, 'PM');
  const match = normalizado.match(/(\d+):(\d+)\s*(AM|PM)?/i);
  if (!match) return '';
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = (match[3]||'').toUpperCase();
  if (ampm === 'PM' && h !== 12) h += 12;
  if (ampm === 'AM' && h === 12) h = 0;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
}

function formatFechaLarga(fechaStr) {
  if (!fechaStr) return '—';
  try {
    const [y, m, d] = fechaStr.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return date.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      .replace(/^\w/, c => c.toUpperCase());
  } catch { return fechaStr; }
}

// ── Tiempo relativo en español (para "último ingreso": hace 6 horas, etc.) ──
function tiempoRelativo(fechaISO) {
  if (!fechaISO) return 'Nunca';
  const entonces = new Date(fechaISO).getTime();
  if (isNaN(entonces)) return 'Nunca';
  const segundos = Math.floor((Date.now() - entonces) / 1000);
  if (segundos < 60)   return 'Hace un momento';
  const minutos = Math.floor(segundos / 60);
  if (minutos < 60)    return `Hace ${minutos} minuto${minutos===1?'':'s'}`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24)      return `Hace ${horas} hora${horas===1?'':'s'}`;
  const dias = Math.floor(horas / 24);
  if (dias < 30)       return `Hace ${dias} día${dias===1?'':'s'}`;
  const meses = Math.floor(dias / 30);
  if (meses < 12)      return `Hace ${meses} mes${meses===1?'':'es'}`;
  const anios = Math.floor(meses / 12);
  return `Hace ${anios} año${anios===1?'':'s'}`;
}
function fechaHoraCompleta(fechaISO) {
  if (!fechaISO) return '—';
  try {
    const d = new Date(fechaISO);
    return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' }) +
      ' · ' + d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  } catch { return '—'; }
}

/* ── Firebase UI helpers ── */
function showLoadingOverlay(msg = 'Cargando...') {
  const el = document.getElementById('fb-loading');
  const msgEl = document.getElementById('fb-loading-msg');
  if (el) { el.style.display = 'flex'; }
  if (msgEl) msgEl.textContent = msg;
}

function hideLoadingOverlay() {
  const el = document.getElementById('fb-loading');
  if (el) el.style.display = 'none';
}

function updateFbStatus(connected) {
  // Solo se avisa cuando NO hay conexión. El aviso "Firebase conectado"
  // tapaba botones en el celular y no le decía nada útil al usuario.
  const off = document.getElementById('ah-offline');
  if (off) off.style.display = connected ? 'none' : '';
  const badge = document.getElementById('fb-status');
  if (badge) badge.style.display = 'none';
}
window.addEventListener('offline', () => updateFbStatus(false));
window.addEventListener('online',  () => updateFbStatus(estaConectado()));

/* ============================================================
   SESIÓN & SEGURIDAD
   ============================================================ */

/* ── Perfil de usuario — clave única por usuario ── */
function _perfilKey(suffix) {
  const u = window.__CURRENT_USER;
  const uid = (!u || u.isAdmin) ? 'admin' : u.id;
  return `fp_perfil_${uid}_${suffix}`;
}

async function cargarPerfil() {
  let nombre = localStorage.getItem(_perfilKey('nombre')) || '';
  let foto   = localStorage.getItem(_perfilKey('foto'))   || '';

  // Sincronizar desde Firebase
  if (window.__FB?.ready && window.__FB.loadPerfil) {
    try {
      const remote = await window.__FB.loadPerfil();
      if (remote.nombre) { nombre = remote.nombre; localStorage.setItem(_perfilKey('nombre'), nombre); }
      if (remote.foto)   { foto   = remote.foto;   localStorage.setItem(_perfilKey('foto'),   foto);   }
    } catch(e) { console.warn('Perfil sync error:', e); }
  }

  const u = window.__CURRENT_USER;
  const nombreMostrar = nombre || (u && !u.isAdmin ? u.nombre : '') || 'Mi perfil';

  const nameEl = document.getElementById('sidebar-user-name');
  if (nameEl) nameEl.textContent = nombreMostrar;
  const nomCfg = document.getElementById('cfg-perfil-nombre');
  if (nomCfg) nomCfg.textContent = nombreMostrar;

  // Actualizar rol en sidebar
  const roleEl = document.getElementById('sidebar-user-role');
  if (roleEl) {
    const u = window.__CURRENT_USER;
    roleEl.textContent = (!u || u.isAdmin) ? 'Administrador' : 'Usuario';
    const rolCfg = document.getElementById('cfg-perfil-rol'); if (rolCfg) rolCfg.textContent = roleEl.textContent;
  }

  const inp = document.getElementById('config-nombre-input');
  if (inp) inp.value = nombre;

  _actualizarAvatarUI(foto);
}

function _actualizarAvatarUI(fotoB64) {
  const ids = [
    { img: 'sidebar-avatar-img', icon: 'sidebar-avatar-icon' },
    { img: 'config-avatar-img',  icon: 'config-avatar-icon'  },
  ];
  ids.forEach(({ img, icon }) => {
    const imgEl  = document.getElementById(img);
    const iconEl = document.getElementById(icon);
    if (imgEl && iconEl) {
      if (fotoB64) {
        imgEl.src = fotoB64;
        imgEl.style.display = 'block';
        iconEl.style.display = 'none';
      } else {
        imgEl.style.display = 'none';
        iconEl.style.display = '';
      }
    }
  });
  sincronizarAvatarEncabezado();
}

async function guardarNombrePerfil() {
  const val = (document.getElementById('config-nombre-input')?.value || '').trim();
  if (!val) return toast('Escribe un nombre', 'error');

  // Animación en el botón
  const btn = document.querySelector('[onclick="guardarNombrePerfil()"]');
  if (btn) { btn.textContent = '...'; btn.disabled = true; }

  localStorage.setItem(_perfilKey('nombre'), val);
  if (window.__FB?.ready && window.__FB.savePerfil) {
    try { await window.__FB.savePerfil(val, undefined); } catch(e) {}
  }
  await cargarPerfil();

  if (btn) { btn.textContent = '✓ Guardado'; setTimeout(() => { btn.textContent = 'Guardar'; btn.disabled = false; }, 1500); }
  toast('Nombre actualizado ', 'success');
}

async function subirFotoPerfil(input) {
  const file = input.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) return toast('La imagen debe pesar menos de 2MB', 'error');

  // Mostrar spinner en el avatar mientras sube
  const avatarEl = document.getElementById('config-avatar');
  const origContent = avatarEl?.innerHTML;
  if (avatarEl) {
    avatarEl.innerHTML = '<div class="loading-spinner" style="width:36px;height:36px;border-width:3px;border-color:rgba(37,99,235,.2);border-top-color:var(--accent);"></div>';
  }

  const reader = new FileReader();
  reader.onload = async e => {
    const img = new Image();
    img.onload = async () => {
      const canvas = document.createElement('canvas');
      const MAX = 200;
      let w = img.width, h = img.height;
      if (w > h) { if (w > MAX) { h = h * MAX / w; w = MAX; } }
      else        { if (h > MAX) { w = w * MAX / h; h = MAX; } }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      const b64 = canvas.toDataURL('image/jpeg', 0.8);
      localStorage.setItem(_perfilKey('foto'), b64);

      // Guardar en Firebase
      if (window.__FB?.ready && window.__FB.savePerfil) {
        try { await window.__FB.savePerfil(undefined, b64); } catch(e) {}
      }

      _actualizarAvatarUI(b64);
      // Restaurar el botón de cámara en el avatar
      if (avatarEl) {
        avatarEl.innerHTML = `
          <svg id="config-avatar-icon" xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="1.8"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          <img id="config-avatar-img" src="${b64}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%;">`;
        document.getElementById('config-avatar-icon').style.display = 'none';
        document.getElementById('config-avatar-img').style.display = 'block';
        // Animación de entrada
        avatarEl.style.animation = 'none';
        void avatarEl.offsetWidth;
        avatarEl.style.animation = 'pageEnter .4s cubic-bezier(.22,.68,0,1.2)';
      }
      toast('Foto actualizada ', 'success');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
  input.value = '';
}

/* ── Sistema universal de confirmación con PIN del usuario ── */
let _confirmPinCallback = null;

function pedirPinParaAccion(titulo, callback) {
  _confirmPinCallback = callback;
  const t = document.getElementById('confirm-pin-titulo');
  const inp = document.getElementById('confirm-pin-input');
  const err = document.getElementById('confirm-pin-error');
  if (t) t.textContent = titulo;
  if (inp) inp.value = '';
  if (err) { err.style.display = 'none'; err.textContent = ''; }
  openModal('modal-confirm-pin');
  setTimeout(() => { if (inp) inp.focus(); }, 150);
}

async function confirmarAccionConPin() {
  const inp = document.getElementById('confirm-pin-input');
  const err = document.getElementById('confirm-pin-error');
  const entered = inp?.value?.trim() || '';
  if (!entered) return;

  const enteredHash = await sha256(entered);
  const u = window.__CURRENT_USER;

  let correctHash;
  if (!u || u.isAdmin) {
    correctHash = localStorage.getItem('fp_pin_hash');
  } else {
    // Usuario: leer de Firebase
    try { correctHash = await window.__FB.loadPin(); } catch(e) { correctHash = null; }
  }

  if (enteredHash === correctHash) {
    closeModal('modal-confirm-pin');
    if (_confirmPinCallback) { _confirmPinCallback(); _confirmPinCallback = null; }
  } else {
    if (err) { err.textContent = 'PIN incorrecto.'; err.style.display = 'block'; }
    if (inp) { inp.value = ''; inp.classList.add('mov-del-shake'); setTimeout(() => inp.classList.remove('mov-del-shake'), 500); }
  }
}

/* ── Formateador de monto en tiempo real (ej: 1,000,000) ── */
function fmtMontoInput(input) {
  const prevLen = input.value.length;
  const pos = input.selectionStart;

  // Solo dígitos
  const raw = input.value.replace(/[^0-9]/g, '');
  if (!raw) { input.value = ''; return; }

  // Separador de miles manual con punto (estilo colombiano)
  const formatted = raw.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  input.value = formatted;

  // Ajustar cursor
  const diff = formatted.length - prevLen;
  const newPos = Math.max(0, pos + diff);
  input.setSelectionRange(newPos, newPos);
}

/* ── Leer valor numérico real de un input formateado ── */
function getMontoValue(id) {
  const el = document.getElementById(id);
  if (!el) return 0;
  return parseInt(el.value.replace(/[^0-9]/g, ''), 10) || 0;
}

/* ── SHA-256 helper (Web Crypto API) ── */
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
}

const SESSION_KEY = 'fp_session';
const SESSION_MS  = 30 * 60 * 1000; // duración por defecto
let _sessionTimer = null;

// ── Duración de la sesión elegida por cada persona (en minutos; 0 = nunca) ──
// Se guarda en este dispositivo, por usuario. El login la usa para fijar el
// vencimiento (campo "exp" de la sesión).
const SESION_OPCIONES = [[15, '15 minutos'], [30, '30 minutos'], [60, '1 hora'], [120, '2 horas'], [240, '4 horas'], [480, '8 horas'], [0, 'Nunca']];
function _sesionDurKey() { const u = window.__CURRENT_USER; return 'fp_sesion_dur_' + (u && !u.isAdmin ? u.id : 'admin'); }
function sesionDuracionMin() { const v = localStorage.getItem(_sesionDurKey()); return v === null ? 30 : Number(v); }

function _leerSesion() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; } }
// Momento en que vence (ms) o null si nunca vence. Sesiones antiguas: ts + 30 min.
function sesionVence(sess) {
  if (!sess) return 0;
  if ('exp' in sess) return sess.exp === null ? null : Number(sess.exp);
  return Number(sess.ts || 0) + SESSION_MS;
}

function sessionClear() {
  localStorage.removeItem(SESSION_KEY);
  clearTimeout(_sessionTimer);
}

function _scheduleSessionExpiry() {
  clearTimeout(_sessionTimer);
  const sess = _leerSesion();
  if (!sess) return;
  const exp = sesionVence(sess);
  if (exp === null) return; // "Nunca"
  // Se revisa de nuevo al vencer: puede haberse extendido (actividad u otra pestaña)
  _sessionTimer = setTimeout(() => {
    const ahora = _leerSesion(); const e = sesionVence(ahora);
    if (!ahora || (e !== null && Date.now() >= e)) { sessionClear(); window.location.replace('login.html'); }
    else _scheduleSessionExpiry();
  }, Math.min(Math.max(exp - Date.now(), 0), 2147483000));
}

function cambiarDuracionSesion(min) {
  min = Number(min);
  localStorage.setItem(_sesionDurKey(), String(min));
  const sess = _leerSesion() || {};
  sess.dur = min;
  sess.exp = min > 0 ? Date.now() + min * 60000 : null;
  localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
  _scheduleSessionExpiry(); sessionUpdateTimer();
  toast(min > 0 ? `La sesión se cerrará tras ${SESION_OPCIONES.find(o => o[0] === min)[1]}` : 'La sesión no se cerrará automáticamente', 'success');
}

// ── Si estás usando el sistema cuando la sesión está por vencer, se alarga ──
// Cuando faltan 5 minutos o menos y hubo actividad en los últimos 5 minutos,
// se suman 10 minutos, para no cortar algo que se esté haciendo.
let _ultimaActividad = Date.now();
['pointerdown', 'keydown', 'input', 'wheel', 'touchstart'].forEach(ev =>
  window.addEventListener(ev, () => { _ultimaActividad = Date.now(); }, { passive: true, capture: true }));
function _revisarExtensionSesion() {
  const sess = _leerSesion(); if (!sess) return;
  const exp = sesionVence(sess); if (exp === null) return;
  const resta = exp - Date.now();
  if (resta > 0 && resta <= 5 * 60000 && Date.now() - _ultimaActividad <= 5 * 60000) {
    sess.exp = exp + 10 * 60000;
    localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    _scheduleSessionExpiry();
    if (typeof toast === 'function') toast('Sesión extendida 10 minutos porque estás usando el sistema', 'info');
  }
}
setInterval(_revisarExtensionSesion, 20000);

function sessionUpdateTimer() {
  const el = document.getElementById('config-session-timer');
  if (!el) return;
  const sess = _leerSesion();
  if (!sess) { el.textContent = '—'; return; }
  const exp = sesionVence(sess);
  const pre = document.getElementById('config-session-pre');
  if (exp === null) { if (pre) pre.textContent = 'Sesión activa · '; el.textContent = 'sin cierre automático'; return; }
  if (pre) pre.textContent = 'Sesión activa · expira en ';
  const rem = exp - Date.now();
  if (rem <= 0) { el.textContent = 'expirada'; return; }
  const h = Math.floor(rem / 3600000), m = Math.floor((rem % 3600000) / 60000), sec = Math.floor((rem % 60000) / 1000);
  el.textContent = h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  const sel = document.getElementById('cfg-sesion-dur');
  if (sel && document.activeElement !== sel && sel.value !== String(sesionDuracionMin())) sel.value = String(sesionDuracionMin());
}



// Evita que clics repetidos en "Actualizar" disparen varias recargas en paralelo
// (eso era lo que dejaba la app "recargando" en bucle antes)
let _recargandoApp = false;

async function recargarApp() {
  if (_recargandoApp) return; // ya hay una recarga en curso: ignorar clics extra
  _recargandoApp = true;

  const page  = STATE.currentPage || 'dashboard';
  const param = STATE.navParam    || null;
  // Todos los botones de actualizar (encabezado y otros): el ícono gira suave
  const btns = [...document.querySelectorAll('[onclick="recargarApp()"]')];
  const inicio = performance.now();
  btns.forEach(b => { b.disabled = true; b.classList.add('recargando'); b.setAttribute('aria-busy', 'true'); });

  try {
    await loadDb(true);
    renderAllCompleto();
    // Forzar animación de entrada al actualizar
    navigate(page, param);
    toast('Datos actualizados ', 'success');
  } catch(e) {
    toast('Error al actualizar', 'error');
  } finally {
    // Que el giro se vea al menos un momento y termine la vuelta en curso (sin cortes)
    const resto = Math.max(0, 650 - (performance.now() - inicio));
    setTimeout(() => btns.forEach(b => {
      const svg = b.querySelector('svg');
      const fin = () => { b.classList.remove('recargando'); b.disabled = false; b.removeAttribute('aria-busy'); };
      if (svg && svg.getAnimations && svg.getAnimations().length) svg.addEventListener('animationiteration', fin, { once: true });
      else fin();
    }), resto);
    _recargandoApp = false; // vuelve a habilitar el botón para el próximo clic
  }
}

function lockApp() {
  sessionClear();
  window.location.replace('login.html');
}

// En el login se entra solo con el PIN, así que cada persona necesita uno propio.
async function _pinRepetido(pinHash, exceptoId) {
  if (!window.__FB?.pinEnUso) return false;
  try { return await window.__FB.pinEnUso(pinHash, exceptoId); }
  catch (e) { return false; }
}

async function changePin() {
  const oldVal = document.getElementById('m-pin-old').value;
  const nw     = document.getElementById('m-pin-new').value;
  const cf     = document.getElementById('m-pin-conf').value;
  const u      = window.__CURRENT_USER;
  const esAdmin = !u || u.isAdmin;

  if (!esAdmin) return toast('Solo el administrador puede cambiar tu PIN', 'error');
  if (nw.length < 4 || nw.length > 8) return toast('El nuevo PIN debe tener entre 4 y 8 dígitos', 'error');
  if (!/^\d+$/.test(nw)) return toast('El PIN sólo puede contener números', 'error');
  if (nw !== cf)          return toast('Los PINs no coinciden', 'error');

  const oldHash = await sha256(oldVal);
  let savedHash;

  if (esAdmin) {
    // Admin: verificar contra localStorage (con migración legacy)
    const leg = localStorage.getItem('fp_pin');
    if (leg) { localStorage.setItem('fp_pin_hash', await sha256(leg)); localStorage.removeItem('fp_pin'); }
    if (!localStorage.getItem('fp_pin_hash')) localStorage.setItem('fp_pin_hash', await sha256('1234'));
    savedHash = localStorage.getItem('fp_pin_hash');
  } else {
    // Usuario: verificar contra Firebase
    try { savedHash = await window.__FB.loadPin(); } catch(e) { savedHash = null; }
  }

  if (oldHash !== savedHash) return toast('PIN actual incorrecto', 'error');

  const newHash = await sha256(nw);
  if (newHash !== savedHash && await _pinRepetido(newHash, esAdmin ? 'admin' : u.id)) {
    return toast('Ese PIN ya lo usa otra persona. Elige uno distinto.', 'error');
  }

  if (esAdmin) {
    localStorage.setItem('fp_pin_hash', newHash);
    localStorage.removeItem('fp_pin');
  }

  if (window.__FB?.ready && window.__FB.savePin) {
    try {
      await window.__FB.savePin(newHash);
      toast('PIN actualizado ', 'success');
    } catch(e) {
      if (esAdmin) toast('PIN actualizado localmente', 'info');
      else toast('Error actualizando PIN', 'error');
    }
  } else {
    toast('PIN actualizado', 'success');
  }

  closeModal('modal-pin');
  ['m-pin-old','m-pin-new','m-pin-conf'].forEach(id => document.getElementById(id).value = '');
}

/* ============================================================
   INICIO — la sesión ya fue validada por index.html guard
   ============================================================ */
window.addEventListener('DOMContentLoaded', () => {
  _scheduleSessionExpiry();
  setInterval(sessionUpdateTimer, 1000);
  cargarPerfil();
  initApp().then(async () => {
    updateFbStatus(window.__FB && window.__FB.ready);
    cargarPerfil(); // recargar perfil desde Firebase una vez conectado
    // Si es usuario no-admin, cargar sus módulos y verificar que sigue activo
    const cu = window.__CURRENT_USER;
    if (cu && !cu.isAdmin && window.__FB?.ready) {
      try {
        const usuarios = await window.__FB.getUsuarios();
        const uData = usuarios.find(u => u.id === cu.id);
        if (uData) {
          if (uData.activo === false) {
            toast('Tu cuenta ha sido desactivada. Contacta al administrador.', 'error');
            setTimeout(() => lockApp(), 2500);
            return;
          }
          // Guardar módulos en sesión
          cu.modulos = uData.modulos || null; // null = todos
          const sess = JSON.parse(localStorage.getItem(SESSION_KEY));
          if (sess) { sess.user = cu; localStorage.setItem(SESSION_KEY, JSON.stringify(sess)); }
          window.__CURRENT_USER = cu;
          // Ocultar nav items sin acceso
          filtrarNavPorModulos(cu.modulos);
        }
      } catch(e) { console.warn('No se pudo verificar módulos:', e); }
    }
  });
  window.addEventListener('firebase-auth-ready', () => { updateFbStatus(true); }, { once: true });
});

function filtrarNavPorModulos(modulos) {
  if (!modulos) return; // null = acceso a todo
  document.querySelectorAll('.nav-btn[data-page], .bnav-btn[data-page], .drawer-item[data-page]').forEach(btn => {
    const page = btn.dataset.page;
    if (!page || page === 'dashboard' || page === 'config' || page.startsWith('__')) return;
    const modulo = page.split('-')[0];
    if (!modulos.includes(modulo)) btn.style.display = 'none';
  });
}

/* ============================================================
   APP INIT
   ============================================================ */
async function initApp() {
  // Mostrar el módulo "Gestión de usuarios" solo si es el administrador
  const esAdmin = !window.__CURRENT_USER || window.__CURRENT_USER.isAdmin;
  const navBtnAdmin = document.getElementById('nav-btn-admin-usuarios');
  const drawerBtnAdmin = document.getElementById('drawer-btn-admin-usuarios');
  if (navBtnAdmin) navBtnAdmin.style.display = esAdmin ? '' : 'none';
  if (drawerBtnAdmin) drawerBtnAdmin.style.display = esAdmin ? '' : 'none';

  await loadDb();          // espera Firestore (o localStorage)

  // Limpiar transferencias corruptas (sin monto válido o sin billeteras)
  if (STATE.db.transferencias && STATE.db.transferencias.length) {
    const antes = STATE.db.transferencias.length;
    STATE.db.transferencias = STATE.db.transferencias.filter(t =>
      t && Number(t.monto) > 0 && (t.origenId || t.origenNombre) && (t.destinoId || t.destinoNombre)
    );
    if (STATE.db.transferencias.length < antes) {
      await saveDb(['transferencias']);
    }
  }

  setDateLabels();
  populateMonthFilters();
  populateCatFilters();
  populateGFMesSel();
  autoResetGFIfNeeded();
  renderAll();

  // Restaurar última página visitada
  try {
    const sess = JSON.parse(localStorage.getItem('fp_session') || '{}');
    if (sess.lastPage && sess.lastPage !== 'dashboard') {
      navigate(sess.lastPage, sess.lastParam || null);
    }
  } catch(e) {}
}

function setDateLabels() {
  const now  = new Date();
  const opts = { weekday:'long', year:'numeric', month:'long', day:'numeric' };
  const str  = now.toLocaleDateString('es-CO', opts);
  const sidebarDateEl = document.getElementById('sidebar-date');
  if (sidebarDateEl) sidebarDateEl.textContent = str.charAt(0).toUpperCase() + str.slice(1);

  const monthName = now.toLocaleDateString('es-CO', { month:'long', year:'numeric' });
  document.getElementById('dash-month-label').textContent =
    'Resumen de ' + monthName.charAt(0).toUpperCase() + monthName.slice(1);

  // set default dates on forms
  const ymd = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  ['i-fecha','g-fecha','d-fecha','d-prox','m-abonar-fecha'].forEach(id => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = ymd;
  });
}

/* ============================================================
   NAVIGATION
   ============================================================ */
const PAGE_TITLES = {
  dashboard: 'Dashboard', ingresos: 'Ingresos',
  gastos: 'Gastos', deudas: 'Deudas', claves: 'Contraseñas', config: 'Configuración',
  prestamos: 'Préstamos a Terceros', fijos: 'Gastos Fijos',
  inversiones: 'Inversiones', 'detalle-inv': 'Detalle de Inversión', billeteras: 'Billeteras',
  pendientes: 'Pendientes', recordatorios: 'Recordatorios',
  'admin-usuarios': 'Usuarios',
};

// Título y descripción corta de cada módulo (encabezado de la página)
const MODULO_INFO = {
  dashboard:      ['Inicio',          'Tu dinero de un vistazo'],
  movimientos:    ['Movimientos',     'Tus ingresos y gastos'],
  ingresos:       ['Ingresos',        'Dinero que recibes'],
  gastos:         ['Gastos',          'Dinero que sale'],
  deudas:         ['Deudas',          'Lo que debes y tus abonos'],
  prestamos:      ['Préstamos',       'Dinero que te deben'],
  fijos:          ['Gastos fijos',    'Pagos que se repiten cada mes'],
  inversiones:    ['Inversiones',     'Productos, ventas y ganancias'],
  'detalle-inv':  ['Inversión',       'Detalle del producto'],
  billeteras:     ['Billeteras',      'Cuentas, bancos y efectivo'],
  reportes:       ['Reportes',        'Cómo te fue mes a mes'],
  claves:         ['Contraseñas',     'Tus accesos guardados'],
  recordatorios:  ['Recordatorios',   'Fechas y pagos por venir'],
  pendientes:     ['Pendientes',      'Tareas por hacer'],
  'admin-usuarios': ['Usuarios',      'Cuentas que usan la app'],
  config:         ['Configuración',   'Perfil, PIN y copias de seguridad'],
};
function actualizarEncabezado(page) {
  const info = MODULO_INFO[page] || [PAGE_TITLES[page] || 'Finanzas', ''];
  const t = document.getElementById('ah-title');
  const sub = document.getElementById('ah-sub');
  if (t) t.textContent = info[0];
  if (sub) {
    if (page === 'dashboard') {
      const f = new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
      sub.textContent = f.charAt(0).toUpperCase() + f.slice(1);
    } else sub.textContent = info[1];
  }
  document.title = info[0] + ' · Finanzas PRO';
}

function navigate(page, param=null) {
  setTimeout(updateMovFABVisibility, 50);
  actualizarEncabezado(page);
  closeQuickSheet();
  window.scrollTo({ top: 0 });
  if (page === 'movimientos') setTimeout(poblarMovMesMobile, 60);
  STATE.currentPage = page;
  STATE.navParam = param;
  // Persistir página actual en sessionStorage
  try {
    const sess = JSON.parse(localStorage.getItem('fp_session') || '{}');
    sess.lastPage = page;
    sess.lastParam = param || null;
    localStorage.setItem('fp_session', JSON.stringify(sess));
  } catch(e) {}
  document.querySelectorAll('.page').forEach(p => { p.classList.remove('active'); p.classList.remove('page-enter'); });
  const pageEl = document.getElementById('page-' + page);
  if (pageEl) {
    pageEl.classList.add('active');
    // Forzar reflow para que la animación se dispare siempre
    void pageEl.offsetWidth;
    pageEl.classList.add('page-enter');
    // Los bloques de la página entran escalonados; se limpia al terminar todos
    clearTimeout(pageEl._enterT);
    pageEl._enterT = setTimeout(() => pageEl.classList.remove('page-enter'), 900);
  }
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  const basePage = page.split('-')[0];
  const navBtn = document.querySelector(`.nav-btn[data-page="${page}"]`) ||
                 document.querySelector(`.nav-btn[data-page="${basePage}"]`) ||
                 document.querySelector(`.nav-btn[data-page="inversiones"]`);
  if(navBtn) navBtn.classList.add('active');
  closeSidebar();
  if(typeof updateBottomNav === 'function') updateBottomNav(page);
  if(page === 'detalle-inv') {
    renderDetalleInv(param);
  } else {
    renderAll();
  }
  if(page === 'config') { renderConfigUsuarios(); renderMisIngresos(); }
  // Verificar acceso a módulo para usuarios no-admin
  const cu = window.__CURRENT_USER;
  if (cu && !cu.isAdmin && cu.modulos && !['dashboard','config'].includes(page)) {
    if (!cu.modulos.includes(page.split('-')[0])) {
      toast('No tienes acceso a este módulo', 'error');
      navigate('dashboard');
    }
  }
}

function openSidebar() {
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('sidebar-overlay').classList.add('visible');
}
function closeSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-overlay').classList.remove('visible');
}

/* ── Mobile bottom nav ── */
function mobileNav(page) {
  navigate(page);
  // Update bottom nav active state
  updateBottomNav(page);
}

function updateBottomNav(page) {
  const btns = document.querySelectorAll('.bnav-btn[data-page]');
  btns.forEach(b => b.classList.remove('active'));
  // Mark the matching btn
  const target = document.querySelector(`.bnav-btn[data-page="${page}"]`);
  if (target) {
    target.classList.add('active');
  } else {
    // It's in the "more" drawer — highlight the "more" button
    const moreBtn = document.querySelector('.bnav-btn[data-page="__more"]');
    if (moreBtn) moreBtn.classList.add('active');
  }
  // Also update drawer items
  document.querySelectorAll('.drawer-item[data-page]').forEach(b => b.classList.remove('active'));
  const drawerTarget = document.querySelector(`.drawer-item[data-page="${page}"]`);
  if (drawerTarget) drawerTarget.classList.add('active');
}

/* ── Panel de acciones rápidas (botón + de la barra inferior) ── */
function toggleQuickSheet() {
  const sh = document.getElementById('quick-sheet');
  if (sh && sh.classList.contains('open')) closeQuickSheet(); else openQuickSheet();
}
function openQuickSheet() {
  closeDrawer();
  document.getElementById('quick-sheet')?.classList.add('open');
  document.getElementById('quick-overlay')?.classList.add('open');
  document.getElementById('bnav-plus')?.classList.add('open');
}
function closeQuickSheet() {
  document.getElementById('quick-sheet')?.classList.remove('open');
  document.getElementById('quick-overlay')?.classList.remove('open');
  document.getElementById('bnav-plus')?.classList.remove('open');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeQuickSheet(); closeDrawer(); } });

/* ── Forma curva de la barra flotante (joroba detrás del botón +) ── */
function dibujarFormaBarra() {
  const nav = document.getElementById('bottom-nav');
  const glass = document.getElementById('bnav-glass');
  const path = document.getElementById('bnav-shape-path');
  const svg = document.getElementById('bnav-shape');
  if (!nav || !glass || !path || nav.offsetWidth === 0) return;
  const w = nav.offsetWidth, top = 14, h = nav.offsetHeight, r = Math.min(30, (h - top) / 2);
  const cx = w / 2, half = 62;
  const d = [
    `M ${r} ${top}`, `L ${cx - half} ${top}`,
    `C ${cx - half + 26} ${top} ${cx - 30} 0 ${cx} 0`,
    `C ${cx + 30} 0 ${cx + half - 26} ${top} ${cx + half} ${top}`,
    `L ${w - r} ${top}`, `A ${r} ${r} 0 0 1 ${w} ${top + r}`,
    `L ${w} ${h - r}`, `A ${r} ${r} 0 0 1 ${w - r} ${h}`,
    `L ${r} ${h}`, `A ${r} ${r} 0 0 1 0 ${h - r}`,
    `L 0 ${top + r}`, `A ${r} ${r} 0 0 1 ${r} ${top}`, 'Z'
  ].join(' ');
  path.setAttribute('d', d);
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  glass.style.clipPath = `path('${d}')`;
  glass.style.webkitClipPath = `path('${d}')`;
}
window.addEventListener('resize', () => requestAnimationFrame(dibujarFormaBarra));
window.addEventListener('DOMContentLoaded', () => { dibujarFormaBarra(); setTimeout(dibujarFormaBarra, 300); });

/* ── Foto / inicial del perfil en el encabezado ── */
function sincronizarAvatarEncabezado() {
  const src = document.getElementById('sidebar-avatar-img');
  const img = document.getElementById('ah-avatar-img');
  const ini = document.getElementById('ah-avatar-ini');
  const nombre = (document.getElementById('sidebar-user-name')?.textContent || '').trim();
  if (!img || !ini) return;
  if (src && src.getAttribute('src') && src.style.display !== 'none') {
    img.src = src.getAttribute('src'); img.style.display = ''; ini.style.display = 'none';
  } else {
    img.style.display = 'none'; ini.style.display = '';
    if (nombre && nombre !== 'Mi perfil') ini.textContent = nombre.charAt(0).toUpperCase();
  }
}

function openDrawer() {
  closeQuickSheet();
  document.getElementById('bnav-drawer').classList.add('open');
  document.getElementById('drawer-overlay').classList.add('open');
}

function closeDrawer() {
  document.getElementById('bnav-drawer').classList.remove('open');
  document.getElementById('drawer-overlay').classList.remove('open');
}

// Swipe down to close drawer
(function() {
  let startY = 0;
  const drawer = document.getElementById ? document.getElementById('bnav-drawer') : null;
  if (!drawer) return;
  drawer.addEventListener('touchstart', e => { startY = e.touches[0].clientY; }, { passive: true });
  drawer.addEventListener('touchend', e => {
    const dy = e.changedTouches[0].clientY - startY;
    if (dy > 60) closeDrawer();
  }, { passive: true });
})();

/* ============================================================
   MODALS
   ============================================================ */
function openModal(id)  { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function showChangePinModal() {
  const u = window.__CURRENT_USER;
  if (u && !u.isAdmin) return toast('Solo el administrador puede cambiar tu PIN. Pídeselo a él.', 'info');
  openModal('modal-pin');
}
// Los usuarios no cambian su propio PIN: lo hace el administrador desde Usuarios.
function ocultarCambioPinNoAdmin() {
  const u = window.__CURRENT_USER;
  const el = document.getElementById('cfg-cambiar-pin');
  if (el) el.style.display = (u && !u.isAdmin) ? 'none' : '';
}
document.addEventListener('DOMContentLoaded', () => setTimeout(ocultarCambioPinNoAdmin, 0));
setInterval(ocultarCambioPinNoAdmin, 2000);

function confirmDeleteAll() {
  document.getElementById('m-delete-confirm').value = '';
  openModal('modal-delete-all');
}

function deleteAll() {
  if (document.getElementById('m-delete-confirm').value !== 'BORRAR') {
    return toast('Escribe BORRAR para confirmar', 'error');
  }
  STATE.db = { ingresos:[], gastos:[], deudas:[], pass:[], prestamos:[], gastosFijos:[], inversiones:[], ventasInv:[], billeteras:[], transferencias:[] };
  saveDb().then(() => {
    closeModal('modal-delete-all');
    renderAll();
    toast('Todos los datos fueron eliminados', 'info');
  });
}

/* ============================================================
   TOAST
   ============================================================ */
const _TOAST_ICO = {
  success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  error:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  info:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><line x1="12" y1="11" x2="12" y2="17"/><circle cx="12" cy="7" r=".6" fill="currentColor"/></svg>'
};
// Aviso pequeño abajo a la derecha: ícono, texto y una barra que marca el tiempo
function toast(msg, type = 'info') {
  const c = document.getElementById('toast-container');
  if (!c) return;
  if (!_TOAST_ICO[type]) type = 'info';
  const texto = String(msg).replace(/<[^>]*>/g, '');
  // El mismo aviso repetido se reinicia en vez de apilarse
  const igual = [...c.children].find(t => !t._saliendo && t.dataset.msg === type + texto);
  if (igual && igual._reiniciar) { igual._reiniciar(); return; }
  const dur = type === 'error' ? 4200 : 2800;
  const el = document.createElement('div');
  el.className = `toast ${type}`; el.dataset.msg = type + texto;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-ico">${_TOAST_ICO[type]}</span><span class="toast-txt"></span><i class="toast-barra"></i>`;
  el.querySelector('.toast-txt').textContent = texto;
  el.style.setProperty('--dur', dur + 'ms');
  const salir = () => {
    if (el._saliendo) return; el._saliendo = true; clearTimeout(el._t);
    const h = el.offsetHeight;
    if (!el.animate) { el.remove(); return; }
    const a = el.animate([
      { opacity: 1, transform: 'none', height: h + 'px', marginTop: '0px' },
      { opacity: 0, transform: 'translateX(28px)', height: h + 'px', marginTop: '0px', offset: .55 },
      { opacity: 0, transform: 'translateX(28px)', height: '0px', marginTop: '-8px', paddingTop: '0px', paddingBottom: '0px' }
    ], { duration: 400, easing: 'cubic-bezier(.4,0,.2,1)' });
    a.onfinish = () => el.remove();
  };
  el._reiniciar = () => {
    clearTimeout(el._t); el._t = setTimeout(salir, dur);
    const b = el.querySelector('.toast-barra'); b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
  };
  el.onclick = salir;
  el.onmouseenter = () => { clearTimeout(el._t); el.classList.add('pausa'); };
  el.onmouseleave = () => { el.classList.remove('pausa'); clearTimeout(el._t); el._t = setTimeout(salir, 1400); };
  c.appendChild(el);
  // Máximo 4 a la vez: el más viejo se va
  const vivos = [...c.children].filter(t => !t._saliendo);
  if (vivos.length > 4) vivos[0].click();
  el._t = setTimeout(salir, dur);
}

/* ============================================================
   HELPERS
   ============================================================ */
function fmt(n) {
  if (n == null || isNaN(n)) return '$0';
  return '$' + Number(n).toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function currentYM() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function ym(dateStr) {
  return dateStr ? dateStr.slice(0, 7) : '';
}

function monthLabel(ymStr) {
  if (!ymStr) return '';
  const [y, m] = ymStr.split('-');
  const d = new Date(Number(y), Number(m) - 1, 1);
  return d.toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
}

function getMonths(arr) {
  const set = new Set(arr.map(i => ym(i.fecha)).filter(Boolean));
  return [...set].sort().reverse();
}

function populateMonthFilters() {
  const allMonths = [...new Set([
    ...STATE.db.ingresos.map(i => ym(i.fecha)),
    ...STATE.db.gastos.map(g => ym(g.fecha)),
  ].filter(Boolean))].sort().reverse();

  ['i-filter-month', 'g-filter-month'].forEach(id => {
    const sel = document.getElementById(id);
    const cur = sel.value;
    sel.innerHTML = '<option value="">Todos los meses</option>';
    allMonths.forEach(m => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = monthLabel(m);
      if (m === cur) opt.selected = true;
      sel.appendChild(opt);
    });
  });
  // Repoblar días si hay mes seleccionado
  populateDayFilter('i-filter-month', 'i-filter-day', STATE.db.ingresos);
  populateDayFilter('g-filter-month', 'g-filter-day', STATE.db.gastos);
}

// Poblador de días: muestra los días que tienen registros
// Si hay un mes seleccionado, filtra por ese mes; si no, muestra todos los días
function populateDayFilter(monthSelId, daySelId, items) {
  const monthSel = document.getElementById(monthSelId);
  const daySel   = document.getElementById(daySelId);
  if (!monthSel || !daySel) return;

  const selMonth = monthSel.value;
  const curDay   = daySel.value;

  // Obtener días únicos que tienen registros
  let filtered = items;
  if (selMonth) filtered = items.filter(i => ym(i.fecha) === selMonth);

  const days = [...new Set(filtered.map(i => i.fecha).filter(Boolean))].sort().reverse();

  daySel.innerHTML = '<option value="">Todos los días</option>';
  days.forEach(d => {
    const opt = document.createElement('option');
    opt.value = d;
    // Formato legible: "Lunes 20 mar"
    const fecha = new Date(d + 'T12:00:00');
    opt.textContent = fecha.toLocaleDateString('es-CO', {
      weekday: 'short', day: 'numeric', month: 'short'
    });
    if (d === curDay) opt.selected = true;
    daySel.appendChild(opt);
  });
}

function populateCatFilters() {
  const cats = [...new Set(STATE.db.gastos.map(g => g.cat).filter(Boolean))];
  const sel  = document.getElementById('g-filter-cat');
  const cur  = sel.value;
  sel.innerHTML = '<option value="">Todas las categorías</option>';
  cats.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c; opt.textContent = c;
    if (c === cur) opt.selected = true;
    sel.appendChild(opt);
  });
}

/* ============================================================
   RENDER ALL
   ============================================================ */
function renderAll() {
  if (!STATE.db) return;
  // Estos son baratos (solo llenan <select>) y varias páginas/modales los
  // necesitan aunque no sean la página activa, así que siempre corren.
  populateMonthFilters();
  populateCatFilters();
  populateBilleteraSelects();
  populateGFBilletera();

  // Badges del sidebar: deben reflejar el estado siempre, sin importar la página activa.
  actualizarBadgeRecordatorios();
  actualizarBadgePendientes();

  // ── Solo se redibuja a fondo la página que el usuario está viendo ──
  // Antes, CADA registro/edición/borrado en cualquier módulo volvía a
  // renderizar las 12 páginas completas (listas, tablas, la gráfica de
  // Reportes, etc.) aunque no se estuvieran mostrando — eso era lo que
  // "congelaba" la app en cada acción. Al navegar, navigate() ya vuelve a
  // llamar renderAll() con la página nueva, así que esa sí se pinta fresca.
  const cur = STATE.currentPage || 'dashboard';

  if (cur === 'dashboard') {
    renderDashboard();
    renderBilleterasDashWidget();
  }
  if (cur === 'ingresos')     renderIngresos();
  if (cur === 'gastos')       renderGastos();
  if (cur === 'deudas')       renderDeudas();
  if (cur === 'prestamos')    renderPrestamos();
  if (cur === 'fijos')        renderGastosFijos();
  if (cur === 'recordatorios')renderRecordatorios();
  if (cur === 'pendientes')   renderPendientes();
  if (cur === 'admin-usuarios') renderGestionUsuarios();
  if (cur === 'inversiones')  renderInversiones();
  if (cur === 'detalle-inv')  renderDetalleInv(STATE.navParam);
  if (cur === 'billeteras')   renderBilleteras();
  if (cur === 'reportes')     renderReportes();
  if (cur === 'claves')       renderPass();

  if (cur === 'movimientos') {
    // Inicializar rango de movimientos al mes actual si no hay valor
    const movDesde = document.getElementById('mov-filter-desde');
    const movHasta = document.getElementById('mov-filter-hasta');
    if (movDesde && movHasta && !movDesde.value && !movHasta.value) {
      const hoy = new Date();
      const y = hoy.getFullYear();
      const mPad = String(hoy.getMonth()+1).padStart(2,'0');
      movDesde.value = `${y}-${mPad}-01`;
      const ultDia = new Date(y, hoy.getMonth()+1, 0);
      movHasta.value = `${y}-${mPad}-${String(ultDia.getDate()).padStart(2,'0')}`;
    }
    renderMovimientos();
  }
}

// Vuelve a renderizar TODAS las páginas de una vez (más costoso). Se usa solo
// donde de verdad hace falta: justo después de cargar/recargar toda la base
// de datos, para que cualquier página a la que el usuario navegue enseguida
// ya tenga sus datos listos.
function renderAllCompleto() {
  const cur = STATE.currentPage;
  ['dashboard','ingresos','gastos','deudas','prestamos','fijos','recordatorios',
   'pendientes','inversiones','billeteras','reportes','claves','movimientos'
  ].forEach(p => { STATE.currentPage = p; renderAll(); });
  STATE.currentPage = cur;
  renderAll();
}

// Populate GF billetera select
function populateGFBilletera() {
  const sel = document.getElementById('gf-billetera');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = '<option value="">Sin asignar</option>';
  (STATE.db.billeteras||[]).forEach(b => {
    const saldo = saldoBilletera(b.id);
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldo);
    if (b.id === cur) o.selected = true;
    sel.appendChild(o);
  });
}

/* ============================================================
   DASHBOARD
   ============================================================ */
function renderDashboard() {
  const ym0 = currentYM();

  const ingMes  = STATE.db.ingresos.filter(i => ym(i.fecha) === ym0 && !i.esRecuperacionInversion && i.cat !== 'Transferencia');
  const gasMes  = STATE.db.gastos.filter(g => ym(g.fecha) === ym0 && g.cat !== 'Transferencia');
  const totalIng = ingMes.reduce((a, b) => a + Number(b.monto), 0);
  const totalGas = gasMes.reduce((a, b) => a + Number(b.monto), 0);
  // Préstamos por cobrar suman al balance (dinero tuyo en la calle)
  const totalPrestPendiente = STATE.db.prestamos.reduce((a, p) =>
    a + Math.max(0, Number(p.totalConInteres) - Number(p.cobrado || 0)), 0);

  // Capital invertido activo = lo que tienes puesto en productos activos
  // Usamos calcInversion de inversiones para obtener lo invertido
  const totalInvCapital = (STATE.db.inversiones || [])
    .filter(inv => inv.estado === 'activa' || inv.estado === 'pausada')
    .reduce((a, inv) => {
      const cap = Number(inv.capitalCOP || 0) +
                  (Number(inv.capitalUSD || inv.precioUSD * (inv.unidades || 1) || 0) * Number(inv.tasa || 0)) +
                  Number(inv.envio || 0) + Number(inv.otrosCostos || 0);
      return a + cap;
    }, 0);

  // Balance mensual = ingresos - gastos del mes
  const balanceMes = totalIng - totalGas;

  // ══ HERO: Total real en todas las billeteras ══
  const totalBilleteras = (STATE.db.billeteras || []).reduce((a, b) => a + saldoBilletera(b.id), 0);

  // El balance del hero = total billeteras (dinero real disponible)
  const bEl = document.getElementById('d-balance');
  if (bEl) {
    bEl.textContent = fmt(totalBilleteras);
    bEl.className = 'dash-balance-amount';
  }

  // Sub del hero balance: desglose de activos adicionales
  const partes = [];
  const balMesPos = balanceMes >= 0;
  partes.push((balMesPos ? '↑ +' : '↓ ') + fmt(Math.abs(balanceMes)) + ' este mes');
  if (totalPrestPendiente > 0) partes.push(fmt(totalPrestPendiente) + ' por cobrar');
  if (totalInvCapital > 0)     partes.push(fmt(totalInvCapital) + ' invertido');
  document.getElementById('d-balance-sub').textContent = partes.join(' · ');

  // Todas las transacciones ordenadas: más reciente primero
  // Desempate por hora si misma fecha, luego por creadoEn si existe
  const all = [
    ...STATE.db.ingresos.map(i => ({ ...i, tipo: 'ingreso' })),
    ...STATE.db.gastos.map(g => ({ ...g, tipo: 'gasto' })),
  ].sort((a, b) => {
    // Comparar fecha primero
    const fechaDiff = (b.fecha||'').localeCompare(a.fecha||'');
    if (fechaDiff !== 0) return fechaDiff;
    // Misma fecha: comparar hora (formato "03:45 PM")
    const horaA = a.hora ? convertirHora(a.hora) : 0;
    const horaB = b.hora ? convertirHora(b.hora) : 0;
    if (horaB !== horaA) return horaB - horaA;
    // Último desempate: por creadoEn (timestamp)
    return (b.creadoEn||'').localeCompare(a.creadoEn||'');
  });

  // ── Resumen del mes: 4 indicadores fáciles de leer ──
  const deudaPend = STATE.db.deudas.reduce((a, d) => a + Math.max(0, Number(d.total) - Number(d.pagado || 0)), 0);
  const kpis = document.getElementById('dash-kpis');
  if (kpis) {
    const k = (cls, ico, lbl, val, sub, go) => `
      <button class="dash-kpi ${cls}" onclick="mobileNav('${go}')">
        <span class="dk-head"><span class="dk-ico">${ico}</span><span class="dk-lbl">${lbl}</span></span>
        <span class="dk-val">${val}</span>
        <span class="dk-sub">${sub}</span>
      </button>`;
    const svg = p => `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
    kpis.innerHTML =
      k('k-green', svg('<line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>'), 'Ingresos del mes', fmt(totalIng), `${ingMes.length} registro${ingMes.length !== 1 ? 's' : ''}`, 'movimientos') +
      k('k-red',   svg('<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>'), 'Gastos del mes', fmt(totalGas), `${gasMes.length} registro${gasMes.length !== 1 ? 's' : ''}`, 'movimientos') +
      k('k-violet',svg('<rect x="2" y="5" width="20" height="14" rx="3"/><line x1="2" y1="10" x2="22" y2="10"/>'), 'Deudas por pagar', fmt(deudaPend), deudaPend > 0 ? 'Ver mis deudas' : 'Sin deudas', 'deudas') +
      k('k-blue',  svg('<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78z"/>'), 'Te deben', fmt(totalPrestPendiente), totalPrestPendiente > 0 ? 'Préstamos a terceros' : 'Nadie te debe', 'prestamos');
  }

  // ── Últimos movimientos: lista simple (antes era una tabla que no cabía en el celular) ──
  const tbl = document.getElementById('dash-recent');
  if (!all.length) {
    tbl.innerHTML = `<div class="empty-state"><p>Aún no tienes movimientos.<br>Toca <b>+</b> para registrar tu primer ingreso o gasto.</p></div>`;
    return;
  }
  const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hoyStr = fechaHoy();
  const ayer = new Date(); ayer.setDate(ayer.getDate() - 1);
  const ayerStr = `${ayer.getFullYear()}-${String(ayer.getMonth()+1).padStart(2,'0')}-${String(ayer.getDate()).padStart(2,'0')}`;
  const cuando = f => f === hoyStr ? 'Hoy' : f === ayerStr ? 'Ayer' : (f ? _fechaCortaPDF(f) : '—');
  // Solo los movimientos de los últimos 7 días (hoy incluido)
  const hace7 = new Date(); hace7.setDate(hace7.getDate() - 6);
  const desdeStr = `${hace7.getFullYear()}-${String(hace7.getMonth()+1).padStart(2,'0')}-${String(hace7.getDate()).padStart(2,'0')}`;
  const semana = all.filter(r => (r.fecha || '') >= desdeStr && (r.fecha || '') <= hoyStr);
  if (!semana.length) {
    tbl.innerHTML = `<div class="empty-state"><p>Sin movimientos en los últimos 7 días.<br>Toca <b>Ver todos</b> para ver los anteriores.</p></div>`;
    ajustarAltoUltimosMov();
    return;
  }
  tbl.innerHTML = `<div class="dash-list">` + semana.map(r => {
    const ing = r.tipo === 'ingreso';
    const bill = r.billeteraId ? (STATE.db.billeteras.find(b => b.id === r.billeteraId)?.nombre || '') : '';
    return `
      <div class="dl-row">
        <span class="dl-ico ${ing ? 'in' : 'out'}">${ing ? '↓' : '↑'}</span>
        <span class="dl-main">
          <span class="dl-desc">${esc(r.fuente || r.desc || (ing ? 'Ingreso' : 'Gasto'))}</span>
          <span class="dl-meta">${esc(r.cat || '')}${bill ? ' · ' + esc(bill) : ''}</span>
        </span>
        <span class="dl-right">
          <span class="dl-amt ${ing ? 'in' : 'out'}">${ing ? '+' : '−'}${fmt(r.monto)}</span>
          <span class="dl-date">${cuando(r.fecha)}</span>
        </span>
      </div>`;
  }).join('') + `</div>`;
  ajustarAltoUltimosMov();
}

// En PC la tarjeta de «Últimos movimientos» llega hasta el borde inferior de
// la ventana (a la altura de la barra lateral) y la lista se desplaza por
// dentro, así la página no necesita scroll.
function ajustarAltoUltimosMov() {
  const card = document.getElementById('dash-recent-card');
  const list = document.getElementById('dash-recent');
  if (!card || !list) return;
  if (window.innerWidth <= 768 || STATE.currentPage !== 'dashboard') { list.style.maxHeight = ''; return; }
  requestAnimationFrame(() => {
    // Posición sin contar la animación de entrada ni el scroll actual
    const top = list.getBoundingClientRect().top + window.scrollY - (parseFloat(getComputedStyle(card).transform.split(',')[5]) || 0);
    const pie = parseFloat(getComputedStyle(card).paddingBottom) || 0;
    // El borde inferior coincide con el de la barra lateral
    const sb = document.querySelector('.sidebar');
    const fondo = sb ? sb.getBoundingClientRect().bottom : window.innerHeight - 14;
    const alto = fondo - top - pie;
    list.style.maxHeight = Math.max(160, Math.round(alto)) + 'px';
    // Corregir lo que sobre (márgenes de la página) para que no quede scroll
    const sobra = document.documentElement.scrollHeight - window.innerHeight;
    if (sobra > 0 && alto > 160) list.style.maxHeight = Math.max(160, Math.round(alto - sobra)) + 'px';
  });
}
window.addEventListener('resize', (() => { let t; return () => { clearTimeout(t); t = setTimeout(ajustarAltoUltimosMov, 120); }; })());

/* ============================================================
   CHARTS (pure Canvas)
   ============================================================ */
// drawBalanceChart moved to renderReportes module

// drawCatChart moved to renderReportes module

/* ============================================================
   INGRESOS
   ============================================================ */
async function saveIngreso() {
  const fecha  = document.getElementById('i-fecha').value;
  const monto  = getMontoValue('i-monto');
  const fuente = document.getElementById('i-fuente').value.trim();
  const cat    = document.getElementById('i-cat').value;
  const editId = document.getElementById('ing-edit-id').value;

  if (!fecha)   return toast('La fecha es obligatoria', 'error');
  if (!monto)   return toast('El monto debe ser mayor a 0', 'error');
  if (!fuente)  return toast('La fuente es obligatoria', 'error');

  const hora = horaActual();
  const billeteraId = document.getElementById('i-billetera')?.value || '';
  if (editId) {
    const idx = STATE.db.ingresos.findIndex(i => i.id === editId);
    if (idx !== -1) {
      const horaRaw  = document.getElementById('i-hora-edit')?.value;
      const horaEdit = horaRaw ? inputTimeToHora(horaRaw) : (STATE.db.ingresos[idx].hora || hora);
      STATE.db.ingresos[idx] = { ...STATE.db.ingresos[idx], fecha, hora: horaEdit, monto, fuente, cat, billeteraId };
    }
    cancelEditIngreso();
  } else {
    STATE.db.ingresos.push({ id: uid(), fecha, hora, monto, fuente, cat, billeteraId });
  }
  clearForm(['i-monto','i-fuente']);
  renderAll();
  await saveDb(['ingresos']);
  toast(editId ? 'Ingreso actualizado ' : 'Ingreso registrado', 'success');
}

function editIngreso(id) {
  const item = STATE.db.ingresos.find(i => i.id === id);
  if (!item) return;
  document.getElementById('i-fecha').value  = item.fecha;
  document.getElementById('i-monto').value  = item.monto;
  fmtMontoInput(document.getElementById('i-monto'));
  document.getElementById('i-fuente').value = item.fuente;
  document.getElementById('i-cat').value    = item.cat || 'Otro';
  document.getElementById('ing-edit-id').value = id;
  // Mostrar hora original en el time picker
  const horaEl = document.getElementById('i-hora-edit');
  if (horaEl) horaEl.value = horaToInputTime(item.hora);
  const horaGroup = document.getElementById('i-hora-edit-group');
  if (horaGroup) horaGroup.style.display = '';
  document.getElementById('ing-form-title').textContent = 'Editar ingreso';
  document.getElementById('ing-cancel-btn').style.display = '';
  document.getElementById('page-ingresos').scrollIntoView({ behavior: 'smooth' });
}

function cancelEditIngreso() {
  document.getElementById('ing-edit-id').value = '';
  document.getElementById('ing-form-title').textContent = 'Nuevo ingreso';
  document.getElementById('ing-cancel-btn').style.display = 'none';
  const horaGroup = document.getElementById('i-hora-edit-group');
  if (horaGroup) horaGroup.style.display = 'none';
  clearForm(['i-monto','i-fuente']);
}

async function deleteIngreso(id) {
  if (!await appConfirm('Eliminar ingreso', '¿Seguro que quieres eliminar este ingreso? Esta acción no se puede deshacer.', { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' })) return;
  STATE.db.ingresos = STATE.db.ingresos.filter(i => i.id !== id);
  renderAll();
  await saveDb(['ingresos']);
  toast('Ingreso eliminado', 'info');
}

// Al cambiar mes, repoblar selector de días
function onIngFilterChange() {
  populateDayFilter('i-filter-month', 'i-filter-day', STATE.db.ingresos);
  renderIngresos();
}

function clearIngFilters() {
  document.getElementById('i-filter-month').value = '';
  document.getElementById('i-filter-day').value   = '';
  document.getElementById('i-filter-search').value = '';
  populateDayFilter('i-filter-month', 'i-filter-day', STATE.db.ingresos);
  renderIngresos();
}

function renderIngresos() {
  const filterM  = document.getElementById('i-filter-month').value;
  const filterD  = document.getElementById('i-filter-day').value;
  const filterQ  = (document.getElementById('i-filter-search')?.value || '').toLowerCase().trim();

  let list = STATE.db.ingresos.filter(i => i.cat !== 'Transferencia').slice();
  if (filterM) list = list.filter(i => ym(i.fecha) === filterM);
  if (filterD) list = list.filter(i => i.fecha === filterD);
  if (filterQ) list = list.filter(i =>
    (i.fuente||'').toLowerCase().includes(filterQ) ||
    (i.cat||'').toLowerCase().includes(filterQ)
  );

  // Ordenar: más reciente primero (fecha + hora)
  list.sort((a, b) => {
    const fd = (b.fecha||'').localeCompare(a.fecha||'');
    if (fd !== 0) return fd;
    return convertirHora(b.hora) - convertirHora(a.hora);
  });

  const total = list.reduce((a, b) => a + Number(b.monto), 0);
  const label = filterD
    ? `Día ${filterD}` : filterM ? monthLabel(filterM) : 'Total general';
  document.getElementById('ing-total-mes').innerHTML = list.length
    ? `<span class="badge badge-green">${label}: ${fmt(total)} · ${list.length} registros</span>`
    : `<span class="badge badge-yellow">Sin resultados para este filtro</span>`;

  const tbody = document.getElementById('ing-tbody');
  const empty = document.getElementById('ing-empty');

  if (!list.length) {
    tbody.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';
  tbody.innerHTML = list.map(i => `
    <tr>
      <td style="white-space:nowrap">${i.fecha}</td>
      <td style="color:var(--muted);font-size:.8rem;white-space:nowrap">${i.hora || '—'}</td>
      <td>${i.fuente}</td>
      <td><span class="badge badge-blue">${i.cat || '-'}</span></td>
      <td style="color:var(--green);font-weight:600;white-space:nowrap">${fmt(i.monto)}</td>
      <td>
        <div class="actions">
          <button class="btn btn-ghost btn-sm" onclick="editIngreso('${i.id}')">✏️</button>
          <button class="btn btn-danger btn-sm" onclick="deleteIngreso('${i.id}')">️</button>
        </div>
      </td>
    </tr>`).join('');
}

/* ============================================================
   GASTOS
   ============================================================ */
async function saveGasto() {
  const fecha  = document.getElementById('g-fecha').value;
  const monto  = getMontoValue('g-monto');
  const desc   = document.getElementById('g-desc').value.trim();
  const cat    = document.getElementById('g-cat').value;
  const editId = document.getElementById('gas-edit-id').value;

  if (!fecha)  return toast('La fecha es obligatoria', 'error');
  if (!monto)  return toast('El monto debe ser mayor a 0', 'error');
  if (!desc)   return toast('La descripción es obligatoria', 'error');

  const billeteraId = document.getElementById('g-billetera')?.value || '';
  if (!billeteraId) {
    const sel = document.getElementById('g-billetera');
    if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(() => sel.style.border = '', 2000); }
    return toast('Debes seleccionar de qué billetera sale el dinero', 'error');
  }

  // Validar saldo suficiente solo al registrar nuevo (no al editar, ya que el gasto ya está contabilizado)
  if (!editId) {
    const saldoDisp = saldoBilletera(billeteraId);
    if (monto > saldoDisp) {
      const bill = STATE.db.billeteras?.find(b => b.id === billeteraId);
      const billNombre = bill ? bill.nombre : 'la billetera';
      const sel = document.getElementById('g-billetera');
      if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(() => sel.style.border = '', 2500); }
      return toast(`Saldo insuficiente en ${billNombre}. Disponible: ${fmt(saldoDisp)} — Necesitas: ${fmt(monto)}`, 'error');
    }
  }
  if (editId) {
    const idx = STATE.db.gastos.findIndex(g => g.id === editId);
    if (idx !== -1) {
      // Conservar hora original; si el usuario la editó, usar la nueva
      const horaRaw = document.getElementById('g-hora-edit')?.value;
      const horaEdit = horaRaw ? inputTimeToHora(horaRaw) : (STATE.db.gastos[idx].hora || horaActual());
      STATE.db.gastos[idx] = { ...STATE.db.gastos[idx], fecha, hora: horaEdit, monto, desc, cat, billeteraId };
    }
    cancelEditGasto();
  } else {
    registrarGastoConGMF({ id: uid(), fecha, hora: horaActual(), monto, desc, cat, billeteraId });
  }
  clearForm(['g-monto','g-desc']);
  renderAll();           // actualiza UI inmediatamente
  await saveDb();        // guarda en Firebase en background
  toast(editId ? 'Gasto actualizado ' : 'Gasto registrado', 'success');
}

function editGasto(id) {
  const item = STATE.db.gastos.find(g => g.id === id);
  if (!item) return;
  document.getElementById('g-fecha').value  = item.fecha;
  document.getElementById('g-monto').value  = item.monto;
  fmtMontoInput(document.getElementById('g-monto'));
  document.getElementById('g-desc').value   = item.desc;
  document.getElementById('g-cat').value    = item.cat || 'Otro';
  document.getElementById('gas-edit-id').value = id;
  // Mostrar hora original en el time picker
  const horaEl = document.getElementById('g-hora-edit');
  if (horaEl) horaEl.value = horaToInputTime(item.hora);
  const horaGroup = document.getElementById('g-hora-edit-group');
  if (horaGroup) horaGroup.style.display = '';
  document.getElementById('gas-form-title').textContent = 'Editar gasto';
  document.getElementById('gas-cancel-btn').style.display = '';
  document.getElementById('page-gastos').scrollIntoView({ behavior: 'smooth' });
}

function cancelEditGasto() {
  document.getElementById('gas-edit-id').value = '';
  document.getElementById('gas-form-title').textContent = 'Nuevo gasto';
  document.getElementById('gas-cancel-btn').style.display = 'none';
  const horaGroup = document.getElementById('g-hora-edit-group');
  if (horaGroup) horaGroup.style.display = 'none';
  clearForm(['g-monto','g-desc']);
}

async function deleteGasto(id) {
  if (!await appConfirm('Eliminar gasto', '¿Seguro que quieres eliminar este gasto? Esta acción no se puede deshacer.', { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' })) return;
  STATE.db.gastos = STATE.db.gastos.filter(g => g.id !== id);
  renderAll();
  await saveDb(['gastos']);
  toast('Gasto eliminado', 'info');
}

// Al cambiar mes, repoblar selector de días
function onGasFilterChange() {
  populateDayFilter('g-filter-month', 'g-filter-day', STATE.db.gastos);
  renderGastos();
}

function clearGasFilters() {
  document.getElementById('g-filter-month').value = '';
  document.getElementById('g-filter-day').value   = '';
  document.getElementById('g-filter-cat').value   = '';
  document.getElementById('g-filter-search').value = '';
  populateDayFilter('g-filter-month', 'g-filter-day', STATE.db.gastos);
  renderGastos();
}

function toggleAnalisisCat() {
  const panel = document.getElementById('gas-analysis');
  const btn   = document.getElementById('btn-toggle-cat');
  const visible = panel.style.display !== 'none';
  panel.style.display = visible ? 'none' : '';
  btn.textContent = visible ? '▼ Ver análisis' : '▲ Ocultar';
}

function renderGastos() {
  const filterM  = document.getElementById('g-filter-month').value;
  const filterD  = document.getElementById('g-filter-day').value;
  const filterC  = document.getElementById('g-filter-cat').value;
  const filterQ  = (document.getElementById('g-filter-search')?.value || '').toLowerCase().trim();

  let list = STATE.db.gastos.filter(g => g.cat !== 'Transferencia').slice();
  if (filterM) list = list.filter(g => ym(g.fecha) === filterM);
  if (filterD) list = list.filter(g => g.fecha === filterD);
  if (filterC) list = list.filter(g => g.cat === filterC);
  if (filterQ) list = list.filter(g =>
    (g.desc||'').toLowerCase().includes(filterQ) ||
    (g.cat||'').toLowerCase().includes(filterQ)
  );

  // Ordenar: más reciente primero (fecha + hora)
  list.sort((a, b) => {
    const fd = (b.fecha||'').localeCompare(a.fecha||'');
    if (fd !== 0) return fd;
    return convertirHora(b.hora) - convertirHora(a.hora);
  });

  const total = list.reduce((a, b) => a + Number(b.monto), 0);
  const label = filterD
    ? `Día ${filterD}` : filterM ? monthLabel(filterM) : 'Total general';
  document.getElementById('gas-total-mes').innerHTML = list.length
    ? `<span class="badge badge-red">${label}: ${fmt(total)} · ${list.length} registros</span>`
    : `<span class="badge badge-yellow">Sin resultados para este filtro</span>`;

  // Category analysis
  const catTotals = {};
  STATE.db.gastos.forEach(g => {
    catTotals[g.cat] = (catTotals[g.cat] || 0) + Number(g.monto);
  });
  const sorted = Object.entries(catTotals).sort((a, b) => b[1] - a[1]);
  const totalAll = sorted.reduce((a, b) => a + b[1], 0);
  const COLORS = ['#ef4444','#f59e0b','#3b82f6','#10b981','#8b5cf6','#ec4899'];

  const analysisEl = document.getElementById('gas-analysis');
  if (sorted.length) {
    analysisEl.innerHTML = `
      <div style="margin-bottom:8px;">
        <span class="badge badge-red">Mayor gasto: ${sorted[0][0]}</span>
      </div>
      ${sorted.map(([cat, val], i) => `
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;font-size:.85rem;">
            <span><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${COLORS[i%COLORS.length]};margin-right:6px;"></span>${cat}</span>
            <span style="color:var(--muted)">${fmt(val)} · ${Math.round(val/totalAll*100)}%</span>
          </div>
          <div class="progress-bar">
            <div class="progress-fill" style="width:${Math.round(val/totalAll*100)}%;background:${COLORS[i%COLORS.length]}"></div>
          </div>
        </div>`).join('')}`;
  } else {
    analysisEl.innerHTML = '';
  }

  const tbody = document.getElementById('gas-tbody');
  const empty = document.getElementById('gas-empty');

  if (!list.length) {
    tbody.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';
  tbody.innerHTML = list.map(g => `
    <tr>
      <td>${g.fecha}</td>
      <td style="color:var(--muted);font-size:.8rem;white-space:nowrap">${g.hora || '—'}</td>
      <td>${g.desc}</td>
      <td><span class="badge badge-yellow">${g.cat || '-'}</span></td>
      <td style="color:var(--red);font-weight:600">${fmt(g.monto)}</td>
      <td>
        <div class="actions">
          <button class="btn btn-ghost btn-sm" onclick="editGasto('${g.id}')">✏️</button>
          <button class="btn btn-danger btn-sm" onclick="deleteGasto('${g.id}')">️</button>
        </div>
      </td>
    </tr>`).join('');
}

/* ============================================================
   DEUDAS
   ============================================================ */
function onDeudaTipoChange() {
  const tipo = document.getElementById('d-tipo').value;
  const grp  = document.getElementById('d-billetera-group');
  if (grp) grp.style.display = tipo === 'prestamo' ? '' : 'none';
  // populate billetera select
  populateBilleteraSelects();
  const sel = document.getElementById('d-billetera');
  if (sel && tipo === 'prestamo') {
    sel.innerHTML = '<option value="">Sin asignar</option>';
    (STATE.db.billeteras||[]).forEach(b => {
      const o = document.createElement('option');
      o.value = b.id;
      o.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre;
      sel.appendChild(o);
    });
  }
}

async function saveDeuda() {
  const nombre     = document.getElementById('d-nombre').value.trim();
  const total      = getMontoValue('d-total');
  const fecha      = document.getElementById('d-fecha').value;
  const cuota      = getMontoValue('d-cuota');
  const prox       = document.getElementById('d-prox').value;
  const interes    = Number(document.getElementById('d-interes').value) || 0;
  const tipo       = document.getElementById('d-tipo')?.value || 'compra';
  const billeteraId = tipo === 'prestamo' ? (document.getElementById('d-billetera')?.value || '') : '';

  if (!nombre) return toast('El nombre es obligatorio', 'error');
  if (!total)  return toast('El monto total es obligatorio', 'error');
  if (!fecha)  return toast('La fecha de inicio es obligatoria', 'error');
  if (tipo === 'prestamo' && !billeteraId) {
    const continuar = await appConfirm(
      'Sin billetera asignada',
      'No seleccionaste una billetera. El dinero del préstamo no se sumará a ninguna cuenta.\n\n¿Deseas continuar de todas formas?',
      { tipo: 'warning', textoConfirmar: 'Continuar', textoCancelar: 'Cancelar' }
    );
    if (!continuar) return;
  }

  STATE.db.deudas.push({ id: uid(), nombre, total, fecha, cuota, prox, interes, tipo, billeteraId, pagado: 0, pagos: [] });

  // Si es préstamo recibido, registrar como ingreso en la billetera
  if (tipo === 'prestamo') {
    const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
    STATE.db.ingresos.push({
      id: uid(), fecha,
      hora: horaActual(),
      monto: total,
      fuente: 'Préstamo recibido: ' + nombre,
      cat: 'Préstamo recibido',
      billeteraId,
      autoGenerado: true
    });
    const billNombre = bill ? ` → ${bill.nombre}` : '';
    toast(`Deuda creada${billNombre}. Dinero sumado como ingreso `, 'success');
  } else {
    toast('Deuda de compra creada', 'success');
  }

  clearForm(['d-nombre','d-total','d-cuota','d-interes']);
  document.getElementById('d-tipo').value = 'compra';
  onDeudaTipoChange();
  closeModal('modal-nueva-deuda');
  renderAll();
  await saveDb(['deudas','ingresos']);
}

function openAbonar(idx) {
  const d = STATE.db.deudas[idx];
  if (!d) return;
  document.getElementById('m-abonar-idx').value = idx;
  document.getElementById('m-abonar-nombre').value = d.nombre;
  const cuotaActual = getCuotaMesActual(d) || d.cuota;
  const abonarMontoEl = document.getElementById('m-abonar-monto');
  abonarMontoEl.value = cuotaActual || '';
  fmtMontoInput(abonarMontoEl);
  document.getElementById('m-abonar-fecha').value = fechaHoy();
  document.getElementById('m-abonar-nota').value = '';
  populateBilleteraSelects();
  openModal('modal-abonar');
}

// ── Confirmación genérica reutilizable en toda la app (reemplaza confirm()) ──
// Uso: const ok = await appConfirm('Título', 'Mensaje...', { tipo: 'warning', textoConfirmar: 'Sí', textoCancelar: 'No' });
const APP_CONFIRM_TIPOS = {
  warning: { bg: '#fef3c7', color: '#92400e', icon: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>' },
  danger:  { bg: 'var(--red-light)', color: 'var(--red)', icon: '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>' },
  info:    { bg: 'var(--accent-light)', color: 'var(--accent)', icon: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>' },
};
function appConfirm(titulo, mensaje, opciones = {}) {
  const titleEl  = document.getElementById('modal-app-confirm-title');
  const msgEl    = document.getElementById('modal-app-confirm-msg');
  const btnOk    = document.getElementById('modal-app-confirm-btn');
  const btnCancel= document.getElementById('modal-app-confirm-cancel');
  const iconBox  = document.getElementById('mac-icon-box');
  const iconEl   = document.getElementById('mac-icon');
  if (!titleEl || !msgEl || !btnOk || !btnCancel) return Promise.resolve(confirm(mensaje)); // respaldo por si el modal no está en el DOM

  titleEl.textContent = titulo;
  if (opciones.html) msgEl.innerHTML = opciones.html; else msgEl.textContent = mensaje;
  btnOk.textContent     = opciones.textoConfirmar || 'Confirmar';
  btnCancel.textContent = opciones.textoCancelar  || 'Cancelar';

  const t = APP_CONFIRM_TIPOS[opciones.tipo] || APP_CONFIRM_TIPOS.warning;
  if (iconBox) iconBox.style.background = t.bg;
  if (iconEl)  { iconEl.setAttribute('stroke', t.color); iconEl.innerHTML = t.icon; }

  openModal('modal-app-confirm');
  return new Promise(resolve => {
    const limpiar = () => { btnOk.onclick = null; btnCancel.onclick = null; };
    btnOk.onclick = () => { limpiar(); closeModal('modal-app-confirm'); resolve(true); };
    btnCancel.onclick = () => { limpiar(); closeModal('modal-app-confirm'); resolve(false); };
  });
}

async function registrarAbono() {
  const idx   = Number(document.getElementById('m-abonar-idx').value);
  const monto = getMontoValue('m-abonar-monto');
  const fecha = document.getElementById('m-abonar-fecha').value;
  const nota  = document.getElementById('m-abonar-nota').value.trim();
  const d     = STATE.db.deudas[idx];

  if (!d)     return toast('Deuda no encontrada', 'error');
  if (!monto) return toast('El monto del abono es requerido', 'error');
  if (!fecha) return toast('La fecha es requerida', 'error');

  const falta = d.total - (d.pagado || 0);
  if (monto > falta) {
    const excedente = monto - falta;
    // En vez de bloquear el abono, se pregunta si el excedente es real
    // (intereses u otro valor que no estaba registrado). Si confirma, la
    // deuda se cierra y el abono completo queda registrado tal cual —
    // así no descuadra la plata que realmente salió de la billetera.
    const confirma = await appConfirm(
      'Abono mayor al saldo pendiente',
      `Este abono es ${fmt(excedente)} más de lo que falta para terminar la deuda (solo faltaban ${fmt(falta)}).\n\n` +
      `¿El excedente de ${fmt(excedente)} corresponde a intereses u otro valor que no estaba registrado en la deuda?\n\n` +
      `Si confirmas, la deuda quedará totalmente cancelada y se registrará el abono completo, incluyendo el excedente.`,
      { tipo: 'warning', textoConfirmar: 'Sí, cancelar deuda', textoCancelar: 'Ajustar monto' }
    );
    if (!confirma) return; // el usuario prefiere corregir el monto antes de continuar
  }

  // Registrar abono en la deuda (con el monto completo tal como se ingresó,
  // incluso si supera lo que faltaba — así el excedente queda registrado)
  const abonoId = uid();
  d.pagado = (d.pagado || 0) + monto;
  d.pagos.push({ id: abonoId, fecha, monto, nota });
  // Marcar cuota en tabla de amortización si existe
  marcarCuotaEnTabla(d, monto, fecha);

  // AUTO-REGISTRAR como gasto (categoría Crédito / Deuda) + 4x1000 si aplica
  const billeteraIdAbono = document.getElementById('m-abonar-billetera')?.value || '';
  registrarGastoConGMF({
    id: uid(), fecha, hora: horaActual(), monto,
    desc: 'Abono deuda: ' + d.nombre + (nota ? ' — ' + nota : ''),
    cat: 'Crédito / Deuda',
    billeteraId: billeteraIdAbono,
    autoGenerado: true, origenAbonoId: abonoId
  });

  renderAll();
  closeModal('modal-abonar');
  await saveDb(['deudas','gastos']);
  toast(monto > falta ? 'Deuda cancelada — abono completo registrado ' : 'Abono registrado y añadido automáticamente a gastos', 'success');
}

async function deleteDeuda(idx) {
  pedirPinParaAccion('Eliminar deuda', async () => {
    STATE.db.deudas.splice(idx, 1);
    renderAll();
    await saveDb(['deudas']);
    toast('Deuda eliminada', 'info');
  });
}

async function deleteAbono(dIdx, pId) {
  pedirPinParaAccion('Eliminar abono', async () => {
    const d = STATE.db.deudas[dIdx];
    const p = d.pagos.find(p => p.id === pId);
    if (!p) return;
    d.pagado -= p.monto;
    d.pagos   = d.pagos.filter(p2 => p2.id !== pId);
    renderAll();
    await saveDb(['deudas','gastos']);
    toast('Abono eliminado', 'info');
  });
}

// ══ Editar deuda básica ══
function openEditDeuda(idx) {
  const d = STATE.db.deudas[idx];
  if (!d) return;
  document.getElementById('med-idx').value    = idx;
  document.getElementById('med-nombre').value = d.nombre || '';
  document.getElementById('med-total').value  = d.total || '';
  fmtMontoInput(document.getElementById('med-total'));
  document.getElementById('med-cuota').value  = d.cuota || '';
  fmtMontoInput(document.getElementById('med-cuota'));
  document.getElementById('med-prox').value   = d.prox || '';
  document.getElementById('med-interes').value = d.interes || '';
  const hint = document.getElementById('med-total-hint');
  if (hint) {
    const pagado = d.pagado || 0;
    hint.textContent = pagado > 0
      ? `Ya llevas pagado ${fmt(pagado)} de esta deuda — el nuevo valor no puede ser menor a eso.`
      : '';
  }
  openModal('modal-edit-deuda');
}

async function saveEditDeuda() {
  const idx     = Number(document.getElementById('med-idx').value);
  const nombre  = document.getElementById('med-nombre').value.trim();
  const total   = getMontoValue('med-total');
  const cuota   = getMontoValue('med-cuota');
  const prox    = document.getElementById('med-prox').value;
  const interes = Number(document.getElementById('med-interes').value) || 0;
  const d = STATE.db.deudas[idx];
  if (!d)      return toast('Deuda no encontrada', 'error');
  if (!nombre) return toast('El nombre es obligatorio', 'error');
  if (!total)  return toast('El valor total es obligatorio', 'error');
  const pagado = d.pagado || 0;
  if (total < pagado) return toast(`El valor total no puede ser menor a lo ya pagado (${fmt(pagado)})`, 'error');
  d.nombre  = nombre;
  d.total   = total;
  d.cuota   = cuota;
  d.prox    = prox;
  d.interes = interes;
  closeModal('modal-edit-deuda');
  renderAll();
  await saveDb(['deudas']);
  toast('Deuda actualizada', 'success');
}

// ══ Sumar más saldo a la misma deuda ══
function onMsdTipoChange() {
  const tipo = document.getElementById('msd-tipo').value;
  const grp  = document.getElementById('msd-billetera-group');
  if (grp) grp.style.display = tipo === 'prestamo' ? '' : 'none';
}

function openSumarDeuda(idx) {
  const d = STATE.db.deudas[idx];
  if (!d) return;
  document.getElementById('msd-idx').value  = idx;
  document.getElementById('msd-monto').value = '';
  document.getElementById('msd-desc').value  = '';
  document.getElementById('msd-fecha').value = fechaHoy();
  document.getElementById('msd-tipo').value  = 'prestamo';
  onMsdTipoChange();
  // Info de la deuda actual
  const falta = Math.max(0, d.total - (d.pagado || 0));
  document.getElementById('msd-deuda-info').innerHTML =
    `<strong>${d.nombre}</strong><br>` +
    `Deuda actual: <strong>${fmt(d.total)}</strong> · ` +
    `Pagado: <strong style="color:var(--green)">${fmt(d.pagado||0)}</strong> · ` +
    `Pendiente: <strong style="color:var(--red)">${fmt(falta)}</strong>`;
  // Poblar billeteras
  const sel = document.getElementById('msd-billetera');
  sel.innerHTML = '<option value="">Sin asignar</option>';
  (STATE.db.billeteras||[]).forEach(b => {
    const saldo = saldoBilletera(b.id);
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldo);
    sel.appendChild(o);
  });
  openModal('modal-sumar-deuda');
}

async function confirmarSumarDeuda() {
  const idx         = Number(document.getElementById('msd-idx').value);
  const monto       = getMontoValue('msd-monto');
  const fecha       = document.getElementById('msd-fecha').value;
  const desc        = document.getElementById('msd-desc').value.trim();
  const tipoMsd     = document.getElementById('msd-tipo').value; // 'prestamo' o 'compra'
  const billeteraId = tipoMsd === 'prestamo' ? (document.getElementById('msd-billetera').value || '') : '';
  const d           = STATE.db.deudas[idx];

  if (!d)     return toast('Deuda no encontrada', 'error');
  if (!monto || monto <= 0) return toast('El monto adicional debe ser mayor a 0', 'error');
  if (!fecha) return toast('La fecha es obligatoria', 'error');
  if (!desc)  return toast('El motivo / detalle es obligatorio', 'error');

  // Registrar el desembolso adicional en el historial de la deuda
  if (!d.desembolsos) d.desembolsos = [];
  const desembolsoId = uid();
  d.desembolsos.push({ id: desembolsoId, fecha, monto, desc, billeteraId, tipo: tipoMsd });

  // Aumentar el total de la deuda
  d.total = (d.total || 0) + monto;

  // Solo si es préstamo recibido, registrar como ingreso en billetera
  if (tipoMsd === 'prestamo' && billeteraId) {
    const bill = STATE.db.billeteras?.find(b => b.id === billeteraId);
    STATE.db.ingresos.push({
      id: uid(), fecha,
      hora: horaActual(),
      monto,
      fuente: 'Dinero adicional deuda: ' + d.nombre + ' — ' + desc,
      cat: 'Préstamo recibido',
      billeteraId,
      autoGenerado: true,
      origenDesembolsoId: desembolsoId
    });
    const bn = bill ? ` → ${bill.nombre}` : '';
    toast(`${fmt(monto)} sumados a la deuda${bn} `, 'success');
  } else if (tipoMsd === 'compra') {
    toast(`Compra a crédito de ${fmt(monto)} registrada — deuda aumentada `, 'success');
  } else {
    toast(`${fmt(monto)} sumados a la deuda `, 'success');
  }

  closeModal('modal-sumar-deuda');
  renderAll();
  await saveDb(['deudas', 'ingresos']);
}

async function deleteDesembolso(dIdx, desId) {
  pedirPinParaAccion('Eliminar saldo adicional', async () => {
    const d = STATE.db.deudas[dIdx];
    if (!d || !d.desembolsos) return;
    const des = d.desembolsos.find(x => x.id === desId);
    if (!des) return;
    d.total = Math.max(0, (d.total || 0) - des.monto);
    d.desembolsos = d.desembolsos.filter(x => x.id !== desId);
    renderAll();
    await saveDb(['deudas']);
    toast('Saldo adicional eliminado', 'info');
  });
}


// ══════════════════════════════════════════════════════
// ══ TABLA DE AMORTIZACIÓN ══════════════════════════════
// ══════════════════════════════════════════════════════

/** Devuelve el monto de la cuota pendiente más próxima del mes actual o siguiente */
function getCuotaMesActual(d) {
  if (!d.tablaAmort || !d.tablaAmort.length) return null;
  const hoy = fechaHoy();
  // Buscar primera cuota no pagada cuya fecha >= hoy
  const pendientes = d.tablaAmort.filter(c => !c.pagada).sort((a,b) => a.fecha.localeCompare(b.fecha));
  if (!pendientes.length) return null;
  return pendientes[0].monto;
}

/** Abre modal de tabla de amortización */
function openTablaAmort(idx) {
  const d = STATE.db.deudas[idx];
  if (!d) return;
  document.getElementById('tabla-amort-idx').value = idx;
  document.getElementById('tabla-amort-paste-area').style.display = 'none';
  renderTablaAmortFilas(d.tablaAmort || []);
  openModal('modal-tabla-amort');
}

/** Renderiza las filas en el modal */
function renderTablaAmortFilas(cuotas) {
  const tbody = document.getElementById('tabla-amort-tbody');
  const resumen = document.getElementById('tabla-amort-resumen');
  if (!cuotas.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="padding:24px;text-align:center;color:var(--muted);font-size:.85rem;">Sin cuotas aún. Agrega una o pega desde Excel.</td></tr>`;
    resumen.textContent = '';
    return;
  }
  const pagadas = cuotas.filter(c => c.pagada).length;
  resumen.textContent = `${pagadas} pagada${pagadas!==1?'s':''} · ${cuotas.length - pagadas} pendiente${(cuotas.length-pagadas)!==1?'s':''}`;
  tbody.innerHTML = cuotas.map((c, i) => `
    <tr style="border-bottom:1px solid var(--border-light,var(--border));${c.pagada ? 'opacity:.55;' : ''}">
      <td style="padding:8px 10px;font-size:.78rem;color:var(--muted);">${i+1}</td>
      <td style="padding:8px 10px;">
        <input type="date" value="${c.fecha}" onchange="tablaAmortUpdateFila(${i},'fecha',this.value)"
          style="background:transparent;border:1px solid var(--border);border-radius:6px;color:var(--text);padding:4px 8px;font-size:.8rem;width:130px;">
      </td>
      <td style="padding:8px 10px;">
        <input type="number" value="${c.monto}" onchange="tablaAmortUpdateFila(${i},'monto',this.value)"
          style="background:transparent;border:1px solid var(--border);border-radius:6px;color:var(--text);padding:4px 8px;font-size:.8rem;width:110px;">
      </td>
      <td style="padding:8px 10px;text-align:center;">
        <span style="font-size:1rem;" title="${c.pagada ? 'Pagada' : 'Pendiente'}">${c.pagada ? '✓' : '—'}</span>
      </td>
      <td style="padding:4px;">
        <button onclick="tablaAmortEliminarFila(${i})" style="background:none;border:none;cursor:default;color:var(--muted);font-size:.85rem;padding:4px 6px;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--muted)'">✕</button>
      </td>
    </tr>
  `).join('');
}

// Buffer temporal mientras se edita en el modal
let _tablaAmortBuffer = [];

function openTablaAmortWithBuffer(idx) {
  const d = STATE.db.deudas[idx];
  _tablaAmortBuffer = JSON.parse(JSON.stringify(d.tablaAmort || []));
  renderTablaAmortFilas(_tablaAmortBuffer);
}

// Sobreescribir openTablaAmort para usar buffer
const _origOpenTablaAmort = openTablaAmort;
function openTablaAmort(idx) {
  const d = STATE.db.deudas[idx];
  if (!d) return;
  document.getElementById('tabla-amort-idx').value = idx;
  document.getElementById('tabla-amort-paste-area').style.display = 'none';
  _tablaAmortBuffer = JSON.parse(JSON.stringify(d.tablaAmort || []));
  renderTablaAmortFilas(_tablaAmortBuffer);
  openModal('modal-tabla-amort');
}

function tablaAmortUpdateFila(i, campo, valor) {
  if (!_tablaAmortBuffer[i]) return;
  if (campo === 'monto') _tablaAmortBuffer[i].monto = Number(valor) || 0;
  else if (campo === 'fecha') _tablaAmortBuffer[i].fecha = valor;
  else if (campo === 'pagada') _tablaAmortBuffer[i].pagada = !!valor;
  renderTablaAmortFilas(_tablaAmortBuffer);
}

function tablaAmortEliminarFila(i) {
  _tablaAmortBuffer.splice(i, 1);
  renderTablaAmortFilas(_tablaAmortBuffer);
}

function tablaAmortAgregarFila() {
  // Sugerir fecha: último + 1 mes, o hoy
  let fecha = fechaHoy();
  if (_tablaAmortBuffer.length) {
    const ultima = _tablaAmortBuffer[_tablaAmortBuffer.length - 1].fecha;
    if (ultima) {
      const d = new Date(ultima + 'T12:00:00');
      d.setMonth(d.getMonth() + 1);
      fecha = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    }
  }
  const ultimoMonto = _tablaAmortBuffer.length ? _tablaAmortBuffer[_tablaAmortBuffer.length-1].monto : 0;
  _tablaAmortBuffer.push({ fecha, monto: ultimoMonto, pagada: false });
  renderTablaAmortFilas(_tablaAmortBuffer);
  // Scroll al final
  const cont = document.getElementById('tabla-amort-filas');
  if (cont) cont.scrollTop = cont.scrollHeight;
}

function tablaAmortImportar() {
  document.getElementById('tabla-amort-paste-area').style.display = '';
  document.getElementById('tabla-amort-paste-txt').value = '';
}

function tablaAmortProcesarPaste() {
  const txt = document.getElementById('tabla-amort-paste-txt').value.trim();
  if (!txt) return toast('Pega el contenido primero', 'error');
  const lineas = txt.split('\n').map(l => l.trim()).filter(Boolean);
  let agregadas = 0;
  for (const linea of lineas) {
    // Separador: tab, punto y coma, o coma
    const partes = linea.split(/\t|;|,/).map(p => p.trim().replace(/[$. ]/g, '').replace(',', '.'));
    if (partes.length < 2) continue;
    // Detectar cuál es monto y cuál es fecha
    let monto = 0, fecha = '';
    for (const p of partes) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(p)) fecha = p;
      else if (/^\d+(\.\d+)?$/.test(p)) monto = Number(p);
    }
    if (!monto || !fecha) continue;
    _tablaAmortBuffer.push({ fecha, monto, pagada: false });
    agregadas++;
  }
  if (!agregadas) return toast('No se pudo procesar. Verifica el formato.', 'error');
  document.getElementById('tabla-amort-paste-area').style.display = 'none';
  renderTablaAmortFilas(_tablaAmortBuffer);
  toast(`${agregadas} cuota${agregadas!==1?'s':''} agregada${agregadas!==1?'s':''}`, 'success');
}

async function saveTablaAmort() {
  const idx = Number(document.getElementById('tabla-amort-idx').value);
  const d = STATE.db.deudas[idx];
  if (!d) return toast('Deuda no encontrada', 'error');
  // Ordenar por fecha
  _tablaAmortBuffer.sort((a,b) => a.fecha.localeCompare(b.fecha));
  d.tablaAmort = JSON.parse(JSON.stringify(_tablaAmortBuffer));
  // Actualizar prox pago automáticamente
  const proxCuota = d.tablaAmort.find(c => !c.pagada);
  if (proxCuota) d.prox = proxCuota.fecha;
  closeModal('modal-tabla-amort');
  renderAll();
  await saveDb(['deudas']);
  toast('Tabla de cuotas guardada', 'success');
}

// Al registrar abono: marcar cuota como pagada si el monto coincide
function marcarCuotaEnTabla(d, monto, fecha) {
  if (!d.tablaAmort || !d.tablaAmort.length) return;
  const pendientes = d.tablaAmort.filter(c => !c.pagada).sort((a,b) => a.fecha.localeCompare(b.fecha));
  if (!pendientes.length) return;
  // Marcar la primera pendiente si el monto es >= 90% de la cuota
  const primera = pendientes[0];
  if (monto >= primera.monto * 0.9) {
    primera.pagada = true;
    // Actualizar próximo pago
    const proxCuota = d.tablaAmort.find(c => !c.pagada);
    if (proxCuota) d.prox = proxCuota.fecha;
  }
}

// ══════════════════════════════════════════════════════

/* ============================================================
   DEUDAS — Ojito de privacidad para el valor total pendiente
   Siempre inicia oculto por defecto en cada carga de la app.
   ============================================================ */
if (typeof window._deudaTotalOculto === 'undefined') window._deudaTotalOculto = true;

function aplicarVisibilidadDeudaTotal() {
  const oculto  = window._deudaTotalOculto;
  const valorEl = document.getElementById('deudas-total-valor');
  const iconEl  = document.getElementById('deudas-eye-icon');
  if (!valorEl) return;
  if (oculto) {
    valorEl.style.filter = 'blur(7px)';
    valorEl.style.userSelect = 'none';
    if (iconEl) iconEl.innerHTML = '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>';
  } else {
    valorEl.style.filter = 'none';
    valorEl.style.userSelect = '';
    if (iconEl) iconEl.innerHTML = '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>';
  }
}

function toggleDeudaTotalVisible() {
  window._deudaTotalOculto = !window._deudaTotalOculto;
  aplicarVisibilidadDeudaTotal();
}

function renderDeudas() {
  const container = document.getElementById('deudas-lista');
  const empty     = document.getElementById('deudas-empty');

  // ── Resumen: deuda total pendiente (con privacidad de ojito) ──
  const totalDeuPend = STATE.db.deudas.reduce((a, d) => a + Math.max(0, Number(d.total) - Number(d.pagado || 0)), 0);
  const nDeuActivas  = STATE.db.deudas.filter(d => Math.max(0, d.total - (d.pagado||0)) > 0).length;
  const valorEl = document.getElementById('deudas-total-valor');
  const subEl   = document.getElementById('deudas-total-sub');
  if (valorEl) valorEl.textContent = fmt(totalDeuPend);
  if (subEl)   subEl.textContent   = nDeuActivas + (nDeuActivas === 1 ? ' deuda activa' : ' deudas activas');
  aplicarVisibilidadDeudaTotal();

  // Inject filter tabs if not present
  let tabsEl = document.getElementById('deudas-filter-tabs');
  if (!tabsEl) {
    tabsEl = document.createElement('div');
    tabsEl.id = 'deudas-filter-tabs';
    tabsEl.style.cssText = 'display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap;align-items:center;';
    tabsEl.innerHTML = `
      <button id="deudas-tab-pend" class="btn btn-primary btn-sm" onclick="setDeudasTab('pendientes')">Pendientes</button>
      <button id="deudas-tab-pag"  class="btn btn-ghost btn-sm"   onclick="setDeudasTab('pagadas')">Pagadas / Canceladas</button>
      <span id="deudas-tab-label" style="font-size:.8rem;color:var(--muted);margin-left:4px;"></span>`;
    container.parentNode.insertBefore(tabsEl, container);
  }

  const tab = window._deudasTab || 'pendientes';
  const q = (document.getElementById('deudas-search')?.value || '').toLowerCase().trim();
  const todosDeudas = STATE.db.deudas;
  const pendientes = todosDeudas.filter(d => Math.max(0, d.total - (d.pagado||0)) > 0);
  const pagadas    = todosDeudas.filter(d => Math.max(0, d.total - (d.pagado||0)) === 0);
  const listaBase  = tab === 'pagadas' ? pagadas : pendientes;
  const lista = q ? listaBase.filter(d => d.nombre?.toLowerCase().includes(q)) : listaBase;

  // Update tab buttons
  const tPend = document.getElementById('deudas-tab-pend');
  const tPag  = document.getElementById('deudas-tab-pag');
  const tLbl  = document.getElementById('deudas-tab-label');
  if (tPend) { tPend.className = tab==='pendientes'?'btn btn-primary btn-sm':'btn btn-ghost btn-sm'; }
  if (tPag)  { tPag.className  = tab==='pagadas'   ?'btn btn-primary btn-sm':'btn btn-ghost btn-sm'; }
  if (tLbl)  { tLbl.textContent = `${pendientes.length} pendiente${pendientes.length!==1?'s':''} · ${pagadas.length} cancelada${pagadas.length!==1?'s':''}`; }

  if (!lista.length) {
    container.innerHTML = '';
    empty.style.display = '';
    empty.querySelector?.('.empty-icon') && (empty.querySelector('.empty-icon').textContent = tab==='pagadas'?'':'');
    empty.querySelector?.('p') && (empty.querySelector('p').textContent = tab==='pagadas'?'No hay deudas canceladas aún.':'Sin deudas pendientes. ¡Excelente!');
    return;
  }
  empty.style.display = 'none';
  container.style.cssText = '';  // let CSS grid handle layout

  container.innerHTML = lista.map((d, i) => {
    const realIdx  = STATE.db.deudas.indexOf(d);
    const falta    = Math.max(0, d.total - (d.pagado || 0));
    const pct      = Math.min(100, Math.round((d.pagado || 0) / d.total * 100));
    const terminada = falta === 0;
    // Cuota del mes actual desde tabla de amortización (si existe)
    const cuotaMesActual = getCuotaMesActual(d);
    const cuotaDisplay = cuotaMesActual || d.cuota;
    const cuotasRest = d.tablaAmort?.length
      ? d.tablaAmort.filter(c => !c.pagada).length
      : (d.cuota ? Math.ceil(falta / d.cuota) : null);
    const expandId = `debt-expand-${realIdx}`;

    return `
    <div class="debt-card" style="padding:0;overflow:hidden;">
      <!-- Cabecera siempre visible: click para expandir -->
      <div onclick="toggleDeudaExpand('${expandId}')" style="display:flex;align-items:center;gap:14px;padding:16px 18px;cursor:default;user-select:none;">
        <!-- Indicador progreso circular mini -->
        <div style="position:relative;width:44px;height:44px;flex-shrink:0;">
          <svg width="44" height="44" viewBox="0 0 44 44">
            <circle cx="22" cy="22" r="18" fill="none" stroke="var(--border)" stroke-width="3"/>
            <circle cx="22" cy="22" r="18" fill="none"
              stroke="${terminada ? 'var(--green)' : pct > 60 ? 'var(--yellow)' : 'var(--red)'}"
              stroke-width="3" stroke-linecap="round"
              stroke-dasharray="${(2*Math.PI*18).toFixed(1)}"
              stroke-dashoffset="${((1 - pct/100) * 2*Math.PI*18).toFixed(1)}"
              transform="rotate(-90 22 22)"/>
          </svg>
          <span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:.6rem;font-weight:700;color:var(--text);">${pct}%</span>
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;font-size:.95rem;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${d.nombre}</div>
          <div style="font-size:.75rem;color:var(--muted);margin-top:2px;">Desde ${_fechaCortaPDF(d.fecha)}${d.cuota ? ' · cuota ' + fmt(d.cuota) : ''}</div>
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <div style="font-weight:700;font-size:1rem;color:${terminada?'var(--green)':'var(--red)'};">${fmt(falta)}</div>
          <div style="font-size:.7rem;color:var(--muted);">falta pagar</div>
        </div>
        ${terminada ? '<span class="badge badge-green" style="flex-shrink:0;">Pagada</span>' : ''}
        <svg id="${expandId}-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2.5" style="flex-shrink:0;transition:transform .25s;"><polyline points="6 9 12 15 18 9"/></svg>
      </div>

      <!-- Contenido expandible -->
      <div id="${expandId}" style="display:none;border-top:1px solid var(--border);">
        <!-- Stats -->
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0;border-bottom:1px solid var(--border);">
          <div style="padding:12px 16px;border-right:1px solid var(--border);">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Total deuda</div>
            <div style="font-weight:700;font-size:.95rem;color:var(--text);">${fmt(d.total)}</div>
          </div>
          <div style="padding:12px 16px;border-right:1px solid var(--border);">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Pagado</div>
            <div style="font-weight:700;font-size:.95rem;color:var(--green);">${fmt(d.pagado||0)}</div>
          </div>
          <div style="padding:12px 16px;">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Cuota sugerida</div>
            <div style="font-weight:700;font-size:.95rem;color:var(--text);">${cuotaDisplay ? fmt(cuotaDisplay) : '—'}</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0;border-bottom:1px solid var(--border);">
          <div style="padding:12px 16px;border-right:1px solid var(--border);">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Próximo pago</div>
            <div style="font-weight:600;font-size:.85rem;color:var(--text);">${d.prox ? formatFechaLarga(d.prox) : '—'}</div>
          </div>
          <div style="padding:12px 16px;border-right:1px solid var(--border);">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Cuotas restantes</div>
            <div style="font-weight:700;font-size:.95rem;color:var(--text);">${cuotasRest ?? '—'}</div>
          </div>
          <div style="padding:12px 16px;">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Interés anual</div>
            <div style="font-weight:700;font-size:.95rem;color:var(--text);">${d.interes ? d.interes + '%' : '—'}</div>
          </div>
        </div>

        <!-- Acciones -->
        <div style="display:flex;gap:8px;padding:14px 16px;flex-wrap:wrap;border-bottom:1px solid var(--border);">
          ${!terminada ? `<button class="btn btn-success btn-sm" onclick="openAbonar(${realIdx})">+ Registrar abono</button>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="openSumarDeuda(${realIdx})">Agregar saldo</button>
          <button class="btn btn-ghost btn-sm" onclick="openTablaAmort(${realIdx})">Cuotas</button>
          <button class="btn btn-ghost btn-sm" onclick="openEditDeuda(${realIdx})">Editar</button>
          <button class="btn btn-ghost btn-sm" onclick="descargarReporteDeudaPDF(${realIdx}, this)">Descargar PDF</button>
          <button class="btn btn-danger btn-sm" onclick="deleteDeuda(${realIdx})">Eliminar</button>
        </div>

        <!-- Historial de pagos -->
        ${d.pagos.length ? `
        <div style="padding:14px 16px;">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-bottom:10px;">Historial de abonos (${d.pagos.length})</div>
          ${d.pagos.slice().reverse().map(p => `
            <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border-light);">
              <div style="width:8px;height:8px;border-radius:50%;background:var(--green);flex-shrink:0;"></div>
              <div style="flex:1;min-width:0;">
                <div style="font-size:.83rem;font-weight:600;color:var(--text);">${formatFechaLarga(p.fecha)}</div>
                ${p.nota ? `<div style="font-size:.73rem;color:var(--muted);">${p.nota}</div>` : ''}
                ${p.autoGastoFijoId ? `<div style="font-size:.7rem;color:var(--accent);">Abono automático desde gasto fijo</div>` : ''}
              </div>
              <span style="font-weight:700;color:var(--green);font-size:.9rem;flex-shrink:0;">${fmt(p.monto)}</span>
              ${!p.autoGastoFijoId ? `<button onclick="deleteAbono(${realIdx},'${p.id}')" style="background:none;border:none;cursor:default;color:var(--light);padding:2px 5px;border-radius:4px;font-size:.8rem;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--light)'">✕</button>` : ''}
            </div>`).join('')}
        </div>` : ''}

        <!-- Desembolsos adicionales -->
        ${(d.desembolsos && d.desembolsos.length) ? `
        <div style="padding:14px 16px;border-top:1px solid var(--border);">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);margin-bottom:10px;">Saldo adicional agregado (${d.desembolsos.length})</div>
          ${d.desembolsos.slice().reverse().map(des => `
            <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border-light);">
              <div style="width:8px;height:8px;border-radius:50%;background:var(--accent);flex-shrink:0;"></div>
              <div style="flex:1;min-width:0;">
                <div style="font-size:.83rem;font-weight:600;color:var(--text);">${formatFechaLarga(des.fecha)}</div>
                ${des.desc ? `<div style="font-size:.73rem;color:var(--muted);">${des.desc}</div>` : ''}
              </div>
              <span style="font-weight:700;color:var(--accent);font-size:.9rem;flex-shrink:0;">+${fmt(des.monto)}</span>
              <button onclick="deleteDesembolso(${realIdx},'${des.id}')" style="background:none;border:none;cursor:default;color:var(--light);padding:2px 5px;border-radius:4px;font-size:.8rem;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--light)'">✕</button>
            </div>`).join('')}
        </div>` : ''}
      </div>
    </div>`;
  }).join('');
  acomodarTarjetas(container);
}

function toggleDeudaExpand(id) {
  const el   = document.getElementById(id);
  const icon = document.getElementById(id + '-icon');
  if (!el) return;
  const open = el.style.display !== 'none';
  if (icon) { icon.style.transition = 'transform .28s cubic-bezier(.22,1,.36,1)'; icon.style.transform = open ? '' : 'rotate(180deg)'; }
  const grid = el.closest('#deudas-lista, #prestamos-lista');
  if (!grid || !el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { animarDesplegable(el, !open); if (grid) acomodarTarjetas(grid); return; }
  if (el._anim) { el._anim.cancel(); el._anim = null; }
  if (!open) {
    // Abrir: las demás tarjetas se reacomodan ya (a la izquierda, derecha o abajo)
    // mientras el contenido se despliega
    const antes = _posTarjetas(grid);
    el.style.display = 'block'; el.style.overflow = 'hidden';
    acomodarTarjetas(grid);
    _animarTarjetas(grid, antes, el.closest('.debt-card'));
    const h = el.scrollHeight;
    el._anim = el.animate([{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }], { duration: 420, easing: 'cubic-bezier(.22,1,.36,1)' });
    el._anim.onfinish = () => { el.style.overflow = ''; el._anim = null; };
  } else {
    // Cerrar: el contenido se recoge y luego las demás suben a ocupar el espacio
    el.style.overflow = 'hidden';
    const h = el.scrollHeight;
    el._anim = el.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 240, easing: 'cubic-bezier(.4,0,1,1)' });
    el._anim.onfinish = () => {
      el._anim = null;
      const antes = _posTarjetas(grid);
      el.style.display = 'none'; el.style.overflow = '';
      acomodarTarjetas(grid);
      _animarTarjetas(grid, antes);
    };
  }
}

/* ── Tarjetas de deudas y préstamos en mosaico ──
   Todas las cabeceras miden lo mismo y cada tarjeta ocupa en la cuadrícula
   las filas que necesita. Así, al desplegar una, las de abajo suben a los
   huecos libres de los lados en vez de quedar separadas por un espacio vacío. */
const _FILA_MOSAICO = 4, _HUECO_MOSAICO = 14;
function acomodarTarjetas(grid) {
  if (!grid) return;
  const tarjetas = [...grid.children].filter(c => c.classList.contains('debt-card'));
  if (!tarjetas.length || !grid.offsetParent) { grid._pendiente = true; _vigilarMosaico(grid); return; }
  grid._pendiente = false;
  grid.classList.add('mosaico');
  // 1) Misma altura para todas las cabeceras (la más alta manda)
  const cabs = tarjetas.map(t => t.firstElementChild);
  cabs.forEach(c => { c.style.minHeight = ''; });
  const unaColumna = getComputedStyle(grid).gridTemplateColumns.split(' ').length <= 1;
  const alto = Math.max(...cabs.map(c => c.offsetHeight));
  cabs.forEach(c => { c.style.minHeight = alto + 'px'; c.style.boxSizing = 'border-box'; });
  // 2) Cada tarjeta ocupa las filas que necesita
  tarjetas.forEach(t => {
    const h = t.getBoundingClientRect().height / (_escalaDe(t) || 1);
    t.style.gridRowEnd = 'span ' + Math.max(1, Math.ceil((h + _HUECO_MOSAICO) / _FILA_MOSAICO));
  });
  grid._ancho = grid.clientWidth;
  _vigilarMosaico(grid);
}
function _escalaDe(el) { const m = getComputedStyle(el).transform; if (!m || m === 'none') return 1; const v = m.match(/matrix\(([^,]+),([^,]+)/); return v ? Math.hypot(+v[1], +v[2]) : 1; }
function _vigilarMosaico(grid) {
  if (grid._ro || !window.ResizeObserver) return;
  grid._ro = new ResizeObserver(() => {
    // Se recalcula si cambió el ancho o si estaba oculto al pintarse
    if (grid._pendiente || Math.abs(grid.clientWidth - (grid._ancho || 0)) > 1) requestAnimationFrame(() => acomodarTarjetas(grid));
  });
  grid._ro.observe(grid);
}
function _posTarjetas(grid) {
  const m = new Map();
  [...grid.children].forEach(c => { if (c.classList.contains('debt-card')) m.set(c, c.getBoundingClientRect()); });
  return m;
}
function _animarTarjetas(grid, antes, excepto) {
  antes.forEach((r0, el) => {
    if (el === excepto || !el.isConnected) return;
    const r1 = el.getBoundingClientRect();
    const dx = r0.left - r1.left, dy = r0.top - r1.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    if (el._mov) el._mov.cancel();
    el._mov = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)' });
    el._mov.onfinish = () => { el._mov = null; };
  });
}

// Abre o cierra un bloque deslizando su altura (suave, sin saltos)
function animarDesplegable(el, abrir) {
  const reducir = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (el._anim) { el._anim.cancel(); el._anim = null; }
  if (reducir || !el.animate) { el.style.display = abrir ? 'block' : 'none'; return; }
  el.style.overflow = 'hidden';
  if (abrir) {
    el.style.display = 'block';
    const h = el.scrollHeight;
    el._anim = el.animate([{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.22,1,.36,1)' });
    el._anim.onfinish = () => { el.style.overflow = ''; el._anim = null; };
  } else {
    const h = el.scrollHeight;
    el._anim = el.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.4,0,1,1)' });
    el._anim.onfinish = () => { el.style.display = 'none'; el.style.overflow = ''; el._anim = null; };
  }
}

function setDeudasTab(tab) {
  window._deudasTab = tab;
  renderDeudas();
}

/* ============================================================
   DEUDAS — Reporte PDF (abonos + préstamos adicionales)
   Usa jsPDF + AutoTable (cargados bajo demanda) y Poppins embebida.
   ============================================================ */
const PDF_LIBS = {
  jspdf:     'https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js',
  autotable: 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js'
};
const POPPINS_PESOS = { normal: 'Regular', medium: 'Medium', semibold: 'SemiBold', bold: 'Bold' };
const POPPINS_FUENTES = [
  peso => `https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/poppins/Poppins-${peso}.ttf`,
  peso => `https://raw.githubusercontent.com/google/fonts/main/ofl/poppins/Poppins-${peso}.ttf`
];
const _pdfCache = { libs: null, fuentes: null };

function _cargarScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('No se pudo cargar ' + src));
    document.head.appendChild(s);
  });
}

async function _cargarLibsPDF() {
  if (window.jspdf?.jsPDF?.API?.autoTable) return;
  if (!_pdfCache.libs) {
    _pdfCache.libs = (async () => {
      if (!window.jspdf?.jsPDF) await _cargarScript(PDF_LIBS.jspdf);
      if (!window.jspdf.jsPDF.API.autoTable) await _cargarScript(PDF_LIBS.autotable);
    })().catch(e => { _pdfCache.libs = null; throw e; });
  }
  return _pdfCache.libs;
}

function _bufferABase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function _descargarFuente(peso) {
  for (const url of POPPINS_FUENTES) {
    try {
      const r = await fetch(url(peso));
      if (r.ok) return _bufferABase64(await r.arrayBuffer());
    } catch (_) { /* probar siguiente fuente */ }
  }
  throw new Error('Poppins ' + peso);
}

async function _cargarPoppins() {
  if (!_pdfCache.fuentes) {
    _pdfCache.fuentes = Promise.all(
      Object.entries(POPPINS_PESOS).map(async ([estilo, peso]) => [estilo, peso, await _descargarFuente(peso)])
    ).catch(() => { _pdfCache.fuentes = null; return null; });
  }
  return _pdfCache.fuentes;
}

function _fechaCortaPDF(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = String(ymd).split('-').map(Number);
  if (!y || !m || !d) return ymd;
  const meses = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  return `${String(d).padStart(2, '0')} ${meses[m - 1]} ${y}`;
}

function _fechaLargaPDF(ymd) {
  if (!ymd) return '—';
  const [y, m, d] = String(ymd).split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(y, m - 1, d).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' });
}

function _nombreBilletera(id) {
  if (!id) return '—';
  return STATE.db.billeteras?.find(b => b.id === id)?.nombre || '—';
}

async function descargarReporteDeudaPDF(idx, btn) {
  const d = STATE.db.deudas[idx];
  if (!d) return toast('Deuda no encontrada', 'error');

  const textoBtn = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Generando…'; }
  try {
    await _cargarLibsPDF();
    const fuentes = await _cargarPoppins();
    _construirPDFDeuda(d, fuentes);
    toast('Reporte PDF descargado', 'success');
  } catch (e) {
    console.error(e);
    toast('No se pudo generar el PDF. Revisa tu conexión e inténtalo de nuevo.', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = textoBtn; }
  }
}

function _construirPDFDeuda(d, fuentes) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });

  // ── Tipografía ──
  let F = 'helvetica';
  const est = { normal: 'normal', medium: 'normal', semibold: 'bold', bold: 'bold' };
  if (fuentes) {
    F = 'Poppins';
    fuentes.forEach(([estilo, peso, b64]) => {
      doc.addFileToVFS(`Poppins-${peso}.ttf`, b64);
      doc.addFont(`Poppins-${peso}.ttf`, 'Poppins', estilo);
      est[estilo] = estilo;
    });
  }
  const font = (estilo = 'normal', size = 9, color = C.text) => {
    doc.setFont(F, est[estilo]);
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };

  // ── Paleta (misma de la app) ──
  const C = {
    dark:   [26, 35, 50],   text:  [26, 35, 50],  muted: [100, 116, 139], light: [148, 163, 184],
    border: [221, 227, 237], bg:   [244, 246, 249], bg2:  [248, 250, 252], white: [255, 255, 255],
    accent: [37, 99, 235],  accentL: [219, 234, 254],
    green:  [5, 150, 105],  greenL:  [209, 250, 229],
    red:    [220, 38, 38],  redL:    [254, 226, 226],
    yellow: [217, 119, 6]
  };

  const W = 210, H = 297, M = 16, CW = W - M * 2;

  // ── Datos ──
  const pagos       = (d.pagos || []).slice().sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''));
  const desembolsos = (d.desembolsos || []).slice().sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''));
  const totalAbonos = pagos.reduce((a, p) => a + Number(p.monto || 0), 0);
  const totalAdic   = desembolsos.reduce((a, x) => a + Number(x.monto || 0), 0);
  const total       = Number(d.total || 0);
  const pagado      = Number(d.pagado || 0);
  const inicial     = Math.max(0, total - totalAdic);
  const falta       = Math.max(0, total - pagado);
  const pct         = total > 0 ? Math.min(100, Math.round(pagado / total * 100)) : 0;
  const terminada   = falta === 0;
  const cuotaRef    = (typeof getCuotaMesActual === 'function' && getCuotaMesActual(d)) || d.cuota;
  const cuotasRest  = d.tablaAmort?.length
    ? d.tablaAmort.filter(c => !c.pagada).length
    : (d.cuota ? Math.ceil(falta / d.cuota) : null);
  const tipoTxt     = d.tipo === 'prestamo' ? 'Préstamo recibido' : d.tipo === 'compra' ? 'Compra a crédito' : 'Deuda';
  const hoy         = fechaHoy();

  const origenAbono = p => {
    if (p.autoGastoFijoId) return 'Gasto fijo automático';
    const g = STATE.db.gastos?.find(x => x.origenAbonoId === p.id);
    return g?.billeteraId ? _nombreBilletera(g.billeteraId) : '—';
  };

  // ═════════ ENCABEZADO ═════════
  doc.setFillColor(...C.dark);
  doc.rect(0, 0, W, 46, 'F');
  doc.setFillColor(...C.accent);
  doc.rect(0, 46, W, 1.2, 'F');

  font('semibold', 7.5, [147, 197, 253]);
  doc.setCharSpace(0.6);
  doc.text('REPORTE DE DEUDA', M, 15);
  doc.setCharSpace(0);

  // Nombre: se reduce el tamaño hasta que quepa en una línea
  let nombre = d.nombre || 'Deuda', tam = 19;
  const maxNombre = CW - 52;
  font('bold', tam, C.white);
  while (doc.getTextWidth(nombre) > maxNombre && tam > 12) { tam -= 0.5; doc.setFontSize(tam); }
  while (doc.getTextWidth(nombre) > maxNombre && nombre.length > 4) nombre = nombre.slice(0, -2).trimEnd() + '…';
  doc.text(nombre, M, 25);

  font('normal', 8.5, C.light);
  doc.text(`${tipoTxt}  ·  Desde el ${_fechaLargaPDF(d.fecha)}`, M, 33);

  // Estado + fecha de generación (derecha)
  const estadoTxt = terminada ? 'CANCELADA' : 'PENDIENTE';
  font('semibold', 7, terminada ? C.green : C.red);
  const pillW = doc.getTextWidth(estadoTxt) + 8;
  doc.setFillColor(...(terminada ? C.greenL : C.redL));
  doc.roundedRect(W - M - pillW, 11, pillW, 6.5, 3.25, 3.25, 'F');
  doc.text(estadoTxt, W - M - pillW / 2, 15.3, { align: 'center' });

  font('normal', 7.5, C.light);
  doc.text('Generado el', W - M, 28, { align: 'right' });
  font('medium', 8.5, C.white);
  doc.text(_fechaLargaPDF(hoy), W - M, 33, { align: 'right' });

  let y = 58;

  // ═════════ TARJETAS DE RESUMEN ═════════
  const cards = [
    { lbl: 'Monto inicial',          val: fmt(inicial),     col: C.text },
    { lbl: 'Préstamos adicionales',  val: '+' + fmt(totalAdic), col: C.accent },
    { lbl: 'Total abonado',          val: fmt(pagado),      col: C.green },
    { lbl: 'Saldo pendiente',        val: fmt(falta),       col: terminada ? C.green : C.red }
  ];
  const gap = 4, cardW = (CW - gap * 3) / 4, cardH = 22;
  cards.forEach((c, i) => {
    const x = M + i * (cardW + gap);
    doc.setFillColor(...C.bg);
    doc.roundedRect(x, y, cardW, cardH, 2.5, 2.5, 'F');
    doc.setFillColor(...c.col);
    doc.roundedRect(x, y, 1.4, cardH, 0.7, 0.7, 'F');
    font('medium', 7, C.muted);
    doc.text(c.lbl, x + 5, y + 8);
    font('bold', 12, c.col);
    doc.text(c.val, x + 5, y + 16.5);
  });
  y += cardH + 9;

  // ═════════ BARRA DE PROGRESO ═════════
  font('semibold', 8.5, C.text);
  doc.text('Progreso de pago', M, y);
  font('semibold', 8.5, terminada ? C.green : C.accent);
  doc.text(`${pct}%`, W - M, y, { align: 'right' });
  y += 3;
  doc.setFillColor(...C.border);
  doc.roundedRect(M, y, CW, 3, 1.5, 1.5, 'F');
  if (pct > 0) {
    doc.setFillColor(...(terminada ? C.green : C.accent));
    doc.roundedRect(M, y, Math.max(3, CW * pct / 100), 3, 1.5, 1.5, 'F');
  }
  y += 7;
  font('normal', 7.5, C.muted);
  doc.text(`${fmt(pagado)} pagados de ${fmt(total)}`, M, y);
  y += 10;

  // ═════════ DETALLES ═════════
  const ultimoAbono = pagos.length ? pagos[pagos.length - 1] : null;
  const detalles = [
    ['Total de la deuda', fmt(total)],
    ['Cuota sugerida',    cuotaRef ? fmt(cuotaRef) : '—'],
    ['Interés anual',     d.interes ? d.interes + '%' : '—'],
    ['Próximo pago',      !terminada && d.prox ? _fechaCortaPDF(d.prox) : '—'],
    ['Cuotas restantes',  cuotasRest != null && !terminada ? String(cuotasRest) : '—'],
    ['Último abono',      ultimoAbono ? _fechaCortaPDF(ultimoAbono.fecha) : '—']
  ];
  const colW = CW / 3, rowH = 13;
  doc.setDrawColor(...C.border);
  doc.setLineWidth(0.25);
  doc.roundedRect(M, y, CW, rowH * 2, 2.5, 2.5, 'S');
  doc.line(M, y + rowH, M + CW, y + rowH);
  doc.line(M + colW, y, M + colW, y + rowH * 2);
  doc.line(M + colW * 2, y, M + colW * 2, y + rowH * 2);
  detalles.forEach(([lbl, val], i) => {
    const cx = M + (i % 3) * colW + 5;
    const cy = y + Math.floor(i / 3) * rowH;
    font('normal', 6.8, C.muted);
    doc.text(lbl.toUpperCase(), cx, cy + 5.2);
    font('semibold', 9, C.text);
    doc.text(val, cx, cy + 10.2);
  });
  y += rowH * 2 + 12;

  // ═════════ Utilidades de secciones / tablas ═════════
  const tituloSeccion = (titulo, sub, color) => {
    if (y > H - 50) { doc.addPage(); y = 22; }
    doc.setFillColor(...color);
    doc.roundedRect(M, y - 4.2, 1.4, 5.6, 0.7, 0.7, 'F');
    font('bold', 11.5, C.text);
    doc.text(titulo, M + 4, y);
    if (sub) {
      font('normal', 7.5, C.muted);
      doc.text(sub, W - M, y, { align: 'right' });
    }
    y += 5;
  };

  const vacio = (msg) => {
    doc.setFillColor(...C.bg2);
    doc.roundedRect(M, y, CW, 12, 2, 2, 'F');
    font('normal', 8, C.light);
    doc.text(msg, M + CW / 2, y + 7.3, { align: 'center' });
    y += 22;
  };

  const tabla = (head, body, foot, colStyles, colorTotal) => {
    doc.autoTable({
      startY: y,
      margin: { left: M, right: M, top: 20, bottom: 20 },
      rowPageBreak: 'avoid',
      head: [head], body, foot: foot ? [foot] : undefined,
      theme: 'plain',
      showFoot: 'lastPage',
      styles: {
        font: F, fontStyle: est.normal, fontSize: 8, textColor: C.text,
        cellPadding: { top: 2.8, bottom: 2.8, left: 3, right: 3 }, valign: 'middle',
        lineColor: C.border, overflow: 'linebreak'
      },
      headStyles: {
        font: F, fontStyle: est.semibold, fontSize: 7, textColor: C.muted, fillColor: C.bg,
        cellPadding: { top: 3, bottom: 3, left: 3, right: 3 }
      },
      footStyles: {
        font: F, fontStyle: est.bold, fontSize: 8.5, textColor: C.text, fillColor: C.bg
      },
      alternateRowStyles: { fillColor: C.bg2 },
      columnStyles: colStyles,
      didParseCell: (h) => {
        if (h.section === 'body') h.cell.styles.lineWidth = { bottom: 0.15 };
        if (h.section !== 'body' && h.column.index === head.length - 1) h.cell.styles.halign = 'right';
        if (h.section === 'foot' && h.column.index === head.length - 1 && colorTotal) h.cell.styles.textColor = colorTotal;
      },
      didDrawPage: () => {}
    });
    y = doc.lastAutoTable.finalY + 12;
  };

  // ═════════ ABONOS ═════════
  tituloSeccion('Abonos realizados',
    pagos.length ? `${pagos.length} abono${pagos.length !== 1 ? 's' : ''}  ·  ${fmt(totalAbonos)}` : '', C.green);
  if (!pagos.length) {
    vacio('Aún no se han registrado abonos a esta deuda.');
  } else {
    tabla(
      ['N°', 'FECHA', 'DETALLE', 'ORIGEN', 'MONTO'],
      pagos.map((p, i) => [
        String(i + 1).padStart(2, '0'),
        _fechaCortaPDF(p.fecha),
        p.nota || 'Abono a la deuda',
        origenAbono(p),
        fmt(p.monto)
      ]),
      [{ content: 'Total abonado', colSpan: 4 }, fmt(totalAbonos)],
      {
        0: { cellWidth: 11, textColor: C.light },
        1: { cellWidth: 26 },
        3: { cellWidth: 38, textColor: C.muted },
        4: { cellWidth: 30, halign: 'right', fontStyle: est.semibold, textColor: C.green }
      },
      C.green
    );
  }

  // ═════════ PRÉSTAMOS ADICIONALES ═════════
  tituloSeccion('Préstamos adicionales',
    desembolsos.length ? `${desembolsos.length} registro${desembolsos.length !== 1 ? 's' : ''}  ·  ${fmt(totalAdic)}` : '', C.accent);
  if (!desembolsos.length) {
    vacio('No se ha agregado saldo adicional a esta deuda.');
  } else {
    tabla(
      ['N°', 'FECHA', 'MOTIVO', 'TIPO', 'BILLETERA', 'MONTO'],
      desembolsos.map((x, i) => [
        String(i + 1).padStart(2, '0'),
        _fechaCortaPDF(x.fecha),
        x.desc || '—',
        x.tipo === 'compra' ? 'Compra a crédito' : 'Préstamo',
        x.tipo === 'compra' ? '—' : _nombreBilletera(x.billeteraId),
        '+' + fmt(x.monto)
      ]),
      [{ content: 'Total agregado', colSpan: 5 }, '+' + fmt(totalAdic)],
      {
        0: { cellWidth: 11, textColor: C.light },
        1: { cellWidth: 26 },
        3: { cellWidth: 31, textColor: C.muted },
        4: { cellWidth: 32, textColor: C.muted },
        5: { cellWidth: 30, halign: 'right', fontStyle: est.semibold, textColor: C.accent }
      },
      C.accent
    );
  }

  // ═════════ MOVIMIENTOS CRONOLÓGICOS (saldo corrido) ═════════
  if (pagos.length || desembolsos.length) {
    const movs = [
      ...desembolsos.map(x => ({ fecha: x.fecha || '', orden: 0, tipo: 'Préstamo adicional', det: x.desc || '—', cargo: Number(x.monto || 0), abono: 0 })),
      ...pagos.map(p => ({ fecha: p.fecha || '', orden: 1, tipo: 'Abono', det: p.nota || '—', cargo: 0, abono: Number(p.monto || 0) }))
    ].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.orden - b.orden);

    let saldo = inicial;
    const filas = [[_fechaCortaPDF(d.fecha), 'Saldo inicial', 'Monto original', '', '', fmt(inicial)]];
    movs.forEach(m => {
      saldo = Math.max(0, saldo + m.cargo - m.abono);
      filas.push([
        _fechaCortaPDF(m.fecha), m.tipo, m.det,
        m.cargo ? '+' + fmt(m.cargo) : '',
        m.abono ? '−' + fmt(m.abono) : '',
        fmt(saldo)
      ]);
    });

    tituloSeccion('Historial de movimientos', 'Saldo después de cada movimiento', C.dark);
    doc.autoTable({
      startY: y,
      margin: { left: M, right: M, top: 20, bottom: 20 },
      rowPageBreak: 'avoid',
      head: [['FECHA', 'MOVIMIENTO', 'DETALLE', 'CARGO', 'ABONO', 'SALDO']],
      body: filas,
      theme: 'plain',
      styles: {
        font: F, fontStyle: est.normal, fontSize: 7.8, textColor: C.text,
        cellPadding: { top: 2.6, bottom: 2.6, left: 3, right: 3 }, valign: 'middle',
        lineColor: C.border, overflow: 'linebreak'
      },
      headStyles: { font: F, fontStyle: est.semibold, fontSize: 7, textColor: C.muted, fillColor: C.bg },
      alternateRowStyles: { fillColor: C.bg2 },
      columnStyles: {
        0: { cellWidth: 24 },
        1: { cellWidth: 35, fontStyle: est.medium },
        3: { cellWidth: 25, halign: 'right', textColor: C.accent },
        4: { cellWidth: 25, halign: 'right', textColor: C.green },
        5: { cellWidth: 27, halign: 'right', fontStyle: est.semibold }
      },
      didParseCell: (h) => {
        if (h.section === 'head' && h.column.index >= 3) h.cell.styles.halign = 'right';
        if (h.section !== 'body') return;
        h.cell.styles.lineWidth = { bottom: 0.15 };
        if (h.row.index === 0) h.cell.styles.textColor = h.column.index === 5 ? C.text : C.muted;
        if (h.column.index === 1 && h.row.index > 0) {
          h.cell.styles.textColor = h.cell.raw === 'Abono' ? C.green : C.accent;
        }
      }
    });
    y = doc.lastAutoTable.finalY + 6;

    font('normal', 7, C.light);
    doc.text('Los préstamos adicionales aumentan el saldo; los abonos lo disminuyen.', M, y);
  }

  // ═════════ PIE DE PÁGINA EN TODAS LAS HOJAS ═════════
  const totalPag = doc.getNumberOfPages();
  for (let i = 1; i <= totalPag; i++) {
    doc.setPage(i);
    if (i > 1) {
      // Encabezado compacto en páginas siguientes
      font('semibold', 8, C.muted);
      doc.text(`Reporte de deuda  ·  ${d.nombre || ''}`, M, 12);
      doc.setDrawColor(...C.border); doc.setLineWidth(0.25);
      doc.line(M, 14.5, W - M, 14.5);
    }
    doc.setDrawColor(...C.border); doc.setLineWidth(0.25);
    doc.line(M, H - 13, W - M, H - 13);
    font('normal', 7, C.light);
    doc.text('Finanzas PRO  ·  Reporte generado el ' + _fechaLargaPDF(hoy), M, H - 8.5);
    doc.text(`Página ${i} de ${totalPag}`, W - M, H - 8.5, { align: 'right' });
  }

  const slug = (d.nombre || 'deuda').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'deuda';
  doc.save(`reporte-deuda-${slug}-${hoy}.pdf`);
}

/* ============================================================
   CONTRASEÑAS
   ============================================================ */
async function savePass() {
  const nom   = document.getElementById('p-nom').value.trim();
  const user  = document.getElementById('p-user').value.trim();
  const pass  = document.getElementById('p-pass').value;
  const notes = document.getElementById('p-notes').value.trim();

  if (!nom)  return toast('El nombre es obligatorio', 'error');
  if (!user) return toast('El usuario es obligatorio', 'error');
  if (!pass) return toast('La contraseña es obligatoria', 'error');

  STATE.db.pass.push({ id: uid(), nom, user, pass, notes });
  clearForm(['p-nom','p-user','p-pass','p-notes']);
  renderPass();
  await saveDb(['pass']);
  toast('Contraseña guardada', 'success');
}

async function deletePass(id) {
  if (!await appConfirm('Eliminar contraseña', '¿Seguro que quieres eliminar esta contraseña guardada?', { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' })) return;
  STATE.db.pass = STATE.db.pass.filter(p => p.id !== id);
  renderPass();
  await saveDb(['pass']);
  toast('Contraseña eliminada', 'info');
}

function togglePassVis(id, btn) {
  const input = document.getElementById('pval-' + id);
  if (input.type === 'password') { input.type = 'text'; btn.textContent = ''; }
  else                           { input.type = 'password'; btn.textContent = '️'; }
}

function copyPass(id) {
  const p = STATE.db.pass.find(p => p.id === id);
  if (!p) return;
  navigator.clipboard.writeText(p.pass).then(() => toast('Contraseña copiada al portapapeles', 'success'));
}

function renderPass(search = '') {
  let list = STATE.db.pass.slice();
  if (search) list = list.filter(p =>
    p.nom.toLowerCase().includes(search.toLowerCase()) ||
    p.user.toLowerCase().includes(search.toLowerCase())
  );

  const container = document.getElementById('pass-lista');
  const empty     = document.getElementById('pass-empty');

  if (!list.length) {
    container.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';

  container.innerHTML = list.map(p => `
    <div class="pass-card">
      <div class="pass-info">
        <div class="pass-name">${p.nom}</div>
        <div class="pass-user">${p.user}${p.notes ? ' · ' + p.notes : ''}</div>
      </div>
      <div class="pass-controls">
        <input type="password" class="pass-val" id="pval-${p.id}" value="${p.pass}" readonly>
        <button class="btn btn-ghost btn-sm" onclick="togglePassVis('${p.id}',this)" title="Mostrar/ocultar">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        <button class="btn btn-ghost btn-sm" onclick="copyPass('${p.id}')" title="Copiar">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        </button>
        <button class="btn btn-danger btn-sm" onclick="deletePass('${p.id}')" title="Eliminar">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
        </button>
      </div>
    </div>`).join('');
}

/* ============================================================
   PRÉSTAMOS A TERCEROS
   ============================================================ */
function togglePrestStats() {
  const body = document.getElementById('prest-stats-body');
  const btn  = document.getElementById('prest-stats-toggle');
  if (!body) return;
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  if (btn) btn.textContent = open ? 'Ver resumen' : 'Ocultar resumen';
}

function toggleGFStats() {
  const visible = localStorage.getItem('gf_stats_visible') !== 'false';
  localStorage.setItem('gf_stats_visible', visible ? 'false' : 'true');
  renderGastosFijos();
}

function openModalNuevoGastoFijo() {
  ['gf-nombre','gf-monto','gf-dia','gf-notas'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  document.getElementById('gf-cat').value = 'Arriendo';
  populateBilleteraSelects();
  populateGFDeudaSelect('gf-deuda-vinc', '');
  openModal('modal-nuevo-gasto-fijo');
}

function openModalNuevoPrestamo() {
  ['pr-nombre','pr-contacto','pr-monto','pr-interes','pr-desc'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  const today = new Date().toISOString().split('T')[0];
  document.getElementById('pr-fecha').value = today;
  document.getElementById('pr-vence').value = '';
  populateBilleteraSelects();
  openModal('modal-nuevo-prestamo');
}

async function savePrestamo() {
  const nombre      = document.getElementById('pr-nombre').value.trim();
  const contacto    = document.getElementById('pr-contacto').value.trim();
  const monto       = getMontoValue('pr-monto');
  const fecha       = document.getElementById('pr-fecha').value;
  const vence       = document.getElementById('pr-vence').value;
  const interes     = Number(document.getElementById('pr-interes').value) || 0;
  const desc        = document.getElementById('pr-desc').value.trim();
  const billeteraId = document.getElementById('pr-billetera')?.value || '';

  if (!nombre) return toast('El nombre del deudor es obligatorio', 'error');
  if (!monto)  return toast('El monto es obligatorio', 'error');
  if (!fecha)  return toast('La fecha es obligatoria', 'error');

  // Verificar saldo solo si se seleccionó billetera
  if (billeteraId) {
    const saldo = saldoBilletera(billeteraId);
    if (saldo < monto) {
      const bill = STATE.db.billeteras.find(b => b.id === billeteraId);
      return toast(`Saldo insuficiente en ${bill?.nombre || 'la billetera'} (${fmt(saldo)})`, 'error');
    }
  }

  const totalConInteres = interes > 0 ? monto * (1 + interes / 100) : monto;
  const billNombre = STATE.db.billeteras.find(b => b.id === billeteraId)?.nombre || 'sin billetera';

  // Registrar gasto en billetera solo si se seleccionó una
  if (billeteraId) {
    registrarGastoConGMF({
      id: uid(), fecha, hora: horaActual(), monto,
      desc: 'Préstamo a: ' + nombre + (desc ? ' — ' + desc : ''),
      cat: 'Préstamo otorgado',
      billeteraId,
      autoGenerado: true
    });
  }

  STATE.db.prestamos.push({
    id: uid(), nombre, contacto, monto, totalConInteres, fecha, vence, interes, desc,
    cobrado: 0, cobros: [], billeteraOrigen: billeteraId
  });

  clearForm(['pr-nombre','pr-contacto','pr-monto','pr-vence','pr-interes','pr-desc']);
  closeModal('modal-nuevo-prestamo');
  renderAll();
  await saveDb(['prestamos', 'gastos']);
  toast(`Préstamo registrado — descontado de ${billNombre}`, 'success');
}
function openCobro(idx) {
  const p = STATE.db.prestamos[idx];
  if (!p) return;
  document.getElementById('m-cobro-idx').value    = idx;
  document.getElementById('m-cobro-nombre').value = p.nombre;
  document.getElementById('m-cobro-monto').value  = '';
  document.getElementById('m-cobro-fecha').value  = fechaHoy();
  document.getElementById('m-cobro-nota').value   = '';
  populateBilleteraSelects();
  openModal('modal-cobro');
}

async function registrarCobro() {
  const idx        = Number(document.getElementById('m-cobro-idx').value);
  const monto      = getMontoValue('m-cobro-monto');
  const fecha      = document.getElementById('m-cobro-fecha').value;
  const nota       = document.getElementById('m-cobro-nota').value.trim();
  const billeteraId = document.getElementById('m-cobro-billetera')?.value || '';
  const p          = STATE.db.prestamos[idx];

  if (!p)     return toast('Préstamo no encontrado', 'error');
  if (!monto) return toast('El monto es requerido', 'error');
  if (!fecha) return toast('La fecha es requerida', 'error');

  const falta = p.totalConInteres - (p.cobrado || 0);
  if (monto > falta) return toast('El cobro supera el saldo pendiente', 'error');

  const cobroId = uid();
  p.cobrado = (p.cobrado || 0) + monto;
  p.cobros.push({ id: cobroId, fecha, monto, nota, billeteraId });

  // Auto-registrar como INGRESO con detalle del deudor
  const billNombre = billeteraId
    ? (STATE.db.billeteras.find(b=>b.id===billeteraId)?.nombre || '') : '';
  STATE.db.ingresos.push({
    id: uid(), fecha,
    hora: horaActual(),
    monto,
    fuente: 'Cobro préstamo: ' + p.nombre + (nota ? ' — ' + nota : ''),
    cat: 'Préstamo cobrado',
    billeteraId,
    autoGenerado: true,
    origenCobroId: cobroId
  });

  renderAll();
  closeModal('modal-cobro');
  await saveDb(['prestamos', 'ingresos']);
  const destino = billNombre ? ` → ${billNombre}` : '';
  toast(`Cobro registrado${destino} e ingreso generado `, 'success');
}

async function deleteCobro(pIdx, cId) {
  pedirPinParaAccion('Eliminar cobro', async () => {
    const p = STATE.db.prestamos[pIdx];
    const c = p.cobros.find(c => c.id === cId);
    if (!c) return;
    p.cobrado -= c.monto;
    p.cobros   = p.cobros.filter(c2 => c2.id !== cId);
    renderAll();
    await saveDb(['prestamos']);
    toast('Cobro eliminado', 'info');
  });
}

async function deletePrestamo(idx) {
  pedirPinParaAccion('Eliminar préstamo', async () => {
    STATE.db.prestamos.splice(idx, 1);
    renderAll();
    await saveDb(['prestamos']);
    toast('Préstamo eliminado', 'info');
  });
}

// ══ Ampliar préstamo existente (prestar más a la misma persona) ══
function openAmpliarPrestamo(idx) {
  const p = STATE.db.prestamos[idx];
  if (!p) return;
  document.getElementById('map-idx').value   = idx;
  document.getElementById('map-monto').value = '';
  document.getElementById('map-desc').value  = '';
  document.getElementById('map-fecha').value = fechaHoy();
  const falta = Math.max(0, p.totalConInteres - (p.cobrado || 0));
  document.getElementById('map-prest-info').innerHTML =
    `<strong> ${p.nombre}</strong><br>` +
    `Prestado: <strong>${fmt(p.monto)}</strong> · ` +
    `Total a cobrar: <strong>${fmt(p.totalConInteres)}</strong> · ` +
    `Por cobrar: <strong style="color:var(--red)">${fmt(falta)}</strong>`;
  const sel = document.getElementById('map-billetera');
  sel.innerHTML = '<option value="">— Selecciona billetera —</option>';
  (STATE.db.billeteras||[]).forEach(b => {
    const saldo = saldoBilletera(b.id);
    const alcanza = true; // no bloqueamos, solo informamos
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldo);
    sel.appendChild(o);
  });
  openModal('modal-ampliar-prestamo');
}

async function confirmarAmpliarPrestamo() {
  const idx         = Number(document.getElementById('map-idx').value);
  const monto       = getMontoValue('map-monto');
  const fecha       = document.getElementById('map-fecha').value;
  const desc        = document.getElementById('map-desc').value.trim();
  const billeteraId = document.getElementById('map-billetera').value;
  const p           = STATE.db.prestamos[idx];

  if (!p)     return toast('Préstamo no encontrado', 'error');
  if (!monto || monto <= 0) return toast('El monto adicional debe ser mayor a 0', 'error');
  if (!fecha) return toast('La fecha es obligatoria', 'error');
  if (!desc)  return toast('El motivo / detalle es obligatorio', 'error');

  // Verificar saldo solo si se seleccionó billetera
  if (billeteraId) {
    const saldo = saldoBilletera(billeteraId);
    if (saldo < monto) {
      const bill = STATE.db.billeteras.find(b => b.id === billeteraId);
      return toast(`Saldo insuficiente en ${bill?.nombre || 'la billetera'} (${fmt(saldo)})`, 'error');
    }
  }

  // Registrar el desembolso adicional en el historial del préstamo
  if (!p.desembolsos) p.desembolsos = [];
  const desId = uid();
  p.desembolsos.push({ id: desId, fecha, monto, desc, billeteraId });

  // Aumentar el monto y recalcular totalConInteres
  p.monto += monto;
  p.totalConInteres = p.interes > 0 ? Math.round(p.monto * (1 + p.interes / 100)) : p.monto;

  // Registrar como gasto en la billetera solo si se seleccionó
  if (billeteraId) {
    registrarGastoConGMF({
      id: uid(), fecha, hora: horaActual(), monto,
      desc: 'Préstamo adicional a: ' + p.nombre + ' — ' + desc,
      cat: 'Préstamo otorgado',
      billeteraId,
      autoGenerado: true,
      origenDesembolsoId: desId
    });
  }

  closeModal('modal-ampliar-prestamo');
  renderAll();
  await saveDb(['prestamos', 'gastos']);
  toast(`${fmt(monto)} desembolsados a ${p.nombre} y descontados de ${billNombre} `, 'success');
}

function diasParaVencer(fechaStr) {
  if (!fechaStr) return null;
  const hoy   = new Date(); hoy.setHours(0,0,0,0);
  const vence = new Date(fechaStr + 'T00:00:00');
  return Math.round((vence - hoy) / (1000 * 60 * 60 * 24));
}

function renderPrestamos() {
  const container = document.getElementById('prestamos-lista');
  const empty     = document.getElementById('prestamos-empty');
  const list      = STATE.db.prestamos;

  const totalPrestado  = list.reduce((a, p) => a + p.totalConInteres, 0);
  const totalCobrado   = list.reduce((a, p) => a + (p.cobrado || 0), 0);
  const totalPendiente = totalPrestado - totalCobrado;
  const vencidos       = list.filter(p => {
    const dias = diasParaVencer(p.vence);
    return dias !== null && dias < 0 && p.cobrado < p.totalConInteres;
  }).length;

  document.getElementById('prest-total-val').textContent     = fmt(totalPrestado);
  document.getElementById('prest-cobrado-val').textContent   = fmt(totalCobrado);
  document.getElementById('prest-pendiente-val').textContent = fmt(totalPendiente);
  document.getElementById('prest-total-sub').textContent     = list.length + ' préstamos';
  document.getElementById('prest-vencidos-sub').textContent  = vencidos > 0 ? vencidos + ' vencidos' : '';

  // ── Tabs filtro pendientes / cobrados ──
  if (!document.getElementById('prest-filter-tabs')) {
    const tabs = document.createElement('div');
    tabs.id = 'prest-filter-tabs';
    tabs.style.cssText = 'display:flex;gap:8px;margin-bottom:16px;flex-wrap:wrap;align-items:center;';
    tabs.innerHTML = `
      <button id="prest-tab-pend" class="btn btn-primary btn-sm" onclick="setPrestamosTab('pendientes')">Pendientes</button>
      <button id="prest-tab-cob"  class="btn btn-ghost btn-sm"   onclick="setPrestamosTab('cobrados')">Saldados / Cobrados</button>
      <span id="prest-tab-lbl" style="font-size:.8rem;color:var(--muted);margin-left:4px;"></span>`;
    container.parentNode.insertBefore(tabs, container);
  }

  const tab        = window._prestamosTab || 'pendientes';
  const pendientes = list.filter(p => Math.max(0, p.totalConInteres - (p.cobrado||0)) > 0);
  const cobrados   = list.filter(p => Math.max(0, p.totalConInteres - (p.cobrado||0)) === 0);
  const lista      = tab === 'cobrados' ? cobrados : pendientes;

  const tPend = document.getElementById('prest-tab-pend');
  const tCob  = document.getElementById('prest-tab-cob');
  const tLbl  = document.getElementById('prest-tab-lbl');
  if (tPend) tPend.className = tab === 'pendientes' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
  if (tCob)  tCob.className  = tab === 'cobrados'   ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
  if (tLbl)  tLbl.textContent = `${pendientes.length} pendiente${pendientes.length!==1?'s':''} · ${cobrados.length} saldado${cobrados.length!==1?'s':''}`;

  if (!lista.length) {
    container.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';

  // Search filter
  const qp = (document.getElementById('prestamos-search')?.value || '').toLowerCase().trim();
  const listaFiltrada = qp ? lista.filter(p => p.nombre?.toLowerCase().includes(qp)) : lista;

  if (!listaFiltrada.length) {
    container.innerHTML = '<p style="color:var(--muted);font-size:.85rem;padding:16px 0;">No se encontraron préstamos.</p>';
    return;
  }

  container.innerHTML = listaFiltrada.map((p) => {
    const i       = STATE.db.prestamos.indexOf(p);
    const falta   = Math.max(0, p.totalConInteres - (p.cobrado || 0));
    const pct     = Math.min(100, Math.round((p.cobrado || 0) / p.totalConInteres * 100));
    const saldado = falta === 0;
    const dias    = diasParaVencer(p.vence);
    const expandId = `prest-expand-${i}`;

    let diasBadge = '';
    if (p.vence && !saldado) {
      if (dias < 0)       diasBadge = `<span class="badge badge-red" style="font-size:.7rem;">Vencido hace ${Math.abs(dias)}d</span>`;
      else if (dias <= 7) diasBadge = `<span class="badge" style="background:var(--yellow-light);color:var(--yellow);font-size:.7rem;">Vence en ${dias}d</span>`;
    }

    return `
    <div class="debt-card" style="padding:0;overflow:hidden;">
      <div onclick="toggleDeudaExpand('${expandId}')" style="display:flex;align-items:center;gap:14px;padding:16px 18px;cursor:default;user-select:none;">
        <div style="position:relative;width:44px;height:44px;flex-shrink:0;">
          <svg width="44" height="44" viewBox="0 0 44 44">
            <circle cx="22" cy="22" r="18" fill="none" stroke="var(--border)" stroke-width="3"/>
            <circle cx="22" cy="22" r="18" fill="none"
              stroke="${saldado ? 'var(--green)' : pct > 60 ? 'var(--yellow)' : 'var(--accent)'}"
              stroke-width="3" stroke-linecap="round"
              stroke-dasharray="${(2*Math.PI*18).toFixed(1)}"
              stroke-dashoffset="${((1 - pct/100) * 2*Math.PI*18).toFixed(1)}"
              transform="rotate(-90 22 22)"/>
          </svg>
          <span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:.6rem;font-weight:700;color:var(--text);">${pct}%</span>
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:700;font-size:.95rem;color:var(--text);">${p.nombre}</div>
          <div style="font-size:.75rem;color:var(--muted);margin-top:2px;">${_fechaCortaPDF(p.fecha)}${p.vence ? ' · vence ' + _fechaCortaPDF(p.vence) : ''}${p.contacto ? ' · ' + p.contacto : ''}</div>
          ${diasBadge}
        </div>
        <div style="text-align:right;flex-shrink:0;">
          <div style="font-weight:700;font-size:1rem;color:${saldado?'var(--green)':'var(--red)'};">${fmt(falta)}</div>
          <div style="font-size:.7rem;color:var(--muted);">por cobrar</div>
        </div>
        ${saldado ? '<span class="badge badge-green" style="flex-shrink:0;">Cobrado</span>' : ''}
        <svg id="${expandId}-icon" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2.5" style="flex-shrink:0;transition:transform .25s;"><polyline points="6 9 12 15 18 9"/></svg>
      </div>

      <div id="${expandId}" style="display:none;border-top:1px solid var(--border);">
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:0;border-bottom:1px solid var(--border);">
          <div style="padding:12px 16px;border-right:1px solid var(--border);">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Prestado</div>
            <div style="font-weight:700;font-size:.95rem;">${fmt(p.monto)}</div>
          </div>
          <div style="padding:12px 16px;border-right:1px solid var(--border);">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">Cobrado</div>
            <div style="font-weight:700;font-size:.95rem;color:var(--green);">${fmt(p.cobrado||0)}</div>
          </div>
          <div style="padding:12px 16px;">
            <div style="font-size:.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:4px;">${p.interes>0?'Con interés ('+p.interes+'%)':'Interés'}</div>
            <div style="font-weight:700;font-size:.95rem;color:${p.interes>0?'var(--yellow)':'var(--text)'};">${p.interes>0?fmt(p.totalConInteres):'—'}</div>
          </div>
        </div>
        ${p.vence ? `
        <div style="padding:10px 16px;border-bottom:1px solid var(--border);font-size:.82rem;color:var(--muted);">
          <span>Fecha de cobro: </span><strong style="color:${dias!==null&&dias<0&&!saldado?'var(--red)':'var(--text)'};">${formatFechaLarga(p.vence)}</strong>
        </div>` : ''}
        ${p.desc ? `<div style="padding:10px 16px;border-bottom:1px solid var(--border);font-size:.82rem;color:var(--muted);">${p.desc}</div>` : ''}

        <div style="display:flex;gap:8px;padding:14px 16px;flex-wrap:wrap;border-bottom:1px solid var(--border);">
          ${!saldado ? `<button class="btn btn-success btn-sm" onclick="openCobro(${i})">+ Registrar cobro</button>` : ''}
          <button class="btn btn-ghost btn-sm" onclick="openAmpliarPrestamo(${i})">Prestar más</button>
          <button class="btn btn-danger btn-sm" onclick="deletePrestamo(${i})">Eliminar</button>
        </div>

        ${p.cobros.length ? `
        <div style="padding:14px 16px;">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-bottom:10px;">Historial de cobros (${p.cobros.length})</div>
          ${p.cobros.slice().reverse().map(c => `
            <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border-light);">
              <div style="width:8px;height:8px;border-radius:50%;background:var(--green);flex-shrink:0;"></div>
              <div style="flex:1;">
                <div style="font-size:.83rem;font-weight:600;">${formatFechaLarga(c.fecha)}</div>
                ${c.nota?`<div style="font-size:.73rem;color:var(--muted);">${c.nota}</div>`:''}
              </div>
              <span style="font-weight:700;color:var(--green);font-size:.9rem;">${fmt(c.monto)}</span>
              <button onclick="deleteCobro(${i},'${c.id}')" style="background:none;border:none;cursor:default;color:var(--light);padding:2px 5px;font-size:.8rem;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--light)'">✕</button>
            </div>`).join('')}
        </div>` : ''}

        ${(p.desembolsos&&p.desembolsos.length) ? `
        <div style="padding:14px 16px;border-top:1px solid var(--border);">
          <div style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--accent);margin-bottom:10px;">Desembolsos adicionales (${p.desembolsos.length})</div>
          ${p.desembolsos.slice().reverse().map(des => `
            <div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--border-light);">
              <div style="width:8px;height:8px;border-radius:50%;background:var(--accent);flex-shrink:0;"></div>
              <div style="flex:1;">
                <div style="font-size:.83rem;font-weight:600;">${formatFechaLarga(des.fecha)}</div>
                ${des.desc?`<div style="font-size:.73rem;color:var(--muted);">${des.desc}</div>`:''}
              </div>
              <span style="font-weight:700;color:var(--accent);font-size:.9rem;">+${fmt(des.monto)}</span>
            </div>`).join('')}
        </div>` : ''}
      </div>
    </div>`;
  }).join('');
  acomodarTarjetas(container);
  populateBilleteraSelects();
}

function setPrestamosTab(tab) {
  window._prestamosTab = tab;
  renderPrestamos();
}

/* ============================================================
   GASTOS FIJOS MENSUALES
   ============================================================ */

// Poblar selector de deudas en el formulario de gasto fijo
function populateGFDeudaSelect(selId, currentDeudaId = '') {
  const sel = document.getElementById(selId);
  if (!sel) return;
  sel.innerHTML = '<option value="">— Sin vincular —</option>';
  (STATE.db.deudas || [])
    .filter(d => Math.max(0, d.total - (d.pagado || 0)) > 0) // solo deudas activas
    .forEach(d => {
      const falta = Math.max(0, d.total - (d.pagado || 0));
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = `${d.nombre} — pendiente: ${fmt(falta)}`;
      if (d.id === currentDeudaId) o.selected = true;
      sel.appendChild(o);
    });
}

async function saveGastoFijo() {
  const nombre      = document.getElementById('gf-nombre').value.trim();
  const monto       = getMontoValue('gf-monto');
  const cat         = document.getElementById('gf-cat').value;
  const dia         = Number(document.getElementById('gf-dia').value) || 0;
  const notas       = document.getElementById('gf-notas').value.trim();
  const billeteraId = document.getElementById('gf-billetera')?.value || '';
  const deudaId     = document.getElementById('gf-deuda-vinc')?.value || '';

  if (!nombre) return toast('El nombre es obligatorio', 'error');
  if (!monto)  return toast('El valor es obligatorio', 'error');

  STATE.db.gastosFijos.push({ id: uid(), nombre, monto, cat, dia, notas, billeteraId, deudaId, pagos: {} });
  clearForm(['gf-nombre','gf-monto','gf-dia','gf-notas']);
  document.getElementById('gf-deuda-vinc').value = '';
  closeModal('modal-nuevo-gasto-fijo');
  renderGastosFijos();
  await saveDb(['gastosFijos']);
  const vincMsg = deudaId ? ' — vinculado a deuda' : '';
  toast('Gasto fijo agregado' + vincMsg, 'success');
}

async function deleteGastoFijo(id) {
  pedirPinParaAccion('Eliminar gasto fijo', async () => {
    STATE.db.gastosFijos = STATE.db.gastosFijos.filter(g => g.id !== id);
    renderGastosFijos();
    await saveDb(['gastosFijos']);
    toast('Gasto fijo eliminado', 'info');
  });
}

function openEditGastoFijo(id) {
  const gf = STATE.db.gastosFijos.find(g => g.id === id);
  if (!gf) return;

  let modal = document.getElementById('modal-edit-gasto-fijo');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-edit-gasto-fijo';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
      <div class="modal" style="max-width:420px;">
        <div class="modal-title">Editar gasto fijo</div>
        <div class="form-grid">
          <div class="form-group">
            <label>Nombre *</label>
            <input type="text" class="form-control" id="mgf-nombre" placeholder="Nombre...">
          </div>
          <div class="form-group">
            <label>Monto mensual *</label>
            <input type="text" inputmode="numeric" class="form-control" id="mgf-monto" placeholder="0" oninput="fmtMontoInput(this)">
          </div>
          <div class="form-group">
            <label>Categoría</label>
            <select class="form-control" id="mgf-cat">
              <option value="Arriendo"> Arriendo</option>
              <option value="Servicios"> Servicios</option>
              <option value="Internet"> Internet</option>
              <option value="Suscripción"> Suscripción</option>
              <option value="Crédito"> Crédito</option>
              <option value="Seguro">️ Seguro</option>
              <option value="Educación"> Educación</option>
              <option value="Salud"> Salud</option>
              <option value="Otro"> Otro</option>
            </select>
          </div>
          <div class="form-group">
            <label>Día de pago (1-31)</label>
            <input type="number" class="form-control" id="mgf-dia" placeholder="Ej: 5" min="1" max="31">
          </div>
          <div class="form-group" style="grid-column:1/-1">
            <label>Notas</label>
            <input type="text" class="form-control" id="mgf-notas" placeholder="Opcional...">
          </div>
          <div class="form-group" style="grid-column:1/-1">
            <label>Vincular con deuda (opcional)</label>
            <select class="form-control" id="mgf-deuda-vinc">
              <option value="">— Sin vincular —</option>
            </select>
            <small style="color:var(--muted);font-size:.72rem">Al marcar como pagado se abonará automáticamente a la deuda seleccionada</small>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-ghost" onclick="closeModal('modal-edit-gasto-fijo')">Cancelar</button>
          <button class="btn btn-primary" onclick="saveEditGastoFijo()">Guardar cambios</button>
        </div>
        <input type="hidden" id="mgf-id">
      </div>`;
    document.body.appendChild(modal);
  }

  document.getElementById('mgf-id').value     = id;
  document.getElementById('mgf-nombre').value = gf.nombre || '';
  document.getElementById('mgf-monto').value  = gf.monto || '';
  fmtMontoInput(document.getElementById('mgf-monto'));
  document.getElementById('mgf-cat').value    = gf.cat || 'Otro';
  document.getElementById('mgf-dia').value    = gf.dia || '';
  document.getElementById('mgf-notas').value  = gf.notas || '';
  // Poblar selector de deudas
  populateGFDeudaSelect('mgf-deuda-vinc', gf.deudaId || '');
  openModal('modal-edit-gasto-fijo');
}

async function saveEditGastoFijo() {
  const id      = document.getElementById('mgf-id').value;
  const nombre  = document.getElementById('mgf-nombre').value.trim();
  const monto   = getMontoValue('mgf-monto');
  const cat     = document.getElementById('mgf-cat').value;
  const dia     = Number(document.getElementById('mgf-dia').value) || 0;
  const notas   = document.getElementById('mgf-notas').value.trim();
  const deudaId = document.getElementById('mgf-deuda-vinc')?.value || '';

  if (!nombre) return toast('El nombre es obligatorio', 'error');
  if (!monto)  return toast('El monto es obligatorio', 'error');

  const gf = STATE.db.gastosFijos.find(g => g.id === id);
  if (!gf) return toast('Gasto fijo no encontrado', 'error');

  gf.nombre  = nombre;
  gf.monto   = monto;
  gf.cat     = cat;
  gf.dia     = dia;
  gf.notas   = notas;
  gf.deudaId = deudaId;

  closeModal('modal-edit-gasto-fijo');
  renderGastosFijos();
  await saveDb(['gastosFijos']);
  const vincMsg = deudaId ? ' — deuda vinculada →' : '';
  toast('Gasto fijo actualizado ' + vincMsg, 'success');
}

async function togglePagoGF(id) {
  const mesKey = document.getElementById('gf-mes-sel').value || currentYM();
  const gf     = STATE.db.gastosFijos.find(g => g.id === id);
  if (!gf) return;
  if (!gf.pagos) gf.pagos = {};

  const pagoData     = gf.pagos[mesKey];
  const estabaPagado = pagoData === true || (pagoData && pagoData.pagado);

  if (!estabaPagado) {
    // Marcar como pagado — abrir mini-modal para seleccionar billetera
    openModalPagoFijo(id, mesKey);
  } else {
    // ── Desmarcar: eliminar gasto, reintegrar dinero y revertir abono en deuda ──
    const deudaNombre = gf.deudaId
      ? (STATE.db.deudas.find(d => d.id === gf.deudaId)?.nombre || 'deuda vinculada')
      : null;
    const extraMsg = deudaNombre ? `\nTambién se revertirá el abono en "${deudaNombre}".` : '';

    const confirmed = await new Promise(resolve => {
      let m = document.getElementById('modal-desmarcar-gf');
      if (!m) {
        m = document.createElement('div');
        m.id = 'modal-desmarcar-gf';
        m.className = 'modal-overlay';
        m.innerHTML = `
          <div class="modal" style="max-width:400px;width:100%;">
            <div class="modal-title" style="display:flex;align-items:center;gap:10px;padding:20px 24px;">
              <div style="width:36px;height:36px;background:#b45309;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              </div>
              <div>
                <div style="font-size:1rem;font-weight:700;color:var(--text);">Desmarcar pago</div>
                <div style="font-size:.75rem;color:var(--muted);" id="dgf-sub"></div>
              </div>
              <button onclick="document.getElementById('modal-desmarcar-gf').classList.remove('open');window._dgfResolve&&window._dgfResolve(false);" style="margin-left:auto;background:none;border:none;font-size:1.2rem;color:var(--muted);cursor:default;">&#x2715;</button>
            </div>
            <div class="modal-body-wrap" style="padding:16px 24px;">
              <p style="font-size:.88rem;color:var(--muted);line-height:1.6;" id="dgf-msg"></p>
            </div>
            <div class="modal-actions" style="padding:16px 24px;gap:10px;">
              <button class="btn btn-ghost" onclick="document.getElementById('modal-desmarcar-gf').classList.remove('open');window._dgfResolve&&window._dgfResolve(false);" style="flex:1;">Cancelar</button>
              <button onclick="document.getElementById('modal-desmarcar-gf').classList.remove('open');window._dgfResolve&&window._dgfResolve(true);" style="flex:2;background:#b45309;color:#fff;border:none;border-radius:var(--radius-sm);padding:12px;font-size:.92rem;font-weight:700;cursor:default;">Desmarcar</button>
            </div>
          </div>`;
        document.body.appendChild(m);
      }
      document.getElementById('dgf-sub').textContent = gf.nombre + '  ·  ' + fmt(gf.monto);
      document.getElementById('dgf-msg').textContent = 'Se eliminará el gasto registrado y se reintegrarán ' + fmt(gf.monto) + ' a la billetera.' + (extraMsg ? ' ' + extraMsg : '');
      window._dgfResolve = resolve;
      m.classList.add('open');
    });
    if (!confirmed) return;

    // 1. Buscar el gasto auto-generado (3 estrategias en orden de precisión)
    let gastoIdx = -1;
    if (pagoData?.gastoId) {
      gastoIdx = STATE.db.gastos.findIndex(g => g.id === pagoData.gastoId);
    }
    if (gastoIdx === -1) {
      gastoIdx = STATE.db.gastos.findIndex(g =>
        g.gastoFijoId === gf.id && g.gastoFijoMes === mesKey
      );
    }
    if (gastoIdx === -1) {
      const fechaPago = typeof pagoData === 'object' ? pagoData.fecha : null;
      const billPago  = typeof pagoData === 'object' ? pagoData.billeteraId : null;
      gastoIdx = STATE.db.gastos.findIndex(g =>
        g.autoGenerado &&
        g.desc === ('Gasto fijo: ' + gf.nombre) &&
        (!fechaPago || g.fecha === fechaPago) &&
        (!billPago  || g.billeteraId === billPago)
      );
    }
    if (gastoIdx !== -1) STATE.db.gastos.splice(gastoIdx, 1);

    // 2. Revertir abono en deuda vinculada (si existía)
    let revertioAbono = false;
    if (pagoData?.abonoDeudaId && pagoData?.deudaId) {
      const deuda = STATE.db.deudas.find(d => d.id === pagoData.deudaId);
      if (deuda && deuda.pagos) {
        const abonoIdx = deuda.pagos.findIndex(p => p.id === pagoData.abonoDeudaId);
        if (abonoIdx !== -1) {
          deuda.pagado = Math.max(0, (deuda.pagado || 0) - deuda.pagos[abonoIdx].monto);
          deuda.pagos.splice(abonoIdx, 1);
          revertioAbono = true;
        }
      }
    }

    // 3. Resetear estado del pago
    gf.pagos[mesKey] = false;

    renderAll();
    await saveDb(['gastosFijos', 'gastos', 'deudas']);

    let msg = gastoIdx !== -1
      ? `↩️ Marcado como pendiente — ${fmt(gf.monto)} reintegrados`
      : '↩️ Marcado como pendiente';
    if (revertioAbono) msg += ' · abono en deuda revertido';
    toast(msg, 'info');
  }
}

function openModalPagoFijo(gfId, mesKey) {
  const gf = STATE.db.gastosFijos.find(g => g.id === gfId);
  if (!gf) return;
  const billeteras = STATE.db.billeteras || [];

  let modal = document.getElementById('modal-pago-fijo-billetera');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'modal-pago-fijo-billetera';
    modal.className = 'modal-overlay';
    modal.innerHTML = `
      <div class="modal" style="max-width:420px;width:100%;">
        <div class="modal-title" style="display:flex;align-items:center;gap:10px;padding:20px 24px;">
          <div style="width:36px;height:36px;background:#111827;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
          </div>
          <div>
            <div style="font-size:1rem;font-weight:700;color:var(--text);">Registrar pago</div>
            <div style="font-size:.75rem;color:var(--muted);" id="mpf-desc"></div>
          </div>
          <button onclick="closeModal('modal-pago-fijo-billetera')" style="margin-left:auto;background:none;border:none;font-size:1.2rem;color:var(--muted);cursor:default;">✕</button>
        </div>
        <div class="modal-body-wrap" style="padding:20px 24px;">
          <div class="form-group" id="mpf-deuda-check-group" style="display:none;margin-bottom:14px;padding:10px 12px;background:var(--bg2);border-radius:var(--radius-sm);">
            <label style="display:flex;align-items:center;gap:8px;cursor:default;font-weight:600;text-transform:none;font-size:.85rem;color:var(--text);">
              <input type="checkbox" id="mpf-ya-pagado-deudas" style="width:16px;height:16px;cursor:default;">
              Ya lo pagué desde Deudas este mes
            </label>
            <small style="color:var(--muted);font-size:.72rem;display:block;margin-top:4px;margin-left:24px;">Solo se marca como pagado — no se registra otro gasto ni otro abono</small>
          </div>
          <div class="form-group" id="mpf-billetera-group">
            <label>Sale de billetera</label>
            <select class="form-control" id="mpf-billetera" style="height:44px;">
              <option value="">— Sin billetera (préstamo previo) —</option>
            </select>
            <div id="mpf-saldo-info" style="display:none;margin-top:6px;padding:8px 12px;background:var(--bg2);border-radius:var(--radius-sm);font-size:.82rem;display:flex;align-items:center;justify-content:space-between;"></div>
            <div id="mpf-aviso" style="display:none;margin-top:6px;font-size:.8rem;color:var(--red);font-weight:600;"></div>
          </div>
        </div>
        <div class="modal-actions" style="padding:16px 24px;gap:10px;">
          <button class="btn btn-ghost" onclick="closeModal('modal-pago-fijo-billetera')" style="flex:1;">Cancelar</button>
          <button id="mpf-confirmar" style="flex:2;background:#111827;color:#fff;border:none;border-radius:var(--radius-sm);padding:12px;font-size:.92rem;font-weight:700;cursor:default;">Confirmar pago</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
  }

  // Poblar datos
  document.getElementById('mpf-desc').textContent =
    `${gf.nombre}  ·  ${fmt(gf.monto)}`;
  const sel = document.getElementById('mpf-billetera');
  sel.innerHTML = '<option value="">— Sin billetera —</option>';

  let hayAlguna = false;
  billeteras.forEach(b => {
    const saldo = saldoBilletera(b.id);
    const alcanza = saldo >= gf.monto;
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre +
      ' — ' + fmt(saldo) + (alcanza ? '' : ' saldo insuficiente');
    o.disabled = !alcanza;
    if (!alcanza) o.style.color = 'var(--red)';
    if (gf.billeteraId === b.id && alcanza) o.selected = true;
    sel.appendChild(o);
    if (alcanza) hayAlguna = true;
  });

  // Aviso si ninguna billetera alcanza
  const avisoEl = document.getElementById('mpf-aviso');
  if (avisoEl) {
    if (!hayAlguna) {
      avisoEl.style.display = '';
      avisoEl.textContent = 'Ninguna billetera tiene saldo suficiente para cubrir ' + fmt(gf.monto);
    } else {
      avisoEl.style.display = 'none';
    }
  }
  sel.style.border = '';

  // ── "Ya lo pagué desde Deudas" — solo aplica si este gasto fijo está
  // vinculado a una deuda (el abono ya se pudo haber registrado allá directamente) ──
  const checkGroup = document.getElementById('mpf-deuda-check-group');
  const checkYaPagado = document.getElementById('mpf-ya-pagado-deudas');
  const billGroup = document.getElementById('mpf-billetera-group');
  checkYaPagado.checked = false;
  if (gf.deudaId) {
    checkGroup.style.display = '';
    checkYaPagado.onchange = () => {
      billGroup.style.opacity = checkYaPagado.checked ? '.4' : '';
      billGroup.style.pointerEvents = checkYaPagado.checked ? 'none' : '';
    };
  } else {
    checkGroup.style.display = 'none';
  }
  billGroup.style.opacity = '';
  billGroup.style.pointerEvents = '';

  // Asignar handler al botón confirmar
  const btn = document.getElementById('mpf-confirmar');
  const newBtn = btn.cloneNode(true);
  btn.parentNode.replaceChild(newBtn, btn);
  newBtn.addEventListener('click', async () => {
    // Caso 1: ya se pagó/abonó directamente desde el módulo de Deudas —
    // solo se marca como pagado, sin registrar otro gasto ni otro abono.
    if (checkYaPagado.checked) {
      closeModal('modal-pago-fijo-billetera');
      await marcarPagoFijoSinRegistro(gfId, mesKey);
      return;
    }

    const billeteraUsada = document.getElementById('mpf-billetera').value;
    // Caso 2: no se eligió billetera — confirmar antes de continuar, en vez
    // de bloquear el pago (útil cuando el dinero no salió de una cuenta rastreada)
    if (!billeteraUsada) {
      const confirma = await appConfirm(
        'Sin billetera asignada',
        'No seleccionaste una billetera — este pago se registrará sin descontar de ninguna cuenta.\n\n¿Confirmar así?',
        { tipo: 'warning', textoConfirmar: 'Confirmar', textoCancelar: 'Cancelar' }
      );
      if (!confirma) return;
    }
    closeModal('modal-pago-fijo-billetera');
    await confirmarPagoFijo(gfId, mesKey, billeteraUsada);
  });

  openModal('modal-pago-fijo-billetera');
}

// ── Marca el gasto fijo como pagado este mes SIN registrar gasto ni abono
// (para cuando el pago ya se hizo directamente desde el módulo de Deudas) ──
async function marcarPagoFijoSinRegistro(gfId, mesKey) {
  const gf = STATE.db.gastosFijos.find(g => g.id === gfId);
  if (!gf) return;
  if (!gf.pagos) gf.pagos = {};
  gf.pagos[mesKey] = { pagado: true, fecha: fechaHoy(), hora: horaActual(), sinRegistro: true };
  renderAll();
  await saveDb(['gastosFijos']);
  toast('Marcado como pagado (ya registrado en Deudas)', 'success');
}

async function confirmarPagoFijo(gfId, mesKey, billeteraUsada) {
  const gf = STATE.db.gastosFijos.find(g => g.id === gfId);
  if (!gf) return;
  if (!gf.pagos) gf.pagos = {};

  // Usar cuota real de la tabla de amortización si existe
  const deudaParaPago = gf.deudaId ? STATE.db.deudas.find(d => d.id === gf.deudaId) : null;
  const cuotaRealPago = deudaParaPago ? getCuotaMesActual(deudaParaPago) : null;
  const montoAPagar   = cuotaRealPago || gf.monto;

  // Validar saldo suficiente (solo si se eligió una billetera de verdad)
  const saldo = billeteraUsada ? saldoBilletera(billeteraUsada) : Infinity;
  if (billeteraUsada && saldo < montoAPagar) {
    return toast(`Saldo insuficiente. Disponible: ${fmt(saldo)} — Necesario: ${fmt(montoAPagar)}`, 'error');
  }

  const now   = new Date();
  const fecha = fechaHoy();
  const hora  = horaActual();

  const gastoId = uid();
  gf.pagos[mesKey] = { pagado: true, fecha, hora, billeteraId: billeteraUsada, gastoId };

  const billObj = STATE.db.billeteras?.find(b => b.id === billeteraUsada);

  // ── Registrar gasto (descuenta de billetera) ──
  registrarGastoConGMF({
    id: gastoId, fecha, hora,
    monto: montoAPagar,
    desc: 'Gasto fijo: ' + gf.nombre,
    cat: gf.cat || 'Servicios',
    billeteraId: billeteraUsada,
    autoGenerado: true,
    gastoFijoId: gf.id,
    gastoFijoMes: mesKey
  });

  // ── Si está vinculado a una deuda, registrar abono automático ──
  let mensajeDeuda = '';
  if (gf.deudaId) {
    const deuda = STATE.db.deudas.find(d => d.id === gf.deudaId);
    if (deuda) {
      const falta = Math.max(0, deuda.total - (deuda.pagado || 0));
      if (falta > 0) {
        const montoAbono = Math.min(montoAPagar, falta); // no abonar más de lo que falta
        const abonoId    = uid();
        deuda.pagado = (deuda.pagado || 0) + montoAbono;
        if (!deuda.pagos) deuda.pagos = [];
        deuda.pagos.push({
          id: abonoId,
          fecha,
          monto: montoAbono,
          nota: `Abono automático desde gasto fijo: ${gf.nombre}`,
          autoGastoFijoId: gf.id,
          autoGastoFijoMes: mesKey
        });
        // Marcar cuota en tabla de amortización automáticamente
        marcarCuotaEnTabla(deuda, montoAbono, fecha);
        // Guardar referencia del abono en el registro del pago
        gf.pagos[mesKey].abonoDeudaId = abonoId;
        gf.pagos[mesKey].deudaId      = gf.deudaId;
        mensajeDeuda = ` ·  Abono de ${fmt(montoAbono)} aplicado a "${deuda.nombre}"`;

        // Si la deuda quedó saldada, archivar el gasto fijo automáticamente
        const saldoRestante = Math.max(0, deuda.total - (deuda.pagado || 0));
        if (saldoRestante === 0) {
          gf.completado    = true;
          gf.completadoEn  = fecha;
          mensajeDeuda += ` — Deuda saldada. Gasto fijo archivado.`;
        }
      } else {
        mensajeDeuda = ` · La deuda "${deuda.nombre}" ya estaba saldada`;
        // Si la deuda ya estaba saldada y el GF sigue activo, archivarlo también
        if (!gf.completado) {
          gf.completado   = true;
          gf.completadoEn = fecha;
        }
      }
    }
  }

  renderAll();
  await saveDb(['gastosFijos', 'gastos', 'deudas']);
  const dest = billObj ? ` (de ${billObj.nombre})` : '';
  toast(`Pagado${dest} — ${fmt(montoAPagar)}${mensajeDeuda}`, 'success');
}

function autoResetGFIfNeeded() {
  // Reiniciar pagos automáticamente el 1ro de cada mes
  const hoy = new Date();
  if (hoy.getDate() !== 1) return; // solo el día 1
  const mesKey = currentYM();
  const lastReset = localStorage.getItem('gf_last_reset');
  if (lastReset === mesKey) return; // ya se reinició este mes
  // Marcar todos como pendientes para este mes (no borrar historial)
  // Los pagos de meses anteriores se conservan — solo no pre-marcar este mes
  localStorage.setItem('gf_last_reset', mesKey);
  console.log('Auto-reset gastos fijos para', mesKey);
}

async function resetPagosGF() {
  const mesKey = document.getElementById('gf-mes-sel').value || currentYM();
  if (!await appConfirm('Reiniciar pagos', `¿Reiniciar todos los pagos de ${monthLabel(mesKey)}? Todos los gastos fijos de ese mes volverán a quedar pendientes.`, { tipo: 'warning', textoConfirmar: 'Reiniciar', textoCancelar: 'Cancelar' })) return;
  STATE.db.gastosFijos.forEach(g => {
    if (!g.pagos) g.pagos = {};
    g.pagos[mesKey] = false;
  });
  renderGastosFijos();
  await saveDb(['gastosFijos']);
  toast('Pagos reiniciados para el mes', 'info');
}

function populateGFMesSel() {
  const sel   = document.getElementById('gf-mes-sel');
  const cur   = sel.value || currentYM();
  const now   = new Date();
  sel.innerHTML = '';
  // Show 6 months back + 3 forward
  for (let i = -6; i <= 3; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const v = d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = monthLabel(v);
    if (v === cur) opt.selected = true;
    sel.appendChild(opt);
  }
}

function renderGastosFijos() {
  populateGFMesSel();
  // Poblar selector de deuda en el formulario de nuevo gasto fijo
  populateGFDeudaSelect('gf-deuda-vinc', '');

  const mesKey  = document.getElementById('gf-mes-sel').value || currentYM();
  const gfTab   = window._gfTab || 'activos';
  const isCompletados = gfTab === 'completados';
  const list    = STATE.db.gastosFijos.filter(g => isCompletados ? g.completado : !g.completado);
  const grid    = document.getElementById('gf-grid');
  const empty   = document.getElementById('gf-empty');

  // ── Tab styles ──
  const tabA = document.getElementById('gf-tab-activos');
  const tabC = document.getElementById('gf-tab-completados');
  const activeStyle   = 'padding:14px 24px 13px;border:none;background:none;cursor:default;font-size:.88rem;font-weight:700;color:var(--accent);border-bottom:2px solid var(--accent);margin-bottom:-1px;letter-spacing:.01em;transition:color .15s,border-color .15s;';
  const inactiveStyle = 'padding:14px 24px 13px;border:none;background:none;cursor:default;font-size:.88rem;font-weight:700;color:var(--muted);border-bottom:2px solid transparent;margin-bottom:-1px;letter-spacing:.01em;transition:color .15s,border-color .15s;';
  if (tabA) tabA.style.cssText = !isCompletados ? activeStyle : inactiveStyle;
  if (tabC) tabC.style.cssText =  isCompletados ? activeStyle : inactiveStyle;

  // ── Fade animation on content ──
  const contentEl = document.getElementById('gf-content');
  if (contentEl) { contentEl.style.animation = 'none'; contentEl.offsetHeight; contentEl.style.animation = 'gfFadeIn .18s ease'; }

  // ── Actions bar: hide in completados ──
  const actionsBar = document.getElementById('gf-actions-bar');
  const btnNuevo   = document.getElementById('gf-btn-nuevo');
  if (actionsBar) {
    if (isCompletados) {
      actionsBar.style.display = 'none';
    } else {
      actionsBar.style.display = '';
    }
  }
  const resumen = document.getElementById('gf-resumen');

  const totalMes    = list.reduce((a, g) => a + g.monto, 0);
  const pagados     = list.filter(g => { const p = g.pagos && g.pagos[mesKey]; return p === true || (p && p.pagado); });
  const pendientes  = list.filter(g => { const p = g.pagos && g.pagos[mesKey]; return !p || (p && !p.pagado); });
  const totalPagado = pagados.reduce((a, g) => a + g.monto, 0);
  const totalPend   = pendientes.reduce((a, g) => a + g.monto, 0);
  const pct         = totalMes > 0 ? Math.round(totalPagado / totalMes * 100) : 0;
  const mes         = monthLabel(mesKey);

  const color = pct===100?'var(--green)':pct>50?'var(--yellow)':'var(--accent)';
  const gfStatsVisible = localStorage.getItem('gf_stats_visible') !== 'false';
  resumen.innerHTML = `
    <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;flex-wrap:wrap;">
      <!-- Conteo siempre visible -->
      <span style="font-size:.82rem;font-weight:600;color:var(--muted);white-space:nowrap;flex-shrink:0;">${pagados.length}/${list.length}</span>
      <!-- Stats ocultables -->
      <div id="gf-stats-nums" style="display:${gfStatsVisible?'flex':'none'};align-items:center;gap:8px;flex-wrap:nowrap;min-width:0;">
        <span style="color:var(--border);">·</span>
        <span style="font-size:.92rem;font-weight:700;color:var(--green);white-space:nowrap;">${fmt(totalPagado)}</span>
        <span style="color:var(--border);">·</span>
        <span style="font-size:.92rem;font-weight:700;color:${totalPend>0?'var(--red)':'var(--green)'};white-space:nowrap;">${fmt(totalPend)}</span>
      </div>
      <!-- Barra progreso -->
      <div class="progress-bar" style="flex:1;height:6px;border-radius:10px;min-width:40px;max-width:140px;flex-shrink:1;">
        <div class="progress-fill" style="width:${pct}%;background:${color};border-radius:10px;transition:width .4s ease;"></div>
      </div>
      <span style="font-size:.78rem;color:var(--muted);flex-shrink:0;">${pct}%</span>
      <!-- Botón ojo -->
      <button onclick="toggleGFStats()" title="${gfStatsVisible?'Ocultar montos':'Mostrar montos'}" style="background:none;border:none;cursor:default;color:var(--muted);padding:2px 4px;flex-shrink:0;display:flex;align-items:center;" onmouseover="this.style.color='var(--accent)'" onmouseout="this.style.color='var(--muted)'">
        ${gfStatsVisible
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
          : '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
        }
      </button>
    </div>`;

  if (!list.length) {
    grid.innerHTML = '';
    empty.style.display = '';
    return;
  }
  empty.style.display = 'none';

  const CAT_ICONS = {
    'Arriendo':'','Servicios':'','Internet':'','Suscripción':'',
    'Crédito':'','Seguro':'️','Educación':'','Salud':'','Otro':''
  };

  // Sort: pending first, then by dia
  const sorted = list.slice().sort((a, b) => {
    const pA = a.pagos && a.pagos[mesKey] ? 1 : 0;
    const pB = b.pagos && b.pagos[mesKey] ? 1 : 0;
    if (pA !== pB) return pA - pB;
    return (a.dia||99) - (b.dia||99);
  });

  grid.innerHTML = sorted.map(g => {
    const _pval = g.pagos && g.pagos[mesKey];
    const pagado = _pval === true || (_pval && _pval.pagado);
    const pagadoFecha = (_pval && _pval.fecha) ? _pval.fecha : '';
    const now = new Date();
    const diasMes = g.dia > 0 ? g.dia - now.getDate() : null;
    let diasBadge = '';
    if (!pagado && diasMes !== null) {
      if (diasMes < 0)       diasBadge = `<span class="badge badge-red" style="font-size:.7rem;">Venció hace ${Math.abs(diasMes)}d</span>`;
      else if (diasMes === 0) diasBadge = `<span class="badge" style="background:var(--yellow-light);color:var(--yellow);font-size:.7rem;">Vence hoy</span>`;
      else if (diasMes <= 5)  diasBadge = `<span class="badge" style="background:var(--yellow-light);color:var(--yellow);font-size:.7rem;">Vence en ${diasMes}d</span>`;
      else                    diasBadge = `<span style="font-size:.72rem;color:var(--muted);">Día ${g.dia}</span>`;
    }
    const deudaVinc = g.deudaId ? STATE.db.deudas.find(d => d.id === g.deudaId) : null;
    // Si hay tabla de amortización, mostrar la cuota real del mes
    const cuotaReal = deudaVinc ? getCuotaMesActual(deudaVinc) : null;
    const montoMostrar = cuotaReal || g.monto;
    const cuotaCambio = cuotaReal && cuotaReal !== g.monto;

    const esCompletado = !!g.completado;
    return `
    <div style="background:var(--card);border:1px solid var(--border);border-left:3px solid ${esCompletado?'var(--green)':pagado?'var(--green)':'var(--red)'};border-radius:var(--radius);box-shadow:var(--shadow);padding:14px 16px;${esCompletado||pagado?'opacity:.7;':''}">
      <!-- Fila 1: nombre + meta -->
      <div style="margin-bottom:8px;">
        <div style="font-weight:700;font-size:.93rem;color:var(--text);">${g.nombre}</div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:3px;">
          <span style="font-size:.72rem;color:var(--muted);">${g.cat}${g.notas?' · '+g.notas:''}</span>
          ${diasBadge}
          ${deudaVinc?`<span class="badge badge-blue" style="font-size:.68rem;">→ ${deudaVinc.nombre}</span>`:''}
          ${cuotaCambio?`<span class="badge" style="font-size:.68rem;background:var(--yellow-light);color:var(--yellow);">Cuota actualizada</span>`:''}
        </div>
        ${pagadoFecha?`<div style="font-size:.7rem;color:var(--muted);margin-top:2px;">Pagado: ${formatFechaLarga(pagadoFecha)}</div>`:''}
      </div>
      <!-- Fila 2: monto + botones -->
      <div style="display:flex;align-items:center;gap:8px;">
        <div style="font-weight:800;font-size:1.05rem;color:${pagado?'var(--green)':'var(--text)'};flex:1;">${fmt(montoMostrar)}</div>
        <button onclick="togglePagoGF('${g.id}')" style="height:32px;padding:0 14px;border:none;border-radius:7px;background:${pagado?'var(--bg2)':'#111827'};color:${pagado?'var(--muted)':'#fff'};font-size:.75rem;font-weight:600;cursor:default;white-space:nowrap;flex-shrink:0;">
          ${pagado ? 'Desmarcar' : 'Pagar'}
        </button>
        <button onclick="openEditGastoFijo('${g.id}')" style="height:32px;width:32px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        ${!esCompletado ? `
        <button onclick="archivarGastoFijo('${g.id}')" title="Marcar como completado" style="height:32px;width:32px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;flex-shrink:0;" onmouseover="this.style.color='var(--green)'" onmouseout="this.style.color='var(--muted)'">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
        </button>
        <button onclick="deleteGastoFijo('${g.id}')" style="height:32px;width:32px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
        </button>` : `
        <button onclick="reactivarGastoFijo('${g.id}')" style="height:32px;padding:0 12px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);font-size:.75rem;font-weight:600;flex-shrink:0;" onmouseover="this.style.color='var(--text)'" onmouseout="this.style.color='var(--muted)'">Reactivar</button>
        <button onclick="deleteGastoFijo('${g.id}')" style="height:32px;width:32px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
        </button>`}
      </div>
    </div>`;
  }).join('');

}

function setGFTab(tab) {
  window._gfTab = tab;
  renderGastosFijos();
}


// ── Confirmación genérica para acciones de gastos fijos ──
function gfConfirm(title, msg, onConfirm) {
  const titleEl = document.getElementById('modal-gf-confirm-title');
  const msgEl   = document.getElementById('modal-gf-confirm-msg');
  const btnEl   = document.getElementById('modal-gf-confirm-btn');
  if (!titleEl || !msgEl || !btnEl) { if (confirm(msg)) onConfirm(); return; }
  titleEl.textContent = title;
  msgEl.textContent   = msg;
  btnEl.onclick = () => { closeModal('modal-gf-confirm'); onConfirm(); };
  openModal('modal-gf-confirm');
}

async function archivarGastoFijo(id) {
  const gf = STATE.db.gastosFijos.find(g => g.id === id);
  if (!gf) return;
  gfConfirm(
    'Marcar como completado',
    `¿Seguro que deseas marcar "${gf.nombre}" como completado? Desaparecerá de la lista activa.`,
    async () => {
      gf.completado   = true;
      gf.completadoEn = fechaHoy();
      renderGastosFijos();
      await saveDb(['gastosFijos']);
      toast('Gasto fijo archivado', 'success');
    }
  );
}

async function reactivarGastoFijo(id) {
  const gf = STATE.db.gastosFijos.find(g => g.id === id);
  if (!gf) return;
  gfConfirm(
    'Reactivar gasto fijo',
    `¿Seguro que deseas reactivar "${gf.nombre}"? Volverá a aparecer en la lista activa.`,
    async () => {
      gf.completado   = false;
      gf.completadoEn = null;
      renderGastosFijos();
      await saveDb(['gastosFijos']);
      toast('Gasto fijo reactivado', 'info');
    }
  );
}

/* ============================================================
   INVERSIONES — Centris Style (tabla + modal + detalle)
   ============================================================ */

// ─── Formatters ──────────────────────────────────────────────
const fmtCOP = n => '$' + Number(n||0).toLocaleString('es-CO',{minimumFractionDigits:0,maximumFractionDigits:0});
const fmtNum = n => Number(n||0).toLocaleString('es-CO');

// ─── Storage helpers ─────────────────────────────────────────
function getInversiones()     { return STATE.db.inversiones || []; }
function getVentasInv(id)     { return (STATE.db.ventasInv||[]).filter(v=>v.invId===id); }
function saveVentasInv(arr)   { STATE.db.ventasInv = arr; }
// OJO: si "v" ya trae un id (ej. para poder vincular el ingreso generado por la venta
// con "origenVentaId"), lo respetamos — antes se sobreescribía con un uid() nuevo y
// el ingreso quedaba apuntando a un id que nunca existió, rompiendo el borrado en cascada.
function addVentaInv(v)       { if(!STATE.db.ventasInv) STATE.db.ventasInv=[]; if(!v.id) v.id=uid(); v.creadoEn=new Date().toISOString(); STATE.db.ventasInv.push(v); }
function deleteVentaInv(id)   { STATE.db.ventasInv=(STATE.db.ventasInv||[]).filter(v=>v.id!==id); }

// ─── Calculations ─────────────────────────────────────────────
// Pedido INICIAL de un producto (sin renovaciones). Antes había dos errores
// que inflaban lo invertido:
//  1) Al editar el producto, "unidadesIniciales" se guardaba con el total
//     pedido (inicial + renovaciones), así que las unidades de cada renovación
//     se cobraban dos veces (en el pedido inicial y en la renovación).
//  2) Cada renovación sobreescribe inv.precioUSD / inv.tasa con los del lote
//     nuevo, y el pedido inicial se recalculaba con ese precio.
// Las unidades iniciales se derivan siempre de: total pedido − renovaciones
// (inv.unidades se mantiene así al crear/editar/borrar renovaciones), y el
// precio/tasa iniciales se guardan aparte (precioUSDInicial / tasaInicial).
function pedidoInicialInv(inv) {
  const renov = inv.renovaciones || [];
  const unidadesRenov = renov.reduce((s, r) => s + Number(r.nuevasUnidades || 0), 0);
  const unidades = renov.length
    ? Math.max(0, Number(inv.unidades || 0) - unidadesRenov)
    : Number(inv.unidadesIniciales || inv.unidades || 0);
  const envio = Number(inv.envioInicial !== undefined ? inv.envioInicial : inv.envio || 0);
  const otros = Number(inv.otrosCostosInicial !== undefined ? inv.otrosCostosInicial : inv.otrosCostos || 0);
  let capital;
  if (inv.precioUSDInicial !== undefined) {
    capital = Number(inv.precioUSDInicial || 0) * unidades * Number(inv.tasaInicial ?? inv.tasa ?? 0);
  } else if (renov.length) {
    // Datos antiguos con renovaciones: el precio inicial ya se perdió en
    // inv.precioUSD. Se toma lo que realmente salió de la billetera al crear
    // el producto (gasto "Inversión: <nombre>"), si existe.
    const g = (STATE.db?.gastos || []).find(x => x.autoGenerado && x.cat === 'Inversión'
      && x.desc === 'Inversión: ' + inv.nombre && (!inv.fecha || x.fecha === inv.fecha));
    capital = g ? Math.max(0, Number(g.monto || 0) - envio - otros)
                : Number(inv.precioUSD || 0) * unidades * Number(inv.tasa || 0);
  } else {
    capital = Number(inv.precioUSD || 0) * unidades * Number(inv.tasa || 0);
  }
  return { unidades, capital, envio, otros, total: capital + envio + otros };
}

// Lo invertido en COMPRAS del producto: pedido inicial + renovaciones de stock
// (cada renovación ya guarda su costo total, con su envío, en inversionNueva).
function calcCompradoInv(inv) {
  const capitalRenovaciones = (inv.renovaciones || []).reduce((s, r) => s + Number(r.inversionNueva || 0), 0);
  return pedidoInicialInv(inv).total + capitalRenovaciones;
}

function calcInversion(inv) {
  const totalGastosAdicionales = (inv.gastosAdicionales || []).reduce((s, g) => s + Number(g.monto || 0), 0);
  return calcCompradoInv(inv) + totalGastosAdicionales;
}

function enriquecerInversion(inv) {
  const ventas         = getVentasInv(inv.id);
  const inversionTotal = calcInversion(inv);
  const cantidad       = Number(inv.unidades||0); // total pedido histórico (todas las compras/renovaciones)
  const costoUnitario  = cantidad > 0 ? inversionTotal / cantidad : 0;

  // Costo unitario del LOTE ACTUAL (la compra o renovación más reciente), en vez
  // del promedio histórico de todas las compras. Así la ganancia por venta refleja
  // el costo real vigente y se actualiza solo con cada renovación de stock nueva.
  const renovacionesArr = inv.renovaciones || [];
  const lote0 = pedidoInicialInv(inv);
  let costoUnitarioActual = lote0.unidades > 0 ? lote0.total / lote0.unidades : costoUnitario;
  if (renovacionesArr.length > 0) {
    const ultimaRenov = renovacionesArr[renovacionesArr.length - 1];
    const unidadesRenov = Number(ultimaRenov.nuevasUnidades || 0);
    if (unidadesRenov > 0) costoUnitarioActual = Number(ultimaRenov.inversionNueva || 0) / unidadesRenov;
  }

  // Devoluciones: una venta devuelta deja de contar como vendida y su dinero
  // queda en $0. Sus unidades salieron de bodega y:
  //  - 'en_camino': vienen de regreso (aún no están en bodega)
  //  - 'reventa'  : llegaron en buen estado y vuelven al inventario
  //  - 'perdida'  : llegaron pero no se pueden revender (pérdida = su costo)
  const devUds = est => ventas.filter(v => v.devolucion?.estado === est).reduce((s,v)=>s+(v.cantidad||0), 0);
  const devolucionesEnCamino = devUds('en_camino');
  const devolucionesReventa  = devUds('reventa');
  const devolucionesPerdida  = devUds('perdida');
  const ventasVigentes   = ventas.filter(v => !v.devolucion);
  const unidadesVendidas = ventasVigentes.reduce((s,v)=>s+(v.cantidad||0), 0);
  const totalRecuperado  = ventasVigentes.reduce((s,v)=>s+((v.cantidad||0)*(v.precioUnitario||0)), 0);
  // Pérdidas y daños registrados a mano (unidades perdidas, dañadas, robadas…):
  // salen del inventario y su costo se descuenta de la ganancia.
  const bajas = inv.bajas || [];
  const unidadesBaja = bajas.reduce((s, b) => s + Number(b.cantidad || 0), 0);
  const perdidaBajas = bajas.reduce((s, b) => s + Number(b.cantidad || 0) * Number(b.costoUnitario || 0), 0);
  // Unidades que salieron de bodega y no han vuelto (o no volverán al inventario)
  const unidadesFueraPorDevolucion = devolucionesEnCamino + devolucionesPerdida + unidadesBaja;

  // Unidades que ya llegaron físicamente a bodega. Si el campo nunca se ha
  // usado (inversiones creadas antes de este seguimiento), se asume que ya
  // llegó todo lo pedido, para no romper el stock de lo que ya existía.
  const unidadesLlegadas = (inv.unidadesEnBodega !== undefined && inv.unidadesEnBodega !== null)
    ? Number(inv.unidadesEnBodega) : cantidad;
  const unidadesPendientesLlegar = Math.max(0, cantidad - unidadesLlegadas);

  const stockActual    = Math.max(0, unidadesLlegadas - unidadesVendidas - unidadesFueraPorDevolucion);
  // Unidades vendidas que aún no se pueden entregar porque no han llegado
  // físicamente a bodega (preventas: ya se vendieron, pero el pedido sigue
  // en camino). Se calculan contra lo que YA llegó, no contra lo pedido.
  const unidadesPreventa = Math.max(0, unidadesVendidas - unidadesLlegadas);
  // Lo máximo que se puede VENDER ahora mismo: todo lo pedido (llegado o en
  // camino) menos lo ya vendido. Vender contra un pedido en camino es una
  // preventa válida — el cliente paga, pero la entrega queda pendiente hasta
  // que la mercancía llegue a bodega.
  const disponibleVenta = Math.max(0, cantidad - unidadesVendidas - unidadesFueraPorDevolucion);
  // Ventas (normalmente preventas) que aún no se han despachado al cliente.
  // De ellas, las que ya tienen mercancía física en bodega se pueden despachar
  // YA ("por despachar ahora"); el resto sigue esperando que llegue el pedido.
  const unidadesPendientesDespacho = ventasVigentes.filter(v=>v.despachado===false).reduce((s,v)=>s+(v.cantidad||0), 0);
  const unidadesDespachadas = Math.max(0, unidadesVendidas - unidadesPendientesDespacho) + unidadesFueraPorDevolucion;
  const fisicoEnBodega = Math.max(0, unidadesLlegadas - unidadesDespachadas);
  const porDespacharAhora = Math.min(unidadesPendientesDespacho, fisicoEnBodega);
  const esperandoLlegada = Math.max(0, unidadesPendientesDespacho - porDespacharAhora);
  const costoVendido   = costoUnitarioActual * unidadesVendidas;
  // Lo devuelto que no se puede revender es pérdida: su costo sale de la ganancia
  const perdidaDevoluciones = costoUnitarioActual * devolucionesPerdida;
  const ganancia       = totalRecuperado - costoVendido - perdidaDevoluciones - perdidaBajas;
  const recuperacionPct = inversionTotal > 0 ? (totalRecuperado/inversionTotal)*100 : 0;
  let estadoStock = 'ok';
  if (stockActual === 0) estadoStock = 'agotado';
  else if (cantidad > 0 && stockActual <= Math.ceil(cantidad*0.2)) estadoStock = 'bajo';
  return { ...inv, inversionTotal, costoUnitario, costoUnitarioActual, unidadesVendidas,
    totalRecuperado, stockActual, ganancia, recuperacionPct, estadoStock, ventas,
    unidadesPedidas: cantidad, unidadesLlegadas, unidadesPendientesLlegar,
    unidadesPreventa, disponibleVenta,
    unidadesPendientesDespacho, porDespacharAhora, esperandoLlegada,
    devolucionesEnCamino, devolucionesReventa, devolucionesPerdida, perdidaDevoluciones,
    bajas, unidadesBaja, perdidaBajas,
    totalComprado: calcCompradoInv(inv), pedidoInicial: lote0,
    gastosAdicionales: inv.gastosAdicionales || [],
    renovaciones: inv.renovaciones || [],
    llegadasBodega: inv.llegadasBodega || [] };
}

function getResumenInversiones() {
  const lista = getInversiones().map(enriquecerInversion);
  return {
    totalInvertido:    lista.reduce((s,p)=>s+p.inversionTotal,0),
    totalRecuperado:   lista.reduce((s,p)=>s+p.totalRecuperado,0),
    gananciaTotal:     lista.reduce((s,p)=>s+p.ganancia,0),
    stockTotal:        lista.reduce((s,p)=>s+p.stockActual,0),
    vendidasTotal:     lista.reduce((s,p)=>s+p.unidadesVendidas,0),
    activas:           lista.filter(p=>p.estado==='activa').length,
    cerradas:          lista.filter(p=>p.estado==='cerrada').length,
    lista,
  };
}

// ─── Badge helpers ────────────────────────────────────────────
function invBadgeEstado(e) {
  const m = { activa:['badge-green','Activa'], cerrada:['badge-blue','Cerrada'],
               pausada:['badge-yellow','Pausada'], inactiva:['badge-red','Inactiva'] };
  const [cls,lbl] = m[e]||['badge-yellow',e];
  return `<span class="badge ${cls}">${lbl}</span>`;
}
function invBadgeStock(e) {
  const m = { ok:['badge-green','OK'], bajo:['badge-yellow','Stock bajo'], agotado:['badge-red','Agotado'] };
  const [cls,lbl] = m[e]||['badge-yellow',e];
  return `<span class="badge ${cls}">${lbl}</span>`;
}

// Estado visual combinado de la fila: el stock manda si está agotado o bajo,
// si no, se muestra el estado propio del producto (activa/cerrada/pausada).
function invEstadoVisual(p) {
  if (p.estado === 'inactiva')     return { color: '#94a3b8',      label: 'Inactiva'   };
  if (p.estadoStock === 'agotado') return { color: 'var(--red)',   label: 'Agotado'    };
  if (p.estadoStock === 'bajo')    return { color: '#b45309',      label: 'Stock bajo' };
  const m = { activa: ['var(--green)', 'Activa'], cerrada: ['var(--muted)', 'Cerrada'], pausada: ['#b45309', 'Pausada'] };
  const [color, label] = m[p.estado] || ['var(--muted)', p.estado || '—'];
  return { color, label };
}

// Paleta sobria y constante por tipo (mismo tipo = mismo color siempre)
const INV_TIPO_PALETTE = [
  { bg: '#eff6ff', color: '#2563eb' },
  { bg: '#fff7ed', color: '#c2410c' },
  { bg: '#fef2f2', color: '#b91c1c' },
  { bg: '#f0fdf4', color: '#15803d' },
  { bg: '#faf5ff', color: '#7e22ce' },
];
function invTipoColor(tipo) {
  if (!tipo) return { bg: '#f8fafc', color: '#64748b' };
  let hash = 0;
  for (let i = 0; i < tipo.length; i++) hash = (hash * 31 + tipo.charCodeAt(i)) >>> 0;
  return INV_TIPO_PALETTE[hash % INV_TIPO_PALETTE.length];
}

// ─── Inactivar / reactivar inversión ──────────────────────────
// Las inversiones ya NO se eliminan (se perdería el historial de ventas e
// ingresos asociado): solo se pueden inactivar desde el menú ⋮ de la fila.
// Al reactivar vuelve al estado que tenía antes de inactivarse.
async function toggleInactivarInversion(invId) {
  const inv = STATE.db.inversiones.find(i => i.id === invId);
  if (!inv) return;
  if (inv.estado === 'inactiva') {
    inv.estado = inv.estadoPrevioInactivar || 'activa';
    delete inv.estadoPrevioInactivar;
    renderAll();
    await saveDb(['inversiones']);
    toast(`"${inv.nombre}" reactivada`, 'success');
    return;
  }
  const ok = await appConfirm(
    'Inactivar inversión',
    `¿Inactivar "${inv.nombre}"? Se conserva todo su historial y la puedes reactivar cuando quieras.`,
    { tipo: 'info', textoConfirmar: 'Inactivar', textoCancelar: 'Cancelar' }
  );
  if (!ok) return;
  inv.estadoPrevioInactivar = inv.estado || 'activa';
  inv.estado = 'inactiva';
  renderAll();
  await saveDb(['inversiones']);
  toast(`"${inv.nombre}" inactivada`, 'info');
}

// Ajusta la altura de un elemento para que llegue justo hasta el borde
// inferior de la pantalla (su contenido se desplaza por dentro). Considera el
// "zoom" CSS de los contenedores: convierte px visuales a px de layout.
function ajustarAlturaAPantalla(el, margenInferior = 20, minimo = 260) {
  if (!el) return;
  if (window.innerWidth <= 768) { el.style.height = ''; return; }
  const rect = el.getBoundingClientRect();
  if (!rect.height) return;
  const factor = el.offsetHeight / rect.height || 1;
  const topDoc = rect.top + window.scrollY;
  const disponible = (window.innerHeight - topDoc - margenInferior) * factor;
  el.style.height = Math.max(minimo, Math.floor(disponible)) + 'px';
}
function ajustarAlturasInversiones() {
  if (STATE.currentPage === 'inversiones') ajustarAlturaAPantalla(document.getElementById('inv-tabla-card'), 20, 280);
  if (STATE.currentPage === 'detalle-inv') ajustarAlturaAPantalla(document.querySelector('#inv-tab-panel .inv-tab-scroll'), 22, 260);
}
// Se recalcula también cuando termina la animación de entrada de la página
// (mientras dura, la página está desplazada unos px hacia abajo).
function programarAjusteAlturasInv() {
  requestAnimationFrame(ajustarAlturasInversiones);
  setTimeout(ajustarAlturasInversiones, 420);
}
window.addEventListener('resize', ajustarAlturasInversiones);

// ─── Paginación de la tabla ─────────────────────────────────────
window._invPage = window._invPage || 1;
window._invPageSize = window._invPageSize || 50;
function cambiarPaginaInv(delta) { window._invPage = (window._invPage||1) + delta; renderInversiones(); }
function irAPaginaInv(n) { window._invPage = n; renderInversiones(); }
function cambiarTamPaginaInv(val) { window._invPageSize = Number(val)||50; window._invPage = 1; renderInversiones(); }
function invFiltroCambio() { window._invPage = 1; renderInversiones(); }

// ─── Menú de más acciones (⋮) por fila ─────────────────────────
function toggleInvMenu(id, ev) {
  ev?.stopPropagation();
  document.querySelectorAll('.inv-dropdown').forEach(m => { if (m.id !== 'inv-menu-'+id) m.style.display = 'none'; });
  const menu = document.getElementById('inv-menu-'+id);
  if (menu) menu.style.display = menu.style.display === 'block' ? 'none' : 'block';
}
document.addEventListener('click', () => document.querySelectorAll('.inv-dropdown').forEach(m => m.style.display = 'none'));

// ─── Tarjeta "Estructura de costos" del detalle de inversión: se despliega hacia
// la derecha al hacer clic, para no ocupar espacio vertical en el sidebar ───
function toggleCostosCard(ev) {
  ev?.stopPropagation();
  const pop = document.getElementById('inv-costos-popover');
  if (!pop) return;
  const abrir = pop.style.display !== 'block';
  document.querySelectorAll('.inv-dropdown').forEach(m => { if (m.id !== 'inv-costos-popover') m.style.display = 'none'; });
  pop.style.display = abrir ? 'block' : 'none';
}

// ─── Render principal ──────────────────────────────────────────
function renderInversiones() {
  populateInvTipoFilter();
  const r      = getResumenInversiones();
  const search = (document.getElementById('inv-search')?.value||'').toLowerCase();
  const fEst   = document.getElementById('inv-filter-estado')?.value||'';
  const fTipo  = document.getElementById('inv-filter-tipo')?.value||'';

  // KPIs
  const elCap = document.getElementById('inv-capital');
  const elVal = document.getElementById('inv-valor');
  const elGan = document.getElementById('inv-ganancia');
  const elAct = document.getElementById('inv-activas');
  const elSto = document.getElementById('inv-stock-total');
  const elVen = document.getElementById('inv-vendidas-total');
  if(elCap) elCap.textContent = fmtCOP(r.totalInvertido);
  if(elVal) elVal.textContent = fmtCOP(r.totalRecuperado);
  if(elGan) { elGan.textContent = fmtCOP(r.gananciaTotal); elGan.className='stat-value '+(r.gananciaTotal>=0?'positive':'negative'); }
  if(elAct) elAct.textContent = r.activas;
  if(elSto) elSto.textContent = fmtNum(r.stockTotal);
  if(elVen) elVen.textContent = fmtNum(r.vendidasTotal);
  const sub1=document.getElementById('inv-capital-sub'); if(sub1) sub1.textContent=r.lista.length+' inversiones';
  const sub2=document.getElementById('inv-ganancia-pct');
  if(sub2) { const p=r.totalInvertido>0?((r.gananciaTotal/r.totalInvertido)*100).toFixed(1):0; sub2.textContent=(r.gananciaTotal>=0?'↑ +':'↓ ')+p+'% rentabilidad'; }
  const sub3=document.getElementById('inv-cerradas-sub'); if(sub3) sub3.textContent=r.cerradas+' cerradas';

  // ── Tabs de navegación del módulo ──
  renderInvTabs();

  // Solo renderizar contenido de productos si ese tab está activo
  if ((window._invTab || 'productos') !== 'productos') return;

  const tbody = document.getElementById('inv-tbody');
  const empty = document.getElementById('inversiones-empty');
  const tableWrap = document.getElementById('inv-tabla-wrap');
  const pagBar = document.getElementById('inv-pag-bar');

  // Filtrar
  let lista = r.lista.slice();
  if(search) lista = lista.filter(p=>(p.nombre||'').toLowerCase().includes(search)||(p.sku||'').toLowerCase().includes(search));
  if(fEst)   lista = lista.filter(p=>p.estado===fEst);
  if(fTipo)  lista = lista.filter(p=>p.tipo===fTipo);

  // Orden: primero las que tienen más stock en bodega; a igual stock, las que
  // tienen más unidades en camino. Las inactivas siempre van al final.
  lista.sort((a, b) => {
    const aIn = a.estado === 'inactiva' ? 1 : 0;
    const bIn = b.estado === 'inactiva' ? 1 : 0;
    if (aIn !== bIn) return aIn - bIn;
    if (b.stockActual !== a.stockActual) return b.stockActual - a.stockActual;
    return b.unidadesPendientesLlegar - a.unidadesPendientesLlegar;
  });

  if(!lista.length) {
    if(tbody) tbody.innerHTML = '';
    const cardsVacias = document.getElementById('inv-cards'); if (cardsVacias) cardsVacias.innerHTML = '';
    if(tableWrap) tableWrap.style.display = 'none';
    if(pagBar) pagBar.style.display = 'none';
    if(empty) {
      empty.style.display='';
      empty.querySelector('p') && (empty.querySelector('p').textContent = 'Sin inversiones registradas aún.');
    }
    return;
  }
  if(empty) empty.style.display='none';
  if(tableWrap) tableWrap.style.display='';
  if(pagBar) pagBar.style.display='flex';

  // ── Paginación ──
  const pageSize   = window._invPageSize || 10;
  const totalItems = lista.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (!window._invPage || window._invPage > totalPages) window._invPage = totalPages;
  if (window._invPage < 1) window._invPage = 1;
  const startIdx  = (window._invPage - 1) * pageSize;
  const pageItems = lista.slice(startIdx, startIdx + pageSize);

  // Celular: tarjetas en lugar de la tabla de 11 columnas
  const cards = document.getElementById('inv-cards');
  if (cards) {
    cards.innerHTML = pageItems.map(p => {
      const estado = invEstadoVisual(p);
      const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      const thumb = p.imagen
        ? `<img src="${esc(p.imagen)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{textContent:'${esc((p.nombre||'?')[0].toUpperCase())}'}))">`
        : `<span>${esc((p.nombre||'?')[0].toUpperCase())}</span>`;
      const g = p.ganancia;
      return `
      <div class="invc${p.estado === 'inactiva' ? ' invc-off' : ''}" onclick="openDetalleInv('${p.id}')">
        <div class="invc-top">
          <div class="invc-thumb">${thumb}</div>
          <div class="invc-tit">
            <b>${esc(p.nombre)}</b>
            <small><i style="background:${estado.color}"></i>${esc(estado.label)}${p.sku ? ' · ' + esc(p.sku) : ''}</small>
          </div>
          <svg class="invc-chev" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
        </div>
        <div class="invc-nums">
          <div><span>Invertido</span><b>${fmtCOP(p.inversionTotal)}</b></div>
          <div><span>Recuperado</span><b>${fmtCOP(p.totalRecuperado)}</b></div>
          <div><span>Ganancia</span><b class="${g >= 0 ? 'pos' : 'neg'}">${g >= 0 ? '+' : ''}${fmtCOP(g)}</b></div>
        </div>
        <div class="invc-foot">
          <span class="invc-chips">
            <em>${fmtNum(p.stockActual)} en bodega</em>
            ${p.unidadesPendientesLlegar > 0 ? `<em>${fmtNum(p.unidadesPendientesLlegar)} en camino</em>` : ''}
            <em>${fmtNum(p.unidadesVendidas)} vendidas</em>
          </span>
          <button class="invc-venta" onclick="event.stopPropagation();openModalVentaInv('${p.id}')">+ Venta</button>
        </div>
      </div>`;
    }).join('');
  }

  if (tbody) {
    tbody.innerHTML = pageItems.map(p => {
      const estado = invEstadoVisual(p);
      const inactiva = p.estado === 'inactiva';
      const tipoColor = invTipoColor(p.tipo);
      const letra = (p.nombre||'?')[0].toUpperCase();
      const avatar = p.imagen
        ? `<div class="inv-thumb"><img src="${p.imagen}" alt="" loading="lazy" onerror="this.parentElement.style.display='none'"></div>`
        : `<div style="width:36px;height:36px;border-radius:8px;background:var(--bg2);border:1px solid var(--border);color:var(--muted);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:.85rem;flex-shrink:0;">${letra}</div>`;
      const ganColor = p.ganancia>=0?'var(--green)':'var(--red)';

      const sub = [p.sku, p.tipo, p.plataforma].filter(Boolean).join(' · ');
      return `
      <tr${inactiva?' class="inv-fila-inactiva"':''} onclick="if(!event.target.closest('button,.inv-dropdown'))openDetalleInv('${p.id}')" style="cursor:pointer;">
        <td>
          <div style="display:flex;align-items:center;gap:12px;min-width:0;">
            ${avatar}
            <div style="min-width:0;">
              <div class="invt-nombre">${p.nombre}</div>
              ${sub ? `<div class="invt-sub">${sub}</div>` : ''}
            </div>
          </div>
        </td>
        <td>
          <span class="invt-estado"><i style="background:${estado.color};"></i>${estado.label}</span>
        </td>
        <td class="num invt-monto">${fmtCOP(p.inversionTotal)}</td>
        <td class="num invt-monto">${fmtCOP(p.totalRecuperado)}</td>
        <td class="num invt-monto" style="color:${ganColor};">${p.ganancia>=0?'+':''}${fmtCOP(p.ganancia)}</td>
        <td>
          <div class="invt-inv">
            <span><b>${fmtNum(p.stockActual)}</b> en bodega</span>
            ${p.unidadesPendientesLlegar>0 ? `<span><b>${fmtNum(p.unidadesPendientesLlegar)}</b> en camino</span>` : ''}
            <span><b>${fmtNum(p.unidadesVendidas)}</b> vendidas</span>
          </div>
        </td>
        <td>
          <div class="actions" style="justify-content:flex-end;position:relative;">
            <button onclick="openDetalleInv('${p.id}')" title="Ver detalle" style="width:28px;height:28px;border:none;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;border-radius:6px;" onmouseover="this.style.color='var(--accent)';this.style.background='var(--bg2)'" onmouseout="this.style.color='var(--muted)';this.style.background='none'">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
            <button onclick="openModalNuevaInversion('${p.id}')" title="Editar" style="width:28px;height:28px;border:none;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;border-radius:6px;" onmouseover="this.style.color='var(--accent)';this.style.background='var(--bg2)'" onmouseout="this.style.color='var(--muted)';this.style.background='none'">
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            <button onclick="toggleInvMenu('${p.id}', event)" title="Más acciones" style="width:28px;height:28px;border:none;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;border-radius:6px;" onmouseover="this.style.color='var(--accent)';this.style.background='var(--bg2)'" onmouseout="this.style.color='var(--muted)';this.style.background='none'">
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>
            </button>
            <div id="inv-menu-${p.id}" class="inv-dropdown" style="display:none;position:absolute;top:32px;right:0;background:var(--card);border:1px solid var(--border);border-radius:8px;box-shadow:var(--shadow-md);z-index:20;min-width:170px;overflow:hidden;text-align:left;">
              <button onclick="openModalVentaInv('${p.id}');toggleInvMenu('${p.id}')" style="display:block;width:100%;text-align:left;padding:9px 14px;border:none;background:none;cursor:default;font-size:.8rem;color:var(--text);" onmouseover="this.style.background='var(--bg2)'" onmouseout="this.style.background='none'">Registrar venta</button>
              <button onclick="openModalRenovarStock('${p.id}');toggleInvMenu('${p.id}')" style="display:block;width:100%;text-align:left;padding:9px 14px;border:none;background:none;cursor:default;font-size:.8rem;color:var(--text);" onmouseover="this.style.background='var(--bg2)'" onmouseout="this.style.background='none'">Renovar stock</button>
              ${p.unidadesPendientesLlegar>0?`<button onclick="openModalLlegadaBodega('${p.id}');toggleInvMenu('${p.id}')" style="display:block;width:100%;text-align:left;padding:9px 14px;border:none;background:none;cursor:default;font-size:.8rem;color:#b45309;" onmouseover="this.style.background='var(--bg2)'" onmouseout="this.style.background='none'">Llegó a bodega (${p.unidadesPendientesLlegar} pend.)</button>
              <button onclick="marcarTodoRecibido('${p.id}');toggleInvMenu('${p.id}')" style="display:block;width:100%;text-align:left;padding:9px 14px;border:none;background:none;cursor:default;font-size:.8rem;color:var(--muted);" onmouseover="this.style.background='var(--bg2)'" onmouseout="this.style.background='none'">¿Ya llegó todo? Corregir</button>`:''}
              <button onclick="toggleInvMenu('${p.id}');toggleInactivarInversion('${p.id}')" style="display:block;width:100%;text-align:left;padding:9px 14px;border:none;background:none;cursor:default;font-size:.8rem;color:${inactiva?'var(--green)':'var(--red)'};border-top:1px solid var(--border-light);" onmouseover="this.style.background='var(--bg2)'" onmouseout="this.style.background='none'">${inactiva?'Reactivar':'Inactivar'}</button>
            </div>
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  // ── Barra de paginación ──
  const infoEl = document.getElementById('inv-pag-info');
  if (infoEl) infoEl.textContent = `Mostrando ${pageItems.length} de ${totalItems} inversión${totalItems===1?'':'es'}`;
  const numsEl = document.getElementById('inv-pag-numeros');
  if (numsEl) {
    let paginas = [];
    for (let i=1;i<=totalPages;i++) paginas.push(i);
    if (paginas.length > 7) {
      const cur = window._invPage;
      paginas = [...new Set([1, 2, cur-1, cur, cur+1, totalPages-1, totalPages].filter(n=>n>=1&&n<=totalPages))].sort((a,b)=>a-b);
    }
    let prev = 0;
    numsEl.innerHTML = paginas.map(n => {
      const gap = (n - prev > 1) ? `<span style="padding:0 4px;color:var(--muted);">…</span>` : '';
      prev = n;
      return gap + `<button onclick="irAPaginaInv(${n})" style="min-width:28px;height:28px;padding:0 6px;border:1px solid ${n===window._invPage?'var(--accent)':'var(--border)'};background:${n===window._invPage?'var(--accent)':'none'};color:${n===window._invPage?'#fff':'var(--text)'};border-radius:6px;font-size:.78rem;font-weight:600;cursor:default;">${n}</button>`;
    }).join('');
  }
  const prevBtn = document.getElementById('inv-pag-prev');
  const nextBtn = document.getElementById('inv-pag-next');
  if (prevBtn) prevBtn.disabled = window._invPage <= 1;
  if (nextBtn) nextBtn.disabled = window._invPage >= totalPages;

  programarAjusteAlturasInv();
}

// ── Dashboard de movimientos globales de inversiones ──
function renderInvTabs() {
  const page = document.getElementById('page-inversiones');
  if (!page) return;

  // Crear tabs si no existen
  if (!document.getElementById('inv-tabs-bar')) {
    const tabBar = document.createElement('div');
    tabBar.id = 'inv-tabs-bar';
    tabBar.style.cssText = 'display:flex;gap:4px;margin-bottom:20px;border-bottom:2px solid var(--border);padding-bottom:0;';
    tabBar.innerHTML = `
      <button id="inv-tab-btn-productos" onclick="setInvTab('productos')"
        style="padding:8px 20px;font-size:.88rem;font-weight:600;border:none;background:none;cursor:default;border-bottom:3px solid transparent;margin-bottom:-2px;color:var(--muted);transition:all .2s">
        Productos
      </button>
      <button id="inv-tab-btn-movimientos" onclick="setInvTab('movimientos')"
        style="padding:8px 20px;font-size:.88rem;font-weight:600;border:none;background:none;cursor:default;border-bottom:3px solid transparent;margin-bottom:-2px;color:var(--muted);transition:all .2s">
        Movimientos
      </button>`;
    const statsGrid = page.querySelector('.stats-grid');
    if (statsGrid) statsGrid.after(tabBar);
    else page.querySelector('.page-header-row').after(tabBar);
  }

  // Actualizar estilos de tabs
  const tab = window._invTab || 'productos';
  ['productos','movimientos'].forEach(t => {
    const btn = document.getElementById(`inv-tab-btn-${t}`);
    if (!btn) return;
    btn.style.borderBottomColor = t === tab ? 'var(--accent)' : 'transparent';
    btn.style.color = t === tab ? 'var(--accent)' : 'var(--muted)';
  });

  // Mostrar/ocultar secciones por ID (más robusto que querySelector)
  const listadoSec = document.getElementById('inv-listado-sec');
  const movSec     = document.getElementById('inv-movimientos-sec');

  if (tab === 'movimientos') {
    if (listadoSec) listadoSec.style.display = 'none';
    renderInvMovimientos();
    if (movSec) movSec.style.display = '';
  } else {
    if (movSec) movSec.style.display = 'none';
    if (listadoSec) listadoSec.style.display = '';
  }
}

function setInvTab(tab) {
  window._invTab = tab;
  // Animación de carga de 0.5s antes de renderizar
  const page = document.getElementById('page-inversiones');
  if (!page) return;

  // Mostrar spinner en el área de contenido
  let spinner = document.getElementById('inv-tab-spinner');
  if (!spinner) {
    spinner = document.createElement('div');
    spinner.id = 'inv-tab-spinner';
    spinner.style.cssText = 'display:flex;justify-content:center;align-items:center;padding:40px 0;';
    spinner.innerHTML = `<div style="width:32px;height:32px;border:3px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:spin .5s linear infinite;"></div>`;
    const tabBar = document.getElementById('inv-tabs-bar');
    if (tabBar) tabBar.after(spinner);
  }

  // Ocultar todo el contenido durante la carga
  const listadoSec = document.getElementById('inv-listado-sec');
  const movSec     = document.getElementById('inv-movimientos-sec');
  if (listadoSec) listadoSec.style.display = 'none';
  if (movSec)     movSec.style.display = 'none';
  spinner.style.display = 'flex';

  // Actualizar tabs visualmente de inmediato
  ['productos','movimientos'].forEach(t => {
    const btn = document.getElementById(`inv-tab-btn-${t}`);
    if (!btn) return;
    btn.style.borderBottomColor = t === tab ? 'var(--accent)' : 'transparent';
    btn.style.color = t === tab ? 'var(--accent)' : 'var(--muted)';
  });

  // Renderizar tras 0.5s
  setTimeout(() => {
    spinner.style.display = 'none';
    renderInversiones();
  }, 500);
}

function renderInvMovimientos() {
  // Crear o reutilizar el contenedor — va después del tabs bar
  let sec = document.getElementById('inv-movimientos-sec');
  if (!sec) {
    sec = document.createElement('div');
    sec.id = 'inv-movimientos-sec';
    sec.style.marginBottom = '20px';
    const tabBar = document.getElementById('inv-tabs-bar');
    if (tabBar) tabBar.after(sec);
    else {
      const page = document.getElementById('page-inversiones');
      if (page) page.appendChild(sec);
    }
  }

  // Recolectar todos los movimientos de todas las inversiones
  const movs = [];

  (STATE.db.inversiones || []).forEach(inv => {
    const p = enriquecerInversion(inv);

    // Capital inicial invertido
    movs.push({
      fecha: inv.fecha || '—',
      tipo: 'capital',
      concepto: `Capital: ${inv.nombre}`,
      producto: inv.nombre,
      monto: -p.inversionTotal,
      label: 'Inversión inicial',
      color: 'var(--red)',
      signo: '-',
    });

    // Renovaciones de stock
    (inv.renovaciones || []).forEach(r => {
      movs.push({
        fecha: r.fecha || inv.fecha || '—',
        tipo: 'renovacion',
        concepto: `Renovación stock: ${inv.nombre}`,
        producto: inv.nombre,
        monto: -(r.inversionNueva || 0),
        label: 'Renovación stock',
        color: 'var(--orange)',
        signo: '-',
      });
    });

    // Gastos adicionales
    (inv.gastosAdicionales || []).forEach(g => {
      movs.push({
        fecha: g.fecha || '—',
        tipo: 'gasto_adic',
        concepto: `Gasto: ${g.desc} (${inv.nombre})`,
        producto: inv.nombre,
        monto: -Number(g.monto || 0),
        label: g.desc || 'Gasto adicional',
        color: 'var(--red)',
        signo: '-',
      });
    });

    // Ventas registradas
    const ventas = (STATE.db.ventasInv || []).filter(v => v.invId === inv.id);
    ventas.forEach(v => {
      const total = v.devolucion ? 0 : (v.cantidad || 0) * (v.precioUnitario || 0);
      movs.push({
        fecha: v.fecha || '—',
        tipo: 'venta',
        concepto: `Venta${v.devolucion ? ' (devuelta)' : ''}: ${inv.nombre}${v.cliente ? ' → ' + v.cliente : ''}`,
        producto: inv.nombre,
        monto: total,
        label: `${v.cantidad} uds × ${fmtCOP(v.precioUnitario)}`,
        color: 'var(--green)',
        signo: '+',
      });
    });
  });

  // Ordenar por fecha descendente
  movs.sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));

  if (!movs.length) { sec.innerHTML = ''; return; }

  const totalEntradas = movs.filter(m=>m.monto>0).reduce((a,m)=>a+m.monto,0);
  const totalSalidas  = movs.filter(m=>m.monto<0).reduce((a,m)=>a+Math.abs(m.monto),0);

  const TIPO_LABELS = { capital:'Capital invertido', renovacion:'Renovación stock', gasto_adic:'Gasto adicional', venta:'Venta' };
  const TIPO_BADGE  = { capital:'badge-red', renovacion:'badge-yellow', gasto_adic:'badge-red', venta:'badge-green' };

  // Filtro por tipo
  const filtroActual = window._invMovFiltro || '';

  sec.innerHTML = `
    <div class="section" style="margin-bottom:16px;">
      <div class="section-header" style="margin-bottom:12px;">
        <span class="section-title">Movimientos de inversiones</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${['','capital','renovacion','gasto_adic','venta'].map(t => `
            <button class="btn btn-sm ${filtroActual===t?'btn-primary':'btn-ghost'}"
              onclick="window._invMovFiltro='${t}';renderInvMovimientos()">
              ${t===''?'Todos':TIPO_LABELS[t]}
            </button>`).join('')}
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:14px;">
        <div style="background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;border-left:4px solid var(--green);">
          <div style="font-size:.75rem;color:var(--muted);font-weight:500">Total recuperado (ventas)</div>
          <div style="font-size:1.1rem;font-weight:700;color:var(--green)">${fmtCOP(totalEntradas)}</div>
        </div>
        <div style="background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;border-left:4px solid var(--red);">
          <div style="font-size:.75rem;color:var(--muted);font-weight:500">Total invertido (costos)</div>
          <div style="font-size:1.1rem;font-weight:700;color:var(--red)">${fmtCOP(totalSalidas)}</div>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Producto</th>
              <th>Concepto</th>
              <th>Tipo</th>
              <th>Monto</th>
            </tr>
          </thead>
          <tbody>
            ${(filtroActual ? movs.filter(m=>m.tipo===filtroActual) : movs).map(m=>`
              <tr>
                <td style="white-space:nowrap;color:var(--muted);font-size:.82rem">${m.fecha}</td>
                <td style="font-weight:600;font-size:.85rem">${m.producto}</td>
                <td style="font-size:.82rem;color:var(--muted)">${m.label}</td>
                <td><span class="badge ${TIPO_BADGE[m.tipo]||'badge-blue'}" style="font-size:.72rem">${TIPO_LABELS[m.tipo]||m.tipo}</span></td>
                <td style="font-weight:700;white-space:nowrap;color:${m.monto>=0?'var(--green)':'var(--red)'}">
                  ${m.signo}${fmtCOP(Math.abs(m.monto))}
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

function populateInvTipoFilter() {
  const tipos = [...new Set(getInversiones().map(i=>i.tipo).filter(Boolean))];
  const sel   = document.getElementById('inv-filter-tipo');
  if(!sel) return;
  const cur   = sel.value;
  sel.innerHTML = '<option value="">Todos los tipos</option>';
  tipos.forEach(t => {
    const opt=document.createElement('option'); opt.value=t; opt.textContent=t;
    if(t===cur) opt.selected=true; sel.appendChild(opt);
  });
}

// ─── Modal nueva / editar inversión ───────────────────────────
function openModalNuevaInversion(id=null) {
  const inv = id ? STATE.db.inversiones.find(i=>i.id===id) : null;
  const titulo = inv ? 'Editar inversión' : 'Nueva inversión';
  const ymd = fechaHoy();
  window._fiModoPrecio = 'unitario';

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:620px;width:100%;">
      <div class="modal-title">${titulo}
        <button onclick="closeInvModal()" style="float:right;background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap">
        <div style="margin-bottom:18px;padding-bottom:14px;border-bottom:1px solid var(--border-light);">
          <div style="font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600;margin-bottom:10px;">Identificación</div>
          <div class="form-grid">
            <div class="form-group"><label>SKU / Código</label>
              <input type="text" class="form-control" id="fi-sku" value="${inv?.sku||''}" placeholder="Ej: B0002DI16A">
            </div>
            <div class="form-group"><label>Nombre del producto *</label>
              <input type="text" class="form-control" id="fi-nombre" value="${inv?.nombre||''}" placeholder="Ej: TETRA 3.7oz">
            </div>
            <div class="form-group"><label>Tipo</label>
              <select class="form-control" id="fi-tipo">
                ${['Producto importado','Acciones','Criptomonedas','Finca raíz','CDT / Ahorro','Negocio propio','Préstamo con interés','Otro']
                  .map(t=>`<option value="${t}" ${(inv?.tipo||'Producto importado')===t?'selected':''}>${t}</option>`).join('')}
              </select>
            </div>
            <div class="form-group"><label>Plataforma / Proveedor</label>
              <input type="text" class="form-control" id="fi-plataforma" value="${inv?.plataforma||''}" placeholder="Amazon, MercadoLibre...">
            </div>
            <div class="form-group"><label>Link del producto</label>
              <input type="text" class="form-control" id="fi-link" value="${inv?.link||''}" placeholder="https://amazon.com/...">
            </div>
            <div class="form-group"><label>URL imagen del producto</label>
              <input type="text" class="form-control" id="fi-imagen" value="${inv?.imagen||''}" placeholder="https://... o pega URL de imagen">
            </div>
            <div class="form-group"><label>Categoría</label>
              <input type="text" class="form-control" id="fi-cat" value="${inv?.categoria||''}" placeholder="Electrónica, Mascotas...">
            </div>
          </div>
        </div>
        <div style="margin-bottom:18px;padding-bottom:14px;border-bottom:1px solid var(--border-light);">
          <div style="font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600;margin-bottom:10px;">Costos e inversión</div>
          <div class="form-grid">
            <div class="form-group"><label id="fi-precio-label">Precio por unidad (USD) *</label>
              <div style="display:flex;gap:0;margin-bottom:6px;border:1px solid var(--border);border-radius:7px;overflow:hidden;width:fit-content;">
                <button type="button" id="fi-modo-unitario" onclick="setModoPrecioInv('unitario')" style="height:26px;padding:0 10px;border:none;font-size:.7rem;font-weight:600;cursor:default;background:#111827;color:#fff;">Por unidad</button>
                <button type="button" id="fi-modo-total" onclick="setModoPrecioInv('total')" style="height:26px;padding:0 10px;border:none;font-size:.7rem;font-weight:600;cursor:default;background:none;color:var(--muted);">Total compra</button>
              </div>
              <input type="number" class="form-control" id="fi-precio-usd" value="${inv ? (inv.precioUSDInicial ?? (inv.renovaciones?.length && pedidoInicialInv(inv).unidades>0 ? +(pedidoInicialInv(inv).capital / pedidoInicialInv(inv).unidades / (inv.tasaInicial ?? inv.tasa ?? 1)).toFixed(2) : inv.precioUSD)) || '' : ''}" step="0.01" placeholder="0.00" oninput="calcPreviewInv()">
              <small id="fi-precio-hint" style="color:var(--muted);font-size:.72rem;display:block;margin-top:4px;"></small>
            </div>
            <div class="form-group"><label>Tasa dólar (COP) *</label>
              <input type="text" inputmode="numeric" class="form-control" id="fi-tasa" value="${inv?.tasaInicial ?? inv?.tasa ?? 4200}" oninput="fmtMontoInput(this);calcPreviewInv()">
            </div>
            <div class="form-group"><label>Cantidad comprada *</label>
              <input type="number" class="form-control" id="fi-unidades" value="${inv ? (pedidoInicialInv(inv).unidades || '') : ''}" placeholder="Ej: 6" oninput="calcPreviewInv()">
              ${inv?.renovaciones?.length ? `<small style="color:var(--muted);font-size:.72rem;display:block;margin-top:4px;">Solo el pedido inicial. Las renovaciones se suman aparte (${fmtNum(inv.renovaciones.reduce((s,r)=>s+Number(r.nuevasUnidades||0),0))} uds).</small>` : ''}
            </div>
            <div class="form-group"><label>Envío internacional (COP)</label>
              <input type="text" inputmode="numeric" class="form-control" id="fi-envio" value="${inv ? pedidoInicialInv(inv).envio : 0}" placeholder="0" oninput="fmtMontoInput(this);calcPreviewInv()">
            </div>
            <div class="form-group"><label>Otros costos (COP)</label>
              <input type="text" inputmode="numeric" class="form-control" id="fi-otros" value="${inv ? pedidoInicialInv(inv).otros : 0}" placeholder="0" oninput="fmtMontoInput(this);calcPreviewInv()">
            </div>
            <div class="form-group"><label>Precio sugerido venta (COP)</label>
              <input type="text" inputmode="numeric" class="form-control" id="fi-precio-sugerido" value="${inv?.precioSugerido||''}" placeholder="0" oninput="fmtMontoInput(this)">
            </div>
          </div>
          <div id="inv-preview" style="margin-top:10px;padding:10px 14px;background:var(--accent-light);border-radius:var(--radius-sm);font-size:.875rem;color:var(--accent2);display:flex;gap:24px;">
            <div>Inversión total: <strong id="prev-inv-total">—</strong></div>
            <div>Costo unitario: <strong id="prev-inv-unit">—</strong></div>
          </div>
        </div>
        <div>
          <div style="font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600;margin-bottom:10px;">Estado y fuente de dinero</div>
          <div class="form-grid">
            <div class="form-group"><label>Fecha de compra *</label>
              <input type="date" class="form-control" id="fi-fecha" value="${inv?.fecha||ymd}">
            </div>
            <div class="form-group"><label>Estado</label>
              <select class="form-control" id="fi-estado">
                <option value="activa" ${(inv?.estado||'activa')==='activa'?'selected':''}>Activa</option>
                <option value="pausada" ${inv?.estado==='pausada'?'selected':''}>Pausada</option>
                <option value="cerrada" ${inv?.estado==='cerrada'?'selected':''}>Cerrada</option>
                <option value="inactiva" ${inv?.estado==='inactiva'?'selected':''}>Inactiva</option>
              </select>
            </div>
            <div class="form-group"><label> Dinero sale de *</label>
              <select class="form-control" id="fi-billetera" onchange="calcPreviewInv()">
                <option value="">— Selecciona billetera (obligatorio) —</option>
                ${(STATE.db.billeteras||[]).map(b=>{
                  const saldo = saldoBilletera(b.id);
                  const invTotalPreview = 0; // se validará al guardar
                  return `<option value="${b.id}"
                    ${(inv?.billeteraId===b.id)?'selected':''}
                    style="color:${saldo>0?'inherit':'var(--red)'}"
                  >${(BILL_ICONOS[b.tipo]||'')+' '+b.nombre+' — '+fmt(saldo)}</option>`;
                }).join('')}
              </select>
              <small style="color:var(--muted);font-size:.72rem">El costo total se descontará de esta billetera</small>
              <div id="fi-bill-aviso" style="display:none;margin-top:5px;font-size:.78rem;color:var(--red);font-weight:600;"></div>
            </div>
            <div class="form-group"><label> Unidades en bodega (recibidas)</label>
              <input type="number" class="form-control" id="fi-bodega" value="${inv?.unidadesEnBodega??''}" placeholder="Ej: 0">
              <small style="color:var(--muted);font-size:.72rem">Cuántas ya tienes físicamente. Si dejas menos que la cantidad comprada, el resto queda como pendiente por llegar (puedes irlo registrando después con "Llegó a bodega")</small>
            </div>
            <div class="form-group" style="grid-column:1/-1"><label>Notas / Observaciones</label>
              <input type="text" class="form-control" id="fi-notas" value="${inv?.notas||''}" placeholder="Pedido Amazon #, observaciones...">
            </div>
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-primary" onclick="guardarInversion('${id||''}')">
          ${inv?'Guardar cambios':'Crear inversión'}
        </button>
      </div>
    </div>`;
  overlay.style.display='flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  setTimeout(() => { setModoPrecioInv('unitario'); }, 50);
}

function closeInvModal() {
  const o=document.getElementById('modal-inv-form-overlay');
  if(!o) return;
  o.classList.remove('open');
  // Esperar a que termine el fundido de salida antes de ocultar y vaciar,
  // para que el cierre también se vea suave (no un corte seco).
  setTimeout(() => { if (!o.classList.contains('open')) { o.style.display='none'; o.innerHTML=''; } }, 300);
}

function setModoPrecioInv(modo) {
  window._fiModoPrecio = modo;
  const btnU = document.getElementById('fi-modo-unitario');
  const btnT = document.getElementById('fi-modo-total');
  if (btnU && btnT) {
    btnU.style.background = modo==='unitario' ? '#111827' : 'none';
    btnU.style.color      = modo==='unitario' ? '#fff' : 'var(--muted)';
    btnT.style.background = modo==='total' ? '#111827' : 'none';
    btnT.style.color      = modo==='total' ? '#fff' : 'var(--muted)';
  }
  const label = document.getElementById('fi-precio-label');
  const inp   = document.getElementById('fi-precio-usd');
  if (label) label.textContent = modo==='total' ? 'Precio TOTAL de la compra (USD)' : 'Precio por unidad (USD)';
  if (inp)   inp.placeholder   = modo==='total' ? 'Ej: 250.00' : 'Ej: 12.50';
  calcPreviewInv();
}

function calcPreviewInv() {
  const raw  = parseFloat(document.getElementById('fi-precio-usd')?.value)||0;
  const tasa = getMontoValue('fi-tasa');
  const cant = parseFloat(document.getElementById('fi-unidades')?.value)||0;
  const env  = getMontoValue('fi-envio');
  const otr  = getMontoValue('fi-otros');
  const modo = window._fiModoPrecio || 'unitario';
  const usdUnit = (modo === 'total' && cant > 0) ? raw / cant : raw;
  const inv  = (usdUnit*tasa*cant)+env+otr;
  const unit = cant>0?inv/cant:0;
  const e1=document.getElementById('prev-inv-total'); if(e1) e1.textContent=fmtCOP(inv);
  const e2=document.getElementById('prev-inv-unit');  if(e2) e2.textContent=fmtCOP(unit);

  const hint = document.getElementById('fi-precio-hint');
  if (hint) {
    if (modo === 'total' && cant > 0 && raw > 0) hint.textContent = `Equivale a $${usdUnit.toFixed(2)} USD por unidad`;
    else if (modo === 'unitario' && cant > 0 && raw > 0) hint.textContent = `Total de la compra: $${(raw*cant).toFixed(2)} USD`;
    else hint.textContent = '';
  }

  // Actualizar aviso de saldo en tiempo real
  const billSel = document.getElementById('fi-billetera');
  const aviso   = document.getElementById('fi-bill-aviso');
  if (billSel && aviso && billSel.value && inv > 0) {
    const saldo = saldoBilletera(billSel.value);
    if (saldo < inv) {
      aviso.style.display = '';
      aviso.textContent = `Saldo insuficiente. Disponible: ${fmt(saldo)} — Necesario: ${fmtCOP(inv)}`;
    } else {
      aviso.style.display = '';
      aviso.textContent = `Saldo suficiente. Quedarán ${fmt(saldo - inv)} tras la compra`;
      aviso.style.color = 'var(--green)';
    }
  } else if (aviso) {
    aviso.style.display = 'none';
  }
}

async function guardarInversion(id=null) {
  const nombre    = document.getElementById('fi-nombre')?.value.trim();
  const unidades  = parseInt(document.getElementById('fi-unidades')?.value)||0;
  const precioRaw = parseFloat(document.getElementById('fi-precio-usd')?.value)||0;
  // Si el modo es "Total compra", el número que se escribió es el total en
  // USD de toda la compra — se convierte a precio por unidad para guardar
  // (el resto de la app siempre trabaja con precio unitario).
  const modoPrecio = window._fiModoPrecio || 'unitario';
  const precioUSD = (modoPrecio === 'total' && unidades > 0) ? precioRaw / unidades : precioRaw;
  const tasa      = getMontoValue('fi-tasa');
  const fecha     = document.getElementById('fi-fecha')?.value;

  if(!nombre) return toast('El nombre es obligatorio','error');
  if(!precioUSD && !getMontoValue('fi-envio')) return toast('Ingresa el costo de compra','error');
  if(!fecha)  return toast('La fecha es obligatoria','error');

  const billeteraId = document.getElementById('fi-billetera')?.value || '';
  const envioVal    = getMontoValue('fi-envio');
  const otrosVal    = getMontoValue('fi-otros');
  const invTotal    = (precioUSD * tasa * unidades) + envioVal + otrosVal;

  // Solo validar billetera obligatoria al CREAR (al editar no se descuenta dinero)
  if (!id || id === '') {
    if (!billeteraId) {
      const sel = document.getElementById('fi-billetera');
      if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(()=>sel.style.border='',2000); }
      const aviso = document.getElementById('fi-bill-aviso');
      if (aviso) { aviso.style.display=''; aviso.textContent='Debes seleccionar de qué billetera sale el dinero'; }
      return toast('Debes seleccionar de qué billetera sale el dinero', 'error');
    }
    if (invTotal > 0) {
      const saldo = saldoBilletera(billeteraId);
      if (saldo < invTotal) {
        const sel = document.getElementById('fi-billetera');
        if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(()=>sel.style.border='',2000); }
        const aviso = document.getElementById('fi-bill-aviso');
        const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
        if (aviso) { aviso.style.display=''; aviso.textContent=`Saldo insuficiente en ${bill?.nombre||'billetera'}. Disponible: ${fmt(saldo)} — Necesario: ${fmtCOP(invTotal)}`; }
        return toast(`Saldo insuficiente. Disponible: ${fmt(saldo)} — Necesario: ${fmtCOP(invTotal)}`, 'error');
      }
    }
  }

  const datos = {
    nombre, sku: document.getElementById('fi-sku')?.value.trim(),
    tipo: document.getElementById('fi-tipo')?.value,
    plataforma: document.getElementById('fi-plataforma')?.value.trim(),
    link: document.getElementById('fi-link')?.value.trim(),
    imagen: document.getElementById('fi-imagen')?.value.trim(),
    categoria: document.getElementById('fi-cat')?.value.trim(),
    precioUSD, capitalUSD: precioUSD * unidades, tasa, capitalCOP: 0,
    unidades,
    unidadesIniciales: unidades,
    unidadesEnBodega: parseInt(document.getElementById('fi-bodega')?.value)||unidades,
    envio: envioVal,
    envioInicial: envioVal,
    otrosCostos: otrosVal,
    otrosCostosInicial: otrosVal,
    precioSugerido: getMontoValue('fi-precio-sugerido'),
    fecha, estado: document.getElementById('fi-estado')?.value||'activa',
    notas: document.getElementById('fi-notas')?.value.trim(),
    billeteraId,
  };

  datos.precioUSDInicial = precioUSD;
  datos.tasaInicial = tasa;
  if(id && id!=='') {
    const idx = STATE.db.inversiones.findIndex(i=>i.id===id);
    const prev = STATE.db.inversiones[idx];
    // Al editar, el formulario muestra SOLO el pedido inicial: el total pedido
    // es ese pedido + las renovaciones, y el precio/tasa "actuales" (del último
    // lote renovado) no se tocan.
    if (prev?.renovaciones?.length) {
      datos.unidades = unidades + prev.renovaciones.reduce((s,r)=>s+Number(r.nuevasUnidades||0),0);
      datos.precioUSD = prev.precioUSD;
      datos.tasa = prev.tasa;
      datos.capitalUSD = prev.capitalUSD;
    }
    if(idx!==-1) STATE.db.inversiones[idx] = { ...prev, ...datos };
    toast('Inversión actualizada','success');
  } else {
    STATE.db.inversiones.push({ id:uid(), ...datos });
    // Descontar de billetera si fue seleccionada
    if (billeteraId && invTotal > 0) {
      const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
      STATE.db.gastos.push({
        id: uid(), fecha,
        hora: horaActual(),
        monto: Math.round(invTotal),
        desc: 'Inversión: ' + nombre,
        cat: 'Inversión',
        billeteraId,
        autoGenerado: true
      });
      const bn = bill ? ` (de ${bill.nombre})` : '';
      toast(`Inversión creada${bn} · ${fmtCOP(invTotal)} descontado `, 'success');
    } else {
      toast('Inversión creada', 'success');
    }
  }
  renderAll();
  closeInvModal();
  await saveDb(['inversiones','gastos']);
}

// ─── Modal venta inversión ────────────────────────────────────
function openModalVentaInv(invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if(!inv) return;
  const p = enriquecerInversion(inv);
  const ymd = fechaHoy();
  // Lo que realmente queda disponible para vender como preventa (pedido - vendido
  // - lo que ya está en bodega). No usar unidadesPendientesLlegar aquí: ese dato es
  // solo logística de envío y no baja cuando se registran ventas contra el pedido.
  const capacidadPreventa = Math.max(0, p.disponibleVenta - p.stockActual);

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title">Registrar venta
        <button onclick="closeInvModal()" style="float:right;background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap">
        <div style="display:flex;align-items:center;gap:12px;padding-bottom:16px;margin-bottom:16px;border-bottom:1px solid var(--border-light);">
          ${inv.imagen
            ? `<div style="width:44px;height:44px;border-radius:8px;overflow:hidden;background:var(--bg2);flex-shrink:0;"><img src="${inv.imagen}" alt="${inv.nombre}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.style.display='none'"></div>`
            : `<div style="width:44px;height:44px;border-radius:8px;background:var(--accent-light);color:var(--accent);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.1rem;flex-shrink:0;">${(inv.nombre||'?')[0].toUpperCase()}</div>`}
          <div>
            <div style="font-weight:700">${inv.nombre}</div>
            <div style="font-size:.82rem;color:var(--muted)">
              En bodega: <strong style="color:var(--text)">${p.stockActual}</strong> uds
              ${capacidadPreventa>0?` · Disponible para preventa: <strong style="color:#b45309">${capacidadPreventa}</strong> uds`:''}
              · Precio sugerido: ${fmtCOP(inv.precioSugerido||0)}
            </div>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group"><label>Fecha de venta *</label>
            <input type="date" class="form-control" id="fv-fecha" value="${ymd}">
          </div>
          <div class="form-group"><label>Cantidad *</label>
            <input type="number" class="form-control" id="fv-cant" min="1" max="${p.disponibleVenta}" placeholder="Ej: 2" oninput="onFvBilleteraChange()">
          </div>
          <div class="form-group"><label id="fv-precio-label" style="display:flex;align-items:flex-end;min-height:26px;white-space:nowrap;">Precio unitario (COP) *</label>
            <input type="text" inputmode="numeric" class="form-control" id="fv-precio" placeholder="${inv.precioSugerido||'Ej: 180000'}" oninput="fmtMontoInput(this);onFvBilleteraChange()">
          </div>
          <div class="form-group"><label style="display:flex;align-items:flex-end;min-height:26px;">Modo de precio</label>
            <div style="display:flex;border:1px solid var(--border);border-radius:7px;overflow:hidden;height:38px;">
              <button type="button" id="fv-modo-unitario" onclick="setModoPrecioVenta('unitario')" style="flex:1;border:none;font-size:.72rem;font-weight:600;cursor:default;background:#111827;color:#fff;">Por unidad</button>
              <button type="button" id="fv-modo-total" onclick="setModoPrecioVenta('total')" style="flex:1;border:none;border-left:1px solid var(--border);font-size:.72rem;font-weight:600;cursor:default;background:none;color:var(--muted);">Total venta</button>
            </div>
          </div>
          <div class="form-group"><label>ID de venta</label>
            <input type="text" class="form-control" id="fv-cliente" placeholder="Ej: 2000018708435690">
          </div>
          <div class="form-group"><label>Observación</label>
            <input type="text" class="form-control" id="fv-obs" placeholder="Notas opcionales">
          </div>
          <div class="form-group" style="grid-column:1/-1"><label> Dinero ingresa a *</label>
            <select class="form-control" id="fv-billetera" onchange="onFvBilleteraChange()">
              <option value="">— Selecciona billetera (obligatorio) —</option>
              ${(STATE.db.billeteras||[]).map(b=>{
                const s=saldoBilletera(b.id);
                return `<option value="${b.id}">${(BILL_ICONOS[b.tipo]||'')+' '+b.nombre+' — '+fmt(s)}</option>`;
              }).join('')}
            </select>
            <div id="fv-bill-preview" style="display:none;margin-top:6px;padding:8px 12px;border-radius:var(--radius-sm);font-size:.83rem;font-weight:600;"></div>
            <small style="color:var(--muted);font-size:.72rem">El dinero de la venta se sumará a esta billetera</small>
          </div>
        </div>
        <div id="fv-preventa-aviso" style="display:none;margin-top:12px;padding:10px 14px;border-radius:var(--radius-sm);background:#fff7ed;border:1px solid #fde4c0;font-size:.78rem;color:#b45309;line-height:1.5;"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-primary" id="fv-btn-guardar" onclick="guardarVentaInv('${invId}',${p.disponibleVenta},${p.stockActual},${capacidadPreventa})">Registrar venta</button>
      </div>
    </div>`;
  overlay.style.display='flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  window._fvModoPrecio = 'unitario';
  window._fvPrecioSugerido = inv.precioSugerido || 0;
  window._fvStockFisico = p.stockActual;
  window._fvDisponibleVenta = p.disponibleVenta;
  window._fvPendientesLlegar = capacidadPreventa;
  setTimeout(() => { setModoPrecioVenta('unitario'); }, 50);
}

function setModoPrecioVenta(modo) {
  window._fvModoPrecio = modo;
  const btnU = document.getElementById('fv-modo-unitario');
  const btnT = document.getElementById('fv-modo-total');
  if (btnU && btnT) {
    btnU.style.background = modo==='unitario' ? '#111827' : 'none';
    btnU.style.color      = modo==='unitario' ? '#fff' : 'var(--muted)';
    btnT.style.background = modo==='total' ? '#111827' : 'none';
    btnT.style.color      = modo==='total' ? '#fff' : 'var(--muted)';
  }
  const label = document.getElementById('fv-precio-label');
  const inp   = document.getElementById('fv-precio');
  if (label) label.textContent = modo==='total' ? 'Precio total (COP) *' : 'Precio unitario (COP) *';
  if (inp)   inp.placeholder   = modo==='total' ? 'Ej: 360000' : (window._fvPrecioSugerido || 'Ej: 180000');
  onFvBilleteraChange();
}

// Convierte lo digitado en el campo de precio al precio POR UNIDAD real,
// según el modo seleccionado (por unidad o total de la venta)
function getPrecioUnitarioVenta() {
  const raw  = getMontoValue('fv-precio');
  const cant = parseInt(document.getElementById('fv-cant')?.value)||0;
  const modo = window._fvModoPrecio || 'unitario';
  return (modo === 'total' && cant > 0) ? raw / cant : raw;
}

function onFvBilleteraChange() {
  const sel     = document.getElementById('fv-billetera');
  const preview = document.getElementById('fv-bill-preview');
  const cant    = parseInt(document.getElementById('fv-cant')?.value)||0;

  // Aviso de preventa: si la cantidad supera lo que hay físicamente en
  // bodega, se está vendiendo contra un pedido que aún está en camino.
  // Si además supera lo disponible total (bodega + pendientes), no se
  // puede registrar en absoluto y el aviso cambia a modo "bloqueo".
  const aviso = document.getElementById('fv-preventa-aviso');
  const btnGuardar = document.getElementById('fv-btn-guardar');
  if (aviso) {
    const stockFisico     = window._fvStockFisico ?? 0;
    const disponibleVenta = window._fvDisponibleVenta ?? Infinity;
    const pendientes      = window._fvPendientesLlegar ?? 0;
    if (cant > disponibleVenta) {
      aviso.style.display = '';
      aviso.style.background = '#fef2f2';
      aviso.style.borderColor = '#fecaca';
      aviso.style.color = 'var(--red)';
      if (pendientes <= 0) {
        aviso.innerHTML = `No puedes registrar esta cantidad: no tienes unidades en bodega ni pedidos pendientes por llegar. Disponible: ${fmtNum(disponibleVenta)} uds.`;
      } else {
        aviso.innerHTML = `No puedes registrar esta cantidad: solo hay ${fmtNum(disponibleVenta)} uds disponibles entre bodega (${fmtNum(stockFisico)}) y pendientes por llegar (${fmtNum(pendientes)}).`;
      }
    } else if (cant > stockFisico) {
      aviso.style.display = '';
      aviso.style.background = '#fff7ed';
      aviso.style.borderColor = '#fde4c0';
      aviso.style.color = '#b45309';
      aviso.innerHTML = `Esta venta es una <strong>preventa</strong>: solo tienes ${fmtNum(stockFisico)} uds físicas en bodega. Las ${fmtNum(cant - stockFisico)} uds restantes quedan vendidas contra el pedido que aún está en camino — entrégalas cuando registres su llegada a bodega.`;
    } else {
      aviso.style.display = 'none';
    }
    if (btnGuardar) {
      btnGuardar.textContent = (cant > stockFisico && cant <= disponibleVenta) ? 'Registrar preventa' : 'Registrar venta';
    }
  }

  if (!preview || !sel) return;
  const precio = getPrecioUnitarioVenta();
  if (!sel.value) { preview.style.display='none'; return; }
  const saldo       = saldoBilletera(sel.value);
  const totalVenta  = precio * cant;
  const saldoFuturo = saldo + totalVenta;
  preview.style.display = '';
  if (totalVenta > 0) {
    preview.style.background = 'var(--green-light)';
    preview.style.color = 'var(--green)';
    preview.innerHTML = `Saldo actual: <strong>${fmt(saldo)}</strong> → tras venta: <strong>${fmt(saldoFuturo)}</strong> <span style="color:var(--muted);font-weight:400">(+${fmt(totalVenta)})</span>`;
  } else {
    preview.style.background = 'var(--bg2)';
    preview.style.color = 'var(--muted)';
    preview.innerHTML = `Saldo actual: <strong>${fmt(saldo)}</strong> — ingresa cantidad y precio para ver el total`;
  }
}

async function guardarVentaInv(invId, disponibleVenta, stockFisico, pendientesLlegar) {
  const fecha    = document.getElementById('fv-fecha')?.value;
  const cantidad = parseInt(document.getElementById('fv-cant')?.value)||0;
  const precio   = getPrecioUnitarioVenta();
  const cliente  = document.getElementById('fv-cliente')?.value.trim();
  const obs      = document.getElementById('fv-obs')?.value.trim();
  const billeteraId = document.getElementById('fv-billetera')?.value || '';

  if(!fecha)    return toast('La fecha es obligatoria','error');
  if(!cantidad) return toast('La cantidad debe ser mayor a 0','error');
  // El tope ya NO es solo lo físico en bodega: también se puede vender contra
  // unidades que ya fueron pedidas y están en camino (preventa). Pero si ni
  // sumando lo pendiente por llegar alcanza, se bloquea por completo con una
  // alerta — no se deja pasar como un simple toast.
  if(cantidad>disponibleVenta) {
    const sinPendientes = !pendientesLlegar || pendientesLlegar<=0;
    await appConfirm(
      'No se puede registrar la venta',
      sinPendientes
        ? `No tienes unidades en bodega ni pedidos pendientes por llegar para cubrir esta venta. Disponible actualmente: ${disponibleVenta} uds.`
        : `La cantidad ingresada supera lo disponible entre bodega (${stockFisico} uds) y lo pendiente por llegar (${pendientesLlegar} uds). Disponible total: ${disponibleVenta} uds.`,
      { tipo: 'danger', textoConfirmar: 'Entendido', textoCancelar: 'Cerrar' }
    );
    return;
  }
  if(!precio)   return toast('El precio de venta es obligatorio','error');
  if(!billeteraId) {
    const sel = document.getElementById('fv-billetera');
    if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(() => sel.style.border = '', 2000); }
    return toast('Debes seleccionar en qué billetera ingresa el dinero de la venta','error');
  }
  const esPreventa = cantidad > (stockFisico||0);
  const ventaId = uid();
  addVentaInv({ id: ventaId, invId, fecha, cantidad, precioUnitario:precio, cliente, obs, billeteraId, preventa: esPreventa, despachado: false }); // toda venta nueva queda Pendiente hasta presionar el botón de despacho

  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const billNombre = STATE.db.billeteras?.find(b=>b.id===billeteraId)?.nombre || '';
  // Calcular ganancia real: precio_venta - costo_unitario del lote actual
  const costoUnit = inv ? enriquecerInversion(inv).costoUnitarioActual : 0;
  const gananciaVenta = (precio - costoUnit) * cantidad; // solo la ganancia neta
  const totalVenta = precio * cantidad;

  // Registrar el ingreso total de la venta en la billetera seleccionada
  STATE.db.ingresos.push({
    id:uid(), fecha,
    hora: horaActual(),
    monto: Math.round(totalVenta),
    fuente:'Venta inversión: '+(inv?.nombre||'Producto')+(cliente?' — '+cliente:''),
    cat:'Inversión',
    billeteraId,
    autoGenerado:true,
    esRecuperacionInversion: true,
    origenVentaId: ventaId   // ← AGREGA ESTA LÍNEA
  });

  closeInvModal();
  // Si estamos viendo el detalle de este producto con el historial abierto, la
  // venta se inserta en la tabla con animación (sin redibujar la tabla entera);
  // el resto del detalle (KPIs, stock) se actualiza sin animaciones.
  const enDetalle = STATE.currentPage === 'detalle-inv' && STATE.navParam === invId;
  if (enDetalle && actualizarDetalleInvEnSitio(invId)) {
    if (document.getElementById('vh-tbody') && !insertarFilaVentaAnimada(ventaId, invId)) renderDetalleInv(invId);
  } else {
    window._vhEstadoFiltro = 'todos';
    window._vhQuery = '';
    renderAll();
  }
  await saveDb(['ventasInv','ingresos']);
  const destino = billNombre ? ` → ${billNombre}` : '';
  const etiquetaPreventa = esPreventa ? ' (preventa — pendiente de entrega)' : '';
  toast('Venta registrada' + etiquetaPreventa + destino + (gananciaVenta > 0 ? ' — ganancia: ' + fmtCOP(Math.round(gananciaVenta)) : '') + ' ','success');
}

// ─── Detalle inversión (vista completa) ───────────────────────
function openDetalleInv(invId) {
  navigate('detalle-inv', invId);
}

function renderDetalleInv(invId) {
  const rawInv = STATE.db.inversiones.find(i=>i.id===invId);
  if(!rawInv) { navigate('inversiones'); return; }
  const p = enriquecerInversion(rawInv);
  const invIdx = STATE.db.inversiones.indexOf(rawInv);

  // Al entrar a un producto distinto, reiniciar la pestaña activa y los filtros
  // del historial de ventas (no tiene sentido arrastrar el filtro de otro producto).
  if (window._invDetLastId !== invId) {
    window._invDetLastId = invId;
    window._invActiveTab = 'ventas';
    window._vhEstadoFiltro = 'todos';
    window._vhPage = 1;
    window._vhQuery = '';
  }
  const tab = window._invActiveTab || 'ventas';

  const { totalEnvios } = calcTotalesDetalleInv(p, rawInv);
  // Capacidad real que aún se puede vender como preventa: lo pedido menos lo ya
  // vendido, menos lo que ya está físicamente en bodega (eso ya no es "preventa").
  // OJO: esto NO es igual a "unidadesPendientesLlegar" (que es solo logística de
  // envío y no baja cuando se registra una venta) — por eso antes el número no
  // se movía al vender contra el pedido en camino.
  const avatarImg = p.imagen
    ? `<img src="${p.imagen}" alt="${p.nombre}" style="max-width:100%;max-height:260px;width:auto;height:auto;display:block;margin:0 auto;object-fit:contain;border-radius:8px;"
         onerror="this.style.display='none'">`
    : `<div class="inv-det-ph" style="width:100%;aspect-ratio:1;max-height:260px;display:flex;align-items:center;justify-content:center;font-size:2rem;font-weight:700;color:var(--accent);background:var(--accent-light);border-radius:8px;">${(p.nombre||'?')[0].toUpperCase()}</div>`;

  document.getElementById('page-detalle-inv').innerHTML = `
    <div class="inv-det-root" style="zoom:0.92;">
    <!-- Header -->
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
      <button onclick="navigate('inversiones')" style="height:34px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--card);cursor:default;font-size:.8rem;color:var(--muted);display:flex;align-items:center;gap:5px;">
        <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg> Volver
      </button>
      <div style="flex:1;min-width:0;">
        <div style="font-weight:700;font-size:1.05rem;">${p.nombre}</div>
        <div style="font-size:.73rem;color:var(--muted);">${p.tipo||''}${p.plataforma?' · '+p.plataforma:''}${p.sku?' · '+p.sku:''}</div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;">
        <button onclick="openModalNuevaInversion('${p.id}')" style="height:34px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--card);cursor:default;color:var(--muted);display:flex;align-items:center;gap:5px;font-size:.78rem;font-weight:600;">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> Editar
        </button>
        <button onclick="openModalGastoAdicionalInv('${p.id}')" style="height:34px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:.78rem;font-weight:600;cursor:default;">+ Gasto</button>
        <button onclick="openModalRenovarStock('${p.id}')" style="height:34px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:.78rem;font-weight:600;cursor:default;">+ Stock</button>
        <button onclick="openModalBajaInv('${p.id}')" title="Registrar unidades perdidas o dañadas" style="height:34px;padding:0 12px;border:1px solid var(--border);border-radius:8px;background:var(--card);font-size:.78rem;font-weight:600;color:var(--red);cursor:default;">Pérdida / daño</button>
        <button onclick="openModalVentaInv('${p.id}')" style="height:34px;padding:0 14px;border:none;border-radius:8px;background:var(--green);color:#fff;font-size:.78rem;font-weight:700;cursor:default;">+ Venta</button>
      </div>
    </div>

    <!-- Layout: sidebar (foto/info/costos/stock) + contenido principal (kpis + pestañas) -->
    <div style="display:grid;grid-template-columns:300px 1fr;gap:16px;align-items:start;margin-bottom:12px;" class="inv-det-layout">
      <!-- Sidebar -->
      <div style="display:flex;flex-direction:column;gap:10px;">
        <!-- Foto -->
        <div class="inv-card-anim" style="background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:12px 14px;display:flex;flex-direction:column;gap:8px;">
          <div style="width:100%;display:flex;align-items:center;justify-content:center;max-height:260px;overflow:hidden;border-radius:8px;">${avatarImg}</div>
        </div>
        <!-- Stock físico en bodega -->
        <div id="inv-stock-card" class="inv-card-anim" style="background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:12px 14px;display:flex;flex-direction:column;">${renderStockBodegaHTML(p)}</div>
        <!-- Info -->
        <div id="inv-info-card" class="inv-card-anim" style="background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:12px 14px;">${renderInfoProductoHTML(p)}</div>
        <!-- Costos (desplegable hacia ARRIBA, para no ocupar espacio vertical ni taparse con el contenido principal) -->
        <div class="inv-card-anim" style="background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:12px 14px;position:relative;isolation:isolate;">
          <div onclick="toggleCostosCard(event)" style="display:flex;align-items:center;justify-content:space-between;cursor:default;">
            <div style="font-size:.67rem;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);">Estructura de costos</div>
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2.5" style="transform:rotate(-90deg);"><polyline points="9 18 15 12 9 6"/></svg>
          </div>
          <div style="margin-top:4px;font-size:.84rem;"><strong style="color:var(--accent);">${fmtCOP(p.precioSugerido||0)}</strong> <span style="color:var(--muted);font-size:.72rem;">precio sugerido</span></div>

          <div id="inv-costos-popover" class="inv-dropdown" style="display:none;position:absolute;bottom:calc(100% + 10px);left:0;right:0;background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:0 -8px 24px rgba(0,0,0,.14), 0 0 0 1px var(--border);padding:12px 14px;z-index:60;">
            ${[['USD c/u',`$${p.precioUSD||0} USD`],['Tasa',fmtCOP(p.tasa||0)],['Costo COP (lote actual)',fmtCOP(p.costoUnitarioActual)],['Envío',fmtCOP(totalEnvios)],['Otros',fmtCOP(rawInv.otrosCostos||0)],['Precio sugerido',`<strong style="color:var(--accent);">${fmtCOP(p.precioSugerido||0)}</strong>`]].map(([l,v])=>`
              <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid var(--border-light);font-size:.8rem;">
                <span style="color:var(--muted);">${l}</span><span>${v}</span></div>`).join('')}
          </div>
        </div>
      </div>

      <!-- Contenido principal: KPIs + pestañas -->
      <div style="display:flex;flex-direction:column;gap:10px;min-width:0;">
        <!-- KPIs con ícono -->
        <div id="inv-det-kpis" class="inv-kpi2-grid">${renderKpisDetalleHTML(p, rawInv, true)}</div>

        <!-- Pestañas: ventas / gastos / llegadas / renovaciones -->
        <div class="section" style="padding:0;overflow:hidden;">
          <div id="inv-tab-bar" style="position:relative;display:flex;border-bottom:1px solid var(--border);overflow-x:auto;align-items:center;justify-content:space-between;gap:10px;">
            <div id="inv-tab-btns" style="display:flex;overflow-x:auto;">${renderTabBtnsDetalleHTML(p, tab)}</div>
            <div style="display:flex;align-items:center;gap:12px;padding-right:14px;flex-shrink:0;">
              <div id="vh-buscar-wrap" class="vh-buscar-wrap" style="display:${tab==='ventas'?'':'none'};">
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input type="text" id="vh-buscar" placeholder="Buscar ID de venta..." value="${escAttr(window._vhQuery||'')}" oninput="buscarVentaInput('${p.id}', this.value)" autocomplete="off">
                <button type="button" id="vh-buscar-x" onclick="buscarVentaInput('${p.id}', '', true)" style="display:${window._vhQuery?'':'none'};" title="Limpiar">✕</button>
              </div>
              <span id="inv-tab-info-label" style="font-size:.78rem;color:var(--muted);white-space:nowrap;display:${(tab==='ventas'||tab==='gastos')?'':'none'};">${renderInvTabInfoLabelHTML(p, tab)}</span>
            </div>
            <div id="inv-tab-indicator" style="position:absolute;bottom:0;left:0;width:0;height:2px;background:var(--accent);"></div>
          </div>

          <div class="inv-tab-panel" id="inv-tab-panel">${renderInvTabContenidoHTML(p, p.id, tab)}</div>
        </div>
      </div>
    </div>
    </div>
  `;
  posicionarIndicadorPestana(p.id, tab, true);
  programarAjusteAlturasInv();
}


// ─── Números animados del detalle ─────────────────────────────
// Cada número se pinta dentro de un <span data-numkey> con su valor crudo;
// al actualizar en sitio, el número "cuenta" suavemente del valor anterior al nuevo.
const NUM_FMTS = { cop: v => fmtCOP(Math.round(v)), num: v => fmtNum(Math.round(v)), pct: v => Math.round(v) + '%' };
function numSpan(key, val, fmt = 'num') {
  const v = Number(val) || 0;
  return `<span data-numkey="${key}" data-num="${v}" data-fmt="${fmt}">${NUM_FMTS[fmt](v)}</span>`;
}
function animarNumero(el, desde, hasta, fmt = 'num', dur = 650) {
  const f = NUM_FMTS[fmt] || NUM_FMTS.num;
  const t0 = performance.now();
  const ease = t => 1 - Math.pow(1 - t, 3);
  el.classList.add(hasta > desde ? 'num-sube' : 'num-baja');
  const paso = now => {
    if (!el.isConnected) return;
    const t = Math.min(1, (now - t0) / dur);
    el.textContent = f(desde + (hasta - desde) * ease(t));
    if (t < 1) requestAnimationFrame(paso);
    else { el.textContent = f(hasta); setTimeout(() => el.classList.remove('num-sube', 'num-baja'), 250); }
  };
  el.textContent = f(desde);
  requestAnimationFrame(paso);
}
// Reemplaza el contenido de "el" por "html" sin parpadeo: los números que
// cambian se animan desde su valor anterior y las barras de progreso se
// deslizan desde su ancho anterior.
function morphNumerosHTML(el, html) {
  if (!el) return;
  const prevNum = {}, prevW = {};
  el.querySelectorAll('[data-numkey]').forEach(n => { prevNum[n.dataset.numkey] = Number(n.dataset.num); });
  el.querySelectorAll('[data-wkey]').forEach(n => { prevW[n.dataset.wkey] = n.style.width; });
  el.innerHTML = html;
  el.querySelectorAll('[data-numkey]').forEach(n => {
    const a = prevNum[n.dataset.numkey], b = Number(n.dataset.num);
    if (a !== undefined && a !== b) animarNumero(n, a, b, n.dataset.fmt);
  });
  el.querySelectorAll('[data-wkey]').forEach(n => {
    const w = prevW[n.dataset.wkey], destino = n.style.width;
    if (w === undefined || w === destino) return;
    n.style.transition = 'none';
    n.style.width = w;
    void n.offsetWidth;
    n.style.transition = 'width .7s cubic-bezier(.22,.8,.3,1)';
    n.style.width = destino;
  });
}

function calcTotalesDetalleInv(p, rawInv) {
  const totalGastosAdic = (p.gastosAdicionales||[]).reduce((a,g)=>a+Number(g.monto),0);
  // Gastos adicionales marcados con motivo "Envío" (ej. el flete que se registra
  // después, aparte) también cuentan como envío, no como gasto genérico.
  const gastosEnvioAdic = (p.gastosAdicionales||[]).filter(g=>g.motivo==='Envío').reduce((a,g)=>a+Number(g.monto),0);
  const gastosOtrosAdic = totalGastosAdic - gastosEnvioAdic;
  const enviosCompras = p.pedidoInicial.envio + (rawInv.renovaciones||[]).reduce((a,r)=>a+Number(r.envio||0),0);
  const totalEnvios = enviosCompras + gastosEnvioAdic;
  const totalCapital = p.inversionTotal - gastosOtrosAdic - totalEnvios;
  return { totalEnvios, totalCapital, enviosCompras };
}

function renderKpisDetalleHTML(p, rawInv, anim) {
  const { totalCapital, totalEnvios, enviosCompras } = calcTotalesDetalleInv(p, rawInv);
  // Total invertido = pedido inicial + renovaciones de stock de ESTE producto,
  // con TODOS sus envíos ya sumados (los de cada compra y los registrados
  // aparte como gasto adicional con motivo "Envío").
  const totalInvertido = p.totalComprado + (totalEnvios - enviosCompras);
  const ico = d => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${d}</svg>`;
  const rent = totalInvertido > 0 ? (p.ganancia / totalInvertido * 100) : 0;
  const tarjetas = [
    { k: 'Total invertido', v: numSpan('kpi-total', totalInvertido, 'cop'), c: 'var(--text)',
      sub: `Costo unitario ${numSpan('kpi-costo', p.costoUnitarioActual, 'cop')}`,
      i: '<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>' },
    { k: 'Recuperado', v: numSpan('kpi-recuperado', p.totalRecuperado, 'cop'), c: 'var(--text)',
      sub: `${numSpan('kpi-vendidas', p.unidadesVendidas)} unidades vendidas`,
      i: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>' },
    { k: 'Ganancia', v: numSpan('kpi-ganancia', p.ganancia, 'cop'), c: p.ganancia >= 0 ? 'var(--green)' : 'var(--red)',
      sub: `${rent >= 0 ? '+' : ''}${rent.toFixed(1)}% sobre lo invertido`,
      i: '<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>' },
    { k: 'En bodega', v: numSpan('kpi-stock', p.stockActual) + ' <small>uds</small>', c: 'var(--text)',
      sub: [p.unidadesPendientesLlegar > 0 ? `${fmtNum(p.unidadesPendientesLlegar)} en camino` : '', p.unidadesBaja > 0 ? `${fmtNum(p.unidadesBaja)} perdidas o dañadas` : ''].filter(Boolean).join(' · ') || 'Disponibles para vender',
      i: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>' },
  ];
  return tarjetas.map(t => `
            <div class="inv-kpi2${anim ? ' inv-card-anim' : ''}">
              <div class="inv-kpi2-top"><span class="inv-kpi2-ico">${ico(t.i)}</span><span class="inv-kpi2-lbl">${t.k}</span></div>
              <div class="inv-kpi2-val" style="color:${t.c}">${t.v}</div>
              <div class="inv-kpi2-sub">${t.sub}</div>
            </div>`).join('');
}

function renderInfoProductoHTML(p) {
  const ventasPct = p.unidades>0 ? Math.min(100,Math.round((p.unidadesVendidas/p.unidades)*100)) : 0;
  return `
          <div style="font-size:.67rem;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin-bottom:6px;">Información del producto</div>
          ${[['SKU',p.sku?`<code style="font-size:.73rem;background:var(--bg2);border:1px solid var(--border);padding:1px 5px;border-radius:4px;">${p.sku}</code>`:'—'],['Categoría',p.categoria||'—'],['Proveedor',p.plataforma||'—'],['Compra',p.fecha||'—'],['Link',p.link?`<a href="${p.link}" target="_blank" style="color:var(--accent);font-size:.8rem;">Ver ↗</a>`:'—']].map(([l,v])=>`
            <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid var(--border-light);font-size:.8rem;">
              <span style="color:var(--muted);">${l}</span><span>${v}</span></div>`).join('')}
          ${p.notas?`<div style="margin-top:6px;font-size:.75rem;color:var(--muted);font-style:italic;">${p.notas}</div>`:''}
          ${p.unidades>0?`
          <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border-light);">
            <div style="display:flex;justify-content:space-between;font-size:.73rem;color:var(--muted);margin-bottom:4px;">
              <span>${numSpan('info-vendidas', p.unidadesVendidas)} / ${numSpan('info-unidades', p.unidades)} unidades vendidas</span>
              <span style="font-weight:700;color:var(--accent);">${numSpan('info-pct', ventasPct, 'pct')}</span>
            </div>
            <div class="progress-bar" style="height:6px;border-radius:10px;">
              <div class="progress-fill" data-wkey="info-pct" style="width:${ventasPct}%;background:${ventasPct>=100?'var(--green)':ventasPct>60?'var(--yellow)':'var(--accent)'};border-radius:10px;"></div>
            </div>
          </div>`:''}`;
}

function renderTabBtnsDetalleHTML(p, tab) {
  return [['ventas','Ventas',p.ventas.length],['gastos','Gastos',(p.gastosAdicionales||[]).length],['llegadas','Llegadas',(p.llegadasBodega||[]).length],['renovaciones','Renovaciones',(p.renovaciones||[]).length],['bajas','Pérdidas y daños',(p.bajas||[]).length]].map(([key,label,count])=>`
                <button data-tab="${key}" onclick="switchInvTab('${p.id}','${key}')" style="padding:11px 16px;border:none;background:none;cursor:default;font-size:.8rem;font-weight:${tab===key?'700':'600'};color:${tab===key?'var(--text)':'var(--muted)'};white-space:nowrap;transition:color .15s;">${label}${count?` <span style="font-weight:700;">(${numSpan('tab-'+key, count)})</span>`:''}</button>`).join('');
}

// Actualiza el detalle EN SITIO tras registrar/eliminar/despachar una venta:
// no se redibuja la página (ni la foto, ni la tabla); solo cambian los números
// (animados), las tarjetas laterales y las etiquetas. Sin parpadeos.
function actualizarDetalleInvEnSitio(invId) {
  const raw = STATE.db.inversiones.find(i=>i.id===invId);
  if (!raw || !document.getElementById('inv-det-kpis')) return false;
  const p = enriquecerInversion(raw);
  const tab = window._invActiveTab || 'ventas';
  morphNumerosHTML(document.getElementById('inv-det-kpis'), renderKpisDetalleHTML(p, raw, false));
  morphNumerosHTML(document.getElementById('inv-stock-card'), renderStockBodegaHTML(p));
  morphNumerosHTML(document.getElementById('inv-info-card'), renderInfoProductoHTML(p));
  morphNumerosHTML(document.getElementById('inv-tab-btns'), renderTabBtnsDetalleHTML(p, tab));
  morphNumerosHTML(document.getElementById('inv-tab-info-label'), renderInvTabInfoLabelHTML(p, tab));
  posicionarIndicadorPestana(invId, tab, true);
  return true;
}

// Contenido de la tarjeta "Stock físico en bodega". Separado para poder
// actualizarla sola (p. ej. al despachar una venta) sin redibujar la página.
function renderStockBodegaHTML(p) {
  // Capacidad real que aún se puede vender como preventa: lo pedido menos lo ya
  // vendido, menos lo que ya está físicamente en bodega (eso ya no es "preventa").
  const capacidadPreventa = Math.max(0, p.disponibleVenta - p.stockActual);
  const pctLlegado = p.unidadesPedidas>0 ? Math.round(p.unidadesLlegadas/p.unidadesPedidas*100) : 0;
  const tile = (label, html, color) => `
    <div class="stk-tile">
      <div class="stk-tile-label">${label}</div>
      <div class="stk-tile-value" style="color:${color||'var(--text)'}">${html}</div>
    </div>`;
  const fila = (label, key, val, tono) => `
    <div class="stk-row${val>0?' stk-row-'+tono:''}">
      <span class="stk-row-label"><span class="stk-dot"></span>${label}</span>
      <span class="stk-row-value">${numSpan(key, val)} <small>uds</small></span>
    </div>`;
  return `
    <div class="stk-head">
      <span class="stk-title">Stock físico en bodega</span>
      <span class="stk-pill">${numSpan('stk-pct', pctLlegado, 'pct')} recibido</span>
    </div>
    <div class="stk-grid">
      ${tile('Disponibles', numSpan('stk-actual', p.stockActual), p.stockActual>0?'var(--green)':'var(--text)')}
      ${tile('En camino', numSpan('stk-camino', p.unidadesPendientesLlegar), p.unidadesPendientesLlegar>0?'#6d28d9':'var(--text)')}
      ${tile('Llegadas', `${numSpan('stk-llegadas', p.unidadesLlegadas)}<small> / ${numSpan('stk-pedidas', p.unidadesPedidas)}</small>`)}
      ${tile('Vendidas', numSpan('stk-vendidas', p.unidadesVendidas), 'var(--accent)')}
    </div>
    <div class="progress-bar stk-progress"><div class="progress-fill" data-wkey="stk-llegadas" style="width:${pctLlegado}%;"></div></div>
    <div class="stk-rows">
      ${fila('Por despachar ahora', 'stk-despachar', p.porDespacharAhora, 'green')}
      ${fila('Preventas esperando llegada', 'stk-esperando', p.esperandoLlegada, 'gray')}
      ${fila('Disponible para preventa', 'stk-preventa', capacidadPreventa, 'orange')}
      ${p.devolucionesEnCamino>0 ? fila('Devoluciones en camino', 'stk-dev-camino', p.devolucionesEnCamino, 'purple') : ''}
      ${p.unidadesBaja>0 ? `
      <div class="stk-row stk-row-red">
        <span class="stk-row-label"><span class="stk-dot"></span>Perdidas o dañadas (${fmtNum(p.unidadesBaja)} uds)</span>
        <span class="stk-row-value">−${numSpan('stk-bajas', p.perdidaBajas, 'cop')}</span>
      </div>` : ''}
      ${p.perdidaDevoluciones>0 ? `
      <div class="stk-row stk-row-red">
        <span class="stk-row-label"><span class="stk-dot"></span>Pérdida por devoluciones (${fmtNum(p.devolucionesPerdida)} uds)</span>
        <span class="stk-row-value">−${numSpan('stk-dev-perdida', p.perdidaDevoluciones, 'cop')}</span>
      </div>` : ''}
    </div>
    ${p.unidadesPendientesLlegar>0?`
    <div class="stk-actions">
      <button onclick="marcarTodoRecibido('${p.id}')" class="stk-btn stk-btn-ghost">Ya llegó todo</button>
      <button onclick="openModalLlegadaBodega('${p.id}')" class="stk-btn stk-btn-primary">Llegó a bodega</button>
    </div>`:`<div class="stk-nota">Sin pedidos pendientes por llegar</div>`}`;
}

// Texto informativo que se muestra en la barra de pestañas (a la derecha), según la
// pestaña activa — reemplaza lo que antes era una fila aparte encima de cada tabla.
function renderInvTabInfoLabelHTML(p, tab) {
  if (tab === 'ventas') return `<strong style="color:var(--green)">${numSpan('lbl-recuperado', p.totalRecuperado, 'cop')}</strong> recuperado`;
  if (tab === 'gastos') {
    const totalGastosAdic = (p.gastosAdicionales||[]).reduce((a,g)=>a+Number(g.monto),0);
    return `${(p.gastosAdicionales||[]).length} registros · Total: <strong style="color:var(--red)">${fmtCOP(totalGastosAdic)}</strong>`;
  }
  return '';
}

// ─── Contenido de cada pestaña del detalle de inversión (ventas/gastos/llegadas/renovaciones) ──
function renderInvTabContenidoHTML(p, invId, tab) {
  if (tab === 'ventas') {
    return `<div id="vh-tabla-container" class="inv-tabla-fade" style="margin-top:10px;">${renderVentasTablaHTML(p, invId)}</div>`;
  }
  if (tab === 'gastos') {
    return `
      <div class="table-wrap inv-tab-scroll" style="margin-top:10px;">
        <table class="data-table inv-table-compact">
          <thead><tr><th>Fecha</th><th>Motivo</th><th>Concepto</th><th>Monto</th><th>Billetera</th><th>Notas</th><th></th></tr></thead>
          <tbody>
            ${!(p.gastosAdicionales||[]).length
              ? '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:24px;font-style:italic">Sin gastos adicionales registrados</td></tr>'
              : [...(p.gastosAdicionales||[])].sort((a,b)=>new Date(b.fecha)-new Date(a.fecha)).map(g => {
                  const bill = STATE.db.billeteras?.find(b=>b.id===g.billeteraId);
                  const esEnvio = g.motivo === 'Envío';
                  return `<tr>
                    <td style="white-space:nowrap">${g.fecha||'—'}</td>
                    <td><span style="display:inline-block;padding:1px 7px;border-radius:10px;font-size:.68rem;font-weight:700;white-space:nowrap;${esEnvio?'background:#fff7ed;color:#b45309;':'background:var(--bg2);color:var(--muted);'}">${g.motivo||'Otro'}</span></td>
                    <td style="font-weight:600">${g.desc}</td>
                    <td style="color:var(--red);font-weight:600">${fmtCOP(g.monto)}</td>
                    <td style="color:var(--muted);font-size:.82rem">${bill?bill.nombre:'—'}</td>
                    <td style="color:var(--muted);font-size:.82rem">${g.notas||'—'}</td>
                    <td><div style="display:flex;gap:4px;">
                      <button class="btn btn-ghost btn-sm inv-row-action-btn" onclick="editarGastoAdicionalInv('${g.id}','${invId}')" style="padding:4px 8px;">
                        <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                      </button>
                      <button class="btn btn-danger btn-sm inv-row-action-btn" onclick="eliminarGastoAdicionalInv('${g.id}','${invId}')">
                        <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                      </button>
                    </div></td>
                  </tr>`;
                }).join('')}
          </tbody>
        </table>
      </div>`;
  }
  if (tab === 'bajas') {
    const filas = [...(p.bajas || [])].sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || (b.hora || '').localeCompare(a.hora || ''));
    return `
      <div class="table-wrap inv-tab-scroll" style="margin-top:10px;">
        <table class="data-table inv-table-compact">
          <thead><tr><th>Fecha</th><th>Motivo</th><th>Unidades</th><th>Valor perdido</th><th>Nota</th><th></th></tr></thead>
          <tbody>
            ${!filas.length
              ? `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:28px;">Sin pérdidas ni daños registrados.<br><span style="font-size:.78rem;">Si una unidad se pierde o se daña, usa <b>Pérdida / daño</b> para descontarla del inventario.</span></td></tr>`
              : filas.map(b => `
              <tr>
                <td style="white-space:nowrap">${b.fecha ? _fechaCortaPDF(b.fecha) : '—'}${b.hora ? ` <span style="color:var(--muted);font-size:.74rem;">${b.hora}</span>` : ''}</td>
                <td><span class="baja-motivo">${escAttr(BAJA_MOTIVOS[b.motivo] || b.motivo || 'Otro')}</span></td>
                <td style="font-weight:700;">−${fmtNum(b.cantidad)}</td>
                <td style="color:var(--red);font-weight:600;">−${fmtCOP(Number(b.cantidad || 0) * Number(b.costoUnitario || 0))}</td>
                <td style="color:var(--muted);font-size:.82rem">${escAttr(b.nota) || '—'}</td>
                <td><button class="btn btn-danger btn-sm inv-row-action-btn" onclick="eliminarBajaInv('${invId}','${b.id}')" title="Eliminar registro (las unidades vuelven al inventario)">
                  <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                </button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }
  if (tab === 'llegadas') {
    return `
      <div class="table-wrap inv-tab-scroll" style="margin-top:10px;">
        <table class="data-table inv-table-compact">
          <thead><tr><th>Fecha</th><th>Hora</th><th>Unidades</th><th>Notas</th><th></th></tr></thead>
          <tbody>
            ${!(p.llegadasBodega||[]).length
              ? '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:28px;font-style:italic">Sin llegadas registradas</td></tr>'
              : p.llegadasBodega.map((l, i) => ({ l, i })).reverse().map(({ l, i })=>`
              <tr>
                <td>${l.fecha ? fmtFechaLarga(l.fecha) : '—'}</td>
                <td style="color:var(--muted);">${l.hora||'—'}</td>
                <td style="color:#b45309;font-weight:600">+${l.cantidad}</td>
                <td style="color:var(--muted);font-size:.82rem">${escAttr(l.notas)||'—'}</td>
                <td><button class="btn btn-ghost btn-sm inv-row-action-btn" onclick="editarLlegadaBodega('${invId}', ${i})" title="Editar llegada" style="padding:4px 8px;">
                  <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }
  if (tab === 'renovaciones') {
    return `
      <div class="table-wrap inv-tab-scroll" style="margin-top:10px;">
        <table class="data-table inv-table-compact">
          <thead><tr><th>Fecha</th><th>Unidades</th><th>USD c/u</th><th>Tasa</th><th>Envío</th><th>Inversión</th><th>Notas</th><th></th></tr></thead>
          <tbody>
            ${!(p.renovaciones||[]).length
              ? '<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:28px;font-style:italic">Sin renovaciones registradas</td></tr>'
              : [...p.renovaciones].reverse().map(r=>`
              <tr>
                <td>${r.fecha||'—'}</td>
                <td>+${r.nuevasUnidades}</td>
                <td>$${r.precioUSD}</td>
                <td>${fmtCOP(r.tasa)}</td>
                <td style="color:var(--orange)">${fmtCOP(r.envio||0)}</td>
                <td style="font-weight:600">${fmtCOP(r.inversionNueva)}</td>
                <td style="color:var(--muted);font-size:.82rem">${r.notas||'—'}</td>
                <td><button class="btn btn-ghost btn-sm inv-row-action-btn" onclick="editarRenovacionStock('${r.id}','${invId}')" style="padding:4px 8px;">
                  <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }
  return '';
}

// ─── Buscador/filtro/paginación del historial de ventas ───────
function generarListaPaginas(actual, total) {
  if (total <= 7) return Array.from({length: total}, (_,i)=>i+1);
  if (actual <= 4) return [1,2,3,4,5,'...',total];
  if (actual >= total-3) return [1,'...',total-4,total-3,total-2,total-1,total];
  return [1,'...',actual-1,actual,actual+1,'...',total];
}

// Escapa texto para meterlo en HTML / atributos sin romper el marcado.
function escAttr(t) {
  return String(t ?? '').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
const ML_VENTA_URL = id => `https://vendedores.mercadolibre.com.co/ventas/${encodeURIComponent(id)}/detalle`;
const esIdVentaML = id => /^\d{6,}$/.test(String(id||'').trim());
const ICONO_EXTERNO = '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';

// Encabezado "Estado": etiqueta fija + menú flotante. Abrir/cerrar el menú o
// elegir un filtro NO cambia el tamaño del encabezado (el menú flota encima).
function renderThEstadoHTML(invId) {
  const f = window._vhEstadoFiltro || 'todos';
  const opt = (val, label) => `<button type="button" class="vh-estado-opt${f===val?' activo':''}" onclick="event.stopPropagation();cambiarFiltroEstadoVentas('${invId}','${val}')">${label}<span class="vh-check">✓</span></button>`;
  return `
    <div class="vh-th-estado${f!=='todos'?' filtrado':''}" onclick="toggleMenuEstadoVentas(event)">
      <span>Estado</span>
      <svg xmlns="http://www.w3.org/2000/svg" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8"><polyline points="6 9 12 15 18 9"/></svg>
      <div id="vh-estado-menu" class="vh-estado-menu">
        ${opt('todos','Todos')}${opt('pendiente','Pendientes')}${opt('despachado','Despachados')}${opt('devolucion','Devoluciones')}
      </div>
    </div>`;
}
function toggleMenuEstadoVentas(ev) {
  ev?.stopPropagation();
  document.getElementById('vh-estado-menu')?.classList.toggle('abierto');
}
document.addEventListener('click', () => document.getElementById('vh-estado-menu')?.classList.remove('abierto'));

// ─── Formato de fecha de venta: "14 de octubre 2026" + hora en que se registró ──
const MESES_ES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
function fmtFechaLarga(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || '');
  if (!m) return ymd || '—';
  return `${Number(m[3])} de ${MESES_ES[Number(m[2])-1]} ${m[1]}`;
}
function fmtHoraRegistro(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', hour12: true });
}
// Orden del historial: la venta más reciente arriba (por fecha de venta y,
// dentro del mismo día, por el momento en que se registró).
function ordenarVentasRecientes(a, b) {
  const f = (b.fecha||'').localeCompare(a.fecha||'');
  if (f) return f;
  return (b.creadoEn||'').localeCompare(a.creadoEn||'');
}
function ventaPasaFiltros(v) {
  const q = (window._vhQuery || '').trim().toLowerCase();
  const filtroEstado = window._vhEstadoFiltro || 'todos';
  const pendiente = v.despachado === false && !v.devolucion;
  const pasaEstado = filtroEstado==='todos'
    || (filtroEstado==='pendiente' && pendiente)
    || (filtroEstado==='despachado' && !pendiente && !v.devolucion)
    || (filtroEstado==='devolucion' && !!v.devolucion);
  return (!q || (v.cliente||'').toLowerCase().includes(q)) && pasaEstado;
}

function renderEstadoVentaHTML(v, invId) {
  const d = v.devolucion;
  if (d) {
    if (d.estado === 'en_camino') return `<button class="vh-dev-badge vh-dev-camino" onclick="event.stopPropagation();openModalLlegoDevolucion('${v.id}','${invId}')" title="Marcar que ya llegó la devolución">Devolución en camino</button>`;
    if (d.estado === 'reventa')   return `<span class="vh-dev-badge vh-dev-reventa" title="Llegó en buen estado y volvió al inventario">Devuelta · al stock</span>`;
    return `<span class="vh-dev-badge vh-dev-perdida" title="Llegó pero no es revendible">Devuelta · pérdida</span>`;
  }
  return v.despachado === false
    ? `<button onclick="event.stopPropagation();despacharVentaInv('${v.id}','${invId}')" style="border:1px solid #fde4c0;background:#fff7ed;color:#b45309;font-size:.7rem;font-weight:700;padding:3px 9px;border-radius:12px;cursor:default;white-space:nowrap;">Pendiente</button>`
    : `<span class="vh-estado-despachado" style="display:inline-block;border:1px solid var(--green-light);background:var(--green-light);color:var(--green);font-size:.7rem;font-weight:700;padding:3px 9px;border-radius:12px;white-space:nowrap;">Despachado</span>`;
}

function renderVentaFilaHTML(v, p, invId, extraClase = '') {
  const dev = v.devolucion;
  const totalVenta    = dev ? 0 : (v.cantidad||0)*(v.precioUnitario||0);
  // Devuelta: ganancia 0 (o la pérdida del costo si no se puede revender)
  const gananciaVenta = dev
    ? (dev.estado === 'perdida' ? -p.costoUnitarioActual * (v.cantidad||0) : 0)
    : ((v.precioUnitario||0) - p.costoUnitarioActual) * (v.cantidad||0);
  // Ventas antiguas sin "creadoEn": se usa la hora del ingreso que generaron
  const hora = fmtHoraRegistro(v.creadoEn) || (STATE.db.ingresos||[]).find(i=>i.origenVentaId===v.id)?.hora || '';
  const sel = window._vhSelId === v.id ? ' vh-fila-sel' : '';
  return `
      <tr id="venta-fila-${v.id}" class="${(extraClase+sel+(dev?' vh-fila-devuelta':'')).trim()}" onclick="seleccionarFilaVenta('${v.id}', event)">
        <td>
          <div class="vh-fecha">${_fechaCortaPDF(v.fecha)}</div>
          <div class="vh-hora">${hora||''}${v.preventa?'<span style="display:inline-block;padding:0 5px;border-radius:4px;background:#fff7ed;color:#b45309;font-size:.6rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;">Preventa</span>':''}</div>
        </td>
        <td><div class="vh-total" style="color:${dev?'var(--muted)':'var(--text)'}">${fmtCOP(totalVenta)}</div>
          <div class="vh-detalle">${dev?`<s>${fmtCOP((v.cantidad||0)*(v.precioUnitario||0))}</s>`:`${v.cantidad} × ${fmtCOP(v.precioUnitario)}`}</div></td>
        <td style="font-weight:700;color:${dev&&gananciaVenta===0?'var(--muted)':gananciaVenta>=0?'var(--green)':'var(--red)'}">${gananciaVenta>0?'+':gananciaVenta<0?'−':''}${fmtCOP(Math.abs(gananciaVenta))}</td>
        <td>${v.cliente ? `<div class="vh-id-cell">
            <span class="vh-id-copiar" title="Clic para copiar" onclick="copiarIdVenta(event, this)" data-id="${escAttr(v.cliente)}">${escAttr(v.cliente)}</span>
            ${esIdVentaML(v.cliente) ? `<a class="vh-ml-btn" href="${ML_VENTA_URL(v.cliente.trim())}" target="_blank" rel="noopener" title="Ver venta en Mercado Libre" onclick="event.stopPropagation()">${ICONO_EXTERNO}</a>` : ''}
          </div>` : '<span style="color:var(--muted)">—</span>'}</td>
        <td class="vh-obs" title="${escAttr(v.obs)}">${escAttr(v.obs)||'<span style="color:var(--muted)">—</span>'}</td>
        <td id="venta-estado-${v.id}">${renderEstadoVentaHTML(v, invId)}</td>
        <td><div style="display:flex;gap:4px;justify-content:center;">
          ${!dev && v.despachado !== false ? `<button class="btn btn-ghost btn-sm inv-row-action-btn" onclick="event.stopPropagation();openModalDevolucionVenta('${v.id}','${invId}')" title="Registrar devolución" style="padding:4px 8px;color:#7c3aed;">
            <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>
          </button>` : ''}
          ${dev ? '' : `<button class="btn btn-ghost btn-sm inv-row-action-btn" onclick="event.stopPropagation();editarVentaInv('${v.id}','${invId}')" style="padding:4px 8px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>`}
          <button class="btn btn-danger btn-sm inv-row-action-btn" onclick="event.stopPropagation();eliminarVentaInv('${v.id}','${invId}')">
            <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
          </button>
        </div></td>
      </tr>`;
}

// Clic en una fila: queda marcada (color fijo) para saber cuál estás viendo.
// Un segundo clic sobre la misma la desmarca.
function seleccionarFilaVenta(ventaId, ev) {
  if (ev && ev.target.closest('button, a, input, select')) return;
  const nuevaSel = window._vhSelId === ventaId ? null : ventaId;
  document.querySelectorAll('.inv-ventas-table tr.vh-fila-sel').forEach(tr => tr.classList.remove('vh-fila-sel'));
  window._vhSelId = nuevaSel;
  if (nuevaSel) document.getElementById('venta-fila-'+nuevaSel)?.classList.add('vh-fila-sel');
}

// Sin paginación: se muestran todas las ventas y la tabla se desplaza por
// dentro (su altura llega justo hasta el borde inferior de la pantalla).
function renderVentasTablaHTML(p, invId) {
  const todas = [...p.ventas].sort(ordenarVentasRecientes);
  const filtradas = todas.filter(ventaPasaFiltros);

  const filasHtml = !filtradas.length
    ? `<tr id="vh-fila-vacia"><td colspan="7" style="text-align:center;color:var(--muted);padding:28px;font-style:italic">${todas.length ? 'No hay ventas que coincidan con el filtro' : 'Sin ventas registradas'}</td></tr>`
    : filtradas.map(v => renderVentaFilaHTML(v, p, invId)).join('');

  return `
    <div class="table-wrap inv-tab-scroll">
      <table class="data-table inv-table-compact inv-ventas-table">
        <colgroup>
          <col style="width:12%;"><col style="width:14%;"><col style="width:13%;">
          <col style="width:23%;"><col style="width:15%;"><col style="width:13%;"><col style="width:10%;">
        </colgroup>
        <thead><tr>
          <th>Fecha</th><th>Venta</th><th>Ganancia</th>
          <th>ID de venta</th>
          <th>Cliente / nota</th>
          <th id="th-estado" data-label="Estado">${renderThEstadoHTML(invId)}</th>
          <th></th>
        </tr></thead>
        <tbody id="vh-tbody">${filasHtml}</tbody>
      </table>
    </div>`;
}

// Inserta UNA venta nueva en la tabla ya pintada, sin redibujarla: la fila
// entra deslizándose y las de abajo bajan suavemente (técnica FLIP).
function insertarFilaVentaAnimada(ventaId, invId) {
  const tbody = document.getElementById('vh-tbody');
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!tbody || !inv || !venta) return false;
  if (!ventaPasaFiltros(venta)) return true; // no aplica al filtro actual: nada que mostrar
  const p = enriquecerInversion(inv);
  const visibles = [...p.ventas].sort(ordenarVentasRecientes).filter(ventaPasaFiltros);
  const pos = visibles.findIndex(v => v.id === ventaId);
  const siguiente = visibles[pos+1] ? document.getElementById('venta-fila-'+visibles[pos+1].id) : null;

  document.getElementById('vh-fila-vacia')?.remove();
  // FIRST: posición actual de las filas existentes
  const filas = [...tbody.querySelectorAll('tr')];
  const antes = new Map(filas.map(tr => [tr, tr.getBoundingClientRect().top]));

  const tmp = document.createElement('tbody');
  tmp.innerHTML = renderVentaFilaHTML(venta, p, invId, 'vh-fila-nueva').trim();
  const fila = tmp.firstElementChild;
  if (siguiente && siguiente.parentElement === tbody) tbody.insertBefore(fila, siguiente);
  else tbody.appendChild(fila);
  fila.addEventListener('animationend', e => { if (e.target === fila) fila.classList.remove('vh-fila-nueva'); }, { once: true });

  // LAST + INVERT + PLAY: las filas desplazadas arrancan donde estaban y bajan
  filas.forEach(tr => {
    const dy = antes.get(tr) - tr.getBoundingClientRect().top;
    if (!dy) return;
    tr.style.transition = 'none';
    tr.style.transform = `translateY(${dy}px)`;
  });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    filas.forEach(tr => {
      if (!tr.style.transform) return;
      tr.style.transition = 'transform .45s cubic-bezier(.22,.8,.3,1)';
      tr.style.transform = '';
      tr.addEventListener('transitionend', () => { tr.style.transition = ''; }, { once: true });
    });
  }));
  // Si la fila queda fuera de la vista del scroll, llevarla a la vista suavemente
  const sc = tbody.closest('.inv-tab-scroll');
  if (sc) {
    const r = fila.getBoundingClientRect(), rs = sc.getBoundingClientRect();
    if (r.top < rs.top + 40 || r.bottom > rs.bottom) sc.scrollTo({ top: Math.max(0, fila.offsetTop - 40), behavior: 'smooth' });
  }
  return true;
}

// Saca una fila de la tabla: se desvanece y se desliza; luego las filas de
// abajo suben suavemente a ocupar su lugar (FLIP). Si era la última, aparece
// el mensaje de "Sin ventas".
function quitarFilaVentaAnimada(fila, invId) {
  const tbody = fila.parentElement;
  fila.style.pointerEvents = 'none';
  fila.classList.add('vh-fila-sale');
  setTimeout(() => {
    if (!tbody) return;
    const resto = [...tbody.querySelectorAll('tr')].filter(tr => tr !== fila);
    const antes = new Map(resto.map(tr => [tr, tr.getBoundingClientRect().top]));
    fila.remove();
    if (!resto.length) { refrescarVentasTabla(invId); return; }
    resto.forEach(tr => {
      const dy = antes.get(tr) - tr.getBoundingClientRect().top;
      if (!dy) return;
      tr.style.transition = 'none';
      tr.style.transform = `translateY(${dy}px)`;
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      resto.forEach(tr => {
        if (!tr.style.transform) return;
        tr.style.transition = 'transform .4s cubic-bezier(.22,.8,.3,1)';
        tr.style.transform = '';
        tr.addEventListener('transitionend', () => { tr.style.transition = ''; }, { once: true });
      });
    }));
  }, 320);
}

function refrescarVentasTabla(invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const p = enriquecerInversion(inv);
  const cont = document.getElementById('vh-tabla-container');
  if (cont) {
    // Si el buscador tiene el foco, conservamos posición del cursor tras re-renderizar
    const buscarActivo = document.activeElement && document.activeElement.id === 'vh-buscar';
    const cursorPos = buscarActivo ? document.activeElement.selectionStart : null;
    cont.innerHTML = renderVentasTablaHTML(p, invId);
    cont.classList.remove('inv-tabla-fade');
    void cont.offsetWidth;
    cont.classList.add('inv-tabla-fade');
    programarAjusteAlturasInv();
    if (buscarActivo) {
      const inputNuevo = document.getElementById('vh-buscar');
      if (inputNuevo) {
        inputNuevo.focus();
        if (cursorPos !== null) inputNuevo.setSelectionRange(cursorPos, cursorPos);
      }
    }
  }
}

function cambiarPaginaVentas(invId, page) {
  window._vhPage = page;
  refrescarVentasTabla(invId);
}

// ─── Pestañas del detalle de inversión (ventas / gastos / llegadas / renovaciones) ──
// Solo actualiza el contenido de la pestaña activa y la posición del indicador, en vez
// de volver a renderizar toda la página (foto, KPIs, tarjetas laterales, etc.).
function switchInvTab(invId, tab) {
  window._invActiveTab = tab;
  if (tab === 'ventas') {
    window._vhPage = 1;
  }
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const bar = document.getElementById('inv-tab-bar');
  const panel = document.getElementById('inv-tab-panel');
  if (!inv || !bar || !panel) { renderDetalleInv(invId); return; }
  const p = enriquecerInversion(inv);

  bar.querySelectorAll('[data-tab]').forEach(btn => {
    const activo = btn.dataset.tab === tab;
    btn.style.color = activo ? 'var(--text)' : 'var(--muted)';
    btn.style.fontWeight = activo ? '700' : '600';
  });
  posicionarIndicadorPestana(invId, tab, false);

  const infoLabel = document.getElementById('inv-tab-info-label');
  if (infoLabel) {
    infoLabel.style.display = (tab==='ventas'||tab==='gastos') ? '' : 'none';
    infoLabel.innerHTML = renderInvTabInfoLabelHTML(p, tab);
  }
  const buscarWrap = document.getElementById('vh-buscar-wrap');
  if (buscarWrap) buscarWrap.style.display = tab === 'ventas' ? '' : 'none';

  // Carga suave: tres puntos en el centro mientras se prepara la pestaña.
  // El panel conserva su alto para que nada salte.
  const alto = panel.offsetHeight;
  panel.classList.remove('inv-tab-panel');
  panel.style.height = alto + 'px';
  panel.innerHTML = `<div class="inv-tab-loader"><span></span><span></span><span></span></div>`;
  const token = (window._invTabToken = (window._invTabToken||0) + 1);
  setTimeout(() => {
    if (token !== window._invTabToken) return;
    panel.style.height = '';
    void panel.offsetWidth;
    panel.innerHTML = renderInvTabContenidoHTML(enriquecerInversion(inv), invId, tab);
    panel.classList.add('inv-tab-panel');
    ajustarAlturasInversiones();
  }, 420);
}

// Mueve suavemente la línea azul indicadora debajo de la pestaña activa.
// instantaneo=true desactiva la transición (usado en el primer render de la página,
// para que no se vea "deslizando" cada vez que se actualiza algún dato).
function posicionarIndicadorPestana(invId, tab, instantaneo) {
  const bar = document.getElementById('inv-tab-bar');
  const indicador = document.getElementById('inv-tab-indicator');
  if (!bar || !indicador) return;
  const btn = bar.querySelector(`[data-tab="${tab}"]`);
  if (!btn) return;
  if (instantaneo) indicador.style.transition = 'none';
  else indicador.style.transition = 'left .25s cubic-bezier(.4,0,.2,1), width .25s cubic-bezier(.4,0,.2,1)';
  indicador.style.left = btn.offsetLeft + 'px';
  indicador.style.width = btn.offsetWidth + 'px';
  if (instantaneo) { void indicador.offsetWidth; }
}

// ─── Buscador (barra de pestañas) y filtro de estado del historial de ventas ───
let _vhBuscarTimer = null;
function buscarVentaInput(invId, valor, inmediato) {
  window._vhQuery = valor;
  const input = document.getElementById('vh-buscar');
  if (inmediato && input) { input.value = valor; input.focus(); }
  const x = document.getElementById('vh-buscar-x');
  if (x) x.style.display = valor ? '' : 'none';
  clearTimeout(_vhBuscarTimer);
  _vhBuscarTimer = setTimeout(() => transicionarFiltroVentas(invId), inmediato ? 0 : 160);
}
function cambiarFiltroEstadoVentas(invId, valor) {
  window._vhEstadoFiltro = valor;
  const th = document.getElementById('th-estado');
  if (th) th.innerHTML = renderThEstadoHTML(invId); // mismo tamaño, solo cambia el resaltado
  transicionarFiltroVentas(invId);
}

// Aplica buscador/filtro con animación: las filas que ya no aplican se
// desvanecen, las que quedan se juntan deslizándose a su nueva posición y las
// que vuelven a aparecer entran suavemente. No se redibuja el encabezado.
function transicionarFiltroVentas(invId) {
  const tbody = document.getElementById('vh-tbody');
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!tbody || !inv) { refrescarVentasTabla(invId); return; }
  const p = enriquecerInversion(inv);
  const todas = [...p.ventas].sort(ordenarVentasRecientes);
  const lista = todas.filter(ventaPasaFiltros);
  const quedan = new Set(lista.map(v => 'venta-fila-'+v.id));
  const viejas = [...tbody.querySelectorAll('tr')];
  const antes = new Map(viejas.map(tr => [tr.id, tr.offsetTop]));
  const salen = viejas.filter(tr => !quedan.has(tr.id));
  const token = (window._vhTransToken = (window._vhTransToken||0) + 1);
  salen.forEach(tr => tr.classList.add('vh-fila-filtro-sale'));

  setTimeout(() => {
    if (token !== window._vhTransToken) return; // llegó otro filtro: manda el último
    tbody.innerHTML = lista.length
      ? lista.map(v => renderVentaFilaHTML(v, p, invId)).join('')
      : `<tr id="vh-fila-vacia"><td colspan="7" style="text-align:center;color:var(--muted);padding:28px;font-style:italic">${todas.length ? 'No hay ventas que coincidan con el filtro' : 'Sin ventas registradas'}</td></tr>`;
    const nuevas = [...tbody.querySelectorAll('tr')];
    nuevas.forEach(tr => {
      const y0 = antes.get(tr.id);
      if (y0 === undefined || salen.some(x => x.id === tr.id)) { tr.classList.add('vh-fila-filtro-entra'); return; }
      const dy = y0 - tr.offsetTop;
      if (dy) { tr.style.transition = 'none'; tr.style.transform = `translateY(${dy}px)`; }
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      nuevas.forEach(tr => {
        if (!tr.style.transform) return;
        tr.style.transition = 'transform .45s cubic-bezier(.22,.8,.3,1)';
        tr.style.transform = '';
        tr.addEventListener('transitionend', () => { tr.style.transition = ''; }, { once: true });
      });
    }));
  }, salen.length ? 220 : 0);
}

// Clic sobre el ID de venta: se copia al portapapeles
async function copiarIdVenta(ev, el) {
  ev?.stopPropagation();
  const id = el?.dataset.id || '';
  if (!id) return;
  try { await navigator.clipboard.writeText(id); }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = id; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    ta.remove();
  }
  el.classList.remove('copiado'); void el.offsetWidth; el.classList.add('copiado');
  toast('ID de venta copiado', 'success');
}

async function eliminarVentaInv(ventaId, invId) {
  if(!await appConfirm('Eliminar venta', '¿Seguro que quieres eliminar esta venta? También se eliminará el ingreso que generó.', { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' })) return;

  // Eliminar el ingreso asociado en billeteras e ingresos
  const idx = STATE.db.ingresos.findIndex(i => i.origenVentaId === ventaId);
  if (idx !== -1) STATE.db.ingresos.splice(idx, 1);

  deleteVentaInv(ventaId);
  // En el detalle: la fila sale con animación y los números bajan suavemente,
  // sin redibujar la página.
  const fila = document.getElementById('venta-fila-'+ventaId);
  if (STATE.currentPage === 'detalle-inv' && STATE.navParam === invId && fila && actualizarDetalleInvEnSitio(invId)) {
    if (window._vhSelId === ventaId) window._vhSelId = null;
    quitarFilaVentaAnimada(fila, invId);
  } else {
    renderAll();
  }
  await saveDb(['ventasInv', 'ingresos']);
  toast('Venta e ingreso asociado eliminados', 'info');
}

// ─── Despachar venta (marcar como entregada) ──────────────────
async function despacharVentaInv(ventaId, invId) {
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!venta) return;
  const idVenta = venta.cliente ? venta.cliente : 'sin ID';
  const inv0 = STATE.db.inversiones.find(i=>i.id===invId);
  const html = `
    <div style="margin-bottom:12px;">¿Seguro que ya despachaste esta venta?</div>
    <div class="desp-resumen">
      <div><span>Producto</span><strong>${escAttr(inv0?.nombre||'—')}</strong></div>
      <div><span>Cliente</span><strong>${escAttr((venta.obs||'').trim() && venta.obs.trim() !== (venta.cliente||'').trim() ? venta.obs.trim() : '—')}</strong></div>
      <div><span>Cantidad</span><strong>${fmtNum(venta.cantidad||0)} ud${(venta.cantidad||0)===1?'':'s'}</strong></div>
      <div><span>N.º de venta</span><strong>${escAttr(idVenta)}</strong></div>
    </div>
    ${esIdVentaML(venta.cliente) ? `<a class="desp-ml-link" href="${ML_VENTA_URL(venta.cliente.trim())}" target="_blank" rel="noopener">${ICONO_EXTERNO} Ver venta en Mercado Libre</a>` : ''}`;
  const confirma = await appConfirm(
    'Despachar venta',
    `¿Seguro que despachaste ${venta.cantidad} ud(s) de la venta "${idVenta}"?`,
    { tipo: 'info', textoConfirmar: 'Sí, ya lo despaché', textoCancelar: 'Cancelar', html }
  );
  if (!confirma) return;

  venta.despachado = true;

  // Solo cambia la celda de estado (con una pequeña animación) y la tarjeta de
  // stock; el resto de la tabla NO se vuelve a dibujar.
  const celda = document.getElementById('venta-estado-'+ventaId);
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (celda && inv) {
    celda.innerHTML = renderEstadoVentaHTML(venta, invId);
    celda.querySelector('.vh-estado-despachado')?.classList.add('vh-despacho-pop');
    actualizarDetalleInvEnSitio(invId);
    // Si la tabla está filtrada por "Pendiente", la fila sale con un desvanecido
    if ((window._vhEstadoFiltro||'todos') === 'pendiente') {
      const fila = document.getElementById('venta-fila-'+ventaId);
      if (fila) setTimeout(() => {
        fila.style.transition = 'opacity .35s ease';
        fila.style.opacity = '0';
        setTimeout(() => fila.remove(), 360);
      }, 700);
    }
  } else {
    renderDetalleInv(invId);
  }

  await saveDb(['ventasInv']);
  toast('Venta marcada como despachada', 'success');
}

// ─── Devoluciones ─────────────────────────────────────────────
// 1) Registrar devolución: la venta deja de contar, su dinero queda en $0
//    (también el ingreso que generó en la billetera) y las unidades quedan
//    "en camino" de regreso.
// 2) Al llegar: o vuelven al inventario (revendibles) o se asumen como
//    pérdida (su costo se descuenta de la ganancia).
function _resumenVentaHTML(venta, inv) {
  const cliente = (venta.obs||'').trim() && venta.obs.trim() !== (venta.cliente||'').trim() ? venta.obs.trim() : '—';
  return `
    <div class="desp-resumen">
      <div><span>Producto</span><strong>${escAttr(inv?.nombre||'—')}</strong></div>
      <div><span>Cliente</span><strong>${escAttr(cliente)}</strong></div>
      <div><span>Cantidad</span><strong>${fmtNum(venta.cantidad||0)} ud${(venta.cantidad||0)===1?'':'s'}</strong></div>
      <div><span>N.º de venta</span><strong>${escAttr(venta.cliente||'sin ID')}</strong></div>
      <div><span>Valor de la venta</span><strong>${fmtCOP((venta.cantidad||0)*(venta.precioUnitario||0))}</strong></div>
    </div>`;
}
function _abrirOverlayInv(html) {
  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = html;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
}
// Actualiza solo la fila de la venta (y los números del detalle) sin redibujar la página
function actualizarFilaVentaEnSitio(ventaId, invId) {
  const enDetalle = STATE.currentPage === 'detalle-inv' && STATE.navParam === invId;
  if (!enDetalle || !actualizarDetalleInvEnSitio(invId)) { renderAll(); return; }
  const fila = document.getElementById('venta-fila-'+ventaId);
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!fila || !inv || !venta) return;
  if (!ventaPasaFiltros(venta)) { quitarFilaVentaAnimada(fila, invId); return; }
  const tmp = document.createElement('tbody');
  tmp.innerHTML = renderVentaFilaHTML(venta, enriquecerInversion(inv), invId, 'vh-fila-actualizada').trim();
  const nueva = tmp.firstElementChild;
  fila.replaceWith(nueva);
  nueva.addEventListener('animationend', () => nueva.classList.remove('vh-fila-actualizada'), { once: true });
}

function openModalDevolucionVenta(ventaId, invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!inv || !venta) return;
  if (venta.devolucion) return toast('Esta venta ya tiene una devolución registrada', 'info');
  const bill = STATE.db.billeteras?.find(b=>b.id===venta.billeteraId);
  _abrirOverlayInv(`
    <div class="modal" style="max-width:460px;width:100%;">
      <div class="modal-title" style="display:flex;align-items:center;gap:10px;">
        <span style="flex:1;">Registrar devolución</span>
        <button onclick="closeInvModal()" style="background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap" style="display:flex;flex-direction:column;gap:14px;">
        ${_resumenVentaHTML(venta, inv)}
        <div class="dev-aviso">
          El dinero de esta venta quedará en <strong>$0</strong>${bill?` y se descontará de <strong>${escAttr(bill.nombre)}</strong>`:''}.
          Las unidades quedan <strong>en camino de regreso</strong> hasta que marques que llegaron.
        </div>
        <div class="form-grid">
          <div class="form-group"><label>Fecha de la devolución *</label><input type="date" class="form-control" id="dev-fecha" value="${fechaHoy()}"></div>
          <div class="form-group"><label>Motivo / nota</label><input type="text" class="form-control" id="dev-nota" placeholder="Ej: El cliente no lo quiso"></div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-primary" style="background:#7c3aed;border-color:#7c3aed;" onclick="confirmarDevolucionVenta('${ventaId}','${invId}')">Registrar devolución</button>
      </div>
    </div>`);
}

async function confirmarDevolucionVenta(ventaId, invId) {
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!venta) return toast('Venta no encontrada', 'error');
  const fecha = document.getElementById('dev-fecha')?.value;
  const nota = document.getElementById('dev-nota')?.value.trim() || '';
  if (!fecha) return toast('La fecha es obligatoria', 'error');

  venta.devolucion = { estado: 'en_camino', fecha, hora: horaActual(), nota, registradaEn: new Date().toISOString() };
  // El ingreso que generó la venta queda en $0 (se guarda el monto original por si se anula)
  const ingreso = STATE.db.ingresos.find(i => i.origenVentaId === ventaId);
  if (ingreso && !ingreso.devuelto) {
    ingreso.montoOriginal = ingreso.monto;
    ingreso.monto = 0;
    ingreso.devuelto = true;
    ingreso.fuente = (ingreso.fuente || '') + ' (devuelta)';
  }
  closeInvModal();
  actualizarFilaVentaEnSitio(ventaId, invId);
  await saveDb(['ventasInv','ingresos']);
  toast('Devolución registrada — el dinero de la venta quedó en $0', 'info');
}

function openModalLlegoDevolucion(ventaId, invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!inv || !venta?.devolucion) return;
  const costo = enriquecerInversion(inv).costoUnitarioActual * (venta.cantidad||0);
  _abrirOverlayInv(`
    <div class="modal" style="max-width:480px;width:100%;">
      <div class="modal-title" style="display:flex;align-items:center;gap:10px;">
        <span style="flex:1;">¿Llegó la devolución?</span>
        <button onclick="closeInvModal()" style="background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap" style="display:flex;flex-direction:column;gap:14px;">
        ${_resumenVentaHTML(venta, inv)}
        ${venta.devolucion.nota?`<div style="font-size:.8rem;color:var(--muted);">Motivo: <em>${escAttr(venta.devolucion.nota)}</em></div>`:''}
        <div style="font-size:.84rem;font-weight:600;">¿En qué estado llegó el producto?</div>
        <div class="dev-opciones">
          <button class="dev-opcion dev-opcion-ok" onclick="resolverDevolucion('${ventaId}','${invId}','reventa')">
            <strong>Volver al inventario</strong>
            <span>Está en buenas condiciones: +${fmtNum(venta.cantidad||0)} ud${(venta.cantidad||0)===1?'':'s'} disponibles para vender de nuevo</span>
          </button>
          <button class="dev-opcion dev-opcion-mal" onclick="resolverDevolucion('${ventaId}','${invId}','perdida')">
            <strong>No es revendible</strong>
            <span>Se registra como pérdida: −${fmtCOP(costo)} de la ganancia (su costo)</span>
          </button>
        </div>
      </div>
      <div class="modal-actions" style="justify-content:space-between;">
        <button class="btn btn-ghost" style="color:var(--red);" onclick="anularDevolucion('${ventaId}','${invId}')">Anular devolución</button>
        <button class="btn btn-ghost" onclick="closeInvModal()">Aún no llega</button>
      </div>
    </div>`);
}

async function resolverDevolucion(ventaId, invId, estado) {
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!venta?.devolucion) return;
  venta.devolucion.estado = estado;
  venta.devolucion.llegoFecha = fechaHoy();
  venta.devolucion.llegoHora = horaActual();
  closeInvModal();
  actualizarFilaVentaEnSitio(ventaId, invId);
  await saveDb(['ventasInv']);
  toast(estado === 'reventa'
    ? `Devolución recibida: +${venta.cantidad} ud(s) de vuelta al inventario`
    : 'Devolución recibida como pérdida (no revendible)', estado === 'reventa' ? 'success' : 'info');
}

async function anularDevolucion(ventaId, invId) {
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!venta?.devolucion) return;
  if (!await appConfirm('Anular devolución', 'La venta vuelve a contar como vendida y su dinero se restaura en la billetera. ¿Continuar?', { tipo: 'warning', textoConfirmar: 'Sí, anular', textoCancelar: 'Cancelar' })) return;
  delete venta.devolucion;
  const ingreso = STATE.db.ingresos.find(i => i.origenVentaId === ventaId);
  if (ingreso?.devuelto) {
    ingreso.monto = ingreso.montoOriginal ?? Math.round((venta.cantidad||0)*(venta.precioUnitario||0));
    delete ingreso.montoOriginal;
    delete ingreso.devuelto;
    ingreso.fuente = (ingreso.fuente || '').replace(/ \(devuelta\)$/, '');
  }
  closeInvModal();
  actualizarFilaVentaEnSitio(ventaId, invId);
  await saveDb(['ventasInv','ingresos']);
  toast('Devolución anulada', 'success');
}

// ─── Editar venta existente ───────────────────────────────────
function editarVentaInv(ventaId, invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!venta) return;
  if (venta.devolucion) return toast('Esta venta fue devuelta: no se puede editar. Si fue un error, anula la devolución mientras está en camino.', 'info');
  const p = enriquecerInversion(inv);
  // Al editar, se le "devuelve" a lo disponible lo que esta misma venta ya
  // estaba usando, antes de validar la nueva cantidad.
  const disponibleParaEditar  = p.disponibleVenta + Number(venta.cantidad||0);
  const stockFisicoParaEditar = p.stockActual + Number(venta.cantidad||0);
  // Misma corrección que en openModalVentaInv: lo que queda para preventa, no la
  // logística de envío cruda (que no se mueve al editar una venta).
  const capacidadPreventaEditar = Math.max(0, disponibleParaEditar - stockFisicoParaEditar);

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title">Editar venta
        <button onclick="closeInvModal()" style="float:right;background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap">
        <div style="display:flex;align-items:center;gap:12px;padding-bottom:16px;margin-bottom:16px;border-bottom:1px solid var(--border-light);">
          ${inv.imagen
            ? `<div style="width:44px;height:44px;border-radius:8px;overflow:hidden;background:var(--bg2);flex-shrink:0;"><img src="${inv.imagen}" alt="${inv.nombre}" style="width:100%;height:100%;object-fit:contain;" onerror="this.parentElement.style.display='none'"></div>`
            : `<div style="width:44px;height:44px;border-radius:8px;background:var(--accent-light);color:var(--accent);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.1rem;flex-shrink:0;">${(inv.nombre||'?')[0].toUpperCase()}</div>`}
          <div>
            <div style="font-weight:700">${inv.nombre}</div>
            <div style="font-size:.82rem;color:var(--muted)">
              En bodega: <strong style="color:var(--text)">${stockFisicoParaEditar}</strong> uds
              ${capacidadPreventaEditar>0?` · Disponible para preventa: <strong style="color:#b45309">${capacidadPreventaEditar}</strong> uds`:''}
            </div>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group"><label>Fecha de venta *</label>
            <input type="date" class="form-control" id="fv-fecha" value="${venta.fecha||''}">
          </div>
          <div class="form-group"><label>Cantidad *</label>
            <input type="number" class="form-control" id="fv-cant" min="1" max="${disponibleParaEditar}" value="${venta.cantidad||''}" oninput="onFvBilleteraChange()">
          </div>
          <div class="form-group"><label id="fv-precio-label" style="display:flex;align-items:flex-end;min-height:26px;white-space:nowrap;">Precio unitario (COP) *</label>
            <input type="text" inputmode="numeric" class="form-control" id="fv-precio" value="${venta.precioUnitario||''}" oninput="fmtMontoInput(this);onFvBilleteraChange()">
          </div>
          <div class="form-group"><label style="display:flex;align-items:flex-end;min-height:26px;">Modo de precio</label>
            <div style="display:flex;border:1px solid var(--border);border-radius:7px;overflow:hidden;height:38px;">
              <button type="button" id="fv-modo-unitario" onclick="setModoPrecioVenta('unitario')" style="flex:1;border:none;font-size:.72rem;font-weight:600;cursor:default;background:#111827;color:#fff;">Por unidad</button>
              <button type="button" id="fv-modo-total" onclick="setModoPrecioVenta('total')" style="flex:1;border:none;border-left:1px solid var(--border);font-size:.72rem;font-weight:600;cursor:default;background:none;color:var(--muted);">Total venta</button>
            </div>
          </div>
          <div class="form-group"><label>ID de venta</label>
            <input type="text" class="form-control" id="fv-cliente" value="${(venta.cliente||'').replace(/"/g,'&quot;')}" placeholder="Ej: 2000018708435690">
          </div>
          <div class="form-group"><label>Observación</label>
            <input type="text" class="form-control" id="fv-obs" value="${(venta.obs||'').replace(/"/g,'&quot;')}" placeholder="Notas opcionales">
          </div>
          <div class="form-group" style="grid-column:1/-1"><label> Dinero ingresa a *</label>
            <select class="form-control" id="fv-billetera" onchange="onFvBilleteraChange()">
              <option value="">— Selecciona billetera (obligatorio) —</option>
              ${(STATE.db.billeteras||[]).map(b=>{
                const s=saldoBilletera(b.id);
                const sel = b.id===venta.billeteraId ? 'selected' : '';
                return `<option value="${b.id}" ${sel}>${(BILL_ICONOS[b.tipo]||'')+' '+b.nombre+' — '+fmt(s)}</option>`;
              }).join('')}
            </select>
            <div id="fv-bill-preview" style="display:none;margin-top:6px;padding:8px 12px;border-radius:var(--radius-sm);font-size:.83rem;font-weight:600;"></div>
          </div>
        </div>
        <div id="fv-preventa-aviso" style="display:none;margin-top:12px;padding:10px 14px;border-radius:var(--radius-sm);background:#fff7ed;border:1px solid #fde4c0;font-size:.78rem;color:#b45309;line-height:1.5;"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-primary" onclick="confirmarEditarVentaInv('${ventaId}','${invId}',${disponibleParaEditar},${stockFisicoParaEditar},${capacidadPreventaEditar})">Guardar cambios</button>
      </div>
    </div>`;
  overlay.style.display='flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  window._fvPrecioSugerido = inv.precioSugerido || 0;
  window._fvStockFisico = stockFisicoParaEditar;
  window._fvDisponibleVenta = disponibleParaEditar;
  window._fvPendientesLlegar = capacidadPreventaEditar;
  window._fvModoPrecio = 'unitario';
  setTimeout(() => { setModoPrecioVenta('unitario'); }, 50);
}

async function confirmarEditarVentaInv(ventaId, invId, disponibleParaEditar, stockFisicoParaEditar, pendientesLlegar) {
  const fecha    = document.getElementById('fv-fecha')?.value;
  const cantidad = parseInt(document.getElementById('fv-cant')?.value)||0;
  const precio   = getPrecioUnitarioVenta();
  const cliente  = document.getElementById('fv-cliente')?.value.trim();
  const obs      = document.getElementById('fv-obs')?.value.trim();
  const billeteraId = document.getElementById('fv-billetera')?.value || '';

  if(!fecha)    return toast('La fecha es obligatoria','error');
  if(!cantidad) return toast('La cantidad debe ser mayor a 0','error');
  if(cantidad>disponibleParaEditar) {
    const sinPendientes = !pendientesLlegar || pendientesLlegar<=0;
    await appConfirm(
      'No se puede registrar la venta',
      sinPendientes
        ? `No tienes unidades en bodega ni pedidos pendientes por llegar para cubrir esta venta. Disponible actualmente: ${disponibleParaEditar} uds.`
        : `La cantidad ingresada supera lo disponible entre bodega (${stockFisicoParaEditar} uds) y lo pendiente por llegar (${pendientesLlegar} uds). Disponible total: ${disponibleParaEditar} uds.`,
      { tipo: 'danger', textoConfirmar: 'Entendido', textoCancelar: 'Cerrar' }
    );
    return;
  }
  if(!precio)   return toast('El precio de venta es obligatorio','error');
  if(!billeteraId) {
    const sel = document.getElementById('fv-billetera');
    if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(() => sel.style.border = '', 2000); }
    return toast('Debes seleccionar en qué billetera ingresa el dinero de la venta','error');
  }

  const venta = (STATE.db.ventasInv||[]).find(v=>v.id===ventaId);
  if (!venta) return toast('Venta no encontrada','error');

  const esPreventa = cantidad > stockFisicoParaEditar;

  venta.fecha = fecha;
  venta.cantidad = cantidad;
  venta.precioUnitario = precio;
  venta.cliente = cliente;
  venta.obs = obs;
  venta.billeteraId = billeteraId;
  venta.preventa = esPreventa;
  // Si antes no tenía estado de despacho (venta antigua) y ahora resulta ser
  // una preventa, queda pendiente. Si ya tenía un estado explícito, se
  // respeta — editar no revierte un despacho ya confirmado por el usuario.
  if (esPreventa && venta.despachado === undefined) venta.despachado = false;
  if (venta.despachado === undefined) venta.despachado = true;

  // Sincronizar el ingreso vinculado a esta venta
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const totalVenta = precio * cantidad;
  const ingreso = STATE.db.ingresos.find(i=>i.origenVentaId===ventaId);
  if (ingreso) {
    ingreso.fecha = fecha;
    ingreso.monto = Math.round(totalVenta);
    ingreso.billeteraId = billeteraId;
    ingreso.fuente = 'Venta inversión: '+(inv?.nombre||'Producto')+(cliente?' — '+cliente:'');
  }

  closeInvModal();
  renderDetalleInv(invId);
  renderAll();
  await saveDb(['ventasInv','ingresos']);
  toast('Venta actualizada', 'success');
}

async function cambiarEstadoInv(idx, estado) {
  const inv = STATE.db.inversiones[idx];
  if (!inv) return;
  inv.estado = estado;
  if (estado === 'cerrada') {
    const p = enriquecerInversion(inv);
    if (p.ganancia > 0) {
      // Al cerrar: solo registrar la GANANCIA NETA como ingreso
      STATE.db.ingresos.push({
        id: uid(),
        fecha: fechaHoy(),
        hora: horaActual(),
        monto: Math.round(p.ganancia),
        fuente: 'Ganancia inversión cerrada: ' + inv.nombre,
        cat: 'Inversión',
        autoGenerado: true
      });
      toast(`Inversión cerrada — ganancia ${fmtCOP(Math.round(p.ganancia))} registrada `, 'success');
    } else {
      toast('Inversión cerrada', 'success');
    }
  }
  renderAll();
  await saveDb(['inversiones', 'ingresos']);
}

// ─── Renovar stock ───────────────────────────────────────────
function openModalRenovarStock(invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const p = enriquecerInversion(inv);
  const ymd = fechaHoy();

  const billeterasOpts = (STATE.db.billeteras||[]).map(b => {
    const s = saldoBilletera(b.id);
    return `<option value="${b.id}" style="color:${s>0?'inherit':'var(--red)'}">
      ${BILL_ICONOS[b.tipo]||''} ${b.nombre} — ${fmt(s)}
    </option>`;
  }).join('');

  const avatarImg = p.imagen
    ? `<img src="${p.imagen}" alt="" style="width:100%;height:100%;object-fit:contain;background:var(--bg2);border-radius:10px;" onerror="this.style.display='none'">`
    : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:1.3rem;font-weight:700;color:var(--accent);background:var(--accent-light);border-radius:10px;">${(p.nombre||'?')[0].toUpperCase()}</div>`;

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:640px;width:100%;max-height:88vh;display:flex;flex-direction:column;">
      <div class="modal-title" style="display:flex;align-items:center;gap:12px;padding:18px 22px;flex-shrink:0;">
        <div style="width:44px;height:44px;flex-shrink:0;aspect-ratio:1;">${avatarImg}</div>
        <div style="min-width:0;">
          <div style="font-size:.98rem;font-weight:700;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Renovar stock</div>
          <div style="font-size:.78rem;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${inv.nombre}</div>
        </div>
        <button onclick="closeInvModal()" style="margin-left:auto;background:none;border:none;font-size:1.1rem;color:var(--muted);cursor:default;flex-shrink:0;">✕</button>
      </div>
      <div class="modal-body-wrap" style="overflow-y:auto;padding:18px 22px;">
        <div style="background:var(--bg2);border-radius:var(--radius-sm);padding:10px 14px;margin-bottom:16px;font-size:.85rem;color:var(--muted);display:flex;gap:20px;flex-wrap:wrap;">
          <span>Stock actual: <strong style="color:var(--text)">${p.stockActual} uds</strong></span>
          <span>Costo unitario actual: <strong style="color:var(--text)">${fmtCOP(p.costoUnitarioActual)}</strong></span>
        </div>
        <div class="form-grid" style="grid-template-columns:1fr 1fr 1fr;">
          <div class="form-group"><label>Nuevas unidades *</label>
            <input type="number" class="form-control" id="rs-unidades" placeholder="Ej: 6" oninput="calcRenovarPreview()">
          </div>
          <div class="form-group"><label id="rs-precio-label">Precio por unidad (USD)</label>
            <input type="number" class="form-control" id="rs-precio-usd" value="${inv.precioUSD||''}" step="0.01" oninput="calcRenovarPreview()">
            <small id="rs-precio-hint" style="color:var(--muted);font-size:.72rem;display:block;margin-top:4px;"></small>
          </div>
          <div class="form-group"><label>Modo de precio</label>
            <div style="display:flex;border:1px solid var(--border);border-radius:7px;overflow:hidden;height:38px;">
              <button type="button" id="rs-modo-unitario" onclick="setModoPrecioRenovar('unitario')" style="flex:1;border:none;font-size:.72rem;font-weight:600;cursor:default;background:#111827;color:#fff;">Por unidad</button>
              <button type="button" id="rs-modo-total" onclick="setModoPrecioRenovar('total')" style="flex:1;border:none;border-left:1px solid var(--border);font-size:.72rem;font-weight:600;cursor:default;background:none;color:var(--muted);">Total compra</button>
            </div>
          </div>
          <div class="form-group"><label>Tasa dólar (COP)</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-tasa" value="${inv.tasa||4200}" oninput="fmtMontoInput(this);calcRenovarPreview()">
          </div>
          <div class="form-group"><label>Envío (COP)</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-envio" value="0" oninput="fmtMontoInput(this);calcRenovarPreview()">
          </div>
          <div class="form-group"><label>Otros costos (COP)</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-otros" value="0" oninput="fmtMontoInput(this);calcRenovarPreview()">
          </div>
          <div class="form-group" style="grid-column:span 2"><label> Dinero sale de *</label>
            <select class="form-control" id="rs-billetera" onchange="calcRenovarPreview()">
              <option value="">— Selecciona billetera —</option>
              ${billeterasOpts}
            </select>
          </div>
          <div class="form-group"><label>Fecha *</label>
            <input type="date" class="form-control" id="rs-fecha" value="${ymd}">
          </div>
          <div class="form-group" style="grid-column:1/-1;">
            <div id="rs-bill-aviso" style="display:none;font-size:.78rem;font-weight:600;"></div>
          </div>
          <div class="form-group" style="grid-column:span 2"><label>Nuevo precio sugerido venta</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-precio-venta" value="${inv.precioSugerido||''}" placeholder="0" oninput="fmtMontoInput(this)">
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Notas</label>
            <input type="text" class="form-control" id="rs-notas" placeholder="Ej: Segundo pedido Amazon...">
          </div>
        </div>
        <div id="rs-preview" style="margin-top:12px;padding:10px 14px;background:var(--accent-light);border-radius:var(--radius-sm);font-size:.86rem;color:var(--accent2);display:flex;gap:18px;flex-wrap:wrap;">
          <div>Inversión nueva: <strong id="rs-inv-total">—</strong></div>
          <div>Costo unitario nuevo: <strong id="rs-inv-unit">—</strong></div>
          <div>Stock resultante: <strong id="rs-stock-result">—</strong></div>
        </div>
        <div style="margin-top:8px;font-size:.74rem;color:var(--muted);line-height:1.5;">
          Estas unidades quedarán como <strong>pendientes por llegar</strong> hasta que registres su llegada con el botón "Llegó a bodega" en la ficha del producto.
        </div>
      </div>
      <div class="modal-actions" style="flex-shrink:0;">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-success" onclick="confirmarRenovarStock('${invId}',${p.stockActual})"> Confirmar renovación</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  window._rsModoPrecio = 'unitario';
  setTimeout(() => { setModoPrecioRenovar('unitario'); }, 50);
}

function setModoPrecioRenovar(modo) {
  window._rsModoPrecio = modo;
  const btnU = document.getElementById('rs-modo-unitario');
  const btnT = document.getElementById('rs-modo-total');
  if (btnU && btnT) {
    btnU.style.background = modo==='unitario' ? '#111827' : 'none';
    btnU.style.color      = modo==='unitario' ? '#fff' : 'var(--muted)';
    btnT.style.background = modo==='total' ? '#111827' : 'none';
    btnT.style.color      = modo==='total' ? '#fff' : 'var(--muted)';
  }
  const label = document.getElementById('rs-precio-label');
  const inp   = document.getElementById('rs-precio-usd');
  if (label) label.textContent = modo==='total' ? 'Precio TOTAL de la compra (USD)' : 'Precio por unidad (USD)';
  if (inp)   inp.placeholder   = modo==='total' ? 'Ej: 250.00' : 'Ej: 12.50';
  calcRenovarPreview();
}

function calcRenovarPreview() {
  const raw    = parseFloat(document.getElementById('rs-precio-usd')?.value)||0;
  const tasa   = getMontoValue('rs-tasa');
  const nuevas = parseInt(document.getElementById('rs-unidades')?.value)||0;
  const env    = getMontoValue('rs-envio');
  const otros  = getMontoValue('rs-otros');
  const modo   = window._rsModoPrecio || 'unitario';
  const usd    = (modo === 'total' && nuevas > 0) ? raw / nuevas : raw;
  const inv    = (usd*tasa*nuevas)+env+otros;
  const unit   = nuevas>0?inv/nuevas:0;
  const e1=document.getElementById('rs-inv-total');  if(e1) e1.textContent=fmtCOP(inv);
  const e2=document.getElementById('rs-inv-unit');   if(e2) e2.textContent=fmtCOP(unit);
  const e3=document.getElementById('rs-stock-result'); if(e3) e3.textContent=nuevas+' uds pendientes por llegar';

  const hint = document.getElementById('rs-precio-hint');
  if (hint) {
    if (modo === 'total' && nuevas > 0 && raw > 0) hint.textContent = `Equivale a $${usd.toFixed(2)} USD por unidad`;
    else if (modo === 'unitario' && nuevas > 0 && raw > 0) hint.textContent = `Total de la compra: $${(raw*nuevas).toFixed(2)} USD`;
    else hint.textContent = '';
  }

  // Aviso de saldo en tiempo real
  const billSel = document.getElementById('rs-billetera');
  const aviso   = document.getElementById('rs-bill-aviso');
  if (billSel && aviso && billSel.value && inv > 0) {
    const saldo = saldoBilletera(billSel.value);
    if (saldo < inv) {
      aviso.style.display = '';
      aviso.style.color = 'var(--red)';
      aviso.textContent = `Saldo insuficiente. Disponible: ${fmt(saldo)} — Necesario: ${fmtCOP(inv)}`;
    } else {
      aviso.style.display = '';
      aviso.style.color = 'var(--green)';
      aviso.textContent = `Saldo suficiente. Quedarán ${fmt(saldo - inv)} tras la compra`;
    }
  } else if (aviso) {
    aviso.style.display = 'none';
  }
}

async function confirmarRenovarStock(invId, stockActual) {
  const nuevas      = parseInt(document.getElementById('rs-unidades')?.value)||0;
  const precioRaw   = parseFloat(document.getElementById('rs-precio-usd')?.value)||0;
  // Si el modo es "Total compra", se convierte a precio por unidad para guardar
  const modoPrecio  = window._rsModoPrecio || 'unitario';
  const precioUSD   = (modoPrecio === 'total' && nuevas > 0) ? precioRaw / nuevas : precioRaw;
  const tasa        = getMontoValue('rs-tasa');
  const envio       = getMontoValue('rs-envio');
  const otros       = getMontoValue('rs-otros');
  const precioV     = getMontoValue('rs-precio-venta');
  const fecha       = document.getElementById('rs-fecha')?.value;
  const notas       = document.getElementById('rs-notas')?.value.trim();
  const billeteraId = document.getElementById('rs-billetera')?.value || '';

  if (!nuevas)      return toast('Ingresa la cantidad de unidades', 'error');
  if (precioUSD<0)  return toast('El precio no puede ser negativo', 'error');
  if (!fecha)       return toast('La fecha es obligatoria', 'error');

  const idx = STATE.db.inversiones.findIndex(i=>i.id===invId);
  if (idx === -1) return toast('Inversión no encontrada', 'error');

  const inv = STATE.db.inversiones[idx];
  const inversionNueva = (precioUSD * tasa * nuevas) + envio + otros;

  // Billetera obligatoria solo si hay un monto real que descontar (permite
  // registrar renovaciones con costo USD 0, ej. muestras o reposiciones gratis)
  if (inversionNueva > 0 && !billeteraId) {
    const sel = document.getElementById('rs-billetera');
    if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(()=>sel.style.border='',2000); }
    return toast('Debes seleccionar de qué billetera sale el dinero', 'error');
  }

  // Validar saldo suficiente (solo si hay monto a descontar)
  if (inversionNueva > 0 && billeteraId) {
    const saldo = saldoBilletera(billeteraId);
    if (saldo < inversionNueva) {
      const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
      return toast(`Saldo insuficiente en ${bill?.nombre||'billetera'}. Disponible: ${fmt(saldo)} — Necesario: ${fmtCOP(inversionNueva)}`, 'error');
    }
  }

  // Actualizar inversión: sumar unidades pedidas (costos se leen de renovaciones[] en calcInversion).
  // Importante: las unidades NUEVAS quedan como "pendientes por llegar" —
  // no se suman a "en bodega" automáticamente. Primero fijamos el punto de
  // partida de "en bodega" (lo que había hasta ahora) para no perder el
  // rastro de lo que ya estaba marcado como llegado.
  const yaEnBodegaAntes = (inv.unidadesEnBodega !== undefined && inv.unidadesEnBodega !== null)
    ? Number(inv.unidadesEnBodega) : Number(inv.unidades || 0);
  inv.unidadesEnBodega = yaEnBodegaAntes;
  // Conservar el precio/tasa del pedido inicial antes de pasar al lote nuevo
  if (inv.precioUSDInicial === undefined && !(inv.renovaciones||[]).length) {
    inv.precioUSDInicial = Number(inv.precioUSD || 0);
    inv.tasaInicial = Number(inv.tasa || 0);
  }
  inv.unidadesIniciales = pedidoInicialInv(inv).unidades;
  inv.unidades    = (inv.unidades || 0) + nuevas;
  if (precioUSD) inv.precioUSD = precioUSD;
  if (tasa) inv.tasa = tasa;
  if (precioV > 0) inv.precioSugerido = precioV;

  // Descontar de billetera (solo si hay monto real) y enlazar el gasto a la
  // renovación (gastoId) para poder sincronizar montos si luego se edita.
  let gastoId = null;
  let bill = null;
  if (inversionNueva > 0 && billeteraId) {
    gastoId = uid();
    bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
    STATE.db.gastos.push({
      id: gastoId, fecha,
      hora: horaActual(),
      monto: Math.round(inversionNueva),
      desc: `Renovación stock: ${inv.nombre}${notas?' — '+notas:''}`,
      cat: 'Inversión',
      billeteraId,
      autoGenerado: true
    });
  }

  // Guardar en historial de renovaciones
  if (!inv.renovaciones) inv.renovaciones = [];
  inv.renovaciones.push({
    id: uid(), fecha, nuevasUnidades: nuevas,
    precioUSD, tasa, envio, otros, inversionNueva,
    billeteraId, notas: notas || '', gastoId
  });

  closeInvModal();
  renderAll();
  await saveDb(['inversiones','gastos']);
  const bn = bill ? ` (de ${bill.nombre})` : '';
  toast(`Pedido registrado: +${nuevas} uds pendientes por llegar${inversionNueva>0?` · ${fmtCOP(inversionNueva)} descontado${bn}`:''} `, 'success');
}

// ─── Editar renovación de stock existente ────────────────────
function encontrarGastoRenovacion(inv, r) {
  if (r.gastoId) {
    const g = STATE.db.gastos.find(x=>x.id===r.gastoId);
    if (g) return g;
  }
  // Compatibilidad con renovaciones creadas antes de guardar gastoId:
  // se busca el gasto auto-generado que coincide en fecha, monto y descripción.
  return STATE.db.gastos.find(g => g.autoGenerado && g.cat==='Inversión' &&
    g.desc && g.desc.startsWith('Renovación stock: '+inv.nombre) &&
    g.fecha === r.fecha && Math.round(g.monto) === Math.round(r.inversionNueva||0));
}

function editarRenovacionStock(renId, invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const r = (inv.renovaciones||[]).find(x=>x.id===renId);
  if (!r) return;
  const p = enriquecerInversion(inv);

  const billeterasOpts = (STATE.db.billeteras||[]).map(b => {
    const s = saldoBilletera(b.id);
    return `<option value="${b.id}" ${b.id===r.billeteraId?'selected':''} style="color:${s>0?'inherit':'var(--red)'}">
      ${BILL_ICONOS[b.tipo]||''} ${b.nombre} — ${fmt(s)}
    </option>`;
  }).join('');

  const avatarImg = p.imagen
    ? `<img src="${p.imagen}" alt="" style="width:100%;height:100%;object-fit:contain;background:var(--bg2);border-radius:10px;" onerror="this.style.display='none'">`
    : `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:1.3rem;font-weight:700;color:var(--accent);background:var(--accent-light);border-radius:10px;">${(p.nombre||'?')[0].toUpperCase()}</div>`;

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:640px;width:100%;max-height:88vh;display:flex;flex-direction:column;">
      <div class="modal-title" style="display:flex;align-items:center;gap:12px;padding:18px 22px;flex-shrink:0;">
        <div style="width:44px;height:44px;flex-shrink:0;aspect-ratio:1;">${avatarImg}</div>
        <div style="min-width:0;">
          <div style="font-size:.98rem;font-weight:700;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Editar renovación de stock</div>
          <div style="font-size:.78rem;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${inv.nombre}</div>
        </div>
        <button onclick="closeInvModal()" style="margin-left:auto;background:none;border:none;font-size:1.1rem;color:var(--muted);cursor:default;flex-shrink:0;">✕</button>
      </div>
      <div class="modal-body-wrap" style="overflow-y:auto;padding:18px 22px;">
        <div class="form-grid" style="grid-template-columns:1fr 1fr 1fr;">
          <div class="form-group"><label>Unidades *</label>
            <input type="number" class="form-control" id="rs-unidades" value="${r.nuevasUnidades}" oninput="calcRenovarPreview()">
          </div>
          <div class="form-group"><label id="rs-precio-label">Precio por unidad (USD)</label>
            <input type="number" class="form-control" id="rs-precio-usd" value="${r.precioUSD||0}" step="0.01" oninput="calcRenovarPreview()">
            <small id="rs-precio-hint" style="color:var(--muted);font-size:.72rem;display:block;margin-top:4px;"></small>
          </div>
          <div class="form-group"><label>Modo de precio</label>
            <div style="display:flex;border:1px solid var(--border);border-radius:7px;overflow:hidden;height:38px;">
              <button type="button" id="rs-modo-unitario" onclick="setModoPrecioRenovar('unitario')" style="flex:1;border:none;font-size:.72rem;font-weight:600;cursor:default;background:#111827;color:#fff;">Por unidad</button>
              <button type="button" id="rs-modo-total" onclick="setModoPrecioRenovar('total')" style="flex:1;border:none;border-left:1px solid var(--border);font-size:.72rem;font-weight:600;cursor:default;background:none;color:var(--muted);">Total compra</button>
            </div>
          </div>
          <div class="form-group"><label>Tasa dólar (COP)</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-tasa" value="${r.tasa||0}" oninput="fmtMontoInput(this);calcRenovarPreview()">
          </div>
          <div class="form-group"><label>Envío (COP)</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-envio" value="${r.envio||0}" oninput="fmtMontoInput(this);calcRenovarPreview()">
          </div>
          <div class="form-group"><label>Otros costos (COP)</label>
            <input type="text" inputmode="numeric" class="form-control" id="rs-otros" value="${r.otros||0}" oninput="fmtMontoInput(this);calcRenovarPreview()">
          </div>
          <div class="form-group" style="grid-column:span 2"><label>Dinero sale de</label>
            <select class="form-control" id="rs-billetera" onchange="calcRenovarPreview()">
              <option value="">— Sin billetera (costo 0) —</option>
              ${billeterasOpts}
            </select>
          </div>
          <div class="form-group"><label>Fecha *</label>
            <input type="date" class="form-control" id="rs-fecha" value="${r.fecha||''}">
          </div>
          <div class="form-group" style="grid-column:1/-1;">
            <div id="rs-bill-aviso" style="display:none;font-size:.78rem;font-weight:600;"></div>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Notas</label>
            <input type="text" class="form-control" id="rs-notas" value="${(r.notas||'').replace(/"/g,'&quot;')}" placeholder="Ej: Segundo pedido Amazon...">
          </div>
        </div>
        <div id="rs-preview" style="margin-top:12px;padding:10px 14px;background:var(--accent-light);border-radius:var(--radius-sm);font-size:.86rem;color:var(--accent2);display:flex;gap:18px;flex-wrap:wrap;">
          <div>Inversión: <strong id="rs-inv-total">—</strong></div>
          <div>Costo unitario: <strong id="rs-inv-unit">—</strong></div>
          <div>Unidades: <strong id="rs-stock-result">—</strong></div>
        </div>
      </div>
      <div class="modal-actions" style="flex-shrink:0;justify-content:space-between;">
        <button class="btn btn-danger" onclick="eliminarRenovacionStock('${renId}','${invId}')">Eliminar</button>
        <div style="display:flex;gap:8px;">
          <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
          <button class="btn btn-success" onclick="confirmarEditarRenovacionStock('${renId}','${invId}')">Guardar cambios</button>
        </div>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  window._rsModoPrecio = 'unitario';
  setTimeout(() => { setModoPrecioRenovar('unitario'); }, 50);
}

async function confirmarEditarRenovacionStock(renId, invId) {
  const nuevas      = parseInt(document.getElementById('rs-unidades')?.value)||0;
  const precioRaw   = parseFloat(document.getElementById('rs-precio-usd')?.value)||0;
  const modoPrecio  = window._rsModoPrecio || 'unitario';
  const precioUSD   = (modoPrecio === 'total' && nuevas > 0) ? precioRaw / nuevas : precioRaw;
  const tasa        = getMontoValue('rs-tasa');
  const envio       = getMontoValue('rs-envio');
  const otros       = getMontoValue('rs-otros');
  const fecha       = document.getElementById('rs-fecha')?.value;
  const notas       = document.getElementById('rs-notas')?.value.trim();
  const billeteraId = document.getElementById('rs-billetera')?.value || '';

  if (!nuevas)     return toast('Ingresa la cantidad de unidades', 'error');
  if (precioUSD<0) return toast('El precio no puede ser negativo', 'error');
  if (!fecha)      return toast('La fecha es obligatoria', 'error');

  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return toast('Inversión no encontrada', 'error');
  const r = (inv.renovaciones||[]).find(x=>x.id===renId);
  if (!r) return toast('Renovación no encontrada', 'error');

  const inversionNueva = (precioUSD * tasa * nuevas) + envio + otros;

  if (inversionNueva > 0 && !billeteraId) {
    const sel = document.getElementById('rs-billetera');
    if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(()=>sel.style.border='',2000); }
    return toast('Debes seleccionar de qué billetera sale el dinero', 'error');
  }

  const gastoVinculado = encontrarGastoRenovacion(inv, r);

  if (inversionNueva > 0 && billeteraId) {
    // Si el gasto ya estaba descontado de la misma billetera, ese monto se
    // "devuelve" antes de validar, para no bloquear por saldo insuficiente
    // cuando en realidad solo se está ajustando el mismo movimiento.
    const yaDescontadoDeEstaBilletera = (gastoVinculado && gastoVinculado.billeteraId === billeteraId) ? Number(gastoVinculado.monto||0) : 0;
    const saldoDisponible = saldoBilletera(billeteraId) + yaDescontadoDeEstaBilletera;
    if (saldoDisponible < inversionNueva) {
      const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
      return toast(`Saldo insuficiente en ${bill?.nombre||'billetera'}. Disponible: ${fmt(saldoDisponible)} — Necesario: ${fmtCOP(inversionNueva)}`, 'error');
    }
  }

  // Ajustar unidades totales pedidas por el delta entre el valor anterior y el nuevo
  const deltaUnidades = nuevas - Number(r.nuevasUnidades||0);
  inv.unidades = Math.max(0, Number(inv.unidades||0) + deltaUnidades);

  r.nuevasUnidades = nuevas;
  r.precioUSD = precioUSD;
  r.tasa = tasa;
  r.envio = envio;
  r.otros = otros;
  r.inversionNueva = inversionNueva;
  r.fecha = fecha;
  r.notas = notas || '';
  r.billeteraId = billeteraId;

  // Sincronizar (o crear) el movimiento de gasto vinculado a esta renovación
  if (inversionNueva > 0 && billeteraId) {
    if (gastoVinculado) {
      gastoVinculado.monto = Math.round(inversionNueva);
      gastoVinculado.fecha = fecha;
      gastoVinculado.billeteraId = billeteraId;
      gastoVinculado.desc = `Renovación stock: ${inv.nombre}${notas?' — '+notas:''}`;
      r.gastoId = gastoVinculado.id;
    } else {
      const gastoId = uid();
      STATE.db.gastos.push({
        id: gastoId, fecha,
        hora: horaActual(),
        monto: Math.round(inversionNueva),
        desc: `Renovación stock: ${inv.nombre}${notas?' — '+notas:''}`,
        cat: 'Inversión',
        billeteraId,
        autoGenerado: true
      });
      r.gastoId = gastoId;
    }
  } else if (gastoVinculado) {
    // El costo quedó en 0 o sin billetera: se elimina el movimiento de dinero asociado
    STATE.db.gastos = STATE.db.gastos.filter(g=>g.id!==gastoVinculado.id);
    r.gastoId = null;
  }

  closeInvModal();
  renderDetalleInv(invId);
  await saveDb(['inversiones','gastos']);
  toast('Renovación actualizada', 'success');
}

async function eliminarRenovacionStock(renId, invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const r = (inv.renovaciones||[]).find(x=>x.id===renId);
  if (!r) return;
  const confirma = await appConfirm(
    'Eliminar renovación de stock',
    `¿Seguro que quieres eliminar esta renovación de +${fmtNum(r.nuevasUnidades)} unidades? Esto también revertirá el movimiento de dinero asociado, si existe.`,
    { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' }
  );
  if (!confirma) return;

  inv.unidades = Math.max(0, Number(inv.unidades||0) - Number(r.nuevasUnidades||0));

  const gastoVinculado = encontrarGastoRenovacion(inv, r);
  if (gastoVinculado) STATE.db.gastos = STATE.db.gastos.filter(g=>g.id!==gastoVinculado.id);

  inv.renovaciones = (inv.renovaciones||[]).filter(x=>x.id!==renId);

  closeInvModal();
  renderDetalleInv(invId);
  await saveDb(['inversiones','gastos']);
  toast('Renovación eliminada', 'info');
}

// ═══════════════════════════════════════════════════════════════
// SEGUIMIENTO DE LLEGADAS A BODEGA
// Un pedido no llega todo de una vez — puede llegar en varias tandas
// (ej. cada 10 días). Este modal permite ir registrando cuántas unidades
// llegaron físicamente cada vez, sin perder de vista cuántas faltan.
// ═══════════════════════════════════════════════════════════════
function openModalLlegadaBodega(invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const p = enriquecerInversion(inv);

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:460px;width:100%;">
      <div class="modal-title" style="display:flex;align-items:center;gap:10px;">
        <span style="flex:1;">Llegó a bodega — ${inv.nombre}</span>
        <button onclick="closeInvModal()" style="background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;flex-shrink:0;">✕</button>
      </div>
      <div class="modal-body-wrap" style="display:flex;flex-direction:column;gap:18px;">
        <div style="background:var(--bg2);border-radius:var(--radius-sm);padding:14px 16px;font-size:.85rem;color:var(--muted);display:flex;flex-direction:column;gap:8px;">
          <span>Pedidas en total: <strong style="color:var(--text)">${fmtNum(p.unidadesPedidas)} uds</strong></span>
          <span>Ya en bodega: <strong style="color:var(--text)">${fmtNum(p.unidadesLlegadas)} uds</strong></span>
          <span>Faltan por llegar: <strong style="color:${p.unidadesPendientesLlegar>0?'#b45309':'var(--green)'}">${fmtNum(p.unidadesPendientesLlegar)} uds</strong></span>
        </div>
        <div class="form-group">
          <label>¿Cuántas unidades llegaron ahora? *</label>
          <input type="number" class="form-control" id="lb-cantidad" placeholder="Ej: 5" max="${p.unidadesPendientesLlegar}" oninput="calcLlegadaPreview(${p.unidadesPendientesLlegar})" autofocus>
          <div id="lb-preview" style="font-size:.8rem;min-height:16px;margin-top:2px;"></div>
        </div>
        <div class="form-group">
          <label>Notas (opcional)</label>
          <input type="text" class="form-control" id="lb-notas" placeholder="Ej: Segundo envío del pedido...">
        </div>
        <small style="color:var(--muted);font-size:.72rem;display:block;">Se guarda con la fecha y hora de este momento.</small>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-success" onclick="confirmarLlegadaBodega('${invId}', ${p.unidadesPendientesLlegar})">Registrar llegada</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  if (p.unidadesPendientesLlegar === 0) {
    setTimeout(() => toast('Ya no hay unidades pendientes por llegar de este producto', 'info'), 150);
  }
}

function calcLlegadaPreview(maxPendiente) {
  const cant = parseInt(document.getElementById('lb-cantidad')?.value) || 0;
  const el = document.getElementById('lb-preview');
  if (!el) return;
  if (cant > maxPendiente) {
    el.style.color = 'var(--red)';
    el.textContent = `Solo faltan ${fmtNum(maxPendiente)} uds por llegar — no puedes registrar más que eso.`;
  } else if (cant > 0) {
    el.style.color = 'var(--muted)';
    el.textContent = `Quedarán ${fmtNum(maxPendiente - cant)} uds pendientes después de este registro.`;
  } else {
    el.textContent = '';
  }
}

async function confirmarLlegadaBodega(invId, maxPendiente) {
  const cantidad = parseInt(document.getElementById('lb-cantidad')?.value) || 0;
  const notas    = document.getElementById('lb-notas')?.value.trim() || '';
  // Fecha y hora exactas del momento en que se registra la llegada (no editable)
  const fecha    = fechaHoy();
  const hora     = horaActual();

  if (!cantidad) return toast('Ingresa cuántas unidades llegaron', 'error');
  if (cantidad > maxPendiente) return toast(`Solo faltan ${fmtNum(maxPendiente)} unidades por llegar`, 'error');

  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return toast('Inversión no encontrada', 'error');

  const actualEnBodega = (inv.unidadesEnBodega !== undefined && inv.unidadesEnBodega !== null)
    ? Number(inv.unidadesEnBodega) : Number(inv.unidades || 0);
  inv.unidadesEnBodega = actualEnBodega + cantidad;

  if (!inv.llegadasBodega) inv.llegadasBodega = [];
  inv.llegadasBodega.push({ id: uid(), fecha, hora, cantidad, notas });

  closeInvModal();
  renderAll();
  await saveDb(['inversiones']);
  toast(`Llegada registrada: +${cantidad} uds en bodega`, 'success');
}

// ─── Editar una llegada a bodega ya registrada ─────────────────
// Al cambiar la cantidad se ajusta también lo que hay en bodega (la diferencia),
// sin poder pasar de lo pedido ni bajar de lo que ya se despachó.
function editarLlegadaBodega(invId, idx) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const l = inv?.llegadasBodega?.[idx];
  if (!inv || !l) return;
  const p = enriquecerInversion(inv);
  const maxCant = Number(l.cantidad||0) + p.unidadesPendientesLlegar;
  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title" style="display:flex;align-items:center;gap:10px;">
        <span style="flex:1;">Editar llegada — ${escAttr(inv.nombre)}</span>
        <button onclick="closeInvModal()" style="background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;flex-shrink:0;">✕</button>
      </div>
      <div class="modal-body-wrap" style="display:flex;flex-direction:column;gap:14px;">
        <div style="background:var(--bg2);border-radius:var(--radius-sm);padding:12px 14px;font-size:.82rem;color:var(--muted);">
          Puedes registrar hasta <strong style="color:var(--text)">${fmtNum(maxCant)} uds</strong> en esta llegada (lo que ya tenía + lo que falta por llegar).
        </div>
        <div class="form-grid">
          <div class="form-group"><label>Fecha *</label><input type="date" class="form-control" id="elb-fecha" value="${l.fecha||''}"></div>
          <div class="form-group"><label>Hora</label><input type="text" class="form-control" id="elb-hora" value="${escAttr(l.hora||'')}" placeholder="Ej: 03:15 p. m."></div>
          <div class="form-group"><label>Unidades *</label><input type="number" class="form-control" id="elb-cantidad" min="1" max="${maxCant}" value="${l.cantidad||''}"></div>
          <div class="form-group"><label>Notas</label><input type="text" class="form-control" id="elb-notas" value="${escAttr(l.notas||'')}"></div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-primary" onclick="confirmarEditarLlegadaBodega('${invId}', ${idx}, ${maxCant})">Guardar cambios</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
}

async function confirmarEditarLlegadaBodega(invId, idx, maxCant) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  const l = inv?.llegadasBodega?.[idx];
  if (!inv || !l) return toast('Llegada no encontrada', 'error');
  const fecha = document.getElementById('elb-fecha')?.value;
  const hora = document.getElementById('elb-hora')?.value.trim() || '';
  const cantidad = parseInt(document.getElementById('elb-cantidad')?.value) || 0;
  const notas = document.getElementById('elb-notas')?.value.trim() || '';
  if (!fecha) return toast('La fecha es obligatoria', 'error');
  if (cantidad < 1) return toast('Las unidades deben ser mayores a 0', 'error');
  if (cantidad > maxCant) return toast(`Máximo ${fmtNum(maxCant)} uds para esta llegada`, 'error');

  const p = enriquecerInversion(inv);
  const diff = cantidad - Number(l.cantidad||0);
  const nuevoEnBodega = p.unidadesLlegadas + diff;
  const despachadas = p.unidadesVendidas - p.unidadesPendientesDespacho;
  if (nuevoEnBodega < despachadas) {
    return toast(`No puedes bajar de ${fmtNum(despachadas)} uds en bodega: ya despachaste esa cantidad`, 'error');
  }
  inv.unidadesEnBodega = nuevoEnBodega;
  Object.assign(l, { fecha, hora, cantidad, notas });

  closeInvModal();
  const panel = document.getElementById('inv-tab-panel');
  if (STATE.currentPage === 'detalle-inv' && STATE.navParam === invId && panel && actualizarDetalleInvEnSitio(invId)) {
    panel.innerHTML = renderInvTabContenidoHTML(enriquecerInversion(inv), invId, window._invActiveTab || 'llegadas');
    ajustarAlturasInversiones();
  } else {
    renderAll();
  }
  await saveDb(['inversiones']);
  toast('Llegada actualizada', 'success');
}

// ── Corrección para inversiones que ya venías manejando antes de este
// seguimiento de llegadas: marca de una vez todo lo pedido como recibido,
// sin tener que ir registrando llegada por llegada. ──
async function marcarTodoRecibido(invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const pedidas = Number(inv.unidades||0);
  const confirma = await appConfirm(
    'Marcar todo como recibido',
    `¿Confirmas que ya tienes en bodega las ${fmtNum(pedidas)} unidades pedidas de "${inv.nombre}"?\n\nÚsalo para corregir productos que ya manejabas antes de activar este seguimiento — de aquí en adelante, cada compra o renovación nueva sí quedará pendiente hasta que registres su llegada.`,
    { tipo: 'info', textoConfirmar: 'Sí, ya llegó todo', textoCancelar: 'Cancelar' }
  );
  if (!confirma) return;
  inv.unidadesEnBodega = pedidas;
  renderAll();
  await saveDb(['inversiones']);
  toast('Inventario corregido: todo marcado como recibido', 'success');
}

// ─── These old single-file functions kept for backward compat ──
function saveInversion() { openModalNuevaInversion(); }
function openActualizarInversion() {}
function actualizarInversion() {}

// ─── Gasto adicional de inversión ────────────────────────────
function openModalGastoAdicionalInv(invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const ymd = fechaHoy();

  const billeterasOpts = (STATE.db.billeteras||[]).map(b => {
    const s = saldoBilletera(b.id);
    return `<option value="${b.id}" style="color:${s>0?'inherit':'var(--red)'}">
      ${BILL_ICONOS[b.tipo]||''} ${b.nombre} — ${fmt(s)}
    </option>`;
  }).join('');

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title">Gasto adicional — ${inv.nombre}
        <button onclick="closeInvModal()" style="float:right;background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap">
        <p style="color:var(--muted);font-size:.85rem;margin-bottom:16px;">
          Registra cualquier gasto relacionado con esta inversión: publicidad, empaque, envío local, comisiones, etc.
        </p>
        <div class="form-grid">
          <div class="form-group"><label>Fecha *</label>
            <input type="date" class="form-control" id="ga-fecha" value="${ymd}">
          </div>
          <div class="form-group"><label>Monto (COP) *</label>
            <input type="text" inputmode="numeric" class="form-control" id="ga-monto" placeholder="0" oninput="fmtMontoInput(this);calcGastoAdicPreview()">
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Motivo</label>
            <select class="form-control" id="ga-motivo">
              <option value="Otro">Otro</option>
              <option value="Envío">Envío (se suma al total de Envíos)</option>
              <option value="Publicidad">Publicidad</option>
              <option value="Empaque">Empaque</option>
              <option value="Comisión">Comisión</option>
            </select>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Concepto / Detalle *</label>
            <input type="text" class="form-control" id="ga-desc" placeholder="Ej: Publicidad Meta, empaque, envío local...">
          </div>
          <div class="form-group" style="grid-column:1/-1">
            <label> Dinero sale de *</label>
            <select class="form-control" id="ga-billetera" onchange="calcGastoAdicPreview()">
              <option value="">— Selecciona billetera (obligatorio) —</option>
              ${billeterasOpts}
            </select>
            <div id="ga-bill-aviso" style="display:none;margin-top:5px;font-size:.78rem;font-weight:600;"></div>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Notas adicionales</label>
            <input type="text" class="form-control" id="ga-notas" placeholder="Observaciones opcionales...">
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-danger" onclick="confirmarGastoAdicionalInv('${invId}')"> Registrar gasto</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
}

function calcGastoAdicPreview() {
  const monto   = getMontoValue('ga-monto');
  const billSel = document.getElementById('ga-billetera');
  const aviso   = document.getElementById('ga-bill-aviso');
  if (!billSel || !aviso) return;
  if (billSel.value && monto > 0) {
    const saldo = saldoBilletera(billSel.value);
    if (saldo < monto) {
      aviso.style.display = '';
      aviso.style.color   = 'var(--red)';
      aviso.textContent   = `Saldo insuficiente. Disponible: ${fmt(saldo)} — Necesario: ${fmt(monto)}`;
    } else {
      aviso.style.display = '';
      aviso.style.color   = 'var(--green)';
      aviso.textContent   = `Saldo suficiente. Quedarán ${fmt(saldo - monto)} tras el gasto`;
    }
  } else {
    aviso.style.display = 'none';
  }
}

async function confirmarGastoAdicionalInv(invId) {
  const fecha       = document.getElementById('ga-fecha')?.value;
  const monto       = getMontoValue('ga-monto');
  const motivo      = document.getElementById('ga-motivo')?.value || 'Otro';
  const desc        = document.getElementById('ga-desc')?.value.trim();
  const billeteraId = document.getElementById('ga-billetera')?.value || '';
  const notas       = document.getElementById('ga-notas')?.value.trim();

  if (!fecha)  return toast('La fecha es obligatoria', 'error');
  if (!monto)  return toast('El monto debe ser mayor a 0', 'error');
  if (!desc)   return toast('El concepto es obligatorio', 'error');
  if (!billeteraId) {
    const sel = document.getElementById('ga-billetera');
    if (sel) { sel.style.border='2px solid var(--red)'; setTimeout(()=>sel.style.border='',2000); }
    return toast('Debes seleccionar de qué billetera sale el dinero', 'error');
  }

  const saldo = saldoBilletera(billeteraId);
  if (saldo < monto) {
    const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
    return toast(`Saldo insuficiente en ${bill?.nombre||'billetera'}. Disponible: ${fmt(saldo)}`, 'error');
  }

  const idx = STATE.db.inversiones.findIndex(i=>i.id===invId);
  if (idx === -1) return toast('Inversión no encontrada', 'error');
  const inv = STATE.db.inversiones[idx];

  // Guardar en historial de gastos adicionales de la inversión
  if (!inv.gastosAdicionales) inv.gastosAdicionales = [];
  const gastoId = uid();
  inv.gastosAdicionales.push({ id: gastoId, fecha, monto, motivo, desc, billeteraId, notas: notas||'', hora: horaActual() });

  // Registrar como gasto real (descuenta de billetera)
  const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
  STATE.db.gastos.push({
    id: uid(), fecha,
    hora: horaActual(),
    monto: Math.round(monto),
    desc: `Gasto inv. [${inv.nombre}]: ${desc}`,
    cat: 'Inversión',
    billeteraId,
    autoGenerado: true,
    invGastoId: gastoId
  });

  closeInvModal();
  renderDetalleInv(invId);
  await saveDb(['inversiones','gastos']);
  const bn = bill ? ` (de ${bill.nombre})` : '';
  toast(`Gasto registrado${bn}: ${fmt(monto)} `, 'success');
}

async function eliminarGastoAdicionalInv(gastoId, invId) {
  if (!await appConfirm('Eliminar gasto adicional', '¿Seguro que quieres eliminar este gasto adicional de la inversión?', { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' })) return;
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv || !inv.gastosAdicionales) return;
  inv.gastosAdicionales = inv.gastosAdicionales.filter(g=>g.id!==gastoId);
  // También eliminar el gasto real vinculado
  STATE.db.gastos = STATE.db.gastos.filter(g=>g.invGastoId!==gastoId);
  renderDetalleInv(invId);
  await saveDb(['inversiones','gastos']);
  toast('Gasto eliminado', 'info');
}

function editarGastoAdicionalInv(gastoId, invId) {
  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return;
  const g = (inv.gastosAdicionales||[]).find(x=>x.id===gastoId);
  if (!g) return;

  const billeterasOpts = (STATE.db.billeteras||[]).map(b => {
    const s = saldoBilletera(b.id);
    return `<option value="${b.id}" ${b.id===g.billeteraId?'selected':''} style="color:${s>0?'inherit':'var(--red)'}">
      ${BILL_ICONOS[b.tipo]||''} ${b.nombre} — ${fmt(s)}
    </option>`;
  }).join('');

  const overlay = document.getElementById('modal-inv-form-overlay');
  overlay.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title">Editar gasto adicional — ${inv.nombre}
        <button onclick="closeInvModal()" style="float:right;background:none;border:none;font-size:1rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap">
        <div class="form-grid">
          <div class="form-group"><label>Fecha *</label>
            <input type="date" class="form-control" id="ga-fecha" value="${g.fecha||''}">
          </div>
          <div class="form-group"><label>Monto (COP) *</label>
            <input type="text" inputmode="numeric" class="form-control" id="ga-monto" value="${g.monto||0}" oninput="fmtMontoInput(this);calcGastoAdicPreview()">
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Motivo</label>
            <select class="form-control" id="ga-motivo">
              <option value="Otro" ${(!g.motivo||g.motivo==='Otro')?'selected':''}>Otro</option>
              <option value="Envío" ${g.motivo==='Envío'?'selected':''}>Envío (se suma al total de Envíos)</option>
              <option value="Publicidad" ${g.motivo==='Publicidad'?'selected':''}>Publicidad</option>
              <option value="Empaque" ${g.motivo==='Empaque'?'selected':''}>Empaque</option>
              <option value="Comisión" ${g.motivo==='Comisión'?'selected':''}>Comisión</option>
            </select>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Concepto / Detalle *</label>
            <input type="text" class="form-control" id="ga-desc" value="${(g.desc||'').replace(/"/g,'&quot;')}" placeholder="Ej: Publicidad Meta, empaque, envío local...">
          </div>
          <div class="form-group" style="grid-column:1/-1">
            <label>Dinero sale de *</label>
            <select class="form-control" id="ga-billetera" onchange="calcGastoAdicPreview()">
              <option value="">— Selecciona billetera (obligatorio) —</option>
              ${billeterasOpts}
            </select>
            <div id="ga-bill-aviso" style="display:none;margin-top:5px;font-size:.78rem;font-weight:600;"></div>
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Notas adicionales</label>
            <input type="text" class="form-control" id="ga-notas" value="${(g.notas||'').replace(/"/g,'&quot;')}" placeholder="Observaciones opcionales...">
          </div>
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-success" onclick="confirmarEditarGastoAdicionalInv('${gastoId}','${invId}')">Guardar cambios</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  setTimeout(calcGastoAdicPreview, 50);
}

async function confirmarEditarGastoAdicionalInv(gastoId, invId) {
  const fecha       = document.getElementById('ga-fecha')?.value;
  const monto       = getMontoValue('ga-monto');
  const motivo      = document.getElementById('ga-motivo')?.value || 'Otro';
  const desc        = document.getElementById('ga-desc')?.value.trim();
  const billeteraId = document.getElementById('ga-billetera')?.value || '';
  const notas       = document.getElementById('ga-notas')?.value.trim();

  if (!fecha)  return toast('La fecha es obligatoria', 'error');
  if (!monto)  return toast('El monto debe ser mayor a 0', 'error');
  if (!desc)   return toast('El concepto es obligatorio', 'error');
  if (!billeteraId) {
    const sel = document.getElementById('ga-billetera');
    if (sel) { sel.style.border='2px solid var(--red)'; setTimeout(()=>sel.style.border='',2000); }
    return toast('Debes seleccionar de qué billetera sale el dinero', 'error');
  }

  const inv = STATE.db.inversiones.find(i=>i.id===invId);
  if (!inv) return toast('Inversión no encontrada', 'error');
  const g = (inv.gastosAdicionales||[]).find(x=>x.id===gastoId);
  if (!g) return toast('Gasto no encontrado', 'error');

  // Si se mantiene la misma billetera, se "devuelve" el monto anterior antes de validar
  const saldoDisponible = saldoBilletera(billeteraId) + (billeteraId === g.billeteraId ? Number(g.monto||0) : 0);
  if (saldoDisponible < monto) {
    const bill = STATE.db.billeteras?.find(b=>b.id===billeteraId);
    return toast(`Saldo insuficiente en ${bill?.nombre||'billetera'}. Disponible: ${fmt(saldoDisponible)}`, 'error');
  }

  g.fecha = fecha; g.monto = monto; g.motivo = motivo; g.desc = desc; g.billeteraId = billeteraId; g.notas = notas || '';

  const gastoReal = STATE.db.gastos.find(x=>x.invGastoId===gastoId);
  if (gastoReal) {
    gastoReal.fecha = fecha;
    gastoReal.monto = Math.round(monto);
    gastoReal.desc = `Gasto inv. [${inv.nombre}]: ${desc}`;
    gastoReal.billeteraId = billeteraId;
  }

  closeInvModal();
  renderDetalleInv(invId);
  await saveDb(['inversiones','gastos']);
  toast('Gasto adicional actualizado', 'success');
}

/* ============================================================
   EXPORT
   ============================================================ */
/* ============================================================
   BILLETERAS — Dónde está tu dinero
   ============================================================ */

const BILL_ICONOS = {
  'Nequi':'N','Bancolombia':'BC','Efectivo':'$','Daviplata':'D',
  'Banco':'B','BBVA':'BB','Ahorro':'A','PayPal':'PP','Otro':'+'
};
const BILL_COLORS = {
  'Nequi':'var(--purple)','Bancolombia':'var(--yellow)','Efectivo':'var(--green)',
  'Daviplata':'var(--red)','Banco':'var(--accent)','BBVA':'var(--accent)',
  'Ahorro':'var(--teal)','PayPal':'var(--accent)','Otro':'var(--muted)'
};

function getBilleteras() { return STATE.db.billeteras || []; }

function saldoBilletera(id) {
  const b = getBilleteras().find(b => b.id === id);
  if (!b) return 0;
  let saldo = Number(b.saldoInicial || 0);
  // Incluir TODOS los ingresos y gastos (incluyendo transferencias antiguas del sistema viejo)
  saldo += STATE.db.ingresos.filter(i => i.billeteraId === id).reduce((a,i)=>a+Number(i.monto),0);
  saldo -= STATE.db.gastos.filter(g => g.billeteraId === id).reduce((a,g)=>a+Number(g.monto),0);
  // Transferencias nuevas (colección separada) — solo las que NO tienen ya un ingreso/gasto equivalente
  const transfs = (STATE.db.transferencias || []).filter(t => !t.legado);
  saldo -= transfs.filter(t => t.origenId === id).reduce((a,t)=>a+Number(t.monto),0);
  saldo += transfs.filter(t => t.destinoId === id).reduce((a,t)=>a+Number(t.monto),0);
  return saldo;
}

function openModalBilletera(id=null) {
  const b = id ? getBilleteras().find(b=>b.id===id) : null;
  const tipos = ['Nequi','Efectivo','Bancolombia','Daviplata','Banco','BBVA','Ahorro','PayPal','Otro'];

  // Usar modal estándar
  let mo = document.getElementById('modal-billetera');
  if (!mo) {
    mo = document.createElement('div');
    mo.className = 'modal-overlay';
    mo.id = 'modal-billetera';
    document.body.appendChild(mo);
  }

  mo.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title" style="display:flex;align-items:center;gap:10px;padding:20px 24px;">
        <div style="width:36px;height:36px;background:#111827;border-radius:10px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>
        </div>
        <div>
          <div style="font-size:1rem;font-weight:700;color:var(--text);">${b?'Editar billetera':'Nueva billetera'}</div>
          <div style="font-size:.75rem;color:var(--muted);">${b?'Modifica los datos de tu cuenta':'Registra una cuenta o método de pago'}</div>
        </div>
        <button onclick="closeModal('modal-billetera')" style="margin-left:auto;background:none;border:none;font-size:1.2rem;color:var(--muted);cursor:default;">✕</button>
      </div>
      <div class="modal-body-wrap" style="padding:20px 24px;display:flex;flex-direction:column;gap:12px;">
        <div class="form-group">
          <label>Nombre *</label>
          <input type="text" class="form-control" id="fb-nombre" value="${b?.nombre||''}" placeholder="Ej: Nequi personal, Efectivo..." style="height:44px;width:100%;">
        </div>
        <div class="form-group">
          <label>Tipo</label>
          <select class="form-control" id="fb-tipo" style="height:44px;width:100%;">
            ${tipos.map(t=>`<option value="${t}" ${(b?.tipo||'Otro')===t?'selected':''}>${t}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label>Color</label>
          <select class="form-control" id="fb-color" style="height:44px;width:100%;">
            <option value="var(--accent)" ${(!b?.color||b?.color==='var(--accent)')?'selected':''}>Azul</option>
            <option value="var(--green)"  ${b?.color==='var(--green)'?'selected':''}>Verde</option>
            <option value="var(--purple)" ${b?.color==='var(--purple)'?'selected':''}>Morado</option>
            <option value="var(--red)"    ${b?.color==='var(--red)'?'selected':''}>Rojo</option>
            <option value="var(--yellow)" ${b?.color==='var(--yellow)'?'selected':''}>Amarillo</option>
            <option value="var(--teal)"   ${b?.color==='var(--teal)'?'selected':''}>Teal</option>
            <option value="var(--orange)" ${b?.color==='var(--orange)'?'selected':''}>Naranja</option>
          </select>
        </div>
        <div class="form-group">
          <label>Saldo inicial (COP)</label>
          <input type="text" inputmode="numeric" class="form-control" id="fb-saldo" value="${b?.saldoInicial||0}" placeholder="0" style="height:44px;width:100%;" oninput="fmtMontoInput(this)">
          <small style="color:var(--muted);font-size:.72rem;">Cuánto tienes actualmente en esta cuenta</small>
        </div>
        <label style="display:flex;align-items:center;gap:10px;cursor:default;padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--bg2);">
          <input type="checkbox" id="fb-cobra4x1000" ${b?.cobra4x1000?'checked':''} style="width:18px;height:18px;accent-color:var(--accent);cursor:default;flex-shrink:0;">
          <div>
            <div style="font-weight:600;font-size:.88rem;">Cobra 4x1000 (GMF)</div>
            <div style="font-size:.72rem;color:var(--muted);margin-top:2px;">Para cuentas bancarias. El impuesto se registra automáticamente en cada retiro.</div>
          </div>
        </label>
      </div>
      <div class="modal-actions" style="padding:16px 24px;gap:10px;">
        <button class="btn btn-ghost" onclick="closeModal('modal-billetera')" style="flex:1;">Cancelar</button>
        <button onclick="guardarBilletera('${id||''}')" style="flex:2;background:#111827;color:#fff;border:none;border-radius:var(--radius-sm);padding:12px;font-size:.92rem;font-weight:700;cursor:default;">
          ${b?'Guardar cambios':'Crear billetera'}
        </button>
      </div>
    </div>`;
  mo.classList.add('open');
}

async function guardarBilletera(id='') {
  const cobra4x1000 = document.getElementById('fb-cobra4x1000')?.checked || false;
  const nombre = document.getElementById('fb-nombre')?.value.trim();
  const tipo   = document.getElementById('fb-tipo')?.value;
  const saldo  = getMontoValue('fb-saldo');
  const color  = document.getElementById('fb-color')?.value;

  if (!nombre) return toast('El nombre es obligatorio', 'error');

  if (id) {
    const idx = STATE.db.billeteras.findIndex(b=>b.id===id);
    if (idx !== -1) STATE.db.billeteras[idx] = { ...STATE.db.billeteras[idx], nombre, tipo, saldoInicial: saldo, color, cobra4x1000 };
    toast('Billetera actualizada', 'success');
  } else {
    STATE.db.billeteras.push({ id: uid(), nombre, tipo, saldoInicial: saldo, color, cobra4x1000 });
    
    toast('Billetera creada', 'success');
  }
  closeModal('modal-billetera');
  renderBilleteras();
  populateBilleteraSelects();
  await saveDb(['billeteras']);
  
}

async function deleteBilletera(id) {
  const b = getBilleteras().find(b=>b.id===id);
  if (!b) return;
  pedirPinParaAccion(`Eliminar "${b.nombre}"`, async () => {
    STATE.db.billeteras = STATE.db.billeteras.filter(x=>x.id!==id);
    renderBilleteras();
    populateBilleteraSelects();
    await saveDb(['billeteras']);
    toast('Billetera eliminada', 'info');
  });
}

// ─── Transferencia entre billeteras ──────────────────────────
function openModalTransferencia() {
  const list = getBilleteras();
  if (list.length < 2) {
    return toast('Necesitas al menos 2 billeteras para transferir', 'error');
  }

  // Poblar selects
  ['tr-origen','tr-destino'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = `<option value="">— Selecciona ${id==='tr-origen'?'origen':'destino'} —</option>`;
    list.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldoBilletera(b.id));
      sel.appendChild(opt);
    });
  });

  // Fecha por defecto = hoy
  const fechaEl = document.getElementById('tr-fecha');
  if (fechaEl) fechaEl.value = fechaHoy();

  // Limpiar campos
  const montoEl = document.getElementById('tr-monto');
  const descEl  = document.getElementById('tr-desc');
  if (montoEl) montoEl.value = '';
  if (descEl)  descEl.value  = '';
  document.getElementById('tr-saldo-origen').textContent = '';
  document.getElementById('tr-saldo-post').style.display = 'none';

  // Listener origen para mostrar saldo disponible
  const origenSel = document.getElementById('tr-origen');
  origenSel.onchange = () => {
    const id = origenSel.value;
    const saldoEl = document.getElementById('tr-saldo-origen');
    if (id) {
      const s = saldoBilletera(id);
      saldoEl.textContent = 'Saldo disponible: ' + fmt(s);
      saldoEl.style.color = s > 0 ? 'var(--green)' : 'var(--red)';
    } else {
      saldoEl.textContent = '';
    }
    onTrMontoChange();
  };

  openModal('modal-transferencia');
}

function onTrMontoChange() {
  const origenId = document.getElementById('tr-origen')?.value;
  const monto    = getMontoValue('tr-monto');
  const postEl   = document.getElementById('tr-saldo-post');
  if (!postEl) return;
  if (origenId && monto > 0) {
    const saldoActual = saldoBilletera(origenId);
    const saldoPost   = saldoActual - monto;
    postEl.style.display = '';
    postEl.innerHTML = `Saldo restante en origen: <strong style="color:${saldoPost>=0?'var(--green)':'var(--red)'}">${fmt(saldoPost)}</strong>`;
  } else {
    postEl.style.display = 'none';
  }
}

function openModalTransferenciaDesde(billId) {
  openModalTransferencia();
  // Pre-seleccionar origen
  setTimeout(() => {
    const sel = document.getElementById('tr-origen');
    if (sel) {
      sel.value = billId;
      sel.dispatchEvent(new Event('change'));
    }
  }, 50);
}

async function ejecutarTransferencia() {
  const origenId  = document.getElementById('tr-origen')?.value;
  const destinoId = document.getElementById('tr-destino')?.value;
  const monto     = getMontoValue('tr-monto');
  const fecha     = document.getElementById('tr-fecha')?.value;
  const descExtra = document.getElementById('tr-desc')?.value.trim();

  if (!origenId)  {
    document.getElementById('tr-origen').style.border = '2px solid var(--red)';
    setTimeout(() => document.getElementById('tr-origen').style.border = '', 2000);
    return toast('Selecciona la billetera de origen', 'error');
  }
  if (!destinoId) {
    document.getElementById('tr-destino').style.border = '2px solid var(--red)';
    setTimeout(() => document.getElementById('tr-destino').style.border = '', 2000);
    return toast('Selecciona la billetera de destino', 'error');
  }
  if (origenId === destinoId) return toast('El origen y destino no pueden ser iguales', 'error');
  if (!monto || monto <= 0)  return toast('El monto debe ser mayor a 0', 'error');
  if (!fecha)                return toast('La fecha es obligatoria', 'error');

  const saldoOrigen = saldoBilletera(origenId);
  if (monto > saldoOrigen) {
    return toast(`Saldo insuficiente en origen. Disponible: ${fmt(saldoOrigen)}`, 'error');
  }

  const bOrigen  = getBilleteras().find(b=>b.id===origenId);
  const bDestino = getBilleteras().find(b=>b.id===destinoId);
  const hora     = horaActual();
  const label    = descExtra || `Transferencia ${bOrigen?.nombre} → ${bDestino?.nombre}`;

  // ── Guardar en colección separada "transferencias" ──
  // NO se registra como ingreso ni gasto para no afectar totales
  if (!STATE.db.transferencias) STATE.db.transferencias = [];
  STATE.db.transferencias.push({
    id: uid(), fecha, hora,
    monto,
    desc: label,
    origenId,
    destinoId,
    origenNombre: bOrigen?.nombre || '',
    destinoNombre: bDestino?.nombre || '',
  });

  closeModal('modal-transferencia');
  renderAll();
  await saveDb(['transferencias']);
  toast(`${fmt(monto)} transferido de ${bOrigen?.nombre} a ${bDestino?.nombre}`, 'success');
}

function verMovimientosBilletera(id) {
  const b = getBilleteras().find(b=>b.id===id);
  if (!b) return;

  const transfs = (STATE.db.transferencias||[]).filter(t=>!t.legado);
  const movs = [
    ...STATE.db.ingresos.filter(i=>i.billeteraId===id && i.cat!=='Transferencia').map(i=>({...i,tipo:'ingreso'})),
    ...STATE.db.gastos.filter(g=>g.billeteraId===id && g.cat!=='Transferencia').map(g=>({...g,tipo:'gasto'})),
    ...transfs.filter(t=>t.destinoId===id).map(t=>({
      id:t.id, fecha:t.fecha, hora:t.hora,
      fuente:`↙ Transferencia desde ${t.origenNombre}`,
      monto:t.monto, tipo:'transferencia-entrada'
    })),
    ...transfs.filter(t=>t.origenId===id).map(t=>({
      id:t.id, fecha:t.fecha, hora:t.hora,
      fuente:`↗ Transferencia a ${t.destinoNombre}`,
      monto:t.monto, tipo:'transferencia-salida'
    })),
  ]

  // Calcular saldo acumulado
  let saldoAcc = Number(b.saldoInicial||0);
  // Recorrer en orden cronológico para calcular saldo
  const movsOrden = [...movs].reverse();
  const saldos = [];
  movsOrden.forEach(m => {
    if (m.tipo === 'ingreso') saldoAcc += Number(m.monto);
    else saldoAcc -= Number(m.monto);
    saldos.push(saldoAcc);
  });
  saldos.reverse();

  const sec = document.getElementById('bill-movimientos');
  const title = document.getElementById('bill-mov-title');
  const tbody = document.getElementById('bill-mov-tbody');
  if (!sec) return;



  title.textContent = ` Movimientos — ${b.nombre}`;
  sec.style.display = '';

  if (!movs.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:24px;font-style:italic">Sin movimientos registrados aún</td></tr>';
    sec.scrollIntoView({ behavior:'smooth', block:'nearest' });
    return;
  }

  const esEntrada = m.tipo==='ingreso'||m.tipo==='transferencia-entrada';
  const color = esEntrada ? 'var(--green)' : 'var(--red)';
  const badgeClass = esEntrada ? 'badge-green' : 'badge-red';
  const badgeLabel = m.tipo==='transferencia-entrada' ? '↙ entrada'
                  : m.tipo==='transferencia-salida'  ? '↗ salida'
                  : m.tipo==='ingreso' ? 'Ingreso' : 'Gasto';
  const signo = esEntrada ? '+' : '-';

  tbody.innerHTML = movs.map((m,i) => `
    <tr>
      <td style="white-space:nowrap">${m.fecha||'—'}</td>
      <td style="color:var(--muted);font-size:.8rem;white-space:nowrap">${m.hora||'—'}</td>
      <td>${m.fuente||m.desc||'—'}</td>
      <td><span class="badge ${m.tipo==='ingreso'?'badge-green':'badge-red'}">${m.cat==='Transferencia'?'↺ transferencia':m.tipo}</span></td>
      <td style="color:${m.tipo==='ingreso'?'var(--green)':'var(--red)'};font-weight:600;white-space:nowrap">
        ${m.tipo==='ingreso'?'+':'-'}${fmt(m.monto)}
      </td>
      <td style="font-weight:600;white-space:nowrap;color:${saldos[i]>=0?'var(--text)':'var(--red)'}">${fmt(saldos[i])}</td>
    </tr>`).join('');

  sec.scrollIntoView({ behavior:'smooth', block:'nearest' });
}

// ── Modal Nuevo Ingreso (módulo unificado) ──
function openModalNuevoIngreso() {
  const sel = document.getElementById('mi-billetera');
  const montoEl = document.getElementById('mi-monto');

  if (montoEl) {
    montoEl.value = '';
    // Mantener los puntos de miles mientras se escribe (antes se perdían)
    montoEl.oninput = () => { fmtMontoInput(montoEl); onMiBilleteraChange(); };
  }

  if (sel) {
    sel.innerHTML = '<option value="">— Selecciona billetera —</option>';
    getBilleteras().forEach(b => {
      const o = document.createElement('option');
      o.value = b.id;
      o.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldoBilletera(b.id));
      sel.appendChild(o);
    });
    sel.onchange = () => onMiBilleteraChange();
  }

  if (document.getElementById('mi-fuente')) document.getElementById('mi-fuente').value = '';
  if (document.getElementById('mi-fecha')) document.getElementById('mi-fecha').value = fechaHoy();
  if (document.getElementById('mi-hora')) document.getElementById('mi-hora').value = new Date().toTimeString().slice(0,5);
  if (document.getElementById('mi-saldo-info')) document.getElementById('mi-saldo-info').style.display = 'none';

  openModal('modal-nuevo-ingreso');
}

async function saveIngresoModal() {
  const monto = getMontoValue('mi-monto');
  const fuente = document.getElementById('mi-fuente').value.trim();
  const fecha = document.getElementById('mi-fecha').value;
  const horaInput = document.getElementById('mi-hora')?.value;
  const cat = document.getElementById('mi-cat').value;
  const billeteraId = document.getElementById('mi-billetera').value;
  if (!monto || monto <= 0) return toast('El monto debe ser mayor a 0', 'error');
  if (!fuente) return toast('La descripción es obligatoria', 'error');
  if (!fecha) return toast('La fecha es obligatoria', 'error');

  // Convertir hora de input type=time (HH:MM, 24h) al formato interno de la app
  const hora = horaInput ? horaInputToInterno(horaInput) : horaActual();

  STATE.db.ingresos.push({ id:uid(), fecha, hora, monto, fuente, cat, billeteraId });
  window._lastMovId = STATE.db.ingresos[STATE.db.ingresos.length - 1].id;

  // ── UI optimista: cerrar modal y pintar de inmediato; guardar en BD en segundo plano ──
  closeModal('modal-nuevo-ingreso');
  renderAll();
  toast('Ingreso registrado', 'success');
  saveDb(['ingresos']); // sin await — no bloquea la interfaz
}

function openModalNuevoGasto() {
  const sel = document.getElementById('mg-billetera');
  const fechaEl = document.getElementById('mg-fecha');
  const montoEl = document.getElementById('mg-monto');

  if (fechaEl) fechaEl.value = fechaHoy();
  if (document.getElementById('mg-hora')) document.getElementById('mg-hora').value = new Date().toTimeString().slice(0,5);
  if (montoEl) {
    montoEl.value = '';
    // Recarga el select cada vez que cambia el monto
    montoEl.oninput = () => {
      fmtMontoInput(montoEl);
      calcularPreview4x1000();
      poblarBilleterasGasto();
      onMgBilleteraChange();
    };
  }
  if (document.getElementById('mg-desc')) document.getElementById('mg-desc').value = '';
  if (document.getElementById('mg-4x1000-preview')) document.getElementById('mg-4x1000-preview').style.display = 'none';
  if (document.getElementById('mg-sin-4x1000')) document.getElementById('mg-sin-4x1000').checked = false;
  if (document.getElementById('mg-saldo-info')) document.getElementById('mg-saldo-info').style.display = 'none';

  poblarBilleterasGasto();
  openModal('modal-nuevo-gasto');
}

function poblarBilleterasGasto() {
  const sel = document.getElementById('mg-billetera');
  if (!sel) return;

  const monto = getMontoValue('mg-monto');
  const valorAnterior = sel.value;

  sel.innerHTML = '<option value="">— Selecciona billetera —</option>';

  const billeteras = getBilleteras();
  let hayAlguna = false;

  billeteras.forEach(b => {
    const saldo = saldoBilletera(b.id);
    const alcanza = monto === 0 || saldo >= monto;
    const opt = document.createElement('option');
    opt.value = b.id;

    if (alcanza) {
      opt.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldo);
      hayAlguna = true;
    } else {
      opt.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — Saldo insuficiente (' + fmt(saldo) + ')';
      opt.disabled = true;
      opt.style.color = '#999';
    }

    // Restaurar selección previa si sigue siendo válida
    if (b.id === valorAnterior && alcanza) opt.selected = true;

    sel.appendChild(opt);
  });

  // Si el monto es mayor a lo que tiene cualquier billetera, mostrar aviso
  const aviso = document.getElementById('mg-sin-saldo-aviso');
  if (aviso) {
    if (monto > 0 && !hayAlguna) {
      aviso.style.display = 'flex';
      aviso.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/>
          <line x1="12" y1="16" x2="12.01" y2="16"/>
        </svg>
        Ninguna billetera tiene ${fmt(monto)} disponibles. Reduce el monto o recarga una billetera.
      `;
    } else {
      aviso.style.display = 'none';
    }
  }

  // Si la billetera seleccionada ya no es válida, resetear
  if (valorAnterior && sel.value !== valorAnterior) {
    sel.value = '';
    if (document.getElementById('mg-saldo-info')) {
      document.getElementById('mg-saldo-info').style.display = 'none';
    }
  }
}

function onMiBilleteraChange() {
  const sel = document.getElementById('mi-billetera');
  const info = document.getElementById('mi-saldo-info');
  if (!sel || !info) return;
  if (!sel.value) { info.style.display = 'none'; return; }

  const s = saldoBilletera(sel.value);
  const monto = getMontoValue('mi-monto');
  const saldoPost = s + monto;

  info.style.display = 'flex';
  info.style.flexDirection = 'column';
  info.style.gap = '6px';
  info.style.background = 'var(--green-light)';
  info.style.padding = '10px 12px';
  info.style.borderRadius = 'var(--radius-sm)';
  info.style.border = '1px solid rgba(5,150,105,.2)';

  info.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <span style="color:var(--muted);font-size:.78rem;">Saldo actual</span>
      <strong style="color:var(--green)">${fmt(s)}</strong>
    </div>
    ${monto > 0 ? `
    <div style="height:1px;background:rgba(0,0,0,.06);"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <span style="color:var(--muted);font-size:.78rem;">+ Ingreso</span>
      <strong style="color:var(--green);font-size:.82rem;">+${fmt(monto)}</strong>
    </div>
    <div style="height:1px;background:rgba(0,0,0,.1);"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <span style="color:var(--text);font-size:.82rem;font-weight:600;">Quedaría en </span>
      <strong style="color:var(--green);font-size:1rem;">${fmt(saldoPost)}</strong>
    </div>
    ` : ''}
  `;
}

function onMgBilleteraChange() {
  const sel = document.getElementById('mg-billetera');
  const info = document.getElementById('mg-saldo-info');
  if (!sel || !info) return;
  if (!sel.value) { info.style.display = 'none'; return; }

  const s = saldoBilletera(sel.value);
  const monto = getMontoValue('mg-monto');
  const saldoPost = s - monto;
  const alcanza = monto === 0 || saldoPost >= 0;

  info.style.display = 'flex';
  info.style.flexDirection = 'column';
  info.style.gap = '6px';
  info.style.background = alcanza ? 'var(--green-light)' : 'var(--red-light)';
  info.style.padding = '10px 12px';
  info.style.borderRadius = 'var(--radius-sm)';
  info.style.border = `1px solid ${alcanza ? 'rgba(5,150,105,.2)' : 'rgba(220,38,38,.2)'}`;

  info.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <span style="color:var(--muted);font-size:.78rem;">Saldo disponible</span>
      <strong style="color:${s > 0 ? 'var(--green)' : 'var(--red)'}">${fmt(s)}</strong>
    </div>
    ${monto > 0 ? `
    <div style="height:1px;background:rgba(0,0,0,.06);"></div>
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <span style="color:var(--muted);font-size:.78rem;">Quedaría después</span>
      <strong style="color:${alcanza ? 'var(--green)' : 'var(--red)'};font-size:.95rem;">${fmt(saldoPost)}</strong>
    </div>
     ` : ''}
  `;
}

function calcularPreview4x1000() {
  const monto = getMontoValue('mg-monto');
  const billId = document.getElementById('mg-billetera')?.value;
  const preview = document.getElementById('mg-4x1000-preview');
  const texto = document.getElementById('mg-4x1000-texto');
  if (!preview || !texto) return;
  const bill = getBilleteras().find(b=>b.id===billId);
  if (bill?.cobra4x1000 && monto > 0) {
    const gmf = Math.round(monto * 0.004);
    const sin = document.getElementById('mg-sin-4x1000')?.checked;
    texto.textContent = sin
      ? 'No se cobrará el 4x1000 en este gasto.'
      : `Esta billetera cobra 4x1000: se registrará ${fmt(gmf)} adicional como impuesto.`;
    preview.classList.toggle('sin', !!sin);
    preview.style.display = '';
  } else {
    preview.style.display = 'none';
  }
}

// Estado de visibilidad de balances en movimientos
let _movBalancesVisible = false;

function toggleMovBalances() {
  _movBalancesVisible = !_movBalancesVisible;
  renderMovimientos();
}

function setMovRangoMesActual() {
  const hoy = new Date();
  const y = hoy.getFullYear();
  const m = String(hoy.getMonth()+1).padStart(2,'0');
  const primerDia = `${y}-${m}-01`;
  const ultimoDia = new Date(y, hoy.getMonth()+1, 0);
  const ult = `${y}-${m}-${String(ultimoDia.getDate()).padStart(2,'0')}`;
  const desde = document.getElementById('mov-filter-desde');
  const hasta = document.getElementById('mov-filter-hasta');
  if (desde) desde.value = primerDia;
  if (hasta) hasta.value = ult;
  renderMovimientos();
}

function clearMovRango() {
  const desde = document.getElementById('mov-filter-desde');
  const hasta = document.getElementById('mov-filter-hasta');
  if (desde) desde.value = '';
  if (hasta) hasta.value = '';
  renderMovimientos();
}


// ══════════════════════════════════════════════════════
// ══ MOVIMIENTOS MÓVIL — tabs + resumen + FAB
// ══════════════════════════════════════════════════════

window._movTab = 'todos'; // 'todos' | 'ingresos' | 'gastos'

// Conecta la barra de búsqueda móvil con el filtro real de texto
function onMovSearchMobile(value) {
  const searchEl = document.getElementById('mov-filter-search');
  if (searchEl) searchEl.value = value;
  const clearBtn = document.getElementById('mov-search-clear-btn');
  if (clearBtn) clearBtn.style.display = value ? '' : 'none';
  renderMovimientos();
}

function clearMovSearchMobile() {
  const mobileInput = document.getElementById('mov-search-mobile');
  if (mobileInput) mobileInput.value = '';
  const searchEl = document.getElementById('mov-filter-search');
  if (searchEl) searchEl.value = '';
  const clearBtn = document.getElementById('mov-search-clear-btn');
  if (clearBtn) clearBtn.style.display = 'none';
  renderMovimientos();
}

// ── Filtro de mes móvil ──────────────────────────────────────
function poblarMovMesMobile() {
  const sel = document.getElementById('mov-mes-mobile');
  if (!sel) return;
  // Recopilar todos los meses presentes en ingresos y gastos
  const meses = new Set();
  [...(STATE.db.ingresos || []), ...(STATE.db.gastos || [])].forEach(m => {
    if (m.fecha) meses.add(m.fecha.slice(0, 7)); // "YYYY-MM"
  });
  const ordenados = [...meses].sort().reverse();

  // Mes actual predefinido
  const mesActual = fechaHoy().slice(0, 7);

  sel.innerHTML = '<option value="todo">Todo el tiempo</option>' +
    ordenados.map(m => {
      const [y, mo] = m.split('-');
      const label = new Date(Number(y), Number(mo) - 1, 1)
        .toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
      const sel_ = m === mesActual ? ' selected' : '';
      return `<option value="${m}"${sel_}>${label.charAt(0).toUpperCase() + label.slice(1)}</option>`;
    }).join('');

  // Aplicar el mes actual al filtro de fechas del desktop
  syncMovMesAlDesktop(mesActual);
}

function onMovMesMobile(valor) {
  syncMovMesAlDesktop(valor);
  renderMovimientos();
}

function syncMovMesAlDesktop(valor) {
  const desdeEl = document.getElementById('mov-filter-desde');
  const hastaEl = document.getElementById('mov-filter-hasta');
  if (!desdeEl || !hastaEl) return;
  if (valor === 'todo') {
    desdeEl.value = '';
    hastaEl.value = '';
  } else {
    const [y, m] = valor.split('-').map(Number);
    const ultimo = new Date(y, m, 0).getDate(); // último día del mes
    desdeEl.value = `${valor}-01`;
    hastaEl.value = `${valor}-${String(ultimo).padStart(2, '0')}`;
  }
}

function setMovTab(tab) {
  window._movTab = tab;
  // Update tab styles
  document.querySelectorAll('.mov-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  // Sync with desktop filter
  const tipoSel = document.getElementById('mov-filter-tipo');
  if (tipoSel) {
    tipoSel.value = tab === 'todos' ? '' : tab === 'ingresos' ? 'ingreso' : 'gasto';
  }
  renderMovimientos();
}

function updateMovResumenMobile() {
  const ing = document.getElementById('mov-mob-ing');
  const gas = document.getElementById('mov-mob-gas');
  const bal = document.getElementById('mov-mob-bal');
  if (!ing) return;

  // Use same date range as current filter
  const desde  = document.getElementById('mov-filter-desde')?.value || '';
  const hasta  = document.getElementById('mov-filter-hasta')?.value || '';
  const hoy    = fechaHoy();
  const mesIni = hoy.slice(0, 7) + '-01';
  const d0     = desde || mesIni;
  const d1     = hasta || hoy;

  const totalIng = (STATE.db.ingresos || [])
    .filter(i => i.fecha >= d0 && i.fecha <= d1 && i.cat !== 'Transferencia')
    .reduce((a, i) => a + i.monto, 0);

  const totalGas = (STATE.db.gastos || [])
    .filter(g => g.fecha >= d0 && g.fecha <= d1 && g.cat !== 'Transferencia')
    .reduce((a, g) => a + g.monto, 0);

  const balance = totalIng - totalGas;

  ing.textContent = fmt(totalIng);
  gas.textContent = fmt(totalGas);
  bal.textContent = fmt(balance);
  bal.style.color = balance >= 0 ? 'var(--green)' : 'var(--red)';
}

// FABs móvil:
// - .mov-fab-container (rectangulares "Nuevo ingreso"/"Nuevo gasto") → SOLO en movimientos
// - #fab-container (circulares)                                     → en todo MENOS movimientos
function updateMovFABVisibility() {
  const movFab    = document.getElementById('mov-fab-container');
  const circleFab = document.getElementById('fab-container');
  const isMov     = STATE.currentPage === 'movimientos';
  const isMobile  = window.innerWidth <= 768;

  if (movFab)    movFab.style.display    = (isMobile && isMov) ? 'flex' : 'none';
  // Los FABs circulares se ocultan en Movimientos solo en móvil (ahí ya
  // están los botones rectangulares); en escritorio también se muestran.
  if (circleFab) circleFab.style.display = (isMobile && isMov) ? 'none' : '';
}

// Add padding div at end of mov-lista so FABs don't cover last item
function ensureMovFabPadding() {
  const lista = document.getElementById('mov-lista');
  if (!lista) return;
  if (!lista.querySelector('.mov-fab-padding')) {
    const pad = document.createElement('div');
    pad.className = 'mov-fab-padding';
    lista.appendChild(pad);
  }
}

// ══════════════════════════════════════════════════════

function renderMovimientos() {
  if (!STATE.db) return;
  // En móvil: si no hay filtro de fechas activo, aplicar el mes actual por defecto
  const esMob = window.innerWidth <= 768;
  if (esMob) {
    const desdeEl = document.getElementById('mov-filter-desde');
    if (desdeEl && !desdeEl.value) {
      syncMovMesAlDesktop(fechaHoy().slice(0, 7));
    }
  }
  // Sync: solo aplicar tab móvil si estamos en móvil
  const esMobile = window.innerWidth <= 768;
  if (esMobile) {
    if (window._movTab === 'ingresos') { const s = document.getElementById('mov-filter-tipo'); if(s) s.value = 'ingreso'; }
    else if (window._movTab === 'gastos') { const s = document.getElementById('mov-filter-tipo'); if(s) s.value = 'gasto'; }
    else if (window._movTab === 'todos') { const s = document.getElementById('mov-filter-tipo'); if(s) s.value = ''; }
  }
  // Update mobile summary card
  updateMovResumenMobile();
  const filtroTipo  = document.getElementById('mov-filter-tipo')?.value || '';
  const filtroDesde = document.getElementById('mov-filter-desde')?.value || '';
  const filtroHasta = document.getElementById('mov-filter-hasta')?.value || '';
  const filtroCat   = document.getElementById('mov-filter-cat')?.value || '';
  const filtroText  = (document.getElementById('mov-filter-search')?.value || '').toLowerCase();

  let items = [
    ...STATE.db.ingresos.filter(i=>i.cat!=='Transferencia').map(i=>({...i,tipo:'ingreso'})),
    ...STATE.db.gastos.filter(g=>g.cat!=='Transferencia').map(g=>({...g,tipo:'gasto'})),
  ].sort((a,b)=>{
    const fd=(b.fecha||'').localeCompare(a.fecha||'');
    if (fd !== 0) return fd;
    const hd = convertirHora(b.hora) - convertirHora(a.hora);
    if (hd !== 0) return hd;
    // Desempate por timestamp exacto (garantiza gasto antes que su 4x1000)
    return (b.ts||0) - (a.ts||0);
  });

  if (filtroTipo)   items = items.filter(i=>i.tipo===filtroTipo);
  if (filtroDesde)  items = items.filter(i=>(i.fecha||'') >= filtroDesde);
  if (filtroHasta)  items = items.filter(i=>(i.fecha||'') <= filtroHasta);
  if (filtroCat)    items = items.filter(i=>i.cat===filtroCat);
  if (filtroText)   items = items.filter(i=>(i.fuente||i.desc||'').toLowerCase().includes(filtroText)||(i.cat||'').toLowerCase().includes(filtroText));

  // Poblar cats
  const cats = [...new Set([
    ...STATE.db.ingresos.map(i=>i.cat),
    ...STATE.db.gastos.map(g=>g.cat)
  ].filter(c=>c && c!=='Transferencia'))].sort();
  const catSel = document.getElementById('mov-filter-cat');
  if (catSel) {
    const cur = catSel.value;
    catSel.innerHTML = '<option value="">Todas las categorías</option>';
    cats.forEach(c => {
      const o = document.createElement('option');
      o.value = c; o.textContent = c;
      if (c===cur) o.selected=true;
      catSel.appendChild(o);
    });
  }

  const totalIng = items.filter(i=>i.tipo==='ingreso').reduce((a,i)=>a+Number(i.monto),0);
  const totalGas = items.filter(i=>i.tipo==='gasto').reduce((a,i)=>a+Number(i.monto),0);
  const balance  = totalIng - totalGas;

  const resumen = document.getElementById('mov-resumen');
  if (resumen) {
    const eyeOpen = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
    const eyeClosed = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
    const mask = '•••••';
    resumen.innerHTML = `<div style="display:flex;align-items:center;gap:14px;padding:4px 0;flex-wrap:wrap;">
      <span style="color:var(--muted);font-size:.8rem;font-weight:600;">${items.length} mov.</span>
      <span style="font-size:.8rem;color:var(--muted);">Ingresos: <strong style="color:var(--green);">${_movBalancesVisible ? fmt(totalIng) : mask}</strong></span>
      <span style="font-size:.8rem;color:var(--muted);">Gastos: <strong style="color:var(--red);">${_movBalancesVisible ? fmt(totalGas) : mask}</strong></span>
      <div style="margin-left:auto;display:flex;align-items:center;gap:6px;">
        <button onclick="toggleMovBalances()" style="background:none;border:1px solid var(--border);border-radius:8px;padding:3px 10px;cursor:default;color:var(--muted);display:flex;align-items:center;gap:5px;font-size:.78rem;">
          ${_movBalancesVisible ? eyeOpen : eyeClosed} ${_movBalancesVisible ? 'Ocultar' : 'Mostrar'}
        </button>
        <button onclick="clearMovFilters()" title="Limpiar filtros" style="background:none;border:1px solid var(--border);border-radius:8px;padding:3px 8px;cursor:default;color:var(--muted);font-size:.78rem;line-height:1;">&#x2715;</button>
      </div>
    </div>`;
  }

  // ── Resumen de búsqueda para móvil ──
  const resumenMobileEl = document.getElementById('mov-resumen-mobile-search');
  const searchMobileVal = (document.getElementById('mov-search-mobile')?.value || '').trim();
  const tabActivo = window._movTab || 'todos';
  const hayFiltro = searchMobileVal || tabActivo !== 'todos';
  if (resumenMobileEl) {
    if (hayFiltro && items.length > 0) {
      const ing = items.filter(i=>i.tipo==='ingreso').reduce((a,i)=>a+Number(i.monto),0);
      const gas = items.filter(i=>i.tipo==='gasto').reduce((a,i)=>a+Number(i.monto),0);
      let partes = [`<span style="color:var(--muted);font-size:.75rem;font-weight:600;">${items.length} resultado${items.length!==1?'s':''}</span>`];
      if (ing > 0) partes.push(`<span style="font-size:.78rem;color:var(--muted);">Ingresos: <strong style="color:var(--green);">${fmt(ing)}</strong></span>`);
      if (gas > 0) partes.push(`<span style="font-size:.78rem;color:var(--muted);">Gastos: <strong style="color:var(--red);">${fmt(gas)}</strong></span>`);
      resumenMobileEl.innerHTML = `<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;padding:4px 0;border-bottom:1px solid var(--border);">${partes.join('')}</div>`;
      resumenMobileEl.style.display = '';
    } else {
      resumenMobileEl.style.display = 'none';
    }
  }

  const lista = document.getElementById('mov-lista');
  if (!lista) return;
  if (!items.length) {
    lista.innerHTML = '<p style="text-align:center;color:var(--muted);padding:32px;">Sin movimientos para el período seleccionado</p>';
    return;
  }

  // Agrupar por fecha
  const grupos = {};
  items.forEach(i => { (grupos[i.fecha]||=[]).push(i); });

  lista.innerHTML = Object.entries(grupos).sort((a,b)=>b[0].localeCompare(a[0])).map(([fecha, movs]) => {
    const fechaLabel = (() => {
      const d = new Date(fecha+'T12:00:00');
      if (fecha === fechaHoy()) return 'Hoy';
      const ay = new Date(); ay.setDate(ay.getDate()-1);
      if (d.toDateString() === ay.toDateString()) return 'Ayer';
      const mismoAnio = d.getFullYear() === new Date().getFullYear();
      const t = d.toLocaleDateString('es-CO', mismoAnio ? {weekday:'long',day:'numeric',month:'long'} : {weekday:'long',day:'numeric',month:'long',year:'numeric'});
      return t.charAt(0).toUpperCase() + t.slice(1);
    })();
    return `<div style="margin-bottom:16px;">
      <div style="font-size:.78rem;color:var(--muted);font-weight:600;padding:6px 0;border-bottom:1px solid var(--border);margin-bottom:4px;">${fechaLabel}</div>
      ${movs.map(m => {
        const esIng = m.tipo==='ingreso';
        const label = m.fuente || m.desc || '—';
        const montoMostrar = `${esIng?'+':'-'}${fmt(m.monto)}`;
        const billNombre = STATE.db.billeteras?.find(b=>b.id===m.billeteraId)?.nombre || '';
        const procedencia = esIng
          ? (billNombre ? `→ ${billNombre}` : '')
          : (billNombre ? `← ${billNombre}` : '');
        const esNuevo = m.id === window._lastMovId;
        return `<div class="${esNuevo ? 'mov-item-new' : ''}" style="display:flex;align-items:center;gap:12px;padding:12px 4px;border-bottom:1px solid var(--border);border-radius:8px;">
          <div style="width:38px;height:38px;border-radius:50%;background:#f3f4f6;display:flex;align-items:center;justify-content:center;color:${esIng?'var(--green)':'var(--red)'};font-size:1rem;flex-shrink:0;">
            ${esIng?'↓':'↑'}
          </div>
          <div style="flex:1;min-width:0;">
            <div style="font-weight:600;font-size:.92rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${label}</div>
            <div style="font-size:.74rem;color:var(--muted);margin-top:2px;display:flex;flex-wrap:wrap;gap:4px;align-items:center;">
              ${m.cat ? `<span style="background:var(--bg2);border-radius:4px;padding:1px 6px;">${m.cat}</span>` : ''}
              ${procedencia ? `<span style="color:var(--accent);font-weight:600;">${procedencia}</span>` : ''}
              ${m.hora ? `<span style="opacity:.7;">${m.hora}</span>` : ''}
            </div>
          </div>
          <div style="font-weight:700;font-size:.95rem;color:${esIng?'var(--green)':'var(--red)'};white-space:nowrap;flex-shrink:0;">
            ${montoMostrar}
          </div>
          <button onclick="abrirEditarMov('${m.tipo}','${m.id}')" title="Editar" style="background:none;border:none;cursor:default;color:var(--light);padding:4px 6px;border-radius:6px;flex-shrink:0;transition:color .15s;" onmouseover="this.style.color='var(--accent)'" onmouseout="this.style.color='var(--light)'">
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button onclick="pedirCodigoEliminarMov('${m.tipo}','${m.id}')" title="Eliminar" style="background:none;border:none;cursor:default;color:var(--light);padding:4px 6px;border-radius:6px;flex-shrink:0;transition:color .15s;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--light)'">
            <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
          </button>
        </div>`;
      }).join('')}
    </div>`;
  }).join('');

  if (window._lastMovId) setTimeout(() => { window._lastMovId = null; }, 1200);
}

function abrirEditarMov(tipo, id) {
  const item = tipo === 'ingreso'
    ? STATE.db.ingresos.find(i => i.id === id)
    : STATE.db.gastos.find(g => g.id === id);
  if (!item) return;

  const esIng = tipo === 'ingreso';
  const color = esIng ? '#111827' : '#7f0000';
  const flechaSVG = esIng
    ? '<line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>'
    : '<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>';

  // Header dinámico
  document.getElementById('em-header-icon').style.background = color;
  document.getElementById('em-header-icon').innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${flechaSVG}</svg>`;
  document.getElementById('em-titulo').textContent    = esIng ? 'Editar ingreso' : 'Editar gasto';
  document.getElementById('em-subtitulo').textContent = esIng ? 'El dinero entrará a la billetera seleccionada' : 'El dinero saldrá de la billetera seleccionada';
  document.getElementById('em-monto-label').textContent = esIng ? 'Monto a ingresar' : 'Monto del gasto';
  document.getElementById('em-bill-label').textContent  = esIng ? 'Entra a' : 'Sale de';

  // Botón guardar con color del tipo
  const btn = document.getElementById('em-btn-guardar');
  btn.style.background = color;
  btn.style.color = '#fff';
  document.getElementById('em-btn-icon').innerHTML = flechaSVG;

  // Datos
  document.getElementById('em-id').value    = id;
  document.getElementById('em-tipo').value  = tipo;
  const emInput = document.getElementById('em-monto');
  emInput.value = item.monto ? String(parseInt(item.monto)) : '';
  document.getElementById('em-desc').value  = item.fuente || item.desc || '';
  document.getElementById('em-fecha').value = item.fecha || '';
  document.getElementById('em-hora').value  = horaToInputTime(item.hora || '');

  // Disparar formato visual del monto
  fmtMontoInput(document.getElementById('em-monto'));

  // Poblar billeteras con saldo
  const selBill = document.getElementById('em-billetera');
  selBill.innerHTML = '<option value="">— Sin billetera —</option>';
  getBilleteras().forEach(b => {
    const o = document.createElement('option');
    o.value = b.id;
    const saldo = saldoBilletera(b.id);
    o.textContent = `${b.nombre}  —  ${fmt(saldo)}`;
    if (b.id === item.billeteraId) {
      o.selected = true;
      o.style.fontWeight = '700';
    }
    selBill.appendChild(o);
  });

  // Info de saldo bajo el select
  const updateSaldoInfo = () => {
    let info = document.getElementById('em-saldo-info');
    if (!info) {
      info = document.createElement('div');
      info.id = 'em-saldo-info';
      info.style.cssText = 'margin-top:6px;padding:8px 12px;background:var(--bg2);border-radius:var(--radius-sm);font-size:.82rem;color:var(--muted);display:flex;align-items:center;justify-content:space-between;';
      selBill.parentNode.appendChild(info);
    }
    const bid = selBill.value;
    if (!bid) { info.style.display = 'none'; return; }
    const bill = getBilleteras().find(b => b.id === bid);
    const s = saldoBilletera(bid);
    const esActual = bid === item.billeteraId;
    info.style.display = 'flex';
    info.innerHTML = `<span>${bill?.nombre || ''}${esActual ? ' <span style="font-size:.7rem;background:var(--accent-light);color:var(--accent);border-radius:4px;padding:1px 5px;font-weight:700;">actual</span>' : ''}</span><strong style="color:${s>=0?'var(--green)':'var(--red)'};">${fmt(s)}</strong>`;
  };
  selBill.onchange = updateSaldoInfo;
  updateSaldoInfo();

  // Poblar categorías según tipo
  const selCat = document.getElementById('em-cat');
  const cats = esIng
    ? ['Salario','Freelance','Negocio','Inversión','Arriendo','Otro']
    : ['Alimentación','Transporte','Salud','Servicios','Educación','Entretenimiento','Ropa','Hogar','Negocio','Impuestos','Otro'];
  selCat.innerHTML = cats.map(c =>
    `<option value="${c}" ${c === item.cat ? 'selected' : ''}>${c}</option>`
  ).join('');

  openModal('modal-editar-mov');
}

async function guardarEdicionMov() {
  const id        = document.getElementById('em-id').value;
  const tipo      = document.getElementById('em-tipo').value;
  const monto     = getMontoValue('em-monto');
  const desc      = document.getElementById('em-desc').value.trim();
  const fecha     = document.getElementById('em-fecha').value;
  const cat       = document.getElementById('em-cat').value;
  const billId    = document.getElementById('em-billetera').value;
  const horaRaw   = document.getElementById('em-hora').value;
  const hora      = horaRaw ? inputTimeToHora(horaRaw) : null;

  if (!monto || monto <= 0) return toast('El monto debe ser mayor a 0', 'error');
  if (!desc)                return toast('La descripción es obligatoria', 'error');

  closeModal('modal-editar-mov');

  if (tipo === 'ingreso') {
    const idx = STATE.db.ingresos.findIndex(i => i.id === id);
    if (idx === -1) return;
    STATE.db.ingresos[idx] = { ...STATE.db.ingresos[idx], monto, fuente: desc, fecha, cat, billeteraId: billId, ...(hora && { hora }) };
    renderAll();
    await saveDb(['ingresos']);
  } else {
    const idx = STATE.db.gastos.findIndex(g => g.id === id);
    if (idx === -1) return;
    STATE.db.gastos[idx] = { ...STATE.db.gastos[idx], monto, desc, fecha, cat, billeteraId: billId, ...(hora && { hora }) };
    renderAll();
    await saveDb(['gastos']);
  }

  toast('Movimiento actualizado ', 'success');
}

function pedirCodigoEliminarMov(tipo, id) {
  const modal = document.getElementById('modal-eliminar-mov');
  if (!modal) return;
  // Guardar datos en el modal
  modal.dataset.tipo = tipo;
  modal.dataset.id   = id;
  // Limpiar input y error
  const inp = document.getElementById('mov-del-codigo');
  const err = document.getElementById('mov-del-error');
  if (inp) { inp.value = ''; }
  if (err) { err.style.display = 'none'; err.textContent = ''; }
  modal.classList.add('open');
  setTimeout(() => { if (inp) inp.focus(); }, 150);
}

async function confirmarEliminarMov() {
  const modal = document.getElementById('modal-eliminar-mov');
  const inp   = document.getElementById('mov-del-codigo');
  const err   = document.getElementById('mov-del-error');
  if (!modal || !inp) return;

  const entered = inp.value.trim();
  const enteredHash = await sha256(entered);
  const u = window.__CURRENT_USER;
  let correctHash;
  if (!u || u.isAdmin) {
    correctHash = localStorage.getItem('fp_pin_hash');
  } else {
    try { correctHash = await window.__FB.loadPin(); } catch(e) { correctHash = null; }
  }
  if (enteredHash !== correctHash) {
    if (err) { err.textContent = 'PIN incorrecto.'; err.style.display = 'block'; }
    inp.value = '';
    inp.focus();
    inp.classList.add('mov-del-shake');
    setTimeout(() => inp.classList.remove('mov-del-shake'), 500);
    return;
  }

  const tipo = modal.dataset.tipo;
  const id   = modal.dataset.id;
  modal.classList.remove('open');

  if (tipo === 'ingreso') {
    STATE.db.ingresos = STATE.db.ingresos.filter(i => i.id !== id);
    renderAll();
    await saveDb(['ingresos']);
  } else {
    STATE.db.gastos = STATE.db.gastos.filter(g => g.id !== id);
    renderAll();
    await saveDb(['gastos']);
  }
  toast('Movimiento eliminado', 'info');
}

function cancelarEliminarMov() {
  const modal = document.getElementById('modal-eliminar-mov');
  if (modal) modal.classList.remove('open');
}

/* ============================================================
   RECORDATORIOS
   ============================================================ */
const REC_CATS = {
  general:    { label: 'General',    color: '#64748b', icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>' },
  pago:       { label: 'Pago',       color: '#dc2626', icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>' },
  salud:      { label: 'Salud',      color: '#059669', icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>' },
  trabajo:    { label: 'Trabajo',    color: '#2563eb', icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>' },
  personal:   { label: 'Personal',   color: '#7c3aed', icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>' },
  financiero: { label: 'Financiero', color: '#d97706', icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>' },
};

function getRecEstado(r) {
  if (r.completado) return 'completado';
  const ahora = new Date();
  const fecha = new Date(r.fecha + (r.hora ? 'T' + r.hora : 'T23:59'));
  return fecha < ahora ? 'vencido' : 'pendiente';
}

function getDiasRec(r) {
  const ahora = new Date(); ahora.setHours(0,0,0,0);
  const fecha = new Date(r.fecha + 'T00:00:00');
  return Math.round((fecha - ahora) / (1000*60*60*24));
}

function actualizarBadgeRecordatorios() {
  const badge = document.getElementById('rec-badge');
  if (!badge) return;
  const pendientes = (STATE.db.recordatorios || []).filter(r => !r.completado && getRecEstado(r) !== 'completado');
  const vencidos   = pendientes.filter(r => getRecEstado(r) === 'vencido').length;
  const hoy        = pendientes.filter(r => getDiasRec(r) === 0).length;
  const n = vencidos + hoy;
  if (n > 0) { badge.textContent = n; badge.style.display = ''; }
  else        { badge.style.display = 'none'; }
}

function renderRecordatorios() {
  const lista = document.getElementById('rec-lista');
  const empty = document.getElementById('rec-empty');
  if (!lista) return;

  const q      = (document.getElementById('rec-search')?.value || '').toLowerCase().trim();
  const filtro = document.getElementById('rec-filter')?.value || '';
  const todos  = (STATE.db.recordatorios || []).slice().sort((a, b) => {
    // Ordenar: vencidos primero, luego por fecha
    const ea = getRecEstado(a), eb = getRecEstado(b);
    if (ea === 'completado' && eb !== 'completado') return 1;
    if (eb === 'completado' && ea !== 'completado') return -1;
    return (a.fecha + (a.hora||'')) < (b.fecha + (b.hora||'')) ? -1 : 1;
  });

  let filtrados = todos;
  if (q)      filtrados = filtrados.filter(r => r.nombre?.toLowerCase().includes(q) || r.nota?.toLowerCase().includes(q));
  if (filtro) filtrados = filtrados.filter(r => getRecEstado(r) === filtro);

  if (!filtrados.length) { lista.innerHTML = ''; empty.style.display = ''; return; }
  empty.style.display = 'none';

  lista.innerHTML = filtrados.map(r => {
    const estado = getRecEstado(r);
    const dias   = getDiasRec(r);
    const cat    = REC_CATS[r.cat] || REC_CATS.general;

    let estadoBadge = '', borderColor = 'var(--border)';
    if (estado === 'completado') {
      estadoBadge = `<span class="badge badge-green" style="font-size:.7rem;">Completado</span>`;
      borderColor = 'var(--green)';
    } else if (estado === 'vencido') {
      estadoBadge = `<span class="badge badge-red" style="font-size:.7rem;">Vencido</span>`;
      borderColor = 'var(--red)';
    } else if (dias === 0) {
      estadoBadge = `<span class="badge" style="background:#fef3c7;color:#92400e;font-size:.7rem;">Hoy</span>`;
      borderColor = '#d97706';
    } else if (dias === 1) {
      estadoBadge = `<span class="badge" style="background:#fef3c7;color:#92400e;font-size:.7rem;">Mañana</span>`;
      borderColor = '#d97706';
    } else if (dias <= 7) {
      estadoBadge = `<span class="badge" style="background:#eff6ff;color:#2563eb;font-size:.7rem;">En ${dias}d</span>`;
    }

    return `
    <div style="background:var(--card);border:1px solid var(--border);border-left:3px solid ${borderColor};border-radius:var(--radius);box-shadow:var(--shadow);padding:14px 18px;margin-bottom:8px;${estado==='completado'?'opacity:.6;':''}">
      <div style="display:flex;align-items:flex-start;gap:12px;">
        <!-- Icono categoría -->
        <div style="width:36px;height:36px;border-radius:10px;background:${cat.color}1a;color:${cat.color};display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:2px;">
          ${cat.icon}
        </div>
        <div style="flex:1;min-width:0;">
          <!-- Nombre + badges -->
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
            <span style="font-weight:700;font-size:.93rem;color:var(--text);${estado==='completado'?'text-decoration:line-through;':''}">${r.nombre}</span>
            <span style="font-size:.7rem;color:${cat.color};font-weight:600;">${cat.label}</span>
            ${estadoBadge}
          </div>
          <!-- Fecha + hora -->
          <div style="font-size:.78rem;color:var(--muted);display:flex;align-items:center;gap:6px;white-space:nowrap;">
            <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="flex-shrink:0;"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            <span>${_fechaCortaPDF(r.fecha)}${r.hora ? ' · ' + r.hora : ''}</span>
          </div>
          ${r.nota ? `<div style="font-size:.75rem;color:var(--muted);margin-top:4px;">${r.nota}</div>` : ''}
        </div>
        <!-- Acciones -->
        <div style="display:flex;gap:4px;flex-shrink:0;">
          ${estado !== 'completado' ? `
          <button onclick="completarRecordatorio('${r.id}')" title="Marcar completado" style="width:30px;height:30px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;" onmouseover="this.style.color='var(--green)'" onmouseout="this.style.color='var(--muted)'">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
          </button>` : `
          <button onclick="completarRecordatorio('${r.id}')" title="Marcar pendiente" style="width:30px;height:30px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--green);display:flex;align-items:center;justify-content:center;" onmouseover="this.style.color='var(--muted)'" onmouseout="this.style.color='var(--green)'">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
          </button>`}
          <button onclick="openModalRecordatorio('${r.id}')" title="Editar" style="width:30px;height:30px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;" onmouseover="this.style.color='var(--accent)'" onmouseout="this.style.color='var(--muted)'">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button onclick="eliminarRecordatorio('${r.id}')" title="Eliminar" style="width:30px;height:30px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--muted)'">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4h6v2"/></svg>
          </button>
        </div>
      </div>
    </div>`;
  }).join('');
}

function openModalRecordatorio(id = null) {
  const r = id ? (STATE.db.recordatorios || []).find(x => x.id === id) : null;
  document.getElementById('rec-modal-titulo').textContent = r ? 'Editar recordatorio' : 'Nuevo recordatorio';
  document.getElementById('rec-nombre').value = r?.nombre || '';
  document.getElementById('rec-fecha').value  = r?.fecha  || new Date().toISOString().split('T')[0];
  document.getElementById('rec-hora').value   = r?.hora   || '';
  document.getElementById('rec-cat').value    = r?.cat    || 'general';
  document.getElementById('rec-nota').value   = r?.nota   || '';
  document.getElementById('rec-edit-id').value = r?.id   || '';
  openModal('modal-recordatorio');
}

async function guardarRecordatorio() {
  const nombre = document.getElementById('rec-nombre').value.trim();
  const fecha  = document.getElementById('rec-fecha').value;
  const hora   = document.getElementById('rec-hora').value;
  const cat    = document.getElementById('rec-cat').value;
  const nota   = document.getElementById('rec-nota').value.trim();
  const editId = document.getElementById('rec-edit-id').value;

  if (!nombre) return toast('El nombre es obligatorio', 'error');
  if (!fecha)  return toast('La fecha es obligatoria', 'error');

  if (!STATE.db.recordatorios) STATE.db.recordatorios = [];

  if (editId) {
    const idx = STATE.db.recordatorios.findIndex(r => r.id === editId);
    if (idx !== -1) STATE.db.recordatorios[idx] = { ...STATE.db.recordatorios[idx], nombre, fecha, hora, cat, nota };
  } else {
    STATE.db.recordatorios.push({ id: uid(), nombre, fecha, hora, cat, nota, completado: false, creadoEn: new Date().toISOString() });
  }

  closeModal('modal-recordatorio');
  renderRecordatorios();
  actualizarBadgeRecordatorios();
  await saveDb(['recordatorios']);
  toast(editId ? 'Recordatorio actualizado' : 'Recordatorio creado', 'success');
}

async function completarRecordatorio(id) {
  const r = (STATE.db.recordatorios || []).find(x => x.id === id);
  if (!r) return;
  r.completado = !r.completado;
  renderRecordatorios();
  actualizarBadgeRecordatorios();
  await saveDb(['recordatorios']);
  toast(r.completado ? 'Recordatorio completado' : 'Recordatorio reabierto', 'info');
}

async function eliminarRecordatorio(id) {
  pedirPinParaAccion('Eliminar recordatorio', async () => {
    STATE.db.recordatorios = (STATE.db.recordatorios || []).filter(r => r.id !== id);
    renderRecordatorios();
    actualizarBadgeRecordatorios();
    await saveDb(['recordatorios']);
    toast('Recordatorio eliminado', 'info');
  });
}

/* ============================================================
   PENDIENTES — anotador rápido de tareas
   Pensado para registrar algo al vuelo (un pendiente, un recado,
   una idea) y marcarlo como hecho cuando se resuelva, guardando
   la hora exacta en la que se completó.
   ============================================================ */
const PEND_PRIORIDAD_PESO = { alta: 3, media: 2, baja: 1 };
const PEND_PRIORIDAD_LABEL = {
  alta:  { label: 'Alta',  color: 'var(--red)',    badge: 'badge-red'    },
  media: { label: 'Media', color: '#d97706',       badge: 'badge-yellow' },
  baja:  { label: 'Baja',  color: 'var(--muted)',  badge: 'badge-blue'   },
};

function getPendientes() { return STATE.db.pendientes || []; }

// ¿Está vencido? (tiene fecha límite y ya pasó, y sigue sin hacerse)
function pendVencido(p) {
  if (p.hecho || !p.fechaLimite) return false;
  const hoy = fechaHoy();
  return p.fechaLimite < hoy;
}
function pendEsHoy(p) {
  if (p.hecho || !p.fechaLimite) return false;
  return p.fechaLimite === fechaHoy();
}

// ── Badge del sidebar: cuántos pendientes activos hay (rojo si hay vencidos) ──
function actualizarBadgePendientes() {
  const badge = document.getElementById('pend-badge');
  if (!badge) return;
  const activos  = getPendientes().filter(p => !p.hecho);
  const vencidos = activos.filter(pendVencido).length;
  if (activos.length > 0) {
    badge.textContent = activos.length;
    badge.style.display = '';
    badge.style.background = vencidos > 0 ? 'var(--red)' : '#64748b';
  } else {
    badge.style.display = 'none';
  }
}

function setPendTab(tab) {
  window._pendTab = tab;
  ['activos','hechos'].forEach(t => {
    const btn = document.getElementById(`pend-tab-btn-${t}`);
    if (!btn) return;
    btn.style.borderBottomColor = t === tab ? 'var(--accent)' : 'transparent';
    btn.style.color = t === tab ? 'var(--accent)' : 'var(--muted)';
  });
  renderPendientes();
}

// ── Alta rápida: un texto + Enter, o el botón "Agregar" ──
async function agregarPendiente() {
  const input = document.getElementById('pend-input');
  const texto = (input?.value || '').trim();
  if (!texto) { input?.focus(); return toast('Escribe algo primero', 'error'); }

  const prioridad    = document.getElementById('pend-prioridad')?.value || 'media';
  const fechaLimite  = document.getElementById('pend-fecha')?.value || '';

  if (!STATE.db.pendientes) STATE.db.pendientes = [];
  STATE.db.pendientes.push({
    id: uid(),
    texto,
    prioridad,
    fechaLimite,
    hecho: false,
    fechaHecho: '',
    horaHecho: '',
    creadoEn: new Date().toISOString(),
  });

  // Limpiar solo el texto — dejamos la prioridad/fecha por si va a registrar varios seguidos
  if (input) input.value = '';
  const fechaEl = document.getElementById('pend-fecha');
  if (fechaEl) fechaEl.value = '';
  input?.focus();

  renderPendientes();
  actualizarBadgePendientes();
  await saveDb(['pendientes']);
  toast('Pendiente agregado', 'success');
}

// ── Marcar como hecho / reabrir — guarda la hora exacta al completarlo ──
async function togglePendienteHecho(id) {
  const p = getPendientes().find(x => x.id === id);
  if (!p) return;

  // Al marcarlo como hecho se pide confirmación (al reabrirlo no hace falta)
  if (!p.hecho) {
    const confirma = await appConfirm(
      'Marcar como hecho',
      `¿Confirmas que ya terminaste "${p.texto}"?`,
      { tipo: 'info', textoConfirmar: 'Sí, marcar como hecho', textoCancelar: 'Cancelar' }
    );
    if (!confirma) return;
  }

  p.hecho = !p.hecho;
  if (p.hecho) {
    const ahora = new Date();
    p.fechaHecho = fechaHoy();
    p.horaHecho  = horaActual();
    p._tsHecho   = ahora.getTime();
  } else {
    p.fechaHecho = '';
    p.horaHecho  = '';
    p._tsHecho   = null;
  }
  renderPendientes();
  actualizarBadgePendientes();
  await saveDb(['pendientes']);
  toast(p.hecho ? 'Marcado como hecho ' : 'Reabierto', 'info');
}

async function eliminarPendiente(id) {
  if (!await appConfirm('Eliminar pendiente', '¿Seguro que quieres eliminar este pendiente?', { tipo: 'danger', textoConfirmar: 'Eliminar', textoCancelar: 'Cancelar' })) return;
  STATE.db.pendientes = getPendientes().filter(p => p.id !== id);
  renderPendientes();
  actualizarBadgePendientes();
  await saveDb(['pendientes']);
  toast('Pendiente eliminado', 'info');
}

// ── Edición rápida en línea (clic en el lápiz → se convierte en input) ──
function editarPendienteInline(id) {
  window._pendEditId = id;
  renderPendientes();
  setTimeout(() => {
    const el = document.getElementById('pend-edit-input-' + id);
    if (el) { el.focus(); el.select(); }
  }, 0);
}
async function guardarPendienteInline(id, valor) {
  const p = getPendientes().find(x => x.id === id);
  window._pendEditId = null;
  if (!p) return renderPendientes();
  const nuevo = (valor || '').trim();
  if (nuevo && nuevo !== p.texto) {
    p.texto = nuevo;
    renderPendientes();
    await saveDb(['pendientes']);
    toast('Pendiente actualizado', 'success');
  } else {
    renderPendientes();
  }
}
function cancelarEdicionPendiente() {
  window._pendEditId = null;
  renderPendientes();
}

function renderPendientes() {
  const lista = document.getElementById('pend-lista');
  const empty = document.getElementById('pend-empty');
  if (!lista) return;

  const tab = window._pendTab || 'activos';
  const q   = (document.getElementById('pend-search')?.value || '').toLowerCase().trim();

  let items = getPendientes().slice();
  items = tab === 'hechos' ? items.filter(p => p.hecho) : items.filter(p => !p.hecho);
  if (q) items = items.filter(p => (p.texto || '').toLowerCase().includes(q));

  if (tab === 'activos') {
    // Lógica de orden: primero lo vencido, luego por prioridad, luego lo más reciente
    items.sort((a, b) => {
      const va = pendVencido(a) ? 1 : 0, vb = pendVencido(b) ? 1 : 0;
      if (va !== vb) return vb - va;
      const pa = PEND_PRIORIDAD_PESO[a.prioridad] || 2, pb = PEND_PRIORIDAD_PESO[b.prioridad] || 2;
      if (pa !== pb) return pb - pa;
      return (b.creadoEn || '').localeCompare(a.creadoEn || '');
    });
  } else {
    // Completados: el más reciente primero
    items.sort((a, b) => (b._tsHecho || 0) - (a._tsHecho || 0) || (b.creadoEn||'').localeCompare(a.creadoEn||''));
  }

  if (!items.length) {
    lista.innerHTML = '';
    if (empty) {
      empty.style.display = '';
      const p = empty.querySelector('p');
      if (p) p.textContent = tab === 'hechos' ? 'Aún no has marcado nada como hecho.' : 'No tienes pendientes. ¡Vas al día!';
    }
    return;
  }
  if (empty) empty.style.display = 'none';

  lista.innerHTML = items.map(p => {
    const pr = PEND_PRIORIDAD_LABEL[p.prioridad] || PEND_PRIORIDAD_LABEL.media;
    const vencido = pendVencido(p);
    const esHoy   = pendEsHoy(p);
    const editando = window._pendEditId === p.id;

    let borderColor = pr.color;
    if (p.hecho) borderColor = 'var(--green)';
    else if (vencido) borderColor = 'var(--red)';

    let fechaBadge = '';
    if (p.fechaLimite && !p.hecho) {
      if (vencido) fechaBadge = `<span class="badge badge-red" style="font-size:.68rem;">Vencido · ${formatFechaLarga(p.fechaLimite)}</span>`;
      else if (esHoy) fechaBadge = `<span class="badge" style="background:#fef3c7;color:#92400e;font-size:.68rem;">Vence hoy</span>`;
      else fechaBadge = `<span class="badge" style="background:#eff6ff;color:#2563eb;font-size:.68rem;">Vence ${formatFechaLarga(p.fechaLimite)}</span>`;
    }

    const textoHtml = editando
      ? `<input type="text" id="pend-edit-input-${p.id}" class="form-control" value="${(p.texto||'').replace(/"/g,'&quot;')}"
           style="height:32px;font-size:.9rem;font-weight:600;"
           onkeydown="if(event.key==='Enter'){guardarPendienteInline('${p.id}', this.value);} if(event.key==='Escape'){cancelarEdicionPendiente();}"
           onblur="guardarPendienteInline('${p.id}', this.value)">`
      : `<span style="font-weight:600;font-size:.93rem;color:var(--text);${p.hecho?'text-decoration:line-through;opacity:.65;':''}">${p.texto}</span>`;

    return `
    <div style="background:var(--card);border:1px solid var(--border);border-left:3px solid ${borderColor};border-radius:var(--radius);box-shadow:var(--shadow);padding:12px 16px;margin-bottom:8px;display:flex;align-items:flex-start;gap:12px;${p.hecho?'opacity:.7;':''}">
      <!-- Checkbox circular -->
      <button onclick="togglePendienteHecho('${p.id}')" title="${p.hecho ? 'Reabrir' : 'Marcar como hecho'}"
        style="width:24px;height:24px;border-radius:50%;flex-shrink:0;margin-top:2px;cursor:default;display:flex;align-items:center;justify-content:center;
        border:2px solid ${p.hecho ? 'var(--green)' : 'var(--border)'};background:${p.hecho ? 'var(--green)' : 'transparent'};transition:all .15s;">
        ${p.hecho ? '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
      </button>

      <div style="flex:1;min-width:0;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
          ${textoHtml}
          ${!p.hecho ? `<span class="badge ${pr.badge}" style="font-size:.68rem;">${pr.label}</span>` : ''}
          ${fechaBadge}
        </div>
        <div style="font-size:.72rem;color:var(--muted);">
          ${p.hecho
            ? `Hecho el ${formatFechaLarga(p.fechaHecho)} a las ${p.horaHecho || '—'}`
            : `Agregado ${formatFechaLarga((p.creadoEn||'').slice(0,10))}`}
        </div>
      </div>

      <div style="display:flex;gap:4px;flex-shrink:0;">
        ${!p.hecho ? `
        <button onclick="editarPendienteInline('${p.id}')" title="Editar" style="width:28px;height:28px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;" onmouseover="this.style.color='var(--accent)'" onmouseout="this.style.color='var(--muted)'">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>` : ''}
        <button onclick="eliminarPendiente('${p.id}')" title="Eliminar" style="width:28px;height:28px;border:1px solid var(--border);border-radius:7px;background:none;cursor:default;color:var(--muted);display:flex;align-items:center;justify-content:center;" onmouseover="this.style.color='var(--red)'" onmouseout="this.style.color='var(--muted)'">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4h6v2"/></svg>
        </button>
      </div>
    </div>`;
  }).join('');
}

/* ============================================================
   MULTI-USUARIO
   ============================================================ */
const MODULOS_DISPONIBLES = [
  { id: 'movimientos', label: 'Movimientos' },
  { id: 'deudas',      label: 'Deudas' },
  { id: 'prestamos',   label: 'Préstamos' },
  { id: 'fijos',       label: 'Gastos Fijos' },
  { id: 'inversiones', label: 'Inversiones' },
  { id: 'billeteras',  label: 'Billeteras' },
  { id: 'reportes',    label: 'Reportes' },
  { id: 'claves',      label: 'Contraseñas' },
  { id: 'pendientes',  label: 'Pendientes' },
];

function renderConfigUsuarios() {
  cargarPerfil(); // refrescar nombre/foto al entrar a config
  const section = document.getElementById('config-usuarios-section');
  if (!section) return;
  const user = window.__CURRENT_USER;
  section.style.display = (!user || user.isAdmin) ? '' : 'none';
}

function nombreUsuarioMostrar(u) {
  return u.perfilNombre || u.nombre || (u.isAdmin ? 'Administrador' : 'Usuario');
}
function avatarUsuarioHTML(u, size) {
  const nombre = nombreUsuarioMostrar(u);
  const foto = u.perfilFoto || '';
  if (foto) {
    return `<img src="${foto}" alt="" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;">`;
  }
  return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:var(--accent-light);color:var(--accent);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(size*0.4)}px;flex-shrink:0;">${(nombre||'?')[0].toUpperCase()}</div>`;
}

// ── Gestión de usuarios (módulo aparte, solo administrador) ──
async function renderGestionUsuarios() {
  const cur = window.__CURRENT_USER;
  if (cur && !cur.isAdmin) { navigate('dashboard'); return; } // seguridad: solo admin

  const tbody = document.getElementById('admusr-tbody');
  if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:32px;">
    <div style="display:flex;flex-direction:column;align-items:center;gap:10px;">
      <div class="small-spinner"></div>
      <span style="font-size:.82rem;color:var(--muted);">Cargando usuarios...</span>
    </div>
  </td></tr>`;

  try {
    const [usuarios, perfilAdmin] = await Promise.all([
      window.__FB.getUsuarios(),
      window.__FB.loadPerfil()
    ]);
    window._usuariosCache = usuarios;

    // La cuenta admin no vive en la colección "usuarios" — se arma su fila aparte
    const adminRow = {
      id: '__admin__', isAdmin: true,
      nombre: 'Administrador',
      perfilNombre: perfilAdmin.nombre || '',
      perfilFoto: perfilAdmin.foto || '',
      activo: true, modulos: null,
      ultimoIngreso: null, historialIngresos: [],
    };
    try {
      const snap = await window.__FB.getDoc(window.__FB.doc('config', 'app'));
      if (snap.exists()) {
        adminRow.ultimoIngreso = snap.data().ultimoIngreso || null;
        adminRow.historialIngresos = snap.data().historialIngresos || [];
      }
    } catch (e) {}

    window._gestionUsuariosLista = [adminRow, ...usuarios];
  } catch (e) {
    console.error('Error cargando usuarios:', e);
    window._gestionUsuariosLista = [];
  }
  renderGestionUsuariosTabla();
}

function renderGestionUsuariosTabla() {
  const todos = window._gestionUsuariosLista || [];
  const tbody = document.getElementById('admusr-tbody');
  const empty = document.getElementById('admusr-empty');
  const tableWrap = document.querySelector('#admusr-tabla')?.closest('.section');
  if (!tbody) return;

  const hoyStr = fechaHoy();

  // Filtros
  const q = (document.getElementById('admusr-search')?.value || '').toLowerCase().trim();
  const fEstado = document.getElementById('admusr-filter-estado')?.value || '';
  let lista = todos.slice();
  if (q) lista = lista.filter(u => nombreUsuarioMostrar(u).toLowerCase().includes(q));
  if (fEstado === 'activo')   lista = lista.filter(u => u.isAdmin || u.activo !== false);
  if (fEstado === 'inactivo') lista = lista.filter(u => !u.isAdmin && u.activo === false);
  // Más reciente primero
  lista.sort((a, b) => new Date(b.ultimoIngreso || 0) - new Date(a.ultimoIngreso || 0));

  if (!lista.length) {
    tbody.innerHTML = '';
    if (tableWrap) tableWrap.style.display = 'none';
    if (empty) empty.style.display = '';
    const info = document.getElementById('admusr-pag-info');
    if (info) info.textContent = '';
    return;
  }
  if (empty) empty.style.display = 'none';
  if (tableWrap) tableWrap.style.display = '';

  tbody.innerHTML = lista.map(u => {
    const activo = u.isAdmin || u.activo !== false;
    const rolBadge = u.isAdmin
      ? `<span class="badge badge-blue">Administrador</span>`
      : `<span class="badge" style="background:var(--bg2);color:var(--text);">Usuario</span>`;
    const dotColor = (u.ultimoIngreso || '').slice(0,10) === hoyStr ? 'var(--green)' : 'var(--muted)';
    return `
    <tr>
      <td>
        <div style="display:flex;align-items:center;gap:10px;min-width:0;">
          ${avatarUsuarioHTML(u, 34)}
          <span style="font-weight:600;font-size:.85rem;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px;">${nombreUsuarioMostrar(u)}</span>
        </div>
      </td>
      <td>${rolBadge}</td>
      <td>
        <span style="display:inline-flex;align-items:center;gap:6px;font-size:.82rem;color:var(--text);white-space:nowrap;">
          <span style="width:7px;height:7px;border-radius:50%;background:${dotColor};flex-shrink:0;"></span>${tiempoRelativo(u.ultimoIngreso)}
        </span>
      </td>
      <td style="color:var(--muted);font-size:.8rem;white-space:nowrap;">${u.ultimoIngreso ? fechaHoraCompleta(u.ultimoIngreso) : '—'}</td>
      <td><span class="badge ${activo?'badge-green':'badge-red'}">${activo?'Activo':'Desactivado'}</span></td>
      <td style="text-align:right;">
        ${u.isAdmin
          ? `<span style="font-size:.76rem;color:var(--muted);">Cuenta principal</span>`
          : `<div class="actions" style="justify-content:flex-end;">
               <button onclick="abrirEditarUsuario('${u.id}')" class="btn btn-ghost btn-sm">Editar</button>
               <button onclick="abrirCambiarPinUsuario('${u.id}')" class="btn btn-ghost btn-sm">Cambiar PIN</button>
               <button onclick="pedirCodigoDesactivar('${u.id}','${nombreUsuarioMostrar(u).replace(/'/g,"\\'")}',${activo})" class="btn btn-sm" style="border:1px solid var(--border);background:none;color:${activo?'var(--red)':'var(--green)'};">${activo?'Desactivar':'Activar'}</button>
             </div>`}
      </td>
    </tr>`;
  }).join('');

  const info = document.getElementById('admusr-pag-info');
  if (info) info.textContent = `Mostrando ${lista.length} de ${todos.length} usuario${todos.length===1?'':'s'}`;
}

// ── Exportar la lista de usuarios a CSV ──
function exportarUsuariosCSV() {
  const todos = window._gestionUsuariosLista || [];
  if (!todos.length) return toast('No hay usuarios para exportar', 'error');
  const filas = [['Nombre', 'Rol', 'Estado', 'Último ingreso']];
  todos.forEach(u => {
    const activo = u.isAdmin || u.activo !== false;
    filas.push([
      nombreUsuarioMostrar(u),
      u.isAdmin ? 'Administrador' : 'Usuario',
      activo ? 'Activo' : 'Desactivado',
      u.ultimoIngreso ? fechaHoraCompleta(u.ultimoIngreso) : 'Nunca'
    ]);
  });
  const csv = filas.map(f => f.map(c => `"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'usuarios_' + fechaHoy() + '.csv';
  a.click();
  URL.revokeObjectURL(url);
  toast('Lista de usuarios exportada', 'success');
}

// ── "Mis ingresos al sistema" — visible para cualquiera (admin o usuario),
// muestra el historial de accesos de la cuenta con la que se entró ──
async function renderMisIngresos() {
  const section = document.getElementById('config-mis-ingresos-section');
  const lista   = document.getElementById('config-mis-ingresos-lista');
  const ultimoEl = document.getElementById('config-mi-ultimo-ingreso');
  if (!section) return;
  section.style.display = '';
  if (lista) lista.innerHTML = '<p style="color:var(--muted);font-size:.85rem;padding:12px;">Cargando...</p>';

  const u = window.__CURRENT_USER;
  let historial = [];
  try {
    if (!u || u.isAdmin) {
      const snap = await window.__FB.getDoc(window.__FB.doc('config', 'app'));
      historial = snap?.exists?.() ? (snap.data().historialIngresos || []) : [];
    } else {
      const usuarios = window._usuariosCache || await window.__FB.getUsuarios();
      const uData = usuarios.find(x => x.id === u.id);
      historial = uData?.historialIngresos || [];
    }
  } catch (e) { console.warn('No se pudo cargar el historial de ingresos:', e); }

  window._misIngresos = [...historial].reverse(); // más reciente primero
  if (ultimoEl) ultimoEl.textContent = window._misIngresos.length ? tiempoRelativo(window._misIngresos[0]) : 'Nunca';
  pintarMisIngresos();
}

// Filtro del historial: todos, hoy, 7 días, 30 días o un día concreto
function filtrarMisIngresos(tipo, valor) {
  window._misIngFiltro = { tipo, valor };
  document.querySelectorAll('.cfg-ing-chip').forEach(c => c.classList.toggle('on', c.dataset.f === tipo));
  const fecha = document.getElementById('cfg-ing-fecha');
  if (fecha && tipo !== 'dia') fecha.value = '';
  pintarMisIngresos();
}

function pintarMisIngresos() {
  const lista = document.getElementById('config-mis-ingresos-lista');
  const info = document.getElementById('cfg-ing-conteo');
  if (!lista) return;
  const todos = window._misIngresos || [];
  const f = window._misIngFiltro || { tipo: 'todos' };
  const ahora = new Date();
  const inicioHoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate()).getTime();
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const filtrados = todos.filter(h => {
    const d = new Date(h); if (isNaN(d)) return false;
    if (f.tipo === 'hoy') return d.getTime() >= inicioHoy;
    if (f.tipo === '7') return d.getTime() >= inicioHoy - 6 * 864e5;
    if (f.tipo === '30') return d.getTime() >= inicioHoy - 29 * 864e5;
    if (f.tipo === 'dia') return ymd(d) === f.valor;
    return true;
  });
  if (info) info.textContent = `${filtrados.length} ${filtrados.length === 1 ? 'ingreso' : 'ingresos'}`;
  if (!todos.length) { lista.innerHTML = '<p class="cfg-ing-vacio">Sin registros de ingreso todavía.</p>'; return; }
  if (!filtrados.length) { lista.innerHTML = '<p class="cfg-ing-vacio">No hay ingresos en esa fecha.</p>'; return; }

  // «Jueves 24 de diciembre a las 9:25 a. m.»
  const ICO_ENTRADA = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>';
  const hoyS = ahora.toDateString(), ayerS = new Date(Date.now() - 864e5).toDateString();
  const actual = todos[0];
  lista.innerHTML = filtrados.map(h => {
    const d = new Date(h);
    let dia = d.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
    dia = dia.charAt(0).toUpperCase() + dia.slice(1);
    if (d.getFullYear() !== ahora.getFullYear()) dia += ' de ' + d.getFullYear();
    const etiqueta = d.toDateString() === hoyS ? 'Hoy' : d.toDateString() === ayerS ? 'Ayer' : '';
    const hora = d.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
    const esActual = h === actual;
    return `
    <div class="cfg-ing-fila${esActual ? ' actual' : ''}">
      <span class="cfg-ing-ico">${ICO_ENTRADA}</span>
      <span class="cfg-ing-txt"><span class="cfg-ing-t">${dia} a las ${hora}</span>
        <span class="cfg-ing-s">${esActual ? 'Sesión actual · ' : ''}${tiempoRelativo(h)}</span></span>
      ${etiqueta ? `<span class="cfg-ing-rel">${etiqueta}</span>` : ''}
    </div>`;
  }).join('');
  lista.scrollTop = 0;
}

function abrirModalNuevoUsuario() {
  document.getElementById('nu-nombre').value = '';
  document.getElementById('nu-pin').value = '';
  openModal('modal-nuevo-usuario');
}

async function guardarNuevoUsuario() {
  const nombre = document.getElementById('nu-nombre').value.trim();
  const pin    = document.getElementById('nu-pin').value.trim();
  if (!nombre) return toast('El nombre es obligatorio', 'error');
  if (!/^\d{4,8}$/.test(pin)) return toast('El PIN debe tener entre 4 y 8 dígitos', 'error');
  const id = 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2,5);
  const pinHash = await sha256(pin);
  if (await _pinRepetido(pinHash, null)) return toast('Ese PIN ya lo usa otra persona. Elige uno distinto.', 'error');
  try {
    await window.__FB.createUsuario(id, nombre, pinHash);
    closeModal('modal-nuevo-usuario');
    toast(`Usuario "${nombre}" creado `, 'success');
    renderConfigUsuarios();
  } catch(e) {
    toast('Error creando usuario', 'error');
    console.error(e);
  }
}

// ── Editar usuario ──
let _editUserId = null;
async function abrirEditarUsuario(id) {
  const usuarios = window._usuariosCache || await window.__FB.getUsuarios();
  const u = usuarios.find(x => x.id === id);
  if (!u) return;
  _editUserId = id;
  document.getElementById('eu-nombre').value = u.nombre || '';
  // Poblar checkboxes de módulos
  const cont = document.getElementById('eu-modulos');
  const activos = u.modulos || MODULOS_DISPONIBLES.map(m => m.id); // si no tiene, todos activos
  cont.innerHTML = MODULOS_DISPONIBLES.map(m => `
    <label style="display:flex;align-items:center;gap:8px;padding:6px 0;cursor:default;font-size:.85rem;">
      <input type="checkbox" value="${m.id}" ${activos.includes(m.id)?'checked':''} style="width:16px;height:16px;accent-color:var(--accent);">
      ${m.label}
    </label>`).join('');

  // Actividad: último ingreso + historial de esta cuenta
  document.getElementById('eu-ultimo-ingreso').textContent = tiempoRelativo(u.ultimoIngreso);
  const histEl = document.getElementById('eu-historial-ingresos');
  const historial = [...(u.historialIngresos || [])].reverse();
  histEl.innerHTML = historial.length
    ? historial.slice(0, 10).map((h, i) => `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:7px 0;${i>0?'border-top:1px solid var(--border-light);':''}">
          <span style="font-size:.8rem;color:var(--text);">${fechaHoraCompleta(h)}</span>
          <span style="font-size:.74rem;color:var(--muted);">${tiempoRelativo(h)}</span>
        </div>`).join('')
    : '<p style="color:var(--muted);font-size:.8rem;padding:8px 0;">Sin registros de ingreso todavía.</p>';

  openModal('modal-editar-usuario');
}

async function guardarEdicionUsuario() {
  if (!_editUserId) return;
  const nombre = document.getElementById('eu-nombre').value.trim();
  if (!nombre) return toast('El nombre es obligatorio', 'error');
  const modulosChecked = [...document.getElementById('eu-modulos').querySelectorAll('input:checked')].map(i => i.value);
  try {
    const { setDoc, doc } = window.__FB;
    await window.__FB.updateUsuario(_editUserId, { nombre, modulos: modulosChecked });
    closeModal('modal-editar-usuario');
    toast('Usuario actualizado ', 'success');
    renderConfigUsuarios();
  } catch(e) {
    toast('Error actualizando usuario', 'error');
    console.error(e);
  }
}

// ── Desactivar/Activar con código ──
let _toggleUserId = null, _toggleNombre = null, _toggleActivo = null;
function pedirCodigoDesactivar(id, nombre, activo) {
  _toggleUserId = id; _toggleNombre = nombre; _toggleActivo = activo;
  const inp = document.getElementById('du-codigo');
  const err = document.getElementById('du-error');
  const titulo = document.getElementById('du-titulo');
  if (inp) inp.value = '';
  if (err) { err.style.display='none'; err.textContent=''; }
  if (titulo) titulo.textContent = activo ? `Desactivar a "${nombre}"` : `Activar a "${nombre}"`;
  openModal('modal-desactivar-usuario');
  setTimeout(() => { if(inp) inp.focus(); }, 150);
}

async function confirmarDesactivarUsuario() {
  const entered2 = document.getElementById('du-codigo').value.trim();
  const err    = document.getElementById('du-error');
  const enteredHash2 = await sha256(entered2);
  const correctHash2 = localStorage.getItem('fp_pin_hash'); // solo admin puede desactivar
  if (enteredHash2 !== correctHash2) {
    if (err) { err.textContent='PIN incorrecto.'; err.style.display='block'; }
    document.getElementById('du-codigo').value = '';
    document.getElementById('du-codigo').classList.add('mov-del-shake');
    setTimeout(() => document.getElementById('du-codigo').classList.remove('mov-del-shake'), 500);
    return;
  }
  closeModal('modal-desactivar-usuario');
  try {
    await window.__FB.updateUsuario(_toggleUserId, { activo: !_toggleActivo });
    toast(`Usuario "${_toggleNombre}" ${_toggleActivo ? 'desactivado' : 'activado'}`, 'info');
    renderConfigUsuarios();
  } catch(e) {
    toast('Error actualizando usuario', 'error');
  }
}

function openModalNuevaDeuda() {
  // Limpiar campos
  ['d-nombre','d-total','d-cuota','d-interes'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const today = new Date().toISOString().split('T')[0];
  document.getElementById('d-fecha').value = today;
  document.getElementById('d-prox').value  = today;
  document.getElementById('d-tipo').value  = 'compra';
  onDeudaTipoChange();
  openModal('modal-nueva-deuda');
}

function clearMovFilters() {
  ['mov-filter-tipo','mov-filter-cat'].forEach(id=>{
    const el=document.getElementById(id); if(el) el.value='';
  });
  const s=document.getElementById('mov-filter-search'); if(s) s.value='';
  clearMovRango();
}

async function saveGastoModal() {
  const monto = getMontoValue('mg-monto');
  const desc = document.getElementById('mg-desc').value.trim();
  const fecha = document.getElementById('mg-fecha').value;
  const horaInput = document.getElementById('mg-hora')?.value;
  const cat = document.getElementById('mg-cat').value;
  const billeteraId = document.getElementById('mg-billetera').value;

  if (!monto || monto <= 0) return toast('El monto debe ser mayor a 0', 'error');
  if (!desc) return toast('La descripción es obligatoria', 'error');
  if (!billeteraId) return toast('Selecciona la billetera', 'error');

  // Validar saldo suficiente
  const saldo = saldoBilletera(billeteraId);
  if (monto > saldo) {
    const bill = getBilleteras().find(b => b.id === billeteraId);
    // Marcar el select en rojo
    const sel = document.getElementById('mg-billetera');
    if (sel) { sel.style.border = '2px solid var(--red)'; setTimeout(() => sel.style.border = '', 2500); }
    return toast(`Saldo insuficiente en ${bill?.nombre || 'la billetera'}. Disponible: ${fmt(saldo)} — Necesitas: ${fmt(monto)}`, 'error');
  }

  const bill = getBilleteras().find(b => b.id === billeteraId);
  // En un ajuste se puede marcar "No cobrar 4x1000"
  const sin4x1000 = !!document.getElementById('mg-sin-4x1000')?.checked;
  const cobra4x1000 = (bill?.cobra4x1000 || false) && !sin4x1000;
  const gmf = cobra4x1000 ? Math.round(monto * 0.004) : 0;

  // Convertir hora de input type=time (HH:MM, 24h) al formato interno de la app
  const hora = horaInput ? horaInputToInterno(horaInput) : horaActual();

  const _ts = Date.now();
  const _nuevoGasto = { id: uid(), fecha, hora, monto, desc, cat, billeteraId, ts: _ts };
  if (sin4x1000 && bill?.cobra4x1000) _nuevoGasto.sin4x1000 = true;
  STATE.db.gastos.push(_nuevoGasto);
  window._lastMovId = _nuevoGasto.id;
  if (gmf > 0) {
    STATE.db.gastos.push({
      id: uid(), fecha, hora, monto: gmf,
      desc: `4x1000 sobre ${fmt(monto)}`, cat: 'Impuestos', billeteraId, ts: _ts + 1
    });
  }

  // ── UI optimista: cerrar modal y pintar de inmediato; guardar en BD en segundo plano ──
  closeModal('modal-nuevo-gasto');
  renderAll();
  toast(gmf > 0 ? `Retiro registrado + 4x1000 (${fmt(gmf)})` : 'Retiro registrado', 'success');
  saveDb(['gastos']); // sin await — no bloquea la interfaz
}

function verMovimientosBilletera(id) {
  const b = getBilleteras().find(b=>b.id===id);
  if (!b) return;

  // Transferencias nuevas (colección separada, no legacy)
  const transfs = (STATE.db.transferencias || []).filter(t => !t.legado);

  // Todos los movimientos: ingresos, gastos Y transferencias
  const movs = [
    ...STATE.db.ingresos
      .filter(i => i.billeteraId === id && i.cat !== 'Transferencia')
      .map(i => ({...i, tipo:'ingreso'})),
    ...STATE.db.gastos
      .filter(g => g.billeteraId === id && g.cat !== 'Transferencia')
      .map(g => ({...g, tipo:'gasto'})),
    ...transfs
      .filter(t => t.origenId === id)
      .map(t => ({...t, tipo:'transferencia-salida', desc: `Transferencia → ${t.destinoNombre||''}`, fecha: t.fecha, hora: t.hora||''})),
    ...transfs
      .filter(t => t.destinoId === id)
      .map(t => ({...t, tipo:'transferencia-entrada', desc: `Transferencia ← ${t.origenNombre||''}`, fecha: t.fecha, hora: t.hora||''})),
  ].sort((a,b) => {
    const fd = (b.fecha||'').localeCompare(a.fecha||'');
    if (fd !== 0) return fd;
    const hd = convertirHora(b.hora) - convertirHora(a.hora);
    if (hd !== 0) return hd;
    return (b.ts||0) - (a.ts||0);
  });

  // Calcular saldo hacia ATRÁS desde el saldo real actual (siempre cuadra)
  // El saldo real es la fuente de verdad
  const saldoReal = saldoBilletera(id);
  let saldoAcc = saldoReal;
  const saldos = new Array(movs.length);
  for (let i = 0; i < movs.length; i++) {
    saldos[i] = saldoAcc; // saldo DESPUÉS de este movimiento
    const m = movs[i];
    // Revertir hacia atrás: deshacer el efecto de este movimiento
    if (m.tipo === 'ingreso' || m.tipo === 'transferencia-entrada') saldoAcc -= Number(m.monto);
    else saldoAcc += Number(m.monto);
  }

  const sec = document.getElementById('bill-movimientos');
  const title = document.getElementById('bill-mov-title');
  const tbody = document.getElementById('bill-mov-tbody');
  if (!sec) return;

  title.textContent = `Movimientos — ${b.nombre}`;
  sec.style.display = '';

  if (!movs.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:24px;font-style:italic">Sin movimientos registrados aún</td></tr>';
  } else {
    const tipoLabel = t => {
      if (t==='ingreso') return '<span class="badge badge-green">Ingreso</span>';
      if (t==='gasto') return '<span class="badge badge-red">Gasto</span>';
      if (t==='transferencia-entrada') return '<span class="badge" style="background:rgba(13,148,136,.12);color:var(--teal);">↙ Transferencia</span>';
      return '<span class="badge" style="background:rgba(100,116,139,.12);color:var(--muted);">↗ Transferencia</span>';
    };
    const esPositivo = t => t==='ingreso'||t==='transferencia-entrada';
    tbody.innerHTML = movs.map((m,i) => `
      <tr>
        <td style="white-space:nowrap">${m.fecha||'—'}</td>
        <td style="color:var(--muted);font-size:.8rem;white-space:nowrap">${m.hora||'—'}</td>
        <td>${m.fuente||m.desc||'—'}</td>
        <td>${tipoLabel(m.tipo)}</td>
        <td style="color:${esPositivo(m.tipo)?'var(--green)':'var(--red)'};font-weight:600;white-space:nowrap">
          ${esPositivo(m.tipo)?'+':'-'}${fmt(m.monto)}
        </td>
        <td style="font-weight:600;white-space:nowrap;color:${saldos[i]>=0?'var(--text)':'var(--red)'}">${fmt(saldos[i])}</td>
      </tr>`).join('');
  }

  sec.scrollIntoView({ behavior:'smooth', block:'nearest' });
}

function renderTablaTransferencias() {
  const sec = document.getElementById('bill-transferencias-sec');
  if (!sec) return;
  const transfs = (STATE.db.transferencias || []).slice().sort((a,b)=>(b.fecha||'').localeCompare(a.fecha||''));
  if (!transfs.length) {
    sec.innerHTML = `
      <div class="section" style="margin-top:20px;">
        <div class="section-header">
          <span class="section-title">Historial de transferencias entre billeteras</span>
        </div>
        <p style="color:var(--muted);font-size:.88rem;padding:20px;text-align:center;font-style:italic">Sin transferencias registradas aún.</p>
      </div>`;
    return;
  }
  const totalTransferido = transfs.reduce((a,t)=>a+Number(t.monto),0);
  sec.innerHTML = `
    <div class="section" style="margin-top:20px;">
      <div class="section-header">
        <span class="section-title">Historial de transferencias entre billeteras</span>
        <span style="font-size:.82rem;color:var(--muted)">${transfs.length} transferencias · Total movido: <strong>${fmt(totalTransferido)}</strong></span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Hora</th>
              <th>Descripción</th>
              <th>Origen</th>
              <th>Destino</th>
              <th>Monto</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${transfs.map(t => {
              const bOri = getBilleteras().find(b=>b.id===t.origenId);
              const bDst = getBilleteras().find(b=>b.id===t.destinoId);
              const oriNombre = bOri?.nombre || t.origenNombre || '—';
              const dstNombre = bDst?.nombre || t.destinoNombre || '—';
              return `<tr>
                <td style="white-space:nowrap">${t.fecha||'—'}</td>
                <td style="color:var(--muted);font-size:.8rem;white-space:nowrap">${t.hora||'—'}</td>
                <td>${t.desc||'—'}</td>
                <td><span class="badge badge-red" style="font-size:.75rem">${oriNombre}</span></td>
                <td><span class="badge badge-green" style="font-size:.75rem">${dstNombre}</span></td>
                <td style="font-weight:700;color:var(--accent);white-space:nowrap">${fmt(t.monto)}</td>
                <td><button class="btn btn-danger btn-sm" onclick="deleteTransferencia('${t.id}')" title="Eliminar transferencia">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                </button></td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

async function deleteTransferencia(id) {
  pedirPinParaAccion('Eliminar transferencia', async () => {
    STATE.db.transferencias = (STATE.db.transferencias||[]).filter(t=>t.id!==id);
    renderBilleteras();
    renderTablaTransferencias();
    await saveDb(['transferencias']);
    toast('Transferencia eliminada', 'info');
  });
}

function renderBilleteras() {
  const grid  = document.getElementById('bill-grid');
  const empty = document.getElementById('bill-empty');
  const bar   = document.getElementById('bill-total-bar');
  const all = getBilleteras();
  // Ocultas por usuario en localStorage (no compartido entre usuarios)
  const _ocultasKey = `fp_bill_ocultas_${window.__CURRENT_USER?.id||'admin'}`;
  const _ocultasSet = new Set(JSON.parse(localStorage.getItem(_ocultasKey)||'[]'));
  // Ordenadas de la que tiene más saldo a la que tiene menos
  const _saldos = new Map(all.map(b => [b.id, saldoBilletera(b.id)]));
  const _porSaldo = (a, b) => (_saldos.get(b.id) - _saldos.get(a.id)) || String(a.nombre).localeCompare(String(b.nombre));
  const list    = all.filter(b => !_ocultasSet.has(b.id)).sort(_porSaldo);
  const ocultas = all.filter(b => _ocultasSet.has(b.id)).sort(_porSaldo);

  const totalGeneral = list.reduce((a,b)=>a+saldoBilletera(b.id),0);

  if (bar) bar.innerHTML = `
    <div class="section" style="padding:14px 18px;">
      <div style="display:flex;align-items:center;gap:10px;">
        <!-- Info total -->
        <div style="flex:1;min-width:0;">
          <div style="font-size:.65rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:2px;">Total en billeteras</div>
          <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;">
            <div style="font-size:1.7rem;font-weight:800;color:${totalGeneral>=0?'var(--green)':'var(--red)'};line-height:1;">${fmt(totalGeneral)}</div>
            <div style="font-size:.72rem;color:var(--muted);">${list.length} billetera${list.length!==1?'s':''}${ocultas.length?' · '+ocultas.length+' oculta'+(ocultas.length!==1?'s':''):''} · de mayor a menor saldo</div>
          </div>
        </div>
        <!-- Botones: columna en móvil, fila en desktop -->
        <div class="bill-bar-btns">
          <button onclick="openModalTransferencia()" class="bill-bar-btn-sec">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>
            Transferir
          </button>
          <button onclick="openModalBilletera()" class="bill-bar-btn-pri">
            <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            Nueva billetera
          </button>
        </div>
      </div>
    </div>`;

  if (!all.length) {
    if(grid) grid.innerHTML = '';
    if(empty) empty.style.display = '';
    renderTablaTransferencias();
    return;
  }
  if(empty) empty.style.display = 'none';

  const BILL_SVG = {
    'Nequi':       `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="1" y="4" width="22" height="16" rx="2"/><circle cx="12" cy="12" r="2"/></svg>`,
    'Bancolombia': `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><polyline points="8 8 12 12 16 8"/></svg>`,
    'Efectivo':    `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="1" y="6" width="22" height="12" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M17 12h.01M7 12h.01"/></svg>`,
    'Daviplata':   `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>`,
    'Banco':       `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
    'BBVA':        `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="10"/><path d="M12 6v12M9 9h6a1 1 0 0 1 0 3H9a1 1 0 0 0 0 3h6"/></svg>`,
    'Ahorro':      `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z"/><circle cx="16" cy="13" r="1.5"/></svg>`,
    'PayPal':      `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>`,
    'Otro':        `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>`,
  };

  function billCard(b, esOculta=false) {
    const saldo = saldoBilletera(b.id);
    const svgIcon = BILL_SVG[b.tipo] || BILL_SVG['Otro'];
    const color = b.color || 'var(--accent)';
    const numIng = STATE.db.ingresos.filter(i=>i.billeteraId===b.id && i.cat!=='Transferencia').length;
    const numGas = STATE.db.gastos.filter(g=>g.billeteraId===b.id && g.cat!=='Transferencia').length;
    return `
    <div class="bill-card" data-bill-id="${b.id}" style="border-top:3px solid ${color};">
      <div class="bill-card-header">
        <div class="bill-icon-wrap" style="background:${color}1a;color:${color};">${svgIcon}</div>
        <div class="bill-info">
          <div class="bill-nombre">${b.nombre}</div>
          <div class="bill-meta">${numIng} ing · ${numGas} gas</div>
        </div>
        <div class="bill-card-btns">
          <button class="bill-card-btn" onclick="ocultarBilletera('${b.id}',${!esOculta})" title="${esOculta?'Mostrar':'Ocultar'}">
            ${esOculta
              ? '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
              : '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
            }
          </button>
          <button class="bill-card-btn" onclick="openModalBilletera('${b.id}')" title="Editar">
            <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button class="bill-card-btn danger" onclick="deleteBilletera('${b.id}')" title="Eliminar">
            <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6M9 6V4h6v2"/></svg>
          </button>
        </div>
      </div>
      <div class="bill-saldo" style="color:${saldo>=0?color:'var(--red)'};">${fmt(saldo)}</div>
      <div class="bill-actions">
        <button class="btn btn-ghost btn-sm" onclick="verMovimientosBilletera('${b.id}')">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>Movimientos
        </button>
        <button class="btn btn-ghost btn-sm" onclick="openModalTransferenciaDesde('${b.id}')" title="Transferir desde esta billetera">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;"><path d="M7 7h13l-3-3"/><path d="M17 17H4l3 3"/></svg>Transferir
        </button>
      </div>
    </div>`;
  }

  if (!all.length) {
    if(grid) grid.innerHTML = '';
    if(empty) empty.style.display = '';
    renderTablaTransferencias();
    return;
  }
  if(empty) empty.style.display = 'none';

  // Si ya estás viendo el módulo, las tarjetas se deslizan a su nuevo lugar
  const _antes = (STATE.currentPage === 'billeteras') ? _posicionesBilleteras(grid) : null;
  // Billeteras visibles (puede estar vacío si todas están ocultas)
  grid.innerHTML = list.length
    ? list.map(b => billCard(b, false)).join('')
    : '<p style="color:var(--muted);font-size:.85rem;grid-column:1/-1;padding:8px 0;">Todas las billeteras están ocultas. Expande la sección de abajo para verlas.</p>';

  if (_antes) _animarReordenBilleteras(grid, _antes);
  // Sección ocultas (el elemento siempre existe en el HTML)
  const ocultasEl = document.getElementById('bill-ocultas-sec');
  if (!ocultasEl) { renderTablaTransferencias(); return; }
  if (ocultas.length) {
    const expanded = localStorage.getItem('bill_ocultas_expanded') === 'true';
    ocultasEl.innerHTML = `
      <div style="margin-top:20px;">
        <button onclick="toggleBillOcultas()" style="display:flex;align-items:center;gap:8px;background:none;border:none;cursor:default;padding:0;margin-bottom:${expanded?'12px':'0'};">
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
          <span style="font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);">Billeteras ocultas (${ocultas.length})</span>
          <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2.5" style="transition:transform .2s;transform:rotate(${expanded?'180':'0'}deg)"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        <div id="bill-ocultas-grid" style="display:${expanded?'grid':'none'};" class="bill-grid">
          ${ocultas.map(b => billCard(b, true)).join('')}
        </div>
      </div>`;
  } else {
    ocultasEl.innerHTML = '';
  }

  renderTablaTransferencias();
}

// ── Reordenamiento animado de billeteras (técnica FLIP) ──
// Se guarda dónde estaba cada tarjeta, se redibuja ya ordenada y cada una
// parte de su posición anterior hasta la nueva con un movimiento suave.
function _posicionesBilleteras(grid) {
  const m = new Map();
  grid.querySelectorAll('.bill-card[data-bill-id]').forEach(el => m.set(el.dataset.billId, el.getBoundingClientRect()));
  return m.size ? m : null;
}
function _animarReordenBilleteras(grid, antes) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  grid.querySelectorAll('.bill-card[data-bill-id]').forEach((el, i) => {
    const r0 = antes.get(el.dataset.billId);
    const r1 = el.getBoundingClientRect();
    if (!r0) { // billetera nueva o que se volvió a mostrar
      el.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.22,.8,.3,1)', delay: 80 });
      return;
    }
    const dx = r0.left - r1.left, dy = r0.top - r1.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.style.zIndex = '2';
    const a = el.animate([
      { transform: `translate(${dx}px, ${dy}px)` },
      { transform: `translate(${dx * .4}px, ${dy * .4}px) scale(1.02)`, offset: .45 },
      { transform: 'none' }
    ], { duration: 650, easing: 'cubic-bezier(.45,.05,.25,1)', delay: Math.min(i, 6) * 30 });
    a.onfinish = a.oncancel = () => { el.style.zIndex = ''; };
  });
}

/* ── Acceso rápido: ingreso/gasto desde cualquier módulo ── */
// Se abren encima del módulo actual: al guardar te quedas donde estabas
function openModalIngresoRapido() { openModalNuevoIngreso(); }
function openModalGastoRapido() { openModalNuevoGasto(); }

function toggleBillOcultas() {
  const expanded = localStorage.getItem('bill_ocultas_expanded') === 'true';
  localStorage.setItem('bill_ocultas_expanded', expanded ? 'false' : 'true');
  renderBilleteras();
}

function ocultarBilletera(id, ocultar) {
  const _ocultasKey = `fp_bill_ocultas_${window.__CURRENT_USER?.id||'admin'}`;
  const _ocultasSet = new Set(JSON.parse(localStorage.getItem(_ocultasKey)||'[]'));
  if (ocultar) _ocultasSet.add(id);
  else          _ocultasSet.delete(id);
  localStorage.setItem(_ocultasKey, JSON.stringify([..._ocultasSet]));
  renderBilleteras();
}

// Poblar todos los selects de billetera en los formularios
function populateBilleteraSelects() {
  const ids = ['i-billetera','g-billetera','m-cobro-billetera','m-abonar-billetera', 'pr-billetera'];
  const list = getBilleteras();
  ids.forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = '<option value="">Sin asignar</option>';
    list.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = (BILL_ICONOS[b.tipo]||'') + ' ' + b.nombre + ' — ' + fmt(saldoBilletera(b.id));
      if (b.id === cur) opt.selected = true;
      sel.appendChild(opt);
    });
  });
}

// ── Actualizar saldo billetera en el dashboard ──
function getBilleteraSaldo(id) { return saldoBilletera(id); }

// ── Inyectar resumen de billeteras en el dashboard ──
function renderBilleterasDashWidget() {
  const el = document.getElementById('dash-billeteras-widget');
  // Widget is now hidden — the hero balance shows the total
  // We keep this function but suppress the widget to avoid duplication
  if (!el) return;
  const list = getBilleteras();
  if (!list.length) { el.style.display = 'none'; return; }
  // Show a compact mini-list only if user wants it (hidden by default now)
  // Always hide the widget — the new balance hero shows total
  el.style.display = 'none';
  return;
  const total = list.reduce((a,b)=>a+saldoBilletera(b.id),0);
  el.innerHTML = `
    <div class="section-header"><span class="section-title"> Mis billeteras</span>
      <button class="btn btn-ghost btn-sm" onclick="navigate('billeteras')">Ver todas →</button>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;">
      ${list.map(b=>{
        const s=saldoBilletera(b.id);
        const c=b.color||'var(--accent)';
        return `<div style="background:var(--bg2);border-radius:var(--radius-sm);padding:10px 12px;border-left:3px solid ${c}">
          <div style="font-size:.8rem;font-weight:600;color:var(--text)">${BILL_ICONOS[b.tipo]||''} ${b.nombre}</div>
          <div style="font-size:1rem;font-weight:700;color:${s>=0?c:'var(--red)'};">${fmt(s)}</div>
        </div>`;
      }).join('')}
    </div>
    <div style="margin-top:10px;font-size:.82rem;color:var(--muted);text-align:right">Total: <strong style="color:var(--green)">${fmt(total)}</strong></div>`;
}

/* ============================================================
   REPORTES & MÉTRICAS
   ============================================================ */
function renderReportes() {
  // Evita recalcular y redibujar la gráfica SVG en cada guardado si el usuario
  // no está viendo esta página — es el cálculo más pesado de renderAll().
  // Al navegar a "reportes", navigate() vuelve a llamar renderAll() y aquí sí se dibuja.
  if (STATE.currentPage !== 'reportes') return;
  const periodoSel = document.getElementById('rep-periodo');
  const mesDetSel  = document.getElementById('rep-mes-detalle');
  if (!periodoSel) return;

  const nMeses = parseInt(periodoSel.value) || 6;
  const now    = new Date();

  const meses = [];
  for (let i = nMeses - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    meses.push(d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0'));
  }

  // Populate mes detalle select
  if (mesDetSel) {
    const curMesDet = mesDetSel.value;
    mesDetSel.innerHTML = '<option value="">— Ver detalle de un mes —</option>';
    [...meses].reverse().forEach(m => {
      const o = document.createElement('option');
      o.value = m; o.textContent = monthLabel(m);
      if (m === curMesDet) o.selected = true;
      mesDetSel.appendChild(o);
    });
  }

  // Datos por mes
  const datos = meses.map(m => {
    const ings  = STATE.db.ingresos.filter(i => ym(i.fecha) === m);
    const gass  = STATE.db.gastos.filter(g => ym(g.fecha) === m);
    const totalIng = ings.reduce((a,b) => a+Number(b.monto), 0);
    const totalGas = gass.reduce((a,b) => a+Number(b.monto), 0);
    return { m, ings, gass, totalIng, totalGas, balance: totalIng - totalGas };
  });

  const totIng = datos.reduce((a,d)=>a+d.totalIng, 0);
  const totGas = datos.reduce((a,d)=>a+d.totalGas, 0);
  const bal    = totIng - totGas;
  const mejorMes = datos.length ? datos.reduce((a,d)=>d.balance>a.balance?d:a, datos[0]) : null;

  // KPIs
  const kpisEl = document.getElementById('rep-kpis');
  if (kpisEl) {
    kpisEl.innerHTML = `
      <div class="stat-card green">
        <div class="stat-icon-box"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg></div>
        <div class="stat-body"><div class="stat-label">Total ingresos</div><div class="stat-value positive">${fmt(totIng)}</div><div class="stat-sub">${nMeses} meses</div></div>
      </div>
      <div class="stat-card red">
        <div class="stat-icon-box"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></div>
        <div class="stat-body"><div class="stat-label">Total gastos</div><div class="stat-value negative">${fmt(totGas)}</div><div class="stat-sub">${nMeses} meses</div></div>
      </div>
      <div class="stat-card ${bal>=0?'green':'red'}">
        <div class="stat-icon-box"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg></div>
        <div class="stat-body"><div class="stat-label">Balance período</div><div class="stat-value ${bal>=0?'positive':'negative'}">${fmt(bal)}</div></div>
      </div>
      <div class="stat-card blue">
        <div class="stat-icon-box"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></div>
        <div class="stat-body"><div class="stat-label">Mejor mes</div><div class="stat-value" style="font-size:.95rem;">${mejorMes ? monthLabel(mejorMes.m) : '—'}</div><div class="stat-sub">${mejorMes ? fmt(mejorMes.balance) : ''}</div></div>
      </div>`;
  }

  // Gráfica de barras SVG
  drawRepBarChart(datos);

  // Tabla como cards
  const tablaEl = document.getElementById('rep-tabla-cards');
  if (tablaEl) {
    tablaEl.innerHTML = [...datos].reverse().map(d => {
      const b = d.balance;
      const pctGas = d.totalIng > 0 ? Math.min(100, Math.round(d.totalGas/d.totalIng*100)) : 0;
      return `
        <div style="display:flex;align-items:center;gap:12px;padding:11px 20px;border-bottom:1px solid var(--border);">
          <div style="width:80px;flex-shrink:0;font-size:.82rem;font-weight:600;color:var(--text);">${monthLabel(d.m)}</div>
          <div style="flex:1;min-width:0;">
            <div style="display:flex;justify-content:space-between;font-size:.72rem;color:var(--muted);margin-bottom:3px;">
              <span>${fmt(d.totalIng)}</span><span>${fmt(d.totalGas)}</span>
            </div>
            <div style="height:5px;background:var(--border);border-radius:10px;overflow:hidden;">
              <div style="height:100%;width:${pctGas}%;background:${pctGas>90?'var(--red)':pctGas>70?'var(--yellow)':'var(--accent)'};border-radius:10px;transition:width .3s;"></div>
            </div>
          </div>
          <div style="font-weight:700;font-size:.88rem;color:${b>=0?'var(--green)':'var(--red)'};flex-shrink:0;min-width:72px;text-align:right;">${fmt(b)}</div>
        </div>`;
    }).join('');
  }

  // Detalle mes
  const mesDet = mesDetSel?.value;
  const detEl  = document.getElementById('rep-detalle-mes');
  if (mesDet && detEl) {
    detEl.style.display = '';
    const dMes = datos.find(d=>d.m===mesDet) || { ings:[], gass:[] };
    const topGas = [...dMes.gass].sort((a,b)=>Number(b.monto)-Number(a.monto)).slice(0,8);
    const topIng = [...dMes.ings].sort((a,b)=>Number(b.monto)-Number(a.monto)).slice(0,8);
    const topGasEl = document.getElementById('rep-top-gastos');
    const topIngEl = document.getElementById('rep-top-ingresos');
    const itemRow = (label, monto, color, cat) => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border-light);">
        <div style="min-width:0;">
          <div style="font-size:.83rem;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px;">${label}</div>
          <div style="font-size:.7rem;color:var(--muted);">${cat||''}</div>
        </div>
        <span style="font-weight:700;font-size:.88rem;color:${color};flex-shrink:0;margin-left:8px;">${fmt(monto)}</span>
      </div>`;
    if (topGasEl) topGasEl.innerHTML = topGas.length ? topGas.map(g=>itemRow(g.desc||'—', g.monto, 'var(--red)', g.cat)).join('') : '<p style="color:var(--muted);font-size:.82rem;padding:8px 0;">Sin gastos</p>';
    if (topIngEl) topIngEl.innerHTML = topIng.length ? topIng.map(i=>itemRow(i.fuente||i.desc||'—', i.monto, 'var(--green)', i.cat)).join('') : '<p style="color:var(--muted);font-size:.82rem;padding:8px 0;">Sin ingresos</p>';
  } else if (detEl) {
    detEl.style.display = 'none';
  }
}

function drawRepBarChart(datos) {
  const container = document.getElementById('rep-bar-chart');
  if (!container || !datos.length) return;

  const maxVal = Math.max(...datos.map(d => Math.max(d.totalIng, d.totalGas)), 1);
  const barH   = 140;
  // El gráfico siempre cabe en el ancho disponible (antes en el celular se
  // salía por la derecha y no se veían los últimos meses).
  const totalW = Math.max(240, container.clientWidth || 320);
  const groupW = (totalW - 40) / datos.length;
  const barW   = Math.max(6, Math.min(48, Math.floor((groupW - 8) / 2.4)));
  const gap    = Math.max(2, Math.round(barW * 0.4));
  const labelH = 28;
  const totalH = barH + labelH + 24;

  let svg = `<svg width="100%" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" xmlns="http://www.w3.org/2000/svg" style="display:block;">`;

  datos.forEach((d, i) => {
    const x = 20 + i * groupW + (groupW - (barW * 2 + gap)) / 2;
    const hIng = d.totalIng > 0 ? Math.max(3, Math.round(d.totalIng / maxVal * barH)) : 0;
    const hGas = d.totalGas > 0 ? Math.max(3, Math.round(d.totalGas / maxVal * barH)) : 0;
    const hBal = Math.abs(d.balance) > 0 ? Math.max(2, Math.round(Math.abs(d.balance) / maxVal * barH)) : 0;
    const balColor = d.balance >= 0 ? '#059669' : '#dc2626';

    // Barra ingresos
    svg += `<rect x="${x}" y="${barH - hIng + 8}" width="${barW}" height="${hIng}" rx="3" fill="#111827" opacity=".85"/>`;
    // Barra gastos
    svg += `<rect x="${x + barW + gap}" y="${barH - hGas + 8}" width="${barW}" height="${hGas}" rx="3" fill="#dc2626" opacity=".75"/>`;
    // Línea balance
    const balY = d.balance >= 0 ? barH - hBal + 8 : barH + 8;
    svg += `<rect x="${x}" y="${balY}" width="${barW * 2 + gap}" height="2" rx="1" fill="${balColor}" opacity=".6"/>`;

    // Etiqueta mes
    const label = monthLabel(d.m).slice(0,3);
    svg += `<text x="${x + barW + gap/2}" y="${barH + 24}" text-anchor="middle" font-size="10" fill="#64748b" font-family="system-ui,sans-serif">${label}</text>`;
  });

  // Línea base
  svg += `<line x1="16" y1="${barH + 8}" x2="${totalW - 4}" y2="${barH + 8}" stroke="#e2e8f0" stroke-width="1"/>`;
  svg += '</svg>';

  container.innerHTML = svg;
}


// ── Forzar sincronización con Firebase ──
async function forceSyncFirebase() {
  if (!window.__FB || !window.__FB.ready) {
    toast('Firebase no está conectado. Revisa tu conexión o configura las credenciales.', 'error');
    return;
  }
  showLoadingOverlay('Sincronizando con Firebase...');
  try {
    await saveDb();
    hideLoadingOverlay();
    toast('Sincronización completada', 'success');
    updateFbStatus(true);
  } catch (err) {
    hideLoadingOverlay();
    toast('Error de sincronización: ' + err.message, 'error');
  }
}

function exportData() {
  const exportData = {
    ...STATE.db,
    _meta: {
      exportDate: new Date().toISOString(),
      version: 'finanzas-pro-v2',
      firebase: window.__FB?.ready ? 'connected' : 'offline'
    }
  };
  const json = JSON.stringify(exportData, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url;
  a.download = 'finanzas_backup_' + fechaHoy() + '.json';
  a.click();
  URL.revokeObjectURL(url);
  toast('Backup exportado correctamente', 'success');
}

// ── Importar backup JSON ──
function importBackup() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      // Validar que tiene la estructura correcta
      const keys = ['ingresos','gastos','deudas'];
      if (!keys.every(k => Array.isArray(data[k]))) {
        return toast('Archivo de backup inválido', 'error');
      }
      if (!await appConfirm('Importar backup', '¿Importar este backup? Se reemplazarán todos los datos actuales por los del archivo.', { tipo: 'warning', textoConfirmar: 'Importar', textoCancelar: 'Cancelar' })) return;
      delete data._meta; // quitar metadatos del export
      STATE.db = {
        ingresos:       data.ingresos       || [],
        gastos:         data.gastos         || [],
        deudas:         data.deudas         || [],
        pass:           data.pass           || [],
        prestamos:      data.prestamos      || [],
        gastosFijos:    data.gastosFijos    || [],
        inversiones:    data.inversiones    || [],
        ventasInv:      data.ventasInv      || [],
        billeteras:     data.billeteras     || [],
        transferencias: data.transferencias || [],
      };
      showLoadingOverlay('Importando datos...');
      await saveDb();
      hideLoadingOverlay();
      renderAll();
      toast('Backup importado correctamente', 'success');
    } catch (err) {
      hideLoadingOverlay();
      toast('Error al importar: ' + err.message, 'error');
    }
  };
  input.click();
}

/* ============================================================
   UTILS
   ============================================================ */
function clearForm(ids) {
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
}

// Los modales ya NO se cierran al hacer clic afuera (fuera del cuadro) —
// esto evita perder lo que se estaba llenando en un formulario por un clic
// accidental. Ahora solo se cierran con su botón "Cancelar", la "✕", o al
// guardar. (Antes solo un par de modales estaban "protegidos"; ahora aplica
// a todos por igual.)
const MODALES_PROTEGIDOS = [];

// Redraw charts on resize
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (STATE.currentPage === 'reportes') {
      renderReportes();
    }
  }, 200);
});
/* ============================================================
   MOVIMIENTOS – PERIOD PICKER
   ============================================================ */
(function() {
  // Internal state
  let _calBaseYear, _calBaseMonth; // left calendar month
  let _selStart = null, _selEnd = null, _hoverDate = null;
  let _picking = false; // true while selecting range (first click done)
  let _activeQuick = 'mes';

  function toYMD(d) {
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  function fromYMD(s) { return s ? new Date(s + 'T12:00:00') : null; }

  function initCalBase() {
    const hoy = new Date();
    _calBaseYear = hoy.getFullYear();
    _calBaseMonth = hoy.getMonth(); // 0-indexed
  }

  /* ── Toggle picker ── */
  window.toggleMovPeriodoPicker = function() {
    const picker = document.getElementById('mov-periodo-picker');
    if (!picker) return;
    const open = picker.style.display !== 'none';
    if (open) { picker.style.display = 'none'; return; }
    initCalBase();
    renderMovCal();
    picker.style.display = 'block';
  };

  // El picker detiene su propio bubbling — así los clicks internos no llegan al document
  document.addEventListener('DOMContentLoaded', function() {
    const picker = document.getElementById('mov-periodo-picker');
    if (picker) {
      picker.addEventListener('click', function(e) { e.stopPropagation(); });
    }
  });

  // Cierre al hacer click fuera (solo llega aquí si no fue dentro del picker)
  document.addEventListener('click', function(e) {
    const picker = document.getElementById('mov-periodo-picker');
    const btn = document.getElementById('mov-periodo-btn');
    if (!picker || picker.style.display === 'none') return;
    if (btn && btn.contains(e.target)) return;
    picker.style.display = 'none';
  });

  /* ── Navigate months ── */
  window.movCalNav = function(dir) {
    _calBaseMonth += dir;
    if (_calBaseMonth > 11) { _calBaseMonth = 0; _calBaseYear++; }
    if (_calBaseMonth < 0)  { _calBaseMonth = 11; _calBaseYear--; }
    renderMovCal();
  };

  /* ── Quick presets ── */
  window.applyMovQuick = function(q) {
    _activeQuick = q;
    document.querySelectorAll('.mov-quick-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.q === q);
    });
    const hoy = new Date();
    const hoyYMD = toYMD(hoy);

    if (q === 'hoy') {
      _selStart = hoyYMD; _selEnd = hoyYMD;
    } else if (q === 'ayer') {
      const ay = new Date(hoy); ay.setDate(ay.getDate()-1);
      _selStart = _selEnd = toYMD(ay);
    } else if (q === '7d') {
      const d = new Date(hoy); d.setDate(d.getDate()-6);
      _selStart = toYMD(d); _selEnd = hoyYMD;
    } else if (q === '30d') {
      const d = new Date(hoy); d.setDate(d.getDate()-29);
      _selStart = toYMD(d); _selEnd = hoyYMD;
    } else if (q === 'mes') {
      const y = hoy.getFullYear(), m = String(hoy.getMonth()+1).padStart(2,'0');
      const last = new Date(hoy.getFullYear(), hoy.getMonth()+1, 0);
      _selStart = `${y}-${m}-01`; _selEnd = toYMD(last);
    } else if (q === 'mesant') {
      const d = new Date(hoy.getFullYear(), hoy.getMonth(), 0);
      const ini = new Date(d.getFullYear(), d.getMonth(), 1);
      _selStart = toYMD(ini); _selEnd = toYMD(d);
    } else if (q === 'todo') {
      _selStart = null; _selEnd = null;
    }

    _picking = false;
    updateRangeLabel();
    renderMovCal();
    // Auto-apply for quick presets
    applyMovPicker();
  };

  /* ── Apply & close ── */
  window.applyMovPicker = function() {
    const desde = document.getElementById('mov-filter-desde');
    const hasta = document.getElementById('mov-filter-hasta');
    if (desde) desde.value = _selStart || '';
    if (hasta) hasta.value = _selEnd || '';

    // Update button label
    updatePeriodoBtnLabel();
    document.getElementById('mov-periodo-picker').style.display = 'none';
    renderMovimientos();
  };

  window.cancelMovPicker = function() {
    document.getElementById('mov-periodo-picker').style.display = 'none';
  };

  function updatePeriodoBtnLabel() {
    const lbl = document.getElementById('mov-periodo-label');
    if (!lbl) return;
    if (!_selStart && !_selEnd) { lbl.textContent = 'Ver todo'; return; }
    const labels = { hoy:'Hoy', ayer:'Ayer', '7d':'Últimos 7 días', '30d':'Últimos 30 días', mes:'Este mes', mesant:'Mes pasado' };
    if (labels[_activeQuick] && _activeQuick !== 'todo') {
      lbl.textContent = labels[_activeQuick];
    } else if (_selStart && _selEnd && _selStart !== _selEnd) {
      lbl.textContent = `${formatDateShort(_selStart)} → ${formatDateShort(_selEnd)}`;
    } else if (_selStart) {
      lbl.textContent = formatDateShort(_selStart);
    } else {
      lbl.textContent = 'Ver todo';
    }
  }

  function formatDateShort(ymd) {
    if (!ymd) return '';
    const [y,m,d] = ymd.split('-');
    const meses = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
    return `${parseInt(d)}/${meses[parseInt(m)-1]}/${y}`;
  }

  function updateRangeLabel() {
    const el = document.getElementById('mov-cal-range-label');
    if (!el) return;
    if (!_selStart) { el.textContent = ''; return; }
    const s = formatDateShort(_selStart);
    const e = _selEnd ? formatDateShort(_selEnd) : '...';
    el.textContent = `${s} → ${e}`;
  }

  /* ── Render both calendars ── */
  function renderMovCal() {
    renderOneMovCal('left',  _calBaseYear, _calBaseMonth);
    let ry = _calBaseYear, rm = _calBaseMonth + 1;
    if (rm > 11) { rm = 0; ry++; }
    renderOneMovCal('right', ry, rm);

    const meses = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
    const tl = document.getElementById('mov-cal-title-l');
    const tr = document.getElementById('mov-cal-title-r');
    if (tl) tl.textContent = `${meses[_calBaseMonth]} ${_calBaseYear}`;
    if (tr) tr.textContent = `${meses[rm]} ${ry}`;
    setupCalListeners();
    updateRangeLabel();
  }

  function renderOneMovCal(side, year, month) {
    const el = document.getElementById(`mov-cal-${side}`);
    if (!el) return;
    const dias = ['LU','MA','MI','JU','VI','SA','DO'];
    const hoyYMD = toYMD(new Date());

    let html = dias.map(d => `<div class="mov-cal-header">${d}</div>`).join('');

    const firstDay = new Date(year, month, 1);
    let startDow = firstDay.getDay();
    startDow = startDow === 0 ? 6 : startDow - 1;

    const daysInMonth = new Date(year, month+1, 0).getDate();
    const prevDays = new Date(year, month, 0).getDate();

    // Prev month padding
    for (let i = startDow - 1; i >= 0; i--) {
      const d = prevDays - i;
      const m2 = month - 1 < 0 ? 11 : month - 1;
      const y2 = month - 1 < 0 ? year - 1 : year;
      const ymd = `${y2}-${String(m2+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      html += `<div class="mov-cal-day other-month" data-ymd="${ymd}" data-other="1">${d}</div>`;
    }

    // Current month
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      const cls = getDayClass(ymd, hoyYMD);
      html += `<div class="mov-cal-day ${cls}" data-ymd="${ymd}" data-other="0">${d}</div>`;
    }

    // Next month padding
    const totalCells = startDow + daysInMonth;
    const remaining = totalCells % 7 === 0 ? 0 : 7 - (totalCells % 7);
    for (let d = 1; d <= remaining; d++) {
      const m2 = month + 1 > 11 ? 0 : month + 1;
      const y2 = month + 1 > 11 ? year + 1 : year;
      const ymd = `${y2}-${String(m2+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      html += `<div class="mov-cal-day other-month" data-ymd="${ymd}" data-other="1">${d}</div>`;
    }

    el.innerHTML = html;
  }

  function setupCalListeners() {
    ['mov-cal-left','mov-cal-right'].forEach(id => {
      const el = document.getElementById(id);
      if (!el || el._calReady) return;
      el._calReady = true;
      el.addEventListener('click', function(e) {
        const day = e.target.closest('[data-ymd]');
        if (day) movCalDayClick(day.dataset.ymd);
      });
      el.addEventListener('mouseover', function(e) {
        const day = e.target.closest('[data-ymd]');
        if (day) movCalHover(day.dataset.ymd);
      });
    });
  }

  function getDayClass(ymd, hoyYMD) {
    let cls = '';
    if (ymd === hoyYMD) cls += ' today';
    const effEnd = (_picking && _hoverDate) ? (_hoverDate > _selStart ? _hoverDate : _selStart) : _selEnd;
    const effStart = (_picking && _hoverDate && _hoverDate < _selStart) ? _hoverDate : _selStart;

    if (_selStart && ymd === _selStart) cls += ' range-start';
    if (effEnd && ymd === effEnd && ymd !== _selStart) cls += ' range-end';
    if (effStart && effEnd && ymd > effStart && ymd < effEnd) cls += ' in-range';
    if (_selStart && !effEnd && ymd === _selStart) cls += ' range-end'; // single day
    return cls;
  }

  /* ── Day click ── */
  window.movCalDayClick = function(ymd) {
    if (!_picking || !_selStart) {
      // First click
      _selStart = ymd; _selEnd = null;
      _picking = true;
      _activeQuick = 'custom';
      document.querySelectorAll('.mov-quick-btn').forEach(b => b.classList.remove('active'));
    } else {
      // Second click
      if (ymd < _selStart) { _selEnd = _selStart; _selStart = ymd; }
      else { _selEnd = ymd; }
      _picking = false;
    }
    updateRangeLabel();
    renderMovCal();
  };

  window.movCalHover = function(ymd) {
    if (!_picking) return;
    _hoverDate = ymd;
    // Actualizar solo clases CSS sin destruir el DOM
    const hoyYMD = toYMD(new Date());
    document.querySelectorAll('.mov-cal-day[data-ymd]').forEach(el => {
      const d = el.dataset.ymd;
      const isOther = el.dataset.other === '1';
      el.className = 'mov-cal-day' + (isOther ? ' other-month' : '') + getDayClass(d, hoyYMD);
    });
    updateRangeLabel();
  };

  /* ── Override old functions to keep compatibility ── */
  window.setMovRangoMesActual = function() { applyMovQuick('mes'); };
  window.clearMovRango = function() { applyMovQuick('todo'); };

  /* ── Init on load: set to "Este mes" ── */
  document.addEventListener('DOMContentLoaded', function() {
    applyMovQuick('mes');
  });

})();
window.addEventListener('resize', updateMovFABVisibility);
window.addEventListener('load', () => { updateMovFABVisibility(); updateMovResumenMobile(); poblarMovMesMobile(); });
/* ============================================================
   PROTECCIÓN CONTRA DOBLE TOQUE EN BOTONES DE GUARDAR
   En el celular, con la red lenta, es fácil tocar "Guardar" dos o tres
   veces y se registraba el movimiento repetido. Se ignoran los toques
   extra sobre el mismo botón durante 1,2 s.
   ============================================================ */
(function () {
  const ACCION = /^\s*(save|registrar|confirmar|guardar|ejecutar|agregar|descargar|actualizar|deleteAll)/i;
  document.addEventListener('click', e => {
    const btn = e.target.closest && e.target.closest('button');
    if (!btn) return;
    const oc = btn.getAttribute('onclick') || '';
    if (!ACCION.test(oc) && btn.id !== 'mpf-confirmar') return;
    const ahora = Date.now();
    if (btn._ultimoToque && ahora - btn._ultimoToque < 1200) {
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    btn._ultimoToque = ahora;
  }, true);
})();


/* ============================================================
   TABLAS EN CELULAR
   En pantallas angostas cada fila de una tabla se muestra como una
   tarjeta con "etiqueta: valor". Aquí se copia el título de cada
   columna a sus celdas (data-label) para que el CSS pueda mostrarlo.
   ============================================================ */
function etiquetarTablas(root) {
  (root || document).querySelectorAll('table.data-table').forEach(tabla => {
    // Solo el texto propio del encabezado (algunos traen menús de filtro dentro)
    const ths = [...tabla.querySelectorAll('thead th')].map(th =>
      th.dataset.label ?? [...th.childNodes].filter(n => n.nodeType === 3 || (n.nodeType === 1 && /^(SPAN|B|STRONG)$/.test(n.tagName) && !n.querySelector('button,select,input')))
        .map(n => n.textContent).join(' ').replace(/\s+/g, ' ').trim().slice(0, 24));
    if (!ths.length) return;
    tabla.querySelectorAll('tbody tr').forEach(tr => {
      let col = 0;
      [...tr.children].forEach(td => {
        if (!td.hasAttribute('data-label')) td.setAttribute('data-label', ths[col] || '');
        col += Number(td.getAttribute('colspan') || 1);
      });
    });
  });
}
(function () {
  let pendiente = false;
  const obs = new MutationObserver(() => {
    if (pendiente) return; pendiente = true;
    requestAnimationFrame(() => { pendiente = false; etiquetarTablas(); });
  });
  const iniciar = () => { etiquetarTablas(); obs.observe(document.body, { childList: true, subtree: true }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();

// Al girar el teléfono o cambiar el tamaño, el gráfico de Reportes se ajusta al nuevo ancho
window.addEventListener('resize', (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => { if (STATE.currentPage === 'reportes' && typeof renderReportes === 'function') renderReportes(); }, 250); }; })());


/* ============================================================
   ANIMACIONES: cifras que cuentan hasta su valor y título que cambia suave
   ============================================================ */
function animarCifra(el, ms = 650) {
  if (!el || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  const final = el.textContent;
  const m = final.match(/^([^\d-]*)(-?)([\d.]+)(.*)$/);
  if (!m) return;
  const objetivo = Number(m[3].replace(/\./g, ''));
  if (!objetivo || objetivo < 10) return;
  const t0 = performance.now();
  cancelAnimationFrame(el._cifraRaf); el._cifraEscrito = undefined;
  const paso = now => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    // Si otro código re-pintó la cifra mientras contaba, se respeta el valor nuevo
    if (el._cifraEscrito !== undefined && el.textContent !== el._cifraEscrito) { el._cifraEscrito = undefined; return; }
    el.textContent = k < 1 ? m[1] + m[2] + Math.round(objetivo * e).toLocaleString('es-CO') + m[4] : final;
    el._cifraEscrito = el.textContent;
    if (k < 1) el._cifraRaf = requestAnimationFrame(paso); else el._cifraEscrito = undefined;
  };
  el._cifraRaf = requestAnimationFrame(paso);
}
(function () {
  const navOrig = window.navigate;
  if (typeof navOrig !== 'function') return;
  // Transición entre módulos: la página actual se desvanece, aparecen tres
  // puntos que se juntan hacia el centro y luego entra el módulo nuevo.
  // El módulo se pinta de inmediato (por debajo); solo se retrasa lo visual.
  const loader = document.createElement('div');
  loader.id = 'nav-loader';
  loader.setAttribute('aria-hidden', 'true');
  loader.innerHTML = '<span></span><span></span><span></span>';
  const montar = () => document.body.appendChild(loader);
  if (document.body) montar(); else document.addEventListener('DOMContentLoaded', montar);
  let timerNav = null;
  const reducir = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  window.navigate = function (page, param) {
    const antes = STATE.currentPage;
    const cambia = antes && page !== antes && !reducir();
    const main = document.querySelector('.main');
    if (cambia && main) {
      main.classList.add('nav-saliendo');
      clearTimeout(timerNav);
    }
    const r = navOrig.apply(this, arguments);
    if (cambia && main) {
      const pageEl = document.getElementById('page-' + page);
      main.classList.add('nav-cargando');
      timerNav = setTimeout(() => {
        main.classList.remove('nav-saliendo', 'nav-cargando');
        // Volver a disparar la entrada escalonada ahora que se ve la página
        if (pageEl) {
          pageEl.classList.remove('page-enter'); void pageEl.offsetWidth; pageEl.classList.add('page-enter');
          clearTimeout(pageEl._enterT);
          pageEl._enterT = setTimeout(() => pageEl.classList.remove('page-enter'), 900);
        }
        if (page === 'dashboard') {
          animarCifra(document.getElementById('d-balance'));
          document.querySelectorAll('#dash-kpis .dk-val').forEach(el => animarCifra(el));
          ajustarAltoUltimosMov();
        }
      }, 420);
    }
    const tit = document.getElementById('ah-title');
    if (tit) { tit.classList.remove('ah-anim'); void tit.offsetWidth; tit.classList.add('ah-anim'); }
    if (page === 'dashboard' && !cambia) {
      requestAnimationFrame(() => {
        animarCifra(document.getElementById('d-balance'));
        document.querySelectorAll('#dash-kpis .dk-val').forEach(el => animarCifra(el));
      });
    }
    return r;
  };
})();


/* ============================================================
   INVERSIONES — PÉRDIDAS Y DAÑOS
   Unidades que se perdieron, se dañaron, se robaron o vencieron. Se
   descuentan del inventario y su costo (al costo unitario vigente en el
   momento del registro) se resta de la ganancia. No mueve dinero de
   ninguna billetera: el dinero ya se gastó al comprar.
   ============================================================ */
const BAJA_MOTIVOS = { danado: 'Dañado', perdido: 'Perdido', robado: 'Robado', vencido: 'Vencido', defectuoso: 'Llegó defectuoso', otro: 'Otro' };

function openModalBajaInv(invId) {
  const inv = STATE.db.inversiones.find(i => i.id === invId);
  if (!inv) return;
  const p = enriquecerInversion(inv);
  const overlay = document.getElementById('modal-inv-form-overlay');
  const opciones = Object.entries(BAJA_MOTIVOS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  overlay.innerHTML = `
    <div class="modal" style="max-width:440px;width:100%;">
      <div class="modal-title">Pérdida o daño — ${escAttr(inv.nombre)}
        <button onclick="closeInvModal()" style="float:right;background:none;border:none;font-size:1rem;color:var(--muted);">✕</button>
      </div>
      <div class="modal-body-wrap">
        <p style="color:var(--muted);font-size:.85rem;margin-bottom:14px;">
          Registra unidades que ya no se pueden vender. Se descuentan del inventario y su costo se resta de la ganancia. No se mueve dinero de ninguna billetera.
        </p>
        <div class="baja-resumen">
          <div><span>En bodega</span><b>${fmtNum(p.stockActual)} uds</b></div>
          <div><span>Costo por unidad</span><b>${fmtCOP(p.costoUnitarioActual)}</b></div>
        </div>
        <div class="form-grid">
          <div class="form-group"><label>Unidades *</label>
            <input type="number" min="1" max="${p.stockActual}" step="1" class="form-control" id="bj-cantidad" value="1" oninput="calcBajaPreview('${invId}')">
          </div>
          <div class="form-group"><label>¿Qué pasó? *</label>
            <select class="form-control" id="bj-motivo">${opciones}</select>
          </div>
          <div class="form-group"><label>Fecha *</label>
            <input type="date" class="form-control" id="bj-fecha" value="${fechaHoy()}">
          </div>
          <div class="form-group"><label>Hora</label>
            <input type="time" class="form-control" id="bj-hora" value="${horaActual()}">
          </div>
          <div class="form-group" style="grid-column:1/-1"><label>Nota</label>
            <input type="text" class="form-control" id="bj-nota" placeholder="Ej: se rompió en el envío, cliente lo devolvió roto…">
          </div>
        </div>
        <div id="bj-preview" class="baja-preview"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeInvModal()">Cancelar</button>
        <button class="btn btn-danger" onclick="guardarBajaInv('${invId}')">Descontar del inventario</button>
      </div>
    </div>`;
  overlay.style.display = 'flex';
  overlay.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => overlay.classList.add('open')));
  calcBajaPreview(invId);
}

function calcBajaPreview(invId) {
  const inv = STATE.db.inversiones.find(i => i.id === invId);
  const el = document.getElementById('bj-preview');
  if (!inv || !el) return;
  const p = enriquecerInversion(inv);
  const n = parseInt(document.getElementById('bj-cantidad')?.value) || 0;
  if (n > p.stockActual) {
    el.className = 'baja-preview err';
    el.textContent = `Solo hay ${fmtNum(p.stockActual)} unidades en bodega.`;
  } else if (n > 0) {
    el.className = 'baja-preview';
    el.innerHTML = `Quedarán <b>${fmtNum(p.stockActual - n)}</b> unidades en bodega · Valor perdido <b>${fmtCOP(n * p.costoUnitarioActual)}</b>`;
  } else { el.className = 'baja-preview'; el.textContent = ''; }
}

async function guardarBajaInv(invId) {
  const inv = STATE.db.inversiones.find(i => i.id === invId);
  if (!inv) return toast('Inversión no encontrada', 'error');
  const p = enriquecerInversion(inv);
  const cantidad = parseInt(document.getElementById('bj-cantidad')?.value) || 0;
  const motivo = document.getElementById('bj-motivo')?.value || 'otro';
  const fecha = document.getElementById('bj-fecha')?.value;
  const hora = document.getElementById('bj-hora')?.value || '';
  const nota = document.getElementById('bj-nota')?.value.trim() || '';
  if (cantidad < 1) return toast('Indica cuántas unidades', 'error');
  if (cantidad > p.stockActual) return toast(`Solo hay ${fmtNum(p.stockActual)} unidades en bodega`, 'error');
  if (!fecha) return toast('La fecha es obligatoria', 'error');
  if (!inv.bajas) inv.bajas = [];
  inv.bajas.push({ id: uid(), cantidad, motivo, fecha, hora, nota, costoUnitario: Math.round(p.costoUnitarioActual), creadoEn: new Date().toISOString() });
  closeInvModal();
  window._invActiveTab = 'bajas';
  renderDetalleInv(invId);
  toast(`${cantidad} ${cantidad === 1 ? 'unidad descontada' : 'unidades descontadas'} del inventario`, 'success');
  await saveDb(['inversiones']);
}

async function eliminarBajaInv(invId, bajaId) {
  const inv = STATE.db.inversiones.find(i => i.id === invId);
  const b = inv?.bajas?.find(x => x.id === bajaId);
  if (!b) return;
  if (!confirm(`¿Eliminar este registro? Las ${b.cantidad} unidad(es) vuelven al inventario.`)) return;
  inv.bajas = inv.bajas.filter(x => x.id !== bajaId);
  renderDetalleInv(invId);
  toast('Registro eliminado — unidades devueltas al inventario', 'success');
  await saveDb(['inversiones']);
}


/* ============================================================
   USUARIOS — el administrador cambia el PIN de un usuario
   Sin pedir el PIN anterior (el usuario lo pudo haber olvidado), pero
   sí el PIN del administrador para confirmar.
   ============================================================ */
function abrirCambiarPinUsuario(id) {
  const u = window.__CURRENT_USER;
  if (u && !u.isAdmin) return toast('Solo el administrador puede cambiar PINs', 'error');
  const usr = (window._gestionUsuariosLista || []).find(x => x.id === id);
  if (!usr) return;
  let ov = document.getElementById('modal-pin-usuario');
  if (!ov) { ov = document.createElement('div'); ov.className = 'modal-overlay'; ov.id = 'modal-pin-usuario'; document.body.appendChild(ov); }
  const campo = (id, label, ph) => `<div class="form-group" style="margin-bottom:12px;"><label>${label}</label>
    <input type="password" inputmode="numeric" maxlength="8" class="form-control" id="${id}" placeholder="${ph}" autocomplete="new-password"
      oninput="this.value=this.value.replace(/\\D/g,'')" onkeydown="if(event.key==='Enter')guardarPinUsuario('${usr.id}')"
      style="text-align:center;letter-spacing:.3em;font-weight:700;height:46px;"></div>`;
  ov.innerHTML = `
    <div class="modal" style="max-width:400px;width:100%;">
      <div class="modal-title">Cambiar PIN de ${escAttr(nombreUsuarioMostrar(usr))}</div>
      <p style="color:var(--muted);font-size:.84rem;margin:-4px 0 14px;">El usuario entrará con este nuevo código. Debe tener entre 4 y 8 dígitos y no puede ser el de otra persona.</p>
      ${campo('pu-nuevo', 'Nuevo PIN', '4 a 8 dígitos')}
      ${campo('pu-conf', 'Repetir nuevo PIN', 'Repetir PIN')}
      ${campo('pu-admin', 'Tu PIN de administrador', 'Para confirmar')}
      <div id="pu-error" style="display:none;color:var(--red);font-size:.8rem;font-weight:600;text-align:center;margin-top:4px;"></div>
      <div class="modal-actions">
        <button class="btn btn-ghost" onclick="closeModal('modal-pin-usuario')">Cancelar</button>
        <button class="btn btn-primary" onclick="guardarPinUsuario('${usr.id}')">Guardar PIN</button>
      </div>
    </div>`;
  openModal('modal-pin-usuario');
  setTimeout(() => document.getElementById('pu-nuevo')?.focus(), 150);
}

async function guardarPinUsuario(id) {
  const v = k => (document.getElementById(k)?.value || '').trim();
  const err = document.getElementById('pu-error');
  const fallo = t => { if (err) { err.textContent = t; err.style.display = 'block'; } };
  const nuevo = v('pu-nuevo'), conf = v('pu-conf'), adm = v('pu-admin');
  if (!/^\d{4,8}$/.test(nuevo)) return fallo('El PIN debe tener entre 4 y 8 dígitos.');
  if (nuevo !== conf) return fallo('Los PIN no coinciden.');
  if (await sha256(adm) !== localStorage.getItem('fp_pin_hash')) return fallo('Tu PIN de administrador es incorrecto.');
  const h = await sha256(nuevo);
  if (await _pinRepetido(h, id)) return fallo('Ese PIN ya lo usa otra persona. Elige uno distinto.');
  try {
    await window.__FB.updateUsuario(id, { pinHash: h });
    const usr = (window._gestionUsuariosLista || []).find(x => x.id === id);
    if (usr) usr.pinHash = h;
    closeModal('modal-pin-usuario');
    toast(`PIN de ${usr ? nombreUsuarioMostrar(usr) : 'usuario'} actualizado`, 'success');
  } catch (e) { fallo('No se pudo guardar. Revisa tu conexión.'); }
}

/* ============================================================
   TEMA CLARO / OSCURO
   ============================================================ */
function _temaEsOscuro(t) { return t === 'oscuro' || (t === 'sistema' && window.matchMedia('(prefers-color-scheme: dark)').matches); }
// Último toque/clic: de ahí nace el círculo del cambio de tema
let _temaOrigen = null;
document.addEventListener('pointerdown', e => { _temaOrigen = { x: e.clientX, y: e.clientY }; }, { capture: true, passive: true });
function aplicarTema(t, animar) {
  const html = document.documentElement;
  const yaOscuro = html.getAttribute('data-tema') === 'oscuro';
  const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (animar && document.startViewTransition && !reducido && yaOscuro !== _temaEsOscuro(t)) {
    const o = _temaOrigen || { x: innerWidth - 60, y: 40 };
    const r = Math.hypot(Math.max(o.x, innerWidth - o.x), Math.max(o.y, innerHeight - o.y));
    const vt = document.startViewTransition(() => aplicarTema(t, false));
    vt.ready.then(() => html.animate(
      { clipPath: [`circle(0px at ${o.x}px ${o.y}px)`, `circle(${r}px at ${o.x}px ${o.y}px)`] },
      { duration: 620, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' }
    )).catch(() => {});
    return;
  }
  const oscuro = _temaEsOscuro(t);
  html.setAttribute('data-tema', oscuro ? 'oscuro' : 'claro');
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', oscuro ? '#1e2024' : '#f4f4f5');
  const btn = document.getElementById('btn-tema'); if (btn) btn.title = oscuro ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
  document.querySelectorAll('.tema-txt').forEach(e => { e.textContent = oscuro ? 'Modo claro' : 'Modo oscuro'; });
  document.querySelectorAll('[data-tema-op]').forEach(b => { const on = b.dataset.temaOp === t; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  // Gráficas dibujadas con colores fijos: se redibujan
  try { if (STATE.currentPage === 'reportes' && typeof renderReportes === 'function') renderReportes(); } catch (e) {}
}
function elegirTema(t) { localStorage.setItem('fp_tema', t); aplicarTema(t, true); }
function alternarTema() { elegirTema(document.documentElement.getAttribute('data-tema') === 'oscuro' ? 'claro' : 'oscuro'); }
window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if ((localStorage.getItem('fp_tema') || 'claro') === 'sistema') aplicarTema('sistema', false); });
document.addEventListener('DOMContentLoaded', () => aplicarTema(localStorage.getItem('fp_tema') || 'claro', false));
