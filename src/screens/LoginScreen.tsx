import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Megaphone,
  Send,
  Smartphone,
} from 'lucide-react';
import {
  LiquidGlassSurface,
  MonoMetaLabel,
} from '../components/CasperUiPrimitives';
import { InteractiveCasperLogo } from '../components/Interactive3DLogo';
import { openTelegramUrl } from '../lib/security';
import {
  CASPER_STRINGS,
  maskPhone,
  toPersianDigits,
  type ConnectionConfigStatus,
  type LoginUiState,
} from '../types/casper';

interface LoginScreenProps {
  state: LoginUiState;
  connectionStatus: ConnectionConfigStatus;
  onPhoneChange: (val: string) => void;
  onOtpChange: (val: string) => void;
  onSendOtp: () => void;
  onResendOtp: () => void;
  onVerifyOtp: () => void;
  onBackToPhone: () => void;
  onLogoTapBurst: () => void;
  onShowMessage: (msg: string) => void;
}

export function LoginScreen({
  state,
  connectionStatus,
  onPhoneChange,
  onOtpChange,
  onSendOtp,
  onResendOtp,
  onVerifyOtp,
  onBackToPhone,
  onLogoTapBurst,
  onShowMessage,
}: LoginScreenProps) {
  const [inputFocused, setInputFocused] = useState(false);

  const otpBackendReady =
    connectionStatus.workerConfigured ||
    (connectionStatus.supabaseConfigured && connectionStatus.botTokenConfigured);

  return (
    <div className="flex min-h-dvh w-full justify-center">
      <div className="flex w-full max-w-[500px] flex-col items-center px-6 py-5">
        <div className="h-2 sm:h-3.5" />

        <header className="animate-casper-enter flex flex-col items-center">
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--casper-accent)]" />
            <h1 className="text-[20px] font-bold text-[var(--casper-ink)]">
              {CASPER_STRINGS.brandCasper}
            </h1>
          </div>
          <MonoMetaLabel className="mt-1">
            احراز هویت امن و پیگیری پرونده
          </MonoMetaLabel>
        </header>

        <div className="my-2 sm:my-3">
          <InteractiveCasperLogo
            onTapBurst={onLogoTapBurst}
            size={inputFocused ? 132 : 192}
            className="transition-all duration-300"
          />
        </div>

        <main className="animate-casper-enter w-full">
          {state.step === 'PHONE_ENTRY' ? (
            <PhoneStepContent
              state={state}
              onPhoneChange={onPhoneChange}
              onSendOtp={onSendOtp}
              onFocusChange={setInputFocused}
              onOpenBot={() =>
                openTelegramUrl(
                  `https://t.me/${state.activeBotUsername}`,
                  onShowMessage,
                )
              }
              onOpenChannel={(url) => openTelegramUrl(url, onShowMessage)}
            />
          ) : (
            <OtpStepContent
              state={state}
              onOtpChange={onOtpChange}
              onVerifyOtp={onVerifyOtp}
              onResendOtp={onResendOtp}
              onBackToPhone={onBackToPhone}
              onFocusChange={setInputFocused}
              onOpenBot={() =>
                openTelegramUrl(
                  `https://t.me/${state.activeBotUsername}`,
                  onShowMessage,
                )
              }
            />
          )}

          {!otpBackendReady && (
            <p className="mt-4 px-3 text-center text-[12px] leading-relaxed text-[var(--casper-muted)]">
              {CASPER_STRINGS.secretsHint}
            </p>
          )}

          <div className="mt-7 pb-3 text-center">
            <MonoMetaLabel className="opacity-60">
              {CASPER_STRINGS.tagline}
            </MonoMetaLabel>
          </div>
        </main>
      </div>
    </div>
  );
}

