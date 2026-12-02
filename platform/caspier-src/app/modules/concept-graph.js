/* ============================================================================
   کاسپیر — CONCEPT GRAPH + MISCONCEPTION CATALOGUE  (adaptive layer, domain data)
   Authored domain knowledge, not learner data. Everything here is static and
   inspectable: which concept a question tests, which concepts it depends on,
   and — for every wrong option — which misunderstanding picking it would be
   evidence FOR. The adaptive engine only ever turns these into hypotheses;
   confidence comes from the learner's own repeated answers.

   Source of truth for concept ids is the existing `conceptTag` on bank items.
   New concepts added here are prerequisites the original bank did not cover.
   ========================================================================== */
(function (root) {
  'use strict';

  /* id -> { topic, prerequisites[], related[] } (title === id: the Persian tag) */
  var CONCEPTS = {
    'انتشار و شیب غلظت':       { topic: 'انتقال غشایی', prerequisites: [], related: ['انتقال فعال ثانویه'] },
    'پمپ سدیم-پتاسیم':          { topic: 'انتقال غشایی', prerequisites: ['انتشار و شیب غلظت'], related: [] },
    'انتقال فعال ثانویه':       { topic: 'انتقال غشایی', prerequisites: ['پمپ سدیم-پتاسیم', 'انتشار و شیب غلظت'], related: ['زنجیره‌ی انتقال الکترون'] },
    'گلیکولیز':                 { topic: 'تنفس سلولی', prerequisites: [], related: ['تخمیر'] },
    'تخمیر':                    { topic: 'تنفس سلولی', prerequisites: ['گلیکولیز'], related: [] },
    'میتوکندری':                { topic: 'اندامک‌ها', prerequisites: [], related: ['زنجیره‌ی انتقال الکترون'] },
    'زنجیره‌ی انتقال الکترون':  { topic: 'تنفس سلولی', prerequisites: ['گلیکولیز', 'میتوکندری'], related: ['واکنش‌های نوری'] },
    'واکنش‌های نوری':           { topic: 'فتوسنتز', prerequisites: [], related: ['زنجیره‌ی انتقال الکترون'] },
    'چرخه‌ی کالوین':            { topic: 'فتوسنتز', prerequisites: ['واکنش‌های نوری'], related: [] },
    'ساختار DNA':               { topic: 'DNA و همانندسازی', prerequisites: [], related: [] },
    'جهت سنتز DNA':             { topic: 'DNA و همانندسازی', prerequisites: ['ساختار DNA'], related: ['رونویسی'] },
    'رونویسی':                  { topic: 'بیان ژن', prerequisites: ['ساختار DNA'], related: ['جهت سنتز DNA'] },
    'ترجمه':                    { topic: 'بیان ژن', prerequisites: ['رونویسی'], related: ['مسیر ترشح پروتئین'] },
    'مسیر ترشح پروتئین':        { topic: 'اندامک‌ها', prerequisites: ['ترجمه'], related: [] },
    'کروموزوم همتا':            { topic: 'تقسیم سلولی', prerequisites: [], related: [] },
    'میوز در برابر میتوز':      { topic: 'تقسیم سلولی', prerequisites: ['کروموزوم همتا'], related: ['نسبت فنوتیپی'] },
    'ژنوتیپ و فنوتیپ':          { topic: 'وراثت', prerequisites: [], related: [] },
    'نسبت فنوتیپی':             { topic: 'وراثت', prerequisites: ['ژنوتیپ و فنوتیپ'], related: ['میوز در برابر میتوز'] },
    'وراثت وابسته به X':        { topic: 'وراثت', prerequisites: ['نسبت فنوتیپی', 'کروموزوم همتا'], related: [] }
  };

  /* misconception key -> { concept (where it lives), fa (learner-facing) } */
  var MISCONCEPTIONS = {
    active_vs_passive:           { concept: 'انتشار و شیب غلظت', fa: 'یکی‌گرفتن انتقال فعال و غیرفعال (جهت شیب و نیاز به انرژی)' },
    carrier_means_active:        { concept: 'انتشار و شیب غلظت', fa: '«ناقل پروتئینی» را مساوی «انتقال برخلاف شیب» دانستن' },
    pump_stoichiometry:          { concept: 'پمپ سدیم-پتاسیم', fa: 'جابه‌جا کردن تعداد یا جهت یون‌های پمپ سدیم-پتاسیم' },
    secondary_independent:       { concept: 'انتقال فعال ثانویه', fa: 'ندیدن وابستگی انتقال فعال ثانویه به شیبی که پمپ اولیه می‌سازد' },
    active_means_direct_atp:     { concept: 'انتقال فعال ثانویه', fa: '«فعال» را حتماً به معنی مصرف مستقیم ATP گرفتن' },
    substrate_level_main:        { concept: 'زنجیره‌ی انتقال الکترون', fa: 'سهم گلیکولیز و کربس از ATP را بیش از واقع دانستن' },
    uncoupling_stops_etc:        { concept: 'زنجیره‌ی انتقال الکترون', fa: 'یکی‌گرفتن جریان الکترون با ساخت ATP' },
    krebs_uses_o2:               { concept: 'زنجیره‌ی انتقال الکترون', fa: 'تصور اینکه چرخه‌ی کربس مستقیماً اکسیژن مصرف می‌کند' },
    glycolysis_needs_o2:         { concept: 'گلیکولیز', fa: 'تصور اینکه گلیکولیز به اکسیژن نیاز دارد' },
    all_respiration_in_mito:     { concept: 'گلیکولیز', fa: 'همه‌ی مراحل تنفس را درون میتوکندری دانستن' },
    fermentation_types:          { concept: 'تخمیر', fa: 'قاطی کردن تخمیر لاکتیکی و الکلی' },
    o2_from_co2:                 { concept: 'واکنش‌های نوری', fa: 'منبع اکسیژنِ فتوسنتز را CO₂ دانستن' },
    nadph_is_input:              { concept: 'واکنش‌های نوری', fa: 'جابه‌جا کردن ورودی و خروجی زنجیره‌ی نوری' },
    light_vs_calvin:             { concept: 'چرخه‌ی کالوین', fa: 'قاطی کردن کار واکنش‌های نوری با چرخه‌ی کالوین' },
    antiparallel:                { concept: 'ساختار DNA', fa: 'ندیدن ناهمسویی (موازی معکوس) دو رشته‌ی DNA' },
    base_pairing:                { concept: 'ساختار DNA', fa: 'جفت‌شدن نادرست بازهای DNA' },
    template_vs_new_direction:   { concept: 'جهت سنتز DNA', fa: 'یکی‌گرفتن جهت خواندن الگو با جهت ساخت رشته‌ی جدید' },
    transcription_vs_replication:{ concept: 'رونویسی', fa: 'قاطی کردن آنزیم‌های رونویسی و همانندسازی' },
    template_vs_coding:          { concept: 'رونویسی', fa: 'یکی‌گرفتن رشته‌ی الگو و رشته‌ی رمزگذار' },
    transcription_vs_translation:{ concept: 'رونویسی', fa: 'قاطی کردن نقطه‌ی شروع رونویسی و ترجمه' },
    rna_roles:                   { concept: 'ترجمه', fa: 'قاطی کردن نقش mRNA، tRNA و rRNA' },
    rough_vs_smooth_er:          { concept: 'مسیر ترشح پروتئین', fa: 'قاطی کردن نقش شبکه‌ی آندوپلاسمی زبر و صاف' },
    homolog_vs_sister:           { concept: 'کروموزوم همتا', fa: 'یکی‌گرفتن کروموزوم‌های همتا با کروماتیدهای خواهری' },
    genotype_phenotype:          { concept: 'ژنوتیپ و فنوتیپ', fa: 'یکی‌گرفتن نسبت ژنوتیپی و فنوتیپی' },
    ratio_overgeneralize:        { concept: 'نسبت فنوتیپی', fa: 'به‌کار بردن ۳ به ۱ برای هر آمیزشی' },
    x_from_father:               { concept: 'وراثت وابسته به X', fa: 'تصور انتقال کروموزوم X از پدر به پسر' }
  };

  /* annotations for the original 14 items: form + per-distractor evidence.
     dx[letter] = { kind, mis? }  kind ∈ misconception | confusion | procedural | reading | gap */
  var ANNOT = {
    'q-mem-1':   { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'active_vs_passive' }, 'ج': { kind: 'confusion' }, 'د': { kind: 'confusion' } } },
    'q-resp-1':  { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'substrate_level_main' }, 'ب': { kind: 'confusion' }, 'ج': { kind: 'misconception', mis: 'substrate_level_main' } } },
    'q-photo-1': { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'nadph_is_input' }, 'ج': { kind: 'misconception', mis: 'o2_from_co2' }, 'د': { kind: 'confusion' } } },
    'q-dna-1':   { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'template_vs_new_direction' }, 'ج': { kind: 'gap' }, 'د': { kind: 'gap' } } },
    'q-div-1':   { form: 'apply',  dx: { 'ب': { kind: 'gap' }, 'ج': { kind: 'gap' }, 'د': { kind: 'confusion' } } },
    'q-gen-1':   { form: 'apply',  dx: { 'الف': { kind: 'procedural' }, 'ج': { kind: 'procedural' }, 'د': { kind: 'misconception', mis: 'genotype_phenotype' } } },
    'q-expr-1':  { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'transcription_vs_replication' }, 'ج': { kind: 'confusion' }, 'د': { kind: 'confusion' } } },
    'q-org-1':   { form: 'recall', dx: { 'ب': { kind: 'misconception', mis: 'rough_vs_smooth_er' }, 'ج': { kind: 'confusion' }, 'د': { kind: 'confusion' } } },
    'q-mem-2':   { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'pump_stoichiometry' }, 'ج': { kind: 'gap' }, 'د': { kind: 'reading' } } },
    'q-photo-2': { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'light_vs_calvin' }, 'ج': { kind: 'misconception', mis: 'light_vs_calvin' }, 'د': { kind: 'misconception', mis: 'light_vs_calvin' } } },
    'q-resp-2':  { form: 'apply',  dx: { 'الف': { kind: 'misconception', mis: 'fermentation_types' }, 'ج': { kind: 'confusion' }, 'د': { kind: 'gap' } } },
    'q-gen-2':   { form: 'apply',  dx: { 'ب': { kind: 'gap' }, 'ج': { kind: 'gap' }, 'د': { kind: 'misconception', mis: 'x_from_father' } } },
    'q-expr-2':  { form: 'recall', dx: { 'الف': { kind: 'misconception', mis: 'rna_roles' }, 'ب': { kind: 'misconception', mis: 'rna_roles' }, 'د': { kind: 'confusion' } } },
    'q-org-2':   { form: 'recall', dx: { 'ب': { kind: 'gap' }, 'ج': { kind: 'gap' }, 'د': { kind: 'misconception', mis: 'all_respiration_in_mito' } } }
  };

  function O(l, t) { return { letter: l, text: t }; }
  var L = ['الف', 'ب', 'ج', 'د'];
  function opts(a) { return a.map(function (t, i) { return O(L[i], t); }); }

  /* new items: prerequisites the bank lacked, and transfer / multi-step
     variants so a mistake can become a pathway instead of a repeat. */
  var EXTRA = [
    { id: 'q-diff-1', topic: 'انتقال غشایی', conceptTag: 'انتشار و شیب غلظت', difficulty: 'easy', form: 'recall',
      questionText: 'در انتشار ساده، جهت حرکت خالص مولکول‌ها چگونه است؟',
      options: opts(['از غلظت کم به زیاد، با مصرف ATP', 'از غلظت زیاد به کم، بدون مصرف انرژی', 'فقط از راه پروتئین ناقل', 'همیشه از بیرون به درون سلول']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'انتشار ساده غیرفعال است: مولکول‌ها در جهت شیب غلظت خودشان (زیاد به کم) حرکت می‌کنند و انرژی مستقیم مصرف نمی‌شود. حرکت برخلاف شیب، ویژگی انتقال فعال است.',
      whyTempting: 'گزینه‌ی «الف» تعریف انتقال فعال است؛ اگر جهت شیب را با نیاز به انرژی قاطی کنی، موجه به‌نظر می‌رسد.',
      dx: { 'الف': { kind: 'misconception', mis: 'active_vs_passive' }, 'ج': { kind: 'misconception', mis: 'carrier_means_active' }, 'د': { kind: 'reading' } } },
    { id: 'q-diff-2', topic: 'انتقال غشایی', conceptTag: 'انتشار و شیب غلظت', difficulty: 'medium', form: 'transfer',
      questionText: 'گلوکز با انتشار تسهیل‌شده از راه ناقل GLUT جابه‌جا می‌شود. اگر غلظت گلوکز درون سلول از بیرون بیشتر شود، چه می‌شود؟',
      options: opts(['ناقل همچنان گلوکز را به درون می‌آورد', 'جهت حرکت خالص گلوکز به بیرون سلول برمی‌گردد', 'جابه‌جایی متوقف می‌شود چون ATP مصرف نمی‌شود', 'ورود گلوکز سریع‌تر می‌شود']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'انتشار تسهیل‌شده هم غیرفعال است؛ ناقل فقط راه را باز می‌کند و جهت را شیب تعیین می‌کند. اگر شیب برعکس شود، حرکت خالص هم برعکس می‌شود.',
      whyTempting: 'وجود «ناقل» حس انتقال فعال و یک‌طرفه می‌دهد؛ اما ناقل GLUT انرژی مصرف نمی‌کند و جهت ثابتی ندارد.',
      dx: { 'الف': { kind: 'misconception', mis: 'carrier_means_active' }, 'ج': { kind: 'misconception', mis: 'active_vs_passive' }, 'د': { kind: 'gap' } } },
    { id: 'q-mem-4', topic: 'انتقال غشایی', conceptTag: 'پمپ سدیم-پتاسیم', difficulty: 'medium', form: 'apply',
      questionText: 'پمپ سدیم-پتاسیم انرژی‌اش را مستقیماً از کجا می‌گیرد و چه شیبی می‌سازد؟',
      options: opts(['از شیب سدیم؛ و شیب ATP می‌سازد', 'از ATP؛ و سدیم را بیرون سلول متراکم‌تر می‌کند', 'بدون انرژی؛ چون یون‌ها در جهت شیب می‌روند', 'از نور؛ و پتاسیم را بیرون متراکم می‌کند']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'پمپ سدیم-پتاسیم انتقال فعال اولیه است: با هیدرولیز ATP سدیم را بیرون و پتاسیم را درون می‌برد. شیب سدیمی که می‌سازد، بعداً سوخت انتقال فعال ثانویه است.',
      whyTempting: 'گزینه‌ی «الف» نقش پمپ اولیه و ثانویه را جابه‌جا می‌کند؛ اگر رابطه‌ی این دو روشن نباشد، معقول به‌نظر می‌رسد.',
      dx: { 'الف': { kind: 'misconception', mis: 'secondary_independent' }, 'ج': { kind: 'misconception', mis: 'active_vs_passive' }, 'د': { kind: 'gap' } } },
    { id: 'q-mem-3', topic: 'انتقال غشایی', conceptTag: 'انتقال فعال ثانویه', difficulty: 'medium', form: 'transfer',
      questionText: 'در روده، هم‌انتقال‌دهنده‌ی سدیم-گلوکز (SGLT) گلوکز را برخلاف شیبش وارد سلول می‌کند. اگر پمپ سدیم-پتاسیم مهار شود، جذب گلوکز چه می‌شود؟',
      options: opts(['تغییری نمی‌کند، چون SGLT خودش ATP مصرف نمی‌کند', 'کم می‌شود، چون شیب سدیم که سوخت SGLT است از بین می‌رود', 'زیاد می‌شود، چون سدیم بیشتری درون سلول می‌ماند', 'SGLT شروع می‌کند به مصرف مستقیم ATP']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'SGLT انرژی را از ورود سدیم در جهت شیبش می‌گیرد. آن شیب را پمپ سدیم-پتاسیم نگه می‌دارد؛ با مهار پمپ، سدیم درون سلول بالا می‌رود، شیب از بین می‌رود و جذب گلوکز افت می‌کند.',
      whyTempting: '«الف» درست می‌گوید SGLT مستقیماً ATP مصرف نمی‌کند، اما نتیجه‌ی غلطی می‌گیرد: وابستگی غیرمستقیم به پمپ را نمی‌بیند.',
      dx: { 'الف': { kind: 'misconception', mis: 'secondary_independent' }, 'ج': { kind: 'procedural' }, 'د': { kind: 'misconception', mis: 'active_means_direct_atp' } } },
    { id: 'q-mem-5', topic: 'انتقال غشایی', conceptTag: 'انتقال فعال ثانویه', difficulty: 'hard', form: 'multistep',
      questionText: 'پادانتقال‌دهنده‌ی Na⁺/Ca²⁺ با ورود سدیم، کلسیم را از سلول بیرون می‌برد. اگر سدیم درون سلول زیاد شود، خروج کلسیم چه می‌شود؟',
      options: opts(['بیشتر می‌شود، چون سدیم بیشتری در دسترس است', 'تغییری نمی‌کند، چون خروج کلسیم مستقیماً ATP مصرف می‌کند', 'کم می‌شود، چون شیب ورود سدیم ضعیف شده', 'کلسیم با انتشار ساده بیرون می‌رود']),
      correctLetter: 'ج', mistakeKind: 'conceptual',
      reasoning: 'سوخت این پادانتقال، ورود سدیم در جهت شیبش است. با بالا رفتن سدیم درون سلول، اختلاف غلظت کم می‌شود، انرژی کمتری آزاد می‌شود و خروج کلسیم کند می‌شود. دو گام است: اول شیب، بعد انرژیِ جابه‌جایی.',
      whyTempting: '«سدیم بیشتر = انتقال بیشتر» شهودی است، اما مهم مقدار سدیم نیست؛ اختلافِ دو طرف غشاست.',
      dx: { 'الف': { kind: 'procedural' }, 'ب': { kind: 'misconception', mis: 'active_means_direct_atp' }, 'د': { kind: 'misconception', mis: 'active_vs_passive' } } },
    { id: 'q-gly-1', topic: 'تنفس سلولی', conceptTag: 'گلیکولیز', difficulty: 'easy', form: 'recall',
      questionText: 'گلیکولیز کجای سلول انجام می‌شود و آیا به اکسیژن نیاز دارد؟',
      options: opts(['در میتوکندری؛ به اکسیژن نیاز دارد', 'در سیتوپلاسم؛ به اکسیژن نیاز ندارد', 'در سیتوپلاسم؛ به اکسیژن نیاز دارد', 'در هسته؛ به اکسیژن نیاز ندارد']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'گلیکولیز در سیتوپلاسم رخ می‌دهد و گلوکز را بدون نیاز به اکسیژن به دو پیروات می‌شکند؛ برای همین در تخمیر هم ادامه پیدا می‌کند.',
      whyTempting: 'چون گلیکولیز بخشی از «تنفس» است، به‌راحتی آن را به میتوکندری و اکسیژن نسبت می‌دهیم.',
      dx: { 'الف': { kind: 'misconception', mis: 'all_respiration_in_mito' }, 'ج': { kind: 'misconception', mis: 'glycolysis_needs_o2' }, 'د': { kind: 'gap' } } },
    { id: 'q-resp-3', topic: 'تنفس سلولی', conceptTag: 'زنجیره‌ی انتقال الکترون', difficulty: 'medium', form: 'transfer',
      questionText: 'ماده‌ای غشای داخلی میتوکندری را به پروتون نشت‌پذیر می‌کند. چه اتفاقی می‌افتد؟',
      options: opts(['انتقال الکترون و مصرف اکسیژن متوقف می‌شود', 'ATP بیشتری ساخته می‌شود چون پروتون‌ها سریع‌تر جابه‌جا می‌شوند', 'مصرف اکسیژن ادامه دارد اما ساخت ATP شدیداً کم می‌شود', 'گلیکولیز متوقف می‌شود']),
      correctLetter: 'ج', mistakeKind: 'conceptual',
      reasoning: 'زنجیره همچنان الکترون را به اکسیژن می‌رساند، اما پروتون‌ها بدون عبور از ATP سینتاز برمی‌گردند؛ شیب از دست می‌رود و انرژی به گرما تبدیل می‌شود. جریان الکترون و ساخت ATP دو چیز جفت‌شده‌اند، نه یکی.',
      whyTempting: 'اگر زنجیره و ATP سینتاز را یک دستگاه بدانی، فکر می‌کنی با آسیب یکی هر دو می‌ایستند.',
      dx: { 'الف': { kind: 'misconception', mis: 'uncoupling_stops_etc' }, 'ب': { kind: 'procedural' }, 'د': { kind: 'misconception', mis: 'glycolysis_needs_o2' } } },
    { id: 'q-resp-4', topic: 'تنفس سلولی', conceptTag: 'زنجیره‌ی انتقال الکترون', difficulty: 'hard', form: 'multistep',
      questionText: 'در نبود اکسیژن، چرا چرخه‌ی کربس هم متوقف می‌شود؟',
      options: opts(['چون کربس مستقیماً اکسیژن مصرف می‌کند', 'چون زنجیره NAD⁺ را بازسازی نمی‌کند و کربس بدون NAD⁺ نمی‌چرخد', 'چون بدون اکسیژن پیروات ساخته نمی‌شود', 'چون ATP سینتاز برعکس کار می‌کند']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'اکسیژن پذیرنده‌ی نهایی زنجیره است. بدون آن زنجیره می‌ایستد، NADH به NAD⁺ برنمی‌گردد و کربس که NAD⁺ لازم دارد متوقف می‌شود. پیوند از راه حامل‌هاست، نه مصرف مستقیم اکسیژن.',
      whyTempting: 'کربس «هوازی» نامیده می‌شود، پس طبیعی است فکر کنی خودش اکسیژن مصرف می‌کند.',
      dx: { 'الف': { kind: 'misconception', mis: 'krebs_uses_o2' }, 'ج': { kind: 'misconception', mis: 'glycolysis_needs_o2' }, 'د': { kind: 'gap' } } },
    { id: 'q-photo-3', topic: 'فتوسنتز', conceptTag: 'واکنش‌های نوری', difficulty: 'medium', form: 'transfer',
      questionText: 'به گیاهی آبی می‌دهیم که اکسیژنش نشان‌دار (¹⁸O) است. اکسیژن نشان‌دار بیشتر کجا دیده می‌شود؟',
      options: opts(['در گلوکز ساخته‌شده', 'در O₂ آزادشده', 'در CO₂ جذب‌شده', 'در ATP']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'O₂ فتوسنتز از تجزیه‌ی آب در فتوسیستم II می‌آید؛ پس اکسیژن نشان‌دارِ آب در O₂ آزادشده ظاهر می‌شود. اکسیژنِ CO₂ به قند و آب ساخته‌شده می‌رود.',
      whyTempting: 'اگر منبع O₂ را CO₂ بدانی، فکر می‌کنی اکسیژن آب باید جای دیگری مثل گلوکز برود.',
      dx: { 'الف': { kind: 'misconception', mis: 'o2_from_co2' }, 'ج': { kind: 'reading' }, 'د': { kind: 'gap' } } },
    { id: 'q-photo-4', topic: 'فتوسنتز', conceptTag: 'چرخه‌ی کالوین', difficulty: 'medium', form: 'apply',
      questionText: 'چرخه‌ی کالوین مستقیماً به نور نیاز ندارد؛ پس چرا در تاریکیِ طولانی متوقف می‌شود؟',
      options: opts(['چون CO₂ فقط در نور جذب می‌شود', 'چون ATP و NADPH واکنش‌های نوری تمام می‌شود', 'چون کالوین درون تیلاکوئید انجام می‌شود', 'چون تاریکی آب را تجزیه می‌کند']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'کالوین در استروما با ATP و NADPH کار می‌کند و این دو را فقط واکنش‌های نوری می‌سازند. در تاریکی ذخیره‌شان تمام می‌شود و چرخه می‌ایستد.',
      whyTempting: 'مرز بین دو مرحله اگر روشن نباشد، ویژگی‌های واکنش نوری (تیلاکوئید، تجزیه‌ی آب) به کالوین نسبت داده می‌شود.',
      dx: { 'الف': { kind: 'gap' }, 'ج': { kind: 'misconception', mis: 'light_vs_calvin' }, 'د': { kind: 'misconception', mis: 'light_vs_calvin' } } },
    { id: 'q-dnas-1', topic: 'DNA و همانندسازی', conceptTag: 'ساختار DNA', difficulty: 'easy', form: 'recall',
      questionText: 'دو رشته‌ی مولکول DNA نسبت به هم چگونه‌اند؟',
      options: opts(['هم‌جهت‌اند و A با T جفت می‌شود', 'ناهمسو (موازی معکوس) هستند و A با T، G با C جفت می‌شود', 'ناهمسو هستند و A با G جفت می‌شود', 'دو رشته کاملاً یکسان‌اند']),
      correctLetter: 'ب', mistakeKind: 'careless',
      reasoning: 'یک رشته ۵ به ۳ و رشته‌ی مقابل ۳ به ۵ است (موازی معکوس) و بازها مکمل‌اند: A با T و G با C.',
      whyTempting: '«الف» جفت‌شدن را درست می‌گوید ولی جهت را نه؛ ناهمسویی همان جزئیاتی است که بعدها جهت سنتز DNA را توضیح می‌دهد.',
      dx: { 'الف': { kind: 'misconception', mis: 'antiparallel' }, 'ج': { kind: 'misconception', mis: 'base_pairing' }, 'د': { kind: 'gap' } } },
    { id: 'q-dna-2', topic: 'DNA و همانندسازی', conceptTag: 'جهت سنتز DNA', difficulty: 'medium', form: 'transfer',
      questionText: 'چرا رشته‌ی پیرو به‌صورت قطعه‌قطعه (قطعات اوکازاکی) ساخته می‌شود؟',
      options: opts(['چون DNA پلیمراز روی این رشته ۳ به ۵ می‌سازد', 'چون پلیمراز فقط ۵ به ۳ می‌سازد و این رشته خلاف جهت باز شدن چنگال ساخته می‌شود', 'چون هلیکاز این رشته را تکه‌تکه می‌کند', 'چون رشته‌ی پیرو از RNA است']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'پلیمراز فقط به انتهای ۳ اضافه می‌کند. چون رشته‌ها ناهمسو هستند، روی یکی از الگوها ساخت ۵ به ۳ خلاف جهت باز شدن چنگال است و باید با تکه‌های کوتاه پشت‌سرهم انجام شود.',
      whyTempting: '«الف» همان جابه‌جایی همیشگی است: جهت خواندن الگو (۳ به ۵) با جهت ساخت رشته‌ی جدید یکی گرفته می‌شود.',
      dx: { 'الف': { kind: 'misconception', mis: 'template_vs_new_direction' }, 'ج': { kind: 'gap' }, 'د': { kind: 'confusion' } } },
    { id: 'q-expr-3', topic: 'بیان ژن', conceptTag: 'رونویسی', difficulty: 'medium', form: 'transfer',
      questionText: 'توالی RNA ساخته‌شده در رونویسی (با U به‌جای T) با توالی کدام رشته‌ی DNA یکی است؟',
      options: opts(['رشته‌ی الگو', 'رشته‌ی رمزگذار (غیرالگو)', 'هر دو رشته', 'هیچ‌کدام']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'RNA پلیمراز از روی رشته‌ی الگو، RNA مکمل آن را می‌سازد؛ پس RNA همان توالی رشته‌ی مقابل یعنی رمزگذار را دارد، فقط U به‌جای T.',
      whyTempting: 'کلمه‌ی «الگو» حس «کپی» می‌دهد؛ اما الگو مکمل RNA است، نه هم‌توالی آن.',
      dx: { 'الف': { kind: 'misconception', mis: 'template_vs_coding' }, 'ج': { kind: 'gap' }, 'د': { kind: 'gap' } } },
    { id: 'q-expr-4', topic: 'بیان ژن', conceptTag: 'رونویسی', difficulty: 'easy', form: 'recall',
      questionText: 'RNA پلیمراز برای شروع رونویسی به کجا متصل می‌شود؟',
      options: opts(['کدون آغاز AUG', 'راه‌انداز (پروموتر)', 'مبدأ همانندسازی', 'زیرواحد کوچک ریبوزوم']),
      correctLetter: 'ب', mistakeKind: 'careless',
      reasoning: 'شروع رونویسی با اتصال RNA پلیمراز به راه‌انداز است. AUG نقطه‌ی شروع ترجمه روی mRNA است و مبدأ همانندسازی مال DNA پلیمراز.',
      whyTempting: 'AUG «شروع» را تداعی می‌کند، اما شروعِ ترجمه است نه رونویسی.',
      dx: { 'الف': { kind: 'misconception', mis: 'transcription_vs_translation' }, 'ج': { kind: 'misconception', mis: 'transcription_vs_replication' }, 'د': { kind: 'misconception', mis: 'transcription_vs_translation' } } },
    { id: 'q-hom-1', topic: 'تقسیم سلولی', conceptTag: 'کروموزوم همتا', difficulty: 'easy', form: 'recall',
      questionText: 'کروموزوم‌های همتا چه هستند؟',
      options: opts(['دو کروماتید خواهری یک کروموزوم مضاعف', 'دو کروموزوم، یکی از پدر و یکی از مادر، با ژن‌های یکسان و الل‌های احتمالاً متفاوت', 'دو کروموزوم با الل‌های کاملاً یکسان', 'کروموزوم‌هایی که فقط در گامت‌ها هستند']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'همتاها دو کروموزوم جداگانه با منشأ پدری و مادری‌اند که جایگاه ژن‌هایشان یکی است اما الل‌ها می‌توانند فرق کنند. کروماتیدهای خواهری کپی‌های یکسانِ یک کروموزوم‌اند.',
      whyTempting: 'هر دو «جفت» هستند و در تصویرها کنار هم دیده می‌شوند؛ ولی منشأ و محتوای ژنتیکی‌شان فرق دارد.',
      dx: { 'الف': { kind: 'misconception', mis: 'homolog_vs_sister' }, 'ج': { kind: 'gap' }, 'د': { kind: 'gap' } } },
    { id: 'q-div-2', topic: 'تقسیم سلولی', conceptTag: 'میوز در برابر میتوز', difficulty: 'medium', form: 'multistep',
      questionText: 'سلولی با ۲n = ۸ میوز I را تمام می‌کند. هر سلول حاصل چند کروموزوم دارد؟',
      options: opts(['۸ کروموزوم', '۴ کروموزوم دوکروماتیدی', '۲ کروموزوم', '۱۶ کروموزوم']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'در میوز I همتاها از هم جدا می‌شوند، پس عدد کروموزومی نصف می‌شود (۴)، اما هر کروموزوم هنوز دو کروماتید دارد؛ کروماتیدها در میوز II جدا می‌شوند.',
      whyTempting: 'اگر فکر کنی در میوز I کروماتیدهای خواهری جدا می‌شوند (مثل میتوز)، عدد ۸ می‌ماند.',
      dx: { 'الف': { kind: 'misconception', mis: 'homolog_vs_sister' }, 'ج': { kind: 'procedural' }, 'د': { kind: 'procedural' } } },
    { id: 'q-gp-1', topic: 'وراثت', conceptTag: 'ژنوتیپ و فنوتیپ', difficulty: 'easy', form: 'recall',
      questionText: 'کدام مورد «فنوتیپ» است؟',
      options: opts(['Aa', 'رنگ بنفش گل', 'الل غالب A', 'جفت AA و aa']),
      correctLetter: 'ب', mistakeKind: 'careless',
      reasoning: 'فنوتیپ ویژگی قابل مشاهده است (رنگ گل). Aa و AA ژنوتیپ‌اند، یعنی ترکیب الل‌ها.',
      whyTempting: 'نمادهای ژنی آشناتر از خود صفت به‌نظر می‌رسند، و همین ژنوتیپ را جای فنوتیپ می‌نشاند.',
      dx: { 'الف': { kind: 'misconception', mis: 'genotype_phenotype' }, 'ج': { kind: 'gap' }, 'د': { kind: 'misconception', mis: 'genotype_phenotype' } } },
    { id: 'q-gen-3', topic: 'وراثت', conceptTag: 'نسبت فنوتیپی', difficulty: 'medium', form: 'transfer',
      questionText: 'در آمیزش آزمون Aa × aa، نسبت فنوتیپی فرزندان چیست؟',
      options: opts(['۳ به ۱', '۱ به ۱', '۱ به ۲ به ۱', 'همه فنوتیپ غالب']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'Aa دو نوع گامت (A و a) و aa فقط a می‌دهد؛ فرزندان نیمی Aa (غالب) و نیمی aa (مغلوب) هستند: ۱ به ۱.',
      whyTempting: '۳ به ۱ آن‌قدر آشناست که برای هر آمیزش تک‌صفتی به‌کار می‌رود؛ اما فقط مال Aa × Aa است.',
      dx: { 'الف': { kind: 'misconception', mis: 'ratio_overgeneralize' }, 'ج': { kind: 'misconception', mis: 'genotype_phenotype' }, 'د': { kind: 'gap' } } },
    { id: 'q-gen-4', topic: 'وراثت', conceptTag: 'نسبت فنوتیپی', difficulty: 'hard', form: 'multistep',
      questionText: 'در آمیزش AaBb × AaBb (ژن‌های مستقل)، چه کسری از فرزندان در هر دو صفت فنوتیپ مغلوب دارند؟',
      options: opts(['۱/۴', '۱/۱۶', '۳/۱۶', '۹/۱۶']),
      correctLetter: 'ب', mistakeKind: 'conceptual',
      reasoning: 'برای هر صفت احتمال مغلوب بودن ۱/۴ است و چون ژن‌ها مستقل‌اند احتمال‌ها ضرب می‌شوند: ۱/۴ × ۱/۴ = ۱/۱۶.',
      whyTempting: '«۱/۴» جواب یک صفت است؛ اگر گام دوم (ضرب احتمال دو صفت) جا بیفتد، همین انتخاب می‌شود.',
      dx: { 'الف': { kind: 'procedural' }, 'ج': { kind: 'reading' }, 'د': { kind: 'reading' } } }
  ];

  var FORM_FA = { recall: 'یادآوری', apply: 'کاربرد', transfer: 'موقعیت تازه', multistep: 'استدلال چندمرحله‌ای' };

  /* attach form/dx to existing items in place; append EXTRA; never rewrite
     authored content. Returns the same array for chaining. */
  function enrich(bank) {
    bank.forEach(function (q) {
      var a = ANNOT[q.id];
      if (a) { if (!q.form) q.form = a.form; if (!q.dx) q.dx = a.dx; }
      if (!q.form) q.form = 'recall';
      if (!q.dx) q.dx = {};
    });
    var have = {}; bank.forEach(function (q) { have[q.id] = 1; });
    EXTRA.forEach(function (q) { if (!have[q.id]) bank.push(q); });
    return bank;
  }

  /* reverse index: concept -> dependents (concepts that list it as prerequisite) */
  function dependents(id) {
    var out = [];
    for (var c in CONCEPTS) if (CONCEPTS[c].prerequisites.indexOf(id) >= 0) out.push(c);
    return out;
  }

  /* structural check, used by tests: every edge points at a known concept, no cycles */
  function validateGraph(bank) {
    var errs = [];
    for (var c in CONCEPTS) {
      CONCEPTS[c].prerequisites.concat(CONCEPTS[c].related).forEach(function (p) { if (!CONCEPTS[p]) errs.push(c + ' -> unknown ' + p); });
    }
    for (var m in MISCONCEPTIONS) if (!CONCEPTS[MISCONCEPTIONS[m].concept]) errs.push('mis ' + m + ' -> unknown concept');
    var state = {};
    function visit(n, path) {
      if (state[n] === 1) { errs.push('cycle ' + path.concat(n).join(' > ')); return; }
      if (state[n] === 2) return; state[n] = 1;
      (CONCEPTS[n] ? CONCEPTS[n].prerequisites : []).forEach(function (p) { visit(p, path.concat(n)); });
      state[n] = 2;
    }
    for (var k in CONCEPTS) visit(k, []);
    (bank || []).forEach(function (q) {
      if (!CONCEPTS[q.conceptTag]) errs.push(q.id + ' concept not in graph: ' + q.conceptTag);
      for (var l in (q.dx || {})) {
        if (l === q.correctLetter) errs.push(q.id + ' dx on correct letter');
        if (q.dx[l].mis && !MISCONCEPTIONS[q.dx[l].mis]) errs.push(q.id + ' unknown mis ' + q.dx[l].mis);
      }
      if (!q.options.some(function (o) { return o.letter === q.correctLetter; })) errs.push(q.id + ' correctLetter missing');
    });
    return errs;
  }

  /* v12.6: exported lookup maps have NO prototype, so a key like 'constructor' / 'toString' / '__proto__' can never resolve to inherited members */
  function nullMap(o) { var m = Object.create(null); Object.keys(o).forEach(function (k) { m[k] = o[k]; }); return m; }
  root.ConceptGraph = {
    concepts: nullMap(CONCEPTS), misconceptions: nullMap(MISCONCEPTIONS), extraQuestions: EXTRA,
    enrich: enrich, dependents: dependents, validate: validateGraph, FORM_FA: FORM_FA
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ConceptGraph;
})(typeof window !== 'undefined' ? window : globalThis);
