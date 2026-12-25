
/* ---------- viewport-height fallback ---------- */
(function setupViewportHeight(){
  let raf = null;
  function apply(px){
    if (raf) return;
    raf = requestAnimationFrame(function(){
      document.documentElement.style.setProperty('--app-height', px + 'px');
      raf = null;
    });
  }
  if (window.visualViewport) {
    apply(window.visualViewport.height);
    window.visualViewport.addEventListener('resize', function(){ apply(window.visualViewport.height); });
  } else {
    apply(window.innerHeight);
    window.addEventListener('resize', function(){ apply(window.innerHeight); });
  }
})();


/* ---------- website auth: random per-browser device id, no Telegram ---------- */
/* SECURITY: the device id is a LOCAL pseudonym only. It is generated with a
   CSPRNG, validated on every read (a tampered value is replaced), and is never
   an authentication credential: a real server must derive the user from its
   own HttpOnly session, not from this header or from the URL. */
function ensureDeviceId(){
  let id = demoStore.getItem('coach_device_id');
  if (!KSafe.isUuid(id)) {
    id = KSafe.uuid();
    demoStore.setItem('coach_device_id', id);
  }
  return id;
}
const USER_ID = ensureDeviceId();
/* DEMO IDENTITY ONLY. Never sent in a URL and never an authorization input: a production server MUST derive the
   account from its own authenticated session (HttpOnly cookie / bearer issued by the server) and authorize every
   object it returns against that session. See docs/PRODUCTION-BOUNDARY.md. */
const DEMO_IDENTITY = Object.freeze({ kind: 'demo-device-pseudonym', authoritative: false });
let USER_NAME = KSafe.text(demoStore.getItem('coach_user_name'), 60) || 'دانش‌آموز';

function authHeaders(){
  return { 'X-Demo-Device-Hint': USER_ID, 'X-Demo-Display-Name': encodeURIComponent(USER_NAME) };   /* hints for the demo backend only — NOT credentials */
}
/* Every request goes through window.CaspierData: in the ONLINE build that is learn-backend.js (the server's real, per-account data
   behind the live access gate); in the offline preview build it is the demo data layer. The signature is the same for both. */
async function api(path, body){
  if(window.CaspierData) return window.CaspierData.call(path, body);
  const res = await fetch(path, {
    method: 'POST',
    headers: {'Content-Type':'application/json', ...authHeaders()},
    body: JSON.stringify(body || {})
  });
  if(!res.ok){ throw new Error((await res.json().catch(()=>({}))).error || 'Request failed'); }
  return res.json();
}
async function apiGet(path){
  if(window.CaspierData) return window.CaspierData.call(path, null);
  const res = await fetch(path, { headers: authHeaders() });
  if(!res.ok){ throw new Error((await res.json().catch(()=>({}))).error || 'Request failed'); }
  return res.json();
}

window._session = { questionId: null, question: null };

/* ---------- Persian numerals ---------- */
const FA_DIGITS = ['۰','۱','۲','۳','۴','۵','۶','۷','۸','۹'];
function toFa(n){
  if(n === null || n === undefined) return '—';
  /* V7: toFa() output is spliced into markup in many places, so a non-number is text-cleaned first */
  const t = typeof n === 'number' ? String(n) : KSafe.text(n, 40);
  /* the settings hub can switch the whole app to Latin digits */
  if(window.CASPIER_SETTINGS && window.CASPIER_SETTINGS.numerals === 'en') return t;
  return t.replace(/[0-9]/g, d => FA_DIGITS[d]);
}

/* hapticStrength — only fires where the platform really supports vibration.
   iOS Safari does not implement navigator.vibrate at all, so this is a no-op
   there rather than a broken promise. */
function buzz(kind){
  const S = window.CASPIER_SETTINGS || {};
  if(!navigator.vibrate) return false;
  const scale = { light: 0.5, medium: 1, strong: 1.8 }[S.hapticStrength || 'medium'];
  const base = kind === 'ok' ? [18] : [14, 40, 14];
  try { navigator.vibrate(base.map(v => Math.round(v * scale))); return true; } catch(e){ return false; }
}

/* compactNumbers — ۱٫۲هزار instead of ۱۲۰۰. Persian short scale. */
function faNum(n){
  const S = window.CASPIER_SETTINGS || {};
  if(!S.compactNumbers || typeof n !== 'number' || Math.abs(n) < 1000) return toFa(n);
  if(Math.abs(n) < 1000000) return toFa((n / 1000).toFixed(n % 1000 === 0 ? 0 : 1).replace('.', '٫')) + 'هزار';
  return toFa((n / 1000000).toFixed(1).replace('.', '٫')) + 'میلیون';
}

/* showPercentSigns — one place decides whether ٪ is drawn */
function faPct(n){
  const S = window.CASPIER_SETTINGS || {};
  return toFa(n) + (S.showPercentSigns === false ? '' : '٪');
}

/* notifyGoalMet — in-app only. No Notification permission is requested,
   because a demo asking for system notifications is hostile. */
let _goalFired = false;
function checkGoal(minutes, target){
  const S = window.CASPIER_SETTINGS || {};
  if(!S.notifyGoalMet || _goalFired) return;
  if(typeof minutes !== 'number' || typeof target !== 'number' || !target) return;
  if(minutes >= target){
    _goalFired = true;
    showToast('هدف امروزت کامل شد — ' + toFa(minutes) + ' دقیقه', 4000);
    buzz('ok');
    pingAmbient('success');
  }
}

/* ---------- ambient mood system ---------- */
const PING_COLORS = {
  correct: 'rgba(37,166,68,.30)',
  wrong: 'rgba(229,72,77,.16)',
  insight: 'rgba(22,87,245,.26)',
  success: 'rgba(37,166,68,.34)',
};
function pingAmbient(kind){
  if(window.Ambient) Ambient.pulse();
  const el = document.getElementById('ambientPing');
  if(!el) return;
  el.style.setProperty('--ping-color', PING_COLORS[kind] || PING_COLORS.insight);
  el.classList.remove('play');
  void el.offsetWidth; // restart animation
  el.classList.add('play');
}
/* ---------- Cs loader: one branded animation for every wait state ----------
   Call sites emit a placeholder <div class="cs-host" data-beat="...">; a single
   MutationObserver mounts the real artwork into it. That keeps all eleven wait
   states as plain HTML strings while the animation itself is inline, shares one
   rAF loop, and needs no same-origin privileges. */
const CS_BEATS = ['think', 'work', 'solve', 'orb', 'hero', 'still', 'mark', 'listen', 'speak'];   // = Object.keys(CaspierMark.BEATS)
function csHost(beat, label){
  const b = KSafe.id(beat);
  const safeBeat = CS_BEATS.includes(b) ? b : 'think';
  /* v13: the hero orb opts into the roomy "stage" layout (aura / comet ring / voice ring need space around the mark) */
  return '<div class="cs-host" data-beat="' + safeBeat + '"' + (safeBeat === 'orb' ? ' data-stage="1"' : '')
    + ' role="img" aria-label="' + KSafe.esc(label || 'در حال پردازش') + '"></div>';
}
/* kept for every existing call site: the small inline thinking indicator */
function csArt(){ return csHost('think', 'در حال فکر کردن'); }
function csLoaderHTML(size, caption){
  const sz = ['is-sm', 'is-md', 'is-lg', 'is-orb'].includes(size) ? size : 'is-md';
  const beat = (sz === 'is-sm') ? 'think' : 'work';
  return '<div class="cs-block"><div class="cs-loader ' + sz + '">'
    + csHost(beat) + '</div>'
    + (caption ? '<div class="cs-caption">' + KSafe.esc(caption) + '</div>' : '') + '</div>';
}
/* the home mark is the living Caspier mark (caspier-mark.js): the official logo — tile + eye — as a character that breathes, blinks,
   looks around and follows the pointer; the orb around it keeps its glow and breathing. Reduced motion → one still frame. */
