/* ============================================================================
   کاسپیر — ACTIVITY ISLAND
   A Dynamic-Island-style live surface for things the agent actually does:
   timers, tool runs (navigate / start practice / review set), tasks added,
   recovery paths created. It only ever reflects real events — a run that
   failed shows as failed, a timer shows the real remaining time.

   States: hidden → compact (pill) → expanded (tap / Enter). A running timer
   that is interrupted by an action detaches into a small bubble beside the
   pill (the split island), and returns when the action settles.
   Timer survives reload: endAt is persisted, not a setTimeout.
   ========================================================================== */
(function (root) {
  'use strict';
  var doc = root.document;
  var KEY = 'island-timer';   // CaspierStore key (-> caspier:island-timer)
  var el, shell, lead, ctext, trail, exp, mini, live;
  var state = 'hidden', current = null, timer = null, tick = null, settleT = null, collapseT = null, pending = null, lastDone = null;

  function fa(n) { return String(n).replace(/\d/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'[d]; }); }
  var DG = '۰۱۲۳۴۵۶۷۸۹';
  function mmss(ms) { var s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60); s = s % 60; return fa((m < 10 ? '0' : '') + m) + ':' + fa((s < 10 ? '0' : '') + s); }
  /* V7d: the persisted timer is attacker-controlled (storage / seed). Strict schema
     {endAt:number,total:number,label:string,paused:boolean,left:number|null}; anything else is dropped. */
  function validTimer(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    var ks = Object.keys(v);
    for (var i = 0; i < ks.length; i++) if (['endAt', 'total', 'label', 'paused', 'left', 'plan', 'last'].indexOf(ks[i]) < 0) return null;
    if (typeof v.endAt !== 'number' || !isFinite(v.endAt) || typeof v.total !== 'number' || !isFinite(v.total)) return null;
    if (typeof v.label !== 'string' || typeof v.paused !== 'boolean') return null;
    if (v.left !== null && (typeof v.left !== 'number' || !isFinite(v.left))) return null;
    if (v.paused && v.left === null) return null;
    var total = KSafe.num(v.total, 1000, 180 * 60000, 25 * 60000);
    var plan = null, p = v.plan;
    if (p && typeof p === 'object' && !Array.isArray(p) && (p.phase === 'focus' || p.phase === 'break')) plan = { phase: p.phase, round: KSafe.num(p.round, 1, 12, 1), rounds: KSafe.num(p.rounds, 1, 12, 1), focus: KSafe.num(p.focus, 1, 180, 25), rest: KSafe.num(p.rest, 1, 60, 5) };
    return { endAt: v.endAt, total: total, label: KSafe.text(v.label, 80) || 'تایمر تمرکز', paused: v.paused, left: v.left === null ? null : KSafe.num(v.left, 0, total, 0), plan: plan, last: KSafe.num(v.last, 1000, 180 * 60000, total) };
  }
  function load() { try { return validTimer(root.CaspierStore.load(KEY)); } catch (e) { return null; } }
  function save(v) { try { if (v) root.CaspierStore.save(KEY, v); else root.CaspierStore.remove(KEY); } catch (e) {} }

  /* ---- rolling digits: only the glyph that changed animates (cheap + readable) ---- */
  function roll(node, str) {
    if (!node) return;
    var ch = str.split(''), kids = node.children, i;
    if (kids.length !== ch.length) {
      node.textContent = '';
      for (i = 0; i < ch.length; i++) { var sp = doc.createElement('span'); sp.className = ch[i] === ':' ? 'dg dg-c' : 'dg'; sp.textContent = ch[i]; node.appendChild(sp); }
      return;
    }
    for (i = 0; i < ch.length; i++) {
      if (kids[i].textContent !== ch[i]) { kids[i].textContent = ch[i]; kids[i].classList.remove('dg-in'); void kids[i].offsetWidth; kids[i].classList.add('dg-in'); }
    }
  }
  var SVGI = function (d, extra) { return '<svg viewBox="0 0 24 24" aria-hidden="true"' + (extra || '') + '>' + d + '</svg>'; };
  var ICON = {
    timer: SVGI('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/>'),
    action: '<span class="isl-dots" aria-hidden="true"><i></i><i></i><i></i></span>',
    success: SVGI('<path class="isl-check" d="M5 12.5l4.5 4.5L19 7.5"/>'),
    error: SVGI('<path class="isl-x" d="M7 7l10 10M17 7L7 17"/>'),
    path: SVGI('<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/><path d="M7 12h3M14 12h3"/>'),
    task: SVGI('<rect x="4" y="4" width="16" height="16" rx="4"/><path class="isl-check" d="M8.5 12l2.5 2.5 4.5-5"/>'),
    bell: SVGI('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/>')
  };
  ICON.timerDone = ICON.bell;
  ICON.breathing = SVGI('<path d="M4 12c0-6 8-6 8 0s8 6 8 0M4 17h16"/>');
  ICON.counter = SVGI('<path d="M12 5v14M5 12h14"/>');
  ICON.note = SVGI('<path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h4"/>');
  ICON.checklist = ICON.task; ICON.recap = ICON.success; ICON.route = ICON.path;
  var KINDS = Object.create(null);
  ['timer', 'timerDone', 'action', 'success', 'error', 'path', 'task', 'bell', 'breathing', 'counter', 'note', 'checklist', 'recap', 'route'].forEach(function (k) { KINDS[k] = true; });
  function kindOf(k) { return KINDS[k] === true ? k : 'action'; }
  function col(title, sub, isSub) {
    return '<div class="isl-col"><div class="isl-title">' + KSafe.esc(title) + '</div>' +
      (sub ? '<div class="isl-sub"' + (isSub ? ' data-sub' : '') + '>' + KSafe.esc(sub) + '</div>' : '') + '</div>';
  }
  var RC = 2 * Math.PI * 36;
  function planLine(p, paused) {
    if (!p) return paused ? 'مکث شده' : 'در حال اجرا';
    return (p.phase === 'break' ? 'استراحت' : 'تمرکز') + ' · دور ' + fa(p.round) + ' از ' + fa(p.rounds) + (paused ? ' · مکث' : '');
  }
  /* the expanded panel is ALWAYS built here from plain-data views; render() never takes HTML. */
  function expandedHTML(v) {
    v = v || {};
    if (v.type === 'timer') {
      return '<div class="isl-row isl-trow">' +
        '<div class="isl-dial"><svg viewBox="0 0 84 84" aria-hidden="true"><circle class="isl-dial-bg" cx="42" cy="42" r="36"/><circle class="isl-dial-fg" cx="42" cy="42" r="36" stroke-dasharray="' + RC.toFixed(2) + '" stroke-dashoffset="0"/></svg>' +
        '<div class="isl-big" role="timer" aria-label="زمان باقی‌مانده"></div></div>' +
        '<div class="isl-col"><div class="isl-title">' + KSafe.esc(v.title) + '</div><div class="isl-sub isl-meta" data-meta>' + KSafe.esc(planLine(v.plan, v.paused)) + '</div>' +
        '<div class="isl-btns"><button type="button" class="isl-btn isl-btn-main" data-isl="pause" aria-label="' + (v.paused ? 'ادامه' : 'مکث') + '">' +
          SVGI('<path d="M8 5.5v13M16 5.5v13"/>', ' class="ic-pause"') + SVGI('<path d="M8 5.5l11 6.5-11 6.5z"/>', ' class="ic-play"') + '</button>' +
        '<button type="button" class="isl-btn isl-btn-x" data-isl="cancel" aria-label="لغو تایمر">' + SVGI('<path d="M7 7l10 10M17 7L7 17"/>') + '</button></div></div></div>' +
        '<div class="isl-chips"><button type="button" class="isl-chip" data-isl="add1">+۱ دقیقه</button><button type="button" class="isl-chip" data-isl="add5">+۵ دقیقه</button><button type="button" class="isl-chip" data-isl="restart">از اول</button></div>';
    }
    if (v.type === 'timerDone') {
      return '<div class="isl-row isl-trow"><div class="isl-col"><div class="isl-title">' + KSafe.esc(v.title) + '</div>' +
        '<div class="isl-sub">' + KSafe.esc(v.sub) + '</div></div></div>' +
        '<div class="isl-chips isl-chips-done">' + (v.next ? '<button type="button" class="isl-chip isl-chip-go" data-isl="next">' + KSafe.esc(v.next) + '</button>' : '<button type="button" class="isl-chip isl-chip-go" data-isl="again">یک دور دیگه</button>') +
        '<button type="button" class="isl-chip" data-isl="dismiss">باشه</button></div>';
    }
    if (v.type === 'deck' && root.CaspierDeck) return root.CaspierDeck.markup(v);
    return col(v.title, v.sub, v.isSub);
  }
  function ring(frac) {
    frac = KSafe.num(frac, 0, 1, 0);
    var C = 2 * Math.PI * 9;
    return '<svg class="isl-ring" viewBox="0 0 22 22" aria-hidden="true"><circle class="isl-ring-bg" cx="11" cy="11" r="9"/>' +
      '<circle class="isl-ring-fg" cx="11" cy="11" r="9" stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + (C * (1 - frac)).toFixed(2) + '"/></svg>';
  }

  function build() {
    if (el || !doc || !doc.body) return;
    el = doc.createElement('div');
    el.id = 'island'; el.className = 'island'; el.setAttribute('data-state', 'hidden'); el.setAttribute('dir', 'rtl');
    el.innerHTML =
      '<div class="isl-body">' +
        '<button type="button" class="isl-shell" aria-expanded="false" aria-controls="islExp" aria-label="فعالیت کاسپیر">' +
          '<span class="isl-lead"></span><span class="isl-ctext"></span><span class="isl-trail"></span>' +
        '</button>' +
        '<div class="isl-exp" id="islExp"></div>' +
      '</div>' +
      '<button type="button" class="isl-mini" hidden aria-label="تایمر"></button>' +
      '<span class="isl-sr" aria-live="polite" role="status"></span>';
    doc.body.appendChild(el);
    shell = el.querySelector('.isl-shell'); lead = el.querySelector('.isl-lead'); ctext = el.querySelector('.isl-ctext');
    trail = el.querySelector('.isl-trail'); exp = el.querySelector('.isl-exp'); mini = el.querySelector('.isl-mini'); live = el.querySelector('.isl-sr');
    shell.addEventListener('click', function () { setState(state === 'expanded' ? 'compact' : 'expanded'); });
    mini.addEventListener('click', function () { clearTimeout(settleT); showTimer(); setState('expanded'); });
    /* one delegated listener for every expanded-panel button (they are rebuilt on each render) */
    exp.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-isl]') : null;
      if (!b || !exp.contains(b)) return;
      e.stopPropagation();
      var f = ACT[b.getAttribute('data-isl')]; if (f) f();
    });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state === 'expanded') { setState('compact'); shell.focus(); } });
    doc.addEventListener('pointerdown', function (e) {
      if (state !== 'expanded' || !el || el.contains(e.target)) return;
      clearTimeout(collapseT);
      if (current && (current.kind === 'success' || current.kind === 'error')) settle(); else if (current && current.kind === 'timerDone') setState('compact'); else setState('compact');
    }, true);
    root.addEventListener('blur', function () { if (state === 'expanded' && current && current.kind !== 'timerDone') setState('compact'); });
    root.addEventListener('resize', function () { if (state === 'expanded') measure(); });
    if(root.ResizeObserver)new ResizeObserver(function(){if(state==='expanded')measure();}).observe(exp);
    var t = load();
    if (t && t.endAt) { timer = t; if (t.endAt > Date.now() || t.paused) startTicking(); else finishTimer(true); }
  }

  function setState(s) {
    if (!el) return;
    state = s;
    el.setAttribute('data-state', s);
    shell.setAttribute('aria-expanded', s === 'expanded' ? 'true' : 'false');
    exp.setAttribute('aria-hidden', s === 'expanded' ? 'false' : 'true');
    if ('inert' in exp) exp.inert = s !== 'expanded';
    clearTimeout(collapseT);
    if (s === 'expanded') {
      measure();
      if (current && current.kind !== 'timer' && current.kind !== 'timerDone' && !(current.view && current.view.type === 'deck')) collapseT = setTimeout(function () { settle(); }, 5200);
    } else el.style.removeProperty('--isl-h');
    reserveSpace();
  }
  /* Layout owns the space. Never cover the title, widgets or dialog controls. */
  function reserveSpace(height) {
    var bodyHeight=height||160;
    var maxH=parseFloat(getComputedStyle(el.querySelector('.isl-body')).maxHeight);
    if(isFinite(maxH))bodyHeight=Math.min(bodyHeight,maxH);
    if(root.innerHeight<560)bodyHeight=Math.min(bodyHeight,root.innerHeight*.42);
    var h = state === 'hidden' ? 0 : state === 'expanded' ? bodyHeight + 22 : 59;
    doc.documentElement.style.setProperty('--activity-space', h + 'px');
    doc.body.classList.toggle('activity-open', state !== 'hidden');
    doc.body.setAttribute('data-activity-state', state);
    if (root.CustomEvent) root.dispatchEvent(new CustomEvent('caspier:activity-layout', { detail: { state: state, height: h } }));
  }
  /* shell height + the real height of the panel, measured once layout is settled */
  var measureRaf = 0;
  function measure() {
    if (!el) return;
    cancelAnimationFrame(measureRaf);
    measureRaf = requestAnimationFrame(function () {
      if (state === 'expanded') {
        var h = Math.ceil((parseFloat(getComputedStyle(el).getPropertyValue('--isl-sh')) || 48) + exp.offsetHeight);
        el.style.setProperty('--isl-h', h + 'px');
        reserveSpace(h);
      }
    });
  }
  function say(t) { if (live) { live.textContent = ''; setTimeout(function () { live.textContent = t; }, 30); } }
  function haptic(p) { try { if (root.navigator && root.navigator.vibrate && !(root.Settings && root.Settings.get('haptics') === false)) root.navigator.vibrate(p); } catch (e) {} }

  function render(o) {
    build(); if (!el) return;
    o.kind = kindOf(o.kind);
    var changed = !current || current.kind !== o.kind;
    current = o;
    el.setAttribute('data-kind', o.kind);
    lead.innerHTML = o.ring ? ring(o.frac) : (ICON[o.kind] || '');
    ctext.textContent = KSafe.text(o.compact, 80);
    trail.innerHTML = o.ring ? '<span class="isl-time" dir="ltr"></span>' : '';
    if (o.ring) roll(trail.firstChild, mmss(KSafe.num(o.left, 0, 1e9, 0)));
    exp.innerHTML = expandedHTML(o.view);
    el.style.setProperty('--isl-w', KSafe.num(o.width, 100, 400, 236) + 'px');
    var miniOn = !!(timer && o.kind !== 'timer' && o.kind !== 'timerDone');
    mini.hidden = !miniOn;
    if (miniOn) paintMini();
    el.classList.toggle('is-split', miniOn);
    if (changed || state === 'hidden') { shell.classList.remove('swap'); void shell.offsetWidth; shell.classList.add('swap'); }
    measure();
    if (state === 'hidden') { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
  }

  /* ------------------------------------------------------------ timer */
  function remaining() { return timer ? (timer.paused ? timer.left : timer.endAt - Date.now()) : 0; }
  function mkTimer(ms, label, plan) {
    return { endAt: Date.now() + ms, total: ms, label: KSafe.text(label, 80) || 'تایمر تمرکز', paused: false, left: null, plan: plan || null, last: ms };
  }
  function startTimer(minutes, label, plan) {
    alarm('stop'); alarm('prime');
    build();
    var ms = Math.max(1, Math.min(180, +minutes || 25)) * 60000;
    pending = null;
    timer = mkTimer(ms, label, plan);
    save(timer); startTicking();
    showTimer(); setState('expanded');
    collapseT = setTimeout(function () { if (current && current.kind === 'timer') setState('compact'); }, 2800);
    say('تایمر ' + fa(Math.round(ms / 60000)) + ' دقیقه‌ای شروع شد');
    return { endAt: timer.endAt, minutes: Math.round(ms / 60000) };
  }
  function startPomodoro(focus, rest, rounds) {
    alarm('stop'); alarm('prime');
    focus = KSafe.num(focus, 1, 180, 25); rest = KSafe.num(rest, 1, 60, 5); rounds = KSafe.num(rounds, 1, 12, 4);
    var r = startTimer(focus, 'تمرکز', { phase: 'focus', round: 1, rounds: rounds, focus: focus, rest: rest });
    r.rounds = rounds; r.rest = rest; r.focus = focus; return r;
  }
  function startTicking() { clearInterval(tick); tick = setInterval(onTick, 1000); onTick(); }
  function onTick() {
    if (!timer) { clearInterval(tick); return; }
    if (!timer.paused && timer.endAt <= Date.now()) return finishTimer(false);
    if (current && current.kind === 'timer') paintTimer(); else if (mini && !mini.hidden) paintMini();
    if (!current || state === 'hidden') { showTimer(); setState('compact'); }
  }
  function setOffset(node, frac, C) { if (node) node.style.strokeDashoffset = (C * (1 - frac)).toFixed(2); }
  function paintTimer() {
    if (!timer) return;
    var left = KSafe.num(remaining(), 0, 1e9, 0), frac = KSafe.num(timer.total ? left / timer.total : 0, 0, 1, 0), s = mmss(left);
    setOffset(lead.querySelector('.isl-ring-fg'), frac, 2 * Math.PI * 9);
    setOffset(exp.querySelector('.isl-dial-fg'), frac, RC);
    roll(trail.querySelector('.isl-time'), s);
    roll(exp.querySelector('.isl-big'), s);
    el.setAttribute('data-paused', timer.paused ? '1' : '0');
    el.setAttribute('data-urgent', !timer.paused && left > 0 && left <= Math.max(10000, timer.total * 0.08) ? '1' : '0');
    var meta = exp.querySelector('[data-meta]'); if (meta) meta.textContent = planLine(timer.plan, timer.paused);
    var pb = exp.querySelector('[data-isl="pause"]'); if (pb) pb.setAttribute('aria-label', timer.paused ? 'ادامه' : 'مکث');
    if (current && current.kind === 'timer') ctext.textContent = timer.paused ? 'مکث' : (timer.plan ? (timer.plan.phase === 'break' ? 'استراحت' : 'تمرکز') : timer.label);
  }
  function paintMini() { if (timer) { if (!mini.firstChild) mini.innerHTML = ring(1); setOffset(mini.querySelector('.isl-ring-fg'), timer.total ? remaining() / timer.total : 0, 2 * Math.PI * 9); } }
  function showTimer() {
    if (!timer) return;
    var left = remaining();
    render({ kind: 'timer', compact: timer.paused ? 'مکث' : timer.label, width: 236, ring: true, frac: timer.total ? left / timer.total : 0, left: left,
      view: { type: 'timer', title: timer.label, paused: timer.paused, left: left, plan: timer.plan } });
    paintTimer();
  }
  function nextPlan(p) {
    if (!p) return null;
    if (p.phase === 'focus') return { phase: 'break', round: p.round, rounds: p.rounds, focus: p.focus, rest: p.rest };
    if (p.round < p.rounds) return { phase: 'focus', round: p.round + 1, rounds: p.rounds, focus: p.focus, rest: p.rest };
    return null;
  }
  function alarm(a, l, sb, m) { try { root.CaspierAlarm && root.CaspierAlarm[a](l, sb, m); } catch (e) {} }
  function finishTimer(missed) {
    clearInterval(tick);
    var label = timer ? timer.label : 'تایمر', plan = timer ? timer.plan : null, last = timer ? timer.last || timer.total : 25 * 60000;
    timer = null; save(null);
    var np = nextPlan(plan), sub, nextLabel = null;
    lastDone = { ms: last, label: label, plan: plan };
    pending = np;
    if (np) { nextLabel = np.phase === 'break' ? 'شروع استراحت ' + fa(np.rest) + ' دقیقه‌ای' : 'دور ' + fa(np.round) + ' از ' + fa(np.rounds); sub = np.phase === 'break' ? 'آفرین، یه نفس بگیر.' : 'آماده‌ای برای دور بعد؟'; }
    else sub = plan ? 'همه‌ی دورها تموم شد — عالی بود.' : (missed ? 'وقتی نبودی تمام شد.' : 'وقت یه استراحت کوتاهه.');
    render({ kind: 'timerDone', compact: 'تمام شد', width: 236, view: { type: 'timerDone', title: label, sub: sub, next: nextLabel } });
    setState('expanded'); say('تایمر تمام شد');
    haptic([60, 40, 60]);
    alarm('ring', label, sub, missed);
  }
  function setPaused(p) {
    if (!timer || timer.paused === p) return false;
    if (p) { timer.left = Math.max(0, timer.endAt - Date.now()); timer.paused = true; say('مکث'); }
    else { timer.endAt = Date.now() + timer.left; timer.paused = false; timer.left = null; say('ادامه'); }
    save(timer); showTimer(); if (state !== 'expanded') setState('expanded'); return true;
  }
  function addTime(min) {
    if (!timer) return false;
    var ms = Math.max(1, Math.min(60, +min || 1)) * 60000;
    var cap = 180 * 60000;
    var left = remaining();
    var add = Math.min(ms, Math.max(0, cap - left));
    if (timer.paused) timer.left += add; else timer.endAt += add;
    timer.total = Math.min(cap, Math.max(timer.total, left + add));
    save(timer); showTimer(); say(fa(Math.round(add / 60000)) + ' دقیقه اضافه شد'); return true;
  }
  function restart() {
    alarm('stop'); alarm('prime');
    if (!timer) return false;
    var ms = timer.last || timer.total; timer.total = ms; timer.last = ms;
    if (timer.paused) timer.left = ms; else timer.endAt = Date.now() + ms;
    save(timer); showTimer(); say('از اول شروع شد'); return true;
  }
  function cancelTimer() { if (!timer) return false; clearInterval(tick); timer = null; pending = null; save(null); say('تایمر لغو شد'); hide(); return true; }
  var ACT = {
    pause: function () { if (timer) setPaused(!timer.paused); },
    cancel: cancelTimer,
    dismiss: function () { pending = null; hide(); },
    add1: function () { addTime(1); }, add5: function () { addTime(5); }, restart: restart,
    next: function () {
      var np = pending; pending = null; if (!np) return hide();
      startTimer(np.phase === 'break' ? np.rest : np.focus, np.phase === 'break' ? 'استراحت' : 'تمرکز', np);
    },
    again: function () { var d = lastDone; if (d) startTimer(Math.round(d.ms / 60000), d.label); else hide(); }
  };

  /* ---------------------------------------------------------- actions */
  function hide() {
    clearTimeout(settleT); clearTimeout(collapseT);
    if (timer) { showTimer(); setState('compact'); return; }
    setState('hidden'); current = null;
  }
  function settle() { if (timer) { showTimer(); setState('compact'); } else hide(); }
  function activity(label, sub) {
    clearTimeout(settleT);
    render({ kind: 'action', compact: label, width: 252, view: { type: 'col', title: label, sub: sub || 'در حال انجام…', isSub: true } });
    if (state === 'hidden' || state === 'compact') setState('compact');
    say(label);
    return {
      step: function (text) { if (current && current.kind === 'action') { var s = exp.querySelector('[data-sub]'); if (s) s.textContent = KSafe.text(text, 120); ctext.textContent = KSafe.text(label, 80); measure(); } },
      done: function (text, sub) { flash('success', text || label, sub); },
      fail: function (text, sub) { flash('error', text || 'انجام نشد', sub); }
    };
  }
  function flash(kind, text, sub, ms) {
    clearTimeout(settleT);
    render({ kind: kind, compact: text, width: 252, view: { type: 'col', title: text, sub: sub } });
    if (state === 'hidden') setState('compact');
    say(text + (sub ? '، ' + sub : ''));
    settleT = setTimeout(settle, ms || 2600);
  }

  /* ------------------------------------------------- natural-language control
     One parser for the agent planner and the brain bridge, so «تایمر ۲۵ دقیقه»,
     «۵ دقیقه دیگه بهم بگو …», «پومودورو», «مکث», «چقدر مونده» all behave the same. */
  var W = { 'یک': 1, 'یه': 1, 'دو': 2, 'سه': 3, 'چهار': 4, 'پنج': 5, 'شش': 6, 'هفت': 7, 'هشت': 8, 'نه': 9, 'ده': 10, 'پانزده': 15, 'بیست': 20, 'سی': 30, 'چهل': 40, 'پنجاه': 50, 'شصت': 60 };
  function norm(s) {
    return String(s || '').replace(/[۰-۹]/g, function (d) { return DG.indexOf(d); }).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); })
      .replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function wordNum(w) { return W[w] != null ? W[w] : null; }
  function parseDur(t) {
    var m;
    if (/نیم ساعت/.test(t)) return 30;
    if (/(یه|یک) ساعت و نیم/.test(t)) return 90;
    if (/(یه|یک) ربع/.test(t) || /\bربع ساعت/.test(t)) return 15;
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*ساعت/))) return Math.round(parseFloat(m[1]) * 60);
    if ((m = t.match(/(\d+)\s*(?:دقیقه|دقیقه‌ای|دقیقه ای|min)/))) return +m[1];
    if ((m = t.match(/(یک|یه|دو|سه|چهار|پنج|شش|هفت|هشت|نه|ده|پانزده|بیست|سی|چهل|پنجاه|شصت)\s*(ساعت|دقیقه)/))) return wordNum(m[1]) * (m[2] === 'ساعت' ? 60 : 1);
    return null;
  }
  function nl(text) {
    var t = norm(text); if (!t || t.length > 200) return null;
    var hasT = /(تایمر|زمان ?سنج|کرونومتر|کورنومتر|پومودورو|پومودرو|شمارنده)/.test(t), run = !!timer;
    var m, d;
    if (/پومودورو|پومودرو/.test(t) && !/(چیه|یعنی چی|توضیح|چطوری|چیست)/.test(t)) {
      var f = (t.match(/(\d+)\s*دقیقه\s*(?:ی)?\s*(?:تمرکز|کار|مطالعه|درس)/) || [])[1], r = (t.match(/(\d+)\s*دقیقه\s*(?:ی)?\s*(?:استراحت|break)/) || [])[1], n = (t.match(/(\d+)\s*(?:دور|بار|راند|تا)(?![آ-ی])/) || [])[1];
      return { op: 'pomodoro', focus: f ? +f : 25, rest: r ? +r : 5, rounds: n ? +n : 4 };
    }
    if ((hasT || run) && /(چقدر|چند)\s*(?:دقیقه|ثانیه)?\s*(مونده|باقی|مانده|وقت)|مونده\??$|باقی ?مانده|وضعیت تایمر|تایمر.{0,8}(چطور|کجاست|چند)/.test(t)) return { op: 'status' };
    if (run && /^(?:یه |یک )?(?:لحظه )?(مکث|وایسا|توقف|متوقف|صبر کن|نگه دار)/.test(t) || (hasT && /(مکث|متوقف|نگه دار)/.test(t))) return { op: 'pause' };
    if (run && timer.paused && /(ادامه|از سر بگیر|برگرد|دوباره راه بنداز)/.test(t) || (hasT && /(ادامه بده|ادامه‌اش)/.test(t))) return { op: 'resume' };
    if ((hasT && /(لغو|کنسل|حذف|خاموش|ببند|بیخیال|نمی‌?خوام|نمیخوام|پاک)/.test(t)) || (run && /^(لغو|کنسل|بیخیال|خاموشش کن)/.test(t))) return { op: 'cancel' };
    if (run && (m = t.match(/(\d+|نیم|یک|یه|دو|سه|پنج|ده)\s*(?:دقیقه)?\s*(?:ی)?\s*(بیشتر|اضافه|دیگه|دیگر|تمدید)/) || t.match(/(?:اضافه|تمدید|زیاد)[^\d]{0,12}(\d+)\s*دقیقه/)) && !/(بذار|بزار|بگذار|شروع)/.test(t)) { var q = (parseDur(t) || (m[1] === 'نیم' ? 1 : +m[1]) || 5); return { op: 'add', minutes: Math.min(60, q) }; }
    if ((hasT || run) && /(از اول|ریست|ری ?استارت|شروع مجدد|دوباره از اول)/.test(t)) return { op: 'restart' };
    if ((m = t.match(/(?:(?:بعد از|تا|توی|تو)\s*)?(.{1,24}?)\s*(?:دیگه|دیگر)?\s*(?:بهم بگو|به من بگو|یادم بنداز|یادآوری کن|خبرم کن|صدام کن)\s*(.*)$/)) && (d = parseDur(m[1])) && /(دیگه|بعد|تا|توی)/.test(t))
      return { op: 'start', minutes: d, label: KSafe.text((m[2] || '').replace(/^که\s*/, ''), 60) || 'یادآوری' };
    if (hasT && /(بذار|بزار|بگذار|شروع|بساز|راه بنداز|فعال|تنظیم|بزن)/.test(t) || (hasT && (d = parseDur(t)))) {
      d = parseDur(t) || 25;
      var lab = (t.match(/برای\s+(.{2,30}?)(?:\s+(?:تایمر|بذار|بزار|\d)|$)/) || [])[1];
      return { op: 'start', minutes: d, label: lab ? KSafe.text(lab, 40) : 'تایمر تمرکز' };
    }
    if (!hasT && (d = parseDur(t)) && /^(?:برای\s+)?(?:\S+\s+){0,2}(?:تمرکز|مطالعه|خوندن|درس)/.test(t) && /(بذار|بزار|شروع)/.test(t)) return { op: 'start', minutes: d, label: 'تمرکز' };
    return null;
  }
  var lastPick = {};
  function pick(k, arr) { var i, n = 0; do { i = (Math.random() * arr.length) | 0; } while (arr.length > 1 && i === lastPick[k] && ++n < 6); lastPick[k] = i; return arr[i]; }
  /* run a parsed command and return {ok, text}; text is plain (callers escape) */
  function exec(c) {
    if (!c) return null;
    build();
    switch (c.op) {
      case 'start': { var r = startTimer(c.minutes, c.label), mm = fa(r.minutes);
        return { ok: true, text: pick('st', ['باشه، تایمر ' + mm + ' دقیقه‌ای رو راه انداختم. بالای صفحه می‌بینیش.', 'حله! ' + mm + ' دقیقه از همین الان. موفق باشی.', 'تایمر ' + mm + ' دقیقه‌ای فعاله؛ تمرکزت رو بذار روی یه کار.', mm + ' دقیقه شروع شد. اگه خواستی مکثش کنی یا زمان اضافه کنی بگو.']) }; }
      case 'pomodoro': { var p = startPomodoro(c.focus, c.rest, c.rounds);
        return { ok: true, text: pick('pm', ['پومودورو شروع شد: ' + fa(p.rounds) + ' دور، هر دور ' + fa(p.focus) + ' دقیقه تمرکز و ' + fa(p.rest) + ' دقیقه استراحت.', 'دور اول از ' + fa(p.rounds) + ' شروع شد؛ ' + fa(p.focus) + ' دقیقه فقط کار، بعدش ' + fa(p.rest) + ' دقیقه استراحت.']) }; }
      case 'pause': if (!timer) return { ok: false, text: 'الان تایمر فعالی نداری که مکثش کنم.' };
        if (timer.paused) return { ok: true, text: 'همین الان هم مکث شده؛ بگو «ادامه بده» تا دوباره راه بیفته.' };
        setPaused(true); return { ok: true, text: pick('ps', ['مکثش کردم. هر وقت آماده بودی بگو ادامه.', 'متوقف شد؛ زمان نمی‌گذره تا خودت بگی.']) };
      case 'resume': if (!timer) return { ok: false, text: 'تایمری برای ادامه دادن نیست.' };
        if (!timer.paused) return { ok: true, text: 'تایمر داره می‌شمره، ' + fa(Math.ceil(remaining() / 60000)) + ' دقیقه‌ی دیگه مونده.' };
        setPaused(false); return { ok: true, text: pick('rs', ['ادامه پیدا کرد.', 'دوباره راه افتاد، برو که رفتیم.']) };
      case 'cancel': if (!timer) return { ok: false, text: 'تایمر فعالی ندارم که لغوش کنم.' };
        cancelTimer(); return { ok: true, text: pick('cn', ['تایمر لغو شد.', 'باشه، تایمر رو برداشتم.']) };
      case 'add': if (!timer) return { ok: false, text: 'تایمر فعالی نیست که بهش زمان اضافه کنم؛ بگو «تایمر ۲۰ دقیقه» تا یکی بسازم.' };
        addTime(c.minutes); return { ok: true, text: fa(c.minutes) + ' دقیقه بهش اضافه کردم؛ حالا ' + fa(Math.ceil(remaining() / 60000)) + ' دقیقه مونده.' };
      case 'restart': if (!timer) return { ok: false, text: 'تایمری در جریان نیست.' };
        restart(); return { ok: true, text: 'از اول شروعش کردم.' };
      case 'status': if (!timer) return { ok: true, text: 'الان تایمری فعال نیست.' };
        var left = remaining(), mins = Math.floor(left / 60000), secs = Math.ceil((left % 60000) / 1000);
        return { ok: true, text: (timer.paused ? 'مکث شده؛ ' : '') + (mins ? fa(mins) + ' دقیقه و ' : '') + fa(secs) + ' ثانیه مونده.' };
    }
    return null;
  }

  root.CaspierIsland = {
    startTimer: startTimer, startPomodoro: startPomodoro, pause: function () { return setPaused(true); }, resume: function () { return setPaused(false); },
    addTime: addTime, restart: restart, cancel: cancelTimer, nl: nl, exec: exec,
    activity: activity, flash: flash, hide: hide,
    surface: function (kind, title, data) {
      clearTimeout(settleT); clearTimeout(collapseT);
      render({ kind:kind, compact:title, width:260, view:Object.assign({}, data, {type:'deck',kind:kind,title:KSafe.text(title,80)}) });
      setState('expanded'); say(title);
    },
    timer: function () { return timer ? { endAt: timer.endAt, paused: timer.paused, leftMs: remaining(), label: timer.label, plan: timer.plan } : null; },
    state: function () { return { state: state, kind: current ? current.kind : null }; },
    _finish: function () { if (timer) finishTimer(false); }
  };
  /* bounded-agent runs → island. Only runs that DO something are shown;
     pure read answers (L1-only plans) stay in the chat. */
  var VIEW_FA = { home: 'خانه', practice: 'تمرین', coach: 'کاسپیر', progress: 'پیشرفت', profile: 'پروفایل', mistakeLab: 'آزمایشگاه اشتباهات', exam: 'شبیه‌سازی آزمون' };
  var TOOL_FA = { get_context: 'خواندن وضعیت', resolve_topic: 'پیدا کردن مبحث', start_practice: 'شروع تمرین', create_review_set: 'ساخت مجموعه‌ی مرور',
    navigate_to: 'باز کردن صفحه', island_timer: 'کنترل تایمر', island_status: 'خواندن تایمر', learning_snapshot: 'خواندن مدل یادگیری', start_targeted_practice: 'شروع تمرین هدفمند' };
  function goalFa(g) {
    if (!g) return 'کاسپیر در حال انجام کار';
    if (g.indexOf('navigate:') === 0) return 'باز کردن «' + (VIEW_FA[g.slice(9)] || g.slice(9)) + '»';
    return ({ practice: 'شروع جلسه‌ی تمرین', review: 'آماده‌سازی مرور', 'adaptive:targeted': 'تمرین روی همان اشتباه' })[g] || null;
  }
  var runs = {};
  if (root.Agent && root.Agent.on) root.Agent.on(function (type, d) {
    if (d && /^surface:/.test(d.goal || '')) return;
    if (type === 'run_start') { var label = goalFa(d.goal); if (label) runs[d.runId] = activity(label, 'گام ۱ از ' + fa(d.total)); }
    else if (type === 'step' && runs[d.runId]) runs[d.runId].step((d.ok ? '✓ ' : '✕ ') + (TOOL_FA[d.tool] || d.tool) + ' · گام ' + fa(d.index) + ' از ' + fa(d.total || d.index));
    else if (type === 'run_end' && runs[d.id]) {
      var h = runs[d.id]; delete runs[d.id];
      if (d.status === 'completed') h.done(goalFa(d.goal) || 'انجام شد', 'انجام شد · ' + fa(d.steps.length) + ' گام');
      else h.fail('انجام نشد', d.status === 'cancelled' ? 'لغو شد' : 'جزئیات در گفتگو');
    }
  });
  if (doc) { if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', build); else build(); }
})(window);
