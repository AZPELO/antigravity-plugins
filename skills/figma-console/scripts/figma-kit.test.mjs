import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { evaluateHookPayload, stripJsCommentsAndStrings } from '../../../hooks/figma-guard.mjs';
import {
  checkContrast,
  checkPalette,
  checkSvg,
  checkTokens,
  compositeAlpha,
  contrastRatio,
  fixContrast,
  gradientTransform,
  lintJs,
  loadPrelude,
  mixRgb,
  parseFlags,
  parseHex,
  radialTransform,
  rgbToHex,
} from './figma-kit.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..', '..', '..');
const KIT = resolve(__dirname, 'figma-kit.mjs');
const GUARD = resolve(PLUGIN_ROOT, 'hooks', 'figma-guard.mjs');

function runKit(args, input) {
  return execFileSync(process.execPath, [KIT, ...args], {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function runKitExpectFail(args, expectedCode, input) {
  try {
    runKit(args, input);
    assert.fail(`Expected figma-kit ${args.join(' ')} to fail with ${expectedCode}`);
  } catch (err) {
    assert.equal(err.status, expectedCode, `stderr=${err.stderr} stdout=${err.stdout}`);
    return { stdout: String(err.stdout || ''), stderr: String(err.stderr || '') };
  }
}

test('color math, WCAG contrast, and auto-fix', () => {
  assert.equal(Math.round(contrastRatio('#000000', '#FFFFFF')), 21);
  assert.equal(contrastRatio('#F00', '#FFF'), contrastRatio('#FF0000', '#FFFFFF'));
  assert.throws(() => parseHex('not-a-color'), /Invalid hex/);

  const border = checkContrast('#857F75', '#FFFFFF');
  assert.ok(border.ratio >= 3.9 && border.ratio <= 4.05, `expected ~3.97, got ${border.ratio}`);
  assert.equal(border.uiNonText, true);
  assert.equal(border.aaNormal, false);

  const fixLight = fixContrast('#DCD6CA', '#FFFFFF', 3.0);
  assert.equal(fixLight.needed, true);
  assert.ok(contrastRatio(fixLight.recommended.hex, '#FFFFFF') >= 3.0);

  const fixDark = fixContrast('#334155', '#0F172A', 4.5);
  assert.equal(fixDark.needed, true);
  assert.ok(contrastRatio(fixDark.recommended.hex, '#0F172A') >= 4.5);

  // Impossible target (20:1 against mid-gray) returns null recommendation cleanly.
  const impossible = fixContrast('#777777', '#808080', 20);
  assert.equal(impossible.recommended, null);
  assert.throws(() => fixContrast('#000', '#FFF', 25), /between 1 and 21/);
  assert.throws(() => contrastRatio('#000000', '#FFFFFF80'), /opaque/);

  // Semi-transparent fg is composited before searching poles -> clean 6-digit hex.
  const fixAlphaFg = fixContrast('#00000033', '#FFFFFF', 4.5);
  assert.equal(fixAlphaFg.recommended.hex.length, 7);
  assert.ok(contrastRatio(fixAlphaFg.recommended.hex, '#FFFFFF') >= 4.5);

  // Near-1 alpha that rounds to 255 must not emit redundant FF suffix.
  assert.equal(rgbToHex({ r: 1, g: 1, b: 1, a: 0.9985 }), '#FFFFFF');

  const blended = compositeAlpha(parseHex('#FFFFFF'), parseHex('#000000'), 0.5);
  assert.equal(rgbToHex(blended), '#808080');
  assert.equal(rgbToHex(mixRgb(parseHex('#000000'), parseHex('#FFFFFF'), 0.25)), '#404040');
});

test('parseFlags handles boolean flags before positionals, --k=v, optional values, and unknown flags', () => {
  assert.deepEqual(parseFlags(['--json', '90']), { positional: ['90'], flags: { json: true } });
  assert.deepEqual(parseFlags(['--min', '--check', 'script.js']), { positional: ['script.js'], flags: { min: true, check: true } });
  assert.deepEqual(parseFlags(['--fix', '#DCD6CA', '#FFFFFF']), { positional: ['#DCD6CA', '#FFFFFF'], flags: { fix: true } });
  assert.deepEqual(parseFlags(['--fix', '3.0', '#DCD6CA', '#FFFFFF']), { positional: ['#DCD6CA', '#FFFFFF'], flags: { fix: '3.0' } });
  assert.deepEqual(parseFlags(['--fix=3.0', '--max-modes=1', '--json=false']), { positional: [], flags: { fix: '3.0', 'max-modes': '1', json: false } });
  assert.deepEqual(parseFlags(['--radial', '0.25,0.75,0.5,0.25']), { positional: [], flags: { radial: '0.25,0.75,0.5,0.25' } });
  assert.deepEqual(parseFlags(['--radial', '--json']), { positional: [], flags: { radial: true, json: true } });
  assert.deepEqual(parseFlags(['-45', '--json']), { positional: ['-45'], flags: { json: true } });
  assert.throws(() => parseFlags(['--jsno']), /Unknown option/);
  assert.throws(() => parseFlags(['--out']), /requires a value/);
  assert.throws(() => parseFlags(['--json=maybe']), /does not accept/);
});

test('palette-check reports pass/fail with suggestions and rejects bad specs', () => {
  const res = checkPalette({
    colors: { bg: '#FFFFFF', ink: '#111827', faint: '#DCD6CA' },
    pairs: [
      { label: 'body', fg: 'ink', bg: 'bg', min: 4.5 },
      { label: 'border', fg: '{faint}', bg: 'bg', min: 3.0 },
    ],
  });
  assert.equal(res.passed, 1);
  assert.equal(res.failed, 1);
  assert.ok(res.results[1].suggestion.ratio >= 3.0);
  assert.throws(() => checkPalette(null), /JSON object/);
  assert.throws(() => checkPalette({}), /pairs array/);
});

test('gradientTransform and radialTransform match Figma normalized [0,1] space', () => {
  const evalU = (m, x, y) => m[0][0] * x + m[0][1] * y + m[0][2];
  for (const [deg, p0, p1] of [
    [0, [0.5, 1], [0.5, 0]],
    [90, [0, 0.5], [1, 0.5]],
    [135, [0, 0], [1, 1]],
    [180, [0.5, 0], [0.5, 1]],
    [-90, [1, 0.5], [0, 0.5]],
  ]) {
    const m = gradientTransform(deg);
    assert.ok(Math.abs(evalU(m, ...p0) - 0) < 1e-3, `deg=${deg} start`);
    assert.ok(Math.abs(evalU(m, ...p1) - 1) < 1e-3, `deg=${deg} end`);
  }
  assert.deepEqual(radialTransform(0.5, 0.5, 0.5, 0.5), [[1, 0, 0], [0, 1, 0]]);
  assert.deepEqual(radialTransform(0.25, 0.75, 0.5, 0.25), [[1, 0, 0.25], [0, 2, -1]]);
  assert.throws(() => radialTransform(0.5, 0.5, 0, 0.5), /positive/);
  assert.throws(() => radialTransform(0.5, 0.5, -0.5, 0.5), /positive/);
  assert.throws(() => gradientTransform('abc'), /finite number/);
  assert.throws(() => gradientTransform(''), /finite number/);
});

test('checkTokens validates aliases, type compatibility, cycles, duplicates, timings, and mode limits', () => {
  const ok = checkTokens(
    {
      collectionName: 'Probe / Tokens',
      modes: ['Default'],
      tokens: [
        { name: 'primitive/amber', resolvedType: 'COLOR', values: { Default: '#F59E0B' } },
        { name: 'color/sun', resolvedType: 'COLOR', values: { Default: '{primitive.amber}' } },
        { name: 'color/sun2', resolvedType: 'COLOR', values: { Default: '{Probe / Tokens.primitive.amber}' } },
        { name: 'space/md', resolvedType: 'FLOAT', values: { Default: 12 } },
        { name: 'motion/fast', resolvedType: 'TIMING', values: { Default: '150ms' } },
        { name: 'motion/ease', resolvedType: 'EASING', values: { Default: 'EASE_OUT' } },
        { name: 'copy/brand', resolvedType: 'STRING', values: { Default: 'Solis' } },
        { name: 'flag/beta', resolvedType: 'BOOLEAN', values: { Default: false } },
      ],
    },
    { maxModes: 1 },
  );
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));
  assert.equal(ok.aliases, 2);
  assert.equal(ok.warnings.length, 0);

  const starterFail = checkTokens(
    {
      collectionName: 'Two',
      modes: ['Light', 'Dark'],
      tokens: [{ name: 'a', resolvedType: 'COLOR', values: { Light: '#fff', Dark: '#000' } }],
    },
    { maxModes: 1 },
  );
  assert.equal(starterFail.valid, false);
  assert.match(starterFail.errors[0], /--max-modes 1/);

  const typeMismatch = checkTokens({
    collectionName: 'Mis',
    modes: ['Default'],
    tokens: [
      { name: 'space/sm', resolvedType: 'FLOAT', values: { Default: 8 } },
      { name: 'color/bad', resolvedType: 'COLOR', values: { Default: '{space.sm}' } },
    ],
  });
  assert.equal(typeMismatch.valid, false);
  assert.ok(typeMismatch.errors.some((e) => /expected COLOR/i.test(e)));

  const badTiming = checkTokens({
    collectionName: 'T',
    modes: ['Default'],
    tokens: [
      { name: 't/bad', resolvedType: 'TIMING', values: { Default: 'fast' } },
      { name: 'e/empty', resolvedType: 'EASING', values: { Default: '   ' } },
      { name: 'c/empty-alias', resolvedType: 'COLOR', values: { Default: '{}' } },
      { name: '/bad//slash/', resolvedType: 'STRING', values: { Default: 'x' } },
    ],
  });
  assert.equal(badTiming.valid, false);
  assert.ok(badTiming.errors.some((e) => /EASING/i.test(e)));
  assert.ok(badTiming.errors.some((e) => /empty alias/i.test(e)));
  assert.ok(badTiming.warnings.some((w) => /slashes/i.test(w)));

  const cycle = checkTokens({
    collectionName: 'Cyc',
    modes: ['Default'],
    tokens: [
      { name: 'a', resolvedType: 'COLOR', values: { Default: '{b}' } },
      { name: 'b', resolvedType: 'COLOR', values: { Default: '{a}' } },
    ],
  });
  assert.equal(cycle.valid, false);
  assert.ok(cycle.errors.some((e) => /cycle/i.test(e)));

  const extAliasWarn = checkTokens({
    collectionName: 'Ext',
    modes: ['Default'],
    tokens: [{ name: 'a', resolvedType: 'COLOR', values: { Default: '{missing.token}' } }],
  });
  assert.equal(extAliasWarn.valid, true);
  assert.equal(extAliasWarn.warnings.length, 1);

  const extAliasStrict = checkTokens(
    {
      collectionName: 'Ext',
      modes: ['Default'],
      tokens: [{ name: 'a', resolvedType: 'COLOR', values: { Default: '{missing.token}' } }],
    },
    { strict: true },
  );
  assert.equal(extAliasStrict.valid, false);
  assert.throws(() => checkTokens({}, { maxModes: 0 }), /positive integer/);
});

test('lintJs catches pitfalls accurately without neighboring-line or comment false positives', () => {
  const bad = `
    figma.closePlugin();
    const p = figma.variables.setBoundVariableForPaint({
      type: 'SOLID',
      color: { r: 0, g: 0, b: 0 },
      opacity: 0.2,
    }, 'color', v);
    n.clipsContent = false;
    n.effects = [{ type: 'DROP_SHADOW', spread: 0.5 }];
    await figma.loadFontAsync({ style: 'SemiBold', family: 'Inter' });
    await figma.loadFontAsync({ family: 'Geist', style: 'Extra Bold' });
    await figma.loadFontAsync({ family: 'Segoe UI', style: 'SemiBold' });
    inst.setBoundVariable('paddingLeft', null);
    const old = figma.getNodeById('1:2');
  `;
  const res = lintJs(bad);
  assert.equal(res.ok, false);
  const rules = new Set(res.findings.map((f) => f.rule));
  for (const r of ['no-close-plugin', 'bound-paint-literal-fallback', 'bound-paint-opacity', 'spread-requires-clip', 'font-style-name', 'unbind-to-literal', 'prefer-async-api']) {
    assert.ok(rules.has(r), `missing rule ${r}`);
  }

  // Commented loadFontAsync must NOT suppress missing-load-font warning.
  const commentBypass = `// await figma.loadFontAsync(f)\nt.characters = 'hi';`;
  assert.ok(lintJs(commentBypass).findings.some((f) => f.rule === 'missing-load-font'));

  // File-level ignore comment suppresses line=0 rule.
  const fileIgnored = `// @figma-console-ignore missing-load-font\nt.characters = 'hi';`;
  assert.equal(lintJs(fileIgnored).findings.some((f) => f.rule === 'missing-load-font'), false);

  // Specific inline ignore rule must NOT suppress a different rule on the same line.
  const wrongRuleIgnore = `figma.closePlugin(); // @figma-console-ignore font-style-name`;
  assert.equal(lintJs(wrongRuleIgnore).ok, false);

  // String literal mentioning closePlugin must NOT trigger no-close-plugin; regex /\/\*/ must NOT swallow following code.
  assert.equal(lintJs('return "figma.closePlugin()";').errors, 0);
  assert.equal(lintJs('const re = /\\/\\*/;\nfigma?.closePlugin();').ok, false);

  // hexToRgb inside setBoundVariableForPaint and nested setBoundVariable(getField(), null).
  const hexFallback = `figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: fk.hexToRgb('#000') }, 'color', v);`;
  assert.ok(lintJs(hexFallback).findings.some((f) => f.rule === 'bound-paint-literal-fallback'));
  const nestedUnbind = `inst.setBoundVariable(getField(), null);`;
  assert.ok(lintJs(nestedUnbind).findings.some((f) => f.rule === 'unbind-to-literal'));

  // Neighboring paint with opacity < 1 OUTSIDE setBoundVariableForPaint must NOT trigger bound-paint-opacity.
  const neighbor = `
    const a = figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: fk.resolveRgb(v, n), opacity: 1 }, 'color', v);
    const b = { type: 'SOLID', color: { r: 1, g: 1, b: 1 }, opacity: 0.2 };
  `;
  assert.equal(lintJs(neighbor).errors, 0, JSON.stringify(lintJs(neighbor).findings));

  // Prelude itself must pass lint cleanly with 0 errors and 0 warnings.
  const preludeLint = lintJs(loadPrelude());
  assert.equal(preludeLint.errors, 0, JSON.stringify(preludeLint.findings));
  assert.equal(preludeLint.warnings, 0, JSON.stringify(preludeLint.findings));
});

test('checkSvg flags unsafe/unscalable markup and accepts clean icons and plugin logo', () => {
  const good = checkSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><defs><clipPath id="abc"/></defs><path clip-path="url(#abc)" d="M0 0"/></svg>');
  assert.equal(good.ok, true);
  assert.equal(good.aspect, 1);
  assert.equal(good.usesCurrentColor, true);
  assert.deepEqual(good.literalColors, []);

  const bad = checkSvg('<svg onload="x()"><script>alert(1)</script><image href="https://evil.test/a.png"/><text>Hi</text></svg>');
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 4);
  assert.ok(bad.warnings.length >= 1);

  const logo = checkSvg(readFileSync(join(PLUGIN_ROOT, 'assets', 'logo.svg'), 'utf8'));
  assert.equal(logo.ok, true, JSON.stringify(logo.errors));
  assert.equal(logo.aspect, 1);
});

