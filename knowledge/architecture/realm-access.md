---
last_verified: 2026-12
confidence: verified
touches:
  - apps/realm-reader/src/index.ts
  - apps/server/src/shared/realmWriteLock.ts
  - apps/realm-reader/src/backupBeforeWrite.ts
  - apps/realm-reader/schemas/osu-client.schema.json
  - apps/realm-reader/schemas/osu-client.schema.52.json
  - apps/realm-reader/src/schema.ts
  - apps/realm-reader/src/openRealm.ts
  - apps/realm-reader/src/export-schema.ts
  - docs/architecture.md
  - README.md
---

# Realm access

## Purpose

Define how Roxysu reads and (rarely) writes osu!lazer's Realm file.

## Business meaning

`client.realm` is osu!'s store — Roxysu treats it as read-only except for manual **collection write-back** and **online score pull**. Schema stability is not guaranteed; extraction code must tolerate lazer changes.

## Business rules

1. Normal operation: read-only extraction into the local mirror.
2. Only exception: collection write-back to `!Roxysu `-prefixed `BeatmapCollection` rows (manual, gated, backed up).
3. Do not use Realm change listeners — poll/watermark extraction instead (lazer may exclusive-lock the file).
4. Every intentional Realm write takes the shared Realm write lock (`apps/server/src/shared/realmWriteLock.ts`) and holds the reference-counted extraction pause; `client.realm` is backed up after a probe connection and before the write connection opens (`apps/realm-reader/src/backupBeforeWrite.ts`).
5. Realm JS open requires an exact schema version match. Bundled pins are `apps/realm-reader/schemas/osu-client.schema.json` (newest, currently **53**) and `osu-client.schema.52.json`. `openMatchingRealm` opens with the pin that matches the file. It discovers the version read-only, then opens a write connection only with that pin — never a higher `schemaVersion`, which would migrate lazer's Realm. Re-export with `export-schema` when lazer advances past the newest pin, freeze the previous pin as `osu-client.schema.<version>.json`, and ship both. If the file is newer than every pin, extraction sets `sync.schema_outdated` and waits (see live-sync). Schema 53 adds `BeatmapSet.OnlineOffset` only; mappers do not read it.

## Related knowledge

- [vocabulary.md](../vocabulary.md)
- [business/realm-read-only.md](../business/realm-read-only.md)
- [decisions/poll-not-realm-listeners.md](../decisions/poll-not-realm-listeners.md)
- [features/live-sync/index.md](../features/live-sync/index.md)
