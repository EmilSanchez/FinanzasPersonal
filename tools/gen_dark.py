"""Genera las reglas de modo oscuro a partir de style.css y glass.css.

Para cada regla que usa un color claro fijo (fondos blancos, textos oscuros,
tintes suaves, botones oscuros) emite la misma regla bajo
html[data-tema="oscuro"] con el color equivalente.

Uso (desde la raíz del proyecto, requiere `pip install tinycss2`):
    python3 tools/gen_dark.py style.css glass.css > dark-gen.css
Luego añade arriba el comentario de cabecera. Los ajustes finos y las
excepciones van a mano en dark.css, que se carga después.
"""
import re, sys
import tinycss2

PRE = 'html[data-tema="oscuro"]'

def norm(c):
    c = c.lower().replace(' ', '')
    m = re.fullmatch(r'#([0-9a-f]{3})', c)
    if m:
        c = '#' + ''.join(ch * 2 for ch in m.group(1))
    return c

# Fondos
BG_SURF = {'#ffffff', '#fdfdfd', '#fafafa', '#fefefe'}
BG_SOFT = {'#f3f4f6', '#f7f7f8', '#f6f6f7', '#f9fafb', '#f4f4f5', '#eef0f2', '#e5e7eb', '#f3f3f5', '#efeff1', '#f1f5f9',
           '#f8fafc', '#eef1f6', '#e8ecf3', '#f4f6f9', '#f5f5f7', '#ececee', '#e9eaee', '#f0f0f2', '#eceef8', '#f3f4fb', '#eef0f8'}
BG_DARK = {'#111827', '#0f172a', '#1a2332', '#0b1220', '#1f2937', '#0a1f4e', '#000000'}
T_GREEN = {'#ecfdf3', '#ecfdf5', '#d1fae5', '#dcfce7', '#f0fdf4'}
T_RED = {'#fef2f2', '#fee2e2', '#fecaca', '#fff1f2'}
T_YEL = {'#fff7ed', '#fef3c7', '#fffbeb', '#fde4c0', '#fed7aa', '#ffedd5'}
T_BLUE = {'#eff6ff', '#dbeafe', '#e8eefb', '#e8e5ff', '#f5f3ff', '#ede9fe', '#ddd6fe'}
# Textos
TX_MAIN = {'#111827', '#1a2332', '#1f2937', '#0f172a', '#374151', '#000000'}
TX_MUT = {'#4b5563', '#6b7280', '#64748b', '#475569'}
TX_SOFT = {'#9ca3af', '#94a3b8', '#d1d5db'}
TX_GREEN = {'#15803d', '#059669', '#16a34a', '#047857', '#166534'}
TX_RED = {'#b91c1c', '#dc2626', '#991b1b', '#ef4444'}
TX_YEL = {'#b45309', '#92400e', '#d97706', '#c2410c', '#ea580c'}
TX_PURP = {'#6d28d9', '#7c3aed', '#5b4cf5', '#4936e8'}

HEX = r'#[0-9a-fA-F]{3,8}\b'
RGBA = r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)'

def map_bg_color(c):
    n = norm(c)
    if n in BG_SURF: return 'var(--oc-s1)'
    if n in BG_SOFT: return 'var(--oc-s2)'
    if n in BG_DARK: return '#f3f4f6'
    if n in T_GREEN: return 'var(--green-light)'
    if n in T_RED: return 'var(--red-light)'
    if n in T_YEL: return 'var(--yellow-light)'
    if n in T_BLUE: return 'rgba(255, 255, 255, .07)'
    return None

def map_text_color(c, fondo_oscuro_invertido):
    n = norm(c)
    if n in ('#ffffff',) and fondo_oscuro_invertido: return '#0c0d10'
    if n in TX_MAIN: return 'var(--oc-txt)'
    if n in TX_MUT: return 'var(--oc-mut)'
    if n in TX_SOFT: return 'var(--oc-suave)'
    if n in TX_GREEN: return 'var(--green)'
    if n in TX_RED: return 'var(--red)'
    if n in TX_YEL: return 'var(--yellow)'
    if n in TX_PURP: return 'var(--purple)'
    return None

def map_rgba_bg(m):
    r, g, b, a = int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4)
    a = float(a) if a is not None else 1.0
    if (r, g, b) == (255, 255, 255):
        if a >= .5: return 'var(--oc-s1)'
        return f'rgba(255, 255, 255, {round(max(min(a, .3) * .5, .03), 3)})'
    if (r, g, b) == (0, 0, 0):
        return None  # velos y sombras negras: se quedan
    if (r, g, b) in ((17, 24, 39), (15, 23, 42), (26, 35, 50)):
        if a >= .85: return '#f3f4f6'
        if a >= .3: return None  # velo oscuro (fondo de ventanas): se queda
        return f'rgba(255, 255, 255, {round(min(a * 1.3, .18), 3)})'
    if (r, g, b) in ((247, 247, 248), (246, 246, 247), (243, 244, 246), (243, 243, 245), (244, 244, 245), (243, 244, 250)):
        return 'var(--oc-s2)' if a > .5 else 'rgba(255, 255, 255, .04)'
    return None

def map_rgba_border(m):
    r, g, b, a = int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4)
    a = float(a) if a is not None else 1.0
    if (r, g, b) in ((17, 24, 39), (0, 0, 0), (15, 23, 42)):
        return f'rgba(255, 255, 255, {round(min(a * 1.4, .3), 3)})'
    if (r, g, b) == (255, 255, 255):
        return 'var(--oc-borde)'
    return None

