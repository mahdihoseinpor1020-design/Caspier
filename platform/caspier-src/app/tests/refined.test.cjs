const test=require('node:test'),assert=require('node:assert/strict');
const {load}=require('./harness.cjs');
function reason(){return load(['security.js','caspier-store.js','demo-backend.js','reasoning-plus.js']);}
test('arithmetic precedence, Persian digits, percentages and right-associative powers',()=>{
  const R=reason().CaspierReasoning;
  for(const [q,n] of [['۲+۳×۴',14],['(2+3)*4',20],['2^3^2',512],['-2^2',-4],['100*20%',20],['1e3/4',250]])
    assert.equal(R.calculate(q).value,n,q);
});
test('arithmetic rejects code, infinity, incomplete input, excessive depth and zero division',()=>{
  const R=reason().CaspierReasoning;
  ['alert(1)','2/0','2+','1e999','2(3)','('.repeat(30)+'1'+')'.repeat(30),'9^9^9'].forEach(q=>assert.throws(()=>R.calculate(q),q));
});
test('linear systems solve with residual verification and reject dependent equations',()=>{
  const R=reason().CaspierReasoning;
  assert.deepEqual([...R.solveLinear('x+y=5 و x-y=1').values],[3,2]);
  R.solveLinear('2x+3y-z=8; x-y+2z=4; 3x+y+z=11').values.forEach((v,i)=>assert.ok(Math.abs(v-[3,1,1][i])<1e-10));
  assert.throws(()=>R.solveLinear('x+y=3;2x+2y=6'));
  assert.throws(()=>R.solveLinear('x+y=3'));
  assert.throws(()=>R.solveLinear('x*x=4'));
});
test('authored biology retrieval and honest unsupported-domain replies',()=>{
  const R=reason().CaspierReasoning;
  const a=R.answer('انتقال فعال ثانویه را توضیح بده');assert.match(a.text,/شیب الکتروشیمیایی/);assert.match(a.text,/منبع/);
  const b=R.answer('اثبات قضیه پیچیده در توپولوژی');assert.match(b.text,/منبع کافی|منابع فعلی|بانک محدود/);
  assert.notEqual(R.answer('یک سوال پیچیده عمومی').text,R.answer('یک سوال پیچیده عمومی').text);
});
test('multi-action planner preserves input/result offsets and respects permissions',async()=>{
  const events=[],w=load(['security.js','caspier-store.js','agent.js'],{globals:{
    CaspierDeck:{open:(kind,text)=>{events.push(kind);return {ok:true,kind,text:'باز شد'};}},
    AgentEnv:{ui:{navigate:v=>{events.push(v);return {opened:v};}}}
  }});
  const a=await w.Agent.run('برو به پروفایل و بعد شمارنده باز کن');
  assert.equal(a.status,'completed');assert.deepEqual(events,['profile','counter']);
  const b=await w.Agent.run('شمارنده باز کن',{maxLevel:'L1'});assert.equal(b.status,'failed');
  const p=w.Agent.plan('برو به پروفایل و بعد فرمانی نامفهوم');assert.equal(p,null);
});
test('new surface tools remain sealed, with closed schemas',async()=>{
  const w=load(['security.js','caspier-store.js','agent.js']);
  assert.equal(w.Agent.tool('open_surface').run,undefined);
  assert.ok(w.Agent._validate(w.Agent.tool('open_surface').input,{kind:'script'}));
  assert.ok(w.Agent._validate(w.Agent.tool('open_surface').input,{kind:'note',html:'<b>x</b>'}));
  assert.equal(w.Agent.locked(),true);
});
test('storage writes that start failing retain the latest in-session data',()=>{
  const map=new Map();let failing=false;
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>{if(failing)throw new Error('quota');map.set(k,v);},removeItem:k=>map.delete(k)};
  const w=load(['security.js','caspier-store.js'],{globals:{localStorage:storage}});
  w.CaspierStore.save('quick-notes',[{text:'before'}]);failing=true;
  const result=w.CaspierStore.save('quick-notes',[{text:'after'}]);
  assert.equal(result.persisted,false);assert.equal(w.CaspierStore.load('quick-notes')[0].text,'after');
});
