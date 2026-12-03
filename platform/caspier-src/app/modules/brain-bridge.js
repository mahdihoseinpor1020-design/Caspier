
(function(){
'use strict';
var CTX={lastFun:null,lastFunText:null};
var NAME_KEY='coach_user_name';
function fa(n){return String(n).replace(/\d/g,function(d){return '۰۱۲۳۴۵۶۷۸۹'[d]})}
function md(t){
  var lines=KSafe.esc(t).split('\n'),out=[],inList=false;
  lines.forEach(function(l){
    l=l.replace(/\*\*(.+?)\*\*/g,'<b>$1</b>');
    var m=l.match(/^\s*(?:•|-|\*)\s+(.*)$/);
    if(m){if(!inList){out.push('<ul>');inList=true}out.push('<li>'+m[1]+'</li>');return}
    if(inList){out.push('</ul>');inList=false}
    if(l.trim())out.push('<div>'+l+'</div>');
  });
  if(inList)out.push('</ul>');
  return out.join('');
}
/* ---- tasks: a small persistent to-do the agent can manage ---- */
var Tasks=(function(){
  var KEY='tasks';
  function norm(raw){
    var out=[];
    if(!Array.isArray(raw))return out;
    raw.slice(0,100).forEach(function(x){
      if(!x||typeof x!=='object'||!KSafe.isUuid(x.id)||typeof x.d!=='boolean')return;
      var ks=Object.keys(x);if(ks.length!==3||ks.some(function(k){return k!=='id'&&k!=='t'&&k!=='d'}))return;
      var t=KSafe.text(x.t,140);if(!t)return;
      out.push({id:x.id,t:t,d:x.d});
    });
    return out;
  }
  function list(){return norm(CaspierStore.load(KEY))}
  function save(l){l=norm(l);if(JSON.stringify(l).length>64*1024)l=l.slice(0,50);CaspierStore.save(KEY,l);return l}
  return{list:list,
    add:function(t){var s=KSafe.text(t,140);var l=list();if(!s)return l;l.push({id:KSafe.uuid(),t:s,d:false});return save(l)},
    toggle:function(id){if(!KSafe.isUuid(id))return list();var l=list();l.forEach(function(x){if(x.id===id)x.d=!x.d});return save(l)},
    clearDone:function(){return save(list().filter(function(x){return !x.d}))}};
})();
Object.freeze(Tasks);
window.CaspierTasks=Tasks;
KSafe.on('task-toggle',function(el){
  Tasks.toggle(el.getAttribute('data-id'));
  el.classList.toggle('done');var cb=el.querySelector('input');if(cb)cb.checked=el.classList.contains('done');
});
function tasksHTML(){var l=Tasks.list();if(!l.length)return '<div class="brain-body">لیست کارهات خالیه. بگو «تسک اضافه کن: …»</div>';
  return '<div class="brain-tasks">'+l.map(function(x){return '<div class="brain-task'+(x.d?' done':'')+'" data-act="task-toggle" data-id="'+KSafe.esc(x.id)+'"><input type="checkbox" '+(x.d?'checked':'')+' tabindex="-1"><span>'+KSafe.esc(x.t)+'</span></div>'}).join('')+'</div>'}
var timerT=null;
function startTimer(min){
  /* the island owns the timer (persisted endAt, live countdown, pause/cancel);
     the old setTimeout+toast stays as the fallback if island.js is missing */
  if(window.CaspierIsland){clearTimeout(timerT);CaspierIsland.startTimer(min,'تایمر تمرکز');return}
  clearTimeout(timerT);timerT=setTimeout(function(){try{if(window.showToast)showToast('⏰ تایمر '+fa(min)+' دقیقه‌ای تموم شد!');else alert('تایمر تموم شد!')}catch(e){}},min*60000);}
function islandFlash(kind,t,sub){try{if(window.CaspierIsland)CaspierIsland.flash(kind,t,sub)}catch(e){}}
/* extra agent intents layered on top of the v4 brain */
function extra(text){
  if(window.CaspierIsland&&CaspierIsland.nl){var ic=CaspierIsland.nl(text);if(ic){var ix=CaspierIsland.exec(ic);if(ix){var tm=CaspierIsland.timer();
    return{kind:'text',cat:'app',title:'',body:ix.text,follow:tm?[tm.paused?'ادامه بده':'مکث','چقدر مونده؟','۵ دقیقه اضافه کن','لغو تایمر']:['تایمر ۲۵ دقیقه','پومودورو شروع کن','تایمر ۱۰ دقیقه']}}}}
  var t=(window.CaspierBrain?CaspierBrain.normalize(text):text);
  var m=text.match(/^(?:تسک|کار|یادداشت کار)\s*(?:جدید)?\s*(?:اضافه کن|بساز|بنویس)?\s*[:：]\s*(.+)$/)||text.match(/^(?:اضافه کن|یادم بنداز)\s*[:：]?\s*(.{2,140})$/);
  if(m){Tasks.add(m[1].trim());islandFlash('task','به کارهات اضافه شد',m[1].trim().slice(0,40));return{kind:'tasks',cat:'app',title:'به کارهات اضافه شد',body:'«'+m[1].trim()+'» ثبت شد ✅',follow:['تسک‌هام','برنامه‌ی امروزم چی باشه؟']}}
  if(/تسک ?هام|کارهام|لیست کار|تسک ها|تودو|to ?do/.test(t))return{kind:'tasks',cat:'app',title:'کارهای تو',body:'',follow:['پاک کردن انجام‌شده‌ها','تسک: مرور فتوسنتز']};
  if(/پاک کردن انجام ?شده/.test(t)){Tasks.clearDone();return{kind:'tasks',cat:'app',title:'مرتب شد',body:'انجام‌شده‌ها پاک شدن.',follow:[]}}
  if(/دستورات|چه کارهایی میتونی بکنی|کمک$|راهنما$/.test(t))return{kind:'text',cat:'app',title:'کارهایی که بلدم',body:'• توضیح ۱۴۶ موضوع (زیست، روش مطالعه، استرس…)\n• «ازم سوال بپرس» و «به چالش بکش»\n• «تایمر ۲۵ دقیقه» و «ساعت چنده»\n• «تسک: …» برای اضافه کردن کار، «تسک‌هام» برای دیدن\n• «برو به پیشرفت / پروفایل / تمرین»\n• حساب: «۲۰ درصد از ۱۵۰»',follow:['تسک‌هام','ازم سوال بپرس','تایمر ۲۵ دقیقه']};
  return null;
}
/* V5: the brain may only navigate to these views (same set as AgentEnv.ui.navigate). */
var NAV_VIEWS=Object.create(null);
['home','practice','coach','progress','profile','mistakeLab','exam'].forEach(function(v){NAV_VIEWS[v]=true});
function navTo(to){
  if(typeof to!=='string'||NAV_VIEWS[to]!==true)throw new Error('view not allowed');
  if(to==='mistakeLab'){openMistakeLab();return}
  if(to==='exam'){tryExamSim();return}
  goto(to);
}
var BRAIN_STR=function(v,max){return v==null?'':String(v).slice(0,max||2000)};
/* V6 audit of CaspierBrain.respond(): every field is coerced to a bounded string/array here and
   escaped AT THE SINK (KSafe.esc / md()); action.to is allowlisted, action.name is KSafe.text. */
function auditBrain(r){
  var o={kind:BRAIN_STR(r.kind,24),cat:BRAIN_STR(r.cat,40),title:BRAIN_STR(r.title,200),body:BRAIN_STR(r.body,6000),
    big:r.big==null?'':BRAIN_STR(r.big,60),sub:BRAIN_STR(r.sub,60),topic:BRAIN_STR(r.topic,60),fun:r.fun,funText:r.funText,
    minutes:KSafe.num(r.minutes,1,600,25),mode:BRAIN_STR(r.mode,24)};
  o.follow=(Array.isArray(r.follow)?r.follow:[]).filter(function(x){return typeof x==='string'&&x.length<=120}).slice(0,6);
  if(r.action&&typeof r.action==='object'){var a=r.action;
    o.action={type:BRAIN_STR(a.type,24),label:KSafe.text(a.label,40),name:KSafe.text(a.name,40),mode:BRAIN_STR(a.mode,24),auto:a.auto===true,
      to:(typeof a.to==='string'&&NAV_VIEWS[a.to]===true)?a.to:''};
  }
  return o;
}
function brainAnswerOne(text){
  var r=extra(text);
  if(!r&&window.CaspierBrain){CTX.name=KSafe.text(CaspierStore.kv.getItem(NAME_KEY),40)||null;r=CaspierBrain.respond(text,CTX);}
  if(!r)return null;
  r=auditBrain(r);var run=null;
  if(r.fun){CTX.lastFun=r.fun;CTX.lastFunText=r.funText}
  var act='';
  if(r.kind==='timer'){startTimer(r.minutes||25)}
  if(r.action){var a=r.action;
    if(a.type==='setName'){var nm=KSafe.text(a.name,40);if(nm){CaspierStore.kv.setItem(NAME_KEY,nm);try{USER_NAME=nm}catch(_){}}}
    if(a.type==='nav'&&a.to){act=a.label||'باز کن';var to=a.to;run=function(){try{navTo(to);islandFlash('success','باز شد',a.label||to)}catch(e){islandFlash('error','باز نشد')}};if(a.auto)setTimeout(run,500)}
    if(a.type==='practice'){act=a.label||'شروع';run=function(){try{a.mode==='mistakes'&&window.openMistakeLab?openMistakeLab():startSmartSession();islandFlash('success',a.mode==='mistakes'?'آزمایشگاه اشتباهات باز شد':'تمرین شروع شد')}catch(e){islandFlash('error','شروع نشد')}}}
  }
  if(r.kind==='quiz'){act='شروع سوال';var tp=r.topic;r.body=r.body||'یه سوال واقعی از بانک سوال برات میارم.';run=function(){try{startSmartSession(window.CaspierData&&CaspierData.topics&&CaspierData.topics.indexOf(tp)>=0?tp:null);islandFlash('success','تمرین شروع شد',tp||'')}catch(e){islandFlash('error','شروع نشد')}}}
  if(r.kind==='stats'){var H=window.HOME&&HOME.stats;r.body=H?('دقت کلی: **'+(H.accuracy==null?'—':fa(H.accuracy)+'٪')+'**'):'هنوز آمار کافی نیست. چند سوال بزن.';}
  var cat=(r.cat&&window.CaspierBrain&&Object.prototype.hasOwnProperty.call(CaspierBrain.categories,r.cat))?String(CaspierBrain.categories[r.cat]):'';
  var html='<div class="brain-card brain-reveal">'+(cat?'<div class="brain-cat">'+KSafe.esc(cat)+'</div>':'')+(r.title?'<div class="brain-title">'+KSafe.esc(r.title)+'</div>':'')
    +(r.big?'<div class="brain-big">'+KSafe.esc(r.sub||'')+' '+KSafe.esc(r.big)+'</div>':'')+'<div class="brain-body">'+md(r.body||'')+'</div>'
    +(r.kind==='tasks'?tasksHTML():'')+(act?'<div class="brain-act"><button class="btn btn-primary" type="button" data-brain-act>'+KSafe.esc(act)+'</button></div>':'')+'</div>';
  return{html:html,follow:r.follow||[],run:run,kind:r.kind};
}

/* ---- conversational layer: multi-part questions, no repeated openers, repeat-question awareness ---- */
var LEADS={
  explain:['بذار ساده بگم.','سؤال خوبیه، این‌طوری نگاهش کن:','قدم‌به‌قدم می‌ریم جلو.','این یکی رو خیلی‌ها قاطی می‌کنن، پس دقیق بگم:','اول ایده‌ی اصلی، بعد جزئیات:'],
  generic:['باشه، ببین.','خب، این‌جوریه:','بریم سراغش.','کوتاه و به‌دردبخور بگم:','یه نگاه سریع بندازیم:']
};
var lastLead=[],seenQ=Object.create(null);
function pickLead(k){var arr=LEADS[k]||LEADS.generic,i,n=0;do{i=(Math.random()*arr.length)|0}while((lastLead.indexOf(arr[i])>=0)&&++n<8);
  lastLead.push(arr[i]);if(lastLead.length>4)lastLead.shift();return arr[i]}
function withLead(a,text){
  if(!a||a.kind==='fallback'||a.kind==='tasks'||a.kind==='timer')return a;
  var key=String(text).replace(/\s+/g,' ').trim().slice(0,120);seenQ[key]=(seenQ[key]||0)+1;
  var lead='';
  if(seenQ[key]>1)lead=['دوباره می‌پرسی؟ مشکلی نیست؛ این بار خلاصه‌تر:','این رو قبلاً گفتم، ولی یه بار دیگه مرورش کنیم:'][seenQ[key]%2];
  else if(Math.random()<0.55&&a.html&&a.html.length>220)lead=pickLead(/چرا|چطور|چی(ه| هست)|توضیح|تفاوت|فرق/.test(text)?'explain':'generic');
  if(lead)a.html='<div class="brain-lead">'+KSafe.esc(lead)+'</div>'+a.html;
  return a;
}
function splitParts(text){
  var t=String(text||'').trim();if(t.length<24||t.length>600)return [t];
  var parts=t.split(/[؟?]+\s*|\s+(?:و بعدش|بعدش|بعد از اون|همچنین|ضمناً|ضمنا|یه چیز دیگه|و یه سوال دیگه)\s+/).map(function(x){return x.trim()}).filter(function(x){return x.length>=8});
  return parts.length>=2&&parts.length<=3?parts:[t];
}
function brainAnswer(text){
  var parts=splitParts(text);
  if(parts.length>1){
    var outs=parts.map(function(p){return brainAnswerOne(p)}).filter(function(a){return a&&a.kind!=='fallback'});
    if(outs.length>=2){
      var follow=[],seen=Object.create(null),run=null;
      outs.forEach(function(a){(a.follow||[]).forEach(function(f){if(!seen[f]&&follow.length<6){seen[f]=1;follow.push(f)}});if(!run&&a.run)run=a.run});
      return{html:'<div class="brain-lead">چند تا سؤال داشتی؛ یکی‌یکی جواب می‌دم.</div>'+outs.map(function(a,i){return '<div class="brain-part"><div class="brain-partno">'+KSafe.esc(fa(i+1))+'</div>'+a.html+'</div>'}).join(''),follow:follow,run:run,kind:'multi'};
    }
  }
  return withLead(brainAnswerOne(text),text);
}
window.CaspierBrainUI={answer:brainAnswer};
function presence(s){try{if(window.CaspierMark){CaspierMark.setState(s);var o=document.getElementById('apOrb');if(o&&o.__csInst)o.__csInst.setState(s)}}catch(e){}}
window.caspierPresence=presence;
/* ---- popup chat ---- */
window.openAskPop=function(q){if(q&&window.CaspierData&&CaspierData.mode==='online'&&typeof askCoach==='function'){goto('coach');setTimeout(function(){askCoach('ask',String(q).trim())},60);return}var p=document.getElementById('askPop');p.classList.add('open');if(window.mountCsHosts)mountCsHosts(p);presence('listen');var i=document.getElementById('apInput');setTimeout(function(){i.focus()},60);if(q)apSend(q)};
window.closeAskPop=function(){document.getElementById('askPop').classList.remove('open');presence('idle')};
window.apSend=function(q){var i=document.getElementById('apInput');var text=(q||i.value).trim();if(!text)return;i.value='';
  /* ONLINE: the quick-ask goes to the same server coach as the chat (real progress, real limits) — never to the canned on-device answers */
  if(window.CaspierData&&CaspierData.mode==='online'&&typeof askCoach==='function'){closeAskPop();goto('coach');setTimeout(function(){askCoach('ask',text)},60);return}

  var card=document.getElementById('apCard');card.classList.remove('show');document.getElementById('apQ').textContent=text;presence('think');
  setTimeout(function(){var __ag=(window.Agent&&window.Agent.run)?Promise.resolve().then(function(){return window.Agent.run(text)}).catch(function(){return null}):Promise.resolve(null);
  __ag.then(function(res){if(res&&res.text){card.innerHTML='<div class="brain-card"><div class="brain-body">'+KSafe.esc(String(res.text)).replace(/\n/g,'<br>')+'</div></div><div class="msg-actions" style="margin-top:10px"><div class="action-chip" data-cont>ادامه در گفتگو ←</div></div>';
    var c3=card.querySelector('[data-cont]');if(c3)c3.onclick=function(){closeAskPop();goto('coach')};requestAnimationFrame(function(){card.classList.add('show')});presence('speak');setTimeout(function(){presence('listen')},2600);return}
    legacy()});
  function legacy(){var a=brainAnswer(text);var html,follow;
    if(a&&a.kind!=='fallback'){html=a.html;follow=a.follow}else if(window.LocalAI){html=null}
    var finish=function(h,f,run){card.innerHTML=h+'<div class="msg-actions" style="margin-top:10px">'+(f||[]).map(function(x){return '<div class="action-chip" data-f="'+KSafe.esc(x)+'">'+KSafe.esc(x)+'</div>'}).join('')+'<div class="action-chip" data-cont>ادامه در گفتگو ←</div></div>';
      card.querySelectorAll('[data-f]').forEach(function(c){c.onclick=function(){apSend(c.getAttribute('data-f'))}});
      var c2=card.querySelector('[data-cont]');c2.onclick=function(){closeAskPop();goto('coach');setTimeout(function(){askCoach('ask',text)},80)};
      var b=card.querySelector('[data-brain-act]');if(b&&run)b.onclick=function(){closeAskPop();run()};
      requestAnimationFrame(function(){card.classList.add('show')});presence('speak');setTimeout(function(){presence('listen')},2600)};
    /* «منظورت کدومه؟» is the brain guessing: ask the web first, keep the guess as the fallback */
    if(a&&a.kind==='suggest'&&window.Agent&&Agent.askOnline){
      return Agent.askOnline(text).then(function(on){
        if(on&&on.ok)finish('<div class="brain-card"><div class="brain-body">'+md(on.text)+'</div><div class="msg-src">'+KSafe.esc(on.label)+'</div></div>',coachFollowUps('unknown'));
        else finish(a.html+(on&&on.note?'<div class="msg-note">'+KSafe.esc(on.note)+'</div>':''),a.follow,a.run)},
        function(){finish(a.html,a.follow,a.run)});
    }
    if(html)finish(html,follow,a.run);
    else LocalAI.answerAsync(text).then(function(o){
      var local=function(){finish('<div class="brain-card"><div class="brain-body">'+md(o.text)+'</div></div>',coachFollowUps(o.intent,o.topic))};
      /* nobody inside Caspier knows: ask the web; the answer carries the «از اینترنت» label */
      if(o.intent==='unknown'&&window.Agent&&Agent.askOnline){
        return Agent.askOnline(text).then(function(on){
          if(on&&on.ok)finish('<div class="brain-card"><div class="brain-body">'+md(on.text)+'</div><div class="msg-src">'+KSafe.esc(on.label)+'</div></div>',coachFollowUps('unknown'));
          else if(on&&on.note)finish('<div class="brain-card"><div class="brain-body">'+md(o.text+'\n\n'+on.note)+'</div></div>',coachFollowUps(o.intent,o.topic));
          else local()},local)}
      local()}).catch(function(){finish(a?a.html:'<div>الان نتونستم جواب بدم.</div>',a?a.follow:[])});
  }},380)};
document.addEventListener('keydown',function(ev){var tg=ev.target&&ev.target.tagName;if(ev.key==='/'&&tg!=='INPUT'&&tg!=='TEXTAREA'&&!ev.target.isContentEditable){ev.preventDefault();openAskPop()}if(ev.key==='Escape'){var p=document.getElementById('askPop');if(p&&p.classList.contains('open'))closeAskPop()}});
document.getElementById('askPop').addEventListener('click',function(ev){if(ev.target.id==='askPop')closeAskPop()});
})();
