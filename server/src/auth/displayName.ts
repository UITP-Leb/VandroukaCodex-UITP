/** Names travel in the access token, and browsers drop a cookie over 4 KB. */
export const MAX_DISPLAY_NAME_LENGTH = 80;

/** Cuts whole characters, so a surrogate pair is never split. */
export function shortDisplayName(name: string): string {
  return Array.from(name).slice(0, MAX_DISPLAY_NAME_LENGTH).join("");
}