function PhoneStepContent({
  state,
  onPhoneChange,
  onSendOtp,
  onFocusChange,
  onOpenBot,
  onOpenChannel,
}: {
  state: LoginUiState;
  onPhoneChange: (val: string) => void;
  onSendOtp: () => void;
  onFocusChange: (focused: boolean) => void;
  onOpenBot: () => void;
  onOpenChannel: (url: string) => void;
}) {
  return (
    <div className="animate-casper-enter flex w-full flex-col items-center">
      <h2 className="text-center text-[24px] font-bold text-[var(--casper-ink)]">
        ورود به پروندهٔ کاسپیر
      </h2>
      <p className="mt-2 max-w-[320px] text-center text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
        شمارهٔ همراه متصل به ربات تلگرام را بنویسید تا کد ورود یک‌بارمصرف برایتان ارسال شود.
      </p>

      <div className="mt-6 w-full">
        <LiquidGlassSurface radiusClass="rounded-[24px]" paddingClass="p-5">
          <div dir="ltr" className="relative flex items-center">
            <Smartphone
              size={18}
              className="pointer-events-none absolute left-3.5 text-[var(--casper-accent-highlight)]"
            />
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={state.phoneInput}
              onChange={(e) => onPhoneChange(e.target.value)}
              onFocus={() => onFocusChange(true)}
              onBlur={() => onFocusChange(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onSendOtp();
                }
              }}
              placeholder="09123456789"
              data-testid="phone_number_input"
              className="font-mono-casper h-[52px] w-full rounded-2xl border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] pl-11 pr-4 text-[18px] font-semibold tracking-[0.1em] text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/60 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
            />
          </div>

          {state.errorMessage && (
            <p className="mt-3 text-center text-[12px] leading-relaxed text-[var(--casper-bad)]">
              {state.errorMessage}
            </p>
          )}

          {state.requiredChannelUrl && (
            <button
              type="button"
              onClick={() => onOpenChannel(state.requiredChannelUrl!)}
              data-testid="login_channel_gate_button"
              className="tactile-press mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-accent)]/50 bg-[var(--casper-accent-soft)] text-[13px] font-medium text-[var(--casper-accent-highlight)]"
            >
              <Megaphone size={17} />
              <span>عضویت در کانال رسمی ({state.requiredChannelHandle})</span>
            </button>
          )}

          <button
            type="button"
            onClick={onSendOtp}
            disabled={state.isSendingOtp}
            data-testid="send_otp_button"
            className="tactile-press mt-4 flex h-[52px] w-full items-center justify-center gap-2.5 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-60"
          >
            {state.isSendingOtp ? (
              <>
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                <span>در حال ارسال کلید...</span>
              </>
            ) : (
              <>
                <Send size={17} />
                <span>دریافت کلید ورود از تلگرام</span>
              </>
            )}
          </button>
        </LiquidGlassSurface>
      </div>

      <button
        type="button"
        onClick={onOpenBot}
        data-testid="open_bot_start_button"
        className="tactile-press mt-3.5 flex h-12 items-center justify-center px-4 text-[13px] font-medium text-[var(--casper-muted)] hover:text-[var(--casper-ink)]"
      >
        گشودن ربات کاسپیر (@{state.activeBotUsername})
      </button>
    </div>
  );
}

