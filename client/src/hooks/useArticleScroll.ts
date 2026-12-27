import { useLayoutEffect, useRef } from "react";

/** The page scrolls on the public site, the content area scrolls in the cabinet. */
function scrollerOf(element: HTMLElement): Element {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * A list and its articles share one address, so the browser keeps the scroll position
 * when one replaces the other. An article starts from its beginning, and closing it
 * returns the reader to the place in the list. Call `rememberList` before opening.
 */
export function useArticleScroll(openId: string | null) {
  const listRef = useRef<HTMLDivElement>(null);
  const list = useRef<{ scroller: Element; top: number } | null>(null);

  useLayoutEffect(() => {
    list.current?.scroller.scrollTo({ top: openId ? 0 : list.current.top, behavior: "instant" });
    if (!openId) list.current = null;
  }, [openId]);

  const rememberList = () => {
    // The list is off the page while an article leads to another one.
    if (!listRef.current) return;
    const scroller = scrollerOf(listRef.current);
    list.current = { scroller, top: scroller.scrollTop };
  };
  return { listRef, rememberList };
}
