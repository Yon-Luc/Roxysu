import type { Db } from "@roxysu/db/types";
import { scoreMetrics, scores } from "@roxysu/db/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  resolveScoresGamemode,
  scoresGamemodeCondition,
} from "./scoreGamemode";
import {
  resolveScoresUsernames,
  scoresUsernameCondition,
} from "./scoreUsername";
import {
  loadManiaPpCurves,
  resolveScorePp,
  type ManiaPpCurve,
} from "../mania-rating/estimateScorePp";
import { comparePbRank, type PbRankKey } from "../scores/pbCompare";

export type RetryEngineOptions = {
  /**
   * When set, only rewrite score_metrics for scores on these beatmaps.
   * Full timeline is still read so retry_index stays globally correct.
   */
  beatmapIds?: string[];
};

const CURVE_CHUNK = 500;

function playedMs(value: Date | number): number {
  return value instanceof Date ? value.getTime() : value;
}

/**
 * Scoped retry writes must also cover beatmaps whose consecutive run was
 * split or joined by a changed score. Inserting map B between A1 and A2
 * changes A2's retry index even though A was not in the delta.
 */
async function retryWriteBeatmaps(
  db: Db,
  rows: Array<{ beatmapId: string | null; playedAt: Date | number }>,
  scopeSet: Set<string>,
  scopeIds: string[],
): Promise<Set<string>> {
  const write = new Set(scopeSet);
  const add = (id: string | null) => {
    if (id) write.add(id);
  };
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i]!.beatmapId;
    if (!id || !scopeSet.has(id)) continue;
    if (i > 0) add(rows[i - 1]!.beatmapId);
    if (i + 1 < rows.length) add(rows[i + 1]!.beatmapId);
  }

  const deleted = await db
    .select({ playedAt: scores.playedAt })
    .from(scores)
    .where(
      and(inArray(scores.beatmapId, scopeIds), eq(scores.deletePending, true)),
    );
  const times = rows.map((row) => playedMs(row.playedAt));
  for (const row of deleted) {
    const t = playedMs(row.playedAt);
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid]! < t) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) add(rows[lo - 1]!.beatmapId);
    if (lo < rows.length) add(rows[lo]!.beatmapId);
  }
  return write;
}

async function loadCurves(
  db: Db,
  beatmapIds: string[] | undefined,
): Promise<Map<string, ManiaPpCurve>> {
  if (!beatmapIds) return loadManiaPpCurves(db);
  const out = new Map<string, ManiaPpCurve>();
  for (let i = 0; i < beatmapIds.length; i += CURVE_CHUNK) {
    const chunk = await loadManiaPpCurves(
      db,
      beatmapIds.slice(i, i + CURVE_CHUNK),
    );
    for (const [id, curve] of chunk) out.set(id, curve);
  }
  return out;
}

/**
 * Assign retry_index (consecutive same-beatmap plays in global timeline)
 * and is_pb flags. Preserves sessionId on existing metrics rows.
 */
