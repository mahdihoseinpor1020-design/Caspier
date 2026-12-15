/* Authorized Content Import + Konkur Blueprint Allocator (57-authorized-import.mjs).
   - Enforces explicit legal provenance on every imported question or lesson batch:
     source_name, license_type (open_textbook | official_released_konkur | publisher_licensed | original_authored),
     legal_confirmed === true, version, and batch_id (for clean revocation/deletion).
   - Allocates original AI question generation quotas by Konkur / Final Exam blueprint weights. */

const IMP_LICENSES = Object.freeze({
  open_textbook: 'کتاب درسی رسمی (منبع آزاد)',
  official_released_konkur: 'سؤال منتشرشدهٔ کنکور سراسری (با رعایت مجوز)',
  publisher_licensed: 'قرارداد رسمی با ناشر / مؤلف',
  original_authored: 'تألیف اختصاصی کاسپیر',
});

function impNormalizeProvenance(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const sourceName = String(m.source_name || '').trim().slice(0, 120);
  const licenseType = IMP_LICENSES[m.license_type] ? m.license_type : '';
  const legalConfirmed = m.legal_confirmed === true;
  const version = String(m.version || '1.0').trim().slice(0, 32);
  const importedBy = String(m.imported_by || 'admin').trim().slice(0, 64);
  const notes = String(m.notes || '').trim().slice(0, 240);
  const batchId = String(m.batch_id || ('imp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7))).slice(0, 48);
  const errors = [];
  if (sourceName.length < 2) errors.push('missing_source_name');
  if (!licenseType) errors.push('invalid_license_type');
  if (!legalConfirmed) errors.push('legal_confirmation_required');
  if (!version) errors.push('missing_version');
  if (!/^[A-Za-z0-9_-]{4,48}$/.test(batchId)) errors.push('invalid_batch_id');
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    provenance: { batch_id: batchId, source_name: sourceName, license_type: licenseType, legal_confirmed: true, version, imported_by: importedBy, notes },
  };
}

function impValidateBatch({ meta, items, topic }) {
  const prov = impNormalizeProvenance(meta);
  if (!prov.ok) return { ok: false, errors: prov.errors, valid: [], rejected: [] };
  const list = Array.isArray(items) ? items : [];
  if (!list.length || list.length > 200) return { ok: false, errors: ['invalid_batch_size'], valid: [], rejected: [] };
  const valid = [];
  const rejected = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const clean = {
      ...raw,
      stem: typeof bankFixFa === 'function' ? bankFixFa(raw && raw.stem) : String((raw && raw.stem) || '').trim(),
      options: Array.isArray(raw && raw.options) ? raw.options.map((o) => (typeof bankFixFa === 'function' ? bankFixFa(o) : String(o || '').trim())) : [],
      explanation: typeof bankFixFa === 'function' ? bankFixFa(raw && raw.explanation) : String((raw && raw.explanation) || '').trim(),
    };
    const v = typeof learnValidate === 'function' ? learnValidate(clean, topic) : { ok: !!(clean.stem && clean.options.length === 4) };
    if (!v.ok) { rejected.push({ index: i, reason: v.reason || 'invalid_shape' }); continue; }
    if (typeof bankLint === 'function') {
      const lint = bankLint(clean, null);
      const blocking = lint.issues.filter((iss) => !(iss === 'lint_copied_source' && (prov.provenance.license_type === 'official_released_konkur' || prov.provenance.license_type === 'publisher_licensed')));
      if (blocking.length) { rejected.push({ index: i, reason: blocking[0] }); continue; }
    }
    valid.push({
      ...v.q,
      provenance: prov.provenance,
      cite: prov.provenance.source_name + ' (' + prov.provenance.version + ')',
    });
  }
  return { ok: true, provenance: prov.provenance, valid, rejected };
}

/* Blueprint allocator: distributes N original questions across chapters/grades proportionally to official marks/weights,
   and assigns balanced easy/medium/hard quotas (30% / 45% / 25% by default). */
function impAllocateByBlueprint({ chapters, total = 30, diffMix = { easy: 0.3, medium: 0.45, hard: 0.25 } }) {
  const rows = (Array.isArray(chapters) ? chapters : []).filter((c) => c && (c.topic_id || c.chapter != null) && Number(c.marks || c.weight || 1) > 0);
  const N = Math.max(1, Math.min(300, Math.round(Number(total) || 30)));
  if (!rows.length) return { total: 0, allocations: [] };
  const sumW = rows.reduce((s, r) => s + Number(r.marks || r.weight || 1), 0);
  const exact = rows.map((r) => ({ ...r, w: Number(r.marks || r.weight || 1) / sumW * N }));
  const counts = exact.map((x) => Math.floor(x.w));
  let rem = N - counts.reduce((s, c) => s + c, 0);
  const order = exact.map((x, i) => [i, x.w - counts[i]]).sort((a, b) => b[1] - a[1]);
  for (let k = 0; k < rem; k++) counts[order[k % order.length][0]]++;
  const allocations = exact.map((x, i) => {
    const n = counts[i];
    const easy = Math.round(n * (diffMix.easy ?? 0.3));
    const hard = Math.round(n * (diffMix.hard ?? 0.25));
    const medium = Math.max(0, n - easy - hard);
    return {
      topic_id: x.topic_id || null,
      book: x.book || null,
      chapter: x.chapter ?? null,
      title: x.title || '',
      count: n,
      difficulties: { easy, medium, hard },
    };
  }).filter((a) => a.count > 0);
  return { total: N, allocations };
}
