import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  DESTRUCTIBLE_CELL,
  EMPTY_CELL,
  FIRE_TICKS,
  INITIAL_DELAY,
  POWER,
  TICK_MS,
  TILE_SIZE,
} from "@/constants";
import { KEY_BOMB, KEY_DOWN, KEY_LEFT, KEY_RIGHT, KEY_UP } from "@/sim/step";
import {
  emitAck,
  runningGame,
  sendInput,
  startTwoPlayerGame,
  waitFor,
} from "../helpers/players";
import { startTestServer, TestServer } from "../helpers/server";

type Spoil = { id: string; row: number; col: number; spoil_type: number };
type Cell = { row: number; col: number };
type BlastedCell = Cell & { destroyed: boolean; spoil: Spoil | null };
type DetonateBomb = { bomb_id: string; blastedCells: BlastedCell[] };
type SpoilPicked = {
  player_id: string;
  spoil_id: string;
  spoil_type: number;
  t: number;
};
type CurrentGame = { players: { id: string; power: number }[] };

const FUSE_TIMEOUT_MS = INITIAL_DELAY + 1500;

const SIDES = [
  { row: -1, col: 0, key: KEY_UP },
  { row: 0, col: 1, key: KEY_RIGHT },
  { row: 1, col: 0, key: KEY_DOWN },
  { row: 0, col: -1, key: KEY_LEFT },
];

// An empty cell with a box on one side, and the key that walks into the box.
function emptyCellBesideBox(map: number[][]) {
  for (let row = 0; row < map.length; row++) {
    for (let col = 0; col < map[row].length; col++) {
      if (map[row][col] !== EMPTY_CELL) {
        continue;
      }
      for (const side of SIDES) {
        const box = { row: row + side.row, col: col + side.col };
        if (map[box.row]?.[box.col] === DESTRUCTIBLE_CELL) {
          return { bomb: { row, col }, box, key: side.key };
        }
      }
    }
  }
  throw new Error("the map has no box beside an empty cell");
}

function centre(cell: Cell) {
  return {
    x: cell.col * TILE_SIZE + TILE_SIZE / 2,
    y: cell.row * TILE_SIZE + TILE_SIZE / 2,
  };
}

describe("spoils", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("a player who walks onto a spoil picks it up", async () => {
    const { p1, p2, gameId } = await startTwoPlayerGame(server.url);
    const game = await runningGame(gameId);
    const player = game.players.find(entry => entry.id === p1.id);
    if (!player) {
      throw new Error("p1 is not in the game");
    }
    const spawn = { x: player.x, y: player.y };
    const { bomb, box, key } = emptyCellBesideBox(game.shadow_map);

    // p1 places a bomb beside the box, then the test puts it back on its
    // spawn, out of the blast.
    Object.assign(player, centre(bomb));
    const shown = waitFor(p1.socket, "show bomb");
    sendInput(p1, 1, KEY_BOMB);
    await shown;
    Object.assign(player, spawn);

    // 0.34 passes the 50 % roll and picks index 1 of [SPEED, POWER, BOMBS].
    vi.spyOn(Math, "random").mockReturnValue(0.34);
    const blast = await waitFor<DetonateBomb>(
      p1.socket,
      "detonate bomb",
      FUSE_TIMEOUT_MS,
    );
    vi.restoreAllMocks();
    const boxCell = blast.blastedCells.find(
      cell => cell.row === box.row && cell.col === box.col,
    );
    expect(boxCell?.destroyed).toBe(true);
    const spoil = boxCell?.spoil;
    if (!spoil) {
      throw new Error("the forced roll left no spoil on the destroyed box");
    }
    expect(spoil.spoil_type).toBe(POWER);

    // Wait for the fire to go out, then walk from the bomb cell into the box
    // cell.
    await new Promise(resolve =>
      setTimeout(resolve, (FIRE_TICKS + 2) * TICK_MS),
    );
    Object.assign(player, centre(bomb));
    const picked = waitFor<SpoilPicked>(p2.socket, "spoil was picked");
    for (let seq = 2; seq <= 5; seq++) {
      sendInput(p1, seq, key);
    }

    expect(await picked).toEqual({
      player_id: p1.id,
      spoil_id: spoil.id,
      spoil_type: POWER,
      t: expect.any(Number),
    });
    const current = await emitAck<CurrentGame>(
      p1.socket,
      "get current game",
      gameId,
    );
    expect(current.players.find(entry => entry.id === p1.id)?.power).toBe(2);
  });

  it("pick up spoil has no effect", async () => {
    const { p1, gameId } = await startTwoPlayerGame(server.url);
    const game = await runningGame(gameId);
    // A spoil the client could name; the event must not pick it up.
    game.spoils.set("forged", {
      id: "forged",
      row: 0,
      col: 0,
      spoil_type: POWER,
    } as never);

    p1.socket.emit("pick up spoil", {
      spoil_id: "forged",
      playerId: p1.id,
      gameId,
    });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(game.spoils.has("forged")).toBe(true);
  });
});
