// Shared CDN policy for public indexer reads. Browsers revalidate; the edge holds the body.
export const READ_CACHE_CONTROL = "public, max-age=0, s-maxage=60, stale-while-revalidate=180";

const SHARED = "public, s-maxage=60, stale-while-revalidate=180";

export function readCacheHeaders() {
  return {
    "cache-control": READ_CACHE_CONTROL,
    "cdn-cache-control": SHARED,
    "vercel-cdn-cache-control": SHARED,
  };
}
