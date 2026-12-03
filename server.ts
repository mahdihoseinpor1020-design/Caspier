import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.DEFAULT_APP_PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function cleanSecret(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/^["']|["']$/g, '');
}

function sanitizeOriginUrl(raw: string | undefined): string {
  const cleaned = cleanSecret(raw);
  if (!cleaned) return '';
  const withScheme =
    cleaned.startsWith('http://') || cleaned.startsWith('https://')
      ? cleaned
      : cleaned.includes('.')
        ? `https://${cleaned}`
        : '';
  if (!withScheme) return '';
  try {
    const uri = new URL(withScheme);
    const portPart =
      uri.port && uri.port !== '80' && uri.port !== '443' ? `:${uri.port}` : '';
    return `${uri.protocol}//${uri.hostname}${portPart}`;
  } catch {
    return '';
  }
}

function normalizeBotToken(raw: string | undefined): string {
  let token = cleanSecret(raw).replace(/\s+/g, '');
  token = token
    .replace(/^https?:\/\/api\.telegram\.org\//, '')
    .replace(/^\/+/, '');
  if (token.startsWith('bot') && /^\d/.test(token.slice(3))) {
    token = token.slice(3);
  }
  return token;
}

const getSupabaseUrl = () => sanitizeOriginUrl(process.env.SUPABASE_URL);
const getSupabaseKey = () => cleanSecret(process.env.SUPABASE_KEY).replace(/\s+/g, '');
const getWorkerUrl = () => sanitizeOriginUrl(process.env.CASPER_WORKER_URL);
const getBotUsername = () =>
  cleanSecret(process.env.CASPER_BOT_USERNAME).replace(/^@/, '') || 'CasperBot';
const getBotToken = () => normalizeBotToken(process.env.TELEGRAM_BOT_TOKEN);

function isSupabaseConfigured(): boolean {
  const url = getSupabaseUrl();
  const key = getSupabaseKey();
  return (
    url.startsWith('https://') &&
    !url.includes('your-project.supabase.co') &&
    key.length > 0 &&
    !key.includes('your_supabase_secret')
  );
}

function isWorkerConfigured(): boolean {
  const url = getWorkerUrl();
  return url.startsWith('https://') && !url.includes('your-casper-worker.workers.dev');
}

function isBotTokenConfigured(): boolean {
  const tok = getBotToken();
  return tok.length > 0 && !tok.includes('your_telegram_bot_token') && tok.includes(':');
}

function safeHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

function redactSensitive(raw: string | undefined | null): string {
  let text = raw ?? '';
  if (!text.trim()) return '';
  text = text
    .replace(/bot\d+:[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/(https?:\/\/)[^/\s:]+:[^@\s]+@/g, '$1[REDACTED]@');

  const supaKey = getSupabaseKey();
  if (supaKey.length >= 8) {
    text = text.split(supaKey).join('[REDACTED]');
  }
  const botTok = getBotToken();
  if (botTok.length >= 8) {
    text = text.split(botTok).join('[REDACTED]');
  }
  return text;
}

function toAsciiDigits(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code >= 0x06f0 && code <= 0x06f9) {
      out += String.fromCharCode(0x30 + (code - 0x06f0));
    } else if (code >= 0x0660 && code <= 0x0669) {
      out += String.fromCharCode(0x30 + (code - 0x0660));
    } else {
      out += ch;
    }
  }
  return out;
}

function normalizePhone(raw: string | undefined | null): string | null {
  if (!raw || !raw.trim()) return null;
  let digits = toAsciiDigits(raw).replace(/[^\d+]/g, '');
  if (digits.startsWith('00')) {
    digits = `+${digits.slice(2)}`;
  }
  if (digits.startsWith('09') && digits.length === 11) return `+98${digits.slice(1)}`;
  if (digits.startsWith('9') && digits.length === 10) return `+98${digits}`;
  if (digits.startsWith('989') && digits.length === 12) return `+${digits}`;
  if (digits.startsWith('+989') && digits.length === 13) return digits;
  if (/^\+?\d{10,15}$/.test(digits)) {
    return digits.startsWith('+') ? digits : `+${digits}`;
  }
  return null;
}

function phoneCandidates(normalizedPhone: string): string[] {
  const set = new Set<string>([normalizedPhone]);
  if (normalizedPhone.startsWith('+989') && normalizedPhone.length === 13) {
    set.add(normalizedPhone.slice(1));
    set.add(`0${normalizedPhone.slice(3)}`);
    set.add(`00${normalizedPhone.slice(1)}`);
  }
  return [...set];
}

function hashOtp(userId: string, code: string): string {
  return crypto
    .createHash('sha256')
    .update(`casper_otp:${userId.trim()}:${code.trim()}`)
    .digest('hex');
}

function rawInviteSlug(userId: string): string {
  const trimmed = userId.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = BigInt(trimmed);
    if (n > 0n) {
      return n.toString(36).toUpperCase();
    }
  }
  const digest = crypto.createHash('sha256').update(`casper:${trimmed}`).digest();
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let slug = '';
  for (let i = 0; i < 6; i++) {
    slug += alphabet[digest[i] % alphabet.length];
  }
  return slug;
}

