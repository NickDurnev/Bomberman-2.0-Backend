import {
  DT,
  EMPTY_CELL,
  FIRE_TICKS,
  MAX_SPEED,
  msToTicks,
  STEP_SPEED,
  TILE_SIZE,
} from "@/constants";
import type { BlastedCell, Bomb } from "@/entity/bomb";
import type { Game } from "@/entity/game";
import type Player from "@/entity/player";
import {
  bodyBox,
  cellBox,
  KEY_BOMB,
  overlapArea,
  type SimWorld,
  stepPlayer,
} from "@/sim/step";

export type SimEvent =
  | {
      name: "show bomb";
      payload: {
        bomb_id: string;
        playerId: string;
        col: number;
        row: number;
        delay: number;
        t: number;
        exempt: number[];
      };
    }
  | {
      name: "detonate bomb";
      payload: {
        bomb_id: string;
        playerId: string;
        blastedCells: BlastedCell[];
        t: number;
      };
    }
  | {
      name: "spoil was picked";
      payload: {
        player_id: string;
        spoil_id: string;
        spoil_type: number;
        t: number;
      };
    }
  | {
      name: "teleport player";
      payload: {
        player_id: string;
        x: number;
        y: number;
        t: number;
        until: number;
      };
    };

export type SimDeath = {
  playerId: string;
  killerId: string;
  col: number;
  row: number;
};

export type StateSnapshot = {
  t: number;
  p: [idx: number, x: number, y: number, seq: number][];
};

export type TickResult = {
  t: number;
  events: SimEvent[];
  deaths: SimDeath[];
  state: StateSnapshot;
};

export type FireCell = {
  col: number;
  row: number;
  ownerId: string;
  startTick: number;
  bombSeq: number;
};

// The placement cooldown the client enforced: 200 ms at speed 150.
export function bombCooldownMs(speed: number): number {
  return 100 + ((MAX_SPEED - speed) / STEP_SPEED) * 10;
}

// One match, stepped one tick at a time. Pure: no sockets, no timers.
export class MatchSim {
  readonly game: Game;
  // Used by portals (B5) to pick the exit.
  readonly random: () => number;
  private currentTick = 0;
  private bombSeq = 0;
  private fireCells: FireCell[] = [];
  private readonly world: SimWorld;

  constructor(game: Game, random: () => number = Math.random) {
    this.game = game;
    this.random = random;
    game.players.forEach((player, idx) => {
      player.idx = idx;
    });
    this.world = {
      isSolidTile: (col, row) => this.isSolidTile(col, row),
      get bombs() {
        return [...game.bombs.values()];
      },
    };
  }

  get tick(): number {
    return this.currentTick;
  }

  get fire(): readonly FireCell[] {
    return this.fireCells;
  }

  step(): TickResult {
    const t = ++this.currentTick;
    const events: SimEvent[] = [];

    for (const player of this.game.players) {
      if (!player.isAlive || t < player.transitUntil) {
        continue;
      }
      const keys = player.nextKeys();
      const next = stepPlayer(player, keys, DT, this.world);
      player.x = next.x;
      player.y = next.y;
      player.walkOff = [...next.walkOff];
      if (keys & KEY_BOMB) {
        this.placeBomb(player, t, events);
      }
    }

    this.detonate(t, events);
    this.fireCells = this.fireCells.filter(
      fire => t < fire.startTick + FIRE_TICKS,
    );

    // Deaths, pick-ups and portals arrive in B5.
    const deaths: SimDeath[] = [];

    return { t, events, deaths, state: this.snapshot(t) };
  }

  private isSolidTile(col: number, row: number): boolean {
    const map = this.game.shadow_map;
    if (row < 0 || row >= map.length || col < 0 || col >= map[row].length) {
      return true;
    }
    return this.game.getMapCell(row, col) !== EMPTY_CELL;
  }

  private placeBomb(player: Player, t: number, events: SimEvent[]) {
    const col = Math.floor(player.x / TILE_SIZE);
    const row = Math.floor(player.y / TILE_SIZE);
    if (
      player.activeBombs >= player.bombs ||
      t < player.bombReadyTick ||
      this.bombAt(col, row)
    ) {
      return;
    }
    const bomb = this.game.addBomb({
      col,
      row,
      power: player.power,
      delay: player.delay,
      seq: ++this.bombSeq,
      placedTick: t,
      fuseTicks: msToTicks(player.delay),
      ownerId: player.id,
    });
    if (!bomb) {
      return;
    }
    player.activeBombs++;
    player.bombReadyTick = t + msToTicks(bombCooldownMs(player.speed));

    const box = cellBox(col, row);
    const exempt: number[] = [];
    for (const other of this.game.players) {
      if (other.isAlive && overlapArea(bodyBox(other.x, other.y), box) > 0) {
        exempt.push(other.idx);
        other.walkOff.push(bomb.id);
      }
    }

    events.push({
      name: "show bomb",
      payload: {
        bomb_id: bomb.id,
        playerId: player.id,
        col,
        row,
        delay: player.delay,
        t,
        exempt,
      },
    });
  }

  private bombAt(col: number, row: number): Bomb | undefined {
    for (const bomb of this.game.bombs.values()) {
      if (bomb.col === col && bomb.row === row) {
        return bomb;
      }
    }
    return undefined;
  }

  // Due bombs in seq order, then chained bombs breadth-first in the order
  // their cells are blasted.
  private detonate(t: number, events: SimEvent[]) {
    const queue = [...this.game.bombs.values()]
      .filter(bomb => t >= bomb.placedTick + bomb.fuseTicks)
      .sort((a, b) => a.seq - b.seq);
    const queued = new Set(queue.map(bomb => bomb.id));

    for (let i = 0; i < queue.length; i++) {
      const bomb = queue[i];
      const blastedCells = bomb.detonate();
      this.game.deleteBomb(bomb.id);
      const owner = this.game.players.find(p => p.id === bomb.ownerId);
      if (owner) {
        owner.activeBombs = Math.max(0, owner.activeBombs - 1);
      }
      events.push({
        name: "detonate bomb",
        payload: {
          bomb_id: bomb.id,
          playerId: bomb.ownerId,
          blastedCells,
          t,
        },
      });

      for (const cell of blastedCells) {
        this.fireCells.push({
          col: cell.col,
          row: cell.row,
          ownerId: bomb.ownerId,
          startTick: t,
          bombSeq: bomb.seq,
        });
        const hit = this.bombAt(cell.col, cell.row);
        if (hit && !queued.has(hit.id)) {
          queued.add(hit.id);
          queue.push(hit);
        }
      }
    }
  }

  private snapshot(t: number): StateSnapshot {
    const p: StateSnapshot["p"] = [];
    for (const player of this.game.players) {
      if (player.isAlive) {
        p.push([
          player.idx,
          Math.round(player.x),
          Math.round(player.y),
          player.lastSeq,
        ]);
      }
    }
    return { t, p };
  }
}
