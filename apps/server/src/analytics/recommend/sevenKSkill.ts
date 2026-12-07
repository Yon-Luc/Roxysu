
import type { Db } from "@roxysu/db/types";
import { resolveDanVariant, danVariantKey } from "../../replay/mods";
import { loadDanVariantRatingsSync } from "../../map-analysis/computeDanVariants";
import { REWORK_ALGORITHM } from "../../map-analysis/reworkEstimator";
import {
  resolveScoresGamemodeSync,
  scoresGamemodeSql,
} from "../scoreGamemode";
import {
  resolveScoresUsernamesSync,
  scoresUsernameSql,
} from "../scoreUsername";
import { classifyMapAxis } from "./axis";
import {
  DEFAULT_AXIS_THRESHOLDS,
  type AxisThresholds,
} from "./axisThresholds";
import {
  DEFAULT_FOCUS_SETTINGS,
  bandCenter,
  bandHalfWidth,
  type RecommendFocusSettings,
} from "./focusSettings";
import type { MapAxis, SevenKSkillProfile, SkillAxis } from "./types";

/** Min plays before we trust the comfort estimate (else cold-start). */
const MIN_PLAYS_FOR_SKILL = 5;

/** Default number of top-rated plays used for skill bands. */
export const DEFAULT_SKILL_TOP_PLAYS = 30;

/** @deprecated Prefer DEFAULT_FOCUS_SETTINGS.push — kept for tests. */
export const PUSH_ACC_MIN = DEFAULT_FOCUS_SETTINGS.push.accMin;
/** @deprecated Prefer DEFAULT_FOCUS_SETTINGS.push */
export const PUSH_ACC_MAX = DEFAULT_FOCUS_SETTINGS.push.accMax;

/** Recency decay per play index (Companella uses 0.95). */
const RECENCY_DECAY = 0.95;

export type SkillPlayRow = {
  beatmapId: string;
  accuracy: number;
  playedAt: number;
  reworkStar: number | null;
  lnRatio: number | null;
};

type ClearMapRow = {
  beatmapId: string;
  reworkStar: number;
  lnRatio: number | null;
  bandPlays: number;
  avgBandAcc: number;
  lastPlayedAt: number;
};

export type SkillHistoryPoint = {
  /** ISO day (YYYY-MM-DD) or week start Monday. */
  at: string;
  push: number;
  accuracy: number;
  consistency: number;
  pushRc: number;
  pushLn: number;
  pushFln: number;
  accuracyRc: number;
  accuracyLn: number;
  accuracyFln: number;
  consistencyRc: number;
  consistencyLn: number;
  consistencyFln: number;
  overall: number;
  rc: number;
  ln: number;
  fln: number;
  coldStart: boolean;
};

export type SkillHistoryOptions = {
  granularity: "day" | "week";
  /** All-time lookback in days (earliest scoped play → today). */
  rangeDays: number;
  /** Top-rated plays per accuracy band (default 30). */
  topPlays?: number;
  /** Mania key count — never mixed (default 7). */
  keyCount?: number;
  /** Rice / LN / FLN classification boundaries. */
  axisThresholds?: AxisThresholds;
  /** Push / Accuracy / Consistency clear-rate bands. */
  focusSettings?: RecommendFocusSettings;
};

export type SevenKSkillOptions = {
  /** Top-rated plays per accuracy band and for comfort (default 30). */
  topPlays?: number;
  /** Mania key count — never mixed (default 7). */
  keyCount?: number;
  /** Rice / LN / FLN classification boundaries. */
  axisThresholds?: AxisThresholds;
  /** Push / Accuracy / Consistency clear-rate bands. */
  focusSettings?: RecommendFocusSettings;
};

/** Default stats / skill keymode. */
export const DEFAULT_SKILL_KEY_COUNT = 7;

export type SkillBandKind = "push" | "accuracy" | "consistency";

export function skillBandAccRange(
  band: SkillBandKind,
  focus: RecommendFocusSettings = DEFAULT_FOCUS_SETTINGS,
): { min: number; max: number } {
  switch (band) {
    case "push":
      return { min: focus.push.accMin, max: focus.push.accMax };
    case "consistency":
      return { min: focus.consistency.accMin, max: focus.consistency.accMax };
    case "accuracy":
      return { min: focus.accuracy.accMin, max: focus.accuracy.accMax };
  }
}

/** Accuracy weight: 80% → 0, 100% → 1 (accuracy stored 0–1). */
function accuracyWeight(accuracy: number): number {
  return Math.max(0, (accuracy * 100 - 80) / 20);
}

