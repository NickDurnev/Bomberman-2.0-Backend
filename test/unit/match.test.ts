import { describe, expect, it } from "vitest";
import { DT, SPEED, TILE_SIZE } from "@/constants";
import { Game } from "@/entity/game";
import Player from "@/entity/player";
import { Portal } from "@/entity/portal";
import { Spoil } from "@/entity/spoil";
import {
  type FireCell,
  MatchSim,
  type SimEvent,
  type TickResult,
} from "@/sim/match";
import { KEY_BOMB, KEY_RIGHT } from "@/sim/step";

// small_map row 5, cols 3..10 is an open corridor; row 3, cols 5..8 too.
const ROW = 5;

function centre(col: number, row: number) {
  return {
    x: col * TILE_SIZE + TILE_SIZE / 2,
    y: row * TILE_SIZE + TILE_SIZE / 2,
  };
}

function setup(count = 2) {
  const game = new Game({
    mapName: "small_map",
    gameName: "match-unit",
    isPortalsEnabled: false,
    isDelaySpoilEnabled: false,
  });
  for (let i = 0; i < count; i++) {
    game.players.push(
      new Player({
        id: `p${i}`,
        skin: "",
        name: `P${i}`,
        spawn: { x: 0, y: 0 },
        spawnOnGrid: { row: 1, col: 1 },
      } as ConstructorParameters<typeof Player>[0]),
    );
  }
  moveTo(game.players[0], 3, ROW);
  if (count > 1) {
    moveTo(game.players[1], 6, 3);
  }
  const sim = new MatchSim(game, () => 0);
  return { game, sim, p0: game.players[0] };
}

function moveTo(player: Player, col: number, row: number) {
  const { x, y } = centre(col, row);
  player.x = x;
  player.y = y;
}

let seq = 0;
function press(player: Player, keys: number) {
  seq++;
  player.queueInput(seq, keys);
}

function stepUntil(sim: MatchSim, tick: number): TickResult[] {
  const results: TickResult[] = [];
  while (sim.tick < tick) {
    results.push(sim.step());
  }
  return results;
}

function named<N extends SimEvent["name"]>(
  results: TickResult | TickResult[],
  name: N,
): Extract<SimEvent, { name: N }>[] {
  const list = Array.isArray(results) ? results : [results];
  return list.flatMap(r =>
    r.events.filter(
      (e): e is Extract<SimEvent, { name: N }> => e.name === name,
    ),
  );
}

