import Realm from "realm";
import {
  loadKnownOsuSchemas,
  type ExportedRealmSchema,
} from "./schema";
import {
  SchemaVersionMismatchError,
  toSchemaVersionMismatchError,
} from "./schemaMismatch";

function openWith(
  realmPath: string,
  exported: ExportedRealmSchema,
  readOnly: boolean,
): Realm {
  return new Realm({
    path: realmPath,
    schema: exported.schema,
    schemaVersion: exported.schemaVersion,
    readOnly,
  });
}

/**
 * Open `client.realm` with the bundled pin that matches the file.
 *
 * Version discovery is always read-only. A writable open is issued only after
 * a pin has already opened the file, so a newer pin is never passed to a
 * write connection (that would migrate lazer's Realm).
 *
 * A file newer or older than every bundled pin throws
 * `SchemaVersionMismatchError` with `expected` set to the newest pin.
 */
export function openMatchingRealm(
  realmPath: string,
  options: { readOnly: boolean },
): Realm {
  const known = loadKnownOsuSchemas();
  const newest = known[0];
  if (!newest) {
    throw new Error("No bundled osu!lazer schema pins");
  }

  const matched = matchSchema(realmPath, known, newest);
  if (options.readOnly) return matched.realm;
  matched.realm.close();
  return openWith(realmPath, matched.schema, false);
}

function matchSchema(
  realmPath: string,
  known: ExportedRealmSchema[],
  newest: ExportedRealmSchema,
): { realm: Realm; schema: ExportedRealmSchema } {
  try {
    return { realm: openWith(realmPath, newest, true), schema: newest };
  } catch (err) {
    const mismatch = toSchemaVersionMismatchError(err);
    if (!mismatch) throw err;
    const found = known.find((s) => s.schemaVersion === mismatch.actual);
    if (!found) {
      throw new SchemaVersionMismatchError(newest.schemaVersion, mismatch.actual);
    }
    try {
      return { realm: openWith(realmPath, found, true), schema: found };
    } catch (retryErr) {
      const retryMismatch = toSchemaVersionMismatchError(retryErr);
      if (retryMismatch) {
        throw new SchemaVersionMismatchError(
          newest.schemaVersion,
          retryMismatch.actual,
        );
      }
      throw retryErr;
    }
  }
}
