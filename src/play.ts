import { BroadcastOperator, DefaultEventsMap } from "socket.io";
import { v4 as uuidv4 } from "uuid";
import {
  DELETE_PENDING_GAMES_INTERVAL,
  GAME_DURATION,
  NO_KILL_PHRASES,
  PROTOCOL_VERSION,
} from "@/constants";
import { Game } from "@/entity/game";
import { getIo } from "@/io";
import Lobby from "@/lobby";
import { startTickLoop } from "@/sim/loop";
import { MatchSim, type SimDeath } from "@/sim/match";
import { CustomSocket, EndReason, NewGamePayload } from "@/types";
import { getRandomItem } from "@/utils";

// The options the next pending game copies. texturePack is required here, so
// an end-of-match path that forgets it does not compile.
type NextGameData = NewGamePayload & { texturePack: string };

type EndGameArgs = {
  game_id: string;
  gameData: NextGameData;
  delay: number;
  reason: EndReason;
  winnerId?: string | null;
  isProcessStats?: boolean;
};

const runningGames: Map<string, Game> = new Map();

// The prevGameInfo sent with "player win", per game. Every "end game" of that
// game reuses it, so the stats show the same no-kill phrases as the win modal.
const winGameInfos: Map<string, ReturnType<Play["addKillPhrases"]>> = new Map();

// Games with an end already scheduled. A game ends once: a later end (a
// player leaves during the win delay, the time limit) is skipped.
const endingGames: Set<string> = new Set();

// One simulation per running game, stepped by the tick loop below.
const matchSims: Map<string, MatchSim> = new Map();

function gameDataOf(game: Game): NextGameData {
  return {
    mapName: game.mapName,
    gameName: game.name,
    isPortalsEnabled: game.isPortalsEnabled,
    isDelaySpoilEnabled: game.isDelaySpoilEnabled,
    texturePack: game.texturePack,
  };
}

function addKillPhrases(currentGame: Game) {
  const players = currentGame.players.map(player => {
    if (player.kills.length > 0) {
      return player;
    }
    return { ...player.toJSON(), noKillPhrase: getRandomItem(NO_KILL_PHRASES) };
  });
  return { ...currentGame, players };
}

async function endGame({
  game_id,
  gameData,
  winnerId = null,
  isProcessStats = true,
  delay,
  reason,
}: EndGameArgs) {
  const currentGame = runningGames.get(game_id);
  if (!currentGame || endingGames.has(game_id)) {
    return;
  }
  endingGames.add(game_id);
  // The outcome is final: from the next tick no player moves or dies.
  matchSims.get(game_id)?.freezePlayers();

  if (isProcessStats) {
    // A stats failure must not block the end: the game is already in
    // endingGames, so no other end can run for it.
    try {
      await currentGame.processGameStats(winnerId);
    } catch (error: unknown) {
      if (error instanceof Error) {
        console.error(error.message);
      }
    }
  }

  const prevGameInfo = winGameInfos.get(game_id) ?? addKillPhrases(currentGame);

  setTimeout(() => {
    const newGame = Lobby.createPendingGame(gameData);
    const t = matchSims.get(game_id)?.tick ?? null;
    runningGames.delete(game_id);
    matchSims.delete(game_id);
    winGameInfos.delete(game_id);
    endingGames.delete(game_id);

    getIo().sockets.to(game_id).emit("end game", {
      game_id: game_id,
      new_game_id: newGame.id,
      prevGameInfo,
      reason,
      t,
    });
  }, delay * 1000);
}

// The deaths the simulation decided in tick t. The outcome (top-3, win, draw)
// is judged once, after every death of the tick is applied, so players who
// die in the same tick end the match in a draw.
function applyDeaths(gameId: string, deaths: SimDeath[], t: number) {
  const currentGame = runningGames.get(gameId);
  if (!currentGame || deaths.length === 0) {
    return;
  }

  for (const { playerId, killerId, col, row } of deaths) {
    const tombId = uuidv4();
    currentGame.addTombStone({ tombId, row, col });
    getIo().sockets.to(gameId).emit("show tombstone", {
      player_id: playerId,
      killerId,
      tombId,
      col,
      row,
      t,
    });

    currentGame.players.find(player => player.id === playerId)?.dead();
    currentGame.players.find(player => player.id === killerId)?.kill(playerId);
  }

  const alivePlayers = currentGame.players.filter(player => player.isAlive);
  // Top-3: the tick that takes the living count from above 3 to 3 or fewer
  // marks the survivors. If fewer than 3 survive, the players who died in this
  // tick tie for the remaining places.
  const aliveBefore = alivePlayers.length + deaths.length;
  if (aliveBefore > 3 && alivePlayers.length <= 3) {
    currentGame.markTop3();
    if (alivePlayers.length < 3) {
      for (const { playerId } of deaths) {
        currentGame.players.find(player => player.id === playerId)?.top3();
      }
    }
  }

  // A match that is already ending keeps its outcome: no second win or draw.
  if (endingGames.has(gameId)) {
    return;
  }

  const gameData = gameDataOf(currentGame);
  const prevGameInfo = addKillPhrases(currentGame);

  if (alivePlayers.length === 1) {
    const [winner] = alivePlayers;
    winGameInfos.set(gameId, prevGameInfo);
    getIo().sockets.to(gameId).emit("player win", { winner, prevGameInfo, t });
    endGame({
      game_id: gameId,
      gameData,
      winnerId: winner.id,
      delay: 5,
      reason: "win",
    });
  }

  if (alivePlayers.length === 0) {
    endGame({ game_id: gameId, gameData, delay: 2, reason: "draw" });
  }
}

