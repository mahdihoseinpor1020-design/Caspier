export type WaitlistStatus =
  | 'none'
  | 'invited'
  | 'awaiting_contact'
  | 'awaiting_otp'
  | 'verified'
  | 'declined';

export const WAITLIST_STATUS_LABELS: Record<WaitlistStatus, string> = {
  none: 'ثبت‌نام نشده',
  invited: 'دعوت‌شده',
  awaiting_contact: 'منتظر شماره',
  awaiting_otp: 'منتظر کد',
  verified: 'احراز‌شده',
  declined: 'لغوشده',
};

export function parseWaitlistStatus(raw?: string | null): WaitlistStatus {
  switch (raw) {
    case 'invited':
    case 'awaiting_contact':
    case 'awaiting_otp':
    case 'verified':
    case 'declined':
      return raw;
    default:
      return 'none';
  }
}

export type ScreeningStage =
  | 'not_started'
  | 'q_goal'
  | 'q_motivation'
  | 'q_commitment'
  | 'under_review'
  | 'ready_for_admin'
  | 'needs_evidence'
  | 'admitted'
  | 'rejected';

export const SCREENING_STAGE_LABELS: Record<ScreeningStage, string> = {
  not_started: 'آغاز گزینش',
  q_goal: 'پرسش ۱: هدف',
  q_motivation: 'پرسش ۲: انگیزه',
  q_commitment: 'پرسش ۳: تعهد',
  under_review: 'در حال ارزیابی سیستمی',
  ready_for_admin: 'آمادهٔ انتخاب مدیریت',
  needs_evidence: 'نیازمند تکمیل توضیح',
  admitted: 'پذیرفته‌شده',
  rejected: 'عدم پذیرش در این دوره',
};

export function parseScreeningStage(raw?: string | null): ScreeningStage {
  if (raw === 'q_evidence') return 'q_commitment';
  switch (raw) {
    case 'not_started':
    case 'q_goal':
    case 'q_motivation':
    case 'q_commitment':
    case 'under_review':
    case 'ready_for_admin':
    case 'needs_evidence':
    case 'admitted':
    case 'rejected':
      return raw;
    default:
      return 'not_started';
  }
}

export function stageNeedsQuestionnaire(stage: ScreeningStage): boolean {
  return (
    stage === 'not_started' ||
    stage === 'q_goal' ||
    stage === 'q_motivation' ||
    stage === 'q_commitment' ||
    stage === 'needs_evidence'
  );
}

export type MedalId =
  | 'member'
  | 'pioneer'
  | 'explorer'
  | 'companion'
  | 'bright'
  | 'star';

export interface MedalMeta {
  id: MedalId;
  titleFa: string;
  storyFa: string;
  defaultHintFa: string;
  editionCode: string;
}

export const MEDAL_CATALOG: MedalMeta[] = [
  {
    id: 'member',
    titleFa: 'عضو کاسپیر',
    storyFa:
      'هویت شما در شبکهٔ کاسپیر ثبت شد و این نشان اولیه به نام شما ضرب شده است.',
    defaultHintFa: 'در ربات تلگرام کاسپیر احراز اولیه را کامل کنید',
    editionCode: 'سری یکم',
  },
  {
    id: 'pioneer',
    titleFa: 'پیش‌گام',
    storyFa:
      'شما در میان ۱۰۰ پروندهٔ نخست شبکه قرار دارید؛ نشانی ماندگار برای آغازگران.',
    defaultHintFa: 'در میان ۱۰۰ پروندهٔ نخست ثبت شوید',
    editionCode: 'نخستین صد نفر',
  },
  {
    id: 'explorer',
    titleFa: 'کاشف',
    storyFa:
      'رمز دعوت اختصاصی خود را گشودید و دسترسی مستقیم برای همراهان جدید فعال شد.',
    defaultHintFa: 'رمز دعوت اختصاصی خود را بگشایید',
    editionCode: 'کلید دعوت',
  },
  {
    id: 'companion',
    titleFa: 'هم‌مسیر',
    storyFa:
      'نخستین همراه با دعوت شما به جمع پیوست و حلقهٔ اولیه شکل گرفت.',
    defaultHintFa: 'نخستین همراه را با پیوند اختصاصی دعوت کنید',
    editionCode: 'همراه یکم',
  },
  {
    id: 'bright',
    titleFa: 'شاخص',
    storyFa:
      'پنج عضو تأییدشده با دعوت شما به جمع پیوستند و اعتبار حلقهٔ شما تثبیت شد.',
    defaultHintFa: '۵ عضو تأییدشده را از مسیر خود بیاورید',
    editionCode: 'رده پنجم',
  },
  {
    id: 'star',
    titleFa: 'ستاره',
    storyFa:
      'ده همراه تازه از مسیر شما به شبکه پیوستند؛ برترین نشان تیتانیومی کاسپیر.',
    defaultHintFa: '۱۰ عضو تأییدشده را به جمع کاسپیر دعوت کنید',
    editionCode: 'نشان دهم',
  },
];

export const MEDAL_META_MAP: Record<MedalId, MedalMeta> = Object.fromEntries(
  MEDAL_CATALOG.map((m) => [m.id, m]),
) as Record<MedalId, MedalMeta>;