test('prelude.js helpers handle style-before-chars, raw numbers, multi-path icons, and hex focus rings', async () => {
  const src = loadPrelude({ min: true });
  const factory = new Function('figma', `${src}\nreturn fk;`);
  const order = [];
  const mockFigma = {
    currentPage: { id: '0:1' },
    root: { children: [{ id: '0:1', name: 'Page 1', children: [] }, { id: '0:2', name: 'Page 2', children: [] }] },
    loadAllPagesAsync: async () => {},
    getLocalTextStylesAsync: async () => [{ id: 'S:body', name: 'My/Body' }],
    getLocalPaintStylesAsync: async () => [],
    getLocalEffectStylesAsync: async () => [],
    createText: () => {
      const node = {
        name: '',
        width: 10,
        height: 10,
        resize(w, h) { this.width = w; this.height = h; },
        async setTextStyleIdAsync(id) { order.push(`style:${id}`); this.textStyleId = id; },
        set characters(v) { order.push(`chars:${v}`); this._chars = v; },
        get characters() { return this._chars; },
      };
      return node;
    },
    variables: {
      setBoundVariableForPaint: (paint, field, variable) => ({
        ...paint,
        boundVariables: { [field]: { type: 'VARIABLE_ALIAS', id: variable.id } },
      }),
    },
  };
  const fk = factory(mockFigma);
  assert.deepEqual(fk.hexToRgb('#0F172A'), { r: 0.0588, g: 0.0902, b: 0.1647 });
  assert.throws(() => fk.hexToRgb('xyz'), /Invalid hex/);

  const vColor = { id: 'VariableID:1:1', name: 'color/ink', resolveForConsumer: () => ({ value: { r: 0.1, g: 0.2, b: 0.3 } }) };
  const parent = { appendChild() {} };
  const t = await fk.text(parent, { name: 'Copy', chars: 'Hello', style: 'My/Body', color: vColor, fill: true });
  assert.deepEqual(order, ['style:S:body', 'chars:Hello']);
  assert.equal(t.layoutSizingHorizontal, 'FILL');
  assert.equal(t.textAutoResize, 'HEIGHT');

  // Raw numeric padding/radius do not invoke setBoundVariable.
  const bound = [];
  const box = { layoutMode: 'GRID', setBoundVariable: (k, v) => bound.push([k, v.id]) };
  fk.padding(box, 16);
  fk.radius(box, 8);
  fk.gap(box, 12);
  assert.equal(box.paddingTop, 16);
  assert.equal(box.cornerRadius, 8);
  assert.equal(box.gridColumnGap, 12);
  assert.equal(bound.length, 0);

  // Multi-path icon recolors every visible stroked child, skips unstroked and hidden-stroke children.
  const v1 = { type: 'VECTOR', strokes: [{ type: 'SOLID', visible: true }], fills: [] };
  const v2 = { type: 'CIRCLE', strokes: [{ type: 'SOLID' }], fills: [] };
  const v3 = { type: 'ELLIPSE', strokes: [], fills: [{ type: 'SOLID' }] };
  const v4 = { type: 'ELLIPSE', strokes: [{ type: 'SOLID' }], fills: [] };
  const v5 = { type: 'VECTOR', strokes: [{ type: 'SOLID', visible: false }], fills: [] };
  const comp = { createInstance: () => ({ resize() {}, findAll: (fn) => [v1, v2, v3, v4, v5].filter(fn) }) };
  fk.icon(parent, comp, { color: vColor, target: 'strokes' });
  assert.equal(v1.strokes[0].boundVariables.color.id, 'VariableID:1:1');
  assert.equal(v4.strokes[0].boundVariables.color.id, 'VariableID:1:1');
  assert.equal(v3.strokes.length, 0);
  assert.equal(v5.strokes[0].visible, false);

  // fk.stroke accepts options object or plain numeric weight as 3rd arg; st.getText throws on miss.
  const stroked = {};
  fk.stroke(stroked, vColor, { align: 'OUTSIDE', weight: 2 });
  assert.equal(stroked.strokeAlign, 'OUTSIDE');
  assert.equal(stroked.strokeWeight, 2);
  const st = await fk.indexStyles();
  assert.equal(st.getText('My/Body').id, 'S:body');
  assert.throws(() => st.getText('Nope'), /Text style not found/);

  const ring = fk.focusRing({ color: '#2563EB', gapColor: '#FFFFFF', gap: 2, ring: 3 });
  assert.equal(ring[0].spread, 5);
  assert.equal(ring[1].spread, 2);
  assert.ok(Math.abs(ring[0].color.b - 0.9216) < 1e-3);

  const snapLazy = await fk.snapshotPages({ loadAll: false });
  assert.equal(snapLazy[0].childCount, 0);
  assert.equal(snapLazy[1].childCount, null);
});

