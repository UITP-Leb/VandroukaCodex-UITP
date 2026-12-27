/** Text shown in the plain JSON textarea. Unparsed input is kept as typed. */
export function formatJsonFieldText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

/** Broken JSON stays a string so that validation can refuse it before saving. */
export function parseJsonFieldText(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Runs in the form and again on the server: only an object or nothing is stored. */
export function validateJsonObjectField(value: unknown): true | string {
  if (value === undefined || value === null) return true;
  if (typeof value === "object" && !Array.isArray(value)) return true;
  return "Проверьте JSON: нужен объект в фигурных скобках без лишних запятых и незакрытых кавычек.";
}
