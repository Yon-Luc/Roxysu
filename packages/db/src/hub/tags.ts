/** Hub collection tag taxonomy. No schema imports — the Community picker uses this too. */

/** Primary gamemode tags shown in the hub filter row. */
export const HUB_MODE_TAGS = ["mania", "std", "ctb", "taiko"] as const;
export type HubModeTag = (typeof HUB_MODE_TAGS)[number];

/**
 * Secondary tags per primary mode, grouped under category labels for the
 * picker UI. Mode tags themselves are also valid collection tags.
 */
export const HUB_TAG_GROUPS_BY_MODE = {
  mania: [
    { label: "Keys", tags: ["4k", "5k", "6k", "7k", "8k"] },
    {
      label: "Skill",
      tags: ["speed", "jack", "coordination", "technical", "release"],
    },
    { label: "Style", tags: ["ln", "rice", "hybrid", "sv"] },
    { label: "Difficulty", tags: ["stamina", "dan", "beginner"] },
  ],
  std: [
    {
      label: "Pattern",
      tags: ["aim", "jump", "stream", "alt", "burst", "speed", "stamina"],
    },
    { label: "Style", tags: ["tech", "reading"] },
    { label: "Level", tags: ["beginner"] },
  ],
  ctb: [
    {
      label: "Pattern",
      tags: ["jump", "stream", "hyperdash", "stamina", "speed"],
    },
    { label: "Style", tags: ["tech", "anti-flow"] },
    { label: "Level", tags: ["beginner"] },
  ],
  taiko: [
    { label: "Pattern", tags: ["stream", "stamina", "speed"] },
    { label: "Style", tags: ["tech", "gimmick"] },
    { label: "Level", tags: ["beginner"] },
  ],
} as const satisfies Record<
  HubModeTag,
  readonly { label: string; tags: readonly string[] }[]
>;

/** Flat secondary tags per mode (derived from the grouped structure). */
export const HUB_TAGS_BY_MODE = {
  mania: HUB_TAG_GROUPS_BY_MODE.mania.flatMap((g) => g.tags),
  std: HUB_TAG_GROUPS_BY_MODE.std.flatMap((g) => g.tags),
  ctb: HUB_TAG_GROUPS_BY_MODE.ctb.flatMap((g) => g.tags),
  taiko: HUB_TAG_GROUPS_BY_MODE.taiko.flatMap((g) => g.tags),
} as const satisfies Record<HubModeTag, readonly string[]>;

/**
 * Retired mania pattern tags. Kept valid so shared collections created before
 * the dominant-skill switch keep validating; no longer offered in the picker.
 */
export const LEGACY_HUB_TAGS = [
  "minijack",
  "longjack",
  "chordjack",
  "jumpstream",
  "handstream",
  "chordstream",
  "stream",
  "delay",
  "bracket",
  "tech",
] as const;

export const VALID_TAGS = [
  ...HUB_MODE_TAGS,
  "multi-mode",
  ...HUB_TAGS_BY_MODE.mania,
  ...HUB_TAGS_BY_MODE.std,
  ...HUB_TAGS_BY_MODE.ctb,
  ...HUB_TAGS_BY_MODE.taiko,
  ...LEGACY_HUB_TAGS,
] as const;

export type Tag = (typeof VALID_TAGS)[number];

export function isValidHubTag(tag: string): tag is Tag {
  return (VALID_TAGS as readonly string[]).includes(tag);
}
