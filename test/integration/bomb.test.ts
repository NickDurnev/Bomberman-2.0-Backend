import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DESTRUCTIBLE_CELL,
  EMPTY_CELL,
  INITIAL_DELAY,
  msToTicks,
  TILE_SIZE,
} from "@/constants";
import { KEY_BOMB } from "@/sim/step";
import {
  expectNoEvent,
  runningGame,
  sendInput,
  startTwoPlayerGame,
  waitFor,
} from "../helpers/players";
import { startTestServer, TestServer } from "../helpers/server";

type Cell = { row: number; col: number };
type ShowBomb = {
  bomb_id: string;
  playerId: string;
  col: number;
  row: number;
  delay: number;
  t: number;
  exempt: number[];
};
type BlastedCell = {
  row: number;
  col: number;
  type: string;
  destroyed: boolean;
};
type DetonateBomb = {
  bomb_id: string;
  playerId: string;
  blastedCells: BlastedCell[];
  t: number;
};

// The fuse, with room for a slow machine.
const FUSE_TIMEOUT_MS = INITIAL_DELAY + 1500;

// An empty cell with a box on one side.
function emptyCellBesideBox(map: number[][]): { bomb: Cell; box: Cell } {
  const sides = [
    { row: -1, col: 0 },
    { row: 0, col: 1 },
    { row: 1, col: 0 },
    { row: 0, col: -1 },
  ];
  for (let row = 0; row < map.length; row++) {
    for (let col = 0; col < map[row].length; col++) {
      if (map[row][col] !== EMPTY_CELL) {
        continue;
      }
      for (const side of sides) {
        const box = { row: row + side.row, col: col + side.col };
        if (map[box.row]?.[box.col] === DESTRUCTIBLE_CELL) {
          return { bomb: { row, col }, box };
        }
      }
    }
  }
  throw new Error("the map has no box beside an empty cell");
}

describe("bombs", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("bomb bit → show bomb with t and exempt, then detonate bomb about 60 ticks later", async () => {
    const { p1, p2, launch } = await startTwoPlayerGame(server.url);
    const me = launch.players.find(player => player.id === p1.id);
    if (!me) {
      throw new Error("p1 is not in launch game");
    }
    const cell = {
      col: Math.floor(me.x / TILE_SIZE),
      row: Math.floor(me.y / TILE_SIZE),
    };

    const shown = Promise.all([
      waitFor<ShowBomb>(p1.socket, "show bomb"),
      waitFor<ShowBomb>(p2.socket, "show bomb"),
    ]);
    const detonated = waitFor<DetonateBomb>(
      p2.socket,
      "detonate bomb",
      FUSE_TIMEOUT_MS,
    );
    sendInput(p1, 1, KEY_BOMB);
    const [own, other] = await shown;

    expect(own).toEqual({
      bomb_id: expect.any(String),
      playerId: p1.id,
      col: cell.col,
      row: cell.row,
      delay: INITIAL_DELAY,
      t: expect.any(Number),
      exempt: [me.idx],
    });
    expect(other).toEqual(own);

    const blast = await detonated;
    expect(blast.bomb_id).toBe(own.bomb_id);
    expect(blast.playerId).toBe(p1.id);
    expect(blast.t - own.t).toBe(msToTicks(INITIAL_DELAY));
    expect(blast.t - own.t).toBe(60);
    expect(
      blast.blastedCells.find(
        blasted => blasted.row === cell.row && blasted.col === cell.col,
      ),
    ).toMatchObject({ type: "explosion_center", destroyed: false });
  });

  it("a blasted box is reported destroyed", async () => {
    const { p1, gameId } = await startTwoPlayerGame(server.url);
    const game = await runningGame(gameId);
    const { bomb, box } = emptyCellBesideBox(game.shadow_map);
    const player = game.players.find(entry => entry.id === p1.id);
    if (!player) {
      throw new Error("p1 is not in the game");
    }
    player.x = bomb.col * TILE_SIZE + TILE_SIZE / 2;
    player.y = bomb.row * TILE_SIZE + TILE_SIZE / 2;

    const detonated = waitFor<DetonateBomb>(
      p1.socket,
      "detonate bomb",
      FUSE_TIMEOUT_MS,
    );
    sendInput(p1, 1, KEY_BOMB);
    const blast = await detonated;

    const boxCell = blast.blastedCells.find(
      blasted => blasted.row === box.row && blasted.col === box.col,
    );
    expect(boxCell?.destroyed).toBe(true);
  });

  it("create bomb and detonate bomb by blast have no effect", async () => {
    const { p1, p2, gameId, launch } = await startTwoPlayerGame(server.url);
    const me = launch.players.find(player => player.id === p1.id);
    if (!me) {
      throw new Error("p1 is not in launch game");
    }

    const none = Promise.all([
      expectNoEvent(p2.socket, "show bomb"),
      expectNoEvent(p2.socket, "detonate bomb"),
    ]);
    p1.socket.emit("create bomb", {
      playerId: p1.id,
      gameId,
      col: Math.floor(me.x / TILE_SIZE),
      row: Math.floor(me.y / TILE_SIZE),
    });
    p2.socket.emit("detonate bomb by blast", {
      bomb_id: "missing",
      gameId,
      playerId: p1.id,
    });
    await none;
  });
});
