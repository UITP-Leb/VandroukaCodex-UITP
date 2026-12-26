import { createHash } from "node:crypto";

/** Refresh and password-reset tokens are stored only in this form. */
export function storedTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
