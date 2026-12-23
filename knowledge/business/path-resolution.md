---
last_verified: 2026-12
confidence: verified
touches:
  - packages/osu-paths
  - apps/server/src/mirrors/downloadDir.ts
  - apps/server/src/routes/settings.ts
  - apps/server/src/db.ts
  - apps/server/src/db.node.ts
  - .env.example
  - README.md
---

# Path resolution

## Business rules

1. Lazer files / `client.realm` path precedence: **environment → Settings → platform default**.

**Status:** verified

2. Beatmaps download folder (`.osz` archives from Download Maps, Community collection save, and map marathon) precedence: **`BEATMAPS_DOWNLOAD_DIR` → Settings (`paths.beatmaps_download`) → `XDG_DOWNLOAD_DIR/beatmaps` → `~/Downloads/beatmaps`**.

**Status:** verified

3. A Settings download-folder override must be an absolute path. A missing directory is created on save. A path that exists as a file is rejected.

**Status:** verified

4. Changing the download folder does not move existing `.osz` files. Pending-download and sent-to-osu tracking files live inside the folder, so leftover archives in the previous folder are no longer tracked after the switch.

**Status:** verified

5. The download folder cannot be changed while a batch download, single-save, or Open in osu! is running.

**Status:** verified

## Important symbols

- `packages/osu-paths/src/index.ts:resolveOsuDataPath()`
- `apps/server/src/mirrors/downloadDir.ts:resolveBeatmapsDownloadDir()`
- `apps/server/src/mirrors/downloadDir.ts:validateBeatmapsDownloadDir()`
- `apps/server/src/routes/settings.ts` — `PATCH /settings` `osuDataPath` / `beatmapsDownloadPath`

## Related knowledge

- [features/mastery-settings/](../features/mastery-settings/index.md)
- [features/download-mirrors/](../features/download-mirrors/index.md)
