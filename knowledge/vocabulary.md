# Domain vocabulary

Canonical terms for Roxysu. Use these exact words in all knowledge documents.
If a concept is missing, add it here before using it elsewhere.

See also: forbidden terms in `.cursor/rules/knowledge-maintainer.mdc`.

---

### Realm

osu!lazer's `client.realm` file. Roxysu reads beatmaps and scores from it. Intentional writes are **collection write-back**, **online score pull**, and **score transfer**.

**Not:** "the database", "osu db", "lazer db"

**See:** [architecture/realm-access.md](architecture/realm-access.md), [business/realm-read-only.md](business/realm-read-only.md)

---

### Local mirror

The shared SQLite file (`apps/server/data.sqlite` by default). Holds extracted Realm beatmaps/scores (raw import tables) plus derived analytics and user-authored rows (collections, settings, mastery, sessions).

**Not:** "cache", "local db", "copy", "database"

**In code:** `@roxysu/db` schema; dual clients `client.bun` / `client.node`

**See:** [architecture/local-mirror.md](architecture/local-mirror.md), [architecture/data-ownership.md](architecture/data-ownership.md)

---

### Hub store

The Hub's separate SQLite file (`hub.sqlite`). Holds shared collections and the hub search index — not the client app's practice mirror.

**Not:** "hub database", "hub cache"

**See:** [architecture/hub-vs-local.md](architecture/hub-vs-local.md), [features/hub/](features/hub/index.md)

---

### Collection

A saved query string representing a dynamic beatmap set. Matches are computed at read time, not stored as a static ID list. Optionally pushed to Realm via **collection write-back** as `!Roxysu {name}`.

**Not:** "playlist", "set", "library"

**See:** [features/smart-collections/](features/smart-collections/index.md)

---

### Realm extraction

Continuous import from Realm into the local mirror's raw import tables (watermark incremental, periodic reconcile, optional full remap). Formerly called "live sync" in UI and code filenames.

**Not:** "sync" alone, "mirror sync"

**In UI:** "Live sync" (Synced / Syncing / Paused / Failed)

**In code:** `apps/realm-reader/src/sync.ts`, setting key `sync.realm_reader_paused`

**See:** [features/live-sync/](features/live-sync/index.md), [flows/realm-extraction-to-ui.md](flows/realm-extraction-to-ui.md)

---

### Collection write-back

Manual push of smart collections from the local mirror into Realm `BeatmapCollection` rows. Requires pausing Realm extraction, backup, and lazer closed.

**Not:** "sync", "upload", "lazer sync"

**In code:** `POST /api/collections/sync-lazer`, `syncCollections.ts`, `packages/collection-sync`

**See:** [business/collection-lazer-sync.md](business/collection-lazer-sync.md), [flows/collection-write-back-to-lazer.md](flows/collection-write-back-to-lazer.md)

---

### Import

One completed Realm extraction cycle recorded in the local mirror's `imports` table. Signals new or changed scores for the analytics pipeline.

**Not:** "sync event", "data update", online score pull, score transfer

**See:** [flows/realm-extraction-to-ui.md](flows/realm-extraction-to-ui.md)

---

### Commit phase

The final short transaction of a Realm extraction cycle that finishes the Import (`success`, watermarks, changed ids) together with orphan deletes and one-shot flags. Streaming batches before it commit on their own.

**Not:** "sync commit", "transaction" alone

**In code:** `commitImport` in `apps/realm-reader/src/importJournal.ts`

**See:** [decisions/extraction-commit-phase.md](decisions/extraction-commit-phase.md)

---

### Online score pull

A manual fetch of one ruleset's ranked personal bests from osu!api, then an optional write of the missing ones into Realm so lazer lists them as local scores.

**Not:** Import, Realm extraction, collection write-back, score transfer

**See:** [flows/online-score-pull.md](flows/online-score-pull.md)

---

### Score transfer

A versioned file of local scores used to add the ones missing from another PC's Realm, so they show in lazer. Add-only. No replays.

