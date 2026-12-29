/* ════════════════════════════════════════════════════════════════
   LOGIN — FONDO ANIMADO (solo decoración)
   Construye la escena, rota los datos ilustrativos de las tarjetas y
   aplica un parallax suave con el mouse. No toca la autenticación:
   si algo falla aquí, el login sigue funcionando igual.
   ════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  try {
    const reducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const movil = window.matchMedia('(max-width: 768px)').matches;
    // Equipos modestos: menos elementos en movimiento
    const modesto = movil || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;

    const I = {
      sube: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
      baja: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
      cartera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="14" rx="3"/><path d="M16 13h2"/><path d="M2 10h20"/></svg>',
      tendencia: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>',
      alcancia: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 9c1.5 0 2.5 1 2.5 2.5M5 11a7 6 0 0 1 13.4-2.4c.4.9.6 1.9.6 2.9 0 2-1 3.7-2.5 4.8V19h-3v-1.5h-3V19h-3v-2.6A6 6 0 0 1 5 11z"/><circle cx="15" cy="10" r=".6" fill="currentColor"/></svg>',
      banco: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10l9-6 9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 21h18"/></svg>',
    };

    // Datos ilustrativos (no son datos reales del usuario)
    const DATOS = {
      balance: [
        { v: '$8.920.400', chip: '+4,2%', sub: 'vs. mes anterior' },
        { v: '$9.304.150', chip: '+4,3%', sub: 'Actualizado hace un momento' },
        { v: '$9.118.700', chip: '+2,2%', sub: 'Promedio últimos 30 días' },
      ],
      ingreso: [
        { v: '+$2.450.000', lbl: 'Ingreso recibido', sub: 'Nómina · Bancolombia' },
        { v: '+$680.000', lbl: 'Venta registrada', sub: 'Inversiones · Producto' },
        { v: '+$320.000', lbl: 'Abono recibido', sub: 'Préstamo a Carlos' },
      ],
      gasto: [
        { v: '−$185.900', lbl: 'Mercado', sub: 'Hoy · Débito' },
        { v: '−$92.400', lbl: 'Servicios', sub: 'Gasto fijo · Pagado' },
        { v: '−$45.000', lbl: 'Transporte', sub: 'Ayer · Efectivo' },
      ],
      inversion: [
        { v: '+12,4%', sub: 'Rentabilidad del portafolio' },
        { v: '+$1.020.000', sub: 'Ganancia acumulada' },
        { v: '84%', sub: 'Capital recuperado' },
      ],
    };
    const MOVS = [
      ['ok', '+$120.000', 'Venta directa'], ['bad', '−$38.500', 'Restaurante'], ['ok', '+$2.450.000', 'Nómina'],
      ['bad', '−$210.000', 'Cuota préstamo'], ['ok', '+$66.235', 'Mercado Libre'], ['bad', '−$92.400', 'Servicios'],
      ['ok', '+$450.000', 'Abono deuda'], ['bad', '−$15.900', 'Suscripción'], ['ok', '+$135.954', 'Venta producto'],
      ['bad', '−$185.900', 'Mercado'], ['ok', '+$300.000', 'Ahorro programado'], ['bad', '−$54.000', 'Transporte'],
    ];

    // Curva suave aleatoria pero estable (para gráficas)
    function curva(n, ancho, alto, semilla, subida) {
      let x = semilla; const r = () => (x = (x * 9301 + 49297) % 233280) / 233280;
      const pts = []; for (let i = 0; i < n; i++) pts.push([i / (n - 1) * ancho, alto * (.78 - (i / (n - 1)) * subida + (r() - .5) * .32)]);
      let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
      for (let i = 1; i < pts.length; i++) {
        const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2;
        d += ` C${cx.toFixed(1)},${y0.toFixed(1)} ${cx.toFixed(1)},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
      }
      return { d, fin: pts[pts.length - 1] };
    }
    const area1 = curva(11, 1000, 300, 7, .5), area2 = curva(9, 1000, 300, 31, .38);
    const sp = curva(9, 200, 46, 3, .55);

    const card = (cls, estilo, html) => `<div class="fx-card ${cls}" style="${estilo}">${html}</div>`;
    const flota = (t, del, a, b, c) => `--t:${t}s;--del:${del}s;--fx1:${a[0]}px;--fy1:${a[1]}px;--fx2:${b[0]}px;--fy2:${b[1]}px;--fx3:${c[0]}px;--fy3:${c[1]}px;`;

    // Partículas
    let parts = '';
    const nPart = reducido ? 0 : (modesto ? 8 : 18);
    for (let i = 0; i < nPart; i++) {
      const left = (i * 53) % 100, top = 55 + (i * 37) % 45;
      parts += `<i class="fx-part${i % 4 === 0 ? ' v' : ''}${i % 3 === 0 ? ' no-movil' : ''}" style="left:${left}%;top:${top}%;--t:${11 + (i * 7) % 10}s;--del:-${(i * 2.3).toFixed(1)}s;--dx:${((i % 5) - 2) * 18}px;"></i>`;
    }

    // Red de nodos conectados
    const nodos = [[8, 22], [17, 38], [11, 60], [24, 74], [6, 84], [78, 18], [90, 30], [84, 52], [95, 66], [74, 80], [56, 8], [64, 26]];
    const enlaces = [[0, 1], [1, 2], [2, 3], [3, 4], [1, 3], [5, 6], [6, 7], [7, 8], [8, 9], [7, 9], [10, 11], [11, 5], [10, 5]];
    const red = `<svg class="fx-red no-bajo" viewBox="0 0 100 100" preserveAspectRatio="none">
      ${enlaces.map(([a, b]) => `<line x1="${nodos[a][0]}" y1="${nodos[a][1]}" x2="${nodos[b][0]}" y2="${nodos[b][1]}" vector-effect="non-scaling-stroke"/>`).join('')}
    </svg>${nodos.map(([x, y], i) => `<i class="fx-nodo no-bajo" style="left:${x}%;top:${y}%;animation-delay:-${(i * .9).toFixed(1)}s;animation-duration:${4 + (i % 4)}s"></i>`).join('')}`;

    const html = `
      <div class="fx-luz l1"></div><div class="fx-luz l2"></div>
      <div class="fx-grid"></div>

      <div class="fx-capa c1">
        <div class="fx-area">
          <svg class="a" viewBox="0 0 1000 300" preserveAspectRatio="none">
            <defs><linearGradient id="fxGradArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#111827" stop-opacity=".07"/><stop offset="1" stop-color="#111827" stop-opacity="0"/></linearGradient></defs>
            <path class="relleno" d="${area1.d} L1000,300 L0,300 Z"/><path class="trazo" pathLength="1" d="${area1.d}"/></svg>
          <svg class="b" viewBox="0 0 1000 300" preserveAspectRatio="none"><path class="trazo" pathLength="1" d="${area2.d}"/></svg>
        </div>
        ${red}
        <div class="fx-simbolo" style="left:2%;top:4%;font-size:22vmin;">$</div>
        <div class="fx-simbolo no-movil" style="right:7%;bottom:14%;font-size:28vmin;animation-delay:-12s;">$</div>
        <div class="fx-simbolo solo-lg" style="left:47%;top:-6%;font-size:14vmin;animation-delay:-20s;">%</div>
        ${card('lejos no-movil', `left:2%;bottom:7%;--w:190px;${flota(17, -4, [10, -8], [-6, -16], [-12, -4])}`,
          `<div class="cab"><span class="fx-ico">${I.banco}</span><div><div class="fx-lbl">Préstamo</div><div class="fx-sub">Cuota 4 de 12</div></div></div><div class="fx-prog"><i></i></div>`)}
        ${card('lejos no-movil solo-lg', `left:52%;bottom:9%;--w:180px;${flota(19, -9, [-8, -10], [6, -18], [10, -6])}`,
          `<div class="cab"><span class="fx-ico bad">${I.baja}</span><div><div class="fx-lbl">Deuda pagada</div><div class="fx-sub">−$400.000 · Tarjeta</div></div></div>`)}
        <div class="fx-moneda borrosa no-movil" style="left:49%;top:6%;--s:34px;${flota(12, -3, [6, -10], [-4, -20], [-8, -6])}">$</div>
        <div class="fx-moneda borrosa solo-xl" style="right:24%;bottom:7%;--s:30px;${flota(14, -6, [-6, -8], [4, -16], [8, -4])}">$</div>
        ${parts}
      </div>

      <div class="fx-capa c2">
        <div class="fx-carril" style="top:3.5%;">
          ${modesto ? '' : `<div class="fx-mov" data-mov style="--t:38s;--del:-4s;"></div>`}
          <div class="fx-mov" data-mov style="--t:38s;--del:-23s;"></div>
        </div>
        <div class="fx-carril inv no-movil" style="top:79%;">
          <div class="fx-mov" data-mov style="--t:46s;--del:-15s;"></div>
          ${modesto ? '' : `<div class="fx-mov" data-mov style="--t:46s;--del:-38s;"></div>`}
        </div>
        <div class="fx-carril" style="bottom:3%;top:auto;">
          <div class="fx-mov" data-mov style="--t:42s;--del:-11s;"></div>
          ${modesto ? '' : `<div class="fx-mov" data-mov style="--t:42s;--del:-32s;"></div>`}
        </div>

        ${card('no-movil', `left:5%;top:58%;--w:226px;${flota(14, -2, [9, -12], [-5, -22], [-11, -7])}`,
          `<div class="cab"><span class="fx-ico ok">${I.sube}</span><div class="fx-dato"><div class="fx-lbl" data-k="lbl">Ingreso recibido</div><div class="fx-sub" data-k="sub">Nómina</div></div></div>
           <div class="fx-val ok fx-dato" data-k="v">+$2.450.000</div>`).replace('class="fx-card', 'data-rota="ingreso" class="fx-card')}
        ${card('no-movil', `left:55%;top:11%;--w:214px;${flota(16, -7, [-8, -10], [6, -20], [10, -6])}`,
          `<div class="cab"><span class="fx-ico bad">${I.baja}</span><div class="fx-dato"><div class="fx-lbl" data-k="lbl">Mercado</div><div class="fx-sub" data-k="sub">Hoy</div></div></div>
           <div class="fx-val bad fx-dato" data-k="v">−$185.900</div>`).replace('class="fx-card', 'data-rota="gasto" class="fx-card')}
        ${card('no-bajo', `right:4%;top:56%;--w:228px;${flota(15, -5, [-10, -12], [5, -20], [9, -6])}`,
          `<div class="cab"><span class="fx-ico ok">${I.alcancia}</span><div><div class="fx-lbl">Meta de ahorro</div><div class="fx-sub">Fondo de emergencia</div></div></div>
           <div class="fx-anillo"><svg viewBox="0 0 54 54"><circle class="base" cx="27" cy="27" r="22"/><circle class="prog" cx="27" cy="27" r="22" pathLength="1"/></svg>
             <div><div class="fx-val" style="margin-top:0;font-size:17px;">68%</div><div class="fx-sub">$3.400.000 de $5.000.000</div></div></div>`)}
        <div class="fx-moneda" style="left:20%;top:30%;--s:44px;${flota(10, -1, [6, -12], [-6, -22], [-10, -8])}">$</div>
        <div class="fx-moneda no-movil" style="right:24%;top:17%;--s:38px;--r1:8deg;--r2:-8deg;${flota(12, -6, [-6, -10], [5, -18], [9, -6])}">$</div>
      </div>

      <div class="fx-capa c3">
        ${card('', `left:3%;top:9%;--w:250px;${flota(13, 0, [8, -12], [-6, -20], [-10, -6])}`,
          `<div class="cab"><span class="fx-ico">${I.cartera}</span><div><div class="fx-lbl">Balance total</div><div class="fx-sub fx-dato" data-k="sub">vs. mes anterior</div></div><span class="fx-chip fx-dato" data-k="chip">+4,2%</span></div>
           <div class="fx-val fx-dato" data-k="v">$8.920.400</div>
           <svg class="fx-spark" viewBox="0 0 200 46" preserveAspectRatio="none">
             <defs><linearGradient id="fxGradSpark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#111827" stop-opacity=".12"/><stop offset="1" stop-color="#111827" stop-opacity="0"/></linearGradient></defs>
             <path class="ar" d="${sp.d} L200,46 L0,46 Z"/><path class="ln" pathLength="1" d="${sp.d}"/>
             <circle class="pt" cx="${sp.fin[0]}" cy="${sp.fin[1]}" r="3.2"/></svg>`).replace('class="fx-card', 'data-rota="balance" class="fx-card')}
        ${card('no-bajo', `right:3%;top:8%;--w:232px;${flota(16, -8, [-9, -10], [6, -20], [11, -7])}`,
          `<div class="cab"><span class="fx-ico">${I.tendencia}</span><div class="fx-dato"><div class="fx-lbl">Inversiones</div><div class="fx-sub" data-k="sub">Rentabilidad del portafolio</div></div></div>
           <div class="fx-val ok fx-dato" data-k="v">+12,4%</div>
           <div class="fx-barras">${[38, 52, 46, 64, 58, 78, 92].map((h, i) => `<i class="${i > 4 ? 'on' : ''}" style="--h:${h}%;--del:${(i * .12).toFixed(2)}s"></i>`).join('')}</div>`).replace('class="fx-card', 'data-rota="inversion" class="fx-card')}
        <div class="fx-tc no-bajo" style="right:-70px;bottom:-30px;transform:rotate(-12deg);">
          <div class="chip"></div><div class="marca"><b></b><b></b></div>
          <div class="num">•••• •••• •••• 4821</div>
          <div class="pie"><span>Finanzas PRO</span><span>12/29</span></div>
        </div>
      </div>`;

    const fx = document.createElement('div');
    fx.className = 'fx'; fx.setAttribute('aria-hidden', 'true');
    fx.innerHTML = html;
    document.body.insertBefore(fx, document.body.firstChild);
    // Al terminar de aparecer se suelta la animación del contenedor: si quedara
    // activa, el navegador recompondría todo el fondo en cada cuadro.
    fx.addEventListener('animationend', e => { if (e.target === fx) { fx.style.animation = 'none'; fx.style.opacity = '1'; } });

    // La tarjeta de crédito: la inclinación va en un envoltorio para no chocar con la flotación
    const tc = fx.querySelector('.fx-tc');
    if (tc) { const w = document.createElement('div'); w.style.cssText = tc.getAttribute('style'); tc.removeAttribute('style'); tc.style.position = 'relative'; tc.parentNode.insertBefore(w, tc); w.appendChild(tc); }

    if (reducido) return;

    // ── Movimientos que cruzan: cada vuelta muestra uno distinto ──
    let iMov = 0;
    const pintarMov = el => {
      const [t, m, c] = MOVS[iMov++ % MOVS.length];
      el.className = 'fx-mov ' + t;
      el.innerHTML = `<span class="pt">${t === 'ok' ? '+' : '−'}</span><span class="m">${m}</span><span class="c">${c}</span>`;
    };
    fx.querySelectorAll('[data-mov]').forEach(el => { pintarMov(el); el.addEventListener('animationiteration', () => pintarMov(el)); });

    // ── Tarjetas que cambian sus datos, cada una a su ritmo ──
    fx.querySelectorAll('[data-rota]').forEach((cardEl, n) => {
      const lista = DATOS[cardEl.dataset.rota]; let i = 0;
      const cambiar = () => {
        cardEl.classList.add('cambiando');
        setTimeout(() => {
          i = (i + 1) % lista.length;
          cardEl.querySelectorAll('[data-k]').forEach(el => { const v = lista[i][el.dataset.k]; if (v !== undefined) el.textContent = v; });
          cardEl.classList.remove('cambiando');
        }, 720);
      };
      setTimeout(function ciclo() { if (!document.hidden) cambiar(); setTimeout(ciclo, 6200 + n * 1300); }, 3500 + n * 1700);
    });

    // ── Parallax con el mouse (solo con mouse real; se detiene al quedar quieto) ──
    if (window.matchMedia('(pointer: fine)').matches) {
      let tx = 0, ty = 0, cx = 0, cy = 0, rafId = 0;
      const paso = () => {
        cx += (tx - cx) * .06; cy += (ty - cy) * .06;
        fx.style.setProperty('--mx', cx.toFixed(3)); fx.style.setProperty('--my', cy.toFixed(3));
        rafId = (Math.abs(tx - cx) > .002 || Math.abs(ty - cy) > .002) ? requestAnimationFrame(paso) : 0;
      };
      window.addEventListener('pointermove', e => {
        tx = (e.clientX / innerWidth - .5) * -1; ty = (e.clientY / innerHeight - .5) * -1;
        if (!rafId) rafId = requestAnimationFrame(paso);
      }, { passive: true });
    }
  } catch (e) { /* decorativo: nunca debe afectar al login */ }
})();
