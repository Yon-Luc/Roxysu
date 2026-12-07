import { circleRadius, type StdHitObject, type StdPoint } from "@roxysu/osu-chart";
import {
  emptyJudgmentCounts,
  type JudgmentResult,
  type JudgmentSummary,
} from "@roxysu/mania-judge";
import {
  adjustOverallDifficulty,
  type ModAcronyms,
} from "@roxysu/mania-judge/mods";
import { accuracyFromSlices } from "./accuracy";
import type { StdReplayFrame } from "./decode";

export type StdReplayJudgment = {
  noteIndex: number;
  tMs: number;
  result: JudgmentResult;
  errorMs: number | null;
  isTail: boolean;
  /** Slider sub-part this entry describes. Spinners stay `head` and are excluded from accuracy. */
  kind: "head" | "tick" | "tail";
  /** Path fraction for tick entries (0 = head, 1 = tail). */
  frac?: number;
  /** Points this judgment adds toward accuracy. */
  accuracyPoints: number;
  /** Max points. 0 excludes the judgment (spinner, non-classic tail miss). */
  accuracyMax: number;
};

/** Stable-style osu! hit windows (half-widths) from OD. */
export function stdHitWindows(od: number): {
  perfect: number;
  great: number;
  good: number;
  ok: number;
  meh: number;
  miss: number;
} {
  const w300 = Math.max(20, 80 - 6 * od);
  const w100 = Math.max(40, 140 - 8 * od);
  const w50 = Math.max(50, 200 - 10 * od);
  return {
    perfect: w300 * 0.4,
    great: w300,
    good: w100,
    ok: w50,
    meh: w50,
    miss: w50,
  };
}

function judgementResult(
  absError: number,
  windows: ReturnType<typeof stdHitWindows>,
): JudgmentResult {
  const err = Math.abs(absError);
  if (err <= windows.perfect) return "perfect";
  if (err <= windows.great) return "great";
  if (err <= windows.good) return "good";
  if (err <= windows.ok) return "ok";
  return "miss";
}

/**
 * Lazer standard accuracy slice.
 * Circles and slider heads are 300/100/50. Ticks are 30. A tail catch is 150
 * (10 with CL); a tail miss is ignored unless CL. `perfect` is not worth more
 * than `great`. Spinners are bonus.
 */
export function stdAccuracySlice(
  kind: "head" | "tick" | "tail" | "spinner",
  result: JudgmentResult,
  classic: boolean,
): { accuracyPoints: number; accuracyMax: number } {
  if (kind === "spinner") return { accuracyPoints: 0, accuracyMax: 0 };
  if (kind === "tick") {
    const hit = result !== "miss";
    return { accuracyPoints: hit ? 30 : 0, accuracyMax: 30 };
  }
  if (kind === "tail") {
    const hit = result === "great" || result === "perfect";
    if (classic) return { accuracyPoints: hit ? 10 : 0, accuracyMax: 10 };
    if (!hit) return { accuracyPoints: 0, accuracyMax: 0 };
    return { accuracyPoints: 150, accuracyMax: 150 };
  }
  const points =
    result === "perfect" || result === "great"
      ? 300
      : result === "good"
        ? 100
        : result === "ok" || result === "meh"
          ? 50
          : 0;
  return { accuracyPoints: points, accuracyMax: 300 };
}

function adjustAr(ar: number, mods: ModAcronyms): number {
  let next = ar;
  if (mods.hardRock) next = Math.min(10, next * 1.4);
  if (mods.easy) next = next * 0.5;
  return next;
}

export function adjustStdDifficulty(
  args: { cs: number; ar: number; od: number },
  mods: ModAcronyms,
): { cs: number; ar: number; od: number } {
  return {
    // Hard Rock flips the playfield and raises AR/OD but leaves the on-screen
    // circle size (and its hitbox) unchanged — do not scale CS here.
    cs: args.cs,
    ar: adjustAr(args.ar, mods),
    od: adjustOverallDifficulty(args.od, mods),
  };
}

const OSU_HEIGHT = 384;

