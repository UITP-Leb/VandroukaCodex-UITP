export const ALESYA_ID = "a1e50000-0000-4000-8000-000000000001";
export const ALESYA_NAME = "Алеся";

/**
 * Matches @Алеся in every case of Russian and Belarusian, @Alesya, legacy @AI Гид / @AI Гід / @AI Guide.
 * The name ends where the word ends, but Chinese text may follow without a space.
 */
export const ALESYA_MENTION =
  /@(?:Алес(?:я|ю|е|и|і|ей|яй)|Alesya|AI[\s\u00a0]?(?:[Гг][иі]д|[Gg]uide))(?![\p{Script=Cyrillic}\p{Script=Latin}\p{N}_])/iu;

/** The question without the name and without the comma that followed it. */
export function stripAlesyaMention(text: string): string {
  return text.replace(ALESYA_MENTION, "").replace(/^[\s,:;.!—–]+/, "").trim();
}

/**
 * Whether a message calls the assistant. The members of the chat come first: «@Алеся Ковальчук» is a person.
 * A member called exactly «Алеся» keeps this mention too, unless the author picked the assistant in the list.
 */
export function addressesAlesya(
  text: string,
  participants: ReadonlyArray<{ id: string; name: string }> = [],
  pickedInList = false,
): boolean {
  const names = participants
    .filter(({ id, name }) => id !== ALESYA_ID && name.trim())
    .map(({ name }) => name.trim())
    .filter((name) => !pickedInList || `@${name}`.replace(ALESYA_MENTION, ""))
    .sort((first, second) => second.length - first.length);
  const withoutPeople = names.reduce((rest, name) => rest.replace(
    new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "giu"), " ",
  ), text);
  return ALESYA_MENTION.test(withoutPeople);
}
