import { cookies } from "next/headers";
import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import type { DefaultSession } from "next-auth";
import type { Provider } from "next-auth/providers";

import { LANGUAGE_COOKIE_KEY, isSupportedLocale } from "@/i18n/locales";
import { getBackendApiUrl } from "@/lib/backendUrl";

function canonicalAuthUrl(): string {
  const configured = (
    process.env.AUTH_URL ??
    process.env.NEXTAUTH_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    ""
  ).trim();

  // The QA stack serves the production build on a loopback address.
  if (process.env.NODE_ENV !== "production" || process.env.APP_ENV === "qa") return configured || "http://localhost:3000";

  try {
    const url = new URL(configured);
    const unsafeHost = url.hostname === "localhost" || url.hostname === "127.0.0.1" || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname);
    if (!unsafeHost && url.protocol === "https:") return url.origin;
  } catch {
    // Invalid production URL falls through to canonical public host.
  }
  return "https://beltripplanner.com";
}

const authUrl = canonicalAuthUrl();
process.env.AUTH_URL = authUrl;
process.env.NEXTAUTH_URL = authUrl;

const BACKEND = getBackendApiUrl();
const googleClientId = process.env.AUTH_GOOGLE_ID?.trim();
const googleClientSecret = process.env.AUTH_GOOGLE_SECRET?.trim();
const providers: Provider[] =
  googleClientId && googleClientSecret
    ? [
        Google({
          clientId: googleClientId,
          clientSecret: googleClientSecret,
          authorization: { params: { ["prompt"]: "select_account" } },
        }),
      ]
    : [];

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Required when self-hosting behind a reverse proxy (nginx).
  // Auth.js v5 refuses OAuth callback hosts without this.
  trustHost: true,

  providers,

  callbacks: {
    async jwt({ token, account, profile }) {
      // First sign-in: exchange OAuth identity for Vandrouka JWT
      if (account && profile) {
        // Never retain a previous Vandrouka identity when OAuth account
        // changes or backend exchange fails.
        delete token.vandrouka;
        const language = (await cookies()).get(LANGUAGE_COOKIE_KEY)?.value;
        const res = await fetch(`${BACKEND}/auth/oauth`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-service-token": process.env.SERVICE_TOKEN ?? "",
            ...(isSupportedLocale(language) ? { "Accept-Language": language } : {}),
          },
          body: JSON.stringify({
            provider: account.provider,
            providerId: account.providerAccountId,
            email: profile.email ?? token.email,
            emailVerified: typeof profile.email_verified === "boolean" ? profile.email_verified : undefined,
            name: profile.name ?? token.name ?? "User",
            avatar: (profile as Record<string, unknown>).picture ?? (profile as Record<string, unknown>).image ?? null,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          token.vandrouka = data as VandroukaTokenData;
        }
      }
      return token;
    },

    async session({ session, token }) {
      if (token.vandrouka) {
        const raw = token.vandrouka as VandroukaTokenData;
        (session as VandroukaSession).vandrouka = {
          accessToken: raw.accessToken,
          user: raw.user,
        };
      }
      return session;
    },
  },

  pages: {
    signIn: "/auth",
    error: "/auth",
  },

  session: { strategy: "jwt" },
});

interface VandroukaUser {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  isVerified: boolean;
}

interface VandroukaTokenData {
  accessToken: string;
  refreshToken: string;
  user: VandroukaUser;
  passwordCleared?: boolean;
}

interface VandroukaSessionData {
  accessToken: string;
  user: VandroukaUser;
}

interface VandroukaSession extends DefaultSession {
  vandrouka?: VandroukaSessionData;
}

// Browser-visible Auth.js session never contains the backend refresh token.
declare module "next-auth" {
  interface Session {
    vandrouka?: VandroukaSessionData;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    vandrouka?: VandroukaTokenData;
  }
}