function OtpStepContent({
  state,
  onOtpChange,
  onVerifyOtp,
  onResendOtp,
  onBackToPhone,
  onFocusChange,
  onOpenBot,
}: {
  state: LoginUiState;
  onOtpChange: (val: string) => void;
  onVerifyOtp: () => void;
  onResendOtp: () => void;
  onBackToPhone: () => void;
  onFocusChange: (focused: boolean) => void;
  onOpenBot: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 180);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div className="animate-casper-enter flex w-full flex-col items-center">
      <h2 className="text-center text-[24px] font-bold text-[var(--casper-ink)]">
        کد شش‌رقمی تلگرام
      </h2>
      <p className="mt-1.5 text-center text-[14px] text-[var(--casper-text-secondary)]">
        کد ارسال‌شده برای{' '}
        <span dir="ltr" className="font-mono-casper inline-block">
          {maskPhone(state.normalizedPhone)}
        </span>{' '}
        را وارد کنید.
      </p>

      <div className="mt-5 w-full">
        <LiquidGlassSurface radiusClass="rounded-[24px]" paddingClass="p-5">
          <div className="flex items-center justify-between">
            <MonoMetaLabel highlight>کد یک‌بارمصرف</MonoMetaLabel>
            <button
              type="button"
              onClick={onBackToPhone}
              data-testid="edit_phone_button"
              className="flex h-10 items-center gap-1 px-2 text-[13px] font-medium text-[var(--casper-muted)] hover:text-[var(--casper-ink)]"
            >
              <ArrowLeft size={15} />
              <span>تغییر شماره</span>
            </button>
          </div>

          <div
            dir="ltr"
            onClick={() => inputRef.current?.focus()}
            className="relative mt-2 cursor-text"
          >
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={state.otpInput}
              onChange={(e) => onOtpChange(e.target.value)}
              onFocus={() => onFocusChange(true)}
              onBlur={() => onFocusChange(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && state.otpInput.length === 6) {
                  e.preventDefault();
                  onVerifyOtp();
                }
              }}
              aria-label="کد شش‌رقمی تأیید"
              data-testid="otp_code_input"
              className="absolute inset-0 z-10 h-full w-full opacity-0"
            />

            <div className="grid grid-cols-6 gap-2">
              {Array.from({ length: 6 }).map((_, index) => {
                const ch = state.otpInput[index] ?? '';
                const isActive = index === Math.min(state.otpInput.length, 5);
                return (
                  <div
                    key={index}
                    className={`flex h-[54px] items-center justify-center rounded-[14px] border transition-all duration-150 ${
                      ch
                        ? 'scale-[1.035] border-[var(--casper-accent)]/50 bg-[var(--casper-accent-soft)]'
                        : isActive
                          ? 'border-[1.5px] border-[var(--casper-accent)] bg-[var(--casper-field-bg)]'
                          : 'border-[var(--casper-hairline)] bg-[var(--casper-field-bg)]'
                    }`}
                  >
                    {ch ? (
                      <span className="font-mono-casper text-[21px] font-bold text-[var(--casper-ink)]">
                        {ch}
                      </span>
                    ) : isActive && state.otpInput.length < 6 ? (
                      <span className="animate-otp-blink h-[22px] w-[2px] rounded-full bg-[var(--casper-accent)]" />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          {state.infoMessage && !state.errorMessage && (
            <p className="mt-2.5 text-center text-[12px] font-medium text-[var(--casper-ok)]">
              {state.infoMessage}
            </p>
          )}

          {state.errorMessage && (
            <p className="mt-2.5 text-center text-[12px] text-[var(--casper-bad)]">
              {state.errorMessage}
            </p>
          )}

          <button
            type="button"
            onClick={onVerifyOtp}
            disabled={state.isVerifyingOtp || state.otpInput.length !== 6}
            data-testid="verify_otp_button"
            className="tactile-press mt-4 flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-35"
          >
            {state.isVerifyingOtp ? (
              <>
                <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                <span>در حال بررسی...</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={18} />
                <span>تأیید و ورود به پرونده</span>
              </>
            )}
          </button>
        </LiquidGlassSurface>
      </div>

      <div className="mt-3 flex w-full items-center gap-2">
        <button
          type="button"
          onClick={onOpenBot}
          data-testid="open_telegram_bot_button"
          className="tactile-press flex h-12 flex-1 items-center justify-center text-[13px] font-medium text-[var(--casper-accent-highlight)]"
        >
          گشودن تلگرام
        </button>
        <button
          type="button"
          onClick={onResendOtp}
          disabled={state.resendSecondsLeft > 0 || state.isSendingOtp}
          data-testid="resend_otp_button"
          className={`tactile-press flex h-12 flex-1 items-center justify-center text-[13px] font-medium ${
            state.resendSecondsLeft === 0
              ? 'text-[var(--casper-ink)]'
              : 'text-[var(--casper-muted)]'
          }`}
        >
          {state.resendSecondsLeft > 0
            ? `ارسال مجدد (${toPersianDigits(state.resendSecondsLeft)})`
            : 'ارسال مجدد کد'}
        </button>
      </div>
    </div>
  );
}