/** Hard Rock mirrors the playfield vertically. */
export function applyStdHardRockFlip(
  hitObjects: StdHitObject[],
  frames: StdReplayFrame[],
  hardRock: boolean,
): { hitObjects: StdHitObject[]; frames: StdReplayFrame[] } {
  if (!hardRock) return { hitObjects, frames };

  const flipY = (y: number) => OSU_HEIGHT - y;

  const flippedObjects: StdHitObject[] = hitObjects.map((obj) => {
    if (obj.type === "spinner") return obj;
    if (obj.type === "circle") {
      return {
        ...obj,
        y: flipY(obj.y),
        stackY: flipY(obj.stackY),
      };
    }
    return {
      ...obj,
      y: flipY(obj.y),
      stackY: flipY(obj.stackY),
      path: obj.path.map((p) => ({ x: p.x, y: flipY(p.y) })),
    };
  });

  const flippedFrames = frames.map((f) => ({
    ...f,
    y: flipY(f.y),
  }));

  return { hitObjects: flippedObjects, frames: flippedFrames };
}

/** Cursor position at `tMs` (linear between frames). Buttons come from `buttonsHeldAt`. */
function cursorAt(
  frames: StdReplayFrame[],
  tMs: number,
): { x: number; y: number } | null {
  if (frames.length === 0) return null;
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid]!.tMs <= tMs) lo = mid + 1;
    else hi = mid;
  }
  const idx = lo - 1;
  if (idx < 0) return frames[0]!;
  const a = frames[idx]!;
  const b = frames[idx + 1];
  if (!b || b.tMs === a.tMs) return a;
  const u = (tMs - a.tMs) / (b.tMs - a.tMs);
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
  };
}

/**
 * A press or release seen at frame b happened somewhere in (a.tMs, b.tMs].
 * Estimate it a few ms before b (never earlier than a, never more than half
 * the gap back) so a tick that falls between frames sees the button state it
 * actually had, instead of the previous frame's copy.
 */
export const BUTTON_EDGE_LOOKBACK_MS = 8;

export type ButtonTimeline = {
  initial: boolean;
  /** Estimated edge times, ascending; `down` is the state after the edge. */
  edges: Array<{ tMs: number; down: boolean }>;
};

export function buildButtonTimeline(frames: StdReplayFrame[]): ButtonTimeline {
  const edges: ButtonTimeline["edges"] = [];
  if (frames.length === 0) return { initial: false, edges };
  let prev = frames[0]!;
  const initial = (prev.buttons & 3) !== 0;
  let state = initial;
  for (let i = 1; i < frames.length; i += 1) {
    const f = frames[i]!;
    const down = (f.buttons & 3) !== 0;
    if (down !== state) {
      const back = Math.min(BUTTON_EDGE_LOOKBACK_MS, (f.tMs - prev.tMs) / 2);
      edges.push({ tMs: Math.max(prev.tMs, f.tMs - back), down });
      state = down;
    }
    prev = f;
  }
  return { initial, edges };
}

/** Whether a click button is held at `tMs`, from press/release edges. */
export function buttonsHeldAt(timeline: ButtonTimeline, tMs: number): boolean {
  const { edges } = timeline;
  let lo = 0;
  let hi = edges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (edges[mid]!.tMs <= tMs) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? timeline.initial : edges[lo - 1]!.down;
}

function isClickEdge(
  prevButtons: number,
  buttons: number,
): boolean {
  const prev = (prevButtons & 3) !== 0;
  const next = (buttons & 3) !== 0;
  return !prev && next;
}

function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

