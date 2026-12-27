const STOCK_COVER = "https://images.unsplash.com/photo-1506905925346-21bda4d32df4?";

/** Replaces a cover that did not load. The stock picture may be unreachable as well, so it is tried once. */
export function showStockCover(image: HTMLImageElement, size = "w=800&q=80"): void {
  if (image.src.startsWith(STOCK_COVER)) return;
  image.src = `${STOCK_COVER}${size}`;
}
