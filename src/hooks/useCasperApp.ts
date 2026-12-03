import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChannelMembershipRequiredError,
  casperRepository,
} from '../lib/repository';
import { userPreferences } from '../lib/storage';
import {
  type AppSessionState,
  type ConnectionConfigStatus,
  type LoginUiState,
  type MemberNoteItem,
  type PolicyFormState,
  type RelayMessageItem,
  type ScreeningFormState,
  type WaitlistState,
  type WaitlistUiState,
  type WorkspaceUiState,
  toAsciiDigits,
  toPersianDigits,
} from '../types/casper';

const INITIAL_CONNECTION: ConnectionConfigStatus = {
  supabaseConfigured: false,
  workerConfigured: false,
  botTokenConfigured: false,
  botUsername: 'CasperBot',
  supabaseHost: null,
  workerHost: null,
};

function createInitialLogin(botUsername: string): LoginUiState {
  return {
    step: 'PHONE_ENTRY',
    phoneInput: '',
    normalizedPhone: '',
    otpInput: '',
    resendSecondsLeft: 0,
    isSendingOtp: false,
    isVerifyingOtp: false,
    errorMessage: null,
    infoMessage: null,
    requiredChannelUrl: null,
    requiredChannelHandle: '@CaspierChannel',
    activeBotUsername: botUsername,
  };
}

const INITIAL_POLICY: PolicyFormState = {
  agreed: false,
  signature: '',
  isSubmitting: false,
  errorMessage: null,
};

const INITIAL_SCREENING: ScreeningFormState = {
  stepIndex: 0,
  goal: '',
  motivation: '',
  commitment: '',
  isSubmitting: false,
  errorMessage: null,
};

const INITIAL_WORKSPACE: WorkspaceUiState = {
  notes: [],
  isLoadingNotes: false,
  isSavingNote: false,
  isAnalyzing: false,
  noteTitleInput: '',
  noteBodyInput: '',
  analyzeInput: '',
  analyzeResult: null,
  analyzeMode: null,
  relayMessages: [],
  isLoadingRelay: false,
  isSendingRelay: false,
  relayInput: '',
};

