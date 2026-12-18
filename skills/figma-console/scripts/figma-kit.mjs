#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRELUDE_PATH = resolve(__dirname, '..', 'resources', 'prelude.js');

const r4 = (n) => Math.round(n * 10000) / 10000;
const r2 = (n) => Math.round(n * 100) / 100;
const clamp01 = (n) => Math.min(1, Math.max(0, n));

function requireFinite(val, label) {
  if (val === '' || (typeof val === 'string' && !val.trim())) {
    throw new Error(`${label} must be a finite number (got "${val}")`);
  }
  const num = Number(val);
  if (!Number.isFinite(num)) throw new Error(`${label} must be a finite number (got "${val}")`);
  return num;
}

export function parseHex(input) {
  const raw = String(input).trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(raw)) {
    throw new Error(`Invalid hex color: "${input}"`);
  }
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const a = full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

export function rgbToHex({ r, g, b, a = 1 }, includeAlpha = false) {
  const h = (v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0').toUpperCase();
  const showAlpha = includeAlpha || Math.round(clamp01(a) * 255) < 255;
  return `#${h(r)}${h(g)}${h(b)}${showAlpha ? h(a) : ''}`;
}

function toLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance({ r, g, b }) {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function mixRgb(c1, c2, t) {
  const k = clamp01(t);
  return {
    r: c1.r + (c2.r - c1.r) * k,
    g: c1.g + (c2.g - c1.g) * k,
    b: c1.b + (c2.b - c1.b) * k,
    a: (c1.a ?? 1) + ((c2.a ?? 1) - (c1.a ?? 1)) * k,
  };
}

export function compositeAlpha(fg, bg, opacity = fg.a ?? 1) {
  const a = clamp01(opacity);
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

export function contrastRatio(fgInput, bgInput) {
  const bg = typeof bgInput === 'string' ? parseHex(bgInput) : bgInput;
  if ((bg.a ?? 1) < 1) {
    throw new Error('Background color must be opaque for WCAG contrast; composite it first with "figma-kit alpha".');
  }
  const fgRaw = typeof fgInput === 'string' ? parseHex(fgInput) : fgInput;
  const fg = (fgRaw.a ?? 1) < 1 ? compositeAlpha(fgRaw, bg, fgRaw.a) : fgRaw;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function searchPole(fg, bg, pole, target) {
  if (contrastRatio(pole, bg) < target) return null;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(mixRgb(fg, pole, mid), bg) >= target) hi = mid;
    else lo = mid;
  }
  // Nudge past 8-bit hex rounding dip if needed.
  let t = hi;
  for (let step = 0; step < 30; step++) {
    const hex = rgbToHex(mixRgb(fg, pole, t));
    const ratio = contrastRatio(hex, bg);
    if (ratio >= target) return { hex, ratio: r2(ratio), shift: r4(t) };
    t = Math.min(1, t + 1 / 510);
  }
  const hex = rgbToHex(pole);
  return { hex, ratio: r2(contrastRatio(hex, bg)), shift: 1 };
}

export function fixContrast(fgHex, bgHex, target = 4.5) {
  const tgt = requireFinite(target, 'contrast target');
  if (tgt < 1 || tgt > 21) throw new Error(`contrast target must be between 1 and 21 (got ${tgt})`);
  const bg = parseHex(bgHex);
  const fgRaw = parseHex(fgHex);
  const current = contrastRatio(fgRaw, bg);
  const fg = fgRaw.a < 1 ? compositeAlpha(fgRaw, bg, fgRaw.a) : fgRaw;
  if (current >= tgt) {
    return { needed: false, target: tgt, current: r2(current), recommended: rgbToHex(fg) };
  }
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const white = { r: 1, g: 1, b: 1, a: 1 };
  const darker = searchPole(fg, bg, black, tgt);
  const lighter = searchPole(fg, bg, white, tgt);
  let recommended = null;
  if (darker && lighter) recommended = darker.shift <= lighter.shift ? darker : lighter;
  else recommended = darker || lighter;
  return { needed: true, target: tgt, current: r2(current), darker, lighter, recommended };
}

export function checkContrast(fgHex, bgHex, fixTarget = null) {
  const ratio = contrastRatio(fgHex, bgHex);
  const res = {
    fg: fgHex.toUpperCase(),
    bg: bgHex.toUpperCase(),
    ratio: r2(ratio),
    aaNormal: ratio >= 4.5,
    aaLarge: ratio >= 3.0,
    uiNonText: ratio >= 3.0,
    aaaNormal: ratio >= 7.0,
  };
  if (fixTarget != null) res.fix = fixContrast(fgHex, bgHex, fixTarget);
  return res;
}

export function checkPalette(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('Palette spec must be a JSON object with { colors, pairs }');
  }
  if (!Array.isArray(spec.pairs)) {
    throw new Error('Palette spec requires a pairs array');
  }
  const colors = spec.colors && typeof spec.colors === 'object' ? spec.colors : {};
  const resolveColor = (ref) => {
    if (typeof ref !== 'string') throw new Error(`Invalid color reference: ${ref}`);
    const key = ref.startsWith('{') && ref.endsWith('}') ? ref.slice(1, -1).replace(/\./g, '/') : ref;
    if (colors[ref]) return colors[ref];
    if (colors[key]) return colors[key];
    return ref;
  };
  const results = [];
  let failures = 0;
  for (const pair of spec.pairs) {
    const fgHex = resolveColor(pair.fg);
    const bgHex = resolveColor(pair.bg);
    const min = requireFinite(pair.min ?? 4.5, 'pair.min');
    const ratio = contrastRatio(fgHex, bgHex);
    const pass = ratio >= min;
    if (!pass) failures++;
    results.push({
      label: pair.label || `${pair.fg} on ${pair.bg}`,
      fg: pair.fg,
      bg: pair.bg,
      fgHex,
      bgHex,
      min,
      ratio: r2(ratio),
      pass,
      ...(pass ? {} : { suggestion: fixContrast(fgHex, bgHex, min).recommended }),
    });
  }
  return { total: results.length, passed: results.length - failures, failed: failures, results };
}

export function gradientTransform(angleDeg) {
  const deg = requireFinite(angleDeg, 'angleDeg');
  const rad = (deg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const L = Math.abs(dx) + Math.abs(dy) || 1;
  const a = dx / L;
  const b = dy / L;
  const c = -dy / L;
  const d = dx / L;
  return [
    [r4(a), r4(b), r4(0.5 - 0.5 * (a + b))],
    [r4(c), r4(d), r4(0.5 - 0.5 * (c + d))],
  ];
}

export function radialTransform(cx = 0.5, cy = 0.5, rx = 0.5, ry = 0.5) {
  const ncx = requireFinite(cx, 'cx');
  const ncy = requireFinite(cy, 'cy');
  const nrx = requireFinite(rx, 'rx');
  const nry = requireFinite(ry, 'ry');
  if (nrx <= 0 || nry <= 0) throw new Error('Radial radii rx and ry must be positive numbers');
  const sx = 1 / (2 * nrx);
  const sy = 1 / (2 * nry);
  return [
    [r4(sx), 0, r4(0.5 - ncx * sx)],
    [0, r4(sy), r4(0.5 - ncy * sy)],
  ];
}

const VALID_TOKEN_TYPES = new Set(['COLOR', 'FLOAT', 'STRING', 'BOOLEAN', 'TIMING', 'EASING']);
const TIMING_STR_RE = /^\d+(\.\d+)?(ms|s)$/;

export function checkTokens(payload, { maxModes = null, strict = false } = {}) {
  const errors = [];
  const warnings = [];
  if (maxModes != null && (!Number.isInteger(maxModes) || maxModes < 1)) {
    throw new Error(`--max-modes must be a positive integer (got "${maxModes}")`);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, errors: ['Payload must be a JSON object'], warnings };
  }
  const { collectionName, modes, tokens } = payload;
  if (!collectionName || typeof collectionName !== 'string' || !collectionName.trim()) {
    errors.push('Missing or invalid collectionName');
  }
  if (!Array.isArray(modes) || modes.length === 0) {
    errors.push('modes must be a non-empty array of strings');
  } else {
    const seenModes = new Set();
    for (const m of modes) {
      if (typeof m !== 'string' || !m.trim()) {
        errors.push(`Invalid or empty mode name: ${JSON.stringify(m)}`);
        continue;
      }
      const norm = m.trim().toLowerCase();
      if (seenModes.has(norm)) errors.push(`Duplicate mode name: "${m}"`);
      seenModes.add(norm);
    }
    if (modes.length > 4) errors.push(`figma_setup_design_tokens supports at most 4 modes (got ${modes.length})`);
    if (maxModes != null && modes.length > maxModes) {
      errors.push(`Mode count ${modes.length} exceeds --max-modes ${maxModes} (Starter plan allows 1 mode and leaves an empty collection on failure)`);
    } else if (maxModes == null && modes.length > 1) {
      warnings.push(`Payload defines ${modes.length} modes; verify the Figma file is not on a Starter plan (1 mode limit) before calling figma_setup_design_tokens.`);
    }
  }

  if (!Array.isArray(tokens) || tokens.length === 0) {
    errors.push('tokens must be a non-empty array');
    return { valid: errors.length === 0, errors, warnings, count: 0 };
  }
  if (tokens.length > 100) {
    errors.push(`figma_setup_design_tokens accepts at most 100 tokens per call (got ${tokens.length})`);
  }

  const byLowerName = new Map();
  for (const t of tokens) {
    if (!t?.name || typeof t.name !== 'string' || !t.name.trim()) {
      errors.push('Token missing non-empty string name');
      continue;
    }
    if (/^\/|\/$|\/\/|\\/.test(t.name)) {
      warnings.push(`Token "${t.name}": avoid leading/trailing slashes, double slashes, or backslashes.`);
    }
    const lower = t.name.toLowerCase();
    if (byLowerName.has(lower)) errors.push(`Duplicate token name: "${t.name}"`);
    else byLowerName.set(lower, t);
  }

  const modeSet = new Set(Array.isArray(modes) ? modes.filter((m) => typeof m === 'string' && m.trim()) : []);
  const normSlash = (str) => str.replace(/\s*\/\s*/g, '/').trim().toLowerCase();
  const colPrefix = typeof collectionName === 'string' && collectionName.trim() ? `${normSlash(collectionName)}/` : '';
  const aliasEdges = new Map();

  const resolveAliasTarget = (ref) => {
    const inner = ref.slice(1, -1).trim();
    if (!inner) return { empty: true };
    const slash = normSlash(inner.replace(/\./g, '/'));
    if (byLowerName.has(slash)) return { token: byLowerName.get(slash) };
    if (colPrefix && slash.startsWith(colPrefix)) {
      const stripped = slash.slice(colPrefix.length);
      if (byLowerName.has(stripped)) return { token: byLowerName.get(stripped) };
    }
    return { token: null };
  };

  for (const t of tokens) {
    if (!t?.name || typeof t.name !== 'string') continue;
    if (!VALID_TOKEN_TYPES.has(t.resolvedType)) {
      errors.push(`Token "${t.name}": invalid resolvedType "${t.resolvedType}"`);
    }
    if (!t.values || typeof t.values !== 'object' || Array.isArray(t.values)) {
      errors.push(`Token "${t.name}": missing values object`);
      continue;
    }
    for (const m of modeSet) {
      if (!(m in t.values)) errors.push(`Token "${t.name}": missing value for mode "${m}"`);
    }
    for (const [m, val] of Object.entries(t.values)) {
      if (modeSet.size > 0 && !modeSet.has(m)) {
        warnings.push(`Token "${t.name}": value key "${m}" is not in modes [${[...modeSet].join(', ')}]`);
      }
      if (typeof val === 'string' && val.startsWith('{') && val.endsWith('}')) {
        const resolved = resolveAliasTarget(val);
        if (resolved.empty) {
          errors.push(`Token "${t.name}" (${m}): empty alias reference "{}"`);
          continue;
        }
        const target = resolved.token;
        if (!target) {
          const msg = `Token "${t.name}" (${m}): alias ${val} does not match any token in this batch (OK only if it exists in another local collection)`;
          if (strict) errors.push(msg);
          else warnings.push(msg);
        } else {
          if (VALID_TOKEN_TYPES.has(t.resolvedType) && VALID_TOKEN_TYPES.has(target.resolvedType) && target.resolvedType !== t.resolvedType) {
            errors.push(`Token "${t.name}" (${m}): alias ${val} points to "${target.name}" (${target.resolvedType}), expected ${t.resolvedType}`);
          }
          if (!aliasEdges.has(t.name)) aliasEdges.set(t.name, new Set());
          aliasEdges.get(t.name).add(target.name);
        }
        continue;
      }
      if (t.resolvedType === 'COLOR') {
        if (typeof val !== 'string') {
          errors.push(`Token "${t.name}" (${m}): COLOR value must be a hex string or {alias}`);
        } else {
          try { parseHex(val); } catch {
            errors.push(`Token "${t.name}" (${m}): invalid hex "${val}"`);
          }
        }
      } else if (t.resolvedType === 'FLOAT') {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          errors.push(`Token "${t.name}" (${m}): FLOAT value must be a finite number or {alias}`);
        }
      } else if (t.resolvedType === 'BOOLEAN') {
        if (typeof val !== 'boolean') {
          errors.push(`Token "${t.name}" (${m}): BOOLEAN value must be a boolean or {alias}`);
        }
      } else if (t.resolvedType === 'STRING') {
        if (typeof val !== 'string') {
          errors.push(`Token "${t.name}" (${m}): STRING value must be a string or {alias}`);
        }
      } else if (t.resolvedType === 'EASING') {
        if (typeof val !== 'string' || !val.trim()) {
          errors.push(`Token "${t.name}" (${m}): EASING value must be a non-empty string or {alias}`);
        }
      } else if (t.resolvedType === 'TIMING') {
        const okNum = typeof val === 'number' && Number.isFinite(val) && val >= 0;
        const okStr = typeof val === 'string' && TIMING_STR_RE.test(val.trim());
        if (!okNum && !okStr) {
          errors.push(`Token "${t.name}" (${m}): TIMING value must be seconds (number), "300ms", "0.3s", or {alias}`);
        }
      }
    }
  }

  // Detect alias cycles with 3-color DFS.
  const color = new Map();
  const stack = [];
  const dfs = (node) => {
    color.set(node, 1);
    stack.push(node);
    for (const next of aliasEdges.get(node) || []) {
      const st = color.get(next) || 0;
      if (st === 1) {
        const cycle = [...stack.slice(stack.indexOf(next)), next].join(' -> ');
        errors.push(`Alias cycle detected: ${cycle}`);
      } else if (st === 0) {
        dfs(next);
      }
    }
    stack.pop();
    color.set(node, 2);
  };
  for (const name of aliasEdges.keys()) {
    if (!color.get(name)) dfs(name);
  }

  return {
    valid: errors.length === 0,
    collectionName,
    modes: Array.isArray(modes) ? modes.length : 0,
    count: tokens.length,
    aliases: [...aliasEdges.values()].reduce((acc, s) => acc + s.size, 0),
    errors,
    warnings,
  };
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof',
  'in', 'instanceof', 'new', 'of', 'await', 'yield', 'else', 'do',
]);