describe("MatchSim", () => {
  it("assigns idx in join order and the first step is t 1", () => {
    const { game, sim } = setup();
    expect(game.players.map(p => p.idx)).toEqual([0, 1]);
    expect(sim.tick).toBe(0);
    const result = sim.step();
    expect(result.t).toBe(1);
    expect(result.state.t).toBe(1);
    expect(sim.tick).toBe(1);
  });

  it("input moves the player and the snapshot carries x, y, seq", () => {
    const { sim, p0 } = setup();
    const x0 = p0.x;
    const y0 = p0.y;
    p0.queueInput(1, KEY_RIGHT);
    const result = sim.step();
    expect(result.state.p[0]).toEqual([
      0,
      Math.round(x0 + 5),
      Math.round(y0),
      1,
    ]);
    expect(result.state.p).toHaveLength(2);
  });

  it("after an input gap the distance equals the input steps sent", () => {
    const { sim, p0 } = setup();
    const x0 = p0.x;
    p0.queueInput(1, KEY_RIGHT);
    sim.step();
    // Two ticks without input: the server holds RIGHT.
    sim.step();
    sim.step();
    // The late inputs arrive with the release.
    p0.queueInput(2, KEY_RIGHT);
    p0.queueInput(3, KEY_RIGHT);
    p0.queueInput(4, KEY_RIGHT);
    p0.queueInput(5, 0);
    for (let i = 0; i < 15; i++) {
      sim.step();
    }
    // 4 RIGHT inputs sent: 4 steps of 5 px.
    expect(p0.x).toBe(x0 + 5 * 4);
    expect(p0.lastSeq).toBe(5);
  });

  it("bomb bit places one bomb with exempt owner", () => {
    const { game, sim, p0 } = setup();
    press(p0, KEY_BOMB);
    const result = sim.step();
    const shows = named(result, "show bomb");
    expect(shows).toHaveLength(1);
    expect(shows[0].payload).toMatchObject({
      playerId: "p0",
      col: 3,
      row: ROW,
      delay: 2000,
      t: 1,
      exempt: [0],
    });
    expect(game.bombs.size).toBe(1);
    expect(p0.activeBombs).toBe(1);
    expect(p0.walkOff).toEqual([shows[0].payload.bomb_id]);
  });

  it("fuse is 60 ticks at delay 2000", () => {
    const { game, sim, p0 } = setup();
    press(p0, KEY_BOMB);
    sim.step();
    expect(named(stepUntil(sim, 60), "detonate bomb")).toHaveLength(0);
    const result = sim.step();
    const detonations = named(result, "detonate bomb");
    expect(detonations).toHaveLength(1);
    expect(detonations[0].payload).toMatchObject({ playerId: "p0", t: 61 });
    expect(game.bombs.size).toBe(0);
    expect(p0.activeBombs).toBe(0);
  });

  it("a bomb limit of 1 refuses a second bomb", () => {
    const { game, sim, p0 } = setup();
    press(p0, KEY_BOMB);
    sim.step();
    moveTo(p0, 5, ROW);
    stepUntil(sim, 20);
    press(p0, KEY_BOMB);
    expect(named(sim.step(), "show bomb")).toHaveLength(0);
    expect(game.bombs.size).toBe(1);
  });

  it("one bomb per cell", () => {
    const { game, sim, p0 } = setup();
    p0.bombs = 2;
    press(p0, KEY_BOMB);
    sim.step();
    stepUntil(sim, 20);
    press(p0, KEY_BOMB);
    expect(named(sim.step(), "show bomb")).toHaveLength(0);
    expect(game.bombs.size).toBe(1);
  });

  it("cooldown 6 ticks at speed 150", () => {
    const { game, sim, p0 } = setup();
    p0.bombs = 2;
    press(p0, KEY_BOMB);
    sim.step();
    moveTo(p0, 5, ROW);
    stepUntil(sim, 5);
    press(p0, KEY_BOMB);
    expect(named(sim.step(), "show bomb")).toHaveLength(0);
    press(p0, KEY_BOMB);
    const result = sim.step();
    expect(result.t).toBe(7);
    expect(named(result, "show bomb")).toHaveLength(1);
    expect(game.bombs.size).toBe(2);
  });

  it("chain of three detonates in the same tick, in order", () => {
    const { sim, p0 } = setup();
    p0.bombs = 3;
    const ids: string[] = [];
    for (const col of [3, 4, 5]) {
      moveTo(p0, col, ROW);
      press(p0, KEY_BOMB);
      ids.push(named(sim.step(), "show bomb")[0].payload.bomb_id);
      stepUntil(sim, sim.tick + 6);
    }
    const results = stepUntil(sim, 61);
    const detonations = named(results, "detonate bomb");
    expect(detonations.map(d => d.payload.bomb_id)).toEqual(ids);
    expect(detonations.map(d => d.payload.t)).toEqual([61, 61, 61]);
  });

  it("a bomb placed into burning fire keeps its fuse", () => {
    const { sim, p0 } = setup();
    press(p0, KEY_BOMB);
    sim.step();
    // Fire kills now: keep p0 out of the death check on tick 61, then let it
    // place a bomb on tick 62 (placement runs before the death check).
    stepUntil(sim, 60);
    p0.transitUntil = 62;
    sim.step();
    moveTo(p0, 4, ROW);
    expect(sim.fire.some(f => f.col === 4 && f.row === ROW)).toBe(true);
    press(p0, KEY_BOMB);
    const placed = sim.step();
    expect(named(placed, "show bomb")).toHaveLength(1);
    expect(named(stepUntil(sim, 121), "detonate bomb")).toHaveLength(0);
    const result = sim.step();
    expect(result.t).toBe(122);
    expect(named(result, "detonate bomb")).toHaveLength(1);
  });

  it("fire lasts 8 ticks", () => {
    const { sim, p0 } = setup();
    press(p0, KEY_BOMB);
    sim.step();
    stepUntil(sim, 60);
    expect(sim.fire).toHaveLength(0);
    sim.step();
    expect(sim.fire.length).toBeGreaterThan(0);
    expect(sim.fire[0]).toMatchObject({ ownerId: "p0", startTick: 61 });
    stepUntil(sim, 68);
    expect(sim.fire.length).toBeGreaterThan(0);
    sim.step();
    expect(sim.fire).toHaveLength(0);
  });

  it("the owner leaves during the fuse", () => {
    const { game, sim, p0 } = setup();
    press(p0, KEY_BOMB);
    sim.step();
    game.removePlayer("p0");
    const results = stepUntil(sim, 61);
    const detonations = named(results, "detonate bomb");
    expect(detonations).toHaveLength(1);
    expect(detonations[0].payload).toMatchObject({ playerId: "p0", t: 61 });
    expect(results[results.length - 1].state.p).toHaveLength(1);
  });

  describe("deaths, pick-ups and portals", () => {
    // Fire cell (8, ROW): its box is x 284..311, y 179..206.
    function addFire(
      sim: MatchSim,
      ownerId: string,
      bombSeq: number,
      startTick = sim.tick + 1,
      col = 8,
    ): void {
      (sim.fire as FireCell[]).push({
        col,
        row: ROW,
        ownerId,
        startTick,
        bombSeq,
      });
    }

    // Puts the body at the right edge of fire cell (8, ROW), overlapping
    // w px in x and 10 px in y.
    function overlap(player: Player, w: number) {
      player.x = 311 - w + 16;
      player.y = 206 - 10 + 16;
    }

    it("death needs 10 % overlap", () => {
      const { sim, p0 } = setup();
      addFire(sim, "p1", 1);
      overlap(p0, 10);
      const first = sim.step();
      expect(first.deaths).toEqual([]);
      expect(p0.isAlive).toBe(true);
      overlap(p0, 10.3);
      const second = sim.step();
      expect(second.deaths).toEqual([
        { playerId: "p0", killerId: "p1", col: 9, row: 6 },
      ]);
      expect(p0.isAlive).toBe(false);
    });

    it("killer is the earliest fire", () => {
      const { sim, p0 } = setup();
      addFire(sim, "pB", 5, 1);
      addFire(sim, "pA", 9, 1);
      addFire(sim, "pOld", 12, 0, 8);
      overlap(p0, 20);
      const result = sim.step();
      expect(result.deaths[0].killerId).toBe("pOld");
    });

    it("two players die in one tick", () => {
      const { sim, game } = setup();
      addFire(sim, "p0", 1);
      overlap(game.players[0], 20);
      overlap(game.players[1], 20);
      const result = sim.step();
      expect(result.deaths.map(d => d.playerId)).toEqual(["p0", "p1"]);
      expect(result.state.p).toHaveLength(0);
    });

    it("a player who stays in fire dies once", () => {
      const { sim, p0 } = setup();
      addFire(sim, "p1", 1);
      overlap(p0, 20);
      const results = [sim.step(), sim.step(), sim.step()];
      expect(results.map(r => r.deaths.length)).toEqual([1, 0, 0]);
      expect(p0.isAlive).toBe(false);
    });

    it("dead players send no input effect", () => {
      const { sim, p0 } = setup();
      p0.dead();
      const x = p0.x;
      press(p0, KEY_RIGHT | KEY_BOMB);
      const result = sim.step();
      expect(p0.x).toBe(x);
      expect(named(result, "show bomb")).toHaveLength(0);
      expect(sim.game.bombs.size).toBe(0);
    });

    it("pick-up applies SPEED and emits spoil was picked", () => {
      const { game, sim, p0 } = setup();
      const spoil = new Spoil(ROW, 4, false);
      spoil.spoil_type = SPEED;
      game.addSpoil(spoil);
      moveTo(p0, 4, ROW);
      const result = sim.step();
      expect(named(result, "spoil was picked")[0].payload).toEqual({
        player_id: "p0",
        spoil_id: spoil.id,
        spoil_type: SPEED,
        t: 1,
      });
      expect(game.findSpoil(spoil.id)).toBeUndefined();
      expect(p0.speed).toBe(175);
      const x = p0.x;
      p0.queueInput(100, KEY_RIGHT);
      sim.step();
      expect(p0.x - x).toBeCloseTo(175 * DT, 5);
    });

    it("a player who dies this tick does not pick up", () => {
      const { game, sim, p0 } = setup();
      const spoil = new Spoil(ROW, 9, false);
      game.addSpoil(spoil);
      addFire(sim, "p1", 1);
      overlap(p0, 20);
      const result = sim.step();
      expect(result.deaths).toHaveLength(1);
      expect(named(result, "spoil was picked")).toHaveLength(0);
    });

    it("portal teleports with until = t + 15 and blocks the next 90 ticks", () => {
      const { game, sim, p0 } = setup();
      game.addPortal(new Portal(ROW, 3));
      game.addPortal(new Portal(ROW, 8));
      const first = sim.step();
      const tele = named(first, "teleport player");
      expect(tele).toHaveLength(1);
      expect(tele[0].payload).toEqual({
        player_id: "p0",
        x: 8 * TILE_SIZE + 17.5,
        y: ROW * TILE_SIZE + 17.5,
        t: 1,
        until: 16,
      });
      expect(p0.x).toBe(8 * TILE_SIZE + 17.5);
      expect(p0.transitUntil).toBe(16);
      expect(p0.lastTeleportTick).toBe(1);
      const results = stepUntil(sim, 90);
      expect(named(results, "teleport player")).toHaveLength(0);
      const again = sim.step();
      expect(again.t).toBe(91);
      expect(named(again, "teleport player")).toHaveLength(1);
    });

    it("one portal alone does not teleport", () => {
      const { game, sim } = setup();
      game.addPortal(new Portal(ROW, 3));
      expect(named(sim.step(), "teleport player")).toHaveLength(0);
    });

    it("in transit the player ignores input and survives fire", () => {
      const { game, sim, p0 } = setup();
      game.addPortal(new Portal(ROW, 3));
      game.addPortal(new Portal(ROW, 8));
      sim.step();
      const { x, y } = p0;
      addFire(sim, "p1", 1);
      p0.queueInput(50, KEY_RIGHT | KEY_BOMB);
      const results = stepUntil(sim, 15);
      expect(p0.x).toBe(x);
      expect(p0.y).toBe(y);
      expect(p0.isAlive).toBe(true);
      expect(results.flatMap(r => r.deaths)).toEqual([]);
      expect(named(results, "show bomb")).toHaveLength(0);
    });

    it("a body that overlaps the 35 px cell but not the 27 px box does not teleport", () => {
      const { game, sim, p0 } = setup();
      game.addPortal(new Portal(ROW, 3));
      game.addPortal(new Portal(ROW, 8));
      // Portal box 27 px: x 108..135. Body left edge 137 is inside the cell (..140) only.
      p0.x = 137 + 16;
      p0.y = ROW * TILE_SIZE + TILE_SIZE / 2;
      expect(named(sim.step(), "teleport player")).toHaveLength(0);
    });

    it("input queued before or during transit does not play back", () => {
      const { game, sim, p0 } = setup();
      game.addPortal(new Portal(ROW, 3));
      game.addPortal(new Portal(ROW, 8));
      press(p0, KEY_RIGHT);
      press(p0, KEY_RIGHT);
      sim.step();
      expect(p0.transitUntil).toBe(16);
      const lastQueued = seq;
      press(p0, KEY_RIGHT);
      stepUntil(sim, 17);
      expect(p0.lastSeq).toBe(lastQueued + 1);
      const { x, y } = p0;
      stepUntil(sim, 25);
      expect(p0.x).toBe(x);
      expect(p0.y).toBe(y);
    });

    it("killer tie-break: equal startTick, lower bombSeq wins", () => {
      const { sim, p0 } = setup();
      addFire(sim, "pHigh", 7, 1);
      addFire(sim, "pLow", 3, 1);
      overlap(p0, 20);
      expect(sim.step().deaths[0].killerId).toBe("pLow");
    });
  });

  describe("frozen players after the match ends", () => {
    it("queued and held input does not move the player, and seq advances", () => {
      const { sim, p0 } = setup();
      p0.queueInput(1, KEY_RIGHT);
      sim.step();
      const x = p0.x;
      p0.queueInput(2, KEY_RIGHT);
      p0.queueInput(3, KEY_RIGHT | KEY_BOMB);
      sim.freezePlayers();
      const results = stepUntil(sim, sim.tick + 10);
      expect(p0.x).toBe(x);
      expect(p0.lastSeq).toBe(3);
      expect(results[0].state.p[0][3]).toBe(3);
      expect(named(results, "show bomb")).toHaveLength(0);
    });

    it("a player in fire does not die and picks up nothing", () => {
      const { game, sim, p0 } = setup();
      const spoil = new Spoil(ROW, 3, false);
      game.addSpoil(spoil);
      (sim.fire as FireCell[]).push({
        col: 3,
        row: ROW,
        ownerId: "p1",
        startTick: 1,
        bombSeq: 1,
      });
      sim.freezePlayers();
      const result = sim.step();
      expect(result.deaths).toEqual([]);
      expect(p0.isAlive).toBe(true);
      expect(named(result, "spoil was picked")).toHaveLength(0);
      expect(game.findSpoil(spoil.id)).toBeDefined();
    });

    it("a bomb still detonates and its fire burns", () => {
      const { sim, p0 } = setup();
      press(p0, KEY_BOMB);
      sim.step();
      sim.freezePlayers();
      const results = stepUntil(sim, 61);
      expect(named(results, "detonate bomb")).toHaveLength(1);
      expect(sim.fire.length).toBeGreaterThan(0);
      expect(results[results.length - 1].deaths).toEqual([]);
      expect(p0.isAlive).toBe(true);
    });

    it("a frozen player does not take a portal", () => {
      const { game, sim, p0 } = setup();
      game.addPortal(new Portal(ROW, 3));
      game.addPortal(new Portal(ROW, 8));
      sim.freezePlayers();
      const x = p0.x;
      const result = sim.step();
      expect(named(result, "teleport player")).toHaveLength(0);
      expect(p0.x).toBe(x);
    });
  });
});
