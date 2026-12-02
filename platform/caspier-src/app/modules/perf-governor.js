/* v12 performance governor: measures real frame rate, demotes slow devices, pauses work in hidden tabs.
   Three tiers (html[data-perf]):  full  →  mid  →  lite
     full  everything.
     mid   (v13.1) "slow but usable": 24–48 fps measured twice, or a 30 fps-capped display (iOS Low Power Mode, Android battery saver).
           Keeps glass, springs and the island; stops the ambient drift (the thing every backdrop-filter has to re-blur each frame),
           drops the blur from small chips/buttons and nests, and shortens the blur radii. Looks the same at rest, costs a fraction.
     lite  <24 fps twice, or truly weak hardware: no backdrop-filter, no filters, no infinite animations.
   A tier is only ever stepped DOWN automatically (flapping between tiers is a visible flicker); the user can force `full` or `lite`
   in Settings. Runs short sampling windows only (no permanent rAF loop). */
(function(){
  'use strict';
  var html=document.documentElement, W=window;
  function lite(on,why){
    W.__caspierAutoLite=!!on;
    html.setAttribute('data-perf-auto',on?(why||'1'):'');
    if(on){html.setAttribute('data-perf','lite');try{W.Ambient&&Ambient.setTier('css');}catch(e){}}
    else if(W.Settings){try{Settings.set('performance',Settings.get('performance'));}catch(e){}}
  }
  function mid(on,why){
    if(W.__caspierAutoLite)return;                       /* never climb back up from lite */
    W.__caspierAutoMid=!!on;
    html.setAttribute('data-perf-auto',on?(why||'1'):'');
    if(on&&html.getAttribute('data-perf')!=='lite'){html.setAttribute('data-perf','mid');try{W.Ambient&&Ambient.setTier('css');}catch(e){}}
  }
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
  var bad=0,slow=0,windows=0,busy=false;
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
  function check(){
    if(W.__caspierAutoLite)return;
    var perf=W.Settings&&Settings.get('performance');
    if(perf==='full'||perf==='lite')return;            /* the user chose */
    if(covered()){setTimeout(check,4000);return;}
    sample(2500,function(fps){
      windows++;
      if(fps<24){bad++;if(bad>=2){lite(true,'fps');return;}setTimeout(check,1200);}
      else if(fps<48){                                  /* 24–48: usable but not smooth → mid, and keep watching */
        bad=0;slow++;
        if(slow>=2&&!W.__caspierAutoMid)mid(true,'fps');
        if(windows<6)setTimeout(check,slow>=2?6000:1200);
      }
      else{bad=0;slow=0;if(windows<4)setTimeout(check,12000);}
    });
  }
  var mem=navigator.deviceMemory||8,cores=navigator.hardwareConcurrency||8,sd=navigator.connection&&navigator.connection.saveData;
  if(mem<=2||cores<=2||sd)lite(true,'hw');      /* only truly weak hardware; capable phones keep full animations */
  W.addEventListener('load',function(){setTimeout(check,1800);});
  W.CaspierPerf={lite:lite,mid:mid,check:check};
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
