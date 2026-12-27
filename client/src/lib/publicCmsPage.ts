import { calendarEventId } from "@/lib/cmsEventRows";
import type { CmsPage, CmsPageBlock, CmsRichTextNode } from "@/lib/useCmsPage";

const PAGE_FIELDS = [
  "id", "slug", "locale", "status", "title", "subtitle", "body", "metaTitle", "metaDescription",
] as const satisfies readonly (keyof CmsPage)[];
const BLOCK_FIELDS = [
  "id", "status", "page_slug", "locale", "position", "kind", "eyebrow", "title", "body",
  "media_slot", "cta_label", "cta_href", "cta_external",
] as const satisfies readonly (keyof CmsPageBlock)[];

/** Site address of a published record that an editor linked from a text. */
const INTERNAL_PATHS: Record<string, { prefix: string; address: (record: Json) => unknown }> = {
  pages: { prefix: "", address: (page) => page.status === "published" && page.slug },
  "blog-posts": { prefix: "/article", address: (post) => post.status === "approved" && (post.slug || post.id) },
  events: { prefix: "/event", address: calendarEventId },
};

type Json = Record<string, unknown>;

function internalPath(doc: unknown): string | undefined {
  const { relationTo, value } = (doc ?? {}) as { relationTo?: string; value?: Json | number | string };
  const target = INTERNAL_PATHS[String(relationTo)];
  const address = target && value && typeof value === "object" && target.address(value);
  return address ? `${target.prefix}/${encodeURIComponent(String(address))}` : undefined;
}

/**
 * Payload puts whole records into internal links and relationships. A visitor gets
 * the address of a link and nothing of a relationship, which the site does not show.
 */
function publicRichText(node: Json): Json {
  const result: Json = { ...node };
  const fields = node.fields as Json | undefined;
  if (fields && (node.type === "link" || node.type === "autolink")) {
    result.fields = { newTab: fields.newTab, url: fields.linkType === "internal" ? internalPath(fields.doc) : fields.url };
  }
  if (Array.isArray(node.children)) {
    result.children = (node.children as (CmsRichTextNode & Json)[])
      .filter((child) => child.type !== "relationship" && child.type !== "upload")
      .map(publicRichText);
  }
  return result;
}

function publicValue(key: string, value: unknown): unknown {
  const root = key === "body" ? (value as { root?: Json } | null)?.root : undefined;
  return root ? { root: publicRichText(root) } : value;
}

function pick(row: object, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row)
    .filter(([key]) => fields.includes(key))
    .map(([key, value]) => [key, publicValue(key, value)]));
}

/** What a visitor receives: the content to show, without the editorial fields of the CMS rows. */
export function publicCmsPage(page: object, blocks: readonly object[]): CmsPage {
  return {
    ...pick(page, PAGE_FIELDS),
    blocks: blocks.map((block) => pick(block, BLOCK_FIELDS)),
  } as unknown as CmsPage;
}
