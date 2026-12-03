
/* ============================================================================
   کاسپیر — DEMO BACKEND  (OFFLINE PREVIEW ONLY — the online build replaces this file with learn-backend.js)
   A self-contained stand-in for the real API so every screen in this build is
   fully playable with no server. It keeps state for the session, evolves it as
   you practise, and answers with a deliberate delay so each wait state shows
   the real Mark animation the way it would in production.
   Question content is standard secondary-school biology.
   ========================================================================== */
(function () {
  'use strict';

  /* ---------------------------------------------------------------- latency */
  /* long enough that the loader is a real beat, short enough to stay pleasant */
  const LAT = {
    home: [520, 780],
    progress: [640, 950],
    question: [900, 1350],
    answer: [1000, 1500],
    coach: [1400, 2100],
    mistakes: [850, 1250],
    quick: [260, 420]
  };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  /* Phase 1: simulated latency is OFF by default. A wait with nothing behind it
     is fake loading. Turn it on (DEMO.setLatency(true) or ?demoLatency=1) only
     to review how the loaders look under a slow network. */
  let LATENCY_ON = false;
  try { LATENCY_ON = /[?&]demoLatency=1\b/.test(location.search); } catch (e) {}
  const beat = k => LATENCY_ON ? sleep(rnd.apply(null, LAT[k])) : Promise.resolve();

  /* ------------------------------------------------------------ question bank */
  const BANK = [
    {
      id: 'q-mem-1', topic: 'انتقال غشایی', conceptTag: 'انتقال فعال ثانویه', difficulty: 'medium',
      questionText: 'کدام گزینه مکانیسم «انتقال فعال ثانویه» را به‌درستی توصیف می‌کند؟',
      options: [
        { letter: 'الف', text: 'حرکت مولکول در جهت شیب غلظت خودش، بدون مصرف انرژی' },
        { letter: 'ب', text: 'استفاده از شیب الکتروشیمیایی یک یون برای انتقال ماده‌ی دوم برخلاف شیب آن' },
        { letter: 'ج', text: 'عبور مستقیم مولکول‌های آب‌گریز از دولایه‌ی فسفولیپیدی' },
        { letter: 'د', text: 'بلعیده‌شدن ماده همراه با بخشی از غشا و ساخت وزیکول' }
      ],
      correctLetter: 'ب',
      reasoning: 'در انتقال فعال ثانویه ATP مستقیماً مصرف نمی‌شود. انرژی از شیب الکتروشیمیایی یونی می‌آید که پیش‌تر با انتقال فعال اولیه (مثل پمپ سدیم-پتاسیم) ساخته شده؛ همین شیب، جابه‌جایی ماده‌ی دوم برخلاف شیب خودش را ممکن می‌کند.',
      whyTempting: 'گزینه‌ی «الف» انتشار ساده است و «د» اندوسیتوز — هیچ‌کدام انتقال فعال نیستند. تله‌ی اصلی این است که «فعال» را با «مصرف مستقیم ATP» یکی بگیریم.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-resp-1', topic: 'تنفس سلولی', conceptTag: 'زنجیره‌ی انتقال الکترون', difficulty: 'medium',
      questionText: 'در تنفس سلولی هوازی، بیشترین مقدار ATP در کدام مرحله ساخته می‌شود؟',
      options: [
        { letter: 'الف', text: 'گلیکولیز' },
        { letter: 'ب', text: 'تبدیل پیروات به استیل‌کوآ' },
        { letter: 'ج', text: 'چرخه‌ی کربس' },
        { letter: 'د', text: 'فسفوریلاسیون اکسیداتیو در زنجیره‌ی انتقال الکترون' }
      ],
      correctLetter: 'د',
      reasoning: 'گلیکولیز و چرخه‌ی کربس در مجموع تنها چند ATP مستقیم می‌سازند. سهم عمده‌ی ATP از فسفوریلاسیون اکسیداتیو می‌آید: NADH و FADH₂ الکترون‌هایشان را به زنجیره می‌دهند، شیب پروتونی ساخته می‌شود و ATP سینتاز را می‌گرداند.',
      whyTempting: 'چرخه‌ی کربس چون NADH زیادی تولید می‌کند جذاب به‌نظر می‌رسد، اما خودِ کربس ATP بسیار کمی می‌سازد؛ تولید انبوه یک مرحله بعد رخ می‌دهد.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-photo-1', topic: 'فتوسنتز', conceptTag: 'واکنش‌های نوری', difficulty: 'medium',
      questionText: 'در واکنش‌های وابسته به نور، منبع الکترون‌هایی که کمبود فتوسیستم II را جبران می‌کنند چیست؟',
      options: [
        { letter: 'الف', text: 'NADPH' },
        { letter: 'ب', text: 'تجزیه‌ی آب' },
        { letter: 'ج', text: 'کربن‌دی‌اکسید' },
        { letter: 'د', text: 'ATP' }
      ],
      correctLetter: 'ب',
      reasoning: 'فتولیز آب در فتوسیستم II، آب را به الکترون، پروتون و اکسیژن مولکولی تجزیه می‌کند. همان الکترون‌ها جای الکترون‌های ازدست‌رفته‌ی فتوسیستم II را می‌گیرند و اکسیژن آزاد، محصول جانبی این واکنش است.',
      whyTempting: 'NADPH محصول انتهای زنجیره است، نه منبع ورودی آن؛ و CO₂ در چرخه‌ی کالوین مصرف می‌شود و در واکنش‌های نوری نقشی ندارد.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-dna-1', topic: 'DNA و همانندسازی', conceptTag: 'جهت سنتز DNA', difficulty: 'easy',
      questionText: 'آنزیم DNA پلیمراز رشته‌ی جدید را در چه جهتی می‌سازد؟',
      options: [
        { letter: 'الف', text: '۳ به ۵' },
        { letter: 'ب', text: '۵ به ۳' },
        { letter: 'ج', text: 'هم‌زمان در هر دو جهت' },
        { letter: 'د', text: 'بسته به نوع سلول متفاوت است' }
      ],
      correctLetter: 'ب',
      reasoning: 'DNA پلیمراز نوکلئوتید تازه را فقط به انتهای ۳ آزاد اضافه می‌کند، پس رشته‌ی جدید همیشه ۵ به ۳ رشد می‌کند. همین محدودیت است که ساخت رشته‌ی پیرو را قطعه‌قطعه (قطعات اوکازاکی) می‌کند.',
      whyTempting: 'رشته‌ی الگو در جهت ۳ به ۵ خوانده می‌شود؛ به‌راحتی جهت خواندن الگو با جهت ساخت رشته‌ی جدید جابه‌جا می‌شود.',
      mistakeKind: 'careless'
    },
    {
      id: 'q-div-1', topic: 'تقسیم سلولی', conceptTag: 'میوز در برابر میتوز', difficulty: 'hard',
      questionText: 'تفاوت کلیدی متافاز I میوز با متافاز میتوز چیست؟',
      options: [
        { letter: 'الف', text: 'در متافاز I، کروموزوم‌های همتا به‌صورت جفت در صفحه‌ی استوایی ردیف می‌شوند' },
        { letter: 'ب', text: 'در متافاز I، کروموزوم‌ها سنترومر ندارند' },
        { letter: 'ج', text: 'در متافاز میتوز، دوک تقسیم ساخته نمی‌شود' },
        { letter: 'د', text: 'در متافاز I، پوشش هسته دوباره تشکیل می‌شود' }
      ],
      correctLetter: 'الف',
      reasoning: 'در متافاز I جفت‌های همتا (تتراد) در صفحه‌ی استوایی ردیف می‌شوند و در آنافاز I همتاها از هم جدا می‌شوند. در متافاز میتوز، کروموزوم‌های مضاعف تک‌تک ردیف می‌شوند و کروماتیدهای خواهری از هم جدا می‌شوند.',
      whyTempting: 'گزینه‌های «ب» و «ج» ویژگی‌های پایه‌ی هر تقسیمی را نفی می‌کنند؛ اگر تصویر ذهنیِ ردیف‌شدنِ همتاها را نداشته باشی، این نفی‌ها موجه به‌نظر می‌رسند.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-gen-1', topic: 'وراثت', conceptTag: 'نسبت فنوتیپی', difficulty: 'easy',
      questionText: 'در آمیزش Aa × Aa، نسبت فنوتیپی مورد انتظار در نسل بعد کدام است؟',
      options: [
        { letter: 'الف', text: '۱ به ۱' },
        { letter: 'ب', text: '۳ به ۱' },
        { letter: 'ج', text: '۹ به ۳ به ۳ به ۱' },
        { letter: 'د', text: '۱ به ۲ به ۱' }
      ],
      correctLetter: 'ب',
      reasoning: 'مربع پانِت برای Aa × Aa نسبت ژنوتیپی ۱AA : ۲Aa : ۱aa می‌دهد. چون A بر a غالب است، AA و Aa فنوتیپ یکسانی نشان می‌دهند، پس نسبت فنوتیپی ۳ به ۱ می‌شود.',
      whyTempting: 'گزینه‌ی «۱ به ۲ به ۱» نسبت ژنوتیپی است، نه فنوتیپی — همین یک جابه‌جایی، شایع‌ترین اشتباه این سوال است.',
      mistakeKind: 'careless'
    },
    {
      id: 'q-expr-1', topic: 'بیان ژن', conceptTag: 'رونویسی', difficulty: 'easy',
      questionText: 'در فرایند رونویسی، آنزیم اصلی سازنده‌ی RNA کدام است؟',
      options: [
        { letter: 'الف', text: 'DNA پلیمراز' },
        { letter: 'ب', text: 'RNA پلیمراز' },
        { letter: 'ج', text: 'لیگاز' },
        { letter: 'د', text: 'هلیکاز' }
      ],
      correctLetter: 'ب',
      reasoning: 'رونویسی را RNA پلیمراز انجام می‌دهد: به راه‌انداز متصل می‌شود، دو رشته را از هم باز می‌کند و از روی رشته‌ی الگو RNA می‌سازد. لیگاز و هلیکاز نقش‌هایی در همانندسازی دارند، نه در ساخت RNA.',
      whyTempting: 'شباهت نام «DNA پلیمراز» و «RNA پلیمراز» باعث می‌شود انتخاب اول، سریع و نادرست باشد.',
      mistakeKind: 'careless'
    },
    {
      id: 'q-org-1', topic: 'اندامک‌ها', conceptTag: 'مسیر ترشح پروتئین', difficulty: 'medium',
      questionText: 'محل اصلی ساخت پروتئین‌های ترشحی کدام اندامک است؟',
      options: [
        { letter: 'الف', text: 'شبکه‌ی آندوپلاسمی زبر' },
        { letter: 'ب', text: 'شبکه‌ی آندوپلاسمی صاف' },
        { letter: 'ج', text: 'لیزوزوم' },
        { letter: 'د', text: 'پراکسی‌زوم' }
      ],
      correctLetter: 'الف',
      reasoning: 'ریبوزوم‌های چسبیده به شبکه‌ی آندوپلاسمی زبر پروتئین‌هایی می‌سازند که وارد لومن شبکه می‌شوند و مسیر ترشح را ادامه می‌دهند. شبکه‌ی صاف بیشتر با ساخت لیپید و سم‌زدایی درگیر است.',
      whyTempting: 'لیزوزوم پر از آنزیم پروتئینی است، پس به‌اشتباه «محل ساخت» به‌نظر می‌رسد؛ در واقع محل تجزیه است، نه ساخت.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-mem-2', topic: 'انتقال غشایی', conceptTag: 'پمپ سدیم-پتاسیم', difficulty: 'hard',
      questionText: 'پمپ سدیم-پتاسیم در هر چرخه چند یون و در چه جهتی جابه‌جا می‌کند؟',
      options: [
        { letter: 'الف', text: '۲ سدیم به بیرون، ۳ پتاسیم به درون' },
        { letter: 'ب', text: '۳ سدیم به بیرون، ۲ پتاسیم به درون' },
        { letter: 'ج', text: '۱ سدیم به بیرون، ۱ پتاسیم به درون' },
        { letter: 'د', text: '۳ پتاسیم به بیرون، ۳ سدیم به درون' }
      ],
      correctLetter: 'ب',
      reasoning: 'هر چرخه با مصرف یک ATP، سه یون سدیم را به بیرون و دو یون پتاسیم را به درون می‌برد. همین عدم توازن بار، پمپ را الکتروژنیک می‌کند و به منفی‌تر ماندن پتانسیل غشا کمک می‌کند.',
      whyTempting: 'جابه‌جا کردن عددهای ۳ و ۲ رایج‌ترین خطاست. قاعده‌ی «سدیم بیشتر، و سدیم همیشه به بیرون» این تله را می‌بندد.',
      mistakeKind: 'careless'
    },
    {
      id: 'q-photo-2', topic: 'فتوسنتز', conceptTag: 'چرخه‌ی کالوین', difficulty: 'hard',
      questionText: 'آنزیم روبیسکو در چرخه‌ی کالوین کدام واکنش را کاتالیز می‌کند؟',
      options: [
        { letter: 'الف', text: 'تجزیه‌ی آب' },
        { letter: 'ب', text: 'اتصال CO₂ به ریبولوز-۱٫۵-بیس‌فسفات' },
        { letter: 'ج', text: 'ساخت ATP از ADP' },
        { letter: 'د', text: 'احیای NADP⁺' }
      ],
      correctLetter: 'ب',
      reasoning: 'روبیسکو، CO₂ را به ریبولوز-۱٫۵-بیس‌فسفات (RuBP) متصل می‌کند و ترکیب ناپایدار شش‌کربنی می‌سازد که فوراً به دو مولکول ۳-فسفوگلیسرات می‌شکند. این نخستین گام تثبیت کربن است.',
      whyTempting: 'گزینه‌های «الف»، «ج» و «د» همه به واکنش‌های نوری مربوط‌اند؛ اگر مرز بین دو مرحله‌ی فتوسنتز روشن نباشد، هر سه ممکن به‌نظر می‌رسند.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-resp-2', topic: 'تنفس سلولی', conceptTag: 'تخمیر', difficulty: 'easy',
      questionText: 'در نبود اکسیژن، سلول ماهیچه‌ای انسان پیروات را به چه چیزی تبدیل می‌کند؟',
      options: [
        { letter: 'الف', text: 'اتانول و CO₂' },
        { letter: 'ب', text: 'لاکتات' },
        { letter: 'ج', text: 'استیل‌کوآ' },
        { letter: 'د', text: 'اوره' }
      ],
      correctLetter: 'ب',
      reasoning: 'تخمیر لاکتیکی با استفاده از NADH، پیروات را به لاکتات تبدیل و NAD⁺ را بازیافت می‌کند تا گلیکولیز بتواند ادامه دهد. تخمیر الکلی (اتانول و CO₂) در مخمر و برخی گیاهان رخ می‌دهد، نه در ماهیچه‌ی انسان.',
      whyTempting: 'تخمیر الکلی معروف‌ترین نمونه‌ی تخمیر است، پس ذهن سراغ آن می‌رود؛ اما مسیر بی‌هوازی ماهیچه‌ی انسان لاکتیکی است.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-gen-2', topic: 'وراثت', conceptTag: 'وراثت وابسته به X', difficulty: 'hard',
      questionText: 'چرا بیماری‌های وابسته به X مغلوب در پسران شایع‌تر است؟',
      options: [
        { letter: 'الف', text: 'کروموزوم Y نسخه‌ی همتای آن ژن را ندارد' },
        { letter: 'ب', text: 'پسران جهش بیشتری تجربه می‌کنند' },
        { letter: 'ج', text: 'کروموزوم X در پسران فعال‌تر است' },
        { letter: 'د', text: 'این بیماری‌ها از پدر به پسر منتقل می‌شوند' }
      ],
      correctLetter: 'الف',
      reasoning: 'پسر تنها یک کروموزوم X دارد و Y نسخه‌ی همتای بیشتر ژن‌های X را ندارد، پس یک آلل مغلوب هم بروز می‌کند. دختر برای بروز همان بیماری باید هر دو X را مغلوب داشته باشد.',
      whyTempting: 'گزینه‌ی «د» نادرست است چون پدر X خود را به دختر می‌دهد و به پسر Y می‌دهد؛ انتقال X وابسته از پدر به پسر ممکن نیست.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-expr-2', topic: 'بیان ژن', conceptTag: 'ترجمه', difficulty: 'medium',
      questionText: 'نقش اصلی tRNA در ترجمه چیست؟',
      options: [
        { letter: 'الف', text: 'حمل اطلاعات ژنی از هسته به سیتوپلاسم' },
        { letter: 'ب', text: 'ساختن جایگاه کاتالیزی ریبوزوم' },
        { letter: 'ج', text: 'آوردن آمینواسید متناظر با هر کدون' },
        { letter: 'د', text: 'بریدن اینترون‌ها' }
      ],
      correctLetter: 'ج',
      reasoning: 'هر tRNA آنتی‌کدونی دارد که با کدون mRNA جفت می‌شود و آمینواسید متناظر را به جایگاه A ریبوزوم می‌آورد. حمل اطلاعات کار mRNA است و فعالیت کاتالیزی بر عهده‌ی rRNA.',
      whyTempting: 'هر سه گزینه‌ی دیگر نقش واقعیِ مولکول‌های RNA هستند، فقط نه نقش tRNA — سوال، تفکیک نقش‌ها را می‌سنجد نه شناختن آن‌ها.',
      mistakeKind: 'conceptual'
    },
    {
      id: 'q-org-2', topic: 'اندامک‌ها', conceptTag: 'میتوکندری', difficulty: 'medium',
      questionText: 'کدام گزینه درباره‌ی میتوکندری درست است؟',
      options: [
        { letter: 'الف', text: 'DNA حلقوی مستقل خود را دارد' },
        { letter: 'ب', text: 'فقط در سلول‌های گیاهی دیده می‌شود' },
        { letter: 'ج', text: 'تک‌غشایی است' },
        { letter: 'د', text: 'محل اصلی گلیکولیز است' }
      ],
      correctLetter: 'الف',
      reasoning: 'میتوکندری DNA حلقوی و ریبوزوم‌های خود را دارد و بخشی از پروتئین‌هایش را خودش می‌سازد — شاهدی بر نظریه‌ی درون‌همزیستی. میتوکندری دوغشایی است و گلیکولیز در سیتوپلاسم رخ می‌دهد.',
      whyTempting: 'گزینه‌ی «د» جذاب است چون میتوکندری را «کارخانه‌ی انرژی» می‌دانیم؛ اما نخستین گام تولید انرژی بیرون از آن انجام می‌شود.',
      mistakeKind: 'conceptual'
    }
  ];

  /* adaptive layer: annotate items (form + distractor meaning) and add the
     prerequisite / transfer / multi-step items the concept graph needs */
  if (window.ConceptGraph) window.ConceptGraph.enrich(BANK);
  const AE = window.AdaptiveEngine || null, CG = window.ConceptGraph || null;
  const ADAPTIVE_ON = !!(AE && CG);

  const TOPICS = Array.from(new Set(BANK.map(q => q.topic)));

  /* -------------------------------------------------------------- app state */
  /* Seeded so a first-time viewer lands in a lived-in account, then updated
     by real answers during the session. */
  /* v12.6 TRUST BOUNDARY: this module is a CLIENT-SIDE DEMO. Grading, attempts, progression, rewards and any
     anti-cheat here are presentation/cache only and are trivially tamperable by the person using the device.
     In production every one of those is owned by the server (see docs/PRODUCTION-BOUNDARY.md). */
  const TRUST = Object.freeze({ mode: 'demo-client-side', authoritativeGrading: false, authoritativeAttempts: false, authoritativeIdentity: false });
  const S = {
    name: 'امیرمهدی',
    subject: 'زیست‌شناسی',
    examDateISO: (function () {
      const d = new Date(); d.setDate(d.getDate() + 63); return d.toISOString();
    })(),
    streak: { current: 0, best: 0 },
    studyMinutes: 0,
    studySec: 0,
    attempts: 0,
    correct: 0,
    mastery: {},          /* v12: topics appear after the first real answer (neutral prior 50) */
    trend: [],
    misses: {},
    calib: { sure: { total: 0, correct: 0 }, think: { total: 0, correct: 0 }, guess: { total: 0, correct: 0 } },
    lastDay: null,
    served: [],          // question ids already served this session
    pending: {},         // questionId -> question, awaiting an answer
    answered: {},        // questionId -> result, so a double submit is idempotent
    pendingMeta: {},     // questionId -> { decisionId, servedAt } (adaptive provenance)
    adaptive: null,      // AdaptiveEngine state: attempts, concepts, misconceptions, decisions
    /* Honesty: the account starts from a SEED so screens are not empty. These
       counters let the UI and the coach tell seed numbers from the student's
       own answers instead of presenting the seed as their history. */
    provenance: { seeded: false, seedAttempts: 0, liveAttempts: 0, since: null }
  };

  /* ------------------------------------------------------- persistence
     Only the learner model is persisted; transient session maps are not. */
  const PERSIST_KEY = 'learner-state';
  const PERSIST_FIELDS = ['name', 'subject', 'examDateISO', 'streak', 'studyMinutes', 'studySec', 'attempts',
    'correct', 'mastery', 'trend', 'misses', 'calib', 'provenance', 'history', 'activity', 'adaptive', 'lastDay'];
  let persistInfo = { restored: false, lastSave: null };
  function persist() {
    if (!window.CaspierStore) return null;
    const snap = {};
    PERSIST_FIELDS.forEach(function (k) { snap[k] = S[k]; });
    const r = window.CaspierStore.save(PERSIST_KEY, JSON.parse(JSON.stringify(snap)));
    persistInfo.lastSave = r;
    if (r && r.conflict) restore();   // another tab is ahead: adopt its state, never clobber it
    return r;
  }
  function restore() {
    if (!window.CaspierStore) return false;
    const saved = window.CaspierStore.load(PERSIST_KEY);
    if (!saved || typeof saved !== 'object') return false;
    const safe = sanitizeSaved(saved);
    PERSIST_FIELDS.forEach(function (k) { if (safe[k] !== undefined && safe[k] !== null) S[k] = safe[k]; });
    persistInfo.restored = true;
    return true;
  }
  /* SECURITY: persisted state is attacker-reachable (any script on the
     origin, a shared computer, a hand-edited backup), so it is never trusted
     as-is. Every field is re-typed, clamped and stripped of markup / control
     characters; prototype keys are dropped; anything malformed falls back to
     the seed value instead of being rendered. */
  function sanitizeSaved(raw) {
    const K = window.KSafe;
    const T = (v, n) => K ? K.text(v, n) : String(v == null ? '' : v).replace(/[<>"'`\\\x01-\x1f]/g, '').slice(0, n);
    const N = (v, lo, hi, d) => { const x = typeof v === 'number' ? v : Number(v); return isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
    const I = (v, lo, hi, d) => Math.round(N(v, lo, hi, d));
    const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
    const keys = (o, max) => Object.keys(o).filter(k => !K.FORBIDDEN[k]).slice(0, max);
    const out = {};
    if (!isObj(raw)) return out;
    if (raw.name != null) { const v = T(raw.name, 40); if (v) out.name = v; }
    if (raw.subject != null) { const v = T(raw.subject, 40); if (v) out.subject = v; }
    if (typeof raw.examDateISO === 'string' && !isNaN(Date.parse(raw.examDateISO))) out.examDateISO = new Date(Date.parse(raw.examDateISO)).toISOString();
    if (typeof raw.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastDay)) out.lastDay = raw.lastDay;
    if (isObj(raw.streak)) out.streak = { current: I(raw.streak.current, 0, 10000, 0), best: I(raw.streak.best, 0, 10000, 0) };
    out.studyMinutes = I(raw.studyMinutes, 0, 1e7, S.studyMinutes);
    out.studySec = I(raw.studySec, 0, 1e9, out.studyMinutes * 60);
    out.attempts = I(raw.attempts, 0, 1e7, S.attempts);
    out.correct = Math.min(out.attempts, I(raw.correct, 0, 1e7, S.correct));
    if (isObj(raw.mastery)) {
      const m = {};
      keys(raw.mastery, 200).forEach(k => { const kk = T(k, 60); if (kk) m[kk] = I(raw.mastery[k], 0, 100, 0); });
      out.mastery = m;
    }
    if (Array.isArray(raw.trend)) out.trend = raw.trend.slice(-60).map(v => v == null ? null : N(v, 0, 100, null));
    if (isObj(raw.misses)) {
      const ms = {};
      keys(raw.misses, 300).forEach(k => {
        const v = raw.misses[k], kk = T(k, 80);
        if (!kk || !isObj(v)) return;
        const kinds = {};
        if (isObj(v.kinds)) keys(v.kinds, 20).forEach(x => { const xx = T(x, 30); if (xx) kinds[xx] = I(v.kinds[x], 0, 1e6, 0); });
        ms[kk] = { miss: I(v.miss, 0, 1e6, 0), lastWrongDay: I(v.lastWrongDay, 0, 1e5, 0), kinds: kinds,
          sampleId: String(v.sampleId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 64), topic: T(v.topic, 60),
          trendDown: !!v.trendDown, resolved: !!v.resolved };
      });
      out.misses = ms;
    }
    if (isObj(raw.calib)) {
      const c = {};
      ['sure', 'think', 'guess'].forEach(k => {
        const v = isObj(raw.calib[k]) ? raw.calib[k] : {};
        const total = I(v.total, 0, 1e7, 0);
        c[k] = { total: total, correct: Math.min(total, I(v.correct, 0, 1e7, 0)) };
      });
      out.calib = c;
    }
    if (isObj(raw.provenance)) out.provenance = { seeded: !!raw.provenance.seeded, seedAttempts: I(raw.provenance.seedAttempts, 0, 1e7, 0),
      liveAttempts: I(raw.provenance.liveAttempts, 0, 1e7, 0), since: (typeof raw.provenance.since === 'string' && !isNaN(Date.parse(raw.provenance.since))) ? new Date(Date.parse(raw.provenance.since)).toISOString() : null };
    /* free-form engine state: structurally cleaned, engine validates semantics */
    ['history', 'activity', 'adaptive'].forEach(k => { if (raw[k] != null) out[k] = K ? K.clean(raw[k]) : JSON.parse(JSON.stringify(raw[k])); });
    return out;
  }
  restore();
  /* v12: older saves carried a made-up starter history. Real data only. */
  if (S.provenance && S.provenance.seeded) {
    const live = S.provenance.liveAttempts || 0;
    const ad = S.adaptive && Array.isArray(S.adaptive.attempts) ? S.adaptive.attempts : [];
    S.streak = { current: 0, best: 0 }; S.trend = []; S.lastDay = null; S.history = {};
    if (!live) { S.studyMinutes = 0; S.studySec = 0; S.attempts = 0; S.correct = 0; S.mastery = {}; S.misses = {}; S.adaptive = null;
      S.calib = { sure: { total: 0, correct: 0 }, think: { total: 0, correct: 0 }, guess: { total: 0, correct: 0 } }; }
    else { S.attempts = live; S.correct = Math.min(live, ad.filter(function (x) { return x && x.correct; }).length); S.studySec = S.studySec || live * 40; S.studyMinutes = Math.max(1, Math.round(S.studySec / 60)); }
    S.provenance = { seeded: false, seedAttempts: 0, liveAttempts: live, since: S.provenance.since || null };
  }
  if (ADAPTIVE_ON) S.adaptive = AE.ensure(S.adaptive);

  /* The confidence chips send Persian labels («خیلی مطمئن»…) but calibration
     and diagnose() expect sure/think/guess, so before this map calibration
     never moved and every confident mistake was misfiled. */
  const CONF_KEY = { 'خیلی مطمئن': 'sure', 'نسبتاً مطمئن': 'think', 'نامطمئن بودم': 'think', 'حدس زدم': 'guess',
    sure: 'sure', think: 'think', guess: 'guess' };
  const online = () => { try { return navigator.onLine; } catch (e) { return null; } };
  let REQ = 0;

  const CONF_FA = { sure: 'مطمئن بودم', think: 'فکر می‌کنم درست بود', guess: 'حدس زدم' };
  const KIND_FA = { conceptual: 'اشتباه مفهومی', careless: 'بی‌دقتی', timing: 'کمبود وقت' };

  const acc = () => S.attempts ? Math.round(S.correct / S.attempts * 100) : null;
  const weakSorted = () => Object.entries(S.mastery).filter(function (e) { return typeof e[1] === 'number'; }).sort((a, b) => a[1] - b[1]);
  function dayKey(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function afterAnswer() {
    const now = new Date(), k = dayKey(now), fresh = S.lastDay !== k;
    if (fresh) { S.streak.current = (S.lastDay === dayKey(new Date(now.getTime() - 864e5))) ? S.streak.current + 1 : 1;
      S.streak.best = Math.max(S.streak.best || 0, S.streak.current); S.lastDay = k; }
    const a = acc();
    if (a !== null) { if (fresh || !S.trend.length) S.trend.push(a); else S.trend[S.trend.length - 1] = a; if (S.trend.length > 14) S.trend.shift(); }
  }

  function recurringCount() {
    return Object.values(S.misses).filter(m => !m.resolved && m.miss >= 3).length;
  }

  const FA_D = ['۰','۱','۲','۳','۴','۵','۶','۷','۸','۹'];
  /* every number that reaches the UI has to be in persian numerals, the same
     as the numbers the app itself renders through toFa() */
  function fa(v) { if (v === null || v === undefined || v !== v) return '\u2014'; return String(v).replace(/[0-9]/g, function (d) { return FA_D[d]; }); }
  /* keys whose value is prose shown to the reader - everything else (ids,
     letters, examDateISO) must keep its ascii digits or parsing breaks */
  const PROSE_KEYS = ['reply', 'insight', 'actions', 'reasoning', 'whyTempting',
    'reasons', 'title', 'questionText', 'label', 'text', 'note', 'topCategory',
    'description', 'evidenceText', 'practice', 'categoryFa', 'strategyFa', 'evidenceFa'];
  function faDeep(v) {
    if (typeof v === 'string') return fa(v);
    if (Array.isArray(v)) return v.map(faDeep);
    return v;
  }
  function faWalk(node, seen) {
    if (!node || typeof node !== 'object') return node;
    seen = seen || new Set();
    if (seen.has(node)) return node;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(function (x) { faWalk(x, seen); }); return node; }
    Object.keys(node).forEach(function (k) {
      const v = node[k];
      if (PROSE_KEYS.indexOf(k) !== -1) node[k] = faDeep(v);
      else if (v && typeof v === 'object') faWalk(v, seen);
    });
    return node;
  }

  function insightLine() {
    const c = S.calib.sure;
    const sureAcc = c.total ? Math.round(c.correct / c.total * 100) : null;
    const overall = acc();
    if (sureAcc !== null && overall !== null && overall - sureAcc >= 6) {
      return 'وقتی گزینه‌ی «مطمئن بودم» رو می‌زنی، دقتت ' + fa(overall - sureAcc) + ' واحد از میانگین کلی پایین‌تره — بیش‌اعتمادی، نه کم‌دانشی.';
    }
    const w = weakSorted()[0];
    if (!w) return '\u0628\u0627 \u0686\u0646\u062f \u0633\u0624\u0627\u0644 \u0634\u0631\u0648\u0639 \u06a9\u0646 \u062a\u0627 \u0628\u06cc\u0646\u0634\u200c\u0647\u0627 \u0627\u0632 \u067e\u0627\u0633\u062e\u200c\u0647\u0627\u06cc \u062e\u0648\u062f\u062a \u0633\u0627\u062e\u062a\u0647 \u0634\u0648\u0646\u062f.';
    return 'ضعیف‌ترین حلقه‌ی فعلی «' + w[0] + '» است؛ با دو جلسه‌ی کوتاه هدفمند بیشترین جهش را همین‌جا می‌گیری.';
  }

  function statusOf(m) {
    if (m.resolved) return 'resolved';
    if (m.trendDown) return 'improving';
    if (m.miss >= 3) return 'recurring';
    return 'new';
  }

  function topKind(m) {
    const e = Object.entries(m.kinds || {}).sort((a, b) => b[1] - a[1])[0];
    return e ? (KIND_FA[e[0]] || e[0]) : null;
  }

  /* ------------------------------------------------------------- endpoints */
  async function home() {
    await beat('home');
    const w = weakSorted();
    const weakest = w[0];
    const empty = !weakest;
    return {
      name: S.name,
      subject: S.subject,
      examDateISO: S.examDateISO,
      streak: { current: S.streak.current, best: S.streak.best },
      stats: { studyMinutes: S.studyMinutes, accuracy: acc(), totalAttempts: S.attempts },
      recurringMistakes: recurringCount(),
      weak: w.slice(0, 3).map(([topic, score]) => ({ topic: topic, score: score })),
      insight: insightLine(),
      nextAction: {
        kind: 'practice',
        topic: empty ? null : weakest[0],
        title: empty ? '\u0634\u0631\u0648\u0639 \u0627\u0648\u0644\u06cc\u0646 \u062a\u0645\u0631\u06cc\u0646' : 'جلسه‌ی هدفمند «' + weakest[0] + '»',
        reasons: empty ? ['\u0647\u0646\u0648\u0632 \u067e\u0627\u0633\u062e\u06cc \u062b\u0628\u062a \u0646\u0634\u062f\u0647\u061b \u0628\u0627 \u0686\u0646\u062f \u0633\u0624\u0627\u0644 \u0634\u0631\u0648\u0639 \u06a9\u0646 \u062a\u0627 \u0646\u0642\u0634\u0647\u0654 \u062a\u0633\u0644\u0637\u062a \u0627\u0632 \u0646\u062a\u06cc\u062c\u0647\u0654 \u062a\u0645\u0631\u06cc\u0646 \u0648\u0627\u0642\u0639\u06cc\u200c\u0627\u062a \u0633\u0627\u062e\u062a\u0647 \u0634\u0648\u062f.'] : [
          'تسلطت روی این مبحث ' + weakest[1] + '٪ است — پایین‌ترین در نقشه‌ی فعلی',
          'در ' + Object.values(S.misses).reduce((s, m) => s + (m.topic === weakest[0] ? m.miss : 0), 0) + ' نوبت اخیر روی همین مبحث اشتباه داشتی',
          'زمان تا آزمون هنوز اجازه‌ی ساختن پایه را می‌دهد، پس الان ارزان‌تر از هفته‌ی آخر است'
        ]
      }
    };
  }

  async function progress() {
    await beat('progress');
    return { subject: S.subject, trend: S.trend.slice(), mastery: Object.assign({}, S.mastery) };
  }

  async function question(body) {
    await beat('question');
    const wanted = body && body.topic;
    let pool = BANK.filter(q => !S.served.includes(q.id));
    if (wanted) {
      const onTopic = pool.filter(q => q.topic === wanted);
      if (onTopic.length) pool = onTopic;
      else {
        const anyTopic = BANK.filter(q => q.topic === wanted);
        if (anyTopic.length) pool = anyTopic;
      }
    }
    if (!pool.length) { S.served = []; pool = BANK.slice(); }
    /* phase 2: the loader says «بهترین سوال برای تو». With the engine loaded
       that is now literally a ranked choice with stated reasons. */
    let q, why = null, decisionId = null;
    const requestId = 'req-' + (++REQ) + '-' + Date.now().toString(36);
    if (ADAPTIVE_ON) {
      try {
        const pick = AE.selectNext(S.adaptive, { bank: BANK, graph: CG, topicMastery: S.mastery, served: S.served,
          topic: wanted || null, concept: (body && body.concept) || null, sessionId: body && body.sessionId, requestId: requestId, online: online() });
        q = pick.question; decisionId = pick.decision.decisionId;
        const d = pick.decision;
        why = { engine: d.engineVersion, decisionId: d.decisionId, strategy: d.strategy, strategyFa: AE.STRATEGY_FA[d.strategy],
          reasons: d.reasons, targetDifficulty: d.targetDifficulty, candidateCount: d.candidateCount,
          pathwayStep: d.pathwayStep, top: d.candidates.slice(0, 3).map(c => ({ bankId: c.bankId, score: c.score })) };
      } catch (e) {
        /* engine failure is reported, not hidden: the legacy ranker answers and the UI says so */
        AE.logError(S.adaptive, 'select', e, { request_id: requestId });
        q = null;
      }
    }
    if (q) { /* adaptive pick */ }
    else if (window.LearningEngine) {
      const pick = window.LearningEngine.selectNext({ bank: BANK, state: S, served: S.served, topic: wanted || null, concept: (body && body.concept) || null });
      q = pick.question;
      why = { engine: 'learning-engine (legacy)', fallback: ADAPTIVE_ON, reasons: pick.reasons, targetDifficulty: Math.round(pick.targetDifficulty * 10) / 10, terms: pick.terms };
    } else {
      q = pool[Math.floor(Math.random() * pool.length)];
    }
    S.served.push(q.id);
    const questionId = q.id + '#' + Date.now();
    S.pending[questionId] = q;
    S.pendingMeta[questionId] = { decisionId: decisionId, servedAt: Date.now() };
    if (decisionId) AE.bindServed(S.adaptive, decisionId, questionId);
    return {
      questionId: questionId,
      why: why,
      question: {
        topic: q.topic,
        conceptTag: q.conceptTag,
        difficulty: q.difficulty,
        form: q.form || null,
        questionText: q.questionText,
        options: q.options.map(o => ({ letter: o.letter, text: o.text }))
      }
    };
  }

  async function answer(body) {
    await beat('answer');
    if (body && S.answered[body.questionId]) return S.answered[body.questionId];   // duplicate submit
    const q = body && S.pending[body.questionId];
    if (!q) {
      /* previously this silently graded the answer against BANK[0] — a fake result */
      const err = new Error('unknown or expired questionId');
      err.code = 'QUESTION_NOT_FOUND';
      throw err;
    }
    const correct = body.pickedLetter === q.correctLetter;
    const confRaw = body.confidence || null;
    const conf = CONF_KEY[confRaw] || 'think';

    /* the account actually moves: stats, mastery, misses and calibration */
    S.attempts++;
    if (correct) S.correct++;
    S.provenance.liveAttempts++;
    if (!S.provenance.since) S.provenance.since = new Date().toISOString();
    /* study time = the time really spent on the question (UI sends elapsedMs; a forgotten sheet is capped at 5 min) + 20 s to read the
       explanation. It used to be a flat 2 minutes per answer, whatever the speed. */
    S.studySec = (S.studySec || 0) + Math.min(300, Math.max(3, (+body.elapsedMs || 0) / 1000)) + 20;
    S.studyMinutes = Math.max(1, Math.round(S.studySec / 60));
    S.activity = S.activity || {};
    if (window.LearningEngine) { const dk = window.LearningEngine.dayKey(new Date()); S.activity[dk] = (S.activity[dk] || 0) + 1; }
    S.history = S.history || {};
    const priorHist = S.history[q.conceptTag] ? JSON.parse(JSON.stringify(S.history[q.conceptTag])) : null;
    if (S.calib[conf]) { S.calib[conf].total++; if (correct) S.calib[conf].correct++; }
    const cur = typeof S.mastery[q.topic] === 'number' ? S.mastery[q.topic] : 50;
    S.mastery[q.topic] = Math.max(5, Math.min(99, cur + (correct ? 3 : -4)));
    afterAnswer();
    const m = S.misses[q.conceptTag] || (S.misses[q.conceptTag] = { miss: 0, lastWrongDay: 0, kinds: {}, sampleId: q.id, topic: q.topic });
    if (correct) {
      if (m.miss > 0) { m.trendDown = true; if (m.miss <= 1) m.resolved = true; }
    } else {
      m.miss++; m.lastWrongDay = 0; m.resolved = false; m.trendDown = false;
      m.kinds[q.mistakeKind] = (m.kinds[q.mistakeKind] || 0) + 1;
      m.sampleId = q.id;
    }

    let insight;
    if (correct && conf === 'guess') {
      insight = 'حدس زدی و درست شد — یعنی احتمالاً بیشتر از آنچه فکر می‌کنی این مبحث را بلدی. یک تکرار دیگر کافی است تا مطمئن شویم شانس نبوده.';
    } else if (correct && conf === 'sure') {
      insight = 'اطمینانت با نتیجه هم‌خوان بود؛ همین هم‌خوانی است که در آزمون واقعی سرعت می‌سازد.';
    } else if (!correct && conf === 'sure') {
      insight = 'با اطمینان بالا اشتباه زدی — این پرارزش‌ترین نوع خطاست، چون یک باور نادرست را نشان می‌دهد نه یک بی‌دقتی. همین را در آزمایشگاه اشتباهات نشانه‌گذاری کردم.';
    } else if (!correct) {
      insight = 'اشتباه با اطمینان پایین یعنی مفهوم نیم‌بند است، نه غایب. یک مرور کوتاه «' + q.conceptTag + '» احتمالاً کافی است.';
    } else {
      insight = 'درست بود و اطمینانت هم متعادل — همین نقطه‌ی سالمِ یادگیری است.';
    }

    let diagnosis = null;
    if (window.LearningEngine) {
      diagnosis = window.LearningEngine.diagnose({ question: q, correct: correct, confidence: conf, history: priorHist, missCount: correct ? 0 : m.miss });
      const h = window.LearningEngine.schedule(S.history[q.conceptTag], correct, conf);
      h.topic = q.topic; S.history[q.conceptTag] = h;
    }
    let adaptive = null;
    if (ADAPTIVE_ON) {
      const meta = S.pendingMeta[body.questionId] || {};
      let ms = Number(body.elapsedMs);
      if (!(ms > 0 && ms < 30 * 60e3)) ms = meta.servedAt ? Date.now() - meta.servedAt : null;   // UI clock missing: server-side served→answered
      try {
        const r = AE.recordAttempt(S.adaptive, { question: q, picked: body.pickedLetter, correct: correct, confidence: confRaw,
          ms: ms, hints: !!body.hintsUsed, sessionId: body.sessionId || null, decisionId: meta.decisionId || null, servedId: body.questionId },
          { bank: BANK, graph: CG, topicMastery: S.mastery, online: online() });
        const P = r.pathway;
        adaptive = {
          engine: AE.VERSION,
          category: r.classification.category, categoryFa: AE.CATEGORY_FA[r.classification.category],
          categoryConfidence: r.classification.confidence, evidenceText: r.classification.evidence,
          mastery: r.mastery,
          misconceptions: r.misconceptions.map(function (c) { const h = S.adaptive.misconceptions[c.key]; return { key: c.key, description: h.description, status: c.status, from: c.from, to: c.to, dir: c.dir, evidence: h.distinct }; }),
          pathwayStep: r.pathwayStep,
          pathway: P ? { id: P.id, concept: P.conceptId, status: P.status, steps: P.steps.map(function (s) { return { kind: s.kind, done: s.done, ok: s.ok, concept: s.concept || null }; }) } : null
        };
      } catch (e) {
        AE.logError(S.adaptive, 'attempt', e, { question_id: q.id });
        adaptive = { error: true };
      }
    }
    delete S.pendingMeta[body.questionId];
    const result = {
      adaptive: adaptive,
      diagnosis: diagnosis,
      correct: correct,
      correctLetter: q.correctLetter,
      reasoning: q.reasoning,
      whyTempting: q.whyTempting,
      insight: insight,
      conceptTag: q.conceptTag,
      topic: q.topic,
      mistakeKind: correct ? null : q.mistakeKind,
      bankId: q.id
    };
    S.answered[body.questionId] = result;
    delete S.pending[body.questionId];
    persist();
    return result;
  }

  async function coach(body) {
    await beat('coach');
    const mode = (body && body.mode) || null;
    const msg = ((body && body.message) || '').trim();
    const w = weakSorted();
    const NOD = !w.length, FB = [TOPICS[0], null];
    const weakest = w[0] || FB, second = w[1] || w[0] || FB, strongest = w[w.length - 1] || FB;
    const a = acc();
    const rec = recurringCount();
    const days = Math.max(0, Math.ceil((new Date(S.examDateISO) - new Date()) / 86400000));
    const topicQ = function (topic) { return BANK.find(function (x) { return x.topic === topic; }) || BANK[0]; };

    if (NOD && (mode === 'plan' || mode === 'challenge')) return { reply: '\u0647\u0646\u0648\u0632 \u067e\u0627\u0633\u062e\u06cc \u0627\u0632 \u062a\u0648 \u062b\u0628\u062a \u0646\u0634\u062f\u0647\u060c \u067e\u0633 \u0639\u062f\u062f \u0633\u0627\u062e\u062a\u06af\u06cc \u0646\u0645\u06cc\u200c\u062f\u0647\u0645. \u0628\u0627 \u0686\u0646\u062f \u0633\u0624\u0627\u0644 \u0634\u0631\u0648\u0639 \u06a9\u0646 \u062a\u0627 \u0628\u0631\u0646\u0627\u0645\u0647 \u0648 \u0646\u0642\u0634\u0647\u0654 \u062a\u0633\u0644\u0637\u062a \u0627\u0632 \u062a\u0645\u0631\u06cc\u0646\u200c\u0647\u0627\u06cc \u0648\u0627\u0642\u0639\u06cc\u200c\u0627\u062a \u0628\u06cc\u0627\u06cc\u062f.', actions: ['\u062a\u0645\u0631\u06cc\u0646 \u0647\u0648\u0634\u0645\u0646\u062f', '\u062a\u0645\u0631\u06cc\u0646 \u0633\u0631\u06cc\u0639'] };
    /* a written mode overrides the free-form keyword sniffing below */
    if (mode === 'plan' || (!mode && /برنامه|پلن|زمان‌?بند/.test(msg))) {
      return {
        reply: fa(days) + ' روز تا آزمون ' + S.subject + ' مونده و دقت کلی‌ات ' + fa(a) + '٪ است. '
          + 'پیشنهادم سه بلوک در هفته است: دو بلوک ۲۵ دقیقه‌ای روی «' + weakest[0] + '» که پایین‌ترین تسلط رو داره ('
          + fa(weakest[1]) + '٪)، و یک بلوک ۱۵ دقیقه‌ای مرور فاصله‌دار روی «' + strongest[0] + '» تا اونی که ساختی نریزه. '
          + (rec ? 'قبل از هر بلوک، ' + fa(rec) + ' الگوی اشتباه تکراری‌ات رو یک‌بار مرور کن — همون‌ها بیشترین نمره رو برمی‌گردونن.' : ''),
        actions: ['برنامه‌ی مطالعه رو باز کن', 'همین حالا شروع کن', 'اشتباهات تکراری']
      };
    }

    if (mode === 'explain') {
      const q = topicQ(weakest[0]);
      return {
        reply: 'بیا از همون جایی شروع کنیم که بیشتر گیر می‌کنی — «' + q.conceptTag + '». ' + q.reasoning
          + ' دلیل اینکه گزینه‌ی غلط جذاب به نظر می‌رسه اینه: ' + q.whyTempting,
        actions: ['یک سوال از همین مفهوم', 'مثال دیگه‌ای بزن', 'فهمیدم، برو بعدی']
      };
    }

    if (mode === 'quiz') {
      const q = topicQ(weakest[0]);
      return {
        reply: 'باشه — از «' + weakest[0] + '» شروع می‌کنم که الان '
          + fa(weakest[1]) + '٪ تسلط داری. اولین سوال: ' + q.questionText
          + ' قبل از جواب، یک جمله بنویس که چرا اون گزینه رو انتخاب می‌کنی — همون جمله به من می‌گه مشکل مفهومیه یا بی‌دقتی.',
        actions: ['جلسه‌ی تمرین رو شروع کن', 'سوال ساده‌تر بپرس', 'جواب رو بگو']
      };
    }

    if (mode === 'challenge') {
      const q = topicQ(strongest[0]);
      return {
        reply: 'چالش رو از جایی می‌گیرم که فکر می‌کنی بلدی: «' + strongest[0] + '» با '
          + fa(strongest[1]) + '٪ تسلط. ' + q.questionText
          + ' اگر درست زدی، سوال دوم اینه: همین مفهوم رو طوری توضیح بده که یک نفر دیگه بفهمه — هر جایی که لکنت بخوری، همونجا دانستن واقعی نیست.',
        actions: ['شبیه‌سازی آزمون', 'سوال سخت‌تر', 'برگرد به نقطه‌ی ضعف']
      };
    }

    if (mode === 'mistakes' || (!mode && /اشتباه|غلط|خطا/.test(msg))) {
      const tags = Object.entries(S.misses).sort(function (x, y) { return y[1].miss - x[1].miss; });
      const top = tags[0];
      const sample = top ? BANK.find(function (q) { return q.id === top[1].sampleId; }) : null;
      return {
        reply: (rec ? fa(rec) + ' الگوی اشتباه تکراری داری و ' : 'الان الگوی تکراری فعالی نداری، اما ')
          + (top ? 'پرتکرارترین‌شون «' + top[0] + '» با ' + fa(top[1].miss) + ' بار اشتباهه. ' : '')
          + (sample ? 'نمونه‌اش: ' + sample.questionText + ' — ' + sample.reasoning : ''),
        actions: ['آزمایشگاه اشتباهات', 'همین رو تمرین کن', 'نقشه‌ی تسلط']
      };
    }

    /* keyword paths for typed questions ------------------------------------ */
    if (/ضعیف|مشکل|بلد نیستم/.test(msg)) {
      return {
        reply: 'ضعیف‌ترین حلقه «' + weakest[0] + '» با ' + fa(weakest[1]) + '٪ تسلطه، بعد از اون «' + second[0] + '» با ' + fa(second[1]) + '٪. '
          + 'اما نکته‌ی مهم‌تر جای دیگه‌ایه: ' + insightLine(),
        actions: ['تمرین «' + weakest[0] + '»', 'اشتباهات تکراری', 'نقشه‌ی تسلط']
      };
    }
    if (/خسته|انگیزه|نمی‌?تونم|بی‌?حوصله/.test(msg)) {
      return {
        reply: fa(S.streak.current) + ' روز پیاپی اومدی و رکوردت ' + fa(S.streak.best) + ' روزه — این عدد اتفاقی ساخته نمی‌شه. '
          + 'دقت کلی‌ات از ' + fa(S.trend.filter(Boolean)[0]) + '٪ به ' + fa(a) + '٪ رسیده. '
          + 'امروز لازم نیست جلسه‌ی کامل بزنی؛ سه سوال از «' + weakest[0] + '» بزن، همین برای نشکستن زنجیره کافیه.',
        actions: ['فقط سه سوال', 'خلاصه‌ی پیشرفتم', 'بعداً یادم بیار']
      };
    }
    if (/آزمون|امتحان|شبیه/.test(msg)) {
      return {
        reply: 'با ' + fa(a) + '٪ دقت فعلی و ' + fa(days) + ' روز فرصت، یک شبیه‌سازی ۱۰ سوالی الان بیشتر از هر مرور دیگه‌ای به‌کار می‌آد — '
          + 'چون تحت فشار زمان معلوم می‌شه کدام دانستن واقعاً در دسترسه. بعدش دقیقاً می‌گم کجا وقت رو از دست دادی.',
        actions: ['شبیه‌سازی آزمون', 'برنامه‌ی مطالعه', 'اشتباهات تکراری']
      };
    }
    /* a typed question that matches a topic in the bank gets a real answer */
    const hit = TOPICS.find(function (t) { return msg && msg.indexOf(t) !== -1; });
    if (hit) {
      const q = topicQ(hit);
      const score = (S.mastery[hit] !== undefined) ? S.mastery[hit] : null;
      return {
        reply: '«' + hit + '»' + (score !== null ? ' رو الان ' + fa(score) + '٪ تسلط داری. ' : '. ') + q.reasoning
          + ' جایی که معمولاً اشتباه پیش می‌آد: ' + q.whyTempting,
        actions: ['یک سوال از «' + hit + '»', 'مثال دیگه‌ای بزن', 'برنامه‌ی من چیه؟']
      };
    }
    /* free-form fallback */
    return {
      reply: (msg ? 'سوالت رو دیدم: «' + msg + '». ' : '')
        + 'براساس اون چیزی که از تو می‌دونم، بهترین قدم بعدی «' + weakest[0] + '» است (' + fa(weakest[1]) + '٪ تسلط) و '
        + (rec ? fa(rec) + ' الگوی اشتباه تکراری هم روی میزه. ' : 'الگوی اشتباه تکراری فعالی نداری. ')
        + insightLine(),
      actions: ['تمرین «' + weakest[0] + '»', 'برنامه‌ی من چیه؟', 'اشتباهات تکراری']
    };
  }

  async function mistakes() {
    await beat('mistakes');
    const patterns = Object.entries(S.misses)
      .sort((a, b) => b[1].miss - a[1].miss)
      .map(([tag, m]) => {
        const sample = BANK.find(q => q.id === m.sampleId);
        return {
          topic: m.topic || tag,
          topCategory: topKind(m),
          status: statusOf(m),
          missCount: m.miss,
          daysSinceLastWrong: m.lastWrongDay,
          sample: sample ? {
            questionText: sample.questionText,
            reasoning: sample.reasoning,
            insight: 'الگوی مشترک این خطاها: ' + (topKind(m) || 'مفهومی')
              + '. در ' + m.miss + ' نوبت، همیشه گزینه‌ای را انتخاب کردی که با تعریف مجاورِ همین مفهوم جور بود، نه با خودش.'
          } : null
        };
      });
    const rows = [
      { label: CONF_FA.sure,  accuracy: S.calib.sure.total ? Math.round(S.calib.sure.correct / S.calib.sure.total * 100) : null,   total: S.calib.sure.total },
      { label: CONF_FA.think, accuracy: S.calib.think.total ? Math.round(S.calib.think.correct / S.calib.think.total * 100) : null, total: S.calib.think.total },
      { label: CONF_FA.guess, accuracy: S.calib.guess.total ? Math.round(S.calib.guess.correct / S.calib.guess.total * 100) : null, total: S.calib.guess.total }
    ];
    let flag = null;
    if (rows.some(function (r) { return r.accuracy === null; })) flag = null;
    else if (rows[0].accuracy < rows[2].accuracy + 2) flag = 'overconfident';
    else if (rows[2].accuracy > rows[1].accuracy) flag = 'underconfident';
    return { patterns: patterns, calibration: { rows: rows, flag: flag } };
  }

  /* -------------------------------------------------------------- exam bank */
  /* The exam loader says «متناسب با سطح تو». Before phase 1 this was a plain
     shuffle, so the claim was false. Now each question is weighted by how weak
     its topic is (100 - mastery, floor 10), sampled without replacement. */
  function examSet(n, rand) {
    rand = rand || Math.random;
    const pool = BANK.slice();
    const out = [];
    n = Math.min(n, pool.length);
    while (out.length < n) {
      let total = 0;
      const w = pool.map(function (q) { const m = S.mastery[q.topic]; const x = Math.max(10, 100 - (typeof m === 'number' ? m : 50)); total += x; return x; });
      let r = rand() * total, k = 0;
      while (k < pool.length - 1 && r >= w[k]) { r -= w[k]; k++; }
      out.push(pool.splice(k, 1)[0]);
    }
    return out;
  }

  /* ------------------------------------------------------------ the router */
  const ROUTES = [
    [/^\/api\/home\//,     (m, b) => home()],
    [/^\/api\/progress\//, (m, b) => progress()],
    [/^\/api\/mistakes\//, (m, b) => mistakes()],
    [/^\/api\/session\/question$/, (m, b) => question(b)],
    [/^\/api\/session\/answer$/,   (m, b) => answer(b)],
    [/^\/api\/session\/correct-mistake$/, async (m, b) => {
      await beat('quick');
      const key = b && b.conceptTag;
      if (key && S.misses[key]) {
        S.misses[key].userLabel = b.category || null;
      }
      return { ok: true };
    }],
    [/^\/api\/coach$/, (m, b) => coach(b)],
    /* adaptive read endpoints: same local learner only (there is no other) */
    [/^\/api\/adaptive\/state$/, async () => {
      if (!ADAPTIVE_ON) { const e = new Error('adaptive engine not loaded'); e.code = 'UNAVAILABLE'; throw e; }
      const A = S.adaptive;
      return { engine: AE.VERSION, graph: AE.graphView(A, CG, S.mastery), profile: AE.learnerProfile(A, CG),
        liveAttempts: A.attempts.length, persistence: window.CaspierStore ? window.CaspierStore.mode : 'none',
        pathway: A.pathway && A.pathway.status === 'active' ? JSON.parse(JSON.stringify(A.pathway)) : null };
    }],
    [/^\/api\/adaptive\/decision$/, async (m, b) => {
      if (!ADAPTIVE_ON) { const e = new Error('adaptive engine not loaded'); e.code = 'UNAVAILABLE'; throw e; }
      const id = b && typeof b.id === 'string' ? b.id.slice(0, 80) : null;
      return AE.explainDecision(S.adaptive, id);
    }],
    [/^\/api\/adaptive\/context$/, async () => {
      if (!ADAPTIVE_ON) return null;
      return AE.coachContext(S.adaptive, { graph: CG, topicMastery: S.mastery });
    }],
    /* these two were called by the UI but had no route, so saving a name or an
       exam goal ALWAYS failed with «ذخیره نشد». */
    [/^\/api\/profile\/name$/, async (m, b) => {
      const name = window.KSafe ? KSafe.text(b && b.name, 40) : String((b && b.name) || '').trim().slice(0, 40);
      if (!name) { const e = new Error('name required'); e.code = 'VALIDATION'; throw e; }
      S.name = name; persist();
      return { ok: true, name: name };
    }],
    [/^\/api\/profile\/exam-goal$/, async (m, b) => {
      const subject = window.KSafe ? KSafe.text(b && b.subject, 40) : String((b && b.subject) || '').trim().slice(0, 40);
      const t = Date.parse(b && b.examDateISO);
      if (!subject || isNaN(t)) { const e = new Error('subject and valid examDateISO required'); e.code = 'VALIDATION'; throw e; }
      S.subject = subject; S.examDateISO = new Date(t).toISOString(); persist();
      return { ok: true, subject: S.subject, examDateISO: S.examDateISO };
    }]
  ];

  /* exam results -> learner model. Blank answers are counted as attempts
     but not as mistakes of a specific kind (we do not know why it was blank). */
  function recordExam(items) {
    let n = 0;
    (items || []).forEach(function (it) {
      const q = BANK.find(function (x) { return x.id === it.bankId; });
      if (!q) return;
      n++;
      const ok = it.picked === q.correctLetter;
      S.attempts++; if (ok) S.correct++;
      S.provenance.liveAttempts++;
      if (!S.provenance.since) S.provenance.since = new Date().toISOString();
      S.mastery[q.topic] = Math.max(5, Math.min(99, (typeof S.mastery[q.topic] === 'number' ? S.mastery[q.topic] : 50) + (ok ? 2 : -3)));
      afterAnswer();
      if (ADAPTIVE_ON) {
        try { AE.recordAttempt(S.adaptive, { question: q, picked: it.picked || null, correct: ok, confidence: null, ms: null, mode: 'exam' },
          { bank: BANK, graph: CG, topicMastery: S.mastery, online: online() }); }
        catch (e) { AE.logError(S.adaptive, 'attempt', e, { question_id: q.id, mode: 'exam' }); }
      }
      if (!ok && it.picked) {
        const m = S.misses[q.conceptTag] || (S.misses[q.conceptTag] = { miss: 0, lastWrongDay: 0, kinds: {}, sampleId: q.id, topic: q.topic });
        m.miss++; m.lastWrongDay = 0; m.resolved = false; m.trendDown = false;
        m.kinds[q.mistakeKind] = (m.kinds[q.mistakeKind] || 0) + 1;
      }
    });
    persist();
    return { recorded: n };
  }

  /* exams in the offline preview: the same calls the online build makes to the server (exam/start, exam/submit), graded here */
  const EXAMS = {};
  let EXAM_SEQ = 0;
  function examStart(n, minutes) {
    const set = examSet(n || 10), id = 'demo-exam-' + (++EXAM_SEQ) + '-' + Date.now().toString(36);
    EXAMS[id] = { qs: set, done: null, startedAt: Date.now() };
    return Promise.resolve({ examId: id, durationSec: (minutes || 20) * 60, startedAt: new Date().toISOString(),
      questions: set.map(function (q) { return { id: q.id, bankId: q.id, topic: q.topic, conceptTag: q.conceptTag, difficulty: q.difficulty, form: q.form || null,
        questionText: q.questionText, options: q.options.map(function (o) { return { letter: o.letter, text: o.text }; }) }; }) });
  }
  function examSubmit(id, answers) {
    const ex = EXAMS[id];
    if (!ex) { const e = new Error('unknown exam'); e.code = 'EXAM_NOT_FOUND'; return Promise.reject(e); }
    if (ex.done) return Promise.resolve(Object.assign({ duplicate: true }, ex.done));
    const items = ex.qs.map(function (q, i) {
      const pick = (answers && answers[i]) || null, ok = pick === q.correctLetter;
      return { i: i, bankId: q.id, topic: q.topic, conceptTag: q.conceptTag, picked: pick, correct: ok, correctLetter: q.correctLetter,
        reasoning: q.reasoning, whyTempting: q.whyTempting || '', mistakeKind: q.mistakeKind || 'conceptual' };
    });
    const byTopic = {}, kinds = {}; let correct = 0, blank = 0;
    items.forEach(function (it) { byTopic[it.topic] = byTopic[it.topic] || { ok: 0, n: 0 }; byTopic[it.topic].n++;
      if (it.correct) { correct++; byTopic[it.topic].ok++; } else { const k = it.picked ? it.mistakeKind : 'blank'; kinds[k] = (kinds[k] || 0) + 1; if (!it.picked) blank++; } });
    const ents = Object.entries(byTopic);
    recordExam(items.map(function (it) { return { bankId: it.bankId, picked: it.picked }; }));
    ex.done = { examId: id, n: items.length, correct: correct, wrong: items.length - correct, blank: blank, pct: items.length ? Math.round(correct / items.length * 100) : 0,
      strong: ents.filter(function (e) { return e[1].ok === e[1].n; }).map(function (e) { return e[0]; }),
      weak: ents.filter(function (e) { return e[1].ok < e[1].n; }).sort(function (a, b) { return a[1].ok / a[1].n - b[1].ok / b[1].n; }).map(function (e) { return e[0]; }),
      kinds: kinds, items: items, elapsedSec: Math.round((Date.now() - ex.startedAt) / 1000) };
    return Promise.resolve(ex.done);
  }

  window.DEMO = {
    mode: 'demo',
    examStart: examStart,
    examSubmit: examSubmit,
    trust: TRUST,
    state: S,
    recordExam: recordExam,
    setLatency: function (on) { LATENCY_ON = !!on; },
    persistence: function () { return { mode: window.CaspierStore ? window.CaspierStore.mode : 'none', restored: persistInfo.restored, lastSave: persistInfo.lastSave }; },
    persist: persist,
    bank: BANK,
    topics: TOPICS,
    adaptiveOn: ADAPTIVE_ON,
    previewNext: function () { return ADAPTIVE_ON ? AE.previewNext(S.adaptive, { bank: BANK, graph: CG, topicMastery: S.mastery, served: S.served }) : null; },
    examSet: examSet,
    call: function (path, body) {
      const clean = String(path).split('?')[0];
      for (const [re, fn] of ROUTES) {
        if (re.test(clean)) {
          return Promise.resolve(fn(clean, body)).then(function (r) { return faWalk(r); });
        }
      }
      return Promise.reject(new Error('DEMO: no route for ' + clean));
    }
  };
  /* the app reads its learner data through window.CaspierData. In this offline preview that is this demo; the online build ships
     learn-backend.js instead (the server's real data) and never contains this file. */
  window.CaspierData = window.DEMO;
})();

