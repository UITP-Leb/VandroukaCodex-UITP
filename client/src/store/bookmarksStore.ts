import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useAuthStore } from "./authStore";

interface BookmarksState {
  savedIds: string[];
  /** The account `savedIds` belongs to; null for a list made before the owner was recorded. */
  ownerId: string | null;
  /** Lists of the other accounts of this browser: there is no copy on the server. */
  otherLists: Record<string, string[]>;
  toggleSave: (id: string) => void;
  isSaved: (id: string) => boolean;
}

export const useBookmarksStore = create<BookmarksState>()(
  persist(
    (set, get) => ({
      savedIds: [],
      ownerId: null,
      otherLists: {},
      toggleSave: (id) => {
        const ids = get().savedIds;
        set({
          savedIds: ids.includes(id)
            ? ids.filter((s) => s !== id)
            : [...ids, id],
        });
      },
      isSaved: (id) => get().savedIds.includes(id),
    }),
    { name: "vandrouka.bookmarks" }
  )
);

/** Shows each account its own list and puts the previous one aside. */
function followAccount() {
  const accountId = useAuthStore.getState().user?.id;
  const { savedIds, ownerId, otherLists } = useBookmarksStore.getState();
  if (!accountId || accountId === ownerId) return;
  const { [accountId]: own = [], ...others } = otherLists;
  useBookmarksStore.setState({
    ownerId: accountId,
    savedIds: ownerId ? own : [...new Set([...own, ...savedIds])],
    otherLists: ownerId ? { ...others, [ownerId]: savedIds } : others,
  });
}

if (typeof window !== "undefined") {
  followAccount();
  useAuthStore.subscribe(followAccount);
}
