/* Step reveal: the worked solution of a question, one step at a time.
   Used by practice feedback (#fbReasoning in revealResult) and the mistake-lab sample (openPattern).
   - Builds DOM with createElement/textContent only (never innerHTML with server text).
   - State lives in data attributes, and clicks are handled by ONE delegated listener on document, so the block keeps
     working when its markup is copied (revealDelay re-inserts #feedback's innerHTML). No inline handlers.
   - Motion: a short fade/slide per step, off under prefers-reduced-motion (CSS in step-reveal.css).
   solution = { summary, steps:[…], traps:[{letter, why}], skills:[{key, fa}], timeTargetSec, chapterRef, pickedTrap? } */
(function(root){
  'use strict';
  var FA = '۰۱۲۳۴۵۶۷۸۹';
  function fa(n){ return String(n).replace(/\d/g, function(d){ return FA[d]; }); }
  function txt(s, max){ return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 400); }
  function el(tag, cls, text){ var e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; }

  function clean(sol){
    if(!sol || typeof sol !== 'object') return null;
    var steps = (Array.isArray(sol.steps) ? sol.steps : []).map(function(s){ return txt(s, 260); }).filter(Boolean).slice(0, 8);
    var traps = (Array.isArray(sol.traps) ? sol.traps : []).filter(function(t){ return t && t.why; }).slice(0, 3)
      .map(function(t){ return { letter: txt(t.letter, 4), why: txt(t.why, 260) }; });
    var skills = (Array.isArray(sol.skills) ? sol.skills : []).map(function(k){ return txt(k && k.fa, 40); }).filter(Boolean).slice(0, 3);
    var tt = Number(sol.timeTargetSec);
    return { summary: txt(sol.summary, 1200), steps: steps, traps: traps, skills: skills,
      time: tt > 0 && tt < 600 ? Math.round(tt) : 0, chapter: txt(sol.chapterRef, 240),
      picked: sol.pickedTrap && sol.pickedTrap.why ? { letter: txt(sol.pickedTrap.letter, 4), why: txt(sol.pickedTrap.why, 260) } : null };
  }

  function sync(box){
    var shown = Number(box.getAttribute('data-sr-shown')) || 0;
    var items = box.querySelectorAll('.sr-step');
    for(var i = 0; i < items.length; i++){
      var on = i < shown;
      items[i].hidden = !on;
      if(on && !items[i].classList.contains('sr-in')) items[i].classList.add('sr-in');
    }
    var done = shown >= items.length;
    var next = box.querySelector('[data-sr-act="next"]'), all = box.querySelector('[data-sr-act="all"]');
    if(next){ next.hidden = done; next.textContent = shown ? 'گام بعدی' : 'نشان دادن گام اول'; }
    if(all) all.hidden = done || items.length < 2;
    var count = box.querySelector('.sr-count');
    if(count) count.textContent = fa(Math.min(shown, items.length)) + ' از ' + fa(items.length) + ' گام';
  }

  /* render into container; fallbackText is shown alone when there are no steps (old questions) */
  function mount(container, solution, fallbackText){
    if(!container) return false;
    var s = clean(solution);
    container.textContent = '';
    if(!s || !s.steps.length){ container.textContent = txt((s && s.summary) || fallbackText, 1600); return false; }
    var box = el('div', 'sr-box');
    box.setAttribute('data-sr-shown', '0');
    if(s.summary) box.appendChild(el('p', 'sr-summary', s.summary));
    var meta = el('div', 'sr-meta');
    s.skills.forEach(function(k){ meta.appendChild(el('span', 'sr-chip', k)); });
    if(s.time) meta.appendChild(el('span', 'sr-chip', 'زمان هدف: ' + fa(s.time) + ' ثانیه'));
    if(meta.childNodes.length) box.appendChild(meta);
    var ol = el('ol', 'sr-steps');
    ol.setAttribute('aria-live', 'polite');
    s.steps.forEach(function(t, i){
      var li = el('li', 'sr-step'); li.hidden = true;
      li.appendChild(el('span', 'sr-num', fa(i + 1)));
      li.appendChild(el('span', 'sr-text', t));
      ol.appendChild(li);
    });
    box.appendChild(ol);
    var bar = el('div', 'sr-bar');
    var next = el('button', 'sr-btn sr-primary', 'نشان دادن گام اول'); next.type = 'button'; next.setAttribute('data-sr-act', 'next');
    var all = el('button', 'sr-btn', 'همهٔ گام‌ها'); all.type = 'button'; all.setAttribute('data-sr-act', 'all');
    bar.appendChild(next); bar.appendChild(all); bar.appendChild(el('span', 'sr-count'));
    box.appendChild(bar);
    if(s.picked){
      var pk = el('div', 'sr-trap sr-picked');
      pk.appendChild(el('strong', null, 'تلهٔ گزینهٔ ' + s.picked.letter + ': ')); pk.appendChild(document.createTextNode(s.picked.why));
      box.appendChild(pk);
    }
    var others = s.traps.filter(function(t){ return !s.picked || t.letter !== s.picked.letter; });
    if(others.length){
      var det = el('details', 'sr-traps'); det.appendChild(el('summary', null, 'تله‌های گزینه‌های دیگر'));
      others.forEach(function(t){ var d = el('div', 'sr-trap'); d.appendChild(el('strong', null, 'گزینهٔ ' + t.letter + ': ')); d.appendChild(document.createTextNode(t.why)); det.appendChild(d); });
      box.appendChild(det);
    }
    if(s.chapter) box.appendChild(el('div', 'sr-source', 'مرجع کتاب: ' + s.chapter));
    container.appendChild(box);
    sync(box);
    return true;
  }

  function onClick(ev){
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-sr-act]') : null;
    if(!b) return;
    var box = b.closest('.sr-box'); if(!box) return;
    var total = box.querySelectorAll('.sr-step').length;
    var shown = Number(box.getAttribute('data-sr-shown')) || 0;
    box.setAttribute('data-sr-shown', String(b.getAttribute('data-sr-act') === 'all' ? total : Math.min(total, shown + 1)));
    sync(box);
  }
  if(typeof document !== 'undefined') document.addEventListener('click', onClick);

  root.StepReveal = Object.freeze({ mount: mount, clean: clean });
})(typeof window !== 'undefined' ? window : globalThis);
