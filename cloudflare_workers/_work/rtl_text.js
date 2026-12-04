// ============================================================================
// RTL safety for every Persian message the bot sends (applied once, in tgRawOnce).
// A bot command written inside Persian text («اول /start رو بزن», «پشتیبانی پرداخت: /paysupport») shows up in Telegram as
// «start/» because the slash is a neutral character and takes the right-to-left direction around it. A left-to-right mark
// (U+200E) right before the slash ties it to the command, so it renders «/start» on every client. Only Persian texts are
// touched; URLs, paths and code are left alone (the slash must follow a space, the line start, «, (, : or ،).
// ============================================================================
const RTL_CMD = /(^|[\s(«:،])\/([A-Za-z][A-Za-z0-9_]{0,31})(?=$|[^A-Za-z0-9_/.])/gm;
function rtlSafeText(text) {
  if (typeof text !== "string" || !/[\u0600-\u06FF]/.test(text) || text.indexOf("/") < 0) return text;
  return text.replace(RTL_CMD, (m, pre, cmd) => `${pre}\u200e/${cmd}`);
}
function rtlSafePayload(method, payload) {
  if (!payload || typeof payload !== "object") return payload;
  if (!/^(sendMessage|editMessageText|sendPhoto|editMessageCaption|sendInvoice)$/.test(method)) return payload;
  const out = { ...payload };
  if (typeof out.text === "string") out.text = rtlSafeText(out.text);
  if (typeof out.caption === "string") out.caption = rtlSafeText(out.caption);
  if (typeof out.description === "string") out.description = rtlSafeText(out.description);
  return out;
}
