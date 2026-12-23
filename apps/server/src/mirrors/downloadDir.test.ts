import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  beatmapSetArchiveFilename,
  buildResolvedBeatmapsDownloadDir,
  resolveBeatmapsDownloadDir,
  setCachedBeatmapsDownloadOverride,
  validateBeatmapsDownloadDir,
} from "./downloadDir";

afterEach(() => {
  setCachedBeatmapsDownloadOverride(null);
});

describe("resolveBeatmapsDownloadDir", () => {
  test("defaults to Downloads/beatmaps under home", () => {
    expect(
      resolveBeatmapsDownloadDir({}, () => "/home/user", null),
    ).toBe("/home/user/Downloads/beatmaps");
  });

  test("honors BEATMAPS_DOWNLOAD_DIR", () => {
    expect(
      resolveBeatmapsDownloadDir(
        { BEATMAPS_DOWNLOAD_DIR: "/tmp/maps" },
        () => "/home/user",
        null,
      ),
    ).toBe("/tmp/maps");
  });

  test("honors XDG_DOWNLOAD_DIR", () => {
    expect(
      resolveBeatmapsDownloadDir(
        { XDG_DOWNLOAD_DIR: "/home/user/dl" },
        () => "/home/user",
        null,
      ),
    ).toBe("/home/user/dl/beatmaps");
  });

  test("honors a settings override when env is unset", () => {
    expect(
      resolveBeatmapsDownloadDir({}, () => "/home/user", "/data/osz"),
    ).toBe("/data/osz");
  });

  test("env wins over a settings override", () => {
    expect(
      resolveBeatmapsDownloadDir(
        { BEATMAPS_DOWNLOAD_DIR: "/tmp/maps" },
        () => "/home/user",
        "/data/osz",
      ),
    ).toBe("/tmp/maps");
  });

  test("no-arg resolve uses the cached settings override", () => {
    setCachedBeatmapsDownloadOverride("/cached/maps");
    expect(resolveBeatmapsDownloadDir()).toBe(path.resolve("/cached/maps"));
  });
});

describe("buildResolvedBeatmapsDownloadDir", () => {
  test("reports settings as the source when an override is set", () => {
    const resolved = buildResolvedBeatmapsDownloadDir(
      "/data/osz",
      {},
      () => "/home/user",
    );
    expect(resolved).toMatchObject({
      beatmapsDownloadPath: "/data/osz",
      resolvedBeatmapsDownloadPath: "/data/osz",
      source: "settings",
    });
  });

  test("reports env as the source even when a settings override exists", () => {
    const resolved = buildResolvedBeatmapsDownloadDir(
      "/data/osz",
      { BEATMAPS_DOWNLOAD_DIR: "/tmp/maps" },
      () => "/home/user",
    );
    expect(resolved.source).toBe("env");
    expect(resolved.resolvedBeatmapsDownloadPath).toBe("/tmp/maps");
    expect(resolved.beatmapsDownloadPath).toBe("/data/osz");
  });
});

describe("validateBeatmapsDownloadDir", () => {
  test("rejects a relative path", () => {
    expect(validateBeatmapsDownloadDir("maps")).toEqual({
      ok: false,
      error: "Path must be absolute",
    });
  });

  test("creates a missing directory", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "roxysu-dl-validate-"));
    const target = path.join(dir, "beatmaps");
    try {
      const result = validateBeatmapsDownloadDir(target);
      expect(result).toEqual({ ok: true, path: target });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects a path that is a file", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "roxysu-dl-file-"));
    const filePath = path.join(dir, "not-a-dir");
    writeFileSync(filePath, "");
    try {
      expect(validateBeatmapsDownloadDir(filePath)).toEqual({
        ok: false,
        error: "Path is not a directory",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("beatmapSetArchiveFilename", () => {
  test("includes set id and sanitizes path chars", () => {
    expect(
      beatmapSetArchiveFilename({
        id: 42,
        artist: "a/b",
        title: 'cool:map?*',
      }),
    ).toBe("42 a_b - cool_map__.osz");
  });
});
