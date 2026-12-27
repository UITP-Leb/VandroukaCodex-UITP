import { getPublicApiBase } from "@/lib/backendUrl";

/**
 * API URL for a stored catalog WebP. `image` is the address from the catalog: its version changes with
 * the photo, so browsers keep the file for good. Leave it out where the address is saved: without a
 * version it always means the current photo.
 */
export function catalogPhotoApiUrl(catalogId: string, image?: string | null): string {
  const version = image?.match(/\/photo\.webp(\?v=[^&#]+)/)?.[1] ?? "";
  return `${getPublicApiBase()}/locations/catalog/${encodeURIComponent(catalogId)}/photo.webp${version}`;
}

/** Browsers were once told to keep the address without a version for a year: this one asks past those copies. */
function pastOldCopies(url: string): string {
  return url.replace(/(\/locations\/catalog\/[^/?#]+\/photo\.webp)$/, "$1?v=current");
}

/** The server names a stored photo by its own path `/api/...`, which the browser reaches through the public API base. */
export function publicImageSrc(image?: string | null): string | undefined {
  const value = image?.trim();
  if (!value) return undefined;
  return pastOldCopies(value.startsWith("/api/") ? `${getPublicApiBase()}${value.slice(4)}` : value);
}

export function isStoredCatalogPhotoRef(image: string | undefined, catalogId: string): boolean {
  if (!image?.trim()) return false;
  if (image.includes("/photo.webp")) return true;
  return image.includes(encodeURIComponent(catalogId)) && image.includes("/locations/catalog/");
}

/** CC BY and CC BY-SA allow the use of a photo only together with its author and license. */
export function photoNeedsCredit(license: string): boolean {
  return /^cc[ _-]*by\b/i.test(license.trim());
}

const SAFE_STATIC_CATALOG_IMAGE = /^\/(?:catalog-static|events-all)\/[A-Za-z0-9._/-]+$/;

export function resolveCatalogImageSrc(input: {
  id: string;
  image?: string;
  hasStoredPhoto?: boolean;
  name: string;
  category?: string;
}): string {
  if (input.hasStoredPhoto || isStoredCatalogPhotoRef(input.image, input.id)) {
    return pastOldCopies(catalogPhotoApiUrl(input.id));
  }

  const image = input.image?.trim() ?? "";
  if (SAFE_STATIC_CATALOG_IMAGE.test(image)) return image;
  return "";
}

const objectUrlCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

export function peekCatalogPhotoObjectUrl(apiUrl: string): string | undefined {
  return objectUrlCache.get(apiUrl);
}

/** Fetch once per photo address per tab — reuse blob: URL for grid re-renders. */
export async function loadCatalogPhotoObjectUrl(apiUrl: string): Promise<string> {
  const cached = objectUrlCache.get(apiUrl);
  if (cached) return cached;

  const pending = inflight.get(apiUrl);
  if (pending) return pending;

  const promise = fetch(apiUrl)
    .then((res) => {
      if (!res.ok) throw new Error(String(res.status));
      return res.blob();
    })
    .then((blob) => {
      const objectUrl = URL.createObjectURL(blob);
      objectUrlCache.set(apiUrl, objectUrl);
      inflight.delete(apiUrl);
      return objectUrl;
    })
    .catch(() => {
      inflight.delete(apiUrl);
      return "";
    });

  inflight.set(apiUrl, promise);
  return promise;
}

export function prefetchCatalogPhotos(apiUrls: string[]): void {
  for (const url of apiUrls) {
    if (objectUrlCache.has(url) || inflight.has(url)) continue;
    void loadCatalogPhotoObjectUrl(url);
  }
}
