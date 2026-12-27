import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  api,
  initTokens,
  clearTokens,
  ApiError,
  getAccessToken,
  interfaceLanguageHeader,
  restoreSession,
  setAuthRejectedHandler,
  setSessionUserHandler,
  tryRefreshTokens,
} from "../lib/apiClient";
import { getPublicApiBase } from "../lib/backendUrl";
import { track as trackAnalytics, reset as resetAnalytics } from "../analytics";
import {
  DEV_MOCK_USER,
  isDevAuthEnabled,
  loginDevUserViaBackend,
} from "../lib/devAuth";
import { clearOnboardingDraft } from "../lib/onboardingDraft";
import { clearAccountStores } from "./accountState";

/** Empties everything this browser keeps about the person who was signed in. */
function clearAccountData() {
  clearPersistedTripsForAuth();
  clearAccountStores();
}

function clearPersistedTripsForAuth() {
  clearOnboardingDraft();
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { useTripsStore } = require("./tripsStore");
    useTripsStore.getState().clearAuthTrips();
  } catch {
    /* trips store unavailable */
  }
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  isVerified?: boolean;
  isGuest?: boolean;
  profileComplete?: boolean;
  onboardingStep?: number;
}

export type RecentAccount = Pick<User, "id" | "email" | "name" | "avatar">;

const RECENT_ACCOUNTS_KEY = "vandrouka-recent-accounts";
const AUTH_STORAGE_KEY = "auth-storage";

function persistableAvatar(avatar?: string): string | undefined {
  if (!avatar) return undefined;
  const value = avatar.trim();
  // Never persist previews/base64 images in localStorage. A single uploaded photo
  // can exceed the browser quota and prevent login entirely. The live user object
  // still keeps the avatar; after reload /auth/me restores it from the server.
  if (!value || value.startsWith("data:") || value.startsWith("blob:") || value.length > 2048) {
    return undefined;
  }
  return value;
}

export function readRecentAccounts(): RecentAccount[] {
  if (typeof window === "undefined") return [];
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_ACCOUNTS_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((account) => account?.id && account?.email && account?.name).slice(0, 5)
      : [];
  } catch {
    return [];
  }
}

function rememberAccount(user: User) {
  if (typeof window === "undefined" || user.isGuest || !user.email) return;
  const avatar = persistableAvatar(user.avatar);
  const account: RecentAccount = {
    id: user.id,
    email: user.email,
    name: user.name,
    ...(avatar ? { avatar } : {}),
  };
  const accounts = [account, ...readRecentAccounts().filter((item) => item.id !== user.id)]
    .slice(0, 5)
    .map((item) => {
      const safeAvatar = persistableAvatar(item.avatar);
      return safeAvatar ? { ...item, avatar: safeAvatar } : { id: item.id, email: item.email, name: item.name };
    });
  try {
    localStorage.setItem(RECENT_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // Recent-account history must never block authentication.
    try { localStorage.removeItem(RECENT_ACCOUNTS_KEY); } catch { /* noop */ }
  }
}

export function forgetRecentAccount(id: string) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      RECENT_ACCOUNTS_KEY,
      JSON.stringify(readRecentAccounts().filter((account) => account.id !== id)),
    );
  } catch {
    try { localStorage.removeItem(RECENT_ACCOUNTS_KEY); } catch { /* noop */ }
  }
}

export interface RegisterResult {
  ok?: boolean;
  verificationRequired?: boolean;
  email?: string;
  /** Sent back with the e-mail code, so this registration's password is the one that applies. */
  registrationId?: string;
  /** No letter was sent: `message` explains the code to type. */
  temporaryVerification?: boolean;
  message?: string;
  user?: User;
  accessToken?: string;
}

