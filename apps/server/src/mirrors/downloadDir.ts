import path from "node:path";
import os from "node:os";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";

/** Env override for where batch .osz downloads are written. */
export const BEATMAPS_DOWNLOAD_DIR_ENV = "BEATMAPS_DOWNLOAD_DIR";

/** Settings KV key for the beatmaps download folder override. */
export const BEATMAPS_DOWNLOAD_DIR_SETTING_KEY = "paths.beatmaps_download";

export type BeatmapsDownloadPathSource = "env" | "settings" | "default";

export type ResolvedBeatmapsDownloadDir = {
  /** Configured settings override (null when unset / cleared). */
  beatmapsDownloadPath: string | null;
  resolvedBeatmapsDownloadPath: string;
  source: BeatmapsDownloadPathSource;
  exists: boolean;
};

/** In-process cache of the settings override (env still wins at resolve time). */
let cachedOverride: string | null = null;

export function getCachedBeatmapsDownloadOverride(): string | null {
  return cachedOverride;
}

export function setCachedBeatmapsDownloadOverride(
  override: string | null,
): void {
  cachedOverride = override?.trim() ? override.trim() : null;
}

function defaultBeatmapsDownloadDir(
  env: NodeJS.ProcessEnv,
  homedir: () => string,
): string {
  const xdg = env.XDG_DOWNLOAD_DIR?.trim();
  if (xdg) return path.join(xdg, "beatmaps");
  return path.join(homedir(), "Downloads", "beatmaps");
}

/**
 * Default: `~/Downloads/beatmaps` (or `%USERPROFILE%\Downloads\beatmaps` on Windows).
 * Precedence: BEATMAPS_DOWNLOAD_DIR env → settings override → XDG/home default.
 *
 * When `settingsOverride` is omitted, the in-process cache is used so existing
 * no-arg callers pick up Settings without a DB round-trip.
 */
export function resolveBeatmapsDownloadDir(
  env: NodeJS.ProcessEnv = process.env,
  homedir: () => string = () => os.homedir(),
  settingsOverride: string | null | undefined = cachedOverride,
): string {
  const override = env[BEATMAPS_DOWNLOAD_DIR_ENV]?.trim();
  if (override) return path.resolve(override);

  const settings = settingsOverride?.trim();
  if (settings) return path.resolve(settings);

  return defaultBeatmapsDownloadDir(env, homedir);
}

export function buildResolvedBeatmapsDownloadDir(
  settingsOverride: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  homedir: () => string = () => os.homedir(),
): ResolvedBeatmapsDownloadDir {
  const override =
    settingsOverride?.trim() && settingsOverride.trim().length > 0
      ? settingsOverride.trim()
      : null;
  const envOverride = env[BEATMAPS_DOWNLOAD_DIR_ENV]?.trim();
  let source: BeatmapsDownloadPathSource = "default";
  if (envOverride) source = "env";
  else if (override) source = "settings";

  const resolved = resolveBeatmapsDownloadDir(env, homedir, override);
  let exists = false;
  try {
    exists = existsSync(resolved) && statSync(resolved).isDirectory();
  } catch {
    exists = false;
  }
  return {
    beatmapsDownloadPath: override,
    resolvedBeatmapsDownloadPath: resolved,
    source,
    exists,
  };
}

/** Validate a user-supplied download folder before saving. Creates it if missing. */
export function validateBeatmapsDownloadDir(
  raw: string,
): { ok: true; path: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Path cannot be empty" };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, error: "Path must be absolute" };
  }
  const resolved = path.resolve(trimmed);
  try {
    if (existsSync(resolved) && !statSync(resolved).isDirectory()) {
      return { ok: false, error: "Path is not a directory" };
    }
  } catch {
    return { ok: false, error: "Path is not a directory" };
  }
  try {
    mkdirSync(resolved, { recursive: true });
  } catch {
    return { ok: false, error: "Could not create directory" };
  }
  try {
    if (!statSync(resolved).isDirectory()) {
      return { ok: false, error: "Path is not a directory" };
    }
  } catch {
    return { ok: false, error: "Could not create directory" };
  }
  return { ok: true, path: resolved };
}

export function ensureBeatmapsDownloadDir(dir: string = resolveBeatmapsDownloadDir()): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function probeBeatmapsDownloadDir(dir: string = resolveBeatmapsDownloadDir()): {
  path: string;
  exists: boolean;
  writableHint: boolean;
} {
  let exists = false;
  try {
    exists = existsSync(dir) && statSync(dir).isDirectory();
  } catch {
    exists = false;
  }
  return {
    path: dir,
    exists,
    // Parent can usually be created; actual write is verified when a batch starts.
    writableHint: true,
  };
}

/** List `.osz` archives currently in the download folder (non-recursive). */
export function listOszArchivesInDir(dir: string): string[] {
  try {
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
    return readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith(".osz"))
      .map((name) => path.join(dir, name))
      .filter((filePath) => {
        try {
          return statSync(filePath).isFile();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** Safe on-disk name: `{id} Artist - Title.osz` */
export function beatmapSetArchiveFilename(set: {
  id: number;
  artist: string;
  title: string;
}): string {
  const raw = `${set.id} ${set.artist} - ${set.title}`
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
  return `${raw || String(set.id)}.osz`;
}
