import { useMemo, useState } from 'react';
import {
  Award,
  Copy,
  Download,
  ExternalLink,
  LayoutDashboard,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  Sparkles,
  Trash2,
  UserCircle2,
} from 'lucide-react';
import {
  DirectRelayCard,
  EditorialDivider,
  EditorialStatusPill,
  FloatingLiquidGlassDock,
  GalleryQuotationCallout,
  HairlineMetricStrip,
  LiquidGlassSurface,
  MonoMetaLabel,
  type DockTabSpec,
} from '../components/CasperUiPrimitives';
import { InteractiveCasperLogo } from '../components/Interactive3DLogo';
import { MedalInspectorSheet, MedalTile } from '../components/MedalGraphics';
import { openExternalWebUrl, openTelegramUrl } from '../lib/security';
import {
  CASPER_STRINGS,
  toPersianDigits,
  type MedalInfo,
  type WaitlistState,
  type WorkspaceUiState,
} from '../types/casper';

export type WorkspaceTab = 'HUB' | 'STUDIO' | 'CIRCLE' | 'DOSSIER';

const DOCK_TABS: DockTabSpec<WorkspaceTab>[] = [
  {
    id: 'HUB',
    label: 'هسته',
    icon: LayoutDashboard,
    testId: 'workspace_tab_hub',
  },
  {
    id: 'STUDIO',
    label: 'کارپوشه',
    icon: Sparkles,
    testId: 'workspace_tab_studio',
  },
  {
    id: 'CIRCLE',
    label: 'نشان‌ها',
    icon: Award,
    testId: 'workspace_tab_circle',
  },
  {
    id: 'DOSSIER',
    label: 'پرونده',
    icon: UserCircle2,
    testId: 'workspace_tab_dossier',
  },
];

interface MainWorkspaceScreenProps {
  state: WaitlistState;
  workspaceState: WorkspaceUiState;
  isMutating: boolean;
  onLogoTapBurst: () => void;
  onRefresh: () => void;
  onNoteTitleChange: (val: string) => void;
  onNoteBodyChange: (val: string) => void;
  onCreateNote: () => void;
  onDeleteNote: (noteId: number) => void;
  onAnalyzeInputChange: (val: string) => void;
  onAnalyzeBrief: () => void;
  onRelayInputChange: (val: string) => void;
  onSendRelay: () => void;
  onRefreshRelay: () => void;
  onRevealInvite: () => void;
  onRunAdminSelfTest: () => void;
  onOptOut: () => void;
  onSignOut: () => void;
  onShowMessage: (msg: string) => void;
}

function getTehranGreeting(): string {
  try {
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Tehran',
      hour: 'numeric',
      hour12: false,
    }).format(new Date());
    const hour = Number.parseInt(hourStr, 10);
    if (hour >= 5 && hour <= 11) return 'صبح بخیر';
    if (hour >= 12 && hour <= 16) return 'سلام';
    if (hour >= 17 && hour <= 20) return 'عصر بخیر';
    return 'شب بخیر';
  } catch {
    return 'سلام';
  }
}

