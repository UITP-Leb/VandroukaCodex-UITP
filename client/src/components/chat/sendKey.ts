/** Keys that let the server recognise a message that is sent again after its answer was lost. */

export interface FailedSend {
  key: string;
  content: string;
}

/** The same content after a failure keeps its key, anything else is a new message. */
export function sendKey(content: string, failed: FailedSend | null): string {
  if (failed?.content === content) return failed.key;
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}