function weightedMean(
  points: Array<{ value: number; weight: number }>,
): number {
  if (points.length === 0) return 0;
  const totalWeight = points.reduce((s, p) => s + p.weight, 0);
  // A point with weight 0 was deliberately excluded (e.g. a play below 80%
  // accuracy). Averaging it in would treat "no evidence" as evidence: a player
  // whose rated plays are all maps they cannot clear would get a comfort level
  // equal to the average star of those maps, and recommendations would target it.
  if (totalWeight <= 0) return 0;
  return points.reduce((s, p) => s + p.value * p.weight, 0) / totalWeight;
}

function emptySkill(partial: Partial<SevenKSkillProfile> = {}): SevenKSkillProfile {
  return {
    overall: 0,
    rc: 0,
    ln: 0,
    fln: 0,
    peakOverall: 0,
    peakRc: 0,
    peakLn: 0,
    peakFln: 0,
    clearRcMaps: 0,
    clearLnMaps: 0,
    clearFlnMaps: 0,
    accuracyOverall: 0,
    accuracyRc: 0,
    accuracyLn: 0,
    accuracyFln: 0,
    accuracyRcMaps: 0,
    accuracyLnMaps: 0,
    accuracyFlnMaps: 0,
    consistencyOverall: 0,
    consistencyRc: 0,
    consistencyLn: 0,
    consistencyFln: 0,
    consistencyRcMaps: 0,
    consistencyLnMaps: 0,
    consistencyFlnMaps: 0,
    samplePlays: 0,
    rcPlays: 0,
    lnPlays: 0,
    flnPlays: 0,
    coldStart: true,
    ...partial,
  };
}

function normalizeTopPlays(raw: number | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SKILL_TOP_PLAYS;
  return Math.min(500, Math.max(1, Math.round(n)));
}

/** Parse top-map count from API query strings (stats, recommend, etc.). */
export function parseSkillTopPlays(raw: unknown): number {
  if (raw === undefined) return DEFAULT_SKILL_TOP_PLAYS;
  return normalizeTopPlays(Number(raw));
}

/** Parse mania key count (1–18). Defaults to 7K. */
export function parseSkillKeyCount(raw: unknown): number {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_SKILL_KEY_COUNT;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SKILL_KEY_COUNT;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 18) return DEFAULT_SKILL_KEY_COUNT;
  return rounded;
}

type PlayLike = Pick<
  SkillPlayRow,
  "beatmapId" | "accuracy" | "playedAt" | "reworkStar"
>;

/** Keep a single best score per beatmap (highest ★, then acc, then newest). */
export function bestPlayPerMap<T extends PlayLike>(plays: T[]): T[] {
  const byMap = new Map<string, T>();
  for (const play of plays) {
    const existing = byMap.get(play.beatmapId);
    if (!existing) {
      byMap.set(play.beatmapId, play);
      continue;
    }
    const playStar = play.reworkStar ?? 0;
    const existingStar = existing.reworkStar ?? 0;
    const better =
      playStar > existingStar ||
      (playStar === existingStar &&
        (play.accuracy > existing.accuracy ||
          (play.accuracy === existing.accuracy &&
            play.playedAt > existing.playedAt)));
    if (better) byMap.set(play.beatmapId, play);
  }
  return [...byMap.values()];
}

/**
 * Highest rework ★ maps in an accuracy band (one best play per map).
 * When `accCeil` is set, the band is closed: `[accFloor, accCeil)`.
 * When omitted, only the floor applies (legacy ≥ floor).
 */
export function topPlaysInBand(
  plays: SkillPlayRow[],
  accFloor: number,
  topN: number,
  axis?: MapAxis,
  thresholds: AxisThresholds = DEFAULT_AXIS_THRESHOLDS,
  accCeil?: number | null,
): SkillPlayRow[] {
  return bestPlayPerMap(
    plays.filter(
      (p) =>
        p.reworkStar != null &&
        p.reworkStar > 0 &&
        p.accuracy >= accFloor &&
        (accCeil == null || p.accuracy < accCeil) &&
        (axis == null || classifyMapAxis(p.lnRatio, thresholds) === axis),
    ),
  )
    .sort(
      (a, b) =>
        b.reworkStar! - a.reworkStar! ||
        b.accuracy - a.accuracy ||
        b.playedAt - a.playedAt ||
        a.beatmapId.localeCompare(b.beatmapId),
    )
    .slice(0, topN);
}

/** Top rework-rated plays across all accuracy bands (one play per map). */
function topRatedPlays(plays: SkillPlayRow[], topN: number): SkillPlayRow[] {
  return bestPlayPerMap(
    plays.filter((p) => p.reworkStar != null && p.reworkStar > 0),
  )
    .sort(
      (a, b) =>
        b.reworkStar! - a.reworkStar! ||
        b.accuracy - a.accuracy ||
        b.playedAt - a.playedAt ||
        a.beatmapId.localeCompare(b.beatmapId),
    )
    .slice(0, topN);
}

/**
 * Maps with at least one score in [accMin, accMax) — used by unit tests.
 */
