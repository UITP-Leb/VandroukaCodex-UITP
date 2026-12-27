"use client";

import ArticleDetail, { ArticleNotFound, type KnownPost } from "./pages/ArticleDetail";
import { LandingFrame } from "./LandingFrame";

export function LandingArticleDetail({ id, known }: { id: string; known: KnownPost }) {
  return (
    <LandingFrame>
      <ArticleDetail id={id} known={known} />
    </LandingFrame>
  );
}

export function LandingArticleNotFound() {
  return (
    <LandingFrame>
      <ArticleNotFound />
    </LandingFrame>
  );
}
