/* v12 performance governor: measures real frame rate, demotes slow devices, pauses work in hidden tabs.
   Three tiers (html[data-perf]):  full  →  mid  →  lite
     full  everything.
     mid   (v13.1) "slow but usable": 24–48 fps measured twice, or a 30 fps-capped display (iOS Low Power Mode, Android battery saver).
           Keeps glass, springs and the island; stops the ambient drift (the thing every backdrop-filter has to re-blur each frame),
           drops the blur from small chips/buttons and nests, and shortens the blur radii. Looks the same at rest, costs a fraction.
     lite  <24 fps twice, or truly weak hardware: no backdrop-filter, no filters, no infinite animations.
   v16 memory: the tier this device settles on is remembered (gfx-memory.js: on this device AND on the student's account), so the next
   open STARTS there — no flash of heavy effects. A remembered device is only re-measured lightly: it steps down if frames stay bad,
   and it may try ONE tier higher when frames are excellent (a faster phone, a browser update) — if the higher tier does not hold,
   it steps back and waits a week before trying again. The user can force `lite` (or `full`) in Settings; then nothing is measured.
   Runs short sampling windows only (no permanent rAF loop). */
(function(){
  'use strict';
  var html=document.documentElement, W=window, G=W.CaspierGfx||null;
  var DAY=86400000, RETRY_UP=7*DAY, known=G&&G.known?G.known():null;
  function tierNow(){return W.__caspierAutoLite?'lite':W.__caspierAutoMid?'mid':'full';}
  function setTier(t,why){
    W.__caspierAutoLite=t==='lite'; W.__caspierAutoMid=t==='mid';
    html.setAttribute('data-perf-auto',t==='full'?'':(why||'1'));
    if(W.Settings&&Settings.apply){try{Settings.apply('performance');}catch(e){}}
    else html.setAttribute('data-perf',t);
    if(t!=='full'){try{W.Ambient&&Ambient.setTier('css');}catch(e){}}
  }
  /* kept for older callers: lite(on) / mid(on) */
  function lite(on,why){setTier(on?'lite':(W.__caspierAutoMid?'mid':'full'),why);}
  function mid(on,why){if(W.__caspierAutoLite)return;setTier(on?'mid':'full',why);}
  function remember(t,src,up){if(G&&G.remember)try{G.remember(t,src,up||0);}catch(e){}}
  /* the server copy may say something else for this device (another session measured it): follow it */
  if(G)G.onServerTier=function(t){
    known=G.known();bad=slow=good=0;probing=null;
    var p=W.Settings&&Settings.get('performance');if(p==='auto'&&t!==tierNow())setTier(t,'saved');
  };
  /* MID tier: glass bars/composer repaint their backdrop blur every frame of a scroll. While the list moves (and 160 ms after)
     they use their flat surface; at rest the glass is back. Passive + capture so it sees every scroller; only acts in mid. */
  var scT=0;
  document.addEventListener('scroll',function(){
    if(html.getAttribute('data-perf')!=='mid')return;
    if(!html.hasAttribute('data-scrolling'))html.setAttribute('data-scrolling','');
    clearTimeout(scT);scT=setTimeout(function(){html.removeAttribute('data-scrolling');},160);
  },{capture:true,passive:true});
  document.addEventListener('visibilitychange',function(){
    if(document.hidden)html.setAttribute('data-hidden','1');else html.removeAttribute('data-hidden');
  });
  var bad=0,slow=0,good=0,windows=0,busy=false,probing=null,done=false;
  function sample(ms,cb){
    if(busy||document.hidden)return;busy=true;
    var last=0,n=0,t0=0,worst=0;
    function f(t){
      if(document.hidden){busy=false;return;}
      if(!t0)t0=t;
      if(last){var d=t-last;if(d>worst)worst=d;}
      last=t;n++;
      if(t-t0<ms)requestAnimationFrame(f);
      else{busy=false;cb(n*1000/(t-t0),worst);}
    }
    requestAnimationFrame(f);
  }
  function covered(){                                   /* a full-screen overlay (onboarding, welcome) is animating: its frames are not the app's */
    try{return !!document.querySelector('.onboarding-overlay.open,.welcome13.open,.k13-welcome.open');}catch(e){return false;}
  }
  function settle(t,src){                               /* the tier holds: remember it, stop measuring */
    done=true;
    var up=probing&&t!==probing?Date.now()+RETRY_UP:(known&&known.t===t?known.up||0:0);
    remember(t,src,up);probing=null;
  }
  function next(t){return t==='lite'?'mid':'full';}
  function check(){
    if(done)return;
    var perf=W.Settings&&Settings.get('performance');
    if(perf==='full'||perf==='lite')return;            /* the user chose */
    if(covered()){setTimeout(check,4000);return;}
    if(windows>=12){settle(tierNow(),'fps');return;}
    sample(2500,function(fps){
      windows++;
      var t=tierNow();
      if(fps<24){
        good=slow=0;bad++;
        if(bad<2){setTimeout(check,1200);return;}
        if(t!=='lite')setTier('lite','fps');
        settle('lite','fps');return;
      }
      if(fps<48){                                       /* 24–48: usable but not smooth → mid at most */
        bad=good=0;slow++;
        if(slow<2){setTimeout(check,1200);return;}
        if(t==='full'){setTier('mid','fps');slow=0;setTimeout(check,6000);return;}   /* keep watching: mid may still be too much */
        settle(t,'fps');return;
      }
      bad=slow=0;good++;
      if(good<2){setTimeout(check,t==='full'?6000:1500);return;}
      /* frames are smooth on this tier. A lighter tier may lift one step when the remembered/hardware guess allows it */
      var mayUp=t!=='full'&&fps>=55&&!(known&&known.up&&Date.now()<known.up)&&!probing;
      if(mayUp){probing=next(t);setTier(probing,'probe');good=0;setTimeout(check,2500);return;}
      settle(t,probing?'probe':'fps');
    });
  }
  var mem=navigator.deviceMemory||8,cores=navigator.hardwareConcurrency||8,sd=navigator.connection&&navigator.connection.saveData;
  /* only truly weak hardware with no remembered tier: start light and remember it (capable phones keep full animations) */
  if(!known&&(mem<=2||cores<=2||sd)){setTier('lite','hw');remember('lite','hw',Date.now()+RETRY_UP);done=true;}
  W.addEventListener('load',function(){setTimeout(check,1800);});
  W.CaspierPerf={lite:lite,mid:mid,check:check,tier:tierNow};
})();