function aggregateAccBandMaps(
  plays: SkillPlayRow[],
  accMin: number,
  accMax: number,
): ClearMapRow[] {
  const byMap = new Map<
    string,
    {
      reworkStar: number;
      lnRatio: number | null;
      bandPlays: number;
      accSum: number;
      lastPlayedAt: number;
    }
  >();

  for (const play of plays) {
    if (play.reworkStar == null || !(play.reworkStar > 0)) continue;
    if (play.accuracy < accMin || play.accuracy >= accMax) continue;
    const existing = byMap.get(play.beatmapId);
    if (!existing) {
      byMap.set(play.beatmapId, {
        reworkStar: play.reworkStar,
        lnRatio: play.lnRatio,
        bandPlays: 1,
        accSum: play.accuracy,
        lastPlayedAt: play.playedAt,
      });
      continue;
    }
    existing.bandPlays += 1;
    existing.accSum += play.accuracy;
    if (play.playedAt > existing.lastPlayedAt) {
      existing.lastPlayedAt = play.playedAt;
    }
    if (play.lnRatio != null) existing.lnRatio = play.lnRatio;
  }

  return [...byMap.entries()].map(([beatmapId, row]) => ({
    beatmapId,
    reworkStar: row.reworkStar,
    lnRatio: row.lnRatio,
    bandPlays: row.bandPlays,
    avgBandAcc: row.accSum / row.bandPlays,
    lastPlayedAt: row.lastPlayedAt,
  }));
}

/**
 * Average rework ★ of top plays in an accuracy band on an axis.
 * Weight: closeness to band center × mild recency.
 */
export function clearLevelFromPlays(
  bandPlays: SkillPlayRow[],
  axis: MapAxis | "all",
  accCenter: number,
  halfWidth: number,
  thresholds: AxisThresholds = DEFAULT_AXIS_THRESHOLDS,
): { level: number; playCount: number } {
  const filtered =
    axis === "all"
      ? bandPlays
      : bandPlays.filter(
          (p) => classifyMapAxis(p.lnRatio, thresholds) === axis,
        );

  if (filtered.length === 0) return { level: 0, playCount: 0 };

  const newest = Math.max(...filtered.map((p) => p.playedAt));
  const oldest = Math.min(...filtered.map((p) => p.playedAt));
  const span = Math.max(newest - oldest, 1);

  const points: Array<{ value: number; weight: number }> = [];
  for (const play of filtered) {
    if (play.reworkStar == null || !(play.reworkStar > 0)) continue;
    const accDist = Math.abs(play.accuracy - accCenter);
    const accProximity = Math.max(0.35, 1 - accDist / Math.max(halfWidth, 0.01));
    const recency = 0.5 + 0.5 * ((play.playedAt - oldest) / span);
    const weight = accProximity * recency;
    points.push({ value: play.reworkStar, weight });
  }

  return {
    level: weightedMean(points),
    playCount: filtered.length,
  };
}

export function bandLevelsFromPlays(
  plays: SkillPlayRow[],
  accFloor: number,
  topN: number,
  center: number,
  halfWidth: number,
  thresholds: AxisThresholds = DEFAULT_AXIS_THRESHOLDS,
  accCeil?: number | null,
) {
  return {
    all: clearLevelFromPlays(
      topPlaysInBand(plays, accFloor, topN, undefined, thresholds, accCeil),
      "all",
      center,
      halfWidth,
      thresholds,
    ),
    rc: clearLevelFromPlays(
      topPlaysInBand(plays, accFloor, topN, "rc", thresholds, accCeil),
      "rc",
      center,
      halfWidth,
      thresholds,
    ),
    ln: clearLevelFromPlays(
      topPlaysInBand(plays, accFloor, topN, "ln", thresholds, accCeil),
      "ln",
      center,
      halfWidth,
      thresholds,
    ),
    fln: clearLevelFromPlays(
      topPlaysInBand(plays, accFloor, topN, "fln", thresholds, accCeil),
      "fln",
      center,
      halfWidth,
      thresholds,
    ),
  };
}

