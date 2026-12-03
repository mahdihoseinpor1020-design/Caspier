import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  LogOut,
  Megaphone,
  PenTool,
  RefreshCw,
  RotateCcw,
  Share2,
  Trash2,
} from 'lucide-react';
import {
  AnimatedAppleCheckmark,
  DirectRelayCard,
  EditorialDivider,
  EditorialStatusPill,
  GalleryQuotationCallout,
  HairlineMetricStrip,
  LiquidGlassSurface,
  MonoMetaLabel,
} from '../components/CasperUiPrimitives';
import { InteractiveCasperLogo } from '../components/Interactive3DLogo';
import { MedalInspectorSheet, MedalTile } from '../components/MedalGraphics';
import { openExternalWebUrl, openTelegramUrl } from '../lib/security';
import {
  CASPER_STRINGS,
  SCREENING_STAGE_LABELS,
  WAITLIST_STATUS_LABELS,
  stageNeedsQuestionnaire,
  toPersianDigits,
  type MedalInfo,
  type PolicyFormState,
  type ScreeningFormState,
  type WaitlistState,
  type WaitlistUiState,
  type WorkspaceUiState,
} from '../types/casper';

interface AdmissionGateScreenProps {
  waitlistState: WaitlistUiState;
  policyForm: PolicyFormState;
  screeningForm: ScreeningFormState;
  workspaceState: WorkspaceUiState;
  isMutating: boolean;
  botUsername: string;
  onLogoTapBurst: () => void;
  onRefresh: () => void;
  onPolicyAgreedChange: (agreed: boolean) => void;
  onPolicySignatureChange: (val: string) => void;
  onSubmitPolicy: () => void;
  onGoalChange: (val: string) => void;
  onMotivationChange: (val: string) => void;
  onCommitmentChange: (val: string) => void;
  onNextScreeningStep: () => void;
  onPrevScreeningStep: () => void;
  onGoToScreeningStep: (idx: number) => void;
  onRevealInvite: () => void;
  onRelayInputChange: (val: string) => void;
  onSendRelay: () => void;
  onRefreshRelay: () => void;
  onRunAdminSelfTest: () => void;
  onOptOut: () => void;
  onSignOut: () => void;
  onShowMessage: (msg: string) => void;
}

const POLICY_CLAUSES: ReadonlyArray<readonly [string, string]> = [
  [
    '۱. اصالت و صداقت داده‌ها',
    'تمامی اطلاعات، شواهد و پاسخ‌های ثبت‌شده باید واقعی، اختصاصی و متعلق به خود شما باشد؛ اطلاعات ساختگی موجب لغو پرونده است.',
  ],
  [
    '۲. حفظ عضویت رسمی',
    'عضویت فعال در کانال رسمی کاسپیر (@CaspierChannel) برای پایداری احراز هویت و دریافت پیام‌های برگزیدگان الزامی است.',
  ],
  [
    '۳. گزینش مرحله‌ای با ظرفیت محدود',
    'در نوبت نخست فقط احراز هویت انجام می‌شود؛ پرسش‌نامه پس از گشایش مدیریت و انتخاب رسمی برایتان فعال می‌گردد.',
  ],
  [
    '۴. حریم خصوصی و اختیار مالکیت',
    'شماره و داده‌های پرونده صرفاً برای احراز امن و بررسی اختصاصی استفاده می‌شود و هر لحظه با «حذف پرونده» پاک خواهد شد.',
  ],
];