**Not:** Import, Online score pull, Realm extraction

**See:** [flows/score-transfer.md](flows/score-transfer.md)

---

### Raw import tables

Local mirror tables written only by realm-reader: `beatmaps`, `scores`, `imports`, mirrored realm collections, and related rows.

**See:** [architecture/data-ownership.md](architecture/data-ownership.md)

---

### Derived tables

Local mirror tables written only by the client app server: sessions, mastery, stats, score_metrics, collections, settings, notes, tags, and the BMS rows `bms_score_details`, `bms_sync_queue`, `bms_table_cache`.

**See:** [architecture/data-ownership.md](architecture/data-ownership.md)

---

### Client app

The offline-capable product on the user's machine: `apps/server` + `apps/realm-reader` (+ optional `apps/desktop` shell). Serves practice analytics on `:4321` with no user auth.

**Not:** "local app", "local server", "local" alone

**See:** [architecture/hub-vs-local.md](architecture/hub-vs-local.md), [business/local-no-auth.md](business/local-no-auth.md)

---

### Hub

Separate networked process (`apps/hub`, `:4322`) for sharing collections and maintaining the hub search index. Uses osu! OAuth JWT.

**Not:** "online service" alone, "remote server" when meaning Hub specifically

**See:** [features/hub/](features/hub/index.md)

---

### Hub search index

Admin-managed pre-warmed beatmapset results in the Hub store. Each `search_cache` row is a **base prime** (`mode`, `status`, `key`, `sort`). Beatmapset stubs live in `search_index_sets` / `search_index_diffs` (legacy `beatmapset_ids` JSON is migrated on boot). Public `GET /search` looks up by base identity, applies secondary filters in SQL, and returns a page. `GET /search/all` dumps matching ids (or compact stubs) for count / download-all. Miss is empty — no live Hinamizawa proxy. Used by the download page — not part of the client app mirror.

**Not:** "search cache", "cache" alone

**In code:** `search_cache`, `search_index_sets`, `search_index_diffs`, hub admin routes, `apps/hub/src/services/searchIndex.ts`

**See:** [features/hub/](features/hub/index.md), [decisions/hub-search-base-index.md](decisions/hub-search-base-index.md)

---

### Hub calc bundle

Admin-published, version-keyed shared precomputes for Rework dan (`mania-difficulty`) and dominant skill (`mania-skill-v1`). Stored in the Hub store (`calc_bundles` / `calc_bundle_entries`), keyed by Roxysu product version. Dev clients pull the bundle matching their app version and gap-fill the local mirror by beatmap content hash; packaged installs apply the **Calc bundle file** shipped with the release instead and never call the Hub at boot — on a version bump they replace rows the file contains, drop bundle-algorithm rows it does not (`dropCalcBundleLeftovers`), and auto-start the missing rework backfill when rows were dropped.

**Not:** "cache", "job cache", "search cache", "calc cache"

**In code:** `packages/db/src/hub/schema.ts:calcBundles`, `apps/hub/src/services/calcBundles.ts`, `apps/server/src/map-analysis/calcBundle.ts:dropCalcBundleLeftovers`

**See:** [features/hub/](features/hub/index.md), [decisions/hub-calc-bundle-version.md](decisions/hub-calc-bundle-version.md), [flows/hub-calc-bundle-pull.md](flows/hub-calc-bundle-pull.md)

---

### Calc bundle file

The release-time artifact of a **Hub calc bundle**: one gzipped NDJSON file generated by the admin from `exportCalcBundleEntries()`, whose header line names the Roxysu product version, followed by one line per entry carrying only the columns the boot apply writes (no `onlineBeatmapId`, no null columns). Placed at `apps/desktop/pack/calc-bundle.ndjson.gz` before packing; staged into `resources/` by electron-builder `afterPack` or the Nix install phase. Packaged installs read it at boot and never pull the Hub; dev runs keep the Hub pull path. A packaged boot that applies it defines the full formula authority for those algorithms on its version: covered hashes are replaced, uncovered ones are dropped and recomputed.

