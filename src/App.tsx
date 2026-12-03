import { useEffect } from 'react';
import { CosmicBackground } from './components/CosmicBackground';
import { useCasperApp } from './hooks/useCasperApp';
import { AdmissionGateScreen } from './screens/AdmissionGateScreen';
import { LoginScreen } from './screens/LoginScreen';
import { MainWorkspaceScreen } from './screens/MainWorkspaceScreen';

export function App() {
  const app = useCasperApp();
  const { toastMessage, clearToast } = app;

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => {
      clearToast();
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [toastMessage, clearToast]);

  const showMainWorkspace =
    app.sessionState.kind === 'authenticated' &&
    app.waitlistState.kind === 'success' &&
    app.waitlistState.waitlist.mainAppUnlocked &&
    !app.waitlistState.waitlist.channelRequired &&
    app.waitlistState.waitlist.policyAccepted;

  return (
    <CosmicBackground burstSignal={app.sparkleBurstSignal}>
      {app.sessionState.kind === 'checking' ? (
        <div className="flex min-h-dvh w-full items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--casper-hairline)] border-t-[var(--casper-accent)]" />
        </div>
      ) : app.sessionState.kind === 'unauthenticated' ? (
        <LoginScreen
          state={app.loginState}
          connectionStatus={app.connectionStatus}
          onPhoneChange={app.onPhoneChanged}
          onOtpChange={app.onOtpChanged}
          onSendOtp={() => void app.sendOtpCode()}
          onResendOtp={() => void app.resendOtpCode()}
          onVerifyOtp={() => void app.verifyOtpCode()}
          onBackToPhone={app.backToPhoneEntry}
          onLogoTapBurst={app.triggerSparkleBurst}
          onShowMessage={app.showToast}
        />
      ) : showMainWorkspace && app.waitlistState.kind === 'success' ? (
        <MainWorkspaceScreen
          state={app.waitlistState.waitlist}
          workspaceState={app.workspaceState}
          isMutating={app.isMutating}
          onLogoTapBurst={app.triggerSparkleBurst}
          onRefresh={app.refreshWaitlist}
          onNoteTitleChange={app.onNoteTitleChange}
          onNoteBodyChange={app.onNoteBodyChange}
          onCreateNote={() => void app.createWorkspaceNote()}
          onDeleteNote={(id) => void app.deleteWorkspaceNote(id)}
          onAnalyzeInputChange={app.onAnalyzeInputChange}
          onAnalyzeBrief={() => void app.analyzeWorkspaceBrief()}
          onRelayInputChange={app.onRelayInputChange}
          onSendRelay={() => void app.sendRelayMessage()}
          onRefreshRelay={app.loadRelayMessages}
          onRevealInvite={() => void app.revealInviteCode()}
          onRunAdminSelfTest={() => void app.runAdminSelfTest()}
          onOptOut={() => void app.optOutWaitlist()}
          onSignOut={app.signOut}
          onShowMessage={app.showToast}
        />
      ) : (
        <AdmissionGateScreen
          waitlistState={app.waitlistState}
          policyForm={app.policyForm}
          screeningForm={app.screeningForm}
          workspaceState={app.workspaceState}
          isMutating={app.isMutating}
          botUsername={app.botUsername}
          onLogoTapBurst={app.triggerSparkleBurst}
          onRefresh={app.refreshWaitlist}
          onPolicyAgreedChange={app.onPolicyAgreedChange}
          onPolicySignatureChange={app.onPolicySignatureChange}
          onSubmitPolicy={() => void app.submitPolicySignature()}
          onGoalChange={app.onScreeningGoalChange}
          onMotivationChange={app.onScreeningMotivationChange}
          onCommitmentChange={app.onScreeningCommitmentChange}
          onNextScreeningStep={app.nextScreeningStep}
          onPrevScreeningStep={app.prevScreeningStep}
          onGoToScreeningStep={app.goToScreeningStep}
          onRevealInvite={() => void app.revealInviteCode()}
          onRelayInputChange={app.onRelayInputChange}
          onSendRelay={() => void app.sendRelayMessage()}
          onRefreshRelay={app.loadRelayMessages}
          onRunAdminSelfTest={() => void app.runAdminSelfTest()}
          onOptOut={() => void app.optOutWaitlist()}
          onSignOut={app.signOut}
          onShowMessage={app.showToast}
        />
      )}

      {toastMessage && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
          <button
            type="button"
            onClick={clearToast}
            role="status"
            className="animate-casper-enter pointer-events-auto max-w-[440px] rounded-2xl border border-[var(--casper-hairline)] bg-[var(--casper-surface)] px-4 py-3 text-center text-[13px] font-medium text-[var(--casper-ink)] shadow-lg"
          >
            {toastMessage}
          </button>
        </div>
      )}
    </CosmicBackground>
  );
}

export default App;
