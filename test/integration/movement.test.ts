import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { KEY_RIGHT } from "@/sim/step";
import {
  expectNoEvent,
  sendInput,
  startTwoPlayerGame,
  waitForState,
} from "../helpers/players";
import { startTestServer, TestServer } from "../helpers/server";

describe("movement", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("input moves the player in state", async () => {
    // The cell right of every small_map spawn is empty.
    const { p1, p2, launch } = await startTwoPlayerGame(server.url);
    const me = launch.players.find(player => player.id === p1.id);
    if (!me) {
      throw new Error("p1 is not in launch game");
    }

    const moved = waitForState(p2.socket, state =>
      state.p.some(([idx, x, , seq]) => idx === me.idx && x > me.x && seq >= 6),
    );
    for (let seq = 1; seq <= 6; seq++) {
      sendInput(p1, seq, KEY_RIGHT);
    }

    const state = await moved;
    const entry = state.p.find(([idx]) => idx === me.idx);
    expect(entry?.[1]).toBeGreaterThan(me.x);
    expect(entry?.[3]).toBeGreaterThanOrEqual(6);
  });

  it("update player position has no effect", async () => {
    const { p1, p2, gameId } = await startTwoPlayerGame(server.url);

    const none = expectNoEvent(p2.socket, "move player");
    p1.socket.emit("update player position", {
      playerId: p1.id,
      gameId,
      x: 123,
      y: 456,
    });
    await none;
  });
});
