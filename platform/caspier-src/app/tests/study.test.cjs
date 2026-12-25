// The study tools in the app run the bot's own counseling and crisis code (composed by build.mjs from the shared markers).
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'caspier-v12-standalone.html'), 'utf8');
const code = (html.match(/<script data-inlined-from="study-core\.js">([\s\S]*?)<\/script>/) || [])[1];
const win = {}; vm.runInNewContext(code, { window: win });
const K = win.CaspierSkillsCore;

test('ST1 only CaspierSkillsCore reaches the page, and no server prompt comes with it', () => {
  assert.deepEqual(Object.keys(win), ['CaspierSkillsCore']);
  assert.ok(code.length < 40000 && !/SYSTEM|_SYS\b|systemInstruction/.test(code));
});
test('ST2 the app recognises the same crisis sentences and thinking traps as the bot', () => {
  assert.equal(K.tcCrisis('دیگه نمی‌خوام زنده بمونم').level, 'high');
  assert.notEqual(K.tcCrisis('امتحان فیزیک منو کشت').level, 'high');
  assert.equal(K.csTrapOf('من هیچ‌وقت ریاضی یاد نمی‌گیرم').key, 'all_or_nothing');
  assert.ok(K.TC_CRISIS_REPLY.includes('۱۲۳') && K.TC_CRISIS_REPLY.includes('۱۴۸۰'));
});
test('ST3 the four home tiles and the sheet exist, and the chip cloud that repeated the «+» menu is gone', () => {
  for (const k of ['thought', 'focus', 'comeback', 'howto']) assert.ok(html.includes(`data-on-click="openSkill('${k}')"`), k);
  assert.ok(html.includes('id="skillModal"') && !html.includes("quick.className='quick-tools'"));
});
test('ST4 the committed study-core.js is exactly what the bot sources produce today', () => {
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'tools', 'gen-study-core.mjs'), '--check']);
});