**Not:** "cache file", "bundle cache", part of the Hub store

**In code:** `apps/server/src/map-analysis/calcBundleFile.ts`, `apps/server/src/map-analysis/calcBundle.ts:buildCalcBundleFileBytes()`, `apps/server/src/routes/settings.ts:GET /settings/calc-bundle/export-file`, `apps/desktop/scripts/after-pack.mjs`, `nix/package.nix`

**See:** [features/hub/](features/hub/index.md), [decisions/hub-calc-bundle-version.md](decisions/hub-calc-bundle-version.md), [flows/hub-calc-bundle-pull.md](flows/hub-calc-bundle-pull.md)

---

### Hub tag

One canonical lowercase label from `HUB_TAGS_BY_MODE` / `VALID_TAGS` that a shared collection carries. Every tag belongs to a primary gamemode and is grouped under a category (Keys / Skill / Style / Difficulty) for the picker. Mania skill tags reuse the **dominant skill** vocabulary (`speed`, `jack`, `coordination`, `technical`, `release`). Retired Interlude tags stay valid in `LEGACY_HUB_TAGS` so pre-switch shared collections keep validating, but are no longer offered in the picker.

**Not:** "label", "category", "pattern name" when meaning a tag

**In code:** `packages/db/src/hub/tags.ts:HUB_TAG_GROUPS_BY_MODE` (re-exported by `@roxysu/db/hub`). The Community picker imports that module; it does not keep a second copy.

**See:** [features/hub/](features/hub/index.md)

---

### BMS

The osu!lazer BMS ruleset (`ruleset_short_name = bms`). Roxysu keeps the raw score from Realm extraction and derives EX score, judgements, variant, gauge, DJ grade, and combo lamp on the client app. Clear lamps stay unknown. Community copies are Hub scores with trust `community_submitted`.

**Not:** mania, a second Realm extraction path

**In code:** `packages/db/src/bmsInterpret.ts`, `bms_score_details`, `apps/hub/src/services/bms.ts`

**See:** [features/bms/](features/bms/index.md)

---

### BMS variant

The sorted set of BMS partitioning mods (`HS`, `AS`, `CN`, `HT`, `DT`, `2P`, `L1`, `L2`, `L3`). No partitioning mods means variant id `standard`. Gauge mods are not part of the variant.

**Not:** a single scratch flag, a clear lamp

**See:** [features/bms/](features/bms/index.md)

---

### Collection match count store

Derived count of how many beatmaps match each collection query. Refreshed when collections or the library change.

**Not:** "match cache", "cache" alone

**In code:** `collectionMatchCache.ts`

**See:** [flows/create-collection.md](flows/create-collection.md)

---

### Dan ratings store

Persisted mania difficulty estimates in `beatmap_dan_ratings`. Product rows use **rework dan** (`algorithm = 'mania-difficulty'`) via `dan:` / `rework:` / `reworkstars:`. Nommod (rate 1.0, no chart conversion) estimates only. Migration `0031_drop_sunny_daniel_ratings` removed legacy Sunny/Daniel estimator rows; those algorithms are not active.

**Not:** "dan cache", "cache" alone, "Sunny dan ratings store"

**In code:** `beatmap_dan_ratings`, `reworkDanJob.ts`

**See:** [features/rework-dan-recommendations/](features/rework-dan-recommendations/index.md)

---

### Mania difficulty port

Workspace package that maintains a TypeScript port of the WIP osu!mania difficulty rework (`loleur362/osu` branch `mania-difficulty`). Upstream C# is the source of truth; `generated/` is a deterministic Roslyn build artifact. Runtime needs no .NET. Distinct from Rating Lab’s C# `mania-rating-calc` binaries (kept for PP/compare). Sole product mania difficulty estimator.

**Not:** import Realm star rating, Rating Lab experiment version alone, Sunny/Daniel (removed)

**In code:** `packages/mania-difficulty`, `upstream/revision.json`

