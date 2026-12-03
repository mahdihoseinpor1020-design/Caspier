/* Caspier — voice activity detector for live voice mode (hand-written, no model, no DOM).
   A pure state machine: feed it one level reading per frame (RMS 0..1 and the frame length in ms) and it tells you
   when a user turn starts, when a false start should be thrown away, and when the turn is over.
     idle ──loud──▶ onset ──≥minSpeech voiced──▶ speech ──silence ≥ hangover──▶ (end) idle
                      └──quiet too long──▶ (cancel) idle
   • Adaptive noise floor: tracks the room while nobody talks (fast down, slow up), frozen during speech and while
     Caspier itself is talking (so its own voice leaking into the mic never becomes "the room").
   • Hysteresis: starting needs floor×startRatio, continuing only floor×keepRatio — trailing soft syllables keep the turn.
   • Never cuts a sentence: the end needs a full hangover of silence (default 1000 ms). Users who pause mid-sentence
     (a pause that came close to the hangover and was followed by more speech, or a new turn right after an end) slowly
     raise their hangover up to maxHangover (1400 ms). At the hard length (maxTurn) the turn waits for the next short pause
     instead of cutting a word; only at maxTurn + graceMs it is ended unconditionally.
   • Barge-in: setPlayback(true) raises the start threshold while Caspier speaks (echo that survived echo cancellation). */
