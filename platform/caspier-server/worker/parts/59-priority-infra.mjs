/* Priority Queue, Cost Budgeter, Privacy-Safe Observability, Offline Pack & Diagram Sanitizer (59-priority-infra.mjs).
   Zero user text, zero PII in observability logs. */

const PQ_TIERS = Object.freeze({
  P0_SAFETY: 0,
  P1_INTERACTIVE: 1,
  P2_PRACTICE: 2,
  P3_BACKGROUND: 3,
});

function pqClassify(route, kind) {
  const r = String(route || '').toLowerCase();
  const k = String(kind || '').toLowerCase();
  if (k === 'crisis' || k === 'safety' || r.includes('crisis')) return 'P0_SAFETY';
  if (r.includes('/coach') || r.includes('/tutor/chat') || r.includes('/voice') || k === 'interactive') return 'P1_INTERACTIVE';
  if (r.includes('/question') || r.includes('/lesson') || r.includes('/exam') || k === 'practice') return 'P2_PRACTICE';
  return 'P3_BACKGROUND';
}

function pqBudgetCheck({ tier = 'P2_PRACTICE', usedToday = 0, dailyBudget = 10000, activeInteractive = 0 } = {}) {
  if (tier === 'P0_SAFETY') return { allow: true, tier, reason: 'safety_exempt' };
  const budget = Math.max(1, Number(dailyBudget) || 10000);
  const used = Math.max(0, Number(usedToday) || 0);
  const ratio = used / budget;
  if (tier === 'P3_BACKGROUND') {
    if (activeInteractive >= 4) return { allow: false, tier, reason: 'yield_to_interactive' };
    if (ratio >= 0.85) return { allow: false, tier, reason: 'background_budget_cap' };
  }
  if (tier === 'P2_PRACTICE' && ratio >= 0.98) {
    return { allow: false, tier, reason: 'daily_budget_exhausted' };
  }
  if (tier === 'P1_INTERACTIVE' && ratio >= 1.05) {
    return { allow: false, tier, reason: 'hard_budget_cap' };
  }
  return { allow: true, tier, ratio: Math.round(ratio * 1000) / 1000 };
}

function pqObserve(log, { route, tier, status, ms, tokensEst } = {}) {
  const rec = {
    route: String(route || '').slice(0, 64),
    tier: PQ_TIERS[tier] !== undefined ? tier : 'P2_PRACTICE',
    status: (status | 0) || 200,
    ms: Math.max(0, Math.round(Number(ms) || 0)),
    tokensEst: Math.max(0, Math.round(Number(tokensEst) || 0)),
  };
  if (typeof log === 'function') log('ai_obs', rec);
  return rec;
}

function pqValidateDiagram(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'invalid_diagram' };
  const kind = ['svg', 'chart', 'table'].includes(raw.kind) ? raw.kind : '';
  if (!kind) return { ok: false, reason: 'invalid_diagram_kind' };
  const caption = String(raw.caption || '').replace(/[<>]/g, '').trim().slice(0, 160);
  const altFa = String(raw.alt_fa || caption || '').replace(/[<>]/g, '').trim().slice(0, 200);
  const data = String(raw.data || '').trim();
  if (!data || data.length > 16000) return { ok: false, reason: 'invalid_diagram_size' };
  if (/<script|on\w+\s*=|javascript:|https?:\/\//i.test(data)) return { ok: false, reason: 'unsafe_diagram_content' };
  return { ok: true, diagram: { kind, caption, alt_fa: altFa, data } };
}

function pqBuildOfflinePack({ questions, profile, limit = 20 } = {}) {
  const cap = Math.max(1, Math.min(40, (limit | 0) || 20));
  const list = Array.isArray(questions) ? questions : [];
  const items = [];
  for (const q of list) {
    if (!q || !q.stem || !Array.isArray(q.options) || q.options.length !== 4) continue;
    items.push({
      id: String(q.id || items.length + 1).slice(0, 48),
      topic: String(q.topic || q.topic_title || '').slice(0, 80),
      subject: String(q.subject || '').slice(0, 32),
      difficulty: q.difficulty || 'medium',
      stem: String(q.stem).slice(0, 600),
      options: q.options.map((o) => String(o).slice(0, 220)),
      correct_index: q.correct_index | 0,
      explanation: String(q.explanation || '').slice(0, 800),
      cite: q.cite ? String(q.cite).slice(0, 180) : null,
      diagram: q.diagram && pqValidateDiagram(q.diagram).ok ? pqValidateDiagram(q.diagram).diagram : null,
    });
    if (items.length >= cap) break;
  }
  return {
    v: 1,
    generatedAt: new Date().toISOString(),
    scope: profile && profile.stream ? { grade: profile.grade, stream: profile.stream } : null,
    count: items.length,
    items,
  };
}

function pqRouteModel(taskKind, tier = 'P2_PRACTICE') {
  const k = String(taskKind || '').toLowerCase();
  if (tier === 'P0_SAFETY') return { lane: 'fast_reliable', maxTokens: 512, cacheable: false };
  if (k === 'lesson_summary' || k === 'flashcards' || k === 'quick_one') return { lane: 'fast', maxTokens: 1024, cacheable: true };
  if (k === 'blind_judge' || k === 'mistake_gen' || k === 'scorecard') return { lane: 'reasoning', maxTokens: 2048, cacheable: false };
  return { lane: 'balanced', maxTokens: 1536, cacheable: false };
}

function pqCacheKey(kind, parts) {
  const clean = (Array.isArray(parts) ? parts : [parts]).map((x) => String(x == null ? '' : x).trim().toLowerCase().slice(0, 64)).join('|');
  return 'pq:' + String(kind || 'gen').slice(0, 24) + ':' + clean;
}
