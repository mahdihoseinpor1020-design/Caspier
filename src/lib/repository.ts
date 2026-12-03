import {
  MEDAL_CATALOG,
  type ConnectionConfigStatus,
  type MedalInfo,
  type MemberNoteItem,
  type RelayMessageItem,
  type WaitlistState,
  type WaitlistStatus,
  parseScreeningStage,
  parseWaitlistStatus,
  toAsciiDigits,
  toPersianDigits,
} from '../types/casper';
import { redactSensitive } from './security';
import { userPreferences } from './storage';

export interface OtpDispatchResult {
  normalizedPhone: string;
  expiresInSec: number;
  botUsername: string;
  message: string;
}

export class ChannelMembershipRequiredError extends Error {
  readonly channelUrl: string;
  readonly channelHandle: string;

  constructor(
    message: string,
    channelUrl: string,
    channelHandle = '@CaspierChannel',
  ) {
    super(message);
    this.name = 'ChannelMembershipRequiredError';
    this.channelUrl = channelUrl;
    this.channelHandle = channelHandle;
  }
}

interface WorkerWaitlistDto {
  ok?: boolean;
  channel_required?: boolean;
  channel_handle?: string | null;
  channel_url?: string | null;
  telegram_user_id?: string | null;
  phone_number?: string | null;
  name?: string | null;
  username?: string | null;
  status?: string | null;
  is_admin?: boolean;
  release_mode?: string | null;
  daily_cap?: number;
  app_access_granted?: boolean;
  main_app_unlocked?: boolean;
  policy_version?: string | null;
  policy_required_version?: string;
  policy_accepted?: boolean;
  policy_accepted_at?: string | null;
  policy_signature?: string | null;
  intake_phase?: string | null;
  screening_invited?: boolean;
  screening_open?: boolean;
  screening_stage?: string | null;
  screening_answers?: {
    goal?: string | null;
    motivation?: string | null;
    evidence?: string | null;
    commitment?: string | null;
  } | null;
  signal_score?: number;
  ai_score?: number | null;
  ai_verdict?: string | null;
  ai_summary?: string | null;
  total_score?: number;
  admin_note?: string | null;
  admitted_at?: string | null;
  position?: number;
  total_verified?: number;
  referrals?: number;
  next_milestone?: number | null;
  joined_iso?: string | null;
  invite_revealed?: boolean;
  invite_code?: string | null;
  invite_link?: string | null;
  site_url?: string | null;
  app_url?: string | null;
  medals?: Array<{ id: string; unlocked?: boolean; hint?: string | null }> | null;
  error?: string | null;
}

