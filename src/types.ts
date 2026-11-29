import { Socket } from "socket.io";
import Play from "@/play";

export type EndReason = "win" | "draw" | "timeout" | "disconnect";

export type Coordinates = { x: number; y: number };

export type Spawn = {
  x: number;
  y: number;
};

export type SpawnOnGrid = {
  row: number;
  col: number;
};

export type NewGamePayload = {
  mapName: string;
  gameName: string;
  isPortalsEnabled: boolean;
  isDelaySpoilEnabled: boolean;
  // Optional: the server falls back to DEFAULT_TEXTURE_PACK.
  texturePack?: string;
};

export type User = {
  name: string;
  email: string;
  socketID: string;
  locale: string;
  picture: string;
};

export type Player = {
  id: string;
  name: string;
  skin: string;
  spawn: Spawn;
  spawnOnGrid: SpawnOnGrid;
};

export interface CustomSocket extends Socket {
  customId?: string;
  userName?: string;
  userPicture?: string;
  playInstance?: Play;
  socket_game_id?: string | null;
}

export interface CustomError extends Error {
  status?: number;
}
