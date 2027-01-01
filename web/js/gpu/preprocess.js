// Evaluate integer #if expressions without executing shader text as JavaScript.
const operators = {
  '||': (a,b) => +!!(a || b), '&&': (a,b) => +!!(a && b), '|': (a,b) => a|b, '^': (a,b) => a^b,
  '&': (a,b) => a&b, '==': (a,b) => +(a===b), '!=': (a,b) => +(a!==b),
  '<': (a,b) => +(a<b), '>': (a,b) => +(a>b), '<=': (a,b) => +(a<=b), '>=': (a,b) => +(a>=b),
  '<<': (a,b) => a<<b, '>>': (a,b) => a>>b, '+': (a,b) => a+b, '-': (a,b) => a-b,
  '*': (a,b) => a*b, '/': (a,b) => Math.trunc(a/b), '%': (a,b) => a%b
};
const levels = ['||','&&','|','^','&','== !=','< > <= >=','<< >>','+ -','* / %'];
export function integer(expr) {
  const tokens = expr.match(/0x[\da-f]+|\w+|&&|\|\||==|!=|[<>]=|<<|>>|\S/gi) || [];
  let pos = 0;
  function parse(min) {
    const t = tokens[pos++];
    let a;
    if (t === '(') {
      a = parse(0);
      if (tokens[pos++] !== ')') throw Error(expr);
    } else if (['!', '~', '+', '-'].includes(t)) {
      const b = parse(10);
      a = t === '!' ? +!b : t === '~' ? ~b : t === '-' ? -b : b;
    } else if (t && /^\w/.test(t)) a = (/^0[0-7]+u?$/i.test(t) ? parseInt(t, 8) : Number(t.replace(/u$/i, '')) || 0) | 0;
    else throw Error('preprocessor expression ' + expr);
    while (pos < tokens.length) {
      const op = tokens[pos], p = levels.findIndex(s => s.split(' ').includes(op));
      if (p < min) break;
      pos++;
      a = operators[op](a, parse(p + 1));
      if (!Number.isFinite(a)) throw Error('preprocessor division by zero: ' + expr);
    }
    return a;
  }
  const n = parse(0);
  if (pos !== tokens.length) throw Error('preprocessor expression ' + expr);
  return n;
}

// The arguments of a macro call whose '(' is before i: [the arguments, the index after the ')'], or null without its end.
function callArgs(s, i) {
  const args = []; let depth = 1, from = i;
  for (; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && !--depth) return [[...args, s.slice(from, i)], i + 1];
    else if (s[i] === ',' && depth === 1) { args.push(s.slice(from, i)); from = i + 1; }
  }
  return null;
}

/** Comments, conditions and macros done, both kinds: no directive is left but #error, which the compiler then reports. */
export function preprocess(src) {
  // name -> { body, params: null for a plain macro }
  const macros = new Map([['GL_ES','1'], ['__VERSION__','300'], ['GL_FRAGMENT_PRECISION_HIGH','1']].map(([n, body]) => [n, {body, params:null}]));
  const stack = [];
  let active = true;
  // (hidden: the macros being expanded, which their own text does not call again)
  function expand(s, hidden = []) {
    const word = /(?<!\w|(?<!\w)\d+\.)[A-Za-z_]\w*/g;
    let out = '', at = 0;
    for (let m; (m = word.exec(s));) {
      let macro = macros.get(m[0]), name = m[0], end = word.lastIndex;
      if (!macro || hidden.includes(name)) continue;
      const open = () => { const k = s.slice(end).search(/\S/); return k >= 0 && s[end + k] === '(' ? end + k + 1 : 0; };
      let text = null, hide = [...hidden, name];
      if (!macro.params) {
        text = expand(macro.body, hide);
        const alias = text.trim(), to = macros.get(alias);       // (another name for a macro with arguments, which stand here)
        if (to?.params && !hide.includes(alias) && open()) { macro = to; name = alias; hide = [...hide, alias]; }
      }
      if (macro.params) {
        const from = open(), call = from && callArgs(s, from);
        if (!from) continue;
        if (!call) throw Error('macro call without its end: ' + name);
        const args = call[0].map(a => expand(a, hidden).trim());
        if (args.length !== macro.params.length && !(macro.params.length === 0 && args.length === 1 && !args[0])) throw Error('macro ' + name + ' takes ' + macro.params.length + ' arguments');
        text = expand(macro.body.replace(/(?<!\w|(?<!\w)\d+\.)[A-Za-z_]\w*/g, n => { const i = macro.params.indexOf(n); return i < 0 ? n : args[i]; }), hide);
        end = call[1];
      }
      out += s.slice(at, m.index) + text;
      word.lastIndex = at = end;
    }
    return out + s.slice(at);
  }
  function test(s) {
    return !!integer(expand(s.replace(/\bdefined\s*(?:\(\s*(\w+)\s*\)|(\w+))/g, (_,a,b) => +macros.has(a || b))));
  }
  // lines are joined before comments are taken out, and both before a directive is read
  const lines = src.replace(/\\\r?\n/g,'').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, c => c.replace(/[^\n]+/g,' ')).split('\n');
  const result = [];
  let code = [];                                    // (the lines since the last directive, as a call may go over several)
  const flush = () => { if (code.length) result.push(expand(code.join('\n'))); code = []; };
  for (const line of lines) {
    const m = line.match(/^\s*#\s*(\w*)\s*(.*)/);
    if (!m) { code.push(active ? line : ''); continue; }
    flush();
    const [,op,arg] = m, name = arg.match(/^\w+/)?.[0], top = stack.at(-1);
    let keep = '';
    if (['if','ifdef','ifndef'].includes(op)) {
      const parent = active;
      active = parent && (op === 'if' ? test(arg) : macros.has(name) === (op === 'ifdef'));
      stack.push({parent, taken:active});
    } else if (['elif','else','endif'].includes(op) && !top) throw Error('#' + op + ' without #if');
    else if (op === 'elif' || op === 'else') {
      active = top.parent && !top.taken && (op === 'else' || test(arg));
      top.taken ||= active;
    } else if (op === 'endif') active = stack.pop().parent;
    else if (active && op === 'define') {
      if (!name) throw Error('#define without a name');
      const rest = arg.slice(name.length), args = rest.match(/^\(([^)]*)\)/);
      if (rest[0] === '(' && !args) throw Error('#define ' + name);
      macros.set(name, args ? {params:args[1].split(',').map(a => a.trim()).filter(Boolean), body:rest.slice(args[0].length).trim()} : {params:null, body:rest.trim()});
    } else if (active && op === 'undef') macros.delete(name);
    else if (active && op && !['version','extension','pragma','line'].includes(op)) keep = line;
    result.push(keep);
  }
  flush();
  if (stack.length) throw Error('missing #endif');
  return result.join('\n').replace(/\bprecision\s+\w+\s+\w+\s*;/g,'').replace(/\binvariant\s+gl_Position\s*;/g,'').replace(/\binvariant\s+/g,'');
}
