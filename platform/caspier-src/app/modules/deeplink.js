/* Deep links into the Mini App: ?go=<screen> (the bot's web_app buttons) or Telegram's start param go_<screen>.
   The screen list is the agent registry's (platform/caspier-server/worker/parts/65-agent.mjs → AGR_SCREENS); the agent's
   chat answer can also carry {agent: {screen}} and opens the same way. Only these screens; anything else is ignored. */
(function (root) {
  'use strict';
  var D = root.document;
  if (!D) return;
  var SCREENS = ['home', 'practice', 'coach', 'progress', 'profile', 'mistakeLab', 'exam', 'settings', 'tutor', 'counselor', 'voice', 'premium', 'onboarding', 'tour', 'plan', 'rank'];
  function ui() { return root.AgentEnv && root.AgentEnv.ui; }
  function scrollTo(id) { setTimeout(function () { var el = D.getElementById(id); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 350); }
  function open(s) {
    if (SCREENS.indexOf(s) < 0) return false;
    var u = ui();
    try {
      if (s === 'tutor' || s === 'counselor') { if (!root.CaspierTutor) return false; root.CaspierTutor.open(s === 'counselor' ? 'counsel' : 'tutor'); return true; }
      if (s === 'plan') { if (!root.CaspierPlanner) return false; root.CaspierPlanner.open(); return true; }
      if (s === 'voice') { if (!root.CaspierVoiceLive) return false; root.CaspierVoiceLive.open(); return true; }
      if (s === 'rank') { if (!root.CaspierExamHub) return false; return root.CaspierExamHub.rank(); }
      if (s === 'onboarding') { if (!root.CaspierProfile) return false; root.CaspierProfile.open(); return true; }
      if (s === 'tour') { if (!root.CaspierTour || !u) return false; u.navigate('home'); root.CaspierTour.replay(); return true; }
      if (!u) return false;
      if (s === 'settings') { u.navigate('profile'); scrollTo('ph-settings'); return true; }
      if (s === 'premium') { u.navigate('profile'); try { if (root.CaspierPremium) root.CaspierPremium.refresh(); } catch (e) {} return true; }
      u.navigate(s);
      return true;
    } catch (e) { return false; }
  }
  function launchScreen() {
    var go = '';
    try { go = new root.URLSearchParams(root.location.search || '').get('go') || ''; } catch (e) {}
    if (!go) {
      try { var sp = new root.URLSearchParams((root.location.hash || '').replace(/^#/, '')).get('tgWebAppStartParam') || ''; if (/^go_[A-Za-z]{2,12}$/.test(sp)) go = sp.slice(3); } catch (e) {}
    }
    return SCREENS.indexOf(go) >= 0 ? go : '';
  }
  function boot() {
    var go = launchScreen();
    if (!go) return;
    var tries = 0;
    (function attempt() {
      if (open(go)) {
        try { var url = new root.URL(root.location.href); url.searchParams.delete('go'); root.history.replaceState(root.history.state, '', url.pathname + url.search + url.hash); } catch (e) {}
        return;
      }
      if (++tries < 25) setTimeout(attempt, 300);   /* the app's modules finish mounting after DOMContentLoaded */
    })();
  }
  root.CaspierDeepLink = Object.freeze({ open: open, screens: SCREENS.slice() });
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', boot); else setTimeout(boot, 0);
})(typeof window !== 'undefined' ? window : this);
