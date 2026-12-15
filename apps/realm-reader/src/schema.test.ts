import { describe, expect, test } from "bun:test";
import {
  isKnownSchemaVersion,
  loadKnownOsuSchemas,
  newestSchemaVersion,
  schemaForVersion,
} from "./schema";

describe("osu schema pins", () => {
  test("knows 52 and 53, newest is 53", () => {
    const versions = loadKnownOsuSchemas().map((s) => s.schemaVersion);
    expect(versions).toEqual([53, 52]);
    expect(newestSchemaVersion()).toBe(53);
    expect(isKnownSchemaVersion(52)).toBe(true);
    expect(isKnownSchemaVersion(53)).toBe(true);
    expect(isKnownSchemaVersion(51)).toBe(false);
    expect(isKnownSchemaVersion(54)).toBe(false);
    expect(schemaForVersion(51)).toBeNull();
    expect(schemaForVersion(54)).toBeNull();
  });

  test("schema 53 adds BeatmapSet.OnlineOffset and 52 does not", () => {
    const v53 = schemaForVersion(53);
    const v52 = schemaForVersion(52);
    const props = (schema: NonNullable<typeof v53>) =>
      schema.schema.find((s) => s.name === "BeatmapSet")?.properties as
        | Record<string, unknown>
        | undefined;

    expect(props(v53!)?.OnlineOffset).toEqual({
      type: "int",
      optional: false,
      indexed: false,
      mapTo: "OnlineOffset",
    });
    expect(props(v52!)?.OnlineOffset).toBeUndefined();
  });
});
