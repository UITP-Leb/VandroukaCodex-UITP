import type { TFunction } from "i18next";

type Departure = { label?: string; city?: string; source?: string };

/** The start nobody has changed is stored in one language and named in the language of the reader. */
export function departureLabel(departure: Departure, t: TFunction): string {
  return departure.source === "default" ? t("onboarding.departureDefault") : departure.label?.trim() ?? "";
}

export function departureCity(departure: Departure, t: TFunction): string {
  return departure.source === "default"
    ? departureLabel(departure, t).split(/[,，]/)[0]!.trim()
    : departure.city?.trim() ?? "";
}
