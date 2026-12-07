
import type { Db } from "@roxysu/db/types";
import type { ManiaPatternDetail } from "../map-analysis";
import { publish } from "../shared/events";
import { analyzeLiveMap, reworkLnOnly } from "./analyze";
import { connectTosuWs, type TosuWsClient } from "./client";
import { readTosuSettings, type TosuSettings } from "./settings";
import { spawnTosu } from "./spawn";
import {
  createSpawnGateState,
  decideSpawn,
  isPidAlive,
  recordSpawn,
  resetSpawnGate,
} from "./spawnGate";
import { probeTosuHttp } from "./status";
import type {
  TosuConnectionStatus,
  TosuLiveBeatmap,
  TosuLivePlay,
  TosuLiveSnapshot,
} from "./types";

const PLAY_PUBLISH_MS = 500;
const RATE_ANALYSIS_DEBOUNCE_MS = 150;

let dbRef: Db | null = null;
let settings: TosuSettings | null = null;
let wsClient: TosuWsClient | null = null;
let status: TosuConnectionStatus = "disabled";
let warnings: string[] = [];
let beatmap: TosuLiveBeatmap | null = null;
let play: TosuLivePlay | null = null;
let matchedBeatmapId: string | null = null;
let backgroundFileHash: string | null = null;
let analyzing = false;
let rework: TosuLiveSnapshot["analysis"]["rework"] = null;
let pattern: TosuLiveSnapshot["analysis"]["pattern"] = null;
/** Full mania pattern detail for the current checksum (not on the lean snapshot). */
let patternDetail: ManiaPatternDetail | null = null;
let patternDetailChecksum: string | null = null;
let lastChecksum: string | null = null;
/** Rework input signature (rate + Invert) last finished analyzing. */
let lastAnalyzedReworkSignature: string | null = null;
/** Signature already scheduled for recompute (avoids debounce reset spam). */
let pendingReworkSignature: string | null = null;
let osuTextCache: string | null = null;
let osuTextChecksum: string | null = null;
let analysisToken = 0;
let lastPlayPublishAt = 0;
const spawnGate = createSpawnGateState();
let probeTimer: ReturnType<typeof setInterval> | null = null;
let reworkDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let probeEpoch = 0;

function nowIso(): string {
  return new Date().toISOString();
}

function uniqueWarnings(list: string[]): string[] {
  return [...new Set(list.filter(Boolean))];
}

function roundRate(rate: number): number {
  return Math.round(rate * 1000) / 1000;
}

/** Side-effecting collaborators, swappable in tests. */
const deps = {
  publish,
  probeTosuHttp,
  spawnTosu,
  isPidAlive,
  readTosuSettings,
};

function emit(force = false): void {
  const now = Date.now();
  if (!force) {
    if (now - lastPlayPublishAt < PLAY_PUBLISH_MS) return;
    lastPlayPublishAt = now;
    deps.publish({
      type: "tosu.updated",
      reason: "play",
      play,
      beatmapState: beatmap?.state ?? null,
      beatmapTimeMs: beatmap?.timeLiveMs ?? null,
    });
    return;
  }
  lastPlayPublishAt = now;
  deps.publish({ type: "tosu.updated", reason: "full" });
}

export function getTosuLiveSnapshot(): TosuLiveSnapshot {
  const host = settings?.host ?? "127.0.0.1:24050";
  const enabled = settings?.enabled ?? false;
  return {
    connected: status === "connected",
    status: enabled ? status : "disabled",
    host,
    enabled,
    warnings: uniqueWarnings(warnings),
    beatmap,
    play,
    analysis: {
      rework,
      pattern,
      analyzing,
    },
    matchedBeatmapId,
    backgroundFileHash,
    updatedAt: nowIso(),
  };
}

export type TosuLiveAnalysisPayload = {
  checksum: string | null;
  matchedBeatmapId: string | null;
  detail: ManiaPatternDetail | null;
};