export interface MedalInfo {
  id: MedalId;
  unlocked: boolean;
  hintFa: string;
}

export interface ScreeningAnswers {
  goal: string;
  motivation: string;
  evidence: string;
  commitment: string;
}

export interface MemberNoteItem {
  id: number;
  title: string;
  body: string;
  aiAnalysis?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface RelayMessageItem {
  id: number;
  senderRole: string;
  body: string;
  createdAt?: string | null;
}

export interface WaitlistState {
  telegramUserId: string;
  phoneNumber?: string | null;
  name: string;
  username?: string | null;
  status: WaitlistStatus;
  isAdmin: boolean;
  releaseMode: string;
  dailyCap: number;
  appAccessGranted: boolean;
  mainAppUnlocked: boolean;
  policyVersion?: string | null;
  policyRequiredVersion: string;
  policyAccepted: boolean;
  policyAcceptedAt?: string | null;
  policySignature?: string | null;
  intakePhase: string;
  screeningInvited: boolean;
  screeningOpen: boolean;
  screeningStage: ScreeningStage;
  screeningAnswers: ScreeningAnswers;
  signalScore: number;
  aiScore?: number | null;
  aiVerdict?: string | null;
  aiSummary?: string | null;
  totalScore: number;
  adminNote?: string | null;
  admittedAt?: string | null;
  position: number;
  totalVerified: number;
  referrals: number;
  nextMilestone?: number | null;
  joinedIso?: string | null;
  inviteRevealed: boolean;
  inviteCode: string;
  inviteLink?: string | null;
  siteUrl?: string | null;
  appUrl?: string | null;
  channelRequired: boolean;
  channelHandle: string;
  channelUrl: string;
  medals: MedalInfo[];
}

export interface ConnectionConfigStatus {
  supabaseConfigured: boolean;
  workerConfigured: boolean;
  botTokenConfigured: boolean;
  botUsername: string;
  supabaseHost?: string | null;
  workerHost?: string | null;
}

export type LoginStep = 'PHONE_ENTRY' | 'OTP_ENTRY';

export interface LoginUiState {
  step: LoginStep;
  phoneInput: string;
  normalizedPhone: string;
  otpInput: string;
  resendSecondsLeft: number;
  isSendingOtp: boolean;
  isVerifyingOtp: boolean;
  errorMessage: string | null;
  infoMessage: string | null;
  requiredChannelUrl: string | null;
  requiredChannelHandle: string;
  activeBotUsername: string;
}

export interface PolicyFormState {
  agreed: boolean;
  signature: string;
  isSubmitting: boolean;
  errorMessage: string | null;
}

export interface ScreeningFormState {
  stepIndex: number;
  goal: string;
  motivation: string;
  commitment: string;
  isSubmitting: boolean;
  errorMessage: string | null;
}

export interface WorkspaceUiState {
  notes: MemberNoteItem[];
  isLoadingNotes: boolean;
  isSavingNote: boolean;
  isAnalyzing: boolean;
  noteTitleInput: string;
  noteBodyInput: string;
  analyzeInput: string;
  analyzeResult: string | null;
  analyzeMode: string | null;
  relayMessages: RelayMessageItem[];
  isLoadingRelay: boolean;
  isSendingRelay: boolean;
  relayInput: string;
}

export type AppSessionState =
  | { kind: 'checking' }
  | { kind: 'unauthenticated' }
  | { kind: 'authenticated'; telegramUserId: string; phoneNumber?: string | null };

export type WaitlistUiState =
  | { kind: 'loading' }
  | { kind: 'success'; waitlist: WaitlistState }
  | { kind: 'error'; message: string };

export function toPersianDigits(input: string | number): string {
  if (typeof input === 'number') {
    const formatted = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 }).format(
      Math.trunc(input),
    );
    return toPersianDigits(formatted);
  }
  const map = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) {
      out += map[code - 48];
    } else {
      out += ch;
    }
  }
  return out;
}

export function toAsciiDigits(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code >= 0x06f0 && code <= 0x06f9) {
      out += String.fromCharCode(48 + (code - 0x06f0));
    } else if (code >= 0x0660 && code <= 0x0669) {
      out += String.fromCharCode(48 + (code - 0x0660));
    } else {
      out += ch;
    }
  }
  return out;
}

export function maskPhone(phone?: string | null): string {
  if (!phone || !phone.trim()) return '';
  if (phone.length < 7) return '••••';
  return `${phone.slice(0, 4)}••••${phone.slice(-3)}`;
}

export const CASPER_STRINGS = {
  appName: 'کاسپیر',
  brandCasper: 'کاسپیر',
  tagline: 'کاسپیر · معماری اختصاصی و احراز امن',
  secretsHint:
    'برای اتصال، کلیدهای پروژه یا آدرس سرور امن را در تنظیمات مخزن قرار دهید.',
  shareAdmissionText:
    'دعوت‌نامهٔ دسترسی به کاسپیر. از این مسیر مستقیم می‌توانید پروندهٔ عضویت خود را ثبت و تأیید کنید:',
} as const;