/** Cold start from best-acc per map in the play list (no DB). */
function coldStartFromPlays(
  plays: SkillPlayRow[],
  thresholds: AxisThresholds = DEFAULT_AXIS_THRESHOLDS,
): SevenKSkillProfile {
  const byMap = new Map<
    string,
    { bestAccuracy: number; reworkStar: number; lnRatio: number | null }
  >();

  for (const play of plays) {
    if (play.reworkStar == null || !(play.reworkStar > 0)) continue;
    const existing = byMap.get(play.beatmapId);
    if (!existing || play.accuracy > existing.bestAccuracy) {
      byMap.set(play.beatmapId, {
        bestAccuracy: play.accuracy,
        reworkStar: play.reworkStar,
        lnRatio: play.lnRatio,
      });
    }
  }

  const rows = [...byMap.values()]
    .sort((a, b) => b.bestAccuracy - a.bestAccuracy)
    .slice(0, 80);

  const rcPoints: Array<{ value: number; weight: number }> = [];
  const lnPoints: Array<{ value: number; weight: number }> = [];
  const flnPoints: Array<{ value: number; weight: number }> = [];
  const allPoints: Array<{ value: number; weight: number }> = [];

  for (const row of rows) {
    const weight = Math.max(0.05, accuracyWeight(row.bestAccuracy));
    const point = { value: row.reworkStar, weight };
    allPoints.push(point);
    const axis = classifyMapAxis(row.lnRatio, thresholds);
    if (axis === "fln") flnPoints.push(point);
    else if (axis === "ln") lnPoints.push(point);
    else rcPoints.push(point);
  }

  const rc = weightedMean(rcPoints);
  const ln = weightedMean(lnPoints);
  const fln = weightedMean(flnPoints);
  const overall = allPoints.length > 0 ? weightedMean(allPoints) : 0;
  const comfortRc = rc;
  const comfortLn = ln;
  const comfortFln = fln;
  return emptySkill({
    overall,
    rc: comfortRc,
    ln: comfortLn,
    fln: comfortFln,
    peakOverall: overall,
    peakRc: comfortRc,
    peakLn: comfortLn,
    peakFln: comfortFln,
    accuracyOverall: overall,
    accuracyRc: comfortRc,
    accuracyLn: comfortLn,
    accuracyFln: comfortFln,
    samplePlays: allPoints.length,
    rcPlays: rcPoints.length,
    lnPlays: lnPoints.length,
    flnPlays: flnPoints.length,
    coldStart: true,
  });
}

/** Cold start: best-acc weighted rework ★ on played maps for one keymode. */
function coldStartFromMastery(
  db: Db,
  keyCount: number,
  thresholds: AxisThresholds = DEFAULT_AXIS_THRESHOLDS,
): SevenKSkillProfile {
  const rows = db.$client
    .query(
      `
      SELECT
        m.best_accuracy AS bestAccuracy,
        COALESCE(m.play_count, 0) AS playCount,
        dr.sunny_star AS reworkStar,
        dr.ln_ratio AS lnRatio
      FROM beatmaps b
      JOIN beatmap_dan_ratings dr
        ON dr.beatmap_id = b.id AND dr.algorithm = ?
      LEFT JOIN mastery m ON m.beatmap_id = b.id
      LEFT JOIN beatmap_sets bs ON bs.id = b.set_id
      WHERE b.hidden = 0
        AND COALESCE(bs.delete_pending, 0) = 0
        AND b.ruleset_short_name = 'mania'
        AND b.circle_size = ?
        AND dr.sunny_star IS NOT NULL
        AND (dr.error IS NULL OR dr.error = '')
        AND COALESCE(m.play_count, 0) > 0
      ORDER BY COALESCE(m.best_accuracy, 0) DESC
      LIMIT 80
    `,
    )
    .all(REWORK_ALGORITHM, keyCount) as Array<{
    bestAccuracy: number | null;
    playCount: number;
    reworkStar: number;
    lnRatio: number | null;
  }>;

  const rcPoints: Array<{ value: number; weight: number }> = [];
  const lnPoints: Array<{ value: number; weight: number }> = [];
  const flnPoints: Array<{ value: number; weight: number }> = [];
  const allPoints: Array<{ value: number; weight: number }> = [];

  for (const row of rows) {
    const star = Number(row.reworkStar);
    if (!Number.isFinite(star) || star <= 0) continue;
    const acc = Number(row.bestAccuracy ?? 0);
    const weight = Math.max(0.05, accuracyWeight(acc));
    const point = { value: star, weight };
    allPoints.push(point);
    const axis = classifyMapAxis(
      row.lnRatio != null ? Number(row.lnRatio) : null,
      thresholds,
    );
    if (axis === "fln") flnPoints.push(point);
    else if (axis === "ln") lnPoints.push(point);
    else rcPoints.push(point);
  }

  const rc = weightedMean(rcPoints);
  const ln = weightedMean(lnPoints);
  const fln = weightedMean(flnPoints);
  const overall = allPoints.length > 0 ? weightedMean(allPoints) : 0;
  const comfortRc = rc;
  const comfortLn = ln;
  const comfortFln = fln;
  return emptySkill({
    overall,
    rc: comfortRc,
    ln: comfortLn,
    fln: comfortFln,
    peakOverall: overall,
    peakRc: comfortRc,
    peakLn: comfortLn,
    peakFln: comfortFln,
    accuracyOverall: overall,
    accuracyRc: comfortRc,
    accuracyLn: comfortLn,
    accuracyFln: comfortFln,
    samplePlays: allPoints.length,
    rcPlays: rcPoints.length,
    lnPlays: lnPoints.length,
    flnPlays: flnPoints.length,
    coldStart: true,
  });
}