**See:** `packages/mania-difficulty/README.md`, `packages/mania-difficulty/docs/dependency-report.md`

---

### Rework dan

Dan tier derived from the **mania difficulty port** star rating. Tiers are floor-based and user-editable in `packages/mania-difficulty/dans.json`; each tier spans from its floor to the next floor and is labelled with its bare name. The `--` / `++` rows are the split — labels do not append `low` / `mid` / `high`. Sub-levels (`Regular 7+`, `Regular 7++`, …) carry an `id` naming the base tier they belong to. A last tier without `ceiling` is an open-ended sentinel labelled with its bare name. Tier rows may declare `aliases` so a spelled name or symbol (`Gamma`, `γ`) searches the tier group; `dan:` and `rework:` resolve aliases via `expandReworkDanMatch()`. Spelled names intentionally differ per key mode — 7K groups use the community names (`Azimuth`, `Zenith`, `Aeternium`) while 4K uses the Greek spellings (`Zeta`), so only the shared symbol spans both modes. Stored as estimator id `mania-difficulty` in the **Dan ratings store**. `dan:`, `rework:`, and `reworkstars:` query fields and the `rework` rating display mode read it.

**Not:** osu! star rating, "the new algo" in knowledge documents, Sunny dan, Daniel

**In code:** `packages/mania-difficulty/dans.json`, `reworkDanLabel()`, `apps/server/src/map-analysis/computeReworkDan.ts`

**See:** [features/rework-dan-recommendations/](features/rework-dan-recommendations/index.md)

---

### Dominant skill

The one **mania difficulty port** skill a chart leans on hardest (`speed`, `jack`, `coordination`, `technical`, `release`). Stored as `dominant_pattern` on the pattern algorithm `mania-skill-v1`. The runner-up becomes the secondary skill when it reaches 85% of the top skill; confidence is the gap between them. `pattern:speed` and `pattern:jack` match this label. Family names such as jumpstream match **chart shape** instead.

**Not:** pattern, pattern label, style tag, skillset (recommendation axis), chart shape

**In code:** `packages/mania-difficulty/src/skills.ts`, `skillProfile()`, `packages/mania-pattern-analysis/src/skillAnalysis.ts`

**See:** [features/rework-dan-recommendations/](features/rework-dan-recommendations/index.md)

---

### Chart shape

The column pattern a mania chart is built from (`stream`, `trill`, `jumptrill`, `jumpstream`, `handstream`, `chordjack`, `chordstream`, `bracket`, `anchor`, `shield`, `tech`), counted on the mania difficulty port's row graph during the same pass as star rating. Family validity is per key count (`shapesForKeyCount`): jumpstream and handstream are 4K terms (a stream mixing in jumps/hands), bracket and chordstream belong to non-4K keymodes — outside 4K chordstream names 3+ note chords, so a 7K double beside a single stays unlabeled. Stream, trill, jumptrill, chordjack, anchor, shield, and tech exist on every key count. Anchor (one column planted across consecutive rows at a similar snap) and shield (a note immediately before a hold, or immediately after a release, in the same column) are counted beside the walk and promoted only when they are what the chart is built from; the walk's family becomes the secondary shape. Tech is the residual: at least three walk families present, none leading. A one-column jack run is an anchor, not an empty shape. Stored as `shape_pattern` / `secondary_shape` on the `mania-skill-v1` row. An empty `shape_pattern` means the walk ran and no family led. Null means the row has not been classified yet. `pattern:jumpstream` matches it (only 4K rows after the relabel). `pattern:delay` is the 7K name for `stream`. `pattern:jack` stays the jack **dominant skill**. `pattern:technical` is the technical skill; `pattern:tech` is the tech chart shape. Pattern job starts and calc-bundle applies first null illegal labels (`nullIllegalShapeLabels`) so the missing-shape refill rewrites them. New families appear on maps computed after this walk; a pattern recompute is what fills them on an existing library.

**Not:** dominant skill, Interlude recogniser, skillset