export function AdmissionGateScreen({
  waitlistState,
  policyForm,
  screeningForm,
  workspaceState,
  isMutating,
  botUsername,
  onLogoTapBurst,
  onRefresh,
  onPolicyAgreedChange,
  onPolicySignatureChange,
  onSubmitPolicy,
  onGoalChange,
  onMotivationChange,
  onCommitmentChange,
  onNextScreeningStep,
  onPrevScreeningStep,
  onGoToScreeningStep,
  onRevealInvite,
  onRelayInputChange,
  onSendRelay,
  onRefreshRelay,
  onRunAdminSelfTest,
  onOptOut,
  onSignOut,
  onShowMessage,
}: AdmissionGateScreenProps) {
  const [selectedMedal, setSelectedMedal] = useState<MedalInfo | null>(null);
  const [showOptOutConfirm, setShowOptOutConfirm] = useState(false);

  const handleCopyInvite = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onShowMessage('کد و پیوند دعوت در حافظه کپی شد.');
    } catch {
      onShowMessage('امکان کپی خودکار در این مرورگر نبود.');
    }
  };

  const handleShareInvite = async (st: WaitlistState) => {
    const link = st.inviteLink ?? '';
    const shareMsg = `${CASPER_STRINGS.shareAdmissionText}\n${link}`;
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'دعوت به کاسپیر',
          text: shareMsg,
          url: link || undefined,
        });
        return;
      } catch {
        // User cancelled or share unsupported; fall back to copy
      }
    }
    await handleCopyInvite(shareMsg);
  };

  return (
    <div className="flex min-h-dvh w-full justify-center">
      <div className="flex w-full max-w-[560px] flex-col items-center px-[22px] py-3.5">
        <header className="flex w-full items-center justify-between">
          <button
            type="button"
            onClick={onSignOut}
            data-testid="sign_out_button"
            className="tactile-press flex h-12 items-center gap-1.5 rounded-full border border-[var(--casper-hairline)] bg-[var(--casper-surface)] px-3.5 text-[13px] font-medium text-[var(--casper-text-secondary)]"
          >
            <LogOut size={16} className="text-[var(--casper-accent-highlight)]" />
            <span>خروج</span>
          </button>

          <div className="flex flex-col items-center">
            <span className="text-[16px] font-bold text-[var(--casper-ink)]">
              {CASPER_STRINGS.brandCasper}
            </span>
            <MonoMetaLabel highlight>گزینش روزانه ۰ تا ۳ پرونده</MonoMetaLabel>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            data-testid="refresh_admission_button"
            aria-label="به‌روزرسانی پرونده"
            className="tactile-press flex h-12 w-12 items-center justify-center rounded-full text-[var(--casper-muted)] hover:bg-[var(--casper-surface-muted)]/40"
          >
            <RefreshCw size={19} />
          </button>
        </header>

        <div className="mt-1.5 mb-1">
          <InteractiveCasperLogo onTapBurst={onLogoTapBurst} size={142} />
        </div>

        {waitlistState.kind === 'loading' && (
          <div className="mt-6 flex flex-col items-center">
            <p className="text-[18px] font-semibold text-[var(--casper-ink)]">
              در حال بازیابی پرونده...
            </p>
            <div className="mt-4 h-7 w-7 animate-spin rounded-full border-2 border-[var(--casper-hairline)] border-t-[var(--casper-accent)]" />
          </div>
        )}

        {waitlistState.kind === 'error' && (
          <div className="mt-3 flex w-full flex-col items-center text-center">
            <h2 className="text-[20px] font-bold text-[var(--casper-ink)]">
              ارتباط با سرور برقرار نشد
            </h2>
            <p className="mt-2 text-[14px] text-[var(--casper-text-secondary)]">
              {waitlistState.message}
            </p>
            <button
              type="button"
              onClick={onRefresh}
              data-testid="retry_admission_button"
              className="tactile-press mt-5 flex h-[50px] w-full items-center justify-center rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
            >
              تلاش دوباره
            </button>
          </div>
        )}

        {waitlistState.kind === 'success' && (
          <AdmissionBody
            state={waitlistState.waitlist}
            policyForm={policyForm}
            form={screeningForm}
            workspaceState={workspaceState}
            isMutating={isMutating}
            botUsername={botUsername}
            onPolicyAgreedChange={onPolicyAgreedChange}
            onPolicySignatureChange={onPolicySignatureChange}
            onSubmitPolicy={onSubmitPolicy}
            onGoalChange={onGoalChange}
            onMotivationChange={onMotivationChange}
            onCommitmentChange={onCommitmentChange}
            onNextStep={onNextScreeningStep}
            onPrevStep={onPrevScreeningStep}
            onGoToStep={onGoToScreeningStep}
            onMedalClick={setSelectedMedal}
            onRevealInvite={onRevealInvite}
            onVerifyChannel={onRefresh}
            onRelayInputChange={onRelayInputChange}
            onSendRelay={onSendRelay}
            onRefreshRelay={onRefreshRelay}
            onRunAdminSelfTest={onRunAdminSelfTest}
            onCopyInvite={(txt) => void handleCopyInvite(txt)}
            onShareInvite={(st) => void handleShareInvite(st)}
            onOpenUrl={(url) => openTelegramUrl(url, onShowMessage)}
            onOpenWeb={openExternalWebUrl}
            onRequestOptOut={() => setShowOptOutConfirm(true)}
          />
        )}

        <div className="mt-7 mb-4 text-center">
          <MonoMetaLabel className="opacity-60">
            {CASPER_STRINGS.tagline}
          </MonoMetaLabel>
        </div>
      </div>

      {selectedMedal && (
        <MedalInspectorSheet
          medal={selectedMedal}
          onDismiss={() => setSelectedMedal(null)}
        />
      )}

      {showOptOutConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowOptOutConfirm(false)}
        >
          <div
            className="animate-casper-pop w-full max-w-[380px] rounded-[24px] border border-[var(--casper-hairline)] bg-[var(--casper-surface)] p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[18px] font-bold text-[var(--casper-ink)]">
              پاک‌سازی کامل پرونده؟
            </h3>
            <p className="mt-2 text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
              نام، شمارهٔ همراه، امضای منشور، پاسخ‌های گزینش و شناسهٔ تلگرام شما از سامانه حذف خواهد شد.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowOptOutConfirm(false)}
                className="h-10 rounded-full px-4 text-[13px] font-medium text-[var(--casper-accent-highlight)]"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowOptOutConfirm(false);
                  onOptOut();
                }}
                data-testid="confirm_opt_out_button"
                className="h-10 rounded-full bg-[var(--casper-bad)] px-5 text-[13px] font-medium text-white"
              >
                بله، حذف شود
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AdmissionBody({
  state,
  policyForm,
  form,
  workspaceState,
  isMutating,
  botUsername,
  onPolicyAgreedChange,
  onPolicySignatureChange,
  onSubmitPolicy,
  onGoalChange,
  onMotivationChange,
  onCommitmentChange,
  onNextStep,
  onPrevStep,
  onGoToStep,
  onMedalClick,
  onRevealInvite,
  onVerifyChannel,
  onRelayInputChange,
  onSendRelay,
  onRefreshRelay,
  onRunAdminSelfTest,
  onCopyInvite,
  onShareInvite,
  onOpenUrl,
  onOpenWeb,
  onRequestOptOut,
}: {
  state: WaitlistState;
  policyForm: PolicyFormState;
  form: ScreeningFormState;
  workspaceState: WorkspaceUiState;
  isMutating: boolean;
  botUsername: string;
  onPolicyAgreedChange: (agreed: boolean) => void;
  onPolicySignatureChange: (val: string) => void;
  onSubmitPolicy: () => void;
  onGoalChange: (val: string) => void;
  onMotivationChange: (val: string) => void;
  onCommitmentChange: (val: string) => void;
  onNextStep: () => void;
  onPrevStep: () => void;
  onGoToStep: (idx: number) => void;
  onMedalClick: (m: MedalInfo) => void;
  onRevealInvite: () => void;
  onVerifyChannel: () => void;
  onRelayInputChange: (val: string) => void;
  onSendRelay: () => void;
  onRefreshRelay: () => void;
  onRunAdminSelfTest: () => void;
  onCopyInvite: (txt: string) => void;
  onShareInvite: (st: WaitlistState) => void;
  onOpenUrl: (url: string) => void;
  onOpenWeb: (url: string) => void;
  onRequestOptOut: () => void;
}) {
  if (state.channelRequired) {
    return (
      <div className="flex w-full flex-col items-center text-center">
        <MonoMetaLabel highlight>تأیید عضویت کانال</MonoMetaLabel>
        <h2 className="mt-2 text-[22px] font-bold text-[var(--casper-ink)]">
          تأیید عضویت در کانال رسمی
        </h2>
        <p className="mt-2 text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
          برای حفظ یکپارچگی جمع، عضویت شما در {state.channelHandle} پیش از ادامه بررسی می‌شود.
        </p>
        <div className="mt-5 w-full">
          <LiquidGlassSurface tintWarm>
            <button
              type="button"
              onClick={() => onOpenUrl(state.channelUrl)}
              data-testid="channel_gate_join_button"
              className="tactile-press flex h-[50px] w-full items-center justify-center gap-2 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
            >
              <Megaphone size={18} />
              <span>عضویت در کانال ({state.channelHandle})</span>
            </button>
            <button
              type="button"
              onClick={onVerifyChannel}
              data-testid="channel_gate_verify_button"
              className="tactile-press mt-2.5 flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-ink)]"
            >
              <CheckCircle2 size={18} className="text-[var(--casper-ok)]" />
              <span>عضو شدم · بررسی و ادامه</span>
            </button>
          </LiquidGlassSurface>
        </div>
      </div>
    );
  }

  if (state.status !== 'verified') {
    return (
      <div className="flex w-full flex-col items-center text-center">
        <h2 className="text-[20px] font-bold text-[var(--casper-ink)]">
          احراز هویت اولیه — {state.name}
        </h2>
        <p className="mt-2 text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
          وضعیت فعلی: {WAITLIST_STATUS_LABELS[state.status]}. ابتدا در ربات تلگرام تأیید شماره را کامل کنید.
        </p>
        <button
          type="button"
          onClick={() => onOpenUrl(`https://t.me/${botUsername}`)}
          data-testid="open_bot_complete_admission_button"
          className="tactile-press mt-4 flex h-[50px] w-full items-center justify-center rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
        >
          گشودن ربات تلگرام (@{botUsername})
        </button>
      </div>
    );
  }

  if (!state.policyAccepted) {
    return (
      <div className="flex w-full flex-col items-center">
        <PolicyCharterGateCard
          state={state}
          policyForm={policyForm}
          onAgreedChange={onPolicyAgreedChange}
          onSignatureChange={onPolicySignatureChange}
          onSubmit={onSubmitPolicy}
        />
        <button
          type="button"
          onClick={onRequestOptOut}
          disabled={isMutating}
          data-testid="policy_opt_out_button"
          className="mt-3.5 flex h-12 items-center gap-1.5 px-3 text-[13px] font-medium text-[var(--casper-bad)] disabled:opacity-50"
        >
          <Trash2 size={16} />
          <span>انصراف و حذف پرونده</span>
        </button>
      </div>
    );
  }

  const unlockedCount = state.medals.filter((m) => m.unlocked).length;
  const medalRows = [state.medals.slice(0, 3), state.medals.slice(3, 6)];

  return (
    <div className="flex w-full flex-col items-center">
      {!state.screeningOpen && state.screeningStage === 'not_started' ? (
        <VerifyOnlyConfirmedCard state={state} />
      ) : stageNeedsQuestionnaire(state.screeningStage) ? (
        <EditorialScreeningFlow
          state={state}
          form={form}
          onGoalChange={onGoalChange}
          onMotivationChange={onMotivationChange}
          onCommitmentChange={onCommitmentChange}
          onNext={onNextStep}
          onPrev={onPrevStep}
          onGoToStep={onGoToStep}
        />
      ) : (
        <OpenEditorialDossier state={state} />
      )}

      <EditorialDivider className="my-6" />

      <div className="flex w-full items-center justify-between">
        <div>
          <MonoMetaLabel>مدال‌های فلزی</MonoMetaLabel>
          <h3 className="mt-0.5 text-[18px] font-bold text-[var(--casper-ink)]">
            کلکسیون نشان‌ها
          </h3>
        </div>
        <EditorialStatusPill
          label={`${toPersianDigits(unlockedCount)} از ${toPersianDigits(state.medals.length)}`}
        />
      </div>

      <div className="mt-3.5 flex w-full flex-col gap-2.5">
        {medalRows.map((row, rIdx) => (
          <div key={rIdx} className="grid grid-cols-3 gap-2.5">
            {row.map((medal, cIdx) => (
              <MedalTile
                key={medal.id}
                medal={medal}
                index={rIdx * 3 + cIdx}
                onClick={() => onMedalClick(medal)}
              />
            ))}
          </div>
        ))}
      </div>

      <EditorialDivider className="my-6" />

      <div className="flex w-full items-center justify-between">
        <div>
          <MonoMetaLabel>دعوت شخصی</MonoMetaLabel>
          <h3 className="mt-0.5 text-[18px] font-bold text-[var(--casper-ink)]">
            کلید دعوت اختصاصی
          </h3>
        </div>
        {state.inviteRevealed && (
          <EditorialStatusPill label="گشوده‌شده" tone="ok" />
        )}
      </div>

      <div className="mt-2.5 w-full">
        {!state.inviteRevealed ? (
          <>
            <p className="text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
              با گشودن کلید دعوت، نشان «کاشف» نیز برای پروندهٔ شما ضرب می‌شود.
            </p>
            <button
              type="button"
              onClick={onRevealInvite}
              data-testid="reveal_invite_button"
              className="tactile-press mt-3.5 flex h-[50px] w-full items-center justify-center gap-2 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
            >
              <Eye size={18} />
              <span>گشودن کلید دعوت</span>
            </button>
          </>
        ) : (
          <div className="animate-casper-enter">
            <LiquidGlassSurface tintWarm>
              <p
                dir="ltr"
                className="font-mono-casper text-center text-[24px] font-bold tracking-[0.22em] text-[var(--casper-accent-highlight)]"
              >
                {state.inviteCode}
              </p>
              {state.inviteLink && (
                <button
                  type="button"
                  onClick={() => onOpenUrl(state.inviteLink!)}
                  data-testid="open_telegram_invite_link"
                  dir="ltr"
                  className="font-mono-casper mt-1.5 w-full truncate rounded-lg py-1.5 text-center text-[12px] text-[var(--casper-text-secondary)] hover:underline"
                >
                  {state.inviteLink}
                </button>
              )}
              <div className="mt-3 flex gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    onCopyInvite(
                      `${state.inviteCode}\n${state.inviteLink ?? ''}`.trim(),
                    )
                  }
                  data-testid="copy_invite_button"
                  className="tactile-press flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-ink)]"
                >
                  <Copy size={16} />
                  <span>کپی</span>
                </button>
                <button
                  type="button"
                  onClick={() => onShareInvite(state)}
                  data-testid="share_invite_button"
                  className="tactile-press flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
                >
                  <Share2 size={16} />
                  <span>دعوت</span>
                </button>
              </div>
            </LiquidGlassSurface>
          </div>
        )}
      </div>

      <div className="mt-6 w-full">
        <DirectRelayCard
          messages={workspaceState.relayMessages}
          relayInput={workspaceState.relayInput}
          isLoading={workspaceState.isLoadingRelay}
          isSending={workspaceState.isSendingRelay}
          onRelayInputChange={onRelayInputChange}
          onSendRelay={onSendRelay}
          onRefreshRelay={onRefreshRelay}
        />
      </div>

      <div className="mt-4 flex w-full flex-col items-center gap-2.5">
        {state.appUrl && (
          <button
            type="button"
            onClick={() => onOpenWeb(state.appUrl!)}
            data-testid="download_latest_apk_button"
            className="tactile-press flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-accent)]/45 text-[14px] font-medium text-[var(--casper-accent-highlight)]"
          >
            <Download size={17} />
            <span>دریافت آخرین نسخه رسمی</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => onOpenUrl(state.channelUrl)}
          data-testid="open_official_channel_button"
          className="tactile-press flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-text-secondary)]"
        >
          <ExternalLink size={16} />
          <span>کانال رسمی ({state.channelHandle})</span>
        </button>

        {state.isAdmin && (
          <button
            type="button"
            onClick={onRunAdminSelfTest}
            disabled={isMutating}
            data-testid="admin_selftest_button"
            className="tactile-press flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-accent)]/50 bg-[var(--casper-accent-soft)] text-[14px] font-medium text-[var(--casper-accent-highlight)] disabled:opacity-50"
          >
            <RotateCcw size={17} />
            <span>بازنشانی آزمایشی ادمین (تست از گام اول)</span>
          </button>
        )}

        <button
          type="button"
          onClick={onRequestOptOut}
          disabled={isMutating}
          data-testid="opt_out_button"
          className="flex h-12 items-center gap-1.5 px-4 text-[13px] font-medium text-[var(--casper-bad)] disabled:opacity-50"
        >
          <Trash2 size={16} />
          <span>حذف پرونده از سامانه</span>
        </button>
      </div>
    </div>
  );
}