def transform_value(prop, value, invertido):
    """Devuelve el valor convertido o None si no cambia."""
    orig = value
    is_bg = prop in ('background', 'background-color', 'background-image')
    is_txt = prop in ('color', 'fill', 'stroke', '-webkit-text-fill-color', 'caret-color')
    is_border = prop.startswith('border') or prop.startswith('outline')
    if prop == 'box-shadow':
        # sombras blancas internas (brillo de vidrio) se apagan
        v2 = re.sub(r'inset\s+0\s+1px\s+0\s+rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*[\d.]+\s*\)', 'inset 0 1px 0 rgba(255, 255, 255, .04)', value)
        v2 = re.sub(r'0\s+0\s+0\s+(\d+px)\s+(#fff\b|#ffffff\b)', r'0 0 0 \1 var(--oc-s1)', v2)
        return v2 if v2 != orig else None
    if not (is_bg or is_txt or is_border):
        return None
    degradado = 'gradient' in value
    def rep_hex(m):
        c = m.group(0)
        if is_bg and degradado and norm(c) in BG_DARK: return c
        if is_bg: return map_bg_color(c) or c
        if is_txt: return map_text_color(c, invertido) or c
        if is_border:
            n = norm(c)
            if n in BG_SURF or n in BG_SOFT or n in {'#dde3ed', '#e2e8f0', '#d1d5db', '#c9ccd2'}: return 'var(--oc-borde)'
            if n in BG_DARK or n in TX_MAIN: return '#f3f4f6'
            return c
        return c
    def rep_rgba(m):
        if is_bg: return map_rgba_bg(m) or m.group(0)
        if is_border: return map_rgba_border(m) or m.group(0)
        if is_txt:
            r, g, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
            a = float(m.group(4)) if m.group(4) else 1
            if (r, g, b) in ((17, 24, 39), (0, 0, 0)): return f'rgba(232, 233, 236, {a})'
        return m.group(0)
    v = re.sub(HEX, rep_hex, value)
    v = re.sub(RGBA, rep_rgba, v)
    if is_bg and re.fullmatch(r'\s*(white)\s*(!important)?\s*', value): v = value.replace('white', 'var(--oc-s1)')
    return v if v != orig else None

def prefijar(sel):
    out = []
    for s in sel.split(','):
        s = s.strip()
        if not s or 'data-tema' in s or s.startswith(':root') or '@' in s: continue
        if s == 'html' or s.startswith('html '): s = PRE + s[4:]
        elif s.startswith('html'): s = PRE + s[4:]
        else: s = f'{PRE} {s}'
        out.append(s)
    return ', '.join(out)

def procesar(reglas, salida, contexto=None):
    for r in reglas:
        if r.type == 'qualified-rule':
            sel = tinycss2.serialize(r.prelude).strip()
            if 'data-tema' in sel or '@keyframes' in sel or 'tema-' in sel or '.tp-' in sel: continue
            decls = tinycss2.parse_declaration_list(r.content, skip_whitespace=True, skip_comments=True)
            props = {}
            for d in decls:
                if d.type == 'declaration':
                    props[d.lower_name] = tinycss2.serialize(d.value).strip()
            invertido = any(prop in ('background', 'background-color') and (
                any(norm(h) in BG_DARK for h in re.findall(HEX, v)) or re.search(r'rgba?\(\s*17\s*,\s*24\s*,\s*39\s*(,\s*(0?\.9|1)\d*\s*)?\)', v))
                for prop, v in props.items())
            nuevas = []
            for prop, v in props.items():
                imp = '!important' in v
                v0 = v.replace('!important', '').strip()
                nv = transform_value(prop, v0, invertido)
                if nv is not None:
                    nuevas.append(f'{prop}: {nv} !important;')
            if invertido and 'color' not in props and any(n.startswith(('background:', 'background-color:')) and '#f3f4f6' in n for n in nuevas):
                nuevas.append('color: #0c0d10 !important;')
            if nuevas:
                ps = prefijar(sel)
                if ps:
                    salida.append((contexto, f'{ps} {{ {" ".join(nuevas)} }}'))
                    if invertido and any('#f3f4f6' in n for n in nuevas) and ':' not in sel.split(',')[0].split(' ')[-1]:
                        hijos = ', '.join(f'{x} svg[stroke="#fff"], {x} svg[stroke="white"]' for x in ps.split(', '))
                        salida.append((contexto, f'{hijos} {{ stroke: #0c0d10 !important; }}'))
        elif r.type == 'at-rule' and r.lower_at_keyword in ('media', 'supports') and r.content:
            cond = '@' + r.lower_at_keyword + ' ' + tinycss2.serialize(r.prelude).strip()
            if 'prefers-reduced-motion' in cond: continue
            hijos = tinycss2.parse_rule_list(r.content, skip_whitespace=True, skip_comments=True)
            procesar(hijos, salida, cond)

def main(archivos):
    salida = []
    for f in archivos:
        reglas = tinycss2.parse_stylesheet(open(f, encoding='utf-8').read(), skip_whitespace=True, skip_comments=True)
        salida.append(('#', f'/* ── generado desde {f} ── */'))
        procesar(reglas, salida)
    lineas = []
    for ctx, txt in salida:
        if ctx == '#': lineas.append(txt)
        elif ctx: lineas.append(f'{ctx} {{ {txt} }}')
        else: lineas.append(txt)
    return '\n'.join(lineas)

if __name__ == '__main__':
    print(main(sys.argv[1:]))
