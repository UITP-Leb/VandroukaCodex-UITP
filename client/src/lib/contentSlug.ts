/** Readable address of an article or an event: the letters of every site language stay. */
export function contentSlug(title: unknown, maxLength = 80): string {
  const slug = String(title ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return [...slug].slice(0, maxLength).join("");
}

/** Next hands a dynamic segment over percent-encoded; slugs are stored as typed. */
export function slugFromParam(param: string): string {
  try {
    return decodeURIComponent(param);
  } catch {
    return param;
  }
}