export function useCasperApp() {
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionConfigStatus>(INITIAL_CONNECTION);
  const [sessionState, setSessionState] = useState<AppSessionState>({
    kind: 'checking',
  });
  const [loginState, setLoginState] = useState<LoginUiState>(() =>
    createInitialLogin('CasperBot'),
  );
  const [waitlistState, setWaitlistState] = useState<WaitlistUiState>({
    kind: 'loading',
  });
  const [policyForm, setPolicyForm] = useState<PolicyFormState>(INITIAL_POLICY);
  const [screeningForm, setScreeningForm] =
    useState<ScreeningFormState>(INITIAL_SCREENING);
  const [workspaceState, setWorkspaceState] =
    useState<WorkspaceUiState>(INITIAL_WORKSPACE);
  const [sparkleBurstSignal, setSparkleBurstSignal] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isMutating, setIsMutating] = useState(false);

  const countdownRef = useRef<number | null>(null);
  const sessionRef = useRef(sessionState);
  sessionRef.current = sessionState;
  const waitlistRef = useRef(waitlistState);
  waitlistRef.current = waitlistState;
  const loginRef = useRef(loginState);
  loginRef.current = loginState;
  const workspaceRef = useRef(workspaceState);
  workspaceRef.current = workspaceState;
  const policyRef = useRef(policyForm);
  policyRef.current = policyForm;
  const screeningRef = useRef(screeningForm);
  screeningRef.current = screeningForm;

  const stopCountdown = useCallback(() => {
    if (countdownRef.current !== null) {
      window.clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
  }, []);

  const startResendCountdown = useCallback(
    (seconds: number) => {
      stopCountdown();
      let remaining = seconds;
      setLoginState((prev) => ({ ...prev, resendSecondsLeft: remaining }));
      countdownRef.current = window.setInterval(() => {
        remaining -= 1;
        setLoginState((prev) => ({
          ...prev,
          resendSecondsLeft: Math.max(0, remaining),
        }));
        if (remaining <= 0) {
          stopCountdown();
        }
      }, 1000);
    },
    [stopCountdown],
  );

  useEffect(() => () => stopCountdown(), [stopCountdown]);

  const triggerSparkleBurst = useCallback(() => {
    setSparkleBurstSignal((n) => n + 1);
  }, []);

  const clearToast = useCallback(() => setToastMessage(null), []);
  const showToast = useCallback((msg: string) => setToastMessage(msg), []);

  const syncWorkspaceNotesInternal = useCallback(async () => {
    const hasWarm = workspaceRef.current.notes.length > 0;
    if (!hasWarm) {
      setWorkspaceState((ws) => ({ ...ws, isLoadingNotes: true }));
    }
    try {
      const items = await casperRepository.loadWorkspaceNotes();
      setWorkspaceState((ws) => ({ ...ws, isLoadingNotes: false, notes: items }));
      const sess = sessionRef.current;
      if (sess.kind === 'authenticated') {
        userPreferences.saveNotesSnapshot(sess.telegramUserId, items);
      }
    } catch {
      setWorkspaceState((ws) => ({ ...ws, isLoadingNotes: false }));
    }
  }, []);

  const syncRelayMessagesInternal = useCallback(async () => {
    const hasWarm = workspaceRef.current.relayMessages.length > 0;
    if (!hasWarm) {
      setWorkspaceState((ws) => ({ ...ws, isLoadingRelay: true }));
    }
    try {
      const msgs = await casperRepository.loadRelayMessages();
      setWorkspaceState((ws) => ({
        ...ws,
        isLoadingRelay: false,
        relayMessages: msgs,
      }));
      const sess = sessionRef.current;
      if (sess.kind === 'authenticated') {
        userPreferences.saveRelaySnapshot(sess.telegramUserId, msgs);
      }
    } catch {
      setWorkspaceState((ws) => ({ ...ws, isLoadingRelay: false }));
    }
  }, []);

  const applyMemberState = useCallback(
    (
      state: WaitlistState,
      persistSnapshot = true,
      triggerBackgroundWorkspaceSync = true,
    ) => {
      setWaitlistState({ kind: 'success', waitlist: state });
      if (persistSnapshot && !state.channelRequired) {
        userPreferences.saveWaitlistSnapshot(state);
      }
      setPolicyForm((form) => {
        const prefill =
          state.policySignature?.trim() ||
          (state.name && state.name !== 'عضو کاسپیر' ? state.name : '');
        return {
          ...form,
          agreed: form.agreed || state.policyAccepted,
          signature: form.signature.trim() ? form.signature : prefill,
          errorMessage: null,
        };
      });
      setScreeningForm((form) => ({
        ...form,
        goal: form.goal.trim() ? form.goal : state.screeningAnswers.goal,
        motivation: form.motivation.trim()
          ? form.motivation
          : state.screeningAnswers.motivation,
        commitment: form.commitment.trim()
          ? form.commitment
          : state.screeningAnswers.commitment,
      }));
      if (triggerBackgroundWorkspaceSync) {
        if (state.mainAppUnlocked) {
          void Promise.all([
            syncWorkspaceNotesInternal(),
            syncRelayMessagesInternal(),
          ]);
        } else if (!state.channelRequired) {
          void syncRelayMessagesInternal();
        }
      }
    },
    [syncRelayMessagesInternal, syncWorkspaceNotesInternal],
  );

  const loadWaitlist = useCallback(
    async (
      telegramUserId: string,
      phone?: string | null,
      forceChannelCheck = false,
    ) => {
      const hasWarmState = waitlistRef.current.kind === 'success';
      if (!hasWarmState) {
        setWaitlistState({ kind: 'loading' });
      }
      try {
        const state = await casperRepository.loadWaitlistState(
          telegramUserId,
          phone,
          forceChannelCheck,
        );
        applyMemberState(state);
      } catch (e) {
        const msg =
          e instanceof Error
            ? e.message
            : 'دریافت وضعیت پرونده با خطا روبه‌رو شد.';
        if (waitlistRef.current.kind !== 'success') {
          setWaitlistState({ kind: 'error', message: msg });
        } else if (forceChannelCheck) {
          setToastMessage(msg || 'به‌روزرسانی وضعیت انجام نشد.');
        }
      }
    },
    [applyMemberState],
  );

  // Initial bootstrap: config status + saved session
  useEffect(() => {
    let active = true;
    (async () => {
      const status = await casperRepository.getConnectionStatus();
      if (!active) return;
      setConnectionStatus(status);
      setLoginState((prev) => ({
        ...prev,
        activeBotUsername: status.botUsername,
      }));

      const saved = userPreferences.getStoredSession();
      if (saved.telegramUserId) {
        setSessionState({
          kind: 'authenticated',
          telegramUserId: saved.telegramUserId,
          phoneNumber: saved.phoneNumber,
        });
        const cached = userPreferences.getCachedWaitlistSnapshot(
          saved.telegramUserId,
        );
        if (cached) {
          const hydrated: WaitlistState =
            !cached.phoneNumber && saved.phoneNumber
              ? { ...cached, phoneNumber: saved.phoneNumber }
              : cached;
          const cachedNotes = userPreferences.getCachedNotesSnapshot(
            saved.telegramUserId,
          );
          const cachedRelay = userPreferences.getCachedRelaySnapshot(
            saved.telegramUserId,
          );
          if (cachedNotes?.length || cachedRelay?.length) {
            setWorkspaceState((ws) => ({
              ...ws,
              notes: cachedNotes ?? ws.notes,
              relayMessages: cachedRelay ?? ws.relayMessages,
            }));
          }
          applyMemberState(hydrated, false, false);
        }
        await loadWaitlist(saved.telegramUserId, saved.phoneNumber, false);
      } else {
        setSessionState({ kind: 'unauthenticated' });
      }
    })();
    return () => {
      active = false;
    };
  }, [applyMemberState, loadWaitlist]);

  // Auth actions
  const onPhoneChanged = useCallback((value: string) => {
    const cleaned = toAsciiDigits(value)
      .replace(/[^\d+]/g, '')
      .slice(0, 15);
    setLoginState((prev) => ({
      ...prev,
      phoneInput: cleaned,
      errorMessage: null,
      requiredChannelUrl: null,
    }));
  }, []);

  const verifyOtpCode = useCallback(
    async (explicitOtp?: string) => {
      const current = loginRef.current;
      if (current.isVerifyingOtp) return;
      const otpToVerify = explicitOtp ?? current.otpInput;
      if (otpToVerify.length !== 6) {
        setLoginState((prev) => ({
          ...prev,
          errorMessage: 'کد ۶ رقمی ارسال‌شده در تلگرام را وارد کنید.',
        }));
        return;
      }
      const phone =
        current.normalizedPhone ||
        casperRepository.normalizePhone(current.phoneInput) ||
        current.phoneInput;

      setLoginState((prev) => ({
        ...prev,
        isVerifyingOtp: true,
        errorMessage: null,
      }));
      try {
        const waitlist = await casperRepository.verifyTelegramOtp(
          phone,
          otpToVerify,
        );
        stopCountdown();
        triggerSparkleBurst();
        setLoginState((prev) => ({
          ...prev,
          isVerifyingOtp: false,
          otpInput: '',
          errorMessage: null,
        }));
        setSessionState({
          kind: 'authenticated',
          telegramUserId: waitlist.telegramUserId,
          phoneNumber: waitlist.phoneNumber ?? phone,
        });
        applyMemberState(waitlist);
      } catch (e) {
        setLoginState((prev) => ({
          ...prev,
          isVerifyingOtp: false,
          errorMessage:
            e instanceof Error ? e.message : 'کد واردشده معتبر نیست.',
        }));
      }
    },
    [applyMemberState, stopCountdown, triggerSparkleBurst],
  );

  const onOtpChanged = useCallback(
    (value: string) => {
      const digitsOnly = toAsciiDigits(value).replace(/\D/g, '').slice(0, 6);
      const previous = loginRef.current.otpInput;
      setLoginState((prev) => ({
        ...prev,
        otpInput: digitsOnly,
        errorMessage: null,
      }));
      if (
        digitsOnly.length === 6 &&
        previous.length < 6 &&
        !loginRef.current.isVerifyingOtp
      ) {
        void verifyOtpCode(digitsOnly);
      }
    },
    [verifyOtpCode],
  );

  const backToPhoneEntry = useCallback(() => {
    stopCountdown();
    setLoginState((prev) => ({
      ...prev,
      step: 'PHONE_ENTRY',
      otpInput: '',
      resendSecondsLeft: 0,
      errorMessage: null,
      infoMessage: null,
      requiredChannelUrl: null,
    }));
  }, [stopCountdown]);

  const sendOtpCode = useCallback(async () => {
    const current = loginRef.current;
    if (current.isSendingOtp) return;
    const normalized = casperRepository.normalizePhone(current.phoneInput);
    if (!normalized) {
      setLoginState((prev) => ({
        ...prev,
        errorMessage:
          'شمارهٔ همراه را به‌صورت صحیح وارد کنید (مثال: 09123456789)',
        requiredChannelUrl: null,
      }));
      return;
    }

    setLoginState((prev) => ({
      ...prev,
      isSendingOtp: true,
      errorMessage: null,
      infoMessage: null,
      requiredChannelUrl: null,
    }));
    try {
      const dispatch = await casperRepository.sendTelegramOtp(normalized);
      triggerSparkleBurst();
      setLoginState((prev) => ({
        ...prev,
        step: 'OTP_ENTRY',
        normalizedPhone: dispatch.normalizedPhone,
        otpInput: '',
        isSendingOtp: false,
        activeBotUsername: dispatch.botUsername,
        infoMessage: dispatch.message,
        requiredChannelUrl: null,
      }));
      startResendCountdown(60);
    } catch (e) {
      const chErr =
        e instanceof ChannelMembershipRequiredError ? e : undefined;
      setLoginState((prev) => ({
        ...prev,
        isSendingOtp: false,
        errorMessage:
          e instanceof Error ? e.message : 'ارسال کد تأیید انجام نشد.',
        requiredChannelUrl: chErr?.channelUrl ?? null,
        requiredChannelHandle: chErr?.channelHandle ?? '@CaspierChannel',
      }));
    }
  }, [startResendCountdown, triggerSparkleBurst]);

  const resendOtpCode = useCallback(async () => {
    const current = loginRef.current;
    if (current.resendSecondsLeft > 0 || current.isSendingOtp) return;
    const phone = current.normalizedPhone || current.phoneInput;
    setLoginState((prev) => ({
      ...prev,
      isSendingOtp: true,
      errorMessage: null,
      requiredChannelUrl: null,
    }));
    try {
      await casperRepository.sendTelegramOtp(phone);
      triggerSparkleBurst();
      setLoginState((prev) => ({
        ...prev,
        isSendingOtp: false,
        otpInput: '',
        infoMessage: 'کد جدید به تلگرام شما ارسال شد.',
        requiredChannelUrl: null,
      }));
      startResendCountdown(60);
    } catch (e) {
      const chErr =
        e instanceof ChannelMembershipRequiredError ? e : undefined;
      setLoginState((prev) => ({
        ...prev,
        isSendingOtp: false,
        errorMessage:
          e instanceof Error ? e.message : 'ارسال مجدد کد ناموفق بود.',
        requiredChannelUrl: chErr?.channelUrl ?? null,
        requiredChannelHandle: chErr?.channelHandle ?? '@CaspierChannel',
      }));
    }
  }, [startResendCountdown, triggerSparkleBurst]);

  const refreshWaitlist = useCallback(() => {
    const sess = sessionRef.current;
    if (sess.kind !== 'authenticated') return;
    void loadWaitlist(sess.telegramUserId, sess.phoneNumber, true);
  }, [loadWaitlist]);

  // Policy Charter
  const onPolicyAgreedChange = useCallback((agreed: boolean) => {
    setPolicyForm((prev) => ({ ...prev, agreed, errorMessage: null }));
  }, []);

  const onPolicySignatureChange = useCallback((value: string) => {
    setPolicyForm((prev) => ({
      ...prev,
      signature: value.slice(0, 80),
      errorMessage: null,
    }));
  }, []);

  const submitPolicySignature = useCallback(async () => {
    const sess = sessionRef.current;
    if (sess.kind !== 'authenticated') return;
    const form = policyRef.current;
    if (form.isSubmitting) return;
    if (!form.agreed) {
      setPolicyForm((prev) => ({
        ...prev,
        errorMessage: 'برای ادامه باید تمام بندهای منشور و خط مشی را بپذیرید.',
      }));
      return;
    }
    const cleanSig = form.signature.trim().replace(/\s+/g, ' ');
    if (cleanSig.length < 2) {
      setPolicyForm((prev) => ({
        ...prev,
        errorMessage:
          'لطفاً نام و نام خانوادگی خود را به‌عنوان امضای دیجیتال وارد کنید.',
      }));
      return;
    }
    setPolicyForm((prev) => ({ ...prev, isSubmitting: true, errorMessage: null }));
    try {
      const updated = await casperRepository.signPolicy(
        sess.telegramUserId,
        sess.phoneNumber,
        true,
        cleanSig,
      );
      triggerSparkleBurst();
      setPolicyForm((prev) => ({
        ...prev,
        isSubmitting: false,
        agreed: true,
        signature: updated.policySignature || cleanSig,
        errorMessage: null,
      }));
      applyMemberState(updated);
      setToastMessage('منشور کاسپیر با امضای دیجیتال شما ثبت شد.');
    } catch (e) {
      setPolicyForm((prev) => ({
        ...prev,
        isSubmitting: false,
        errorMessage:
          e instanceof Error ? e.message : 'ثبت امضای منشور انجام نشد.',
      }));
    }
  }, [applyMemberState, triggerSparkleBurst]);

  // Screening Questionnaire
  const onScreeningGoalChange = useCallback((value: string) => {
    setScreeningForm((prev) => ({
      ...prev,
      goal: value.slice(0, 600),
      errorMessage: null,
    }));
  }, []);

  const onScreeningMotivationChange = useCallback((value: string) => {
    setScreeningForm((prev) => ({
      ...prev,
      motivation: value.slice(0, 600),
      errorMessage: null,
    }));
  }, []);

  const onScreeningCommitmentChange = useCallback((value: string) => {
    setScreeningForm((prev) => ({
      ...prev,
      commitment: value.slice(0, 500),
      errorMessage: null,
    }));
  }, []);

  const submitScreeningApplication = useCallback(async () => {
    const sess = sessionRef.current;
    if (sess.kind !== 'authenticated') return;
    const form = screeningRef.current;
    if (form.isSubmitting) return;
    setScreeningForm((prev) => ({
      ...prev,
      isSubmitting: true,
      errorMessage: null,
    }));
    try {
      const updated = await casperRepository.submitScreening(
        sess.telegramUserId,
        sess.phoneNumber,
        form.goal,
        form.motivation,
        form.commitment,
      );
      triggerSparkleBurst();
      setScreeningForm((prev) => ({
        ...prev,
        isSubmitting: false,
        errorMessage: null,
      }));
      applyMemberState(updated);
      setToastMessage('پرونده گزینش ثبت شد و در ارزیابی قرار گرفت.');
    } catch (e) {
      setScreeningForm((prev) => ({
        ...prev,
        isSubmitting: false,
        errorMessage:
          e instanceof Error ? e.message : 'ارسال پرونده با خطا روبه‌رو شد.',
      }));
    }
  }, [applyMemberState, triggerSparkleBurst]);

  const nextScreeningStep = useCallback(() => {
    const current = screeningRef.current;
    const activeVal =
      current.stepIndex === 0
        ? current.goal.trim()
        : current.stepIndex === 1
          ? current.motivation.trim()
          : current.commitment.trim();
    const minLen =
      current.stepIndex === 0 ? 16 : current.stepIndex === 1 ? 18 : 14;
    if (activeVal.length < minLen) {
      setScreeningForm((prev) => ({
        ...prev,
        errorMessage: `پاسخ این بخش خیلی کوتاه است؛ دست‌کم ${toPersianDigits(minLen)} نویسه شفاف بنویسید.`,
      }));
      return;
    }
    if (current.stepIndex < 2) {
      setScreeningForm((prev) => ({
        ...prev,
        stepIndex: prev.stepIndex + 1,
        errorMessage: null,
      }));
    } else {
      void submitScreeningApplication();
    }
  }, [submitScreeningApplication]);

  const prevScreeningStep = useCallback(() => {
    setScreeningForm((prev) =>
      prev.stepIndex > 0
        ? { ...prev, stepIndex: prev.stepIndex - 1, errorMessage: null }
        : prev,
    );
  }, []);

  const goToScreeningStep = useCallback((idx: number) => {
    setScreeningForm((prev) => ({
      ...prev,
      stepIndex: Math.min(2, Math.max(0, idx)),
      errorMessage: null,
    }));
  }, []);

  // Workspace Notes, Analyze & Relay
  const onNoteTitleChange = useCallback((value: string) => {
    setWorkspaceState((ws) => ({ ...ws, noteTitleInput: value.slice(0, 120) }));
  }, []);

  const onNoteBodyChange = useCallback((value: string) => {
    setWorkspaceState((ws) => ({ ...ws, noteBodyInput: value.slice(0, 4000) }));
  }, []);

  const onAnalyzeInputChange = useCallback((value: string) => {
    setWorkspaceState((ws) => ({ ...ws, analyzeInput: value.slice(0, 2500) }));
  }, []);

  const createWorkspaceNote = useCallback(async () => {
    const ws = workspaceRef.current;
    const title = ws.noteTitleInput.trim();
    const body = ws.noteBodyInput.trim();
    if (!title || !body) {
      setToastMessage('عنوان و متن یادداشت نمی‌تواند خالی باشد.');
      return;
    }
    if (ws.isSavingNote) return;
    const analysisSnapshot = ws.analyzeResult;
    const prevNotes = ws.notes;
    const tempId = -Date.now();
    const optimisticNote: MemberNoteItem = {
      id: tempId,
      title,
      body,
      aiAnalysis: analysisSnapshot,
    };
    setWorkspaceState((cur) => ({
      ...cur,
      isSavingNote: true,
      noteTitleInput: '',
      noteBodyInput: '',
      notes: [optimisticNote, ...prevNotes],
    }));
    try {
      const created = await casperRepository.createWorkspaceNote(
        title,
        body,
        analysisSnapshot,
      );
      let nextList: MemberNoteItem[] = [];
      setWorkspaceState((cur) => {
        nextList = [
          created,
          ...cur.notes.filter((n) => n.id !== tempId && n.id !== created.id),
        ];
        return { ...cur, isSavingNote: false, notes: nextList };
      });
      const sess = sessionRef.current;
      if (sess.kind === 'authenticated') {
        userPreferences.saveNotesSnapshot(sess.telegramUserId, nextList);
      }
      setToastMessage('یادداشت در کارپوشه ذخیره شد.');
    } catch (e) {
      setWorkspaceState((cur) => ({
        ...cur,
        isSavingNote: false,
        noteTitleInput: title,
        noteBodyInput: body,
        notes: prevNotes,
      }));
      setToastMessage(
        e instanceof Error ? e.message : 'ذخیرهٔ یادداشت ناموفق بود.',
      );
    }
  }, []);

  const deleteWorkspaceNote = useCallback(async (noteId: number) => {
    const prevNotes = workspaceRef.current.notes;
    const nextNotes = prevNotes.filter((n) => n.id !== noteId);
    setWorkspaceState((cur) => ({ ...cur, notes: nextNotes }));
    if (noteId < 0) return;
    try {
      await casperRepository.deleteWorkspaceNote(noteId);
      const sess = sessionRef.current;
      if (sess.kind === 'authenticated') {
        userPreferences.saveNotesSnapshot(sess.telegramUserId, nextNotes);
      }
    } catch (e) {
      setWorkspaceState((cur) => ({ ...cur, notes: prevNotes }));
      setToastMessage(
        e instanceof Error ? e.message : 'حذف یادداشت انجام نشد.',
      );
    }
  }, []);

  const analyzeWorkspaceBrief = useCallback(async () => {
    const ws = workspaceRef.current;
    const text = ws.analyzeInput.trim() || ws.noteBodyInput.trim();
    if (text.length < 8) {
      setToastMessage('برای تحلیل، متن کوتاه‌تری کمتر از ۸ نویسه وارد نکنید.');
      return;
    }
    if (ws.isAnalyzing) return;
    setWorkspaceState((cur) => ({ ...cur, isAnalyzing: true }));
    try {
      const { mode, analysis } =
        await casperRepository.analyzeWorkspaceBrief(text);
      setWorkspaceState((cur) => ({
        ...cur,
        isAnalyzing: false,
        analyzeMode: mode,
        analyzeResult: analysis,
      }));
    } catch (e) {
      setWorkspaceState((cur) => ({ ...cur, isAnalyzing: false }));
      setToastMessage(e instanceof Error ? e.message : 'تحلیل انجام نشد.');
    }
  }, []);

  const loadRelayMessages = useCallback(() => {
    void syncRelayMessagesInternal();
  }, [syncRelayMessagesInternal]);

  const onRelayInputChange = useCallback((value: string) => {
    setWorkspaceState((cur) => ({ ...cur, relayInput: value.slice(0, 2000) }));
  }, []);

  const sendRelayMessage = useCallback(async () => {
    const ws = workspaceRef.current;
    const text = ws.relayInput.trim();
    if (!text || ws.isSendingRelay) return;
    const prevMsgs = ws.relayMessages;
    const tempId = -Date.now();
    const optimistic: RelayMessageItem = {
      id: tempId,
      senderRole: 'member',
      body: text,
    };
    setWorkspaceState((cur) => ({
      ...cur,
      isSendingRelay: true,
      relayInput: '',
      relayMessages: [...prevMsgs, optimistic],
    }));
    try {
      const msg = await casperRepository.sendRelayMessage(text);
      let nextMsgs: RelayMessageItem[] = [];
      setWorkspaceState((cur) => {
        nextMsgs = [
          ...cur.relayMessages.filter(
            (m) => m.id !== tempId && m.id !== msg.id,
          ),
          msg,
        ];
        return { ...cur, isSendingRelay: false, relayMessages: nextMsgs };
      });
      const sess = sessionRef.current;
      if (sess.kind === 'authenticated') {
        userPreferences.saveRelaySnapshot(sess.telegramUserId, nextMsgs);
      }
      setToastMessage('پیام شما در صف انتقال مستقیم به مدیریت ثبت شد.');
    } catch (e) {
      setWorkspaceState((cur) => ({
        ...cur,
        isSendingRelay: false,
        relayInput: text,
        relayMessages: prevMsgs,
      }));
      setToastMessage(
        e instanceof Error ? e.message : 'ارسال پیام ناموفق بود.',
      );
    }
  }, []);

  const runAdminSelfTest = useCallback(async () => {
    const sess = sessionRef.current;
    if (sess.kind !== 'authenticated' || isMutating) return;
    setIsMutating(true);
    try {
      const resetState = await casperRepository.runAdminSelfTest(
        sess.telegramUserId,
        sess.phoneNumber,
      );
      setIsMutating(false);
      setScreeningForm({ ...INITIAL_SCREENING, stepIndex: 0 });
      applyMemberState(resetState);
      setToastMessage(
        'پرونده ادمین برای تست گزینش و ورود به مرحله پرسش اول بازگشت.',
      );
    } catch (e) {
      setIsMutating(false);
      setToastMessage(
        e instanceof Error ? e.message : 'بازنشانی آزمایشی انجام نشد.',
      );
    }
  }, [applyMemberState, isMutating]);

  const revealInviteCode = useCallback(async () => {
    const sess = sessionRef.current;
    if (sess.kind !== 'authenticated') return;
    try {
      const updated = await casperRepository.revealInviteCode(
        sess.telegramUserId,
        sess.phoneNumber,
      );
      applyMemberState(updated);
      triggerSparkleBurst();
    } catch (e) {
      setToastMessage(
        e instanceof Error ? e.message : 'گشودن کد دعوت با خطا مواجه شد.',
      );
    }
  }, [applyMemberState, triggerSparkleBurst]);

  const optOutWaitlist = useCallback(async () => {
    const sess = sessionRef.current;
    if (sess.kind !== 'authenticated') return;
    setIsMutating(true);
    try {
      await casperRepository.optOutUser();
      setIsMutating(false);
      setToastMessage('اطلاعات شما با موفقیت از سامانه پاک شد.');
      setPolicyForm(INITIAL_POLICY);
      setScreeningForm(INITIAL_SCREENING);
      setWorkspaceState(INITIAL_WORKSPACE);
      setLoginState(createInitialLogin(casperRepository.botUsername));
      setSessionState({ kind: 'unauthenticated' });
    } catch (e) {
      setIsMutating(false);
      setToastMessage(
        e instanceof Error ? e.message : 'لغو عضویت انجام نشد.',
      );
    }
  }, []);

  const signOut = useCallback(() => {
    casperRepository.signOut();
    stopCountdown();
    setPolicyForm(INITIAL_POLICY);
    setScreeningForm(INITIAL_SCREENING);
    setWorkspaceState(INITIAL_WORKSPACE);
    setLoginState(createInitialLogin(casperRepository.botUsername));
    setSessionState({ kind: 'unauthenticated' });
  }, [stopCountdown]);

  return {
    connectionStatus,
    sessionState,
    loginState,
    waitlistState,
    policyForm,
    screeningForm,
    workspaceState,
    sparkleBurstSignal,
    toastMessage,
    isMutating,
    botUsername: connectionStatus.botUsername || casperRepository.botUsername,
    triggerSparkleBurst,
    clearToast,
    showToast,
    onPhoneChanged,
    onOtpChanged,
    sendOtpCode,
    resendOtpCode,
    verifyOtpCode,
    backToPhoneEntry,
    refreshWaitlist,
    onPolicyAgreedChange,
    onPolicySignatureChange,
    submitPolicySignature,
    onScreeningGoalChange,
    onScreeningMotivationChange,
    onScreeningCommitmentChange,
    nextScreeningStep,
    prevScreeningStep,
    goToScreeningStep,
    onNoteTitleChange,
    onNoteBodyChange,
    createWorkspaceNote,
    deleteWorkspaceNote,
    onAnalyzeInputChange,
    analyzeWorkspaceBrief,
    loadRelayMessages,
    onRelayInputChange,
    sendRelayMessage,
    runAdminSelfTest,
    revealInviteCode,
    optOutWaitlist,
    signOut,
  };
}
