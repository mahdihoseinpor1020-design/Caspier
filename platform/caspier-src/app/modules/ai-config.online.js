/* Caspier — configuration of the ONLINE build (served by the edge Worker on its own origin).
   There is no key in this file and none in the page: «style: 'proxy'» makes agent.js call the same-origin proxy
   POST /api/ai/chat, where the server holds the provider key, the persona prompt and the daily limits.
   The account module reads CaspierAccountConfig once and deletes it, exactly like agent.js does with CaspierOnlineConfig. */
(function (root) {
  'use strict';
  root.CaspierOnlineConfig = Object.freeze({
    llm: Object.freeze({ style: 'proxy', base: '', timeoutMs: 20000 })
  });
  root.CaspierAccountConfig = Object.freeze({ enabled: true, sw: true });
})(window);
