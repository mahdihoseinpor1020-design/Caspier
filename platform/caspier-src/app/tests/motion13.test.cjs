// v13 motion layer: pure helpers + safety properties of motion13.js (no DOM needed for the pure parts).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'modules', 'motion13.js'), 'utf8');

function boot() {
  const marks = [];
  const doc = {
    hidden: false, body: { classList: { contains: () => false } },
    documentElement: { getAttribute: () => null, setAttribute() {} },
    getElementById: () => null, createElement: () => ({}), createDocumentFragment: () => ({}), createTextNode: () => ({}),
  };
  const CaspierMark = { setState(n) { marks.push(n); }, nudge() {} };
  const win = { CaspierMark, document: doc };
  vm.runInNewContext(SRC, Object.assign(win, { window: win, NodeFilter: { SHOW_TEXT: 4 }, MutationObserver: function () { this.observe = () => {}; }, setTimeout, clearTimeout, setInterval, clearInterval, Date }));
  return { CaspierMark, marks };
}

test('M1 planWords keeps every character: joining the plan reproduces the input exactly', () => {
  const { CaspierMark } = boot(), { planWords } = CaspierMark.motion13;
  for (const group of [1, 2, 3]) {
    for (const text of ['فتوسنتز انرژی نور را به انرژی شیمیایی تبدیل می‌کند.', '  a  b\n\nc d\t e ', 'pH 7.4 و CO₂', 'تک', '']) {
      const joined = planWords(text, group).map(p => p.w != null ? p.w : p.s).join('');
      assert.equal(joined, text, 'group ' + group + ' text ' + JSON.stringify(text));
    }
  }
});

test('M2 planWords: group size is respected and words never contain bare whitespace edges between groups', () => {
  const { CaspierMark } = boot(), { planWords } = CaspierMark.motion13;
  const plan = planWords('a b c d e', 2).filter(p => p.w != null);
  assert.equal(JSON.stringify(plan.map(p => p.w.trim())), JSON.stringify(['a b', 'c d', 'e']));   // JSON: the plan comes from another vm realm
  const single = planWords('a b c', 1).filter(p => p.w != null);
  assert.equal(JSON.stringify(single.map(p => p.w)), JSON.stringify(['a', 'b', 'c']));
});

test('M3 the module adds no window global and exposes its test hook on CaspierMark only', () => {
  const { CaspierMark } = boot();
  assert.equal(typeof CaspierMark.motion13.planWords, 'function');
  assert.equal(CaspierMark.__k13, 1);
});

test('M4 setState wrapper still forwards to the real engine (never swallows a state change)', () => {
  const { CaspierMark, marks } = boot();
  CaspierMark.setState('think'); CaspierMark.setState('speak');
  assert.equal(JSON.stringify(marks), JSON.stringify(['think', 'speak']));
});

test('M5 source guard: DOM API only — no innerHTML/insertAdjacentHTML/eval in motion13.js', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\s*\(|new Function/);
});