function paintBrandArt(){
  const orb = document.querySelector('.home-orb');
  if(orb && !orb.dataset.branded){
    orb.dataset.branded = '1';
    orb.innerHTML = '<div class="cs-loader is-orb">' + csHost('orb', 'نشان کاسپیر') + '</div>';
    mountCsHosts();
  }
  /* the rail mark is the live logo (logo.js) */
}
/* --- mounting ------------------------------------------------------------- */
let CS_MOUNTS = 0;
function csReducedNow(){
  if(window.CASPIER_SETTINGS && CASPIER_SETTINGS.motion === 'full') return false;
  if(window.CASPIER_SETTINGS && CASPIER_SETTINGS.motion === 'still') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
function mountCsHosts(scope){
  if(!window.CaspierMark) return 0;
  const nodes = (scope || document).querySelectorAll('.cs-host:not([data-mounted])');
  let n = 0;
  nodes.forEach(host => {
    /* drop instances whose host left the DOM, so a long session does not
       accumulate dead animation slots */
    const inst = CaspierMark.create(host, CaspierMark.beat(host.dataset.beat || 'think',
      csReducedNow() ? { reduced:true } : null));
    if(inst){ host.setAttribute('data-mounted','1'); n++; CS_MOUNTS++; }
  });
  return n;
}
/* a motion/quality change has to rebuild the instances, because a static one
   never joined the shared scheduler */
function remountCsHosts(){
  document.querySelectorAll('.cs-host[data-mounted]').forEach(h => {
    if(h.__csInst) h.__csInst.destroy();
    h.removeAttribute('data-mounted');
  });
  return mountCsHosts();
}
window.remountCsHosts = remountCsHosts;
window.mountCsHosts = mountCsHosts;
if(typeof MutationObserver === 'function'){
  new MutationObserver(() => { mountCsHosts(); }).observe(document.documentElement,
    { childList:true, subtree:true });
}
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/* numbers arrive by counting up, so a stat feels earned */
function countUp(el, to, suffix){
  if(!el) return;
  const target = Number(to) || 0;
  if(REDUCED || target === 0){ el.textContent = toFa(target) + (suffix || ''); return; }
  const t0 = performance.now(), dur = 750;
  (function step(now){
    const k = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = toFa(Math.round(target * eased)) + (suffix || '');
    if(k < 1) requestAnimationFrame(step);
  })(performance.now());
}
/* ---------- daily goal (new): a minutes target the learner can tune ---------- */
function goalTarget(){
  const v = parseInt(demoStore.getItem('coach_goal_minutes') || (window.Settings && Settings.get('dailyGoal')) || '30', 10);
  return isNaN(v) ? 30 : Math.min(180, Math.max(10, v));
}
function adjustGoal(delta){
  const v = Math.min(180, Math.max(10, goalTarget() + delta));
  demoStore.setItem('coach_goal_minutes', String(v));
  if(window.Settings) Settings.set('dailyGoal',v);
  if(window._homeData) renderTodayCard(window._homeData);
  showToast('هدف امروز: ' + toFa(v) + ' دقیقه', 1400);
}
function renderTodayCard(data){
  const ring = document.getElementById('ringFill');
  if(!ring) return;
  const streak = (data.streak && data.streak.current) || 0;
  const ringPct = Math.min(1, streak / 7);
  ring.style.strokeDashoffset = String(214 - 214 * ringPct);
  const ringNum = document.getElementById('ringNum'), ringWord = ringNum && ringNum.nextElementSibling;
  /* no streak yet: an invitation, not a «۰» */
  if(ringNum && ringNum.parentElement) ringNum.parentElement.classList.toggle('is-start', streak === 0);
  if(streak > 0){ countUp(ringNum, streak); if(ringWord) ringWord.textContent = 'روز پیاپی'; }
  else { if(ringNum) ringNum.textContent = 'روز اول'; if(ringWord) ringWord.textContent = 'امروز شروع کن'; }

  const target = goalTarget();
  const done = (data.stats && data.stats.studyMinutes) || 0;
  const pct = Math.min(100, Math.round(done / target * 100));
  const bar = document.getElementById('goalBar');
  if(bar) requestAnimationFrame(() => { bar.style.width = pct + '%'; });
  const lbl = document.getElementById('goalLabel');
  if(lbl) lbl.textContent = toFa(done) + ' از ' + toFa(target) + ' دقیقه';

  const acc = data.stats ? data.stats.accuracy : null;
  const badges = [
    { text: 'پیوستگی ' + toFa(streak) + ' روزه', on: streak >= 3, good: true },
    { text: acc === null ? 'دقت: هنوز داده نداریم' : 'دقت ' + toFa(acc) + '٪', on: acc !== null && acc >= 70 },
    { text: pct >= 100 ? 'هدف امروز کامل شد' : 'هدف امروز: ' + toFa(Math.max(0, Math.round(pct))) + '٪', on: pct >= 100, good: true },
    { text: data.recurringMistakes ? toFa(data.recurringMistakes) + ' اشتباه برای مرور' : 'بدون اشتباه تکراری', on: !data.recurringMistakes, good: true }
  ];
  const row = document.getElementById('badgeRow');
  if(row) row.innerHTML = badges.map(b => '<span class="badge' + (b.on ? ' on' : '') + (b.on && b.good ? ' good' : '') + '">' + KSafe.esc(b.text) + '</span>').join('');
}
const BOOT_T0 = Date.now();
const BOOT_MIN = 2900; /* let the brand loop read as a full thought before it leaves */
function hideBootSplash(force){
  const el = document.getElementById('bootSplash');
  if(!el || el.classList.contains('done')) return;
  const left = BOOT_MIN - (Date.now() - BOOT_T0);
  if(!force && left > 0){ setTimeout(hideBootSplash, left); return; }
  el.classList.add('done');
  setTimeout(function(){ if(el.parentNode) el.remove(); }, 700);
}
let thinkingCount = 0;
function beginThinking(){
  thinkingCount++;
  document.body.classList.add('mood-thinking');
  if(window.Ambient) Ambient.setMood('thinking');
}
function endThinking(){
  thinkingCount = Math.max(0, thinkingCount - 1);
  if(thinkingCount === 0){
    document.body.classList.remove('mood-thinking');
    if(window.Ambient) Ambient.setMood(document.body.classList.contains('mood-focus') ? 'focus' : 'idle');
  }
}

/* ---------- onboarding ---------- */
const ONBOARDING_STEPS = [
  {
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/><circle cx="12" cy="12" r="3"/></svg>',
    title: 'خوش اومدی',
    text: 'اینجا قرار نیست فقط جواب بگیری؛ با هم بهتر یاد می‌گیریم.',
    showName: true,
  },
  {
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.4 8.4 0 0 1-4-1L3 20l1-5.5A8.5 8.5 0 1 1 21 11.5z"/></svg>',
    title: 'گفتگو مرکز همه چیزه',
    text: 'هر سوالی داری همین‌جا بپرس — کاسپیر باهات هم‌قدم می‌شه.',
  },
  {
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/></svg>',
    title: 'کارهای هدفمند',
    text: 'می‌تونی از کاسپیر بخوای توضیح بده، امتحانت کنه یا اشتباهاتت رو بررسی کنه.',
  },
  {
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></svg>',
    title: 'رابطی که یاد می‌گیره',
    text: 'با استفاده‌ی بیشتر، پیشنهادها و مسیر مطالعه‌ات دقیق‌تر می‌شن.',
  },
];
let onboardingStep = 0;
function renderOnboardingStep(){
  const s = ONBOARDING_STEPS[onboardingStep];
  const isLast = onboardingStep === ONBOARDING_STEPS.length - 1;
  const dots = ONBOARDING_STEPS.map((_, i) => `<div class="onboarding-dot ${i===onboardingStep?'active':''}"></div>`).join('');
  const nameField = s.showName
    ? `<input class="onboarding-name-input" id="onboardingNameInput" type="text" placeholder="اسمت چیه؟ (اختیاری)" value="${KSafe.esc(USER_NAME === 'دانش‌آموز' ? '' : USER_NAME)}">`
    : '';
  document.getElementById('onboardingCard').innerHTML = `
    <div class="onboarding-icon">${s.icon}</div>
    <div class="onboarding-title">${KSafe.esc(s.title)}</div>
    <div class="onboarding-text">${KSafe.esc(s.text)}</div>
    ${nameField}
    <div class="onboarding-dots">${dots}</div>
    <div class="onboarding-actions">
      <button class="btn btn-primary btn-block" data-on-click="onboardingNext()">${isLast ? 'شروع کنیم' : 'بعدی'}</button>
    </div>
    ${isLast ? '' : '<div class="onboarding-skip" data-on-click="finishOnboarding()">رد کردن راهنما</div>'}
  `;
}
function onboardingNext(){
  const nameInput = document.getElementById('onboardingNameInput');
  if(nameInput) USER_NAME = KSafe.text(nameInput.value, 40) || USER_NAME;
  if(onboardingStep < ONBOARDING_STEPS.length - 1){
    onboardingStep++;
    renderOnboardingStep();
  } else {
    finishOnboarding();
  }
}
function finishOnboarding(){
  const nameInput = document.getElementById('onboardingNameInput');
  if(nameInput) USER_NAME = KSafe.text(nameInput.value, 40) || USER_NAME;
  demoStore.setItem('coach_user_name', USER_NAME);
  demoStore.setItem('coach_onboarded', '1');
  if(nameInput && KSafe.text(nameInput.value, 40) && window.CaspierData && CaspierData.mode === 'online') api('/api/profile/name', { name: USER_NAME }).catch(() => {});
  const welcome = document.getElementById('onboarding');
  if(welcome){
    welcome.classList.add('is-leaving');
    welcome.classList.remove('open');
    setTimeout(() => welcome.classList.remove('is-leaving'), REDUCED ? 0 : 260);
  }
  document.body.classList.add('welcome-home-enter');
  setTimeout(() => document.body.classList.remove('welcome-home-enter'), REDUCED ? 0 : 720);
  loadHome().then(renderProfile);
}
function showOnboarding(){
  onboardingStep = 0;
  renderOnboardingStep();
  document.getElementById('onboarding').classList.add('open');
}
function replayOnboarding(){ showOnboarding(); }

/* ---------- HOME ---------- */
let HOME = null;
const TOPBAR_TITLES = { home:'خانه', practice:'تمرین', coach:'کاسپیر', progress:'پیشرفت', profile:'پروفایل' };

/* the Telegram first name from the Mini App launch data (the server verified the same initData at sign-in); '' outside Telegram */
function tgFirstName(){
  try{
    const w = window.Telegram && window.Telegram.WebApp;
    const u = w && w.initDataUnsafe && w.initDataUnsafe.user;
    return KSafe.text(u && u.first_name, 40) || '';
  }catch(e){ return ''; }
}
async function loadHome(){
  try{
    const data = await apiGet(`/api/home/me?name=${encodeURIComponent(USER_NAME)}`);
    HOME = data;
    if(window.CaspierData && CaspierData.mode === 'online'){
      /* ONE name for the account (the bot greets with the same): the server's wins; a first visit takes the Telegram first name
         (or the name typed in onboarding) and stores it on the server once. */
      const server = KSafe.text(data.name, 40);
      if(server){ USER_NAME = server; demoStore.setItem('coach_user_name', USER_NAME); }
      else {
        const pick = (USER_NAME && USER_NAME !== 'دانش‌آموز') ? USER_NAME : tgFirstName();
        if(pick){ USER_NAME = pick; demoStore.setItem('coach_user_name', USER_NAME); api('/api/profile/name', { name: pick }).catch(() => {}); }
      }
      data.name = USER_NAME;
    }
    else if(USER_NAME){ data.name = USER_NAME; } else { USER_NAME = KSafe.text(data.name, 40) || USER_NAME; }
    renderHome(data);
  }catch(err){ console.error(err); }
}

function renderHome(data){
  window._homeData = data;
  paintBrandArt();
  document.getElementById('homeGreeting').textContent = `سلام ${USER_NAME}!`;
  document.getElementById('avatarBtn').textContent = (USER_NAME || '؟').charAt(0);

  const sub = document.getElementById('homeSub');
  if(data.examDateISO){
    const days = Math.max(0, Math.ceil((new Date(data.examDateISO) - new Date()) / 86400000));
    sub.textContent = `${toFa(days)} روز تا آزمون ${data.subject} · ضربه بزن برای ویرایش`;
  } else {
    sub.textContent = 'من اینجام تا کمک کنم بهتر یاد بگیری، سریع‌تر پیشرفت کنی و به هدفت برسی.';
  }

  const cur = (data.streak && data.streak.current) || 0, chip = document.querySelector('.streak-chip');
  document.getElementById('streakNum').textContent = cur > 0 ? toFa(cur) : 'شروع کن';
  if(chip){ chip.classList.toggle('is-start', cur === 0); chip.title = cur > 0 ? toFa(cur) + ' روز پیاپی' : 'امروز اولین روزت را بساز'; }

  const sideMinutes = document.getElementById('sideMinutes');
  if(sideMinutes){ if(data.stats.studyMinutes) countUp(sideMinutes, data.stats.studyMinutes, ' دقیقه'); else sideMinutes.textContent = '—'; }
  const sideAcc = document.getElementById('sideAccuracy');
  if(sideAcc){ if(data.stats.accuracy === null) sideAcc.textContent = '—'; else countUp(sideAcc, data.stats.accuracy, '٪'); }
  const sideMistakes = document.getElementById('sideMistakes');
  if(sideMistakes) sideMistakes.textContent = data.recurringMistakes ? toFa(data.recurringMistakes) + ' مورد' : '۰ مورد';
  const sideWeakLabel = document.getElementById('sideWeakLabel');
  const sideWeakPct = document.getElementById('sideWeakPct');
  if(data.weak && data.weak.length){
    sideWeakLabel.textContent = `تسلط روی «${data.weak[0].topic}»`;
    sideWeakPct.textContent = toFa(data.weak[0].score) + '٪';
  } else {
    sideWeakLabel.textContent = 'تسلط روی ضعیف‌ترین مبحث';
    sideWeakPct.textContent = '—';
  }

  const sideInsight = document.getElementById('sideInsight');
  if(data.insight){
    sideInsight.style.display = 'flex';
    document.getElementById('sideInsightText').textContent = data.insight;
    pingAmbient('insight');
  } else {
    sideInsight.style.display = 'none';
  }

  window._nextActionReasons = data.nextAction.reasons;

  const continueCard = document.getElementById('continueCard');
  if(data.nextAction && data.nextAction.kind === 'practice'){
    continueCard.style.display = 'flex';
    document.getElementById('continueTitle').textContent = data.nextAction.title;
    document.getElementById('continueMeta').textContent = data.nextAction.reasons[0] || '';
  } else {
    continueCard.style.display = 'none';
  }

  renderTodayCard(data);
  renderHomeSuggestions(data);
}

function renderHomeSuggestions(data){
  const chips = [];
  if(data.nextAction && data.nextAction.kind === 'practice'){
    chips.push(data.nextAction.topic ? { label: `مرور «${data.nextAction.topic}»`, run: () => startSmartSession(data.nextAction.topic) } : { label: 'شروع اولین تمرین', run: () => startSmartSession() });
  }
  if(data.recurringMistakes > 0){
    chips.push({ label: 'اشتباهات تکراری رو ببین', run: () => openMistakeLab() });
  }
  chips.push({ label: 'یه سوال جدید بده', run: () => startSmartSession() });
  window._homeSuggestions = chips.slice(0, 3);
  const row = document.getElementById('homeSuggestRow');
  row.innerHTML = window._homeSuggestions.map((c, i) =>
    `<div class="home-suggest-chip" role="button" tabindex="0" data-act="home-suggest" data-i="${KSafe.num(i, 0, 9, 0)}">${KSafe.esc(c.label)}</div>`
  ).join('');
}
function runHomeSuggestion(i){
  const c = (window._homeSuggestions || [])[i | 0];
  if(c && typeof c.run === 'function') c.run();
}

function updateHomeSendState(){
  const val = document.getElementById('homeComposerInput').value.trim();
  document.getElementById('homeSendBtn').disabled = !val;
}
function sendHomeComposer(){
  const input = document.getElementById('homeComposerInput');
  const text = input.value.trim();
  if(!text) return;
  input.value = '';
  updateHomeSendState();
  if(window.openAskPop){ openAskPop(text); return; }
  goto('coach');
  setTimeout(() => askCoach('ask', text), 60);
}
function handleContinueCard(){
  const na = HOME && HOME.nextAction;
  if(na && na.kind === 'practice') startSmartSession(na.topic);
  else startSmartSession();
}

function openWhy(){
  const reasons = window._nextActionReasons || ['هنوز داده‌ی کافی برای توضیح نداریم — چند سوال دیگه جواب بده تا دقیق‌تر بشه.'];
  document.getElementById('whyReasons').innerHTML = reasons.map(r => `<div class="fb-block"><div class="fb-text">${KSafe.esc(r)}</div></div>`).join('');
  document.getElementById('whyModal').classList.add('open');
}

/* window.prompt/confirm are blocked (silently return null) inside sandboxed
   frames on many hosts, which is why «تنظیم هدف» and «ویرایش نام» looked dead.
   They now use the in-app dialog below, with real validation. */
async function openExamGoalPrompt(){
  const cur = HOME && HOME.examDateISO ? String(HOME.examDateISO).slice(0, 10) : '';
  const r = await KDialog.form({
    title: 'هدف آزمون',
    fields: [
      { name: 'subject', label: 'اسم درس', value: (HOME && HOME.subject) || 'زیست‌شناسی', max: 40 },
      { name: 'date', label: 'تاریخ آزمون', type: 'date', value: cur, min: new Date().toISOString().slice(0, 10) }
    ],
    ok: 'ذخیره',
    validate: v => {
      if(!KSafe.text(v.subject, 40)) return 'اسم درس رو بنویس';
      const t = Date.parse(v.date);
      if(isNaN(t)) return 'تاریخ رو انتخاب کن';
      if(t < Date.now() - 864e5) return 'تاریخ آزمون نمی‌تونه گذشته باشه';
      if(t > Date.now() + 3 * 365 * 864e5) return 'تاریخ خیلی دوره';
      return null;
    }
  });
  if(!r) return;
  const subject = KSafe.text(r.subject, 40);
  const iso = new Date(r.date).toISOString();
  api('/api/profile/exam-goal', { subject, examDateISO: iso })
    .then(() => { showToast('هدف آزمون ذخیره شد'); loadHome(); })
    .catch(() => showToast('ذخیره نشد، دوباره امتحان کن'));
}

async function editProfileName(){
  const r = await KDialog.form({
    title: 'اسمت چیه؟',
    fields: [{ name: 'name', label: 'نام', value: USER_NAME === 'دانش‌آموز' ? '' : USER_NAME, max: 40, autocomplete: 'given-name' }],
    ok: 'ذخیره',
    validate: v => KSafe.text(v.name, 40) ? null : 'یه اسم بنویس'
  });
  if(!r) return;
  const trimmed = KSafe.text(r.name, 40);
  if(!trimmed) return;
  api('/api/profile/name', { name: trimmed })
    .then(() => {
      USER_NAME = trimmed;
      demoStore.setItem('coach_user_name', USER_NAME);
      showToast('نام ذخیره شد');
      loadHome().then(renderProfile);
    })
    .catch(() => showToast('ذخیره نشد، دوباره امتحان کن'));
}

/* ---------- nav ---------- */
function goto(name){
  const previous = document.body.dataset.view || '';
  const routeClass = name === 'coach' && previous !== 'coach' ? 'route-coach-enter' : name === 'home' && previous !== 'home' ? 'route-home-enter' : '';
  if(routeClass){
    document.body.classList.remove('route-coach-enter', 'route-home-enter');
    document.body.classList.add(routeClass);
    setTimeout(() => document.body.classList.remove(routeClass), REDUCED ? 0 : 620);
  }
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.dataset.view === name));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.nav === name));
  const title = document.getElementById('topbarTitle');
  if(title) title.textContent = TOPBAR_TITLES[name] || '';
  document.body.dataset.view = name;
  if(window.ContextFabric) ContextFabric.set('page', { name }, { source: 'router' });
  const focus = (name === 'practice' || name === 'coach');
  document.body.classList.toggle('mood-focus', focus);
  if(window.Ambient){ Ambient.setView(name); if(!thinkingCount) Ambient.setMood(focus ? 'focus' : 'idle'); }
  if(name === 'progress') loadProgress();
  if(name === 'practice'){
    renderPracticePicker();
    const D = window.CaspierData;
    if(D && D.mode === 'online' && D.allTopics && !D.allTopics.length && D.reload) D.reload().then(renderPracticePicker).catch(() => {});
  }
  if(name === 'profile') loadHome().then(renderProfile);
  if(name === 'home') loadHome();
}

/* ---------- PROGRESS ---------- */
function buildTrend(trend){
  const w = 300, h = 90, top = 10, bottom = 10;
  const step = w / Math.max(1, trend.length - 1);
  const pts = [];
  let last = null;
  trend.forEach((v, i) => {
    if(typeof v !== 'number' || !isFinite(v)) return;          // numbers only: never interpolate a string into points=""
    const x = Number(i * step);
    const y = h - bottom - (KSafe.num(v, 0, 100, 0) / 100) * (h - top - bottom);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    last = { x: x.toFixed(1), y: y.toFixed(1) };
  });
  if(pts.length < 2) return null;
  return { pointsStr: pts.join(' '), last };
}
async function loadProgress(){
  const wrap = document.getElementById('trendWrap');
  const map = document.getElementById('masteryMap');
  wrap.innerHTML = csLoaderHTML('is-md', 'در حال محاسبه‌ی روند دقت…');
  map.innerHTML = '';
  beginThinking();
  try{
    const data = await apiGet(`/api/progress/me`);
    renderProgress(data);
  }catch(err){
    console.error(err);
    wrap.innerHTML = '<div class="readiness-note">بارگذاری روند ناموفق بود — دوباره امتحان کن.</div>';
  } finally { endThinking(); }
}
function renderProgress(data){
  try{ if(data && typeof data === 'object') window._progressData = data; }catch(_){}
  loadAdaptiveState();
  if(window.CaspierRefined) CaspierRefined.atlas(data);
  const wrap = document.getElementById('trendWrap');
  const built = buildTrend(data.trend || []);
  if(built){
    wrap.innerHTML = `<div class="trend-label">دقت کلی</div>
      <svg viewBox="0 0 300 90" preserveAspectRatio="none" role="img" aria-label="روند دقت">
        <polyline points="${built.pointsStr}" fill="none" stroke="var(--atlas-accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        <line x1="${built.last.x}" y1="${built.last.y}" x2="${built.last.x}" y2="${built.last.y}" stroke="var(--atlas-accent)" stroke-width="8" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
      </svg>`;
  } else {
    wrap.innerHTML = '<div class="readiness-note">برای رسم روند، به چند هفته‌ی دیگه از تمرین نیاز داریم.</div>';
  }

  const map = document.getElementById('masteryMap');
  const topics = Object.entries(data.mastery || {});
  if(topics.length === 0){
    map.innerHTML = '<div class="readiness-note">هنوز مبحثی تمرین نشده — بعد از اولین جلسه، نقشه‌ی تسلط اینجا شکل می‌گیره.</div>';
    return;
  }
  const avg = Math.round(topics.reduce((s, [, v]) => s + v, 0) / topics.length);
  const rows = topics.sort((a, b) => a[1] - b[1]).map(([topic, score]) => {
    const color = score < 60 ? 'var(--bad)' : score < 80 ? 'var(--warn)' : 'var(--good)';
    return `<div class="topic-row"><div class="topic-name">${KSafe.esc(topic)}</div><div class="topic-bar"><div class="topic-fill" style="width:${KSafe.pct(score)}%; background:${color}"></div></div><div class="topic-pct" style="color:${color}">${toFa(score)}٪</div></div>`;
  }).join('');
  map.innerHTML = `<div class="subject-block"><div class="subject-head"><div class="subject-name">${KSafe.esc(data.subject)}</div><div class="subject-pct">${toFa(avg)}٪</div></div>${rows}</div>`;
}

/* ---------- toast ---------- */
let toastTimer;
function showToast(text, ms){
  const t = document.getElementById('toast');
  document.getElementById('toastText').textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>t.classList.remove('show'), ms || 1800);
}

/* ---------- generic sheets/screens ---------- */
function closeSheet(id){ document.getElementById(id).classList.remove('open'); }
function openScreen(id){ document.getElementById(id).classList.add('open'); }
function closeScreen(id){ document.getElementById(id).classList.remove('open'); if(id==='examScreen') stopExamTimer(); }

/* ---------- question modal ---------- */
/* The modal opens first and holds the Cs loader while the question is being
   chosen, so the wait happens inside the card the user is looking at instead of
   behind a toast on an unchanged screen. */
function showQuestionLoading(caption){
  const modal = document.getElementById('qModal');
  document.getElementById('feedback').classList.remove('show');
  document.getElementById('answerArea').style.display = 'none';
  document.getElementById('confidenceArea').style.display = 'none';
  modal.querySelector('.qmeta').innerHTML = '&nbsp;';
  modal.querySelector('.qtext').textContent = '';
  document.getElementById('options').innerHTML =
    csLoaderHTML('is-md', caption || 'در حال انتخاب بهترین سوال برای تو…');
}
/* ---------- practice picker: subject + chapter. The smart default = the student's exam subject (or all of Konkur) and
   «پیشنهاد کاسپیر» for the chapter (the server picks the weakest / unpracticed one). Online only: it needs the real chapter list. */