**In code:** `packages/mania-difficulty/src/shape.ts` (`shapesForKeyCount`), `packages/mania-difficulty/src/adapters/hitObject.ts`, `chartShapeWalk()`, `apps/server/src/map-analysis/computePatternAnalysis.ts:nullIllegalShapeLabels`, `beatmap_pattern_analysis.shape_pattern`

**See:** [features/rework-dan-recommendations/](features/rework-dan-recommendations/index.md), [features/practice-library/](features/practice-library/index.md)

---

### Axis thresholds

User-configurable `ln_ratio` boundaries that classify mania maps as Rice, LN, or FLN for recommendations, skill axes, stats mix, and `axis:` filters. Defaults: LN starts at 20%, FLN at 80%. Distinct from the fixed 20% used for Rework dan RC vs LN **label table** selection.

**Not:** "LN percent setting" alone, rework label-table threshold alone

**In code:** `recommend.ln_ratio_threshold`, `recommend.fln_ratio_threshold`, `axisThresholds.ts`, `classifyMapAxis`

**See:** [features/mastery-settings/](features/mastery-settings/index.md), [features/rework-dan-recommendations/](features/rework-dan-recommendations/index.md)

---

### Dan difficulty variants

Persisted mod-aware mania difficulty estimates in `beatmap_dan_rating_variants`: one row per (beatmap, estimator, playback rate quantized to 2 decimals, full-LN Invert conversion) actually played. Product rows use `mania-difficulty` only; Invert/Hold Off conversions apply before rating. Computed by the dan variant background job after imports — never on request paths (single-map reads may compute ephemerally without persisting). NM plays stay in the Dan ratings store.

**Not:** "mod cache", "variant cache", part of the Dan ratings store

**In code:** `beatmap_dan_rating_variants`, `computeDanVariants.ts`, `danVariantJob.ts`, `resolveDanVariant()` (`packages/mania-judge`)

**See:** [features/rework-dan-recommendations/](features/rework-dan-recommendations/index.md), [flows/rework-backfill-to-recommend.md](flows/rework-backfill-to-recommend.md)

---

### Practice library

The searchable catalog of played beatmaps (practice cards). Filtered via the query language.

**In UI:** Beatmaps. The route stays `/practice`.

**Not:** "library data", "beatmap list" when meaning this product surface. Not the Settings tab named Practice.

**See:** [features/practice-library/](features/practice-library/index.md)

---

### Session

A contiguous group of scores in the local mirror, split when inactivity exceeds 30 minutes. Has a persisted **display name** for UI (not the numeric row id).

**Not:** "play group", "session id" when meaning the display label

**In code:** `sessions` table, `apps/server/src/analytics/session.ts`

**See:** [features/sessions/](features/sessions/index.md)

---

### Session display name

A stable, generated label for a session row (Mushoku Tensei–themed word combinations). Assigned from `session.id` via `@roxysu/session-names`, unique among other session display names in the local mirror, and stored in `sessions.name`. Always starts with a capital letter.

**Not:** "session title" (unless user-authored rename is added later)

**In code:** `generateSessionName()`, `packages/session-names/src/terms.json`

**See:** [features/sessions/](features/sessions/index.md)

---

### Query language

Shared DSL for practice search, collections, and global search. One parser/compiler/SQL path.

**In code:** `apps/server/src/query-language/`

**See:** [features/practice-library/](features/practice-library/index.md)

---

### Taiko playfield

The visual layer that draws don/kat notes, drumrolls, swells, and the receptor
for **taiko** (`rulesetShortName` `taiko`, Mode `1`). Scroll speed is a user skin
setting, not BPM/SV.

**Not:** "taiko notefield", converted Mode 0 maps played as taiko

**In code:** `TaikoPlayfield`, `paintTaikoPlayfield`, `roxysu:taiko-skin`

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Catch playfield