function pathPointAt(path: StdPoint[], frac: number): StdPoint {
  if (path.length === 0) return { x: 0, y: 0 };
  if (path.length === 1) return path[0]!;
  const f = Math.min(1, Math.max(0, frac)) * (path.length - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(path.length - 1, i0 + 1);
  const t = f - i0;
  const a = path[i0]!;
  const b = path[i1]!;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Ball path fraction at time fraction `u` of the whole slider (bounces on repeats). */
function bounceFracAt(u: number, repeats: number): number {
  const prog = Math.min(repeats, Math.max(0, u * repeats));
  const seg = Math.floor(prog);
  let local = prog - seg;
  if (seg % 2 === 1) local = 1 - local;
  return Math.min(1, Math.max(0, local));
}

/**
 * Lightweight Standard judgment sim for rewatch visuals.
 * Circles: OD window + CS radius on click edge.
 * Sliders: head like circle; ticks sampled on the path; tail by follow.
 * Spinners: held for most of the duration.
 * Ticks and tails are emitted as separate entries. Accuracy uses each
 * entry's slice (300/100/50 heads, 30 ticks, 150 tails) rather than a
 * single mania-style scale. Documented in knowledge/.
 */
export function simulateStdJudgments(args: {
  hitObjects: StdHitObject[];
  frames: StdReplayFrame[];
  circleSize: number;
  overallDifficulty: number;
  mods: ModAcronyms;
}): { judgments: StdReplayJudgment[]; summary: JudgmentSummary } {
  const mods = args.mods;
  const diff = adjustStdDifficulty(
    {
      cs: args.circleSize,
      ar: 5,
      od: args.overallDifficulty,
    },
    mods,
  );
  const windows = stdHitWindows(diff.od);
  // Scale windows with rate like mania (map-time expansion).
  const rate = mods.rate || 1;
  const scale = (n: number) => (rate === 1 ? n : Math.floor(n * rate) + 0.5);
  const w = {
    perfect: scale(windows.perfect),
    great: scale(windows.great),
    good: scale(windows.good),
    ok: scale(windows.ok),
    meh: scale(windows.meh),
    miss: scale(windows.miss),
  };
  const radius = circleRadius(diff.cs);
  const frames = args.frames;
  const buttonTimeline = buildButtonTimeline(frames);
  const classic = mods.acronyms.includes("CL");
  const judgments: StdReplayJudgment[] = [];
  const counts = emptyJudgmentCounts();
  let combo = 0;
  let maxCombo = 0;

  function push(
    j: Omit<StdReplayJudgment, "accuracyPoints" | "accuracyMax">,
    sliceKind: "head" | "tick" | "tail" | "spinner" = j.kind,
  ) {
    const full: StdReplayJudgment = {
      ...j,
      ...stdAccuracySlice(sliceKind, j.result, classic),
    };
    judgments.push(full);
    // Slider ticks, tails, and spinners do not break combo and are not
    // circle misses. Only a circle or slider-head miss resets combo.
    const comboNote = sliceKind === "head";
    if (comboNote) counts[full.result] += 1;
    if (full.result === "miss") {
      if (comboNote) combo = 0;
    } else if (comboNote) {
      combo += 1;
      if (combo > maxCombo) maxCombo = combo;
    }
  }

  let prevButtons = 0;
  const clickEdges: Array<{ tMs: number; x: number; y: number; used: boolean }> = [];
  for (const f of frames) {
    if (isClickEdge(prevButtons, f.buttons)) {
      clickEdges.push({ tMs: f.tMs, x: f.x, y: f.y, used: false });
    }
    prevButtons = f.buttons;
  }

  let clickIdx = 0;

  for (let i = 0; i < args.hitObjects.length; i += 1) {
    const obj = args.hitObjects[i]!;

    if (obj.type === "spinner") {
      const start = obj.timeMs;
      const end = obj.endMs;
      const dur = end - start;
      // Held fraction over the spinner lifetime (rotation itself is not
      // recorded in replays — click-hold coverage is the approximation).
      let heldSamples = 0;
      let samples = 0;
      for (const f of frames) {
        if (f.tMs < start) continue;
        if (f.tMs > end) break;
        samples += 1;
        if ((f.buttons & 3) !== 0) heldSamples += 1;
      }
      const holdRatio = samples > 0 ? heldSamples / samples : 0;
      let result: JudgmentResult = "miss";
      if (samples > 0 && dur > 100 && holdRatio >= 0.5) result = "great";
      else if (samples > 0 && holdRatio > 0) result = "ok";
      push(
        {
          noteIndex: i,
          tMs: end,
          result,
          errorMs: null,
          isTail: false,
          kind: "head",
        },
        "spinner",
      );
      continue;
    }

    const hx = obj.stackX;
    const hy = obj.stackY;
    const hitTime = obj.timeMs;

    // Advance click pointer to near this object.
    while (
      clickIdx < clickEdges.length &&
      clickEdges[clickIdx]!.tMs < hitTime - w.miss
    ) {
      clickIdx += 1;
    }

    let best: { tMs: number; x: number; y: number; err: number; index: number } | null =
      null;
    for (let c = clickIdx; c < clickEdges.length; c += 1) {
      const click = clickEdges[c]!;
      if (click.tMs > hitTime + w.miss) break;
      if (click.used) continue;
      const err = click.tMs - hitTime;
      if (
        dist(click.x, click.y, hx, hy) <= radius * 1.05 &&
        (best == null || Math.abs(err) < Math.abs(best.err))
      ) {
        best = { ...click, err, index: c };
      }
    }

    if (obj.type === "circle") {
      if (best == null) {
        push({
          noteIndex: i,
          tMs: hitTime + w.miss,
          result: "miss",
          errorMs: null,
          isTail: false,
          kind: "head",
        });
      } else {
        clickEdges[best.index]!.used = true;
        const result = judgementResult(best.err, w);
        push({
          noteIndex: i,
          tMs: best.tMs,
          result,
          errorMs: best.err,
          isTail: false,
          kind: "head",
        });
      }
      continue;
    }

    // Slider: head judgment, then ticks and tail on the hit path.
    if (best == null) {
      push({
        noteIndex: i,
        tMs: hitTime + w.miss,
        result: "miss",
        errorMs: null,
        isTail: false,
        kind: "head",
      });
      continue;
    }
    clickEdges[best.index]!.used = true;
    const headResult = judgementResult(best.err, w);
    push({
      noteIndex: i,
      tMs: best.tMs,
      result: headResult,
      errorMs: best.err,
      isTail: false,
      kind: "head",
    });
    if (headResult === "miss") continue;

    const path = obj.path;
    // Tail rests at the path end for odd repeat counts, the head otherwise.
    const tailPoint = pathPointAt(path, obj.repeats % 2 === 1 ? 1 : 0);

    // Ticks: cursor next to the tick point with a button held.
    for (const tick of obj.ticks ?? []) {
      const cur = cursorAt(frames, tick.tMs);
      const pt = pathPointAt(path, tick.frac);
      const held = buttonsHeldAt(buttonTimeline, tick.tMs);
      const near = cur != null && dist(cur.x, cur.y, pt.x, pt.y) <= radius * 2.5;
      push({
        noteIndex: i,
        tMs: tick.tMs,
        result: held && near ? "great" : "miss",
        errorMs: null,
        isTail: false,
        kind: "tick",
        frac: tick.frac,
      });
    }

    // Tail: ball-precise follow sampling, then final position + hold.
    let nearCount = 0;
    let sampleCount = 0;
    for (let s = 0; s <= 8; s += 1) {
      const u = s / 8;
      const tMs = obj.timeMs + (obj.endMs - obj.timeMs) * u;
      const cur = cursorAt(frames, tMs);
      sampleCount += 1;
      if (!cur || path.length === 0) continue;
      const pt = pathPointAt(path, bounceFracAt(u, obj.repeats));
      if (dist(cur.x, cur.y, pt.x, pt.y) <= radius * 2.5) nearCount += 1;
    }
    const bodyOk = sampleCount === 0 || nearCount / sampleCount >= 0.4;
    const curEnd = cursorAt(frames, obj.endMs);
    const heldEnd = buttonsHeldAt(buttonTimeline, obj.endMs);
    const nearEnd =
      curEnd != null &&
      dist(curEnd.x, curEnd.y, tailPoint.x, tailPoint.y) <= radius * 2.5;
    push({
      noteIndex: i,
      tMs: obj.endMs,
      result: nearEnd && heldEnd ? "great" : bodyOk ? "ok" : "miss",
      errorMs: null,
      isTail: true,
      kind: "tail",
    });
  }

  // Time order keeps client combo/accuracy accumulation incremental.
  judgments.sort((a, b) => a.tMs - b.tMs || a.noteIndex - b.noteIndex);

  return {
    judgments,
    summary: {
      accuracy: accuracyFromSlices(judgments),
      combo,
      maxCombo,
      counts,
    },
  };
}