function scanJs(code, { stripStrings = false } = {}) {
  const s = String(code);
  let out = '';
  let i = 0;
  const n = s.length;
  let state = 'code';
  let regexInClass = false;
  let prevKind = 'op';
  const templateBraceDepths = [];
  const emitChar = (ch, blank) => (blank && ch !== '\n' ? ' ' : ch);

  while (i < n) {
    const ch = s[i];
    const next = s[i + 1];
    if (state === 'line') {
      if (ch === '\n') { out += '\n'; state = 'code'; } else out += ' ';
      i++;
    } else if (state === 'block') {
      if (ch === '*' && next === '/') { out += '  '; i += 2; state = 'code'; }
      else { out += ch === '\n' ? '\n' : ' '; i++; }
    } else if (state === 'single' || state === 'double') {
      const q = state === 'single' ? "'" : '"';
      if (ch === '\\') {
        out += emitChar(ch, stripStrings);
        if (i + 1 < n) out += emitChar(next, stripStrings);
        i += 2;
      } else {
        out += emitChar(ch, stripStrings);
        if (ch === q || ch === '\n') { state = 'code'; prevKind = 'expr'; }
        i++;
      }
    } else if (state === 'template') {
      if (ch === '\\') {
        out += emitChar(ch, stripStrings);
        if (i + 1 < n) out += emitChar(next, stripStrings);
        i += 2;
      } else if (ch === '$' && next === '{') {
        templateBraceDepths.push(1);
        out += stripStrings ? '  ' : '${';
        i += 2;
        state = 'code';
        prevKind = 'op';
      } else {
        out += emitChar(ch, stripStrings);
        if (ch === '`') { state = 'code'; prevKind = 'expr'; }
        i++;
      }
    } else if (state === 'regex') {
      if (ch === '\\') {
        out += emitChar(ch, stripStrings);
        if (i + 1 < n) out += emitChar(next, stripStrings);
        i += 2;
      } else {
        if (ch === '[') regexInClass = true;
        else if (ch === ']') regexInClass = false;
        else if ((!regexInClass && ch === '/') || ch === '\n') { state = 'code'; prevKind = 'expr'; }
        out += emitChar(ch, stripStrings);
        i++;
      }
    } else if (ch === '/' && next === '/') {
      out += '  '; i += 2; state = 'line';
    } else if (ch === '/' && next === '*') {
      out += '  '; i += 2; state = 'block';
    } else if (ch === "'" || ch === '"' || ch === '`') {
      state = ch === "'" ? 'single' : ch === '"' ? 'double' : 'template';
      out += emitChar(ch, stripStrings); i++;
    } else if (ch === '/' && prevKind === 'op') {
      state = 'regex'; regexInClass = false;
      out += emitChar(ch, stripStrings); i++;
    } else if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(s[j])) j++;
      const word = s.slice(i, j);
      out += word;
      prevKind = REGEX_PREFIX_KEYWORDS.has(word) ? 'op' : 'expr';
      i = j;
    } else if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObBn._eE]/.test(s[j])) j++;
      out += s.slice(i, j);
      prevKind = 'expr';
      i = j;
    } else {
      if (templateBraceDepths.length > 0) {
        if (ch === '{') templateBraceDepths[templateBraceDepths.length - 1]++;
        else if (ch === '}') {
          templateBraceDepths[templateBraceDepths.length - 1]--;
          if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
            templateBraceDepths.pop();
            out += stripStrings ? ' ' : '}';
            i++;
            state = 'template';
            continue;
          }
        }
      }
      if (!/\s/.test(ch)) {
        if (ch === ')' || ch === ']') prevKind = 'expr';
        else if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
          out += ch + next; i += 2; continue;
        } else prevKind = 'op';
      }
      out += ch; i++;
    }
  }
  return out;
}

