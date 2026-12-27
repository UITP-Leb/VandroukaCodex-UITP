import type { DndContextProps, UniqueIdentifier } from "@dnd-kit/core";

/** What a screen reader says while an item is moved with the keyboard, in the language of the page. */
export function dragAccessibility(
  t: (key: string, options?: Record<string, unknown>) => string,
  nameOf: (id: UniqueIdentifier) => string,
): NonNullable<DndContextProps["accessibility"]> {
  return {
    screenReaderInstructions: { draggable: t("dragAndDrop.instructions") },
    announcements: {
      onDragStart: ({ active }) => t("dragAndDrop.started", { name: nameOf(active.id) }),
      onDragOver: ({ active, over }) =>
        over && over.id !== active.id
          ? t("dragAndDrop.over", { name: nameOf(active.id), target: nameOf(over.id) })
          : undefined,
      onDragEnd: ({ active }) => t("dragAndDrop.dropped", { name: nameOf(active.id) }),
      onDragCancel: ({ active }) => t("dragAndDrop.cancelled", { name: nameOf(active.id) }),
    },
  };
}
