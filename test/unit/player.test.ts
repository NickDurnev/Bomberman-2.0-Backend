import { describe, expect, it } from "vitest";
import {
  BOMBS,
  DELAY,
  INITIAL_BOMBS,
  INITIAL_DELAY,
  INITIAL_POWER,
  INITIAL_SPEED,
  INPUT_HOLD_TICKS,
  MAX_SPEED,
  MIN_DELAY,
  POWER,
  SPEED,
  STEP_BOMBS,
  STEP_DELAY,
  STEP_POWER,
  STEP_SPEED,
} from "@/constants";
import Player from "@/entity/player";
import { KEY_BOMB, KEY_RIGHT, KEY_UP } from "@/sim/step";

function newPlayer() {
  return new Player({
    id: "p1",
    skin: "",
    name: "P1",
    spawn: { x: 0, y: 0 },
    spawnOnGrid: { row: 1, col: 1 },
  } as ConstructorParameters<typeof Player>[0]);
}

describe("Player", () => {
  it("POWER adds STEP_POWER", () => {
    const player = newPlayer();
    player.pickSpoil(POWER);
    expect(player.power).toBe(INITIAL_POWER + STEP_POWER);
  });

  it("DELAY lowers the fuse by STEP_DELAY down to MIN_DELAY", () => {
    const player = newPlayer();
    player.pickSpoil(DELAY);
    expect(player.delay).toBe(INITIAL_DELAY - STEP_DELAY);
    for (let i = 0; i < 30; i++) {
      player.pickSpoil(DELAY);
    }
    expect(player.delay).toBe(MIN_DELAY);
  });

  it("SPEED spoil adds 25 up to 400; BOMBS spoil adds 1", () => {
    const player = newPlayer();
    player.pickSpoil(SPEED);
    expect(player.speed).toBe(INITIAL_SPEED + STEP_SPEED);
    for (let i = 0; i < 30; i++) {
      player.pickSpoil(SPEED);
    }
    expect(player.speed).toBe(MAX_SPEED);
    player.pickSpoil(BOMBS);
    expect(player.bombs).toBe(INITIAL_BOMBS + STEP_BOMBS);
    expect(player.power).toBe(INITIAL_POWER);
    expect(player.delay).toBe(INITIAL_DELAY);
  });

  it("nextKeys returns queued inputs in order and records lastSeq", () => {
    const player = newPlayer();
    player.queueInput(1, KEY_RIGHT);
    player.queueInput(2, KEY_UP);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.nextKeys()).toBe(KEY_UP);
    expect(player.lastSeq).toBe(2);
  });

  it("old or repeated seq is ignored", () => {
    const player = newPlayer();
    player.queueInput(3, KEY_RIGHT);
    player.queueInput(2, KEY_UP);
    player.queueInput(3, KEY_UP);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(3);
    player.queueInput(3, KEY_UP);
    player.queueInput(1, KEY_UP);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
  });

  it("queue keeps the newest INPUT_QUEUE_CAP inputs", () => {
    const player = newPlayer();
    for (let seq = 1; seq <= 8; seq++) {
      player.queueInput(seq, seq);
    }
    expect(player.nextKeys()).toBe(3);
    expect(player.lastSeq).toBe(3);
  });

  it("empty queue repeats the last movement keys without bomb for INPUT_HOLD_TICKS ticks", () => {
    const player = newPlayer();
    player.queueInput(1, KEY_RIGHT | KEY_BOMB);
    expect(player.nextKeys()).toBe(KEY_RIGHT | KEY_BOMB);
    for (let i = 0; i < INPUT_HOLD_TICKS; i++) {
      expect(player.nextKeys()).toBe(KEY_RIGHT);
    }
    expect(player.nextKeys()).toBe(0);
  });

  it("spawn centre", () => {
    const player = new Player({
      id: "p1",
      skin: "",
      name: "P1",
      spawn: { x: 70, y: 105 },
      spawnOnGrid: { row: 2, col: 1 },
    });
    expect(player.x).toBe(52.5);
    expect(player.y).toBe(87.5);
  });

  it("JSON has idx, x, y and no queue", () => {
    const player = newPlayer();
    player.queueInput(1, KEY_RIGHT);
    const json = JSON.parse(JSON.stringify(player));
    expect(json.idx).toBe(-1);
    expect(json.x).toBe(-17.5);
    expect(json.y).toBe(-17.5);
    expect(json.id).toBe("p1");
    expect(json.kills).toEqual([]);
    for (const key of [
      "queue",
      "inputs",
      "speed",
      "bombs",
      "activeBombs",
      "lastSeq",
      "walkOff",
      "bombReadyTick",
      "transitUntil",
      "lastTeleportTick",
    ]) {
      expect(json).not.toHaveProperty(key);
    }
    expect(Object.keys(json).sort()).toEqual(
      [
        "id",
        "skin",
        "name",
        "spawn",
        "spawnOnGrid",
        "isAlive",
        "delay",
        "power",
        "isTop3",
        "kills",
        "idx",
        "x",
        "y",
      ].sort(),
    );
  });

  it("kill ignores the player's own id", () => {
    const player = newPlayer();
    player.kill("p1");
    expect(player.kills).toEqual([]);
  });

  it("kill records another player", () => {
    const player = newPlayer();
    player.kill("p2");
    expect(player.kills).toEqual(["p2"]);
  });
});
