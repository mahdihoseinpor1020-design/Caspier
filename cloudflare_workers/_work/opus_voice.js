// ---------------------------------------------------------------------------
// Spoken replies as a REAL Telegram voice message (waveform bubble): 24 kHz mono 16-bit PCM → Opus (libopus in WebAssembly,
// precompiled module from entry.js) → Ogg container (RFC 7845). The encoder glue follows @evan/opus 1.0.3 (MIT,
// Copyright (c) 2021-present evanwashere); libopus is BSD (Xiph.Org). No network, no state beyond one lazily made instance.
// ---------------------------------------------------------------------------
const OPUS_RATE = 24000;            // Gemini speech rate: Opus takes 24 kHz input directly (players decode at 48 kHz)
const OPUS_FRAME = 480;             // 20 ms at 24 kHz
const OPUS_BITRATE = 28000;         // speech, mono: clear and small (≈ 3.5 KB per second)
let opusLib = null;
function opusInstance() {
  if (opusLib) return opusLib;
  const mod = globalThis.__CASPIER_OPUS_WASM;
  if (!mod) throw new Error("opus_wasm_missing");
  let wasm = null;
  const inst = new WebAssembly.Instance(mod, {
    wasi_snapshot_preview1: { fd_seek() {}, fd_write() {}, fd_close() {}, proc_exit() {} },
    env: { emscripten_notify_memory_growth() {} },
  });
  wasm = inst.exports;
  const pcmPtr = wasm.malloc(OPUS_FRAME * 2), outPtr = wasm.malloc(4000);
  opusLib = { wasm, pcmPtr, outPtr };
  return opusLib;
}
// PCM (Uint8Array, s16le mono 24 kHz) → { ogg: Uint8Array, seconds }
function opusEncodeOgg(pcm, rate = OPUS_RATE) {
  if (rate !== OPUS_RATE && ![8000, 12000, 16000, 48000].includes(rate)) throw new Error("opus_rate");
  const { wasm, pcmPtr, outPtr } = opusInstance();
  const frame = Math.round(rate / 50);
  const enc = wasm.malloc(wasm.opus_encoder_get_size(1));
  try {
    if (wasm.opus_encoder_init(enc, rate, 1, 2048) < 0) throw new Error("opus_init");        // 2048 = OPUS_APPLICATION_VOIP
    wasm.opus_encoder_ctl_set(enc, 4002, OPUS_BITRATE);                                     // OPUS_SET_BITRATE
    wasm.opus_encoder_ctl_set(enc, 4024, 3001);                                             // OPUS_SET_SIGNAL = voice
    wasm.opus_encoder_ctl_set(enc, 4010, 0);   // OPUS_SET_COMPLEXITY 0: ≈ 5 ms CPU per second of speech (10 = ≈ 35 ms), same size; the Worker's CPU budget is small
    const look = Math.max(0, wasm.opus_encoder_ctl_get(enc, 4027) | 0);                     // OPUS_GET_LOOKAHEAD (input-rate samples)
    const scale = 48000 / rate, preskip = Math.round(look * scale);
    const n = pcm.length >> 1, src = new DataView(pcm.buffer, pcm.byteOffset, n * 2);
    const total = n + look, packets = [];                                                  // feed the lookahead as trailing zeros
    for (let o = 0; o < total; o += frame) {
      const mem = new DataView(wasm.memory.buffer);
      for (let i = 0; i < frame; i++) mem.setInt16(pcmPtr + i * 2, o + i < n ? src.getInt16((o + i) * 2, true) : 0, true);
      const len = wasm.opus_encode(enc, pcmPtr, frame, outPtr, 4000);
      if (len < 0) throw new Error("opus_encode");
      packets.push(new Uint8Array(wasm.memory.buffer, outPtr, len).slice());
    }
    const ogg = oggOpus(packets, frame * scale, preskip, rate, preskip + Math.round(n * scale));
    return { ogg, seconds: n / rate };
  } finally {
    wasm.free(enc);
  }
}
// Ogg CRC-32 (poly 0x04C11DB7, no reflection)
const OGG_CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; t[i] = r >>> 0; } return t; })();
function oggCrc(b) { let c = 0; for (let i = 0; i < b.length; i++) c = ((c << 8) ^ OGG_CRC[((c >>> 24) ^ b[i]) & 0xff]) >>> 0; return c; }
function oggPage(packets, granule, serial, seq, flags) {
  const lace = [];
  for (const p of packets) { let l = p.length; while (l >= 255) { lace.push(255); l -= 255; } lace.push(l); }
  const body = packets.reduce((a, p) => a + p.length, 0), page = new Uint8Array(27 + lace.length + body), dv = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53], 0); page[4] = 0; page[5] = flags;
  dv.setUint32(6, granule % 0x100000000, true); dv.setUint32(10, Math.floor(granule / 0x100000000), true);
  dv.setUint32(14, serial, true); dv.setUint32(18, seq, true); dv.setUint32(22, 0, true); page[26] = lace.length;
  page.set(lace, 27); let o = 27 + lace.length; for (const p of packets) { page.set(p, o); o += p.length; }
  dv.setUint32(22, oggCrc(page), true);
  return page;
}
function oggOpus(packets, step48, preskip, rate, endGranule) {
  const serial = 0x6b617370;                                            // fixed stream id: same input → same bytes
  const head = new Uint8Array(19), hv = new DataView(head.buffer);
  head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); head[8] = 1; head[9] = 1;   // "OpusHead", version 1, mono
  hv.setUint16(10, preskip, true); hv.setUint32(12, rate, true); hv.setUint16(16, 0, true); head[18] = 0;
  const vendor = new TextEncoder().encode("caspier"), tags = new Uint8Array(8 + 4 + vendor.length + 4), tv = new DataView(tags.buffer);
  tags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0); tv.setUint32(8, vendor.length, true); tags.set(vendor, 12); tv.setUint32(12 + vendor.length, 0, true);
  const pages = [oggPage([head], 0, serial, 0, 2), oggPage([tags], 0, serial, 1, 0)];
  let seq = 2, g = preskip;
  for (let i = 0; i < packets.length; i += 50) {                      // ≈ 1 s of audio per page
    const grp = packets.slice(i, i + 50), last = i + 50 >= packets.length;
    g += grp.length * step48;
    pages.push(oggPage(grp, last ? Math.min(g, endGranule) : g, serial, seq++, last ? 4 : 0));
  }
  const out = new Uint8Array(pages.reduce((a, p) => a + p.length, 0)); let o = 0;
  for (const p of pages) { out.set(p, o); o += p.length; }
  return out;
}