The visual layer that draws fruits, droplets, bananas, and the catcher for
**catch** (`rulesetShortName` `fruits`, Mode `2`). Playfield is 512×384 like
standard. UI label is Catch; aliases `ctb` / `catch` exist only at filter edges.
Default catcher is a procedural plate; an **Imported catch skin** may supply
legacy fruit/catcher sprites.

**Not:** "ctb preview" as a separate product surface, converted Mode 0 maps played as catch

**In code:** `CatchPlayfield`, `paintCatchPlayfield`, `roxysu:catch-skin`

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Imported mania skin

A user-provided osu! legacy skin (`.osk` or a folder with `skin.ini`) applied to
the mania notefield for beatmap preview and score rewatch. Sprites live in
IndexedDB (`roxysu-mania-skin`); per-keymode layout metadata lives on the
preview skin store. May be sourced from a browser file picker/drop or from a
**Realm skin** archive.

**Not:** the procedural PreviewSkin editor (colors / shapes), lazer-native skins,
**Imported standard skin**, **Imported catch skin**, taiko skins, Realm skin
rows before import

**In code:** `maniaSkinImport.ts`, `osuSkinIni.ts`, `roxysu:preview-skin` `imported`

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Imported standard skin

A user-provided osu! legacy skin (`.osk` or folder with `skin.ini`) applied to
the **standard** playfield for beatmap preview, score rewatch, embed, and replay
video export. Sprites (hitcircle, approach, slider ball, follow points, cursor,
combo digits, judgments, …) and hitsound samples (`std:hs:*`) live in IndexedDB
(`roxysu-std-skin`); metadata and `[Colours]` (Combo2-first cycle, slider /
spinner colours) plus `LayeredHitSounds` live on `roxysu:std-skin` (`imported`).
While imported, skin combo colours override beatmap ComboN. Missing sprites fall
back to procedural drawing; discrete skin hitsounds play from the preview/rewatch
clock. Same `.osk` can also feed an **Imported mania skin** or **Imported catch
skin**.

**Not:** procedural-only `StdSkin` colours, lazer-native skins, **Imported mania
skin**, **Imported catch skin**, taiko skins

**In code:** `stdSkinImport.ts`, `stdHitsoundPlayer.ts`, `osuSkinIni.ts`
`[Colours]` / `skinComboCycle`, `paintStdPlayfield` `sprites`, `roxysu:std-skin`
`imported`

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Imported catch skin

A user-provided osu! legacy skin (`.osk` or folder with `skin.ini`) applied to
the **Catch playfield** for beatmap preview, score rewatch, embed, and replay
video export. Sprites (`fruit-pear` / grapes / apple / orange + overlays,
`fruit-drop`, `fruit-bananas`, `fruit-catcher-idle|fail|kiai` or
`fruit-ryuuta`, optional `lighting`) live in IndexedDB (`roxysu-catch-skin`,
keys `catch:*`); metadata, combo colours, and `[CatchTheBeat]` HyperDash /
HyperDashFruit / HyperDashAfterImage live on `roxysu:catch-skin` (`imported`).
Missing sprites fall back to procedural fruit/droplet/banana drawing and a
procedural plate catcher.

**Not:** procedural-only `CatchSkin` colours, lazer-native skins, **Imported
mania skin**, **Imported standard skin**, taiko skins

**In code:** `catchSkinImport.ts`, `osuSkinIni.ts` `[CatchTheBeat]`,
`paintCatchPlayfield` `sprites`, `roxysu:catch-skin` `imported`

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Realm skin

A skin tracked in osu!lazer's Realm `Skin` class, with named files resolved through
the hashed `files/` store. Roxysu extracts metadata + file hashes into the local
mirror (`realm_skins` / `realm_skin_files`) so the client can import legacy skins
(`skin.ini`) into an **Imported mania skin** or **Imported standard skin**
without a browser file picker.

**Not:** Imported mania/standard skin (browser IndexedDB), `Skins/` folder
scanning, procedural PreviewSkin / StdSkin

**In code:** Realm class `Skin`; `syncRealmSkins.ts`; `GET /api/skins`

