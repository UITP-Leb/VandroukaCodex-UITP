"use client";

import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from "react";

interface AccessibleOverlayOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  closeOnEscape?: boolean;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const overlayStack: symbol[] = [];
let bodyScrollLocks = 0;
let savedBodyOverflow = "";

/**
 * Shared dialog/drawer keyboard behavior. Stacked overlays must not unlock
 * body scrolling or handle Escape/Tab for the dialog beneath the topmost one.
 */
export function useAccessibleOverlay({
  open,
  containerRef,
  onClose,
  closeOnEscape = true,
}: AccessibleOverlayOptions): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const token = Symbol("BELTRIP overlay");
    overlayStack.push(token);
    const restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (bodyScrollLocks === 0) savedBodyOverflow = document.body.style.overflow;
    bodyScrollLocks += 1;
    // "clip" stops the page like "hidden" where the overflow of body belongs to the window, but it
    // never turns body into a scroll container, which would throw sticky headers off the screen.
    // A browser that does not know "clip" ignores the second line and keeps "hidden".
    document.body.style.overflow = "hidden";
    document.body.style.overflow = "clip";

    const getFocusables = (): HTMLElement[] =>
      Array.from(containerRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        .filter((element) => element.getClientRects().length > 0 && !element.closest("[inert]"));

    const focusFrame = requestAnimationFrame(() => {
      const element = containerRef.current;
      if (element && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
    });

    const onKeydown = (event: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== token) return;
      if (event.key === "Escape" && closeOnEscape) {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = getFocusables();
      const element = containerRef.current;
      if (!element) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (!first || !last) {
        event.preventDefault();
        element.focus({ preventScroll: true });
      } else if (!element.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === element)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === element)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeydown);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", onKeydown);
      const index = overlayStack.indexOf(token);
      if (index >= 0) overlayStack.splice(index, 1);
      bodyScrollLocks = Math.max(0, bodyScrollLocks - 1);
      if (bodyScrollLocks === 0) document.body.style.overflow = savedBodyOverflow;
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
    };
  }, [open, closeOnEscape, containerRef]);
}

/**
 * Closing by a click beside the dialog. The browser also reports a click on the overlay when text
 * was selected in a field and the button was released outside: only a press that began there counts.
 */
export function useOverlayClick(onClose: () => void) {
  const pressedHere = useRef(false);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      pressedHere.current = event.target === event.currentTarget;
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (pressedHere.current && event.target === event.currentTarget) onClose();
    },
  };
}
