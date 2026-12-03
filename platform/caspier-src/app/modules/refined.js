/* Caspier v11: evidence atlas, persistent profile and small useful live tools.
   User strings are plain data, escaped at the one HTML boundary. No network. */
(function(root){
  'use strict';
  var D=root.document, K=root.KSafe, Store=root.CaspierStore;
  var deck=null, breathTick=null, profile=Store.load('profile') || {};
  var notes=Store.load('quick-notes');
  notes=Array.isArray(notes) ? notes.slice(0,50).map(function(n){return {text:K.text(n.text,2000),at:K.num(n.at,0,1e15,0)};}) : [];
  var fa=function(n){return String(n).replace(/\d/g,function(d){return '۰۱۲۳۴۵۶۷۸۹'[d];});};
  var esc=K.esc;
  function chip(action,label,main){
    return '<button type="button" class="isl-chip'+(main?' isl-chip-go':'')+'" data-deck="'+action+'">'+esc(label)+'</button>';
  }
  var titles={breathing:'یک دقیقه مکث',counter:'شمارنده‌ی تمرین',note:'یادداشت سریع',checklist:'مسیر این جلسه',recap:'کارنامه‌ی یادگیری',route:'قدم بعدی'};
  function markup(v){
    var h='<div class="deck-head"><span class="deck-label">'+esc(v.title)+'</span><button type="button" class="deck-close" data-deck="close" aria-label="بستن ابزار">×</button></div>';
    if(v.kind==='breathing') {
      h+='<div class="deck-breath"><div class="breath-orbit" aria-hidden="true"><i class="bo-halo"></i><i class="bo-ring"></i><i class="bo-flower"><i class="bp"></i><i class="bp"></i><i class="bp"></i><i class="bp"></i><i class="bp"></i><i class="bp"></i></i><i class="bo-core"></i></div><div class="breath-copy"><strong data-breath-phase>دم آرام</strong><span>بدون فشار، با ریتم راحت خودت</span></div></div>';
      h+='<div class="deck-caption"><span data-breath-left>۶۰</span> ثانیه · دم ۴، بازدم ۶</div><div class="isl-chips">'+chip('breath-pause','مکث',true)+chip('close','پایان')+'</div>';
    } else if(v.kind==='counter') {
      h+='<div class="deck-counter"><button type="button" data-deck="minus" aria-label="یکی کم کن">−</button><strong data-count>'+fa(deck.count)+'</strong><button type="button" data-deck="plus" aria-label="یکی اضافه کن">+</button></div><div class="deck-caption">هر بار که یک تمرین تمام شد، یکی اضافه کن.</div>';
      h+='<div class="isl-chips">'+chip('reset','از صفر')+chip('close','تمام شد',true)+'</div>';
    } else if(v.kind==='note') {
      h+='<label class="deck-caption" for="deckNote">فکر مهمت رو نگه دار</label><textarea id="deckNote" class="deck-note" maxlength="2000" rows="3" placeholder="اینجا بنویس…">'+esc(v.text||'')+'</textarea><div class="isl-chips">'+chip('save-note','ذخیره یادداشت',true)+chip('close','بستن')+'</div>';
    } else if(v.kind==='checklist') {
      h+='<div class="deck-checklist">'+deck.items.map(function(s,i){return '<label><input type="checkbox" data-deck-check="'+i+'"'+(s.done?' checked':'')+'><span>'+esc(s.text)+'</span></label>';}).join('')+'</div><div class="deck-caption" data-check-status>۰ از '+fa(deck.items.length)+' انجام شده</div>';
      h+='<div class="isl-chips">'+chip('practice','شروع تمرین',true)+chip('close','بستن')+'</div>';
    } else if(v.kind==='recap') {
      var s=root.CaspierData.state, total=s.attempts||0;
      h+='<div class="deck-recap"><div><strong>'+fa(total?Math.round(s.correct/total*100):0)+'٪</strong><span>دقت ثبت‌شده</span></div><div><strong>'+fa(total)+'</strong><span>پاسخ</span></div><div><strong>'+fa(s.studyMinutes||0)+'</strong><span>دقیقه</span></div></div><div class="deck-caption">شامل داده‌های اولیه‌ی نمایشی و تمرین‌های ثبت‌شده در این دستگاه.</div><div class="isl-chips">'+chip('progress','باز کردن نقشه',true)+chip('close','بستن')+'</div>';
    } else {
      h+='<div class="deck-route"><span class="route-node">↗</span><div><strong>'+esc(deck.topic||'تمرین تطبیقی')+'</strong><p>یک قدم مشخص، متناسب با پاسخ‌های خودت.</p></div></div><div class="isl-chips">'+chip('practice','شروع همین مبحث',true)+chip('close','بعداً')+'</div>';
    }
    return h;
  }
  function stopBreath(){clearInterval(breathTick);breathTick=null;}
  /* Breathing clock. The visual cycle is a pure-CSS (compositor) animation of 10 s: 0–40 % inhale (4 s), 40–100 % exhale (6 s).
     The clock below is only the *text* and the countdown, driven by real elapsed time (not by counting timer ticks, which drift),
     excluding pauses and hidden-tab time. Every time the two could disagree (start, tab visible again, re-render) the CSS cycle is
     restarted at the exact phase with a negative animation-delay, so the words always change on the beat of the motion. */
  var B_IN=4000, B_CYCLE=10000, B_TOTAL=60000, B_PRE=700;
  function breathEls(){return {B:D.querySelector('.deck-breath'),O:D.querySelector('.breath-orbit'),ph:D.querySelector('[data-breath-phase]'),left:D.querySelector('[data-breath-left]')};}
  function breathSeek(e){
    e=e||breathEls(); if(!e.O||!e.B||!deck) return false;
    var t=deck.t;
    e.B.style.setProperty('--bt',(t<0?-t:-(t%B_CYCLE))+'ms');
    e.O.classList.remove('bo-run'); void e.O.offsetWidth; e.O.classList.add('bo-run');
    e.B.classList.toggle('is-paused',!!deck.paused);
    return true;
  }
  function breathWord(ph,txt){
    if(!ph||ph.textContent===txt) return;
    ph.textContent=txt; ph.classList.remove('bw-in'); void ph.offsetWidth; ph.classList.add('bw-in');
  }
  function startBreath(){
    deck.t=-B_PRE; deck.last=root.performance.now(); deck.wasHidden=false; deck.seeked=false;
    breathTick=setInterval(function(){
      if(!deck || deck.kind!=='breathing') return;
      var now=root.performance.now(), dt=now-deck.last; deck.last=now;
      if(D.hidden){deck.wasHidden=true;return;}
      var e=breathEls(); if(!e.O) return;
      if(!deck.seeked || deck.wasHidden || (!e.O.classList.contains('bo-run') && deck.t<B_TOTAL)){
        deck.wasHidden=false; deck.seeked=breathSeek(e); return;
      }
      if(deck.paused) return;
      deck.t+=Math.min(dt,250);
      var t=Math.max(0,deck.t), out=(t%B_CYCLE)>=B_IN;
      deck.seconds=Math.floor(t/1000);
      breathWord(e.ph,out?'بازدم آرام':'دم آرام');
      e.O.classList.toggle('exhale',out);
      if(e.left){var l=fa(Math.max(0,60-deck.seconds)); if(e.left.textContent!==l) e.left.textContent=l;}
      if(t>=B_TOTAL){
        /* 60 s is exactly 6 whole cycles: the flower is back at its rest pose, so dropping the animation causes no jump */
        stopBreath(); e.O.classList.remove('bo-run'); e.B.classList.add('is-done'); breathWord(e.ph,'مکث تمام شد');
      }
    },100);
  }
  function open(kind,text){
    if(!titles[kind]) throw new Error('unknown surface');
    stopBreath();
    var m=root.CaspierData && root.CaspierData.state.mastery || {};
    var weakest=Object.keys(m).sort(function(a,b){return m[a]-m[b];})[0]||null;
    deck={kind:kind,count:0,seconds:0,paused:false,topic:weakest,
      items:[{text:'یک مفهوم را مرور کن',done:false},{text:'سه سؤال با دقت پاسخ بده',done:false},{text:'اشتباه‌ها را در یک جمله یادداشت کن',done:false}]};
    root.CaspierIsland.surface(kind,titles[kind],{text:K.text(text||'',2000)});
    if(kind==='breathing') startBreath();
    return {ok:true,text:titles[kind]+' در اکشن‌بار باز شد.',kind:kind};
  }
  D.addEventListener('click',function(e){
    var b=e.target.closest('[data-deck]'); if(!b)return;
    var a=b.dataset.deck;
    if(a==='close'){stopBreath();deck=null;root.CaspierIsland.hide();return;}
    if(!deck)return;
    if(a==='breath-pause'){deck.paused=!deck.paused;b.textContent=deck.paused?'ادامه':'مکث';var bb=D.querySelector('.deck-breath');if(bb)bb.classList.toggle('is-paused',deck.paused);}
    if(a==='plus'||a==='minus'||a==='reset'){
      deck.count=a==='reset'?0:Math.max(0,Math.min(99999,deck.count+(a==='plus'?1:-1)));
      var n=D.querySelector('[data-count]');if(n){n.textContent=fa(deck.count);n.classList.remove('count-arrive');void n.offsetWidth;n.classList.add('count-arrive');}
    }
    if(a==='save-note'){
      var txt=K.text(D.getElementById('deckNote').value,2000).trim();
      if(!txt)return;
      notes.unshift({text:txt,at:Date.now()});notes=notes.slice(0,50);
      var saved=Store.save('quick-notes',notes);
      b.textContent=saved.ok?'ذخیره شد ✓':'ذخیره نشد، دوباره امتحان کن';
      if(saved.ok) renderNotes();
    }
    if(a==='progress'){stopBreath();root.CaspierIsland.hide();root.goto('progress');}
    if(a==='practice'){stopBreath();root.CaspierIsland.hide();root.startSmartSession(deck.topic);}
  });
  D.addEventListener('change',function(e){
    if(!e.target.hasAttribute('data-deck-check')||!deck)return;
    var i=+e.target.dataset.deckCheck;if(!deck.items[i])return;deck.items[i].done=e.target.checked;
    var n=D.querySelector('[data-check-status]');if(n)n.textContent=fa(deck.items.filter(function(s){return s.done;}).length)+' از '+fa(deck.items.length)+' انجام شده';
  });
  root.addEventListener('caspier:activity-layout',function(e){if(e.detail.state==='hidden'){stopBreath();deck=null;}});
  root.CaspierDeck=Object.freeze({open:open,markup:markup,notes:function(){return notes.slice();}});

  /* Avatar: decoded then resized into our own canvas; never save SVG/URLs. */
  function validAvatar(s){return typeof s==='string' && s.length<180000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s);}
  profile={avatar:validAvatar(profile.avatar)?profile.avatar:null,bio:K.text(profile.bio||'',120)};
  function paintAvatar(){
    ['profileInitial','avatarBtn'].forEach(function(id){
      var n=D.getElementById(id);if(!n)return;
      if(profile.avatar){var img=D.createElement('img');img.src=profile.avatar;img.alt='عکس پروفایل';img.setAttribute('data-noinvert','');n.replaceChildren(img);}
      else n.textContent=(typeof USER_NAME!=='undefined'?USER_NAME:'؟').charAt(0);
    });
    var bio=D.getElementById('profileBio');if(bio && D.activeElement!==bio)bio.value=profile.bio;
  }
  function notify(t){if(root.showToast)root.showToast(t,2400);}
  async function avatarFile(file){
    if(!file||!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>6*1024*1024){notify('عکس JPG، PNG یا WebP تا ۶ مگابایت انتخاب کن.');return;}
    var url=URL.createObjectURL(file);
    try {
      var img=new Image();img.src=url;await img.decode();
      if(img.width*img.height>32e6)throw new Error('large');
      var canvas=D.createElement('canvas');canvas.width=canvas.height=192;
      var ctx=canvas.getContext('2d'),size=Math.min(img.width,img.height);
      ctx.fillStyle='#f2f5f5';ctx.fillRect(0,0,192,192);ctx.drawImage(img,(img.width-size)/2,(img.height-size)/2,size,size,0,0,192,192);
      profile.avatar=canvas.toDataURL('image/jpeg',.82);
      var result=Store.save('profile',profile);paintAvatar();notify(result.ok?'عکس پروفایل ذخیره شد.':'ذخیره عکس ناموفق بود.');
    }catch(e){notify('این تصویر قابل پردازش نیست؛ یک عکس کوچک‌تر انتخاب کن.');}
    finally{URL.revokeObjectURL(url);}
  }
  function renderNotes(){
    var n=D.getElementById('savedNotes');if(!n)return;
    n.innerHTML=notes.length?notes.slice(0,5).map(function(x){return '<article class="saved-note"><time>'+esc(new Date(x.at).toLocaleDateString('fa-IR'))+'</time><p>'+esc(x.text)+'</p></article>';}).join(''):'<p class="atlas-muted">یادداشت‌ها اینجا می‌مانند. از اکشن‌بار یکی بساز.</p>';
  }
  function exportData(){
    var box=D.getElementById('dataExport');
    var data={version:11,exportedAt:new Date().toISOString(),settings:root.Settings.all(),profile:profile,notes:notes,learner:Store.load('learner-state'),tasks:Store.load('tasks')};
    box.value=JSON.stringify(data,null,2);
    D.getElementById('exportArea').hidden=false;box.focus();box.select();notify('نسخه‌ی داده‌ها آماده است؛ متن انتخاب‌شده را کپی کن.');
  }
  function initProfile(){
    var wrap=D.querySelector('.profile-hero');if(!wrap)return;
    var avatar=D.getElementById('profileInitial');avatar.setAttribute('role','button');avatar.tabIndex=0;avatar.setAttribute('aria-label','انتخاب عکس پروفایل');
    var input=D.createElement('input');input.type='file';input.accept='image/jpeg,image/png,image/webp';input.hidden=true;input.id='avatarFile';wrap.appendChild(input);
    avatar.addEventListener('click',function(){input.click();});avatar.addEventListener('keydown',function(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();input.click();}});
    input.addEventListener('change',function(){avatarFile(input.files[0]);input.value='';});
    var card=D.createElement('section');card.className='panel profile-controls';
    card.innerHTML='<div class="section-label">فضای شخصی تو</div><div class="profile-editor"><label for="profileBio">یک جمله درباره‌ی هدف من</label><input id="profileBio" maxlength="120" placeholder="مثلاً هر روز یک قدم بهتر"><button type="button" class="atlas-button secondary" data-refined="remove-avatar">استفاده از حرف اول نام</button></div>'+
      '<div class="profile-preferences">'+select('theme','ظاهر اپ',[['auto','همراه دستگاه'],['light','روشن'],['dark','تاریک']])+
      select('motion','حرکت‌ها',[['auto','همراه دستگاه'],['full','کامل'],['still','بدون حرکت']])+
      select('performance','کیفیت اجرا',[['auto','خودکار'],['lite','سبک و کم‌مصرف'],['full','کامل']])+
      select('answerStyle','سبک پاسخ',[['short','کوتاه و مستقیم'],['balanced','متعادل'],['deep','با توضیح و جزئیات']])+
      '<label>هدف روزانه (دقیقه)<input type="number" min="10" max="180" step="5" data-pref="dailyGoal" value="'+root.Settings.get('dailyGoal')+'"></label></div>'+
      '<div class="profile-tools"><button type="button" class="atlas-button" data-refined="note">یادداشت تازه</button><button type="button" class="atlas-button secondary" data-refined="export">نسخه‌ی قابل‌کپی از داده‌ها</button></div>'+
      '<div id="exportArea" hidden><label for="dataExport">این نسخه را در یک فایل JSON نگه دار</label><textarea id="dataExport" readonly rows="6" dir="ltr"></textarea></div>'+
      '<p class="atlas-muted">عکس، یادداشت‌ها و تنظیمات روی همین دستگاه ذخیره می‌شوند؛ اعلان پس‌زمینه در این نسخه فعال نیست.</p>';
    D.querySelector('.profile-grid').insertBefore(card,D.querySelector('.profile-grid .panel'));
    var nc=D.createElement('section');nc.className='panel profile-notes';nc.innerHTML='<div class="section-label">دفترچه‌ی من</div><div id="savedNotes"></div>';D.querySelector('.profile-grid').appendChild(nc);
    D.getElementById('profileBio').addEventListener('change',function(e){profile.bio=K.text(e.target.value,120);Store.save('profile',profile);});
    D.addEventListener('change',function(e){var key=e.target.dataset.pref;if(!key)return;root.Settings.set(key,key==='dailyGoal'?+e.target.value:e.target.value);if(key==='dailyGoal' && root.adjustGoal)root.adjustGoal(+e.target.value-root.goalTarget());});
    D.addEventListener('click',function(e){var b=e.target.closest('[data-refined]');if(!b)return;
      var a=b.dataset.refined;if(a==='remove-avatar'){profile.avatar=null;Store.save('profile',profile);paintAvatar();}
      if(a==='note')open('note');if(a==='export')exportData();
    });
    root.Settings.onChange(function(s){D.querySelectorAll('[data-pref]').forEach(function(n){if(D.activeElement!==n)n.value=s[n.dataset.pref];});});
    paintAvatar();renderNotes();
  }
  function select(key,label,options){return '<label>'+esc(label)+'<select data-pref="'+key+'">'+options.map(function(o){return '<option value="'+o[0]+'"'+(root.Settings.get(key)===o[0]?' selected':'')+'>'+esc(o[1])+'</option>';}).join('')+'</select></label>';}
  function atlas(data){
    var hero=D.getElementById('atlasHero');if(!hero)return;
    var s=root.CaspierData.state,m=Object.entries(data.mastery||{}).sort(function(a,b){return a[1]-b[1];});
    var total=s.attempts||0,acc=total?Math.round(s.correct/total*100):0;
    var live=s.adaptive&&s.adaptive.attempts;
    var liveCount=Array.isArray(live)?live.length:0;
    var avg=m.length?Math.round(m.reduce(function(a,b){return a+b[1];},0)/m.length):0;
    hero.innerHTML='<div class="atlas-lead"><span class="atlas-eyebrow">اطلس یادگیری</span><h1>پیشرفت، نه فقط درصد.</h1><p>'+ (liveCount?'هر پاسخ، مسیر بعدی را روشن‌تر می‌کند.':'از چند پاسخ خودت شروع کن؛ نقشه با نتیجه‌ی تمرین‌های واقعی‌ات ساخته می‌شود.')+'</p><div class="atlas-evidence">'+(total?'از پاسخ‌های واقعی خودت · '+fa(total)+' پاسخ ثبت‌شده':'هنوز پاسخی ثبت نشده')+'</div></div>'+
      '<div class="atlas-arc" style="--arc:'+K.pct(avg)+'"><svg viewBox="0 0 180 180" aria-hidden="true"><circle class="arc-track" cx="90" cy="90" r="74"/><circle class="arc-fill" cx="90" cy="90" r="74" pathLength="100" stroke-dasharray="'+K.pct(avg)+' 100"/></svg><div><strong>'+fa(avg)+'<small>٪</small></strong><span>میانگین تسلط مباحث</span></div></div>';
    D.getElementById('atlasStats').innerHTML='<div><span>دقت کلی</span><strong>'+fa(acc)+'<small>٪</small></strong></div><div><span>زمان ثبت‌شده</span><strong>'+fa(s.studyMinutes||0)+'<small>دقیقه</small></strong></div><div><span>پیوستگی فعلی</span><strong>'+fa(s.streak&&s.streak.current||0)+'<small>روز</small></strong></div>';
    var next=D.getElementById('atlasNext'), topic=m[0]&&m[0][0];
    next.innerHTML='<span class="atlas-eyebrow">بهترین قدم بعدی</span><h2>'+esc(topic||'اولین جلسه‌ی تو')+'</h2><p>'+(topic?'کمترین تسلط ثبت‌شده، '+fa(m[0][1])+'٪. یک جلسه‌ی کوتاه، یک بازخورد روشن.':'با چند سؤال، نقطه‌ی شروع واقعی‌ات را پیدا کن.')+'</p><button type="button" class="atlas-button" data-atlas-start="'+esc(topic||'')+'">شروع تمرین هدفمند ↗</button>';
    D.getElementById('atlasRoute').innerHTML=m.slice(0,3).map(function(x,i){return '<button type="button" class="atlas-route-row" data-atlas-start="'+esc(x[0])+'"><span class="route-dot">'+fa(i+1)+'</span><span>'+esc(x[0])+'</span><b>'+fa(x[1])+'٪</b><span aria-hidden="true">↗</span></button>';}).join('');
  }
  function init(){
    initProfile();
    D.addEventListener('click',function(e){var b=e.target.closest('[data-atlas-start]');if(b)root.startSmartSession(b.dataset.atlasStart||null);});
    var hero=D.querySelector('.home-suggest-row');
    if(hero){var quick=D.createElement('div');quick.className='quick-tools';quick.innerHTML='<span>ابزارهای کوچک، تمرکز بیشتر</span>'+['breathing','note','checklist','counter','recap','route'].map(function(k){return '<button type="button" data-open-deck="'+k+'">'+esc(titles[k])+'</button>';}).join('');hero.after(quick);}
    D.addEventListener('click',function(e){var b=e.target.closest('[data-open-deck]');if(b)open(b.dataset.openDeck);});
    var avatarBtn=D.getElementById('avatarBtn');
    if(avatarBtn)new MutationObserver(function(){if(profile.avatar&&!avatarBtn.querySelector('img'))paintAvatar();}).observe(avatarBtn,{childList:true});
  }
  root.CaspierRefined={atlas:atlas,paintAvatar:paintAvatar,avatarFile:avatarFile};
  if(D.readyState==='loading')D.addEventListener('DOMContentLoaded',init);else init();
})(window);
