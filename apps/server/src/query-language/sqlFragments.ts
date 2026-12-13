import { REWORK_ALGORITHM } from "@roxysu/mania-difficulty/algorithm";
import { PATTERN_ALGORITHM } from "@roxysu/mania-pattern-analysis";
import {
  scoresGamemodeSqlLiteral,
  type ScoreGamemodeId,
} from "../analytics/scoreGamemode";
import { scoresUsernameSqlLiteral } from "../analytics/scoreUsername";
import type { QueryRelations } from "./compile";

/** Shared SQL fragments for beatmap list queries using the query-language alias contract. */

export const BEATMAP_SET_JOIN =
  "LEFT JOIN beatmap_sets bs ON bs.id = b.set_id";

export const DAN_RATINGS_JOIN = `LEFT JOIN beatmap_dan_ratings dr_r
    ON dr_r.beatmap_id = b.id AND dr_r.algorithm = '${REWORK_ALGORITHM}'`;

export const PATTERN_JOIN = `LEFT JOIN beatmap_pattern_analysis pa
    ON pa.beatmap_id = b.id AND pa.algorithm = '${PATTERN_ALGORITHM}'`;

export const MASTERY_JOIN = "LEFT JOIN mastery m ON m.beatmap_id = b.id";

export type RelationJoinCtx = {
  usernames: string[] | null;
  gamemode: ScoreGamemodeId | null;
};

export function retryJoin(ctx: RelationJoinCtx): string {
  const userFilterS = scoresUsernameSqlLiteral(ctx.usernames, "s.user_username");
  const modeFilterS = scoresGamemodeSqlLiteral(ctx.gamemode, "s.ruleset_short_name");
  return `
  LEFT JOIN (
    SELECT s.beatmap_id, MAX(sm.retry_index) AS max_retry
    FROM scores s
    JOIN score_metrics sm ON sm.score_id = s.id
    WHERE s.delete_pending = 0 AND s.beatmap_id IS NOT NULL
      ${userFilterS}
      ${modeFilterS}
    GROUP BY s.beatmap_id
  ) rs ON rs.beatmap_id = b.id`;
}

/** Joins named by a compiled filter. Sets are not included; visible-beatmap queries add those. */
export function relationJoins(
  relations: QueryRelations,
  ctx: RelationJoinCtx,
): string {
  return [
    relations.mastery ? MASTERY_JOIN : "",
    relations.retry ? retryJoin(ctx) : "",
    relations.dan ? DAN_RATINGS_JOIN : "",
    relations.pattern ? PATTERN_JOIN : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function unionRelations(
  left: QueryRelations,
  right: QueryRelations,
): QueryRelations {
  return {
    mastery: left.mastery || right.mastery,
    retry: left.retry || right.retry,
    dan: left.dan || right.dan,
    pattern: left.pattern || right.pattern,
  };
}

export function beatmapFilterWhere(filterSql: string): string {
  return `WHERE b.hidden = 0 AND COALESCE(bs.delete_pending, 0) = 0 AND (${filterSql})`;
}
