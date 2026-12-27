import type { TFunction } from "i18next";
import { ApiError } from "@/lib/apiClient";

export function authErrorMessage(error: unknown, t: TFunction, fallbackKey = "auth.errorGeneric"): string {
  if (!(error instanceof ApiError)) {
    // The browser words its own failures in English: a request that never left, a file it cannot read.
    if (error instanceof TypeError) return String(t("apiErrors.network"));
    return (error instanceof Error && !(error instanceof DOMException) && error.message) || String(t(fallbackKey));
  }

  switch (String(error.body?.code ?? "")) {
    case "INVALID_CREDENTIALS":
      return String(t("auth.invalidCredentials"));
    case "EMAIL_ALREADY_REGISTERED":
      return String(t("auth.emailAlreadyRegistered"));
    case "INVALID_EMAIL":
      return String(t("auth.validEmail"));
    case "PASSWORD_REQUIRED":
      return String(t("auth.passwordRequired"));
    case "PASSWORD_TOO_SHORT":
      return String(t("auth.minChars", { n: Number(error.body?.minLength) || 8 }));
    default:
      return error.message || String(t(fallbackKey));
  }
}