function applyBandLevels(
  base: SevenKSkillProfile,
  clear: ReturnType<typeof bandLevelsFromPlays>,
  farm: ReturnType<typeof bandLevelsFromPlays>,
  acc: ReturnType<typeof bandLevelsFromPlays>,
  topN: number,
): SevenKSkillProfile {
  const bandLevel = (band: { level: number; playCount: number }) =>
    band.playCount >= topN && band.level > 0 ? band.level : 0;

  return {
    ...base,
    peakOverall: bandLevel(clear.all),
    peakRc: bandLevel(clear.rc),
    peakLn: bandLevel(clear.ln),
    peakFln: bandLevel(clear.fln),
    clearRcMaps: clear.rc.playCount,
    clearLnMaps: clear.ln.playCount,
    clearFlnMaps: clear.fln.playCount,
    accuracyOverall: bandLevel(acc.all),
    accuracyRc: bandLevel(acc.rc),
    accuracyLn: bandLevel(acc.ln),
    accuracyFln: bandLevel(acc.fln),
    accuracyRcMaps: acc.rc.playCount,
    accuracyLnMaps: acc.ln.playCount,
    accuracyFlnMaps: acc.fln.playCount,
    consistencyOverall: bandLevel(farm.all),
    consistencyRc: bandLevel(farm.rc),
    consistencyLn: bandLevel(farm.ln),
    consistencyFln: bandLevel(farm.fln),
    consistencyRcMaps: farm.rc.playCount,
    consistencyLnMaps: farm.ln.playCount,
    consistencyFlnMaps: farm.fln.playCount,
  };
}

/**
 * Pure skill estimate from an in-memory play list.
 * Comfort and band levels use the top {@link DEFAULT_SKILL_TOP_PLAYS} rework-rated plays
 * (configurable via {@link topPlays}).
 */
export function estimateSevenKSkillFromPlays(
  plays: SkillPlayRow[],
  opts?: {
    asOfMs?: number;
    topPlays?: number;
    /** When true (default for history), cold-start from plays only. */
    coldStartFromPlaysOnly?: boolean;
    /** Optional DB cold-start when play-list cold-start is empty. */
    coldStartFallback?: () => SevenKSkillProfile;
    axisThresholds?: AxisThresholds;
    focusSettings?: RecommendFocusSettings;
  },
): SevenKSkillProfile {
  const asOfMs = opts?.asOfMs;
  const focus = opts?.focusSettings ?? DEFAULT_FOCUS_SETTINGS;
  const topN = normalizeTopPlays(opts?.topPlays ?? focus.topPlays);
  const thresholds = opts?.axisThresholds ?? DEFAULT_AXIS_THRESHOLDS;
  const filtered =
    asOfMs != null ? plays.filter((p) => p.playedAt <= asOfMs) : plays;

  const clear = bandLevelsFromPlays(
    filtered,
    focus.push.accMin,
    topN,
    bandCenter(focus.push),
    bandHalfWidth(focus.push),
    thresholds,
    focus.push.accMax,
  );

  const farm = bandLevelsFromPlays(
    filtered,
    focus.consistency.accMin,
    topN,
    bandCenter(focus.consistency),
    bandHalfWidth(focus.consistency),
    thresholds,
    focus.consistency.accMax,
  );

  const acc = bandLevelsFromPlays(
    filtered,
    focus.accuracy.accMin,
    topN,
    bandCenter(focus.accuracy),
    bandHalfWidth(focus.accuracy),
    thresholds,
    focus.accuracy.accMax,
  );

  const withRework = topRatedPlays(filtered, topN);

  if (withRework.length < MIN_PLAYS_FOR_SKILL) {
    const fromPlays = coldStartFromPlays(filtered, thresholds);
    if (fromPlays.overall > 0) {
      return applyBandLevels(fromPlays, clear, farm, acc, topN);
    }
    if (!opts?.coldStartFromPlaysOnly && opts?.coldStartFallback) {
      const fallback = opts.coldStartFallback();
      if (fallback.overall > 0) {
        return applyBandLevels(fallback, clear, farm, acc, topN);
      }
    }
    return emptySkill({
      samplePlays: withRework.length,
      clearRcMaps: clear.rc.playCount,
      clearLnMaps: clear.ln.playCount,
      clearFlnMaps: clear.fln.playCount,
      accuracyRcMaps: acc.rc.playCount,
      accuracyLnMaps: acc.ln.playCount,
      accuracyFlnMaps: acc.fln.playCount,
      consistencyRcMaps: farm.rc.playCount,
      consistencyLnMaps: farm.ln.playCount,
      consistencyFlnMaps: farm.fln.playCount,
    });
  }

  // The recency weight must follow play time, not chart difficulty.
  // `topRatedPlays` picks the top N by rework star (hardest first); weighting
  // that order by "recency" gave the hardest play of the window the smallest
  // weight. Sort the window newest-first so recent plays weigh more, and keep
  // the hardest-first order only as a deterministic tie-break.
  const byRecency = [...withRework].sort(
    (a, b) =>
      b.playedAt - a.playedAt ||
      b.reworkStar! - a.reworkStar! ||
      a.beatmapId.localeCompare(b.beatmapId),
  );
  const rcPoints: Array<{ value: number; weight: number }> = [];
  const lnPoints: Array<{ value: number; weight: number }> = [];
  const flnPoints: Array<{ value: number; weight: number }> = [];
  const allPoints: Array<{ value: number; weight: number }> = [];

  for (let i = 0; i < byRecency.length; i++) {
    const play = byRecency[i]!;
    // Newest play (i = 0) carries the full weight; older plays decay.
    const recencyWeight = Math.pow(RECENCY_DECAY, i);
    const combined = recencyWeight * accuracyWeight(play.accuracy);
    const point = { value: play.reworkStar!, weight: combined };
    allPoints.push(point);
    const axis = classifyMapAxis(play.lnRatio, thresholds);
    if (axis === "fln") flnPoints.push(point);
    else if (axis === "ln") lnPoints.push(point);
    else rcPoints.push(point);
  }

  const rc = weightedMean(rcPoints);
  const ln = weightedMean(lnPoints);
  const fln = weightedMean(flnPoints);
  const overall = weightedMean(allPoints);
  const comfortRc = rc;
  const comfortLn = ln;
  const comfortFln = fln;

  return applyBandLevels(
    emptySkill({
      overall,
      rc: comfortRc,
      ln: comfortLn,
      fln: comfortFln,
      samplePlays: withRework.length,
      rcPlays: rcPoints.length,
      lnPlays: lnPoints.length,
      flnPlays: flnPoints.length,
      coldStart: false,
    }),
    clear,
    farm,
    acc,
    topN,
  );
}