export async function runRetryEngine(
  db: Db,
  options?: RetryEngineOptions,
): Promise<void> {
  const scopeIds = options?.beatmapIds?.filter(Boolean);
  const scoped = scopeIds != null && scopeIds.length > 0;
  const scopeSet = scoped ? new Set(scopeIds) : null;

  const [usernames, gamemode] = await Promise.all([
    resolveScoresUsernames(db),
    resolveScoresGamemode(db),
  ]);
  const rows = await db
    .select({
      id: scores.id,
      beatmapId: scores.beatmapId,
      accuracy: scores.accuracy,
      pp: scores.pp,
      mods: scores.mods,
      rulesetShortName: scores.rulesetShortName,
      rank: scores.rank,
      playedAt: scores.playedAt,
    })
    .from(scores)
    .where(
      and(
        eq(scores.deletePending, false),
        scoresUsernameCondition(usernames),
        scoresGamemodeCondition(gamemode),
      ),
    )
    .orderBy(asc(scores.playedAt), asc(scores.id));

  const writeBeatmaps = scopeSet
    ? await retryWriteBeatmaps(db, rows, scopeSet, scopeIds!)
    : null;

  const existing = writeBeatmaps
    ? await db
        .select({
          scoreId: scoreMetrics.scoreId,
          sessionId: scoreMetrics.sessionId,
          isPb: scoreMetrics.isPb,
        })
        .from(scoreMetrics)
        .innerJoin(scores, eq(scores.id, scoreMetrics.scoreId))
        .where(inArray(scores.beatmapId, [...writeBeatmaps]))
    : await db
        .select({
          scoreId: scoreMetrics.scoreId,
          sessionId: scoreMetrics.sessionId,
          isPb: scoreMetrics.isPb,
        })
        .from(scoreMetrics);

  const sessionByScore = new Map(
    existing.map((e) => [e.scoreId, e.sessionId] as const),
  );
  const storedPb = new Map(existing.map((e) => [e.scoreId, e.isPb] as const));

  const metrics: Array<{
    scoreId: string;
    beatmapId: string | null;
    retryIndex: number;
    isPb: boolean;
    sessionId: number | null;
  }> = [];

  let prevBeatmapId: string | null = null;
  let retryIndex = 0;

  // PB ranking uses resolved PP (stored, else NM/MR mania curve estimate), the
  // value mastery best_pp ranks by. Scoped runs only need the scoped curves.
  const curves = await loadCurves(db, scoped ? scopeIds : undefined);
  const bestByBeatmap = new Map<string, PbRankKey>();

  for (const row of rows) {
    if (row.beatmapId && row.beatmapId === prevBeatmapId) {
      retryIndex += 1;
    } else {
      retryIndex = 0;
      prevBeatmapId = row.beatmapId;
    }

    if (row.beatmapId && row.rank !== -1) {
      const candidate: PbRankKey = {
        id: row.id,
        accuracy: row.accuracy,
        pp: resolveScorePp({
          pp: row.pp,
          accuracy: row.accuracy,
          mods: row.mods,
          rulesetShortName: row.rulesetShortName,
          curve: curves.get(row.beatmapId),
          rank: row.rank,
        }),
        playedAt: row.playedAt,
      };
      const cur = bestByBeatmap.get(row.beatmapId);
      if (!cur || comparePbRank(candidate, cur) < 0) {
        bestByBeatmap.set(row.beatmapId, candidate);
      }
    }

    metrics.push({
      scoreId: row.id,
      beatmapId: row.beatmapId,
      retryIndex,
      isPb: false,
      sessionId: sessionByScore.get(row.id) ?? null,
    });
  }

  const pbIds = new Set(
    [...bestByBeatmap.values()].map((b) => b.id),
  );
  for (const m of metrics) {
    if (pbIds.has(m.scoreId)) m.isPb = true;
  }

  const toWrite = writeBeatmaps
    ? metrics.filter((m) => m.beatmapId != null && writeBeatmaps.has(m.beatmapId))
    : metrics;
  // Neighbor beatmaps are rewritten only so retry_index stays consecutive.
  // Their PB was ranked without a loaded curve, so keep the stored flag.
  if (scopeSet && writeBeatmaps) {
    for (const metric of toWrite) {
      if (metric.beatmapId != null && !scopeSet.has(metric.beatmapId)) {
        metric.isPb = storedPb.get(metric.scoreId) ?? false;
      }
    }
  }

  const batches: Array<
    Array<{
      scoreId: string;
      retryIndex: number | null;
      isPb: boolean;
      sessionId: number | null;
    }>
  > = [];
  const BATCH = 500;
  for (let i = 0; i < toWrite.length; i += BATCH) {
    const batch = toWrite.slice(i, i + BATCH).map(({ scoreId, retryIndex: ri, isPb, sessionId }) => ({
      scoreId,
      retryIndex: ri,
      isPb,
      sessionId,
    }));
    if (batch.length > 0) batches.push(batch);
  }

  db.transaction((tx) => {
    if (!scoped) {
      tx.delete(scoreMetrics).run();
    } else if (toWrite.length > 0) {
      const scoreIds = toWrite.map((m) => m.scoreId);
      const BATCH_DEL = 500;
      for (let i = 0; i < scoreIds.length; i += BATCH_DEL) {
        tx.delete(scoreMetrics)
          .where(inArray(scoreMetrics.scoreId, scoreIds.slice(i, i + BATCH_DEL)))
          .run();
      }
    }
    for (const batch of batches) {
      tx.insert(scoreMetrics).values(batch).run();
    }
  }, { behavior: "immediate" });
}
