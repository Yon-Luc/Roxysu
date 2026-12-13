import {
  clearStuckRealmReaderPause,
  closeDb,
} from "@roxysu/db/client.node";
import { db } from "./db.node";
import { createApp } from "./createApp";
import { startBackground, stopBackground, type BackgroundStops } from "./boot";
import { guardUpgradeSocketErrors } from "./shared/upgradeSocketGuard";
import { clearStuckMirrorBatchLocks } from "./mirrors";
import { shutdownBackgroundWork } from "./shutdownJobs";
import { attachParentLifeline } from "./parentLifeline";
import { discardScoreTransferUploads } from "./score-transfer/transfer";
import {
  armNodeListen,
  listenUrl,
  resolveListen,
  warnIfListenExposed,
} from "./listen";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A rejected background task must not take the local server down mid-session;
// log it so the cause is visible, and keep serving.
process.on("unhandledRejection", (reason) => {
  console.error("[roxysu] unhandled rejection", reason);
});

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const defaultStaticDir = path.resolve(here, "../dist/public");
  const staticAssetsDir =
    process.env.ROXYSU_STATIC_DIR?.trim() || defaultStaticDir;

  const listen = resolveListen();
  warnIfListenExposed(listen.hostname);

  const app = await createApp({
    staticAssetsDir,
  });

  let stops: BackgroundStops = {
    stopPoll: () => {},
    stopAnalytics: () => {},
    stopBmsSync: () => {},
    stopDanVariants: () => {},
  };

  function onListening(): void {
    // Desktop DD-2: clear a crashed run's locks only once this process owns
    // the port. A second server that loses the bind (EADDRINUSE) exits before
    // this and must not clear locks the running server legitimately holds.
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
    stops = startBackground(db);
    console.log(`🦊 Roxysu (node) running at ${listenUrl(listen)}`);
    console.log(`[static] ${staticAssetsDir}`);
  }

  app.listen({ port: listen.port, hostname: listen.hostname }, (info) => {
    // A client that hangs up mid-upgrade must not take the server with it.
    guardUpgradeSocketErrors(info);
    armNodeListen(info, listen.port, onListening);
  });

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
      // @elysiajs/node may not keep the same stop() contract as Bun.
      if (typeof app.stop === "function") {
        await app.stop(true);
      }
    } catch {
      // ignore — process is exiting anyway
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
}

main().catch((err) => {
  console.error("[roxysu-node] failed to start", err);
  process.exit(1);
});