/**
 * Load mania plays for a single keymode with existing rework ratings only.
 * Does not compute missing ratings — callers that need ratings should
 * run the rework job / pipeline separately.
 */
export function loadSevenKPlays(
  db: Db,
  keyCount: number = DEFAULT_SKILL_KEY_COUNT,
): SkillPlayRow[] {
  const user = scoresUsernameSql(resolveScoresUsernamesSync(db));
  const mode = scoresGamemodeSql(resolveScoresGamemodeSync(db));
  const rows = db.$client
    .query(
      `
      SELECT
        s.beatmap_id AS beatmapId,
        s.accuracy AS accuracy,
        s.played_at AS playedAt,
        s.mods AS mods,
        dr.sunny_star AS reworkStar,
        dr.ln_ratio AS lnRatio
      FROM scores s
      JOIN beatmaps b ON b.id = s.beatmap_id
      LEFT JOIN beatmap_sets bs ON bs.id = b.set_id
      LEFT JOIN beatmap_dan_ratings dr
        ON dr.beatmap_id = b.id AND dr.algorithm = ?
      WHERE s.delete_pending = 0
        AND s.rank != -1
        ${user.sql}
        ${mode.sql}
        AND b.hidden = 0
        AND COALESCE(bs.delete_pending, 0) = 0
        AND b.ruleset_short_name = 'mania'
        AND b.circle_size = ?
        AND s.beatmap_id IS NOT NULL
      ORDER BY s.played_at DESC
    `,
    )
    .all(REWORK_ALGORITHM, ...user.params, ...mode.params, keyCount) as Array<{
    beatmapId: string;
    accuracy: number;
    playedAt: number;
    mods: string | null;
    reworkStar: number | null;
    lnRatio: number | null;
  }>;

  // Modded plays read their persisted dan difficulty variants; NM plays read
  // the base store join. Modded plays without a computed variant are dropped.
  const variantRatings = loadDanVariantRatingsSync(
    db,
    [...new Set(rows.map((r) => r.beatmapId))],
    REWORK_ALGORITHM,
  );

  const out: SkillPlayRow[] = [];
  for (const r of rows) {
    let reworkStar = r.reworkStar != null ? Number(r.reworkStar) : null;
    let lnRatio = r.lnRatio != null ? Number(r.lnRatio) : null;
    const variant = resolveDanVariant(r.mods);
    if (variant) {
      const stored = variantRatings.get(danVariantKey(r.beatmapId, variant));
      if (!stored) continue;
      reworkStar = stored.star;
      lnRatio = stored.lnRatio;
    }
    out.push({
      beatmapId: r.beatmapId,
      accuracy: Number(r.accuracy ?? 0),
      playedAt: Number(r.playedAt ?? 0),
      reworkStar,
      lnRatio,
    });
  }
  return out;
}

