/** osu! ruleset short names and the tokens users type for them. */

export const OSU_RULESETS = ["osu", "taiko", "fruits", "mania"] as const;
export type OsuRuleset = (typeof OSU_RULESETS)[number];

/**
 * User tokens for an osu! ruleset. Single letters are the hub and mirror
 * search shorthand (`mode=m`). `bms` is not an osu! ruleset.
 */
export const OSU_RULESET_ALIASES: Record<string, OsuRuleset> = {
  osu: "osu",
  "osu!": "osu",
  standard: "osu",
  std: "osu",
  o: "osu",
  taiko: "taiko",
  t: "taiko",
  fruits: "fruits",
  catch: "fruits",
  ctb: "fruits",
  c: "fruits",
  f: "fruits",
  mania: "mania",
  m: "mania",
};

export function normalizeOsuRuleset(
  raw: string | null | undefined,
): OsuRuleset | null {
  const key = raw?.trim().toLowerCase() ?? "";
  if (!key) return null;
  return OSU_RULESET_ALIASES[key] ?? null;
}

export const SCORE_RULESETS = [...OSU_RULESETS, "bms"] as const;
export type ScoreRuleset = (typeof SCORE_RULESETS)[number];

/** Score-filter aliases: osu! rulesets plus BMS. */
export function normalizeScoreRuleset(
  raw: string | null | undefined,
): ScoreRuleset | null {
  const key = raw?.trim().toLowerCase() ?? "";
  if (key === "bms") return "bms";
  return normalizeOsuRuleset(key);
}
