
/* ============================================================================
   کاسپیر — TOOLS + BOUNDED AGENT  (phase 2)
   A real OBSERVE → PLAN → SELECT TOOL → EXECUTE → INSPECT → VERIFY → UPDATE
   → CONTINUE/STOP loop over a typed tool registry.

   Honest scope: the PLANNER is deterministic (Persian cue rules + app context),
   not an LLM. The registry/loop is the stable contract; an LLM planner can be
   plugged in via Agent.setPlanner() later and gets exactly the same tools,
   permission levels, budgets and audit log — it cannot call anything else.

   Permission levels: L0 answer · L1 read · L2 navigate/highlight ·
   L3 reversible user-facing action. Nothing above L3 is registered: this is a
   client-only build with no server, so there is nothing privileged to call.
   ========================================================================== */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------ schema */
  function validate(schema, v, path) {
    path = path || 'input';
    if (!schema) return null;
    if (schema.type === 'object') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return path + ' must be object';
      var req = schema.required || [];
      for (var i = 0; i < req.length; i++) if (v[req[i]] === undefined || v[req[i]] === null) return path + '.' + req[i] + ' required';
      for (var k in v) {
        if (!schema.props || !schema.props[k]) return path + '.' + k + ' not allowed';       // closed schemas: no smuggled args
        var e = validate(schema.props[k], v[k], path + '.' + k); if (e) return e;
      }
      return null;
    }
    if (schema.type === 'string') {
      if (typeof v !== 'string') return path + ' must be string';
      if (schema.maxLength && v.length > schema.maxLength) return path + ' too long';
      if (schema.enum && schema.enum.indexOf(v) < 0) return path + ' not in allowlist';
      return null;
    }
    if (schema.type === 'integer') {
      if (typeof v !== 'number' || v % 1 !== 0) return path + ' must be integer';
      if (schema.min != null && v < schema.min) return path + ' < ' + schema.min;
      if (schema.max != null && v > schema.max) return path + ' > ' + schema.max;
      return null;
    }
    return null;
  }

  /* ---------------------------------------------------------- registry */
  var tools = Object.create(null);
  var audit = [];
  /* lifecycle events: the activity island (and tests) observe real runs */
  var listeners = [], MAX_LISTENERS = 32;
  function emit(type, data) { listeners.slice().forEach(function (fn) { try { fn(type, data); } catch (e) {} }); }
  /* ---------- v12.6 security helpers: abort plumbing, deep clone/freeze, sync SHA-256 hash chain ---------- */
  function MiniSignal() { this.aborted = false; this.reason = undefined; this._l = []; }
  MiniSignal.prototype.addEventListener = function (t, fn) { if (t === 'abort') this._l.push(fn); };
  MiniSignal.prototype.removeEventListener = function (t, fn) { this._l = this._l.filter(function (x) { return x !== fn; }); };
  function MiniAbort() { this.signal = new MiniSignal(); }
  MiniAbort.prototype.abort = function (why) { var sg = this.signal; if (sg.aborted) return; sg.aborted = true; sg.reason = why; sg._l.slice().forEach(function (f) { try { f({ type: 'abort' }); } catch (e) {} }); };
  var AC = root.AbortController || MiniAbort;
  function abortErr(msg, code) { return Object.assign(new Error(msg || 'cancelled'), { code: code || 'CANCELLED' }); }
  var BADKEY = { '__proto__': 1, constructor: 1, prototype: 1 };
  function deepClone(v, d) {
    d = d || 0; if (d > 6) return '[depth]';
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string') return v.length > 2000 ? v.slice(0, 2000) + '…' : v;
    if (Array.isArray(v)) return v.slice(0, 50).map(function (x) { return deepClone(x, d + 1); });
    if (typeof v === 'object') { var o = {}, ks = Object.keys(v).slice(0, 50); ks.forEach(function (k) { if (!BADKEY[k]) o[k] = deepClone(v[k], d + 1); }); return o; }
    return undefined;
  }
  function deepFreeze(o) { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.keys(o).forEach(function (k) { deepFreeze(o[k]); }); } return o; }
  function sha256(str) {
    var K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    var b = unescape(encodeURIComponent(str)), l = b.length, w = [], i, j;
    for (i = 0; i < l; i++) w[i >> 2] |= b.charCodeAt(i) << (24 - (i % 4) * 8);
    w[l >> 2] |= 0x80 << (24 - (l % 4) * 8); w[(((l + 8) >> 6) << 4) + 15] = l * 8;
    function R(x, n) { return (x >>> n) | (x << (32 - n)); }
    for (i = 0; i < w.length; i += 16) {
      var a = H.slice(), x = new Array(64);
      for (j = 0; j < 64; j++) {
        if (j < 16) x[j] = w[i + j] | 0; else { var s0 = R(x[j-15],7) ^ R(x[j-15],18) ^ (x[j-15] >>> 3), s1 = R(x[j-2],17) ^ R(x[j-2],19) ^ (x[j-2] >>> 10); x[j] = (x[j-16] + s0 + x[j-7] + s1) | 0; }
        var t1 = (a[7] + (R(a[4],6) ^ R(a[4],11) ^ R(a[4],25)) + ((a[4] & a[5]) ^ (~a[4] & a[6])) + K[j] + x[j]) | 0;
        var t2 = ((R(a[0],2) ^ R(a[0],13) ^ R(a[0],22)) + ((a[0] & a[1]) ^ (a[0] & a[2]) ^ (a[1] & a[2]))) | 0;
        a = [(t1 + t2) | 0, a[0], a[1], a[2], (a[3] + t1) | 0, a[4], a[5], a[6]];
      }
      for (j = 0; j < 8; j++) H[j] = (H[j] + a[j]) | 0;
    }
    return H.map(function (h) { return ('00000000' + (h >>> 0).toString(16)).slice(-8); }).join('');
  }
  var AUDIT_SEQ = 0, AUDIT_HEAD = '0'.repeat(64);
  function chainHash(rec) { return sha256(JSON.stringify([rec.seq, rec.prev, rec.runId, rec.step, rec.tool, rec.input, rec.at, rec.ok, rec.ms, rec.error || null, rec.output === undefined ? null : rec.output])); }

  function register(def) {
    ['name', 'level', 'run'].forEach(function (k) { if (def[k] === undefined) throw new Error('tool missing ' + k); });
    if (!/^L[0-3]$/.test(def.level)) throw new Error('level out of range for client build: ' + def.level);
    if (def.run.length < 3 && def.sync !== true) throw new Error('tool ' + def.name + ' must accept an AbortSignal (run(input, env, signal)) or declare sync:true');
    def.timeoutMs = def.timeoutMs || 3000;
    def.retries = def.idempotent === true ? (def.retries || 0) : 0;     /* never auto-retry a non-idempotent tool */
    tools[def.name] = def;
  }

  function withTimeout(p, ms, name, ctl) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { var e = new Error(name + ' timed out after ' + ms + 'ms'); e.code = 'TIMEOUT'; try { ctl && ctl.abort(e); } catch (x) {} rej(e); }, ms);
      Promise.resolve(p).then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
  }

  function callTool(name, input, run) {
    var def = tools[name];
    var rec = { seq: ++AUDIT_SEQ, prev: AUDIT_HEAD, runId: run.id, step: run.steps.length + 1, tool: name, input: deepClone(input), at: Date.now() };
    function done(ok, out, err) {
      rec.ok = ok; rec.ms = Date.now() - rec.at; if (err) rec.error = String(err.message || err); if (ok) rec.output = deepClone(summarize(out));
      rec.hash = chainHash(rec); AUDIT_HEAD = rec.hash;
      deepFreeze(rec);
      audit.push(rec); if (audit.length > 200) audit.shift();
      run.steps.push(rec);
      emit('step', { runId: run.id, goal: run.goal, tool: name, ok: ok, index: run.steps.length, total: run.planned, error: rec.error || null });
      return ok ? out : Promise.reject(err);
    }
    if (!def) return done(false, null, new Error('unknown tool ' + name));
    if (levelNum(def.level) > levelNum(run.maxLevel)) return done(false, null, Object.assign(new Error('permission denied: ' + name + ' needs ' + def.level), { code: 'DENIED' }));
    var err = validate(def.input, input || {});
    if (err) return done(false, null, Object.assign(new Error('invalid input: ' + err), { code: 'INVALID' }));
    if (run.cancelled) return done(false, null, Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
    var attempt = 0;
    function go() {
      if (run.ac.signal.aborted) return Promise.reject(abortErr('cancelled'));
      var ctl = new AC(), onAbort = function () { try { ctl.abort(); } catch (e) {} };
      run.ac.signal.addEventListener('abort', onAbort);
      var ms = Math.max(1, Math.min(def.timeoutMs, run.deadline - Date.now()));
      function cleanup() { try { run.ac.signal.removeEventListener('abort', onAbort); } catch (e) {} }
      /* a tool that THROWS synchronously must become a rejection (audit + failure count + finish() must still happen) */
      var p;
      try { p = def.run(input || {}, run.env, ctl.signal); } catch (e) { p = Promise.reject(e); }
      return withTimeout(p, ms, name, ctl).then(function (out) {
        if (ctl.signal.aborted || run.ac.signal.aborted) throw abortErr('cancelled');
        var oe = def.output ? validate(def.output, out, 'output') : null;
        if (oe) throw Object.assign(new Error('invalid output: ' + oe), { code: 'BAD_OUTPUT' });
        if (def.verify && !def.verify(input || {}, out, run.env)) throw Object.assign(new Error('verification failed'), { code: 'UNVERIFIED' });
        cleanup(); return out;
      }).catch(function (e) {
        cleanup(); try { ctl.abort(); } catch (x) {}                       /* error/timeout: terminate whatever is still running */
        if (attempt++ < def.retries && def.idempotent === true && e.code !== 'INVALID' && e.code !== 'TIMEOUT' && !run.cancelled && !run.ac.signal.aborted) return go();
        throw e;
      });
    }
    return go().then(function (o) { return done(true, o); }, function (e) { return done(false, null, e); });
  }
  function levelNum(l) { return +String(l).slice(1); }
  function summarize(o) { try { var s = JSON.stringify(o); return s && s.length > 300 ? s.slice(0, 300) + '…' : o; } catch (e) { return '[unserializable]'; } }

  /* ------------------------------------------------------------- planner
     Returns { goal, steps:[{tool, input|fn(prevResults)}], compose(results) } or null. */
  var VIEWS = { 'آزمایشگاه اشتباه': 'mistakeLab', 'اشتباهاتم': 'mistakeLab', 'پیشرفت': 'progress', 'نمودار': 'progress',
    'آزمون': 'exam', 'شبیه‌سازی': 'exam', 'پروفایل': 'profile', 'تنظیمات': 'profile', 'خانه': 'home', 'کاسپیر': 'coach' };
  var NAV_CUE = /(کجاست|کجا(ست| هست)|برو به|برو سراغ|ببرم|نشونم بده|نشانم بده|باز کن|بازش کن)/;
  var PRACTICE_CUE = /(س(?:ؤا|وا)ل|تمرین|تست)[^]*?(بده|بپرس|شروع|بیار)|شروع تمرین|س(?:ؤا|وا)ل مشابه/;
  var REVIEW_CUE = /(مرور|ریویو|دوره کنم)/;
  var THIS_TOPIC = /(همین|این) (مبحث|موضوع|فصل)|مشابه/;

  function norm(s) { return String(s || '').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\u200c/g,' ').replace(/[۰-۹]/g,function(d){return String(d.charCodeAt(0)-1776);}).replace(/\s+/g, ' ').trim(); }

  /* adaptive coach cues: answered from the learner model, not from prose */
  var AD_EXACT = /(دقیقا|دقیقاً|همون|همان|روی).{0,25}(اشتباه|بدفهمی|غلط|اشتباهم)/;
  var AD_WHYQ = /چرا (این|همین) (س(?:ؤا|وا)ل)|چرا این رو (دادی|پرسیدی|آوردی)/;
  var AD_WHYWRONG = /چرا .{0,30}(غلط|اشتباه)|کجا(ی کارم)? (رو )?(اشتباه|غلط)/;
  var AD_WEAK = /ضعیف ?(‌)?ترین|کجا(م)? ضعیف|نقطه(‌| )?ی? ضعف/;
  var AD_NEXT = /(چی|چه چیزی|کدوم( مبحث)?) (رو )?تمرین کنم|قدم بعدی|بعد(ش)? چی (کار کنم|بخونم|تمرین کنم)/;
  function pct(x) { return x == null ? '—' : Math.round(x * 100) + '٪'; }
  function adaptivePlan(t) {
    if (!root.AdaptiveEngine || !root.CaspierData || !root.CaspierData.adaptiveOn) return null;
    if (AD_EXACT.test(t) && /(س(?:ؤا|وا)ل|تمرین|بپرس|بده)/.test(t)) return { goal: 'adaptive:targeted', steps: [
      { tool: 'learning_snapshot', input: {} },
      { tool: 'start_targeted_practice', input: function (r) { var m = r[0].misconceptions[0]; var c = m ? m.concept : (r[0].current && !r[0].current.correct ? r[0].current.concept : null); if (!c) throw new Error('nothing to target'); return { concept: c }; } }
    ], compose: function (r) { var m = r[0].misconceptions[0];
      return m ? 'سؤال‌ها را روی «' + m.concept + '» گذاشتم، دقیقاً سراغ «' + m.description + '» (' + m.evidence + ' شاهد، وضعیت: ' + STATUS_FA[m.status] + ').'
               : 'سؤال‌ها را روی «' + r[1].concept + '» گذاشتم، همان مفهومی که آخرین بار اشتباه شد.'; } };
    if (AD_WHYQ.test(t)) return { goal: 'adaptive:why_question', steps: [{ tool: 'explain_decision', input: {} }],
      compose: function (r) { var d = r[0];
        if (!d) return 'هنوز سؤالی با موتور تطبیقی انتخاب نشده که بتوانم دلیلش را بگویم.';
        return 'نوع انتخاب: «' + (root.AdaptiveEngine.STRATEGY_FA[d.strategy] || d.strategy) + '». ' + d.reasons.join(' ') + ' (از بین ' + d.candidateCount + ' سؤال' + (d.outcome ? '؛ نتیجه: ' + (d.outcome.correct ? 'درست' : 'نادرست') : '') + ')'; } };
    if (AD_WHYWRONG.test(t)) return { goal: 'adaptive:why_wrong', steps: [{ tool: 'learning_snapshot', input: {} }],
      compose: function (r) { var c = r[0];
        if (!c.liveAttempts) return 'هنوز هیچ پاسخی از خودت ثبت نشده؛ چند سؤال بزن تا الگوی واقعی‌ات معلوم شود.';
        var parts = [];
        if (c.recentErrorTypes.length) parts.push('در ۱۰ پاسخ اخیر، بیشترین نوع خطا «' + c.recentErrorTypes[0].fa + '» بوده (' + c.recentErrorTypes[0].n + ' بار).');
        if (c.misconceptions.length) parts.push('محتمل‌ترین بدفهمی: «' + c.misconceptions[0].description + '» روی «' + c.misconceptions[0].concept + '» — ' + STATUS_FA[c.misconceptions[0].status] + '، ' + c.misconceptions[0].evidence + ' شاهد.');
        var weakPre = (c.prerequisites || []).filter(function (p) { return p.mastery != null && p.mastery < 55; });
        if (weakPre.length) parts.push('پیش‌نیاز «' + weakPre[0].concept + '» هم حدود ' + weakPre[0].mastery + '٪ است؛ شاید مشکل از پایه باشد نه حفظ کردن.');
        if (!parts.length) parts.push('پاسخ‌های اخیرت الگوی خطای مشخصی نشان نمی‌دهد.');
        return parts.join(' '); } };
    if (AD_WEAK.test(t)) return { goal: 'adaptive:weakest', steps: [{ tool: 'learning_snapshot', input: {} }],
      compose: function (r) { var w = r[0].weakest;
        if (!w.length) return 'هنوز از خودت پاسخی ثبت نشده؛ نقشه‌ی فعلی فقط برآورد اولیه است.';
        return 'براساس پاسخ‌های خودت، ضعیف‌ترین مفهوم «' + w[0].concept + '» است (حدود ' + w[0].mastery + '٪ از ' + w[0].n + ' پاسخ)' + (w[1] ? '، بعد «' + w[1].concept + '» (' + w[1].mastery + '٪).' : '.'); } };
    if (AD_NEXT.test(t)) return { goal: 'adaptive:next', steps: [{ tool: 'preview_next', input: {} }],
      compose: function (r) { var p = r[0]; if (!p) return 'فعلاً پیشنهادی ندارم.';
        return 'پیشنهاد بعدی: «' + p.concept + '» (' + p.explain.strategyFa + '). ' + p.explain.reasons[0] + ' بگو «شروع تمرین» تا همین را بیاورم.'; } };
    return null;
  }
  var STATUS_FA = { suspected: 'احتمالی', active: 'تکرارشونده', confirmed: 'تأییدشده', resolving: 'در حال رفع', resolved: 'رفع‌شده' };

  function singlePlanner(text, env) {
    var t = norm(text);
    if (!t) return null;
    var surface = null, content = '';
    if (/(تنفس|نفس|آرام سازی)/.test(t) && /(شروع|باز کن|بذار|راه بنداز|کمک کن)/.test(t)) surface='breathing';
    if (/(شمارنده)/.test(t) && /(شروع|باز کن|بذار|بساز)/.test(t)) surface='counter';
    if (/(چک لیست|چک‌لیست|مسیر جلسه)/.test(t) && /(شروع|باز کن|بساز|بده)/.test(t)) surface='checklist';
    if (/(کارنامه|خلاصه عملکرد|گزارش یادگیری)/.test(t) && /(نشون|نشان|باز کن|بده)/.test(t)) surface='recap';
    if (/(قدم بعدی)/.test(t) && /(اکشن بار|نوار|باز کن)/.test(t)) surface='route';
    if (/^(یادداشت|یادداشت کن|یادداشت بساز)/.test(t)) {surface='note';content=String(text).replace(/^یادداشت(?: کن| بساز)?\s*[:：]?\s*/,'').slice(0,2000);}
    if(surface) return {goal:'surface:'+surface,steps:[{tool:'open_surface',input:{kind:surface,text:content}}],
      compose:function(r){return r[0].text;}};
    var ext=extPlan(t,text); if(ext) return ext;
    var pref=null;
    if(/(دارک مود|حالت تاریک|تم تاریک)/.test(t)&&/(فعال|روشن|کن|بذار)/.test(t))pref={key:'theme',value:'dark'};
    if(/(تم روشن|حالت روشن)/.test(t)&&/(فعال|کن|بذار)/.test(t))pref={key:'theme',value:'light'};
    if(/(حالت سبک|کم مصرف)/.test(t)&&/(فعال|کن|بذار)/.test(t))pref={key:'performance',value:'lite'};
    if(/(انیمیشن|حرکت)/.test(t)&&/(خاموش|غیرفعال|متوقف)/.test(t))pref={key:'motion',value:'still'};
    if(pref)return {goal:'settings:'+pref.key,steps:[{tool:'set_preference',input:pref}],compose:function(r){return r[0].text;}};
    var goal=t.match(/هدف (?:روزانه|مطالعه).*?(\d{1,3})\s*دقیقه/);
    if(goal)return {goal:'settings:goal',steps:[{tool:'set_study_goal',input:{minutes:Math.max(10,Math.min(180,+goal[1]))}}],compose:function(r){return r[0].text;}};
    if(/چه (کارهایی|کار هایی|قابلیت هایی)|چی کار می تونی|چه ابزارهایی/.test(t))return {goal:'capabilities',steps:[{tool:'capabilities',input:{}}],
      compose:function(r){return r[0].text;}};
    var ap = adaptivePlan(t); if (ap) return ap;
    var cmd = (root.CaspierIsland && root.CaspierIsland.nl) ? root.CaspierIsland.nl(text) : null;
    if (cmd) return { goal: 'timer:' + cmd.op, steps: [{ tool: cmd.op === 'status' ? 'island_status' : 'island_timer', input: cmd }],
      compose: function (r) { return (r[0] && r[0].text) || 'انجام شد.'; } };
    if (NAV_CUE.test(t)) {
      for (var k in VIEWS) if (t.indexOf(k) >= 0) {
        var view = VIEWS[k];
        return { goal: 'navigate:' + view, steps: [{ tool: 'navigate_to', input: { view: view } }],
          compose: function () { return 'بازش کردم: «' + VIEW_FA[view] + '».'; } };
      }
    }
    if (PRACTICE_CUE.test(t)) {
      return { goal: 'practice', steps: [
        { tool: 'get_context', input: {} },
        { tool: 'resolve_topic', input: { text: t.slice(0, 200) } },
        { tool: 'start_practice', input: function (r) { return r[1].topic ? { topic: r[1].topic } : {}; } }
      ], compose: function (r) {
        var rt = r[1];
        return 'جلسه‌ی تمرین را شروع کردم' + (rt.topic ? ' روی «' + rt.topic + '»' : '') + '. '
          + ({ text: 'چون اسمش را گفتی.', context: 'چون همین الان روی این مبحث بودی.', weakest: 'چون ضعیف‌ترین مبحثت است.' }[rt.from] || '');
      } };
    }
    if (REVIEW_CUE.test(t)) {
      return { goal: 'review', steps: [
        { tool: 'create_review_set', input: { max: 5 } },
        { tool: 'start_practice', input: function (r) { return r[0].items.length ? { topic: r[0].items[0].topic } : {}; } }
      ], compose: function (r) {
        var it = r[0].items;
        if (!it.length) return 'فعلاً هیچ مفهومی سررسید مرور ندارد؛ یک جلسه‌ی تطبیقی معمولی شروع کردم.';
        return it.length + ' مفهوم سررسید مرور دارند (' + it.map(function (x) { return x.concept; }).join('، ') + '). از اولی شروع کردم.';
      } };
    }
    return null;
  }
  /* Compound instructions are fully recognised before anything runs.
     Each dependent step receives only its own sub-plan's results. */
  function defaultPlanner(text, env){
    var parts=String(text||'').split(/\s*(?:[؛;\n]|\s+و بعد\s+|\s+بعدش\s+|\s+سپس\s+)\s*/).filter(function(x){return x.trim();});
    if(parts.length<=1)return singlePlanner(text,env);
    if(parts.length>3)return {goal:'clarify',steps:[],compose:function(){return 'برای اینکه چیزی جا نیفتد، حداکثر سه دستور مشخص را در یک پیام بفرست.';}};
    var plans=parts.map(function(p){return singlePlanner(p,env);});
    if(plans.some(function(p){return !p;}))return null;
    var all=[],composers=[];
    plans.forEach(function(p){
      var offset=all.length;
      p.steps.forEach(function(s){all.push({tool:s.tool,input:typeof s.input==='function'?function(r){return s.input(r.slice(offset));}:s.input});});
      composers.push(function(r){return p.compose(r.slice(offset,offset+p.steps.length));});
    });
    if(all.length>6)return {goal:'clarify',steps:[],compose:function(){return 'این درخواست چند مرحله‌ی وابسته دارد. اول یکی از کارها را جدا بفرست تا کامل انجامش بدهم.';}};
    return {goal:plans.every(function(p){return /^surface:/.test(p.goal);})?'surface:compound':'compound',steps:all,
      compose:function(r){return composers.map(function(f){return f(r);}).join('\n');}};
  }
  var VIEW_FA = { home: 'خانه', practice: 'تمرین', coach: 'کاسپیر', progress: 'پیشرفت', profile: 'پروفایل', mistakeLab: 'آزمایشگاه اشتباهات', exam: 'شبیه‌سازی آزمون' };
  var planner = defaultPlanner;

  /* ------------------------------------------------------------- loop */
  var RUN_SEQ = 0, active = null;
  function run(text, opts) {
    opts = opts || {};
    var env = opts.env || root.AgentEnv || {};
    var plan;
    try { plan = planner(String(text || '').slice(0,12000), env); }
    catch(e) { return Promise.resolve({status:'plan_error',text:'درخواست را نتوانستم به کارهای مشخص تبدیل کنم؛ ساده‌تر بگو چه کاری انجام بدهم.',steps:[]}); }
    if (!plan) return Promise.resolve(null);                      // not an agent task; caller uses the coach
    return exec(plan, opts, env);
  }
  function exec(plan, opts, env) {
    var r = { id: 'run-' + (++RUN_SEQ), goal: plan.goal, steps: [], results: [], failures: 0,
      maxSteps: opts.maxSteps || 6, maxFailures: opts.maxFailures || 2, deadline: Date.now() + (opts.budgetMs || 8000),
      maxLevel: opts.maxLevel || 'L3', cancelled: false, env: env, status: 'running', ac: new AC() };
    if (active) { active.cancelled = true; try { active.ac.abort(); } catch (e) {} }                          // one run at a time: newest wins
    active = r;
    r.planned = plan.steps.length;
    emit('run_start', { runId: r.id, goal: r.goal, total: r.planned });
    var i = 0;
    function next() {
      if (r.cancelled) return finish('cancelled');
      if (i >= plan.steps.length) return finish('completed');
      if (r.steps.length >= r.maxSteps) return finish('budget_exhausted');
      if (Date.now() > r.deadline) return finish('deadline');
      var st = plan.steps[i];
      var input;
      try { input = typeof st.input === 'function' ? st.input(r.results) : st.input; }
      catch (e) { r.failures++; return finish('plan_error'); }
      return callTool(st.tool, input, r).then(function (out) { r.results.push(out); i++; return next(); },
        function () { r.failures++; return r.failures >= r.maxFailures || !plan.steps[i].optional ? finish('failed') : (i++, next()); });
    }
    function finish(status) {
      r.status = status; if (active === r) active = null;
      try { r.ac.abort(); } catch (e) {}                                   /* budget/deadline/failure: abort anything unfinished */
      var text = null;
      if (status === 'completed') { try { text = plan.compose(r.results); } catch (e) { text = null; } }
      if (!text) text = status === 'cancelled' ? 'این درخواست متوقف شد.' : 'این کار کامل نشد.' +
        (r.results.length ? ' '+r.results.length+' مرحله انجام شده؛ مراحل بعدی اجرا نشدند.' : ' هیچ مرحله‌ای با موفقیت انجام نشد.') +
        ' دوباره امتحان کن یا درخواست را به کارهای کوچک‌تر تقسیم کن.';
      var res = { id: r.id, goal: r.goal, status: status, text: text, steps: r.steps.map(function (x) { return deepClone(x); }), failures: r.failures };
      if (plan.expose) res.data = deepClone(r.results);                  /* internal plans (askOnline) return their structured result, text plans never do */
      emit('run_end', res);
      return res;
    }
    return next();
  }

  /* ------------------------------------------------------ built-in tools
     UI-touching tools go through env.ui so they are testable and so the agent
     can only reach functions explicitly exposed to it. */
  var VIEW_ENUM = ['home', 'practice', 'coach', 'progress', 'profile', 'mistakeLab', 'exam'];
  register({ name: 'get_context', sync: true, level: 'L1', description: 'compact application context snapshot',
    input: { type: 'object', props: {} },
    run: function () { return root.ContextFabric ? root.ContextFabric.snapshot() : {}; } });
  register({ name: 'resolve_topic', sync: true, level: 'L1', description: 'which topic the user means',
    input: { type: 'object', required: ['text'], props: { text: { type: 'string', maxLength: 200 } } },
    run: function (inp) {
      var topics = (root.CaspierData && root.CaspierData.topics) || [];
      for (var i = 0; i < topics.length; i++) if (inp.text.indexOf(topics[i]) >= 0) return { topic: topics[i], from: 'text' };
      if (THIS_TOPIC.test(inp.text) && root.ContextFabric) { var a = root.ContextFabric.activeTopic(); if (a) return { topic: a.topic, from: 'context' }; }
      var m = (root.CaspierData && root.CaspierData.state && root.CaspierData.state.mastery) || {};
      var w = Object.keys(m).sort(function (a, b) { return m[a] - m[b]; })[0];
      return w ? { topic: w, from: 'weakest' } : { topic: null, from: 'none' };
    } });
  register({ name: 'create_review_set', sync: true, level: 'L1', description: 'concepts whose spaced review is due',
    input: { type: 'object', props: { max: { type: 'integer', min: 1, max: 20 } } },
    run: function (inp) {
      var h = (root.CaspierData && root.CaspierData.state && root.CaspierData.state.history) || {}, now = Date.now(), items = [];
      for (var c in h) if (h[c].dueAt && h[c].dueAt <= now) items.push({ concept: c, topic: h[c].topic, overdueMin: Math.round((now - h[c].dueAt) / 60000) });
      items.sort(function (a, b) { return b.overdueMin - a.overdueMin; });
      return { items: items.slice(0, inp.max || 5) };
    } });
  register({ name: 'navigate_to', sync: true, level: 'L2', description: 'open a view or screen',
    input: { type: 'object', required: ['view'], props: { view: { type: 'string', enum: VIEW_ENUM } } },
    run: function (inp, env) {
      if (!env.ui || !env.ui.navigate) throw Object.assign(new Error('no UI adapter'), { code: 'UNAVAILABLE' });
      return env.ui.navigate(inp.view);
    },
    verify: function (inp, out, env) { return !env.ui.current || env.ui.current() === inp.view; } });
  register({ name: 'start_practice', sync: true, level: 'L3', description: 'start an adaptive practice session (reversible: user can close it)',
    input: { type: 'object', props: { topic: { type: 'string', maxLength: 60 } } },
    run: function (inp, env) {
      if (inp.topic && root.CaspierData && root.CaspierData.topics.indexOf(inp.topic) < 0) throw Object.assign(new Error('unknown topic'), { code: 'INVALID' });
      if (!env.ui || !env.ui.startPractice) throw Object.assign(new Error('no UI adapter'), { code: 'UNAVAILABLE' });
      return env.ui.startPractice(inp.topic || null);
    },
    verify: function (inp, out, env) { return !env.ui.practiceOpen || env.ui.practiceOpen(); } });

  /* adaptive tools: read-only views of the local learner model + one
     reversible action. Inputs are allowlisted against the concept graph. */
  register({ name: 'learning_snapshot', sync: true, level: 'L1', description: 'compact adaptive learner context',
    input: { type: 'object', props: {} },
    run: function () { return root.CaspierData.call('/api/adaptive/context', null); } });
  register({ name: 'explain_decision', sync: true, level: 'L1', description: 'why the last question was selected',
    input: { type: 'object', props: { id: { type: 'string', maxLength: 80 } } },
    run: function (inp) { return root.CaspierData.call('/api/adaptive/decision', inp.id ? { id: inp.id } : {}); } });
  register({ name: 'preview_next', sync: true, level: 'L1', description: 'rank candidates without serving one',
    input: { type: 'object', props: {} },
    run: function () { return root.CaspierData.previewNext ? root.CaspierData.previewNext() : null; } });
  register({ name: 'start_targeted_practice', sync: true, level: 'L3', description: 'practice pinned to one concept (reversible)',
    input: { type: 'object', required: ['concept'], props: { concept: { type: 'string', maxLength: 60 } } },
    run: function (inp, env) {
      var cg = root.ConceptGraph; if (!cg || !cg.concepts[inp.concept]) throw Object.assign(new Error('unknown concept'), { code: 'INVALID' });
      if (!env.ui || !env.ui.startPractice) throw Object.assign(new Error('no UI adapter'), { code: 'UNAVAILABLE' });
      var out = env.ui.startPractice(cg.concepts[inp.concept].topic, inp.concept); out.concept = inp.concept; return out;
    },
    verify: function (inp, out, env) { return !env.ui.practiceOpen || env.ui.practiceOpen(); } });

  /* activity-island tools: the agent can run the focus timer for the student. Reversible, local, no network. */
  register({ name: 'island_timer', sync: true, level: 'L3', description: 'control the focus timer shown in the activity island',
    input: { type: 'object', required: ['op'], props: {
      op: { type: 'string', enum: ['start', 'pomodoro', 'pause', 'resume', 'cancel', 'add', 'restart'] },
      minutes: { type: 'integer', min: 1, max: 180 }, label: { type: 'string', maxLength: 60 },
      focus: { type: 'integer', min: 1, max: 180 }, rest: { type: 'integer', min: 1, max: 60 }, rounds: { type: 'integer', min: 1, max: 12 } } },
    run: function (inp) {
      if (!root.CaspierIsland || !root.CaspierIsland.exec) throw Object.assign(new Error('island unavailable'), { code: 'UNAVAILABLE' });
      return root.CaspierIsland.exec(inp);
    } });
  register({ name: 'island_status', sync: true, level: 'L1', description: 'read the focus timer state',
    input: { type: 'object', props: { op: { type: 'string', enum: ['status'] } } },
    run: function () {
      if (!root.CaspierIsland || !root.CaspierIsland.exec) throw Object.assign(new Error('island unavailable'), { code: 'UNAVAILABLE' });
      return root.CaspierIsland.exec({ op: 'status' });
    } });
  register({name:'open_surface', sync: true,level:'L3',description:'open a local live study tool',
    input:{type:'object',required:['kind'],props:{kind:{type:'string',enum:['breathing','counter','note','checklist','recap','route']},text:{type:'string',maxLength:2000}}},
    run:function(inp){if(!root.CaspierDeck)throw new Error('surface unavailable');return root.CaspierDeck.open(inp.kind,inp.text);},
    verify:function(inp,out){return out&&out.ok===true&&out.kind===inp.kind;}
  });
  register({name:'set_preference', sync: true,level:'L3',description:'update a reversible appearance preference',
    input:{type:'object',required:['key','value'],props:{key:{type:'string',enum:['theme','motion','performance']},value:{type:'string',enum:['light','dark','auto','still','full','lite']}}},
    run:function(inp){if(!root.Settings||!root.Settings.set(inp.key,inp.value))throw new Error('unsupported preference');
      return {ok:true,text:({'dark':'تم تاریک فعال شد.','light':'تم روشن فعال شد.','lite':'حالت کم‌مصرف فعال شد.','still':'حرکت‌های رابط خاموش شد.'}[inp.value]||'تنظیم تغییر کرد.')};},
    verify:function(inp){return root.Settings.get(inp.key)===inp.value;}
  });
  register({name:'set_study_goal', sync: true,level:'L3',description:'set the daily minutes target',
    input:{type:'object',required:['minutes'],props:{minutes:{type:'integer',min:10,max:180}}},
    run:function(inp){if(!root.Settings)throw new Error('settings unavailable');root.Settings.set('dailyGoal',inp.minutes);
      if(root.demoStore)root.demoStore.setItem('coach_goal_minutes',String(inp.minutes));
      if(root.renderTodayCard&&root._homeData)root.renderTodayCard(root._homeData);
      return {ok:true,text:'هدف روزانه روی '+String(inp.minutes).replace(/\d/g,function(d){return '۰۱۲۳۴۵۶۷۸۹'[d];})+' دقیقه تنظیم شد.'};}
  });

  /* ---------------- v12: full control, widget focus, how-to guide, online lookup ---------------- */
  /* a command verb must be a WHOLE word (optionally with a 1–2 letter person ending): the old pattern matched «ست» inside «است»/«دوست»/«هست»
     and «کن» inside «کنکور», so almost any sentence looked like a command ("سرعت صدا چقدر است؟" switched the sound off). */
  var ON=/(?:^|\s)(?:فعال|روشن|بذار|بزن|بگذار|عوض|تغییر|برگردون|کن|بکن)\S{0,2}(?=\s|$|[.!؟?،])/, OFF=/(?:^|\s)(?:خاموش|غیرفعال|قطع|ببند|نمایش نده)\S{0,2}(?=\s|$|[.!؟?،])/;
  var QUESTIONY=/(چرا|چطور|چگونه|چیست|چیه|کدام|کدوم|کجا|آیا|[؟?])/, APP_CTX=/(کاسپیر|اپ|اپلیکیشن|برنامه|بخش|صفحه|محیط|تنظیم|پروفایل|داشبورد|نوار|دکمه|منو|گزینه|حالت|تم|تایمر|شمارنده|یادداشت|چک ?لیست|آزمایشگاه|اطلس|تمرین|آزمون|عکس|آواتار|انیمیشن|بلور|ذخیره|پاک|هدف|تسلط|اشتباهات|پیشرفتم|نمودار|فونت|پس ?زمینه)/, APP_ACT=/(عوض|تغییر|خاموش|روشن|فعال|غیرفعال|کم ?کن|زیاد ?کن|تنظیم|بذار)/;
  var BLOCK={aiAutoModel:1,aiModel:1,aiTurbo:1,aiModelOff:1,onlineAsk:1,onlineMemory:1};
  var RULES=[
    [/(دارک|تاریک|تیره|شبانه)|(حالت|تم|مود)\s*(رو|را)?\s*شب/,'theme','dark','تم تاریک'],[/(وایت|لایت|سفید)|(حالت|تم|مود)\s*(رو|را)?\s*(روشن|روز)|روشن\s*(کن|بذار|بزن)?\s*(تم|حالت|مود)|(تم|حالت|مود).*روشن\s*(کن|بذار|بزن)/,'theme','light','تم روشن'],
    [/(تم|حالت|مود) (خودکار|سیستم)/,'theme','auto','تم خودکار'],
    [/(انیمیشن|حرکت|افکت).*(کم|خاموش|غیرفعال|متوقف|نباشه)/,'motion','still','کاهش حرکت'],
    [/(انیمیشن|حرکت|افکت).*(کامل|فعال|روشن|زیاد|بیشتر)/,'motion','full','حرکت کامل'],
    [/(انیمیشن|حرکت).*خودکار/,'motion','auto','حرکت خودکار'],
    [/(حالت سبک|کم مصرف|گوشی ضعیف|سیستم ضعیف|لگ)/,'performance','lite','حالت سبک'],
    [/(کیفیت (بالا|کامل)|حالت کامل|حالت قدرتمند)/,'performance','full','کیفیت کامل'],
    [/(رنگ|تم|اکسنت).*(آبی)/,'accent','blue','رنگ آبی'],[/(رنگ|تم|اکسنت).*(سبز)/,'accent','green','رنگ سبز'],
    [/(رنگ|تم|اکسنت).*(بنفش)/,'accent','violet','رنگ بنفش'],[/(رنگ|تم|اکسنت).*(فیروزه|تیل)/,'accent','teal','رنگ فیروزه‌ای'],
    [/(فونت|نوشته|متن).*(خیلی بزرگ|بسیار بزرگ)/,'fontSize','xl','فونت خیلی بزرگ'],[/(فونت|نوشته|متن).*(بزرگ)/,'fontSize','lg','فونت بزرگ'],
    [/(فونت|نوشته|متن).*(کوچک)/,'fontSize','sm','فونت کوچک'],[/(فونت|نوشته|متن).*(معمولی|متوسط|عادی)/,'fontSize','md','فونت معمولی'],
    [/(فونت|متن).*(سریف|نسخ|خوانا)/,'fontFamily','serif','فونت خواندنی'],[/فونت.*سیستم/,'fontFamily','system','فونت سیستم'],[/فونت.*وزیر/,'fontFamily','vazir','فونت وزیر'],
    [/(فشرده)/,'density','compact','چیدمان فشرده'],[/(گشاد|بازتر|راحت تر)/,'density','roomy','چیدمان باز'],
    [/(گوشه).*(تیز|مربع)/,'radius','square','گوشه‌های تیز'],[/(گوشه).*(نرم)/,'radius','soft','گوشه‌های نرم'],
    [/کارت.*(تخت)/,'cardStyle','flat','کارت تخت'],[/کارت.*(خطی|حاشیه)/,'cardStyle','outline','کارت خطی'],[/کارت.*(برجسته|سایه)/,'cardStyle','raised','کارت برجسته'],
    [/پس ?زمینه.*(ساده)/,'wallpaper','plain','پس‌زمینهٔ ساده'],[/پس ?زمینه.*(مش)/,'wallpaper','mesh','پس‌زمینهٔ مش'],[/پس ?زمینه.*(شفق|آرورا)/,'wallpaper','aurora','پس‌زمینهٔ شفق'],
    [/شیشه.*(کلاسیک)/,'glass','classic','شیشهٔ کلاسیک'],[/شیشه.*(مایع|لیکوئید|لیکویید)/,'glass','liquid','شیشهٔ مایع'],
    [/اعداد.*(انگلیسی|لاتین)/,'numerals','en','اعداد انگلیسی'],[/اعداد.*فارسی/,'numerals','fa','اعداد فارسی'],
    [/(کنتراست).*(کم|نرم)/,'contrast','soft','کنتراست نرم'],[/(کنتراست).*(عادی|معمولی|زیاد)/,'contrast','normal','کنتراست عادی'],
    [/(فاصله|ارتفاع).*(خطوط|سطر).*(زیاد|باز)/,'lineHeight','loose','فاصلهٔ خطوط زیاد'],[/(فاصله|ارتفاع).*(خطوط|سطر).*(کم|فشرده)/,'lineHeight','tight','فاصلهٔ خطوط کم']
  ];
  var BOOLS=[[/(صدا|افکت صوتی)/,'sound','صدا'],[/(لرزش|ویبره)/,'haptics','لرزش'],[/(خط ?کش)/,'readingRuler','خط‌کش مطالعه'],
    [/(کم ?نور|تمرکز)/,'focusDim','تمرکز نوری'],[/(تایمر|زمان ?سنج)\s*(سوال|سؤال|پرسش)|(سوال|سؤال).*(تایمر|زمان ?سنج)/,'showTimer','تایمر سؤال'],[/(پومودورو)/,'pomodoro','پومودورو'],
    [/(گرین|دانه)/,'grain','بافت کاغذی'],[/(جابه ?جایی خودکار|رفتن خودکار|سؤال بعدی خودکار)/,'autoAdvance','رفتن خودکار به سؤال بعد'],
    [/(مرور فاصله|تکرار فاصله)/,'spacedRepetition','مرور فاصله‌دار'],[/(بُر ?زدن|شافل)/,'shuffleOptions','بُر زدن گزینه‌ها'],[/(راهنمای فکر|توضیح گام)/,'showReasoning','توضیح گام‌به‌گام']];
  var WIDGETS=[[/(روند|نمودار دقت)/,'trend','.atlas-trend','progress'],[/(تسلط|مباحث)/,'mastery','.atlas-mastery','progress'],[/(dna|دی ?ان ?ای)/,'dna','.atlas-dna','progress'],
    [/(اولویت مرور|مسیر مرور)/,'road','.atlas-road','progress'],[/(نقشه مفهومی|مفاهیم)/,'concepts','.atlas-concepts','progress'],[/(قدم بعدی)/,'next','.atlas-next','progress'],
    [/(شاخص|آمار کلی|دقت کلی)/,'stats','.atlas-stats','progress'],[/(هدف امروز|هدف روزانه|حلقه)/,'today','.today-card','home'],[/(وضعیت امروز)/,'status','.home-side .side-card:last-child','home']];
  var KB={
    map:'محیط کاسپیر پنج بخش دارد: خانه (هدف امروز، وضعیت امروز، ابزارهای کوچک و پرسش سریع)، تمرین (تمرین هوشمند، سریع، آزمون و آزمایشگاه اشتباهات)، کاسپیر (گفتگو با من)، پیشرفت (اطلس یادگیری: تسلط، روند دقت، اولویت مرور، نقشه مفهومی و DNA) و پروفایل (عکس، نام، یادداشت و تنظیمات). نوار عملیات بالای صفحه تایمر و ابزارها را نگه می‌دارد.',
    theme:'برای تغییر تم: پروفایل ← تنظیمات ← تم (روشن، تاریک، خودکار). یا همین‌جا بگو «حالت تاریک فعال کن» یا «تم روشن بذار» تا خودم انجام بدهم.',
    motion:'برای کم‌کردن انیمیشن: تنظیمات ← حرکت ← «ساکن». می‌توانی بگویی «انیمیشن‌ها رو خاموش کن». برای گوشی ضعیف «حالت سبک» را روشن کن.',
    photo:'برای عکس پروفایل: پروفایل ← روی دایرهٔ نام بزن ← عکس را انتخاب کن (JPG، PNG یا WebP تا ۶ مگابایت). عکس مربعی و کوچک می‌شود و روی همین دستگاه می‌ماند.',
    name:'برای تغییر نام: پروفایل ← نام. یا بگو «اسمم رو … بذار».',
    goal:'هدف روزانه را از کارت «هدف امروز» با دکمه‌های + و − عوض کن، یا بگو «هدف روزانه ۴۵ دقیقه».',
    practice:'برای تمرین: صفحهٔ تمرین ← تمرین هوشمند (سؤال‌ها را براساس ضعف‌هایت انتخاب می‌کنم)، تمرین سریع یا آزمون. بگو «تمرین بذار از انتقال غشایی» تا مستقیم شروع کنم.',
    mistakes:'اشتباهات تکراری در «آزمایشگاه اشتباهات» (از تمرین یا بگو «اشتباهاتم رو نشون بده») جمع می‌شوند و برای هر کدام تمرین هدفمند پیشنهاد می‌شود.',
    progress:'اطلس یادگیری در «پیشرفت» است: میانگین تسلط، روند دقت، اولویت مرور، نقشه مفهومی و DNA. بگو «نمودار روند رو نشون بده» تا مستقیم ببرمت.',
    tools:'ابزارهای کوچک: تنفس یک‌دقیقه‌ای، شمارنده، یادداشت، چک‌لیست، کارنامه و قدم بعدی. بگو مثلاً «شمارنده باز کن» یا «یادداشت کن: …».',
    data:'همهٔ داده‌ها فقط روی همین دستگاه ذخیره می‌شوند. نسخهٔ JSON از پروفایل قابل کپی است.',
    lite:'اگر دستگاه کند است: تنظیمات ← کارایی ← «سبک»، یا بگو «حالت سبک فعال کن». بلور و انیمیشن‌های سنگین خاموش می‌شود.'};
  var HOWTO=[[/(عکس|آواتار|تصویر).*(پروفایل)|پروفایل.*عکس/,'photo'],[/(اسم|نام)/,'name'],[/(تم|دارک|تاریک|وایت|رنگ)/,'theme'],[/(انیمیشن|حرکت)/,'motion'],
    [/(هدف)/,'goal'],[/(اشتباه)/,'mistakes'],[/(پیشرفت|نمودار|اطلس|dna)/,'progress'],[/(ابزار|تنفس|شمارنده|یادداشت|چک ?لیست)/,'tools'],[/(تمرین|آزمون|سوال|سؤال)/,'practice'],
    [/(لگ|کند|هنگ|سبک)/,'lite'],[/(داده|ذخیره|پاک)/,'data'],[/(بخش|صفحه|محیط|برنامه|اپ|کاسپیر)/,'map']];
  function extPlan(t,text){
    var isCmd=ON.test(t)||OFF.test(t), i, r;
    if(/(تایمر|زمان ?سنج|پومودورو|کرونومتر)/.test(t)&&/(\d|[۰-۹]|دقیقه|ثانیه|ساعت|تمرکز|شروع|بذار|بزن|راه ?بنداز)/.test(t)&&!/(سوال|سؤال|پرسش)/.test(t))return null;
    var appish=APP_CTX.test(t)||APP_ACT.test(t)||t.split(' ').length<=3;     /* «چگونه حرکت زمین باعث فصل می‌شود؟» is not about the app's animation setting */
    var HOW=appish&&/(چطور(?!ه)|چطوری|چجوری|چگونه|راهنمایی|آموزش|کجاست|کجا میشه|نشونم بده چطور)/.test(t);
    var nm=String(text).match(/(?:اسمم|نامم|اسم من)\s+(?:رو|را)?\s*(.{2,40}?)\s*(?:بذار|بگذار|کن|عوض کن|تغییر بده)\s*$/);
    if(nm)return {goal:'name',steps:[{tool:'set_name',input:{name:nm[1]}}],compose:function(x){return x[0].text;}};
    if(/(دسترسی|چه تنظیماتی|همه تنظیمات|لیست تنظیمات)/.test(t)&&/(تنظیم)/.test(t))return {goal:'settings:list',steps:[{tool:'list_settings',input:{}}],compose:function(x){return x[0].text;}};
    var PERS=/(من|اطمینانم|دقتم|اشتباهاتم|مباحثم|پیشرفتم|وضعیتم|هدفم|آمارم|تنظیماتم|ضعفم|قوتم|روندم|کدوم مبحث|چقدر خوندم|چی بخونم)/.test(t);
    if(!HOW&&PERS){var DR=[[/(تنظیمات)/,'settings'],[/(اطمینان|حدس|کالیبر)/,'calibration'],[/(اشتباه)/,'mistakes'],[/(روند|نمودار دقت|بهتر شدم|پیشرفتم)/,'trend'],[/(مبحث|تسلط|ضعف|قوت|ضعیف|قوی)/,'topics'],[/(چی بخونم|قدم بعدی|برنامه|پیشنهاد)/,'next'],[/(پیوستگی|پیاپی|زمان مطالعه|چقدر خوندم|هدف|آمار|وضعیت|دقت)/,'summary']];
      for(i=0;i<DR.length;i++)if(DR[i][0].test(t))return {goal:'data:'+DR[i][1],steps:[{tool:'data_report',input:{section:DR[i][1]}}],compose:function(x){return x[0].text;}};}
    if(!HOW){
      for(i=0;i<RULES.length;i++){r=RULES[i];if(r[0].test(t)&&(isCmd||(!QUESTIONY.test(t)&&/(حالت|تم|مود|رنگ|فونت)/.test(t))))
        { var rv=r[2],rl=r[3]; if(r[1]==='performance'&&rv==='lite'&&OFF.test(t)){rv='auto';rl='کارایی خودکار';}
        return {goal:'settings:'+r[1],steps:[{tool:'set_setting',input:{key:r[1],value:rv,label:rl}}],compose:function(x){return x[0].text;}}; }}
      for(i=0;i<BOOLS.length;i++){r=BOOLS[i];if(r[0].test(t)&&isCmd&&!/(سوال|سؤال)\s*(بعد|چیه)/.test(t)){
        return {goal:'settings:'+r[1],steps:[{tool:'set_setting',input:{key:r[1],value:OFF.test(t)?'false':'true',label:r[2]}}],compose:function(x){return x[0].text;}};}}
      if(appish&&/(نشون|نشان|ببین|باز کن|برو|ببر|نمایش|کجاست|چنده|چقدره|چیه)/.test(t)){
        for(i=0;i<WIDGETS.length;i++){r=WIDGETS[i];if(r[0].test(t)&&!/(مرور کن|تمرین)/.test(t))
          return {goal:'widget:'+r[1],steps:[{tool:'focus_widget',input:{widget:r[1]}},{tool:'read_widgets',input:{},optional:true}],compose:function(x){return x[0].text+(x[1]&&x[1].text?'\n'+x[1].text:'');}};}
        if(/(دقتم|دقت من|زمان مطالعه|اشتباهاتم|چقدر خوندم|وضعیتم|آمارم)/.test(t))return {goal:'read',steps:[{tool:'read_widgets',input:{}}],compose:function(x){return x[0].text;}};
      }
    }
    var cmp=String(text).match(/(?:تفاوت|فرق|مقایسه)\s+(.{2,40}?)\s+(?:و|با)\s+(.{2,40}?)(?:\s+(?:چیه|چیست|چی هست|چقدره))?\s*[؟?]?\s*$/);
    if(cmp&&/(تفاوت|فرق|مقایسه)/.test(t)&&(/(اینترنت|جستجو|سرچ)/.test(t)||String(text).length<60))return {goal:'web:compare',steps:[{tool:'web_compare',input:{a:cmp[1].trim(),b:cmp[2].trim()}}],compose:function(x){return x[0].text;}};
    if(!HOW&&/(جدیدترین|آخرین|اخبار|امسال|امروز.*(چه|چی)|قیمت|۲۰۲\d|202\d)/.test(t)&&/[؟?]|چیه|چقدر|کیه|کی /.test(String(text)))return {goal:'web',steps:[{tool:'web_lookup',input:{query:String(text).slice(0,120)}}],compose:function(x){return x[0].text;}};
    if(HOW){for(i=0;i<HOWTO.length;i++)if(HOWTO[i][0].test(t))return {goal:'howto:'+HOWTO[i][1],steps:[{tool:'howto',input:{topic:HOWTO[i][1]}}],compose:function(x){return x[0].text;}};}
    if((/(راهنما|محیط|بخش های برنامه)/.test(t)&&/(توضیح|بگو|چیه|چیست)/.test(t))||(/(بخش|صفحه|محیط|امکانات|قابلیت)/.test(t)&&/(چه|چند|کدام|کدوم|داره|دارد)/.test(t)&&/(کاسپیر|اپ|برنامه)/.test(t)))return {goal:'howto:map',steps:[{tool:'howto',input:{topic:'map'}}],compose:function(x){return x[0].text;}};
    var web=String(text).match(/(?:جستجو|سرچ|اینترنت|گوگل|ویکی ?پدیا)[^:：]*[:：]?\s*(.{3,120})$/);
    if(web&&/(جستجو|سرچ|اینترنت|گوگل|ویکی)/.test(t))return {goal:'web',steps:[{tool:'web_lookup',input:{query:web[1].replace(/(در|توی)?\s*(اینترنت|نت)\s*(جستجو|سرچ)?\s*(کن)?/g,'').trim()||web[1]}}],compose:function(x){return x[0].text;}};
    return null;
  }
  function faDigits(n){return String(n).replace(/\d/g,function(d){return '۰۱۲۳۴۵۶۷۸۹'[d];});}
  register({name:'set_setting', sync: true,level:'L3',description:'change any reversible app setting (theme, motion, fonts, layout, study options)',
    input:{type:'object',required:['key','value'],props:{key:{type:'string',maxLength:32},value:{type:'string',maxLength:24},label:{type:'string',maxLength:40}}},
    run:function(inp){var S=root.Settings;if(!S||!S.defaults||!Object.prototype.hasOwnProperty.call(S.defaults,inp.key)||BLOCK[inp.key])throw new Error('unsupported setting');
      var d=S.defaults[inp.key],v=inp.value;if(typeof d==='boolean')v=(v==='true');else if(typeof d==='number')v=Number(v);
      if(!S.set(inp.key,v))throw new Error('value rejected');return {ok:true,key:inp.key,value:v,text:'انجام شد: '+(inp.label||inp.key)+'.'};},
    verify:function(inp){var S=root.Settings,d=S.defaults[inp.key],v=inp.value;if(typeof d==='boolean')v=(v==='true');else if(typeof d==='number')v=Number(v);return S.get(inp.key)===v;}});
  register({name:'list_settings', sync: true,level:'L1',description:'list controllable settings',input:{type:'object',props:{}},
    run:function(){var S=root.Settings;if(!S)throw new Error('settings unavailable');
      return {ok:true,text:'می‌توانم این‌ها را برایت تنظیم کنم: تم (روشن/تاریک)، رنگ اصلی، حرکت و انیمیشن، حالت سبک، اندازه و نوع فونت، چیدمان فشرده، گوشه‌ها، سبک کارت‌ها، پس‌زمینه، شیشه، اعداد فارسی/انگلیسی، کنتراست، صدا، لرزش، خط‌کش مطالعه، تمرکز، تایمر سؤال، پومودورو، مرور فاصله‌دار و هدف روزانه. مثلاً بگو «تم تاریک فعال کن» یا «فونت بزرگ‌تر کن».'};}});
  register({name:'set_name', sync: true,level:'L3',description:'change the display name',input:{type:'object',required:['name'],props:{name:{type:'string',maxLength:40}}},
    run:function(inp){var nm=root.KSafe&&root.KSafe.text(inp.name,40);if(!nm)throw new Error('invalid name');
      try{USER_NAME=nm;}catch(e){}try{root.demoStore&&root.demoStore.setItem('coach_user_name',nm);}catch(e){}
      try{root.loadHome&&root.loadHome().then(function(){root.renderProfile&&root.renderProfile();});}catch(e){}
      return {ok:true,text:'سلام '+nm+'! اسمت عوض شد.'};}});
  function waitFor(sel,ms,signal){return new Promise(function(res,rej){var D=root.document,t0=Date.now();(function poll(){if(signal&&signal.aborted){rej(abortErr('cancelled'));return;}var el=D.querySelector(sel);
    if(el&&el.getClientRects().length){res(el);return;}if(Date.now()-t0>ms){res(el||null);return;}root.setTimeout(poll,90);})();});}
  function realData(){
    var D=root.CaspierData&&root.CaspierData.state||{},attempts=+D.attempts||0,correct=+D.correct||0,m=D.mastery&&typeof D.mastery==='object'?D.mastery:{};
    var mastery=Object.keys(m).filter(function(k){return typeof m[k]==='number';}).map(function(k){return [k,Math.round(m[k])];});
    mastery.sort(function(a,b){return a[1]-b[1];});
    var prov=D.provenance||{},st=D.streak||{};
    return {live:+prov.liveAttempts||0,attempts:attempts,acc:attempts?Math.round(correct/attempts*100):null,mastery:mastery,
      avg:mastery.length?Math.round(mastery.reduce(function(a,b){return a+b[1];},0)/mastery.length):null,
      minutes:+D.studyMinutes||0,streak:+st.current||0,best:+st.best||0,misses:D.misses?Object.keys(D.misses).filter(function(k){return D.misses[k]&&!D.misses[k].resolved&&D.misses[k].miss>=3;}).length:0};}
  function readText(){
    var d=realData(),o=[];
    if(!d.attempts)return 'هنوز هیچ پاسخی از تو ثبت نشده، پس شاخص‌ها خالی‌اند (نه عدد ساختگی). با چند سؤال شروع کن تا دقت، تسلط و روند از تمرین‌های واقعی‌ات ساخته شوند.';
    o.push('پاسخ‌های ثبت‌شده: '+faDigits(d.attempts));o.push('دقت کلی: '+faDigits(d.acc)+'٪');
    o.push('زمان مطالعه: '+faDigits(d.minutes)+' دقیقه');o.push('روز پیاپی: '+faDigits(d.streak)+' (بهترین: '+faDigits(d.best)+')');
    if(d.avg!=null)o.push('میانگین تسلط: '+faDigits(d.avg)+'٪');
    if(d.mastery.length)o.push('ضعیف‌ترین مباحث: '+d.mastery.slice(0,3).map(function(x){return x[0]+' '+faDigits(x[1])+'٪';}).join('، '));
    o.push('اشتباه تکراری: '+faDigits(d.misses)+' مورد');
    return o.join(' · ');}
  register({name:'focus_widget',level:'L2',description:'open the view of a widget/chart, wait until it is rendered, highlight it',
    input:{type:'object',required:['widget'],props:{widget:{type:'string',maxLength:16}}},
    run:function(inp,env,signal){var w=null,i;for(i=0;i<WIDGETS.length;i++)if(WIDGETS[i][1]===inp.widget)w=WIDGETS[i];if(!w)throw new Error('unknown widget');
      if(root.AgentEnv&&root.AgentEnv.ui)root.AgentEnv.ui.navigate(w[3]);
      try{if(w[3]==='progress'&&root.renderProgress)root.renderProgress();if(w[3]==='home'&&root._homeData&&root.renderHome)root.renderHome(root._homeData);}catch(e){}
      try{if(root.UxMore)root.UxMore.reveal(w[2]);}catch(e){}
      return waitFor(w[2],2600,signal).then(function(el){
        if(signal&&signal.aborted)throw abortErr('cancelled');
        if(el){try{if(root.UxMore)root.UxMore.reveal(el);}catch(e){}try{el.scrollIntoView({behavior:'smooth',block:'center'});}catch(e){}el.classList.remove('v12-pulse');void el.offsetWidth;el.classList.add('v12-pulse');root.setTimeout(function(){el.classList.remove('v12-pulse');},2400);}
        return {ok:true,found:!!el,text:el?'همین‌جاست؛ برایت مشخصش کردم.':'این بخش را باز کردم ولی هنوز آماده‌ی نمایش نبود؛ چند ثانیه بعد دوباره امتحان کن.'};});}});
  register({name:'read_widgets', sync: true,level:'L1',description:'read live indicator values from the real learner state',input:{type:'object',props:{}},
    run:function(){return {ok:true,text:readText()};}});
  register({name:'howto', sync: true,level:'L1',description:'explain how to do something in the app',input:{type:'object',required:['topic'],props:{topic:{type:'string',maxLength:16}}},
    run:function(inp){var t=KB[inp.topic];if(!t)throw new Error('unknown topic');return {ok:true,text:t};}});
  /* ---------- v12.4: multi-source encyclopedia search (Wikipedia fa+en), ranked, cached, abortable ---------- */
  var WCACHE={},WSTOP=/(^|[\s؟?!:：،,])(?:جستجو|سرچ|اینترنت|گوگل|ویکی ?پدیا|بگرد|پیدا کن|درباره(?:\u200c| )?ی?|در مورد|رو|را|برام|لطفا|لطفاً|بگو|بنویس|چیه|چیست|یعنی چی|کیه|کی بود|چی بود|توضیح بده)(?=$|[\s؟?!:：،,])/g;
  function cleanQ(q){var r=String(q||'').replace(WSTOP,' ').replace(WSTOP,' ').replace(/[؟?!:：،,]/g,' ').replace(/\s+/g,' ').trim();return (r.length>=2?r:String(q||'').trim()).slice(0,100);}
  function stripExtract(x){return String(x||'').replace(/\[[^\]]*\]/g,'').replace(/\([^)]{0,80}\)/g,function(m){return /[\u0600-\u06FF]{2,}/.test(m)&&m.length<45?m:'';}).replace(/[<>]/g,'').replace(/\s+/g,' ').trim();}
  function sentences(x,n){var p=x.replace(/([.!؟?])\s+/g,'$1\u0001').split('\u0001').filter(function(t){return t.length>20;});return p.slice(0,n).join(' ');}
  function wiki(lang,q,signal){
    var u='https://'+lang+'.wikipedia.org/w/api.php?action=query&format=json&origin=*&redirects=1&generator=search&gsrlimit=4&gsrsearch='+encodeURIComponent(q)+'&prop=extracts&exintro=1&explaintext=1&exsentences=5&exlimit=4';
    return root.fetch(u,{signal:signal,referrerPolicy:'no-referrer'}).then(function(r){if(r.status===429)throw new Error('rate');if(!r.ok)throw new Error('http');return r.json();}).then(function(j){
      var pg=j&&j.query&&j.query.pages?Object.keys(j.query.pages).map(function(k){return j.query.pages[k];}):[];
      var qt=q.toLowerCase().split(/\s+/).filter(function(w){return w.length>1;});
      return pg.filter(function(p){return p&&p.extract&&p.title;}).map(function(p){var t=String(p.title).toLowerCase(),hit=qt.filter(function(w){return t.indexOf(w)>=0;}).length;
        return {lang:lang,title:String(p.title).slice(0,80),text:stripExtract(p.extract),rank:(p.index||9),score:hit*3+(t===q.toLowerCase()?6:0)-(p.index||9)*0.5};});});}
  function lookup(q,signal){
    var key=q.toLowerCase(),c=WCACHE[key];if(c&&Date.now()-c.t<6e5)return Promise.resolve(c.v);
    var fa=/[\u0600-\u06FF]/.test(q),order=fa?['fa','en']:['en','fa'],errs=0,rate=false;
    return Promise.all(order.map(function(l){return wiki(l,q,signal).catch(function(e){errs++;if(e&&e.message==='rate')rate=true;return [];});})).then(function(rs){
      var all=[].concat.apply([],rs).filter(function(x){return x.text.length>40;}).sort(function(a,b){return b.score-a.score;});
      var v={items:all,errs:errs,rate:rate,failedAll:errs===order.length};
      if(all.length||!errs){var ks=Object.keys(WCACHE);if(ks.length>40)delete WCACHE[ks[0]];WCACHE[key]={t:Date.now(),v:v};}
      return v;});}
  function runWeb(query,signal){
    if(root.navigator&&root.navigator.onLine===false)return Promise.resolve({ok:false,offline:true,text:'الان آفلاینی و نمی‌توانم از اینترنت جستجو کنم. وقتی وصل شدی دوباره بگو؛ تا آن موقع از محتوای خود برنامه کمک می‌گیرم.'});
    var q=cleanQ(query);if(q.length<2)return Promise.resolve({ok:false,text:'چه چیزی را جستجو کنم؟ مثلاً بگو «جستجو کن: فتوسنتز».'});
    var ac=new AC(),to=setTimeout(function(){ac.abort();},9000);
    if(signal){if(signal.aborted)ac.abort();else signal.addEventListener('abort',function(){ac.abort();});}
    return lookup(q,ac.signal).then(function(v){clearTimeout(to);if(signal&&signal.aborted)throw abortErr('cancelled');
      if(v.failedAll)return {ok:false,text:v.rate?'سرویس جستجو الان محدودیت دارد؛ چند دقیقه دیگر دوباره امتحان کن.':'به منبع جستجو وصل نشدم (اینترنت قطع است یا محیط اجازه‌ی اتصال نمی‌دهد).'};
      if(!v.items.length)return {ok:true,empty:true,text:'برای «'+q+'» نتیجه‌ی قابل‌اعتمادی پیدا نکردم. عبارت را دقیق‌تر یا به شکل دیگری بنویس (مثلاً نام علمی یا انگلیسی).'};
      var b=v.items[0],rel=v.items.slice(1,4).filter(function(x){return x.title!==b.title;}).map(function(x){return x.title;});
      var body=sentences(b.text,3)||b.text.slice(0,420);
      return {ok:true,query:q,title:b.title,lang:b.lang,text:body+'\n\n(منبع: ویکی‌پدیا'+(b.lang==='en'?' انگلیسی':' فارسی')+' — «'+b.title+'»)'+(rel.length?'\nموضوع‌های نزدیک: '+rel.join('، '):''),body:body};
    }).catch(function(e){clearTimeout(to);if(signal&&signal.aborted)throw abortErr('cancelled');return {ok:false,text:(e&&e.name==='AbortError')?'جستجو بیش از حد طول کشید؛ دوباره امتحان کن.':'جستجو انجام نشد؛ بعداً دوباره امتحان کن.'};});}
  register({name:'web_lookup',level:'L1',description:'search the web (Wikipedia fa/en) and summarise the best match',input:{type:'object',required:['query'],props:{query:{type:'string',maxLength:120}}},
    run:function(inp,env,signal){return runWeb(inp.query,signal).then(function(r){return {ok:true,text:r.text,found:!!r.body};});}});
  register({name:'web_compare',level:'L1',description:'look up two concepts online and put them side by side',input:{type:'object',required:['a','b'],props:{a:{type:'string',maxLength:80},b:{type:'string',maxLength:80}}},
    run:function(inp,env,signal){return Promise.all([runWeb(inp.a,signal),runWeb(inp.b,signal)]).then(function(r){
      if(!r[0].body&&!r[1].body)return {ok:true,text:r[0].text};
      var t=function(x,n){return x.body?'• '+(x.title||n)+': '+sentences(x.body,2):'• '+n+': نتیجه‌ای پیدا نشد.';};
      return {ok:true,text:'مقایسه‌ی «'+inp.a+'» و «'+inp.b+'» (از ویکی‌پدیا):\n'+t(r[0],inp.a)+'\n'+t(r[1],inp.b)+'\n\nاگر بخواهی تفاوت‌ها را برای امتحان جمع‌بندی کنم، بگو.'};});}});
  /* ---------- v13.1: a question nobody inside Caspier can answer → the web ----------
     Order: entity-style questions («X چیست؟») go to Wikipedia first, open questions («چرا …») to the LLM first; whichever is
     unavailable or empty hands over to the other. Only the question text leaves the device (e-mails and long digit runs are
     masked first) — never learner data. Model text is DATA: control/bidi characters, markup, links and code are stripped and
     the UI renders it escaped. The endpoint/key come from ai-config.js, read once here and then removed from the global. */
  var ONLINE_CFG=(function(){var c=root.CaspierOnlineConfig;try{delete root.CaspierOnlineConfig;}catch(e){}return c&&c.llm?c.llm:null;})();
  var LLM_SYS='تو «کاسپیر» هستی، مربی مطالعه‌ی فارسی‌زبان. به سؤال کاربر کوتاه، دقیق و به فارسی روان جواب بده (حداکثر شش جمله). اگر مطمئن نیستی صریح بگو «مطمئن نیستم» و حدس نزن. مارک‌داون، لینک، کد و ایموجی ننویس. عدد و تاریخ را فقط وقتی بگو که مطمئنی.';
  /* v13.1 student memory: the open thread's last turns + an aggregate behaviour brief (no name, no chat text beyond those turns) are attached ONLY
     when Settings.onlineMemory is on. They are re-sanitised here even though CaspierMemory already de-identified them (defence in depth). */
  var MEM_SYS='اطلاعات زیر از رفتار واقعی همین دانش‌آموز است (فقط خلاصه‌ی آماری). از آن برای تنظیم لحن، عمق و مثال‌ها استفاده کن: برای مضطرب، آرام و کوتاه و گام‌به‌گام؛ برای بیش‌اعتماد، یک نکته‌ی «دوباره بررسی کن»؛ برای کم‌اعتماد، تشویق. عددی خارج از این خلاصه نساز و آن را مثل حقیقت قطعی به او نگو، مگر خودش درباره‌ی خودش بپرسد. اگر موضوع درسی است، در پایان یک سؤال خیلی کوتاه برای سنجش درک بپرس.';
  var pendingMem=null;
  function memoryAllowed(){return !(root.Settings&&root.Settings.get&&root.Settings.get('onlineMemory')===false);}
  function cleanMem(o){
    if(!o||typeof o!=='object'||!memoryAllowed())return null;
    var h=[],tot=0,i,it;
    if(Array.isArray(o.history))for(i=Math.max(0,o.history.length-12);i<o.history.length;i++){it=o.history[i];
      if(!it||(it.role!=='user'&&it.role!=='assistant'))continue;var c=scrubQ(it.content).slice(0,it.role==='assistant'?500:300);if(!c)continue;tot+=c.length;if(tot>5200)break;h.push({role:it.role,content:c});}
    while(h.length&&h[0].role!=='user')h.shift();
    var b=typeof o.brief==='string'?String(o.brief).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g,'[ایمیل]').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').slice(0,1100):'';
    return (h.length||b)?{history:h,brief:b}:null;}
  function onlineAllowed(){return !(root.Settings&&root.Settings.get&&root.Settings.get('onlineAsk')===false);}
  function scrubQ(q){return String(q||'').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g,'[ایمیل]').replace(/[\d\u06F0-\u06F9\u0660-\u0669][\d\u06F0-\u06F9\u0660-\u0669\s\-]{7,}[\d\u06F0-\u06F9\u0660-\u0669]/g,'[عدد]').replace(/\s+/g,' ').trim().slice(0,300);}
  function cleanModelText(t){
    return String(t==null?'':t).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200D\u2060\uFEFF\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g,'')
      .replace(/```[\s\S]*?```/g,'').replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/https?:\/\/\S+/g,'').replace(/[<>`]/g,'')
      .replace(/^#{1,6}\s*/gm,'').replace(/\*\*|__/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,1200);}
  function isEntityQ(q){var t=norm(q);return /^.{2,40}?\s*(چیست|چیه|چی هست|کیست|کیه|کجاست|یعنی چی|چه کسی بود)\s*[؟?]?$/.test(t)||t.replace(/[؟?]/g,'').split(' ').length<=2;}
  function oerr(code){return Object.assign(new Error(code),{code:code});}
  /* the last online exchange of THIS session (memory only, never stored): so «ساده‌تر بگو» / «یه مثال بزن» continue the web answer instead of
     being answered by a template. Only the user's own previous question and the model's previous answer are re-sent, and only for short follow-ups. */
  var lastWeb=null,pendingCtx=null;
  var FOLLOW=/(ساده ?تر|خلاصه|کوتاه ?تر|بیشتر|ادامه|دقیق ?تر|یه مثال|یک مثال|مثال بزن|مثال دیگه|توضیح بیشتر|منبعش|مطمئنی|دوباره|ترجمه|یکی دیگه|همین|اینو|اونو|ازش|دربارش|درباره ?اش|چرا|چطور|یعنی چی)/;
  function followCtx(text){
    var t=norm(text),w=t.replace(/[؟?!.،]/g,' ').split(/\s+/).filter(Boolean).length;
    return (lastWeb&&Date.now()-lastWeb.t<6e5&&w>0&&w<=5&&FOLLOW.test(t))?lastWeb:null;}
  /* v13.2: «proxy» style = same-origin proxy (/api/ai/chat). The browser holds NO key: the server owns the persona prompt,
     de-identifies again, enforces per-device / per-account / global daily limits and talks to the provider. The page sends only
     {messages: last turns, brief}; any "system" turn is the server's business, so none is sent. */
  function llmReady(){return !!ONLINE_CFG&&(ONLINE_CFG.style==='proxy'||!!ONLINE_CFG.key);}
  function proxyAsk(c,q,ac,to,ctx,mem){
    var hist=mem&&mem.history&&mem.history.length?mem.history:(ctx?[{role:'user',content:ctx.q},{role:'assistant',content:ctx.a}]:[]);
    return root.fetch(String(c.base||'')+'/api/ai/chat',{method:'POST',signal:ac.signal,referrerPolicy:'no-referrer',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({messages:hist.concat([{role:'user',content:q}]),brief:mem&&mem.brief?String(mem.brief):''})
    }).then(function(r){clearTimeout(to);
      if(r.ok)return r.json();
      if(root.CaspierAccount&&typeof root.CaspierAccount.maintenanceCheck==='function')root.CaspierAccount.maintenanceCheck(r);
      return r.json().catch(function(){return null;}).then(function(j){var e=j&&j.error;
        if(r.status===401||e==='guest_quota')throw oerr('LOGIN');
        if(r.status===403&&e==='not_approved')throw oerr('PENDING');
        if(r.status===429)throw oerr(e==='ai_quota'?'BUSY':'RATE');
        if(r.status===503&&e==='ai_disabled')throw oerr('NOLLM');
        if(j&&typeof j.message==='string'&&j.message.length<400)throw Object.assign(oerr('SRV'),{msg:j.message});   /* the server's own Persian sentence (region blocked, daily quota, …) */
        throw oerr('HTTP');});})
      .then(function(j){var t=cleanModelText(j&&j.ok&&j.text);if(t.length<8)throw oerr('EMPTY');if(j.agent&&typeof j.agent.screen==='string'&&root.CaspierDeepLink)setTimeout(function(){try{root.CaspierDeepLink.open(j.agent.screen);}catch(e){}},600);return t;});}
  function llmAsk(q,signal,ctx,mem){
    var c=ONLINE_CFG;if(!c||(c.style!=='proxy'&&(!c.key||!c.base)))return Promise.reject(oerr('NOLLM'));
    var ac=new AC(),to=setTimeout(function(){ac.abort();},c.timeoutMs||16000);
    if(signal){if(signal.aborted)ac.abort();else signal.addEventListener('abort',function(){ac.abort();});}
    /* stability: a transient failure (network drop, 5xx, empty answer) that came back fast is retried once after a short jitter */
    if(c.style==='proxy'){var t0=Date.now();return proxyAsk(c,q,ac,to,ctx,mem).catch(function(e){clearTimeout(to);
      var transient=e&&(e.code==='HTTP'||e.code==='EMPTY'||e.name==='TypeError');
      if(!transient||ac.signal.aborted||(signal&&signal.aborted)||Date.now()-t0>8000||(root.navigator&&root.navigator.onLine===false))throw e;
      var ac2=new AC(),to2=setTimeout(function(){ac2.abort();},Math.max(6000,(c.timeoutMs||16000)-(Date.now()-t0)));
      if(signal)signal.addEventListener('abort',function(){ac2.abort();});
      return new Promise(function(r){setTimeout(r,300+Math.floor(Math.random()*500));}).then(function(){return proxyAsk(c,q,ac2,to2,ctx,mem);}).catch(function(e2){clearTimeout(to2);throw e2;});});}
    return root.fetch(String(c.base).replace(/\/+$/,'')+'/chat/completions',{method:'POST',signal:ac.signal,referrerPolicy:'no-referrer',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+c.key},
      body:JSON.stringify({model:c.model,messages:[{role:'system',content:LLM_SYS+(mem&&mem.brief?'\n\n'+MEM_SYS+'\nپروفایل دانش‌آموز:\n'+mem.brief:'')}].concat(mem&&mem.history&&mem.history.length?mem.history:(ctx?[{role:'user',content:ctx.q},{role:'assistant',content:ctx.a}]:[]),[{role:'user',content:q}]),max_tokens:c.maxTokens||420,temperature:0.3})
    }).then(function(r){clearTimeout(to);if(r.status===401||r.status===403)throw oerr('AUTH');if(r.status===429)throw oerr('RATE');if(!r.ok)throw oerr('HTTP');return r.json();})
      .then(function(j){var m=j&&j.choices&&j.choices[0]&&j.choices[0].message,t=cleanModelText(m&&m.content);if(t.length<8)throw oerr('EMPTY');return t;})
      .catch(function(e){clearTimeout(to);throw e;});}
  function askOnlineCore(query,signal){
    if(!onlineAllowed())return Promise.resolve({ok:false,disabled:true,text:''});
    if(root.navigator&&root.navigator.onLine===false)return Promise.resolve({ok:false,offline:true,text:'الان آفلاینی؛ وقتی وصل شدی دوباره بپرس. تا آن موقع از محتوای خود برنامه کمکت می‌کنم.'});
    var q=scrubQ(query);if(q.length<2)return Promise.resolve({ok:false,text:'سؤالت را کامل‌تر بنویس.'});
    var useLLM=llmReady(),lastErr=null,ctx=pendingCtx,mem=pendingMem;pendingCtx=null;pendingMem=null;
    function viaWiki(){return runWeb(q,signal).then(function(r){return r&&r.body?{ok:true,source:'wikipedia',label:'از اینترنت · ویکی‌پدیا',text:r.text,title:r.title}:null;}).catch(function(e){if(signal&&signal.aborted)throw e;lastErr=e;return null;});}
    function viaLLM(){if(!useLLM)return Promise.resolve(null);return llmAsk(q,signal,ctx,mem).then(function(t){lastWeb={q:q,a:t.slice(0,700),t:Date.now()};return {ok:true,source:'llm',label:'از اینترنت · هوش مصنوعی',text:t};}).catch(function(e){if(signal&&signal.aborted)throw e;lastErr=e;return null;});}
    var order=((isEntityQ(q)&&!ctx&&!(mem&&mem.history&&mem.history.length))||!useLLM)?[viaWiki,viaLLM]:[viaLLM,viaWiki];
    return order[0]().then(function(a){return a||order[1]();}).then(function(a){
      if(a)return a;
      var code=lastErr&&lastErr.code;
      if(code==='SRV'&&lastErr.msg)return {ok:false,text:String(lastErr.msg)};
      return {ok:false,text:code==='RATE'||code==='BUSY'?'سرویس پاسخ الان شلوغ است؛ چند دقیقه دیگر دوباره بپرس.':code==='LOGIN'?'پاسخ‌های اینترنتیِ مشاور برای حساب‌های کاربری است (یا سهمیه‌ی امروزِ مهمان تمام شده). از بخش پروفایل وارد حسابت شو.':code==='PENDING'?'حسابت هنوز منتظر تأیید است. به‌محض تأیید، پاسخ‌های اینترنتیِ مشاور هم فعال می‌شود؛ تا آن موقع همه‌ی بخش‌های دیگر کاسپیر کار می‌کند.':code==='AUTH'?'دسترسی به سرویس هوش مصنوعی تأیید نشد؛ کلید را بررسی کن.':'برای این سؤال از اینترنت هم جواب قابل‌اعتمادی نگرفتم. عبارت را دقیق‌تر یا شکل دیگری بنویس.'};});}
  register({name:'ask_online',level:'L1',timeoutMs:26000,description:'answer an out-of-scope question from Wikipedia (fa/en) and/or the configured LLM',input:{type:'object',required:['query'],props:{query:{type:'string',maxLength:300}}},
    run:function(inp,env,signal){return askOnlineCore(inp.query,signal);}});
  function askOnline(text,opts){
    if(!onlineAllowed())return Promise.resolve(null);
    opts=opts||{};
    pendingCtx=followCtx(text);pendingMem=cleanMem(opts);
    return exec({goal:'online',expose:true,steps:[{tool:'ask_online',input:{query:String(text||'').slice(0,300)}}],compose:function(r){return r[0]&&r[0].text||null;}},
      {budgetMs:28000,maxLevel:'L1',env:root.AgentEnv||{}}).then(function(res){
        pendingCtx=null;pendingMem=null;var d=res&&res.data&&res.data[0];
        if(d&&d.ok)return {ok:true,text:d.text,source:d.source,label:d.label};
        return {ok:false,offline:!!(d&&d.offline),note:d&&d.text||null};});}
  /* ---------- v12.4: every widget/chart/indicator, read from the real learner state ---------- */
  function pct(n){return faDigits(Math.round(n))+'٪';}
  function chartHelp(k){return {topics:'نمودار تسلط: هر مبحث یک نوار دارد؛ هرچه بلندتر، پاسخ‌های درست بیشتری داده‌ای.',trend:'نمودار روند: دقت هر روز تمرین؛ شیب رو به بالا یعنی بهتر شدن.',
    mistakes:'آزمایشگاه اشتباهات: مبحث‌هایی که چند بار غلط زده‌ای و نوع اشتباه (مفهومی، بی‌دقتی…).',calibration:'اطمینان در برابر دقت: اگر وقتی «مطمئنم» می‌زنی دقتت پایین است، یعنی بیش‌اعتمادی.'}[k]||'';}
  register({name:'data_report',level:'L1',description:'report real learner data for a section',input:{type:'object',required:['section'],props:{section:{type:'string',maxLength:16},explain:{type:'string',maxLength:5}}},
    run:function(inp,env,signal){var Dm=root.CaspierData;if(!Dm||!Dm.call)throw new Error('data unavailable');var sec=inp.section,ex=inp.explain==='1'?'\n\n'+chartHelp(sec):'';
      var empty='هنوز پاسخی از تو ثبت نشده، پس این بخش خالی است (عدد ساختگی نمی‌گذارم). با چند سؤال شروع کن.';
      if(sec==='settings'){var S=root.Settings,o=[];Object.keys(S.defaults).forEach(function(k){if(!BLOCK[k])o.push(k+': '+String(S.get(k)));});return {ok:true,text:'تنظیمات فعلی: '+o.join(' · ')};}
      return Promise.all([Dm.call('/api/home/x'),Dm.call('/api/progress/x'),Dm.call('/api/mistakes/x')]).then(function(r){if(signal&&signal.aborted)throw abortErr('cancelled');var h=r[0],p=r[1],m=r[2],n=h.stats.totalAttempts;
        if(sec==='summary'){var o=['پاسخ‌های ثبت‌شده: '+faDigits(n)];if(n)o.push('دقت کلی: '+pct(h.stats.accuracy));o.push('زمان مطالعه: '+faDigits(h.stats.studyMinutes)+' دقیقه');o.push('روز پیاپی: '+faDigits(h.streak.current)+' (بهترین: '+faDigits(h.streak.best)+')');
          if(h.examDateISO){var d=Math.ceil((new Date(h.examDateISO)-Date.now())/864e5);if(d>=0)o.push(faDigits(d)+' روز تا آزمون '+h.subject);}return {ok:true,text:o.join(' · ')+(n?'':'\n'+empty)};}
        if(!n)return {ok:true,text:empty};
        if(sec==='topics'){var e=Object.keys(p.mastery).map(function(k){return [k,p.mastery[k]];}).sort(function(a,b){return a[1]-b[1];});
          return {ok:true,text:'ضعیف‌ترین: '+e.slice(0,3).map(function(x){return x[0]+' '+pct(x[1]);}).join('، ')+(e.length>3?'\nقوی‌ترین: '+e.slice(-2).reverse().map(function(x){return x[0]+' '+pct(x[1]);}).join('، '):'')+ex};}
        if(sec==='trend'){var t=p.trend.filter(function(x){return typeof x==='number';});var ch=t.length>1?t[t.length-1]-t[0]:null;
          return {ok:true,text:'روند دقت (از قدیم به جدید): '+t.map(pct).join(' ← ')+(ch==null?'\nبرای دیدن شیب روند حداقل دو روز تمرین لازم است.':'\nتغییر: '+(ch>=0?'+':'−')+faDigits(Math.abs(Math.round(ch)))+' واحد')+ex};}
        if(sec==='mistakes'){var pt=m.patterns||[];return {ok:true,text:pt.length?pt.slice(0,4).map(function(x){return '• '+x.topic+': '+faDigits(x.missCount)+' غلط ('+x.topCategory+')';}).join('\n')+ex:'اشتباه تکراری ثبت نشده.'};}
        if(sec==='calibration'){var rows=(m.calibration&&m.calibration.rows)||[],o2=rows.filter(function(x){return x&&typeof x.accuracy==='number';}).map(function(x){return (x.label||x.level||x.confidence||'—')+': '+pct(x.accuracy);});
          return {ok:true,text:o2.length?'دقت بر اساس میزان اطمینان — '+o2.join(' · ')+(m.calibration.flag?'\n'+m.calibration.flag:'')+ex:'برای سنجش اطمینان هنوز داده‌ی کافی نیست.'};}
        if(sec==='next'){var na=h.nextAction||{};return {ok:true,text:(na.title||'ادامه‌ی تمرین')+(na.reasons&&na.reasons[0]?'\nچون: '+na.reasons[0]:'')};}
        throw new Error('unknown section');});}});
  register({name:'capabilities', sync: true,level:'L1',input:{type:'object',props:{}},description:'honest capabilities of this build',
    run:function(){return {text:'می‌توانم تایمر و پومودورو اجرا کنم، یادداشت و چک‌لیست باز کنم، شمارنده و تنفس آرام نشان بدهم، گزارش یادگیری بسازم، تم و هدف روزانه را تغییر بدهم و تمرین هدفمند شروع کنم. محاسبات عددی و تحلیل داده‌های یادگیری هم دارم؛ برای پاسخ تخصصی خارج از منابع موجود، ادعای دانش نامحدود نمی‌کنم. چند دستور مشخص را با «و بعد» جدا کن.'};}
  });

  /* SECURITY (V5): the registry is sealed at the END OF THIS FILE (before any
     later module or injected script can run), not from app-main. Sealing =
     every tool def and its schema frozen, the registry map frozen, register()
     throws LOCKED, setPlanner() refuses. Agent.tool(name) hands out METADATA
     ONLY ({name, level, description, input}); run/verify never leave this
     closure, so nothing outside can call a tool and skip the level check,
     schema validation, timeout, audit log and maxLevel in callTool(). */
  var locked = false;
  function deepFreeze(o) {
    if (!o || typeof o !== 'object' || Object.isFrozen(o)) return o;
    Object.freeze(o);
    Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    return o;
  }
  function lockAll() {
    if (locked) return true;
    locked = true;
    Object.keys(tools).forEach(function (k) { deepFreeze(tools[k].input); deepFreeze(tools[k].output); Object.freeze(tools[k]); });
    Object.freeze(tools);
    return true;
  }
  function locked_err() { return Object.assign(new Error('LOCKED: agent registry is sealed'), { code: 'LOCKED' }); }
  var api = {
    on: function (fn) {
      if (typeof fn !== 'function' || listeners.length >= MAX_LISTENERS) return function () {};
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
    },
    run: run,
    register: function (def) { if (locked) throw locked_err(); return register(def); },
    tools: function () { return Object.keys(tools); },
    /* metadata only: NEVER run / verify */
    tool: function (n) {
      var t = typeof n === 'string' ? tools[n] : undefined;
      return t ? Object.freeze({ name: t.name, level: t.level, description: t.description, input: t.input }) : undefined;
    },
    audit: function () { return audit.map(function (x) { return deepClone(x); }); },
    verifyAudit: function () { var prev = audit.length ? audit[0].prev : null; for (var i = 0; i < audit.length; i++) { var a = audit[i], h = a.hash, c = chainHash(a); if (a.prev !== prev || c !== h) return { ok: false, brokenAt: a.seq }; prev = h; } return { ok: true, length: audit.length }; },
    cancel: function () { if (active) { active.cancelled = true; try { active.ac.abort(); } catch (e) {} } },
    askOnline: askOnline,
    isWebFollowUp: function(text){return !!followCtx(text);},
    setPlanner: function (fn) { if (locked) return false; planner = typeof fn === 'function' ? fn : defaultPlanner; return true; },
    plan: function (text) { return planner(text, root.AgentEnv || {}); },
    lock: lockAll,
    locked: function () { return locked; },
    _validate: validate
  };
  Object.freeze(api);
  try { Object.defineProperty(root, 'Agent', { value: api, writable: false, configurable: false, enumerable: true }); }
  catch (e) { root.Agent = api; }
  /* Seal now. The ONLY opt-out is a global that must exist BEFORE this script
     runs (the unit-test harness sets it on a fresh VM context). Page content
     cannot set it in time: the seed is JSON data and every other script loads
     after this file. The flag is read once and removed. */
  var noLock = root.__CASPIER_TEST_NOLOCK === true;
  try { delete root.__CASPIER_TEST_NOLOCK; } catch (e) {}
  if (!noLock) api.lock();
})(typeof window !== 'undefined' ? window : this);

