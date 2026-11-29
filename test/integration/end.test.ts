import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { INITIAL_DELAY, POINTS_PER_WIN, TILE_SIZE } from "@/constants";
import { MatchSim } from "@/sim/match";
import { KEY_BOMB, KEY_RIGHT } from "@/sim/step";
import type { EndReason } from "@/types";
import type { LaunchGame, TestPlayer } from "../helpers/players";
import {
  connectPlayer,
  createUser,
  emitAck,
  expectNoEvent,
  runningGame,
  type StateSnapshot,
  sendInput,
  startTwoPlayerGame,
  uniqueName,
  waitFor,
} from "../helpers/players";
import { startTestServer, TestServer } from "../helpers/server";

type ShowTombstone = {
  player_id: string;
  killerId: string;
  tombId: string;
  col: number;
  row: number;
  t: number;
};
type PlayerWin = { winner: { id: string }; t: number };
type EndGame = {
  game_id: string;
  new_game_id: string;
  reason: EndReason;
  prevGameInfo: { texturePack: string };
  t: number | null;
};
type PendingGame = { id: string; texturePack: string };

// The fuse, with room for a slow machine.
const FUSE_TIMEOUT_MS = INITIAL_DELAY + 1500;
// The server sends "end game" 5 s after a win.
const END_GAME_TIMEOUT_MS = INITIAL_DELAY + 8000;
const TEST_TIMEOUT_MS = 20000;