const PICK_SMART = '';
let SESSION_SUBJECT = null, PICK_SUBJECT_NEXT = null;   /* only the picker scopes a session to one subject */
function renderPracticePicker(){
  const box = document.getElementById('practicePick'), subSel = document.getElementById('pickSubject'), chSel = document.getElementById('pickChapter');
  const D = window.CaspierData;
  if(!box || !subSel || !chSel || !D || D.mode !== 'online' || !Array.isArray(D.allTopics) || !D.allTopics.length){ if(box) box.hidden = true; return; }
  const names = D.subjects || {};
  if(!subSel.options.length){
    subSel.add(new Option('همه‌ی درس‌ها', ''));
    Object.keys(names).forEach((k) => subSel.add(new Option(names[k], k)));
    const goal = D.state && D.state.subject;                                   /* exam goal: a Persian subject name, or Konkur as a whole */
    const key = Object.keys(names).find((k) => names[k] === goal);
    subSel.value = key || '';
    subSel.addEventListener('change', () => fillChapters());
  }
  fillChapters();
  box.hidden = false;
  function fillChapters(){
    const keep = chSel.value;
    while(chSel.options.length) chSel.remove(0);
    chSel.add(new Option('پیشنهاد کاسپیر (هوشمند)', PICK_SMART));
    const grades = { 10: 'دهم', 11: 'یازدهم', 12: 'دوازدهم' };
    D.allTopics.filter((t) => !subSel.value || t.subject === subSel.value)
      .forEach((t) => chSel.add(new Option(t.title + (grades[t.grade] ? ' · ' + grades[t.grade] : ''), t.title)));
    chSel.value = [...chSel.options].some((o) => o.value === keep) ? keep : PICK_SMART;
  }
}
function startPickedSession(){
  const subSel = document.getElementById('pickSubject'), chSel = document.getElementById('pickChapter');
  PICK_SUBJECT_NEXT = subSel ? subSel.value || null : null;
  startSmartSession(chSel && chSel.value ? chSel.value : null);
}
function startSmartSession(topic, concept){
  window._qIndex = 1;
  window._sessionId = 'ses-' + Date.now().toString(36);
  window._sessionTopic = topic || null;
  window._sessionConcept = concept || null;
  SESSION_SUBJECT = PICK_SUBJECT_NEXT || null; PICK_SUBJECT_NEXT = null;
  window._sessionStats = { correct: 0, total: 0 };
  window._sessionTopics = {};
  document.getElementById('qModal').classList.add('open');
  showQuestionLoading('در حال انتخاب بهترین سوال برای تو…');
  loadNextQuestion();
}
window._qIndex = 1;
/* live getters so the settings hub can change them mid-session */
Object.defineProperty(window, 'SESSION_TOTAL', {get(){ return (window.CASPIER_SETTINGS && +window.CASPIER_SETTINGS.sessionLength) || 5; }});

let QUESTION_LOADING = null;            /* one request at a time: a double tap never starts a second question (or a second generation job) */
const FRESH_QUESTIONS_CAPTION = 'در حال ساختن سوال‌های تازه…';
async function loadNextQuestion(onReady){
  if(QUESTION_LOADING) return QUESTION_LOADING;
  QUESTION_LOADING = loadNextQuestionOnce(onReady).finally(() => { QUESTION_LOADING = null; });
  return QUESTION_LOADING;
}
async function loadNextQuestionOnce(onReady){
  beginThinking();
  /* a slow answer means the server is writing fresh questions for an empty chapter: say so instead of a frozen spinner */
  const slow = setTimeout(() => { const cap = document.querySelector('#options .cs-caption'); if(cap) cap.textContent = FRESH_QUESTIONS_CAPTION; }, 4000);
  try{
    const body = { name: USER_NAME };
    if(window._sessionTopic) body.topic = window._sessionTopic;
    if(window._sessionConcept) body.concept = window._sessionConcept;
    if(!window._sessionTopic && SESSION_SUBJECT) body.subject = SESSION_SUBJECT;
    body.sessionId = window._sessionId || null;
    const { questionId, question, why } = await api('/api/session/question', body);
    window._session = { questionId, question, why: why || null };
    if(window.ContextFabric) ContextFabric.set('question', {
      id: questionId, topic: question.topic, conceptTag: question.conceptTag, difficulty: question.difficulty
    }, { source: 'practice' });
    renderQuestion(question);
    if(onReady) onReady();
  }catch(err){
    showToast((err && err.userMessage) || 'سوال آماده نشد — دوباره امتحان کن', 2600);
    console.error(err);
    document.getElementById('options').innerHTML =
      '<div class="readiness-note">سوال آماده نشد. <b style="cursor:pointer;color:var(--accent)" data-on-click="showQuestionLoading();loadNextQuestion()">تلاش دوباره</b></div>';
  } finally {
    clearTimeout(slow);
    endThinking();
  }
}

function renderQuestion(q){
  document.querySelector('#qModal .qmeta').innerHTML =
    `${KSafe.esc(q.topic)} · <b>${q.difficulty === 'easy' ? 'ساده' : q.difficulty === 'hard' ? 'سخت' : 'متوسط'}</b><br>سوال <span id="qNum"></span> از ${toFa(SESSION_TOTAL)}`
    + whyHTML(window._session && window._session.why);
  /* the reason line spans the full sheet width, under the header, not squeezed beside the timer */
  (function(){ var m=document.getElementById('qModal'), w=m.querySelector('.qmeta .q-why'), old=m.querySelector('.modal-head + .q-why');
    if(old) old.remove(); if(w) m.querySelector('.modal-head').insertAdjacentElement('afterend', w); })();
  document.querySelector('#qModal .qtext').textContent = q.questionText;
  const optionsEl = document.getElementById('options');
  /* Option order is shuffled per question when the setting is on. The letter
     shown to the learner is re-lettered by POSITION, but data-letter keeps the
     ORIGINAL letter so grading against the backend stays correct — mixing
     those two up would mark right answers wrong. */
  const LETTERS = ['الف', 'ب', 'ج', 'د'];                 /* the Konkur lettering, the same as the server and the bot */
  let opts = q.options.slice();
  if(OPT('shuffleOptions')){
    for(let i = opts.length - 1; i > 0; i--){
      const j = Math.floor(Math.random() * (i + 1));
      const t = opts[i]; opts[i] = opts[j]; opts[j] = t;
    }
  }
  optionsEl.innerHTML = opts.map((o, i) =>
    `<div class="opt" data-letter="${KSafe.esc(o.letter)}" data-on-click="pick(this)"><div class="opt-letter">${KSafe.esc(OPT('shuffleOptions') ? (LETTERS[i] || o.letter) : o.letter)}</div>${KSafe.esc(o.text)}</div>`
  ).join('');
  resetQuestionUI();
  updateQMeta();
  window._qShownAt = Date.now(); window._hintUsed = false;
  startQTimer();
  if(OPT('hintsFirst')) armHintFirst(q);
}

/* ---------- study-option helpers ----------
   OPT() is the single read point for every study setting, so a missing key
   falls back to the documented default instead of undefined. */
function OPT(k){
  const S = window.CASPIER_SETTINGS || {};
  return S[k];
}

