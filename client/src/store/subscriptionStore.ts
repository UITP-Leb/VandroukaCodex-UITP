import { create } from "zustand";
import { api } from "@/lib/apiClient";
import { SubscriptionTier, getFeatureAccess, type FeatureAccess } from "@/types/subscription";
import { accountEpoch, onAccountChange } from "./accountState";
import type {
  BillingMe,
  BillingPayment,
  BillingPlan,
  BillingProviderState,
  BillingSubscription,
  TripBillingAccess,
} from "@/types/billing";

interface SubscriptionState {
  subscription: BillingSubscription | null;
  tier: SubscriptionTier;
  /** false until the server has answered: the tier above is then only a safe default. */
  isLoaded: boolean;
  features: FeatureAccess;
  isLoading: boolean;
  tester: boolean;
  qaPaidOverride: boolean;
  provider: BillingProviderState | null;
  payments: BillingPayment[];
  plans: BillingPlan[];
  tripAccess: Record<string, TripBillingAccess>;
  canUse: (feature: keyof FeatureAccess) => boolean;
  canUseForTrip: (tripId: string | null | undefined, feature: keyof FeatureAccess) => boolean;
  checkLimit: (currentCount: number, feature: keyof FeatureAccess) => boolean;
  loadSubscription: () => Promise<void>;
  loadTripAccess: (tripId: string) => Promise<TripBillingAccess>;
  refreshPayment: (paymentId: string) => Promise<BillingPayment | null>;
  reset: () => void;
}

const initial = {
  subscription: null,
  tier: SubscriptionTier.FREE,
  isLoaded: false,
  features: getFeatureAccess(SubscriptionTier.FREE),
  isLoading: false,
  tester: false,
  qaPaidOverride: false,
  provider: null,
  payments: [] as BillingPayment[],
  plans: [] as BillingPlan[],
  tripAccess: {} as Record<string, TripBillingAccess>,
};

/** The parts of an opened chat ask for the same access at once: they share one request. */
const accessRequests = new Map<string, Promise<TripBillingAccess>>();

export const useSubscriptionStore = create<SubscriptionState>((set, get) => ({
  ...initial,
  canUse: (feature) => {
    const value = get().features[feature];
    return typeof value === "boolean" ? value : value !== null;
  },
  canUseForTrip: (tripId, feature) => {
    const access = tripId ? get().tripAccess[tripId] : undefined;
    const tier = access?.tier ?? get().tier;
    const value = getFeatureAccess(tier)[feature];
    return typeof value === "boolean" ? value : value !== null;
  },
  checkLimit: (currentCount, feature) => {
    const limit = get().features[feature];
    if (typeof limit === "number") return currentCount < limit;
    return limit === null;
  },
  loadSubscription: async () => {
    const account = accountEpoch();
    set({ isLoading: true });
    try {
      const data = await api.get<BillingMe>("/billing/me");
      if (account !== accountEpoch()) return;
      const tier = data.tier ?? SubscriptionTier.FREE;
      set({
        subscription: data.subscription,
        tier,
        features: getFeatureAccess(tier),
        tester: data.tester,
        qaPaidOverride: Boolean(data.qaPaidOverride),
        provider: data.provider,
        payments: data.payments ?? [],
        plans: data.plans ?? [],
        isLoading: false,
        isLoaded: true,
      });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },
  loadTripAccess: (tripId) => {
    const pending = accessRequests.get(tripId);
    if (pending) return pending;
    const account = accountEpoch();
    const request = api
      .get<TripBillingAccess>(`/billing/access/${encodeURIComponent(tripId)}`)
      .then((access) => {
        if (account === accountEpoch()) set((state) => ({ tripAccess: { ...state.tripAccess, [tripId]: access } }));
        return access;
      })
      .finally(() => {
        if (account === accountEpoch()) accessRequests.delete(tripId);
      });
    accessRequests.set(tripId, request);
    return request;
  },
  refreshPayment: async (paymentId) => {
    try {
      const response = await api.get<{ payment: BillingPayment }>(`/billing/payments/${encodeURIComponent(paymentId)}`);
      set((state) => ({
        payments: [response.payment, ...state.payments.filter((item) => item.id !== response.payment.id)],
      }));
      return response.payment;
    } catch {
      return null;
    }
  },
  reset: () => set(initial),
}));

onAccountChange(() => {
  accessRequests.clear();
  useSubscriptionStore.getState().reset();
});
