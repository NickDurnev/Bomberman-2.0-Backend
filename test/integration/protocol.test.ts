import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROTOCOL_VERSION } from "@/constants";
import {
  connectPlayer,
  emitAck,
  type LaunchGame,
  startTwoPlayerGame,
  uniqueName,
} from "../helpers/players";
import { startTestServer, TestServer } from "../helpers/server";

describe("protocol version", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.stop();
  });

  function identity() {
    const name = uniqueName("player");
    return { name, email: `${name}@example.com` };
  }

  it('a connection without protocol is refused with "protocol"', async () => {
    await expect(
      connectPlayer(server.url, { ...identity(), protocol: null }),
    ).rejects.toThrow(/^protocol$/);
  });

  it("protocol 1 is refused", async () => {
    await expect(
      connectPlayer(server.url, { ...identity(), protocol: 1 }),
    ).rejects.toThrow(/^protocol$/);
  });

  it("protocol 2 connects", async () => {
    const player = await connectPlayer(server.url, {
      ...identity(),
      protocol: 2,
    });
    expect(player.socket.connected).toBe(true);
  });

  it("launch game carries protocol 2 and players with idx", async () => {
    const { p1, gameId, launch } = await startTwoPlayerGame(server.url);

    expect(launch.protocol).toBe(PROTOCOL_VERSION);
    expect(launch.players.map(player => player.idx).sort()).toEqual([0, 1]);

    const current = await emitAck<LaunchGame>(
      p1.socket,
      "get current game",
      gameId,
    );
    expect(current.protocol).toBe(PROTOCOL_VERSION);
    expect(current.players.map(player => player.idx).sort()).toEqual([0, 1]);
  });
});
