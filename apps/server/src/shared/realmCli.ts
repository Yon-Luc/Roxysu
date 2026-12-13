import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultDbPath } from "@roxysu/db/path";

const RESULT_PREFIX = "RESULT ";

export function isBunRuntime(): boolean {
  return typeof (process.versions as { bun?: string }).bun === "string";
}

/** Packaged or monorepo location of apps/realm-reader. */
export function realmReaderDir(): string {
  const fromEnv = process.env.ROXYSU_REALM_READER_DIR?.trim();
  if (fromEnv) return fromEnv;
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../../realm-reader");
}

/** JSON object after the `RESULT ` line, or null when the CLI printed none. */
export function parseResultLine(stdout: string): unknown | null {
  const line = stdout
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith(RESULT_PREFIX));
  if (!line) return null;
  return JSON.parse(line.slice(RESULT_PREFIX.length));
}

/** Clears the timer. `onTimeout` runs once if the timer fires first. */
export function armProcessTimeout(
  kill: () => void,
  timeoutMs: number,
  onTimeout: () => void,
): () => void {
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    kill();
    onTimeout();
  }, timeoutMs);
  return () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
  };
}

export type RealmCliResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

/**
 * Spawn a realm-reader one-shot script. Bun cannot load Realm in-process, so
 * the client app shells out. Node/desktop callers that can import the module
 * should not use this.
 */
export function spawnRealmReaderCli(
  script: string,
  args: string[] = [],
  opts: { timeoutMs?: number; timeoutMessage?: string } = {},
): Promise<RealmCliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", ["tsx", script, ...args], {
      cwd: realmReaderDir(),
      env: { ...process.env, DB_PATH: process.env.DB_PATH ?? defaultDbPath() },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clear();
      fn();
    };
    const clear =
      opts.timeoutMs != null
        ? armProcessTimeout(
            () => {
              child.kill("SIGKILL");
            },
            opts.timeoutMs,
            () =>
              finish(() =>
                reject(new Error(opts.timeoutMessage ?? "Realm CLI timed out")),
              ),
          )
        : () => {};
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => finish(() => reject(err)));
    child.on("close", (code) => {
      finish(() => resolve({ stdout, stderr, exitCode: code ?? 1 }));
    });
  });
}
