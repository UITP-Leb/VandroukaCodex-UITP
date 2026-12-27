export type BlogCategory = "routes" | "tips" | "culture" | "nature" | "food" | "history";

export interface BlogPost {
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  category: BlogCategory;
  tags: string[];
  author: { name: string; avatar: string; role: string };
  publishedAt: string;
  readingTime: number;
  coverImage: string;
  featured?: boolean;
}

export const CATEGORY_LABELS: Record<BlogCategory, string> = {
  routes:  "Маршруты",
  tips:    "Советы",
  culture: "Культура",
  nature:  "Природа",
  food:    "Еда",
  history: "История",
};

/** Longest texts of a submitted article, in characters. */
export const ARTICLE_LIMITS = { title: 120, excerpt: 240, content: 12000 } as const;

type ArticleTexts = Record<keyof typeof ARTICLE_LIMITS, string>;

export function isArticleTooLong(texts: ArticleTexts): boolean {
  return (Object.keys(ARTICLE_LIMITS) as (keyof typeof ARTICLE_LIMITS)[])
    .some((field) => texts[field].trim().length > ARTICLE_LIMITS[field]);
}
