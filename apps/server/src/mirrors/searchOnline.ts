import type { Db } from "../db-runtime";
import {
  OnlineQueryError,
  hubCacheKeymode,
  parseOnlineMirrorQuery,
  setMatchesOnlinePostFilters,
  type OnlineMirrorQuery,
  type OnlinePostFilter,
} from "./onlineQuery";
import {
  countOwnedSetsMatchingMirrorParams,
} from "./ownership";
import { loadIdsToHideFromDownloadSearch } from "./pendingDownloads";
import { getActiveBeatmapMirrorProvider } from "./providers";
import {
  buildHinaiCountSearchUrl,
  buildMirrorSearchUrl,
  extractSearchBeatmapsets,
  extractTotalCount,
  normalizeMirrorSearchResult,
  type MirrorSearchParams,
  type OnlineBeatmapSet,
  MIRROR_PAGE_CAPACITY,
} from "./search";
export { MIRROR_PAGE_CAPACITY };
import { MIRROR_USER_AGENT } from "./userAgent";
import { hubResultToOnlineSets, tryFetchAllHubCachedIds, tryHubCachedSearch } from "./hubSearch";

export type MirrorSearchResult = {
  provider: string;
  page: number;
  excludeOwned: boolean;
  ownedSkipped: number;
  /** Hidden because Roxysu already downloaded them (awaiting lazer import/sync). */
  pendingSkipped: number;
  mirrorCount: number;
  hasMore: boolean;
  items: OnlineBeatmapSet[];
  note: string;
  /** Echo of the QL / bridged query when search used app QL. */
  query?: string;
  /** True when results came from the hub search cache. */
  hubCached?: boolean;
};

const MIRROR_FETCH_TIMEOUT_MS = 20_000;
/** Max raw mirror pages to scan while filling one UI page under post-filters. */
const MAX_OVERFETCH_PAGES = 20;

/**
 * Number of pages to fetch in parallel when crawling with post-filters or
 * during batch collect. The hinai JSON search lane is unlimited per the docs.
 * 32 concurrent requests keeps latency low over a 300+ page crawl (~11
 * round-trips for 33K maps) without being rude to other mirrors.
 */
const PARALLEL_FETCH_WIDTH = 32;

/**
 * Graveyard (and similar upstream-cursor catalogues) often return short pages
 * that are not final. Treat any non-empty page as "maybe more"; only an empty
 * page means the catalogue ended.
 */
export function mirrorPageSuggestsMore(rawCount: number): boolean {
  return rawCount > 0;
}

/**
 * Graveyard is served via hinai's upstream cursor ledger. Cold parallel page
 * jumps return empty / "sources unavailable" — stay sequential for that status.
 */
function overfetchParallelWidth(
  status: MirrorSearchParams["status"],
): number {
  if (status === "graveyard") return 1;
  return PARALLEL_FETCH_WIDTH;
}

export { OnlineQueryError, parseOnlineMirrorQuery };
export type { OnlineMirrorQuery, OnlinePostFilter };

async function fetchMirrorPage(
  providerId: "nerinyan" | "osu.direct" | "hinai",
  params: MirrorSearchParams,
): Promise<{ rawCount: number; sets: OnlineBeatmapSet[]; totalCount: number | null }> {
  const url = buildMirrorSearchUrl(providerId, params);
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": MIRROR_USER_AGENT,
    },
    signal: AbortSignal.timeout(MIRROR_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Mirror search failed: HTTP ${res.status}`);
  }

  const payload: unknown = await res.json();
  const rawSets = extractSearchBeatmapsets(payload);
  const totalCount = extractTotalCount(payload);
  const sets: OnlineBeatmapSet[] = [];
  for (const raw of rawSets) {
    const set = normalizeMirrorSearchResult(providerId, raw);
    if (set) sets.push(set);
  }
  return { rawCount: rawSets.length, sets, totalCount };
}

/**
 * Fetch page 0 via hinai v2 specifically to read `total_count` (v1 CheeseGull
 * search returns a flat array with no catalogue size).
 */
async function fetchHinaiCountPage(
  params: MirrorSearchParams,
): Promise<{ totalCount: number | null }> {
  const url = buildHinaiCountSearchUrl(params);
  const res = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": MIRROR_USER_AGENT,
    },
    signal: AbortSignal.timeout(MIRROR_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Mirror search failed: HTTP ${res.status}`);
  }

  const payload: unknown = await res.json();
  return { totalCount: extractTotalCount(payload) };
}