A Realm skin is also a **Fusion donor** (raw file map via `GET /api/skins/:id/archive`).

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Skin fusion

Exporting ONE `.osk` composed from several **Fusion donors**, each supplying the
assets and layout of chosen ruleset slots (osu!standard, taiko, catch, BMS, each
mania key count). Delivery is a download only; **Realm** is never written.

**Not:** "skin import", "skin merge", **Imported mania skin** (browser store)

**In code:** `apps/server/src/shared/skinFusion/`, `SkinFusionEditor.tsx`

**See:** [features/skin-fusion/](features/skin-fusion/index.md)

---

### Fusion donor

A skin used as a source in **Skin fusion**: a **Realm skin**, a dropped `.osk` /
`.zip`, or a folder, kept as its raw file map plus parsed `skin.ini` and **Layout
JSON**.

**Not:** "source skin" in UI copy only, **Imported mania skin**

**In code:** `SkinDonor`, `buildDonor()` in `skinFusion/plan.ts`

**See:** [features/skin-fusion/](features/skin-fusion/index.md)

---

### Layout JSON

osu!lazer's skin layout files (`MainHUDComponents.json`, `Playfield.json`,
`SongSelect.json`, plus `skininfo.json`). `DrawableInfo` is keyed per ruleset
(`global`, `osu`, `taiko`, `fruits`, `mania`, `bms`); sprite components name
files via `sprite_name`.

**Not:** `skin.ini`

**In code:** `skinFusion/layout.ts`

**See:** [features/skin-fusion/](features/skin-fusion/index.md)

---

### Score rewatch

Client-app playback of a stored score's replay frames and judgments against the
beatmap chart and audio (mania notefield, standard playfield, Taiko playfield, or
Catch playfield).

**Not:** "replay preview" alone, "video export", live **Play** mode in the modal

**In code:** `ScoreReplayModal`, `GET /api/scores/:id/replay`

**See:** [features/preview-replay/](features/preview-replay/index.md)

---

### Replay video export

Browser-side encode of a score rewatch into an MP4 (playfield + beatmap audio)
using mediabunny / WebCodecs. Supports mania, standard, taiko, and catch.
Runs offline in the client app; does not upload.

**Not:** "screen record", "replay render" on the server, "export" alone

**In code:** `apps/server/public/lib/replayVideoExport.ts`

**See:** [features/replay-video-export/](features/replay-video-export/index.md)

---

### Map marathon

A user-built mania chart made by concatenating several same-key-count maps from the practice library, with a configurable silence gap and a grid collage of their backgrounds, then imported into lazer as one `.osz`.

**Not:** Dan ratings store rows, a Collection, a playlist of separate maps

**In code:** `fuseManiaCharts`, `/marathon`, `POST /api/marathon/sources`, `POST /api/marathon/open-in-osu`

**See:** [features/map-marathon/](features/map-marathon/index.md)

---

### In-game overlay

Standalone Wayland host (`apps/overlay-rs`) that draws the `/overlay` HUD page
above fullscreen osu!lazer via wlr-layer-shell (overlay layer, always
click-through). Follow-focus uses `zwlr_foreign_toplevel_manager_v1` or, on
KWin, read-only Plasma window management. Data comes exclusively from
client-app HTTP (`GET /api/overlay`).

**Not:** the `/overlay` page alone (the OBS browser-source HUD), **Now selected**

**In code:** `apps/overlay-rs/` (binary `roxysu-overlay-rs`, packaged as `roxysu-overlay`)

**See:** [features/in-game-overlay/](features/in-game-overlay/index.md)

---

### Overlay profile

A named, saved layout for the `/overlay` HUD page: render size (width/height),
background mode (`solid`/`clear`), and positioned **Overlay elements**.
Persisted in the Settings HTTP store (`settings` key `overlay.profiles`, JSON
array) so every consumer — OBS browser source, Wayland host, browser tabs —
resolves the same layout. Selected via `#/overlay?profile=<id or name>`;
omitted → legacy single score-list rendering.