/**
 * Estimate mania skill for one keymode:
 * - comfort (overall/rc/ln/fln): recent plays, recency × acc weight
 * - peak*: average rework ★ of maps in the configured Push clear-rate band
 * - accuracy*: average rework ★ of maps in the configured Accuracy band
 * - consistency*: average rework ★ of maps in the configured Consistency band
 *
 * Uses cached rework ratings only (no request-path backfill).
 */
export function estimateSevenKSkill(
  db: Db,
  opts?: SevenKSkillOptions,
): SevenKSkillProfile {
  const keyCount = parseSkillKeyCount(opts?.keyCount);
  const thresholds = opts?.axisThresholds ?? DEFAULT_AXIS_THRESHOLDS;
  const plays = loadSevenKPlays(db, keyCount);
  return estimateSevenKSkillFromPlays(plays, {
    topPlays: opts?.topPlays,
    axisThresholds: thresholds,
    focusSettings: opts?.focusSettings,
    coldStartFallback: () => coldStartFromMastery(db, keyCount, thresholds),
  });
}

function utcDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Monday of the UTC week containing `ms`, as YYYY-MM-DD. */
function utcWeekStartKey(ms: number): string {
  const d = new Date(ms);
  const day = d.getUTCDay(); // 0 Sun … 6 Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return utcDayKey(d.getTime());
}

function endOfUtcDayMs(dayKey: string): number {
  const [y, m, d] = dayKey.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!, 23, 59, 59, 999);
}

function endOfUtcWeekMs(weekStartKey: string): number {
  const [y, m, d] = weekStartKey.split("-").map(Number);
  // Week start Monday 00:00 → Sunday 23:59:59.999
  return Date.UTC(y!, m! - 1, d! + 6, 23, 59, 59, 999);
}

function buildSampleKeys(
  granularity: "day" | "week",
  rangeDays: number,
  nowMs: number,
): string[] {
  const keys: string[] = [];
  const maxPoints = 60;
  if (granularity === "day") {
    const step =
      rangeDays > maxPoints ? Math.ceil(rangeDays / maxPoints) : 1;
    for (let i = rangeDays - 1; i >= 0; i -= step) {
      const ms = nowMs - i * 86_400_000;
      keys.push(utcDayKey(ms));
    }
    return [...new Set(keys)];
  }

  const weeks = Math.max(1, Math.ceil(rangeDays / 7));
  const step = weeks > maxPoints ? Math.ceil(weeks / maxPoints) : 1;
  for (let i = weeks - 1; i >= 0; i -= step) {
    const ms = nowMs - i * 7 * 86_400_000;
    keys.push(utcWeekStartKey(ms));
  }
  return [...new Set(keys)];
}

function skillHistoryFromPlays(
  plays: SkillPlayRow[],
  opts: SkillHistoryOptions,
  nowMs: number,
): SkillHistoryPoint[] {
  const keys = buildSampleKeys(opts.granularity, opts.rangeDays, nowMs);
  const points: SkillHistoryPoint[] = [];

  for (const key of keys) {
    const asOfMs =
      opts.granularity === "day" ? endOfUtcDayMs(key) : endOfUtcWeekMs(key);
    const skill = estimateSevenKSkillFromPlays(plays, {
      asOfMs,
      topPlays: opts.topPlays,
      coldStartFromPlaysOnly: true,
      axisThresholds: opts.axisThresholds,
      focusSettings: opts.focusSettings,
    });
    points.push({
      at: key,
      push: skill.peakOverall,
      accuracy: skill.accuracyOverall,
      consistency: skill.consistencyOverall,
      pushRc: skill.peakRc,
      pushLn: skill.peakLn,
      pushFln: skill.peakFln,
      accuracyRc: skill.accuracyRc,
      accuracyLn: skill.accuracyLn,
      accuracyFln: skill.accuracyFln,
      consistencyRc: skill.consistencyRc,
      consistencyLn: skill.consistencyLn,
      consistencyFln: skill.consistencyFln,
      overall: skill.overall,
      rc: skill.rc,
      ln: skill.ln,
      fln: skill.fln,
      coldStart: skill.coldStart,
    });
  }

  return points;
}

/**
 * Skill evolution series: one estimate per day or week end, from a single play load.
 * Uses cached rework ratings only (no request-path backfill).
 */
export function estimateSevenKSkillHistory(
  db: Db,
  opts: SkillHistoryOptions,
  nowMs: number = Date.now(),
): SkillHistoryPoint[] {
  const keyCount = parseSkillKeyCount(opts.keyCount);
  return skillHistoryFromPlays(loadSevenKPlays(db, keyCount), opts, nowMs);
}

