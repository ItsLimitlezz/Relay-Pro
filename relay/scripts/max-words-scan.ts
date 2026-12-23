// What Relay Max may say, read from the source (docs/relay-pro/ONE-APP.md, ONE-SCREEN.md): every
// string and every piece of page text in a file, less the ones only Relay Pro says. A string is Relay
// Pro's when the code asks which product this is and takes the other branch:
//
//   IS_MAX ? 'read here' : 'not read here'        wordsAreMax(), isMax(config), max: the same
//   IS_MAX && …   !IS_MAX && …   if (IS_MAX) return …; (what follows is Relay Pro's)
//
// What is written to the log (log.info(…) and the like) is left out: Relay Max shows its log in its own
// words (server/src/max-words.ts, maxLogText).
//
// For max-words.test.ts. Not a rule for how code is written: a string it finds that nobody can read
// (a protocol's own word, a command's output) is named in that test, with the reason.

import { parseSync } from 'vite';

/**
 * What Relay Max never says to a person: the engine's name, the two products it is made of by their
 * own names, the program its vertical feed came from in Relay Pro, "plugin", the overlay half as
 * "the Studio's …", and an example address that could be somebody's own. "OBS" is Relay Max's word for
 * the page where the picture is put together (shared/words.ts); it takes no article, and the word
 * it replaced, "Switcher", is gone (another product has it in its name: Advanced Scene Switcher).
 * "The dashboard" is Relay Pro's first page: Relay Max opens with the Studio and has a Status page. The
 * dashboards of Kick, Cloudflare, Meta and Spotify are theirs.
 */
export const FORBIDDEN =
  /\b[Tt]he OBS\b(?! (?:page|scene)\b)|\b[Yy]our OBS\b|\bOBS dock\b|(?<!Scene )\bSwitcher\b|\bobs-websocket\b|\bCTD (?:Relay|Overlay|OBS)\b|\bRelay Pro\b|\bAitum\b|\b[Pp]lug-?ins?\b|\bStudio's (?:overlays?|templates?|shows?|tokens?)\b|(?<!\b(?:Kick|Cloudflare|Meta's) |\.com\/)\b[Dd]ashboard\b|(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d.])/;

/**
 * The same in a source: "OBS" written by hand there is Relay Pro's, the program on the customer's own
 * computer. A sentence about the one inside Relay Max is written with SWITCHER, so it is told apart.
 */
export const FORBIDDEN_IN_SOURCE = new RegExp(`\\bOBS\\b|${FORBIDDEN.source}`);
/** "the ${SWITCHER}": an article before a name. */
export const ARTICLE = /\b(?:[Tt]he|[Aa]) \$?\{SWITCHER\}/;

export interface Said {
  text: string;
  line: number;
}

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}
const isNode = (v: unknown): v is Node => v !== null && typeof v === 'object' && typeof (v as Node).type === 'string';

const ASKS = new Set(['IS_MAX', 'max', 'relayMax']);
const ASKS_BY_CALL = new Set(['isMax', 'wordsAreMax']);

/** What a condition says about the product: true, it holds in Relay Max; false, in Relay Pro only; null, it doesn't ask. */
function asks(test: unknown): boolean | null {
  if (!isNode(test)) return null;
  if (test.type === 'Identifier') return ASKS.has(String(test.name)) ? true : null;
  if (test.type === 'CallExpression' && isNode(test.callee) && test.callee.type === 'Identifier') return ASKS_BY_CALL.has(String(test.callee.name)) ? true : null;
  if (test.type === 'UnaryExpression' && test.operator === '!') {
    const inner = asks(test.argument);
    return inner === null ? null : !inner;
  }
  if (test.type === 'LogicalExpression' && test.operator === '&&') {
    // "a && !IS_MAX" is never so in Relay Max; "a && IS_MAX" may still not be so there.
    return asks(test.left) === false || asks(test.right) === false ? false : null;
  }
  return null;
}

const LOG_CALLS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
/** `log.info(…)`, `this.log.warn(…)`, `services.log.error(…)`, `log[level](…)`. */
function logs(call: Node): boolean {
  const callee = call.callee;
  if (!isNode(callee) || callee.type !== 'MemberExpression' || !isNode(callee.object) || !isNode(callee.property)) return false;
  if (callee.computed !== true && !LOG_CALLS.has(String(callee.property.name))) return false;
  const on = callee.object;
  const name = on.type === 'MemberExpression' && isNode(on.property) ? on.property.name : on.name;
  return name === 'log' || name === 'logger';
}

const leaves = (n: unknown): boolean =>
  isNode(n) && (n.type === 'ReturnStatement' || n.type === 'ThrowStatement' || (n.type === 'BlockStatement' && Array.isArray(n.body) && leaves(n.body.at(-1))));

/** Every string Relay Max may say in this file. `proOnly`: the names of declarations that only Relay Pro uses. */
export function saidInMax(source: string, fileName: string, proOnly: readonly string[] = []): Said[] {
  const { program, errors } = parseSync(fileName, source);
  if (errors.length > 0) throw new Error(`${fileName}: ${errors[0]!.message}`);
  const out: Said[] = [];
  const lineAt = (offset: number): number => source.slice(0, offset).split('\n').length;
  const say = (n: Node, text: unknown): void => {
    if (typeof text === 'string' && /[A-Za-z]/.test(text)) out.push({ text: text.replace(/\s+/g, ' ').trim(), line: lineAt(n.start) });
  };
  const list = (nodes: unknown[]): void => {
    for (const n of nodes) {
      walk(n);
      if (isNode(n) && n.type === 'IfStatement' && asks(n.test) === true && leaves(n.consequent)) return;
    }
  };
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return list(v);
    if (!isNode(v)) return;
    switch (v.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'ImportExpression':
      case 'TSTypeAliasDeclaration':
      case 'TSInterfaceDeclaration':
      case 'TSTypeAnnotation':
      case 'TSTypeParameterInstantiation':
        return;
      case 'CallExpression':
        if (logs(v)) return;
        break;
      case 'ConditionalExpression':
      case 'IfStatement': {
        const max = asks(v.test);
        walk(v.test);
        if (max !== false) walk(v.consequent);
        if (max !== true) walk(v.alternate);
        return;
      }
      case 'LogicalExpression':
        walk(v.left);
        if (v.operator === '&&' && asks(v.left) === false) return;
        walk(v.right);
        return;
      case 'FunctionDeclaration':
      case 'VariableDeclarator':
        if (isNode(v.id) && proOnly.includes(String(v.id.name))) return;
        break;
      case 'Literal':
        return say(v, v.value);
      case 'TemplateLiteral': {
        // One sentence: what is filled in reads as "…".
        const quasis = v.quasis as { value: { cooked?: string } }[];
        say(v, quasis.map((q) => q.value.cooked ?? '').join('…'));
        return walk(v.expressions);
      }
      case 'JSXText':
        return say(v, v.value);
      default:
    }
    for (const [key, child] of Object.entries(v)) if (key !== 'type' && key !== 'start' && key !== 'end') walk(child);
  };
  walk(program);
  return out;
}
