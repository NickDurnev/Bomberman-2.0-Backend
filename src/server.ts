import cors from "cors";
import express, { Express } from "express";
import http from "http";
import path from "path";
import { Server } from "socket.io";
import { PROTOCOL_VERSION } from "@/constants";
import { setIo } from "@/io";
import Lobby from "@/lobby";
import Play from "@/play";
import router from "@/routes/index";
import { storeSocketID } from "@/services/socket";
import { CustomSocket } from "@/types";

// Frontend origins allowed to call the API.
const corsOptions = {
  origin: [
    "http://localhost:3000",
    "https://bomberman-2-0.vercel.app",
    "https://bomberman-2-0-dev.vercel.app",
  ],
  optionsSuccessStatus: 200,
};

// Builds the Express app, the HTTP server and the socket.io server with all
// handlers. It does not listen, connect to the database or schedule jobs.
export function createServer(): {
  app: Express;
  httpServer: http.Server;
  io: Server;
} {
  const app = express();
  app.use(cors(corsOptions));
  app.use(express.json());
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
    },
  });
  setIo(io);

  // Use static files from the client directory
  app.use(express.static(path.join(__dirname, "..", "client")));

  app.get("/", (_, res) => {
    res.sendStatus(200);
  });

  app.use("/api/v1", router);

  // A client of another protocol version cannot play against this server.
  io.use((socket, next) => {
    if (socket.handshake.auth?.protocol !== PROTOCOL_VERSION) {
      return next(new Error("protocol"));
    }
    next();
  });

  io.sockets.on("connection", (client: CustomSocket) => {
    // Identity is provided in the handshake, so it is known synchronously here
    // — before any lobby/gameplay event handler can run. This removes the race
    // where a player joined a game or acted before "updateUserSocketId" was
    // processed, and re-establishes identity on every reconnect.
    const handshakeAuth = client.handshake.auth as {
      socketId?: string;
      email?: string;
      name?: string;
      picture?: string;
    };
    if (handshakeAuth.socketId) {
      client.customId = handshakeAuth.socketId;
      // Keep the client's profile on the socket so players render correctly
      // without depending on a DB lookup at join time.
      client.userName = handshakeAuth.name;
      client.userPicture = handshakeAuth.picture;
      if (handshakeAuth.email) {
        storeSocketID(handshakeAuth.email, handshakeAuth.socketId);
      }
    }

    //update user socket id (covers users who log in mid-session)
    client.on("updateUserSocketId", async req => {
      await storeSocketID(req.email, req.socket_id);

      client.customId = req.socket_id;
      if (req.name) {
        client.userName = req.name;
      }
      if (req.picture) {
        client.userPicture = req.picture;
      }
    });

    // Create a new Play instance and store it on the client object
    const playerPlayInstance = new Play(
      client.id,
      (gameId: string) => {
        client.leave(gameId);
      },
      io.to(client.id),
    );

    // Store the Play instance on the client object
    client.playInstance = playerPlayInstance;

    // Lobby event handlers
    client.on("enter lobby", Lobby.onEnterLobby);
    client.on("leave lobby", Lobby.onLeaveLobby);
    client.on("create game", Lobby.onCreateGame);
    client.on("enter pending game", Lobby.onEnterPendingGame);
    client.on("leave pending game", Lobby.onLeavePendingGame);
    client.on("check game name", Lobby.onCheckNameAvailable);

    // Play event handlers using the `Play` instance
    client.on(
      "get current game",
      (game_id: string, callback: (game: unknown) => void) => {
        const game = playerPlayInstance.onGetCurrentGame(game_id);
        // Send the game data back to the client, with this server's protocol.
        callback(game && { ...game, protocol: PROTOCOL_VERSION });
      },
    );
    client.on("start timer", (game_id: string) =>
      playerPlayInstance.onStartTimer(game_id),
    );
    client.on("start game", (game_id: string) =>
      playerPlayInstance.onStartGame(game_id),
    );
    client.on("input", data => playerPlayInstance.onInput(data, client));
    client.on("leave game", () =>
      playerPlayInstance.onLeaveGame(client.customId || ""),
    );

    // Identity comes from the socket: the payload player_id is ignored.
    client.on("player disconnect", () =>
      playerPlayInstance.onDisconnectFromGame(client.customId || ""),
    );

    client.on("joinRoom", data => {
      const { room_id } = data;
      client.join(room_id);
    });

    client.on("leaveRoom", data => {
      const { room_id } = data;
      client.leave(room_id);
    });

    // Handle disconnection
    client.on("disconnect", () => onClientDisconnect(client));
  });

  function onClientDisconnect(client: CustomSocket) {
    if (client.socket_game_id == null) {
      return;
    }

    // If the game is pending, use Lobby methods
    Lobby.onLeavePendingGame.call(client);

    // If the game is active, use the `Play` instance method
    if (client.playInstance) {
      client.playInstance.onDisconnectFromGame(client.customId || "");
    }
  }

  return { app, httpServer, io };
}