function deterministicInviteCode(userId: string): string {
  return `CSP-${rawInviteSlug(userId)}`;
}

// Local HMAC session tokens used when falling back directly to Supabase without Worker
const FALLBACK_SESSION_SECRET =
  cleanSecret(process.env.SESSION_SECRET) ||
  cleanSecret(process.env.SUPABASE_KEY) ||
  crypto.randomBytes(32).toString('hex');

function signFallbackToken(telegramUserId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: telegramUserId,
      exp: Math.floor(Date.now() / 1000) + 30 * 86400,
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', FALLBACK_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `sb_${payload}.${sig}`;
}

function verifyFallbackToken(authHeader: string | undefined): string | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const raw = authHeader.slice(7).trim();
  if (!raw.startsWith('sb_')) return null;
  const rest = raw.slice(3);
  const dot = rest.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = rest.slice(0, dot);
  const sig = rest.slice(dot + 1);
  const expected = crypto
    .createHmac('sha256', FALLBACK_SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  if (
    sig.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  ) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed?.sub || !parsed?.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return String(parsed.sub);
  } catch {
    return null;
  }
}

async function supabaseFetch(
  relativePath: string,
  init: RequestInit = {},
): Promise<globalThis.Response> {
  const url = getSupabaseUrl();
  const key = getSupabaseKey();
  const headers = new Headers(init.headers);
  headers.set('apikey', key);
  headers.set('Content-Type', 'application/json');
  if (!key.startsWith('sb_secret_')) {
    headers.set('Authorization', `Bearer ${key}`);
  }
  return fetch(`${url}/rest/v1/${relativePath}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(15_000),
  });
}

interface WaitlistRow {
  telegram_user_id: string;
  first_name?: string | null;
  username?: string | null;
  status?: string | null;
  phone_number?: string | null;
  otp_hash?: string | null;
  otp_expires_at?: string | null;
  attempts?: number | null;
  referred_by?: string | null;
  consent_at?: string | null;
  verified_at?: string | null;
  invite_at?: string | null;
  screening_stage?: string | null;
  screening_goal?: string | null;
  screening_motivation?: string | null;
  screening_evidence?: string | null;
  screening_commitment?: string | null;
  signal_score?: number | null;
  ai_score?: number | null;
  ai_verdict?: string | null;
  ai_summary?: string | null;
  total_score?: number | null;
  admin_note?: string | null;
  app_access_granted?: boolean | null;
  admitted_at?: string | null;
  policy_version?: string | null;
  policy_accepted_at?: string | null;
  policy_signature?: string | null;
  screening_invited?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
}

async function findUserByPhoneInSupabase(normalizedPhone: string): Promise<WaitlistRow | null> {
  const candidates = phoneCandidates(normalizedPhone);
  const orFilter = `(${candidates.map((c) => `phone_number.eq.${c}`).join(',')})`;
  const params = new URLSearchParams({
    select: '*',
    or: orFilter,
    order: 'updated_at.desc',
    limit: '1',
  });
  const res = await supabaseFetch(`casper_members?${params.toString()}`);
  if (!res.ok) {
    throw new Error(
      res.status === 401 || res.status === 403
        ? `دسترسی خواندن اطلاعات پرونده مجاز نیست (${res.status}).`
        : `خطا در دریافت اطلاعات از پایگاه‌داده (${res.status})`,
    );
  }
  const rows = (await res.json()) as WaitlistRow[];
  return rows[0] ?? null;
}

async function countSupabaseRows(paramsObj: Record<string, string>): Promise<number> {
  const params = new URLSearchParams({
    select: 'telegram_user_id',
    limit: '1',
    ...paramsObj,
  });
  const res = await supabaseFetch(`casper_members?${params.toString()}`, {
    headers: { Prefer: 'count=exact' },
  });
  if (!res.ok) return 0;
  const contentRange = res.headers.get('Content-Range');
  if (contentRange) {
    const slashIdx = contentRange.indexOf('/');
    if (slashIdx !== -1) {
      const total = Number.parseInt(contentRange.slice(slashIdx + 1), 10);
      if (Number.isFinite(total)) return total;
    }
  }
  const rows = (await res.json().catch(() => [])) as unknown[];
  return Array.isArray(rows) ? rows.length : 0;
}

async function loadSupabaseWaitlistPayload(cleanId: string) {
  const params = new URLSearchParams({
    select: '*',
    telegram_user_id: `eq.${cleanId}`,
    limit: '1',
  });
  const res = await supabaseFetch(`casper_members?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`خواندن اطلاعات پرونده ناموفق بود (${res.status})`);
  }
  const rows = (await res.json()) as WaitlistRow[];
  const row = rows[0] ?? null;
  const status = row?.status ?? 'none';
  const revealed = Boolean(row?.invite_at);
  const code = deterministicInviteCode(cleanId);
  const slug = rawInviteSlug(cleanId);
  const bot = getBotUsername();
  const link = `https://t.me/${bot}?start=ref_${slug}`;
  const policyReqVer = '2026-11';
  const policyOk =
    row?.policy_version === policyReqVer &&
    Boolean(row?.policy_accepted_at) &&
    Boolean(row?.policy_signature);

  let pos = 0;
  let total = 0;
  let refs = 0;
  if (row && status === 'verified') {
    const mine = row.verified_at || row.updated_at || new Date().toISOString();
    const [p, t, r] = await Promise.all([
      countSupabaseRows({ status: 'eq.verified', verified_at: `lte.${mine}` }),
      countSupabaseRows({ status: 'eq.verified' }),
      countSupabaseRows({ status: 'eq.verified', referred_by: `eq.${cleanId}` }),
    ]);
    pos = Math.max(1, p);
    total = Math.max(pos, t);
    refs = Math.max(0, r);
  }

  const nextMilestone = [1, 5, 10].find((m) => m > refs) ?? null;
  const invited = Boolean(row?.screening_invited);
  const stage = row?.screening_stage || 'not_started';
  const open = invited || stage !== 'not_started';

  return {
    ok: true,
    channel_required: false,
    channel_handle: '@CaspierChannel',
    channel_url: 'https://t.me/CaspierChannel',
    telegram_user_id: cleanId,
    phone_number: row?.phone_number ?? null,
    name: row?.first_name?.trim() || 'عضو کاسپیر',
    username: row?.username ?? null,
    status,
    app_access_granted: Boolean(row?.app_access_granted),
    main_app_unlocked: Boolean(row?.app_access_granted),
    policy_version: row?.policy_version ?? null,
    policy_required_version: policyReqVer,
    policy_accepted: policyOk,
    policy_accepted_at: row?.policy_accepted_at ?? null,
    policy_signature: row?.policy_signature ?? null,
    intake_phase: open ? 'screening_open' : 'verify_only',
    screening_invited: invited,
    screening_open: open,
    screening_stage: stage,
    screening_answers: {
      goal: row?.screening_goal ?? '',
      motivation: row?.screening_motivation ?? '',
      evidence: row?.screening_evidence ?? '',
      commitment: row?.screening_commitment ?? '',
    },
    signal_score: row?.signal_score ?? 0,
    ai_score: row?.ai_score ?? null,
    ai_verdict: row?.ai_verdict ?? null,
    ai_summary: row?.ai_summary ?? null,
    total_score: row?.total_score ?? 0,
    admin_note: row?.admin_note ?? null,
    admitted_at: row?.admitted_at ?? null,
    position: pos,
    total_verified: total,
    referrals: refs,
    next_milestone: nextMilestone,
    joined_iso: row?.verified_at ?? row?.created_at ?? null,
    invite_revealed: revealed,
    invite_code: code,
    invite_link: link,
    medals: [
      { id: 'member', unlocked: status === 'verified' },
      { id: 'pioneer', unlocked: status === 'verified' && pos >= 1 && pos <= 100 },
      { id: 'explorer', unlocked: status === 'verified' && revealed },
      { id: 'companion', unlocked: status === 'verified' && refs >= 1 },
      { id: 'bright', unlocked: status === 'verified' && refs >= 5 },
      { id: 'star', unlocked: status === 'verified' && refs >= 10 },
    ],
  };
}

