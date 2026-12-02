/* ============================================================================
   کاسپیر — ADAPTIVE ENGINE  adaptive-engine@0.1.0
   The layer on top of the existing loop (generate → answer → feedback →
   mastery → recommend). Deterministic, offline, no model calls:

     attempt → classify error → misconception update → concept mastery
       → learner profile → candidates → score → select (+ decision record)

   All learner state lives in one plain object `A` (persisted by the demo
   backend next to the legacy learner model). Every function takes `now`
   so tests and the evaluation suite are reproducible.

   Replaceable parts:  setMasteryModel()  ·  setWeights()  ·
                       setSemanticClassifier()  (optional, validated, capped)
   ========================================================================== */
(function (root) {
  'use strict';
  var VERSION = 'adaptive-engine@0.1.0';
  var DAY = 864e5;
  var DIFF = { easy: 1, medium: 2, hard: 3 };
  var EXPECTED_MS = { easy: 25000, medium: 40000, hard: 60000 };

  /* ---------------------------------------------------------- config */
  var DEFAULT_WEIGHTS = {
    version: 'w1',
    gap: 2.0,          // 1 - mastery
    info: 0.8,         // posterior uncertainty: we learn most where we know least
    prereq: 2.2,       // this concept underpins one the learner is failing
    retention: 2.0,    // well-learned but probably fading
    fit: 1.2,          // difficulty close to the learner's target
    overreach: 2.0,    // penalty: far harder than target
    mis: 2.6,          // question can confirm/deny an open misconception
    skill: 1.0,        // untested form (transfer / multi-step) of a recalled concept
    novelty: 0.5,      // item never answered
    pathway: 3.0,      // next step of the active recovery path
    repeat: 6.0,       // penalty: served this session
    sameConcept: 1.0   // penalty: same concept as previous question (unless pathway)
  };
  var W = clone(DEFAULT_WEIGHTS);

  var CONF = { // self-reported confidence -> probability-like number
    guess: 0.2, unsure: 0.4, think: 0.65, sure: 0.9,
    'حدس زدم': 0.2, 'نامطمئن بودم': 0.4, 'نسبتاً مطمئن': 0.65, 'خیلی مطمئن': 0.9
  };
  function confValue(c) { return c == null ? null : (CONF[c] != null ? CONF[c] : null); }

  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function r2(x) { return Math.round(x * 100) / 100; }

  /* ------------------------------------------------------ mastery model
     evidence-beta@1: per-concept Beta(a,b) pseudo-counts.
       prior   weak (4 pseudo-answers) from the topic mastery the app already had
       update  difficulty-weighted; a guessed correct counts half; old
               evidence is forgotten (per-attempt λ and 30-day half-life), so
               recent answers dominate and stale certainty widens again
       read    mean = a/(a+b), sd = Beta sd
     Not IRT, not BKT. It is behind this interface so either can replace it. */
  var BetaModel = {
    id: 'evidence-beta@1',
    prior: function (topicPct) {
      var m0 = typeof topicPct === 'number' ? clamp(topicPct / 100, 0.05, 0.95) : 0.5;
      return { a: 1 + 2 * m0, b: 1 + 2 * (1 - m0) };
    },
    update: function (c, ev) {
      var lam = 0.9;
      if (c.lastAt && ev.now > c.lastAt) lam *= Math.pow(0.5, (ev.now - c.lastAt) / (30 * DAY));
      c.a = 1 + (c.a - 1) * lam; c.b = 1 + (c.b - 1) * lam;
      var d = ev.difficulty || 'medium';
      if (ev.correct) {
        var w = ({ easy: 0.7, medium: 1, hard: 1.3 })[d] || 1;
        if (ev.conf != null && ev.conf <= 0.25) w *= 0.5;
        if (ev.hints) w *= 0.7;
        c.a += w;
      } else {
        var v = ({ easy: 1.3, medium: 1, hard: 0.7 })[d] || 1;
        if (ev.category === 'careless' || ev.category === 'reading_error') v *= 0.5;
        c.b += v;
      }
      return c;
    },
    read: function (c) {
      var s = c.a + c.b;
      return { mastery: c.a / s, sd: Math.sqrt((c.a * c.b) / (s * s * (s + 1))) };
    }
  };
  var Model = BetaModel;

  /* ------------------------------------------------------------- state */
  /* v12.6 identifier schema + prototype-free maps: attacker-influenced keys (stored JSON, question tags) can never
     collide with Object.prototype members and unknown/invalid ids never create persistent state. */
  var ID_RE = /^[\p{L}\p{N}\u200c _.:\-]{1,80}$/u, RESERVED = Object.create(null);
  ['__proto__', 'constructor', 'prototype', 'tostring', 'valueof', 'hasownproperty', 'isprototypeof', 'propertyisenumerable', 'tolocalestring', '__definegetter__', '__definesetter__', '__lookupgetter__', '__lookupsetter__'].forEach(function (k) { RESERVED[k] = 1; });
  var MAX_CONCEPTS = 500, MAX_MISCONCEPTIONS = 300;
  function validId(s) { return typeof s === 'string' && ID_RE.test(s) && s.trim().length > 0 && !RESERVED[s.trim().toLowerCase()]; }
  function nullMap() { return Object.create(null); }
  function rebuildMap(src, max, inner) {
    var m = nullMap(), n = 0;
    if (src && typeof src === 'object') Object.keys(src).forEach(function (k) {
      if (n < max && validId(k) && src[k] && typeof src[k] === 'object' && !Array.isArray(src[k])) { m[k] = src[k]; n++; if (inner) inner(m[k]); }
    });
    return m;
  }
  function smallMap(src) { var m = nullMap(), n = 0; if (src && typeof src === 'object') Object.keys(src).forEach(function (k) { if (n < 24 && /^[\w-]{1,30}$/.test(k) && !RESERVED[k.toLowerCase()]) { m[k] = src[k]; n++; } }); return m; }
  function initState() {
    return { v: 1, engine: VERSION, seq: 0, attempts: [], concepts: nullMap(), misconceptions: nullMap(),
      decisions: [], pathway: null, pathways: [], events: [], lastDecisionId: null };
  }
  function ensure(A) {
    if (!A || A.v !== 1) return initState();          // unknown schema: start clean, never crash
    ['attempts', 'decisions', 'pathways', 'events'].forEach(function (k) { if (!Array.isArray(A[k])) A[k] = []; });
    A.concepts = rebuildMap(A.concepts, MAX_CONCEPTS, function (c) { c.byForm = smallMap(c.byForm); c.byDiff = smallMap(c.byDiff); if (!Array.isArray(c.recent)) c.recent = []; c.recent = c.recent.slice(-12); });
    A.misconceptions = rebuildMap(A.misconceptions, MAX_MISCONCEPTIONS);
    ['attempts', 'decisions', 'pathways', 'events'].forEach(function (k) { if (A[k].length > 2000) A[k] = A[k].slice(-2000); });
    return A;
  }
  function nextId(A, p) { A.seq = (A.seq || 0) + 1; return p + A.seq; }

  function conceptState(A, id, graph, topicMastery) {
    var c = A.concepts[id];
    if (!c) {
      var topic = graph && graph.concepts[id] ? graph.concepts[id].topic : null;
      var pr = Model.prior(topicMastery ? topicMastery[topic] : null);
      c = { id: String(id).slice(0, 80), topic: topic, a: pr.a, b: pr.b, n: 0, ok: 0, lastAt: null, box: 0, recent: [], byForm: nullMap(), byDiff: nullMap(), hist: [] };
      /* invalid ids / full maps get a DETACHED record: callers keep working, persistent state is untouched */
      if (validId(id) && Object.keys(A.concepts).length < MAX_CONCEPTS) A.concepts[id] = c;
    }
    return c;
  }
  /* read-only view; does not create state for unseen concepts */
  function conceptView(A, id, graph, topicMastery, now) {
    var c = A.concepts[id];
    if (!c) {
      var topic = graph && graph.concepts[id] ? graph.concepts[id].topic : null;
      var pr = Model.prior(topicMastery ? topicMastery[topic] : null);
      c = { id: id, topic: topic, a: pr.a, b: pr.b, n: 0, ok: 0, lastAt: null, box: 0, recent: [], byForm: {}, byDiff: {} };
    }
    var rd = Model.read(c);
    var recall = 1, stab = Math.pow(2, c.box || 0);       // stability in days: 1,2,4,…
    if (c.lastAt) recall = Math.exp(-((now - c.lastAt) / DAY) / stab);
    return { id: id, topic: c.topic, mastery: rd.mastery, sd: rd.sd, n: c.n, ok: c.ok, lastAt: c.lastAt,
      recall: recall, box: c.box || 0, recent: c.recent || [], byForm: c.byForm || {}, byDiff: c.byDiff || {} };
  }

  /* --------------------------------------------------- error analysis
     Deterministic first. Inputs are all observed: which option, how sure,
     how long, hints, the authored meaning of that distractor, prerequisite
     state, and this concept's own history by question form. */
  var CATEGORY_FA = {
    correct: 'درست', lucky_guess: 'درست ولی با حدس',
    knowledge_gap: 'شکاف دانشی', conceptual_misunderstanding: 'بدفهمی مفهومی',
    prerequisite_weakness: 'ضعف پیش‌نیاز', procedural_error: 'خطای روندی',
    calculation_error: 'خطای محاسباتی', reading_error: 'بدخوانی سؤال',
    distractor_confusion: 'گول گزینه‌ی مشابه', careless: 'بی‌دقتی',
    time_pressure_failure: 'فشار زمان', transfer_failure: 'ناتوانی در انتقال به موقعیت تازه',
    multi_step_failure: 'گیر در استدلال چندمرحله‌ای', unknown: 'نامشخص'
  };
  var EVIDENCE_WEIGHT = { conceptual_misunderstanding: 1.0, distractor_confusion: 0.7, prerequisite_weakness: 0.8,
    transfer_failure: 0.8, multi_step_failure: 0.6, procedural_error: 0.3, calculation_error: 0.3, knowledge_gap: 0.5,
    reading_error: 0.2, careless: 0.15, time_pressure_failure: 0.2, unknown: 0.4 };

  function classify(A, x, graph, topicMastery) {
    var q = x.question, conf = x.conf, ms = x.ms, now = x.now;
    if (x.correct) return { category: conf != null && conf <= 0.25 ? 'lucky_guess' : 'correct', confidence: 1, evidence: [], misKey: null, source: 'deterministic' };
    var dx = (q.dx || {})[x.picked] || null, ev = [], cat, cc;
    var view = conceptView(A, q.conceptTag, graph, topicMastery, now);
    var exp = EXPECTED_MS[q.difficulty] || 40000;
    var fast = typeof ms === 'number' && ms < 0.3 * exp;
    if (!dx) { cat = 'unknown'; cc = 0.3; ev.push('برای این گزینه نوع خطا تعریف نشده'); }
    else if (dx.kind === 'misconception') {
      cat = conf != null && conf >= 0.6 ? 'conceptual_misunderstanding' : 'distractor_confusion';
      cc = cat === 'conceptual_misunderstanding' ? 0.7 : 0.5;
      ev.push('گزینه‌ی انتخابی همان تله است: ' + misFa(graph, dx.mis));
      if (conf != null && conf >= 0.6) ev.push('با اطمینان بالا انتخاب شد');
    } else if (dx.kind === 'confusion') { cat = 'distractor_confusion'; cc = 0.5; ev.push('گزینه‌ی انتخابی به مفهوم مجاور تعلق دارد'); }
    else if (dx.kind === 'procedural') { cat = q.form === 'multistep' ? 'multi_step_failure' : 'procedural_error'; cc = 0.55; ev.push('گزینه‌ی انتخابی نتیجه‌ی یک گام ناقص است'); }
    else if (dx.kind === 'reading') { cat = 'reading_error'; cc = 0.45; ev.push('گزینه‌ی انتخابی با صورت سؤال نمی‌خواند'); }
    else { cat = 'knowledge_gap'; cc = 0.55; ev.push('گزینه‌ی انتخابی ویژگی پایه را نفی می‌کند'); }

    if (fast && view.n >= 2 && view.mastery >= 0.7 && (!dx || dx.kind !== 'misconception')) {
      cat = 'careless'; cc = 0.55; ev.push('پاسخ خیلی سریع روی مفهومی که معمولاً درست می‌زنی');
    } else if (fast) ev.push('پاسخ سریع‌تر از معمول');
    if (conf != null && conf <= 0.25 && cat !== 'careless' && (!dx || dx.kind !== 'misconception')) {
      cat = 'knowledge_gap'; cc = 0.6; ev.push('حدس زدی');
    }
    var rf = view.byForm.recall || view.byForm.apply;
    var recallStrong = rf && rf.n >= 1 && rf.ok / rf.n >= 0.7;
    if ((q.form === 'transfer' || q.form === 'multistep') && recallStrong &&
        ['conceptual_misunderstanding', 'distractor_confusion', 'procedural_error', 'multi_step_failure', 'knowledge_gap'].indexOf(cat) >= 0) {
      cat = q.form === 'transfer' ? 'transfer_failure' : 'multi_step_failure'; cc = 0.6;
      ev.push('همین مفهوم را در سؤال ساده‌تر درست زده بودی (' + rf.ok + ' از ' + rf.n + ')');
    }
    var weakPre = weakPrereqs(A, q.conceptTag, graph, topicMastery, now);
    if (weakPre.length && cat !== 'careless' && cat !== 'reading_error') {
      cat = 'prerequisite_weakness'; cc = 0.6;
      ev.push('پیش‌نیاز «' + weakPre[0].id + '» هم ضعیف است (' + weakPre[0].why + ')');
    }
    if (x.mode === 'exam' && x.timeLeftFrac != null && x.timeLeftFrac < 0.1) { cat = 'time_pressure_failure'; cc = 0.5; ev.push('در دقایق آخر آزمون'); }
    return { category: cat, confidence: cc, evidence: ev, misKey: dx && dx.mis ? dx.mis : null, source: 'deterministic' };
  }

  function weakPrereqs(A, id, graph, topicMastery, now) {
    var node = graph && graph.concepts[id]; if (!node) return [];
    var out = [];
    node.prerequisites.forEach(function (p) {
      var v = conceptView(A, p, graph, topicMastery, now);
      var openMis = openMisFor(A, p);
      if (v.n >= 2 && v.mastery < 0.5) out.push({ id: p, mastery: v.mastery, why: v.n + ' پاسخ، تسلط حدود ' + Math.round(v.mastery * 100) + '٪' });
      else if (openMis) out.push({ id: p, mastery: v.mastery, why: 'بدفهمی باز: ' + openMis.description });
    });
    return out.sort(function (a, b) { return a.mastery - b.mastery; });
  }
  function openMisFor(A, conceptId) {
    var best = null;
    for (var k in A.misconceptions) {
      var h = A.misconceptions[k];
      if (h.conceptId === conceptId && (h.status === 'active' || h.status === 'confirmed') && (!best || h.confidence > best.confidence)) best = h;
    }
    return best;
  }
  function misFa(graph, key) { return graph && graph.misconceptions[key] ? graph.misconceptions[key].fa : key; }

  /* optional semantic classifier (local or remote model). Its output is
     untrusted: schema-checked, only allowed to fill an 'unknown' or to agree,
     and capped so it can never create a strong misconception by itself. */
  var semantic = null;
  function setSemanticClassifier(fn) { semantic = typeof fn === 'function' ? fn : null; }
  function validateSemantic(o) {
    if (!o || typeof o !== 'object') return 'not an object';
    if (!CATEGORY_FA[o.category]) return 'category not in allowlist';
    if (typeof o.confidence !== 'number' || !(o.confidence >= 0 && o.confidence <= 1)) return 'confidence out of range';
    if (o.evidence != null && (typeof o.evidence !== 'string' || o.evidence.length > 200)) return 'evidence invalid';
    return null;
  }
  function mergeSemantic(det, sem) {
    var err = validateSemantic(sem);
    if (err) return { result: det, accepted: false, reason: err };
    if (sem.confidence < 0.6) return { result: det, accepted: false, reason: 'low confidence' };
    var out = clone(det);
    if (det.category === 'unknown') { out.category = sem.category; out.confidence = Math.min(0.5, sem.confidence); out.source = 'semantic'; }
    else if (det.category === sem.category) { out.confidence = Math.min(0.85, det.confidence + 0.1); out.source = 'deterministic+semantic'; }
    else return { result: det, accepted: false, reason: 'disagrees with deterministic evidence' };
    if (sem.evidence) out.evidence = out.evidence.concat(['مدل: ' + String(sem.evidence).slice(0, 120)]);
    return { result: out, accepted: true };
  }

  /* -------------------------------------------- misconception update
     noisy-OR accumulation with K=0.3: one mistake can reach at most ≈0.32
     ("suspected"); status needs DISTINCT evidence, not one item repeated. */
  var K_UP = 0.3, K_DOWN = 0.35;
  function statusOf(h) {
    if (h.resolvedAt) return 'resolved';
    if (h.confidence >= 0.6 && h.distinct >= 3) return 'confirmed';
    if (h.confidence >= 0.4 && h.distinct >= 2) return 'active';
    if (h.counter.length && h.peak >= 0.4) return 'resolving';
    return 'suspected';
  }
  function severityOf(h, graph) {
    var d = graph && graph.dependents ? graph.dependents(h.conceptId).length : 0;
    var s = h.confidence * (1 + 0.3 * d);
    return s >= 0.6 ? 'high' : s >= 0.35 ? 'medium' : 'low';
  }
  function updateMisconceptions(A, x, cls, graph) {
    var q = x.question, changes = [];
    if (!x.correct && cls.misKey) {
      var key = cls.misKey, meta = graph.misconceptions[key] || { concept: q.conceptTag, fa: key };
      var h = A.misconceptions[key];
      if (!h) { var fresh = { id: 'mc:' + key, key: key, conceptId: meta.concept, description: meta.fa,
        evidence: [], counter: [], distinct: 0, confidence: 0, peak: 0, status: 'suspected', severity: 'low',
        firstAt: x.now, lastAt: x.now, resolvedAt: null, relapses: 0, observedIn: nullMap() };
        h = (validId(key) && Object.keys(A.misconceptions).length < MAX_MISCONCEPTIONS) ? (A.misconceptions[key] = fresh) : fresh; }
      var before = h.confidence, prevStatus = h.status;
      var repeatItem = h.evidence.some(function (e) { return e.bankId === q.id; });
      var e = (EVIDENCE_WEIGHT[cls.category] || 0.4) * (0.6 + 0.5 * (x.conf == null ? 0.5 : x.conf)) * (repeatItem ? 0.5 : 1);
      h.confidence = 1 - (1 - h.confidence) * (1 - K_UP * e);
      if (!repeatItem) h.distinct++;
      if (h.resolvedAt) { h.resolvedAt = null; h.relapses++; }
      h.evidence.push({ attemptId: x.attemptId, bankId: q.id, at: x.now, weight: r2(e), category: cls.category });
      if (h.evidence.length > 20) h.evidence.shift();
      h.observedIn[q.conceptTag] = (h.observedIn[q.conceptTag] || 0) + 1;
      h.lastAt = x.now; h.peak = Math.max(h.peak, h.confidence);
      h.status = statusOf(h); h.severity = severityOf(h, graph);
      changes.push({ key: key, from: r2(before), to: r2(h.confidence), status: h.status, prevStatus: prevStatus, dir: 'up' });
    }
    if (x.correct) {
      var traps = {}; for (var l in (q.dx || {})) if (q.dx[l].mis) traps[q.dx[l].mis] = 1;
      for (var k in A.misconceptions) {
        var m = A.misconceptions[k];
        if (m.resolvedAt) continue;
        var w = traps[k] ? 1 : (m.conceptId === q.conceptTag ? 0.3 : 0);   // unrelated concepts: no effect
        if (!w) continue;
        if (x.conf != null && x.conf <= 0.25) w *= 0.4;                      // a guess is weak counter-evidence
        var b0 = m.confidence;
        m.confidence = m.confidence * (1 - K_DOWN * w);
        m.counter.push({ attemptId: x.attemptId, bankId: q.id, at: x.now, weight: r2(w) });
        if (m.counter.length > 20) m.counter.shift();
        if (m.confidence < 0.15 && m.counter.length >= 2) m.resolvedAt = x.now;
        m.status = statusOf(m); m.severity = severityOf(m, graph);
        changes.push({ key: k, from: r2(b0), to: r2(m.confidence), status: m.status, dir: 'down' });
      }
    }
    return changes;
  }

  /* ---------------------------------------------- recovery pathway
     One meaningful mistake → understand · practice (similar, transfer,
     prerequisite) · verify. Steps complete only from real attempts. */
  var PATH_CATS = ['conceptual_misunderstanding', 'distractor_confusion', 'prerequisite_weakness', 'transfer_failure',
    'multi_step_failure', 'knowledge_gap', 'procedural_error', 'unknown'];
  function maybeStartPathway(A, x, cls, graph, bank, topicMastery) {
    if (x.correct || PATH_CATS.indexOf(cls.category) < 0) return null;
    var P = A.pathway, cid = x.question.conceptTag;
    if (P && P.status === 'active' && P.conceptId === cid && !P.steps.some(function (s) { return s.kind === 'verify' && s.done; })) {
      P.mistakes++; return null;                                   // already on a path for this concept
    }
    if (P && P.status === 'active') { P.status = 'superseded'; P.endedAt = x.now; }
    var steps = [{ kind: 'understand', done: true, ok: null, at: x.now }];
    var weak = weakPrereqs(A, cid, graph, topicMastery, x.now);
    var preTarget = weak.length ? weak[0].id : null;
    if (!preTarget && cls.category !== 'careless') {
      var node = graph.concepts[cid];
      (node ? node.prerequisites : []).some(function (p) {
        if (conceptView(A, p, graph, topicMastery, x.now).n === 0 && bank.some(function (q) { return q.conceptTag === p; })) { preTarget = p; return true; }
        return false;
      });
    }
    if (preTarget && weak.length) steps.push({ kind: 'prerequisite', concept: preTarget, done: false });  // weak base first
    steps.push({ kind: 'similar', done: false });
    if (bank.some(function (q) { return q.conceptTag === cid && q.id !== x.question.id && (q.form === 'transfer' || q.form === 'multistep'); }))
      steps.push({ kind: 'transfer', done: false });
    if (preTarget && !weak.length) steps.push({ kind: 'prerequisite', concept: preTarget, done: false });
    steps.push({ kind: 'verify', done: false });
    A.pathway = { id: nextId(A, 'path-'), conceptId: cid, misKey: cls.misKey, originBankId: x.question.id, originAttemptId: x.attemptId,
      category: cls.category, startedAt: x.now, status: 'active', mistakes: 1, steps: steps };
    A.pathways.push({ id: A.pathway.id, conceptId: cid, startedAt: x.now });
    if (A.pathways.length > 30) A.pathways.shift();
    return A.pathway;
  }
  function pendingStep(P) {
    if (!P || P.status !== 'active') return null;
    for (var i = 0; i < P.steps.length; i++) if (!P.steps[i].done) return P.steps[i];
    return null;
  }
  function stepMatches(P, step, q) {
    if (!P || !step) return false;
    var cid = P.conceptId;
    if (step.kind === 'prerequisite') return q.conceptTag === step.concept;
    if (q.conceptTag !== cid) return false;
    if (step.kind === 'similar') return q.id !== P.originBankId && (q.form === 'recall' || q.form === 'apply');
    if (step.kind === 'transfer') return q.id !== P.originBankId && (q.form === 'transfer' || q.form === 'multistep');
    if (step.kind === 'verify') {
      if (P.misKey && q.dx) for (var l in q.dx) if (q.dx[l].mis === P.misKey) return true;
      return q.id === P.originBankId;
    }
    return false;
  }
  function advancePathway(A, x, decision) {
    var P = A.pathway; if (!P || P.status !== 'active' || !decision || decision.pathwayId !== P.id) return null;
    var st = null;
    P.steps.forEach(function (s) { if (!st && !s.done && s.kind === decision.pathwayStep) st = s; });
    if (!st) return null;
    st.done = true; st.ok = !!x.correct; st.at = x.now; st.attemptId = x.attemptId; st.bankId = x.question.id;
    if (st.kind === 'verify') { P.status = x.correct ? 'completed' : 'needs_more'; P.endedAt = x.now; }
    return { pathwayId: P.id, step: st.kind, ok: st.ok, status: P.status };
  }

  /* ------------------------------------------------------ record attempt */
  function recordAttempt(A, x, ctx) {
    A = ensure(A);
    var t0 = Date.now(), graph = ctx.graph, bank = ctx.bank, now = x.now || Date.now();
    var q = x.question;
    var conf = confValue(x.confidence);
    var attemptId = nextId(A, 'att-');
    var base = { question: q, picked: x.picked, correct: !!x.correct, conf: conf, ms: typeof x.ms === 'number' ? x.ms : null,
      hints: !!x.hints, now: now, attemptId: attemptId, mode: x.mode || 'practice', timeLeftFrac: x.timeLeftFrac };
    var cls = classify(A, base, graph, ctx.topicMastery);
    var semanticInfo = null;
    if (x.semantic) { var mg = mergeSemantic(cls, x.semantic); cls = mg.result; semanticInfo = { accepted: mg.accepted, reason: mg.reason || null }; }

    /* misconceptions before mastery so classification saw the prior state */
    var misChanges = updateMisconceptions(A, base, cls, graph);

    var c = conceptState(A, q.conceptTag, graph, ctx.topicMastery);
    var before = Model.read(c).mastery;
    Model.update(c, { correct: base.correct, difficulty: q.difficulty, conf: conf, hints: base.hints, category: cls.category, now: now });
    c.n++; if (base.correct) c.ok++;
    c.recent = (c.recent || []).concat([base.correct ? 1 : 0]).slice(-6);
    var f = c.byForm[q.form || 'recall'] || (c.byForm[q.form || 'recall'] = { n: 0, ok: 0 }); f.n++; if (base.correct) f.ok++;
    var dd = c.byDiff[q.difficulty] || (c.byDiff[q.difficulty] = { n: 0, ok: 0 }); dd.n++; if (base.correct) dd.ok++;
    if (base.correct && (conf == null || conf > 0.25)) c.box = Math.min(6, (c.box || 0) + 1); else if (!base.correct) c.box = 0;
    c.lastAt = now;
    var after = Model.read(c).mastery;
    c.hist = (c.hist || []).concat([{ at: now, m: r2(after) }]).slice(-12);

    var decision = x.decisionId ? findDecision(A, x.decisionId) : null;
    var step = advancePathway(A, base, decision);
    var path = maybeStartPathway(A, base, cls, graph, bank, ctx.topicMastery);

    var att = { id: attemptId, bankId: q.id, servedId: x.servedId || null, sessionId: x.sessionId || null, decisionId: x.decisionId || null,
      at: now, concept: q.conceptTag, topic: q.topic, form: q.form || 'recall', difficulty: q.difficulty,
      picked: x.picked, correct: base.correct, conf: conf, ms: base.ms, hints: base.hints,
      category: cls.category, categoryConfidence: cls.confidence, misKey: cls.misKey, mode: base.mode };
    A.attempts.push(att); if (A.attempts.length > 300) A.attempts.shift();

    var out = { attempt: att, classification: cls, semantic: semanticInfo,
      mastery: { concept: q.conceptTag, from: r2(before), to: r2(after), n: c.n, model: Model.id },
      misconceptions: misChanges, pathwayStep: step, pathway: path ? clone(path) : (A.pathway ? clone(A.pathway) : null) };
    log(A, { task_type: 'attempt', question_id: q.id, concept_id: q.conceptTag, latency_ms: Date.now() - t0,
      mastery_update: out.mastery, misconception_update: misChanges, category: cls.category, decision_id: x.decisionId || null, online: ctx.online });
    return out;
  }

  /* ---------------------------------------------------- candidate scoring */
  function targetDifficulty(v) {
    var t = 1 + 2 * clamp((v.mastery - 0.3) / 0.6, 0, 1);       // 0.3 → easy … 0.9 → hard
    var rec = v.recent.slice(-3);
    if (rec.length === 3 && rec[0] + rec[1] + rec[2] === 3) t += 0.3; // cautious step up after 3 right in a row
    if (v.n === 0) t = Math.min(t, 2);                               // never start a concept on a hard item
    return clamp(t, 1, 3);
  }
  function struggling(A, id) {
    var c = A.concepts[id], rec = c ? c.recent.slice(-4) : [];
    var wrong = rec.filter(function (r) { return !r; }).length;
    return wrong >= 2 || !!openMisFor(A, id);
  }

  function scoreCandidates(A, ctx) {
    var graph = ctx.graph, bank = ctx.bank, now = ctx.now, tm = ctx.topicMastery;
    var served = ctx.served || [], last = A.attempts[A.attempts.length - 1];
    var answeredAt = {}; A.attempts.forEach(function (a) { answeredAt[a.bankId] = a.at; });
    var P = A.pathway && A.pathway.status === 'active' ? A.pathway : null, step = pendingStep(P);
    var views = {};
    function V(id) { return views[id] || (views[id] = conceptView(A, id, graph, tm, now)); }
    var pool = bank.slice();
    if (ctx.topic) { var on = pool.filter(function (q) { return q.topic === ctx.topic; }); if (on.length) pool = on; }
    if (ctx.concept) { var oc = pool.filter(function (q) { return q.conceptTag === ctx.concept; }); if (oc.length) pool = oc; }
    var fresh = pool.filter(function (q) { return served.indexOf(q.id) < 0; });
    if (!fresh.length) fresh = pool;                                // exhausted: repetition penalty still applies

    return fresh.map(function (q) {
      var v = V(q.conceptTag), d = DIFF[q.difficulty] || 2, tgt = targetDifficulty(v), node = graph.concepts[q.conceptTag];
      var t = {};
      t.mastery_gap = W.gap * (1 - v.mastery);
      t.information = W.info * Math.min(1, v.sd / 0.25);
      var pv = 0, preFor = null;
      if (v.mastery < 0.75 || v.n === 0) {
        (graph.dependents ? graph.dependents(q.conceptTag) : []).forEach(function (dep) {
          if (struggling(A, dep)) { var x = 1 - v.mastery * 0.5; if (x > pv) { pv = x; preFor = dep; } }
        });
      }
      t.prerequisite_value = W.prereq * pv;
      var retNeed = (v.n >= 1 && v.mastery >= 0.65) ? (1 - v.recall) : 0;
      t.retention_value = W.retention * retNeed;
      t.difficulty_fit = W.fit * (1 - Math.abs(d - tgt) / 2);
      t.excessive_difficulty = -W.overreach * Math.max(0, d - tgt - 0.75);
      var mv = 0, misHit = null;
      for (var k in A.misconceptions) {
        var h = A.misconceptions[k]; if (h.resolvedAt) continue;
        var trap = false; for (var l in (q.dx || {})) if (q.dx[l].mis === k) trap = true;
        var val = trap ? 0.6 + 0.4 * (1 - Math.abs(h.confidence - 0.5) * 2) : (h.conceptId === q.conceptTag ? 0.3 * h.confidence : 0);
        if (val > mv) { mv = val; misHit = { key: k, trap: trap, confidence: r2(h.confidence), status: h.status }; }
      }
      t.misconception_relevance = W.mis * mv;
      var sv = 0, rf = v.byForm.recall || v.byForm.apply;
      if ((q.form === 'transfer' || q.form === 'multistep') && rf && rf.n >= 1 && rf.ok / rf.n >= 0.7) {
        var tf = v.byForm[q.form]; sv = !tf ? 1 : (tf.ok < tf.n ? 0.5 : 0);
      }
      t.cognitive_skill_value = W.skill * sv;
      var aAt = answeredAt[q.id];
      t.novelty = W.novelty * (aAt == null ? 1 : (now - aAt > 3 * DAY ? 0.4 : 0));
      var pm = stepMatches(P, step, q);
      t.pathway = pm ? W.pathway : 0;
      t.excessive_repetition = -(served.indexOf(q.id) >= 0 ? W.repeat : 0)
        - (aAt != null && now - aAt < DAY ? W.repeat * 0.25 : 0)
        /* same concept back-to-back is repetition, unless it is a pathway step or a
           different FORM of a concept the learner just recalled (that is transfer) */
        - (!pm && !sv && last && last.concept === q.conceptTag && now - last.at < 30 * 60e3 ? W.sameConcept : 0);
      var score = 0; for (var n in t) score += t[n];
      return { q: q, score: score, terms: t, target: tgt, view: v, preFor: preFor, misHit: misHit, pathwayMatch: pm ? step.kind : null };
    }).sort(function (a, b) { return b.score - a.score || (a.q.id < b.q.id ? -1 : 1); });
  }

  function strategyOf(s, now) {
    now = now || Date.now();
    if (s.pathwayMatch) return ({ similar: 'remediation', transfer: 'transfer', prerequisite: 'prerequisite_repair', verify: 'verification' })[s.pathwayMatch];
    var t = s.terms, best = null, bv = 0.35;
    [['misconception_relevance', 'misconception_check'], ['prerequisite_value', 'prerequisite_repair'],
     ['retention_value', 'retention'], ['cognitive_skill_value', 'transfer']].forEach(function (p) { if (t[p[0]] > bv) { bv = t[p[0]]; best = p[1]; } });
    if (best) return best;
    if (s.view.n >= 3 && s.view.mastery >= 0.7 && (DIFF[s.q.difficulty] || 2) >= 3) return 'challenge';
    if (s.view.n >= 1 && s.view.mastery >= 0.55 && s.view.mastery < 0.8 && s.view.lastAt && (now - s.view.lastAt) < DAY) return 'reinforcement';
    if (s.view.n === 0) return 'exploration';
    return 'weakness_repair';
  }
  var STRATEGY_FA = { remediation: 'تمرین مشابه', transfer: 'موقعیت تازه', prerequisite_repair: 'ترمیم پیش‌نیاز',
    verification: 'سنجش دوباره', misconception_check: 'بررسی یک بدفهمی', retention: 'مرور برای ماندگاری',
    challenge: 'چالش', reinforcement: 'تثبیت', exploration: 'شناخت', weakness_repair: 'رفع ضعف' };

  function pct(x) { return Math.round(x * 100); }
  function explain(s, A, graph, now) {
    var q = s.q, v = s.view, c = q.conceptTag, out = [], st = strategyOf(s, now);
    var P = A.pathway;
    if (st === 'prerequisite_repair') {
      var dep = s.preFor || (P && P.conceptId);
      out.push('«' + c + '» پایه‌ی «' + dep + '» است و پاسخ‌های اخیرت روی «' + dep + '» ناپایدار بوده؛ اول پایه را محکم می‌کنیم.');
    } else if (st === 'remediation') out.push('بعد از اشتباه روی «' + c + '»، یک سؤال هم‌خانواده تا همان ایده تثبیت شود.');
    else if (st === 'transfer') out.push('«' + c + '» را در شکل ساده‌تر بلدی؛ این سؤال می‌سنجد که فهمت به موقعیت تازه منتقل می‌شود یا نه.');
    else if (st === 'verification') out.push('سنجش دوباره‌ی «' + c + '» بعد از تمرین، تا ببینیم واقعاً اصلاح شده یا نه.');
    else if (st === 'misconception_check' && s.misHit) {
      var h = A.misconceptions[s.misHit.key];
      out.push('پاسخ‌های اخیرت احتمال «' + h.description + '» را مطرح می‌کند (' + h.distinct + ' شاهد). این سؤال همان تله را دارد تا معلوم شود.');
    } else if (st === 'retention') out.push('«' + c + '» را قبلاً خوب جواب دادی، ولی ' + Math.max(1, Math.round((now - v.lastAt) / DAY)) + ' روز گذشته و احتمال فراموشی بالا رفته.');
    else if (st === 'challenge') out.push('پاسخ‌های اخیرت روی «' + c + '» پایدار بوده؛ یک پله سخت‌تر تا مطمئن شویم تسلط واقعی است.');
    else if (st === 'reinforcement') out.push('«' + c + '» تازه دارد جا می‌افتد؛ یک تکرار کوتاه برای تثبیت.');
    else if (st === 'exploration') out.push('برای «' + c + '» هنوز پاسخی از خودت ثبت نشده؛ این سؤال اولین شاهد واقعی را می‌سازد.');
    else out.push('تسلط تخمینی «' + c + '» حدود ' + pct(v.mastery) + '٪ است (' + v.n + ' پاسخ) و از بیشتر مفاهیم پایین‌تر است.');
    var diffFa = { easy: 'ساده', medium: 'متوسط', hard: 'سخت' }[q.difficulty];
    if (s.terms.difficulty_fit >= W.fit * 0.75) out.push('سختی «' + diffFa + '» با سطح فعلی‌ات جور است.');
    return { strategy: st, strategyFa: STRATEGY_FA[st], reasons: out };
  }

  /* --------------------------------------------------------- select */
  function selectNext(A, ctx) {
    A = ensure(A);
    var t0 = Date.now(), now = ctx.now || Date.now();
    var scored = scoreCandidates(A, { graph: ctx.graph, bank: ctx.bank, now: now, topicMastery: ctx.topicMastery,
      served: ctx.served, topic: ctx.topic, concept: ctx.concept });
    if (!scored.length) throw Object.assign(new Error('no candidates'), { code: 'NO_CANDIDATES' });
    var best = scored[0], ex = explain(best, A, ctx.graph, now);
    var P = A.pathway && A.pathway.status === 'active' ? A.pathway : null;
    var rel = [best.q.conceptTag].concat(ctx.graph.concepts[best.q.conceptTag] ? ctx.graph.concepts[best.q.conceptTag].prerequisites : []);
    var dec = {
      decisionId: nextId(A, 'dec-'), requestId: ctx.requestId || null, sessionId: ctx.sessionId || null,
      bankId: best.q.id, servedId: null, selectedAt: now, engineVersion: VERSION, weights: W.version, masteryModel: Model.id,
      strategy: ex.strategy, reasons: ex.reasons, targetDifficulty: r2(best.target),
      pathwayId: best.pathwayMatch && P ? P.id : null, pathwayStep: best.pathwayMatch || null,
      candidateCount: scored.length,
      candidates: scored.slice(0, 5).map(function (s) { var o = {}; for (var k in s.terms) o[k] = r2(s.terms[k]); return { bankId: s.q.id, concept: s.q.conceptTag, score: r2(s.score), terms: o }; }),
      relevantConcepts: rel,
      relevantMisconceptions: Object.keys(A.misconceptions).filter(function (k) { return !A.misconceptions[k].resolvedAt; })
        .map(function (k) { var h = A.misconceptions[k]; return { key: k, confidence: r2(h.confidence), status: h.status }; }),
      snapshot: rel.map(function (id) { var v = conceptView(A, id, ctx.graph, ctx.topicMastery, now); return { concept: id, mastery: r2(v.mastery), sd: r2(v.sd), n: v.n }; }),
      fallback: false
    };
    A.decisions.push(dec); if (A.decisions.length > 100) A.decisions.shift();
    A.lastDecisionId = dec.decisionId;
    log(A, { task_type: 'select', request_id: dec.requestId, question_id: best.q.id, concept_id: best.q.conceptTag,
      latency_ms: Date.now() - t0, candidate_count: scored.length, selected_question: best.q.id, selection_reason: ex.strategy, online: ctx.online });
    return { question: best.q, decision: clone(dec), ranked: scored };
  }
  function previewNext(A, ctx) {                      // rank without recording a decision (coach: "what next?")
    var s = scoreCandidates(ensure(A), Object.assign({}, ctx, { now: ctx.now || Date.now() }));
    if (!s.length) return null;
    return { bankId: s[0].q.id, concept: s[0].q.conceptTag, explain: explain(s[0], A, ctx.graph, ctx.now || Date.now()) };
  }
  function bindServed(A, decisionId, servedId) { var d = findDecision(A, decisionId); if (d) d.servedId = servedId; }
  function findDecision(A, id) {
    for (var i = A.decisions.length - 1; i >= 0; i--) { var d = A.decisions[i]; if (d.decisionId === id || d.servedId === id) return d; }
    return null;
  }
  function explainDecision(A, id) {
    var d = id ? findDecision(A, id) : findDecision(A, A.lastDecisionId);
    if (!d) return null;
    var outcome = A.attempts.filter(function (a) { return a.decisionId === d.decisionId; })[0] || null;
    return Object.assign(clone(d), { outcome: outcome ? { correct: outcome.correct, category: outcome.category } : null });
  }

  /* ---------------------------------------------------- views for UI */
  function graphView(A, graph, topicMastery, now) {
    A = ensure(A); now = now || Date.now();
    var topics = {};
    Object.keys(graph.concepts).forEach(function (id) {
      var node = graph.concepts[id], v = conceptView(A, id, graph, topicMastery, now);
      var mis = Object.keys(A.misconceptions).map(function (k) { return A.misconceptions[k]; })
        .filter(function (h) { return h.conceptId === id && (h.status !== 'resolved' || now - h.resolvedAt < 7 * DAY); })
        .map(function (h) { return { key: h.key, description: h.description, status: h.status, confidence: r2(h.confidence), evidence: h.distinct, severity: h.severity }; });
      var first = v.byForm, trendFrom = A.concepts[id] && A.concepts[id].hist && A.concepts[id].hist[0];
      (topics[node.topic] = topics[node.topic] || []).push({
        id: id, prerequisites: node.prerequisites, related: node.related,
        evidence: v.n, mastery: v.n ? pct(v.mastery) : null, uncertainty: v.n ? pct(v.sd) : null,
        recall: v.n ? pct(v.recall) : null, lastAt: v.lastAt, byForm: first,
        trend: trendFrom && v.n >= 2 ? pct(v.mastery) - Math.round(trendFrom.m * 100) : null,
        struggling: struggling(A, id), misconceptions: mis
      });
    });
    return Object.keys(topics).map(function (t) {
      var cs = topics[t], live = cs.filter(function (c) { return c.evidence; });
      var agg = live.length ? Math.round(live.reduce(function (s, c) { return s + c.mastery * (c.evidence + 1); }, 0) / live.reduce(function (s, c) { return s + c.evidence + 1; }, 0)) : null;
      return { topic: t, topicMastery: topicMastery ? topicMastery[t] : null, liveMastery: agg, concepts: cs };
    });
  }

  /* Learning DNA: only statements the attempt log supports, each with its n. */
  function learnerProfile(A, graph, now) {
    A = ensure(A); now = now || Date.now();
    var at = A.attempts.filter(function (a) { return a.mode !== 'seed'; });
    var MIN = 6;
    if (at.length < MIN) return { ready: false, need: MIN - at.length, attempts: at.length, items: [], practice: [] };
    var items = [];
    function acc(list) { return list.length ? list.filter(function (a) { return a.correct; }).length / list.length : null; }
    var FF = (graph && graph.FORM_FA) || {};
    var forms = {}; at.forEach(function (a) { (forms[a.form] = forms[a.form] || []).push(a); });
    var fr = Object.keys(forms).filter(function (f) { return forms[f].length >= 3; }).map(function (f) { return { f: f, acc: acc(forms[f]), n: forms[f].length }; });
    if (fr.length >= 2) {
      fr.sort(function (a, b) { return b.acc - a.acc; });
      var hi = fr[0], lo = fr[fr.length - 1];
      if (hi.acc - lo.acc >= 0.25) {
        items.push({ id: 'form-strong', kind: 'strength', text: 'سؤال‌های «' + FF[hi.f] + '» را بهتر جواب می‌دهی', evidence: pct(hi.acc) + '٪ از ' + hi.n });
        items.push({ id: 'form-weak', kind: 'weakness', text: 'پاسخ‌های اخیر نشان می‌دهد «' + FF[lo.f] + '» هنوز سخت‌تر است', evidence: pct(lo.acc) + '٪ از ' + lo.n });
      }
    }
    var sure = at.filter(function (a) { return a.conf != null && a.conf >= 0.85; });
    if (sure.length >= 3) {
      var sw = sure.filter(function (a) { return !a.correct; }).length / sure.length;
      if (sw >= 0.34) items.push({ id: 'overconf', kind: 'pattern', text: 'وقتی خیلی مطمئنی، گاهی همان‌جا اشتباه می‌کنی؛ بدفهمی‌ها معمولاً همین شکل‌اند', evidence: Math.round(sw * sure.length) + ' از ' + sure.length });
      else if (sw <= 0.1) items.push({ id: 'calibrated', kind: 'strength', text: 'اطمینانت با نتیجه هم‌خوان است', evidence: pct(1 - sw) + '٪ از ' + sure.length });
    }
    var wrong = at.filter(function (a) { return !a.correct; });
    var timed = wrong.filter(function (a) { return typeof a.ms === 'number'; });
    if (timed.length >= 3) {
      var fast = timed.filter(function (a) { return a.ms < 0.3 * (EXPECTED_MS[a.difficulty] || 40000); });
      if (fast.length / timed.length >= 0.4) items.push({ id: 'rushing', kind: 'pattern', text: 'بیشتر اشتباه‌های اخیر در پاسخ‌های خیلی سریع بوده', evidence: fast.length + ' از ' + timed.length });
    }
    var rec = []; // after a wrong answer on a concept, was the next attempt on it right?
    for (var i = 0; i < at.length; i++) if (!at[i].correct) {
      for (var j = i + 1; j < at.length; j++) if (at[j].concept === at[i].concept) { rec.push(at[j].correct); break; }
    }
    if (rec.length >= 2) {
      var rr = rec.filter(Boolean).length / rec.length;
      items.push(rr >= 0.6
        ? { id: 'recovers', kind: 'strength', text: 'بعد از دیدن توضیح، معمولاً سؤال بعدیِ همان مفهوم را درست می‌زنی', evidence: Math.round(rr * rec.length) + ' از ' + rec.length }
        : { id: 'sticky', kind: 'weakness', text: 'بعد از توضیح، همان مفهوم هنوز تکرار می‌شود؛ یک مثال حل‌شده‌ی بیشتر لازم است', evidence: Math.round(rr * rec.length) + ' از ' + rec.length });
    }
    var hinted = at.filter(function (a) { return a.hints; }), plain = at.filter(function (a) { return !a.hints; });
    if (hinted.length >= 2 && plain.length >= 3 && acc(hinted) - acc(plain) >= 0.2)
      items.push({ id: 'hints', kind: 'pattern', text: 'با یک راهنمای کوچک عملکردت بهتر می‌شود', evidence: pct(acc(hinted)) + '٪ در برابر ' + pct(acc(plain)) + '٪' });
    var byD = {}; at.forEach(function (a) { (byD[a.difficulty] = byD[a.difficulty] || []).push(a); });
    if (byD.easy && byD.easy.length >= 3 && byD.hard && byD.hard.length >= 2 && acc(byD.easy) - acc(byD.hard) >= 0.35)
      items.push({ id: 'diff', kind: 'pattern', text: 'سؤال‌های ساده محکم‌اند، ولی با بالا رفتن سختی افت می‌کنی', evidence: pct(acc(byD.easy)) + '٪ ساده، ' + pct(acc(byD.hard)) + '٪ سخت' });
    var moved = Object.keys(A.concepts).map(function (k) { var h = A.concepts[k].hist || []; return h.length >= 2 ? h[h.length - 1].m - h[0].m : null; }).filter(function (x) { return x != null; });
    if (moved.length >= 2) {
      var avg = moved.reduce(function (s, x) { return s + x; }, 0) / moved.length;
      items.push({ id: 'velocity', kind: avg >= 0 ? 'strength' : 'pattern', text: avg >= 0 ? 'تسلط مفاهیمی که تمرین کردی رو به بالاست' : 'روی مفاهیم تمرین‌شده هنوز پیشرفت خالص دیده نمی‌شود', evidence: (avg >= 0 ? '+' : '') + pct(avg) + ' واحد در ' + moved.length + ' مفهوم' });
    }
    var practice = [];
    var has = function (id) { return items.some(function (x) { return x.id === id; }); };
    if (has('form-weak')) practice.push('سؤال‌های «' + FF[fr[fr.length - 1].f] + '» را لابه‌لای سؤال‌های ساده‌تر تمرین کن');
    if (has('rushing')) practice.push('قبل از انتخاب، صورت سؤال را یک بار کامل بخوان');
    if (has('sticky')) practice.push('اول یک مثال حل‌شده، بعد تمرین');
    if (has('recovers')) practice.push('بعد از هر اشتباه، فوراً یک سؤال مشابه');
    if (has('diff')) practice.push('سختی را پله‌پله بالا ببر');
    if (has('overconf')) practice.push('روی گزینه‌هایی که «خیلی مطمئنی» یک لحظه مکث کن');
    return { ready: true, attempts: at.length, items: items, practice: practice };
  }

  /* compact, relevant-only context for the coach (never the whole log) */
  function coachContext(A, ctx) {
    A = ensure(A); var now = ctx.now || Date.now(), graph = ctx.graph;
    var last = A.attempts[A.attempts.length - 1] || null;
    var mis = Object.keys(A.misconceptions).map(function (k) { return A.misconceptions[k]; }).filter(function (h) { return !h.resolvedAt; })
      .sort(function (a, b) { return b.confidence - a.confidence; }).slice(0, 3)
      .map(function (h) { return { key: h.key, concept: h.conceptId, description: h.description, status: h.status, confidence: r2(h.confidence), evidence: h.distinct }; });
    var live = Object.keys(A.concepts).map(function (id) { return conceptView(A, id, graph, ctx.topicMastery, now); }).filter(function (v) { return v.n > 0; })
      .sort(function (a, b) { return a.mastery - b.mastery; });
    var recentCats = {}; A.attempts.slice(-10).forEach(function (a) { if (!a.correct) recentCats[a.category] = (recentCats[a.category] || 0) + 1; });
    var d = findDecision(A, A.lastDecisionId);
    return {
      engine: VERSION, liveAttempts: A.attempts.length,
      current: last ? { concept: last.concept, correct: last.correct, category: last.category, categoryFa: CATEGORY_FA[last.category] } : null,
      prerequisites: last && graph.concepts[last.concept] ? graph.concepts[last.concept].prerequisites.map(function (p) { var v = conceptView(A, p, graph, ctx.topicMastery, now); return { concept: p, mastery: v.n ? pct(v.mastery) : null, n: v.n }; }) : [],
      misconceptions: mis,
      weakest: live.slice(0, 3).map(function (v) { return { concept: v.id, mastery: pct(v.mastery), n: v.n }; }),
      recentErrorTypes: Object.keys(recentCats).map(function (k) { return { category: k, fa: CATEGORY_FA[k], n: recentCats[k] }; }).sort(function (a, b) { return b.n - a.n; }),
      lastDecision: d ? { bankId: d.bankId, strategy: d.strategy, strategyFa: STRATEGY_FA[d.strategy], reasons: d.reasons } : null,
      pathway: A.pathway && A.pathway.status === 'active' ? { concept: A.pathway.conceptId, steps: A.pathway.steps.map(function (s) { return { kind: s.kind, done: s.done, ok: s.ok }; }) } : null
    };
  }

  /* ---------------------------------------------------- observability */
  function log(A, e) {
    e.ts = Date.now(); e.engine_version = VERSION; e.model = semantic ? 'deterministic+semantic' : 'deterministic'; e.scope = 'local-learner';
    if (e.online === undefined) { try { e.online = typeof navigator !== 'undefined' ? navigator.onLine : null; } catch (x) { e.online = null; } }
    A.events.push(e); if (A.events.length > 200) A.events.shift();
  }
  function logError(A, task, err, extra) { log(ensure(A), Object.assign({ task_type: task, error: String(err && err.message || err) }, extra || {})); }

  root.AdaptiveEngine = {
    ensure: ensure, validId: validId,                       /* v12.6: exposed for the hardening tests (read-only helpers) */
    VERSION: VERSION, initState: initState, ensure: ensure,
    recordAttempt: recordAttempt, selectNext: selectNext, previewNext: previewNext, bindServed: bindServed,
    explainDecision: explainDecision, graphView: graphView, learnerProfile: learnerProfile, coachContext: coachContext,
    classify: classify, conceptView: conceptView, targetDifficulty: targetDifficulty, scoreCandidates: scoreCandidates,
    confValue: confValue, logError: logError, CATEGORY_FA: CATEGORY_FA, STRATEGY_FA: STRATEGY_FA,
    setWeights: function (w) { W = Object.assign(clone(DEFAULT_WEIGHTS), w || {}); return clone(W); },
    weights: function () { return clone(W); },
    setMasteryModel: function (m) { Model = m && m.prior && m.update && m.read ? m : BetaModel; return Model.id; },
    setSemanticClassifier: setSemanticClassifier, _mergeSemantic: mergeSemantic
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.AdaptiveEngine;
})(typeof window !== 'undefined' ? window : globalThis);
