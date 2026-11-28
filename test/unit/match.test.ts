import { describe, expect, it } from "vitest";
import { TILE_SIZE } from "@/constants";
import { Game } from "@/entity/game";
import Player from "@/entity/player";
import { MatchSim, type SimEvent, type TickResult } from "@/sim/match";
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
    moveTo(p0, 4, ROW);
    stepUntil(sim, 61);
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
});