export function estimateSevenKSkillWithHistoryFromPlays(
  plays: SkillPlayRow[],
  opts: SkillHistoryOptions,
  nowMs: number = Date.now(),
  coldStartFallback?: () => SevenKSkillProfile,
): {
  skill: SevenKSkillProfile;
  skillHistory: SkillHistoryPoint[];
} {
  return {
    skill: estimateSevenKSkillFromPlays(plays, {
      topPlays: opts.topPlays,
      coldStartFallback,
      axisThresholds: opts.axisThresholds,
      focusSettings: opts.focusSettings,
    }),
    skillHistory: skillHistoryFromPlays(plays, opts, nowMs),
  };
}

/**
 * Current skill + history from one keymode play load (no rework backfill).
 */
export function estimateSevenKSkillWithHistory(
  db: Db,
  opts: SkillHistoryOptions,
  nowMs: number = Date.now(),
): {
  skill: SevenKSkillProfile;
  skillHistory: SkillHistoryPoint[];
} {
  const keyCount = parseSkillKeyCount(opts.keyCount);
  const thresholds = opts.axisThresholds ?? DEFAULT_AXIS_THRESHOLDS;
  const plays = loadSevenKPlays(db, keyCount);
  return estimateSevenKSkillWithHistoryFromPlays(
    plays,
    { ...opts, axisThresholds: thresholds },
    nowMs,
    () => coldStartFromMastery(db, keyCount, thresholds),
  );
}

/** Exposed for unit tests. */
export const __testing = {
  aggregateAccBandMaps,
  buildSampleKeys,
  endOfUtcDayMs,
  endOfUtcWeekMs,
  utcDayKey,
  utcWeekStartKey,
  topPlaysInBand,
  topRatedPlays,
  bestPlayPerMap,
  PUSH_ACC_MIN,
  PUSH_ACC_MAX,
  CONSISTENCY_ACC_MIN: DEFAULT_FOCUS_SETTINGS.consistency.accMin,
  CONSISTENCY_ACC_MAX: DEFAULT_FOCUS_SETTINGS.consistency.accMax,
  ACCURACY_ACC_MIN: DEFAULT_FOCUS_SETTINGS.accuracy.accMin,
  ACCURACY_ACC_MAX: DEFAULT_FOCUS_SETTINGS.accuracy.accMax,
};

export type SkillMode = "comfort" | "peak" | "consistency" | "accuracy";

export function skillForAxis(
  skill: SevenKSkillProfile,
  axis: SkillAxis | null | undefined,
  mode: SkillMode = "comfort",
): number {
  if (mode === "peak") {
    if (!axis || axis === "overall") return skill.peakOverall;
    if (axis === "rc") return skill.peakRc;
    if (axis === "fln") return skill.peakFln;
    return skill.peakLn;
  }
  if (mode === "accuracy") {
    if (!axis || axis === "overall") return skill.accuracyOverall;
    if (axis === "rc") return skill.accuracyRc;
    if (axis === "fln") return skill.accuracyFln;
    return skill.accuracyLn;
  }
  if (mode === "consistency") {
    if (!axis || axis === "overall") return skill.consistencyOverall;
    if (axis === "rc") return skill.consistencyRc;
    if (axis === "fln") return skill.consistencyFln;
    return skill.consistencyLn;
  }
  if (!axis || axis === "overall") return skill.overall;
  if (axis === "rc") return skill.rc;
  if (axis === "fln") return skill.fln;
  return skill.ln;
}

/** Weaker of RC/LN/FLN comfort skills (ties prefer fewer sample plays). */
export function weakestAxis(skill: SevenKSkillProfile): MapAxis {
  const candidates: Array<{ axis: MapAxis; value: number; plays: number }> = (
    [
      {
        axis: "rc" as const,
        value: skill.rc,
        plays: skill.rcPlays,
      },
      {
        axis: "ln" as const,
        value: skill.ln,
        plays: skill.lnPlays,
      },
      {
        axis: "fln" as const,
        value: skill.fln,
        plays: skill.flnPlays,
      },
    ] satisfies Array<{ axis: MapAxis; value: number; plays: number }>
  ).filter((c) => c.value > 0);

  if (candidates.length === 0) return "rc";

  candidates.sort((a, b) => {
    if (Math.abs(a.value - b.value) < 0.05) return a.plays - b.plays;
    return a.value - b.value;
  });
  return candidates[0]!.axis;
}

/** Strongest comfort axis (for skillset default). */
export function strongestAxis(skill: SevenKSkillProfile): MapAxis {
  const candidates: Array<{ axis: MapAxis; value: number }> = [
    { axis: "rc", value: skill.rc > 0 ? skill.rc : 0 },
    { axis: "ln", value: skill.ln > 0 ? skill.ln : 0 },
    { axis: "fln", value: skill.fln > 0 ? skill.fln : 0 },
  ];
  candidates.sort((a, b) => b.value - a.value);
  return candidates[0]!.value > 0 ? candidates[0]!.axis : "rc";
}