test('PreToolUse hook guard ignores comments/strings, blocks real footguns, and fails open', () => {
  assert.equal(stripJsCommentsAndStrings('// figma.closePlugin()\nconst s = "figma.closePlugin()";\nreturn 1;').includes('closePlugin'), false);
  assert.equal(stripJsCommentsAndStrings('`hello ${figma.closePlugin()}`').includes('closePlugin'), true);
  // Regex literals containing /* or quotes must NOT swallow following closePlugin() calls.
  assert.equal(stripJsCommentsAndStrings("const r1 = /\\/\\*/;\nconst r2 = /'/;\nconst r3 = /`/;\nfigma?.closePlugin();").includes('closePlugin'), true);

  const mcp = (ToolName, Arguments, ServerName = 'figma-console_figma-console') =>
    evaluateHookPayload({ toolCall: { name: 'call_mcp_tool', args: { ServerName, ToolName, Arguments } } });

  assert.equal(mcp('figma_execute', { code: 'figma.closePlugin()' }, 'other'), null);
  assert.equal(mcp('figma_execute', { code: '// never call figma.closePlugin()\nreturn "figma.closePlugin()";' }), null);
  assert.match(mcp('figma_execute', { code: 'figma.closePlugin()' }), /closePlugin/);
  assert.match(mcp('figma_execute', { code: 'const r = /\\/\\*/;\nfigma?.closePlugin();' }), /closePlugin/);
  assert.match(mcp('figma_setup_design_tokens', { modes: [] }), /at least one mode/i);
  assert.match(mcp('figma_setup_design_tokens', { modes: ['A', 'B', 'C', 'D', 'E'] }), /at most 4 modes/i);
  assert.match(mcp('figma_setup_design_tokens', { modes: ['  '] }), /non-empty strings/i);
  assert.match(mcp('figma_setup_design_tokens', { modes: ['Light', 'light'] }), /duplicate mode/i);
  assert.match(mcp('figma_set_instance_properties', { properties: { '"Show icon"': false } }), /wrapper quotes/i);
  assert.equal(mcp('figma_set_instance_properties', { properties: { Label: 'OK' } }), null);

  // Eager tool name form works too.
  assert.match(
    evaluateHookPayload({ toolCall: { name: 'mcp_figma-console_figma-console_figma_execute', args: { code: 'figma.closePlugin();' } } }),
    /closePlugin/,
  );

  // Subprocess deny + comment allow + malformed JSON fail-open.
  const deniedOut = execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'figma-console_figma-console', ToolName: 'figma_execute', Arguments: { code: 'figma.closePlugin()' } } } }),
    encoding: 'utf8',
  });
  assert.equal(JSON.parse(deniedOut).decision, 'deny');

  const commentOut = execFileSync(process.execPath, [GUARD], {
    input: JSON.stringify({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'figma-console_figma-console', ToolName: 'figma_execute', Arguments: { code: '// figma.closePlugin()\nreturn 1;' } } } }),
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(commentOut), {});

  const openOut = execFileSync(process.execPath, [GUARD], { input: '{not json', encoding: 'utf8' });
  assert.deepEqual(JSON.parse(openOut), {});
});

