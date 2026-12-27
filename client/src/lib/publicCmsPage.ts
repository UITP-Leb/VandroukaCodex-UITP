import type { CmsPage, CmsPageBlock } from "@/lib/useCmsPage";

const PAGE_FIELDS = [
  "id", "slug", "locale", "status", "title", "subtitle", "body", "metaTitle", "metaDescription",
] as const satisfies readonly (keyof CmsPage)[];
const BLOCK_FIELDS = [
  "id", "status", "page_slug", "locale", "position", "kind", "eyebrow", "title", "body",
  "media_slot", "cta_label", "cta_href", "cta_external",
] as const satisfies readonly (keyof CmsPageBlock)[];

function pick(row: object, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => fields.includes(key)));
}

/** What a visitor receives: the content to show, without the editorial fields of the CMS rows. */
export function publicCmsPage(page: object, blocks: readonly object[]): CmsPage {
  return {
    ...pick(page, PAGE_FIELDS),
    blocks: blocks.map((block) => pick(block, BLOCK_FIELDS)),
  } as unknown as CmsPage;
}