function PolicyCharterGateCard({
  state,
  policyForm,
  onAgreedChange,
  onSignatureChange,
  onSubmit,
}: {
  state: WaitlistState;
  policyForm: PolicyFormState;
  onAgreedChange: (agreed: boolean) => void;
  onSignatureChange: (val: string) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="flex w-full flex-col items-center">
      <EditorialStatusPill
        label={`منشور نسخهٔ ${toPersianDigits(state.policyRequiredVersion)}`}
      />
      <h2 className="mt-2.5 text-center text-[22px] font-bold text-[var(--casper-ink)]">
        قوانین، مقررات و خط مشی کاسپیر
      </h2>
      <p className="mt-1.5 text-center text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
        {state.name} گرامی، پیش از فعال‌سازی پرونده و ورود به مراحل گزینش، منشور زیر را بخوانید و با امضای دیجیتال تأیید کنید.
      </p>

      <div className="mt-4 w-full">
        <LiquidGlassSurface tintWarm radiusClass="rounded-[24px]">
          {POLICY_CLAUSES.map(([title, body], idx) => (
            <div key={title}>
              <h3 className="text-[14px] font-bold text-[var(--casper-ink)]">
                {title}
              </h3>
              <p className="mt-1 text-[13px] leading-relaxed text-[var(--casper-text-secondary)]">
                {body}
              </p>
              {idx < POLICY_CLAUSES.length - 1 && (
                <EditorialDivider className="my-2.5" />
              )}
            </div>
          ))}

          <EditorialDivider className="my-3.5" />

          <label
            data-testid="policy_agree_row"
            className="flex cursor-pointer items-start gap-2.5 rounded-xl py-1"
          >
            <input
              type="checkbox"
              checked={policyForm.agreed}
              onChange={(e) => onAgreedChange(e.target.checked)}
              data-testid="policy_agree_checkbox"
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--casper-accent)]"
            />
            <span className="text-[13px] font-semibold leading-relaxed text-[var(--casper-ink)]">
              بندهای چهارگانهٔ منشور، مقررات و خط مشی حریم خصوصی کاسپیر را خواندم و می‌پذیرم.
            </span>
          </label>

          <div className="mt-3">
            <label className="mb-1.5 block text-[12px] font-medium text-[var(--casper-text-secondary)]">
              امضای دیجیتال (نام و نام خانوادگی)
            </label>
            <div className="relative flex items-center">
              <PenTool
                size={16}
                className="pointer-events-none absolute right-3.5 text-[var(--casper-accent-highlight)]"
              />
              <input
                type="text"
                value={policyForm.signature}
                onChange={(e) => onSignatureChange(e.target.value)}
                placeholder="نام کامل خود را بنویسید..."
                data-testid="policy_signature_input"
                className="h-12 w-full rounded-2xl border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] pr-10 pl-3.5 text-[14px] text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/65 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
              />
            </div>
          </div>

          {policyForm.errorMessage && (
            <p className="mt-2.5 text-[12px] text-[var(--casper-bad)]">
              {policyForm.errorMessage}
            </p>
          )}

          <button
            type="button"
            onClick={onSubmit}
            disabled={
              policyForm.isSubmitting ||
              !policyForm.agreed ||
              policyForm.signature.trim().length < 2
            }
            data-testid="policy_submit_button"
            className="tactile-press mt-4 flex h-[50px] w-full items-center justify-center gap-2 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-35"
          >
            {policyForm.isSubmitting ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                <span>در حال ثبت امضا...</span>
              </>
            ) : (
              <span>تایید و امضای دیجیتال منشور</span>
            )}
          </button>
        </LiquidGlassSurface>
      </div>
    </div>
  );
}