test('CLI end-to-end invocations and exit codes', () => {
  assert.equal(JSON.parse(runKit(['gradient', '--json', '90'])).angleDeg, 90);
  const fixRes = JSON.parse(runKit(['contrast', '--fix', '#DCD6CA', '#FFFFFF', '--json']));
  assert.equal(fixRes.fix.target, 4.5);
  assert.ok(fixRes.fix.recommended.ratio >= 4.5);

  const fix3 = JSON.parse(runKit(['contrast', '#DCD6CA', '#FFFFFF', '--fix=3.0', '--json']));
  assert.equal(fix3.fix.target, 3.0);

  runKitExpectFail(['gradient', '--jsno', '90'], 2);
  runKitExpectFail(['gradient', '--radial', '0.5,0.5,0.5,0.5,0.5'], 2);
  runKitExpectFail(['gradient', '--radial='], 2);
  runKitExpectFail(['mix', '#000', '#FFF', '12'], 2);
  runKitExpectFail(['alpha', '#000', '#FFF', '1.5'], 2);
  runKitExpectFail(['wrap', '--out=', '-'], 2, 'return 1;');
  runKitExpectFail(['wrap', '--check', '-'], 1, 'figma.closePlugin();');

  const tmp = mkdtempSync(join(tmpdir(), 'figma-console-'));
  try {
    const outPath = join(tmp, 'out.js');
    runKit(['wrap', '--min', '--check', '--out', outPath, '-'], 'return 42;');
    const written = readFileSync(outPath, 'utf8');
    assert.ok(written.includes('const fk ='));
    assert.ok(written.trimEnd().endsWith('return 42;'));

    // UTF-8 BOM (common from Windows PowerShell Set-Content -Encoding UTF8) must parse cleanly.
    const bomTokens = join(tmp, 'tokens-bom.json');
    writeFileSync(bomTokens, '\uFEFF' + JSON.stringify({
      collectionName: 'BOM',
      modes: ['Default'],
      tokens: [{ name: 'color/ink', resolvedType: 'COLOR', values: { Default: '#111827' } }],
    }), 'utf8');
    const bomRes = JSON.parse(runKit(['check-tokens', bomTokens, '--json']));
    assert.equal(bomRes.valid, true);

    const palPath = join(tmp, 'pal.json');
    writeFileSync(palPath, JSON.stringify({ colors: { a: '#EEE', b: '#FFF' }, pairs: [{ fg: 'a', bg: 'b', min: 4.5 }] }));
    runKitExpectFail(['palette-check', palPath], 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('plugin manifest, mcp_config, hooks, rules, and markdown links are valid', () => {
  const allowed = new Set(['name', 'description', 'logo', 'suggestedPrompts', 'displayName', 'version', 'author', 'homepage', 'repository', 'disabled']);
  const manifest = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
  for (const key of Object.keys(manifest)) {
    assert.ok(allowed.has(key), `Unknown top-level plugin.json field: ${key}`);
  }
  assert.ok(existsSync(join(PLUGIN_ROOT, manifest.logo)), `Missing logo: ${manifest.logo}`);
  assert.equal(manifest.suggestedPrompts.length, 3);

  const mcpCfg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
  const srv = mcpCfg?.mcpServers?.['figma-console'];
  assert.ok(srv, 'mcp_config.json must declare mcpServers["figma-console"]');
  assert.equal(srv.command, 'npx');
  assert.deepEqual(srv.args, ['--yes', 'figma-console-mcp@latest']);
  assert.equal(srv.env.FIGMA_TOOLSETS, 'all');
  assert.equal(srv.env.ENABLE_MCP_APPS, 'true');
  assert.equal(srv.env.FIGMA_ACCESS_TOKEN, '${FIGMA_ACCESS_TOKEN}');
  assert.ok(Array.isArray(srv.variables) && srv.variables.some((v) => v.name === 'FIGMA_ACCESS_TOKEN'));

  const hooksCfg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'hooks.json'), 'utf8'));
  const matcher = hooksCfg['figma-console-guard']?.PreToolUse?.[0]?.matcher || '';
  assert.ok(new RegExp(`^(${matcher})$`).test('call_mcp_tool'));
  assert.ok(new RegExp(`^(${matcher})$`).test('mcp_figma-console_figma-console_figma_execute'));

  const rulesText = readFileSync(join(PLUGIN_ROOT, 'rules', 'AGENTS.md'), 'utf8');
  assert.ok(!rulesText.startsWith('---'), 'rules/AGENTS.md must not have YAML frontmatter');
  assert.ok(Buffer.byteLength(rulesText, 'utf8') < 24000, 'rules/AGENTS.md must stay under 24 KB');

  const mdFiles = [
    join(PLUGIN_ROOT, 'skills', 'figma-console', 'SKILL.md'),
    join(PLUGIN_ROOT, 'skills', 'figma-console', 'references', 'patterns.md'),
    join(PLUGIN_ROOT, 'skills', 'figma-console', 'references', 'quirks.md'),
    join(PLUGIN_ROOT, 'skills', 'figma-console', 'references', 'tool-map.md'),
  ];
  for (const file of mdFiles) {
    const content = readFileSync(file, 'utf8');
    for (const m of content.matchAll(/\[[^\]]+\]\((\.\.?\/[^)#]+)\)/g)) {
      const target = resolve(dirname(file), m[1]);
      assert.ok(existsSync(target), `Broken relative link ${m[1]} in ${file}`);
    }
  }
});