**Not:** the `/overlay` page itself, an **Overlay element**, a Now selected
layout (that one is page-local localStorage)

**In code:** `OverlayProfile`, `apps/server/src/overlay/profiles.ts`,
`apps/server/public/features/overlay-editor/`

**See:** [features/overlay-editor/](features/overlay-editor/index.md)

---

### Overlay element

One placed widget inside an Overlay profile, with canvas position (x/y), scale,
per-type options (score-list limit, preview height), and an optional **Overlay
trigger**. Extended set: `scoreList`, `identity`, `difficulty`, `livePlay`,
`preview`, `analysis`, `sessionStats`, `personalStats`, `density`. Unknown
types are dropped by server-side sanitization.

**Not:** a Now selected widget (localStorage-backed, order-only)

**In code:** `OverlayElementInstance`, `OVERLAY_ELEMENT_DEFS`
(`profileModel.ts`), renderers in `features/overlay/OverlayElements.tsx`

**See:** [features/overlay-editor/](features/overlay-editor/index.md)

---

### Overlay trigger

A simple per-element visibility condition evaluated client-side against the
**tosu live** snapshot (`play.active`, `status`, `connected`; op `is`/`isNot`;
action `hide`/`show`/`fade`). No nesting or AND/OR composition. Triggers gate
rendering only — never data fetching. A missing tosu snapshot leaves elements
visible.

**Not:** a rule engine, collection query

**In code:** `OverlayTrigger`, `elementTriggerState()` in `profileModel.ts`

**See:** [features/overlay-editor/](features/overlay-editor/index.md)

---

### Tosu counter

A static overlay page served by **tosu** from its `static/` directory,
connecting to tosu's own WebSocket/HTTP endpoints (`/websocket/v2`,
`/files/beatmap/file`). Roxysu's counter shows the mania notefield standalone —
no client app required.

**Not:** the **tosu live** adapter (client-app process), **In-game overlay**
(Wayland host), OBS `/overlay` page

**In code:** `apps/tosu-counter/`

**See:** [features/tosu-counter/](features/tosu-counter/index.md)

---

### Roxysu Play

Experimental native desktop shell for Roxysu UI experiments, built with
**GPUIX** (React reconciler → Zed's GPUI). Renders via Metal / DirectX /
Vulkan — no Electron and no web view. Lives in `apps/play`; not part of the
client app process model yet. An isolated Rune feasibility prototype lives in
`apps/play-rune` and does not replace the GPUIX shell.

**Not:** `apps/desktop` (Electron shell), client app React UI in `apps/server/public`,
**In-game overlay** (`apps/overlay-rs`)

**In code:** `apps/play/`, `@gpuix/react`; prototype `apps/play-rune/`

**See:** [features/roxysu-play/](features/roxysu-play/index.md), `docs/rune-migration/`

---

### Now selected

Client-app page that displays the in-game selected beatmap from **tosu live**, with optional embedded beatmap preview and mania pattern detail (chart shape, density over time). Supports a Focus layout for a second monitor.

**Not:** Current session compact panel alone, OBS `/overlay`, score rewatch

**In code:** `apps/server/public/features/now-selected/`, `GET /api/tosu/live`, `GET /api/tosu/live/analysis`

**See:** [features/now-selected/](features/now-selected/index.md), [features/tosu-live/](features/tosu-live/index.md)

---

## Forbidden terms (quick reference)

| Avoid alone | Use instead |
|---|---|
| database | `Realm`, `local mirror`, or `Hub store` |
| service | `HTTP handler`, `domain service`, `repository`, or the specific module |
| sync | `Realm extraction`, `collection write-back`, `hub pull`, or name the direction |
| data | `beatmap`, `score`, `collection`, `import`, etc. |
| update | `edit` (user), `persist` (store write), `refresh` (background recompute) |
| cache | name the specific store (see above) or `local mirror` if persistent |
| local | `client app`, `offline`, or `local mirror` depending on meaning |