function VerifyOnlyConfirmedCard({ state }: { state: WaitlistState }) {
  return (
    <div
      data-testid="verify_only_confirmed_card"
      className="flex w-full flex-col items-center text-center"
    >
      <AnimatedAppleCheckmark size={78} />
      <EditorialStatusPill
        label="احراز هویت سرور کامل شد"
        tone="ok"
        className="mt-3.5"
      />
      <h2 className="mt-2.5 text-[22px] font-bold text-[var(--casper-ink)]">
        هویت شما در کاسپیر تأیید شده است
      </h2>
      <p className="mt-2 text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
        پرسش‌های گزینش در این مرحله برای کاربران بسته نگه داشته شده است. به محض گشایش نوبت توسط مدیریت، پیام «شما انتخاب شدید!» برایتان در تلگرام ارسال شده و همین صفحه برای پاسخگویی باز می‌شود.
      </p>

      <div className="mt-4 w-full">
        <LiquidGlassSurface paddingClass="p-4">
          <HairlineMetricStrip
            metrics={[
              {
                value: toPersianDigits(state.position),
                label: 'شماره پرونده',
                highlight: true,
              },
              { value: toPersianDigits(state.referrals), label: 'دعوت موفق' },
              {
                value: toPersianDigits(state.totalVerified),
                label: 'کل تاییدشده‌ها',
              },
            ]}
          />
          {state.policySignature && (
            <>
              <EditorialDivider className="my-2" />
              <p className="text-center text-[12px] text-[var(--casper-muted)]">
                منشور امضاشده توسط: {state.policySignature}
              </p>
            </>
          )}
        </LiquidGlassSurface>
      </div>
    </div>
  );
}