describe("match end", () => {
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

  // The player places a bomb on its own cell and stays: its own fire kills it.
  function bombSelf(player: TestPlayer) {
    sendInput(player, 1, KEY_BOMB);
  }

  // A running game with `count` players, so one death does not end it.
  async function startGameOf(count: number) {
    const players: TestPlayer[] = [];
    for (let i = 1; i <= count; i++) {
      const name = uniqueName(`p${i}`);
      const identity = { name, email: `${name}@example.com` };
      await createUser(server.url, identity);
      players.push(await connectPlayer(server.url, identity));
    }
    const [p1] = players;
    const { game_id: gameId } = await emitAck<{ game_id: string }>(
      p1.socket,
      "create game",
      {
        mapName: "small_map",
        gameName: uniqueName("game"),
        isPortalsEnabled: false,
        isDelaySpoilEnabled: false,
      },
    );
    for (let i = 0; i < players.length; i++) {
      const updates = players
        .slice(0, i + 1)
        .map(player => waitFor(player.socket, "update game"));
      players[i].socket.emit("enter pending game", gameId);
      await Promise.all(updates);
    }
    const timerStarted = players.map(player =>
      waitFor(player.socket, "start timer"),
    );
    p1.socket.emit("start timer", gameId);
    await Promise.all(timerStarted);
    const launched = players.map(player =>
      waitFor<LaunchGame>(player.socket, "launch game"),
    );
    for (const player of players) {
      player.socket.emit("start game", gameId);
    }
    await Promise.all(launched);
    return { players, gameId };
  }

  async function top3Of(player: TestPlayer, gameId: string) {
    const game = await emitAck<{ players: { id: string; isTop3: boolean }[] }>(
      player.socket,
      "get current game",
      gameId,
    );
    return Object.fromEntries(
      game.players.map(entry => [entry.id, entry.isTop3]),
    );
  }

  it(
    "a player in own fire dies → show tombstone, player win, end game win",
    async () => {
      const { p1, p2, gameId } = await startTwoPlayerGame(server.url);

      const tombstones = Promise.all([
        waitFor<ShowTombstone>(p1.socket, "show tombstone", FUSE_TIMEOUT_MS),
        waitFor<ShowTombstone>(p2.socket, "show tombstone", FUSE_TIMEOUT_MS),
      ]);
      const won = waitFor<PlayerWin>(p1.socket, "player win", FUSE_TIMEOUT_MS);
      const ended = waitFor<EndGame>(
        p1.socket,
        "end game",
        END_GAME_TIMEOUT_MS,
      );
      bombSelf(p2);

      const [tombstone, other] = await tombstones;
      expect(tombstone.player_id).toBe(p2.id);
      // Own fire: the killer is the dead player.
      expect(tombstone.killerId).toBe(p2.id);
      expect(tombstone.tombId).toEqual(expect.any(String));
      expect(tombstone.t).toEqual(expect.any(Number));
      expect(other).toEqual(tombstone);

      const win = await won;
      expect(win.winner.id).toBe(p1.id);
      expect(win.t).toBe(tombstone.t);

      const end = await ended;
      expect(end.game_id).toBe(gameId);
      expect(typeof end.new_game_id).toBe("string");
      expect(end.reason).toBe("win");
      expect(end.t).toBeGreaterThanOrEqual(tombstone.t);

      await expectNoEvent(p1.socket, "end game", 1000);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "after player win the winner is frozen: no movement and no death",
    async () => {
      const { p1, p2, gameId } = await startTwoPlayerGame(server.url);
      const game = await runningGame(gameId);

      const won = waitFor<PlayerWin>(p1.socket, "player win", FUSE_TIMEOUT_MS);
      bombSelf(p2);
      const win = await won;
      expect(win.winner.id).toBe(p1.id);

      const winner = game.players.find(player => player.id === p1.id);
      if (!winner) {
        throw new Error("the winner is not in the game");
      }
      const idx = winner.idx;
      const x = Math.round(winner.x);
      const y = Math.round(winner.y);

      const states: StateSnapshot[] = [];
      p1.socket.on("state", (state: StateSnapshot) => {
        states.push(state);
      });
      const tombstones: ShowTombstone[] = [];
      p1.socket.on("show tombstone", (payload: ShowTombstone) => {
        tombstones.push(payload);
      });
      const detonated = waitFor(p1.socket, "detonate bomb", 1000);

      // Inputs that were queued before the win, and a bomb under the winner
      // that is due now.
      winner.queueInput(1000, KEY_RIGHT);
      winner.queueInput(1001, KEY_RIGHT);
      game.addBomb({
        col: Math.floor(winner.x / TILE_SIZE),
        row: Math.floor(winner.y / TILE_SIZE),
        power: 1,
        delay: INITIAL_DELAY,
        seq: 1_000_000,
        placedTick: 0,
        fuseTicks: 1,
        ownerId: p2.id,
      });
      await detonated;
      await new Promise(resolve => setTimeout(resolve, 500));

      expect(winner.isAlive).toBe(true);
      expect(tombstones).toEqual([]);
      expect(states.length).toBeGreaterThan(0);
      for (const state of states) {
        const entry = state.p.find(([index]) => index === idx);
        expect(entry?.slice(1, 3)).toEqual([x, y]);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "two players in one blast die in the same tick → end game draw and no player win",
    async () => {
      const { p1, p2, gameId } = await startTwoPlayerGame(server.url);
      const game = await runningGame(gameId);
      const [first, second] = game.players;
      second.x = first.x;
      second.y = first.y;

      const tombstones: ShowTombstone[] = [];
      p1.socket.on("show tombstone", (payload: ShowTombstone) => {
        tombstones.push(payload);
      });
      const noWin = expectNoEvent(p1.socket, "player win", FUSE_TIMEOUT_MS);
      const ended = waitFor<EndGame>(
        p1.socket,
        "end game",
        END_GAME_TIMEOUT_MS,
      );
      bombSelf(first.id === p1.id ? p1 : p2);

      const end = await ended;
      await noWin;
      expect(end.reason).toBe("draw");
      expect(tombstones.map(entry => entry.player_id).sort()).toEqual(
        [p1.id, p2.id].sort(),
      );
      expect(tombstones[0].t).toBe(tombstones[1].t);
    },
    TEST_TIMEOUT_MS,
  );

  it("a tick that throws logs the game id and ends that game once as a draw", async () => {
    const { p1, gameId } = await startTwoPlayerGame(server.url);
    await waitFor(p1.socket, "state");

    const error = new Error("boom");
    const original = MatchSim.prototype.step;
    let failedSteps = 0;
    vi.spyOn(MatchSim.prototype, "step").mockImplementation(function (
      this: MatchSim,
    ) {
      if (this.game.id === gameId) {
        failedSteps++;
        throw error;
      }
      return original.call(this);
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {
      // Keep the expected error out of the test output.
    });

    const end = await waitFor<EndGame>(p1.socket, "end game");
    expect(end.game_id).toBe(gameId);
    expect(end.reason).toBe("draw");
    await expectNoEvent(p1.socket, "end game", 500);

    expect(failedSteps).toBe(1);
    const tickLogs = logged.mock.calls.filter(
      ([message]) => message === `tick failed: game ${gameId}`,
    );
    expect(tickLogs).toEqual([[`tick failed: game ${gameId}`, error]]);
  });

  it("no state after end game", async () => {
    const { p1, p2, gameId } = await startTwoPlayerGame(server.url);
    await waitFor(p1.socket, "state");

    const ended = waitFor<EndGame>(p1.socket, "end game");
    p2.socket.emit("leave game");
    const end = await ended;
    expect(end.game_id).toBe(gameId);
    expect(end.reason).toBe("disconnect");
    expect(end.t).toEqual(expect.any(Number));

    await expectNoEvent(p1.socket, "state", 500);
  });

  it(
    "input after death does nothing",
    async () => {
      const {
        players: [p1, , p3],
      } = await startGameOf(3);

      const tombstone = waitFor<ShowTombstone>(
        p1.socket,
        "show tombstone",
        FUSE_TIMEOUT_MS,
      );
      bombSelf(p3);
      expect((await tombstone).player_id).toBe(p3.id);

      // Imported here: a static import loads src before the test database.
      const { default: Player } = await import("@/entity/player");
      const queued = vi.spyOn(Player.prototype, "queueInput");
      const noBomb = expectNoEvent(p1.socket, "show bomb", 500);
      sendInput(p3, 2, KEY_RIGHT);
      sendInput(p3, 3, KEY_BOMB);
      await noBomb;
      expect(queued).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "one death that leaves 3 alive marks exactly the 3 survivors top-3",
    async () => {
      const { players, gameId } = await startGameOf(4);
      const [p1, p2, p3, p4] = players;

      const tombstone = waitFor<ShowTombstone>(
        p1.socket,
        "show tombstone",
        FUSE_TIMEOUT_MS,
      );
      bombSelf(p4);
      expect((await tombstone).player_id).toBe(p4.id);

      expect(await top3Of(p1, gameId)).toEqual({
        [p1.id]: true,
        [p2.id]: true,
        [p3.id]: true,
        [p4.id]: false,
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "two deaths in one tick from 4 alive mark the 2 survivors and both dead top-3",
    async () => {
      const { players, gameId } = await startGameOf(4);
      const [p1, p2, p3, p4] = players;
      const game = await runningGame(gameId);
      const third = game.players.find(entry => entry.id === p3.id);
      const fourth = game.players.find(entry => entry.id === p4.id);
      if (!third || !fourth) {
        throw new Error("p3 or p4 is not in the game");
      }
      third.x = fourth.x;
      third.y = fourth.y;

      const tombstones: ShowTombstone[] = [];
      p1.socket.on("show tombstone", (payload: ShowTombstone) => {
        tombstones.push(payload);
      });
      const second = new Promise<void>(resolve => {
        p1.socket.on("show tombstone", () => {
          if (tombstones.length === 2) {
            resolve();
          }
        });
      });
      bombSelf(p4);
      await second;
      expect(tombstones[0].t).toBe(tombstones[1].t);

      expect(await top3Of(p1, gameId)).toEqual({
        [p1.id]: true,
        [p2.id]: true,
        [p3.id]: true,
        [p4.id]: true,
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "end of match writes play stats",
    async () => {
      const { p1, p2 } = await startTwoPlayerGame(server.url);
      const { default: PlayStats } = await import("@/db/models/PlayStats");

      const ended = waitFor(p1.socket, "end game", END_GAME_TIMEOUT_MS);
      bombSelf(p2);
      await ended;

      // Stats are written before the server sends "end game".
      const winnerStats = await PlayStats.findOne({ userId: p1.id });
      const loserStats = await PlayStats.findOne({ userId: p2.id });
      expect(winnerStats?.games).toBe(1);
      expect(winnerStats?.wins).toBe(1);
      expect(winnerStats?.points).toBeGreaterThanOrEqual(POINTS_PER_WIN);
      expect(loserStats?.games).toBe(1);
      expect(loserStats?.wins).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "the next pending game keeps the room's texture pack",
    async () => {
      const { p1, p2 } = await startTwoPlayerGame(server.url, {
        texturePack: "classic",
      });

      const ended = waitFor<EndGame>(
        p1.socket,
        "end game",
        END_GAME_TIMEOUT_MS,
      );
      bombSelf(p2);
      const end = await ended;
      expect(end.prevGameInfo.texturePack).toBe("classic");

      const games = await emitAck<PendingGame[]>(p1.socket, "enter lobby");
      const next = games.find(game => game.id === end.new_game_id);
      expect(next?.texturePack).toBe("classic");
    },
    TEST_TIMEOUT_MS,
  );
});
