import { notFound } from "next/navigation";
import { LandingArticleDetail } from "@/landing/LandingArticleDetail";
import { articles } from "@/landing/data/articles";
import { localizeArticle } from "@/i18n/publicContent";
import { slugFromParam } from "@/lib/contentSlug";
import { findPublicPost } from "@/lib/publicContentLookup";
import { createPageMetadata, requestAppLocale } from "@/lib/seo";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props) {
  const id = slugFromParam((await params).id);
  const locale = await requestAppLocale();
  const post = await findPublicPost(id, locale);
  const source = articles.find((article) => article.id === id);
  const article = !post && source ? localizeArticle(source, locale) : null;
  return createPageMetadata(
    `/article/${encodeURIComponent(id)}`,
    post?.title ?? article?.title,
    post?.excerpt ?? article?.content.find((block) => block.type === "paragraph")?.text,
    locale,
  );
}

export default async function ArticleDetailPage({ params }: Props) {
  const id = slugFromParam((await params).id);
  const locale = await requestAppLocale();
  const post = await findPublicPost(id, locale);
  if (post === null && !articles.some((article) => article.id === id)) notFound();
  return <LandingArticleDetail id={id} known={post ? { locale, post } : null} />;
}
