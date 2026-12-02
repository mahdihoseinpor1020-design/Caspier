/* Subject: Caspier, a Persian learner's daily study companion.
   Direction: a learning atlas, inspired by a field notebook: one open spread,
   evidence before decoration, tools placed in reserved space rather than over work.
   Type: locally bundled Noto Sans Arabic UI, Noto Naskh Arabic long answers.
   Palette: ink #152638, paper #F2F5F5, tide #00B7A7, night #101820,
   signal #E6AE58. Preserve Caspier's existing user-selectable blue identity.
   Layout: [navigation] [utility row / activity space] [atlas + next step].
   Signature: a tide-colored evidence arc with a real-data learning route.
   Caspier (کاسپیر): Persian AI exam coach, single self-contained document
   (app/index.template.html + app/modules/*.js -> src/caspierHtml.js).
   SECURITY (v10): sandbox="allow-scripts" ONLY. Never add allow-same-origin
   (with allow-scripts the page could strip its own sandbox), allow-popups*,
   allow-top-navigation*, allow-forms/modals/downloads (not needed; downloads let XSS
   hand the user a malicious file). Storage reaches the frame through a postMessage
   bridge the PARENT authenticates (source window + per-frame bridgeId + exact key
   allowlist + size caps; see bridgeHost.js). A sandboxed frame can still navigate
   ITSELF, so a second load event invalidates the bridgeId and rebuilds the frame. */
import { useEffect, useMemo, useRef, useState } from "react";
import html from "./caspierHtml.js";
import { FRAME_CSP } from './csp.js';
import { handleBridgeMessage, readSeed, newBridgeId } from "./bridgeHost.js";

/* FRAME_CSP is GENERATED from app/csp.mjs by the build (src/csp.js) so the iframe policy, the meta tag
   and the tests can never drift apart. */


export default function App() {
  const ref = useRef(null);
  const [gen, setGen] = useState(0);
  const loads = useRef(0);
  const bridgeId = useMemo(() => newBridgeId(), [gen]);
  const bridgeRef = useRef(bridgeId);
  bridgeRef.current = bridgeId;

  const doc = useMemo(() => {
    const seed = JSON.stringify(readSeed(localStorage, bridgeId)).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    /* function replacer: a string replacement would expand $& / $' sequences from the seed */
    return html.replace("<head>", () => `<head><script>window.__CASPIER_SEED=${seed};</script>`);
  }, [bridgeId]);

  useEffect(() => {
    function onMsg(e) {
      const f = ref.current;
      if (!f || e.source !== f.contentWindow) return;
      handleBridgeMessage(e.data, { bridgeId: bridgeRef.current, storage: localStorage });
    }
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  const onLoad = () => {
    if (loads.current++ >= 1) { loads.current = 0; setGen((g) => g + 1); }   // frame navigated itself: new id + fresh srcDoc
  };

  return (
    <iframe
      ref={ref}
      title="کاسپیر"
      srcDoc={doc}
      onLoad={onLoad}
      referrerPolicy="no-referrer"
      csp={FRAME_CSP}
      style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: 0 }}
      sandbox="allow-scripts"
    />
  );
}
