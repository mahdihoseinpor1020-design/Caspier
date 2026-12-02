# Adaptive learning architecture (adaptive-engine@0.1.0)
Single-file client app (no server). Learning stack, in load order:
caspier-store.js (persistence) → learning-engine.js (legacy ranker, kept as fallback) → concept-graph.js (authored concepts, prerequisites, misconception catalogue, distractor meanings, 19 new items) → adaptive-engine.js (deterministic engine) → demo-backend.js (API: wires both) → app-main.js (UI) → agent.js (tools) → island.js (activity surface).

Flow per answer: `/api/session/answer` → legacy updates (topic ±3/−4, misses, calibration, Leitner) → `AdaptiveEngine.recordAttempt`: classify error → misconception noisy-OR update → Beta concept mastery → pathway step/creation → attempt log + event. Flow per question: `/api/session/question` → `selectNext`: score every candidate (12 named terms, configurable weights `w1`) → pick → decision record (top-5 candidate terms, reasons, snapshot, engine version) → `why` returned to UI.
State: `S.adaptive` persisted with the learner model in localStorage (memory fallback reported). Caps: 300 attempts, 100 decisions, 200 events.
Fallbacks: engine throw on select → legacy ranker, `why.fallback=true`, UI chip «حالت پشتیبان». Throw on record → answer still graded, `adaptive:{error:true}`, legacy diagnosis shown.
No model calls anywhere in the adaptive path. Optional `setSemanticClassifier` output is schema-validated, may only fill `unknown` (capped 0.5) or agree.