export function getTosuLiveAnalysis(): TosuLiveAnalysisPayload {
  return {
    checksum: patternDetailChecksum,
    matchedBeatmapId,
    detail: patternDetail,
  };
}

async function refreshProbeAndMaybeSpawn(opts: {
  allowSpawn: boolean;
}): Promise<void> {
  if (!settings?.enabled || !dbRef) return;
  const epoch = probeEpoch;
  const host = settings.host;
  const executablePath = settings.executablePath;

  const probe = await deps.probeTosuHttp(host);
  if (epoch !== probeEpoch || !settings?.enabled || !dbRef) return;
  const nextWarnings = [...probe.warnings];

  if (probe.httpUp) {
    resetSpawnGate(spawnGate);
  } else if (opts.allowSpawn) {
    if (!executablePath) {
      nextWarnings.push(
        "Tosu executable path is not configured. Set it in Settings to auto-start tosu.",
      );
    } else {
      const now = Date.now();
      const decision = decideSpawn(spawnGate, now, deps.isPidAlive);
      if (decision.spawn) {
        const epochAtSpawn = epoch;
        let syncFailureRecorded = false;
        const result = deps.spawnTosu(executablePath, {
          onError: (warning) => {
            // The exec failed after the sync return. Record it so the spawn
            // gate backs off instead of retrying every probe tick, and surface
            // the reason the user needs to act on.
            if (epochAtSpawn !== probeEpoch) return;
            // A synchronous failure was already counted below; recording it
            // again would burn two of the three attempts on one spawn.
            if (!syncFailureRecorded) {
              recordSpawn(spawnGate, Date.now(), null);
            }
            warnings = uniqueWarnings([...warnings, warning]);
            emit(true);
          },
        });
        syncFailureRecorded = !result.ok;
        recordSpawn(spawnGate, now, result.ok ? result.pid : null);
        nextWarnings.push(
          result.ok
            ? "Tosu was down — attempted to start it."
            : result.warning,
        );
      } else if (decision.warning) {
        nextWarnings.push(decision.warning);
      }
    }
  }

  warnings = uniqueWarnings(nextWarnings);
}

function sameWarnings(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((w, i) => w === b[i]);
}

/**
 * Periodic probe. Only warnings can change here (play, beatmap and analysis
 * state publish themselves), so publish a full update only when the
 * warning list actually changed.
 */
async function runProbeTick(): Promise<void> {
  if (!settings?.enabled) return;
  const before = warnings;
  await refreshProbeAndMaybeSpawn({ allowSpawn: status !== "connected" });
  if (!sameWarnings(before, warnings)) emit(true);
}

/** Rework analysis inputs that force a recompute when they change. */
function reworkSignatureOf(beatmap: TosuLiveBeatmap): string {
  return `${roundRate(beatmap.rate)}|${reworkLnOnly(beatmap.mods) ? "IN" : ""}`;
}

async function runAnalysisForBeatmap(
  next: TosuLiveBeatmap,
  opts: { rateOnly: boolean },
): Promise<void> {
  if (!dbRef || !settings) return;
  const token = ++analysisToken;
  analyzing = true;
  emit(true);

  try {
    const cache =
      osuTextChecksum === next.checksum ? osuTextCache : null;
    const result = await analyzeLiveMap(dbRef, settings.host, next, {
      osuTextCache: cache,
      rateOnly: opts.rateOnly,
      previousPattern: opts.rateOnly ? pattern : null,
      previousPatternDetail: opts.rateOnly ? patternDetail : null,
    });
    if (token !== analysisToken) return;
    matchedBeatmapId = result.matchedBeatmapId;
    backgroundFileHash = result.backgroundFileHash;
    rework = result.analysis.rework;
    pattern = result.analysis.pattern;
    if (!opts.rateOnly) {
      patternDetail = result.patternDetail;
      patternDetailChecksum = next.checksum;
    }
    if (result.osuText && next.checksum) {
      osuTextCache = result.osuText;
      osuTextChecksum = next.checksum;
    }
    lastAnalyzedReworkSignature = reworkSignatureOf(next);
    pendingReworkSignature = null;
  } catch (err) {
    if (token !== analysisToken) return;
    const message = err instanceof Error ? err.message : String(err);
    rework = {
      reworkStar: null,
      estDiff: null,
      lnRatio: null,
      columnCount: null,
      error: message,
      source: "osu-text",
    };
    if (!opts.rateOnly) {
      pattern = null;
      patternDetail = null;
      patternDetailChecksum = next.checksum;
      matchedBeatmapId = null;
      backgroundFileHash = null;
    }
    pendingReworkSignature = null;
  } finally {
    if (token === analysisToken) {
      analyzing = false;
      emit(true);
    }
  }
}

