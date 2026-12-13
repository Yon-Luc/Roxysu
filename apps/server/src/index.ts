import { clearStuckRealmReaderPause, closeDb } from "@roxysu/db/client.bun";
import { app } from "./app";
import { db } from "./db";
import { startBackground, stopBackground, type BackgroundStops } from "./boot";
import { clearStuckMirrorBatchLocks } from "./mirrors";
import { shutdownBackgroundWork } from "./shutdownJobs";
import { attachParentLifeline } from "./parentLifeline";
import { discardScoreTransferUploads } from "./score-transfer/transfer";
import {
  addrInUseMessage,
  isAddrInUseError,
  EXIT_ADDR_IN_USE,
  listenUrl,
  resolveListen,
  warnIfListenExposed,
} from "./listen";

// A rejected background task must not take the local server down mid-session;
// log it so the cause is visible, and keep serving.
process.on("unhandledRejection", (reason) => {
  console.error("[roxysu] unhandled rejection", reason);
});

const listen = resolveListen();
warnIfListenExposed(listen.hostname);

/**
 * Clear locks a crashed previous run left behind. Only after the socket is
 * bound (desktop DD-2): a second server that loses the port race must not
 * clear locks the running server legitimately holds.
 */
function clearStuckLocks(): void {
  if (clearStuckRealmReaderPause(db)) {
    console.log(
      "[sync] cleared stuck sync.realm_reader_paused — realm-reader can resume",
    );
  }
  if (clearStuckMirrorBatchLocks()) {
    console.log(
      "[mirrors] cleared stuck download / open-in-osu lock — batches can start again",
    );
  }
}

let stops: BackgroundStops = {
  stopPoll: () => {},
  stopAnalytics: () => {},
  stopBmsSync: () => {},
  stopDanVariants: () => {},
};

try {
  app.listen({ port: listen.port, hostname: listen.hostname });
} catch (err) {
  if (isAddrInUseError(err)) {
    console.error(addrInUseMessage(listen.port));
    process.exit(EXIT_ADDR_IN_USE);
  }
  console.error("[roxysu] failed to start", err);
  process.exit(1);
}
clearStuckLocks();
stops = startBackground(db);
console.log(`🦊 Roxysu running at ${listenUrl(listen)}`);

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nshutting down (${signal})…`);

  // If we die mid-collection-sync, don't leave realm-reader paused forever.
  try {
    clearStuckRealmReaderPause(db);
  } catch {
    // best-effort
  }

  stopBackground(stops);
  try {
    await app.stop(true);
  } catch (err) {
    console.error("[shutdown] app.stop failed", err);
  }
  // Background writers (analytics run, backfill jobs, mirror batch) must be
  // idle before the local mirror closes under them.
  try {
    await shutdownBackgroundWork(db);
  } catch (err) {
    console.error("[shutdown] background work did not stop cleanly", err);
  }
  try {
    discardScoreTransferUploads();
  } catch {
    // best-effort
  }
  try {
    closeDb(db);
  } catch {
    // already closed
  }
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
// Desktop DD-1: exit with the Electron shell instead of outliving it.
attachParentLifeline((reason) => void shutdown(reason));

export type { App } from "./app";