function EditorialScreeningFlow({
  state,
  form,
  onGoalChange,
  onMotivationChange,
  onCommitmentChange,
  onNext,
  onPrev,
  onGoToStep,
}: {
  state: WaitlistState;
  form: ScreeningFormState;
  onGoalChange: (val: string) => void;
  onMotivationChange: (val: string) => void;
  onCommitmentChange: (val: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onGoToStep: (idx: number) => void;
}) {
  const shortLabels = ['هدف', 'انگیزه', 'تعهد'];
  const prompts = [
    'به طور دقیق و شفاف، چه چیزی را می‌خواهید با کاسپیر بسازید یا به سرانجام برسانید؟',
    'چرا این مسیر در همین مقطع برایتان جدی است و چه چیزی انگیزه اصلی شما را می‌سازد؟',
    'هفتگی چند ساعت مشخص می‌گذارید و نخستین خروجی ملموس شما طی ۱۴ روز آینده چیست؟',
  ];
  const currentVal =
    form.stepIndex === 0
      ? form.goal
      : form.stepIndex === 1
        ? form.motivation
        : form.commitment;
  const onChange =
    form.stepIndex === 0
      ? onGoalChange
      : form.stepIndex === 1
        ? onMotivationChange
        : onCommitmentChange;
  const progressPct = ((form.stepIndex + 1) / 3) * 100;

  return (
    <div className="flex w-full flex-col items-center">
      <MonoMetaLabel highlight>
        گام {toPersianDigits(form.stepIndex + 1)} از ۳ · {state.name}
      </MonoMetaLabel>

      <div className="mt-2.5 h-[3px] w-full overflow-hidden rounded-full bg-[var(--casper-hairline)]">
        <div
          className="h-full rounded-full bg-[var(--casper-accent)] transition-all duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <div className="mt-2 flex w-full items-center justify-between">
        {shortLabels.map((lbl, idx) => {
          const isActive = idx === form.stepIndex;
          return (
            <button
              key={lbl}
              type="button"
              onClick={() => onGoToStep(idx)}
              data-testid={`screening_step_tab_${idx}`}
              className={`h-11 px-2 text-[13px] ${
                isActive
                  ? 'font-bold text-[var(--casper-accent-highlight)]'
                  : 'text-[var(--casper-muted)]'
              }`}
            >
              {toPersianDigits(idx + 1)}. {lbl}
            </button>
          );
        })}
      </div>

      {(state.screeningStage === 'needs_evidence' || state.adminNote) && (
        <div className="mt-1.5 w-full">
          <GalleryQuotationCallout
            eyebrow="یادداشت بررسی"
            body={
              state.adminNote ||
              'مدیریت درخواست تکمیل توضیحات دقیق‌تری برای این پرونده ثبت کرده است.'
            }
            accentTone="highlight"
          />
        </div>
      )}

      <h2 className="mt-2.5 w-full text-start text-[20px] font-semibold leading-8 text-[var(--casper-ink)]">
        {prompts[form.stepIndex]}
      </h2>

      <div className="mt-4 w-full">
        <LiquidGlassSurface paddingClass="p-4">
          <textarea
            value={currentVal}
            onChange={(e) => onChange(e.target.value)}
            placeholder="پاسخ دقیق و بدون کلی‌گویی را اینجا بنویسید..."
            rows={5}
            data-testid="screening_answer_input"
            className="w-full resize-y rounded-2xl border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] px-3.5 py-3 text-[14px] leading-relaxed text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/65 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
          />

          <div className="mt-2 flex items-center justify-between">
            <span className="text-[11px] text-[var(--casper-muted)]">
              انتخاب روزانه ۰ تا ۳ نفر بر پایه کیفیت پاسخ‌ها
            </span>
            <MonoMetaLabel>
              {toPersianDigits(currentVal.trim().length)} نویسه
            </MonoMetaLabel>
          </div>

          {form.errorMessage && (
            <p className="mt-2.5 text-[12px] text-[var(--casper-bad)]">
              {form.errorMessage}
            </p>
          )}

          <div className="mt-4 flex gap-2.5">
            {form.stepIndex > 0 && (
              <button
                type="button"
                onClick={onPrev}
                disabled={form.isSubmitting}
                data-testid="screening_prev_button"
                className="tactile-press flex h-[50px] flex-[0.4] items-center justify-center gap-1.5 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-text-secondary)]"
              >
                <ArrowRight size={16} />
                <span>قبلی</span>
              </button>
            )}
            <button
              type="button"
              onClick={onNext}
              disabled={form.isSubmitting}
              data-testid="screening_next_submit_button"
              className={`tactile-press flex h-[50px] items-center justify-center gap-1.5 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-60 ${
                form.stepIndex > 0 ? 'flex-[0.6]' : 'flex-1'
              }`}
            >
              {form.isSubmitting ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                  <span>در حال ارزیابی و ثبت...</span>
                </>
              ) : (
                <>
                  <span>
                    {form.stepIndex < 2 ? 'ادامه' : 'ارسال نهایی پرونده'}
                  </span>
                  {form.stepIndex < 2 && <ArrowLeft size={16} />}
                </>
              )}
            </button>
          </div>
        </LiquidGlassSurface>
      </div>
    </div>
  );
}

