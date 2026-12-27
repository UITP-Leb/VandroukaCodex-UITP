import type { BlogCategory, BlogPost } from "@/data/blogPosts";
import { isSupportedLocale, type AppLocale } from "@/i18n/locales";
import { publishedBlogText } from "@/lib/blogCmsLocalization";
import { normalizeSafeCmsPublicAssetUrl } from "@/lib/cmsUrl";

/** What a reader sees of a `blog-posts` row. Pure functions, shared by the public API, the article page and the CMS hook. */
type Row = Record<string, unknown>;

function getText(value: unknown) {
  return typeof value === "string" ? value : "";
}

/** Chinese has no spaces between words: two characters are read about as fast as one word. */
export function estimateReadingTime(content: string) {
  const characters = content.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = content.replace(/\p{Script=Han}/gu, " ").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2, Math.ceil((words + characters / 2) / 180));
}

/**
 * Reading time of an article in minutes. The CMS form sends the field with every save,
 * so an empty value and the untouched estimate of the previous text both mean "automatic".
 */
export function articleReadingTime(provided: unknown, content: string, previous?: { content?: unknown; reading_time?: unknown }) {
  const minutes = Number(provided);
  const automatic = !(minutes > 0)
    || (previous !== undefined
      && minutes === Number(previous.reading_time)
      && minutes === estimateReadingTime(getText(previous.content)));
  return automatic ? estimateReadingTime(content) : minutes;
}

/** The article in one language, or null when it has no approved text in it. */
export function publicBlogPost(doc: unknown, locale: AppLocale): BlogPost | null {
  const row = doc && typeof doc === "object" ? (doc as Row) : {};

  const source = {
    title: getText(row.title),
    excerpt: getText(row.excerpt),
    content: getText(row.content),
    tags: getText(row.tags),
    author_role: getText(row.author_role),
  };
  const sourceLocale = isSupportedLocale(getText(row.source_locale))
    ? getText(row.source_locale) as AppLocale : "ru";
  const localized = publishedBlogText(source, sourceLocale, locale, row.translations);
  if (!localized) return null;

  return {
    id: String(row.id || ""),
    slug: getText(row.slug),
    title: localized.title,
    excerpt: localized.excerpt,
    content: localized.content,
    category: getText(row.category) as BlogCategory,
    tags: localized.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
    author: {
      name: getText(row.submitted_by_name),
      avatar: "",
      role: localized.author_role || "BELTRIP",
    },
    publishedAt: getText(row.published_at) || getText(row.created_at),
    readingTime: articleReadingTime(row.reading_time, source.content),
    coverImage: normalizeSafeCmsPublicAssetUrl(row.cover_image) ?? "",
    featured: Boolean(row.featured),
  };
}