export function normalizePhone(raw?: string | null): string | null {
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

export function rawInviteSlug(userId: string): string {
  const trimmed = userId.trim();
  if (/^\d+$/.test(trimmed)) {
    try {
      const n = BigInt(trimmed);
      if (n > 0n) {
        return n.toString(36).toUpperCase();
      }
    } catch {
      // Fallback
    }
  }
  // Deterministic fallback hash in browser
  let h = 2166136261;
  for (let i = 0; i < trimmed.length; i++) {
    h ^= trimmed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let slug = '';
  for (let i = 0; i < 6; i++) {
    slug += alphabet[Math.abs((h >>> (i * 4)) + i) % alphabet.length];
  }
  return slug;
}

export function deterministicInviteCode(userId: string): string {
  return `CSP-${rawInviteSlug(userId)}`;
}

export function buildMedals(
  status: WaitlistStatus,
  position: number,
  referrals: number,
  inviteRevealed: boolean,
): MedalInfo[] {
  const isVerified = status === 'verified';
  return MEDAL_CATALOG.map((meta) => {
    switch (meta.id) {
      case 'member':
        return { id: meta.id, unlocked: isVerified, hintFa: meta.defaultHintFa };
      case 'pioneer':
        return {
          id: meta.id,
          unlocked: isVerified && position >= 1 && position <= 100,
          hintFa: meta.defaultHintFa,
        };
      case 'explorer':
        return {
          id: meta.id,
          unlocked: isVerified && inviteRevealed,
          hintFa: meta.defaultHintFa,
        };
      case 'companion':
        return {
          id: meta.id,
          unlocked: isVerified && referrals >= 1,
          hintFa: meta.defaultHintFa,
        };
      case 'bright':
        return {
          id: meta.id,
          unlocked: isVerified && referrals >= 5,
          hintFa:
            referrals >= 1 && referrals <= 4
              ? `${toPersianDigits(5 - referrals)} همراه دیگر باقی‌مانده`
              : meta.defaultHintFa,
        };
      case 'star':
        return {
          id: meta.id,
          unlocked: isVerified && referrals >= 10,
          hintFa:
            referrals >= 1 && referrals <= 9
              ? `${toPersianDigits(10 - referrals)} همراه دیگر باقی‌مانده`
              : meta.defaultHintFa,
        };
    }
  });
}

let cachedBotUsername = 'CasperBot';

function mapWorkerResponse(
  body: WorkerWaitlistDto,
  fallbackUserId: string,
  cachedPhone?: string | null,
): WaitlistState {
  const id = body.telegram_user_id?.trim() || fallbackUserId;
  const chHandle = body.channel_handle?.trim() || '@CaspierChannel';
  const chUrl =
    body.channel_url && body.channel_url.startsWith('https://')
      ? body.channel_url
      : 'https://t.me/CaspierChannel';
  const resolvedSiteUrl =
    body.site_url && body.site_url.startsWith('https://') ? body.site_url : null;

  if (body.channel_required) {
    return {
      telegramUserId: id,
      phoneNumber: body.phone_number ?? cachedPhone ?? null,
      name: body.name?.trim() || 'عضو کاسپیر',
      username: body.username ?? null,
      status: parseWaitlistStatus(body.status ?? 'verified'),
      isAdmin: Boolean(body.is_admin),
      releaseMode: 'pre_launch_curated',
      dailyCap: 3,
      appAccessGranted: false,
      mainAppUnlocked: false,
      policyVersion: body.policy_version ?? null,
      policyRequiredVersion: body.policy_required_version || '2026-11',
      policyAccepted: Boolean(body.policy_accepted),
      policyAcceptedAt: body.policy_accepted_at ?? null,
      policySignature: body.policy_signature ?? null,
      intakePhase: body.intake_phase || 'verify_only',
      screeningInvited: Boolean(body.screening_invited),
      screeningOpen: Boolean(body.screening_open),
      screeningStage: 'not_started',
      screeningAnswers: { goal: '', motivation: '', evidence: '', commitment: '' },
      signalScore: 0,
      totalScore: 0,
      position: 0,
      totalVerified: 0,
      referrals: 0,
      inviteRevealed: false,
      inviteCode: '',
      siteUrl: resolvedSiteUrl,
      appUrl: body.app_url ?? null,
      channelRequired: true,
      channelHandle: chHandle,
      channelUrl: chUrl,
      medals: [],
    };
  }

  const status = parseWaitlistStatus(body.status ?? 'verified');
  if (body.invite_revealed) {
    userPreferences.markInviteRevealed(id);
  }
  const revealed = Boolean(body.invite_revealed) || userPreferences.isInviteRevealed(id);
  const pos = Math.max(status === 'verified' ? 1 : 0, body.position ?? 0);
  const total = Math.max(pos, body.total_verified ?? 0);
  const refs = Math.max(0, body.referrals ?? 0);
  const nextMilestone = body.next_milestone ?? [1, 5, 10].find((x) => x > refs) ?? null;
  const code = body.invite_code?.trim() || deterministicInviteCode(id);
  const slug = rawInviteSlug(id);
  const link =
    body.invite_link?.trim() || `https://t.me/${cachedBotUsername}?start=ref_${slug}`;

  const localMedals = buildMedals(status, pos, refs, revealed);
  const remoteMap = new Map(
    (body.medals ?? []).map((m) => [m.id, m]),
  );
  const mergedMedals: MedalInfo[] = localMedals.map((m) => {
    const remote = remoteMap.get(m.id);
    if (!remote) return m;
    return {
      ...m,
      unlocked: m.unlocked || Boolean(remote.unlocked),
      hintFa: m.hintFa || remote.hint || m.hintFa,
    };
  });

  return {
    telegramUserId: id,
    phoneNumber: body.phone_number ?? cachedPhone ?? null,
    name: body.name?.trim() || 'عضو کاسپیر',
    username: body.username ?? null,
    status,
    isAdmin: Boolean(body.is_admin),
    releaseMode: body.release_mode || 'pre_launch_curated',
    dailyCap: Math.min(3, Math.max(0, body.daily_cap ?? 3)),
    appAccessGranted: Boolean(body.app_access_granted),
    mainAppUnlocked: Boolean(body.main_app_unlocked),
    policyVersion: body.policy_version ?? null,
    policyRequiredVersion: body.policy_required_version || '2026-11',
    policyAccepted: Boolean(body.policy_accepted),
    policyAcceptedAt: body.policy_accepted_at ?? null,
    policySignature: body.policy_signature ?? null,
    intakePhase: body.intake_phase || 'verify_only',
    screeningInvited: Boolean(body.screening_invited),
    screeningOpen: Boolean(body.screening_open),
    screeningStage: parseScreeningStage(body.screening_stage),
    screeningAnswers: {
      goal: body.screening_answers?.goal ?? '',
      motivation: body.screening_answers?.motivation ?? '',
      evidence: body.screening_answers?.evidence ?? '',
      commitment: body.screening_answers?.commitment ?? '',
    },
    signalScore: body.signal_score ?? 0,
    aiScore: body.ai_score ?? null,
    aiVerdict: body.ai_verdict ?? null,
    aiSummary: body.ai_summary ?? null,
    totalScore: body.total_score ?? 0,
    adminNote: body.admin_note ?? null,
    admittedAt: body.admitted_at ?? null,
    position: pos,
    totalVerified: total,
    referrals: refs,
    nextMilestone,
    joinedIso: body.joined_iso ?? null,
    inviteRevealed: revealed,
    inviteCode: code,
    inviteLink: link,
    siteUrl: resolvedSiteUrl,
    appUrl: body.app_url ?? null,
    channelRequired: false,
    channelHandle: chHandle,
    channelUrl: chUrl,
    medals: mergedMedals,
  };
}

function requireToken(): string {
  const tok = userPreferences.getSessionToken();
  if (!tok) {
    throw new Error(
      'نشست امن برقرار نیست؛ لطفاً یک‌بار از بخش حساب خارج شوید و دوباره با کد تلگرام وارد شوید.',
    );
  }
  return tok;
}

async function apiJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; ok: boolean; data: T }> {
  const res = await fetch(path, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  let data = {} as T;
  const raw = await res.text();
  if (raw && !raw.trim().startsWith('<')) {
    try {
      data = JSON.parse(raw) as T;
    } catch {
      data = {} as T;
    }
  }
  return { status: res.status, ok: res.ok, data };
}

export const casperRepository = {
  get botUsername(): string {
    return cachedBotUsername;
  },

  normalizePhone,

  async getConnectionStatus(): Promise<ConnectionConfigStatus> {
    try {
      const { ok, data } = await apiJson<ConnectionConfigStatus>('/api/config-status');
      if (ok && data.botUsername) {
        cachedBotUsername = data.botUsername.replace(/^@/, '') || 'CasperBot';
        return data;
      }
    } catch {
      // Fallback
    }
    return {
      supabaseConfigured: false,
      workerConfigured: false,
      botTokenConfigured: false,
      botUsername: cachedBotUsername,
      supabaseHost: null,
      workerHost: null,
    };
  },

  async sendTelegramOtp(rawPhone: string): Promise<OtpDispatchResult> {
    const normalized = normalizePhone(rawPhone);
    if (!normalized) {
      throw new Error('شماره موبایل معتبر نیست (مثال: 09123456789)');
    }

    const { status, ok, data } = await apiJson<{
      ok?: boolean;
      sent?: boolean;
      success?: boolean;
      status?: string;
      expires_in?: number;
      bot_username?: string;
      channel_required?: boolean;
      channel_handle?: string;
      channel_url?: string;
      message?: string;
      error?: string;
    }>('/api/otp/send', {
      method: 'POST',
      body: JSON.stringify({ phone: normalized }),
    });

    const succeeded =
      ok &&
      (data.ok ||
        data.sent ||
        data.success ||
        data.status?.toLowerCase() === 'sent' ||
        data.status?.toLowerCase() === 'ok');

    if (succeeded) {
      const bot = data.bot_username?.replace(/^@/, '') || cachedBotUsername;
      cachedBotUsername = bot;
      return {
        normalizedPhone: normalized,
        expiresInSec: Math.min(600, Math.max(30, data.expires_in ?? 180)),
        botUsername: bot,
        message:
          redactSensitive(data.message) || 'کد تأیید به تلگرام شما ارسال شد.',
      };
    }

    if (data.channel_required || (status === 403 && data.channel_url)) {
      const ch = data.channel_handle?.trim() || '@CaspierChannel';
      const url =
        data.channel_url && data.channel_url.startsWith('https://')
          ? data.channel_url
          : 'https://t.me/CaspierChannel';
      const msg =
        redactSensitive(data.error) ||
        `برای ورود به اپلیکیشن، ابتدا عضویت خود در کانال رسمی کاسپیر (${ch}) را تکمیل کنید و دوباره امتحان کنید.`;
      throw new ChannelMembershipRequiredError(msg, url, ch);
    }

    throw new Error(
      redactSensitive(data.error) ||
        `پاسخ معتبر از سرور دریافت نشد (کد ${toPersianDigits(status)}).`,
    );
  },

  async verifyTelegramOtp(
    normalizedPhone: string,
    rawCode: string,
  ): Promise<WaitlistState> {
    const cleanCode = toAsciiDigits(rawCode).replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      throw new Error('کد تأیید باید ۶ رقم باشد.');
    }

    const { ok, data } = await apiJson<{
      ok?: boolean;
      verified?: boolean;
      success?: boolean;
      status?: string;
      telegram_user_id?: string;
      session_token?: string;
      name?: string;
      error?: string;
    }>('/api/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ phone: normalizedPhone, code: cleanCode }),
    });

    const succeeded =
      ok &&
      (data.ok ||
        data.verified ||
        data.success ||
        data.status?.toLowerCase() === 'verified' ||
        data.status?.toLowerCase() === 'ok');

    if (!succeeded || !data.telegram_user_id) {
      throw new Error(
        redactSensitive(data.error) || 'کد واردشده نادرست یا منقضی شده است.',
      );
    }

    const resolvedId = data.telegram_user_id.trim();
    const token = data.session_token?.trim() || null;
    userPreferences.saveSession(resolvedId, normalizedPhone, token);

    return this.loadWaitlistState(resolvedId, normalizedPhone, false);
  },

  async loadWaitlistState(
    telegramUserId: string,
    cachedPhone?: string | null,
    forceChannelCheck = false,
  ): Promise<WaitlistState> {
    const cleanId = telegramUserId.trim();
    if (!cleanId) throw new Error('شناسهٔ کاربر نامعتبر است.');

    const token = requireToken();
    const query = forceChannelCheck ? '?check=1' : '';
    const { status, ok, data } = await apiJson<WorkerWaitlistDto>(
      `/api/waitlist${query}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );

    if (ok && data.ok) {
      return mapWorkerResponse(data, cleanId, cachedPhone);
    }
    if (status === 401) {
      throw new Error(
        redactSensitive(data.error) ||
          'نشست شما منقضی شده است؛ لطفاً دوباره وارد شوید.',
      );
    }
    throw new Error(
      redactSensitive(data.error) ||
        `دریافت وضعیت پرونده با خطا روبه‌رو شد (${toPersianDigits(status)}).`,
    );
  },

  async signPolicy(
    telegramUserId: string,
    cachedPhone: string | null | undefined,
    agreed: boolean,
    signature: string,
  ): Promise<WaitlistState> {
    if (!agreed) {
      throw new Error('برای ادامه لازم است بندهای منشور و خط مشی را بپذیرید.');
    }
    const cleanSig = signature.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (cleanSig.length < 2) {
      throw new Error(
        'لطفاً نام و نام خانوادگی خود را به‌عنوان امضای دیجیتال وارد کنید.',
      );
    }
    const token = requireToken();
    const { status, ok, data } = await apiJson<WorkerWaitlistDto>(
      '/api/policy/sign',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ agreed: true, signature: cleanSig }),
      },
    );
    if (ok && data.ok) {
      return mapWorkerResponse(data, telegramUserId, cachedPhone);
    }
    throw new Error(
      redactSensitive(data.error) ||
        `ثبت امضای منشور انجام نشد (${toPersianDigits(status)}).`,
    );
  },

  async submitScreening(
    telegramUserId: string,
    cachedPhone: string | null | undefined,
    goal: string,
    motivation: string,
    commitment: string,
    evidence = '',
  ): Promise<WaitlistState> {
    const token = requireToken();
    const { status, ok, data } = await apiJson<WorkerWaitlistDto>(
      '/api/screening/submit',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          goal: goal.trim(),
          motivation: motivation.trim(),
          evidence: evidence.trim(),
          commitment: commitment.trim(),
        }),
      },
    );
    if (ok && data.ok) {
      return mapWorkerResponse(data, telegramUserId, cachedPhone);
    }
    throw new Error(
      redactSensitive(data.error) ||
        `ثبت پاسخ‌های گزینش انجام نشد (${toPersianDigits(status)}).`,
    );
  },

  async loadWorkspaceNotes(): Promise<MemberNoteItem[]> {
    const token = requireToken();
    const { ok, data } = await apiJson<{
      ok?: boolean;
      notes?: Array<{
        id: number;
        title: string;
        body: string;
        ai_analysis?: string | null;
        created_at?: string | null;
        updated_at?: string | null;
      }>;
      error?: string;
    }>('/api/workspace/notes', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (ok && data.ok) {
      return (data.notes ?? []).map((n) => ({
        id: n.id,
        title: n.title,
        body: n.body,
        aiAnalysis: n.ai_analysis ?? null,
        createdAt: n.created_at ?? null,
        updatedAt: n.updated_at ?? null,
      }));
    }
    throw new Error(
      redactSensitive(data.error) || 'دریافت یادداشت‌های کارپوشه ناموفق بود.',
    );
  },

  async createWorkspaceNote(
    title: string,
    body: string,
    aiAnalysis?: string | null,
  ): Promise<MemberNoteItem> {
    const token = requireToken();
    const { ok, data } = await apiJson<{
      ok?: boolean;
      note?: {
        id: number;
        title: string;
        body: string;
        ai_analysis?: string | null;
        created_at?: string | null;
        updated_at?: string | null;
      };
      error?: string;
    }>('/api/workspace/notes', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        title: title.trim(),
        body: body.trim(),
        ai_analysis: aiAnalysis?.trim() || null,
      }),
    });
    if (ok && data.ok && data.note) {
      return {
        id: data.note.id,
        title: data.note.title,
        body: data.note.body,
        aiAnalysis: data.note.ai_analysis ?? null,
        createdAt: data.note.created_at ?? null,
        updatedAt: data.note.updated_at ?? null,
      };
    }
    throw new Error(redactSensitive(data.error) || 'ذخیرهٔ یادداشت انجام نشد.');
  },

  async deleteWorkspaceNote(noteId: number): Promise<void> {
    const token = requireToken();
    const { status, ok, data } = await apiJson<{ ok?: boolean; error?: string }>(
      `/api/workspace/notes/${noteId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!ok || !data.ok) {
      throw new Error(
        redactSensitive(data.error) ||
          `حذف یادداشت انجام نشد (${toPersianDigits(status)}).`,
      );
    }
  },

  async analyzeWorkspaceBrief(
    text: string,
  ): Promise<{ mode: string; analysis: string }> {
    const token = requireToken();
    const { ok, data } = await apiJson<{
      ok?: boolean;
      mode?: string;
      analysis?: string;
      error?: string;
    }>('/api/workspace/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: text.trim() }),
    });
    if (ok && data.ok && data.analysis) {
      return {
        mode: data.mode || 'structured',
        analysis: data.analysis,
      };
    }
    throw new Error(redactSensitive(data.error) || 'تحلیل متن انجام نشد.');
  },

  async loadRelayMessages(): Promise<RelayMessageItem[]> {
    const token = requireToken();
    const { ok, data } = await apiJson<{
      ok?: boolean;
      messages?: Array<{
        id: number;
        sender_role: string;
        body: string;
        created_at?: string | null;
      }>;
      error?: string;
    }>('/api/workspace/relay', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (ok && data.ok) {
      return (data.messages ?? []).map((m) => ({
        id: m.id,
        senderRole: m.sender_role,
        body: m.body,
        createdAt: m.created_at ?? null,
      }));
    }
    throw new Error(
      redactSensitive(data.error) || 'دریافت پیام‌های رله مستقیم ناموفق بود.',
    );
  },

  async sendRelayMessage(bodyText: string): Promise<RelayMessageItem> {
    const token = requireToken();
    const { ok, data } = await apiJson<{
      ok?: boolean;
      message?: {
        id: number;
        sender_role: string;
        body: string;
        created_at?: string | null;
      };
      error?: string;
    }>('/api/workspace/relay', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ body: bodyText.trim() }),
    });
    if (ok && data.ok && data.message) {
      return {
        id: data.message.id,
        senderRole: data.message.sender_role,
        body: data.message.body,
        createdAt: data.message.created_at ?? null,
      };
    }
    throw new Error(
      redactSensitive(data.error) || 'ارسال پیام به تیم مدیریت ناموفق بود.',
    );
  },

  async runAdminSelfTest(
    telegramUserId: string,
    cachedPhone?: string | null,
  ): Promise<WaitlistState> {
    const token = requireToken();
    const { ok, data } = await apiJson<WorkerWaitlistDto>(
      '/api/admin/self-test',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      },
    );
    if (ok && data.ok) {
      return mapWorkerResponse(data, telegramUserId, cachedPhone);
    }
    throw new Error(
      redactSensitive(data.error) || 'بازنشانی آزمایشی ادمین انجام نشد.',
    );
  },

  async revealInviteCode(
    telegramUserId: string,
    phone?: string | null,
  ): Promise<WaitlistState> {
    const cleanId = telegramUserId.trim();
    const token = requireToken();
    const { status, ok, data } = await apiJson<WorkerWaitlistDto>('/api/invite', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (ok && data.ok) {
      userPreferences.markInviteRevealed(cleanId);
      return mapWorkerResponse(data, cleanId, phone);
    }
    if (status === 403 && data.channel_required) {
      return mapWorkerResponse(data, cleanId, phone);
    }
    throw new Error(
      redactSensitive(data.error) || 'گشودن کد دعوت با خطا مواجه شد.',
    );
  },

  async optOutUser(): Promise<void> {
    const token = requireToken();
    const { ok, data } = await apiJson<{ ok?: boolean; error?: string }>(
      '/api/optout',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!ok || !data.ok) {
      throw new Error(
        redactSensitive(data.error) || 'انصراف و حذف پرونده انجام نشد.',
      );
    }
    userPreferences.clearSession();
  },

  signOut(): void {
    userPreferences.clearSession();
  },
};