async function proxyToWorker(
  req: express.Request,
  res: express.Response,
): Promise<boolean> {
  const workerBase = getWorkerUrl();
  if (!workerBase) return false;
  try {
    const targetUrl = `${workerBase}${req.originalUrl}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'CasperWeb/2.0',
    };
    const auth = req.header('Authorization');
    if (auth) headers['Authorization'] = auth;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
    }
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body:
        req.method !== 'GET' && req.method !== 'HEAD'
          ? JSON.stringify(req.body ?? {})
          : undefined,
      signal: AbortSignal.timeout(20_000),
    });

    const text = await upstream.text();
    const contentType = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
    res.status(upstream.status);
    res.setHeader('Content-Type', contentType);
    if (contentType.includes('json') && !text.trim().startsWith('<')) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.error === 'string') {
          parsed.error = redactSensitive(parsed.error);
        }
        if (parsed && typeof parsed.message === 'string') {
          parsed.message = redactSensitive(parsed.message);
        }
        res.json(parsed);
        return true;
      } catch {
        // Fall through
      }
    }
    res.send(redactSensitive(text));
    return true;
  } catch {
    return false;
  }
}

async function createApp() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/config-status', (_req, res) => {
    const supaOk = isSupabaseConfigured();
    const workerOk = isWorkerConfigured();
    const botOk = isBotTokenConfigured();
    res.json({
      supabaseConfigured: supaOk,
      workerConfigured: workerOk,
      botTokenConfigured: botOk,
      botUsername: getBotUsername(),
      supabaseHost: supaOk ? safeHost(getSupabaseUrl()) : null,
      workerHost: workerOk ? safeHost(getWorkerUrl()) : null,
    });
  });

  app.post('/api/otp/send', async (req, res) => {
    try {
      const normalized = normalizePhone(req.body?.phone);
      if (!normalized) {
        res.status(400).json({ error: 'شماره موبایل معتبر نیست (مثال: 09123456789)' });
        return;
      }

      if (isWorkerConfigured()) {
        const workerBase = getWorkerUrl();
        try {
          const upstream = await fetch(`${workerBase}/api/otp/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ phone: normalized }),
            signal: AbortSignal.timeout(20_000),
          });
          const text = await upstream.text();
          let data: Record<string, unknown> = {};
          try {
            data = JSON.parse(text);
          } catch {
            data = {};
          }
          const explicitBusinessReject =
            upstream.status === 400 || upstream.status === 403 || upstream.status === 429;
          if (upstream.ok || explicitBusinessReject || !(isSupabaseConfigured() && isBotTokenConfigured())) {
            if (typeof data.error === 'string') data.error = redactSensitive(data.error);
            if (typeof data.message === 'string') data.message = redactSensitive(data.message);
            res.status(upstream.status).json(data);
            return;
          }
        } catch {
          if (!(isSupabaseConfigured() && isBotTokenConfigured())) {
            res.status(502).json({
              error: 'ارتباط با سرور ارسال کد برقرار نشد. وضعیت شبکه را بررسی کنید.',
            });
            return;
          }
        }
      }

      if (!(isSupabaseConfigured() && isBotTokenConfigured())) {
        res.status(503).json({
          error: 'پیکربندی ارتباط با سرور کامل نیست. کلیدهای پروژه را در تنظیمات محیطی قرار دهید.',
        });
        return;
      }

      const row = await findUserByPhoneInSupabase(normalized);
      if (!row) {
        res.status(400).json({
          error:
            'این شماره هنوز در ربات تلگرام ثبت نشده است. ابتدا در ربات Start بزنید و شماره‌تان را ارسال کنید.',
        });
        return;
      }
      if (row.status === 'declined') {
        res.status(400).json({
          error:
            'عضویت این شماره پیش‌تر لغو شده است. برای نام‌نویسی تازه، ربات تلگرام را دوباره Start کنید.',
        });
        return;
      }

      const otpCode = String(100_000 + crypto.randomInt(900_000));
      const otpHash = hashOtp(row.telegram_user_id, otpCode);
      const nowMs = Date.now();
      const expiresIso = new Date(nowMs + 180_000).toISOString();

      const patchRes = await supabaseFetch(
        `casper_members?telegram_user_id=eq.${encodeURIComponent(row.telegram_user_id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({
            otp_hash: otpHash,
            otp_expires_at: expiresIso,
            attempts: 0,
            updated_at: new Date(nowMs).toISOString(),
          }),
        },
      );
      if (!patchRes.ok) {
        res.status(500).json({ error: `ذخیرهٔ کد تأیید انجام نشد (${patchRes.status})` });
        return;
      }

      const tgText =
        '<b>کد ورود به پروندهٔ کاسپیر</b>\n\n' +
        `کد یک‌بارمصرف: <code>${otpCode}</code>\n` +
        'اعتبار این کد ۳ دقیقه است.';
      const tgRes = await fetch(
        `https://api.telegram.org/bot${getBotToken()}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: row.telegram_user_id,
            text: tgText,
            parse_mode: 'HTML',
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      const tgJson = (await tgRes.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
      };
      if (!tgRes.ok || !tgJson.ok) {
        const desc = tgJson.description || '';
        const friendly =
          tgRes.status === 401 || tgRes.status === 404
            ? 'احراز هویت ربات تلگرام با خطا روبه‌رو شد.'
            : /chat not found|blocked/i.test(desc)
              ? 'ربات هنوز در تلگرام شما فعال نشده یا مسدود شده است. ابتدا ربات را در تلگرام Start کنید.'
              : `ارسال پیام توسط ربات تلگرام ناموفق بود (${tgRes.status}).`;
        res.status(502).json({ error: friendly });
        return;
      }

      res.json({
        ok: true,
        sent: true,
        expires_in: 180,
        bot_username: getBotUsername(),
        message: 'کد ۶ رقمی توسط ربات به تلگرام شما ارسال شد.',
      });
    } catch (err) {
      const msg = err instanceof Error ? redactSensitive(err.message) : 'خطا در ارسال کد';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/otp/verify', async (req, res) => {
    try {
      const normalized = normalizePhone(req.body?.phone);
      const cleanCode = toAsciiDigits(String(req.body?.code ?? '')).replace(/\D/g, '');
      if (!normalized || cleanCode.length !== 6) {
        res.status(400).json({ error: 'کد تأیید باید ۶ رقم باشد.' });
        return;
      }

      if (isWorkerConfigured()) {
        const handled = await proxyToWorker(req, res);
        if (handled) return;
      }

      if (!isSupabaseConfigured()) {
        res.status(503).json({ error: 'اتصال به سرویس پایگاه‌داده برقرار نیست.' });
        return;
      }

      const row = await findUserByPhoneInSupabase(normalized);
      if (!row) {
        res.status(400).json({ error: 'پرونده‌ای با این شماره در سامانه پیدا نشد.' });
        return;
      }
      if (!row.otp_hash || !row.otp_expires_at) {
        res.status(400).json({
          error: 'کد فعالی برای این شماره ثبت نشده است. لطفاً درخواست کد جدید بدهید.',
        });
        return;
      }
      const attempts = row.attempts ?? 0;
      if (attempts >= 5) {
        res.status(429).json({
          error: 'تعداد تلاش‌های نادرست بیش از حد مجاز بوده است. لطفاً کد تازه‌ای بگیرید.',
        });
        return;
      }
      const expMs = Date.parse(row.otp_expires_at);
      if (!Number.isFinite(expMs) || expMs < Date.now()) {
        res.status(400).json({
          error: 'کد تأیید منقضی شده است. لطفاً دوباره درخواست کد بدهید.',
        });
        return;
      }

      const expectedHash = hashOtp(row.telegram_user_id, cleanCode);
      const matched =
        expectedHash.length === row.otp_hash.length &&
        crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(row.otp_hash));

      if (!matched) {
        await supabaseFetch(
          `casper_members?telegram_user_id=eq.${encodeURIComponent(row.telegram_user_id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              attempts: attempts + 1,
              updated_at: new Date().toISOString(),
            }),
          },
        );
        res.status(400).json({ error: 'کد ۶ رقمی نادرست است.' });
        return;
      }

      const now = new Date().toISOString();
      await supabaseFetch(
        `casper_members?telegram_user_id=eq.${encodeURIComponent(row.telegram_user_id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            otp_hash: null,
            otp_expires_at: null,
            attempts: 0,
            status: 'verified',
            consent_at: row.consent_at || now,
            verified_at: row.verified_at || now,
            updated_at: now,
          }),
        },
      );

      res.json({
        ok: true,
        verified: true,
        telegram_user_id: row.telegram_user_id,
        session_token: signFallbackToken(row.telegram_user_id),
        name: row.first_name || 'عضو کاسپیر',
      });
    } catch (err) {
      const msg = err instanceof Error ? redactSensitive(err.message) : 'خطا در بررسی کد';
      res.status(500).json({ error: msg });
    }
  });

  app.get('/api/waitlist', async (req, res) => {
    try {
      if (isWorkerConfigured()) {
        const handled = await proxyToWorker(req, res);
        if (handled) return;
      }
      const uid = verifyFallbackToken(req.header('Authorization'));
      if (!uid || !isSupabaseConfigured()) {
        res.status(401).json({ error: 'نشست شما منقضی شده است؛ لطفاً دوباره وارد شوید.' });
        return;
      }
      const payload = await loadSupabaseWaitlistPayload(uid);
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? redactSensitive(err.message) : 'خطای دریافت وضعیت';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/policy/sign', async (req, res) => {
    try {
      if (isWorkerConfigured()) {
        const handled = await proxyToWorker(req, res);
        if (handled) return;
      }
      const uid = verifyFallbackToken(req.header('Authorization'));
      if (!uid || !isSupabaseConfigured()) {
        res.status(401).json({ error: 'نشست امن برقرار نیست.' });
        return;
      }
      if (req.body?.agreed !== true) {
        res.status(400).json({ error: 'برای ادامه لازم است بندهای منشور و خط مشی را بپذیرید.' });
        return;
      }
      const cleanSig = String(req.body?.signature ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 80);
      if (cleanSig.length < 2) {
        res.status(400).json({
          error: 'لطفاً نام و نام خانوادگی خود را به‌عنوان امضای دیجیتال وارد کنید.',
        });
        return;
      }
      const now = new Date().toISOString();
      const patchRes = await supabaseFetch(
        `casper_members?telegram_user_id=eq.${encodeURIComponent(uid)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            policy_version: '2026-11',
            policy_accepted_at: now,
            policy_signature: cleanSig,
            updated_at: now,
          }),
        },
      );
      if (!patchRes.ok) {
        res.status(500).json({ error: `ثبت امضای منشور انجام نشد (${patchRes.status}).` });
        return;
      }
      const payload = await loadSupabaseWaitlistPayload(uid);
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? redactSensitive(err.message) : 'خطا در ثبت امضا';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/invite', async (req, res) => {
    try {
      if (isWorkerConfigured()) {
        const handled = await proxyToWorker(req, res);
        if (handled) return;
      }
      const uid = verifyFallbackToken(req.header('Authorization'));
      if (!uid || !isSupabaseConfigured()) {
        res.status(401).json({ error: 'نشست امن برقرار نیست.' });
        return;
      }
      const now = new Date().toISOString();
      await supabaseFetch(
        `casper_members?telegram_user_id=eq.${encodeURIComponent(uid)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ invite_at: now, updated_at: now }),
        },
      );
      const payload = await loadSupabaseWaitlistPayload(uid);
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? redactSensitive(err.message) : 'خطا در گشودن کد دعوت';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/optout', async (req, res) => {
    try {
      if (isWorkerConfigured()) {
        const handled = await proxyToWorker(req, res);
        if (handled) return;
      }
      const uid = verifyFallbackToken(req.header('Authorization'));
      if (!uid || !isSupabaseConfigured()) {
        res.status(401).json({ error: 'نشست امن برقرار نیست.' });
        return;
      }
      const patchRes = await supabaseFetch(
        `casper_members?telegram_user_id=eq.${encodeURIComponent(uid)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            first_name: null,
            username: null,
            phone_number: null,
            otp_hash: null,
            otp_expires_at: null,
            attempts: 0,
            consent_at: null,
            verified_at: null,
            policy_version: null,
            policy_accepted_at: null,
            policy_signature: null,
            screening_invited: false,
            screening_invited_at: null,
            status: 'declined',
            updated_at: new Date().toISOString(),
          }),
        },
      );
      if (!patchRes.ok) {
        res.status(500).json({ error: `خطا در پاک‌سازی پرونده (${patchRes.status})` });
        return;
      }
      res.json({ ok: true, status: 'declined' });
    } catch (err) {
      const msg = err instanceof Error ? redactSensitive(err.message) : 'خطا در حذف پرونده';
      res.status(500).json({ error: msg });
    }
  });

  // Remaining Worker-backed routes (screening, workspace notes/analyze/relay, admin self-test)
  const workerOnlyRoutes = [
    '/api/screening/submit',
    '/api/workspace/notes',
    '/api/workspace/notes/:id',
    '/api/workspace/analyze',
    '/api/workspace/relay',
    '/api/admin/self-test',
  ];

  app.all(workerOnlyRoutes, async (req, res) => {
    if (isWorkerConfigured()) {
      const handled = await proxyToWorker(req, res);
      if (handled) return;
    }
    if (req.path === '/api/workspace/analyze' && req.method === 'POST') {
      const text = String(req.body?.text ?? '').trim();
      if (text.length < 8) {
        res.status(400).json({ error: 'برای تحلیل، متن کوتاه‌تری کمتر از ۸ نویسه ننویسید.' });
        return;
      }
      const geminiKey = cleanSecret(process.env.GEMINI_API_KEY);
      if (geminiKey.length >= 15) {
        try {
          const gRes = await fetch(
            'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
              body: JSON.stringify({
                contents: [
                  {
                    parts: [
                      {
                        text:
                          'به عنوان همفکر تحلیلی دقیق و بدون کلیشه در کارپوشه کاسپیر، متن زیر را به فارسی روان و حرفه‌ای در ۳ بند کوتاه ساختاردهی کن: ۱) هسته ایده یا مسئله، ۲) ریسک یا نقطه کور پنهان، ۳) گام عملی بعدی.\n\nمتن کاربر:\n' +
                          text.slice(0, 2500),
                      },
                    ],
                  },
                ],
                generationConfig: { temperature: 0.35, maxOutputTokens: 500 },
              }),
              signal: AbortSignal.timeout(12_000),
            },
          );
          if (gRes.ok) {
            const gj = (await gRes.json()) as {
              candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
            };
            const out = gj?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
            if (out) {
              res.json({ ok: true, mode: 'gemini', analysis: out });
              return;
            }
          }
        } catch {
          // Fallback to deterministic structured brief
        }
      }
      const words = text.split(/\s+/).filter(Boolean);
      const hasLink = /https?:\/\//i.test(text);
      const hasNum = /\d/.test(text);
      const analysis =
        `جمع‌بندی ساختاری (${words.length} واژه):\n\n` +
        `۱) هسته ثبت‌شده: «${text.slice(0, 140)}${text.length > 140 ? '…' : ''}»\n` +
        `۲) بررسی مستندات: ${hasLink ? 'پیوند مرجع در متن دیده شد.' : 'افزودن لینک یا شاهد مستند دقت یادداشت را بالاتر می‌برد.'} ${hasNum ? 'شاخص عددی مشخص دارد.' : 'تعیین بازه زمانی یا معیار عددی توصیه می‌شود.'}\n` +
        '۳) گام بعدی: این مورد را در کارپوشه ذخیره کنید یا از طریق رله مستقیم با تیم بررسی در میان بگذارید.';
      res.json({ ok: true, mode: 'structured', analysis });
      return;
    }

    res.status(503).json({ error: 'آدرس سرور امن کاسپیر پیکربندی نشده است.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Caspier web server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp();
