
import type { Db } from "@roxysu/db/types";
import { skillForAxis } from "./sevenKSkill";
import { calculateMapMatch, mapMatchesAxis } from "./mapMatch";
import {
  buildBaseKeymodeFilter,
  loadCandidates,
  type CandidateRow,
  type QueryRelations,
} from "./candidates";
import {
  DEFAULT_AXIS_THRESHOLDS,
  type AxisThresholds,
} from "./axisThresholds";
import type { SevenKSkillProfile, SkillAxis } from "./types";

export function pickCandidatesInRange(
  db: Db,
  skill: SevenKSkillProfile,
  opts: {
    targetRatio: number;
    tolerance: number;
    axis: "rc" | "ln" | "fln" | null;
    overlaySql: string | null;
    overlayParams: unknown[];
    overlayRelations?: QueryRelations;
    excludeIds: string[];
    pool: number;
    keyCount: number;
    skillMode?: "comfort" | "peak" | "consistency" | "accuracy";
    axisThresholds?: AxisThresholds;
  },
): { rows: CandidateRow[]; matches: ReturnType<typeof calculateMapMatch>[] } {
  const skillMode = opts.skillMode ?? "comfort";
  const thresholds = opts.axisThresholds ?? DEFAULT_AXIS_THRESHOLDS;
  const playerSkill = skillForAxis(
    skill,
    opts.axis ?? "overall",
    skillMode,
  );
  if (playerSkill <= 0) return { rows: [], matches: [] };

  const targetRework = playerSkill * opts.targetRatio;
  const minRework = Math.max(0, targetRework * (1 - opts.tolerance));
  const maxRework = targetRework * (1 + opts.tolerance);

  const filter = buildBaseKeymodeFilter(
    minRework,
    maxRework,
    opts.axis,
    opts.overlaySql,
    opts.overlayParams,
    opts.keyCount,
    thresholds,
  );

  const rows = loadCandidates(
    db,
    filter.sql,
    filter.params,
    opts.excludeIds,
    opts.pool,
    opts.overlayRelations,
  );

  const minRatio = opts.targetRatio - opts.tolerance;
  const maxRatio = opts.targetRatio + opts.tolerance;
  const targetSkillset: SkillAxis | null = opts.axis;

  const paired: Array<{
    row: CandidateRow;
    match: ReturnType<typeof calculateMapMatch>;
  }> = [];

  for (const row of rows) {
    if (row.reworkStar == null || row.reworkStar <= 0) continue;
    if (opts.axis && !mapMatchesAxis(row.lnRatio, opts.axis, thresholds))
      continue;

    const match = calculateMapMatch(
      {
        id: row.id,
        reworkStar: row.reworkStar,
        lnRatio: row.lnRatio,
        bestAccuracy: row.bestAccuracy,
        playCount: row.playCount,
        lastPlayedAt: row.lastPlayedAt,
      },
      skill,
      targetSkillset,
      skillMode,
      thresholds,
    );

    if (
      match.relativeDifficulty >= minRatio &&
      match.relativeDifficulty <= maxRatio
    ) {
      paired.push({ row, match });
    }
  }

  paired.sort(
    (a, b) =>
      Math.abs(a.match.relativeDifficulty - opts.targetRatio) -
      Math.abs(b.match.relativeDifficulty - opts.targetRatio),
  );

  return {
    rows: paired.map((p) => p.row),
    matches: paired.map((p) => p.match),
  };
}

export function axesForFilter(
  axisFilter: "rc" | "ln" | "fln" | null,
): Array<"rc" | "ln" | "fln"> {
  return axisFilter ? [axisFilter] : ["rc", "ln", "fln"];
}