async function browserAuthSession<T>(action: "login" | "register", payload: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/auth/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ action, ...payload }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Without a text of the server the form shows its own one.
    throw new ApiError(res.status, data.error ?? data.message ?? "", data);
  }
  return data as T;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isGuest: boolean;
  isLoading: boolean;
  isHydrated: boolean; // true после восстановления токена при старте
  sessionExpiresAt: number | null;
  /** The person signed out: the next sign-in does not return to the page they left. */
  signedOut: boolean;
  resetEmailSent: boolean;
  resetEmail: string | null;

  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<RegisterResult>;
  loginWithOAuth: (vandrouka: { accessToken: string; user: User }) => void;
  loginAsGuest: () => void;
  loginAsDevUser: () => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (data: Partial<Pick<User, "name">>) => Promise<void>;
  uploadAvatar: (file: File) => Promise<string>;
  sendPasswordReset: (email: string) => Promise<void>;
  clearResetState: () => void;
  checkSessionExpiry: () => void;
  refreshUser: () => Promise<void>;
  initializeAuth: () => Promise<void>; // вызывается при старте
  expireRejectedSession: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      isAuthenticated: false,
      isGuest: false,
      isLoading: false,
      isHydrated: false,
      sessionExpiresAt: null,
      signedOut: false,
      resetEmailSent: false,
      resetEmail: null,

      login: async (email, password) => {
        set({ isLoading: true });
        try {
          const data = await browserAuthSession<{ user: User; accessToken: string }>("login", { email, password });

          initTokens(data.accessToken);
          rememberAccount(data.user);
          clearAccountData();
          set({
            user: data.user,
            isAuthenticated: true,
            isGuest: false,
            isLoading: false,
            isHydrated: true,
            sessionExpiresAt: Date.now() + SESSION_TTL_MS,
          });
          trackAnalytics("login_completed", { method: "email" });
        } catch (err) {
          set({ isLoading: false });
          throw err;
        }
      },

      register: async (email, password, name) => {
        set({ isLoading: true });
        try {
          const data = await browserAuthSession<RegisterResult>("register", { email, password, name });

          if (data.accessToken && data.user) {
            initTokens(data.accessToken);
            rememberAccount(data.user);
            clearAccountData();
            set({
              user: data.user,
              isAuthenticated: true,
              isGuest: false,
              isLoading: false,
              isHydrated: true,
              sessionExpiresAt: Date.now() + SESSION_TTL_MS,
            });
            trackAnalytics("signup_completed", { method: "email" });
          } else {
            set({ isLoading: false });
          }

          return data;
        } catch (err) {
          set({ isLoading: false });
          throw err;
        }
      },

      loginWithOAuth: ({ accessToken, user }) => {
        initTokens(accessToken);
        rememberAccount(user);
        clearAccountData();
        set({
          user,
          isAuthenticated: true,
          isGuest: false,
          isLoading: false,
          isHydrated: true,
          sessionExpiresAt: Date.now() + SESSION_TTL_MS,
        });
      },

      loginAsGuest: () => {
        const guestId = `guest-${Date.now()}`;
        set({
          user: {
            id: guestId,
            email: "",
            name: "Гость",
            avatar: `https://api.dicebear.com/7.x/avataaars/svg?seed=${guestId}`,
            isGuest: true,
          },
          isAuthenticated: true,
          isGuest: true,
          isHydrated: true,
          sessionExpiresAt: Date.now() + SESSION_TTL_MS,
        });
      },

      loginAsDevUser: async () => {
        if (process.env.NEXT_PUBLIC_QA_MODE === "true") {
          get().loginAsGuest();
          return;
        }
        if (!isDevAuthEnabled()) return;
        set({ isLoading: true });
        try {
          const data = await loginDevUserViaBackend(<T,>(path: string, body: unknown, opts?: { skipAuth?: boolean }) =>
            api.post<T>(path, body, opts)
          );
          initTokens(data.accessToken);
          rememberAccount(data.user);
          clearAccountData();
          set({
            user: data.user,
            isAuthenticated: true,
            isGuest: false,
            isLoading: false,
            isHydrated: true,
            sessionExpiresAt: Date.now() + SESSION_TTL_MS,
          });
        } catch (err) {
          console.warn("[dev auth] backend login failed, using guest session:", err);
          get().loginAsGuest();
          set({ isLoading: false });
        }
      },

      logout: async () => {
        // Clear local identity first. Network cleanup must never leave another
        // account visible or let an in-flight refresh restore this session.
        clearTokens();
        clearAccountData();
        set({
          user: null,
          isAuthenticated: false,
          isGuest: false,
          sessionExpiresAt: null,
          signedOut: true,
          resetEmailSent: false,
          resetEmail: null,
        });
        trackAnalytics("logout_completed", {});
        resetAnalytics();

        await Promise.allSettled([
          fetch("/api/auth/session", { method: "DELETE", credentials: "include" }),
          import("next-auth/react").then(({ signOut }) => signOut({ redirect: false })),
        ]);
      },

      updateProfile: async (data) => {
        const updated = await api.patch<User>("/auth/profile", data);
        set((state) => ({
          user: state.user ? { ...state.user, ...updated } : null,
        }));
      },

      uploadAvatar: async (file: File): Promise<string> => {
        const apiBase = getPublicApiBase();

        const send = async (token: string | null) => {
          const formData = new FormData();
          formData.append("avatar", file);
          return fetch(`${apiBase}/uploads/avatar`, {
            method: "POST",
            headers: { ...interfaceLanguageHeader(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            body: formData,
          });
        };

        let res = await send(getAccessToken());
        if (res.status === 401 && await tryRefreshTokens()) {
          res = await send(getAccessToken());
        }

        if (res.ok) {
          const data = await res.json();
          if (data.avatar) {
            set((state) => ({
              user: state.user ? { ...state.user, avatar: data.avatar } : null,
            }));
          }
          return data.url || data.avatar;
        }
        const errData = await res.json().catch(() => ({}));
        throw new ApiError(res.status, errData.error ?? "", errData);
      },

      sendPasswordReset: async (email) => {
        set({ isLoading: true });
        try {
          await api.post("/auth/forgot-password", { email }, { skipAuth: true });
          set({ isLoading: false, resetEmailSent: true, resetEmail: email });
        } catch (err) {
          set({ isLoading: false });
          throw err;
        }
      },

      clearResetState: () => {
        set({ resetEmailSent: false, resetEmail: null });
      },

      checkSessionExpiry: () => {
        const { sessionExpiresAt, isAuthenticated } = get();
        if (isAuthenticated && sessionExpiresAt && Date.now() > sessionExpiresAt) {
          get().expireRejectedSession();
        }
      },

      refreshUser: async () => {
        const { isGuest } = get();
        if (isGuest) return;
        try {
          const user = await api.get<User>("/auth/me");
          set({ user });
        } catch (error) {
          if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
            await get().logout();
          }
        }
      },

      expireRejectedSession: () => {
        clearTokens();
        clearAccountData();
        set({
          user: null,
          isAuthenticated: false,
          isGuest: false,
          isLoading: false,
          isHydrated: true,
          sessionExpiresAt: null,
          signedOut: false,
          resetEmailSent: false,
          resetEmail: null,
        });
        resetAnalytics();

        // Clear a possibly stale Auth.js/httpOnly-cookie session without
        // delaying the local redirect to /auth.
        void Promise.allSettled([
          fetch("/api/auth/session", { method: "DELETE", credentials: "include" }),
          import("next-auth/react").then(({ signOut }) => signOut({ redirect: false })),
        ]);
      },

      // Вызывается один раз при старте приложения. Refresh token никогда не читается JS:
      // сессию восстанавливает BFF из Secure HttpOnly cookie.
      initializeAuth: async () => {
        const current = get();
        if (current.isHydrated && current.isAuthenticated && !current.isGuest && getAccessToken()) {
          return;
        }

        const hardKick = setTimeout(() => {
          if (!get().isHydrated) set({ isHydrated: true });
        }, 300);
        try {
          if (get().isGuest) {
            set({ isHydrated: true });
            return;
          }

          if (isDevAuthEnabled() && process.env.NEXT_PUBLIC_QA_MODE === "true") {
            set({ isHydrated: true });
            return;
          }

          const session = await restoreSession();
          if (session.status === "refreshed") {
            const user = session.user as User;
            rememberAccount(user);
            set({
              user,
              isAuthenticated: true,
              isGuest: false,
              sessionExpiresAt: Date.now() + SESSION_TTL_MS,
              isHydrated: true,
            });
            return;
          }
          // Временная проблема сервера не должна стирать persisted UI-сессию, а вход
          // или выход, случившийся за время запроса, важнее его ответа.
          if (session.status === "unavailable" || session.status === "superseded") {
            set({ isHydrated: true });
            return;
          }

          clearTokens();
          if (get().user) clearAccountData();
          set({
            user: null,
            isAuthenticated: false,
            isGuest: false,
            sessionExpiresAt: null,
            isHydrated: true,
          });
        } finally {
          clearTimeout(hardKick);
          if (!get().isHydrated) set({ isHydrated: true });
        }
      },
    }),
    {
      name: AUTH_STORAGE_KEY,
      partialize: (state) => ({
        user: state.user
          ? (() => {
              const avatar = persistableAvatar(state.user.avatar);
              return avatar ? { ...state.user, avatar } : { ...state.user, avatar: undefined };
            })()
          : null,
        isAuthenticated: state.isAuthenticated,
        isGuest: state.isGuest,
        sessionExpiresAt: state.sessionExpiresAt,
      }),
    }
  )
);