function extractBalancedCall(src, openParenIdx) {
  let depth = 0;
  let quote = null;
  for (let i = openParenIdx; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote || ch === '\n') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return src.slice(openParenIdx, i + 1);
    }
  }
  return src.slice(openParenIdx, Math.min(src.length, openParenIdx + 400));
}

function lineNumberAt(src, index) {
  let ln = 1;
  for (let i = 0; i < index; i++) if (src[i] === '\n') ln++;
  return ln;
}

const NOSPACE_WEIGHT_FAMILIES = new Set([
  'Geist', 'Plus Jakarta Sans', 'DM Sans', 'IBM Plex Sans', 'IBM Plex Mono',
  'JetBrains Mono', 'Manrope', 'Sora', 'Outfit', 'Roboto', 'Newsreader',
]);

export function lintJs(code) {
  const raw = String(code);
  const rawLines = raw.split(/\r?\n/);
  const stripped = scanJs(raw, { stripStrings: false });
  const codeOnly = scanJs(raw, { stripStrings: true });
  const lines = stripped.split(/\r?\n/);
  const codeLines = codeOnly.split(/\r?\n/);
  const findings = [];

  const isIgnored = (rule, line) => {
    const escaped = rule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (line > 0) {
      const text = rawLines[line - 1] || '';
      const m = text.match(/@figma-console-ignore(?:\s+([a-z0-9-]+))?/i);
      if (m && (!m[1] || m[1] === rule)) return true;
    }
    if (line === 0) {
      return new RegExp(`@figma-console-ignore\\s+${escaped}\\b`).test(raw);
    }
    return false;
  };

  const push = (severity, rule, line, message) => {
    if (!isIgnored(rule, line)) findings.push({ severity, rule, line, message });
  };

  codeLines.forEach((line, idx) => {
    const ln = idx + 1;
    if (/\bfigma\s*(?:\?\.|\.)\s*closePlugin\s*(?:\?\.\s*)?\(/.test(line)) {
      push('error', 'no-close-plugin', ln, 'Never call figma.closePlugin(); it kills Desktop Bridge.');
    }
    if (/\bfigma\.(getNodeById|getLocalTextStyles|getLocalPaintStyles|getLocalEffectStyles)\s*\(/.test(line) ||
        /\bfigma\.variables\.(getLocalVariables|getLocalVariableCollections|getVariableById|getVariableCollectionById)\s*\(/.test(line)) {
      push('info', 'prefer-async-api', ln, 'Use the *Async() Figma Plugin API variant for dynamic-page compatibility.');
    }
  });

  lines.forEach((line, idx) => {
    const ln = idx + 1;
    // Check font style spacing regardless of property order inside `{ ... }`.
    for (const m of line.matchAll(/\{[^{}]*\}/g)) {
      const obj = m[0];
      const fam = obj.match(/\bfamily\s*:\s*['"]([^'"]+)['"]/)?.[1];
      const sty = obj.match(/\bstyle\s*:\s*['"]([^'"]+)['"]/)?.[1];
      if (!fam || !sty) continue;
      if (fam === 'Inter' && /^(Semi|Extra)(Bold|Light)(\s+Italic)?$/.test(sty)) {
        push('warn', 'font-style-name', ln, `Inter uses a space in "${sty.replace(/^(Semi|Extra)/, '$1 ')}", not "${sty}".`);
      } else if (fam === 'Segoe UI' && /^Semi ?Bold(\s+Italic)?$/.test(sty)) {
        push('warn', 'font-style-name', ln, `Segoe UI uses "Semibold" (lowercase b), not "${sty}".`);
      } else if (NOSPACE_WEIGHT_FAMILIES.has(fam) && /^(Semi|Extra)\s+(Bold|Light)(\s+Italic)?$/.test(sty)) {
        push('warn', 'font-style-name', ln, `${fam} uses "${sty.replace(/^(Semi|Extra)\s+/, '$1')}" (no space), not "${sty}".`);
      }
    }
  });

  for (const m of codeOnly.matchAll(/\bsetBoundVariable\s*\(/g)) {
    const openIdx = m.index + m[0].length - 1;
    const callText = extractBalancedCall(codeOnly, openIdx);
    if (/,\s*null\s*\)$/.test(callText)) {
      push('warn', 'unbind-to-literal', lineNumberAt(codeOnly, m.index), 'setBoundVariable(..., null) on an instance creates a literal override instead of inheriting the component token.');
    }
  }

  // Inspect exact balanced setBoundVariableForPaint(...) calls so neighboring paints do not false-positive.
  for (const m of stripped.matchAll(/\bsetBoundVariableForPaint\s*\(/g)) {
    const openIdx = m.index + m[0].length - 1;
    const callText = extractBalancedCall(stripped, openIdx);
    const ln = lineNumberAt(stripped, m.index);
    const hasLiteralColor =
      /color\s*:\s*\{\s*r\s*:\s*[0-9.]+\s*,\s*g\s*:\s*[0-9.]+\s*,\s*b\s*:\s*[0-9.]/.test(callText) ||
      /color\s*:\s*(?:fk\.)?hexToRgb\s*\(/.test(callText);
    if (hasLiteralColor && !/resolveRgb|resolveForConsumer/.test(callText)) {
      push('error', 'bound-paint-literal-fallback', ln, 'setBoundVariableForPaint uses a literal RGB fallback; re-binding the same variable ID leaves stale RGB. Use fk.solid(v, node) or resolveForConsumer.');
    }
    const opMatch = callText.match(/\bopacity\s*:\s*([0-9]*\.?[0-9]+)/);
    if (opMatch && Number(opMatch[1]) < 1) {
      push('error', 'bound-paint-opacity', ln, `opacity: ${opMatch[1]} on a paint bound to an opaque COLOR variable is overwritten to 1 by Figma. Set node.opacity instead.`);
    }
  }

  const hasPositiveSpread = [...stripped.matchAll(/\bspread\s*:\s*([0-9]*\.?[0-9]+)/g)].some((m) => Number(m[1]) > 0);
  if (/['"]DROP_SHADOW['"]/.test(stripped) && hasPositiveSpread) {
    if (/clipsContent\s*=\s*false/.test(stripped) && !/clipsContent\s*=\s*true/.test(stripped)) {
      push('error', 'spread-requires-clip', 0, 'DROP_SHADOW with spread > 0 is ignored when clipsContent = false. Set clipsContent = true on the frame/component.');
    } else if (!/clipsContent\s*=\s*true/.test(stripped)) {
      push('warn', 'spread-requires-clip', 0, 'Ensure clipsContent = true on any frame/component using DROP_SHADOW with spread > 0.');
    }
  }

  if (/\.characters\s*=/.test(stripped) && !/loadFontAsync|fk\.loadFonts/.test(stripped)) {
    push('warn', 'missing-load-font', 0, 'Script writes .characters without calling figma.loadFontAsync or fk.loadFonts.');
  }

  if (/['"]GRADIENT_LINEAR['"]/.test(stripped) && !/['"]SOLID['"]/.test(stripped)) {
    push('info', 'gradient-solid-fallback', 0, 'If text sits on top of GRADIENT_LINEAR, add a matching SOLID fallback paint underneath so figma_lint_design samples contrast accurately.');
  }

  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warn').length;
  return { ok: errors === 0, errors, warnings, total: findings.length, findings };
}

export function checkSvg(markup) {
  const s = String(markup).trim();
  const errors = [];
  const warnings = [];
  if (!/<svg\b/i.test(s)) errors.push('Missing <svg> root element.');
  const viewBoxMatch = s.match(/\bviewBox\s*=\s*["']([^"']+)["']/i);
  let aspect = null;
  if (!viewBoxMatch) {
    errors.push('Missing viewBox attribute (required for predictable scaling).');
  } else {
    const nums = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
    if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n)) || nums[2] <= 0 || nums[3] <= 0) {
      errors.push(`Invalid viewBox "${viewBoxMatch[1]}"; expected 4 numbers with positive width/height.`);
    } else {
      aspect = r4(nums[2] / nums[3]);
    }
  }
  if (/<script\b/i.test(s)) errors.push('Contains <script> tag (stripped by figma_import_svg).');
  if (/<foreignObject\b/i.test(s)) errors.push('Contains <foreignObject> tag (stripped by figma_import_svg).');
  if (/\son[a-z]+\s*=/i.test(s)) errors.push('Contains inline event handler attribute (on*).');
  if (/<text\b/i.test(s)) warnings.push('Contains <text> element; convert text to <path> before importing.');
  if (/\b(?:xlink:)?href\s*=\s*["']https?:/i.test(s) || /url\s*\(\s*["']?https?:/i.test(s)) {
    errors.push('Contains external URL reference (stripped by figma_import_svg).');
  }

  const usesCurrentColor = /currentColor/i.test(s);
  const colorScan = s.replace(/url\s*\(\s*["']?#[^)"']*["']?\s*\)/gi, '').replace(/&#\d+;/g, '');
  const literalColors = [...new Set((colorScan.match(/#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g) || []).map((c) => c.toUpperCase()))];
  const hasStrokeWidth = /\bstroke-width\s*=/i.test(s);
  if (!usesCurrentColor && literalColors.length === 1) {
    warnings.push(`Single-color SVG uses literal ${literalColors[0]}; prefer currentColor for clean variable binding.`);
  }
  return {
    ok: errors.length === 0,
    viewBox: viewBoxMatch ? viewBoxMatch[1].trim() : null,
    aspect,
    usesCurrentColor,
    literalColors,
    hasStrokeWidth,
    bytes: Buffer.byteLength(s, 'utf8'),
    errors,
    warnings,
  };
}

export function loadPrelude({ min = false } = {}) {
  const src = readFileSync(PRELUDE_PATH, 'utf8');
  if (!min) return src;
  return src
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('//'))
    .join('\n') + '\n';
}

function readInput(pathArg) {
  const raw = !pathArg || pathArg === '-' ? readFileSync(0, 'utf8') : readFileSync(pathArg, 'utf8');
  return raw.replace(/^\uFEFF/, '');
}

const BOOLEAN_FLAGS = new Set(['json', 'strict', 'min', 'check', 'help']);
const VALUE_FLAGS = new Set(['max-modes', 'out']);
const OPTIONAL_VALUE_FLAGS = {
  fix: (s) => /^-?\d+(\.\d+)?$/.test(s),
  radial: (s) => /^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){0,3}$/.test(s),
};

export function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eqIdx = a.indexOf('=');
    const key = eqIdx === -1 ? a.slice(2) : a.slice(2, eqIdx);
    const inlineVal = eqIdx === -1 ? undefined : a.slice(eqIdx + 1);

    if (BOOLEAN_FLAGS.has(key)) {
      if (inlineVal !== undefined) {
        if (inlineVal !== 'true' && inlineVal !== 'false') {
          throw new Error(`Boolean option --${key} does not accept "${inlineVal}"`);
        }
        flags[key] = inlineVal === 'true';
      } else {
        flags[key] = true;
      }
    } else if (VALUE_FLAGS.has(key)) {
      const val = inlineVal !== undefined ? inlineVal : argv[++i];
      if (val === undefined || (inlineVal === undefined && val.startsWith('--'))) {
        throw new Error(`Option --${key} requires a value`);
      }
      flags[key] = val;
    } else if (key in OPTIONAL_VALUE_FLAGS) {
      if (inlineVal !== undefined) {
        flags[key] = inlineVal;
      } else if (argv[i + 1] !== undefined && OPTIONAL_VALUE_FLAGS[key](argv[i + 1])) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      throw new Error(`Unknown option: --${key}. Run with --help.`);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`figma-kit — offline helper for figma-console

Usage:
  figma-kit contrast <fg> <bg> [--fix [ratio]] [--json]
  figma-kit palette-check <file.json|-> [--json]
  figma-kit rgb <hex> [--json]
  figma-kit mix <hex1> <hex2> <t> [--json]
  figma-kit alpha <fg> <bg> <opacity> [--json]
  figma-kit gradient <angleDeg> [--json]
  figma-kit gradient --radial [cx,cy,rx,ry] [--json]
  figma-kit check-tokens <file.json|-> [--max-modes <n>] [--strict] [--json]
  figma-kit svg-check <file.svg|-> [--json]
  figma-kit lint-js <file.js|-> [--json]
  figma-kit prelude [--min]
  figma-kit wrap <file.js|-> [--out <path>] [--min] [--check]`);
}

function runCli(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return 0;
  }
  const { positional, flags } = parseFlags(rest);
  if (flags.help) {
    printHelp();
    return 0;
  }
  const asJson = Boolean(flags.json);
  const emit = (obj, text) => {
    console.log(asJson ? JSON.stringify(obj, null, 2) : text);
  };

  switch (cmd) {
    case 'contrast': {
      if (positional.length > 2) throw new Error(`contrast accepts at most 2 positional arguments (got ${positional.length})`);
      const [fg, bg] = positional;
      if (!fg || !bg) throw new Error('contrast requires <fg> <bg>');
      const fixTarget = flags.fix != null ? requireFinite(flags.fix === true ? 4.5 : flags.fix, '--fix') : null;
      const res = checkContrast(fg, bg, fixTarget);
      const badge = `AA:${res.aaNormal ? 'PASS' : 'FAIL'} UI/Large:${res.aaLarge ? 'PASS' : 'FAIL'} AAA:${res.aaaNormal ? 'PASS' : 'FAIL'}`;
      let line = `${res.fg} on ${res.bg} -> ${res.ratio}:1 (${badge})`;
      if (res.fix?.needed) {
        line += res.fix.recommended
          ? `\n  closest >= ${res.fix.target}: ${res.fix.recommended.hex} (${res.fix.recommended.ratio}:1)`
          : `\n  no color reaches ${res.fix.target}:1 against ${res.bg}`;
      }
      emit(res, line);
      return 0;
    }
    case 'palette-check': {
      const spec = JSON.parse(readInput(positional[0]));
      const res = checkPalette(spec);
      const lines = res.results.map((r) =>
        `${r.pass ? 'PASS' : 'FAIL'} ${String(r.ratio).padStart(5)}:1 (min ${r.min})  ${r.label}` +
        (r.suggestion ? ` -> try ${r.suggestion.hex} (${r.suggestion.ratio}:1)` : ''),
      );
      lines.push(`Summary: ${res.passed}/${res.total} passed`);
      emit(res, lines.join('\n'));
      return res.failed > 0 ? 1 : 0;
    }
    case 'rgb': {
      if (positional.length > 1) throw new Error(`rgb accepts 1 argument (got ${positional.length})`);
      const [hex] = positional;
      if (!hex) throw new Error('rgb requires <hex>');
      const c = parseHex(hex);
      const out = { r: r4(c.r), g: r4(c.g), b: r4(c.b), ...(c.a < 1 ? { a: r4(c.a) } : {}) };
      emit(out, JSON.stringify(out));
      return 0;
    }
    case 'mix': {
      if (positional.length > 3) throw new Error(`mix accepts 3 arguments (got ${positional.length})`);
      const [h1, h2, tStr] = positional;
      if (!h1 || !h2 || tStr == null) throw new Error('mix requires <hex1> <hex2> <t>');
      const t = requireFinite(tStr, 't');
      if (t < 0 || t > 1) throw new Error(`mix ratio t must be between 0 and 1 (got ${t})`);
      const c = mixRgb(parseHex(h1), parseHex(h2), t);
      const out = { hex: rgbToHex(c), rgb: { r: r4(c.r), g: r4(c.g), b: r4(c.b) } };
      emit(out, `${out.hex}  ${JSON.stringify(out.rgb)}`);
      return 0;
    }
    case 'alpha': {
      if (positional.length > 3) throw new Error(`alpha accepts 3 arguments (got ${positional.length})`);
      const [fg, bg, opStr] = positional;
      if (!fg || !bg || opStr == null) throw new Error('alpha requires <fg> <bg> <opacity>');
      const op = requireFinite(opStr, 'opacity');
      if (op < 0 || op > 1) throw new Error(`opacity must be between 0 and 1 (got ${op})`);
      const c = compositeAlpha(parseHex(fg), parseHex(bg), op);
      const hex = rgbToHex(c);
      const out = { hex, rgb: { r: r4(c.r), g: r4(c.g), b: r4(c.b) }, contrastOnBg: r2(contrastRatio(c, parseHex(bg))) };
      emit(out, `${out.hex}  ${JSON.stringify(out.rgb)}  (contrast on bg: ${out.contrastOnBg}:1)`);
      return 0;
    }
    case 'gradient': {
      if (flags.radial != null) {
        if (positional.length > 0) throw new Error(`Unexpected argument "${positional[0]}" with --radial (expected 1–4 comma-separated numbers)`);
        const raw = flags.radial === true ? '0.5,0.5,0.5,0.5' : String(flags.radial);
        const parts = raw.split(',').map((s) => requireFinite(s, 'radial'));
        if (parts.length > 4) throw new Error(`--radial accepts at most 4 values: cx,cy,rx,ry (got ${parts.length})`);
        const [cx = 0.5, cy = 0.5, rx = 0.5, ry = rx] = parts;
        const m = radialTransform(cx, cy, rx, ry);
        emit({ type: 'GRADIENT_RADIAL', gradientTransform: m }, JSON.stringify(m));
        return 0;
      }
      if (positional.length > 1) throw new Error(`gradient accepts 1 angle argument (got ${positional.length})`);
      const [angle] = positional;
      if (angle == null) throw new Error('gradient requires <angleDeg> or --radial cx,cy,rx,ry');
      const m = gradientTransform(angle);
      emit({ type: 'GRADIENT_LINEAR', angleDeg: Number(angle), gradientTransform: m }, JSON.stringify(m));
      return 0;
    }
    case 'check-tokens': {
      const payload = JSON.parse(readInput(positional[0]));
      const maxModes = flags['max-modes'] != null ? Number(flags['max-modes']) : null;
      const res = checkTokens(payload, { maxModes, strict: Boolean(flags.strict) });
      const lines = [
        `${res.valid ? 'OK' : 'INVALID'}  "${res.collectionName || '?'}" — ${res.modes} mode(s), ${res.count} token(s), ${res.aliases ?? 0} alias(es)`,
        ...res.errors.map((e) => `  ERROR: ${e}`),
        ...res.warnings.map((w) => `  WARN:  ${w}`),
      ];
      emit(res, lines.join('\n'));
      return res.valid ? 0 : 1;
    }
    case 'svg-check': {
      const res = checkSvg(readInput(positional[0]));
      const lines = [
        `${res.ok ? 'OK' : 'INVALID'}  viewBox=${res.viewBox || 'MISSING'} aspect=${res.aspect ?? '?'} currentColor=${res.usesCurrentColor} literals=${res.literalColors.join(',') || 'none'} bytes=${res.bytes}`,
        ...res.errors.map((e) => `  ERROR: ${e}`),
        ...res.warnings.map((w) => `  WARN:  ${w}`),
      ];
      emit(res, lines.join('\n'));
      return res.ok ? 0 : 1;
    }
    case 'lint-js': {
      const res = lintJs(readInput(positional[0]));
      const lines = [
        `${res.ok ? 'OK' : 'FAIL'}  ${res.errors} error(s), ${res.warnings} warning(s)`,
        ...res.findings.map((f) => `  [${f.severity.toUpperCase()}]${f.line ? ` L${f.line}` : ''} ${f.rule}: ${f.message}`),
      ];
      emit(res, lines.join('\n'));
      return res.ok ? 0 : 1;
    }
    case 'prelude': {
      process.stdout.write(loadPrelude({ min: Boolean(flags.min) }));
      return 0;
    }
    case 'wrap': {
      const body = readInput(positional[0]);
      if (flags.check) {
        const res = lintJs(body);
        if (!res.ok) {
          console.error(res.findings.filter((f) => f.severity === 'error').map((f) => `ERROR${f.line ? ` L${f.line}` : ''} ${f.rule}: ${f.message}`).join('\n'));
          return 1;
        }
      }
      const combined = `${loadPrelude({ min: Boolean(flags.min) })}\n${body}`;
      if (flags.out !== undefined) {
        const outFile = String(flags.out).trim();
        if (!outFile) throw new Error('--out requires a non-empty file path');
        writeFileSync(outFile, combined, 'utf8');
        console.log(`Wrote ${Buffer.byteLength(combined, 'utf8')} bytes to ${join(outFile)}`);
      } else {
        process.stdout.write(combined);
      }
      return 0;
    }
    default:
      throw new Error(`Unknown command: "${cmd}". Run with --help.`);
  }
}

function isEntryModule() {
  if (!process.argv[1]) return false;
  const target = pathToFileURL(resolve(process.argv[1])).href;
  return process.platform === 'win32'
    ? import.meta.url.toLowerCase() === target.toLowerCase()
    : import.meta.url === target;
}

if (isEntryModule()) {
  try {
    process.exitCode = runCli(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err?.message || err}`);
    process.exitCode = 2;
  }
}