/**
 * Fetch `count` consecutive mirror pages starting at `startPage` in parallel.
 * Pages that fail are returned as empty (rawCount=0, sets=[]) so the caller
 * can stop gracefully rather than throwing.
 */
type MirrorPageBatchItem = {
  rawCount: number;
  sets: OnlineBeatmapSet[];
  totalCount: number | null;
  /** HTTP, timeout, or JSON failure. Not an empty catalogue page. */
  failed?: boolean;
};

async function fetchMirrorPagesBatch(
  providerId: "nerinyan" | "osu.direct" | "hinai",
  baseParams: MirrorSearchParams,
  startPage: number,
  count: number,
): Promise<MirrorPageBatchItem[]> {
  const fetches = Array.from({ length: count }, (_, i) =>
    fetchMirrorPage(providerId, { ...baseParams, page: startPage + i }).catch(
      (): MirrorPageBatchItem => ({
        rawCount: 0,
        sets: [],
        totalCount: null,
        failed: true,
      }),
    ),
  );
  return Promise.all(fetches);
}

export type SearchOnlineOpts = MirrorSearchParams & {
  excludeOwned?: boolean;
  /**
   * When set, parse as app QL and ignore legacy mode/status/q fields for
   * filtering (sort/page/excludeOwned still apply from opts).
   */
  query?: string;
  /** Pre-parsed bridge (batch crawl reuses one parse). */
  onlineQuery?: OnlineMirrorQuery;
};

/**
 * Search online beatmapsets. Prefer `query` (app QL) when provided; otherwise
 * use legacy MirrorSearchParams (mode/status/q dropdowns).
 *
 * When post-filters are active we must overfetch. After the first page comes
 * back we know whether there are more pages; subsequent pages are fetched in
 * parallel batches of PARALLEL_FETCH_WIDTH so we don't stall on each
 * round-trip individually.
 */
