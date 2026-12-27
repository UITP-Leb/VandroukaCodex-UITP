import { NextRequest, NextResponse } from "next/server";
import { getPayload } from "payload";

import { getBackendApiUrl } from "@/lib/backendUrl";
import config from "@payload-config";
import { isPayloadDatabaseReachable } from "../../cms/payloadDatabase";
import { normalizeSafeCmsPublicAssetUrl } from "@/lib/cmsUrl";
import { normalizeAppLocale } from "@/i18n/locales";
import { estimateReadingTime, publicBlogPost } from "@/lib/blogPostRows";
import { contentSlug } from "@/lib/contentSlug";
import { ARTICLE_LIMITS, isArticleTooLong } from "@/data/blogPosts";

const BACKEND_API_URL = getBackendApiUrl();
const CATEGORIES = new Set(["routes", "tips", "culture", "nature", "food", "history"]);

type BackendUser = {
  id: string;
  email: string;
  name: string;
  isGuest?: boolean;
};

function sanitizeText(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

function normalizeTags(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .map((tag) => sanitizeText(tag, 32))
    .filter(Boolean)
    .slice(0, 8)
    .map((tag) => tag);
}

async function getRegisteredUser(req: NextRequest): Promise<BackendUser | null> {
  const authorization = req.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;

  const res = await fetch(`${BACKEND_API_URL}/auth/me`, {
    headers: { authorization },
    cache: "no-store",
  });

  if (!res.ok) return null;
  const user = (await res.json()) as BackendUser;
  if (!user?.id || user.isGuest) return null;
  return user;
}

export async function GET(req: NextRequest) {
  const locale = normalizeAppLocale(req.nextUrl.searchParams.get("locale"));
  try {
    if (!(await isPayloadDatabaseReachable())) return NextResponse.json({ posts: [] });

    const payload = await getPayload({ config });
    const result = await payload.find({
      collection: "blog-posts",
      overrideAccess: true,
      where: { status: { equals: "approved" } },
      sort: "-published_at",
      limit: 100,
    });
    return NextResponse.json({ posts: result.docs.map((row) => publicBlogPost(row, locale)).filter(Boolean) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("[blog/posts] GET", error);
    return NextResponse.json({ posts: [] }, { status: 200 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getRegisteredUser(req);
    if (!user) {
      return NextResponse.json(
        { error: "Публиковать статьи могут только зарегистрированные пользователи." },
        { status: 401 }
      );
    }

    const body = (await req.json().catch(() => null)) ?? {};
    const title = String(body.title ?? "").trim();
    const excerpt = String(body.excerpt ?? "").trim();
    const content = String(body.content ?? "").trim();
    const category = CATEGORIES.has(body.category) ? body.category : "tips";
    const coverImage = sanitizeText(body.coverImage, 600);
    const safeCoverImage = coverImage ? normalizeSafeCmsPublicAssetUrl(coverImage) : null;

    if (coverImage && !safeCoverImage) {
      return NextResponse.json({ error: "Обложка должна быть внутренним путём или HTTPS-ссылкой." }, { status: 400 });
    }

    if (title.length < 8 || excerpt.length < 24 || content.length < 160) {
      return NextResponse.json(
        { error: "Добавьте заголовок, короткое описание и текст статьи минимум на пару абзацев." },
        { status: 400 }
      );
    }

    if (isArticleTooLong({ title, excerpt, content })) {
      return NextResponse.json(
        {
          code: "ARTICLE_TOO_LONG",
          error: `Заголовок — до ${ARTICLE_LIMITS.title} знаков, описание — до ${ARTICLE_LIMITS.excerpt}, текст — до ${ARTICLE_LIMITS.content}.`,
        },
        { status: 400 },
      );
    }

    if (!(await isPayloadDatabaseReachable())) {
      return NextResponse.json({ error: "Сервис публикаций временно недоступен." }, { status: 503 });
    }

    const payload = await getPayload({ config });
    const created = await payload.create({
      collection: "blog-posts",
      overrideAccess: true,
      data: {
        status: "pending",
        title,
        slug: `${contentSlug(title) || "post"}-${Date.now().toString(36)}`,
        excerpt,
        content,
        category,
        source_locale: normalizeAppLocale(body.locale),
        cover_image: safeCoverImage || "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?w=1200&q=80",
        tags: normalizeTags(body.tags).join(", "),
        submitted_by_id: user.id,
        submitted_by_name: user.name || user.email,
        submitted_by_email: user.email,
        author_role: "Путешественник BELTRIP",
        reading_time: estimateReadingTime(content),
      },
    });

    return NextResponse.json(
      {
        id: created.id,
        status: "pending",
        message: "submitted",
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("[blog/posts] POST", error);
    return NextResponse.json(
      { error: "Не удалось отправить статью на проверку." },
      { status: 500 }
    );
  }
}
