/* v12.6 action bus — replaces inline event-handler attributes (blocked by CSP) with data-on-<event>
   attributes interpreted by a tiny, closed grammar. No eval, no Function, no dynamic code.
   Grammar:  stmt := call ';'? | 'if' '(' cmp ('&&' cmp)* ')' (block | stmt) | block
             call := NAME '(' args ')' | 'event.preventDefault()' | 'event.stopPropagation()' | 'this.classList.toggle(' STR ')'
             args := (STR | NUM | null | true | false | this | event) % ','
   NAME must be in the build-generated ACTIONS allowlist and resolve to a global function. Anything else is rejected. */
(function (root) {
  'use strict';
  var ACTIONS = /*@actions*/[]/*@end*/;
  var allow = Object.create(null); ACTIONS.forEach(function (n) { allow[n] = 1; });
  var EVENTS = ['click', 'input', 'change', 'keydown', 'keyup'];
  var cache = new Map();

  function lex(src) {
    var t = [], i = 0, n = src.length, m;
    while (i < n) {
      var c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '"' || c === "'") {
        var q = c, s = ''; i++;
        while (i < n && src[i] !== q) { if (src[i] === '\\') { i++; var e = src[i]; s += e === 'n' ? '\n' : e; } else s += src[i]; i++; }
        if (src[i] !== q) throw new Error('unterminated string'); i++; t.push({ k: 'str', v: s }); continue;
      }
      if ((m = /^-?\d+(?:\.\d+)?/.exec(src.slice(i)))) { t.push({ k: 'num', v: +m[0] }); i += m[0].length; continue; }
      if ((m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i)))) { t.push({ k: 'id', v: m[0] }); i += m[0].length; continue; }
      if ((m = /^(===|!==|&&)/.exec(src.slice(i)))) { t.push({ k: 'p', v: m[0] }); i += m[0].length; continue; }
      if ('(){};,.'.indexOf(c) >= 0) { t.push({ k: 'p', v: c }); i++; continue; }
      throw new Error('bad char ' + c);
    }
    return t;
  }
  var EVPROPS = { key: 1, shiftKey: 1, ctrlKey: 1, metaKey: 1, altKey: 1 };
  function parse(src) {
    var t = lex(src), p = 0;
    function peek(v) { return t[p] && t[p].k === 'p' && t[p].v === v; }
    function eat(v) { if (!peek(v)) throw new Error('expected ' + v); p++; }
    function id() { if (!t[p] || t[p].k !== 'id') throw new Error('expected id'); return t[p++].v; }
    function val() {
      var x = t[p]; if (!x) throw new Error('eof');
      if (x.k === 'str' || x.k === 'num') { p++; return { lit: x.v }; }
      if (x.k === 'id') {
        if (x.v === 'null') { p++; return { lit: null }; } if (x.v === 'true') { p++; return { lit: true }; } if (x.v === 'false') { p++; return { lit: false }; }
        if (x.v === 'this') { p++; return { self: 1 }; }
        if (x.v === 'event') { p++; if (peek('.')) { p++; var pr = id(); if (!EVPROPS[pr]) throw new Error('event prop'); return { ev: pr }; } return { evt: 1 }; }
      }
      throw new Error('bad value');
    }
    function cmp() { var a = val(); if (t[p] && t[p].k === 'p' && (t[p].v === '===' || t[p].v === '!==')) { var op = t[p++].v, b = val(); return { op: op, a: a, b: b }; } return { op: 'T', a: a }; }
    function cond() { var l = [cmp()]; while (peek('&&')) { p++; l.push(cmp()); } return l; }
    function stmt() {
      if (peek(';')) { p++; return null; }
      if (peek('{')) { p++; var b = []; while (!peek('}')) { var s = stmt(); if (s) b.push(s); } p++; return { block: b }; }
      var name = id();
      if (name === 'if') { eat('('); var c = cond(); eat(')'); var body = stmt(); return { if: c, body: body }; }
      var path = [name]; while (peek('.')) { p++; path.push(id()); }
      eat('('); var args = []; if (!peek(')')) { args.push(val()); while (peek(',')) { p++; args.push(val()); } } eat(')'); if (peek(';')) p++;
      var key = path.join('.');
      if (key === 'event.preventDefault' || key === 'event.stopPropagation') return { ev: key.slice(6) };
      if (key === 'this.classList.toggle') { if (args.length !== 1 || args[0].lit === undefined || typeof args[0].lit !== 'string' || !/^[\w-]{1,40}$/.test(args[0].lit)) throw new Error('toggle'); return { toggle: args[0].lit }; }
      if (path.length !== 1 || !allow[name]) throw new Error('action not allowed: ' + key);
      return { call: name, args: args };
    }
    var out = []; while (p < t.length) { var s = stmt(); if (s) out.push(s); }
    return out;
  }
  function ev(el, e, v) {
    if (v.lit !== undefined) return v.lit; if (v.self) return el; if (v.evt) return e; if (v.ev) return e[v.ev]; return undefined;
  }
  function run(list, el, e) {
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (s.block) run(s.block, el, e);
      else if (s.if) { var ok = s.if.every(function (c) { var a = ev(el, e, c.a); if (c.op === 'T') return !!a; var b = ev(el, e, c.b); return c.op === '===' ? a === b : a !== b; }); if (ok) run([s.body], el, e); }
      else if (s.ev) e[s.ev]();
      else if (s.toggle) el.classList.toggle(s.toggle);
      else if (s.call) { var fn = root[s.call]; if (typeof fn !== 'function') { if (root.console) console.warn('[action-bus] missing action', s.call); continue; } fn.apply(root, s.args.map(function (a) { return ev(el, e, a); })); }
    }
  }
  function compile(text) {
    if (cache.has(text)) return cache.get(text);
    var prog = null;
    try { prog = parse(text); } catch (err) { if (root.console) console.error('[action-bus] rejected handler:', String(err.message).slice(0, 80)); }
    if (cache.size > 400) cache.clear(); cache.set(text, prog); return prog;
  }
  function onEvent(e) {
    var attr = 'data-on-' + e.type, el = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
    while (el && el !== root.document) {
      var txt = el.getAttribute && el.getAttribute(attr);
      if (txt) { var prog = compile(txt); if (prog) { try { run(prog, el, e); } catch (err) { if (root.console) console.error('[action-bus] handler failed:', err && err.message); } } if (e.cancelBubble) return; }
      el = el.parentElement;
    }
  }
  if (root.document && root.document.addEventListener) EVENTS.forEach(function (n) { root.document.addEventListener(n, onEvent, false); });
  var api = Object.freeze({ parse: parse, actions: Object.freeze(ACTIONS.slice()) });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CaspierActions = api;
})(typeof window !== 'undefined' ? window : globalThis);