function OpenEditorialDossier({ state }: { state: WaitlistState }) {
  const tone =
    state.screeningStage === 'admitted'
      ? 'ok'
      : state.screeningStage === 'rejected'
        ? 'bad'
        : 'accent';

  return (
    <div className="flex w-full flex-col items-center">
      <EditorialStatusPill
        label={SCREENING_STAGE_LABELS[state.screeningStage]}
        tone={tone}
      />
      <h2 className="mt-2.5 text-center text-[22px] font-bold text-[var(--casper-ink)]">
        پرونده گزینش — {state.name}
      </h2>

      <div className="mt-4 w-full">
        <HairlineMetricStrip
          metrics={[
            {
              value: toPersianDigits(state.signalScore),
              label: 'سیگنال کیفیت',
            },
            {
              value:
                state.aiScore !== null && state.aiScore !== undefined
                  ? toPersianDigits(state.aiScore)
                  : '—',
              label: 'ارزیابی هوشمند',
            },
            {
              value: toPersianDigits(state.totalScore),
              label: 'کیفیت پاسخ‌ها',
              highlight: true,
            },
          ]}
        />
      </div>

      {state.aiSummary && (
        <div className="mt-4 w-full">
          <GalleryQuotationCallout
            eyebrow="جمع‌بندی ارزیابی"
            body={state.aiSummary}
            accentTone="accent"
          />
        </div>
      )}

      {state.adminNote && (
        <div className="mt-3 w-full">
          <GalleryQuotationCallout
            eyebrow="یادداشت مدیریت"
            body={state.adminNote}
            accentTone="highlight"
          />
        </div>
      )}

      <p className="mt-3.5 text-center text-[13px] leading-relaxed text-[var(--casper-muted)]">
        {state.screeningStage === 'admitted'
          ? 'پذیرش شما ثبت شده است؛ با فعال‌سازی کلید ورود نسخه اصلی، فضا برایتان باز می‌شود.'
          : state.screeningStage === 'rejected'
            ? 'پرونده در این نوبت برگزیده نشد؛ در صورت نیاز می‌توانید پیام مستقیم ارسال کنید.'
            : 'تصمیم نهایی مستقیماً در اختیار مدیریت است و روزانه بین ۰ تا ۳ نفر پذیرفته می‌شوند.'}
      </p>
    </div>
  );
}