/**
 * Recompute rework when rate or Invert changes. Only (re)arms the debounce when
 * the target signature differs from what we already scheduled — continuous tosu
 * WS frames were previously resetting the timer forever so analysis never ran.
 */
function scheduleReworkAnalysis(next: TosuLiveBeatmap): void {
  const target = reworkSignatureOf(next);
  if (
    lastAnalyzedReworkSignature != null &&
    target === lastAnalyzedReworkSignature
  ) {
    return;
  }
  if (pendingReworkSignature != null && target === pendingReworkSignature) return;

  pendingReworkSignature = target;
  if (reworkDebounceTimer) clearTimeout(reworkDebounceTimer);
  reworkDebounceTimer = setTimeout(() => {
    reworkDebounceTimer = null;
    const current = beatmap;
    if (!current) {
      pendingReworkSignature = null;
      return;
    }
    const signature = reworkSignatureOf(current);
    if (
      lastAnalyzedReworkSignature != null &&
      signature === lastAnalyzedReworkSignature
    ) {
      pendingReworkSignature = null;
      return;
    }
    void runAnalysisForBeatmap(current, { rateOnly: true });
  }, RATE_ANALYSIS_DEBOUNCE_MS);
}

function onFrame(frame: {
  beatmap: TosuLiveBeatmap;
  play: TosuLivePlay;
}): void {
  const checksumChanged = frame.beatmap.checksum !== lastChecksum;
  const nextSignature = reworkSignatureOf(frame.beatmap);
  const reworkChanged =
    lastAnalyzedReworkSignature != null &&
    nextSignature !== lastAnalyzedReworkSignature;

  beatmap = frame.beatmap;
  play = frame.play;

  if (checksumChanged) {
    if (reworkDebounceTimer) {
      clearTimeout(reworkDebounceTimer);
      reworkDebounceTimer = null;
    }
    lastChecksum = frame.beatmap.checksum;
    lastAnalyzedReworkSignature = null;
    pendingReworkSignature = null;
    osuTextCache = null;
    osuTextChecksum = null;
    rework = null;
    pattern = null;
    patternDetail = null;
    patternDetailChecksum = null;
    matchedBeatmapId = null;
    backgroundFileHash = null;
    if (frame.beatmap.checksum || frame.beatmap.title) {
      void runAnalysisForBeatmap(frame.beatmap, { rateOnly: false });
    }
    emit(true);
    return;
  }

  if (reworkChanged && (frame.beatmap.checksum || frame.beatmap.title)) {
    scheduleReworkAnalysis(frame.beatmap);
    emit(true);
    return;
  }

  emit(false);
}

let socketEpoch = 0;

function stopWs(): void {
  socketEpoch += 1;
  wsClient?.stop();
  wsClient = null;
}