export function MainWorkspaceScreen({
  state,
  workspaceState,
  isMutating,
  onLogoTapBurst,
  onRefresh,
  onNoteTitleChange,
  onNoteBodyChange,
  onCreateNote,
  onDeleteNote,
  onAnalyzeInputChange,
  onAnalyzeBrief,
  onRelayInputChange,
  onSendRelay,
  onRefreshRelay,
  onRevealInvite,
  onRunAdminSelfTest,
  onOptOut,
  onSignOut,
  onShowMessage,
}: MainWorkspaceScreenProps) {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('HUB');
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
        // Fallback to clipboard
      }
    }
    await handleCopyInvite(shareMsg);
  };

  return (
    <div className="flex min-h-dvh w-full">
      <aside className="hidden sm:flex sticky top-0 h-dvh w-[88px] shrink-0 flex-col items-center gap-3 border-e border-[var(--casper-hairline-soft)] bg-[var(--casper-dock-bg)] py-5 backdrop-blur-2xl">
        {DOCK_TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              data-testid={`workspace_rail_${tab.id.toLowerCase()}`}
              className="tactile-press flex w-[72px] flex-col items-center gap-1 rounded-2xl py-2.5 transition-colors hover:bg-[var(--casper-surface-muted)]/40"
            >
              <div
                className={`flex h-9 w-12 items-center justify-center rounded-full transition-colors ${
                  selected
                    ? 'bg-[var(--casper-accent-soft)] text-[var(--casper-accent-highlight)]'
                    : 'text-[var(--casper-muted)]'
                }`}
              >
                <Icon size={20} strokeWidth={selected ? 2.2 : 1.75} />
              </div>
              <span
                className={`text-[11px] ${
                  selected
                    ? 'font-bold text-[var(--casper-accent-highlight)]'
                    : 'font-medium text-[var(--casper-muted)]'
                }`}
              >
                {tab.label}
              </span>
            </button>
          );
        })}
      </aside>

      <div className="flex flex-1 justify-center">
        <div className="w-full max-w-[620px] px-[22px] pt-3 pb-[108px] sm:pb-8">
          <header className="flex w-full items-center justify-between">
            <div>
              <MonoMetaLabel highlight className="block">
                {state.isAdmin
                  ? 'کاسپیر · پنل مدیریت'
                  : 'کاسپیر · فضای اصلی'}
              </MonoMetaLabel>
              <span className="text-[11px] text-[var(--casper-muted)]">
                {state.releaseMode === 'open_to_admitted'
                  ? 'انتشار باز'
                  : 'نسخه منتخب'}
              </span>
            </div>

            <button
              type="button"
              onClick={onRefresh}
              data-testid="workspace_refresh_button"
              aria-label="به‌روزرسانی"
              className="tactile-press flex h-12 w-12 items-center justify-center rounded-full text-[var(--casper-muted)] hover:bg-[var(--casper-surface-muted)]/40"
            >
              <RefreshCw size={19} />
            </button>
          </header>

          <main className="mt-3.5 animate-casper-enter" key={activeTab}>
            {activeTab === 'HUB' && (
              <HubTabContent
                state={state}
                notesCount={workspaceState.notes.length}
                onLogoTapBurst={onLogoTapBurst}
                onOpenStudio={() => setActiveTab('STUDIO')}
                onOpenCircle={() => setActiveTab('CIRCLE')}
                onOpenWeb={openExternalWebUrl}
              />
            )}

            {activeTab === 'STUDIO' && (
              <StudioTabContent
                workspaceState={workspaceState}
                onNoteTitleChange={onNoteTitleChange}
                onNoteBodyChange={onNoteBodyChange}
                onCreateNote={onCreateNote}
                onDeleteNote={onDeleteNote}
                onAnalyzeInputChange={onAnalyzeInputChange}
                onAnalyzeBrief={onAnalyzeBrief}
              />
            )}

            {activeTab === 'CIRCLE' && (
              <CircleTabContent
                state={state}
                workspaceState={workspaceState}
                onMedalClick={setSelectedMedal}
                onRevealInvite={onRevealInvite}
                onCopyInvite={(txt) => void handleCopyInvite(txt)}
                onShareInvite={(st) => void handleShareInvite(st)}
                onRelayInputChange={onRelayInputChange}
                onSendRelay={onSendRelay}
                onRefreshRelay={onRefreshRelay}
              />
            )}

            {activeTab === 'DOSSIER' && (
              <DossierTabContent
                state={state}
                isMutating={isMutating}
                onOpenChannel={() =>
                  openTelegramUrl(state.channelUrl, onShowMessage)
                }
                onRunAdminSelfTest={onRunAdminSelfTest}
                onSignOut={onSignOut}
                onRequestOptOut={() => setShowOptOutConfirm(true)}
              />
            )}
          </main>
        </div>
      </div>

      <div className="sm:hidden">
        <FloatingLiquidGlassDock
          tabs={DOCK_TABS}
          selected={activeTab}
          onSelect={setActiveTab}
        />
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
              تمامی داده‌های پرونده شما از سامانه حذف خواهند شد و نیاز به ورود دوباره خواهید داشت.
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
                حذف کامل
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function HubTabContent({
  state,
  notesCount,
  onLogoTapBurst,
  onOpenStudio,
  onOpenCircle,
  onOpenWeb,
}: {
  state: WaitlistState;
  notesCount: number;
  onLogoTapBurst: () => void;
  onOpenStudio: () => void;
  onOpenCircle: () => void;
  onOpenWeb: (url: string) => void;
}) {
  const greeting = useMemo(() => getTehranGreeting(), []);
  const unlockedCount = state.medals.filter((m) => m.unlocked).length;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="whitespace-pre-line text-[27px] font-bold leading-[36px] text-[var(--casper-ink)]">
            {`${greeting}،\n${state.name}`}
          </h1>
          <p className="mt-1.5 text-[14px] text-[var(--casper-text-secondary)]">
            فضای کار اصلی کاسپیر برای شما گشوده است.
          </p>
        </div>
        <InteractiveCasperLogo onTapBurst={onLogoTapBurst} size={104} />
      </div>

      <EditorialDivider className="mt-4 mb-2.5" />

      <HairlineMetricStrip
        metrics={[
          {
            value: toPersianDigits(state.totalScore),
            label: 'امتیاز پرونده',
            highlight: true,
          },
          {
            value: `${toPersianDigits(unlockedCount)}/${toPersianDigits(state.medals.length)}`,
            label: 'نشان‌ها',
          },
          {
            value: toPersianDigits(notesCount),
            label: 'یادداشت کارپوشه',
          },
        ]}
      />

      <EditorialDivider className="mt-2.5 mb-5" />

      <div className="grid grid-cols-12 gap-3">
        <div className="col-span-7">
          <LiquidGlassSurface
            tintWarm
            radiusClass="rounded-[24px]"
            onClick={onOpenStudio}
            testId="hub_open_studio_button"
            className="h-full"
          >
            <MonoMetaLabel highlight>۰۱ · کارپوشه</MonoMetaLabel>
            <div className="mt-3 text-[var(--casper-accent-highlight)]">
              <Sparkles size={25} />
            </div>
            <h2 className="mt-2.5 text-[16px] font-bold text-[var(--casper-ink)]">
              کارپوشه و تحلیل
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--casper-text-secondary)]">
              یادداشت‌ها و ساختاردهی هوشمند متن
            </p>
          </LiquidGlassSurface>
        </div>

        <div className="col-span-5">
          <LiquidGlassSurface
            radiusClass="rounded-[24px]"
            onClick={onOpenCircle}
            testId="hub_open_circle_button"
            className="h-full"
          >
            <MonoMetaLabel>۰۲ · نشان‌ها</MonoMetaLabel>
            <div className="mt-3 text-[var(--casper-ink)]">
              <Award size={25} />
            </div>
            <h2 className="mt-2.5 text-[16px] font-bold text-[var(--casper-ink)]">
              نشان‌ها و رله
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--casper-text-secondary)]">
              مدال‌ها و گفت‌وگو با تیم
            </p>
          </LiquidGlassSurface>
        </div>
      </div>

      <div className="mt-5">
        <GalleryQuotationCallout
          eyebrow="معماری ماژولار"
          body="هستهٔ نسخه اصلی آمادهٔ پذیرش ماژول‌های اختصاصی آینده است و تمام داده‌های شما بی‌وقفه با ربات و مینی‌اپ همگام می‌شود."
          accentTone="accent"
        />
      </div>

      {state.appUrl && (
        <button
          type="button"
          onClick={() => onOpenWeb(state.appUrl!)}
          data-testid="workspace_download_apk_button"
          className="tactile-press mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-accent)]/45 text-[14px] font-medium text-[var(--casper-accent-highlight)]"
        >
          <Download size={17} />
          <span>دریافت فایل نصب رسمی از گیت‌هاب</span>
        </button>
      )}
    </div>
  );
}

