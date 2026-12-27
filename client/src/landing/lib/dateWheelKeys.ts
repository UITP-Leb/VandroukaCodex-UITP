import type { KeyboardEvent } from "react";

/** Keys on a day of the wheel: Enter and Space choose it, the up and down arrows go to the neighbouring day. */
export function onDateWheelKeyDown(
  event: KeyboardEvent<HTMLElement>,
  index: number,
  setIndex: (index: number) => void,
): void {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    setIndex(index);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const down = event.key === "ArrowDown";
  const neighbour = down ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
  if (!(neighbour instanceof HTMLElement)) return;
  neighbour.focus({ preventScroll: true });
  setIndex(index + (down ? 1 : -1));
}
