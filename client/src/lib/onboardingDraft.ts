import type { OnboardingState } from "@/onboarding/onboardingTypes";

const STORAGE_KEY = "vandrouka.onboarding.draft.v1";
const OPEN_KEY = "vandrouka.onboarding.open";
/** A page that is opened again within this time (another language, a refresh) is the same visit. */
const SAME_VISIT_MS = 3000;

export interface OnboardingDraft {
  /** The browser may be shared: only this person may continue the draft. */
  userId: string;
  state: Partial<OnboardingState>;
  draftTripId: string | null;
  /** The server already has exactly these answers. */
  saved: boolean;
}

export function writeOnboardingDraft(draft: OnboardingDraft): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch (error) {
    console.warn("[onboarding] local draft save failed", error);
  }
}

export function clearOnboardingDraft(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    console.warn("[onboarding] local draft removal failed", error);
  }
}

/** The draft of this person. A draft of somebody else, or without an owner, is removed. */
export function readOnboardingDraft(userId: string): OnboardingDraft | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw) as Partial<OnboardingDraft>;
    if (draft.userId === userId && draft.state) {
      return { userId, state: draft.state, draftTripId: draft.draftTripId ?? null, saved: draft.saved === true };
    }
  } catch (error) {
    console.warn("[onboarding] local draft restore failed", error);
  }
  clearOnboardingDraft();
  return null;
}

/** The page that is open now was loaded as the wizard, and the wizard has not been shown in it yet. */
let isFirstOpening = true;

function isReloadedWizard(): boolean {
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return isFirstOpening && entry != null && entry.type !== "navigate" && new URL(entry.name).pathname.endsWith("/onboarding");
}

/** True when this tab showed the wizard just before: the page was reloaded, not opened anew. */
export function isSameOnboardingVisit(now = Date.now()): boolean {
  try {
    const mark = sessionStorage.getItem(OPEN_KEY);
    return mark !== null && (now - Number(mark) < SAME_VISIT_MS || isReloadedWizard());
  } catch {
    return false;
  }
}

/** Call when the wizard opens; the returned function is for the moment it closes. */
export function markOnboardingOpen(): () => void {
  const mark = () => {
    try {
      sessionStorage.setItem(OPEN_KEY, String(Date.now()));
    } catch {
      /* private mode: a reload then counts as a new visit */
    }
  };
  isFirstOpening = false;
  mark();
  // Leaving by an address or a reload does not unmount the wizard.
  window.addEventListener("pagehide", mark);
  return () => {
    window.removeEventListener("pagehide", mark);
    mark();
  };
}
