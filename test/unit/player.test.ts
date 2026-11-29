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

  // The server held RIGHT for 2 ticks while the client's inputs were late.
  function holdTwoTicks() {
    const player = newPlayer();
    player.queueInput(1, KEY_RIGHT);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    return player;
  }

  it("late inputs equal to the held keys pay back the hold steps", () => {
    const player = holdTwoTicks();
    player.queueInput(2, KEY_RIGHT);
    player.queueInput(3, KEY_RIGHT);
    player.queueInput(4, KEY_RIGHT);
    // Seq 2 and 3 match the 2 hold steps: only seq 4 moves the player.
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(4);
    player.queueInput(5, 0);
    expect(player.nextKeys()).toBe(0);
    expect(player.lastSeq).toBe(5);
  });

  it("a late input with other keys is not skipped and clears the debt", () => {
    const player = holdTwoTicks();
    player.queueInput(2, 0);
    expect(player.nextKeys()).toBe(0);
    expect(player.lastSeq).toBe(2);
    player.queueInput(3, KEY_RIGHT);
    player.queueInput(4, KEY_RIGHT);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(3);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(4);
  });

  it("a late input with the bomb bit is never skipped", () => {
    const player = holdTwoTicks();
    player.queueInput(2, KEY_RIGHT | KEY_BOMB);
    player.queueInput(3, KEY_RIGHT);
    expect(player.nextKeys()).toBe(KEY_RIGHT | KEY_BOMB);
    expect(player.lastSeq).toBe(2);
    // The bomb input cleared the debt: seq 3 moves the player.
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(3);
  });

  it("skipping every queued input holds again for this tick", () => {
    const player = holdTwoTicks();
    player.queueInput(2, KEY_RIGHT);
    // Seq 2 pays one hold step; the queue is empty, so the player holds.
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(2);
    player.queueInput(3, KEY_RIGHT);
    player.queueInput(4, KEY_RIGHT);
    player.queueInput(5, KEY_RIGHT);
    // Debt is 2 again: seq 3 and 4 are skipped, seq 5 moves.
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(5);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    player.queueInput(6, 0);
    expect(player.nextKeys()).toBe(0);
  });

  it("the debt never exceeds INPUT_HOLD_TICKS", () => {
    const player = newPlayer();
    player.queueInput(1, KEY_RIGHT);
    player.nextKeys();
    // INPUT_HOLD_TICKS hold steps, then 5 ticks without movement.
    for (let i = 0; i < INPUT_HOLD_TICKS + 5; i++) {
      player.nextKeys();
    }
    let seq = 1;
    const queue = (count: number) => {
      for (let i = 0; i < count; i++) {
        player.queueInput(++seq, KEY_RIGHT);
      }
    };
    // Debt 10: 6 inputs are skipped, then the player holds (debt 5).
    queue(6);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(7);
    // 5 inputs pay the debt; the 6th moves.
    queue(6);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(13);
    // No debt left: each input moves once.
    queue(2);
    expect(player.nextKeys()).toBe(KEY_RIGHT);
    expect(player.lastSeq).toBe(14);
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
