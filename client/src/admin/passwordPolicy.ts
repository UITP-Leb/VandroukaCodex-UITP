/** One rule for the account form, the reset link and accounts created by hand. */
export const ADMIN_PASSWORD_MIN_LENGTH = 12;

export const ADMIN_PASSWORD_TOO_SHORT =
  `Пароль администратора должен содержать минимум ${ADMIN_PASSWORD_MIN_LENGTH} символов.`;

export function adminPasswordTooShort(password: unknown): boolean {
  return String(password ?? "").length < ADMIN_PASSWORD_MIN_LENGTH;
}
