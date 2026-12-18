#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function deny(reason) {
  process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\n');
}

function allow() {
  process.stdout.write('{}\n');
}

function parseMaybeJson(value) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' ? value : {};
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof',
  'in', 'instanceof', 'new', 'of', 'await', 'yield', 'else', 'do',
]);

// Single-pass JS scanner that strips comments and string/template text while
// respecting regex literals (e.g. /\/\*/ or /'/), `[...]` character classes,
// template `${...}` expressions, and escaped newlines (preserving line numbers).
export function stripJsCommentsAndStrings(code) {
  const s = String(code);
  let out = '';
  let i = 0;
  const n = s.length;
  let state = 'code'; // 'code' | 'line' | 'block' | 'single' | 'double' | 'template' | 'regex'
  let regexInClass = false;
  let prevKind = 'op'; // 'op' => '/' starts regex literal; 'expr' => '/' is division
  const templateBraceDepths = [];

  while (i < n) {
    const ch = s[i];
    const next = s[i + 1];

    if (state === 'line') {
      if (ch === '\n') { out += '\n'; state = 'code'; } else out += ' ';
      i++;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { out += '  '; i += 2; state = 'code'; }
      else { out += ch === '\n' ? '\n' : ' '; i++; }
      continue;
    }
    if (state === 'single' || state === 'double') {
      const quote = state === 'single' ? "'" : '"';
      if (ch === '\\') {
        out += ' ';
        if (i + 1 < n) out += next === '\n' ? '\n' : ' ';
        i += 2;
        continue;
      }
      if (ch === quote || ch === '\n') { state = 'code'; prevKind = 'expr'; }
      out += ch === '\n' ? '\n' : ' ';
      i++;
      continue;
    }
    if (state === 'template') {
      if (ch === '\\') {
        out += ' ';
        if (i + 1 < n) out += next === '\n' ? '\n' : ' ';
        i += 2;
        continue;
      }
      if (ch === '$' && next === '{') {
        templateBraceDepths.push(1);
        out += '  ';
        i += 2;
        state = 'code';
        prevKind = 'op';
        continue;
      }
      if (ch === '`') { state = 'code'; prevKind = 'expr'; }
      out += ch === '\n' ? '\n' : ' ';
      i++;
      continue;
    }
    if (state === 'regex') {
      if (ch === '\\') {
        out += ' ';
        if (i + 1 < n) out += next === '\n' ? '\n' : ' ';
        i += 2;
        continue;
      }
      if (ch === '[') regexInClass = true;
      else if (ch === ']') regexInClass = false;
      else if ((!regexInClass && ch === '/') || ch === '\n') {
        state = 'code';
        prevKind = 'expr';
      }
      out += ch === '\n' ? '\n' : ' ';
      i++;
      continue;
    }

    // state === 'code'
    if (ch === '/' && next === '/') { out += '  '; i += 2; state = 'line'; continue; }
    if (ch === '/' && next === '*') { out += '  '; i += 2; state = 'block'; continue; }
    if (ch === "'") { out += ' '; i++; state = 'single'; continue; }
    if (ch === '"') { out += ' '; i++; state = 'double'; continue; }
    if (ch === '`') { out += ' '; i++; state = 'template'; continue; }
    if (ch === '/' && prevKind === 'op') {
      out += ' '; i++; state = 'regex'; regexInClass = false; continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(s[j])) j++;
      const word = s.slice(i, j);
      out += word;
      prevKind = REGEX_PREFIX_KEYWORDS.has(word) ? 'op' : 'expr';
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObBn._eE]/.test(s[j])) j++;
      out += s.slice(i, j);
      prevKind = 'expr';
      i = j;
      continue;
    }

    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1]++;
      } else if (ch === '}') {
        templateBraceDepths[templateBraceDepths.length - 1]--;
        if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
          templateBraceDepths.pop();
          out += ' ';
          i++;
          state = 'template';
          continue;
        }
      }
    }

    if (!/\s/.test(ch)) {
      if (ch === ')' || ch === ']') prevKind = 'expr';
      else if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
        out += ch + next;
        i += 2;
        continue;
      } else {
        prevKind = 'op';
      }
    }
    out += ch;
    i++;
  }
  return out;
}

export function evaluateHookPayload(payload) {
  const toolCall = payload?.toolCall;
  if (!toolCall || typeof toolCall !== 'object') return null;

  const rawName = String(toolCall.name || '');
  const rawArgs = parseMaybeJson(toolCall.args);

  let serverName = '';
  let toolName = '';
  let args = {};

  if (rawName === 'call_mcp_tool') {
    serverName = String(rawArgs.ServerName || rawArgs.serverName || '');
    toolName = String(rawArgs.ToolName || rawArgs.toolName || '');
    args = parseMaybeJson(rawArgs.Arguments ?? rawArgs.arguments);
  } else if (rawName.startsWith('mcp_figma-console_')) {
    serverName = 'figma-console';
    toolName = rawName.replace(/^mcp_figma-console_(?:figma-console_)?/, '');
    args = rawArgs;
  } else {
    return null;
  }

  if (!serverName.includes('figma-console')) return null;

  if (toolName === 'figma_execute') {
    const code = typeof args.code === 'string' ? args.code : '';
    const executable = stripJsCommentsAndStrings(code);
    if (/\bfigma\s*(?:\?\.|\.)\s*closePlugin\s*(?:\?\.\s*)?\(/.test(executable)) {
      return 'Blocked: figma.closePlugin() terminates the Figma Desktop Bridge session.';
    }
  }

  if (toolName === 'figma_setup_design_tokens') {
    if (Array.isArray(args.modes)) {
      if (args.modes.length === 0) {
        return 'Blocked: figma_setup_design_tokens requires at least one mode name.';
      }
      if (args.modes.length > 4) {
        return `Blocked: figma_setup_design_tokens supports at most 4 modes (got ${args.modes.length}).`;
      }
      if (args.modes.some((m) => typeof m !== 'string' || !m.trim())) {
        return 'Blocked: figma_setup_design_tokens mode names must be non-empty strings.';
      }
      const normalized = args.modes.map((m) => m.trim().toLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        return 'Blocked: figma_setup_design_tokens contains duplicate mode names (can leave an empty collection on failure).';
      }
    }
  }

  if (toolName === 'figma_set_instance_properties' || toolName === 'figma_instantiate_component') {
    const map = toolName === 'figma_set_instance_properties' ? args.properties : args.overrides;
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      const quoted = Object.keys(map).filter((k) => /^".*"$/.test(k) || /^'.*'$/.test(k));
      if (quoted.length > 0) {
        return `Blocked: property key(s) ${quoted.join(', ')} contain literal wrapper quotes. Remove outer quotes or call instance.setProperties(...) via figma_execute.`;
      }
    }
  }

  return null;
}

function main() {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    allow();
    return;
  }
  if (!raw.trim()) {
    allow();
    return;
  }
  try {
    const payload = JSON.parse(raw);
    const reason = evaluateHookPayload(payload);
    if (reason) deny(reason);
    else allow();
  } catch {
    // Always fail open on malformed input.
    allow();
  }
}

function isEntryModule() {
  if (!process.argv[1]) return false;
  const target = pathToFileURL(resolve(process.argv[1])).href;
  return process.platform === 'win32'
    ? import.meta.url.toLowerCase() === target.toLowerCase()
    : import.meta.url === target;
}

if (isEntryModule()) main();
