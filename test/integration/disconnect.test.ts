import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { INITIAL_DELAY } from "@/constants";
import { KEY_BOMB } from "@/sim/step";
import type { EndReason } from "@/types";
import type { TestPlayer } from "../helpers/players";
import {
  connectPlayer,
  createUser,
  emitAck,
  sendInput,
  startTwoPlayerGame,
  uniqueName,
  waitFor,
} from "../helpers/players";
import { startTestServer, TestServer } from "../helpers/server";

type CurrentGame = {
  players: { id: string; spawnOnGrid: { row: number; col: number } }[];
};
type UpdateGame = { current_game: { players: { id: string }[] } };
type PlayerDisconnect = { player_id: string };
type EndGame = { game_id: string; reason: EndReason };

describe("disconnect and re-join", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.stop();
  });

  async function newPlayer(
    prefix: string,
    socketId?: string,
  ): Promise<TestPlayer> {
    const name = uniqueName(prefix);
    const identity = { name, email: `${name}@example.com` };
    await createUser(server.url, identity);
    return connectPlayer(server.url, { ...identity, socketId });
  }

  async function createGame(player: TestPlayer): Promise<string> {
    const { game_id } = await emitAck<{ game_id: string }>(
      player.socket,
      "create game",
      {
        mapName: "small_map",
        gameName: uniqueName("game"),
        isPortalsEnabled: false,
        isDelaySpoilEnabled: false,
      },
    );
    return game_id;
  }

  // Enters the pending game and waits until every listed player got the update.
  async function enterPendingGame(
    entering: TestPlayer,
    watchers: TestPlayer[],
    gameId: string,
  ): Promise<UpdateGame> {
    const updates = Promise.all(
      [entering, ...watchers].map(player =>
        waitFor<UpdateGame>(player.socket, "update game"),
      ),
    );
    entering.socket.emit("enter pending game", gameId);
    return (await updates)[0];
  }

  // A running game with three players: one disconnect leaves two.
  async function startThreePlayerGame() {
    const [p1, p2, p3] = [
      await newPlayer("p1"),
      await newPlayer("p2"),
      await newPlayer("p3"),
    ];
    const gameId = await createGame(p1);
    await enterPendingGame(p1, [], gameId);
    await enterPendingGame(p2, [p1], gameId);
    await enterPendingGame(p3, [p1, p2], gameId);

    const timerStarted = [p1, p2, p3].map(player =>
      waitFor(player.socket, "start timer"),
    );
    p1.socket.emit("start timer", gameId);
    await Promise.all(timerStarted);

    const launched = [p1, p2, p3].map(player =>
      waitFor(player.socket, "launch game"),
    );
    for (const player of [p1, p2, p3]) {
      player.socket.emit("start game", gameId);
    }
    await Promise.all(launched);
    return { p1, p2, p3, gameId };
  }

  it("closing a socket tells the other player", async () => {
    const { p1, p2, p3, gameId } = await startThreePlayerGame();

    const told = waitFor<PlayerDisconnect>(p1.socket, "player disconnect");
    p2.socket.disconnect();

    expect((await told).player_id).toBe(p2.id);
    const game = await emitAck<CurrentGame>(
      p1.socket,
      "get current game",
      gameId,
    );
    expect(game.players.map(player => player.id).sort()).toEqual(
      [p1.id, p3.id].sort(),
    );
  });

  it("player disconnect with another player's id does not remove that player", async () => {
    const { p1, p2, p3, gameId } = await startThreePlayerGame();

    // The server uses the sender's identity: p1 leaves, p2 stays.
    const told = waitFor<PlayerDisconnect>(p3.socket, "player disconnect");
    p1.socket.emit("player disconnect", { player_id: p2.id });
    expect((await told).player_id).toBe(p1.id);

    const game = await emitAck<CurrentGame>(
      p3.socket,
      "get current game",
      gameId,
    );
    expect(game.players.map(player => player.id).sort()).toEqual(
      [p2.id, p3.id].sort(),
    );
  });

  it("a bomb of a disconnected player still explodes by fuse", async () => {
    const { p1, p2 } = await startThreePlayerGame();

    const shown = waitFor(p1.socket, "show bomb");
    sendInput(p2, 1, KEY_BOMB);
    await shown;
    const told = waitFor<PlayerDisconnect>(p1.socket, "player disconnect");
    p2.socket.disconnect();
    await told;

    const detonated = await waitFor<{ playerId: string }>(
      p1.socket,
      "detonate bomb",
      INITIAL_DELAY + 1500,
    );
    expect(detonated.playerId).toBe(p2.id);
  });

  it("a disconnect that leaves one player ends the match", async () => {
    const { p1, p2, gameId } = await startTwoPlayerGame(server.url);

    const ended = waitFor<EndGame>(p1.socket, "end game");
    p2.socket.disconnect();

    const payload = await ended;
    expect(payload.game_id).toBe(gameId);
    expect(payload.reason).toBe("disconnect");
  });

  it("leave game from a running 3-player match keeps the match running for the others", async () => {
    const { p1, p2, p3, gameId } = await startThreePlayerGame();

    const told = waitFor<PlayerDisconnect>(p1.socket, "player disconnect");
    p3.socket.emit("leave game");
    expect((await told).player_id).toBe(p3.id);

    const shown = waitFor<{ playerId: string }>(p2.socket, "show bomb");
    sendInput(p1, 1, KEY_BOMB);
    expect((await shown).playerId).toBe(p1.id);

    const game = await emitAck<CurrentGame>(
      p1.socket,
      "get current game",
      gameId,
    );
    expect(game.players.map(player => player.id).sort()).toEqual(
      [p1.id, p2.id].sort(),
    );
  });

  it("leave game that leaves one player ends the match with reason disconnect", async () => {
    const { p1, p2, gameId } = await startTwoPlayerGame(server.url);

    const ended = waitFor<EndGame>(p1.socket, "end game");
    p2.socket.emit("leave game");

    const payload = await ended;
    expect(payload.game_id).toBe(gameId);
    expect(payload.reason).toBe("disconnect");
  });

  // p2 dies in the fire of its own bomb and stays in the game as a dead
  // player.
  async function killP2(p1: TestPlayer, p2: TestPlayer) {
    const tombstone = waitFor(
      p1.socket,
      "show tombstone",
      INITIAL_DELAY + 1500,
    );
    sendInput(p2, 1, KEY_BOMB);
    await tombstone;
  }

  it("leave game by the last living opponent ends the match with reason disconnect", async () => {
    const { p1, p2, p3, gameId } = await startThreePlayerGame();
    await killP2(p1, p2);

    const ended = waitFor<EndGame>(p1.socket, "end game", 2000);
    p3.socket.emit("leave game");

    const payload = await ended;
    expect(payload.game_id).toBe(gameId);
    expect(payload.reason).toBe("disconnect");
  });

  it("a disconnect by the last living opponent ends the match with reason disconnect", async () => {
    const { p1, p2, p3, gameId } = await startThreePlayerGame();
    await killP2(p1, p2);

    const ended = waitFor<EndGame>(p1.socket, "end game", 2000);
    p3.socket.disconnect();

    const payload = await ended;
    expect(payload.game_id).toBe(gameId);
    expect(payload.reason).toBe("disconnect");
  });

  // The tick loop is per process: a connection starts no timer, so nothing
  // leaks when it closes.
  it("a connection starts no interval", async () => {
    const spy = vi.spyOn(global, "setInterval");
    try {
      const player = await newPlayer("p1");
      expect(spy).not.toHaveBeenCalled();
      player.socket.disconnect();
    } finally {
      spy.mockRestore();
    }
  });

  it("the same socketId reconnecting is the same player", async () => {
    const p1 = await newPlayer("p1");
    const p2 = await newPlayer("p2");
    const gameId = await createGame(p1);
    await enterPendingGame(p1, [], gameId);
    await enterPendingGame(p2, [p1], gameId);

    // The server removes p2 from the pending game and updates p1.
    const left = waitFor<UpdateGame>(p1.socket, "update game");
    p2.socket.disconnect();
    expect((await left).current_game.players).toHaveLength(1);

    const again = await connectPlayer(server.url, {
      name: p2.name,
      email: p2.email,
      socketId: p2.id,
    });
    const update = await enterPendingGame(again, [p1], gameId);

    expect(update.current_game.players.map(player => player.id).sort()).toEqual(
      [p1.id, p2.id].sort(),
    );
  });
});
