import type {
  MemberNoteItem,
  RelayMessageItem,
  WaitlistState,
} from '../types/casper';

export interface StoredSession {
  telegramUserId: string | null;
  phoneNumber: string | null;
  sessionToken: string | null;
}

const KEYS = {
  ACTIVE_TELEGRAM_USER_ID: 'casper_active_telegram_user_id',
  ACTIVE_PHONE_NUMBER: 'casper_active_phone_number',
  WORKER_SESSION_TOKEN: 'casper_worker_session_token',
  REVEALED_INVITE_IDS: 'casper_revealed_invite_ids',
  CACHED_WAITLIST_USER_ID: 'casper_cached_waitlist_user_id',
  CACHED_WAITLIST_JSON: 'casper_cached_waitlist_json',
  CACHED_NOTES_USER_ID: 'casper_cached_notes_user_id',
  CACHED_NOTES_JSON: 'casper_cached_notes_json',
  CACHED_RELAY_USER_ID: 'casper_cached_relay_user_id',
  CACHED_RELAY_JSON: 'casper_cached_relay_json',
} as const;

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore quota or storage restriction errors
  }
}

function safeRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore
  }
}

export const userPreferences = {
  getStoredSession(): StoredSession {
    return {
      telegramUserId: safeGet(KEYS.ACTIVE_TELEGRAM_USER_ID)?.trim() || null,
      phoneNumber: safeGet(KEYS.ACTIVE_PHONE_NUMBER)?.trim() || null,
      sessionToken: safeGet(KEYS.WORKER_SESSION_TOKEN)?.trim() || null,
    };
  },

  getSessionToken(): string | null {
    return safeGet(KEYS.WORKER_SESSION_TOKEN)?.trim() || null;
  },

  saveSession(
    telegramUserId: string,
    phoneNumber?: string | null,
    sessionToken?: string | null,
  ): void {
    safeSet(KEYS.ACTIVE_TELEGRAM_USER_ID, telegramUserId.trim());
    if (phoneNumber && phoneNumber.trim()) {
      safeSet(KEYS.ACTIVE_PHONE_NUMBER, phoneNumber.trim());
    } else {
      safeRemove(KEYS.ACTIVE_PHONE_NUMBER);
    }
    if (sessionToken && sessionToken.trim()) {
      safeSet(KEYS.WORKER_SESSION_TOKEN, sessionToken.trim());
    } else {
      safeRemove(KEYS.WORKER_SESSION_TOKEN);
    }
  },

  saveWaitlistSnapshot(state: WaitlistState): void {
    const cleanId = state.telegramUserId.trim();
    if (!cleanId || state.channelRequired) return;
    // Strip phone PII from cached waitlist snapshot just like Android UserPreferencesRepository
    const slim: WaitlistState = { ...state, phoneNumber: null };
    try {
      safeSet(KEYS.CACHED_WAITLIST_USER_ID, cleanId);
      safeSet(KEYS.CACHED_WAITLIST_JSON, JSON.stringify(slim));
    } catch {
      // Ignore
    }
  },

  getCachedWaitlistSnapshot(telegramUserId: string): WaitlistState | null {
    const cleanId = telegramUserId.trim();
    if (!cleanId) return null;
    if (safeGet(KEYS.CACHED_WAITLIST_USER_ID) !== cleanId) return null;
    const raw = safeGet(KEYS.CACHED_WAITLIST_JSON);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as WaitlistState;
    } catch {
      return null;
    }
  },

  saveNotesSnapshot(telegramUserId: string, notes: MemberNoteItem[]): void {
    const cleanId = telegramUserId.trim();
    if (!cleanId) return;
    try {
      safeSet(KEYS.CACHED_NOTES_USER_ID, cleanId);
      safeSet(KEYS.CACHED_NOTES_JSON, JSON.stringify(notes.slice(0, 100)));
    } catch {
      // Ignore
    }
  },

  getCachedNotesSnapshot(telegramUserId: string): MemberNoteItem[] | null {
    const cleanId = telegramUserId.trim();
    if (!cleanId) return null;
    if (safeGet(KEYS.CACHED_NOTES_USER_ID) !== cleanId) return null;
    const raw = safeGet(KEYS.CACHED_NOTES_JSON);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as MemberNoteItem[];
    } catch {
      return null;
    }
  },

  saveRelaySnapshot(telegramUserId: string, messages: RelayMessageItem[]): void {
    const cleanId = telegramUserId.trim();
    if (!cleanId) return;
    try {
      safeSet(KEYS.CACHED_RELAY_USER_ID, cleanId);
      safeSet(KEYS.CACHED_RELAY_JSON, JSON.stringify(messages.slice(-120)));
    } catch {
      // Ignore
    }
  },

  getCachedRelaySnapshot(telegramUserId: string): RelayMessageItem[] | null {
    const cleanId = telegramUserId.trim();
    if (!cleanId) return null;
    if (safeGet(KEYS.CACHED_RELAY_USER_ID) !== cleanId) return null;
    const raw = safeGet(KEYS.CACHED_RELAY_JSON);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as RelayMessageItem[];
    } catch {
      return null;
    }
  },

  clearSession(): void {
    safeRemove(KEYS.ACTIVE_TELEGRAM_USER_ID);
    safeRemove(KEYS.ACTIVE_PHONE_NUMBER);
    safeRemove(KEYS.WORKER_SESSION_TOKEN);
    safeRemove(KEYS.CACHED_WAITLIST_USER_ID);
    safeRemove(KEYS.CACHED_WAITLIST_JSON);
    safeRemove(KEYS.CACHED_NOTES_USER_ID);
    safeRemove(KEYS.CACHED_NOTES_JSON);
    safeRemove(KEYS.CACHED_RELAY_USER_ID);
    safeRemove(KEYS.CACHED_RELAY_JSON);
  },

  isInviteRevealed(userId: string): boolean {
    const clean = userId.trim();
    if (!clean) return false;
    try {
      const raw = safeGet(KEYS.REVEALED_INVITE_IDS);
      if (!raw) return false;
      const arr = JSON.parse(raw) as string[];
      return Array.isArray(arr) && arr.includes(clean);
    } catch {
      return false;
    }
  },

  markInviteRevealed(userId: string): void {
    const clean = userId.trim();
    if (!clean) return;
    try {
      const raw = safeGet(KEYS.REVEALED_INVITE_IDS);
      const arr = raw ? (JSON.parse(raw) as string[]) : [];
      const set = new Set(Array.isArray(arr) ? arr : []);
      set.add(clean);
      safeSet(KEYS.REVEALED_INVITE_IDS, JSON.stringify([...set]));
    } catch {
      // Ignore
    }
  },
};
