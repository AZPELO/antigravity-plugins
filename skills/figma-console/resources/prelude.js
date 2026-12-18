// figma-console prelude — drop at the top of a figma_execute script (exposes `fk`).
const fk = (() => {
  const r4 = (n) => Math.round(n * 10000) / 10000;
  const isVar = (x) => Boolean(x && typeof x === 'object' && typeof x.id === 'string');

  const hexToRgb = (hex) => {
    const clean = String(hex).trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(clean)) {
      throw new Error(`Invalid hex color: "${hex}"`);
    }
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.slice(0, 6);
    const num = parseInt(full, 16);
    return { r: r4(((num >> 16) & 255) / 255), g: r4(((num >> 8) & 255) / 255), b: r4((num & 255) / 255) };
  };

  const toRgba = (c, defaultAlpha = 1) => {
    if (typeof c === 'string') {
      const clean = c.trim().replace(/^#/, '');
      const rgb = hexToRgb(c);
      const a = clean.length === 8 ? r4(parseInt(clean.slice(6, 8), 16) / 255) : defaultAlpha;
      return { ...rgb, a };
    }
    return { r: c.r, g: c.g, b: c.b, a: c.a ?? defaultAlpha };
  };

  const resolveRgb = (variable, node) => {
    const val = variable?.resolveForConsumer(node)?.value;
    if (val && typeof val === 'object' && 'r' in val) return { r: val.r, g: val.g, b: val.b };
    throw new Error(`Could not resolve COLOR variable "${variable?.name || variable?.id}" for node "${node?.name || node?.id}"`);
  };

  // Always seed paint.color from resolved RGB so re-binding the same variable never leaves stale fallback.
  // Keep paint opacity = 1; put partial transparency on `node.opacity` instead.
  const solid = (variable, node) => [
    figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: resolveRgb(variable, node), opacity: 1 }, 'color', variable),
  ];

  const loadFonts = async (specs) => {
    const seen = new Set();
    const uniq = [];
    for (const f of specs) {
      const key = `${f.family}::${f.style}`;
      if (!seen.has(key)) { seen.add(key); uniq.push(f); }
    }
    if (uniq.length === 0) return;
    try {
      await Promise.all(uniq.map((f) => figma.loadFontAsync(f)));
    } catch (err) {
      const avail = await figma.listAvailableFontsAsync();
      const hints = uniq.map((f) => {
        const styles = avail.filter((a) => a.fontName.family === f.family).map((a) => a.fontName.style);
        return `${f.family} (${f.style}) -> available: [${styles.join(', ') || 'NONE'}]`;
      });
      throw new Error(`Font load failed: ${err?.message || err}. ${hints.join(' | ')}`);
    }
  };

  const indexVars = async (collectionNameOrId) => {
    const cols = await figma.variables.getLocalVariableCollectionsAsync();
    const col = cols.find((c) => c.id === collectionNameOrId || c.name === collectionNameOrId);
    if (!col) {
      const names = cols.map((c) => `${c.name} (${c.id})`).join(', ') || 'none';
      throw new Error(`Variable collection not found: "${collectionNameOrId}". Available: ${names}`);
    }
    const byName = new Map();
    const byId = new Map();
    const loadedVars = await Promise.all(col.variableIds.map((id) => figma.variables.getVariableByIdAsync(id)));
    for (const v of loadedVars) {
      if (v) { byName.set(v.name, v); byId.set(v.id, v); }
    }
    const modeIds = Object.fromEntries(col.modes.map((m) => [m.name, m.modeId]));
    const get = (key) => {
      const v = byName.get(key) || byId.get(key);
      if (!v) throw new Error(`Variable "${key}" not found in "${col.name}"`);
      return v;
    };
    return { col, modeId: col.defaultModeId, modeIds, byName, byId, get };
  };

  const indexStyles = async () => {
    const text = new Map((await figma.getLocalTextStylesAsync()).map((s) => [s.name, s]));
    const paint = new Map((await figma.getLocalPaintStylesAsync()).map((s) => [s.name, s]));
    const effect = new Map((await figma.getLocalEffectStylesAsync()).map((s) => [s.name, s]));
    const upsertText = (name, cfg) => {
      let s = text.get(name);
      if (!s) { s = figma.createTextStyle(); s.name = name; text.set(name, s); }
      s.fontName = cfg.fontName;
      s.fontSize = cfg.fontSize;
      if (cfg.lineHeight != null) s.lineHeight = typeof cfg.lineHeight === 'number' ? { unit: 'PIXELS', value: cfg.lineHeight } : cfg.lineHeight;
      if (cfg.letterSpacing != null) s.letterSpacing = typeof cfg.letterSpacing === 'number' ? { unit: 'PIXELS', value: cfg.letterSpacing } : cfg.letterSpacing;
      if (cfg.textCase) s.textCase = cfg.textCase;
      if (cfg.description != null) s.description = cfg.description;
      return s;
    };
    const upsertPaint = (name, paints, description = '') => {
      let s = paint.get(name);
      if (!s) { s = figma.createPaintStyle(); s.name = name; paint.set(name, s); }
      s.paints = paints;
      if (description) s.description = description;
      return s;
    };
    const upsertEffect = (name, effects, description = '') => {
      let s = effect.get(name);
      if (!s) { s = figma.createEffectStyle(); s.name = name; effect.set(name, s); }
      s.effects = effects;
      if (description) s.description = description;
      return s;
    };
    const must = (map, kind) => (name) => {
      const s = map.get(name);
      if (!s) throw new Error(`${kind} style not found: "${name}"`);
      return s;
    };
    return {
      text, paint, effect,
      getText: must(text, 'Text'), getPaint: must(paint, 'Paint'), getEffect: must(effect, 'Effect'),
      upsertText, upsertPaint, upsertEffect,
    };
  };

  const radius = (node, variableOrPx, px) => {
    const variable = isVar(variableOrPx) ? variableOrPx : null;
    const num = typeof variableOrPx === 'number' ? variableOrPx : px;
    if (num != null) node.cornerRadius = num;
    if (variable) {
      for (const f of ['topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius']) {
        node.setBoundVariable(f, variable);
      }
    }
  };

  const padArg = (arg) => {
    if (Array.isArray(arg)) return [isVar(arg[0]) ? arg[0] : null, arg[1]];
    if (typeof arg === 'number') return [null, arg];
    return [isVar(arg) ? arg : null, null];
  };

  const padding = (node, a, b, c, d) => {
    const [t, r, bo, l] = b === undefined ? [a, a, a, a] : c === undefined ? [a, b, a, b] : d === undefined ? [a, b, c, b] : [a, b, c, d];
    for (const [field, raw] of [['paddingTop', t], ['paddingRight', r], ['paddingBottom', bo], ['paddingLeft', l]]) {
      const [variable, px] = padArg(raw);
      if (px != null) node[field] = px;
      if (variable) node.setBoundVariable(field, variable);
    }
  };

  const gap = (node, variableOrPx, px) => {
    const variable = isVar(variableOrPx) ? variableOrPx : null;
    const num = typeof variableOrPx === 'number' ? variableOrPx : px;
    if (node.layoutMode === 'GRID') {
      if (num != null) { node.gridColumnGap = num; node.gridRowGap = num; }
      if (variable) { node.setBoundVariable('gridColumnGap', variable); node.setBoundVariable('gridRowGap', variable); }
    } else {
      if (num != null) node.itemSpacing = num;
      if (variable) node.setBoundVariable('itemSpacing', variable);
    }
  };

  const stroke = (node, colorVar, weightOrOpts, maybeOpts) => {
    const opts = (!isVar(weightOrOpts) && typeof weightOrOpts === 'object' && weightOrOpts !== null) ? weightOrOpts : (maybeOpts || {});
    const weightVar = isVar(weightOrOpts) ? weightOrOpts : null;
    const weight = typeof weightOrOpts === 'number' ? weightOrOpts : (opts.weight ?? 1);
    node.strokes = solid(colorVar, node);
    node.strokeWeight = weight;
    node.strokeAlign = opts.align ?? 'INSIDE';
    if (weightVar) node.setBoundVariable('strokeWeight', weightVar);
  };

  // Apply text style / fontName BEFORE writing `characters` so Inter Regular does not need to be loaded.
  const text = async (parent, { name = 'Text', chars, style, fontName, color, opacity = 1, resize = 'WIDTH_AND_HEIGHT', width, fill = false, align } = {}) => {
    const t = figma.createText();
    t.name = name;
    parent.appendChild(t);
    if (style) {
      let styleId = typeof style === 'object' ? style.id : String(style);
      if (typeof style === 'string' && !style.startsWith('S:')) {
        const all = await figma.getLocalTextStylesAsync();
        const match = all.find((s) => s.name === style);
        if (!match) throw new Error(`Text style not found: "${style}"`);
        styleId = match.id;
      }
      await t.setTextStyleIdAsync(styleId);
    } else if (fontName) {
      t.fontName = fontName;
    }
    t.characters = String(chars ?? '');
    if (color) t.fills = solid(color, t);
    if (opacity !== 1) t.opacity = opacity;
    if (align) t.textAlignHorizontal = align;
    if (fill) {
      t.layoutSizingHorizontal = 'FILL';
      t.textAutoResize = 'HEIGHT';
    } else if (width != null) {
      t.resize(width, t.height);
      t.textAutoResize = 'HEIGHT';
    } else {
      t.textAutoResize = resize;
    }
    return t;
  };

  const VECTOR_TYPES = new Set(['VECTOR', 'ELLIPSE', 'LINE', 'RECTANGLE', 'POLYGON', 'STAR', 'BOOLEAN_OPERATION']);
  const icon = (parent, component, { name, size = 20, color, target = 'strokes' } = {}) => {
    const inst = component.createInstance();
    if (name) inst.name = name;
    inst.resize(size, size);
    parent.appendChild(inst);
    if (color) {
      const shapes = inst.findAll((n) => VECTOR_TYPES.has(n.type));
      const doStrokes = target === 'strokes' || target === 'both';
      const doFills = target === 'fills' || target === 'both';
      for (const sh of shapes) {
        if (doStrokes && Array.isArray(sh.strokes) && sh.strokes.some((p) => p.visible !== false)) sh.strokes = solid(color, sh);
        if (doFills && Array.isArray(sh.fills) && sh.fills.some((p) => p.visible !== false)) sh.fills = solid(color, sh);
      }
    }
    return inst;
  };

  const section = (page, name, { x = 0, y = 0, w = 1000, h = 800 } = {}) => {
    let s = page.children.find((n) => n.type === 'SECTION' && n.name === name);
    if (!s) {
      s = figma.createSection();
      s.name = name;
      s.x = x;
      s.y = y;
      s.resizeWithoutConstraints(w, h);
      page.appendChild(s);
    }
    return s;
  };

  // Maps CSS linear-gradient(<angleDeg>deg) to Figma's 2x3 normalized gradientTransform.
  const gradientTransform = (angleDeg) => {
    const rad = (angleDeg * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    const L = Math.abs(dx) + Math.abs(dy) || 1;
    const a = dx / L, b = dy / L;
    const c = -dy / L, d = dx / L;
    return [
      [r4(a), r4(b), r4(0.5 - 0.5 * (a + b))],
      [r4(c), r4(d), r4(0.5 - 0.5 * (c + d))],
    ];
  };

  const radialTransform = (cx = 0.5, cy = 0.5, rx = 0.5, ry = 0.5) => {
    const sx = 1 / (2 * rx), sy = 1 / (2 * ry);
    return [
      [r4(sx), 0, r4(0.5 - cx * sx)],
      [0, r4(sy), r4(0.5 - cy * sy)],
    ];
  };

  // Figma paints effects[] bottom-to-top, so outer ring goes first. Set `node.clipsContent = true` for spread!
  const focusRing = ({
    color = '#2563EB',
    gapColor = '#FFFFFF',
    gap = 2,
    ring = 2.5,
  } = {}) => [
    { type: 'DROP_SHADOW', color: toRgba(color), offset: { x: 0, y: 0 }, radius: 0, spread: gap + ring, visible: true, blendMode: 'NORMAL', showShadowBehindNode: true },
    { type: 'DROP_SHADOW', color: toRgba(gapColor), offset: { x: 0, y: 0 }, radius: 0, spread: gap, visible: true, blendMode: 'NORMAL', showShadowBehindNode: true },
  ];

  const recenter = (node, fn) => {
    const oldW = node.width;
    fn(node);
    const dw = node.width - oldW;
    if (dw !== 0) node.x = Math.round(node.x - dw / 2);
    return node;
  };

  const summary = (nodes) =>
    nodes.map((n) => ({
      id: n.id,
      name: n.name,
      type: n.type,
      x: 'x' in n ? Math.round(n.x) : null,
      y: 'y' in n ? Math.round(n.y) : null,
      w: 'width' in n ? Math.round(n.width) : null,
      h: 'height' in n ? Math.round(n.height) : null,
    }));

  const snapshotPages = async ({ loadAll = true } = {}) => {
    if (loadAll) await figma.loadAllPagesAsync();
    return figma.root.children.map((p) => {
      const isCurrent = p.id === figma.currentPage.id;
      const loaded = loadAll || isCurrent;
      return {
        id: p.id,
        name: p.name,
        isCurrent,
        childCount: loaded ? p.children.length : null,
        children: loaded ? summary(p.children.slice(0, 50)) : [],
      };
    });
  };

  return {
    hexToRgb, resolveRgb, solid, loadFonts, indexVars, indexStyles,
    radius, padding, gap, stroke, text, icon, section,
    gradientTransform, radialTransform, focusRing, recenter, summary, snapshotPages,
  };
})();