export async function searchOnlineBeatmapsets(
  db: Db,
  params: SearchOnlineOpts,
): Promise<MirrorSearchResult> {
  const provider = getActiveBeatmapMirrorProvider();
  const page = Math.max(0, params.page ?? 0);
  const excludeOwned = params.excludeOwned !== false;

  let onlineQuery: OnlineMirrorQuery | null = params.onlineQuery ?? null;
  if (!onlineQuery && params.query != null) {
    onlineQuery = parseOnlineMirrorQuery(params.query, {
      defaultMode: params.mode,
      defaultStatus: params.status,
      defaultSort: params.sort,
    });
  }

  const mirrorBase: MirrorSearchParams = onlineQuery
    ? {
        ...onlineQuery.mirrorParams,
        sort: params.sort ?? onlineQuery.mirrorParams.sort,
      }
    : {
        q: params.q,
        mode: params.mode,
        status: params.status,
        sort: params.sort,
        minStars: params.minStars,
        maxStars: params.maxStars,
        minBpm: params.minBpm,
        maxBpm: params.maxBpm,
        minLength: params.minLength,
        maxLength: params.maxLength,
        creator: params.creator,
      };

  const postFilters = onlineQuery?.postFilters ?? [];
  const hubElig = hubCacheKeymode(postFilters);
  /** Exact key=N can hit a keymode-aware hub cache; other post-filters need overfetch. */
  const needsOverfetch = postFilters.length > 0;

  const hidePromise = excludeOwned
    ? loadIdsToHideFromDownloadSearch(db)
    : Promise.resolve({
        owned: new Set<number>(),
        pending: new Set<number>(),
        hide: new Set<number>(),
      });

  const matched: OnlineBeatmapSet[] = [];
  const seen = new Set<number>();
  let ownedSkipped = 0;
  let pendingSkipped = 0;
  let lastRawCount = 0;
  let mirrorHasMore = true;
  let pagesScanned = 0;

  // Prefer hub search index when the entry is primed (same HUB_URL default as Workshop).
  // Hub applies secondary filters (stars/bpm/name/…) against index rows.
  if (hubElig) {
    const hubParams = {
      ...mirrorBase,
      ...(hubElig.keymode != null ? { key: hubElig.keymode } : {}),
      limit: MIRROR_PAGE_CAPACITY,
    };
    const [hideResult, firstHit] = await Promise.all([
      hidePromise,
      tryHubCachedSearch({ ...hubParams, page }),
    ]);
    const { owned, pending, hide } = hideResult;

    if (firstHit) {
      const consume = (hit: NonNullable<typeof firstHit>): boolean => {
        lastRawCount = hit.beatmapsetIds.length;
        let leftover = false;
        for (const set of hubResultToOnlineSets(hit)) {
          if (seen.has(set.id)) continue;
          seen.add(set.id);
          if (excludeOwned && hide.has(set.id)) {
            if (owned.has(set.id)) ownedSkipped += 1;
            else if (pending.has(set.id)) pendingSkipped += 1;
            continue;
          }
          if (matched.length >= MIRROR_PAGE_CAPACITY) {
            leftover = true;
            break;
          }
          matched.push(set);
        }
        return leftover;
      };

      let leftover = consume(firstHit);
      let lastHit = firstHit;
      let hubHasMore = (firstHit.page + 1) * firstHit.limit < firstHit.total;
      while (matched.length < MIRROR_PAGE_CAPACITY && hubHasMore) {
        const more = await tryHubCachedSearch({
          ...hubParams,
          page: lastHit.page + 1,
        });
        if (!more) break;
        leftover = consume(more);
        lastHit = more;
        hubHasMore = (more.page + 1) * more.limit < more.total;
      }

      const hasMore = leftover || hubHasMore;
      return {
        provider: `hub-cache/${provider.id}`,
        page,
        excludeOwned,
        ownedSkipped,
        pendingSkipped,
        mirrorCount: lastRawCount,
        hasMore,
        items: matched,
        query: onlineQuery?.rawQuery,
        hubCached: true,
        note: firstHit.label
          ? `Served from hub cache (${firstHit.label}${firstHit.stale ? ", refreshing" : ""}).`
          : `Served from hub cache${firstHit.stale ? " (refreshing in background)" : ""}.`,
      };
    }
  }

  const { owned, pending, hide } = await hidePromise;

  // With post-filters we walk from mirror page 0 and skip the first
  // `page * CAPACITY` matches so UI page N is still a full page of matches.
  // Without post-filters we jump straight to mirror page `page`.
  const skipMatches = needsOverfetch ? page * MIRROR_PAGE_CAPACITY : 0;
  let matchIndex = 0;
  let mirrorPage = needsOverfetch ? 0 : page;

  if (!needsOverfetch) {
    // Fast path: no post-filters — fetch exactly the requested mirror page.
    const { rawCount, sets } = await fetchMirrorPage(provider.id, {
      ...mirrorBase,
      page: mirrorPage,
    });
    lastRawCount = rawCount;
    mirrorHasMore = mirrorPageSuggestsMore(rawCount);
    for (const set of sets) {
      if (seen.has(set.id)) continue;
      seen.add(set.id);
      if (excludeOwned && hide.has(set.id)) {
        if (owned.has(set.id)) ownedSkipped += 1;
        else if (pending.has(set.id)) pendingSkipped += 1;
        continue;
      }
      matched.push(set);
    }
  } else {
    // Overfetch path: we need to scan multiple pages to fill one UI page.
    // Fetch the first page alone so we can bail early if it's the last page,
    // then switch to parallel batches for the rest (sequential for graveyard).
    const parallelWidth = overfetchParallelWidth(mirrorBase.status);
    const firstResult = await fetchMirrorPage(provider.id, {
      ...mirrorBase,
      page: mirrorPage,
    });
    pagesScanned += 1;
    lastRawCount = firstResult.rawCount;
    mirrorHasMore = mirrorPageSuggestsMore(firstResult.rawCount);

    const pagesToProcess: Array<{ rawCount: number; sets: OnlineBeatmapSet[] }> =
      [firstResult];

    // Helper to drain a batch of page results into matched/seen/skipped.
    const drainPages = (
      pages: Array<{ rawCount: number; sets: OnlineBeatmapSet[] }>,
    ): boolean => {
      for (const { rawCount, sets } of pages) {
        lastRawCount = rawCount;
        mirrorHasMore = mirrorPageSuggestsMore(rawCount);

        for (const set of sets) {
          if (seen.has(set.id)) continue;
          seen.add(set.id);

          if (!setMatchesOnlinePostFilters(set, postFilters)) continue;

          if (excludeOwned && hide.has(set.id)) {
            if (owned.has(set.id)) ownedSkipped += 1;
            else if (pending.has(set.id)) pendingSkipped += 1;
            continue;
          }

          if (matchIndex >= skipMatches) {
            matched.push(set);
            if (matched.length >= MIRROR_PAGE_CAPACITY) return true;
          }
          matchIndex += 1;
        }

        if (!mirrorHasMore) return false;
      }
      return false;
    };

    mirrorPage += 1;

    // Drain the first page.
    let done = drainPages(pagesToProcess);

    // Now fetch in parallel batches until we have enough matches or run dry.
    while (!done && mirrorHasMore) {
      if (pagesScanned >= MAX_OVERFETCH_PAGES && matched.length === 0) break;
      if (pagesScanned >= MAX_OVERFETCH_PAGES * (page + 2)) break;

      const batchSize = Math.min(
        parallelWidth,
        MAX_OVERFETCH_PAGES * (page + 2) - pagesScanned,
      );
      if (batchSize <= 0) break;

      const batchPages = await fetchMirrorPagesBatch(
        provider.id,
        mirrorBase,
        mirrorPage,
        batchSize,
      );
      pagesScanned += batchPages.length;
      mirrorPage += batchPages.length;

      done = drainPages(batchPages);

      // Empty page = catalogue end. Short non-empty pages (common for
      // graveyard upstream) must keep scanning.
      if (batchPages.some((p) => p.rawCount === 0)) {
        mirrorHasMore = false;
        break;
      }
    }
  }

  const hasMore = needsOverfetch
    ? mirrorHasMore || matched.length >= MIRROR_PAGE_CAPACITY
    : mirrorPageSuggestsMore(lastRawCount);

  return {
    provider: provider.id,
    page,
    excludeOwned,
    ownedSkipped,
    pendingSkipped,
    mirrorCount: lastRawCount,
    hasMore,
    items: matched,
    query: onlineQuery?.rawQuery,
    note:
      "Downloads save into the beatmaps folder. Maps already in your library or recently downloaded (awaiting import) are hidden by default.",
  };
}

