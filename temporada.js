/* ════════════════════════════════════════════════════════════════
   DECORACIÓN DE TEMPORADA
   Según la fecha muestra luces arriba, partículas (nieve, confeti, hojas,
   corazones) y una música suave generada en el navegador (Web Audio, sin
   archivos). En Navidad la nieve se acumula abajo y se puede tomar para
   hacer bolas y lanzarlas.

   Preferencias en este dispositivo:
     fp_deco   = '0' para apagar la decoración
     fp_musica = '0' para silenciar la música
   Para probar otra temporada: ?temporada=navidad|anonuevo|amor|halloween|ninguna
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const TEMPORADAS = {
    navidad: {
      nombre: 'Navidad', particula: 'nieve', pila: true, musica: 'navidad',
      luces: [['#fff3d4', 'rgba(255,214,140,.75)'], ['#ff9b8f', 'rgba(255,110,100,.6)'], ['#a6eab4', 'rgba(90,210,130,.55)'],
              ['#ffd889', 'rgba(255,190,70,.65)'], ['#b3dcff', 'rgba(110,180,255,.6)']]
    },
    anonuevo: {
      nombre: 'Año nuevo', particula: 'confeti', pila: false, fuegos: true, musica: 'fiesta',
      luces: [['#fff3d4', 'rgba(255,214,140,.8)'], ['#ffd889', 'rgba(255,190,70,.7)'], ['#f1f1f1', 'rgba(230,230,240,.6)']]
    },
    amor: {
      nombre: 'Amor y amistad', particula: 'corazon', pila: false, musica: 'amor',
      luces: [['#ffc2cf', 'rgba(255,130,160,.6)'], ['#ff9bb0', 'rgba(255,90,130,.55)'], ['#fff0f3', 'rgba(255,200,215,.6)']]
    },
    halloween: {
      nombre: 'Halloween', particula: 'hoja', pila: false, musica: 'misterio',
      luces: [['#ffb469', 'rgba(255,140,40,.7)'], ['#c9a2ff', 'rgba(150,100,255,.55)'], ['#ffd889', 'rgba(255,190,70,.6)']]
    }
  };

  function temporadaDeFecha(d) {
    const m = d.getMonth() + 1, dia = d.getDate();
    if ((m === 12 && dia === 31) || (m === 1 && dia === 1)) return 'anonuevo';
    if (m === 12 || (m === 1 && dia <= 6)) return 'navidad';
    if ((m === 2 && dia >= 7 && dia <= 14) || (m === 9 && dia <= 20)) return 'amor';
    if (m === 10 && dia >= 18) return 'halloween';
    return null;
  }

  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } };
  const forzada = new URLSearchParams(location.search).get('temporada') || ls('fp_temporada_forzar');
  const clave = forzada ? (forzada === 'ninguna' ? null : forzada) : temporadaDeFecha(new Date());
  const T = clave && TEMPORADAS[clave];
  const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esLogin = /login\.html/.test(location.pathname);

  const API = window.__temporada = {
    clave, nombre: T ? T.nombre : null, temporadaDeFecha,
    decoActiva: () => ls('fp_deco') !== '0',
    musicaActiva: () => ls('fp_musica') !== '0',
    setDeco, setMusica, alternarMusica
  };
  if (!T) return;

  let capaLuces = null, lienzo = null, motor = null;

  /* ───────────────────────── LUCES ───────────────────────── */
  function crearLuces() {
    capaLuces = document.createElement('div');
    capaLuces.className = 'tp-luces'; capaLuces.setAttribute('aria-hidden', 'true');
    document.body.appendChild(capaLuces);
    dibujarLuces();
  }
  function dibujarLuces() {
    if (!capaLuces) return;
    const W = innerWidth, tramo = W < 600 ? 92 : 128, n = Math.ceil(W / tramo) + 1, caida = W < 600 ? 9 : 12, y0 = 2;
    let d = '', focos = '';
    let k = 0;
    for (let i = 0; i < n; i++) {
      const x0 = i * tramo - 8, x1 = x0 + tramo, cx = (x0 + x1) / 2, cy = y0 + caida * 2;
      d += `M${x0},${y0} Q${cx},${cy} ${x1},${y0} `;
      for (const t of [.2, .5, .8]) {          // focos repartidos sobre la curva
        const x = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx + t * t * x1;
        const y = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y0;
        const pend = 2 * (1 - t) * (cy - y0) + 2 * t * (y0 - cy);
        const rot = Math.atan2(pend, tramo) * 180 / Math.PI * .6;
        const [c, g] = T.luces[k++ % T.luces.length];
        const dur = (1.8 + ((k * 37) % 23) / 10).toFixed(2), dl = (-((k * 53) % 31) / 10).toFixed(2);
        focos += `<span class="tp-foco" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;--rot:${rot.toFixed(1)}deg;--c:${c};--g:${g};--g2:${g.replace(/[\d.]+\)$/, '.22)')};--d:${dur}s;--dl:${dl}s"><i></i></span>`;
      }
    }
    capaLuces.innerHTML = `<svg aria-hidden="true"><path d="${d}"/></svg>${focos}`;
  }

  /* ───────────────────────── PARTÍCULAS ───────────────────────── */
  function crearMotor() {
    lienzo = document.createElement('canvas');
    lienzo.className = 'tp-canvas'; lienzo.setAttribute('aria-hidden', 'true');
    document.body.appendChild(lienzo);
    const ctx = lienzo.getContext('2d');
    const COL = 4;                       // ancho de cada columna del montón de nieve
    let W = 0, H = 0, dpr = 1, pila = null, maxPila = 40, parts = [], bolas = [], esquirlas = [], fuegos = [];
    let raton = { x: -999, y: -999 }, agarre = null, t0 = performance.now(), activo = true, ultimoFuego = 0;
    const oscuro = () => document.documentElement.getAttribute('data-tema') === 'oscuro';

    function medir() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const nW = innerWidth, nH = innerHeight;
      lienzo.width = Math.round(nW * dpr); lienzo.height = Math.round(nH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      maxPila = nW < 600 ? 26 : nH < 760 ? 34 : 44;
      const cols = Math.ceil(nW / COL) + 1;
      if (T.pila) {
        const vieja = pila; pila = new Float32Array(cols);
        for (let i = 0; i < cols; i++) {
          if (vieja && vieja.length) pila[i] = vieja[Math.min(vieja.length - 1, Math.floor(i * vieja.length / cols))];
          else pila[i] = maxPila * (.5 + .13 * Math.sin(i * .045) + .07 * Math.sin(i * .13 + 1.7));  // ya hay algo de nieve
        }
      }
      W = nW; H = nH;
      const meta = Math.round((W * H) / (W < 600 ? 7000 : 11000));
      const n = Math.max(30, Math.min(T.particula === 'nieve' ? 140 : 70, meta));
      while (parts.length < n) parts.push(nueva(true));
      parts.length = n;
    }

    function nueva(enCualquierAltura) {
      const p = { x: Math.random() * W, y: enCualquierAltura ? Math.random() * H : -12, ph: Math.random() * 6.28, sw: .4 + Math.random() * .9 };
      switch (T.particula) {
        case 'nieve': p.r = .9 + Math.random() * Math.random() * 2.6; p.vy = 18 + p.r * 14; break;
        case 'confeti': p.r = 6 + Math.random() * 4; p.vy = 34 + Math.random() * 30; p.rot = Math.random() * 6.28; p.vr = (Math.random() - .5) * 5; p.flip = Math.random() * 6.28;
          p.c = ['#e0a91f', '#5b9cf5', '#f26d8b', '#41b97a', '#a47cf0', '#f0913a'][Math.floor(Math.random() * 6)]; break;
        case 'hoja': p.r = 5 + Math.random() * 4; p.vy = 22 + Math.random() * 18; p.rot = Math.random() * 6.28; p.vr = (Math.random() - .5) * 2;
          p.c = ['#d97706', '#b45309', '#c2410c', '#a16207'][Math.floor(Math.random() * 4)]; break;
        case 'corazon': p.r = 4 + Math.random() * 5; p.vy = -(12 + Math.random() * 16); p.y = enCualquierAltura ? Math.random() * H : H + 12;
          p.c = ['#f9a8b8', '#f472b6', '#fda4af'][Math.floor(Math.random() * 3)]; break;
      }
      return p;
    }

    const colDe = x => Math.max(0, Math.min(pila.length - 1, Math.round(x / COL)));
    const altura = x => (pila ? pila[colDe(x)] : 0);
    function sumar(x, cant, ancho) {
      const c = colDe(x), a = Math.max(1, Math.round(ancho / COL));
      for (let i = -a; i <= a; i++) {
        const j = c + i; if (j < 0 || j >= pila.length) continue;
        const w = 1 - Math.abs(i) / (a + 1);
        pila[j] = Math.max(0, Math.min(maxPila, pila[j] + cant * w));
      }
    }
    function asentar() {                 // la nieve se reparte: sin picos
      for (let i = 0; i < pila.length - 1; i++) {
        const d = pila[i] - pila[i + 1];
        if (d > 1.2) { const m = d * .22; pila[i] -= m; pila[i + 1] += m; }
        else if (d < -1.2) { const m = -d * .22; pila[i] += m; pila[i + 1] -= m; }
      }
    }

    function paso(ahora) {
      if (!activo) return;
      requestAnimationFrame(paso);
      if (document.hidden) { t0 = ahora; return; }
      const dt = Math.min(.05, (ahora - t0) / 1000); t0 = ahora;
      const t = ahora / 1000, osc = oscuro();
      ctx.clearRect(0, 0, W, H);

      // fuegos artificiales (año nuevo): suaves y de vez en cuando
      if (T.fuegos && ahora - ultimoFuego > 2600 + Math.random() * 2600) {
        ultimoFuego = ahora;
        const fx = W * (.15 + Math.random() * .7), fy = H * (.12 + Math.random() * .25), col = ['#f5c451', '#ff8fa3', '#7fb3ff', '#8fdcab'][Math.floor(Math.random() * 4)];
        for (let i = 0; i < 46; i++) { const a = (i / 46) * 6.28, v = 60 + Math.random() * 50; fuegos.push({ x: fx, y: fy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vida: 1, c: col }); }
      }
      if (fuegos.length) {
        for (const f of fuegos) { f.vy += 40 * dt; f.vx *= .985; f.x += f.vx * dt; f.y += f.vy * dt; f.vida -= dt * .7; }
        fuegos = fuegos.filter(f => f.vida > 0);
        for (const f of fuegos) { ctx.globalAlpha = Math.max(0, f.vida) * (osc ? .8 : .55); ctx.fillStyle = f.c; ctx.fillRect(f.x - 1.2, f.y - 1.2, 2.4, 2.4); }
        ctx.globalAlpha = 1;
      }

      // partículas
      for (const p of parts) {
        p.y += p.vy * dt;
        p.x += (Math.sin(p.ph + t * p.sw) * (T.particula === 'corazon' ? 10 : 16) + 6) * dt;
        if (p.vr) p.rot += p.vr * dt;
        const dx = p.x - raton.x, dy = p.y - raton.y, d2 = dx * dx + dy * dy;
        if (d2 < 6400) { const f = (1 - d2 / 6400) * 90 * dt; const d = Math.sqrt(d2) || 1; p.x += dx / d * f; p.y += dy / d * f * .6; }
        if (p.x > W + 10) p.x = -10; else if (p.x < -10) p.x = W + 10;
        if (T.particula === 'corazon') { if (p.y < -14) Object.assign(p, nueva(false)); continue; }
        const suelo = H - (pila ? altura(p.x) : 0);
        if (p.y + (p.r || 2) >= suelo) {
          if (pila && altura(p.x) < maxPila) sumar(p.x, p.r * .16, 6);
          Object.assign(p, nueva(false));
        }
      }
      if (pila) asentar();

      if (T.particula === 'nieve') {
        if (osc) {
          ctx.fillStyle = 'rgba(255,255,255,.88)'; ctx.beginPath();
          for (const p of parts) { ctx.moveTo(p.x + p.r, p.y); ctx.arc(p.x, p.y, p.r, 0, 6.283); }
          ctx.fill();
        } else {
          // en fondo claro: copo gris azulado suave con centro blanco, para que se vea
          ctx.fillStyle = 'rgba(168,182,202,.8)'; ctx.beginPath();
          for (const p of parts) { const r = p.r + .4; ctx.moveTo(p.x + r, p.y); ctx.arc(p.x, p.y, r, 0, 6.283); }
          ctx.fill();
        }
      } else {
        for (const p of parts) dibujarFigura(p, osc);
      }

      // montón de nieve
      if (pila) {
        const g = ctx.createLinearGradient(0, H - maxPila, 0, H);
        g.addColorStop(0, osc ? 'rgba(244,246,250,.95)' : '#ffffff'); g.addColorStop(1, osc ? 'rgba(214,221,232,.95)' : '#d7dfea');
        ctx.beginPath(); ctx.moveTo(0, H);
        for (let i = 0; i < pila.length; i += 2) ctx.lineTo(i * COL, H - pila[i]);
        ctx.lineTo(W, H); ctx.closePath();
        ctx.fillStyle = g; ctx.fill();
        ctx.strokeStyle = osc ? 'rgba(255,255,255,.55)' : 'rgba(100,116,139,.5)'; ctx.lineWidth = osc ? 1 : 1.2;
        ctx.beginPath();
        for (let i = 0; i < pila.length; i += 2) { const x = i * COL, y = H - pila[i]; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
        ctx.stroke();
      }

      // bolas de nieve
      if (agarre) dibujarBola(agarre.x, agarre.y, agarre.r, osc);
      for (const b of bolas) {
        b.vy += 900 * dt; b.x += b.vx * dt; b.y += b.vy * dt;
        const suelo = H - altura(b.x);
        if (b.y + b.r >= suelo || b.x < b.r || b.x > W - b.r || b.y < b.r) { estallar(b, b.y + b.r >= suelo); b.fin = true; continue; }
        dibujarBola(b.x, b.y, b.r, osc);
      }
      bolas = bolas.filter(b => !b.fin);
      if (esquirlas.length) {
        ctx.fillStyle = '#fff';
        for (const e of esquirlas) {
          e.vy += 700 * dt; e.x += e.vx * dt; e.y += e.vy * dt; e.vida -= dt;
          if (pila && e.y >= H - altura(e.x)) { sumar(e.x, e.r * .5, 4); e.vida = 0; }
        }
        esquirlas = esquirlas.filter(e => e.vida > 0 && e.x > -5 && e.x < W + 5);
        if (!osc) { ctx.fillStyle = 'rgba(100,116,139,.3)'; ctx.beginPath(); for (const e of esquirlas) { ctx.moveTo(e.x + e.r + .8, e.y); ctx.arc(e.x, e.y, e.r + .8, 0, 6.283); } ctx.fill(); }
        ctx.fillStyle = '#fff'; ctx.beginPath(); for (const e of esquirlas) { ctx.moveTo(e.x + e.r, e.y); ctx.arc(e.x, e.y, e.r, 0, 6.283); } ctx.fill();
      }
    }

    function dibujarFigura(p, osc) {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot || 0);
      ctx.globalAlpha = osc ? .9 : .8; ctx.fillStyle = p.c;
      if (T.particula === 'confeti') { ctx.scale(1, Math.cos(p.flip + performance.now() / 260)); ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2); }
      else if (T.particula === 'hoja') {
        ctx.beginPath(); ctx.moveTo(0, -p.r); ctx.quadraticCurveTo(p.r * .8, 0, 0, p.r); ctx.quadraticCurveTo(-p.r * .8, 0, 0, -p.r); ctx.fill();
      } else if (T.particula === 'corazon') {
        const s = p.r / 5; ctx.globalAlpha = .55; ctx.scale(s, s); ctx.beginPath();
        ctx.moveTo(0, 3); ctx.bezierCurveTo(-6, -2, -3, -7, 0, -3.5); ctx.bezierCurveTo(3, -7, 6, -2, 0, 3); ctx.fill();
      }
      ctx.restore();
    }
    function dibujarBola(x, y, r, osc) {
      const g = ctx.createRadialGradient(x - r * .35, y - r * .4, r * .1, x, y, r);
      g.addColorStop(0, '#ffffff'); g.addColorStop(1, osc ? '#d5dce6' : '#dde4ee');
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fillStyle = g; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = osc ? 'rgba(255,255,255,.5)' : 'rgba(100,116,139,.35)'; ctx.stroke();
    }
    function estallar(b, enSuelo) {
      const n = Math.round(8 + b.r * 1.4);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28, v = 60 + Math.random() * 160;
        esquirlas.push({ x: b.x, y: b.y, vx: Math.cos(a) * v + b.vx * .15, vy: Math.sin(a) * v - (enSuelo ? 120 : 0), r: .8 + Math.random() * 1.8, vida: 1.6 });
      }
      if (enSuelo && pila) sumar(b.x, b.r * .5, b.r * 1.4);
      sonido('golpe', b.r);
    }

    /* Interacción: tomar nieve del montón, formar la bola y lanzarla */
    const INTERACTIVO = 'button, a, input, select, textarea, label, [onclick], [role="button"], .modal, .bnav-glass, .bottom-nav, .quick-sheet, .drawer, .num, .user-item';
    const sobreNieve = (x, y) => pila && y >= H - altura(x) - 6 && altura(x) > 4;
    function alPresionar(e) {
      raton = { x: e.clientX, y: e.clientY };
      if (!pila || agarre || e.button > 0) return;
      if (e.target.closest && e.target.closest(INTERACTIVO)) return;
      if (!sobreNieve(e.clientX, e.clientY)) return;
      agarre = { x: e.clientX, y: e.clientY, r: 6, hist: [[e.clientX, e.clientY, performance.now()]] };
      sumar(e.clientX, -6, 10);
      document.documentElement.classList.add('tp-agarrando');
      ocultarPista(true);
      e.preventDefault();
    }
    function alMover(e) {
      raton = { x: e.clientX, y: e.clientY };
      if (agarre) {
        agarre.x = e.clientX; agarre.y = Math.min(e.clientY, H - 4);
        agarre.hist.push([e.clientX, e.clientY, performance.now()]); if (agarre.hist.length > 6) agarre.hist.shift();
        if (sobreNieve(e.clientX, e.clientY) && agarre.r < 20) {   // rodarla por el montón la hace crecer
          const toma = Math.min(.9, altura(e.clientX) * .08); sumar(e.clientX, -toma, 8); agarre.r = Math.min(20, agarre.r + toma * .35);
        }
      } else if (pila && e.pointerType === 'mouse') {
        const enc = sobreNieve(e.clientX, e.clientY) && !(e.target.closest && e.target.closest(INTERACTIVO));
        document.documentElement.classList.toggle('tp-sobre-nieve', !!enc);
      }
    }
    function alSoltar() {
      if (!agarre) return;
      const h = agarre.hist, a = h[0], z = h[h.length - 1], dtms = Math.max(16, z[2] - a[2]);
      let vx = (z[0] - a[0]) / dtms * 1000, vy = (z[1] - a[1]) / dtms * 1000;
      const v = Math.hypot(vx, vy), max = 2600; if (v > max) { vx *= max / v; vy *= max / v; }
      bolas.push({ x: agarre.x, y: Math.min(agarre.y, H - altura(agarre.x) - agarre.r - 1), vx, vy, r: agarre.r });
      if (v > 300) sonido('lanzar');
      agarre = null;
      document.documentElement.classList.remove('tp-agarrando');
    }
    window.addEventListener('pointerdown', alPresionar, { passive: false });
    window.addEventListener('pointermove', alMover, { passive: true });
    window.addEventListener('pointerup', alSoltar); window.addEventListener('pointercancel', alSoltar);
    window.addEventListener('touchmove', e => { if (agarre) e.preventDefault(); }, { passive: false });
    document.addEventListener('pointerleave', () => { raton = { x: -999, y: -999 }; });
    let tm; window.addEventListener('resize', () => { clearTimeout(tm); tm = setTimeout(() => { medir(); dibujarLuces(); }, 150); });

    medir(); requestAnimationFrame(paso);
    return {
      detener() { activo = false; },
      get pila() { return pila; }, get maxPila() { return maxPila; }, get bolas() { return bolas.length; }, get particulas() { return parts.length; },
      get agarrando() { return !!agarre; }
    };
  }

  /* Pista de la primera vez (solo con nieve) */
  let pistaEl = null;
  function mostrarPista() {
    if (!T.pila || ls('fp_pista_nieve') === '1') return;
    setTimeout(() => {
      if (!motor || ls('fp_pista_nieve') === '1') return;
      pistaEl = document.createElement('div'); pistaEl.className = 'tp-pista';
      pistaEl.textContent = 'Toca la nieve de abajo y arrastra para lanzar una bola ❄';
      document.body.appendChild(pistaEl); requestAnimationFrame(() => pistaEl.classList.add('on'));
      setTimeout(() => ocultarPista(false), 6500);
    }, 5000);
  }
  function ocultarPista(usada) {
    if (usada) ls('fp_pista_nieve', '1');
    if (!pistaEl) return; const el = pistaEl; pistaEl = null;
    el.classList.remove('on'); setTimeout(() => el.remove(), 600);
  }

  /* ───────────────────────── MÚSICA ─────────────────────────
     Melodías originales tipo caja musical, generadas en el momento. */
  const CANCIONES = {
    //            bpm  acordes (raíz MIDI + tipo)                    melodía: [tiempo, nota MIDI, duración] sobre 16 tiempos
    navidad:  { bpm: 76, acordes: [[60, 'M'], [57, 'm'], [53, 'M'], [55, 'M']],
      mel: [[0, 76, 1], [1, 79, 1], [2, 81, 1.5], [3.5, 79, .5], [4, 76, 2], [6, 72, 2], [8, 77, 1], [9, 81, 1], [10, 79, 1.5], [11.5, 77, .5], [12, 74, 2], [14, 79, 2]] },
    fiesta:   { bpm: 100, acordes: [[60, 'M'], [55, 'M'], [57, 'm'], [53, 'M']],
      mel: [[0, 72, .5], [.5, 76, .5], [1, 79, 1], [2, 84, 2], [4, 83, 1], [5, 79, 1], [6, 74, 2], [8, 76, 1], [9, 81, 1], [10, 79, 2], [12, 77, 1], [13, 76, 1], [14, 74, 2]] },
    amor:     { bpm: 66, acordes: [[60, 'M'], [57, 'm'], [53, 'M'], [55, 'M']],
      mel: [[0, 79, 2], [2, 76, 2], [4, 81, 2], [6, 76, 2], [8, 77, 2], [10, 81, 2], [12, 79, 3]] },
    misterio: { bpm: 64, acordes: [[57, 'm'], [53, 'M'], [50, 'm'], [52, 'M']],
      mel: [[0, 76, 1.5], [1.5, 72, .5], [2, 69, 2], [4, 72, 1.5], [5.5, 69, .5], [6, 65, 2], [8, 74, 1.5], [9.5, 77, .5], [10, 74, 2], [12, 71, 1], [13, 68, 1], [14, 76, 2]] }
  };
  let audio = null;
  const hz = n => 440 * Math.pow(2, (n - 69) / 12);

  function iniciarAudio() {
    if (audio) return audio;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    const ctx = new AC();
    const salida = ctx.createGain(); salida.gain.value = 0;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -20; comp.ratio.value = 3;
    const filtro = ctx.createBiquadFilter(); filtro.type = 'lowpass'; filtro.frequency.value = 5200;
    // reverberación suave hecha con ruido que se apaga
    const rev = ctx.createConvolver(), len = ctx.sampleRate * 2.4, buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3); }
    rev.buffer = buf;
    const humedo = ctx.createGain(); humedo.gain.value = .32;
    const bus = ctx.createGain();
    bus.connect(filtro); filtro.connect(comp); bus.connect(rev); rev.connect(humedo); humedo.connect(comp); comp.connect(salida); salida.connect(ctx.destination);
    audio = { ctx, salida, bus, sonando: false, prox: 0, compas: 0, timer: null };
    return audio;
  }
  function campana(t, nota, dur, vol) {
    const { ctx, bus } = audio, f = hz(nota);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .006); g.gain.exponentialRampToValueAtTime(.0001, t + Math.max(.8, dur * 1.6));
    g.connect(bus);
    [[1, 1], [2.0, .22], [3.01, .08]].forEach(([m, a]) => {
      const o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'sine'; o.frequency.value = f * m; og.gain.value = a;
      o.connect(og); og.connect(g); o.start(t); o.stop(t + Math.max(.9, dur * 1.7));
    });
  }
  function colchon(t, notas, dur) {
    const { ctx, bus } = audio;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.022, t + .6); g.gain.linearRampToValueAtTime(0, t + dur); g.connect(bus);
    notas.forEach(n => { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = hz(n); o.connect(g); o.start(t); o.stop(t + dur + .05); });
  }
  function programar() {
    const c = CANCIONES[T.musica]; if (!c || !audio) return;
    const { ctx } = audio, tb = 60 / c.bpm;
    while (audio.prox < ctx.currentTime + 1.2) {
      const t = audio.prox, vuelta = audio.compas;
      c.acordes.forEach(([r, tipo], i) => {           // 4 compases de 4 tiempos
        const ta = t + i * 4 * tb, tercera = tipo === 'm' ? 3 : 4, arp = [r, r + tercera + 12, r + 19, r + 24, r + 19, r + tercera + 12, r + 12, r + 7];
        colchon(ta, [r - 12, r + tercera, r + 7], 4 * tb);
        arp.forEach((n, k) => campana(ta + k * tb / 2, n, tb / 2, k === 0 ? .05 : .03));
      });
      c.mel.forEach(([b, n, d]) => campana(t + b * tb, n + (vuelta % 2 && b >= 12 ? 0 : 0), d * tb, .075));
      audio.prox += 16 * tb; audio.compas++;
    }
  }
  function sonarMusica() {
    if (!API.musicaActiva() || !API.decoActiva() || !iniciarAudio()) return;
    const a = audio; if (a.sonando) return;
    if (a.ctx.state === 'suspended') a.ctx.resume();
    a.sonando = true; a.prox = Math.max(a.prox, a.ctx.currentTime + .1);
    a.salida.gain.cancelScheduledValues(a.ctx.currentTime);
    a.salida.gain.setValueAtTime(a.salida.gain.value, a.ctx.currentTime);
    a.salida.gain.linearRampToValueAtTime(esLogin ? .5 : .42, a.ctx.currentTime + 3);   // entra despacio
    programar(); a.timer = setInterval(programar, 300);
    pintarBotones();
  }
  function pararMusica() {
    if (!audio || !audio.sonando) { pintarBotones(); return; }
    const a = audio; a.sonando = false; clearInterval(a.timer);
    a.salida.gain.cancelScheduledValues(a.ctx.currentTime);
    a.salida.gain.setValueAtTime(a.salida.gain.value, a.ctx.currentTime);
    a.salida.gain.linearRampToValueAtTime(0, a.ctx.currentTime + .8);
    setTimeout(() => { if (!a.sonando) { a.ctx.suspend(); a.prox = 0; } }, 900);
    pintarBotones();
  }
  function sonido(tipo, r) {             // efectos cortos de la nieve
    if (!audio || !audio.sonando) return;
    const { ctx, bus } = audio, t = ctx.currentTime;
    const len = ctx.sampleRate * .18, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, tipo === 'golpe' ? 4 : 2);
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = b; f.type = tipo === 'golpe' ? 'lowpass' : 'bandpass'; f.frequency.value = tipo === 'golpe' ? 900 : 2400; g.gain.value = tipo === 'golpe' ? .12 + (r || 8) / 200 : .05;
    s.connect(f); f.connect(g); g.connect(bus); s.start(t);
  }
  // Los navegadores solo dejan sonar audio después de una interacción
  function alPrimerGesto(e) {
    if (e && e.target && e.target.closest && e.target.closest('.tp-btn-musica, .tp-musica-flot, #tp-ajustes')) return;  // ese clic ya decide
    window.removeEventListener('pointerdown', alPrimerGesto, true); window.removeEventListener('keydown', alPrimerGesto, true);
    sonarMusica();
  }
  document.addEventListener('visibilitychange', () => {
    if (!audio) return;
    if (document.hidden) audio.ctx.suspend(); else if (audio.sonando) { audio.ctx.resume(); audio.prox = Math.max(audio.prox, audio.ctx.currentTime + .1); }
  });

  /* ───────────────────────── CONTROLES ───────────────────────── */
  const ICONO = `<svg class="tp-ico-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>` +
    `<svg class="tp-ico-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;
  function alternarMusica() {
    const on = !API.musicaActiva();
    ls('fp_musica', on ? '1' : '0');
    on ? sonarMusica() : pararMusica();
    sincronizarAjustes();
  }
  function pintarBotones() {
    const sonando = !!(audio && audio.sonando), on = API.musicaActiva();
    document.querySelectorAll('.tp-btn-musica, .tp-musica-flot').forEach(b => {
      b.classList.toggle('tp-mute', !on); b.classList.toggle('tp-sonando', sonando);
      b.title = on ? 'Silenciar música de ' + T.nombre : 'Poner música de ' + T.nombre;
      b.setAttribute('aria-pressed', on);
    });
    document.querySelectorAll('.tp-txt-musica').forEach(e => { e.textContent = on ? 'Silenciar música' : 'Música de ' + T.nombre; });
  }
  function crearControles() {
    const visibles = API.decoActiva();
    // Encabezado de la app (PC)
    const btnTema = document.getElementById('btn-tema');
    if (btnTema && !document.querySelector('.tp-btn-musica.ah-icon-btn')) {
      const b = document.createElement('button'); b.className = 'ah-icon-btn tp-btn-musica'; b.type = 'button';
      b.setAttribute('aria-label', 'Música de temporada'); b.innerHTML = ICONO; b.onclick = alternarMusica;
      btnTema.parentNode.insertBefore(b, btnTema);
    }
    // Cajón de módulos (celular)
    const itemTema = document.querySelector('.drawer-item[data-page="__tema"]');
    if (itemTema && !document.querySelector('.drawer-item.tp-btn-musica')) {
      const b = document.createElement('button'); b.className = 'drawer-item tp-btn-musica'; b.dataset.page = '__musica'; b.type = 'button';
      b.innerHTML = `<span class="di-icon svg-icon">${ICONO.replace(/viewBox/g, 'width="16" height="16" viewBox')}</span> <span class="tp-txt-musica">Música</span>`;
      b.onclick = alternarMusica; itemTema.parentNode.insertBefore(b, itemTema);
    }
    // Login: botón flotante
    if (esLogin && !document.querySelector('.tp-musica-flot')) {
      const b = document.createElement('button'); b.className = 'tp-musica-flot'; b.type = 'button'; b.setAttribute('aria-label', 'Música de temporada');
      b.innerHTML = ICONO; b.onclick = e => { e.stopPropagation(); alternarMusica(); }; document.body.appendChild(b);
    }
    document.querySelectorAll('.tp-btn-musica, .tp-musica-flot').forEach(b => { b.style.display = visibles ? '' : 'none'; });
    pintarBotones();
  }
  function sincronizarAjustes() {
    const d = document.getElementById('tp-chk-deco'), m = document.getElementById('tp-chk-musica');
    if (d) d.checked = API.decoActiva();
    if (m) { m.checked = API.musicaActiva(); m.disabled = !API.decoActiva(); }
    const nom = document.getElementById('tp-nombre-temporada'); if (nom) nom.textContent = T.nombre;
    const caja = document.getElementById('tp-ajustes'); if (caja) caja.style.display = '';
  }

  function encender() {
    if (!capaLuces) crearLuces();
    if (!motor && !reducido) { motor = crearMotor(); API.motor = motor; mostrarPista(); }
  }
  function apagar() {
    if (capaLuces) { capaLuces.remove(); capaLuces = null; }
    if (motor) { motor.detener(); motor = null; API.motor = null; }
    if (lienzo) { lienzo.remove(); lienzo = null; }
    ocultarPista(false); pararMusica();
  }
  function setDeco(on) {
    ls('fp_deco', on ? '1' : '0');
    if (on) { encender(); if (API.musicaActiva()) sonarMusica(); } else apagar();
    crearControles(); sincronizarAjustes();
  }
  function setMusica(on) { ls('fp_musica', on ? '1' : '0'); on ? sonarMusica() : pararMusica(); sincronizarAjustes(); }

  function iniciar() {
    if (API.decoActiva()) encender();
    crearControles(); sincronizarAjustes();
    window.addEventListener('pointerdown', alPrimerGesto, true); window.addEventListener('keydown', alPrimerGesto, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar); else iniciar();
})();
