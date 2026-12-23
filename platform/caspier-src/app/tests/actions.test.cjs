// Every function a button calls from data-on-* must be on the action bus allow list of the built page: a missing one is a
// button that silently does nothing (this happened to «شروع اشتراک»: the call after a quoted argument was cut off).
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const APP = path.join(__dirname, '..');

test('AC1 every call in every data-on handler of the built page is allow-listed', () => {
  const html = fs.readFileSync(path.join(APP, '..', 'caspier-v12-standalone.html'), 'utf8');
  const lists = [...html.matchAll(/\["[A-Za-z_$][\w$]*"(?:,"[A-Za-z_$][\w$]*")+\]/g)].map((m) => JSON.parse(m[0])).filter((a) => a.includes('closeSheet'));
  assert.equal(lists.length >= 1, true, 'allow list found');
  const allowed = new Set(lists[0]);
  const tpl = fs.readFileSync(path.join(APP, 'index.template.html'), 'utf8');
  const missing = [];
  for (const m of tpl.matchAll(/data-on-[a-z]+="([^"]*)"/g)) {
    const body = m[1].replace(/'(?:\\.|[^'])*'/g, "''");
    for (const c of body.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) if (!['if', 'event', 'this'].includes(c[1]) && !allowed.has(c[1])) missing.push(c[1]);
  }
  assert.deepEqual([...new Set(missing)], []);
});