/**
 * Crawl mirror pages with a bridged QL query until exhausted or caps hit.
 * Used by "download all missing" and by count-only previews.
 *
 * Pages are fetched in parallel batches of PARALLEL_FETCH_WIDTH after the
 * first page establishes that more results exist.
 */
export async function collectMatchingOnlineBeatmapsets(
  db: Db,
  opts: {
    onlineQuery: OnlineMirrorQuery;
    excludeOwned?: boolean;
    maxPages?: number;
    maxSets?: number;
    /** When true, only count matches — do not retain set payloads. */
    countOnly?: boolean;
    shouldStop?: () => boolean;
    onPage?: (info: {
      mirrorPage: number;
      matchedSoFar: number;
      ownedSkipped: number;
    }) => void;
  },
): Promise<{
  sets: OnlineBeatmapSet[];
  matched: number;
  ownedSkipped: number;
  pagesScanned: number;
  hitPageCap: boolean;
  hitSetCap: boolean;
}> {
  const provider = getActiveBeatmapMirrorProvider();
  const excludeOwned = opts.excludeOwned !== false;
  const maxPages = opts.maxPages ?? 200;
  const maxSets = opts.maxSets ?? 10_000;
  const countOnly = opts.countOnly === true;
  const postFilters = opts.onlineQuery.postFilters;
  const hubElig = hubCacheKeymode(postFilters);
  const { owned, pending, hide } = excludeOwned
    ? await loadIdsToHideFromDownloadSearch(db)
    : {
        owned: new Set<number>(),
        pending: new Set<number>(),
        hide: new Set<number>(),
      };

  // Sets already collected from a truncated Hub dump (F-025). The live mirror
  // crawl below continues from here so a capped dump is never reported as the
  // full match set.
  let hubSeed: {
    sets: OnlineBeatmapSet[];
    seen: Set<number>;
    ownedSkipped: number;
    pagesFetched: number;
    total: number;
  } | null = null;

  // Same eligibility as paginated Download search (exact key=N; Hub filters secondary).
  if (hubElig) {
    const hub = await tryFetchAllHubCachedIds(
      {
        ...opts.onlineQuery.mirrorParams,
        ...(hubElig.keymode != null ? { key: hubElig.keymode } : {}),
      },
      {
        shouldStop: opts.shouldStop,
        maxPages,
      },
    );

    if (hub) {
      const matchedSets: OnlineBeatmapSet[] = [];
      const seen = new Set<number>();
      let ownedSkipped = 0;
      let hitSetCap = false;

      for (const set of hub.sets) {
        if (opts.shouldStop?.()) break;
        if (seen.has(set.id)) continue;
        seen.add(set.id);
        if (excludeOwned && hide.has(set.id)) {
          if (owned.has(set.id) || pending.has(set.id)) ownedSkipped += 1;
          continue;
        }
        matchedSets.push(set);
        if (matchedSets.length >= maxSets) {
          hitSetCap = true;
          break;
        }
      }

      opts.onPage?.({
        mirrorPage: Math.max(0, hub.pagesFetched - 1),
        matchedSoFar: matchedSets.length,
        ownedSkipped,
      });

      // Hub's own dump cap (not the caller's cap, not a cancel): the remainder
      // exists only on the mirrors, so keep enumerating there.
      const needsMirrorRemainder =
        hub.truncated &&
        hub.truncatedBy === "hub-max" &&
        !hitSetCap &&
        !opts.shouldStop?.();

      if (!needsMirrorRemainder) {
        return {
          sets: countOnly ? [] : matchedSets,
          matched: matchedSets.length,
          ownedSkipped,
          pagesScanned: hub.pagesFetched,
          hitPageCap: hub.truncated,
          hitSetCap,
        };
      }

      hubSeed = {
        sets: matchedSets,
        seen,
        ownedSkipped,
        pagesFetched: hub.pagesFetched,
        total: hub.total,
      };
    }
  }

  const sets: OnlineBeatmapSet[] = hubSeed && !countOnly ? hubSeed.sets : [];
  const seen = hubSeed ? hubSeed.seen : new Set<number>();
  let matched = hubSeed ? hubSeed.sets.length : 0;
  let ownedSkipped = hubSeed ? hubSeed.ownedSkipped : 0;
  let pagesScanned = 0;
  let hitPageCap = false;
  let hitSetCap = false;
  let mirrorHasMore = true;
  const parallelWidth = overfetchParallelWidth(
    opts.onlineQuery.mirrorParams.status,
  );

  let mirrorPage = 0;
  if (hubSeed && hubSeed.seen.size >= MIRROR_PAGE_CAPACITY) {
    const seen = hubSeed.seen;
    const prefixPages = Math.floor(seen.size / MIRROR_PAGE_CAPACITY);
    let tailIds: number[] = [];
    try {
      const tail = await fetchMirrorPage(provider.id, {
        ...opts.onlineQuery.mirrorParams,
        page: prefixPages - 1,
      });
      tailIds = tail.sets.map((set) => set.id);
    } catch {
      tailIds = [];
    }
    if (tailIds.length === 0 || tailIds.some((id) => !seen.has(id))) {
      hitPageCap = true;
      mirrorHasMore = false;
    } else {
      mirrorPage = prefixPages;
    }
  }

  for (
    ;
    mirrorHasMore && !hitPageCap && !hitSetCap;
    mirrorPage += parallelWidth
  ) {
    if (opts.shouldStop?.()) break;

    const remaining = maxPages - pagesScanned;
    if (remaining <= 0) {
      hitPageCap = true;
      break;
    }

    const batchSize = Math.min(parallelWidth, remaining);
    const batchResults = await fetchMirrorPagesBatch(
      provider.id,
      opts.onlineQuery.mirrorParams,
      mirrorPage,
      batchSize,
    );

    for (let i = 0; i < batchResults.length; i++) {
      if (opts.shouldStop?.()) break;

      const page = batchResults[i]!;
      if (page.failed) {
        // A failed page is not the end of the catalogue. Flag the crawl as
        // incomplete so download-all does not mark a prefix as finished.
        hitPageCap = true;
        break;
      }
      const { rawCount, sets: pageSets } = page;
      pagesScanned += 1;
      mirrorHasMore = mirrorPageSuggestsMore(rawCount);

      for (const set of pageSets) {
        if (seen.has(set.id)) continue;
        seen.add(set.id);
        if (!setMatchesOnlinePostFilters(set, postFilters)) continue;

        if (excludeOwned && hide.has(set.id)) {
          if (owned.has(set.id) || pending.has(set.id)) ownedSkipped += 1;
          continue;
        }

        matched += 1;
        if (!countOnly) sets.push(set);
        if (matched >= maxSets) {
          hitSetCap = true;
          break;
        }
      }

      opts.onPage?.({
        mirrorPage: mirrorPage + i,
        matchedSoFar: matched,
        ownedSkipped,
      });

      if (hitSetCap) break;

      // Empty page ends the crawl; short non-empty pages continue.
      if (!mirrorHasMore) break;
    }

    if (pagesScanned >= maxPages) {
      hitPageCap = true;
    }
  }

  if (hubSeed) {
    // The crawl can end early. If
    // the union of ids is still smaller than what Hub says matches, the list is
    // demonstrably incomplete: flag the cap rather than present it as full.
    if (seen.size < hubSeed.total && !opts.shouldStop?.()) {
      hitPageCap = true;
    }
    pagesScanned += hubSeed.pagesFetched;
  }

  return {
    sets,
    matched,
    ownedSkipped,
    pagesScanned,
    hitPageCap,
    hitSetCap,
  };
}