// One loop steps every running game: events of the tick, then its deaths,
// then the snapshot. A game that left runningGames is never stepped again,
// so nothing follows its "end game".
startTickLoop(() => {
  for (const [gameId, sim] of matchSims) {
    if (!runningGames.has(gameId)) {
      matchSims.delete(gameId);
      continue;
    }
    // One failing game must not stop the loop for the others. A game whose
    // tick throws is not stepped again and ends once as a draw.
    try {
      const room = getIo().sockets.to(gameId);
      const result = sim.step();
      for (const event of result.events) {
        room.emit(event.name, event.payload);
      }
      applyDeaths(gameId, result.deaths, result.t);
      room.emit("state", result.state);
    } catch (error: unknown) {
      console.error(`tick failed: game ${gameId}`, error);
      matchSims.delete(gameId);
      const currentGame = runningGames.get(gameId);
      if (currentGame) {
        endGame({
          game_id: gameId,
          gameData: gameDataOf(currentGame),
          delay: 0,
          reason: "draw",
          isProcessStats: false,
        });
      }
    }
  }
});

class Play {
  socket_game_id: string | null = null;
  id: string;
  leave: (gameId: string) => void;
  broadcast: BroadcastOperator<DefaultEventsMap, DefaultEventsMap>;

  constructor(
    id: string,
    leave: (gameId: string) => void,
    broadcast: BroadcastOperator<DefaultEventsMap, DefaultEventsMap>,
  ) {
    this.id = id;
    this.leave = leave;
    this.broadcast = broadcast;
  }

  // A leave during a running match removes only that player, exactly like a
  // disconnect. Otherwise (the match already ended, or the game is pending)
  // only this socket's game state is cleared.
  onLeaveGame(playerId: string) {
    const gameId = this.socket_game_id;
    if (!gameId) {
      return;
    }
    const currentGame = runningGames.get(gameId);
    const isRunning =
      currentGame !== undefined &&
      !endingGames.has(gameId) &&
      currentGame.players.some(player => player.id === playerId);

    if (isRunning) {
      this.leave(gameId);
      this.onDisconnectFromGame(playerId);
      this.socket_game_id = null;
      return;
    }

    this.leave(gameId);
    this.socket_game_id = null;
  }

  onStartTimer(game_id: string) {
    this.socket_game_id = game_id;
    getIo().sockets.in(game_id).emit("start timer");
  }

  onStartGame(game_id: string) {
    this.socket_game_id = game_id;

    const game = Lobby.deletePendingGame(this.socket_game_id);
    if (!game) {
      return;
    }
    game.start();
    runningGames.set(game.id, game);
    // Before "launch game": MatchSim gives each player its idx.
    matchSims.set(game.id, new MatchSim(game));

    // Time limit. endGame skips the game if it already ended.
    setTimeout(() => {
      this.endGame({
        game_id: game.id,
        gameData: gameDataOf(game),
        delay: 0,
        reason: "timeout",
        isProcessStats: false,
      });
    }, GAME_DURATION * 1000);
    getIo()
      .sockets.in(game.id)
      .emit("launch game", { ...game, protocol: PROTOCOL_VERSION });
  }

  onGetCurrentGame(game_id: string) {
    return runningGames.get(game_id);
  }

  endGame(args: EndGameArgs) {
    return endGame(args);
  }

  // One client step. Identity comes from the socket, not the payload.
  onInput(data: unknown, client: CustomSocket) {
    const { seq, keys } = (data ?? {}) as { seq?: unknown; keys?: unknown };
    if (
      !Number.isInteger(seq) ||
      (seq as number) <= 0 ||
      !Number.isInteger(keys) ||
      (keys as number) < 0 ||
      (keys as number) >= 32
    ) {
      return;
    }
    const gameId = client.socket_game_id;
    const currentGame = gameId ? runningGames.get(gameId) : undefined;
    if (!gameId || !currentGame || endingGames.has(gameId)) {
      return;
    }
    const player = currentGame.players.find(
      entry => entry.id === client.customId,
    );
    if (!player?.isAlive) {
      return;
    }
    player.queueInput(seq as number, keys as number);
  }

  onDisconnectFromGame(playerId: string) {
    if (this.socket_game_id) {
      const currentGame = runningGames.get(this.socket_game_id);

      currentGame?.removePlayer(playerId);

      // Dead players stay in the game, so count only the living ones. One
      // living player wins by forfeit; none left is a draw.
      const livingCount =
        currentGame?.players.filter(player => player.isAlive).length ?? 0;

      // A match that is already ending keeps its own reason.
      if (
        currentGame &&
        livingCount <= 1 &&
        !endingGames.has(this.socket_game_id)
      ) {
        this.endGame({
          game_id: this.socket_game_id,
          gameData: gameDataOf(currentGame),
          delay: 0,
          reason: livingCount === 1 ? "disconnect" : "draw",
          isProcessStats: false,
        });
      } else {
        getIo()
          .sockets.in(this.socket_game_id)
          .emit("player disconnect", { player_id: playerId });
      }
    }
  }

  addKillPhrases(currentGame: Game) {
    return addKillPhrases(currentGame);
  }
}

// Removes running games that are empty after the match length, or older than
// DELETE_PENDING_GAMES_INTERVAL, counted from "start game".
export function cleanupRunningGames(games: Map<string, Game>, now: number) {
  for (const [gameId, game] of games) {
    const age = now - game.startedAt;
    if (
      (age >= GAME_DURATION * 1000 && game.isEmpty()) ||
      age >= DELETE_PENDING_GAMES_INTERVAL * 1000
    ) {
      games.delete(gameId);
      matchSims.delete(gameId);
    }
  }
}

// Cleanup job: Runs every 1 minute to remove stale running games
setInterval(() => {
  cleanupRunningGames(runningGames, Date.now());
}, 60 * 1000).unref();

export default Play;