setAuthRejectedHandler(() => {
  useAuthStore.getState().expireRejectedSession();
});

/** Who is signed in according to the tab that wrote last: all tabs share the session cookies. */
function persistedUserId(): string | null {
  try {
    return JSON.parse(localStorage.getItem(AUTH_STORAGE_KEY) ?? "null")?.state?.user?.id ?? null;
  } catch {
    return null;
  }
}

setSessionUserHandler((owner) => {
  const { user, isGuest } = useAuthStore.getState();
  if (!user || isGuest || user.id === owner.id) return true;
  clearAccountData();
  useAuthStore.setState({ user: owner as User, sessionExpiresAt: Date.now() + SESSION_TTL_MS });
  // Open screens and unsaved forms belong to the previous person.
  if (persistedUserId() === owner.id) window.location.reload();
  return false;
});

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== AUTH_STORAGE_KEY) return;
    const { user, isGuest } = useAuthStore.getState();
    // Read again: by now the other tab may have signed in after it signed out.
    const owner = persistedUserId();
    if (!user || isGuest || owner === user.id) return;
    if (owner) {
      window.location.reload();
      return;
    }
    // Signed out in another tab, which also ends the session on the server.
    clearTokens();
    clearAccountData();
    useAuthStore.setState({ user: null, isAuthenticated: false, isGuest: false, sessionExpiresAt: null, signedOut: true });
  });
}
