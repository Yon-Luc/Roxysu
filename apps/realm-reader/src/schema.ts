import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ObjectSchema } from "realm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type ExportedRealmSchema = {
  exportedAt: string;
  realmPath: string;
  schemaVersion: number;
  schema: ObjectSchema[];
};

const NEWEST_SCHEMA_NAME = "osu-client.schema.json";
/** Frozen older pins live beside the newest file: osu-client.schema.52.json */
const PIN_FILE_RE = /^osu-client\.schema\.(\d+)\.json$/;

let cached: ExportedRealmSchema | null = null;
let cachedPath: string | null = null;
let knownCache: { key: string; schemas: ExportedRealmSchema[] } | null = null;

function defaultNewestSchemaPath(): string {
  return path.join(__dirname, "..", "schemas", NEWEST_SCHEMA_NAME);
}

function newestSchemaPath(): string {
  return process.env.ROXYSU_REALM_SCHEMA?.trim() || defaultNewestSchemaPath();
}

export function loadOsuSchema(
  schemaPath = newestSchemaPath(),
): ExportedRealmSchema {
  if (cached && cachedPath === schemaPath) return cached;
  cached = JSON.parse(readFileSync(schemaPath, "utf8")) as ExportedRealmSchema;
  cachedPath = schemaPath;
  return cached;
}

/**
 * Newest pin first, then every `osu-client.schema.<version>.json` beside it.
 * `ROXYSU_REALM_SCHEMA` replaces the newest file but does not hide sibling pins
 * in that directory. A custom single-file override with no siblings stays one pin.
 */
export function loadKnownOsuSchemas(): ExportedRealmSchema[] {
  const primaryPath = newestSchemaPath();
  if (knownCache?.key === primaryPath) return knownCache.schemas;

  const files = new Set<string>([primaryPath]);
  const dir = path.dirname(primaryPath);
  try {
    for (const name of readdirSync(dir)) {
      if (PIN_FILE_RE.test(name)) files.add(path.join(dir, name));
    }
  } catch {
    // Directory missing: the primary path will throw when read.
  }

  const byVersion = new Map<number, ExportedRealmSchema>();
  for (const file of files) {
    if (!existsSync(file)) continue;
    const loaded = loadOsuSchema(file);
    byVersion.set(loaded.schemaVersion, loaded);
  }
  const schemas = [...byVersion.values()].sort(
    (a, b) => b.schemaVersion - a.schemaVersion,
  );
  knownCache = { key: primaryPath, schemas };
  return schemas;
}

export function schemaForVersion(version: number): ExportedRealmSchema | null {
  return loadKnownOsuSchemas().find((s) => s.schemaVersion === version) ?? null;
}

export function newestSchemaVersion(schemaPath?: string): number {
  if (schemaPath) return loadOsuSchema(schemaPath).schemaVersion;
  return loadKnownOsuSchemas()[0]?.schemaVersion ?? loadOsuSchema().schemaVersion;
}

export function isKnownSchemaVersion(version: number): boolean {
  return schemaForVersion(version) != null;
}

export function expectedSchemaVersion(schemaPath?: string): number {
  return newestSchemaVersion(schemaPath);
}
