import type { TFunction } from "i18next";
import { ApiError } from "@/lib/apiClient";
import { InviteDeliveryError, type InviteFailure } from "@/store/trips/membersSlice";

// The rule of the server: one address it does not accept refuses the whole list.
const EMAIL = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;

export function isInviteEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** Says who was not invited and why. */
export function inviteErrorText(error: unknown, t: TFunction): string {
  const failures = error instanceof InviteDeliveryError ? error.failures : [];
  const namesWith = (status: InviteFailure["status"]) =>
    failures.filter((failure) => failure.status === status).map((failure) => failure.email).join(", ");
  const [undelivered, withoutPlace] = [namesWith("delivery_failed"), namesWith("group_full")];
  const parts = [
    undelivered && t("onboarding.inviteNotSent", { names: undelivered }),
    withoutPlace && `${t("tripWorkspace.group.groupFull")}: ${withoutPlace}`,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(" ");
  // The limit of letters: only the server knows that a repeat will not help now.
  if (error instanceof ApiError && error.status === 429) return error.message;
  const isFull = error instanceof ApiError && error.body?.code === "GROUP_FULL";
  return t(isFull ? "tripWorkspace.group.groupFull" : "tripWorkspace.group.inviteError");
}
