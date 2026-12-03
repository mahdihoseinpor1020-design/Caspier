import { RefreshCw, Send, type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import type { RelayMessageItem } from '../types/casper';

interface LiquidGlassSurfaceProps {
  children: ReactNode;
  tintWarm?: boolean;
  className?: string;
  paddingClass?: string;
  radiusClass?: string;
  onClick?: () => void;
  testId?: string;
}

export function LiquidGlassSurface({
  children,
  tintWarm = false,
  className = '',
  paddingClass = 'p-[18px]',
  radiusClass = 'rounded-[22px]',
  onClick,
  testId,
}: LiquidGlassSurfaceProps) {
  const baseClass = `${radiusClass} border backdrop-blur-xl transition-colors ${
    tintWarm
      ? 'bg-[var(--casper-glass-warm)] border-[var(--casper-accent)]/25'
      : 'bg-[var(--casper-glass)] border-[var(--casper-hairline)]'
  } shadow-[var(--casper-card-shadow)] ${paddingClass} ${className}`;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        data-testid={testId}
        className={`tactile-press w-full text-start focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--casper-accent)] ${baseClass}`}
      >
        {children}
      </button>
    );
  }

  return (
    <div data-testid={testId} className={`w-full ${baseClass}`}>
      {children}
    </div>
  );
}