const COUNT_MAX_PAGES = 1000;
const COUNT_MAX_SETS = 100_000;

/** Count matching missing sets for a QL query (no downloads). */
export async function countMatchingOnlineBeatmapsets(
  db: Db,
  opts: {
    query: string;
    sort?: MirrorSearchParams["sort"];
    excludeOwned?: boolean;
    maxPages?: number;
    maxSets?: number;
  },
): Promise<{
  query: string;
  matched: number;
  ownedSkipped: number;
  pagesScanned: number;
  hitCap: boolean;
  cappedAt: { maxPages: number; maxSets: number };
}> {
  const onlineQuery = parseOnlineMirrorQuery(opts.query, {
    defaultSort: opts.sort ?? "ranked_desc",
  });
  const maxPages = Math.min(
    COUNT_MAX_PAGES,
    Math.max(1, opts.maxPages ?? COUNT_MAX_PAGES),
  );
  const maxSets = Math.min(
    COUNT_MAX_SETS,
    Math.max(1, opts.maxSets ?? COUNT_MAX_SETS),
  );

  // Fast path: hinai v2 returns total_count for locally-served queries
  // (ranked/loved, no post-filters). With excludeOwned + no free-text q we
  // subtract owned sets that match the same mirror filters from SQLite.
  // Exact key=N (and other post-filters) go through collectMatching… which
  // prefers a primed hub search cache before crawling the mirror.
  const hasPostFilters = onlineQuery.postFilters.length > 0;
  const excludeOwned = opts.excludeOwned !== false;
  const provider = getActiveBeatmapMirrorProvider();
  const freeText = onlineQuery.mirrorParams.q?.trim() ?? "";

  if (!hasPostFilters && provider.id === "hinai") {
    const canSubtractOwned = excludeOwned && freeText.length === 0;
    const canUseTotalOnly = !excludeOwned;

    if (canUseTotalOnly || canSubtractOwned) {
      try {
        const { totalCount } = await fetchHinaiCountPage(
          onlineQuery.mirrorParams,
        );
        if (totalCount !== null) {
          if (canUseTotalOnly) {
            return {
              query: onlineQuery.rawQuery,
              matched: totalCount,
              ownedSkipped: 0,
              pagesScanned: 1,
              hitCap: false,
              cappedAt: { maxPages, maxSets },
            };
          }

          const ownedMatching = await countOwnedSetsMatchingMirrorParams(
            db,
            onlineQuery.mirrorParams,
          );
          return {
            query: onlineQuery.rawQuery,
            matched: Math.max(0, totalCount - ownedMatching),
            ownedSkipped: ownedMatching,
            pagesScanned: 1,
            hitCap: false,
            cappedAt: { maxPages, maxSets },
          };
        }
      } catch {
        // Fall through to crawl if the fast-path fetch fails.
      }
    }
  }

  const result = await collectMatchingOnlineBeatmapsets(db, {
    onlineQuery,
    excludeOwned,
    maxPages,
    maxSets,
    countOnly: true,
  });
  return {
    query: onlineQuery.rawQuery,
    matched: result.matched,
    ownedSkipped: result.ownedSkipped,
    pagesScanned: result.pagesScanned,
    hitCap: result.hitPageCap || result.hitSetCap,
    cappedAt: { maxPages, maxSets },
  };
}
