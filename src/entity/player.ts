import {
  BOMBS,
  DELAY,
  INITIAL_BOMBS,
  INITIAL_DELAY,
  INITIAL_POWER,
  INITIAL_SPEED,
  INPUT_HOLD_TICKS,
  INPUT_QUEUE_CAP,
  MAX_SPEED,
  MIN_DELAY,
  POINTS_PER_KILL,
  POINTS_PER_TOP3,
  POINTS_PER_WIN,
  POWER,
  SPEED,
  STEP_BOMBS,
  STEP_DELAY,
  STEP_POWER,
  STEP_SPEED,
  TILE_SIZE,
} from "@/constants";
import { updatePlayerStats } from "@/services/stats";
import { KEY_BOMB } from "@/sim/step";
import { Player as IPlayer, Spawn, SpawnOnGrid } from "@/types";

// The movement bits of the input keys (up, down, left, right).
const MOVE_KEYS = 15;

class Player {
  id: string;
  skin: string;
  name: string;
  spawn: Spawn;
  spawnOnGrid: SpawnOnGrid;
  isAlive: boolean;
  delay: number;
  power: number;
  isTop3: boolean;
  kills: string[];

  idx = -1;
  x: number;
  y: number;
  speed = INITIAL_SPEED;
  bombs = INITIAL_BOMBS;
  activeBombs = 0;
  lastSeq = 0;
  walkOff: string[] = [];
  bombReadyTick = 0;
  transitUntil = -1;
  lastTeleportTick = Number.NEGATIVE_INFINITY;

  private inputs: { seq: number; keys: number }[] = [];
  private lastKeys = 0;
  private holdLeft = 0;
  // Hold steps not yet matched by a late input. Each one is a step the client
  // did not predict, so a late input with the same movement keys is consumed
  // without a step.
  private holdDebt = 0;

  constructor({ id, skin, name, spawn, spawnOnGrid }: IPlayer) {
    this.id = id;
    this.skin = skin;
    this.name = name;
    this.spawn = spawn;
    this.spawnOnGrid = spawnOnGrid;

    this.isAlive = true;
    this.isTop3 = false;
    this.power = INITIAL_POWER;
    this.delay = INITIAL_DELAY;
    this.kills = [];
    this.x = spawn.x - TILE_SIZE / 2;
    this.y = spawn.y - TILE_SIZE / 2;
  }

  queueInput(seq: number, keys: number) {
    const last = this.inputs.length
      ? this.inputs[this.inputs.length - 1].seq
      : this.lastSeq;
    if (seq <= this.lastSeq || seq <= last) {
      return;
    }
    this.inputs.push({ seq, keys });
    while (this.inputs.length > INPUT_QUEUE_CAP) {
      this.inputs.shift();
    }
  }

  // Drops queued input and the hold. lastSeq moves to the newest queued seq,
  // so the client reconciliation drops that history.
  discardInputs() {
    if (this.inputs.length) {
      this.lastSeq = this.inputs[this.inputs.length - 1].seq;
    }
    this.inputs = [];
    this.lastKeys = 0;
    this.holdLeft = 0;
    this.holdDebt = 0;
  }

  // The keys of this tick. An empty queue repeats the last movement keys for
  // INPUT_HOLD_TICKS ticks. Late inputs with the held movement keys and no
  // bomb pay back those hold steps: they are consumed without a step.
  nextKeys(): number {
    const held = this.lastKeys & MOVE_KEYS;
    while (this.holdDebt > 0 && this.inputs.length) {
      const { seq, keys } = this.inputs[0];
      if (keys & KEY_BOMB || (keys & MOVE_KEYS) !== held) {
        this.holdDebt = 0;
        break;
      }
      this.inputs.shift();
      this.lastSeq = seq;
      this.holdLeft = INPUT_HOLD_TICKS;
      this.holdDebt--;
    }

    const input = this.inputs.shift();
    if (input) {
      this.lastSeq = input.seq;
      this.lastKeys = input.keys;
      this.holdLeft = INPUT_HOLD_TICKS;
      return input.keys;
    }
    if (this.holdLeft > 0) {
      this.holdLeft--;
      this.holdDebt = Math.min(this.holdDebt + 1, INPUT_HOLD_TICKS);
      return held;
    }
    return 0;
  }

  toJSON() {
    return {
      id: this.id,
      skin: this.skin,
      name: this.name,
      spawn: this.spawn,
      spawnOnGrid: this.spawnOnGrid,
      isAlive: this.isAlive,
      delay: this.delay,
      power: this.power,
      isTop3: this.isTop3,
      kills: this.kills,
      idx: this.idx,
      x: this.x,
      y: this.y,
    };
  }

  pickSpoil(spoil_type: number) {
    if (spoil_type === SPEED) {
      this.speed = Math.min(this.speed + STEP_SPEED, MAX_SPEED);
    }

    if (spoil_type === BOMBS) {
      this.bombs += STEP_BOMBS;
    }

    if (spoil_type === POWER) {
      this.power += STEP_POWER;
    }

    if (spoil_type === DELAY && this.delay > MIN_DELAY) {
      this.delay -= STEP_DELAY;
    }
  }

  kill(playerId: string) {
    if (this.id === playerId) {
      return;
    }
    this.kills.push(playerId);
  }

  dead() {
    this.isAlive = false;
  }

  top3() {
    this.isTop3 = true;
  }

  async processStats(isWin: boolean) {
    const pointsPerTop3 = this.isTop3 ? POINTS_PER_TOP3 : 0;
    const pointsPerWin = isWin ? POINTS_PER_WIN : 0;
    const points =
      this.kills.length * POINTS_PER_KILL + pointsPerTop3 + pointsPerWin;
    await updatePlayerStats({
      userId: this.id,
      points,
      isWin,
      kills: this.kills.length,
      isTop3: this.isTop3,
    });
  }
}

export default Player;
