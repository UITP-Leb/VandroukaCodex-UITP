/**
 * Articles and landing places in the visitor's language. Put
 * withMessages("articles", …) around the component that renders the result.
 */
import type { Article } from "@/landing/data/articles";
import type { Place } from "@/landing/data/places";
import { normalizeAppLocale } from "./locales";
import { bundledMessages } from "./messages";

type Texts = Record<string, Record<string, unknown>>;
type PublicContent = {
  articles: Texts;
  places: Texts;
};

function publicContent(locale: string | null | undefined): PublicContent | undefined {
  return bundledMessages(normalizeAppLocale(locale), "articles") as PublicContent | undefined;
}

export function localizeArticle(article: Article, locale?: string | null): Article {
  if (article.fromCms) return article;
  return { ...article, ...publicContent(locale)?.articles[article.id] } as Article;
}

export function localizeLandingPlace(place: Place, locale?: string | null): Place {
  return { ...place, ...publicContent(locale)?.places[place.id] } as Place;
}
