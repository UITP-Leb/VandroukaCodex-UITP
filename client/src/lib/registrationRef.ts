import type { TFunction } from "i18next";
import { showToast } from "@/lib/toast";

/**
 * The registration made in this tab. Its id goes back with the code, so that the
 * password typed here is the one that applies, also after the page is reloaded.
 */
const KEY = "vandrouka.registration";

export function rememberRegistration(email: string, id: unknown): void {
  try {
    if (typeof id === "string") sessionStorage.setItem(KEY, JSON.stringify({ email: email.trim().toLowerCase(), id }));
  } catch { /* storage unavailable */ }
}

export function registrationIdFor(email: string): string | undefined {
  try {
    const stored = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    return stored?.email === email.trim().toLowerCase() ? stored.id : undefined;
  } catch {
    return undefined;
  }
}

/** After a successful confirmation. The server drops a password that nobody tied to this mailbox. */
export function finishRegistration(reply: { passwordCleared?: boolean }, t: TFunction): void {
  try { sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ }
  if (reply.passwordCleared) showToast.info(t("auth.passwordCleared"));
}