function StudioTabContent({
  workspaceState,
  onNoteTitleChange,
  onNoteBodyChange,
  onCreateNote,
  onDeleteNote,
  onAnalyzeInputChange,
  onAnalyzeBrief,
}: {
  workspaceState: WorkspaceUiState;
  onNoteTitleChange: (val: string) => void;
  onNoteBodyChange: (val: string) => void;
  onCreateNote: () => void;
  onDeleteNote: (noteId: number) => void;
  onAnalyzeInputChange: (val: string) => void;
  onAnalyzeBrief: () => void;
}) {
  return (
    <div>
      <h1 className="text-[22px] font-bold text-[var(--casper-ink)]">
        کارپوشه و استودیو
      </h1>
      <p className="mt-1 text-[14px] text-[var(--casper-text-secondary)]">
        ایده‌ها را ساختاردهی کنید و یادداشت‌های ماندگار بسازید.
      </p>

      <div className="mt-4">
        <LiquidGlassSurface tintWarm radiusClass="rounded-[24px]">
          <MonoMetaLabel highlight>تحلیلگر متن</MonoMetaLabel>
          <textarea
            value={workspaceState.analyzeInput}
            onChange={(e) => onAnalyzeInputChange(e.target.value)}
            placeholder="مسئله، ایده یا گزارش کوتاه خود را بنویسید..."
            rows={3}
            data-testid="studio_analyze_input"
            className="mt-2 w-full resize-y rounded-2xl border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] px-3.5 py-2.5 text-[14px] text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/65 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
          />
          <button
            type="button"
            onClick={onAnalyzeBrief}
            disabled={workspaceState.isAnalyzing}
            data-testid="studio_analyze_button"
            className="tactile-press mt-2.5 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-60"
          >
            {workspaceState.isAnalyzing ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                <span>در حال تحلیل...</span>
              </>
            ) : (
              <span>تحلیل و ساختاردهی</span>
            )}
          </button>

          {workspaceState.analyzeResult && (
            <div className="mt-3.5">
              <GalleryQuotationCallout
                eyebrow={
                  workspaceState.analyzeMode === 'gemini'
                    ? 'تحلیل هوشمند'
                    : 'ساختار خلاصه'
                }
                body={workspaceState.analyzeResult}
                accentTone="highlight"
              />
            </div>
          )}
        </LiquidGlassSurface>
      </div>

      <EditorialDivider className="my-5" />

      <MonoMetaLabel>یادداشت تازه</MonoMetaLabel>
      <input
        type="text"
        value={workspaceState.noteTitleInput}
        onChange={(e) => onNoteTitleChange(e.target.value)}
        placeholder="عنوان یادداشت"
        data-testid="note_title_input"
        className="mt-1.5 h-12 w-full rounded-[14px] border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] px-3.5 text-[14px] text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/65 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
      />
      <textarea
        value={workspaceState.noteBodyInput}
        onChange={(e) => onNoteBodyChange(e.target.value)}
        placeholder="شرح، تصمیم یا گام‌های اجرایی..."
        rows={3}
        data-testid="note_body_input"
        className="mt-2 w-full resize-y rounded-[14px] border border-[var(--casper-hairline)] bg-[var(--casper-field-bg)] px-3.5 py-2.5 text-[14px] text-[var(--casper-ink)] placeholder:text-[var(--casper-muted)]/65 focus:border-[var(--casper-accent)] focus:bg-[var(--casper-field-bg-focused)] focus:outline-none"
      />
      <button
        type="button"
        onClick={onCreateNote}
        disabled={workspaceState.isSavingNote}
        data-testid="save_note_button"
        className="tactile-press mt-2.5 flex h-12 w-full items-center justify-center gap-1.5 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)] disabled:opacity-60"
      >
        <Plus size={18} />
        <span>
          {workspaceState.isSavingNote
            ? 'در حال ذخیره...'
            : 'ثبت در کارپوشه'}
        </span>
      </button>

      <div className="mt-5">
        {workspaceState.isLoadingNotes ? (
          <div className="flex justify-center py-6">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--casper-hairline)] border-t-[var(--casper-accent)]" />
          </div>
        ) : workspaceState.notes.length === 0 ? (
          <p className="py-4 text-center text-[13px] text-[var(--casper-muted)]">
            یادداشتی در آرشیو نیست.
          </p>
        ) : (
          workspaceState.notes.map((note) => (
            <div key={note.id}>
              <EditorialDivider />
              <div className="flex items-start gap-2 py-3">
                <div className="min-w-0 flex-1">
                  <h3 className="text-[15px] font-bold text-[var(--casper-ink)]">
                    {note.title}
                  </h3>
                  <p className="mt-1 whitespace-pre-line text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
                    {note.body}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteNote(note.id)}
                  aria-label="حذف یادداشت"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--casper-bad)] hover:bg-[var(--casper-bad)]/10"
                >
                  <Trash2 size={18} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function CircleTabContent({
  state,
  workspaceState,
  onMedalClick,
  onRevealInvite,
  onCopyInvite,
  onShareInvite,
  onRelayInputChange,
  onSendRelay,
  onRefreshRelay,
}: {
  state: WaitlistState;
  workspaceState: WorkspaceUiState;
  onMedalClick: (medal: MedalInfo) => void;
  onRevealInvite: () => void;
  onCopyInvite: (text: string) => void;
  onShareInvite: (state: WaitlistState) => void;
  onRelayInputChange: (val: string) => void;
  onSendRelay: () => void;
  onRefreshRelay: () => void;
}) {
  const unlockedCount = state.medals.filter((m) => m.unlocked).length;
  const rows = [state.medals.slice(0, 3), state.medals.slice(3, 6)];

  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <MonoMetaLabel>مدال‌های فلزی</MonoMetaLabel>
          <h1 className="text-[22px] font-bold text-[var(--casper-ink)]">
            نشان‌ها و رله
          </h1>
        </div>
        <EditorialStatusPill
          label={`${toPersianDigits(unlockedCount)} از ${toPersianDigits(state.medals.length)}`}
        />
      </div>

      <div className="mt-3.5 flex flex-col gap-2.5">
        {rows.map((row, rIdx) => (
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

      <EditorialDivider className="my-5" />

      <MonoMetaLabel highlight className="font-mono-casper">
        {state.inviteCode}
      </MonoMetaLabel>
      <h2 className="mt-1 text-[18px] font-bold text-[var(--casper-ink)]">
        کلید دعوت اختصاصی
      </h2>

      <div className="mt-2.5">
        {!state.inviteRevealed ? (
          <button
            type="button"
            onClick={onRevealInvite}
            data-testid="circle_reveal_invite_button"
            className="tactile-press flex h-12 w-full items-center justify-center rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
          >
            گشودن کلید دعوت
          </button>
        ) : (
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() =>
                onCopyInvite(
                  `${state.inviteCode}\n${state.inviteLink ?? ''}`.trim(),
                )
              }
              className="tactile-press flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-ink)]"
            >
              <Copy size={16} />
              <span>کپی کلید</span>
            </button>
            <button
              type="button"
              onClick={() => onShareInvite(state)}
              className="tactile-press flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--casper-accent)] text-[14px] font-medium text-[var(--casper-on-accent)]"
            >
              <Share2 size={16} />
              <span>ارسال دعوت</span>
            </button>
          </div>
        )}
      </div>

      <div className="mt-5">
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
    </div>
  );
}

function DossierTabContent({
  state,
  isMutating,
  onOpenChannel,
  onRunAdminSelfTest,
  onSignOut,
  onRequestOptOut,
}: {
  state: WaitlistState;
  isMutating: boolean;
  onOpenChannel: () => void;
  onRunAdminSelfTest: () => void;
  onSignOut: () => void;
  onRequestOptOut: () => void;
}) {
  return (
    <div>
      <MonoMetaLabel highlight>
        پرونده · شناسه {state.telegramUserId}
      </MonoMetaLabel>
      <h1 className="mt-1 text-[22px] font-bold text-[var(--casper-ink)]">
        پرونده و هویت
      </h1>

      <div className="mt-4">
        {state.policySignature && (
          <DossierEntry
            label={`امضای دیجیتال منشور (${state.policyVersion || state.policyRequiredVersion})`}
            value={state.policySignature}
          />
        )}
        <DossierEntry label="هدف اعلام‌شده" value={state.screeningAnswers.goal} />
        <DossierEntry label="انگیزه" value={state.screeningAnswers.motivation} />
        <DossierEntry
          label="تعهد اجرایی"
          value={state.screeningAnswers.commitment}
        />
        {state.aiSummary && (
          <DossierEntry
            label={`تحلیل سیستمی (${toPersianDigits(state.totalScore)}/۱۰۰)`}
            value={state.aiSummary}
          />
        )}
      </div>

      <button
        type="button"
        onClick={onOpenChannel}
        className="tactile-press mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-text-secondary)]"
      >
        <ExternalLink size={16} />
        <span>کانال رسمی کاسپیر ({state.channelHandle})</span>
      </button>

      {state.isAdmin && (
        <button
          type="button"
          onClick={onRunAdminSelfTest}
          disabled={isMutating}
          data-testid="workspace_admin_selftest_button"
          className="tactile-press mt-2.5 flex h-12 w-full items-center justify-center gap-2 rounded-full border border-[var(--casper-accent)]/50 bg-[var(--casper-accent-soft)] text-[14px] font-medium text-[var(--casper-accent-highlight)] disabled:opacity-50"
        >
          <RotateCcw size={17} />
          <span>بازنشانی آزمایشی ادمین (تست از گام اول)</span>
        </button>
      )}

      <div className="mt-3 flex gap-2.5">
        <button
          type="button"
          onClick={onSignOut}
          data-testid="workspace_signout_button"
          className="tactile-press flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--casper-hairline)] text-[14px] font-medium text-[var(--casper-ink)]"
        >
          <LogOut size={16} />
          <span>خروج از حساب</span>
        </button>
        <button
          type="button"
          onClick={onRequestOptOut}
          disabled={isMutating}
          data-testid="workspace_optout_button"
          className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-full text-[14px] font-medium text-[var(--casper-bad)] disabled:opacity-50"
        >
          <Trash2 size={16} />
          <span>حذف پرونده</span>
        </button>
      </div>
    </div>
  );
}

function DossierEntry({ label, value }: { label: string; value: string }) {
  if (!value.trim()) return null;
  return (
    <div className="py-2">
      <p className="text-[13px] font-semibold text-[var(--casper-accent-highlight)]">
        {label}
      </p>
      <p className="mt-1 whitespace-pre-line text-[14px] leading-relaxed text-[var(--casper-text-secondary)]">
        {value}
      </p>
      <EditorialDivider className="mt-2.5" />
    </div>
  );
}
