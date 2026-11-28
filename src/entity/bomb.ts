import { v4 as uuidv4 } from "uuid";
import {
  DESTRUCTIBLE_CELL,
  NON_DESTRUCTIBLE_CELL,
  portalSpawnsFor,
  SPOIL_CHANCE,
} from "@/constants";
import { Game } from "@/entity/game";
import { Portal } from "@/entity/portal";
import { Spoil } from "@/entity/spoil";

type BombConfig = {
  game: Game;
  col: number;
  row: number;
  power: number;
  delay: number;
  seq?: number;
  placedTick?: number;
  fuseTicks?: number;
  ownerId?: string;
};

export type BlastedCell = {
  row: number;
  col: number;
  type: string;
  destroyed: boolean;
  spoil: Spoil | null;
  portal: Portal | null;
};

export class Bomb {
  id: string;
  game: Game;
  power: number;
  delay: number;
  col: number;
  row: number;
  blastedCells: BlastedCell[];
  // Tick state, set by MatchSim: placement order, placement tick, fuse length
  // in ticks and the id of the player who placed it.
  seq: number;
  placedTick: number;
  fuseTicks: number;
  ownerId: string;

  constructor({
    game,
    col,
    row,
    power,
    delay,
    seq = 0,
    placedTick = 0,
    fuseTicks = 0,
    ownerId = "",
  }: BombConfig) {
    this.id = uuidv4();
    this.game = game;
    this.power = power;
    this.delay = delay;
    this.col = col;
    this.row = row;
    this.blastedCells = [];
    this.seq = seq;
    this.placedTick = placedTick;
    this.fuseTicks = fuseTicks;
    this.ownerId = ownerId;
  }

  detonate(): BlastedCell[] {
    const { row, col, power } = this;

    this.game.nullifyMapCell(row, col);
    this.addToBlasted(row, col, "center", false);

    const explosionDirections = [
      { x: 0, y: -1, end: "up", plumb: "vertical" },
      { x: 1, y: 0, end: "right", plumb: "horizontal" },
      { x: 0, y: 1, end: "down", plumb: "vertical" },
      { x: -1, y: 0, end: "left", plumb: "horizontal" },
    ];

    for (const direction of explosionDirections) {
      for (let i = 1; i <= power; i++) {
        const currentRow = row + direction.y * i;
        const currentCol = col + direction.x * i;

        const cell = this.game.getMapCell(currentRow, currentCol);
        const isWall = cell === NON_DESTRUCTIBLE_CELL;
        const isBox = cell === DESTRUCTIBLE_CELL;

        if (isBox) {
          this.game.nullifyMapCell(currentRow, currentCol);
          this.addToBlasted(currentRow, currentCol, direction.end, true);
          break; // Stop further explosions in this direction
        }

        if (isWall) {
          this.addToBlasted(currentRow, currentCol, direction.end, false);
          break; // Stop further explosions in this direction
        }

        // Only add to blasted if it's not a box or wall
        this.addToBlasted(currentRow, currentCol, direction.plumb, false);
      }
    }

    return this.blastedCells;
  }

  private addToBlasted(
    row: number,
    col: number,
    direction: string,
    destroyed: boolean,
  ) {
    let isPortal = false;
    const portalSpawns = portalSpawnsFor(this.game.mapName);
    if (this.game.isPortalsEnabled) {
      isPortal = portalSpawns.some(
        portal => portal.row === row && portal.col === col,
      );
    }

    let spoil: Spoil | null = null;
    let portal: Portal | null = null;

    // Mirrors the client: a spoil drops only on a destroyed box, a portal
    // cell opens one portal, and a blast anywhere else burns the spoil there.
    if (isPortal) {
      if (!this.game.findPortalAt(row, col)) {
        portal = new Portal(row, col);
        this.game.addPortal(portal);
      }
    } else if (destroyed) {
      spoil = this.craftSpoil(row, col);
    } else {
      this.game.deleteSpoilAt(row, col);
    }

    this.blastedCells.push({
      row,
      col,
      type: `explosion_${direction}`,
      destroyed,
      spoil,
      portal,
    });
  }

  private craftSpoil(row: number, col: number): Spoil | null {
    const randomNumber = Math.floor(Math.random() * 100);

    const isDelaySpoilEnabled = this.game.isDelaySpoilEnabled;

    if (randomNumber < SPOIL_CHANCE) {
      const spoil = new Spoil(row, col, isDelaySpoilEnabled);
      this.game.addSpoil(spoil);
      return spoil;
    }

    return null;
  }
}
