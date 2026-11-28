import { describe, expect, it } from "vitest";
import { DT, TILE_SIZE } from "@/constants";
import {
  BODY_SIZE,
  bodyBox,
  KEY_DOWN,
  KEY_LEFT,
  KEY_RIGHT,
  KEY_UP,
  overlapArea,
  type SimBomb,
  type SimPlayerState,
  stepPlayer,
} from "@/sim/step";

const SIZE = 10;

function world(
  walls: (col: number, row: number) => boolean = () => false,
  bombs: SimBomb[] = [],
) {
  return {
    isSolidTile: (col: number, row: number) =>
      col < 0 || row < 0 || col >= SIZE || row >= SIZE || walls(col, row),
    bombs,
  };
}

function player(
  x: number,
  y: number,
  speed = 150,
  walkOff: string[] = [],
): SimPlayerState {
  return { x, y, speed, walkOff };
}

describe("stepPlayer", () => {
  it("moves 5 px right per step at speed 150", () => {
    const s = stepPlayer(player(100, 100), KEY_RIGHT, DT, world());
    expect(s.x).toBe(105);
    expect(s.y).toBe(100);
  });

  it("moves 13.33 px at speed 400", () => {
    const s = stepPlayer(player(100, 100, 400), KEY_RIGHT, DT, world());
    expect(s.x).toBeCloseTo(100 + 400 / 30, 5);
  });

  it("diagonal is speed on both axes", () => {
    const s = stepPlayer(player(100, 100), KEY_RIGHT | KEY_DOWN, DT, world());
    expect(s.x).toBe(105);
    expect(s.y).toBe(105);
  });

  it("down wins over up, right over left", () => {
    const keys = KEY_UP | KEY_DOWN | KEY_LEFT | KEY_RIGHT;
    const s = stepPlayer(player(100, 100), keys, DT, world());
    expect(s.x).toBe(105);
    expect(s.y).toBe(105);
  });

  it("stops at the contact edge of a wall", () => {
    const w = world((c, r) => c === 5 && r === 2);
    const s = stepPlayer(player(150, 87.5, 400), KEY_RIGHT, DT, w);
    expect(s.x).toBe(175 - BODY_SIZE / 2);
    expect(s.x).toBe(159);
  });

  it("slides along a wall", () => {
    const w = world(c => c === 5);
    const s = stepPlayer(player(159, 100), KEY_RIGHT | KEY_DOWN, DT, w);
    expect(s.x).toBe(159);
    expect(s.y).toBe(105);
  });

  it("treats out-of-grid cells as solid", () => {
    const s = stepPlayer(player(16, 100), KEY_LEFT, DT, world());
    expect(s.x).toBe(16);
  });

  it("a bomb blocks like a wall", () => {
    const w = world(() => false, [{ id: "b", col: 5, row: 2 }]);
    const s = stepPlayer(player(160, 87.5, 400), KEY_RIGHT, DT, w);
    expect(s.x).toBe(163);
  });

  it("a bomb in walkOff does not block, and leaves walkOff once the body left it", () => {
    const bomb = { id: "b", col: 5, row: 2 };
    const w = world(() => false, [bomb]);
    const cx = 5 * TILE_SIZE + TILE_SIZE / 2;
    const cy = 2 * TILE_SIZE + TILE_SIZE / 2;
    let s = player(cx, cy, 150, ["b"]);
    s = stepPlayer(s, KEY_RIGHT, DT, w);
    expect(s.walkOff).toEqual(["b"]);
    for (let i = 0; i < 20; i++) {
      s = stepPlayer(s, KEY_RIGHT, DT, w);
    }
    expect(s.x).toBeGreaterThan(cx + 20);
    expect(s.walkOff).toEqual([]);
    let blocked = s;
    for (let i = 0; i < 40; i++) {
      blocked = stepPlayer(blocked, KEY_LEFT, DT, w);
    }
    expect(blocked.x).toBeCloseTo(
      bomb.col * TILE_SIZE + TILE_SIZE / 2 + 13.5 + 16,
      5,
    );
  });

  it("drops walkOff ids of bombs that no longer exist", () => {
    const s = stepPlayer(
      player(100, 100, 150, ["gone"]),
      KEY_RIGHT,
      DT,
      world(),
    );
    expect(s.walkOff).toEqual([]);
  });

  it("no push-out from an overlap that existed before the step", () => {
    const w = world(() => false, [{ id: "b", col: 5, row: 2 }]);
    const start = player(5 * TILE_SIZE + 17.5 - 10, 87.5);
    const s = stepPlayer(start, KEY_LEFT, DT, w);
    expect(s.x).toBe(start.x - 5);
  });

  it("is pure", () => {
    const start = player(100, 100);
    const s = stepPlayer(start, KEY_RIGHT, DT, world());
    expect(s).not.toBe(start);
    expect(start.x).toBe(100);
  });
});

describe("overlapArea", () => {
  it("returns the intersection area", () => {
    expect(overlapArea(bodyBox(100, 100), bodyBox(110, 100))).toBe(22 * 32);
  });

  it("returns 0 for touching edges", () => {
    expect(overlapArea(bodyBox(100, 100), bodyBox(132, 100))).toBe(0);
  });
});