/* v12.3 nav gutter: tells CSS exactly how much of the screen edge belongs to the navigation
   so the page's ambient colour never shows around the pill (colour stays inside it). */
(function(){
  var d=document.documentElement,raf=0;
  function measure(){
    raf=0;
    var n=document.querySelector('.sidenav'),b=document.querySelector('.bottomnav'),side='none',g=0,r;
    try{
      if(n&&(r=n.getBoundingClientRect())&&r.width>0&&getComputedStyle(n).display!=='none'){
        if(r.left>innerWidth/2){side='right';g=innerWidth-r.left+8;}else{side='left';g=r.right+8;}
      }else if(b&&(r=b.getBoundingClientRect())&&r.height>0&&getComputedStyle(b).display!=='none'){side='bottom';g=innerHeight-r.top+8;}
    }catch(e){}
    d.setAttribute('data-nav',side);d.style.setProperty('--nav-g',Math.max(0,Math.round(g))+'px');
  }
  function q(){if(!raf)raf=requestAnimationFrame(measure);}
  window.addEventListener('resize',q,{passive:true});window.addEventListener('orientationchange',q);
  window.addEventListener('load',function(){q();setTimeout(q,600);});document.addEventListener('DOMContentLoaded',q);
  if(window.ResizeObserver){try{var ro=new ResizeObserver(q);document.addEventListener('DOMContentLoaded',function(){var x=document.querySelector('.sidenav'),y=document.querySelector('.bottomnav');x&&ro.observe(x);y&&ro.observe(y);});}catch(e){}}
})();