(function (root) {
  'use strict';
  var DEF = {
    minSpeechMs: 300,        // voiced time needed before a sound counts as speech
    onsetGapMs: 160,         // an onset that goes quiet this long before reaching minSpeech is a false start
    hangoverMs: 1000,        // silence that ends a turn …
    maxHangoverMs: 1400,     // … adapting up to this for users who pause mid-sentence
    hangoverStepMs: 100,
    maxTurnMs: 60000,        // a turn is closed at the first short pause after this …
    turnPauseMs: 220,
    graceMs: 2500,           // … or unconditionally this much later
    startRatio: 3.2, keepRatio: 1.9, playbackRatio: 2.4,   // thresholds as multiples of the noise floor
    startMargin: 0.006, keepMargin: 0.003,                 // and above it by at least this (absolute RMS)
    minFloor: 0.0025, maxFloor: 0.2, initFloor: 0.01,
    absStart: 0.012,         // nothing quieter than this ever starts a turn
    quickResumeMs: 1500,     // a new turn this soon after an end means we probably cut the user: be more patient
    calibrateMs: 500,        // the first moments after the mic opens only learn the room
    steadyCv: 0.2, steadyMs: 2000   // a "voice" with no syllable rhythm for this long is a machine (fan, AC, hum): drop it
  };
  function create(opts) {
    var o = {}, k; for (k in DEF) o[k] = DEF[k]; if (opts) for (k in opts) if (Object.prototype.hasOwnProperty.call(DEF, k)) o[k] = opts[k];
    var S = {
      state: 'idle', floor: o.initFloor, hangover: o.hangoverMs, playback: false,
      t: 0, m: 0, m2: 0, steady: 0, voiced: 0, quiet: 0, turnMs: 0, turnStart: 0, lastEnd: -1e9, pauses: 0, level: 0
    };
    function thrStart() { var f = S.floor; return Math.max(o.absStart, f * (S.playback ? o.startRatio * o.playbackRatio : o.startRatio), f + o.startMargin); }
    function thrKeep() { var f = S.floor; return Math.max(o.absStart * 0.6, f * o.keepRatio, f + o.keepMargin); }
    function adapt(rms, dt) {
      if (S.playback) return;
      var a = rms < S.floor ? Math.min(1, dt / 300) : Math.min(1, dt / 6000);   // ~0.3 s down, ~6 s up
      S.floor += (rms - S.floor) * a;
      if (S.floor < o.minFloor) S.floor = o.minFloor; if (S.floor > o.maxFloor) S.floor = o.maxFloor;
    }
    function bump(ms) { S.hangover = Math.min(o.maxHangoverMs, S.hangover + ms); }
    /* one frame → null or an event {type:'onset'|'start'|'cancel'|'end', ...} */
    function push(rms, dt) {
      rms = +rms || 0; dt = dt > 0 ? +dt : 20; S.t += dt; S.level = rms;
      var ev = null, a = Math.min(1, dt / 800);
      S.m += (rms - S.m) * a; S.m2 += (rms * rms - S.m2) * a;          // modulation: speech pulses with syllables, machines hum
      if (S.t <= o.calibrateMs) { S.floor += (rms - S.floor) * Math.min(1, dt / 150); S.floor = Math.min(o.maxFloor, Math.max(o.minFloor, S.floor)); return null; }
      if (S.state !== 'idle') {
        var cv = S.m > 0 ? Math.sqrt(Math.max(0, S.m2 - S.m * S.m)) / S.m : 0;
        S.steady = cv < o.steadyCv ? S.steady + dt : 0;
        if (S.steady >= o.steadyMs) { S.floor = Math.min(o.maxFloor, Math.max(o.minFloor, S.m)); S.state = 'idle'; S.voiced = 0; S.quiet = 0; S.steady = 0; return { type: 'cancel', reason: 'steady' }; }
      } else S.steady = 0;
      if (S.state === 'idle') {
        if (rms >= thrStart()) { S.state = 'onset'; S.voiced = dt; S.quiet = 0; S.turnStart = S.t - dt; ev = { type: 'onset', at: S.turnStart }; }
        else adapt(rms, dt);
      } else if (S.state === 'onset') {
        if (rms >= thrKeep()) { S.voiced += dt; S.quiet = 0; } else S.quiet += dt;
        if (S.voiced >= o.minSpeechMs) {
          S.state = 'speech'; S.turnMs = S.t - S.turnStart; S.quiet = 0; S.pauses = 0;
          if (S.turnStart - S.lastEnd < o.quickResumeMs) bump(o.hangoverStepMs * 2);
          ev = { type: 'start', at: S.turnStart };
        } else if (S.quiet >= o.onsetGapMs) { S.state = 'idle'; S.voiced = 0; S.quiet = 0; ev = { type: 'cancel' }; }
      } else if (S.state === 'speech') {
        S.turnMs = S.t - S.turnStart;
        if (rms >= thrKeep()) {
          if (S.quiet >= 350) { S.pauses++; if (S.quiet >= S.hangover * 0.6) bump(o.hangoverStepMs); }   // a real mid-sentence pause, and the user went on
          S.quiet = 0; S.voiced += dt;
        } else S.quiet += dt;
        var reason = null;
        if (S.quiet >= S.hangover) reason = 'silence';
        else if (S.turnMs >= o.maxTurnMs && S.quiet >= o.turnPauseMs) reason = 'max';
        else if (S.turnMs >= o.maxTurnMs + o.graceMs) reason = 'max';
        if (reason) {
          ev = { type: 'end', reason: reason, durationMs: S.turnMs - (reason === 'silence' ? S.quiet : 0), voicedMs: S.voiced, pauses: S.pauses };
          S.state = 'idle'; S.lastEnd = S.t; S.voiced = 0; S.quiet = 0;
        }
      }
      return ev;
    }
    function reset() { S.state = 'idle'; S.voiced = 0; S.quiet = 0; S.turnMs = 0; }
    return {
      push: push, reset: reset,
      setPlayback: function (on) { S.playback = !!on; },
      get state() { return S.state; }, get floor() { return S.floor; }, get hangover() { return S.hangover; },
      get level() { return S.level; }, get speaking() { return S.state === 'speech'; },
      /* 0..1 for the orb: how far the current level is above the floor */
      norm: function (rms) { var v = ((rms == null ? S.level : rms) - S.floor) / Math.max(0.02, thrStart() * 3); return v < 0 ? 0 : v > 1 ? 1 : v; },
      opts: o
    };
  }
  /* RMS of a Float32 time-domain frame (the AnalyserNode's getFloatTimeDomainData) */
  function rms(buf) { var s = 0, n = buf.length; for (var i = 0; i < n; i++) s += buf[i] * buf[i]; return n ? Math.sqrt(s / n) : 0; }
  var api = { create: create, rms: rms, DEFAULTS: DEF };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.CaspierVAD = Object.freeze(api);
})(typeof window !== 'undefined' ? window : this);
