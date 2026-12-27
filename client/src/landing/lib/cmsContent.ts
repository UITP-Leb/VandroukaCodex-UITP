import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeAppLocale } from "@/i18n/locales";
import { CATEGORY_LABELS, type BlogPost } from "@/data/blogPosts";
import { mergeArticles, postToArticle } from "@/lib/articleFeed";
import type { Article } from "../data/articles";
import { curateCalendarEvents, type AppEvent } from "../data/eventsData";

export function useCmsEvents(fallback: AppEvent[]) {
  const [events, setEvents] = useState<AppEvent[]>(fallback);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/cms/events", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (payload?.available === true && Array.isArray(payload.events)) setEvents(curateCalendarEvents(payload.events));
      })
      .catch((error) => {
        if (error instanceof Error && error.name !== "AbortError") console.warn("[landing/events] CMS fallback", error);
      });
    return () => controller.abort();
  }, []);

  return events;
}

/** The bundled articles with the CMS posts of the visitor's language. `known` is a post that the server has already read. */
export function useCmsArticles(fallback: Article[], known?: { locale: string; post: BlogPost } | null) {
  const { t, i18n } = useTranslation();
  const locale = normalizeAppLocale(i18n.resolvedLanguage ?? i18n.language);
  const [state, setState] = useState<{ locale: string; posts: BlogPost[] } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setState(null);
    fetch(`/api/blog/posts?locale=${locale}`, { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (Array.isArray(payload?.posts)) setState({ locale, posts: payload.posts });
      })
      .catch((error) => {
        if (error instanceof Error && error.name !== "AbortError") console.warn("[landing/journal] CMS fallback", error);
      });
    return () => controller.abort();
  }, [locale]);

  return useMemo(() => {
    const listed = state?.locale === locale ? state.posts : [];
    const posts = known?.locale === locale && !listed.some((post) => post.id === known.post.id) ? [...listed, known.post] : listed;
    return mergeArticles(posts.map((post) => postToArticle(
      post,
      CATEGORY_LABELS[post.category] ? t(`blog.categories.${post.category}`) : t("journal.title"),
    )), fallback);
  }, [fallback, known, locale, state, t]);
}
