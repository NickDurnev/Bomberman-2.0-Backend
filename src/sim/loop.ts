import { TICK_MS } from "@/constants";

export type LoopClock = { last: number; acc: number }; // ms

const MAX_STEPS_PER_WAKE = 3;
const EPSILON = 1e-6; // absorbs float error in TICK_MS = 1000 / 30

/**
 * Advances the clock to `now` and returns how many fixed steps are due (0..3).
 * Backlog beyond the cap is dropped, so `acc` ends below TICK_MS.
 */
export function dueSteps(clock: LoopClock, now: number): number {
  clock.acc += now - clock.last;
  clock.last = now;
  let steps = 0;
  while (clock.acc >= TICK_MS - EPSILON && steps < MAX_STEPS_PER_WAKE) {
    clock.acc -= TICK_MS;
    steps++;
  }
  if (clock.acc >= TICK_MS - EPSILON) {
    clock.acc = 0;
  }
  if (clock.acc < 0) {
    clock.acc = 0;
  }
  return steps;
}

/** Runs `step` at TICK_MS. Returns stop(). The timer never keeps Node alive. */
export function startTickLoop(
  step: () => void,
  now: () => number = () => performance.now(),
): () => void {
  const clock: LoopClock = { last: now(), acc: 0 };
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const wake = () => {
    if (stopped) {
      return;
    }
    const n = dueSteps(clock, now());
    for (let i = 0; i < n && !stopped; i++) {
      step();
    }
    if (stopped) {
      return;
    }
    timer = setTimeout(wake, Math.max(0, TICK_MS - clock.acc));
    timer.unref();
  };

  timer = setTimeout(wake, TICK_MS);
  timer.unref();

  return () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
    }
  };
}
