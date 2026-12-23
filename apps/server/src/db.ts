/** Bun SQLite singleton — bindDb runs on import for route plugins. */
import { eq } from "drizzle-orm";
import { ensureDb } from "@roxysu/db/client.bun";
import { settings } from "@roxysu/db/schema";
import type { Db } from "@roxysu/db/types";
import { bindDb } from "./db-runtime";
import { defaultDbPath } from "./shared/db-path";
import {
  OSU_DATA_PATH_SETTING_KEY,
  setCachedOsuDataOverride,
} from "./shared/osu-paths";
import {
  BEATMAPS_DOWNLOAD_DIR_SETTING_KEY,
  setCachedBeatmapsDownloadOverride,
} from "./mirrors/downloadDir";

const dbPath = defaultDbPath();
export const db = ensureDb(dbPath);
bindDb(db);

export type { Db };

console.log(`[db] using ${dbPath}`);

// Hydrate path override so covers/audio see settings before the first request.
const [pathRow] = await db
  .select()
  .from(settings)
  .where(eq(settings.key, OSU_DATA_PATH_SETTING_KEY))
  .limit(1);
setCachedOsuDataOverride(pathRow?.value ?? null);

const [downloadPathRow] = await db
  .select()
  .from(settings)
  .where(eq(settings.key, BEATMAPS_DOWNLOAD_DIR_SETTING_KEY))
  .limit(1);
setCachedBeatmapsDownloadOverride(downloadPathRow?.value ?? null);