export function AnimatedAppleCheckmark({ size = 76 }: { size?: number }) {
  return (
    <div
      className="animate-casper-pop relative flex items-center justify-center rounded-full border border-[var(--casper-ok)]/40 bg-[var(--casper-ok)]/10"
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 64 64"
        className="h-full w-full"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M19 33L28 42L46 23"
          stroke="var(--casper-ok)"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

export function EditorialDivider({ className = '' }: { className?: string }) {
  return (
    <div
      className={`h-[1px] w-full bg-[var(--casper-hairline-soft)] ${className}`}
    />
  );
}

export function MonoMetaLabel({
  children,
  className = '',
  highlight = false,
}: {
  children: ReactNode;
  className?: string;
  highlight?: boolean;
}) {
  return (
    <span
      className={`tnum text-[11px] font-medium tracking-wide ${
        highlight
          ? 'text-[var(--casper-accent-highlight)]'
          : 'text-[var(--casper-muted)]'
      } ${className}`}
    >
      {children}
    </span>
  );
}

export function EditorialStatusPill({
  label,
  tone = 'accent',
  className = '',
}: {
  label: string;
  tone?: 'accent' | 'ok' | 'bad' | 'muted';
  className?: string;
}) {
  const toneClass =
    tone === 'ok'
      ? 'border-[var(--casper-ok)]/35 bg-[var(--casper-ok)]/15 text-[var(--casper-ok)]'
      : tone === 'bad'
        ? 'border-[var(--casper-bad)]/35 bg-[var(--casper-bad)]/15 text-[var(--casper-bad)]'
        : tone === 'muted'
          ? 'border-[var(--casper-hairline)] bg-[var(--casper-surface-muted)] text-[var(--casper-muted)]'
          : 'border-[var(--casper-accent)]/30 bg-[var(--casper-accent-soft)] text-[var(--casper-accent-highlight)]';

  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-[12px] font-semibold ${toneClass} ${className}`}
    >
      {label}
    </span>
  );
}

export function GalleryQuotationCallout({
  eyebrow,
  body,
  accentTone = 'accent',
}: {
  eyebrow: string;
  body: string;
  accentTone?: 'accent' | 'highlight';
}) {
  return (
    <div className="flex w-full items-stretch gap-3 py-1">
      <div
        className={`w-[2.5px] shrink-0 rounded-full ${
          accentTone === 'highlight'
            ? 'bg-[var(--casper-accent-highlight)]'
            : 'bg-[var(--casper-accent)]'
        }`}
      />
      <div className="min-w-0 flex-1">
        <MonoMetaLabel highlight>{eyebrow}</MonoMetaLabel>
        <p className="mt-1 whitespace-pre-line text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
          {body}
        </p>
      </div>
    </div>
  );
}

export interface EditorialMetric {
  value: string;
  label: string;
  highlight?: boolean;
}

export function HairlineMetricStrip({ metrics }: { metrics: EditorialMetric[] }) {
  return (
    <div className="flex w-full items-center py-2">
      {metrics.map((item, idx) => (
        <div key={item.label} className="flex flex-1 items-center">
          <div className="flex flex-1 flex-col items-center">
            <span
              className={`tnum text-[22px] font-bold ${
                item.highlight
                  ? 'text-[var(--casper-accent-highlight)]'
                  : 'text-[var(--casper-ink)]'
              }`}
            >
              {item.value}
            </span>
            <span className="mt-0.5 text-center text-[11px] text-[var(--casper-muted)]">
              {item.label}
            </span>
          </div>
          {idx < metrics.length - 1 && (
            <div className="h-[34px] w-[1px] bg-[var(--casper-hairline)]" />
          )}
        </div>
      ))}
    </div>
  );
}

export interface DockTabSpec<T extends string> {
  id: T;
  label: string;
  icon: LucideIcon;
  testId: string;
}

export function FloatingLiquidGlassDock<T extends string>({
  tabs,
  selected,
  onSelect,
}: {
  tabs: DockTabSpec<T>[];
  selected: T;
  onSelect: (id: T) => void;
}) {
  const selectedIndex = Math.max(
    0,
    tabs.findIndex((t) => t.id === selected),
  );
  const count = Math.max(1, tabs.length);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-3 pt-6 bg-gradient-to-t from-[var(--casper-canvas)] via-[var(--casper-canvas)]/75 to-transparent">
      <nav
        aria-label="ناوبری اصلی"
        className="pointer-events-auto relative flex h-[62px] w-full max-w-[460px] items-center rounded-full border border-[var(--casper-hairline)] bg-[var(--casper-dock-bg)] p-[5px] backdrop-blur-2xl shadow-[var(--casper-dock-shadow)]"
      >
        <div className="relative flex h-full w-full items-center">
          <div
            aria-hidden="true"
            className="absolute inset-y-0 rounded-full bg-gradient-to-b from-[var(--casper-accent)]/20 to-[var(--casper-accent)]/10 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              width: `${100 / count}%`,
              insetInlineStart: `${(selectedIndex * 100) / count}%`,
            }}
          />
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isSelected = tab.id === selected;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelect(tab.id)}
                data-testid={tab.testId}
                className="tactile-press relative z-10 flex h-full flex-1 flex-col items-center justify-center rounded-full focus:outline-none"
              >
                <Icon
                  size={20}
                  strokeWidth={isSelected ? 2.2 : 1.75}
                  className={
                    isSelected
                      ? 'text-[var(--casper-accent-highlight)]'
                      : 'text-[var(--casper-muted)]'
                  }
                />
                <span
                  className={`mt-0.5 text-[10px] ${
                    isSelected
                      ? 'font-bold text-[var(--casper-ink)]'
                      : 'font-medium text-[var(--casper-muted)]'
                  }`}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

export function DirectRelayCard({
  messages,
  relayInput,
  isLoading,
  isSending,
  onRelayInputChange,
  onSendRelay,
  onRefreshRelay,
}: {
  messages: RelayMessageItem[];
  relayInput: string;
  isLoading: boolean;
  isSending: boolean;
  onRelayInputChange: (val: string) => void;
  onSendRelay: () => void;
  onRefreshRelay: () => void;
}) {
  return (
    <LiquidGlassSurface>
      <div className="flex items-center justify-between">
        <div>
          <MonoMetaLabel highlight>پیام بی‌واسطه</MonoMetaLabel>
          <h3 className="mt-0.5 text-[16px] font-semibold text-[var(--casper-ink)]">
            گفت‌وگوی مستقیم با تیم بررسی
          </h3>
        </div>
        <button
          type="button"
          onClick={onRefreshRelay}
          disabled={isLoading}
          data-testid="refresh_relay_button"
          aria-label="به‌روزرسانی پیام‌ها"
          className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--casper-muted)] transition-colors hover:bg-[var(--casper-surface-muted)]/50 disabled:opacity-50"
        >
          <RefreshCw size={18} className={isLoading ? 'animate-spin text-[var(--casper-accent)]' : ''} />
        </button>
      </div>

      <div className="mt-3">
        {messages.length === 0 ? (
          <p className="py-2 text-[13px] leading-relaxed text-[var(--casper-muted)]">
            هنوز پیامی ثبت نشده است؛ هر توضیح یا پرسشی بنویسید بی‌واسطه در کارتابل مدیریت نمایش داده می‌شود.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {messages.slice(-12).map((msg) => {
              const isAdmin =
                msg.senderRole.toLowerCase() === 'admin' ||
                msg.senderRole.toLowerCase() === 'system';
              return (
                <div
                  key={msg.id}
                  className={`rounded-2xl border p-3.5 ${
                    isAdmin
                      ? 'border-[var(--casper-accent)]/35 bg-[var(--casper-accent-soft)]'
                      : 'border-[var(--casper-hairline-soft)] bg-[var(--casper-field-bg)]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-[12px] font-bold ${
                        isAdmin
                          ? 'text-[var(--casper-accent-highlight)]'
                          : 'text-[var(--casper-ok)]'
                      }`}
                    >
                      {isAdmin ? 'مدیریت کاسپیر' : 'شما'}
                    </span>
                    {msg.createdAt && (
                      <MonoMetaLabel>{msg.createdAt.slice(0, 10)}</MonoMetaLabel>
                    )}
                  </div>
                  <p className="mt-1 whitespace-pre-line text-[14px] leading-relaxed text-[var(--casper-ink)]">
                    {msg.body}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <textarea
        value={relayInput}
        onChange={(e) => onRelayInputChange(e.target.value)}
        placeholder="پیام کوتاه خود را بنویسید..."
        rows={2}
        data-testid="relay_message_input"
        className="mt-3.5 w-full resize-y rounded-2xl border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] px-3.5 py-2.5 text-[14px] text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/70 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
      />

      <button
        type="button"
        onClick={onSendRelay}
        disabled={isSending || !relayInput.trim()}
        data-testid="send_relay_button"
        className="tactile-press mt-2.5 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-35"
      >
        {isSending ? (
          <>
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            <span>در حال ارسال...</span>
          </>
        ) : (
          <>
            <Send size={16} />
            <span>ارسال مستقیم به مدیریت</span>
          </>
        )}
      </button>
    </LiquidGlassSurface>
  );
}
