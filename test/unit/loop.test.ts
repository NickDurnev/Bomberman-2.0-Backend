import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TICK_MS } from "@/constants";
import { dueSteps, type LoopClock, startTickLoop } from "@/sim/loop";

describe("dueSteps", () => {
  it("returns 1 step when on time", () => {
    const clock: LoopClock = { last: 0, acc: 0 };
    expect(dueSteps(clock, TICK_MS)).toBe(1);
    expect(clock.acc).toBeLessThan(1e-6);
  });

  it("caps at 3 steps and drops the backlog when 100 ms late", () => {
    const clock: LoopClock = { last: 0, acc: 0 };
    expect(dueSteps(clock, 100)).toBe(3);
    expect(clock.acc).toBeLessThan(TICK_MS);
  });

  it("returns 0 then 1 for two 16.67 ms wake-ups", () => {
    const clock: LoopClock = { last: 0, acc: 0 };
    expect(dueSteps(clock, 16.67)).toBe(0);
    expect(dueSteps(clock, 33.34)).toBe(1);
  });
});

describe("startTickLoop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls step about 30 times in 1 s", () => {
    const step = vi.fn();
    const stop = startTickLoop(step, () => Date.now());
    vi.advanceTimersByTime(1000);
    stop();
    expect(step.mock.calls.length).toBeGreaterThanOrEqual(29);
    expect(step.mock.calls.length).toBeLessThanOrEqual(31);
  });

  it("stop() ends the loop", () => {
    const step = vi.fn();
    const stop = startTickLoop(step, () => Date.now());
    vi.advanceTimersByTime(200);
    stop();
    const count = step.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(step).toHaveBeenCalledTimes(count);
  });
});
