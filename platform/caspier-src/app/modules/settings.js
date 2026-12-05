
/* =====================================================================
   settings.js — one store for every preference, and the code that applies it.

   Settings persist through the same allowlisted storage bridge as learner data.
   Blocked storage falls back to memory; unknown keys and bad values are ignored.
   ===================================================================== */
(function () {
  'use strict';

  var DEFAULTS = {
    theme: 'auto',             /* auto | light | dark  — v13: follow the device by default */
    accent: 'blue',           /* blue | teal | violet | green */
    contrast: 'normal',       /* normal | soft  (soft = low-contrast night) */
    motion: 'auto',           /* auto (follow OS) | full (override) | still */
    ambient: 'auto',          /* auto | gl | canvas | css */
    ambientIntensity: 1,      /* 0 … 1.4 */
    csQuality: 'high',      /* high | low | static */
    fontSize: 'md',           /* sm | md | lg | xl */
    numerals: 'fa',           /* fa | en */
    sound: false,
    timerAlarm: true,
    haptics: true,
    sessionLength: 5,         /* practice sessions are 5 or 10 questions */
    examLength: 10,
    examMinutes: 20,
    askConfidence: true,
    showReasoning: true,
    aiTurbo: false,
    aiTrace: false,
    dailyGoal: 30,
    logo: 'live',           /* live | mono | duo — all use the original logo pixels */
    respectOSMotion: true,
    performance: 'auto',
    answerStyle: 'balanced',
    aiModel: 'qwen15',      /* key into LocalAI.models — see the catalogue there */
    aiAutoModel: false,     /* opt-in: ~1GB download only after explicit consent | true | 'wifi' — fetch the real model in the background */
    aiModelOff: false,      /* true = stay on the instant local engine even once the model is ready */
    onlineMemory: true,     /* with onlineAsk: the answer is personalised from the student's own behaviour summary + the open thread's last turns (aggregates only, never name/e-mail) */
    onlineAsk: true,        /* when Caspier cannot answer a question itself, ask Wikipedia / the configured LLM (only the question text is sent) */

    /* ---- v3 appearance -------------------------------------------------- */
    density: 'comfy',       /* comfy | compact | roomy — global spacing multiplier */
    radius: 'round',        /* round | soft | square — corner language */
    fontFamily: 'vazir',    /* vazir | system | serif — Persian face for body text */
    lineHeight: 'normal',   /* tight | normal | loose */
    letterSpace: 0,         /* -0.02 … 0.06 em, helps some dyslexic readers */
    cardStyle: 'raised',    /* raised | flat | outline */
    grain: false,           /* subtle paper grain over the background */
    wallpaper: 'aurora',    /* aurora | mesh | plain — ambient character */
    glass: 'liquid',        /* liquid (p1 liquid glass) | classic — material + motion language */

    /* ---- v3 reading & study --------------------------------------------- */
    readingRuler: false,    /* horizontal guide line that follows the pointer */
    focusDim: false,        /* dim everything except the active card */
    autoAdvance: true,      /* move to the next question automatically */
    revealDelay: 0,         /* ms before the answer may be revealed (0 = off) */
    shuffleOptions: true,   /* randomise multiple-choice order each time */
    showTimer: false,       /* per-question timer in practice: off by default (calm practice), one switch in settings */
    hintsFirst: false,      /* offer a hint before the full answer */
    spacedRepetition: true, /* SM-2-shaped review scheduling in flashcards */
    pomodoro: false,        /* 25/5 study rhythm with a visible ring */
    pomodoroWork: 25,
    pomodoroBreak: 5,

    /* ---- v3 accessibility & input --------------------------------------- */
    highContrast: false,    /* stronger borders and text, above WCAG AA */
    underlineLinks: false,
    bigTargets: false,      /* 48px minimum hit area everywhere */
    keyboardHints: false,   /* show the shortcut key on every focusable action */
    screenReaderExtras: true, /* extra aria-live commentary */
    dyslexicSpacing: false, /* wider word and letter spacing */
    reduceTransparency: false,
    invertImages: false,    /* keep diagrams readable in dark mode */
    stickyHeader: true,
    swipeNav: true,         /* swipe between views on touch */

    /* ---- v3 analytics --------------------------------------------------- */
    chartStyle: 'line',     /* line | bar | area */
    chartSmoothing: true,
    showMovingAvg: false,
    weekStart: 'sat',       /* sat | mon — Iranian calendars start Saturday */
    calendarType: 'jalali', /* jalali | gregorian */
    showPercentSigns: true,
    compactNumbers: false,  /* ۱٫۲هزار instead of ۱۲۰۰ */

    /* ---- v3 privacy & behaviour ----------------------------------------- */
    confirmReset: true,
    autoSaveNotes: true,
    notifyGoalMet: true,
    soundVolume: 0.5,
    hapticStrength: 'medium' /* light | medium | strong */
  };

  var ACCENT_RGB = {
    blue:   { light: [0.086, 0.341, 0.961], dark: [0.369, 0.565, 1.000] },
    teal:   { light: [0.043, 0.541, 0.561], dark: [0.243, 0.808, 0.784] },
    violet: { light: [0.427, 0.208, 0.769], dark: [0.663, 0.545, 0.961] },
    green:  { light: [0.071, 0.498, 0.271], dark: [0.298, 0.851, 0.482] }
  };

  var S = {};
  for (var k in DEFAULTS) if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) S[k] = DEFAULTS[k];
  window.CASPIER_SETTINGS = S;
  var ENUMS = {
    theme: ['auto','light','dark'], accent: ['blue','teal','violet','green'],
    motion: ['auto','full','still'], contrast: ['normal','soft'],
    performance: ['auto','lite','full'], answerStyle: ['short','balanced','deep'],
    ambient: ['auto','gl','canvas','css'], csQuality: ['high','low','static'],
    fontSize: ['sm','md','lg','xl'], fontFamily: ['vazir','system','serif'],
    density: ['comfy','compact','roomy'], radius: ['round','soft','square'],
    glass: ['liquid','classic'], numerals: ['fa','en']
  };
  function checked(key, value) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) return undefined;
    if (ENUMS[key]) return ENUMS[key].indexOf(value) >= 0 ? value : undefined;
    var d = DEFAULTS[key];
    if (typeof d === 'boolean') return typeof value === 'boolean' || (key === 'aiAutoModel' && value === 'wifi') ? value : undefined;
    if (typeof d === 'number') {
      if (typeof value !== 'number' || !isFinite(value)) return undefined;
      var ranges = { dailyGoal:[10,180],sessionLength:[1,30],examLength:[1,50],examMinutes:[1,180],
        pomodoroWork:[1,180],pomodoroBreak:[1,60],ambientIntensity:[0,1.4],letterSpace:[-.02,.06],soundVolume:[0,1] };
      if (key === 'sessionLength') return value >= 8 ? 10 : 5;            /* only 5- or 10-question sessions (older saved 3 → 5) */
      var r = ranges[key] || [-100000,100000];
      return Math.max(r[0],Math.min(r[1],value));
    }
    return typeof value === 'string' && /^[a-z0-9_-]{1,24}$/i.test(value) ? value : undefined;
  }
  /* v16 «simple settings»: only these keys are still the student's to change (the settings card, the home goal ring, the account sync).
     Everything else was removed from the screens and now always starts from its default, so an old hidden choice (a compact layout,
     a switched-off option) can never get stuck with no switch left to undo it. In-session changes (e.g. asked for in chat) still apply. */
  var USER_KEYS = { theme: 1, fontSize: 1, performance: 1, notifyGoalMet: 1, dailyGoal: 1 };
  try {
    var saved = window.CaspierStore && CaspierStore.load('settings');
    if (saved && typeof saved === 'object') Object.keys(USER_KEYS).forEach(function(k) {
      var v = checked(k, saved[k]); if (v !== undefined) S[k] = v;
    });
  } catch(e) {}
  /* the graphics choice (خودکار/سبک) lives in the graphics memory, which also follows the account across devices */
  try { var gp = window.CaspierGfx && CaspierGfx.pick; if (gp && checked('performance', gp) !== undefined) S.performance = gp; } catch (e) {}
  function persist() { if (window.CaspierStore) CaspierStore.save('settings', S); }

  var listeners = [];
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var mqMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  /* Inside the Telegram Mini App, account.js reads Telegram's own theme and sets html[data-tg-scheme]. Telegram's day/night is
     independent of the phone's, so «auto» follows it there. Outside Telegram the attribute is absent and nothing changes. */
  function tgScheme() {
    try { return document.documentElement.getAttribute('data-tg-scheme') || ''; } catch (e) { return ''; }
  }
  function resolvedTheme() {
    if (S.theme === 'dark') return 'dark';
    if (S.theme === 'light') return 'light';
    var tg = tgScheme(); if (tg) return tg;
    return (mq && mq.matches) ? 'dark' : 'light';
  }

  /* `motion-still` is now the genuine OFF switch, not "the OS asked politely".
     Previously OS Reduce Motion + the default motion:'auto' produced
     body.motion-still, which the CSS then used to freeze the ambient layers —
     that is exactly how the iPad shipped with a dead background. Reduce Motion
     is now handled as a slowdown in the CSS and as `calm` in the renderer, and
     only an explicit choice (or the opt-in respectOSMotion) stops motion. */
  function motionStill() {
    if (S.motion === 'still') return true;
    if (S.motion === 'auto' && mqMotion && mqMotion.matches) return true;
    if (S.motion === 'full') return false;
    if (S.respectOSMotion) return !!(mqMotion && mqMotion.matches);
    return false;
  }
  function osReduced() { return !!(mqMotion && mqMotion.matches); }

  function apply(changedKey) {
    var html = document.documentElement, dark = resolvedTheme() === 'dark';
    var weak = (navigator.deviceMemory && navigator.deviceMemory <= 4) ||
      (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) ||
      (navigator.connection && navigator.connection.saveData);
    /* with the graphics memory loaded, the hardware guess is ITS first guess (it sets __caspierAutoLite) and may be lifted by measuring */
    if (window.CaspierGfx) weak = false;
    var lite = S.performance === 'lite' || (S.performance === 'auto' && (weak || window.__caspierAutoLite));
    /* v13.1: three tiers. `mid` is only ever set by the governor (measured 24–48 fps) and only while the setting is `auto`. */
    var mid = !lite && S.performance === 'auto' && !!window.__caspierAutoMid;
    html.setAttribute('data-perf', lite ? 'lite' : (mid ? 'mid' : 'full'));
    html.setAttribute('data-theme', dark ? 'dark' : 'light');
    html.setAttribute('data-accent', S.accent);
    html.setAttribute('data-contrast', S.contrast);
    html.setAttribute('data-fs', S.fontSize);
    html.setAttribute('data-numerals', S.numerals);
    /* v3: every one of these drives a real CSS hook — see the [data-*] blocks
       in index.html. Nothing here is decorative or a placeholder switch. */
    html.setAttribute('data-density', S.density);
    html.setAttribute('data-radius', S.radius);
    html.setAttribute('data-font', S.fontFamily);
    html.setAttribute('data-lh', S.lineHeight);
    html.setAttribute('data-cards', S.cardStyle);
    html.setAttribute('data-wallpaper', S.wallpaper);
    html.setAttribute('data-glass', S.glass);
    html.style.setProperty('--ls-extra', (Math.min(0.06, Math.max(-0.02, Number(S.letterSpace) || 0))) + 'em');
    if (document.body) {
      document.body.classList.toggle('motion-force', S.motion === 'full');
      document.body.classList.toggle('motion-still', motionStill());
      document.body.classList.toggle('no-sound', !S.sound);
      var flags = [
        ['grain', S.grain], ['hc', S.highContrast], ['ul-links', S.underlineLinks],
        ['big-targets', S.bigTargets], ['kbd-hints', S.keyboardHints],
        ['dyslexic', S.dyslexicSpacing], ['no-transparency', S.reduceTransparency],
        ['invert-img', S.invertImages], ['sticky-head', S.stickyHeader],
        ['focus-dim', S.focusDim], ['ruler', S.readingRuler]
      ];
      for (var fi = 0; fi < flags.length; fi++)
        document.body.classList.toggle('opt-' + flags[fi][0], !!flags[fi][1]);
    }

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0B1020' : '#F2F3F6');

    if (window.Ambient) {
      Ambient.setDark(dark);
      var rgb = (ACCENT_RGB[S.accent] || ACCENT_RGB.blue)[dark ? 'dark' : 'light'];
      Ambient.setAccent(rgb);
      Ambient.setIntensity(motionStill() ? Math.min(S.ambientIntensity, 0.45) : S.ambientIntensity);
      if (changedKey === 'ambient' || changedKey === 'motion' ||
          changedKey === 'respectOSMotion' || changedKey === 'performance' || changedKey === '*') {
        if (motionStill() || lite || mid) Ambient.setTier('css');
        else {
          /* setTier records the request; refreshMotion then re-evaluates calm
             and restarts the loop if the previous state had it stopped. */
          Ambient.setTier(S.ambient);
          if (Ambient.refreshMotion) Ambient.refreshMotion();
        }
      }
    }

    if (window.CaspierMark) {
      /* still / battery-saver chosen by the person → one calm frame; a weak device that the governor put on lite by itself keeps a cheap, animated mark (30 fps, no shadow/glow) */
      var q = motionStill() || S.performance === 'lite' ? 'static' : lite ? 'low' : S.csQuality;
      CaspierMark.setQuality(q);
      /* a quality change has to re-mount, because a static instance never
         registered with the scheduler in the first place */
      if ((changedKey === 'motion' || changedKey === 'csQuality' || changedKey === 'performance' || changedKey === '*') &&
          typeof window.remountCsHosts === 'function') window.remountCsHosts();
    }

    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](S, changedKey); } catch (e) {}
    }
  }

  if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (S.theme === 'auto') apply('theme'); });
  if (mqMotion && mqMotion.addEventListener) mqMotion.addEventListener('change', function () { if (S.motion === 'auto') apply('motion'); });

  window.Settings = {
    all: function () { return S; },
    defaults: DEFAULTS,
    get: function (key) { return S[key]; },
    set: function (key, value) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) return false;
      /* SECURITY: type-checked and clamped, so no value can reach CSS/HTML raw */
      var d = DEFAULTS[key];
      if (typeof d === 'number') { value = Number(value); if (!isFinite(value)) return false; if (key === 'letterSpace') value = Math.min(0.06, Math.max(-0.02, value)); else value = Math.min(100000, Math.max(-100000, value)); }
      else if (typeof d === 'boolean') { if (value !== true && value !== false && value !== 'wifi') return false; }
      else if (typeof d === 'string') { if (typeof value !== 'string' || !/^[a-z0-9_-]{1,24}$/i.test(value)) return false; }
      value = checked(key, value);
      if (value === undefined) return false;
      if (S[key] === value) return true;
      S[key] = value;
      apply(key);
      persist();
      return true;
    },
    reset: function () {
      for (var k2 in DEFAULTS) if (Object.prototype.hasOwnProperty.call(DEFAULTS, k2)) S[k2] = DEFAULTS[k2];
      apply('*');
      persist();
    },
    resolvedTheme: resolvedTheme,
    motionStill: motionStill,
    osReduced: osReduced,
    accentRGB: function () {
      return (ACCENT_RGB[S.accent] || ACCENT_RGB.blue)[resolvedTheme() === 'dark' ? 'dark' : 'light'];
    },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    apply: apply,
    export: function () { return JSON.stringify(S, null, 2); }
  };

  /* paint the theme before first paint so there is no light flash on a dark device */
  apply('*');
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { apply('*'); });
  }
})();

