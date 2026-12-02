// Single source of truth for the Content-Security-Policy (meta tag, <iframe csp>, tests).
// Executable code: ONLY inline scripts whose SHA-256 is listed (computed by build.mjs). No 'unsafe-inline',
// no CDN origins. Model weights are DATA: their origins are added only when a vendored, hash-verified
// WebLLM bundle is present (modelData: true) and never appear in script-src.
// api.gapgpt.app = the OpenAI-compatible LLM endpoint used ONLY by Agent.askOnline() for questions Caspier cannot answer itself (see modules/ai-config.js).
export const NETWORK_ORIGINS = Object.freeze(['https://fa.wikipedia.org', 'https://en.wikipedia.org', 'https://api.gapgpt.app']);
export const MODEL_DATA_ORIGINS = Object.freeze(['https://huggingface.co', 'https://*.huggingface.co', 'https://*.hf.co', 'https://raw.githubusercontent.com']);
/* target 'online' = the build that is served by the server Worker on its own origin (see server/). There the page talks to ITS OWN
   server only ('self': /api/*) plus Wikipedia; api.gapgpt.app is gone (no key in the browser any more), and the PWA needs
   manifest-src / worker-src / img-src 'self'. Everything else is identical, including hash-only script-src and Trusted Types. */
export const ONLINE_NETWORK_ORIGINS = Object.freeze(['https://fa.wikipedia.org', 'https://en.wikipedia.org']);
export function buildCsp(hashes, { modelData = false, target = 'artifact' } = {}) {
  if (!hashes.length) throw new Error('CSP needs at least one script hash');
  const online = target === 'online';
  const connect = (online ? ["'self'"].concat(ONLINE_NETWORK_ORIGINS) : NETWORK_ORIGINS.slice()).concat(modelData ? MODEL_DATA_ORIGINS : []).join(' ');
  return [
    "default-src 'none'",
    'script-src ' + hashes.map(h => `'sha256-${h}'`).join(' '),
    "style-src 'unsafe-inline'",
    'font-src data:',
    online ? "img-src 'self' data: blob:" : 'img-src data: blob:',
    'connect-src ' + connect,
    online ? (modelData ? "worker-src 'self' blob:" : "worker-src 'self'") : (modelData ? 'worker-src blob:' : "worker-src 'none'"),
    online ? "manifest-src 'self'" : null,
    online ? "media-src 'self' blob:" : null,                       /* the spoken answer (premium.js) plays from a blob: URL */
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
    "require-trusted-types-for 'script'", online ? 'trusted-types caspier-parse caspier-sw' : 'trusted-types caspier-parse',
  ].filter(Boolean).join('; ');
}
