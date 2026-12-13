import type { Db } from "@roxysu/db/types";
import { startPollLoop } from "./sse";
import { startAnalyticsPipeline } from "./analytics/pipeline";
import { startBmsSync } from "./bms/sync";
import { startDanVariantJob } from "./map-analysis/danVariantJob";
import { maybePullCalcBundleOnBoot } from "./map-analysis/calcBundle";
import {
  relabelStoredReworkDans,
  startReworkDanBackfill,
} from "./map-analysis/reworkDanJob";
import { startPatternAnalysisBackfill } from "./map-analysis/patternAnalysisJob";
import { startCollectionMatchCache } from "./shared/collectionMatchCache";
import { ensureTosuStarted, stopTosuAdapter } from "./tosu";

export type BackgroundStops = {
  stopPoll: () => void;
  stopAnalytics: () => void;
  stopBmsSync: () => void;
  stopDanVariants: () => void;
};

/**
 * Background writers started after this process owns the listen socket.
 * Both the Bun and Node entries call this. A new writer is added here, and
 * its stop goes in `stopBackground` and `shutdownJobs`.
 */
export function startBackground(db: Db): BackgroundStops {
  void ensureTosuStarted(db);
  const stopPoll = startPollLoop(db);
  const stopAnalytics = startAnalyticsPipeline(db);
  const stopBmsSync = startBmsSync(db);
  const stopDanVariants = startDanVariantJob(db);
  startCollectionMatchCache(db);
  // A shipped bundle may drop stored rows it does not contain. Recompute only
  // those. Nulled illegal chart shapes are refilled by the pattern job.
  void maybePullCalcBundleOnBoot(db).then((boot) => {
    // After apply, so a shipped bundle's band-suffixed labels do not stick.
    relabelStoredReworkDans(db);
    if (boot && boot.droppedLeftovers > 0) startReworkDanBackfill(db);
    if (boot && boot.nulledShapes > 0) startPatternAnalysisBackfill(db);
  });
  return { stopPoll, stopAnalytics, stopBmsSync, stopDanVariants };
}

export function stopBackground(stops: BackgroundStops): void {
  stopTosuAdapter();
  stops.stopBmsSync();
  stops.stopAnalytics();
  stops.stopDanVariants();
  stops.stopPoll();
}
