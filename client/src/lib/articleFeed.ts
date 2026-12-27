import type { Article, ArticleContentBlock } from "@/landing/data/articles";

/** Articles of the CMS come first and replace a bundled article with the same id; the other bundled ones stay. */
export function mergeArticles(cmsArticles: Article[], bundled: Article[]): Article[] {
  const cmsIds = new Set(cmsArticles.map((article) => article.id));
  return [...cmsArticles, ...bundled.filter((article) => !cmsIds.has(article.id))];
}

/** One article of GET /api/news. */
export type NewsRow = {
  id: string;
  tag: string;
  title: string;
  desc: string;
  image: string;
  body: string[];
};

export type NewsItem = Omit<NewsRow, "body"> & { content: ArticleContentBlock[] };

export function articleToNewsItem(article: Article): NewsItem {
  const lead = article.content.find((block) => block.type === "paragraph" && block.text?.trim());
  return {
    id: article.id,
    tag: article.tag,
    title: article.title,
    desc: lead?.text?.trim() ?? "",
    image: article.image,
    content: article.content,
  };
}

/**
 * The news list as the administrators left it. The server stores one Russian text,
 * so a bundled article keeps its translation in every field that was not edited.
 */
export function newsItemsFromRows(rows: NewsRow[], bundled: Article[], localize: (article: Article) => Article): NewsItem[] {
  return rows.map((row) => {
    const source = bundled.find((article) => article.id === row.id);
    if (!source) {
      const paragraphs = row.body.length > 0 ? row.body : [row.desc];
      return { ...row, content: paragraphs.map((text) => ({ type: "paragraph" as const, text })) };
    }
    const item = articleToNewsItem(localize(source));
    // The stored summary starts as a copy of the first paragraph.
    const summaryEdited = row.desc !== row.body[0] && row.desc !== articleToNewsItem(source).desc;
    const lead = item.content.findIndex((block) => block.type === "paragraph" && block.text?.trim());
    return {
      id: row.id,
      tag: row.tag === source.tag ? item.tag : row.tag,
      title: row.title === source.title ? item.title : row.title,
      image: row.image === source.image ? item.image : row.image,
      desc: summaryEdited ? row.desc : item.desc,
      content: summaryEdited
        ? item.content.map((block, index) => index === lead ? { ...block, text: row.desc } : block)
        : item.content,
    };
  });
}