function startWs(): void {
  if (!settings?.enabled) return;
  stopWs();
  status = "connecting";
  emit(true);

  const epoch = socketEpoch;
  wsClient = connectTosuWs(settings.host, {
    onOpen: () => {
      if (epoch !== socketEpoch) return;
      status = "connected";
      void refreshProbeAndMaybeSpawn({ allowSpawn: false }).then(() =>
        emit(true),
      );
    },
    onClose: () => {
      // stopTosuAdapter bumps the epoch and sets status to disabled before
      // the socket close lands. A close from that stop must not spawn tosu.
      if (epoch !== socketEpoch || status === "disabled" || !settings?.enabled) {
        return;
      }
      status = "disconnected";
      void refreshProbeAndMaybeSpawn({ allowSpawn: true }).then(() =>
        emit(true),
      );
    },
    onError: () => {
      if (status === "connected") return;
      status = "disconnected";
    },
    onMessage: onFrame,
  });
}

function stopProbeLoop(): void {
  if (probeTimer) {
    clearInterval(probeTimer);
    probeTimer = null;
  }
}

function startProbeLoop(): void {
  stopProbeLoop();
  probeTimer = setInterval(() => {
    if (!settings?.enabled) return;
    void runProbeTick();
  }, 15_000);
}

/**
 * Run `startTosuAdapter` once per process. Entry points kick this off at boot
 * (without awaiting) and the `/tosu/live` route awaits it, so the snapshot can
 * never be served before settings are loaded — an uninitialized adapter reads
 * as `enabled: false`, which clients cache as "tosu live adapter is off".
 */
let bootstrapPromise: Promise<void> | null = null;

export function ensureTosuStarted(db: Db): Promise<void> {
  if (!bootstrapPromise) bootstrapPromise = startTosuAdapter(db);
  return bootstrapPromise;
}

export async function startTosuAdapter(db: Db): Promise<void> {
  const epoch = ++probeEpoch;
  dbRef = db;
  settings = await deps.readTosuSettings(db);
  if (epoch !== probeEpoch) return;

  stopWs();
  stopProbeLoop();
  if (reworkDebounceTimer) {
    clearTimeout(reworkDebounceTimer);
    reworkDebounceTimer = null;
  }

  if (!settings.enabled) {
    status = "disabled";
    warnings = [];
    beatmap = null;
    play = null;
    matchedBeatmapId = null;
    backgroundFileHash = null;
    rework = null;
    pattern = null;
    patternDetail = null;
    patternDetailChecksum = null;
    analyzing = false;
    lastChecksum = null;
    lastAnalyzedReworkSignature = null;
    pendingReworkSignature = null;
    osuTextCache = null;
    osuTextChecksum = null;
    emit(true);
    return;
  }

  status = "connecting";
  await refreshProbeAndMaybeSpawn({ allowSpawn: true });
  startWs();
  startProbeLoop();
  emit(true);
}

export async function restartTosuAdapter(db: Db): Promise<void> {
  await startTosuAdapter(db);
}

export function stopTosuAdapter(): void {
  probeEpoch += 1;
  status = "disabled";
  stopWs();
  stopProbeLoop();
  if (reworkDebounceTimer) {
    clearTimeout(reworkDebounceTimer);
    reworkDebounceTimer = null;
  }
  status = "disabled";
  analysisToken += 1;
  analyzing = false;
}

export async function requestTosuStart(db: Db): Promise<TosuLiveSnapshot> {
  dbRef = db;
  settings = await readTosuSettings(db);
  resetSpawnGate(spawnGate);
  await refreshProbeAndMaybeSpawn({ allowSpawn: true });

  if (settings.enabled && status !== "connected") {
    startWs();
  }

  emit(true);
  return getTosuLiveSnapshot();
}

/** Test hooks: inject collaborators and drive the probe loop deterministically. */
export const __tosuLiveTest = {
  deps,
  spawnGate,
  init(next: TosuSettings, db: Db): void {
    dbRef = db;
    settings = next;
    status = "disconnected";
    warnings = [];
    resetSpawnGate(spawnGate);
  },
  setStatus(next: TosuConnectionStatus): void {
    status = next;
  },
  getWarnings: () => warnings,
  runProbeTick,
};