/* per-question timer — wall-clock based, so a throttled tab cannot lose time */
let _qTimer = { start: 0, tick: 0 };
function startQTimer(){
  clearInterval(_qTimer.tick); _qTimer.tick = 0;
  const el = document.getElementById('qTimer');
  if(!el) return;
  if(!OPT('showTimer')){ el.style.display = 'none'; return; }
  el.style.display = '';
  _qTimer.start = Date.now();
  const paint = () => {
    const s = Math.floor((Date.now() - _qTimer.start) / 1000);
    el.textContent = toFa(String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'));
  };
  paint();
  _qTimer.tick = setInterval(paint, 1000);
}
function stopQTimer(){
  clearInterval(_qTimer.tick); _qTimer.tick = 0;
  return _qTimer.start ? Date.now() - _qTimer.start : 0;
}

/* hints-first: one nudge derived from the question itself, no invented facts */
function armHintFirst(q){
  const el = document.getElementById('hintBox');
  if(!el) return;
  el.style.display = 'block';
  el.innerHTML = '<button type="button" class="hint-btn" data-on-click="showHint()">یک راهنمای کوچک بده</button>';
  window._hintText = 'به مبحث «' + q.topic + '» فکر کن و اول گزینه‌هایی را حذف کن که با تعریف پایه‌ی آن نمی‌خوانند.';
}
function showHint(){
  const el = document.getElementById('hintBox');
  if(el) el.innerHTML = '<div class="hint-text">' + KSafe.esc(window._hintText || '') + '</div>';
  window._hintUsed = true;
}

function openQuestion(){
  document.getElementById('qModal').classList.add('open');
  if(!window._session.question){ showQuestionLoading(); loadNextQuestion(); }
}
function closeQuestion(){
  document.getElementById('qModal').classList.remove('open');
  resetQuestionUI();
  window._qIndex = 1;
  updateQMeta();
}
function resetQuestionUI(){
  document.getElementById('feedback').classList.remove('show');
  document.getElementById('answerArea').style.display='block';
  document.getElementById('confidenceArea').style.display='none';
  document.getElementById('submitBtn').disabled = true;
  document.querySelectorAll('#confChips .chip').forEach(c=>c.classList.remove('active'));
  document.querySelectorAll('#mistakeCats .action-chip').forEach(c=>c.classList.remove('selected'));
  document.querySelectorAll('#options .opt').forEach(o=>{
    o.classList.remove('selected','correct','incorrect');
  });
  window._picked = null; window._confidence = null;
}
function updateQMeta(){
  const el = document.getElementById('qNum');
  if(el) el.textContent = toFa(window._qIndex);
  document.getElementById('qProgFill').style.width = Math.round((window._qIndex/SESSION_TOTAL)*100) + '%';
}
function pick(el){
  document.querySelectorAll('#options .opt').forEach(o => o.classList.remove('selected'));
  el.classList.add('selected');
  window._picked = {el, letter: el.dataset.letter};
  document.getElementById('submitBtn').disabled = false;
}
function askConfidence(){
  if(!window._picked) return;
  /* optional per settings — skipping it goes straight to grading with no label */
  if(window.CASPIER_SETTINGS && window.CASPIER_SETTINGS.askConfidence === false){ window._confidence = null; document.getElementById('answerArea').style.display = 'none'; submitAnswer(); return; }
  document.getElementById('answerArea').style.display = 'none';
  document.getElementById('confidenceArea').style.display = 'block';
}
function pickConfidence(el, label){
  document.querySelectorAll('#confChips .chip').forEach(c=>c.classList.remove('active'));
  el.classList.add('active');
  window._confidence = label;
  submitAnswer();
}

async function submitAnswer(){
  const { questionId } = window._session;
  const p = window._picked;
  const conf = document.getElementById('confidenceArea');
  const confKeep = conf.innerHTML;
  conf.innerHTML = csLoaderHTML('is-md', 'در حال تحلیل پاسخ و مقایسه با الگوهای قبلی تو…');
  beginThinking();
  try{
    const data = await api('/api/session/answer', {
      questionId,
      pickedLetter: p.letter,
      confidence: window._confidence,
      elapsedMs: window._qShownAt ? Date.now() - window._qShownAt : null,
      hintsUsed: !!window._hintUsed,
      sessionId: window._sessionId || null
    });
    window._session.lastResult = data;
    if(window.ContextFabric) ContextFabric.set('lastAnswer', {
      questionId, bankId: data.bankId, topic: data.topic, conceptTag: data.conceptTag,
      correct: data.correct, pickedLetter: p.letter, correctLetter: data.correctLetter,
      confidence: window._confidence || 'think', mistakeKind: data.mistakeKind || null
    }, { source: 'practice' });
    revealResult(data);
  }catch(err){
    if(window.CaspierStore && CaspierStore.syncQueue && (!navigator.onLine || (err && (!err.status || err.status >= 500)))){
      const queued = CaspierStore.syncQueue.enqueue('/api/session/answer', {
        questionId, pickedLetter: p.letter, confidence: window._confidence,
        elapsedMs: window._qShownAt ? Date.now() - window._qShownAt : null,
        hintsUsed: !!window._hintUsed, sessionId: window._sessionId || null
      });
      if (queued && queued.ok) {
        showToast(queued.persisted ? 'پاسخ روی همین دستگاه ذخیره شد و پس از وصل شدن ارسال می‌شه' : 'پاسخ تا وقتی این برگه بازه نگه داشته شد؛ اتصال که برگشت ارسال می‌شه', 3000);
        if (navigator.onLine) setTimeout(function () {
          if (window.CaspierStore && CaspierStore.syncQueue) CaspierStore.syncQueue.flush(function (path, payload) {
            return api(path, payload).then(function () { return true; }, function () { return false; });
          });
        }, 2500);
      } else {
        showToast('پاسخ ارسال نشد و در صف هم جا نشد؛ لطفاً بعد از وصل شدن دوباره امتحان کن', 3400);
      }
    } else {
      showToast((err && err.userMessage) || 'ارزیابی پاسخ ممکن نشد', 2400);
    }
    console.error(err);
  } finally {
    conf.innerHTML = confKeep;
    endThinking();
  }
}

function revealResult(data){
  document.getElementById('confidenceArea').style.display = 'none';
  document.querySelectorAll('#options .opt').forEach(o=>o.onclick=null);
  const p = window._picked;
  const correctEl = document.querySelector(`#options [data-letter="${KSafe.cssEsc(data.correctLetter)}"]`);
  if(!data.correct){ p.el.classList.add('incorrect'); correctEl.classList.add('correct'); }
  else { p.el.classList.add('correct'); }

  pingAmbient(data.correct ? 'correct' : 'wrong');
  try{ if(window.CaspierChat){ var stk = data.adaptive && data.adaptive.streak; CaspierChat.react(data.correct ? (stk >= 3 ? 'streak' : 'correct') : 'wrong'); } }catch(e){}

  document.querySelector('#feedback .result-tag').className = 'result-tag ' + (data.correct ? 'right' : 'wrong');
  document.querySelector('#feedback .result-tag').textContent = data.correct ? '✓ درست' : '✕ نادرست';

  /* worked solution, one step at a time (modules/step-reveal.js); plain text for questions without steps */
  const fbr = document.getElementById('fbReasoning');
  if(window.StepReveal) StepReveal.mount(fbr, data.solution, data.reasoning); else fbr.textContent = data.reasoning;
  document.getElementById('fbTempting').textContent = data.whyTempting;
  var extraTips = [];
  if(data.insight) extraTips.push(data.insight);
  if(data.trapTip && data.trapTip.tip) extraTips.push('دام تستی (' + data.trapTip.fa + '): ' + data.trapTip.tip);
  if(data.prereqTip) extraTips.push(data.prereqTip);
  document.getElementById('confNote').textContent = extraTips.join(' • ');
  renderDiagnosis(data.diagnosis);
  renderAdaptive(data.adaptive);

  document.getElementById('nextBtn').textContent = (window._qIndex >= SESSION_TOTAL) ? 'پایان و مشاهده‌ی خلاصه' : 'سوال بعدی';

  const msSpent = stopQTimer();
  const hb = document.getElementById('hintBox'); if(hb) hb.style.display = 'none';

  /* revealDelay: hold the explanation back so the learner commits first.
     The mark on the option is shown immediately — only the reasoning waits. */
  const delay = Number(OPT('revealDelay')) || 0;
  const showFb = () => {
    document.getElementById('feedback').classList.add('show');
    if(OPT('showTimer') && msSpent){
      const m = document.querySelector('#feedback .result-tag');
      if(m) m.textContent += '  ·  ' + toFa((msSpent / 1000).toFixed(0)) + ' ثانیه';
    }
    /* autoAdvance moves on by itself, but never past the last question and
       never while the learner is reading a delayed explanation. */
    if(OPT('autoAdvance') && window._qIndex < SESSION_TOTAL){
      clearTimeout(window._autoAdv);
      window._autoAdv = setTimeout(() => {
        if(document.getElementById('feedback').classList.contains('show')) nextQuestion();
      }, 4200);
    }
  };
  if(delay > 0){
    const fb = document.getElementById('feedback');
    fb.classList.add('show');
    const keep = fb.innerHTML;
    fb.innerHTML = '<div class="reveal-wait">' + toFa(delay / 1000) + ' ثانیه فکر کن — بعد توضیح می‌آید</div>';
    setTimeout(() => { fb.innerHTML = keep; showFb(); }, delay);
  } else showFb();

  buzz(data.correct ? 'ok' : 'no');

  window._sessionStats = window._sessionStats || { correct: 0, total: 0 };
  window._sessionStats.total++;
  if(data.correct) window._sessionStats.correct++;
  window._sessionTopics = window._sessionTopics || {};
  const t = window._session.question?.topic;
  if(t){
    window._sessionTopics[t] = window._sessionTopics[t] || { correct: 0, total: 0 };
    window._sessionTopics[t].total++;
    if(data.correct) window._sessionTopics[t].correct++;
  }
}
function selCat(el){
  document.querySelectorAll('#mistakeCats .action-chip').forEach(c=>c.classList.remove('selected'));
  el.classList.add('selected');
  const conceptTag = window._session.question && window._session.question.conceptTag;
  if(conceptTag){
    api('/api/session/correct-mistake', { conceptTag, category: el.textContent.trim() }).catch(err => console.error(err));
  }
}
function nextQuestion(){
  if(window._qIndex >= SESSION_TOTAL){
    closeQuestion();
    renderSessionSummary();
    document.getElementById('summaryModal').classList.add('open');
    loadHome();
    return;
  }
  window._qIndex++;
  showQuestionLoading('در حال آماده‌سازی سوال بعدی…');
  loadNextQuestion();
}

function renderSessionSummary(){
  const s = window._sessionStats || { correct: 0, total: 0 };
  const pct = s.total ? Math.round((s.correct / s.total) * 100) : 0;
  document.getElementById('summaryCount').textContent = toFa(s.total);
  document.getElementById('summaryAccuracy').textContent = toFa(pct) + '٪';

  const overallDelta = (HOME && HOME.stats.accuracy !== null && s.total)
    ? `${s.correct}/${s.total} این جلسه`
    : '—';
  document.getElementById('summaryDelta').textContent = overallDelta;

  const topics = window._sessionTopics || {};
  const improved = Object.entries(topics).filter(([,v]) => v.correct === v.total).map(([k]) => k);
  const needsWork = Object.entries(topics).filter(([,v]) => v.correct < v.total).map(([k]) => k);
  document.getElementById('summaryImproved').textContent = improved.length ? improved.join('، ') : 'هنوز مشخص نیست';
  document.getElementById('summaryNeedsWork').textContent = needsWork.length ? needsWork.join('، ') : 'موردی ثبت نشد — عالی بود';

  const insightEl = document.getElementById('summaryInsight');
  if(pct >= 80){ insightEl.textContent = 'جلسه‌ی خوبی بود. یه مرور کوتاه فردا کمک می‌کنه این مطلب یادت بمونه.'; pingAmbient('success'); }
  else if(needsWork.length) insightEl.textContent = `روی «${needsWork[0]}» هنوز جای کار هست — می‌تونی از آزمایشگاه اشتباهات دقیق‌تر پیگیریش کنی.`;
  else { insightEl.textContent = 'جلسه ثبت شد. با ادامه‌ی تمرین، الگوهای دقیق‌تری برات پیدا می‌کنیم.'; pingAmbient('success'); }
}

/* ---------- coach ---------- */
/* CONTRACT (V6): `html` must be built ONLY from literals + KSafe.esc()/escape-first md()/CaspierBrainUI html.
   Nothing user-, storage- or model-derived may reach here unescaped. */
function appendCoachMessage(html){
  document.getElementById('coachMessages').insertAdjacentHTML('beforeend', html);
  const box = document.getElementById('coachMessages');
  const fresh = box.lastElementChild;
  if(fresh && !REDUCED) fresh.classList.add('msg-enter-once');
  box.scrollTop = box.scrollHeight;
  try{ if(window.CaspierChat) CaspierChat.afterAppend(fresh); }catch(e){}     /* the character reacts to every message */
}
function showCoachThinking(){
  try{ if(window.CaspierChat) CaspierChat.think(); }catch(e){}
  appendCoachMessage('<div class="coach-thinking" id="coachThinkingRow"><div class="cs-loader is-sm" role="img" aria-label="کاسپیر در حال فکر کردن است">' + csArt() + '</div><span class="ct-thinking-status" role="status" aria-label="Thinking"><span class="ct-thinking-emoji" aria-hidden="true">🤔</span><span dir="ltr">Thinking</span><span class="ct-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span></span></div>');
}
/* a small caption next to the thinking mark, only when the answer is taking a network trip (it fades in after ~0.5 s, so quick answers never flash it) */
function setCoachThinkingNote(msg){
  const row = document.getElementById('coachThinkingRow');
  if(!row || row.querySelector('.ct-note')) return;
  const n = document.createElement('span'); n.className = 'ct-note'; n.textContent = msg; row.appendChild(n);
  try{ if(window.CaspierChat && /اینترنت/.test(String(msg))) CaspierChat.search(); }catch(e){}
}
function hideCoachThinking(){
  const el = document.getElementById('coachThinkingRow');
  if(el) el.remove();
}

window._coachActions = [];
function runCoachAction(i){
  const a = window._coachActions[i | 0];
  if(a === 'ادامه‌ی همان گفتگو' && coachGreetPrev){ openCoachThread(coachGreetPrev); return; }
  if(typeof a === 'string' && a) askCoach('ask', a);
}
/* the trace is the honesty mechanism: it shows the signals that produced the
   reply, so nothing has to be taken on faith */
let TRACE_SEQ = 0;
function traceHTML(trace, engine){
  return '';  /* v12: the agent never shows how it understood or reasoned */
  /* the settings hub can hide the trace entirely */
  if(window.CASPIER_SETTINGS && window.CASPIER_SETTINGS.aiTrace === false) return '';
  if(!trace || !trace.length || !(window.CASPIER_SETTINGS && CASPIER_SETTINGS.aiTrace)) return '';
  const id = 'tr' + (++TRACE_SEQ);
  const rows = trace.map(r => `<div class="trace-row"><b>${KSafe.esc(r.k)}</b><span>${KSafe.esc(String(r.v))}</span></div>`).join('');
  const label = engine === 'turbo' ? 'مدل توربو (WebGPU)' : engine === 'agent' ? 'عامل کاسپیر — ابزارهای واقعی' : 'موتور محلی — بدون اینترنت';
  return `<div class="msg-trace">`
    + `<button type="button" class="trace-toggle" data-act="trace-toggle">`
    + `<span class="trace-dot"></span>${KSafe.esc(label)} · چرا این جواب؟</button>`
    + `<div class="trace-body" id="${id}">${rows}</div></div>`;
}
/* ---------- phase 2: diagnosis -> real next action ---------- */
function renderDiagnosis(d){
  const block = document.getElementById('fbDiagBlock');
  if(!block) return;
  if(!d){ block.hidden = true; return; }
  block.hidden = false;
  document.getElementById('fbDiagnosis').textContent = d.labelFa + ' — ' + d.evidence.join('؛ ') + '. ' + d.nextFa;
  const btn = document.getElementById('fbNextBtn');
  btn.hidden = d.next.kind === 'advance';
  btn.onclick = () => {
    /* micro-practice / reassess = a short session pinned to that concept */
    startSmartSession(d.next.topic, d.next.concept);
  };
}

/* ---------- adaptive layer UI (adaptive-engine@0.1.0) ----------
   Every surface below renders fields the engine returned for THIS learner;
   when a field is missing the surface says so or stays hidden. */
const AD_STATUS_FA = { suspected: 'احتمالی', active: 'تکرارشونده', confirmed: 'تأییدشده', resolving: 'در حال رفع', resolved: 'رفع‌شده' };
function hedge(c){ return c >= 0.8 ? 'به احتمال زیاد' : c >= 0.5 ? 'احتمالاً' : 'شاید'; }
function whyHTML(why){
  if(!why || !why.reasons || !why.reasons.length) return '';
  const fb = !!why.fallback;
  const chip = fb ? '<span class="ad-chip is-fallback">حالت پشتیبان</span>' : (why.strategyFa ? `<span class="ad-chip">${KSafe.esc(why.strategyFa)}</span>` : '');
  const meta = fb ? 'موتور تطبیقی این بار در دسترس نبود؛ انتخاب با رتبه‌بندی قبلی انجام شد.'
    : (why.candidateCount ? toFa(why.candidateCount) + ' سؤال سنجیده شد' : '')
      + (window.CASPIER_SETTINGS && CASPIER_SETTINGS.aiTrace && why.decisionId ? ' · ' + KSafe.esc(why.decisionId) + ' · ' + KSafe.esc(why.engine || '') : '');
  return `<details class="q-why"><summary>${chip}<span>چرا این سؤال؟</span></summary><div class="ad-why-body">`
    + why.reasons.map(r => `<p>${KSafe.esc(r)}</p>`).join('') + (meta ? `<div class="ad-why-meta">${meta}</div>` : '') + '</div></details>';
}
function pathPhases(P){
  const st = P.steps, und = st.filter(s => s.kind === 'understand'), pr = st.filter(s => ['similar','transfer','prerequisite'].includes(s.kind)), ver = st.filter(s => s.kind === 'verify');
  const frac = a => a.length ? a.filter(s => s.done).length / a.length : 1;
  const phases = [
    { label: 'فهم', p: frac(und) },
    { label: 'تمرین' + (pr.length ? ' ' + toFa(pr.filter(s => s.done).length) + '/' + toFa(pr.length) : ''), p: frac(pr), bad: pr.some(s => s.done && s.ok === false) },
    { label: 'تأیید', p: frac(ver), bad: ver.some(s => s.done && s.ok === false) }
  ];
  const now = phases.findIndex(x => x.p < 1);
  return phases.map((x, i) => `<div class="ad-step${x.p >= 1 ? ' is-done' : ''}${i === now ? ' is-now' : ''}${x.bad ? ' is-bad' : ''}" style="--p:${KSafe.pct(Math.round(KSafe.num(x.p, 0, 1, 0) * 100))}%">${KSafe.esc(x.label)}</div>`).join('');
}
function renderAdaptive(ad){
  const box = document.getElementById('fbAdaptive');
  if(!box) return;
  const legacy = document.getElementById('fbDiagBlock');
  if(!ad || ad.error){ box.hidden = true; return; }      /* engine failed or absent: the legacy diagnosis stays visible */
  if(legacy) legacy.hidden = true;
  box.hidden = false;
  const ok = ad.category === 'correct' || ad.category === 'lucky_guess';
  const m = ad.mastery;
  const mLine = m ? `<span class="ad-mastery">تسلط «${KSafe.esc(m.concept)}» از ${toFa(Math.round(m.from * 100))}٪ به ${toFa(Math.round(m.to * 100))}٪ رسید (${toFa(m.n)} پاسخ)</span>` : '';
  document.getElementById('adCat').innerHTML = ok
    ? `<b>${KSafe.esc(ad.categoryFa)}</b>${mLine}`
    : `<span class="ad-hedge">${hedge(ad.categoryConfidence)}</span><b>${KSafe.esc(ad.categoryFa)}</b>${mLine}`
      + (ad.evidenceText && ad.evidenceText.length ? `<ul class="ad-ev">${ad.evidenceText.map(e => `<li>${KSafe.esc(e)}</li>`).join('')}</ul>` : '');
  const mis = document.getElementById('adMis');
  const ms = (ad.misconceptions || []).filter(x => x.dir === 'up' || Math.abs(x.to - x.from) >= 0.03);
  if(ms.length){
    mis.hidden = false;
    mis.innerHTML = ms.slice(0, 2).map(x => {
      const note = x.dir === 'up'
        ? (x.status === 'suspected' ? 'یک نشانه است، هنوز الگو نیست' : toFa(x.evidence) + ' شاهد مستقل')
        : 'این پاسخ شاهدی علیه آن بود';
      return `<div class="ad-mis-row"><span class="ad-pill" data-s="${KSafe.esc(x.status)}">${KSafe.esc(AD_STATUS_FA[x.status] || x.status)}</span><span>${KSafe.esc(x.description)}</span></div>`
        + `<div class="ad-mis-row ad-mastery"><span class="ad-meter" style="color:${x.dir === 'up' ? 'var(--bad)' : 'var(--good)'}"><i style="width:${KSafe.pct(Math.round(KSafe.num(x.to, 0, 1, 0) * 100))}%"></i></span>${KSafe.esc(note)}</div>`;
    }).join('');
  } else mis.hidden = true;
  const path = document.getElementById('adPath');
  const P = ad.pathway;
  if(P && P.status === 'active'){
    path.hidden = false;
    path.innerHTML = `<div class="fb-label" style="margin:0">مسیر جبران «${KSafe.esc(P.concept)}»</div><div class="ad-steps">${pathPhases(P)}</div>`
      + `<button type="button" class="action-chip ad-path-cta" id="adPathGo">ادامه‌ی مسیر</button>`;
    const topic = (window.CaspierData && CaspierData.bank.find(q => q.conceptTag === P.concept) || {}).topic || null;
    document.getElementById('adPathGo').onclick = () => { startSmartSession(topic, null); };
    const isNew = !window._adLastPath || window._adLastPath !== P.id;
    window._adLastPath = P.id;
    if(isNew && window.CaspierIsland) CaspierIsland.flash('path', 'مسیر جبران ساخته شد', '«' + P.concept + '» · ' + toFa(P.steps.length) + ' گام');
  } else if(P && (P.status === 'completed' || P.status === 'needs_more') && ad.pathwayStep && ad.pathwayStep.step === 'verify'){
    path.hidden = false;
    path.innerHTML = `<div class="fb-label" style="margin:0">مسیر جبران «${KSafe.esc(P.concept)}»</div><div class="ad-steps">${pathPhases(P)}</div>`
      + `<div class="ad-note">${P.status === 'completed' ? 'سنجش دوباره درست بود؛ این مفهوم برای مرور فاصله‌دار زمان‌بندی می‌شود.' : 'سنجش دوباره هنوز غلط بود؛ مسیر تازه‌ای از پایه ساخته می‌شود.'}</div>`;
    if(window.CaspierIsland) CaspierIsland.flash(P.status === 'completed' ? 'success' : 'path', P.status === 'completed' ? 'مسیر کامل شد' : 'یک دور دیگر لازم است', '«' + P.concept + '»');
  } else path.hidden = true;
}
async function loadAdaptiveState(){
  const g = document.getElementById('adGraph'), d = document.getElementById('adDna');
  if(!g || !d) return;
  try{
    const st = await api('/api/adaptive/state', {});
    renderConceptGraph(st.graph); renderDna(st.profile);
  }catch(err){
    console.error(err);
    g.innerHTML = '<div class="ad-note">موتور تطبیقی در دسترس نیست؛ نقشه‌ی مفهومی نمایش داده نمی‌شود.</div>'; d.innerHTML = '';
  }
}
function renderConceptGraph(topics){
  const g = document.getElementById('adGraph');
  const live = topics.filter(t => t.concepts.some(c => c.evidence));
  if(!live.length){ g.innerHTML = '<div class="ad-note">بعد از اولین پاسخ‌هایت، مفهوم‌ها، پیش‌نیازها و بدفهمی‌ها اینجا شکل می‌گیرند.</div>'; return; }
  const rank = t => (t.concepts.some(c => c.misconceptions.some(m => m.status !== 'resolved')) ? 0 : 1) + (t.concepts.some(c => c.evidence) ? 0 : 2);
  topics = topics.slice().sort((a, b) => rank(a) - rank(b) || (a.liveMastery ?? 101) - (b.liveMastery ?? 101));
  const untouched = topics.filter(t => !t.concepts.some(c => c.evidence));
  topics = topics.filter(t => t.concepts.some(c => c.evidence));
  g.innerHTML = topics.map((t, ti) => {
    const ids = new Set(t.concepts.map(c => c.id));
    const depth = {}; const dOf = c => { if(depth[c.id] != null) return depth[c.id]; const ps = c.prerequisites.filter(p => ids.has(p)); depth[c.id] = 0; depth[c.id] = ps.length ? 1 + Math.max(...ps.map(p => dOf(t.concepts.find(x => x.id === p)))) : 0; return depth[c.id]; };
    t.concepts.forEach(dOf);
    const cs = t.concepts.slice().sort((a, b) => depth[a.id] - depth[b.id]);
    const open = t.concepts.some(c => c.misconceptions.some(m => m.status !== 'resolved')) || (ti === 0);
    const rows = cs.map(c => {
      const color = c.mastery == null ? 'var(--text-faint)' : c.mastery < 55 ? 'var(--bad)' : c.mastery < 75 ? 'var(--warn)' : 'var(--good)';
      const bar = c.mastery == null ? '<div class="ad-c-none">بدون پاسخ</div>'
        : `<div class="ad-c-bar" style="color:${color}"><u style="inset-inline-start:${KSafe.pct(KSafe.num(c.mastery, 0, 100, 0) - KSafe.num(c.uncertainty, 0, 100, 0))}%; width:${KSafe.pct(2 * KSafe.num(c.uncertainty, 0, 100, 0))}%"></u><i style="width:${KSafe.pct(c.mastery)}%; background:${color}"></i></div>`;
      const pct = c.mastery == null ? '' : `<bdi>${toFa(c.mastery)}٪</bdi> · <bdi>${toFa(c.evidence)} پاسخ</bdi>`;
      const pre = c.prerequisites.filter(p => !ids.has(p));
      const mis = c.misconceptions.map(m => `<span class="ad-pill" data-s="${KSafe.esc(m.status)}" title="${KSafe.esc(AD_STATUS_FA[m.status])} · ${toFa(m.evidence)} شاهد">${KSafe.esc(m.description)}</span>`).join('');
      return `<div class="ad-c" data-d="${KSafe.num(Math.min(2, depth[c.id]), 0, 2, 0)}" style="--d:${KSafe.num(Math.min(2, depth[c.id]), 0, 2, 0)}"><div class="ad-c-name"><span>${KSafe.esc(c.id)}</span></div>${bar}<div class="ad-c-pct">${pct}</div>`
        + (pre.length ? `<div class="ad-c-pre">پایه از مبحث دیگر: ${pre.map(KSafe.esc).join('، ')}</div>` : '')
        + (mis ? `<div class="ad-c-mis">${mis}</div>` : '') + '</div>';
    }).join('');
    const flag = t.concepts.some(c => c.misconceptions.some(m => m.status === 'active' || m.status === 'confirmed'));
    const head = t.liveMastery != null ? toFa(t.liveMastery) + '٪' : 'بدون پاسخ';
    return `<details class="ad-topic"${open ? ' open' : ''}><summary>${flag ? '<span class="ad-topic-flag" aria-label="بدفهمی فعال"></span>' : ''}<span class="ad-topic-name">${KSafe.esc(t.topic)}</span><span class="ad-topic-pct">${head}</span></summary><div class="ad-concepts">${rows}</div></details>`;
  }).join('') + (untouched.length ? `<div class="ad-note">هنوز بدون پاسخ: ${untouched.map(t => KSafe.esc(t.topic)).join('، ')}</div>` : '');
}
function renderDna(p){
  const d = document.getElementById('adDna');
  if(!p) { d.innerHTML = ''; return; }
  if(!p.ready){ d.innerHTML = `<div class="ad-note">الگوها فقط از پاسخ‌های خودت ساخته می‌شوند. ${toFa(p.need)} پاسخ دیگر لازم است تا اولین الگو قابل اتکا شود.</div>`; return; }
  if(!p.items.length){ d.innerHTML = `<div class="ad-note">${toFa(p.attempts)} پاسخ ثبت شده، ولی هنوز الگوی معناداری بیرون نیامده.</div>`; return; }
  const K = { strength: '+', weakness: '−', pattern: '~' };
  /* KSafe.clean does NOT strip quotes, so kind is an allowlist, never interpolated raw */
  const DNA_KIND = k => { const v = KSafe.id(k); return (v === 'strength' || v === 'weakness' || v === 'pattern') ? v : 'pattern'; };
  d.innerHTML = '<div class="ad-dna">' + p.items.map(x => `<div class="ad-dna-item"><div class="ad-dna-k" data-k="${DNA_KIND(x.kind)}" aria-hidden="true">${K[DNA_KIND(x.kind)]}</div><div class="ad-dna-t">${KSafe.esc(x.text)}</div><div class="ad-dna-e">شواهد: ${toFa(x.evidence)}</div></div>`).join('')
    + (p.practice.length ? `<div class="fb-label" style="margin:6px 0 0">تمرین مناسب تو</div><div class="ad-dna-practice">${p.practice.map(x => `<span class="action-chip" style="cursor:default">${KSafe.esc(x)}</span>`).join('')}</div>` : '')
    + `<div class="ad-dna-e">از ${toFa(p.attempts)} پاسخ خودت در همین دستگاه</div></div>`;
}

/* The agent can only touch the UI through this adapter: an explicit allowlist. */
const AGENT_VIEWS = ['home', 'practice', 'coach', 'progress', 'profile', 'mistakeLab', 'exam'];
Object.defineProperty(window, 'AgentEnv', { writable: false, configurable: false, enumerable: true, value: Object.freeze({
  ui: Object.freeze({
    navigate(view){
      if(!AGENT_VIEWS.includes(view)) throw Object.assign(new Error('unknown view'), { code: 'INVALID' });
      document.querySelectorAll('.screen-overlay.open').forEach(o => o.classList.remove('open'));
      if(view === 'mistakeLab'){ openMistakeLab(); window._agentView = view; return { opened: view }; }
      if(view === 'exam'){ tryExamSim(); window._agentView = view; return { opened: view }; }
      goto(view); window._agentView = view; return { opened: view };
    },
    current(){ return window._agentView || (document.body.dataset.view); },
    startPractice(topic, concept){ startSmartSession(topic || null, concept || null); return { started: true, topic: topic || null, concept: concept || null }; },
    practiceOpen(){ const m = document.getElementById('qModal'); return !!(m && m.classList.contains('open')); }
  })
}) });
/* Agent is sealed at the end of agent.js (v10 V5); nothing to do here. */
function agentTraceRows(res){
  return res.steps.map(s => ({ k: (s.ok ? '✓ ' : '✕ ') + s.tool, v: (s.ok ? JSON.stringify(s.output || {}) : s.error) + ' · ' + toFa(s.ms) + 'ms' }))
    .concat([{ k: 'وضعیت عامل', v: res.status + ' · ' + toFa(res.steps.length) + ' گام' }]);
}

async function askCoach(mode, userVisibleMessage, rawMessage){
  if(userVisibleMessage){
    appendCoachMessage(`<div class="msg msg-user">${KSafe.esc(userVisibleMessage)}</div>`);
    if(window.CaspierMemory) CaspierMemory.add('u', userVisibleMessage);          /* v13.1: the thread + long-term facts */
  }
  beginThinking();
  if(window.caspierPresence) caspierPresence('think');
  showCoachThinking();
  try{
    const text = rawMessage || userVisibleMessage;
    let reply, actions, trace = null, engine = 'demo', srcBadge = '';

    /* free text goes to the on-device reasoning engine; the curated chips keep
       using the demo backend because they carry hand-written content */
    const selfQ = !!(mode === 'ask' && text && window.CaspierMemory && CaspierMemory.isSelfAnalysisQ(text));
    const agentRes = (!selfQ && mode === 'ask' && text && window.Agent) ? await Agent.run(text) : null;
    let tipsAfter = false;

    /* v13.1 router. Every local engine below can say "I am not sure" (brain: kind 'suggest'/'fallback', reasoning: weak, local-ai: unknown);
       then — and only then — the question text (nothing else) is asked ONCE on the web: LLM / Wikipedia, labelled «از اینترنت». If the web
       is off, offline or fails, the local answer is shown with an honest one-line note, exactly as before. */
    let web;                                  /* undefined = not asked yet · null = unavailable · {ok…} = result */
    const askWeb = async () => {
      if(web !== undefined) return web;
      web = null;
      if(window.Agent && Agent.askOnline){
        setCoachThinkingNote('از اینترنت می‌پرسم…');
        web = await Agent.askOnline(text, window.CaspierMemory ? CaspierMemory.forModel() : undefined).catch(() => null);
      }
      return web;
    };
    const useWeb = w => {
      if(!(w && w.ok)) return false;
      reply = w.text; trace = null; engine = 'online'; srcBadge = w.label; actions = coachFollowUps('unknown');
      return true;
    };
    const webNote = () => (web && web.note) ? '\n\n' + web.note : '';
    let handled = false;

    /* ONLINE build: the on-device agent only runs app ACTIONS (timer, dark mode, open a screen, start practice …). Everything else is
       answered by the server — the mode chips from this student's real data, typed questions by Gemini with a summary of the real
       progress (weak topics, recent mistakes) and within the daily limits. Errors (quota, region, key) come back as Persian sentences. */
    if(window.CaspierData && CaspierData.mode === 'online'){
      if(agentRes){ reply = agentRes.text; engine = 'agent'; actions = timerFollow(agentRes); }
      else {
        try{
          const mm = window.CaspierMemory && CaspierMemory.forModel ? CaspierMemory.forModel() : null;
          const data = await api('/api/coach', { mode, message: mode === 'ask' ? (text || '') : '', history: (mm && mm.history) || [] });
          reply = data.reply; actions = data.actions || [];
          engine = data.source === 'gemini' ? 'online' : 'server';
          if(data.source === 'gemini') srcBadge = 'از اینترنت · هوش مصنوعی';
        }catch(err){
          console.error(err);
          try{ if(window.CaspierChat) CaspierChat.error(); }catch(e){}
          reply = (err && err.userMessage) || 'الان نمی‌تونم جواب بدم، یه لحظه دیگه دوباره امتحان کن.'; actions = [];
        }
      }
      handled = true;
    }

    if(!handled && agentRes){
      /* phase 2: action requests («برو به…», «از همین مبحث سؤال بده», «مرور») run
         through the bounded agent and really happen; the trace lists each tool call */
      /* a web_lookup/web_compare that found nothing is not an answer: give the LLM the question before showing «پیدا نکردم» */
      const emptyWeb = /نتیجه‌ی قابل‌اعتمادی پیدا نکردم|نتیجه‌ای پیدا نشد/.test(String(agentRes.text || ''));
      if(emptyWeb && mode === 'ask' && text && useWeb(await askWeb())){ /* the web knew */ }
      else { reply = agentRes.text; engine = 'agent'; actions = timerFollow(agentRes); }
      handled = true;
    }
    /* «ساده‌تر بگو» / «یه مثال بزن» right after an online answer continue THAT answer */
    /* «رفتار من رو تحلیل کن»: a deterministic analysis of the student's REAL attempt log (every line carries its n) */
    if(!handled && selfQ){
      reply = CaspierMemory.report(); engine = 'local';
      actions = ['برنامه بریز', 'ضعیف‌ترین مبحثم رو کار کن', 'اشتباهاتم رو نشون بده'];
      tipsAfter = CaspierMemory.analyze().ready; handled = true;
    }
    if(!handled && mode === 'ask' && text && window.Agent && Agent.isWebFollowUp && Agent.isWebFollowUp(text)){
      handled = useWeb(await askWeb());
    }
    if(!handled && mode === 'ask' && text && window.CaspierReasoning && CaspierReasoning.canHandle(text)){
      const out = CaspierReasoning.answer(text);
      if(out.weak && useWeb(await askWeb())){ /* the web knew */ }
      else { reply = out.text + (out.weak ? webNote() : ''); engine = 'local'; actions = out.actions || []; }
      handled = true;
    }
    if(!handled && mode === 'ask' && text && window.CaspierBrainUI && (window._brainRes = CaspierBrainUI.answer(text)) && window._brainRes.kind !== 'fallback'){
      const br = window._brainRes;
      if(br.kind === 'suggest' && useWeb(await askWeb())){
        handled = true;                          /* «منظورت کدومه؟» was a guess; the web actually answered */
      } else {
        hideCoachThinking();
        window._coachActions = br.follow || [];
        const ah = window._coachActions.map((a, i) => `<div class="action-chip" role="button" tabindex="0" data-act="coach-action" data-i="${KSafe.num(i, 0, 49, 0)}">${KSafe.esc(a)}</div>`).join('');
        const note = (br.kind === 'suggest' && web && web.note) ? `<div class="msg-note">${KSafe.esc(web.note)}</div>` : '';
        appendCoachMessage(`<div class="msg msg-ai">${br.html}${note}<div class="msg-actions">${ah}</div></div>`);
        const last = document.getElementById('coachMessages').lastElementChild;
        const btn = last && last.querySelector('[data-brain-act]'); if(btn && br.run) btn.onclick = br.run;
        if(window.CaspierMemory && last) CaspierMemory.add('a', last.textContent.replace(/\s+/g, ' ').trim());
        if(window.caspierPresence){ caspierPresence('speak'); setTimeout(() => caspierPresence('idle'), 2400); }
        pingAmbient('insight');
        return;
      }
    }
    if(!handled && mode === 'ask' && text && window.LocalAI){
      /* phase 1: removed a 0.5–1s artificial "typing" delay; the local engine answers when it answers */
      const out = await LocalAI.answerAsync(text);
      reply = out.text; trace = out.trace; engine = out.engine;
      actions = coachFollowUps(out.intent, out.topic);
      /* nobody inside Caspier knows: ask the web (Wikipedia / the configured LLM). The answer is labelled «از اینترنت». */
      if(out.intent === 'unknown' && !useWeb(await askWeb())) reply = out.text + webNote();
      handled = true;
    }
    if(!handled){
      const data = await api('/api/coach', { mode, message: text });
      reply = data.reply; actions = data.actions || [];
    }

    hideCoachThinking();
    window._coachActions = actions || [];
    const actionsHtml = window._coachActions.map((a, i) =>
      `<div class="action-chip" role="button" tabindex="0" data-act="coach-action" data-i="${KSafe.num(i, 0, 49, 0)}">${KSafe.esc(a)}</div>`
    ).join('');
    appendCoachMessage(`<div class="msg msg-ai">${KSafe.esc(reply)}${srcBadge ? `<div class="msg-src">${KSafe.esc(srcBadge)}</div>` : ''}<div class="msg-actions">${actionsHtml}</div></div>`);
    if(window.CaspierMemory) CaspierMemory.add('a', reply, { src: srcBadge });
    pingAmbient('insight');
    /* after the local analysis: three concrete tips written by the online model FROM the behaviour brief (only when memory sharing is on) */
    if(tipsAfter && window.Agent && Agent.askOnline){
      const mm = CaspierMemory.forModel();
      if(mm && mm.brief){
        showCoachThinking(); setCoachThinkingNote('از اینترنت می‌پرسم…');
        const tips = await Agent.askOnline('بر اساس پروفایل رفتاری‌ام، سه توصیه‌ی کوتاه و عملی برای مطالعه‌ی همین هفته‌ی من بده.', mm).catch(() => null);
        hideCoachThinking();
        if(tips && tips.ok){
          appendCoachMessage(`<div class="msg msg-ai">${KSafe.esc(tips.text)}<div class="msg-src">${KSafe.esc(tips.label)}</div></div>`);
          CaspierMemory.add('a', tips.text, { src: tips.label });
        }
      }
    }
  }catch(err){
    hideCoachThinking();
    appendCoachMessage(`<div class="msg msg-ai">الان نمی‌تونم جواب بدم، یه لحظه دیگه دوباره امتحان کن.</div>`);
    console.error(err);
  } finally {
    endThinking();
  }
}

/* follow-ups are derived from the intent that was just answered, so they always
   move the conversation forward instead of repeating the same three chips */
function timerFollow(res){
  try{
    if(!res || String(res.goal).indexOf('timer:') !== 0 || !window.CaspierIsland) return [];
    const t = CaspierIsland.timer();
    return t ? [t.paused ? 'ادامه بده' : 'مکث', 'چقدر مونده؟', '۵ دقیقه اضافه کن', 'لغو تایمر'] : ['تایمر ۲۵ دقیقه', 'پومودورو شروع کن', 'تایمر ۱۰ دقیقه'];
  }catch(e){ return []; }
}
function coachFollowUps(intent, topic){
  const t = topic || 'همین مبحث';
  const map = {
    explain:   ['یه مثال بزن', `از ${t} سوال بپرس`, 'ساده‌تر بگو'],
    more:      [`از ${t} سوال بپرس`, 'خلاصه‌اش کن', 'برنامه بریز'],
    quiz:      ['شروع تمرین', 'سخت‌ترش کن', `${t} رو توضیح بده`],
    challenge: ['شروع تمرین', 'راحت‌ترش کن', 'اشتباهاتم رو نشون بده'],
    mistakes:  ['برو به آزمایشگاه اشتباهات', 'برنامه‌ی جبران بریز', `${t} رو توضیح بده`],
    why_wrong: ['برو به آزمایشگاه اشتباهات', 'یه سوال مشابه بپرس', 'الگوی خطام چیه'],
    plan:      ['ثبتش کن در برنامه', 'کوتاه‌ترش کن', 'از امروز شروع کنیم'],
    progress:  ['ضعیف‌ترین مبحثم رو کار کن', 'اشتباهاتم رو نشون بده', 'برنامه بریز'],
    countdown: ['برنامه بریز', 'پیشرفتم چطوره', 'از کجا شروع کنم'],
    motivate:  ['یه تمرین سبک بده', 'پیشرفتم رو نشونم بده', 'برنامه‌ی امروز'],
    compare:   [`${t} رو توضیح بده`, 'یه سوال مقایسه‌ای بپرس', 'جدولش رو کامل کن'],
    smalltalk: ['از کجا شروع کنم', 'پیشرفتم چطوره', 'یه سوال بپرس'],
    unknown:   ['توضیح بده', 'یه سوال بپرس', 'برنامه بریز']
  };
  return map[intent] || map.unknown;
}

function setCoachMode(mode){
  const chipEl = document.querySelector(`.coach-chips [data-c="${KSafe.cssEsc(mode)}"]`);
  document.querySelectorAll('.coach-chips .chip').forEach(c=>c.classList.remove('active'));
  if(chipEl) chipEl.classList.add('active');
  /* v13.1: a real conversation is never wiped by switching mode — the mode's opening is appended to it */
  if(!(window.CaspierMemory && CaspierMemory.currentMessages().length)) document.getElementById('coachMessages').innerHTML = '';
  askCoach(mode, null);
}

function sendCoachMessage(){
  const input = document.getElementById('coachTextInput');
  const text = input.value.trim();
  if(!text) return;
  input.value = '';
  askCoach('ask', text);
}

/* ---------- mistake lab ---------- */
let MISTAKE_DATA = { patterns: [], calibration: null };
const STATUS_FA = {
  new: { badge: 'badge-new', label: 'جدید' },
  recurring: { badge: 'badge-recurring', label: 'تکراری' },
  improving: { badge: 'badge-improving', label: 'در حال بهبود' },
  resolved: { badge: 'badge-resolved', label: 'حل‌شده' },
};
function freqText(p){
  const when = p.daysSinceLastWrong <= 0 ? 'امروز' : `${toFa(p.daysSinceLastWrong)} روز پیش`;
  if(p.status === 'resolved' || p.status === 'improving') return `قبلاً ${toFa(p.missCount)} بار — آخرین بار ${when}`;
  return `${toFa(p.missCount)} بار، آخرین بار ${when}`;
}
async function openMistakeLab(){
  openScreen('mistakeLabScreen');
  document.getElementById('patternList').innerHTML = csLoaderHTML('is-md', 'در حال تحلیل الگوهای اخیر…');
  try{
    const data = await apiGet(`/api/mistakes/me`);
    MISTAKE_DATA = data;
    renderMistakes(data);
  }catch(err){
    console.error(err);
    document.getElementById('patternList').innerHTML = '<div class="readiness-note" style="margin-top:20px;">بارگذاری ناموفق بود — دوباره امتحان کن.</div>';
  }
}
function renderMistakes(data){
  const list = document.getElementById('patternList');
  if(!data.patterns || data.patterns.length === 0){
    list.innerHTML = '<div class="readiness-note" style="margin-top:20px;">هنوز اشتباه تکراری‌ای ثبت نشده. بعد از چند جلسه‌ی تمرین، الگوهای واقعی‌ات اینجا نمایش داده می‌شن.</div>';
  } else {
    list.innerHTML = data.patterns.map((p, i) => {
      const s = Object.prototype.hasOwnProperty.call(STATUS_FA, p.status) ? STATUS_FA[p.status] : STATUS_FA.new;
      return `<div class="pattern-card" role="button" tabindex="0" data-act="open-pattern" data-idx="${i}">
        <div class="pattern-head"><div class="pattern-title">${KSafe.esc(p.topic)}${p.topCategory ? ' · ' + KSafe.esc(p.topCategory) : ''}</div><div class="badge ${s.badge}">${s.label}</div></div>
        <div class="pattern-freq">${KSafe.esc(freqText(p))}</div>
      </div>`;
    }).join('');
  }
  const calCard = document.getElementById('calibrationCard');
  if(data.calibration){
    const rowsHtml = data.calibration.rows.map(r => `<div class="priority-row"><span>${KSafe.esc(r.label)}</span><span>${toFa(r.accuracy)}٪ از ${toFa(r.total)} مورد</span></div>`).join('');
    let flagNote = '';
    if(data.calibration.flag === 'overconfident') flagNote = '<div class="readiness-note">وقتی خیلی مطمئنی، دقتت به‌طور محسوسی پایین‌تره — این یک الگوی بیش‌اعتمادیه.</div>';
    if(data.calibration.flag === 'underconfident') flagNote = '<div class="readiness-note">وقتی حدس می‌زنی، بیشتر از حد انتظار درست جواب می‌دی — احتمالاً بیشتر از چیزی که فکر می‌کنی بلدی.</div>';
    calCard.style.display = 'block';
    calCard.innerHTML = `<div class="section-label" style="margin-top:0;">اطمینان در برابر عملکرد واقعی</div>${rowsHtml}${flagNote}`;
  } else {
    calCard.style.display = 'none';
    calCard.innerHTML = '';
  }
}
function openPattern(index){
  const p = (MISTAKE_DATA.patterns || [])[index];
  if(!p) return;
  const s = Object.prototype.hasOwnProperty.call(STATUS_FA, p.status) ? STATUS_FA[p.status] : STATUS_FA.new;
  document.getElementById('patternBody').innerHTML = `
    <div class="modal-head"><div class="qmeta" style="font-size:15px;font-weight:700;color:var(--text);">${KSafe.esc(p.topic)}</div><button type="button" class="close-x" data-act="close-sheet" data-sheet="patternModal" aria-label="بستن">✕</button></div>
    <span class="badge ${s.badge}">${s.label}</span>
    <div class="fb-block" style="margin-top:14px;"><div class="fb-label">دفعات</div><div class="fb-text">${KSafe.esc(freqText(p))}</div></div>
    ${p.topCategory ? `<div class="fb-block"><div class="fb-label">نوع اشتباه غالب</div><div class="fb-text">${KSafe.esc(p.topCategory)}</div></div>` : ''}
    ${p.sample?.questionText ? `<div class="fb-block"><div class="fb-label">آخرین سوالی که روش اشتباه زدی</div><div class="fb-text">${KSafe.esc(p.sample.questionText)}</div></div>` : ''}
    ${p.sample?.reasoning ? `<div class="fb-block"><div class="fb-label">استدلال درست</div><div class="fb-text" id="patternSolution">${KSafe.esc(p.sample.reasoning)}</div></div>` : ''}
    ${p.sample?.insight ? `<div class="fb-block"><div class="fb-label">تحلیل کاسپیر</div><div class="fb-text">${KSafe.esc(p.sample.insight)}</div></div>` : ''}
    <button type="button" class="btn btn-primary btn-block" style="margin-top:10px;" data-act="pattern-practice" data-idx="${Number(index) | 0}">شروع تمرین هدفمند</button>
  `;
  if(window.StepReveal && p.sample?.solution) StepReveal.mount(document.getElementById('patternSolution'), p.sample.solution, p.sample.reasoning);
  document.getElementById('patternModal').classList.add('open');
}

/* ---------- study plan ---------- */
function openStudyPlan(){
  openScreen('studyPlanScreen');
  /* phase 2: was a 1.45s fake loader followed by hard-coded HTML. Now built
     from the learner model every time it opens — no wait, nothing invented. */
  if(!window.LearningEngine || !window.CaspierData) return;
  const P = LearningEngine.buildPlan(CaspierData.state, Date.now(), SESSION_TOTAL);
  /* SECURITY: topic/concept come from the persisted learner model, so they
     travel as escaped data-* values and are read back with getAttribute —
     never spliced into an inline JS string. */
  const item = (done, title, meta, act) => `<div class="plan-item"${act ? ` role="button" tabindex="0" style="cursor:pointer" data-act="plan-start" data-topic="${KSafe.esc(act.topic || '')}" data-concept="${KSafe.esc(act.concept || '')}"` : ''}><div class="plan-check${done ? ' done' : ''}">${done ? '✓' : ''}</div><div><div class="plan-item-title">${KSafe.esc(title)}</div><div class="plan-item-meta">${KSafe.esc(meta)}</div></div></div>`;
  document.querySelector('#studyPlanScreen [data-pane="today"] .plan-columns').innerHTML =
    P.today.map(it => item(it.done, it.title, toFa(it.meta) + (it.done ? ' · انجام شد' : ''),
      { topic: it.topic, concept: it.concept })).join('');
  document.querySelector('#studyPlanScreen [data-pane="week"] .plan-columns').innerHTML =
    P.week.length ? P.week.map(w => item(w.done, w.day + (w.isToday ? ' — امروز' : '') + ' — ' + w.topic, w.done ? 'انجام شد' : (w.isToday ? 'در انتظار' : 'برنامه‌ریزی‌شده'))).join('')
      : '<div class="readiness-note">تاریخ آزمون گذشته است.</div>';
  const cd = document.querySelector('#studyPlanScreen [data-pane="countdown"]');
  cd.innerHTML = `<div class="countdown-box"><div class="countdown-num">${P.daysLeft === null ? '—' : toFa(P.daysLeft)}</div><div class="countdown-label">روز تا آزمون ${KSafe.esc(P.subject || '')}</div></div>`
    + `<div class="topic-row"><div class="topic-name">میانگین تسلط</div><div class="topic-bar"><div class="topic-fill" style="width:${KSafe.pct(P.avgMastery)}%; background:var(--accent)"></div></div><div class="topic-pct">${toFa(P.avgMastery ?? '—')}٪</div></div>`
    + `<div class="readiness-note">میانگین ساده‌ی تسلط مبحث‌هاست، نه پیش‌بینی نمره.${CaspierData.state.provenance && CaspierData.state.provenance.seeded ? ' بخشی از این عددها از داده‌ی نمونه‌ی اولیه می‌آید.' : ''}</div>`
    + `<div class="section-label">مبحث‌های اولویت‌دار</div>`
    + P.priorities.map(p => `<div class="priority-row"><span>${KSafe.esc(p.topic)}</span><span style="color:var(${p.pct < 65 ? '--bad' : '--warn'})">${toFa(p.pct)}٪</span></div>`).join('');
}
function setPlanTab(el, key){
  document.querySelectorAll('.plan-tab').forEach(t=>t.classList.remove('active'));
  el.classList.add('active');
  document.querySelectorAll('.plan-pane').forEach(p=>p.classList.toggle('active', p.dataset.pane === key));
}

/* ---------- exam simulation: built and scored by CaspierData (the server in the online build) ---------- */
function tryExamSim(){
  openScreen('examScreen');
  resetExamScreen();
}
function openPremium(target){
  window._premiumTarget = target;
  document.getElementById('premiumModal').classList.add('open');
}
/* Real purchase (Telegram Stars) and voice questions live in premium.js, which exists only in the online build; elsewhere these say so. */
function premiumBuy(){
  if(window.CaspierPremium && typeof window.CaspierPremium.buy === 'function') return window.CaspierPremium.buy();
  showToast('خرید پرمیوم فقط در نسخه‌ی آنلاین کاسپیر (داخل ربات تلگرام) فعال است', 2600);
}
/* live voice mode (voice-live.js, online build): hands-free conversation; the one-shot voice question stays as the fallback */
function voiceLive(){
  if(window.CaspierVoiceLive && typeof window.CaspierVoiceLive.open === 'function') return window.CaspierVoiceLive.open();
  return voiceAsk(true);
}
function voiceAsk(noLive){
  if(!noLive && window.CaspierVoiceLive && typeof window.CaspierVoiceLive.open === 'function') return window.CaspierVoiceLive.open();
  if(window.CaspierVoice && typeof window.CaspierVoice.start === 'function') return window.CaspierVoice.start();
  showToast('ورودی صوتی فقط در نسخه‌ی آنلاین کاسپیر فعال است', 1800);
}
function premiumGhost(){
  closeSheet('premiumModal');
  if(window._premiumTarget === 'exam') openScreen('examScreen');
  else showToast('این بخش در نسخه‌ی کامل فعال می‌شه', 1600);
}
function selectPrice(el){
  document.querySelectorAll('.plan-price-card').forEach(c=>c.classList.remove('selected'));
  el.classList.add('selected');
}
/* ---- real exam engine -----------------------------------------------------
   Questions come from the same bank the practice session uses, answers are
   recorded per question, and the result card is computed from them - score,
   elapsed time, flags, per-topic strengths and mistake kinds. Nothing here is
   a fixed number. */
Object.defineProperty(window, 'EXAM_LEN', {get(){ return (window.CASPIER_SETTINGS && +window.CASPIER_SETTINGS.examLength) || 10; }});
let EXAM = null;

function examState(name){
  ['examIntro','examLive','examLoading','examResults'].forEach(id=>{
    document.getElementById(id).classList.toggle('active', id === name);
  });
}
function resetExamScreen(){
  stopExamTimer();
  EXAM = null;
  examState('examIntro');
  document.getElementById('timerBox').style.display = 'none';
  /* everything on the intro comes from the student's own settings (length, minutes) and exam goal (subject) */
  const minutes = (window.CASPIER_SETTINGS && +window.CASPIER_SETTINGS.examMinutes) || 20;
  document.getElementById('examSub').textContent = (HOME && HOME.subject ? HOME.subject : 'کنکور تجربی') + ' · ' + toFa(EXAM_LEN) + ' سوال';
  const meta = document.getElementById('examIntroMeta');
  if(meta) meta.textContent = toFa(EXAM_LEN) + ' سوال · ' + toFa(minutes) + ' دقیقه · سطح دشواری مثل آزمون واقعی';
}

async function startExam(){
  const btn = document.getElementById('startExamBtn');
  if(btn){ btn.disabled = true; btn.textContent = 'در حال چیدن آزمون…'; }
  examState('examLoading');
  document.getElementById('examLoading').innerHTML =
    csLoaderHTML('is-lg', 'در حال چیدن ' + toFa(EXAM_LEN) + ' سوال متناسب با سطح تو…');
  beginThinking();
  const slowExam = setTimeout(() => { const cap = document.querySelector('#examLoading .cs-caption'); if(cap && EXAM === null) cap.textContent = FRESH_QUESTIONS_CAPTION; }, 4000);
  try{
    /* the set is weighted by topic weakness («متناسب با سطح تو»). Online: chosen from the server bank, answers stay on the server. */
    const minutes = (window.CASPIER_SETTINGS && +window.CASPIER_SETTINGS.examMinutes) || 20;
    const ex = await window.CaspierData.examStart(EXAM_LEN, minutes);
    const set = ex.questions;
    /* the clock is the SERVER's: its duration (clamped there), counted from when this page got the exam, on the wall clock */
    const durSec = (+ex.durationSec > 0 ? +ex.durationSec : minutes * 60);
    EXAM = { id: ex.examId, qs: set, answers: {}, flags: {}, cur: 0, startedAt: Date.now(), endsAt: Date.now() + durSec * 1000 };
    document.getElementById('exQTotal').textContent = toFa(set.length);
    examState('examLive');
    document.getElementById('timerBox').style.display = 'flex';
    buildExamGrid();
    renderExamQuestion();
    startExamTimer(true);
  } catch(err){
    console.error(err);
    EXAM = null;
    examState('examIntro');
    showToast((err && err.userMessage) || 'آزمون ساخته نشد — دوباره امتحان کن', 2800);
  } finally {
    clearTimeout(slowExam);
    endThinking();
    document.getElementById('examLoading').innerHTML = '';
    if(btn){ btn.disabled = false; btn.textContent = 'شروع آزمون'; }
  }
}

function renderExamQuestion(){
  if(!EXAM) return;
  const q = EXAM.qs[EXAM.cur];
  document.getElementById('exQNum').textContent = toFa(EXAM.cur + 1);
  document.getElementById('exQTopic').textContent = q.topic ? ' · ' + q.topic : '';
  document.getElementById('exQText').textContent = q.questionText;
  const picked = EXAM.answers[EXAM.cur];
  document.getElementById('exOptions').innerHTML = q.options.map(o =>
    '<div class="opt' + (picked === o.letter ? ' selected' : '') + '" role="button" tabindex="0"'
    + ' data-act="ex-pick" data-letter="' + KSafe.esc(o.letter) + '">'
    + '<div class="opt-letter">' + KSafe.esc(o.letter) + '</div>' + KSafe.esc(o.text) + '</div>'
  ).join('');
  document.getElementById('exPrevBtn').disabled = EXAM.cur === 0;
  document.getElementById('exNextBtn').disabled = EXAM.cur === EXAM.qs.length - 1;
  const fb = document.getElementById('flagBtn');
  fb.textContent = EXAM.flags[EXAM.cur] ? '🚩 برداشتن پرچم' : '🚩 پرچم‌گذاری این سوال';
  syncExamGrid();
  document.querySelector('#examLive .exam-main').scrollTop = 0;
}

function buildExamGrid(){
  const grid = document.getElementById('exGrid');
  grid.innerHTML='';
  EXAM.qs.forEach((q, i) => {
    const d = document.createElement('div');
    d.className = 'exnav-item';
    d.textContent = toFa(i + 1);
    d.setAttribute('role', 'button');
    d.setAttribute('aria-label', 'رفتن به سوال ' + toFa(i + 1));
    d.onclick = ()=>{ EXAM.cur = i; renderExamQuestion(); };
    grid.appendChild(d);
  });
}
function syncExamGrid(){
  document.querySelectorAll('#exGrid .exnav-item').forEach((el, i) => {
    el.classList.toggle('current', i === EXAM.cur);
    el.classList.toggle('answered', !!EXAM.answers[i]);
    el.classList.toggle('flagged', !!EXAM.flags[i]);
  });
}
function exStep(dir){
  if(!EXAM) return;
  const n = EXAM.cur + dir;
  if(n < 0 || n >= EXAM.qs.length) return;
  EXAM.cur = n;
  renderExamQuestion();
}
/* exam clock: WALL-CLOCK based (Date.now() against EXAM.endsAt), so a throttled / backgrounded Telegram webview never loses or
   gains time, a second start can never stack a second interval (the old counter-- ran twice as fast after a double start),
   and a failed submit restarts it instead of leaving a frozen clock. Time up → one automatic submit. */
let examSeconds = 20*60, examTimerId = 0, examAutoSubmitted = false;
function examLeft(){ return EXAM && EXAM.endsAt ? Math.max(0, Math.ceil((EXAM.endsAt - Date.now()) / 1000)) : 0; }
function examTick(){
  if(!EXAM){ stopExamTimer(); return; }
  examSeconds = examLeft();
  updateTimerText();
  if(examSeconds <= 0 && !examAutoSubmitted){ examAutoSubmitted = true; stopExamTimer(); submitExam(); }
}
function startExamTimer(fresh){
  stopExamTimer();
  if(EXAM && !EXAM.endsAt) EXAM.endsAt = Date.now() + ((window.CASPIER_SETTINGS && +window.CASPIER_SETTINGS.examMinutes) || 20) * 60000;
  if(fresh) examAutoSubmitted = false;        /* one automatic submit per exam: a failed one is retried by the student, never in a loop */
  examTick();
  if(EXAM && examSeconds > 0) examTimerId = setInterval(examTick, 500);
}
function stopExamTimer(){ clearInterval(examTimerId); examTimerId = 0; }
document.addEventListener('visibilitychange', () => { if(!document.hidden && examTimerId) examTick(); });
function updateTimerText(){
  const m = Math.floor(examSeconds/60), s = examSeconds%60;
  const txt = String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');
  const el = document.getElementById('timerText');
  el.textContent = toFa(txt);
  el.style.color = examSeconds <= 60 ? 'var(--bad)' : '';
}
function exPick(el, letter){
  if(!EXAM) return;
  const q = EXAM.qs[EXAM.cur];
  if(!q || !q.options.some(o => o.letter === letter)) return;   // only a letter this question really has
  document.querySelectorAll('#exOptions .opt').forEach(o=>o.classList.remove('selected'));
  el.classList.add('selected');
  EXAM.answers[EXAM.cur] = letter;
  syncExamGrid();
}
function toggleFlag(){
  if(!EXAM) return;
  EXAM.flags[EXAM.cur] = !EXAM.flags[EXAM.cur];
  document.getElementById('flagBtn').textContent = EXAM.flags[EXAM.cur] ? '🚩 برداشتن پرچم' : '🚩 پرچم‌گذاری این سوال';
  syncExamGrid();
}
function confirmSubmitExam(){
  if(!EXAM) return;
  const blank = EXAM.qs.length - Object.keys(EXAM.answers).length;
  const note = blank > 0
    ? toFa(blank) + ' سوال بی‌پاسخ مونده. با این حال آزمون رو ثبت کنم؟'
    : 'مطمئنی می‌خوای آزمون رو ثبت کنی؟ بعد از این امکان تغییر پاسخ‌ها نیست.';
  KDialog.confirm({ title: 'ثبت آزمون', text: note, ok: 'ثبت کن', cancel: 'برگرد' }).then(ok => { if(ok) submitExam(); });
}

const KIND_FA = { conceptual:'مفهومی', careless:'بی‌دقتی', 'trap':'گزینه‌ی فریبنده', calculation:'محاسباتی' };

async function submitExam(){
  if(!EXAM) return;
  stopExamTimer();
  const snapshot = EXAM;
  const elapsedMin = Math.max(1, Math.round((Date.now() - snapshot.startedAt) / 60000));
  examState('examLoading');
  document.getElementById('examLoading').innerHTML = csLoaderHTML('is-lg', 'در حال تصحیح و تحلیل پاسخ‌ها…');
  document.getElementById('timerBox').style.display = 'none';
  beginThinking();
  try{
    /* scored by CaspierData (online: the server — the answer key never reached this page); the result fills in each question */
    let res;
    try{
      res = snapshot.result || await window.CaspierData.examSubmit(snapshot.id, snapshot.qs.map((q, i) => snapshot.answers[i] || null));
    }catch(err){
      console.error(err);
      examState('examLive');
      document.getElementById('timerBox').style.display = 'flex';
      if(EXAM === snapshot) startExamTimer();      /* keep the clock running (time up: it stays at ۰۰:۰۰ and «ثبت» sends again) */
      showToast((err && err.userMessage) || 'آزمون ثبت نشد — دوباره «ثبت» رو بزن', 3000);
      return;
    }
    snapshot.result = res;
    (res.items || []).forEach((it, i) => { const q = snapshot.qs[i]; if(q){ q.correctLetter = it.correctLetter; q.reasoning = it.reasoning; q.mistakeKind = it.mistakeKind; q.conceptTag = it.conceptTag || q.conceptTag; } });
    EXAM = null;
    let correct = 0;
    const wrong = [], byTopic = {}, kinds = {};
    snapshot.qs.forEach((q, i) => {
      const pick = snapshot.answers[i] || null;
      const ok = pick === q.correctLetter;
      byTopic[q.topic] = byTopic[q.topic] || { ok:0, n:0 };
      byTopic[q.topic].n++;
      if(ok){ correct++; byTopic[q.topic].ok++; }
      else {
        wrong.push({ i, q, pick });
        const k = pick ? (q.mistakeKind || 'conceptual') : 'blank';
        kinds[k] = (kinds[k] || 0) + 1;
      }
    });
    const pct = typeof res.pct === 'number' ? res.pct : Math.round(correct / snapshot.qs.length * 100);
    const flags = Object.values(snapshot.flags).filter(Boolean).length;
    /* the exam already fed the learner model where it was scored (server / preview backend) */
    if(window.ContextFabric) ContextFabric.set('exam', { lastScorePct: pct, n: snapshot.qs.length, wrong: wrong.length }, { source: 'exam', ttl: 60*60000 });

    const topics = Object.entries(byTopic);
    const strong = topics.filter(([,v]) => v.ok === v.n).map(([t]) => t);
    const weak   = topics.filter(([,v]) => v.ok < v.n).sort((a,b)=> (a[1].ok/a[1].n) - (b[1].ok/b[1].n)).map(([t]) => t);

    document.getElementById('exResScore').textContent = toFa(pct) + '٪';
    document.getElementById('exResScore').style.color = pct < 50 ? 'var(--bad)' : pct < 75 ? 'var(--warn)' : 'var(--good)';
    const elapsedSec = Math.max(0, Math.round((Date.now() - snapshot.startedAt) / 1000));
    document.getElementById('exResTime').textContent = elapsedSec < 60
      ? toFa(elapsedSec) + ' ثانیه'
      : toFa(Math.floor(elapsedSec / 60)) + ':' + toFa(String(elapsedSec % 60).padStart(2, '0'));
    document.getElementById('exResFlags').textContent = toFa(flags);
    document.getElementById('exResWrong').textContent = toFa(wrong.length);
    document.getElementById('exResStrong').textContent = strong.length ? strong.join('، ') : 'در این آزمون هیچ مبحثی کامل بی‌اشتباه نبود.';
    document.getElementById('exResWeak').textContent   = weak.length ? weak.join('، ') : 'همه‌ی مباحث این آزمون رو کامل زدی.';
    const kindText = Object.entries(kinds).map(([k, n]) =>
      toFa(n) + ' ' + (k === 'blank' ? 'بی‌پاسخ' : (KIND_FA[k] || k))).join(' · ');
    document.getElementById('exResKinds').textContent = kindText || 'هیچ اشتباهی ثبت نشد.';

    let insight;
    if(wrong.length === 0){
      insight = 'کل آزمون بی‌اشتباه بود. قدم بعدی، بالا بردن سطح دشواری سوال‌هاست تا مرز واقعی تسلطت پیدا بشه.';
    } else if(flags > 0 && wrong.some(w => snapshot.flags[w.i])){
      insight = 'بخشی از اشتباه‌ها روی همون سوال‌هایی بود که خودت پرچم زدی — یعنی تشخیصت از نقطه‌ی ضعف درست کار می‌کنه؛ فقط باید همون‌ها رو هدفمند تمرین کنی. «' + weak[0] + '» اولویت اوله.';
    } else if(kinds.blank){
      insight = toFa(kinds.blank) + ' سوال بی‌پاسخ موند؛ با این زمان‌بندی، مدیریت وقت بیشتر از دانش داره امتیازت رو پایین می‌آره.';
    } else {
      insight = 'اشتباه‌ها روی سوال‌هایی بود که با خیال راحت جواب دادی — پس مشکل سرعت نیست، دقت مفهومیه. «' + weak[0] + '» رو از جلسه‌ی بعد شروع کن.';
    }
    document.getElementById('exResInsight').textContent = insight;

    document.getElementById('exResReview').innerHTML = wrong.length
      ? '<div class="section-label">مرور اشتباه‌ها</div>' + wrong.map(w =>
          '<div class="exam-review-row no"><div class="rv-n">' + toFa(w.i + 1) + '</div><div class="rv-t">'
          + '<b>' + KSafe.esc(w.q.conceptTag || w.q.topic) + '</b><br>'
          + (w.pick ? 'پاسخ تو: «' + KSafe.esc(w.pick) + '» — ' : 'بی‌پاسخ — ')
          + 'پاسخ درست: «' + KSafe.esc(w.q.correctLetter) + '». ' + KSafe.esc(w.q.reasoning)
          + '</div></div>').join('')
      : '';

    examState('examResults');
    document.querySelector('#examResults .exam-results-body').scrollTop = 0;
  } finally {
    endThinking();
    document.getElementById('examLoading').innerHTML = '';
  }
}

/* ---------- profile ---------- */
function renderProfile(){
  if(!HOME) return;
  document.getElementById('profileInitial').textContent = (USER_NAME || '؟').charAt(0);
  document.getElementById('profileName').textContent = USER_NAME;
  document.getElementById('profileSub').textContent = `آماده‌سازی برای ${HOME.subject} · برای ویرایش نام ضربه بزن`;
  document.getElementById('profileGoalSubject').textContent = `آزمون ${HOME.subject}`;
  if(HOME.examDateISO){
    const days = Math.max(0, Math.ceil((new Date(HOME.examDateISO) - new Date()) / 86400000));
    document.getElementById('profileGoalDays').textContent = `${toFa(days)} روز مانده`;
  } else {
    document.getElementById('profileGoalDays').textContent = 'تنظیم نشده · ضربه بزن';
  }
  if(window.CaspierRefined) CaspierRefined.paintAvatar();
}

/* ---------- memory sheet ---------- */
async function openMemory(key){
  document.getElementById('memoryBody').innerHTML = csLoaderHTML('is-md', 'در حال بارگذاری…');
  document.getElementById('memoryModal').classList.add('open');
  try{
    if(!HOME) await loadHome();
    let title, body;
    if(key === 'stable'){
      title = 'پروفایل ثابت';
      body = `هدف: قبولی در آزمون ${KSafe.esc(HOME.subject)}${HOME.examDateISO ? ' · ' + KSafe.esc(new Date(HOME.examDateISO).toLocaleDateString('fa-IR')) : ''}. سبک یادگیری هنوز از طریق پرسش مستقیم جمع‌آوری نشده — این بخش با استفاده‌ی بیشتر از کاسپیر کامل‌تر می‌شه.`;
    } else if(key === 'state'){
      const w = HOME.weak && HOME.weak[0];
      title = 'وضعیت یادگیری فعلی';
      body = HOME.stats.totalAttempts === 0
        ? 'هنوز هیچ تمرینی ثبت نشده.'
        : `دقت کلی: ${toFa(HOME.stats.accuracy)}٪ از ${toFa(HOME.stats.totalAttempts)} سوال. ${w ? `ضعیف‌ترین مبحث فعلی: «${KSafe.esc(w.topic)}» (${toFa(w.score)}٪).` : ''}`;
    } else {
      title = 'تاریخچه‌ی اخیر';
      body = `${toFa(HOME.streak.current)} روز پیاپی فعال (بهترین رکورد: ${toFa(HOME.streak.best)} روز). مجموع زمان تمرین ثبت‌شده: ${toFa(HOME.stats.studyMinutes)} دقیقه.`;
    }
    document.getElementById('memoryBody').innerHTML = `
      <div class="modal-head"><div class="qmeta" style="font-size:15px;font-weight:700;color:var(--text);">${title}</div><div class="close-x" data-on-click="closeSheet('memoryModal')">✕</div></div>
      <div class="fb-text" style="margin-bottom:20px;">${body}</div>
    `;
  }catch(err){
    console.error(err);
    document.getElementById('memoryBody').innerHTML = '<div class="readiness-note" style="margin-top:20px;">بارگذاری ناموفق بود.</div>';
  }
}

/* ---------- keyboard accessibility for div/onclick controls ---------- */
const NATIVE_FOCUSABLE = ['BUTTON','A','INPUT','TEXTAREA','SELECT'];
function markClickable(el){
  if(el.nodeType !== 1 || !el.hasAttribute('onclick') || el.hasAttribute('tabindex') || NATIVE_FOCUSABLE.includes(el.tagName)) return;
  el.setAttribute('tabindex','0');
  el.setAttribute('role','button');
}
function enhanceClickable(root){
  const scope = root || document;
  markClickable(scope);
  if(scope.querySelectorAll){
    scope.querySelectorAll('[onclick]:not([tabindex]):not(button):not(a):not(input):not(textarea):not(select)').forEach(markClickable);
  }
}
enhanceClickable();
new MutationObserver(function(muts){
  muts.forEach(function(m){
    m.addedNodes.forEach(function(n){ if(n.nodeType === 1) enhanceClickable(n); });
  });
}).observe(document.body, {childList:true, subtree:true});
document.addEventListener('keydown', function(e){
  if(e.key !== 'Enter' && e.key !== ' ') return;
  const el = document.activeElement;
  if(el && el.getAttribute && el.getAttribute('role') === 'button' && el.hasAttribute('onclick')){
    e.preventDefault();
    el.click();
  }
});

/* ---------- overlay dismissal: pointer + keyboard parity ---------- */
function topOverlay(){
  /* sheets sit above full screens, so they always dismiss first */
  const sheets = document.querySelectorAll('.modal-overlay.open');
  if(sheets.length) return sheets[sheets.length - 1];
  const screens = document.querySelectorAll('.screen-overlay.open');
  return screens.length ? screens[screens.length - 1] : null;
}
function dismissOverlay(el){
  if(!el) return;
  if(el.id === 'qModal'){ closeQuestion(); return; }
  if(el.classList.contains('screen-overlay')){ closeScreen(el.id); return; }
  closeSheet(el.id);
}
document.addEventListener('pointerdown', function(e){
  if(e.target.classList && e.target.classList.contains('modal-overlay') && e.target.classList.contains('open')){
    dismissOverlay(e.target);
  }
});
document.addEventListener('keydown', function(e){
  if(e.key !== 'Escape') return;
  if(document.getElementById('onboarding').classList.contains('open')) return;
  const el = topOverlay();
  if(el){ e.preventDefault(); dismissOverlay(el); }
});

/* ---------- init ---------- */
resetQuestionUI();
document.body.dataset.view = 'home';
mountCsHosts();
if(window.Ambient){
  Ambient.init(document.querySelector('.ambient'));
  Ambient.setView('home');
  Ambient.setMood('idle');
}
try{ paintBrandArt(); }catch(e){ console.error(e); }
try{
if(demoStore.getItem('coach_onboarded') === '1'){
  loadHome().then(renderProfile).finally(hideBootSplash);
} else {
  showOnboarding();
  hideBootSplash(true);
}
}catch(e){ console.error(e); hideBootSplash(true); }
/* never leave the splash up if the network stalls */
setTimeout(function(){ hideBootSplash(true); }, 9000);

/* ---- real-model status, reported and never guessed ---------------------- */
(function(){
  var pill = document.getElementById('enginePill');
  var txt  = document.getElementById('engineText');
  var prog = document.getElementById('engineProg');
  var bar  = prog ? prog.querySelector('i') : null;
  if(!pill || !window.LocalAI || !LocalAI.onStatus) return;
  var IDLE = 'آماده‌ام کمکت کنم';
  var told = false;
  LocalAI.onStatus(function(s){
    if(s.ready){
      pill.dataset.engine = 'model';
      txt.textContent = 'مدل واقعی فعال است — لحن پاسخ‌ها را می‌نویسد';
      pill.title = LocalAI.modelLabel;
      prog.hidden = true;
      if(!told){
        told = true;
        if(document.getElementById('coachMessages'))
          appendCoachMessage('<div class="msg msg-ai">مدل واقعی روی همین دستگاهت بارگذاری شد («'+KSafe.esc(LocalAI.modelLabel)+'»). کارش بازنویسی لحن پاسخ‌هاست؛ محتوا و اعدادش همان‌طور از موتور فوری می‌آید، چون مدلی در این اندازه اگر خودش درس بدهد اشتباه می‌گوید. هر بازنویسی‌ای که عدد تازه بسازد خودکار رد می‌شود. از تنظیمات می‌توانی خاموشش کنی یا مدل بزرگ‌تری انتخاب کنی.</div>');
        if(window.Ambient) Ambient.pulse();
      }
      return;
    }
    if(s.phase === 'lib' || s.phase === 'weights'){
      pill.dataset.engine = 'loading';
      var pct = Math.round((s.progress || 0) * 100);
      txt.textContent = 'موتور محلی جواب می‌دهد · مدل واقعی ' + toFa(pct) + '٪';
      prog.hidden = false;
      if(bar) bar.style.width = pct + '%';
      return;
    }
    if(s.phase === 'blocked' || s.phase === 'failed'){
      pill.dataset.engine = 'blocked';
      txt.textContent = 'موتور محلی جواب می‌دهد';
      pill.title = s.text || '';
      prog.hidden = true;
      return;
    }
    pill.dataset.engine = 'local';
    txt.textContent = IDLE;
    prog.hidden = true;
  });
})();


/* ===================================================================
   SECURITY + RELIABILITY LAYER (v9)
   =================================================================== */

/* ---------- in-app dialog (replaces window.prompt / window.confirm) ---------- */
const KDialog = (() => {
  let host = null, resolveFn = null, lastFocus = null;
  function ensure(){
    if(host) return host;
    host = document.createElement('div');
    host.className = 'modal-overlay kdlg';
    host.id = 'kDialog';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    /* built with the DOM API: html-guard's tag whitelist (correctly) has no <form>, so an innerHTML string silently lost it
       and every KDialog (exam date, name, confirmations) failed to open. */
    const sheet = document.createElement('div'); sheet.className = 'modal-sheet kdlg-sheet';
    const fm = document.createElement('form'); fm.className = 'kdlg-form'; fm.noValidate = true;
    sheet.appendChild(fm); host.appendChild(sheet);
    document.body.appendChild(host);
    host.addEventListener('click', e => { if(e.target === host) done(null); });
    host.addEventListener('keydown', e => {
      if(e.key === 'Escape'){ e.preventDefault(); done(null); }
      if(e.key === 'Tab'){                      // keep focus inside the dialog
        const f = host.querySelectorAll('input,button');
        if(!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
        else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
      }
    });
    return host;
  }
  function done(v){
    if(!host) return;
    host.classList.remove('open');
    const r = resolveFn; resolveFn = null;
    if(lastFocus && lastFocus.focus) try{ lastFocus.focus(); }catch(e){}
    if(r) r(v);
  }
  function open(opts, isConfirm){
    ensure();
    if(resolveFn) done(null);
    lastFocus = document.activeElement;
    const form = host.querySelector('form');
    form.textContent = '';
    const h = document.createElement('div'); h.className = 'sheet-title kdlg-title'; h.textContent = opts.title || '';
    host.setAttribute('aria-label', opts.title || '');
    form.appendChild(h);
    if(opts.text){ const p = document.createElement('p'); p.className = 'kdlg-text'; p.textContent = opts.text; form.appendChild(p); }
    const inputs = {};
    (opts.fields || []).forEach(f => {
      const lab = document.createElement('label'); lab.className = 'kdlg-field';
      const sp = document.createElement('span'); sp.textContent = f.label; lab.appendChild(sp);
      const inp = document.createElement('input');
      inp.className = 'onboarding-name-input kdlg-input';
      inp.type = f.type || 'text'; inp.name = f.name; inp.value = f.value || '';
      if(f.max) inp.maxLength = f.max;
      if(f.min) inp.min = f.min;
      inp.autocomplete = f.autocomplete || 'off';
      inp.dir = f.type === 'date' ? 'ltr' : 'auto';
      lab.appendChild(inp); form.appendChild(lab); inputs[f.name] = inp;
    });
    const err = document.createElement('div'); err.className = 'kdlg-err'; err.setAttribute('role', 'alert'); form.appendChild(err);
    const row = document.createElement('div'); row.className = 'kdlg-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn btn-ghost'; cancel.textContent = opts.cancel || 'انصراف';
    const ok = document.createElement('button'); ok.type = 'submit'; ok.className = 'btn btn-primary'; ok.textContent = opts.ok || 'تأیید';
    if(opts.cancel !== false) row.appendChild(cancel); row.appendChild(ok); form.appendChild(row);
    cancel.onclick = () => done(isConfirm ? false : null);
    form.onsubmit = e => {
      e.preventDefault();
      if(isConfirm) return done(true);
      const v = {}; Object.keys(inputs).forEach(k => v[k] = inputs[k].value);
      const msg = opts.validate ? opts.validate(v) : null;
      if(msg){ err.textContent = msg; return; }
      done(v);
    };
    requestAnimationFrame(() => {
      host.classList.add('open');
      const first = form.querySelector('input') || ok;
      setTimeout(() => { try{ first.focus({ preventScroll: true }); if(first.select && first.type === 'text') first.select(); }catch(e){} }, 60);
    });
    return new Promise(r => { resolveFn = r; });
  }
  return Object.freeze({
    form: o => open(o, false),
    confirm: o => open(o, true).then(v => v === true)
  });
})();
window.KDialog = KDialog;

/* ---------- delegated actions used by dynamic markup ---------- */
KSafe.on('close-sheet', el => { const id = el.getAttribute('data-sheet'); if(/^[A-Za-z]+$/.test(id || '')) closeSheet(id); });
KSafe.on('open-pattern', el => openPattern(Number(el.getAttribute('data-idx')) | 0));
KSafe.on('pattern-practice', el => {
  const p = (MISTAKE_DATA.patterns || [])[Number(el.getAttribute('data-idx')) | 0];
  closeSheet('patternModal'); closeScreen('mistakeLabScreen');
  startSmartSession(p ? p.topic : null);
});
KSafe.on('plan-start', el => {
  closeScreen('studyPlanScreen');
  startSmartSession(KSafe.text(el.getAttribute('data-topic'), 60) || null, KSafe.text(el.getAttribute('data-concept'), 60) || null);
});
KSafe.on('ex-pick', el => exPick(el, el.getAttribute('data-letter')));
KSafe.on('home-suggest', el => runHomeSuggestion(Number(KSafe.num(el.getAttribute('data-i'), 0, 9, -1))));
KSafe.on('coach-action', el => runCoachAction(Number(KSafe.num(el.getAttribute('data-i'), 0, 49, -1))));
KSafe.on('trace-toggle', el => { if(el.parentNode) el.parentNode.classList.toggle('open'); });

/* ---------- profile switches: real settings, not decoration ---------- */
(function wireProfileSwitches(){
  const rows = document.querySelectorAll('[data-view="profile"] .settings-row .switch');
  const bind = (sw, get, set) => {
    if(!sw) return;
    sw.removeAttribute('onclick');
    sw.setAttribute('tabindex', '0');
    const paint = () => { const on = !!get(); sw.classList.toggle('on', on); sw.setAttribute('aria-checked', on ? 'true' : 'false'); };
    sw.addEventListener('click', () => { set(!get()); paint(); });
    if(window.Settings) Settings.onChange(paint);
    paint();
  };
  const find = label => Array.from(rows).find(sw => sw.getAttribute('aria-label') === label);
  bind(find('کاهش انیمیشن'),
    () => window.Settings && Settings.motionStill(),
    on => { if(window.Settings){ Settings.set('motion', on ? 'still' : 'auto'); showToast(on ? 'انیمیشن‌ها کم شد' : 'انیمیشن‌ها برگشت'); } });
  bind(find('اعلان‌های هوشمند'),
    () => window.Settings && Settings.get('notifyGoalMet'),
    on => { if(window.Settings){ Settings.set('notifyGoalMet', on); showToast(on ? 'اعلان‌ها روشن شد' : 'اعلان‌ها خاموش شد'); } });
})();


/* ===========================================================================================================================
   v13.1 — COACH MEMORY UI: the open thread comes back after a reload, the greeting is built from what the coach really remembers,
   «گفتگوی جدید», and the history sheet (grouped by day, reopen / delete with undo). All text is escaped; nothing here is markup from storage.
   =========================================================================================================================== */
const COACH_HELLO = 'سلام! یکی از حالت‌های بالا رو انتخاب کن یا پایین هر سوالی داری بپرس.';
function coachChipsHTML(list){
  window._coachActions = list || [];
  return window._coachActions.map((a, i) => `<div class="action-chip" role="button" tabindex="0" data-act="coach-action" data-i="${KSafe.num(i, 0, 49, 0)}">${KSafe.esc(a)}</div>`).join('');
}
function coachBubbleHTML(m){
  if(m.r === 'u') return `<div class="msg msg-user msg-restored">${KSafe.esc(m.t)}</div>`;
  return `<div class="msg msg-ai msg-restored">${KSafe.esc(m.t)}${m.s ? `<div class="msg-src">${KSafe.esc(m.s)}</div>` : ''}</div>`;
}
let coachGreetPrev = null;
function renderCoachGreeting(){
  const box = document.getElementById('coachMessages'); if(!box) return;
  let g = null; try{ g = window.CaspierMemory && CaspierMemory.greeting(); }catch(e){}
  coachGreetPrev = g && g.prevId || null;
  box.innerHTML = g
    ? `<div class="msg msg-ai msg-restored">${KSafe.esc(g.text)}<div class="msg-actions">${coachChipsHTML(g.chips)}</div></div>`
    : `<div class="msg msg-ai msg-restored">${COACH_HELLO}</div>`;
}
function restoreCoachThread(msgs){
  const box = document.getElementById('coachMessages'); if(!box) return;
  if(!msgs || !msgs.length){ renderCoachGreeting(); return; }
  box.innerHTML = msgs.map(coachBubbleHTML).join('');
  box.scrollTop = box.scrollHeight;
}
function openCoachThread(id){
  if(!window.CaspierMemory || !/^[0-9a-f-]{36}$/.test(String(id))) return;
  const msgs = CaspierMemory.open(id); if(!msgs) return;
  restoreCoachThread(msgs);
  closeSheet('histModal');
  if(typeof goto === 'function' && !document.querySelector('.view.active[data-view="coach"]')) goto('coach');
}
function newCoachThread(){
  if(!window.CaspierMemory) return;
  CaspierMemory.newThread();
  renderCoachGreeting();
  document.querySelectorAll('.coach-chips .chip').forEach(c => c.classList.toggle('active', c.getAttribute('data-c') === 'explain'));
  closeSheet('histModal');
  const inp = document.getElementById('coachTextInput'); if(inp){ try{ inp.focus({ preventScroll: true }); }catch(e){} }
}
function histTime(ts){
  try{
    const loc = window.Settings && Settings.get('numerals') === 'en' ? 'en-GB' : 'fa-IR';
    return new Intl.DateTimeFormat(loc, { hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
  }catch(e){ return ''; }
}
function histDate(ts){
  try{
    const loc = window.Settings && Settings.get('numerals') === 'en' ? 'en-GB' : 'fa-IR-u-ca-persian';
    return new Intl.DateTimeFormat(loc, { month: 'long', day: 'numeric' }).format(new Date(ts));
  }catch(e){ return ''; }
}
function openCoachHistory(){
  if(!window.CaspierMemory) return;
  const body = document.getElementById('histBody'); if(!body) return;
  const items = CaspierMemory.list();
  const d0 = new Date(); d0.setHours(0, 0, 0, 0); const today = d0.getTime(), DAYMS = 864e5;
  const groups = [['امروز', []], ['دیروز', []], ['۷ روز اخیر', []], ['قدیمی‌تر', []]];
  items.forEach(t => { (t.up >= today ? groups[0][1] : t.up >= today - DAYMS ? groups[1][1] : t.up >= today - 7 * DAYMS ? groups[2][1] : groups[3][1]).push(t); });
  const row = t => `<div class="hist-row${t.current ? ' is-cur' : ''}" role="button" tabindex="0" data-act="hist-open" data-id="${KSafe.esc(t.id)}">
      <div class="hist-main"><div class="hist-title">${KSafe.esc(t.title)}</div>
      <div class="hist-meta">${t.up >= today - 7 * DAYMS ? KSafe.esc(histTime(t.up)) : KSafe.esc(histDate(t.up))} · ${toFa(t.n)} پیام${t.current ? ' · باز' : ''}</div></div>
      <button type="button" class="hist-del" data-act="hist-del" data-id="${KSafe.esc(t.id)}" aria-label="حذف این گفتگو"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button>
    </div>`;
  const list = groups.filter(g => g[1].length).map(g => `<div class="hist-group"><div class="hist-group-t">${g[0]}</div>${g[1].map(row).join('')}</div>`).join('');
  body.innerHTML = `
    <div class="modal-head"><div class="qmeta" id="histTitle" style="font-size:16px;font-weight:700;color:var(--text);">تاریخچه‌ی گفتگوها</div><button type="button" class="close-x" data-act="close-sheet" data-sheet="histModal" aria-label="بستن">×</button></div>
    <button type="button" class="btn btn-primary btn-block hist-new" data-act="coach-new">گفتگوی جدید</button>
    ${list || '<div class="hist-empty">هنوز گفتگویی ذخیره نشده. هر چیزی از کاسپیر بپرسی، همین‌جا می‌ماند و می‌توانی ادامه‌اش بدهی.</div>'}
    ${window.ChatSync && ChatSync.hasMore ? '<button type="button" class="btn btn-ghost btn-block hist-more" data-act="hist-more">گفتگوهای قدیمی‌تر</button>' : ''}
    ${items.length ? '<button type="button" class="btn btn-ghost btn-block hist-clear" data-act="hist-clear">پاک کردن همه‌ی گفتگوها</button>' : ''}
    <div class="hist-foot">${window.ChatSync && ChatSync.state === 'ready' ? 'گفتگوهات در حساب خودت نگه‌داری می‌شن و روی هر دستگاهی که وارد بشی هستن. فقط خودت می‌بینیشون.' : 'گفتگوها روی همین دستگاه نگه‌داری می‌شوند.'}</div>`;
  document.getElementById('histModal').classList.add('open');
}
KSafe.on('coach-history', () => openCoachHistory());
KSafe.on('coach-new', () => newCoachThread());
KSafe.on('hist-open', el => openCoachThread(el.getAttribute('data-id')));
KSafe.on('hist-more', () => { if(window.ChatSync) ChatSync.more().then(() => openCoachHistory()); });
KSafe.on('hist-clear', () => {
  if(!window.CaspierMemory) return;
  KDialog.confirm({ title: 'پاک کردن همه‌ی گفتگوها', text: 'همه‌ی گفتگوهات برای همیشه پاک می‌شن (روی همه‌ی دستگاه‌ها).', ok: 'پاک کن', cancel: 'نه' }).then(ok => {
    if(!ok) return;
    const wipe = () => CaspierMemory.list().forEach(t => CaspierMemory.remove(t.id));
    if(window.ChatSync) ChatSync.clearAll(wipe); else wipe();
    renderCoachGreeting(); openCoachHistory(); showToast('همه‌ی گفتگوها پاک شد');
  });
});
KSafe.on('hist-del', el => {
  const id = el.getAttribute('data-id'); if(!window.CaspierMemory || !/^[0-9a-f-]{36}$/.test(String(id))) return;
  KDialog.confirm({ title: 'حذف گفتگو', text: 'این گفتگو برای همیشه پاک می‌شود.', ok: 'حذف کن', cancel: 'نه' }).then(ok => {
    if(!ok) return;
    CaspierMemory.remove(id);
    if(!CaspierMemory.currentMessages().length && document.getElementById('coachMessages')) renderCoachGreeting();
    openCoachHistory();
    showToast('گفتگو حذف شد');
  });
});
(function bootCoachMemory(){
  if(!window.CaspierMemory) return;
  try{ restoreCoachThread(CaspierMemory.currentMessages()); }catch(e){ console.error(e); }
})();

try{
  window.addEventListener('online', function(){
    if(window.CaspierStore && CaspierStore.syncQueue && CaspierStore.syncQueue.size() > 0 && typeof api === 'function'){
      CaspierStore.syncQueue.flush(function(path, payload){ return api(path, payload).then(function(){ return true; }, function(){ return false; }); });
    }
  });
}catch(e){}
