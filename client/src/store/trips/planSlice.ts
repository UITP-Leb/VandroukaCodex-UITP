/** Route, budget, bookings and the shared checklist. */
import { api } from "../../lib/apiClient";
import type { TripBooking, TripTask } from "../../types/trip";
import { getIsGuest } from "./session";
import type { TripsSlice } from "./state";

const BOOKING_CATEGORIES: TripBooking["category"][] = ["transport", "accommodation", "food", "activities", "other"];

function mapApiBooking(row: any): TripBooking {
  return {
    ...row,
    category: BOOKING_CATEGORIES.includes(row.category) ? row.category : "other",
    splitWith: row.splitWith ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const createPlanSlice: TripsSlice<
  | "setRoute"
  | "setRoutePoints"
  | "updateBudget"
  | "fetchBookings"
  | "addBooking"
  | "updateBooking"
  | "removeBooking"
  | "fetchTasks"
  | "addTask"
  | "updateTask"
  | "removeTask"
> = (set) => ({
  setRoute: (tripId, route) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, route, updatedAt: new Date().toISOString() } : t
      ),
    }));
    // Sync route to backend только для авторизованных
    const isGuest = getIsGuest();
    if (!isGuest && route) {
      api.patch(`/trips/${tripId}`, { route }).catch(console.error);
    }
  },

  setRoutePoints: (tripId, points) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, routePoints: points } : t
      ),
    }));
  },

  updateBudget: (tripId, budget) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, totalBudget: budget } : t
      ),
    }));
  },

  fetchBookings: async (tripId) => {
    if (getIsGuest()) return;
    const { saved } = await api.get<{ saved: any[] }>(`/trips/${tripId}/bookings`);
    const bookings = saved.map(mapApiBooking);
    set((state) => ({
      trips: state.trips.map((t) => (t.id === tripId ? { ...t, bookings } : t)),
    }));
  },

  addBooking: async (tripId, booking) => {
    let saved = booking;
    if (!getIsGuest()) {
      const { createdAt: _createdAt, updatedAt: _updatedAt, ...payload } = booking;
      saved = mapApiBooking(await api.post<any>(`/trips/${tripId}/bookings`, payload));
    }
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId ? { ...t, bookings: [...t.bookings.filter((item) => item.id !== saved.id), saved] } : t
      ),
    }));
  },

  updateBooking: async (tripId, bookingId, updates) => {
    if (!getIsGuest()) await api.patch(`/trips/${tripId}/bookings/${bookingId}`, updates);
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? { ...t, bookings: t.bookings.map((b) => (b.id === bookingId ? { ...b, ...updates, updatedAt: new Date().toISOString() } : b)) }
          : t
      ),
    }));
  },

  removeBooking: async (tripId, bookingId) => {
    if (!getIsGuest()) await api.delete(`/trips/${tripId}/bookings/${bookingId}`);
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? { ...t, bookings: t.bookings.filter((b) => b.id !== bookingId) }
          : t
      ),
    }));
  },

  fetchTasks: async (tripId) => {
    const isGuest = getIsGuest();
    if (isGuest) return;
    try {
      const rows = await api.get<any[]>(`/trips/${tripId}/tasks`);
      const tasks: TripTask[] = rows.map((r) => ({
        id: r.id,
        tripId: r.trip_id,
        title: r.title,
        description: r.description ?? "",
        assigneeId: r.assignee_id ?? null,
        assigneeName: r.assignee_name ?? null,
        createdBy: r.created_by,
        completed: r.completed,
        completedAt: r.completed_at ?? null,
        completedBy: r.completed_by ?? null,
        position: r.position ?? 0,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
      set((state) => ({
        trips: state.trips.map((t) => (t.id === tripId ? { ...t, tasks } : t)),
      }));
    } catch (err) {
      console.error("[trips] fetchTasks error:", err);
    }
  },

  addTask: (tripId, task) => {
    set((state) => ({
      trips: state.trips.map((t) => {
        if (t.id !== tripId) return t;
        const tasks = t.tasks ?? [];
        if (tasks.some((existing) => existing.id === task.id)) {
          return {
            ...t,
            tasks: tasks.map((existing) => existing.id === task.id ? { ...existing, ...task } : existing),
          };
        }
        return { ...t, tasks: [...tasks, task] };
      }),
    }));
  },

  updateTask: (tripId, taskId, updates) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? {
              ...t,
              tasks: (t.tasks ?? []).map((task) =>
                task.id === taskId ? { ...task, ...updates } : task
              ),
            }
          : t
      ),
    }));
  },

  removeTask: (tripId, taskId) => {
    set((state) => ({
      trips: state.trips.map((t) =>
        t.id === tripId
          ? { ...t, tasks: (t.tasks ?? []).filter((task) => task.id !== taskId) }
          : t
      ),
    }));
  },
});
