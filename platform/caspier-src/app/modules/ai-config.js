/* Caspier online-answer configuration — the ONLY place that knows the LLM endpoint and key.
   agent.js reads this object once at load and then deletes the global, so no other script can read the key afterwards.
   NOTE: this is a static, client-side app. Anything shipped in the HTML can be extracted by whoever receives the file,
   so the key here must be a limited one (spend cap) and the HTML must not be published openly. For a public release,
   leave `key` empty and put a small proxy (which holds the key) at `base` instead — nothing else changes.
   Wire format: OpenAI-compatible  POST {base}/chat/completions  (GapGPT, OpenRouter, OpenAI, AvalAI …). */
(function (root) {
  'use strict';
  root.CaspierOnlineConfig = Object.freeze({
    llm: Object.freeze({
      style: 'openai',
      base: 'https://api.gapgpt.app/v1',
      model: 'gpt-4o-mini',
      key: '',   /* intentionally EMPTY in the shipped source: an API key must never live in a client file. The online build answers through the server (/api/ai/chat); put a key here only for a private, throw-away experiment. */
      maxTokens: 420,
      timeoutMs: 16000
    })
  });
})(window);
