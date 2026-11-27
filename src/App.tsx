import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Coord = {
  x: number;
  y: number;
};

type Turn = 'player' | 'enemy';
type Phase = 'player_turn' | 'resolving' | 'game_over';
type GameResult = 'win' | 'loss' | null;

type TokenType =
  | 'player_attack'
  | 'player_defense'
  | 'enemy_attack'
  | 'enemy_defense'
  | 'potion';

type TokenCell = {
  id: number;
  type: TokenType;
  dropSeq: number;
};

type SideKey = 'top' | 'right' | 'bottom' | 'left';

type HalfTraySlot =
  | 'topLeft'
  | 'topRight'
  | 'rightTop'
  | 'rightBottom'
  | 'bottomRight'
  | 'bottomLeft'
  | 'leftBottom'
  | 'leftTop';

type HalfTrayData = {
  id: number;
  tokens: TokenCell[];
};

type LoopPose = {
  cx: number; // grid units (0..stageUnits)
  cy: number; // grid units (0..stageUnits)
  angle: number; // degrees
  cols: number; // tray column span
};

type FallingTokenState = {
  id: number;
  token: TokenType;
  fromStage: Coord;
  toStage: Coord;
  active: boolean;
};

type AttackBoltState = {
  id: number;
  owner: Turn;
  damage: number;
  fromStage: Coord;
  toStage: Coord;
  angleDeg: number;
  active: boolean;
};

type FlyingSwapToken = {
  id: number;
  targetCellId: number;
  token: TokenType;
  fromStage: Coord;
  toStage: Coord;
  toScale: number;
  active: boolean;
};

type PulseEffect = {
  id: number;
  kind: 'shield_up' | 'shield_down' | 'damage' | 'attack_launch';
};

type WeakenedFlashState = {
  id: number;
  stagePos: Coord;
  text: string;
  tone: 'weaken' | 'restore' | 'shred' | 'neutral' | 'damage' | 'shield_damage';
  size?: 'sm' | 'lg';
};

type DevFeatures = {
  gridSizer: boolean;
  centerSpin: boolean;
  tokenSwap: boolean;
  cranks: Record<SideKey, boolean>;
  conveyors: Record<SideKey, boolean>;
};

const ALL_SIDES_OFF: Record<SideKey, boolean> = {
  top: false,
  right: false,
  bottom: false,
  left: false,
};

const ALL_SIDES_ON: Record<SideKey, boolean> = {
  top: true,
  right: true,
  bottom: true,
  left: true,
};

const DEFAULT_DEV_FEATURES: DevFeatures = {
  gridSizer: false,
  centerSpin: false,
  tokenSwap: false,
  cranks: { ...ALL_SIDES_OFF },
  conveyors: { ...ALL_SIDES_OFF },
};

type TokenTuning = {
  playerSwordWeaken: number;
  enemySwordWeaken: number;
  playerShieldGain: number;
  playerShieldWeaken: number;
  enemyShieldGain: number;
  enemyShieldWeaken: number;
};

const DEFAULT_TOKEN_TUNING: TokenTuning = {
  playerSwordWeaken: 1,
  enemySwordWeaken: 1,
  playerShieldGain: 5,
  playerShieldWeaken: 5,
  enemyShieldGain: 5,
  enemyShieldWeaken: 5,
};

const DEFAULT_GRID_SIZE = 3;
const MIN_GRID_SIZE = 3;
const MAX_GRID_SIZE = 12;
const MAX_HP = 25;
const TOKEN_VALUE = 5;
const BASE_ATTACK = 2;
const MAX_CRANK_TURNS = 5;
const MAX_CONVEYOR_STEPS = 8;
const DEFAULT_FLOOR_SPINS = 5;
const DEFAULT_TOKEN_SWAPS = 3;

type GasConfig = {
  cranks: Record<SideKey, number>;
  conveyors: Record<SideKey, number>;
  floorSpins: number;
  swaps: number;
};

const DEFAULT_GAS_CONFIG: GasConfig = {
  cranks: {
    top: MAX_CRANK_TURNS,
    right: MAX_CRANK_TURNS,
    bottom: MAX_CRANK_TURNS,
    left: MAX_CRANK_TURNS,
  },
  conveyors: {
    top: MAX_CONVEYOR_STEPS,
    right: MAX_CONVEYOR_STEPS,
    bottom: MAX_CONVEYOR_STEPS,
    left: MAX_CONVEYOR_STEPS,
  },
  floorSpins: DEFAULT_FLOOR_SPINS,
  swaps: DEFAULT_TOKEN_SWAPS,
};

function getInitialPositions(size: number): { player: Coord; enemy: Coord } {
  if (size <= 3) {
    return {
      player: { x: 0, y: size - 1 },
      enemy: { x: size - 1, y: 0 },
    };
  }
  return {
    player: { x: 1, y: size - 2 },
    enemy: { x: size - 2, y: 1 },
  };
}
const ENEMY_THINK_MS = 240;
const LOOP_SNAP_MS = 300;
const FALL_MS = 270;
const ATTACK_MS = 210;
const SWAP_FLY_MS = 280;

const DIRS: readonly Coord[] = [
  { x: 0, y: -1 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 1, y: 0 },
];

const TOKEN_TYPES: readonly TokenType[] = [
  'player_attack',
  'player_defense',
  'enemy_attack',
  'enemy_defense',
  'potion',
];

type TokenContactAction =
  | 'buff_shield'
  | 'weaken_shield'
  | 'attack_opponent'
  | 'weaken_attack'
  | 'restore_strength';

type TokenBehavior = {
  onPlayerContact: TokenContactAction;
  onEnemyContact: TokenContactAction;
};

const TOKEN_BEHAVIORS: Record<TokenType, TokenBehavior> = {
  player_attack: {
    onPlayerContact: 'attack_opponent',
    onEnemyContact: 'weaken_attack',
  },
  enemy_attack: {
    onPlayerContact: 'weaken_attack',
    onEnemyContact: 'attack_opponent',
  },
  player_defense: {
    onPlayerContact: 'buff_shield',
    onEnemyContact: 'weaken_shield',
  },
  enemy_defense: {
    onPlayerContact: 'weaken_shield',
    onEnemyContact: 'buff_shield',
  },
  potion: {
    onPlayerContact: 'restore_strength',
    onEnemyContact: 'restore_strength',
  },
};

const SIDE_PAIRS: readonly [SideKey, SideKey][] = [
  ['top', 'right'],
  ['top', 'bottom'],
  ['top', 'left'],
  ['right', 'bottom'],
  ['right', 'left'],
  ['bottom', 'left'],
];

const ALL_SIDES: readonly SideKey[] = ['top', 'right', 'bottom', 'left'];

const SIDE_NEIGHBORS: Record<SideKey, readonly [SideKey, SideKey]> = {
  top: ['left', 'right'],
  right: ['top', 'bottom'],
  bottom: ['right', 'left'],
  left: ['bottom', 'top'],
};

const ALL_SLOTS: readonly HalfTraySlot[] = [
  'topLeft',
  'topRight',
  'rightTop',
  'rightBottom',
  'bottomRight',
  'bottomLeft',
  'leftBottom',
  'leftTop',
];

// Each side loop ordered CLOCKWISE around its half of the board
const LOOP_SLOTS: Record<
  SideKey,
  readonly [HalfTraySlot, HalfTraySlot, HalfTraySlot, HalfTraySlot]
> = {
  top: ['leftTop', 'topLeft', 'topRight', 'rightTop'],
  right: ['topRight', 'rightTop', 'rightBottom', 'bottomRight'],
  bottom: ['rightBottom', 'bottomRight', 'bottomLeft', 'leftBottom'],
  left: ['bottomLeft', 'leftBottom', 'leftTop', 'topLeft'],
};

const SIDE_PAIR_SLOTS: Record<SideKey, readonly [HalfTraySlot, HalfTraySlot]> = {
  top: ['topLeft', 'topRight'],
  right: ['rightTop', 'rightBottom'],
  bottom: ['bottomRight', 'bottomLeft'],
  left: ['leftBottom', 'leftTop'],
};

function getSlotCols(
  slot: HalfTraySlot,
  gridSize: number,
  splitParity: boolean
): number {
  const small = Math.floor(gridSize / 2);
  const large = Math.ceil(gridSize / 2);
  const isLeading =
    slot === 'topLeft' ||
    slot === 'rightTop' ||
    slot === 'bottomRight' ||
    slot === 'leftBottom';
  if (!splitParity) {
    return isLeading ? large : small;
  }
  return isLeading ? small : large;
}

function getRestPoses(
  gridSize: number,
  splitParity: boolean
): Record<HalfTraySlot, LoopPose> {
  const tl = getSlotCols('topLeft', gridSize, splitParity);
  const tr = gridSize - tl;
  const rt = getSlotCols('rightTop', gridSize, splitParity);
  const rb = gridSize - rt;
  const br = getSlotCols('bottomRight', gridSize, splitParity);
  const bl = gridSize - br;
  const lb = getSlotCols('leftBottom', gridSize, splitParity);
  const lt = gridSize - lb;

  return {
    topLeft: { cx: 2 + tl * 0.5, cy: 1.0, angle: 0, cols: tl },
    topRight: { cx: 2 + tl + tr * 0.5, cy: 1.0, angle: 0, cols: tr },
    rightTop: { cx: gridSize + 3.0, cy: 2 + rt * 0.5, angle: 90, cols: rt },
    rightBottom: { cx: gridSize + 3.0, cy: 2 + rt + rb * 0.5, angle: 90, cols: rb },
    bottomRight: {
      cx: 2 + gridSize - br * 0.5,
      cy: gridSize + 3.0,
      angle: 180,
      cols: br,
    },
    bottomLeft: {
      cx: 2 + gridSize - br - bl * 0.5,
      cy: gridSize + 3.0,
      angle: 180,
      cols: bl,
    },
    leftBottom: { cx: 1.0, cy: 2 + gridSize - lb * 0.5, angle: 270, cols: lb },
    leftTop: { cx: 1.0, cy: 2 + gridSize - lb - lt * 0.5, angle: 270, cols: lt },
  };
}

let globalTokenSeq = 1;
let globalDropAnimSeq = 1;

function nextTokenId(): number {
  return globalTokenSeq++;
}

function nextDropAnimSeq(): number {
  return globalDropAnimSeq++;
}

function randomTokenType(): TokenType {
  return TOKEN_TYPES[Math.floor(Math.random() * TOKEN_TYPES.length)];
}

function isInsideGrid(x: number, y: number, gridSize: number): boolean {
  return x >= 0 && x < gridSize && y >= 0 && y < gridSize;
}

function sameCoord(a: Coord, b: Coord): boolean {
  return a.x === b.x && a.y === b.y;
}

function isBlockedCenterTile(coord: Coord, gridSize: number): boolean {
  if (gridSize % 2 === 0) return false;
  const mid = Math.floor(gridSize / 2);
  return coord.x === mid && coord.y === mid;
}

function boardToScreen(coord: Coord, gridSize: number, turnsCW: number): Coord {
  const k = ((turnsCW % 4) + 4) % 4;
  switch (k) {
    case 1:
      return { x: gridSize - 1 - coord.y, y: coord.x };
    case 2:
      return { x: gridSize - 1 - coord.x, y: gridSize - 1 - coord.y };
    case 3:
      return { x: coord.y, y: gridSize - 1 - coord.x };
    default:
      return coord;
  }
}

function screenToBoard(coord: Coord, gridSize: number, turnsCW: number): Coord {
  const k = ((turnsCW % 4) + 4) % 4;
  switch (k) {
    case 1:
      return { x: coord.y, y: gridSize - 1 - coord.x };
    case 2:
      return { x: gridSize - 1 - coord.x, y: gridSize - 1 - coord.y };
    case 3:
      return { x: gridSize - 1 - coord.y, y: coord.x };
    default:
      return coord;
  }
}

function isBodyBlockingSide(
  side: SideKey,
  targetPos: Coord,
  blockerPos: Coord
): boolean {
  switch (side) {
    case 'top':
      return blockerPos.x === targetPos.x && blockerPos.y < targetPos.y;
    case 'bottom':
      return blockerPos.x === targetPos.x && blockerPos.y > targetPos.y;
    case 'left':
      return blockerPos.y === targetPos.y && blockerPos.x < targetPos.x;
    case 'right':
      return blockerPos.y === targetPos.y && blockerPos.x > targetPos.x;
  }
}

function manhattan(a: Coord, b: Coord): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function pickTwoRandomSides(prev?: [SideKey, SideKey]): [SideKey, SideKey] {
  const candidates = prev
    ? SIDE_PAIRS.filter(
        ([a, b]) => !((a === prev[0] && b === prev[1]) || (a === prev[1] && b === prev[0]))
      )
    : SIDE_PAIRS;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function pickRandomActiveCranks(
  meters: Record<SideKey, number>,
  prev?: SideKey[]
): SideKey[] {
  const available = ALL_SIDES.filter((s) => meters[s] > 0);
  if (available.length <= 2) return available;

  const pairs: [SideKey, SideKey][] = [];
  for (let i = 0; i < available.length; i++) {
    for (let j = i + 1; j < available.length; j++) {
      pairs.push([available[i], available[j]]);
    }
  }

  const filtered =
    prev && prev.length === 2
      ? pairs.filter(
          ([a, b]) => !((a === prev[0] && b === prev[1]) || (a === prev[1] && b === prev[0]))
        )
      : pairs;
  const pool = filtered.length > 0 ? filtered : pairs;
  return pool[Math.floor(Math.random() * pool.length)];
}

function createInitialHalfTrays(
  gridSize: number,
  splitParity: boolean
): Record<HalfTraySlot, HalfTrayData> {
  const totalTokens = 8 * gridSize;
  const pool: TokenType[] = [];
  for (let i = 0; i < totalTokens; i++) {
    pool.push(TOKEN_TYPES[i % TOKEN_TYPES.length]);
  }
  const shuffled = shuffle(pool);
  const result = {} as Record<HalfTraySlot, HalfTrayData>;
  let cursor = 0;
  ALL_SLOTS.forEach((slot, idx) => {
    const count = getSlotCols(slot, gridSize, splitParity) * 2;
    result[slot] = {
      id: idx,
      tokens: shuffled.slice(cursor, cursor + count).map((type) => ({
        id: nextTokenId(),
        type,
        dropSeq: 0,
      })),
    };
    cursor += count;
  });
  return result;
}

function shiftLoopTrays(
  trays: Record<HalfTraySlot, HalfTrayData>,
  side: SideKey,
  stepsClockwise: number,
  gridSize: number
): Record<HalfTraySlot, HalfTrayData> {
  const list = LOOP_SLOTS[side];
  const rawSteps = ((stepsClockwise % 4) + 4) % 4;
  // On odd grids, small <-> small and large <-> large swap across 180° pairs
  const steps = gridSize % 2 === 1 ? (rawSteps === 2 ? 2 : 0) : rawSteps;
  if (steps === 0) return trays;
  const next = { ...trays };
  for (let i = 0; i < 4; i++) {
    const targetSlot = list[(i + steps) % 4];
    next[targetSlot] = trays[list[i]];
  }
  return next;
}

function flipSplitTrays(
  trays: Record<HalfTraySlot, HalfTrayData>,
  gridSize: number,
  nextSplitParity: boolean
): Record<HalfTraySlot, HalfTrayData> {
  if (gridSize % 2 === 0) return trays;
  const next = { ...trays };
  (['top', 'right', 'bottom', 'left'] as const).forEach((side) => {
    const [firstSlot, secondSlot] = SIDE_PAIR_SLOTS[side];
    const firstToks = trays[firstSlot].tokens;
    const secondToks = trays[secondSlot].tokens;
    const firstCols = Math.floor(firstToks.length / 2);
    const secondCols = Math.floor(secondToks.length / 2);

    const sideCols: { outer: TokenCell; inner: TokenCell }[] = [];
    for (let c = 0; c < firstCols; c++) {
      sideCols.push({ outer: firstToks[c], inner: firstToks[firstCols + c] });
    }
    for (let c = 0; c < secondCols; c++) {
      sideCols.push({ outer: secondToks[c], inner: secondToks[secondCols + c] });
    }

    const nextFirstCols = getSlotCols(firstSlot, gridSize, nextSplitParity);
    const firstSlice = sideCols.slice(0, nextFirstCols);
    const secondSlice = sideCols.slice(nextFirstCols);

    next[firstSlot] = {
      ...trays[firstSlot],
      tokens: [
        ...firstSlice.map((col) => ({ ...col.outer, dropSeq: 0 })),
        ...firstSlice.map((col) => ({ ...col.inner, dropSeq: 0 })),
      ],
    };
    next[secondSlot] = {
      ...trays[secondSlot],
      tokens: [
        ...secondSlice.map((col) => ({ ...col.outer, dropSeq: 0 })),
        ...secondSlice.map((col) => ({ ...col.inner, dropSeq: 0 })),
      ],
    };
  });
  return next;
}

function getAlignedTrayCell(
  side: SideKey,
  target: Coord,
  gridSize: number,
  splitParity: boolean
): {
  slot: HalfTraySlot;
  slotCols: number;
  innerIdx: number;
  outerIdx: number;
  fromStage: Coord;
} {
  let slot: HalfTraySlot;
  let slotCols: number;
  let col: number;
  let fromStage: Coord;

  switch (side) {
    case 'top': {
      const tl = getSlotCols('topLeft', gridSize, splitParity);
      if (target.x < tl) {
        slot = 'topLeft';
        slotCols = tl;
        col = target.x;
      } else {
        slot = 'topRight';
        slotCols = gridSize - tl;
        col = target.x - tl;
      }
      fromStage = { x: 2 + target.x + 0.5, y: 1.5 };
      break;
    }
    case 'right': {
      const rt = getSlotCols('rightTop', gridSize, splitParity);
      if (target.y < rt) {
        slot = 'rightTop';
        slotCols = rt;
        col = target.y;
      } else {
        slot = 'rightBottom';
        slotCols = gridSize - rt;
        col = target.y - rt;
      }
      fromStage = { x: gridSize + 2.5, y: 2 + target.y + 0.5 };
      break;
    }
    case 'bottom': {
      const br = getSlotCols('bottomRight', gridSize, splitParity);
      const bl = gridSize - br;
      if (target.x >= bl) {
        slot = 'bottomRight';
        slotCols = br;
        col = gridSize - 1 - target.x;
      } else {
        slot = 'bottomLeft';
        slotCols = bl;
        col = bl - 1 - target.x;
      }
      fromStage = { x: 2 + target.x + 0.5, y: gridSize + 2.5 };
      break;
    }
    case 'left': {
      const lb = getSlotCols('leftBottom', gridSize, splitParity);
      const lt = gridSize - lb;
      if (target.y >= lt) {
        slot = 'leftBottom';
        slotCols = lb;
        col = gridSize - 1 - target.y;
      } else {
        slot = 'leftTop';
        slotCols = lt;
        col = lt - 1 - target.y;
      }
      fromStage = { x: 1.5, y: 2 + target.y + 0.5 };
      break;
    }
  }

  return {
    slot,
    slotCols,
    innerIdx: slotCols + col,
    outerIdx: col,
    fromStage,
  };
}

function consumeAndRefillSlot(
  trays: Record<HalfTraySlot, HalfTrayData>,
  slot: HalfTraySlot,
  innerIdx: number,
  slotCols: number
): { nextTrays: Record<HalfTraySlot, HalfTrayData>; consumedToken: TokenType } {
  const outerIdx = innerIdx - slotCols;
  const currentTray = trays[slot];
  const consumedToken = currentTray.tokens[innerIdx].type;
  const nextTokens = [...currentTray.tokens];

  // Match-3 inward shift: outer token slides into inner slot, fresh token drops into outer slot
  nextTokens[innerIdx] = {
    ...currentTray.tokens[outerIdx],
    dropSeq: nextDropAnimSeq(),
  };
  nextTokens[outerIdx] = {
    id: nextTokenId(),
    type: randomTokenType(),
    dropSeq: nextDropAnimSeq(),
  };

  return {
    consumedToken,
    nextTrays: {
      ...trays,
      [slot]: {
        ...currentTray,
        tokens: nextTokens,
      },
    },
  };
}

function getTokenStageLocation(
  trays: Record<HalfTraySlot, HalfTrayData>,
  tokenId: number,
  gridSize: number,
  splitParity: boolean
): { side: SideKey; type: TokenType; stage: Coord } | null {
  const restPoses = getRestPoses(gridSize, splitParity);
  for (const slot of ALL_SLOTS) {
    const tokens = trays[slot].tokens;
    for (let idx = 0; idx < tokens.length; idx++) {
      if (tokens[idx].id !== tokenId) continue;
      const pose = restPoses[slot];
      const cols = Math.max(1, pose.cols);
      const col = idx % cols;
      const row = idx < cols ? 0 : 1;
      const localX = col + 0.5 - cols / 2;
      const localY = row + 0.5 - 1.0;
      const rad = (pose.angle * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      return {
        side: getSideForSlot(slot),
        type: tokens[idx].type,
        stage: {
          x: pose.cx + localX * cos - localY * sin,
          y: pose.cy + localX * sin + localY * cos,
        },
      };
    }
  }
  return null;
}

function swapTokensById(
  trays: Record<HalfTraySlot, HalfTrayData>,
  idA: number,
  idB: number
): Record<HalfTraySlot, HalfTrayData> {
  if (idA === idB) return trays;

  let locA: { slot: HalfTraySlot; idx: number; type: TokenType } | null = null;
  let locB: { slot: HalfTraySlot; idx: number; type: TokenType } | null = null;

  for (const slot of ALL_SLOTS) {
    const tokens = trays[slot].tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].id === idA) {
        locA = { slot, idx: i, type: tokens[i].type };
      } else if (tokens[i].id === idB) {
        locB = { slot, idx: i, type: tokens[i].type };
      }
    }
  }

  if (!locA || !locB) return trays;

  const nextTrays = { ...trays };

  if (locA.slot === locB.slot) {
    const updated = [...trays[locA.slot].tokens];
    updated[locA.idx] = { ...updated[locA.idx], type: locB.type, dropSeq: 0 };
    updated[locB.idx] = { ...updated[locB.idx], type: locA.type, dropSeq: 0 };
    nextTrays[locA.slot] = { ...trays[locA.slot], tokens: updated };
  } else {
    const updatedA = [...trays[locA.slot].tokens];
    const updatedB = [...trays[locB.slot].tokens];
    updatedA[locA.idx] = { ...updatedA[locA.idx], type: locB.type, dropSeq: 0 };
    updatedB[locB.idx] = { ...updatedB[locB.idx], type: locA.type, dropSeq: 0 };
    nextTrays[locA.slot] = { ...trays[locA.slot], tokens: updatedA };
    nextTrays[locB.slot] = { ...trays[locB.slot], tokens: updatedB };
  }

  return nextTrays;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function sampleOddLoopPose(
  gridSize: number,
  splitParity: boolean,
  side: SideKey,
  slotIdx: number,
  progressCW: number
): LoopPose {
  const restPoses = getRestPoses(gridSize, splitParity);
  const list = LOOP_SLOTS[side];
  const p0 = restPoses[list[0]];
  const p1 = restPoses[list[1]];
  const p2 = restPoses[list[2]];
  const p3 = restPoses[list[3]];
  const fixedCols = restPoses[list[slotIdx]].cols;
  const returnBow = gridSize * 0.185;

  // Each tray orbits strictly to its same-size partner (s0 <-> s2, s1 <-> s3)
  // keeping constant column width with zero compression or expansion.
  const rawU = (((progressCW % 4) + 4) % 4) / 2; // [0, 2)
  const phase = slotIdx < 2 ? rawU : (rawU + 1) % 2;
  const isForward = phase < 1;
  const f = isForward ? phase : phase - 1;
  const arc = Math.sin(f * Math.PI);
  const ef = easeInOutQuad(f);
  const isFirstPair = slotIdx === 0 || slotIdx === 2;

  switch (side) {
    case 'top':
      if (isFirstPair) {
        return isForward
          ? {
              cx: lerp(p0.cx, p2.cx, ef) - arc * 0.65,
              cy: lerp(p0.cy, p2.cy, ef) - arc * 1.15,
              angle: lerp(270, 360, ef),
              cols: fixedCols,
            }
          : {
              cx: lerp(p2.cx, p0.cx, ef) + arc * 0.45,
              cy: lerp(p2.cy, p0.cy, ef) + arc * (returnBow + 0.55),
              angle: lerp(0, 270, ef),
              cols: fixedCols,
            };
      }
      return isForward
        ? {
            cx: lerp(p1.cx, p3.cx, ef) + arc * 1.15,
            cy: lerp(p1.cy, p3.cy, ef) - arc * 0.65,
            angle: lerp(0, 90, ef),
            cols: fixedCols,
          }
        : {
            cx: lerp(p3.cx, p1.cx, ef) - arc * (returnBow * 0.4),
            cy: lerp(p3.cy, p1.cy, ef) + arc * (returnBow + 0.4),
            angle: lerp(90, 360, ef),
            cols: fixedCols,
          };

    case 'right':
      if (isFirstPair) {
        return isForward
          ? {
              cx: lerp(p0.cx, p2.cx, ef) + arc * 1.15,
              cy: lerp(p0.cy, p2.cy, ef) - arc * 0.65,
              angle: lerp(0, 90, ef),
              cols: fixedCols,
            }
          : {
              cx: lerp(p2.cx, p0.cx, ef) - arc * (returnBow + 0.55),
              cy: lerp(p2.cy, p0.cy, ef) + arc * 0.45,
              angle: lerp(90, 360, ef),
              cols: fixedCols,
            };
      }
      return isForward
        ? {
            cx: lerp(p1.cx, p3.cx, ef) + arc * 0.65,
            cy: lerp(p1.cy, p3.cy, ef) + arc * 1.15,
            angle: lerp(90, 180, ef),
            cols: fixedCols,
          }
        : {
            cx: lerp(p3.cx, p1.cx, ef) - arc * (returnBow + 0.4),
            cy: lerp(p3.cy, p1.cy, ef) - arc * (returnBow * 0.4),
            angle: lerp(180, 450, ef),
            cols: fixedCols,
          };

    case 'bottom':
      if (isFirstPair) {
        return isForward
          ? {
              cx: lerp(p0.cx, p2.cx, ef) + arc * 0.65,
              cy: lerp(p0.cy, p2.cy, ef) + arc * 1.15,
              angle: lerp(90, 180, ef),
              cols: fixedCols,
            }
          : {
              cx: lerp(p2.cx, p0.cx, ef) - arc * 0.45,
              cy: lerp(p2.cy, p0.cy, ef) - arc * (returnBow + 0.55),
              angle: lerp(180, 450, ef),
              cols: fixedCols,
            };
      }
      return isForward
        ? {
            cx: lerp(p1.cx, p3.cx, ef) - arc * 1.15,
            cy: lerp(p1.cy, p3.cy, ef) + arc * 0.65,
            angle: lerp(180, 270, ef),
            cols: fixedCols,
          }
        : {
            cx: lerp(p3.cx, p1.cx, ef) + arc * (returnBow * 0.4),
            cy: lerp(p3.cy, p1.cy, ef) - arc * (returnBow + 0.4),
            angle: lerp(270, 540, ef),
            cols: fixedCols,
          };

    case 'left':
      if (isFirstPair) {
        return isForward
          ? {
              cx: lerp(p0.cx, p2.cx, ef) - arc * 1.15,
              cy: lerp(p0.cy, p2.cy, ef) + arc * 0.65,
              angle: lerp(180, 270, ef),
              cols: fixedCols,
            }
          : {
              cx: lerp(p2.cx, p0.cx, ef) + arc * (returnBow + 0.55),
              cy: lerp(p2.cy, p0.cy, ef) - arc * 0.45,
              angle: lerp(270, 540, ef),
              cols: fixedCols,
            };
      }
      return isForward
        ? {
            cx: lerp(p1.cx, p3.cx, ef) - arc * 0.65,
            cy: lerp(p1.cy, p3.cy, ef) - arc * 1.15,
            angle: lerp(270, 360, ef),
            cols: fixedCols,
          }
        : {
            cx: lerp(p3.cx, p1.cx, ef) + arc * (returnBow + 0.4),
            cy: lerp(p3.cy, p1.cy, ef) + arc * (returnBow * 0.4),
            angle: lerp(0, 270, ef),
            cols: fixedCols,
          };
  }
}

function sampleLoopPose(
  gridSize: number,
  splitParity: boolean,
  side: SideKey,
  slotIdx: number,
  progressCW: number
): LoopPose {
  if (gridSize % 2 === 1) {
    return sampleOddLoopPose(gridSize, splitParity, side, slotIdx, progressCW);
  }

  const p = (((slotIdx + progressCW) % 4) + 4) % 4;
  const seg = Math.floor(p);
  const f = p - seg;
  const arc = Math.sin(f * Math.PI);
  const ef = easeInOutQuad(f);

  const restPoses = getRestPoses(gridSize, splitParity);
  const list = LOOP_SLOTS[side];
  const p0 = restPoses[list[0]];
  const p1 = restPoses[list[1]];
  const p2 = restPoses[list[2]];
  const p3 = restPoses[list[3]];
  const returnBow = gridSize * 0.185;

  switch (side) {
    case 'top':
      switch (seg) {
        case 0:
          return {
            cx: lerp(p0.cx, p1.cx, ef) - arc * 0.9,
            cy: lerp(p0.cy, p1.cy, ef) - arc * 0.9,
            angle: lerp(270, 360, ef),
            cols: lerp(p0.cols, p1.cols, ef),
          };
        case 1:
          return {
            cx: lerp(p1.cx, p2.cx, ef),
            cy: p1.cy - arc * 0.35,
            angle: 0,
            cols: lerp(p1.cols, p2.cols, ef),
          };
        case 2:
          return {
            cx: lerp(p2.cx, p3.cx, ef) + arc * 0.9,
            cy: lerp(p2.cy, p3.cy, ef) - arc * 0.9,
            angle: lerp(0, 90, ef),
            cols: lerp(p2.cols, p3.cols, ef),
          };
        default:
          return {
            cx: lerp(p3.cx, p0.cx, ef),
            cy: lerp(p3.cy, p0.cy, ef) + arc * returnBow,
            angle: lerp(90, 270, ef),
            cols: lerp(p3.cols, p0.cols, ef),
          };
      }

    case 'right':
      switch (seg) {
        case 0:
          return {
            cx: lerp(p0.cx, p1.cx, ef) + arc * 0.9,
            cy: lerp(p0.cy, p1.cy, ef) - arc * 0.9,
            angle: lerp(0, 90, ef),
            cols: lerp(p0.cols, p1.cols, ef),
          };
        case 1:
          return {
            cx: p1.cx + arc * 0.35,
            cy: lerp(p1.cy, p2.cy, ef),
            angle: 90,
            cols: lerp(p1.cols, p2.cols, ef),
          };
        case 2:
          return {
            cx: lerp(p2.cx, p3.cx, ef) + arc * 0.9,
            cy: lerp(p2.cy, p3.cy, ef) + arc * 0.9,
            angle: lerp(90, 180, ef),
            cols: lerp(p2.cols, p3.cols, ef),
          };
        default:
          return {
            cx: lerp(p3.cx, p0.cx, ef) - arc * returnBow,
            cy: lerp(p3.cy, p0.cy, ef),
            angle: lerp(180, 360, ef),
            cols: lerp(p3.cols, p0.cols, ef),
          };
      }

    case 'bottom':
      switch (seg) {
        case 0:
          return {
            cx: lerp(p0.cx, p1.cx, ef) + arc * 0.9,
            cy: lerp(p0.cy, p1.cy, ef) + arc * 0.9,
            angle: lerp(90, 180, ef),
            cols: lerp(p0.cols, p1.cols, ef),
          };
        case 1:
          return {
            cx: lerp(p1.cx, p2.cx, ef),
            cy: p1.cy + arc * 0.35,
            angle: 180,
            cols: lerp(p1.cols, p2.cols, ef),
          };
        case 2:
          return {
            cx: lerp(p2.cx, p3.cx, ef) - arc * 0.9,
            cy: lerp(p2.cy, p3.cy, ef) + arc * 0.9,
            angle: lerp(180, 270, ef),
            cols: lerp(p2.cols, p3.cols, ef),
          };
        default:
          return {
            cx: lerp(p3.cx, p0.cx, ef),
            cy: lerp(p3.cy, p0.cy, ef) - arc * returnBow,
            angle: lerp(270, 450, ef),
            cols: lerp(p3.cols, p0.cols, ef),
          };
      }

    case 'left':
      switch (seg) {
        case 0:
          return {
            cx: lerp(p0.cx, p1.cx, ef) - arc * 0.9,
            cy: lerp(p0.cy, p1.cy, ef) + arc * 0.9,
            angle: lerp(180, 270, ef),
            cols: lerp(p0.cols, p1.cols, ef),
          };
        case 1:
          return {
            cx: p1.cx - arc * 0.35,
            cy: lerp(p1.cy, p2.cy, ef),
            angle: 270,
            cols: lerp(p1.cols, p2.cols, ef),
          };
        case 2:
          return {
            cx: lerp(p2.cx, p3.cx, ef) - arc * 0.9,
            cy: lerp(p2.cy, p3.cy, ef) - arc * 0.9,
            angle: lerp(270, 360, ef),
            cols: lerp(p2.cols, p3.cols, ef),
          };
        default:
          return {
            cx: lerp(p3.cx, p0.cx, ef) + arc * returnBow,
            cy: lerp(p3.cy, p0.cy, ef),
            angle: lerp(0, 180, ef),
            cols: lerp(p3.cols, p0.cols, ef),
          };
      }
  }
}

function getSideForSlot(slot: HalfTraySlot): SideKey {
  switch (slot) {
    case 'topLeft':
    case 'topRight':
      return 'top';
    case 'rightTop':
    case 'rightBottom':
      return 'right';
    case 'bottomRight':
    case 'bottomLeft':
      return 'bottom';
    case 'leftBottom':
    case 'leftTop':
      return 'left';
  }
}

function getCombinedSideTokens(
  trays: Record<HalfTraySlot, HalfTrayData>,
  side: SideKey
): TokenCell[] {
  const [firstSlot, secondSlot] = SIDE_PAIR_SLOTS[side];
  const t1 = trays[firstSlot].tokens;
  const t2 = trays[secondSlot].tokens;
  const c1 = Math.floor(t1.length / 2);
  const c2 = Math.floor(t2.length / 2);
  return [...t1.slice(0, c1), ...t2.slice(0, c2), ...t1.slice(c1), ...t2.slice(c2)];
}

function getUnifiedSidePose(side: SideKey, gridSize: number): LoopPose {
  switch (side) {
    case 'top':
      return { cx: 2 + gridSize * 0.5, cy: 1.0, angle: 0, cols: gridSize };
    case 'right':
      return { cx: gridSize + 3.0, cy: 2 + gridSize * 0.5, angle: 90, cols: gridSize };
    case 'bottom':
      return { cx: 2 + gridSize * 0.5, cy: gridSize + 3.0, angle: 180, cols: gridSize };
    case 'left':
      return { cx: 1.0, cy: 2 + gridSize * 0.5, angle: 270, cols: gridSize };
  }
}

function clearTrayDropSeqs(
  trays: Record<HalfTraySlot, HalfTrayData>
): Record<HalfTraySlot, HalfTrayData> {
  const next = { ...trays };
  ALL_SLOTS.forEach((slot) => {
    next[slot] = {
      ...trays[slot],
      tokens: trays[slot].tokens.map((tok) =>
        tok.dropSeq > 0 ? { ...tok, dropSeq: 0 } : tok
      ),
    };
  });
  return next;
}

function cycleConveyorTrack(
  trays: Record<HalfTraySlot, HalfTrayData>,
  side: SideKey,
  stepsClockwise = 1
): Record<HalfTraySlot, HalfTrayData> {
  const [firstSlot, secondSlot] = SIDE_PAIR_SLOTS[side];
  const t1 = trays[firstSlot].tokens;
  const t2 = trays[secondSlot].tokens;
  const c1 = Math.floor(t1.length / 2);
  const c2 = Math.floor(t2.length / 2);
  const totalCols = c1 + c2;
  const ringLen = totalCols * 2;
  if (totalCols <= 0) return trays;

  const shift = ((stepsClockwise % ringLen) + ringLen) % ringLen;
  if (shift === 0) return trays;

  const outer = [...t1.slice(0, c1), ...t2.slice(0, c2)];
  const inner = [...t1.slice(c1), ...t2.slice(c2)];

  // Flatten into clockwise perimeter order: outer left->right, then inner right->left
  const ring: TokenCell[] = [...outer, ...[...inner].reverse()];
  const rotated: TokenCell[] = new Array(ringLen);
  for (let i = 0; i < ringLen; i++) {
    rotated[(i + shift) % ringLen] = { ...ring[i], dropSeq: 0 };
  }

  const nextOuter = rotated.slice(0, totalCols);
  const nextInner = rotated.slice(totalCols).reverse();

  return {
    ...trays,
    [firstSlot]: {
      ...trays[firstSlot],
      tokens: [...nextOuter.slice(0, c1), ...nextInner.slice(0, c1)],
    },
    [secondSlot]: {
      ...trays[secondSlot],
      tokens: [...nextOuter.slice(c1), ...nextInner.slice(c1)],
    },
  };
}

function playStepTone(
  type:
    | 'player'
    | 'enemy'
    | 'dial'
    | 'conveyor'
    | 'roll'
    | 'order_pick'
    | 'shield_up'
    | 'shield_down'
    | 'attack'
    | 'hit'
    | 'lock'
    | 'board_rotate',
  ctxRef: { current: AudioContext | null }
) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!ctxRef.current) {
      ctxRef.current = new AudioCtx();
    }
    const ctx = ctxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const now = ctx.currentTime;

    if (type === 'board_rotate') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(165, now);
      osc.frequency.exponentialRampToValueAtTime(245, now + 0.14);
      gain.gain.setValueAtTime(0.045, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);
      return;
    }

    if (type === 'lock') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(110, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.14);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);
      return;
    }

    if (type === 'dial') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.045);
      gain.gain.setValueAtTime(0.035, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.06);
      return;
    }

    if (type === 'conveyor') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(310, now + 0.04);
      gain.gain.setValueAtTime(0.028, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.06);
      return;
    }

    if (type === 'roll') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(480, now);
      osc.frequency.exponentialRampToValueAtTime(360, now + 0.03);
      gain.gain.setValueAtTime(0.018, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.04);
      return;
    }

    if (type === 'order_pick') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(720, now + 0.09);
      gain.gain.setValueAtTime(0.032, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
      return;
    }

    if (type === 'shield_up') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(380, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.12);
      gain.gain.setValueAtTime(0.045, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
      return;
    }

    if (type === 'shield_down') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(130, now + 0.12);
      gain.gain.setValueAtTime(0.045, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
      return;
    }

    if (type === 'attack') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(780, now + 0.09);
      gain.gain.setValueAtTime(0.03, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
      return;
    }

    if (type === 'hit') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(58, now + 0.11);
      gain.gain.setValueAtTime(0.055, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.14);
      return;
    }

    osc.type = type === 'player' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(type === 'player' ? 320 : 210, now);
    osc.frequency.exponentialRampToValueAtTime(type === 'player' ? 420 : 165, now + 0.06);
    gain.gain.setValueAtTime(0.04, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.08);
  } catch {
    // Ignore audio errors if blocked
  }
}

function chooseEnemyMove(
  enemy: Coord,
  player: Coord,
  lastEnemy: Coord | null,
  gridSize: number,
  centerBlocked = true
): Coord {
  const candidates = DIRS.map((d) => ({ x: enemy.x + d.x, y: enemy.y + d.y })).filter(
    (c) =>
      isInsideGrid(c.x, c.y, gridSize) &&
      !sameCoord(c, player) &&
      (!centerBlocked || !isBlockedCenterTile(c, gridSize))
  );

  if (candidates.length === 0) return enemy;

  const distNow = manhattan(enemy, player);

  const scored = candidates.map((c) => {
    const d = manhattan(c, player);
    let score = 0;

    if (distNow > 2) {
      score += (distNow - d) * 10;
    } else if (distNow === 1) {
      score += d === 2 ? 4 : 2;
    } else {
      score += d === 1 ? 6 : 2;
    }

    if (lastEnemy && sameCoord(c, lastEnemy)) {
      score -= 5;
    }

    score += Math.random() * 1.5;

    return { coord: c, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].coord;
}

function AttackIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M14.5 17.5L3 6V3h3l11.5 11.5" />
      <path d="M13 19l6-6" />
      <path d="M16 16l4 4" />
      <path d="M19 21l2-2" />
    </svg>
  );
}

function DefenseIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function PotionIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M9 3h6" />
      <path d="M10 3v5l-5 8.5A3 3 0 0 0 7.6 21h8.8a3 3 0 0 0 2.6-4.5L14 8V3" />
      <path d="M7.2 15h9.6" />
    </svg>
  );
}

function ReplayIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

function CenterBoardButton({
  gridSize,
  disabled,
  isRotating,
  spinsLeft,
  maxSpins,
  onSpinBoardAndPlayers,
  onSpinFloorOnly,
  onFloorHoldEnd,
}: {
  gridSize: number;
  disabled: boolean;
  isRotating: boolean;
  spinsLeft: number;
  maxSpins: number;
  onSpinBoardAndPlayers: (dir: -1 | 1) => void;
  onSpinFloorOnly: (dir: -1 | 1) => void;
  onFloorHoldEnd: () => void;
}) {
  const isOdd = gridSize % 2 === 1;
  const holdRef = useRef<{
    dir: -1 | 1 | null;
    didHold: boolean;
    holdTimer: number | null;
    repeatTimer: number | null;
  }>({
    dir: null,
    didHold: false,
    holdTimer: null,
    repeatTimer: null,
  });
  const [holdingDir, setHoldingDir] = useState<-1 | 1 | null>(null);

  const clearHold = useCallback(
    (wasCancel: boolean) => {
      const state = holdRef.current;
      if (state.dir === null) return;
      const activeDir = state.dir;
      const didHold = state.didHold;

      if (state.holdTimer !== null) {
        window.clearTimeout(state.holdTimer);
        state.holdTimer = null;
      }
      if (state.repeatTimer !== null) {
        window.clearInterval(state.repeatTimer);
        state.repeatTimer = null;
      }
      state.dir = null;
      state.didHold = false;
      setHoldingDir(null);

      if (didHold) {
        onFloorHoldEnd();
      } else if (!wasCancel) {
        onSpinBoardAndPlayers(activeDir);
      }
    },
    [onFloorHoldEnd, onSpinBoardAndPlayers]
  );

  useEffect(() => {
    const handleUp = () => clearHold(false);
    const handleCancel = () => clearHold(true);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('blur', handleCancel);
    return () => {
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      window.removeEventListener('blur', handleCancel);
      if (holdRef.current.holdTimer !== null) {
        window.clearTimeout(holdRef.current.holdTimer);
      }
      if (holdRef.current.repeatTimer !== null) {
        window.clearInterval(holdRef.current.repeatTimer);
      }
    };
  }, [clearHold]);

  useEffect(() => {
    if (disabled && holdRef.current.dir !== null) {
      clearHold(true);
    }
  }, [disabled, clearHold]);

  const startHold =
    (dir: -1 | 1) => (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      if (disabled || holdRef.current.dir !== null) return;

      holdRef.current.dir = dir;
      holdRef.current.didHold = false;
      setHoldingDir(dir);

      holdRef.current.holdTimer = window.setTimeout(() => {
        if (holdRef.current.dir !== dir) return;
        holdRef.current.didHold = true;
        onSpinFloorOnly(dir);
        holdRef.current.repeatTimer = window.setInterval(() => {
          if (holdRef.current.dir === dir) {
            onSpinFloorOnly(dir);
          }
        }, 320);
      }, 220);
    };

  const handleKeyDown =
    (dir: -1 | 1) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled) {
          onSpinBoardAndPlayers(dir);
        }
      }
    };

  const ringRadius = 15.5;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const segCount = Math.max(0, maxSpins);
  const slotArc = segCount > 0 ? ringCircumference / segCount : ringCircumference;
  const gapArc = segCount > 1 ? Math.min(4.6, slotArc * 0.34) : segCount === 1 ? 4.6 : 0;
  const segArc = Math.max(0.5, slotArc - gapArc);
  const startAngleDeg = -90 + (gapArc / ringCircumference) * 180;
  const stepDeg = segCount > 0 ? 360 / segCount : 360;
  const isDepleted = spinsLeft <= 0;
  const isLow = spinsLeft === 1;

  return (
    <div
      title={`Floor Spins Left: ${spinsLeft}/${maxSpins}`}
      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-20 flex items-center justify-center"
    >
      {/* Segmented Circular Floor-Spin Gas Meter */}
      <svg
        viewBox="0 0 36 36"
        className={[
          'pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transition-opacity duration-200',
          isOdd ? 'w-8 h-8 sm:w-9 sm:h-9' : 'w-7 h-7 sm:w-8 sm:h-8',
          isDepleted ? 'opacity-35' : 'opacity-100',
        ].join(' ')}
        aria-hidden="true"
      >
        {segCount === 0 ? (
          <circle
            cx="18"
            cy="18"
            r={ringRadius}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="2.1"
          />
        ) : (
          Array.from({ length: segCount }, (_, idx) => {
            const fillFrac = Math.max(0, Math.min(1, spinsLeft - idx));
            const rot = startAngleDeg + idx * stepDeg;
            const strokeColor = isLow
              ? 'rgba(251, 146, 60, 0.96)'
              : holdingDir !== null || isRotating
                ? 'rgba(56, 189, 248, 0.98)'
                : 'rgba(125, 211, 252, 0.9)';
            return (
              <g key={idx} transform={`rotate(${rot} 18 18)`}>
                <circle
                  cx="18"
                  cy="18"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeDasharray={`${segArc} ${ringCircumference}`}
                />
                {fillFrac > 0.005 && (
                  <circle
                    cx="18"
                    cy="18"
                    r={ringRadius}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeDasharray={`${segArc * fillFrac} ${ringCircumference}`}
                    className="transition-[stroke-dasharray] duration-150 ease-out motion-reduce:transition-none"
                  />
                )}
              </g>
            );
          })
        )}
      </svg>

      <div
        className={[
          'relative flex items-center justify-center rounded-full p-[1.5px] bg-[#161b23]/90 ring-1 shadow-[0_1px_6px_rgba(0,0,0,0.65),inset_0_1px_1px_rgba(255,255,255,0.05)] transition-all duration-150',
          holdingDir !== null || isRotating
            ? 'ring-sky-400/55 shadow-[0_0_10px_rgba(56,189,248,0.28),0_1px_6px_rgba(0,0,0,0.65)]'
            : 'ring-white/12',
          'gap-[1px]',
        ].join(' ')}
      >
        {([-1, 1] as const).map((dir) => {
          const isHeld = holdingDir === dir;
          const isLeft = dir === -1;
          return (
            <button
              key={dir}
              type="button"
              onPointerDown={startHold(dir)}
              onKeyDown={handleKeyDown(dir)}
              onClick={(e) => e.stopPropagation()}
              disabled={disabled}
              aria-label={
                isLeft
                  ? `Counter-clockwise (${spinsLeft} spins left)`
                  : `Clockwise (${spinsLeft} spins left)`
              }
              className={[
                'relative flex items-center justify-center transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/75 touch-none select-none overflow-hidden',
                isOdd
                  ? 'w-2.5 h-2.5 sm:w-3 sm:h-3'
                  : 'w-[9px] h-[10px] sm:w-[11px] sm:h-[12px]',
                isLeft
                  ? 'rounded-l-full rounded-r-[2px]'
                  : 'rounded-r-full rounded-l-[2px]',
                disabled
                  ? isRotating
                    ? 'bg-gradient-to-b from-[#233249] to-[#172234] ring-1 ring-sky-400/65 shadow-[inset_0_1px_0_rgba(125,211,252,0.25)] cursor-wait'
                    : 'bg-[#171c25]/90 ring-1 ring-white/8 opacity-60 cursor-not-allowed'
                  : isHeld
                    ? 'scale-[0.9] bg-gradient-to-b from-[#1e2d44] to-[#152031] ring-1 ring-sky-300/80 shadow-[inset_0_1px_3px_rgba(0,0,0,0.65),0_0_8px_rgba(56,189,248,0.4)] cursor-pointer'
                    : 'bg-gradient-to-b from-[#252e3e] to-[#19202c] hover:from-[#2f3b50] hover:to-[#1f2837] active:scale-[0.92] ring-1 ring-white/14 hover:ring-amber-300/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)] cursor-pointer',
              ].join(' ')}
            >
              <svg
                viewBox="0 0 14 14"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                strokeLinejoin="round"
                className={[
                  isOdd ? 'w-2 h-2' : 'w-[7px] h-[7px] sm:w-2 sm:h-2',
                  disabled
                    ? isRotating
                      ? 'text-sky-300'
                      : 'text-slate-600/75'
                    : isHeld
                      ? 'text-sky-300'
                      : 'text-amber-300/80',
                ].join(' ')}
                aria-hidden="true"
              >
                {isLeft ? (
                  <>
                    <path d="M9.8 4.4A4 4 0 0 0 3.6 7c0 1.6 1 3 2.5 3.6" />
                    <path d="M5.6 3.1L3.3 4.1l.9 2.2" />
                  </>
                ) : (
                  <>
                    <path d="M4.2 4.4A4 4 0 0 1 10.4 7c0 1.6-1 3-2.5 3.6" />
                    <path d="M8.4 3.1l2.3 1-.9 2.2" />
                  </>
                )}
              </svg>
            </button>
          );
        })}
      </div>

      {/* Numeric Spins Remaining Badge */}
      <span
        aria-hidden="true"
        className={[
          'pointer-events-none absolute left-1/2 -translate-x-1/2 px-1 py-[1px] rounded bg-[#0e1116]/92 ring-1 text-[8px] sm:text-[9px] font-bold tabular-nums leading-none',
          isOdd ? 'top-[calc(100%+7px)] sm:top-[calc(100%+8px)]' : 'top-[calc(100%+6px)]',
          isDepleted
            ? 'text-slate-500 ring-white/10'
            : isLow
              ? 'text-amber-300 ring-amber-400/40'
              : 'text-sky-300 ring-sky-400/35',
        ].join(' ')}
      >
        {spinsLeft}
      </span>
    </div>
  );
}

function TokenBadge({
  token,
  counterAngle,
  isReady,
  isFloating,
  readyBlend,
}: {
  token: TokenType;
  counterAngle: number;
  isReady: boolean;
  isFloating?: boolean;
  readyBlend?: number;
}) {
  const isPotion = token === 'potion';
  const isPlayer = token === 'player_attack' || token === 'player_defense';
  const isAttack = token === 'player_attack' || token === 'enemy_attack';

  const renderIcon = (iconClass: string) =>
    isPotion ? (
      <PotionIcon className={iconClass} />
    ) : isAttack ? (
      <AttackIcon className={iconClass} />
    ) : (
      <DefenseIcon className={iconClass} />
    );

  if (isFloating) {
    return (
      <div
        className={[
          'w-[86%] h-[86%] rounded-[20%] flex items-center justify-center border-[1.5px] sm:border-2 shadow-lg',
          isPotion
            ? 'bg-[#201633]/95 border-violet-400 text-violet-300 shadow-[0_0_22px_rgba(167,139,250,0.55)]'
            : isPlayer
              ? 'bg-[#122620]/95 border-emerald-400 text-emerald-300 shadow-[0_0_22px_rgba(52,211,153,0.55)]'
              : 'bg-[#2a141c]/95 border-rose-400 text-rose-300 shadow-[0_0_22px_rgba(251,113,133,0.55)]',
        ].join(' ')}
      >
        {renderIcon('w-[70%] h-[70%]')}
      </div>
    );
  }

  if (readyBlend !== undefined) {
    const b = Math.max(0, Math.min(1, readyBlend));
    const sizePct = 78 + 18 * b;
    return (
      <div
        style={{
          width: `${sizePct}%`,
          height: `${sizePct}%`,
          transform: `rotate(${counterAngle}deg)`,
        }}
        className="relative rounded-[18%] flex items-center justify-center"
      >
        {b > 0.01 && (
          <div
            style={{ opacity: b }}
            className="pointer-events-none absolute inset-0 rounded-[18%] p-[1.5px] bg-[linear-gradient(135deg,rgba(253,164,175,0.55),rgba(252,211,77,0.48),rgba(110,231,183,0.55),rgba(125,211,252,0.55),rgba(196,181,253,0.55))]"
          >
            <div className="w-full h-full rounded-[15%] bg-[#192233]" />
          </div>
        )}
        <div
          style={{ inset: b > 0.01 ? `${1.5 * b}px` : '0px' }}
          className={[
            'absolute rounded-[16%] flex items-center justify-center border',
            b > 0.5
              ? isPotion
                ? 'border-violet-400/80 text-violet-300 bg-violet-500/24'
                : isPlayer
                  ? 'border-emerald-400/80 text-emerald-300 bg-emerald-500/24'
                  : 'border-rose-400/80 text-rose-300 bg-rose-500/24'
              : isPotion
                ? 'border-violet-400/45 text-violet-300 bg-violet-500/16'
                : isPlayer
                  ? 'border-emerald-400/40 text-emerald-400 bg-emerald-500/15'
                  : 'border-rose-400/40 text-rose-400 bg-rose-500/15',
          ].join(' ')}
        >
          {renderIcon('w-[69%] h-[69%]')}
        </div>
      </div>
    );
  }

  if (isReady) {
    return (
      <div
        style={{
          transform: `rotate(${counterAngle}deg)`,
        }}
        className="w-[96%] h-[96%] rounded-[18%] p-[1.5px] bg-[linear-gradient(135deg,rgba(253,164,175,0.55),rgba(252,211,77,0.48),rgba(110,231,183,0.55),rgba(125,211,252,0.55),rgba(196,181,253,0.55))] transition-all duration-200 motion-reduce:transition-none"
      >
        <div
          className={[
            'w-full h-full rounded-[15%] flex items-center justify-center border bg-[#192233]',
            isPotion
              ? 'border-violet-400/80 text-violet-300'
              : isPlayer
                ? 'border-emerald-400/80 text-emerald-300'
                : 'border-rose-400/80 text-rose-300',
          ].join(' ')}
        >
          <div
            className={[
              'w-full h-full rounded-[13%] flex items-center justify-center',
              isPotion
                ? 'bg-violet-500/24'
                : isPlayer
                  ? 'bg-emerald-500/24'
                  : 'bg-rose-500/24',
            ].join(' ')}
          >
            {renderIcon('w-[72%] h-[72%]')}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        transform: `rotate(${counterAngle}deg)`,
      }}
      className={[
        'w-[78%] h-[78%] rounded-[18%] flex items-center justify-center border transition-all duration-200 motion-reduce:transition-none',
        isPotion
          ? 'bg-violet-500/16 border-violet-400/45 text-violet-300'
          : isPlayer
            ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-400'
            : 'bg-rose-500/15 border-rose-400/40 text-rose-400',
      ].join(' ')}
    >
      {renderIcon('w-[66%] h-[66%]')}
    </div>
  );
}

function StationarySlot({
  style,
  isHighlighted,
  isRolling,
  isOrderFocus,
}: {
  style: React.CSSProperties;
  isHighlighted: boolean;
  isRolling: boolean;
  isOrderFocus: boolean;
}) {
  return (
    <div style={style} className="absolute p-[2px]">
      <div
        className={[
          'w-full h-full rounded-[8px] transition-all motion-reduce:transition-none',
          isRolling || isOrderFocus ? 'duration-100' : 'duration-250',
          isHighlighted
            ? isRolling
              ? 'border-2 border-sky-400/90 bg-sky-400/12 shadow-[0_0_24px_rgba(56,189,248,0.34),inset_0_0_14px_rgba(56,189,248,0.14)]'
              : isOrderFocus
                ? 'border-2 border-violet-400 bg-violet-500/24 shadow-[0_0_32px_rgba(167,139,250,0.65),inset_0_0_20px_rgba(167,139,250,0.3)]'
                : 'border-2 border-amber-400/85 bg-amber-400/10 shadow-[0_0_22px_rgba(251,191,36,0.28),inset_0_0_14px_rgba(251,191,36,0.12)]'
            : 'border border-white/8 bg-[#0b0e13]/75',
        ].join(' ')}
      />
    </div>
  );
}

function CenterTrackBar({
  meter,
  maxMeter,
  segStartFrac,
  segEndFrac,
  isHolding,
}: {
  meter: number;
  maxMeter: number;
  segStartFrac: number;
  segEndFrac: number;
  isHolding: boolean;
}) {
  const fillFraction = maxMeter > 0 ? Math.max(0, Math.min(1, meter / maxMeter)) : 0;
  const isDepleted = meter <= 0.005 || maxMeter <= 0;
  const isLow = meter > 0 && meter <= 2;

  const span = Math.max(0.0001, segEndFrac - segStartFrac);
  const fillStart = 1 - fillFraction;
  const overlapStart = Math.max(segStartFrac, fillStart);
  const overlapEnd = Math.min(segEndFrac, 1);
  const hasFill = overlapEnd > overlapStart;
  const leftPct = hasFill ? ((overlapStart - segStartFrac) / span) * 100 : 0;
  const widthPct = hasFill ? ((overlapEnd - overlapStart) / span) * 100 : 0;

  return (
    <div
      aria-hidden="true"
      className={[
        'pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 z-15 h-[6px] sm:h-[7px] bg-[#090c12]/95 border-y border-white/15 shadow-[inset_0_1px_2px_rgba(0,0,0,0.9)] overflow-hidden transition-opacity duration-150',
        isDepleted ? 'opacity-50' : 'opacity-100',
      ].join(' ')}
    >
      {hasFill && (
        <span
          style={{
            left: `${leftPct}%`,
            width: `${widthPct}%`,
          }}
          className={[
            'absolute top-[1px] bottom-[1px] rounded-full transition-[background-color,box-shadow] duration-150',
            isHolding
              ? isLow
                ? 'bg-amber-300 shadow-[0_0_9px_rgba(251,191,36,0.7)]'
                : 'bg-teal-300 shadow-[0_0_9px_rgba(45,212,191,0.7)]'
              : isLow
                ? 'bg-amber-400/90'
                : 'bg-teal-400/85',
          ].join(' ')}
        />
      )}
    </div>
  );
}

function HalfTrayView({
  tokens,
  pose,
  unitPct,
  isElevated,
  isInHighlightedSlot,
  isOrderFocus = false,
  meter,
  maxMeter,
  segStartFrac,
  segEndFrac,
  isConveyorHolding = false,
  showConveyorBar = true,
  canSwapTokens = false,
  selectedSwapTokenId = null,
  hiddenTokenIds,
  onTokenClick,
}: {
  tokens: TokenCell[];
  pose: LoopPose;
  unitPct: number;
  isElevated: boolean;
  isInHighlightedSlot: boolean;
  isOrderFocus?: boolean;
  meter: number;
  maxMeter: number;
  segStartFrac: number;
  segEndFrac: number;
  isConveyorHolding?: boolean;
  showConveyorBar?: boolean;
  canSwapTokens?: boolean;
  selectedSwapTokenId?: number | null;
  hiddenTokenIds?: Set<number>;
  onTokenClick?: (tokenId: number) => void;
}) {
  const trayCols = Math.max(1, Math.floor(tokens.length / 2));
  const swapInteractive = Boolean(canSwapTokens && !isElevated && onTokenClick);

  return (
    <div
      style={{
        width: `${pose.cols * unitPct}%`,
        height: `${2 * unitPct}%`,
        left: `${pose.cx * unitPct}%`,
        top: `${pose.cy * unitPct}%`,
        transform: `translate(-50%, -50%) rotate(${pose.angle}deg) scale(${isElevated ? 1.06 : isOrderFocus ? 1.04 : 1})`,
        zIndex: isElevated ? 30 : isOrderFocus ? 25 : 20,
      }}
      className="absolute p-[2px] origin-center will-change-transform"
    >
      <div
        style={{
          gridTemplateColumns: `repeat(${trayCols}, minmax(0, 1fr))`,
        }}
        className={[
          'relative w-full h-full grid grid-rows-2 rounded-md overflow-hidden transition-[background-color,box-shadow,opacity] duration-150 motion-reduce:transition-none',
          isElevated
            ? 'bg-[#12161d]/90 ring-1 ring-white/30 shadow-[0_14px_26px_rgba(0,0,0,0.7)] opacity-100'
            : isOrderFocus
              ? 'bg-[#211838]/92 ring-2 ring-violet-400/90 shadow-[0_0_22px_rgba(167,139,250,0.45)] opacity-100'
              : isInHighlightedSlot
                ? 'bg-[#171e2b]/75 ring-1 ring-amber-300/35 opacity-100'
                : 'bg-[#12161d]/88 ring-1 ring-white/10 shadow-[0_4px_10px_rgba(0,0,0,0.3)] opacity-75',
        ].join(' ')}
      >
        {showConveyorBar && (
          <CenterTrackBar
            meter={meter}
            maxMeter={maxMeter}
            segStartFrac={segStartFrac}
            segEndFrac={segEndFrac}
            isHolding={isConveyorHolding}
          />
        )}

        {tokens.map((cell, idx) => {
          const isInnerRow = idx >= trayCols;
          const isInnerReady = !isElevated && isInHighlightedSlot && isInnerRow;
          const isSwapHidden = Boolean(hiddenTokenIds?.has(cell.id));
          const isSwapSelected =
            swapInteractive && !isSwapHidden && selectedSwapTokenId === cell.id;
          const hasOtherSelected =
            swapInteractive &&
            !isSwapHidden &&
            selectedSwapTokenId !== null &&
            selectedSwapTokenId !== cell.id;

          const innerContent = (
            <div
              key={cell.dropSeq}
              className={[
                'w-full h-full flex items-center justify-center',
                showConveyorBar ? 'scale-[0.86]' : '',
                isSwapHidden ? 'opacity-0' : '',
                cell.dropSeq > 0
                  ? 'animate-[tokenDropIn_250ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none'
                  : '',
              ].join(' ')}
            >
              <TokenBadge
                token={cell.type}
                counterAngle={-pose.angle}
                isReady={isInnerReady}
              />
            </div>
          );

          return (
            <div
              key={idx}
              className={[
                'relative z-10 w-full h-full overflow-hidden',
                showConveyorBar
                  ? isInnerRow
                    ? 'px-[1px] pt-[3.5px] pb-[1px]'
                    : 'px-[1px] pt-[1px] pb-[3.5px]'
                  : 'p-[1px]',
              ].join(' ')}
            >
              <button
                type="button"
                disabled={!swapInteractive}
                tabIndex={swapInteractive ? 0 : -1}
                onClick={swapInteractive ? () => onTokenClick?.(cell.id) : undefined}
                aria-label={
                  !swapInteractive
                    ? undefined
                    : isSwapSelected
                      ? 'Deselect token'
                      : hasOtherSelected
                        ? 'Swap with selected token'
                        : 'Select token to swap'
                }
                aria-pressed={swapInteractive ? isSwapSelected : undefined}
                className={[
                  'w-full h-full rounded-[14%] flex items-center justify-center transition-colors duration-150 motion-reduce:transition-none overflow-hidden focus:outline-none',
                  swapInteractive
                    ? 'pointer-events-auto cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-300'
                    : 'pointer-events-none cursor-default',
                  isSwapSelected
                    ? 'bg-cyan-400/22 ring-2 ring-inset ring-cyan-300 shadow-[inset_0_0_10px_rgba(34,211,238,0.45)]'
                    : [
                        !isElevated && isOrderFocus
                          ? 'bg-[#2c204a]/80'
                          : !isElevated && isInHighlightedSlot
                            ? 'bg-[#20293a]/70'
                            : 'bg-[#171c25]/80',
                        swapInteractive
                          ? hasOtherSelected
                            ? 'hover:bg-cyan-400/15 hover:ring-1 hover:ring-inset hover:ring-cyan-300/75'
                            : 'hover:bg-white/10 hover:ring-1 hover:ring-inset hover:ring-cyan-300/45'
                          : '',
                      ].join(' '),
                ].join(' ')}
              >
                {innerContent}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ConveyorUnifiedTrayView({
  tokens,
  pose,
  unitPct,
  trackProgress,
  isInHighlightedSlot,
  isOrderFocus = false,
  meter,
  maxMeter,
  isHolding,
  showConveyorBar = true,
}: {
  tokens: TokenCell[];
  pose: LoopPose;
  unitPct: number;
  trackProgress: number;
  isInHighlightedSlot: boolean;
  isOrderFocus?: boolean;
  meter: number;
  maxMeter: number;
  isHolding: boolean;
  showConveyorBar?: boolean;
}) {
  const N = Math.max(1, Math.floor(tokens.length / 2));
  const ringLen = N * 2;

  return (
    <div
      style={{
        width: `${pose.cols * unitPct}%`,
        height: `${2 * unitPct}%`,
        left: `${pose.cx * unitPct}%`,
        top: `${pose.cy * unitPct}%`,
        transform: `translate(-50%, -50%) rotate(${pose.angle}deg)`,
        zIndex: isOrderFocus ? 25 : 20,
      }}
      className="absolute p-[2px] origin-center will-change-transform"
    >
      <div
        className={[
          'relative w-full h-full rounded-md overflow-hidden',
          isOrderFocus
            ? 'bg-[#211838]/92 ring-2 ring-violet-400/90 shadow-[0_0_22px_rgba(167,139,250,0.45)] opacity-100'
            : isInHighlightedSlot
              ? 'bg-[#171e2b]/75 ring-1 ring-amber-300/35 opacity-100'
              : 'bg-[#12161d]/88 ring-1 ring-white/10 shadow-[0_4px_10px_rgba(0,0,0,0.3)] opacity-75',
        ].join(' ')}
      >
        {showConveyorBar && (
          <CenterTrackBar
            meter={meter}
            maxMeter={maxMeter}
            segStartFrac={0}
            segEndFrac={1}
            isHolding={isHolding}
          />
        )}

        {tokens.map((cell, idx) => {
          // Outer idx (0..N-1) maps clockwise 0..N-1; inner idx (N..2N-1) maps right-to-left N..2N-1
          const baseRingIdx = idx < N ? idx : 3 * N - 1 - idx;
          const p = (((baseRingIdx + trackProgress) % ringLen) + ringLen) % ringLen;

          let localX: number;
          let localY: number;
          let rollerScale = 1;
          let isRounding = false;
          if (p <= N - 1) {
            localX = p + 0.5;
            localY = 0.5;
          } else if (p < N) {
            const t = p - (N - 1);
            const arc = Math.sin(t * Math.PI);
            localX = N - 0.5 + 0.08 * arc;
            localY = 0.5 + t;
            rollerScale = 1 - 0.14 * arc;
            isRounding = true;
          } else if (p <= 2 * N - 1) {
            const q = p - N;
            localX = N - 1 - q + 0.5;
            localY = 1.5;
          } else {
            const t = p - (2 * N - 1);
            const arc = Math.sin(t * Math.PI);
            localX = 0.5 - 0.08 * arc;
            localY = 1.5 - t;
            rollerScale = 1 - 0.14 * arc;
            isRounding = true;
          }

          const readyBlend = isInHighlightedSlot
            ? Math.max(0, Math.min(1, localY - 0.5))
            : 0;

          const isInnerRow = idx >= N;
          return (
            <div
              key={cell.id}
              style={{
                width: `${100 / N}%`,
                height: '50%',
                left: `${(localX / N) * 100}%`,
                top: `${(localY / 2) * 100}%`,
                transform: `translate(-50%, -50%) scale(${rollerScale})`,
                zIndex: isRounding ? 22 : 10,
              }}
              className={[
                'absolute will-change-[left,top,transform]',
                showConveyorBar
                  ? isInnerRow
                    ? 'px-[1px] pt-[3.5px] pb-[1px]'
                    : 'px-[1px] pt-[1px] pb-[3.5px]'
                  : 'p-[1px]',
              ].join(' ')}
            >
              <div
                className={[
                  'w-full h-full rounded-[14%] flex items-center justify-center',
                  isOrderFocus
                    ? 'bg-[#2c204a]/80'
                    : isInHighlightedSlot
                      ? 'bg-[#20293a]/70'
                      : 'bg-[#171c25]/80',
                ].join(' ')}
              >
                <div
                  className={[
                    'w-full h-full flex items-center justify-center',
                    showConveyorBar ? 'scale-[0.86]' : '',
                  ].join(' ')}
                >
                  <TokenBadge
                    token={cell.type}
                    counterAngle={-pose.angle}
                    isReady={false}
                    readyBlend={readyBlend}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ConveyorTrackControl({
  side,
  gridSize,
  unitPct,
  meter,
  isHolding,
  disabled,
  onStartHold,
  onEndHold,
}: {
  side: SideKey;
  gridSize: number;
  unitPct: number;
  meter: number;
  isHolding: boolean;
  disabled: boolean;
  onStartHold: (side: SideKey) => void;
  onEndHold: (wasCancel: boolean) => void;
}) {
  const isDepleted = meter <= 0.005;
  const isLow = meter > 0 && meter <= 2;
  const isInteractive = !disabled && !isDepleted;
  const isVerticalEdge = side === 'top' || side === 'bottom';

  // Slim, flat tab hugging flush against the outer tip of the centerline track bar
  const buttonStyle: React.CSSProperties =
    side === 'top'
      ? {
          left: `calc(${(2 + gridSize) * unitPct}% - 1px)`,
          top: `${1 * unitPct}%`,
          transform: 'translateY(-50%)',
        }
      : side === 'right'
        ? {
            left: `${(gridSize + 3) * unitPct}%`,
            top: `calc(${(2 + gridSize) * unitPct}% - 1px)`,
            transform: 'translateX(-50%)',
          }
        : side === 'bottom'
          ? {
              right: `calc(${(2 + gridSize) * unitPct}% - 1px)`,
              top: `${(gridSize + 3) * unitPct}%`,
              transform: 'translateY(-50%)',
            }
          : {
              left: `${1 * unitPct}%`,
              bottom: `calc(${(2 + gridSize) * unitPct}% - 1px)`,
              transform: 'translateX(-50%)',
            };

  const shapeClass =
    side === 'top'
      ? 'w-[10px] h-[18px] sm:w-[11px] sm:h-[20px] rounded-l-[2px] rounded-r-[5px]'
      : side === 'right'
        ? 'w-[18px] h-[10px] sm:w-[20px] sm:h-[11px] rounded-t-[2px] rounded-b-[5px]'
        : side === 'bottom'
          ? 'w-[10px] h-[18px] sm:w-[11px] sm:h-[20px] rounded-r-[2px] rounded-l-[5px]'
          : 'w-[18px] h-[10px] sm:w-[20px] sm:h-[11px] rounded-b-[2px] rounded-t-[5px]';

  const pressShiftClass = isHolding
    ? side === 'top'
      ? '-translate-x-[1px]'
      : side === 'right'
        ? '-translate-y-[1px]'
        : side === 'bottom'
          ? 'translate-x-[1px]'
          : 'translate-y-[1px]'
    : '';

  return (
    <button
      type="button"
      disabled={!isInteractive}
      onPointerDown={(e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        if (!isInteractive) return;
        onStartHold(side);
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        if (isHolding) onEndHold(false);
      }}
      onPointerCancel={(e) => {
        e.stopPropagation();
        if (isHolding) onEndHold(true);
      }}
      onContextMenu={(e) => e.preventDefault()}
      aria-label={`Cycle ${side} conveyor track`}
      style={buttonStyle}
      className={[
        'pointer-events-auto absolute z-[28] p-[2px] flex items-center justify-center ring-1 touch-none select-none transition-all duration-100',
        shapeClass,
        pressShiftClass,
        isHolding
          ? isLow
            ? 'bg-gradient-to-b from-[#2f281a] to-[#1e1910] ring-amber-400/80 shadow-[inset_0_1px_2px_rgba(0,0,0,0.8),0_0_8px_rgba(251,191,36,0.35)] cursor-grabbing'
            : 'bg-gradient-to-b from-[#1a3335] to-[#112224] ring-teal-400/80 shadow-[inset_0_1px_2px_rgba(0,0,0,0.8),0_0_8px_rgba(45,212,191,0.35)] cursor-grabbing'
          : isInteractive
            ? isLow
              ? 'bg-gradient-to-b from-[#282e3b] to-[#171c25] ring-amber-400/50 hover:ring-amber-300/75 shadow-[0_1px_4px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.12)] cursor-pointer'
              : 'bg-gradient-to-b from-[#282e3b] to-[#171c25] ring-white/18 hover:ring-teal-400/60 shadow-[0_1px_4px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.12)] cursor-pointer'
            : 'bg-[#12161d] ring-white/8 opacity-35 cursor-not-allowed',
      ].join(' ')}
    >
      <span
        className={[
          'rounded-full transition-colors duration-100',
          isVerticalEdge ? 'w-[2.5px] h-[9px] sm:h-[10px]' : 'w-[9px] sm:w-[10px] h-[2.5px]',
          isHolding
            ? isLow
              ? 'bg-amber-300 shadow-[0_0_6px_rgba(251,191,36,0.8)]'
              : 'bg-teal-300 shadow-[0_0_6px_rgba(45,212,191,0.8)]'
            : isInteractive
              ? isLow
                ? 'bg-amber-400/85'
                : 'bg-teal-400/80'
              : 'bg-slate-600',
        ].join(' ')}
      />
    </button>
  );
}

function SideCrank({
  side,
  knobAngle,
  exactMeter,
  maxMeter,
  isOddGrid,
  isActive,
  isLocked,
  isRolling,
  isDragging,
  isSettling,
  crankRef,
  onPointerDown,
  onWheel,
}: {
  side: SideKey;
  knobAngle: number;
  exactMeter: number;
  maxMeter: number;
  isOddGrid: boolean;
  isActive: boolean;
  isLocked: boolean;
  isRolling: boolean;
  isDragging: boolean;
  isSettling: boolean;
  crankRef: React.RefObject<HTMLDivElement | null>;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
}) {
  const effectiveActive = !isLocked && isActive;
  const ringRadius = 21;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const segCount = Math.max(0, maxMeter);
  const slotArc = segCount > 0 ? ringCircumference / segCount : ringCircumference;
  const gapArc = segCount > 1 ? Math.min(6.2, slotArc * 0.34) : segCount === 1 ? 6.2 : 0;
  const segArc = Math.max(0.5, slotArc - gapArc);
  const startAngleDeg = -90 + (gapArc / ringCircumference) * 180;
  const stepDeg = segCount > 0 ? 360 / segCount : 360;

  const grooveBorderClass =
    side === 'top'
      ? effectiveActive
        ? isRolling
          ? 'border-b-sky-300/75 border-l-sky-300/25 border-r-sky-300/25'
          : 'border-b-amber-300/55 border-l-amber-300/20 border-r-amber-300/20'
        : 'border-b-slate-500/35 border-l-slate-500/15 border-r-slate-500/15'
      : side === 'right'
        ? effectiveActive
          ? isRolling
            ? 'border-l-sky-300/75 border-t-sky-300/25 border-b-sky-300/25'
            : 'border-l-amber-300/55 border-t-amber-300/20 border-b-amber-300/20'
          : 'border-l-slate-500/35 border-t-slate-500/15 border-b-slate-500/15'
        : side === 'bottom'
          ? effectiveActive
            ? isRolling
              ? 'border-t-sky-300/75 border-l-sky-300/25 border-r-sky-300/25'
              : 'border-t-amber-300/55 border-l-amber-300/20 border-r-amber-300/20'
            : 'border-t-slate-500/35 border-l-slate-500/15 border-r-slate-500/15'
          : effectiveActive
            ? isRolling
              ? 'border-r-sky-300/75 border-t-sky-300/25 border-b-sky-300/25'
              : 'border-r-amber-300/55 border-t-amber-300/20 border-b-amber-300/20'
            : 'border-r-slate-500/35 border-t-slate-500/15 border-b-slate-500/15';

  return (
    <div
      ref={crankRef}
      onPointerDown={onPointerDown}
      onWheel={onWheel}
      className={[
        'relative w-12 h-12 flex items-center justify-center touch-none select-none transition-opacity motion-reduce:transition-none',
        isRolling ? 'duration-75' : 'duration-200',
        isLocked
          ? 'cursor-not-allowed'
          : effectiveActive
            ? isRolling
              ? 'cursor-wait'
              : 'cursor-grab active:cursor-grabbing'
            : 'cursor-not-allowed',
      ].join(' ')}
    >
      {/* Prominent On-Crank Segmented Continuous Draining Arc Meter */}
      <svg
        viewBox="0 0 48 48"
        className={[
          'pointer-events-none absolute inset-0 w-full h-full transition-opacity duration-200',
          isLocked
            ? 'opacity-20'
            : effectiveActive
              ? 'opacity-100 drop-shadow-[0_0_5px_rgba(251,191,36,0.28)]'
              : 'opacity-55',
        ].join(' ')}
        aria-hidden="true"
      >
        {segCount === 0 ? (
          <circle
            cx="24"
            cy="24"
            r={ringRadius}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="2.6"
          />
        ) : (
          Array.from({ length: segCount }, (_, idx) => {
            const fillFrac = Math.max(0, Math.min(1, exactMeter - idx));
            const rot = startAngleDeg + idx * stepDeg;
            const strokeColor =
              exactMeter <= 1.25
                ? 'rgba(251, 146, 60, 0.96)'
                : effectiveActive
                  ? isRolling
                    ? 'rgba(56, 189, 248, 0.95)'
                    : 'rgba(251, 191, 36, 0.92)'
                  : 'rgba(148, 163, 184, 0.55)';

            return (
              <g key={idx} transform={`rotate(${rot} 24 24)`}>
                <circle
                  cx="24"
                  cy="24"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeDasharray={`${segArc} ${ringCircumference}`}
                />
                {fillFrac > 0.005 && (
                  <circle
                    cx="24"
                    cy="24"
                    r={ringRadius}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeDasharray={`${segArc * fillFrac} ${ringCircumference}`}
                    className={
                      isDragging
                        ? undefined
                        : 'transition-[stroke-dasharray] duration-150 ease-out motion-reduce:transition-none'
                    }
                  />
                )}
              </g>
            );
          })
        )}
      </svg>

      {/* Recessed Dial Base */}
      <div
        className={[
          'relative w-9 h-9 rounded-full bg-[#12161d] flex items-center justify-center transition-all motion-reduce:transition-none',
          isRolling ? 'duration-75' : 'duration-200',
          isLocked
            ? 'opacity-30 ring-1 ring-white/5 shadow-[inset_0_2px_6px_rgba(0,0,0,0.85)]'
            : effectiveActive
              ? isRolling
                ? 'opacity-100 ring-1 ring-sky-400/85 shadow-[inset_0_2px_6px_rgba(0,0,0,0.75),0_0_14px_rgba(56,189,248,0.28)]'
                : 'opacity-100 ring-1 ring-amber-400/45 shadow-[inset_0_2px_6px_rgba(0,0,0,0.75),0_0_10px_rgba(251,191,36,0.14)]'
              : 'opacity-35 ring-1 ring-white/8 shadow-[inset_0_2px_6px_rgba(0,0,0,0.75)]',
        ].join(' ')}
      >
        {/* Subtle Directional Half-Arc Cue */}
        {!isLocked && (
          <span
            className={[
              'pointer-events-none absolute inset-1 rounded-full border-2 border-transparent transition-colors',
              isRolling ? 'duration-75' : 'duration-200',
              grooveBorderClass,
            ].join(' ')}
          />
        )}

        {/* Detent Notches (hidden when crank hits 0) */}
        {!isLocked && (
          <>
            <span className="pointer-events-none absolute top-0.5 left-1/2 -translate-x-1/2 w-[2px] h-[3px] rounded-full bg-white/35" />
            <span className="pointer-events-none absolute bottom-0.5 left-1/2 -translate-x-1/2 w-[2px] h-[3px] rounded-full bg-white/35" />
            {!isOddGrid && (
              <>
                <span className="pointer-events-none absolute left-0.5 top-1/2 -translate-y-1/2 w-[3px] h-[2px] rounded-full bg-white/35" />
                <span className="pointer-events-none absolute right-0.5 top-1/2 -translate-y-1/2 w-[3px] h-[2px] rounded-full bg-white/35" />
              </>
            )}
          </>
        )}

        {/* Rotating Crank Arm & Handle */}
        <div
          style={{
            transform: `rotate(${knobAngle}deg)`,
            transition:
              isDragging || !isSettling
                ? 'none'
                : `transform ${LOOP_SNAP_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          }}
          className="relative w-full h-full flex items-center justify-center motion-reduce:transition-none"
        >
          {/* Crank Arm */}
          <div className="absolute bottom-1/2 left-1/2 -translate-x-1/2 w-1.5 h-[16px] origin-bottom rounded-full bg-gradient-to-b from-[#3c475c] to-[#232a36] ring-1 ring-white/20 shadow-[0_2px_6px_rgba(0,0,0,0.6)]" />

          {/* Center Axle Hub */}
          <div className="relative z-10 w-3 h-3 rounded-full bg-gradient-to-b from-[#2b3444] to-[#1a202b] ring-1 ring-white/20 shadow-md flex items-center justify-center">
            <span className="w-1 h-1 rounded-full bg-[#0e1116] ring-1 ring-white/15" />
          </div>

          {/* Grippable Crank Handle Knob */}
          <div
            className={[
              'absolute -top-0.5 left-1/2 -translate-x-1/2 z-20 w-3 h-3 rounded-full shadow-[0_2px_6px_rgba(0,0,0,0.65)] flex items-center justify-center transition-transform duration-150',
              effectiveActive
                ? 'bg-gradient-to-b from-slate-100 to-slate-300'
                : 'bg-gradient-to-b from-slate-500 to-slate-600',
              isDragging
                ? 'scale-110 ring-2 ring-white/85'
                : effectiveActive
                  ? isRolling
                    ? 'ring-1 ring-sky-300/80'
                    : 'ring-1 ring-amber-300/50'
                  : 'ring-1 ring-white/15',
            ].join(' ')}
          >
            <span className="w-1 h-1 rounded-full bg-[#1a202b]" />
          </div>
        </div>

        {/* Subtle Padlock Overlay when meter hits 0 */}
        {isLocked && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-3 h-3 text-slate-300/75"
              aria-hidden="true"
            >
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}

function ShieldBarSegments({ shield }: { shield: number }) {
  const activeShield = Math.max(0, shield);
  return (
    <div className="flex-1 flex gap-[2px]">
      {[0, 1, 2, 3, 4].map((idx) => {
        const tier1Pct = Math.max(0, Math.min(1, activeShield - idx)) * 100;
        const tier2Pct = Math.max(0, Math.min(1, activeShield - TOKEN_VALUE - idx)) * 100;
        const tier3Pct =
          Math.max(0, Math.min(1, activeShield - TOKEN_VALUE * 2 - idx)) * 100;
        return (
          <span
            key={idx}
            className="relative flex-1 h-1.5 rounded-[2px] bg-white/10 overflow-hidden"
          >
            {tier1Pct > 0 && (
              <span
                style={{ width: `${tier1Pct}%` }}
                className="block h-full bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.45)] transition-[width] duration-200"
              />
            )}
            {tier2Pct > 0 && (
              <span
                style={{ width: `${tier2Pct}%` }}
                className="absolute inset-y-0 left-0 block h-full bg-cyan-200 shadow-[0_0_6px_rgba(165,243,252,0.6)] transition-[width] duration-200"
              />
            )}
            {tier3Pct > 0 && (
              <span
                style={{ width: `${tier3Pct}%` }}
                className="absolute inset-y-0 left-0 block h-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.75)] transition-[width] duration-200"
              />
            )}
          </span>
        );
      })}
    </div>
  );
}

function PlayerStatusCorner({
  hp,
  shield,
  attack,
}: {
  hp: number;
  shield: number;
  attack: number;
}) {
  const hasShield = shield > 0;
  const isStackedShield = shield > TOKEN_VALUE;
  const isWeakened = attack < BASE_ATTACK;

  return (
    <div
      title={`Player HP: ${hp}/${MAX_HP} | Shield: ${shield} | Attack: ${attack}`}
      className="w-12 h-12 rounded-xl bg-[#12161d] ring-1 ring-white/10 shadow-[inset_0_2px_7px_rgba(0,0,0,0.75)] p-1 flex flex-col justify-between"
    >
      {/* Player HP Row (5 x 5HP segments with smooth fractional fill) */}
      <div className="flex items-center gap-1">
        <span className="w-2 h-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]" />
        <div className="flex-1 flex gap-[2px]">
          {[0, 1, 2, 3, 4].map((idx) => {
            const pct = Math.max(0, Math.min(1, (hp - idx * TOKEN_VALUE) / TOKEN_VALUE)) * 100;
            return (
              <span
                key={idx}
                className="relative flex-1 h-2 rounded-[2px] bg-white/10 overflow-hidden"
              >
                <span
                  style={{ width: `${pct}%` }}
                  className="block h-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.4)] transition-[width] duration-200"
                />
              </span>
            );
          })}
        </div>
      </div>

      {/* Player Shield Row (5 x 1-shield segments per stack; 1 damage = 1/5 of bar) */}
      <div
        className={[
          'flex items-center gap-1 rounded-[4px] transition-all duration-200',
          isStackedShield ? 'ring-1 ring-sky-300/60 p-[1px]' : '',
        ].join(' ')}
      >
        <DefenseIcon
          className={[
            'w-2.5 h-2.5 shrink-0 transition-colors duration-200',
            hasShield ? 'text-sky-300' : 'text-slate-500',
          ].join(' ')}
        />
        <ShieldBarSegments shield={shield} />
      </div>

      {/* Player Attack Power Number (negative weak -> 0 -> 1 -> 2 base -> strengthened) */}
      <div className="flex items-center justify-between gap-1">
        <AttackIcon
          className={[
            'w-2.5 h-2.5 shrink-0 transition-colors duration-200',
            attack < 0
              ? 'text-rose-400'
              : isWeakened
                ? 'text-amber-400/85'
                : attack > BASE_ATTACK
                  ? 'text-sky-300'
                  : 'text-emerald-300',
          ].join(' ')}
        />
        <span
          className={[
            'flex-1 h-[13px] rounded-[3px] bg-white/6 flex items-center justify-center text-[10px] leading-none font-bold tabular-nums ring-1 transition-colors duration-200',
            attack < 0
              ? 'text-rose-300 ring-rose-500/40'
              : attack === 0
                ? 'text-slate-400 ring-white/15'
                : isWeakened
                  ? 'text-amber-300 ring-amber-400/35'
                  : attack > BASE_ATTACK
                    ? 'text-sky-200 ring-sky-400/55 shadow-[0_0_6px_rgba(56,189,248,0.28)]'
                    : 'text-emerald-300 ring-emerald-400/30',
          ].join(' ')}
        >
          {attack}
        </span>
      </div>
    </div>
  );
}

function EnemyStatusCorner({
  hp,
  shield,
  attack,
}: {
  hp: number;
  shield: number;
  attack: number;
}) {
  const hasShield = shield > 0;
  const isStackedShield = shield > TOKEN_VALUE;
  const isWeakened = attack < BASE_ATTACK;

  return (
    <div
      title={`Enemy HP: ${hp}/${MAX_HP} | Shield: ${shield} | Attack: ${attack}`}
      className="w-12 h-12 rounded-xl bg-[#12161d] ring-1 ring-white/10 shadow-[inset_0_2px_7px_rgba(0,0,0,0.75)] p-1 flex flex-col justify-between"
    >
      {/* Enemy HP Row (5 x 5HP segments with smooth fractional fill) */}
      <div className="flex items-center gap-1">
        <span className="w-2 h-2 shrink-0 rotate-45 rounded-[2px] bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.55)]" />
        <div className="flex-1 flex gap-[2px]">
          {[0, 1, 2, 3, 4].map((idx) => {
            const pct = Math.max(0, Math.min(1, (hp - idx * TOKEN_VALUE) / TOKEN_VALUE)) * 100;
            return (
              <span
                key={idx}
                className="relative flex-1 h-2 rounded-[2px] bg-white/10 overflow-hidden"
              >
                <span
                  style={{ width: `${pct}%` }}
                  className="block h-full bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.45)] transition-[width] duration-200"
                />
              </span>
            );
          })}
        </div>
      </div>

      {/* Enemy Shield Row (5 x 1-shield segments per stack; 1 damage = 1/5 of bar) */}
      <div
        className={[
          'flex items-center gap-1 rounded-[4px] transition-all duration-200',
          isStackedShield ? 'ring-1 ring-sky-300/60 p-[1px]' : '',
        ].join(' ')}
      >
        <DefenseIcon
          className={[
            'w-2.5 h-2.5 shrink-0 transition-colors duration-200',
            hasShield ? 'text-sky-300' : 'text-slate-500',
          ].join(' ')}
        />
        <ShieldBarSegments shield={shield} />
      </div>

      {/* Enemy Attack Power Number (negative weak -> 0 -> 1 -> 2 base -> strengthened) */}
      <div className="flex items-center justify-between gap-1">
        <AttackIcon
          className={[
            'w-2.5 h-2.5 shrink-0 transition-colors duration-200',
            attack < 0
              ? 'text-amber-400'
              : isWeakened
                ? 'text-amber-300/85'
                : attack > BASE_ATTACK
                  ? 'text-sky-300'
                  : 'text-rose-300',
          ].join(' ')}
        />
        <span
          className={[
            'flex-1 h-[13px] rounded-[3px] bg-white/6 flex items-center justify-center text-[10px] leading-none font-bold tabular-nums ring-1 transition-colors duration-200',
            attack < 0
              ? 'text-amber-300 ring-amber-400/40'
              : attack === 0
                ? 'text-slate-400 ring-white/15'
                : isWeakened
                  ? 'text-amber-200 ring-amber-400/35'
                  : attack > BASE_ATTACK
                    ? 'text-sky-200 ring-sky-400/55 shadow-[0_0_6px_rgba(56,189,248,0.28)]'
                    : 'text-rose-300 ring-rose-400/30',
          ].join(' ')}
        >
          {attack}
        </span>
      </div>
    </div>
  );
}

function GridSizeCorner({
  gridSize,
  onChangeSize,
}: {
  gridSize: number;
  onChangeSize: (next: number) => void;
}) {
  const [draft, setDraft] = useState(String(gridSize));
  const [isEditing, setIsEditing] = useState(false);

  useEffect(() => {
    if (!isEditing) {
      setDraft(String(gridSize));
    }
  }, [gridSize, isEditing]);

  const canDecrease = gridSize > MIN_GRID_SIZE;
  const canIncrease = gridSize < MAX_GRID_SIZE;

  const commitDraft = () => {
    setIsEditing(false);
    if (draft.trim() === '') {
      setDraft(String(gridSize));
      return;
    }
    const parsed = Number.parseInt(draft, 10);
    if (Number.isNaN(parsed)) {
      setDraft(String(gridSize));
      return;
    }
    const clamped = Math.max(MIN_GRID_SIZE, Math.min(MAX_GRID_SIZE, parsed));
    setDraft(String(clamped));
    if (clamped !== gridSize) {
      onChangeSize(clamped);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
    setDraft(digits);
    if (digits === '') return;
    const parsed = Number.parseInt(digits, 10);
    if (!Number.isNaN(parsed) && parsed >= MIN_GRID_SIZE && parsed <= MAX_GRID_SIZE) {
      onChangeSize(parsed);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setIsEditing(false);
      setDraft(String(gridSize));
      e.currentTarget.blur();
    }
  };

  return (
    <div className="w-12 h-12 rounded-xl bg-[#12161d] ring-1 ring-white/10 shadow-[inset_0_2px_7px_rgba(0,0,0,0.75)] p-1 flex flex-col justify-between">
      {/* Direct Unlocked Numeric Input (3..12) */}
      <input
        type="text"
        inputMode="numeric"
        value={draft}
        onFocus={(e) => {
          setIsEditing(true);
          e.currentTarget.select();
        }}
        onBlur={commitDraft}
        onChange={handleInputChange}
        onKeyDown={handleKeyDown}
        aria-label="Grid size"
        className="w-full h-[19px] rounded-[4px] bg-[#0b0e13] ring-1 ring-white/15 focus:ring-emerald-400/80 text-center text-[11px] font-semibold tabular-nums text-slate-100 outline-none transition-all"
      />

      {/* Minus / Plus Stepper Buttons */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => {
            const next = Math.max(MIN_GRID_SIZE, gridSize - 1);
            setIsEditing(false);
            setDraft(String(next));
            onChangeSize(next);
          }}
          disabled={!canDecrease}
          aria-label="Decrease grid size"
          className={[
            'flex-1 h-[17px] rounded-[4px] flex items-center justify-center ring-1 transition-all',
            canDecrease
              ? 'bg-[#1a2230] hover:bg-[#232e40] active:scale-95 ring-white/15 text-slate-200 cursor-pointer'
              : 'bg-white/5 ring-white/5 text-slate-600 cursor-not-allowed',
          ].join(' ')}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="w-2.5 h-2.5" aria-hidden="true">
            <path d="M3.5 8h9" />
          </svg>
        </button>
        <button
          type="button"
          onClick={() => {
            const next = Math.min(MAX_GRID_SIZE, gridSize + 1);
            setIsEditing(false);
            setDraft(String(next));
            onChangeSize(next);
          }}
          disabled={!canIncrease}
          aria-label="Increase grid size"
          className={[
            'flex-1 h-[17px] rounded-[4px] flex items-center justify-center ring-1 transition-all',
            canIncrease
              ? 'bg-[#1a2230] hover:bg-[#232e40] active:scale-95 ring-white/15 text-slate-200 cursor-pointer'
              : 'bg-white/5 ring-white/5 text-slate-600 cursor-not-allowed',
          ].join(' ')}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" className="w-2.5 h-2.5" aria-hidden="true">
            <path d="M8 3.5v9M3.5 8h9" />
          </svg>
        </button>
      </div>
    </div>
  );
}

function DevConsoleCorner({
  features,
  isOpen,
  onToggleOpen,
}: {
  features: DevFeatures;
  isOpen: boolean;
  onToggleOpen: () => void;
}) {
  const activeCount =
    (features.gridSizer ? 1 : 0) +
    (features.centerSpin ? 1 : 0) +
    (features.tokenSwap ? 1 : 0) +
    ALL_SIDES.filter((s) => features.cranks[s]).length +
    ALL_SIDES.filter((s) => features.conveyors[s]).length;

  return (
    <button
      type="button"
      onClick={onToggleOpen}
      aria-label="Open Dev Console"
      aria-expanded={isOpen}
      className={[
        'w-12 h-12 rounded-xl bg-[#12161d] ring-1 shadow-[inset_0_2px_7px_rgba(0,0,0,0.75)] p-1 flex flex-col items-center justify-center gap-0.5 transition-all cursor-pointer active:scale-95',
        isOpen
          ? 'ring-amber-400/75 shadow-[0_0_12px_rgba(251,191,36,0.22),inset_0_2px_7px_rgba(0,0,0,0.75)]'
          : 'ring-white/10 hover:ring-white/25',
      ].join(' ')}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={[
          'w-4 h-4 transition-colors',
          isOpen
            ? 'text-amber-300'
            : activeCount > 0
              ? 'text-teal-300'
              : 'text-slate-300',
        ].join(' ')}
        aria-hidden="true"
      >
        <path d="M4 21v-7" />
        <path d="M4 10V3" />
        <path d="M12 21v-9" />
        <path d="M12 8V3" />
        <path d="M20 21v-5" />
        <path d="M20 12V3" />
        <path d="M2 14h4" />
        <path d="M10 8h4" />
        <path d="M18 16h4" />
      </svg>
      <span className="text-[9px] font-bold tracking-wider uppercase leading-none text-slate-400">
        DEV
      </span>
    </button>
  );
}

function TokenSwapMeter({
  swapsLeft,
  maxSwaps,
  hasSelection,
}: {
  swapsLeft: number;
  maxSwaps: number;
  hasSelection: boolean;
}) {
  const isDepleted = swapsLeft <= 0;
  const isLow = swapsLeft === 1;
  const segCount = Math.max(0, maxSwaps);
  const fillPct = maxSwaps > 0 ? Math.max(0, Math.min(100, (swapsLeft / maxSwaps) * 100)) : 0;

  return (
    <div
      title={`Token Swaps Left: ${swapsLeft}/${maxSwaps}`}
      aria-label={`Token Swaps Left: ${swapsLeft} of ${maxSwaps}`}
      className={[
        'h-12 min-w-[68px] px-2 py-1 rounded-xl bg-[#12161d] ring-1 shadow-[inset_0_2px_7px_rgba(0,0,0,0.75)] flex flex-col justify-between transition-all duration-200',
        isDepleted
          ? 'ring-white/8 opacity-60'
          : hasSelection
            ? 'ring-teal-400/65 shadow-[0_0_12px_rgba(45,212,191,0.22),inset_0_2px_7px_rgba(0,0,0,0.75)]'
            : 'ring-white/10',
      ].join(' ')}
    >
      <div className="flex items-center justify-between gap-1.5">
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={[
            'w-3 h-3 shrink-0 transition-colors',
            isDepleted ? 'text-slate-500' : isLow ? 'text-amber-300' : 'text-teal-300',
          ].join(' ')}
          aria-hidden="true"
        >
          <path d="M2.5 5.5h10.5M10 3l3 2.5L10 8" />
          <path d="M13.5 10.5H3M6 8l-3 2.5L6 13" />
        </svg>
        <span
          className={[
            'text-[10px] font-bold tabular-nums leading-none',
            isDepleted ? 'text-slate-500' : isLow ? 'text-amber-300' : 'text-teal-200',
          ].join(' ')}
        >
          {swapsLeft}/{maxSwaps}
        </span>
      </div>

      {segCount > 0 && segCount <= 10 ? (
        <div className="flex items-center gap-[2px]">
          {Array.from({ length: segCount }, (_, idx) => {
            const filled = idx < swapsLeft;
            return (
              <span
                key={idx}
                className="relative flex-1 h-1.5 rounded-[2px] bg-white/10 overflow-hidden"
              >
                {filled && (
                  <span
                    className={[
                      'block w-full h-full transition-colors duration-200',
                      isLow
                        ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.45)]'
                        : 'bg-teal-400 shadow-[0_0_6px_rgba(45,212,191,0.45)]',
                    ].join(' ')}
                  />
                )}
              </span>
            );
          })}
        </div>
      ) : (
        <div className="w-full h-1.5 rounded-[2px] bg-white/10 overflow-hidden">
          {fillPct > 0 && (
            <span
              style={{ width: `${fillPct}%` }}
              className={[
                'block h-full transition-[width,background-color] duration-200',
                isLow
                  ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.45)]'
                  : 'bg-teal-400 shadow-[0_0_6px_rgba(45,212,191,0.45)]',
              ].join(' ')}
            />
          )}
        </div>
      )}
    </div>
  );
}

const SIDE_SHORT_LABELS: { side: SideKey; short: string; label: string }[] = [
  { side: 'top', short: 'Top', label: 'Top' },
  { side: 'right', short: 'Right', label: 'Right' },
  { side: 'bottom', short: 'Bot', label: 'Bottom' },
  { side: 'left', short: 'Left', label: 'Left' },
];

function DevConsoleModal({
  features,
  playerHp,
  enemyHp,
  playerAttack,
  enemyAttack,
  tokenTuning,
  gasConfig,
  crankMeters,
  conveyorMeters,
  floorSpinsLeft,
  swapsLeft,
  onAdjustHp,
  onAdjustAttack,
  onAdjustTokenTuning,
  onAdjustSideGas,
  onAdjustLimitGas,
  onToggleSimple,
  onToggleSideFeature,
  onToggleGroupAll,
  onSetAll,
  onResetGame,
  onClose,
}: {
  features: DevFeatures;
  playerHp: number;
  enemyHp: number;
  playerAttack: number;
  enemyAttack: number;
  tokenTuning: TokenTuning;
  gasConfig: GasConfig;
  crankMeters: Record<SideKey, number>;
  conveyorMeters: Record<SideKey, number>;
  floorSpinsLeft: number;
  swapsLeft: number;
  onAdjustHp: (combatant: Turn, delta: number) => void;
  onAdjustAttack: (combatant: Turn, delta: number) => void;
  onAdjustTokenTuning: (key: keyof TokenTuning, delta: number) => void;
  onAdjustSideGas: (group: 'cranks' | 'conveyors', side: SideKey, delta: number) => void;
  onAdjustLimitGas: (key: 'floorSpins' | 'swaps', delta: number) => void;
  onToggleSimple: (key: 'gridSizer' | 'centerSpin' | 'tokenSwap') => void;
  onToggleSideFeature: (group: 'cranks' | 'conveyors', side: SideKey) => void;
  onToggleGroupAll: (group: 'cranks' | 'conveyors') => void;
  onSetAll: (enabled: boolean) => void;
  onResetGame: () => void;
  onClose: () => void;
}) {
  const formatGasReadout = (cur: number, max: number): string => {
    const roundedCur = Math.round(cur);
    return roundedCur === max ? String(max) : `${roundedCur}/${max}`;
  };

  const sideGroups: {
    key: 'cranks' | 'conveyors';
    label: string;
    desc: string;
    gasLabel: string;
  }[] = [
    {
      key: 'cranks',
      label: 'Side Cranks',
      desc: 'Loop dials & outer tray splits',
      gasLabel: 'Crank Gas',
    },
    {
      key: 'conveyors',
      label: 'Conveyor Belts',
      desc: 'Middle meters & hugging side tabs',
      gasLabel: 'Belt Gas',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Dev Console"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[336px] max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#12161d]/95 ring-1 ring-white/15 shadow-[0_24px_60px_rgba(0,0,0,0.85)] p-4 flex flex-col gap-2.5 text-slate-100"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Dev Console
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Dev Console"
            className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/10 ring-1 ring-white/10 flex items-center justify-center text-slate-300 cursor-pointer transition-colors"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              className="w-3.5 h-3.5"
              aria-hidden="true"
            >
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onToggleSimple('gridSizer')}
            className={[
              'w-full rounded-xl px-3 py-2 flex items-center justify-between gap-3 ring-1 text-left transition-all cursor-pointer',
              features.gridSizer
                ? 'bg-[#1a2230] ring-teal-400/40'
                : 'bg-[#0b0e13]/90 ring-white/8 hover:ring-white/20',
            ].join(' ')}
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-100">Grid Sizer</div>
              <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                Top-left 3–12 grid resize control
              </div>
            </div>
            <span
              className={[
                'shrink-0 w-9 h-5 rounded-full p-0.5 transition-colors flex items-center',
                features.gridSizer ? 'bg-teal-500/80 justify-end' : 'bg-white/12 justify-start',
              ].join(' ')}
            >
              <span className="w-4 h-4 rounded-full bg-white shadow-sm" />
            </span>
          </button>

          {(
            [
              {
                key: 'centerSpin' as const,
                limitKey: 'floorSpins' as const,
                label: 'Center Spinner',
                desc: 'Middle board & floor rotation hub',
                limitLabel: 'Floor Spins',
                cur: floorSpinsLeft,
                max: gasConfig.floorSpins,
              },
              {
                key: 'tokenSwap' as const,
                limitKey: 'swaps' as const,
                label: 'Token Swap',
                desc: 'Select & swap any two outer tokens',
                limitLabel: 'Swaps Allowed',
                cur: swapsLeft,
                max: gasConfig.swaps,
              },
            ] as const
          ).map((card) => {
            const enabled = features[card.key];
            return (
              <div
                key={card.key}
                className={[
                  'w-full rounded-xl px-3 py-2 flex flex-col gap-2 ring-1 transition-all',
                  enabled
                    ? 'bg-[#1a2230] ring-teal-400/35'
                    : 'bg-[#0b0e13]/90 ring-white/8',
                ].join(' ')}
              >
                <button
                  type="button"
                  onClick={() => onToggleSimple(card.key)}
                  className="w-full flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100">{card.label}</div>
                    <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                      {card.desc}
                    </div>
                  </div>
                  <span
                    className={[
                      'shrink-0 w-9 h-5 rounded-full p-0.5 transition-colors flex items-center',
                      enabled ? 'bg-teal-500/80 justify-end' : 'bg-white/12 justify-start',
                    ].join(' ')}
                  >
                    <span className="w-4 h-4 rounded-full bg-white shadow-sm" />
                  </span>
                </button>

                <div className="rounded-lg bg-[#12161d]/90 ring-1 ring-white/8 px-2.5 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300">{card.limitLabel}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onAdjustLimitGas(card.limitKey, -1)}
                      aria-label={`Decrease ${card.limitLabel}`}
                      className="h-6 px-2 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-amber-400/25 text-[11px] font-semibold text-amber-300 cursor-pointer transition-all"
                    >
                      −1
                    </button>
                    <span
                      className={[
                        'min-w-[34px] h-6 px-1.5 rounded-md bg-[#0b0e13] ring-1 flex items-center justify-center text-[11px] font-bold tabular-nums',
                        card.cur <= 0
                          ? 'text-slate-400 ring-white/15'
                          : 'text-sky-200 ring-sky-400/40',
                      ].join(' ')}
                    >
                      {formatGasReadout(card.cur, card.max)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onAdjustLimitGas(card.limitKey, 1)}
                      aria-label={`Increase ${card.limitLabel}`}
                      className="h-6 px-2 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-sky-400/25 text-[11px] font-semibold text-sky-300 cursor-pointer transition-all"
                    >
                      +1
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {sideGroups.map((group) => {
            const map = features[group.key];
            const curMeters = group.key === 'cranks' ? crankMeters : conveyorMeters;
            const maxMeters = gasConfig[group.key];
            const allOn = ALL_SIDES.every((s) => map[s]);
            const anyOn = ALL_SIDES.some((s) => map[s]);
            return (
              <div
                key={group.key}
                className={[
                  'w-full rounded-xl px-3 py-2 flex flex-col gap-2 ring-1 transition-all',
                  anyOn
                    ? 'bg-[#1a2230] ring-teal-400/35'
                    : 'bg-[#0b0e13]/90 ring-white/8',
                ].join(' ')}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100">
                      {group.label}
                    </div>
                    <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                      {group.desc}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleGroupAll(group.key)}
                    aria-label={`Toggle all ${group.label}`}
                    className={[
                      'shrink-0 w-9 h-5 rounded-full p-0.5 transition-colors flex items-center cursor-pointer',
                      allOn
                        ? 'bg-teal-500/80 justify-end'
                        : anyOn
                          ? 'bg-teal-500/40 justify-end'
                          : 'bg-white/12 justify-start',
                    ].join(' ')}
                  >
                    <span className="w-4 h-4 rounded-full bg-white shadow-sm" />
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {SIDE_SHORT_LABELS.map(({ side, short, label }) => {
                    const active = map[side];
                    return (
                      <button
                        key={side}
                        type="button"
                        onClick={() => onToggleSideFeature(group.key, side)}
                        aria-label={`${group.label} ${label}`}
                        aria-pressed={active}
                        className={[
                          'h-7 rounded-lg text-[11px] font-semibold ring-1 transition-all cursor-pointer',
                          active
                            ? 'bg-teal-500/22 text-teal-200 ring-teal-400/55 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
                            : 'bg-[#11161f] text-slate-400 ring-white/10 hover:text-slate-200 hover:ring-white/20',
                        ].join(' ')}
                      >
                        {short}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-1 pt-0.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    {group.gasLabel}
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {SIDE_SHORT_LABELS.map(({ side, short, label }) => {
                      const curVal = curMeters[side];
                      const maxVal = maxMeters[side];
                      return (
                        <div
                          key={side}
                          className="rounded-lg bg-[#12161d]/90 ring-1 ring-white/8 px-2 py-1 flex items-center justify-between gap-1"
                        >
                          <span className="text-[10px] font-semibold text-slate-300">
                            {short}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onAdjustSideGas(group.key, side, -1)}
                              aria-label={`Decrease ${group.label} ${label} gas`}
                              className="w-5 h-5 rounded bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-amber-400/25 text-[10px] font-bold text-amber-300 cursor-pointer flex items-center justify-center transition-all"
                            >
                              −
                            </button>
                            <span
                              className={[
                                'min-w-[26px] h-5 px-1 rounded bg-[#0b0e13] ring-1 flex items-center justify-center text-[10px] font-bold tabular-nums',
                                curVal <= 0
                                  ? 'text-slate-400 ring-white/15'
                                  : 'text-sky-200 ring-sky-400/35',
                              ].join(' ')}
                            >
                              {formatGasReadout(curVal, maxVal)}
                            </span>
                            <button
                              type="button"
                              onClick={() => onAdjustSideGas(group.key, side, 1)}
                              aria-label={`Increase ${group.label} ${label} gas`}
                              className="w-5 h-5 rounded bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-sky-400/25 text-[10px] font-bold text-sky-300 cursor-pointer flex items-center justify-center transition-all"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}

          {/* Unit Health Controls: Player HP & Enemy HP */}
          <div className="w-full rounded-xl px-3 py-2 flex flex-col gap-2 ring-1 bg-[#0b0e13]/90 ring-white/8">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Unit Health
            </div>

            {(
              [
                {
                  key: 'player' as const,
                  title: 'Player Health',
                  dotClass: 'bg-emerald-400',
                  value: playerHp,
                },
                {
                  key: 'enemy' as const,
                  title: 'Enemy Health',
                  dotClass: 'bg-rose-500 rotate-45 rounded-[2px]',
                  value: enemyHp,
                },
              ] as const
            ).map((unit) => (
              <div
                key={unit.key}
                className="rounded-lg bg-[#12161d] ring-1 ring-white/8 px-2.5 py-2 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className={`w-2 h-2 shrink-0 rounded-full ${unit.dotClass}`} />
                  <span className="text-[11px] font-semibold text-slate-200 truncate">
                    {unit.title}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onAdjustHp(unit.key, -5)}
                    aria-label={`Decrease ${unit.title} by 5`}
                    className="h-6 px-1.5 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-amber-400/25 text-[10px] font-semibold text-amber-300 cursor-pointer transition-all"
                  >
                    −5
                  </button>
                  <button
                    type="button"
                    onClick={() => onAdjustHp(unit.key, -1)}
                    aria-label={`Decrease ${unit.title} by 1`}
                    className="h-6 px-1.5 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-amber-400/25 text-[10px] font-semibold text-amber-300 cursor-pointer transition-all"
                  >
                    −1
                  </button>
                  <span
                    className={[
                      'min-w-[30px] h-6 px-1.5 rounded-md bg-[#0b0e13] ring-1 flex items-center justify-center text-[11px] font-bold tabular-nums',
                      unit.value <= 0
                        ? 'text-rose-300 ring-rose-500/40'
                        : unit.value < MAX_HP
                          ? 'text-amber-300 ring-amber-400/35'
                          : unit.value > MAX_HP
                            ? 'text-emerald-200 ring-emerald-400/50'
                            : 'text-slate-100 ring-white/15',
                    ].join(' ')}
                  >
                    {unit.value}
                  </span>
                  <button
                    type="button"
                    onClick={() => onAdjustHp(unit.key, 1)}
                    aria-label={`Increase ${unit.title} by 1`}
                    className="h-6 px-1.5 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-sky-400/25 text-[10px] font-semibold text-sky-300 cursor-pointer transition-all"
                  >
                    +1
                  </button>
                  <button
                    type="button"
                    onClick={() => onAdjustHp(unit.key, 5)}
                    aria-label={`Increase ${unit.title} by 5`}
                    className="h-6 px-1.5 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-sky-400/25 text-[10px] font-semibold text-sky-300 cursor-pointer transition-all"
                  >
                    +5
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Token Tuning: Sword Attack/Weaken & Shield Gain/Weaken */}
          <div className="w-full rounded-xl px-3 py-2 flex flex-col gap-2.5 ring-1 bg-[#0b0e13]/90 ring-white/8">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Token Stats
            </div>

            {(
              [
                {
                  title: 'Player Sword',
                  dotClass: 'bg-emerald-400',
                  icon: 'attack' as const,
                  stats: [
                    {
                      label: 'Attack',
                      value: playerAttack,
                      base: BASE_ATTACK,
                      onDec: () => onAdjustAttack('player', -1),
                      onInc: () => onAdjustAttack('player', 1),
                    },
                    {
                      label: 'Weaken',
                      value: tokenTuning.playerSwordWeaken,
                      base: DEFAULT_TOKEN_TUNING.playerSwordWeaken,
                      onDec: () => onAdjustTokenTuning('playerSwordWeaken', -1),
                      onInc: () => onAdjustTokenTuning('playerSwordWeaken', 1),
                    },
                  ],
                },
                {
                  title: 'Enemy Sword',
                  dotClass: 'bg-rose-500 rotate-45 rounded-[2px]',
                  icon: 'attack' as const,
                  stats: [
                    {
                      label: 'Attack',
                      value: enemyAttack,
                      base: BASE_ATTACK,
                      onDec: () => onAdjustAttack('enemy', -1),
                      onInc: () => onAdjustAttack('enemy', 1),
                    },
                    {
                      label: 'Weaken',
                      value: tokenTuning.enemySwordWeaken,
                      base: DEFAULT_TOKEN_TUNING.enemySwordWeaken,
                      onDec: () => onAdjustTokenTuning('enemySwordWeaken', -1),
                      onInc: () => onAdjustTokenTuning('enemySwordWeaken', 1),
                    },
                  ],
                },
                {
                  title: 'Player Shield',
                  dotClass: 'bg-emerald-400',
                  icon: 'defense' as const,
                  stats: [
                    {
                      label: 'Shield',
                      value: tokenTuning.playerShieldGain,
                      base: DEFAULT_TOKEN_TUNING.playerShieldGain,
                      onDec: () => onAdjustTokenTuning('playerShieldGain', -1),
                      onInc: () => onAdjustTokenTuning('playerShieldGain', 1),
                    },
                    {
                      label: 'Weaken',
                      value: tokenTuning.playerShieldWeaken,
                      base: DEFAULT_TOKEN_TUNING.playerShieldWeaken,
                      onDec: () => onAdjustTokenTuning('playerShieldWeaken', -1),
                      onInc: () => onAdjustTokenTuning('playerShieldWeaken', 1),
                    },
                  ],
                },
                {
                  title: 'Enemy Shield',
                  dotClass: 'bg-rose-500 rotate-45 rounded-[2px]',
                  icon: 'defense' as const,
                  stats: [
                    {
                      label: 'Shield',
                      value: tokenTuning.enemyShieldGain,
                      base: DEFAULT_TOKEN_TUNING.enemyShieldGain,
                      onDec: () => onAdjustTokenTuning('enemyShieldGain', -1),
                      onInc: () => onAdjustTokenTuning('enemyShieldGain', 1),
                    },
                    {
                      label: 'Weaken',
                      value: tokenTuning.enemyShieldWeaken,
                      base: DEFAULT_TOKEN_TUNING.enemyShieldWeaken,
                      onDec: () => onAdjustTokenTuning('enemyShieldWeaken', -1),
                      onInc: () => onAdjustTokenTuning('enemyShieldWeaken', 1),
                    },
                  ],
                },
              ] as const
            ).map((card) => (
              <div
                key={card.title}
                className="rounded-lg bg-[#12161d] ring-1 ring-white/8 px-2.5 py-2 flex flex-col gap-1.5"
              >
                <div className="flex items-center gap-1.5">
                  <span className={`w-2 h-2 shrink-0 rounded-full ${card.dotClass}`} />
                  {card.icon === 'attack' ? (
                    <AttackIcon className="w-3 h-3 text-slate-300 shrink-0" />
                  ) : (
                    <DefenseIcon className="w-3 h-3 text-slate-300 shrink-0" />
                  )}
                  <span className="text-[11px] font-semibold text-slate-200">
                    {card.title}
                  </span>
                </div>

                {card.stats.map((stat) => (
                  <div
                    key={stat.label}
                    className="flex items-center justify-between gap-2 pl-3.5"
                  >
                    <span className="text-[11px] text-slate-400">{stat.label}</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={stat.onDec}
                        aria-label={`Decrease ${card.title} ${stat.label}`}
                        className="h-6 px-2 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-amber-400/25 text-[11px] font-semibold text-amber-300 cursor-pointer transition-all"
                      >
                        −1
                      </button>
                      <span
                        className={[
                          'min-w-[28px] h-6 px-1.5 rounded-md bg-[#0b0e13] ring-1 flex items-center justify-center text-[11px] font-bold tabular-nums',
                          stat.value < 0
                            ? 'text-rose-300 ring-rose-500/40'
                            : stat.value === 0
                              ? 'text-slate-400 ring-white/15'
                              : stat.value < stat.base
                                ? 'text-amber-300 ring-amber-400/35'
                                : stat.value > stat.base
                                  ? 'text-sky-200 ring-sky-400/50'
                                  : 'text-slate-100 ring-white/15',
                        ].join(' ')}
                      >
                        {stat.value}
                      </span>
                      <button
                        type="button"
                        onClick={stat.onInc}
                        aria-label={`Increase ${card.title} ${stat.label}`}
                        className="h-6 px-2 rounded-md bg-[#18202c] hover:bg-[#222c3d] active:scale-95 ring-1 ring-sky-400/25 text-[11px] font-semibold text-sky-300 cursor-pointer transition-all"
                      >
                        +1
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => onSetAll(false)}
            className="h-8 rounded-lg bg-[#181f2b] hover:bg-[#222b3b] ring-1 ring-white/10 text-[11px] font-semibold text-slate-300 cursor-pointer transition-colors"
          >
            All Off
          </button>
          <button
            type="button"
            onClick={() => onSetAll(true)}
            className="h-8 rounded-lg bg-[#181f2b] hover:bg-[#222b3b] ring-1 ring-white/10 text-[11px] font-semibold text-teal-300 cursor-pointer transition-colors"
          >
            All On
          </button>
          <button
            type="button"
            onClick={onResetGame}
            className="h-8 rounded-lg bg-[#181f2b] hover:bg-[#222b3b] ring-1 ring-white/10 text-[11px] font-semibold text-amber-300 cursor-pointer transition-colors"
          >
            Reset
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [gridSize, setGridSize] = useState(DEFAULT_GRID_SIZE);
  const [player, setPlayer] = useState<Coord>(
    () => getInitialPositions(DEFAULT_GRID_SIZE).player
  );
  const [enemy, setEnemy] = useState<Coord>(
    () => getInitialPositions(DEFAULT_GRID_SIZE).enemy
  );
  const [playerHp, setPlayerHp] = useState(MAX_HP);
  const [enemyHp, setEnemyHp] = useState(MAX_HP);
  const [playerShield, setPlayerShield] = useState(0);
  const [enemyShield, setEnemyShield] = useState(0);
  const [playerAttack, setPlayerAttack] = useState(BASE_ATTACK);
  const [enemyAttack, setEnemyAttack] = useState(BASE_ATTACK);

  const [turn, setTurn] = useState<Turn>('player');
  const [phase, setPhase] = useState<Phase>('player_turn');
  const [gameResult, setGameResult] = useState<GameResult>(null);

  const [splitParity, setSplitParity] = useState(false);
  const [halfTrays, setHalfTrays] = useState<Record<HalfTraySlot, HalfTrayData>>(() =>
    createInitialHalfTrays(DEFAULT_GRID_SIZE, false)
  );
  const [highlightedSides, setHighlightedSides] = useState<[SideKey, SideKey]>(() =>
    pickTwoRandomSides()
  );
  const [activeCranks, setActiveCranks] = useState<SideKey[]>(() => pickTwoRandomSides());
  const [gasConfig, setGasConfig] = useState<GasConfig>(() => ({
    cranks: { ...DEFAULT_GAS_CONFIG.cranks },
    conveyors: { ...DEFAULT_GAS_CONFIG.conveyors },
    floorSpins: DEFAULT_GAS_CONFIG.floorSpins,
    swaps: DEFAULT_GAS_CONFIG.swaps,
  }));
  const [crankMeters, setCrankMeters] = useState<Record<SideKey, number>>({
    top: DEFAULT_GAS_CONFIG.cranks.top,
    right: DEFAULT_GAS_CONFIG.cranks.right,
    bottom: DEFAULT_GAS_CONFIG.cranks.bottom,
    left: DEFAULT_GAS_CONFIG.cranks.left,
  });
  const [conveyorMeters, setConveyorMeters] = useState<Record<SideKey, number>>({
    top: DEFAULT_GAS_CONFIG.conveyors.top,
    right: DEFAULT_GAS_CONFIG.conveyors.right,
    bottom: DEFAULT_GAS_CONFIG.conveyors.bottom,
    left: DEFAULT_GAS_CONFIG.conveyors.left,
  });
  const [floorSpinsLeft, setFloorSpinsLeft] = useState(DEFAULT_GAS_CONFIG.floorSpins);
  const [swapsLeft, setSwapsLeft] = useState(DEFAULT_GAS_CONFIG.swaps);
  const [isRolling, setIsRolling] = useState(false);
  const [orderFocusSide, setOrderFocusSide] = useState<SideKey | null>(null);

  const [fallingToken, setFallingToken] = useState<FallingTokenState | null>(null);
  const [attackBolt, setAttackBolt] = useState<AttackBoltState | null>(null);
  const [playerPulse, setPlayerPulse] = useState<PulseEffect | null>(null);
  const [enemyPulse, setEnemyPulse] = useState<PulseEffect | null>(null);
  const [weakenedFlashes, setWeakenedFlashes] = useState<WeakenedFlashState[]>([]);

  // Per-crank visual knob angles
  const [knobAngles, setKnobAngles] = useState<Record<SideKey, number>>({
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  });

  // Active loop animation state (one side loop active at a time)
  const [activeSide, setActiveSide] = useState<SideKey | null>(null);
  const [activeLoopAngle, setActiveLoopAngle] = useState(0);
  const [draggingSide, setDraggingSide] = useState<SideKey | null>(null);
  const [settlingSide, setSettlingSide] = useState<SideKey | null>(null);

  // Active conveyor tank-track animation state
  const [activeConveyorSide, setActiveConveyorSide] = useState<SideKey | null>(null);
  const [holdingConveyorSide, setHoldingConveyorSide] = useState<SideKey | null>(null);
  const [conveyorProgress, setConveyorProgress] = useState(0);

  // Center board rotation state (boardTurns moves floor+players together; floorOnlyTurns moves floor only)
  const [boardTurns, setBoardTurns] = useState(0);
  const [floorOnlyTurns, setFloorOnlyTurns] = useState(0);
  const [boardResetSeq, setBoardResetSeq] = useState(0);
  const [isBoardRotating, setIsBoardRotating] = useState(false);

  const [devFeatures, setDevFeatures] = useState<DevFeatures>(DEFAULT_DEV_FEATURES);
  const [devConsoleOpen, setDevConsoleOpen] = useState(false);
  const devFeaturesRef = useRef<DevFeatures>(devFeatures);
  const [selectedSwapTokenId, setSelectedSwapTokenId] = useState<number | null>(null);
  const [flyingSwaps, setFlyingSwaps] = useState<FlyingSwapToken[]>([]);
  const swapCleanupRef = useRef<{ rafs: number[]; timers: number[] }>({
    rafs: [],
    timers: [],
  });

  const [tokenTuning, setTokenTuning] = useState<TokenTuning>(DEFAULT_TOKEN_TUNING);
  const tokenTuningRef = useRef<TokenTuning>(tokenTuning);

  const topCrankRef = useRef<HTMLDivElement | null>(null);
  const rightCrankRef = useRef<HTMLDivElement | null>(null);
  const bottomCrankRef = useRef<HTMLDivElement | null>(null);
  const leftCrankRef = useRef<HTMLDivElement | null>(null);

  const crankRefs: Record<SideKey, React.RefObject<HTMLDivElement | null>> = {
    top: topCrankRef,
    right: rightCrankRef,
    bottom: bottomCrankRef,
    left: leftCrankRef,
  };

  const animRef = useRef<number | null>(null);
  const timeoutsRef = useRef<number[]>([]);
  const fxIdRef = useRef(1);

  const gridSizeRef = useRef(gridSize);
  const splitParityRef = useRef(splitParity);
  const playerRef = useRef(player);
  const enemyRef = useRef(enemy);
  const playerHpRef = useRef(playerHp);
  const enemyHpRef = useRef(enemyHp);
  const playerShieldRef = useRef(playerShield);
  const enemyShieldRef = useRef(enemyShield);
  const playerAttackRef = useRef(playerAttack);
  const enemyAttackRef = useRef(enemyAttack);
  const phaseRef = useRef(phase);
  const halfTraysRef = useRef(halfTrays);
  const activeSideRef = useRef<SideKey | null>(null);
  const activeLoopAngleRef = useRef(0);
  const knobAnglesRef = useRef(knobAngles);
  const highlightedSidesRef = useRef(highlightedSides);
  const activeCranksRef = useRef<SideKey[]>(activeCranks);
  const crankMetersRef = useRef(crankMeters);
  const conveyorMetersRef = useRef(conveyorMeters);
  const gasConfigRef = useRef(gasConfig);
  const floorSpinsRef = useRef(floorSpinsLeft);
  const swapsLeftRef = useRef(swapsLeft);
  const isRollingRef = useRef(isRolling);
  const boardTurnsRef = useRef(boardTurns);
  const isBoardRotatingRef = useRef(isBoardRotating);

  const dragRef = useRef<{
    side: SideKey | null;
    pointerId: number | null;
    prevPtrAngle: number;
    latestLoopAngle: number;
    latestKnobAngle: number;
    lastDetent: number;
    liveMeter: number;
    totalTravelDeg: number;
  }>({
    side: null,
    pointerId: null,
    prevPtrAngle: 0,
    latestLoopAngle: 0,
    latestKnobAngle: 0,
    lastDetent: 0,
    liveMeter: MAX_CRANK_TURNS,
    totalTravelDeg: 0,
  });

  const conveyorAnimRef = useRef<number | null>(null);
  const activeConveyorSideRef = useRef<SideKey | null>(null);
  const conveyorProgressRef = useRef(0);
  const conveyorDragRef = useRef<{
    side: SideKey | null;
    isHolding: boolean;
    startMeter: number;
    liveMeter: number;
    lastTickStep: number;
    lastFrameTime: number;
  }>({
    side: null,
    isHolding: false,
    startMeter: MAX_CONVEYOR_STEPS,
    liveMeter: MAX_CONVEYOR_STEPS,
    lastTickStep: 0,
    lastFrameTime: 0,
  });

  const lastEnemyRef = useRef<Coord | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    gridSizeRef.current = gridSize;
  }, [gridSize]);

  useEffect(() => {
    splitParityRef.current = splitParity;
  }, [splitParity]);

  useEffect(() => {
    playerRef.current = player;
  }, [player]);

  useEffect(() => {
    enemyRef.current = enemy;
  }, [enemy]);

  useEffect(() => {
    playerHpRef.current = playerHp;
  }, [playerHp]);

  useEffect(() => {
    enemyHpRef.current = enemyHp;
  }, [enemyHp]);

  useEffect(() => {
    playerShieldRef.current = playerShield;
  }, [playerShield]);

  useEffect(() => {
    enemyShieldRef.current = enemyShield;
  }, [enemyShield]);

  useEffect(() => {
    playerAttackRef.current = playerAttack;
  }, [playerAttack]);

  useEffect(() => {
    enemyAttackRef.current = enemyAttack;
  }, [enemyAttack]);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    halfTraysRef.current = halfTrays;
  }, [halfTrays]);

  useEffect(() => {
    activeSideRef.current = activeSide;
  }, [activeSide]);

  useEffect(() => {
    activeLoopAngleRef.current = activeLoopAngle;
  }, [activeLoopAngle]);

  useEffect(() => {
    knobAnglesRef.current = knobAngles;
  }, [knobAngles]);

  useEffect(() => {
    highlightedSidesRef.current = highlightedSides;
  }, [highlightedSides]);

  useEffect(() => {
    activeCranksRef.current = activeCranks;
  }, [activeCranks]);

  useEffect(() => {
    crankMetersRef.current = crankMeters;
  }, [crankMeters]);

  useEffect(() => {
    conveyorMetersRef.current = conveyorMeters;
  }, [conveyorMeters]);

  useEffect(() => {
    gasConfigRef.current = gasConfig;
  }, [gasConfig]);

  useEffect(() => {
    floorSpinsRef.current = floorSpinsLeft;
  }, [floorSpinsLeft]);

  useEffect(() => {
    swapsLeftRef.current = swapsLeft;
  }, [swapsLeft]);

  useEffect(() => {
    isRollingRef.current = isRolling;
  }, [isRolling]);

  useEffect(() => {
    boardTurnsRef.current = boardTurns;
  }, [boardTurns]);

  useEffect(() => {
    isBoardRotatingRef.current = isBoardRotating;
  }, [isBoardRotating]);

  useEffect(() => {
    devFeaturesRef.current = devFeatures;
  }, [devFeatures]);

  useEffect(() => {
    tokenTuningRef.current = tokenTuning;
  }, [tokenTuning]);

  const clearAllTimeouts = useCallback(() => {
    timeoutsRef.current.forEach((id) => window.clearTimeout(id));
    timeoutsRef.current = [];
  }, []);

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timeoutsRef.current = timeoutsRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timeoutsRef.current.push(id);
    return id;
  }, []);

  const setActiveSideSynced = useCallback((next: SideKey | null) => {
    activeSideRef.current = next;
    setActiveSide(next);
  }, []);

  const setActiveLoopAngleSynced = useCallback((next: number) => {
    activeLoopAngleRef.current = next;
    setActiveLoopAngle(next);
  }, []);

  const setKnobAngleForSide = useCallback((side: SideKey, nextAngle: number) => {
    knobAnglesRef.current = { ...knobAnglesRef.current, [side]: nextAngle };
    setKnobAngles(knobAnglesRef.current);
  }, []);

  const setCrankMeterForSide = useCallback((side: SideKey, nextMeter: number) => {
    crankMetersRef.current = { ...crankMetersRef.current, [side]: nextMeter };
    setCrankMeters(crankMetersRef.current);
  }, []);

  const setConveyorMeterForSide = useCallback((side: SideKey, nextMeter: number) => {
    conveyorMetersRef.current = { ...conveyorMetersRef.current, [side]: nextMeter };
    setConveyorMeters(conveyorMetersRef.current);
  }, []);

  const setActiveConveyorSideSynced = useCallback((next: SideKey | null) => {
    activeConveyorSideRef.current = next;
    setActiveConveyorSide(next);
  }, []);

  const setConveyorProgressSynced = useCallback((next: number) => {
    conveyorProgressRef.current = next;
    setConveyorProgress(next);
  }, []);

  const cancelActiveConveyor = useCallback(() => {
    if (conveyorAnimRef.current !== null) {
      window.cancelAnimationFrame(conveyorAnimRef.current);
      conveyorAnimRef.current = null;
    }
    conveyorDragRef.current = {
      side: null,
      isHolding: false,
      startMeter: MAX_CONVEYOR_STEPS,
      liveMeter: MAX_CONVEYOR_STEPS,
      lastTickStep: 0,
      lastFrameTime: 0,
    };
    setHoldingConveyorSide(null);
    setActiveConveyorSideSynced(null);
    setConveyorProgressSynced(0);
  }, [setActiveConveyorSideSynced, setConveyorProgressSynced]);

  const commitConveyorSnap = useCallback(
    (side: SideKey, targetSteps: number) => {
      if (targetSteps > 0) {
        const nextTrays = cycleConveyorTrack(halfTraysRef.current, side, targetSteps);
        halfTraysRef.current = nextTrays;
        setHalfTrays(nextTrays);
      }
      conveyorDragRef.current.side = null;
      conveyorDragRef.current.isHolding = false;
      setHoldingConveyorSide(null);
      setActiveConveyorSideSynced(null);
      setConveyorProgressSynced(0);
    },
    [setActiveConveyorSideSynced, setConveyorProgressSynced]
  );

  const flushActiveConveyor = useCallback(() => {
    if (conveyorAnimRef.current !== null) {
      window.cancelAnimationFrame(conveyorAnimRef.current);
      conveyorAnimRef.current = null;
    }
    const side = activeConveyorSideRef.current;
    if (side) {
      const state = conveyorDragRef.current;
      const curProg = conveyorProgressRef.current;
      const maxSteps = Math.ceil(Math.max(0, state.startMeter - 0.0001));
      const snappedSteps =
        curProg < 0.14 && state.startMeter >= 0.5
          ? Math.min(maxSteps, 1)
          : Math.min(maxSteps, Math.round(curProg));
      const finalMeter = Math.max(
        0,
        Math.min(state.liveMeter, state.startMeter - snappedSteps)
      );
      setConveyorMeterForSide(side, finalMeter <= 0.005 ? 0 : finalMeter);
      commitConveyorSnap(side, snappedSteps);
    }
  }, [commitConveyorSnap, setConveyorMeterForSide]);

  const cancelActiveDrag = useCallback(() => {
    const prevSide = dragRef.current.side;
    const prevPointerId = dragRef.current.pointerId;
    if (prevSide && prevPointerId !== null) {
      const el =
        prevSide === 'top'
          ? topCrankRef.current
          : prevSide === 'right'
            ? rightCrankRef.current
            : prevSide === 'bottom'
              ? bottomCrankRef.current
              : leftCrankRef.current;
      try {
        if (el?.hasPointerCapture(prevPointerId)) {
          el.releasePointerCapture(prevPointerId);
        }
      } catch {
        // Ignore capture release errors
      }
    }
    dragRef.current = {
      side: null,
      pointerId: null,
      prevPtrAngle: 0,
      latestLoopAngle: 0,
      latestKnobAngle: 0,
      lastDetent: 0,
      liveMeter: MAX_CRANK_TURNS,
      totalTravelDeg: 0,
    };
    setDraggingSide(null);
  }, []);

  const commitLoopSnap = useCallback(
    (side: SideKey, targetLoopAngle: number) => {
      const stepsCW = Math.round(targetLoopAngle / 90);
      setHalfTrays((prev) => {
        let next =
          stepsCW !== 0 ? shiftLoopTrays(prev, side, stepsCW, gridSizeRef.current) : prev;
        if (ALL_SIDES.some((s) => crankMetersRef.current[s] <= 0)) {
          next = clearTrayDropSeqs(next);
        }
        halfTraysRef.current = next;
        return next;
      });
      setActiveSideSynced(null);
      setSettlingSide(null);
      setActiveLoopAngleSynced(0);
    },
    [setActiveLoopAngleSynced, setActiveSideSynced]
  );

  const flushActiveLoop = useCallback(() => {
    if (animRef.current !== null) {
      window.cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    const side = activeSideRef.current;
    if (side) {
      const snapDeg = gridSizeRef.current % 2 === 1 ? 180 : 90;
      const snapped = Math.round(activeLoopAngleRef.current / snapDeg) * snapDeg;
      commitLoopSnap(side, snapped);
    }
  }, [commitLoopSnap]);

  const animateLoopSnap = useCallback(
    (side: SideKey, fromAngle: number, toAngle: number) => {
      if (animRef.current !== null) {
        window.cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
      setActiveSideSynced(side);
      setActiveLoopAngleSynced(fromAngle);
      setSettlingSide(side);

      const start = performance.now();
      const step = (now: number) => {
        const elapsed = now - start;
        const t = Math.min(1, elapsed / LOOP_SNAP_MS);
        const eased = 1 - Math.pow(1 - t, 3);
        const val = fromAngle + (toAngle - fromAngle) * eased;
        setActiveLoopAngleSynced(val);
        if (t < 1) {
          animRef.current = window.requestAnimationFrame(step);
        } else {
          animRef.current = null;
          commitLoopSnap(side, toAngle);
        }
      };

      animRef.current = window.requestAnimationFrame(step);
    },
    [commitLoopSnap, setActiveLoopAngleSynced, setActiveSideSynced]
  );

  useEffect(() => {
    return () => {
      if (animRef.current !== null) {
        window.cancelAnimationFrame(animRef.current);
      }
      if (conveyorAnimRef.current !== null) {
        window.cancelAnimationFrame(conveyorAnimRef.current);
      }
      clearAllTimeouts();
    };
  }, [clearAllTimeouts]);

  const triggerGambleRoll = useCallback(
    (onDone: (finalHighlights: [SideKey, SideKey]) => void) => {
      const meters = crankMetersRef.current;
      const enabledCranks = devFeaturesRef.current.cranks;
      const maskedMeters: Record<SideKey, number> = {
        top: enabledCranks.top ? meters.top : 0,
        right: enabledCranks.right ? meters.right : 0,
        bottom: enabledCranks.bottom ? meters.bottom : 0,
        left: enabledCranks.left ? meters.left : 0,
      };
      const availableSides = ALL_SIDES.filter((s) => maskedMeters[s] > 0);
      const hasAnyCrank = availableSides.length > 0;
      const canRollCranks = availableSides.length > 2;

      const finalHighlights = pickTwoRandomSides(highlightedSidesRef.current);
      const finalCranks = pickRandomActiveCranks(maskedMeters, activeCranksRef.current);
      const size = gridSizeRef.current;
      const isOdd = size % 2 === 1;
      const nextSplitParity =
        isOdd && hasAnyCrank ? !splitParityRef.current : splitParityRef.current;

      let prevHighlightHop = highlightedSidesRef.current;
      let prevCrankHop = activeCranksRef.current;

      setIsRolling(true);
      isRollingRef.current = true;

      const hopDelays = [0, 65, 140, 225, 325];
      hopDelays.forEach((delay) => {
        scheduleTimeout(() => {
          prevHighlightHop = pickTwoRandomSides(prevHighlightHop);
          highlightedSidesRef.current = prevHighlightHop;
          setHighlightedSides(prevHighlightHop);
          if (canRollCranks) {
            prevCrankHop = pickRandomActiveCranks(maskedMeters, prevCrankHop);
            activeCranksRef.current = prevCrankHop;
            setActiveCranks(prevCrankHop);
          } else {
            activeCranksRef.current = availableSides;
            setActiveCranks(availableSides);
          }
          playStepTone('roll', audioCtxRef);
        }, delay);
      });

      scheduleTimeout(() => {
        if (isOdd && hasAnyCrank) {
          const repartitioned = flipSplitTrays(
            halfTraysRef.current,
            size,
            nextSplitParity
          );
          halfTraysRef.current = repartitioned;
          splitParityRef.current = nextSplitParity;
          setHalfTrays(repartitioned);
          setSplitParity(nextSplitParity);
        }
        highlightedSidesRef.current = finalHighlights;
        activeCranksRef.current = finalCranks;
        setHighlightedSides(finalHighlights);
        setActiveCranks(finalCranks);
        setIsRolling(false);
        isRollingRef.current = false;
        onDone(finalHighlights);
      }, 440);
    },
    [scheduleTimeout]
  );

  const spawnStageFlash = useCallback(
    (
      screenCoord: Coord,
      text: string,
      tone: WeakenedFlashState['tone'],
      size: WeakenedFlashState['size'] = 'sm',
      xOffset = 0
    ) => {
      const flashId = fxIdRef.current++;
      setWeakenedFlashes((prev) => [
        ...prev,
        {
          id: flashId,
          stagePos: {
            x: 2 + screenCoord.x + 0.5 + xOffset,
            y: 2 + screenCoord.y + 0.15,
          },
          text,
          tone,
          size,
        },
      ]);
      scheduleTimeout(() => {
        setWeakenedFlashes((prev) => prev.filter((f) => f.id !== flashId));
      }, 850);
    },
    [scheduleTimeout]
  );

  const applyDamageToCombatant = useCallback(
    (combatant: Turn, baseDamage: number): boolean => {
      const hpRef = combatant === 'player' ? playerHpRef : enemyHpRef;
      const shieldRef = combatant === 'player' ? playerShieldRef : enemyShieldRef;
      const setHp = combatant === 'player' ? setPlayerHp : setEnemyHp;
      const setShield = combatant === 'player' ? setPlayerShield : setEnemyShield;
      const setPulse = combatant === 'player' ? setPlayerPulse : setEnemyPulse;
      const targetScreen = boardToScreen(
        combatant === 'player' ? playerRef.current : enemyRef.current,
        gridSizeRef.current,
        boardTurnsRef.current
      );

      if (baseDamage <= 0) {
        setPulse({ id: fxIdRef.current++, kind: 'shield_down' });
        playStepTone('shield_down', audioCtxRef);
        spawnStageFlash(targetScreen, '0', 'neutral', 'lg');
        return false;
      }

      const curShield = shieldRef.current;
      let nextShield = curShield;
      let absorbed = 0;
      let totalDamage = baseDamage;

      if (curShield > 0) {
        absorbed = Math.min(curShield, baseDamage);
        nextShield = curShield - absorbed;
        totalDamage = baseDamage - absorbed;
      }

      const nextHp = Math.max(0, hpRef.current - totalDamage);
      shieldRef.current = nextShield;
      hpRef.current = nextHp;
      setShield(nextShield);
      setHp(nextHp);
      setPulse({ id: fxIdRef.current++, kind: 'damage' });
      playStepTone('hit', audioCtxRef);

      if (absorbed > 0 && totalDamage > 0) {
        spawnStageFlash(targetScreen, `-${absorbed}`, 'shield_damage', 'lg', -0.22);
        spawnStageFlash(targetScreen, `-${totalDamage}`, 'damage', 'lg', 0.22);
      } else if (absorbed > 0) {
        spawnStageFlash(targetScreen, `-${absorbed}`, 'shield_damage', 'lg');
      } else {
        spawnStageFlash(targetScreen, `-${totalDamage}`, 'damage', 'lg');
      }

      if (nextHp <= 0) {
        phaseRef.current = 'game_over';
        setPhase('game_over');
        setGameResult(combatant === 'player' ? 'loss' : 'win');
        return true;
      }
      return false;
    },
    [spawnStageFlash]
  );

  const fireSideIntoCombatant = useCallback(
    (recipient: Turn, side: SideKey, onResolved: (ended: boolean) => void) => {
      const size = gridSizeRef.current;
      const turns = boardTurnsRef.current;
      const playerScreen = boardToScreen(playerRef.current, size, turns);
      const enemyScreen = boardToScreen(enemyRef.current, size, turns);
      const targetPos = recipient === 'player' ? playerScreen : enemyScreen;
      const otherCombatant: Turn = recipient === 'player' ? 'enemy' : 'player';
      const otherPos = otherCombatant === 'player' ? playerScreen : enemyScreen;
      const isBlocked = isBodyBlockingSide(side, targetPos, otherPos);
      const hitCombatant: Turn = isBlocked ? otherCombatant : recipient;
      const hitPos = isBlocked ? otherPos : targetPos;

      const { slot, slotCols, innerIdx, fromStage } = getAlignedTrayCell(
        side,
        targetPos,
        size,
        splitParityRef.current
      );
      const { nextTrays, consumedToken } = consumeAndRefillSlot(
        halfTraysRef.current,
        slot,
        innerIdx,
        slotCols
      );

      halfTraysRef.current = nextTrays;
      setHalfTrays(nextTrays);

      const toStage: Coord = {
        x: 2 + hitPos.x + 0.5,
        y: 2 + hitPos.y + 0.5,
      };
      const fallId = fxIdRef.current++;

      setFallingToken({
        id: fallId,
        token: consumedToken,
        fromStage,
        toStage,
        active: false,
      });

      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          setFallingToken((prev) =>
            prev && prev.id === fallId ? { ...prev, active: true } : prev
          );
        });
      });

      scheduleTimeout(() => {
        setFallingToken((prev) => (prev && prev.id === fallId ? null : prev));

        const action =
          hitCombatant === 'player'
            ? TOKEN_BEHAVIORS[consumedToken].onPlayerContact
            : TOKEN_BEHAVIORS[consumedToken].onEnemyContact;

        const shieldRef =
          hitCombatant === 'player' ? playerShieldRef : enemyShieldRef;
        const setShield = hitCombatant === 'player' ? setPlayerShield : setEnemyShield;
        const setSelfPulse =
          hitCombatant === 'player' ? setPlayerPulse : setEnemyPulse;
        const opponent: Turn = hitCombatant === 'player' ? 'enemy' : 'player';
        const hitAttackRef =
          hitCombatant === 'player' ? playerAttackRef : enemyAttackRef;
        const setHitAttack =
          hitCombatant === 'player' ? setPlayerAttack : setEnemyAttack;

        if (action === 'weaken_shield') {
          const weakenAmount =
            consumedToken === 'player_defense'
              ? tokenTuningRef.current.playerShieldWeaken
              : tokenTuningRef.current.enemyShieldWeaken;
          const curShield = shieldRef.current;
          const nextShield = Math.max(0, curShield - weakenAmount);
          const didShred = curShield > 0 && nextShield < curShield;

          if (didShred) {
            shieldRef.current = nextShield;
            setShield(nextShield);
            setSelfPulse({ id: fxIdRef.current++, kind: 'shield_down' });
            playStepTone('shield_down', audioCtxRef);
            spawnStageFlash(hitPos, 'armor shredded', 'shred');
          } else {
            spawnStageFlash(hitPos, 'no armor', 'neutral');
          }

          scheduleTimeout(() => onResolved(false), didShred ? 180 : 140);
          return;
        }

        if (action === 'restore_strength') {
          const wasWeakened = hitAttackRef.current < BASE_ATTACK;
          if (wasWeakened) {
            const nextAttack = Math.max(BASE_ATTACK, hitAttackRef.current);
            hitAttackRef.current = nextAttack;
            setHitAttack(nextAttack);
            setSelfPulse({ id: fxIdRef.current++, kind: 'shield_up' });
            playStepTone('shield_up', audioCtxRef);
            spawnStageFlash(hitPos, 'restored', 'restore');
          } else {
            spawnStageFlash(hitPos, 'strength full', 'neutral');
          }

          scheduleTimeout(() => onResolved(false), 160);
          return;
        }

        if (action === 'weaken_attack') {
          const weakenAmount =
            consumedToken === 'player_attack'
              ? tokenTuningRef.current.playerSwordWeaken
              : tokenTuningRef.current.enemySwordWeaken;
          const nextAttack = Math.max(0, hitAttackRef.current - weakenAmount);
          hitAttackRef.current = nextAttack;
          setHitAttack(nextAttack);
          setSelfPulse({ id: fxIdRef.current++, kind: 'shield_down' });
          playStepTone('shield_down', audioCtxRef);
          spawnStageFlash(hitPos, 'weakened', 'weaken');

          scheduleTimeout(() => onResolved(false), 180);
          return;
        }

        if (action === 'buff_shield') {
          const shieldAmount =
            consumedToken === 'player_defense'
              ? tokenTuningRef.current.playerShieldGain
              : tokenTuningRef.current.enemyShieldGain;
          const nextShield = shieldRef.current + shieldAmount;
          shieldRef.current = nextShield;
          setShield(nextShield);
          setSelfPulse({ id: fxIdRef.current++, kind: 'shield_up' });
          playStepTone('shield_up', audioCtxRef);
          scheduleTimeout(() => onResolved(false), 160);
          return;
        }

        // action === 'attack_opponent': own sword hits owner -> launch projectile at opponent
        const boltDamage = Math.max(0, hitAttackRef.current);
        const curTurns = boardTurnsRef.current;
        const curPlayerScreen = boardToScreen(playerRef.current, size, curTurns);
        const curEnemyScreen = boardToScreen(enemyRef.current, size, curTurns);
        const attackerPos =
          hitCombatant === 'player' ? curPlayerScreen : curEnemyScreen;
        const defenderPos =
          hitCombatant === 'player' ? curEnemyScreen : curPlayerScreen;
        const boltFrom: Coord = { x: 2 + attackerPos.x + 0.5, y: 2 + attackerPos.y + 0.5 };
        const boltTo: Coord = { x: 2 + defenderPos.x + 0.5, y: 2 + defenderPos.y + 0.5 };
        const angleDeg =
          Math.atan2(boltTo.y - boltFrom.y, boltTo.x - boltFrom.x) * (180 / Math.PI);
        const boltId = fxIdRef.current++;

        setSelfPulse({ id: fxIdRef.current++, kind: 'attack_launch' });
        playStepTone('attack', audioCtxRef);

        setAttackBolt({
          id: boltId,
          owner: hitCombatant,
          damage: boltDamage,
          fromStage: boltFrom,
          toStage: boltTo,
          angleDeg,
          active: false,
        });

        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            setAttackBolt((prev) =>
              prev && prev.id === boltId ? { ...prev, active: true } : prev
            );
          });
        });

        scheduleTimeout(() => {
          setAttackBolt((prev) => (prev && prev.id === boltId ? null : prev));
          const ended = applyDamageToCombatant(opponent, boltDamage);
          scheduleTimeout(() => onResolved(ended), ended ? 220 : 170);
        }, ATTACK_MS);
      }, FALL_MS);
    },
    [applyDamageToCombatant, scheduleTimeout, spawnStageFlash]
  );

  const runOrderRollAndDrops = useCallback(
    (recipient: Turn, sides: [SideKey, SideKey], onComplete: () => void) => {
      const firstIdx = Math.random() < 0.5 ? 0 : 1;
      const firstSide = sides[firstIdx];
      const secondSide = sides[1 - firstIdx];

      const hopSides: SideKey[] = [
        firstSide,
        secondSide,
        firstSide,
        secondSide,
        firstSide,
        secondSide,
      ];

      const hopTimes = [0, 120, 250, 395, 555, 730];
      hopTimes.forEach((delay, idx) => {
        scheduleTimeout(() => {
          setOrderFocusSide(hopSides[idx]);
          playStepTone('roll', audioCtxRef);
        }, delay);
      });

      scheduleTimeout(() => {
        setOrderFocusSide(firstSide);
        playStepTone('order_pick', audioCtxRef);

        scheduleTimeout(() => {
          fireSideIntoCombatant(recipient, firstSide, (endedAfterFirst) => {
            if (endedAfterFirst) {
              setOrderFocusSide(null);
              return;
            }
            setOrderFocusSide(secondSide);
            scheduleTimeout(() => {
              fireSideIntoCombatant(recipient, secondSide, (endedAfterSecond) => {
                setOrderFocusSide(null);
                if (!endedAfterSecond) {
                  onComplete();
                }
              });
            }, 200);
          });
        }, 320);
      }, 920);
    },
    [fireSideIntoCombatant, scheduleTimeout]
  );

  const getPointerAngleForSide = (
    side: SideKey,
    clientX: number,
    clientY: number
  ): number => {
    const el =
      side === 'top'
        ? topCrankRef.current
        : side === 'right'
          ? rightCrankRef.current
          : side === 'bottom'
            ? bottomCrankRef.current
            : leftCrankRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    return Math.atan2(clientY - cy, clientX - cx) * (180 / Math.PI);
  };

  const handleCrankPointerDown =
    (side: SideKey) => (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        !devFeaturesRef.current.cranks[side] ||
        phaseRef.current !== 'player_turn' ||
        isRollingRef.current ||
        isBoardRotatingRef.current ||
        crankMetersRef.current[side] <= 0 ||
        !activeCranksRef.current.includes(side)
      ) {
        return;
      }
      e.preventDefault();
      setSelectedSwapTokenId(null);
      cancelActiveDrag();
      flushActiveLoop();
      flushActiveConveyor();

      const startPtr = getPointerAngleForSide(side, e.clientX, e.clientY);
      const startKnob = knobAnglesRef.current[side];
      const startMeter = crankMetersRef.current[side];

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore capture errors on synthetic events
      }

      dragRef.current = {
        side,
        pointerId: e.pointerId,
        prevPtrAngle: startPtr,
        latestLoopAngle: 0,
        latestKnobAngle: startKnob,
        lastDetent: 0,
        liveMeter: startMeter,
        totalTravelDeg: 0,
      };

      setActiveSideSynced(side);
      setActiveLoopAngleSynced(0);
      setSettlingSide(null);
      setDraggingSide(side);
    };

  useEffect(() => {
    const finishDrag = (e?: PointerEvent) => {
      const state = dragRef.current;
      if (!state.side) return;
      if (e && state.pointerId !== null && e.pointerId !== state.pointerId) return;

      const side = state.side;
      const pointerId = state.pointerId;
      state.side = null;
      state.pointerId = null;

      if (pointerId !== null) {
        const el =
          side === 'top'
            ? topCrankRef.current
            : side === 'right'
              ? rightCrankRef.current
              : side === 'bottom'
                ? bottomCrankRef.current
                : leftCrankRef.current;
        try {
          if (el?.hasPointerCapture(pointerId)) {
            el.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore capture release errors
        }
      }

      const snapDeg = gridSizeRef.current % 2 === 1 ? 180 : 90;
      const snapped = Math.round(state.latestLoopAngle / snapDeg) * snapDeg;
      const snapDelta = snapped - state.latestLoopAngle;
      const snappedKnob = state.latestKnobAngle + snapDelta;

      let finalMeter = state.liveMeter;
      if (state.totalTravelDeg < 2 && finalMeter > 0) {
        finalMeter = Math.max(0, finalMeter - 0.08);
        if (finalMeter <= 0.005) finalMeter = 0;
      }

      setCrankMeterForSide(side, finalMeter);

      if (finalMeter <= 0) {
        const nextActive = activeCranksRef.current.filter((s) => s !== side);
        activeCranksRef.current = nextActive;
        setActiveCranks(nextActive);
        playStepTone('lock', audioCtxRef);
      } else if (Math.abs(snapDelta) > 2) {
        playStepTone('dial', audioCtxRef);
      }

      setDraggingSide(null);
      setKnobAngleForSide(side, snappedKnob);
      animateLoopSnap(side, state.latestLoopAngle, snapped);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const state = dragRef.current;
      if (!state.side) return;
      if (state.pointerId !== null && e.pointerId !== state.pointerId) return;
      const side = state.side;

      const currentPtr = getPointerAngleForSide(side, e.clientX, e.clientY);
      let delta = currentPtr - state.prevPtrAngle;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      state.prevPtrAngle = currentPtr;

      const snapDeg = gridSizeRef.current % 2 === 1 ? 180 : 90;
      const maxTravel = state.liveMeter * snapDeg;
      const absDelta = Math.min(Math.abs(delta), maxTravel);
      if (absDelta <= 0) return;

      const appliedDelta = (delta >= 0 ? 1 : -1) * absDelta;
      const nextLoopAngle = state.latestLoopAngle + appliedDelta;
      const rawMeter = Math.max(0, state.liveMeter - absDelta / snapDeg);
      const nextLiveMeter = rawMeter <= 0.005 ? 0 : rawMeter;

      state.latestLoopAngle = nextLoopAngle;
      state.latestKnobAngle += appliedDelta;
      state.liveMeter = nextLiveMeter;
      state.totalTravelDeg += absDelta;

      const detent = Math.round(state.latestLoopAngle / snapDeg);
      if (detent !== state.lastDetent) {
        state.lastDetent = detent;
        playStepTone('dial', audioCtxRef);
      }

      setCrankMeterForSide(side, nextLiveMeter);
      setKnobAngleForSide(side, state.latestKnobAngle);
      setActiveLoopAngleSynced(state.latestLoopAngle);
    };

    const handlePointerUp = (e: PointerEvent) => finishDrag(e);
    const handleWindowBlur = () => finishDrag();

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [
    animateLoopSnap,
    setActiveLoopAngleSynced,
    setCrankMeterForSide,
    setKnobAngleForSide,
  ]);

  const handleCrankWheel =
    (side: SideKey) => (e: React.WheelEvent<HTMLDivElement>) => {
      if (
        !devFeaturesRef.current.cranks[side] ||
        dragRef.current.side !== null ||
        phaseRef.current !== 'player_turn' ||
        isRollingRef.current ||
        isBoardRotatingRef.current ||
        crankMetersRef.current[side] <= 0 ||
        !activeCranksRef.current.includes(side)
      ) {
        return;
      }
      flushActiveLoop();
      flushActiveConveyor();
      setSelectedSwapTokenId(null);
      const snapDeg = gridSizeRef.current % 2 === 1 ? 180 : 90;
      const dir = e.deltaY > 0 ? snapDeg : -snapDeg;
      const nextMeter = Math.max(0, crankMetersRef.current[side] - 1);
      setCrankMeterForSide(side, nextMeter);

      if (nextMeter <= 0) {
        const nextActive = activeCranksRef.current.filter((s) => s !== side);
        activeCranksRef.current = nextActive;
        setActiveCranks(nextActive);
        playStepTone('lock', audioCtxRef);
      } else {
        playStepTone('dial', audioCtxRef);
      }
      setKnobAngleForSide(side, knobAnglesRef.current[side] + dir);
      animateLoopSnap(side, 0, dir);
    };

  const handleSpinBoardAndPlayers = useCallback(
    (dir: -1 | 1) => {
      if (
        !devFeaturesRef.current.centerSpin ||
        phaseRef.current !== 'player_turn' ||
        isRollingRef.current ||
        isBoardRotatingRef.current ||
        floorSpinsRef.current <= 0
      ) {
        return;
      }
      const nextSpins = Math.max(0, floorSpinsRef.current - 1);
      floorSpinsRef.current = nextSpins;
      setFloorSpinsLeft(nextSpins);

      setSelectedSwapTokenId(null);
      flushActiveLoop();
      flushActiveConveyor();
      const nextTurns = boardTurnsRef.current + dir;
      boardTurnsRef.current = nextTurns;
      isBoardRotatingRef.current = true;
      setIsBoardRotating(true);
      setBoardTurns(nextTurns);
      playStepTone('board_rotate', audioCtxRef);

      scheduleTimeout(() => {
        isBoardRotatingRef.current = false;
        setIsBoardRotating(false);
      }, LOOP_SNAP_MS);
    },
    [flushActiveConveyor, flushActiveLoop, scheduleTimeout]
  );

  const handleSpinFloorOnly = useCallback((dir: -1 | 1) => {
    if (
      !devFeaturesRef.current.centerSpin ||
      phaseRef.current !== 'player_turn' ||
      isRollingRef.current ||
      floorSpinsRef.current <= 0
    ) {
      return;
    }
    const nextSpins = Math.max(0, floorSpinsRef.current - 1);
    floorSpinsRef.current = nextSpins;
    setFloorSpinsLeft(nextSpins);
    setFloorOnlyTurns((prev) => prev + dir);
    playStepTone(nextSpins <= 0 ? 'lock' : 'dial', audioCtxRef);
  }, []);

  const handleFloorHoldEnd = useCallback(() => {
    isBoardRotatingRef.current = true;
    setIsBoardRotating(true);
    scheduleTimeout(() => {
      isBoardRotatingRef.current = false;
      setIsBoardRotating(false);
    }, LOOP_SNAP_MS);
  }, [scheduleTimeout]);

  const handleConveyorHoldEnd = useCallback(
    (wasCancel = false) => {
      const state = conveyorDragRef.current;
      if (!state.side || !state.isHolding) return;

      const side = state.side;
      state.isHolding = false;
      setHoldingConveyorSide(null);

      if (conveyorAnimRef.current !== null) {
        window.cancelAnimationFrame(conveyorAnimRef.current);
        conveyorAnimRef.current = null;
      }

      const fromProgress = conveyorProgressRef.current;
      const fromMeter = state.liveMeter;
      const maxReachableSteps = Math.ceil(Math.max(0, state.startMeter - 0.0001));

      let targetSteps: number;
      if (wasCancel && fromProgress < 0.05) {
        targetSteps = 0;
      } else if (fromProgress < 0.14 && state.startMeter >= 0.5) {
        // Quick tap advances 1 clean slot smoothly
        targetSteps = Math.min(maxReachableSteps, 1);
      } else {
        // Released mid-cycle -> glide smoothly to the closest slot position
        targetSteps = Math.min(maxReachableSteps, Math.round(fromProgress));
      }

      const targetMeterRaw = Math.max(
        0,
        Math.min(fromMeter, state.startMeter - targetSteps)
      );
      const targetMeter = targetMeterRaw <= 0.005 ? 0 : targetMeterRaw;

      if (Math.abs(targetSteps - fromProgress) < 0.005) {
        setConveyorMeterForSide(side, targetMeter);
        if (targetMeter <= 0) {
          playStepTone('lock', audioCtxRef);
        }
        commitConveyorSnap(side, targetSteps);
        return;
      }

      const startTime = performance.now();
      const SNAP_MS = 145;
      const stepSnap = (now: number) => {
        const t = Math.min(1, (now - startTime) / SNAP_MS);
        const eased = 1 - Math.pow(1 - t, 3);
        const curProg = fromProgress + (targetSteps - fromProgress) * eased;
        const curMeter = fromMeter + (targetMeter - fromMeter) * eased;
        setConveyorProgressSynced(curProg);
        setConveyorMeterForSide(side, curMeter <= 0.005 ? 0 : curMeter);
        if (t < 1) {
          conveyorAnimRef.current = window.requestAnimationFrame(stepSnap);
        } else {
          conveyorAnimRef.current = null;
          setConveyorMeterForSide(side, targetMeter);
          if (targetMeter <= 0) {
            playStepTone('lock', audioCtxRef);
          } else {
            playStepTone('conveyor', audioCtxRef);
          }
          commitConveyorSnap(side, targetSteps);
        }
      };

      conveyorAnimRef.current = window.requestAnimationFrame(stepSnap);
    },
    [
      commitConveyorSnap,
      setConveyorMeterForSide,
      setConveyorProgressSynced,
    ]
  );

  const handleConveyorHoldStart = useCallback(
    (side: SideKey) => {
      if (
        !devFeaturesRef.current.conveyors[side] ||
        phaseRef.current !== 'player_turn' ||
        isRollingRef.current ||
        isBoardRotatingRef.current ||
        dragRef.current.side !== null
      ) {
        return;
      }
      const startMeter = conveyorMetersRef.current[side];
      if (startMeter <= 0.005) return;

      setSelectedSwapTokenId(null);
      flushActiveLoop();
      flushActiveConveyor();

      conveyorDragRef.current = {
        side,
        isHolding: true,
        startMeter,
        liveMeter: startMeter,
        lastTickStep: 0,
        lastFrameTime: performance.now(),
      };
      setHoldingConveyorSide(side);
      setActiveConveyorSideSynced(side);
      setConveyorProgressSynced(0);
      playStepTone('conveyor', audioCtxRef);

      const TRACK_SLOTS_PER_SEC = 3.1;
      const stepHold = (now: number) => {
        const state = conveyorDragRef.current;
        if (!state.isHolding || state.side !== side) return;

        const dt = Math.min(0.05, Math.max(0, (now - state.lastFrameTime) / 1000));
        state.lastFrameTime = now;

        const nextProg = Math.min(
          state.startMeter,
          conveyorProgressRef.current + dt * TRACK_SLOTS_PER_SEC
        );
        const nextMeter = Math.max(0, state.startMeter - nextProg);
        state.liveMeter = nextMeter;

        const tickStep = Math.floor(nextProg);
        if (tickStep > state.lastTickStep) {
          state.lastTickStep = tickStep;
          playStepTone('conveyor', audioCtxRef);
        }

        setConveyorProgressSynced(nextProg);
        setConveyorMeterForSide(side, nextMeter <= 0.005 ? 0 : nextMeter);

        if (nextMeter <= 0.005) {
          conveyorAnimRef.current = null;
          handleConveyorHoldEnd(false);
          return;
        }

        conveyorAnimRef.current = window.requestAnimationFrame(stepHold);
      };

      conveyorAnimRef.current = window.requestAnimationFrame(stepHold);
    },
    [
      flushActiveConveyor,
      flushActiveLoop,
      handleConveyorHoldEnd,
      setActiveConveyorSideSynced,
      setConveyorMeterForSide,
      setConveyorProgressSynced,
    ]
  );

  useEffect(() => {
    const onGlobalUp = () => {
      if (conveyorDragRef.current.isHolding) {
        handleConveyorHoldEnd(false);
      }
    };
    const onGlobalCancel = () => {
      if (conveyorDragRef.current.isHolding) {
        handleConveyorHoldEnd(true);
      }
    };
    window.addEventListener('pointerup', onGlobalUp);
    window.addEventListener('pointercancel', onGlobalCancel);
    window.addEventListener('blur', onGlobalCancel);
    return () => {
      window.removeEventListener('pointerup', onGlobalUp);
      window.removeEventListener('pointercancel', onGlobalCancel);
      window.removeEventListener('blur', onGlobalCancel);
    };
  }, [handleConveyorHoldEnd]);

  useEffect(() => {
    if (
      (phase !== 'player_turn' || isRolling || isBoardRotating) &&
      conveyorDragRef.current.isHolding
    ) {
      handleConveyorHoldEnd(true);
    }
  }, [phase, isRolling, isBoardRotating, handleConveyorHoldEnd]);

  const validPlayerMoves = useMemo(() => {
    if (phase !== 'player_turn' || turn !== 'player' || isBoardRotating) return [];
    return DIRS.map((d) => ({ x: player.x + d.x, y: player.y + d.y })).filter(
      (c) =>
        isInsideGrid(c.x, c.y, gridSize) &&
        !sameCoord(c, enemy) &&
        (!devFeatures.centerSpin || !isBlockedCenterTile(c, gridSize))
    );
  }, [phase, turn, isBoardRotating, player, enemy, gridSize, devFeatures.centerSpin]);

  const attemptPlayerMove = useCallback(
    (target: Coord) => {
      if (phaseRef.current !== 'player_turn' || isBoardRotatingRef.current) return;
      const size = gridSizeRef.current;
      const curPlayer = playerRef.current;
      const curEnemy = enemyRef.current;
      if (!isInsideGrid(target.x, target.y, size)) return;
      if (sameCoord(target, curEnemy)) return;
      if (devFeaturesRef.current.centerSpin && isBlockedCenterTile(target, size)) return;
      if (manhattan(curPlayer, target) !== 1) return;

      setSelectedSwapTokenId(null);
      flushActiveLoop();
      flushActiveConveyor();
      phaseRef.current = 'resolving';
      setPhase('resolving');
      playStepTone('player', audioCtxRef);

      playerRef.current = target;
      setPlayer(target);

      // 1. After player moves -> Order roll & drop both current highlighted sides into player
      scheduleTimeout(() => {
        runOrderRollAndDrops('player', highlightedSidesRef.current, () => {
          // 2. Now enemy takes its turn
          setTurn('enemy');
          scheduleTimeout(() => {
            const curSize = gridSizeRef.current;
            const curE = enemyRef.current;
            const curP = playerRef.current;
            const nextEnemy = chooseEnemyMove(
              curE,
              curP,
              lastEnemyRef.current,
              curSize,
              devFeaturesRef.current.centerSpin
            );
            lastEnemyRef.current = curE;
            playStepTone('enemy', audioCtxRef);
            enemyRef.current = nextEnemy;
            setEnemy(nextEnemy);

            // 3. After enemy moves -> Order roll & drop both current highlighted sides into enemy
            scheduleTimeout(() => {
              runOrderRollAndDrops('enemy', highlightedSidesRef.current, () => {
                // 4. Synchronized gamble roll picks next highlighted sides + active cranks
                // for the new round; nothing falls until the player clicks a square
                triggerGambleRoll(() => {
                  setTurn('player');
                  phaseRef.current = 'player_turn';
                  setPhase('player_turn');
                });
              });
            }, 170);
          }, ENEMY_THINK_MS);
        });
      }, 170);
    },
    [flushActiveLoop, runOrderRollAndDrops, scheduleTimeout, triggerGambleRoll]
  );

  const resetGame = useCallback(
    (nextSize?: number) => {
      clearAllTimeouts();
      if (animRef.current !== null) {
        window.cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
      cancelActiveDrag();
      cancelActiveConveyor();

      const size = Math.max(
        MIN_GRID_SIZE,
        Math.min(MAX_GRID_SIZE, nextSize ?? gridSizeRef.current)
      );
      const nextSplit = false;
      const { player: startPlayer, enemy: startEnemy } = getInitialPositions(size);
      const freshTrays = createInitialHalfTrays(size, nextSplit);
      const freshHighlights = pickTwoRandomSides();
      const freshMeters = { ...gasConfigRef.current.cranks };
      const freshCranks = pickRandomActiveCranks(freshMeters, []);
      const freshConveyorMeters = { ...gasConfigRef.current.conveyors };
      const freshFloorSpins = gasConfigRef.current.floorSpins;
      const freshSwaps = gasConfigRef.current.swaps;
      const freshKnobAngles = { top: 0, right: 0, bottom: 0, left: 0 };

      gridSizeRef.current = size;
      splitParityRef.current = nextSplit;
      playerRef.current = startPlayer;
      enemyRef.current = startEnemy;
      playerHpRef.current = MAX_HP;
      enemyHpRef.current = MAX_HP;
      playerShieldRef.current = 0;
      enemyShieldRef.current = 0;
      playerAttackRef.current = BASE_ATTACK;
      enemyAttackRef.current = BASE_ATTACK;
      phaseRef.current = 'player_turn';
      halfTraysRef.current = freshTrays;
      highlightedSidesRef.current = freshHighlights;
      activeCranksRef.current = freshCranks;
      crankMetersRef.current = freshMeters;
      conveyorMetersRef.current = freshConveyorMeters;
      floorSpinsRef.current = freshFloorSpins;
      swapsLeftRef.current = freshSwaps;
      isRollingRef.current = false;
      boardTurnsRef.current = 0;
      isBoardRotatingRef.current = false;
      lastEnemyRef.current = null;
      knobAnglesRef.current = freshKnobAngles;

      setGridSize(size);
      setSplitParity(nextSplit);
      setPlayer(startPlayer);
      setEnemy(startEnemy);
      setPlayerHp(MAX_HP);
      setEnemyHp(MAX_HP);
      setPlayerShield(0);
      setEnemyShield(0);
      setPlayerAttack(BASE_ATTACK);
      setEnemyAttack(BASE_ATTACK);
      setTurn('player');
      setPhase('player_turn');
      setGameResult(null);
      setHalfTrays(freshTrays);
      setHighlightedSides(freshHighlights);
      setActiveCranks(freshCranks);
      setCrankMeters(freshMeters);
      setConveyorMeters(freshConveyorMeters);
      setFloorSpinsLeft(freshFloorSpins);
      setSwapsLeft(freshSwaps);
      setIsRolling(false);
      setOrderFocusSide(null);
      setFallingToken(null);
      setAttackBolt(null);
      setPlayerPulse(null);
      setEnemyPulse(null);
      setWeakenedFlashes([]);
      setActiveSideSynced(null);
      setSettlingSide(null);
      setActiveLoopAngleSynced(0);
      setKnobAngles(freshKnobAngles);
      setBoardTurns(0);
      setFloorOnlyTurns(0);
      setBoardResetSeq((prev) => prev + 1);
      setIsBoardRotating(false);
      setSelectedSwapTokenId(null);
      swapCleanupRef.current.rafs.forEach((id) => window.cancelAnimationFrame(id));
      swapCleanupRef.current.timers.forEach((id) => window.clearTimeout(id));
      swapCleanupRef.current = { rafs: [], timers: [] };
      setFlyingSwaps([]);
    },
    [cancelActiveDrag, clearAllTimeouts, setActiveLoopAngleSynced, setActiveSideSynced]
  );

  const handleChangeGridSize = useCallback(
    (rawSize: number) => {
      const clamped = Math.max(MIN_GRID_SIZE, Math.min(MAX_GRID_SIZE, rawSize));
      if (clamped === gridSizeRef.current) return;
      playStepTone('dial', audioCtxRef);
      resetGame(clamped);
    },
    [resetGame]
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (phaseRef.current !== 'player_turn') return;

      let dx = 0;
      let dy = 0;
      switch (e.key) {
        case 'ArrowUp':
        case 'w':
        case 'W':
          dy = -1;
          break;
        case 'ArrowDown':
        case 's':
        case 'S':
          dy = 1;
          break;
        case 'ArrowLeft':
        case 'a':
        case 'A':
          dx = -1;
          break;
        case 'ArrowRight':
        case 'd':
        case 'D':
          dx = 1;
          break;
        default:
          return;
      }

      e.preventDefault();
      const size = gridSizeRef.current;
      const turns = boardTurnsRef.current;
      const curScreen = boardToScreen(playerRef.current, size, turns);
      const targetBoard = screenToBoard(
        { x: curScreen.x + dx, y: curScreen.y + dy },
        size,
        turns
      );
      attemptPlayerMove(targetBoard);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [attemptPlayerMove]);

  const cells = useMemo(() => {
    const list: Coord[] = [];
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        list.push({ x, y });
      }
    }
    return list;
  }, [gridSize]);

  const stageUnits = gridSize + 4;
  const unitPct = 100 / stageUnits;
  const restPoses = useMemo(
    () => getRestPoses(gridSize, splitParity),
    [gridSize, splitParity]
  );

  const activeLoopList = activeSide ? LOOP_SLOTS[activeSide] : null;
  const activeProgressCW = activeLoopAngle / 90;
  const getExactMeterForSide = (side: SideKey): number => crankMeters[side];
  const isSideLocked = (side: SideKey): boolean =>
    crankMeters[side] <= 0 && activeSide !== side;

  const hiddenSwapTokenIds = useMemo(
    () => new Set(flyingSwaps.map((item) => item.targetCellId)),
    [flyingSwaps]
  );

  const canSwapTokens =
    devFeatures.tokenSwap &&
    swapsLeft > 0 &&
    phase === 'player_turn' &&
    !isRolling &&
    !isBoardRotating &&
    activeSide === null &&
    activeConveyorSide === null &&
    gameResult === null;

  const clearFlyingSwaps = useCallback(() => {
    swapCleanupRef.current.rafs.forEach((id) => window.cancelAnimationFrame(id));
    swapCleanupRef.current.timers.forEach((id) => window.clearTimeout(id));
    swapCleanupRef.current = { rafs: [], timers: [] };
    setFlyingSwaps((prev) => (prev.length > 0 ? [] : prev));
  }, []);

  useEffect(() => {
    if (!canSwapTokens) {
      setSelectedSwapTokenId(null);
      clearFlyingSwaps();
    }
  }, [canSwapTokens, clearFlyingSwaps]);

  const handleTokenSwapClick = useCallback(
    (tokenId: number) => {
      if (
        !devFeaturesRef.current.tokenSwap ||
        swapsLeftRef.current <= 0 ||
        phaseRef.current !== 'player_turn' ||
        isRollingRef.current ||
        isBoardRotatingRef.current ||
        activeSideRef.current !== null ||
        activeConveyorSideRef.current !== null ||
        hiddenSwapTokenIds.has(tokenId)
      ) {
        return;
      }

      const prevSelected = selectedSwapTokenId;
      if (prevSelected === null) {
        playStepTone('roll', audioCtxRef);
        setSelectedSwapTokenId(tokenId);
        return;
      }

      if (prevSelected === tokenId || hiddenSwapTokenIds.has(prevSelected)) {
        setSelectedSwapTokenId(null);
        return;
      }

      const size = gridSizeRef.current;
      const split = splitParityRef.current;
      const locA = getTokenStageLocation(halfTraysRef.current, prevSelected, size, split);
      const locB = getTokenStageLocation(halfTraysRef.current, tokenId, size, split);

      const nextSwaps = Math.max(0, swapsLeftRef.current - 1);
      swapsLeftRef.current = nextSwaps;
      setSwapsLeft(nextSwaps);

      const nextTrays = swapTokensById(halfTraysRef.current, prevSelected, tokenId);
      halfTraysRef.current = nextTrays;
      setHalfTrays(nextTrays);
      setSelectedSwapTokenId(null);
      playStepTone(nextSwaps <= 0 ? 'lock' : 'order_pick', audioCtxRef);

      if (locA && locB) {
        const flyIdA = fxIdRef.current++;
        const flyIdB = fxIdRef.current++;
        const pair: FlyingSwapToken[] = [
          {
            id: flyIdA,
            targetCellId: tokenId,
            token: locA.type,
            fromStage: locA.stage,
            toStage: locB.stage,
            toScale: devFeaturesRef.current.conveyors[locB.side] ? 0.86 : 1,
            active: false,
          },
          {
            id: flyIdB,
            targetCellId: prevSelected,
            token: locB.type,
            fromStage: locB.stage,
            toStage: locA.stage,
            toScale: devFeaturesRef.current.conveyors[locA.side] ? 0.86 : 1,
            active: false,
          },
        ];

        setFlyingSwaps((prev) => [...prev, ...pair]);

        const raf1 = window.requestAnimationFrame(() => {
          const raf2 = window.requestAnimationFrame(() => {
            setFlyingSwaps((prev) =>
              prev.map((item) =>
                item.id === flyIdA || item.id === flyIdB
                  ? { ...item, active: true }
                  : item
              )
            );
          });
          swapCleanupRef.current.rafs.push(raf2);
        });
        swapCleanupRef.current.rafs.push(raf1);

        const timerId = window.setTimeout(() => {
          swapCleanupRef.current.timers = swapCleanupRef.current.timers.filter(
            (id) => id !== timerId
          );
          setFlyingSwaps((prev) =>
            prev.filter((item) => item.id !== flyIdA && item.id !== flyIdB)
          );
        }, SWAP_FLY_MS);
        swapCleanupRef.current.timers.push(timerId);
      }
    },
    [hiddenSwapTokenIds, selectedSwapTokenId]
  );

  const toggleSimpleDevFeature = useCallback(
    (key: 'gridSizer' | 'centerSpin' | 'tokenSwap') => {
      setDevFeatures((prev) => {
        const nextVal = !prev[key];
        const next = { ...prev, [key]: nextVal };
        devFeaturesRef.current = next;
        if (key === 'tokenSwap' && !nextVal) {
          setSelectedSwapTokenId(null);
        }
        return next;
      });
    },
    []
  );

  const toggleSideDevFeature = useCallback(
    (group: 'cranks' | 'conveyors', side: SideKey) => {
      setDevFeatures((prev) => {
        const nextVal = !prev[group][side];
        const next: DevFeatures = {
          ...prev,
          [group]: {
            ...prev[group],
            [side]: nextVal,
          },
        };
        devFeaturesRef.current = next;
        if (!nextVal) {
          if (group === 'cranks' && activeSideRef.current === side) {
            flushActiveLoop();
            cancelActiveDrag();
          }
          if (group === 'conveyors' && activeConveyorSideRef.current === side) {
            flushActiveConveyor();
            cancelActiveConveyor();
          }
        } else if (group === 'cranks' && !activeCranksRef.current.includes(side)) {
          const nextActive = [...activeCranksRef.current, side];
          activeCranksRef.current = nextActive;
          setActiveCranks(nextActive);
        }
        return next;
      });
    },
    [cancelActiveConveyor, cancelActiveDrag, flushActiveConveyor, flushActiveLoop]
  );

  const toggleGroupAllDevFeature = useCallback(
    (group: 'cranks' | 'conveyors') => {
      setDevFeatures((prev) => {
        const allOn = ALL_SIDES.every((s) => prev[group][s]);
        const target = !allOn;
        const next: DevFeatures = {
          ...prev,
          [group]: target ? { ...ALL_SIDES_ON } : { ...ALL_SIDES_OFF },
        };
        devFeaturesRef.current = next;
        if (!target) {
          if (group === 'cranks') {
            flushActiveLoop();
            cancelActiveDrag();
          } else {
            flushActiveConveyor();
            cancelActiveConveyor();
          }
        } else if (group === 'cranks') {
          const hasEnabledActive = activeCranksRef.current.some(
            (s) => next.cranks[s] && crankMetersRef.current[s] > 0
          );
          if (!hasEnabledActive) {
            const rolled = pickRandomActiveCranks(
              crankMetersRef.current,
              activeCranksRef.current
            );
            activeCranksRef.current = rolled;
            setActiveCranks(rolled);
          }
        }
        return next;
      });
    },
    [cancelActiveConveyor, cancelActiveDrag, flushActiveConveyor, flushActiveLoop]
  );

  const setAllDevFeatures = useCallback(
    (enabled: boolean) => {
      const next: DevFeatures = {
        gridSizer: enabled,
        centerSpin: enabled,
        tokenSwap: enabled,
        cranks: enabled ? { ...ALL_SIDES_ON } : { ...ALL_SIDES_OFF },
        conveyors: enabled ? { ...ALL_SIDES_ON } : { ...ALL_SIDES_OFF },
      };
      devFeaturesRef.current = next;
      setDevFeatures(next);
      if (!enabled) {
        setSelectedSwapTokenId(null);
        flushActiveLoop();
        cancelActiveDrag();
        flushActiveConveyor();
        cancelActiveConveyor();
      } else {
        const hasEnabledActive = activeCranksRef.current.some(
          (s) => crankMetersRef.current[s] > 0
        );
        if (!hasEnabledActive) {
          const rolled = pickRandomActiveCranks(
            crankMetersRef.current,
            activeCranksRef.current
          );
          activeCranksRef.current = rolled;
          setActiveCranks(rolled);
        }
      }
    },
    [cancelActiveConveyor, cancelActiveDrag, flushActiveConveyor, flushActiveLoop]
  );

  const adjustCombatantHp = useCallback((combatant: Turn, delta: number) => {
    const hpRef = combatant === 'player' ? playerHpRef : enemyHpRef;
    const setHp = combatant === 'player' ? setPlayerHp : setEnemyHp;
    const setPulse = combatant === 'player' ? setPlayerPulse : setEnemyPulse;

    const nextHp = Math.max(0, hpRef.current + delta);
    hpRef.current = nextHp;
    setHp(nextHp);
    setPulse({
      id: fxIdRef.current++,
      kind: delta < 0 ? 'damage' : 'shield_up',
    });
    playStepTone(delta < 0 ? 'hit' : 'shield_up', audioCtxRef);

    if (nextHp <= 0) {
      phaseRef.current = 'game_over';
      setPhase('game_over');
      setGameResult(combatant === 'player' ? 'loss' : 'win');
    } else if (
      phaseRef.current === 'game_over' &&
      playerHpRef.current > 0 &&
      enemyHpRef.current > 0
    ) {
      phaseRef.current = 'player_turn';
      setTurn('player');
      setPhase('player_turn');
      setGameResult(null);
    }
  }, []);

  const adjustCombatantAttack = useCallback((combatant: Turn, delta: number) => {
    if (combatant === 'player') {
      const next = playerAttackRef.current + delta;
      playerAttackRef.current = next;
      setPlayerAttack(next);
      setPlayerPulse({
        id: fxIdRef.current++,
        kind: delta < 0 ? 'shield_down' : 'attack_launch',
      });
    } else {
      const next = enemyAttackRef.current + delta;
      enemyAttackRef.current = next;
      setEnemyAttack(next);
      setEnemyPulse({
        id: fxIdRef.current++,
        kind: delta < 0 ? 'shield_down' : 'attack_launch',
      });
    }
    playStepTone(delta < 0 ? 'shield_down' : 'shield_up', audioCtxRef);
  }, []);

  const adjustTokenTuning = useCallback((key: keyof TokenTuning, delta: number) => {
    setTokenTuning((prev) => {
      const nextVal = Math.max(0, prev[key] + delta);
      const next = { ...prev, [key]: nextVal };
      tokenTuningRef.current = next;
      return next;
    });
    playStepTone(delta < 0 ? 'shield_down' : 'shield_up', audioCtxRef);
  }, []);

  const adjustSideGas = useCallback(
    (group: 'cranks' | 'conveyors', side: SideKey, delta: number) => {
      if (group === 'cranks') {
        if (activeSideRef.current === side) {
          flushActiveLoop();
          cancelActiveDrag();
        }
        const nextMax = Math.max(0, gasConfigRef.current.cranks[side] + delta);
        const nextCur = Math.max(
          0,
          Math.min(nextMax, crankMetersRef.current[side] + delta)
        );
        const nextConfig: GasConfig = {
          ...gasConfigRef.current,
          cranks: { ...gasConfigRef.current.cranks, [side]: nextMax },
        };
        gasConfigRef.current = nextConfig;
        setGasConfig(nextConfig);
        setCrankMeterForSide(side, nextCur);
        if (nextCur <= 0 && activeCranksRef.current.includes(side)) {
          const nextActive = activeCranksRef.current.filter((s) => s !== side);
          activeCranksRef.current = nextActive;
          setActiveCranks(nextActive);
        } else if (
          nextCur > 0 &&
          devFeaturesRef.current.cranks[side] &&
          !activeCranksRef.current.includes(side)
        ) {
          const nextActive = [...activeCranksRef.current, side];
          activeCranksRef.current = nextActive;
          setActiveCranks(nextActive);
        }
      } else {
        if (activeConveyorSideRef.current === side) {
          flushActiveConveyor();
          cancelActiveConveyor();
        }
        const nextMax = Math.max(0, gasConfigRef.current.conveyors[side] + delta);
        const nextCur = Math.max(
          0,
          Math.min(nextMax, conveyorMetersRef.current[side] + delta)
        );
        const nextConfig: GasConfig = {
          ...gasConfigRef.current,
          conveyors: { ...gasConfigRef.current.conveyors, [side]: nextMax },
        };
        gasConfigRef.current = nextConfig;
        setGasConfig(nextConfig);
        setConveyorMeterForSide(side, nextCur);
      }
      playStepTone(delta < 0 ? 'shield_down' : 'shield_up', audioCtxRef);
    },
    [
      cancelActiveConveyor,
      cancelActiveDrag,
      flushActiveConveyor,
      flushActiveLoop,
      setConveyorMeterForSide,
      setCrankMeterForSide,
    ]
  );

  const adjustLimitGas = useCallback((key: 'floorSpins' | 'swaps', delta: number) => {
    if (key === 'floorSpins') {
      const nextMax = Math.max(0, gasConfigRef.current.floorSpins + delta);
      const nextCur = Math.max(0, Math.min(nextMax, floorSpinsRef.current + delta));
      const nextConfig: GasConfig = { ...gasConfigRef.current, floorSpins: nextMax };
      gasConfigRef.current = nextConfig;
      setGasConfig(nextConfig);
      floorSpinsRef.current = nextCur;
      setFloorSpinsLeft(nextCur);
    } else {
      const nextMax = Math.max(0, gasConfigRef.current.swaps + delta);
      const nextCur = Math.max(0, Math.min(nextMax, swapsLeftRef.current + delta));
      const nextConfig: GasConfig = { ...gasConfigRef.current, swaps: nextMax };
      gasConfigRef.current = nextConfig;
      setGasConfig(nextConfig);
      swapsLeftRef.current = nextCur;
      setSwapsLeft(nextCur);
      if (nextCur <= 0) {
        setSelectedSwapTokenId(null);
      }
    }
    playStepTone(delta < 0 ? 'shield_down' : 'shield_up', audioCtxRef);
  }, []);

  return (
    <main className="w-full h-dvh bg-[#0e1116] flex items-center justify-center p-1.5 sm:p-3 overflow-hidden">
      <div className="grid grid-cols-[auto_auto_auto] grid-rows-[auto_auto_auto] items-center justify-items-center gap-1.5 sm:gap-2">
        {/* Top-Left Corner: Grid Size Control (3..12) */}
        <div className="col-start-1 row-start-1 z-40">
          {devFeatures.gridSizer ? (
            <GridSizeCorner gridSize={gridSize} onChangeSize={handleChangeGridSize} />
          ) : (
            <div className="w-12 h-12 pointer-events-none invisible" aria-hidden="true" />
          )}
        </div>

        {/* Top Crank */}
        <div className="col-start-2 row-start-1 z-40">
          {devFeatures.cranks.top ? (
            <SideCrank
              side="top"
              knobAngle={knobAngles.top}
              exactMeter={getExactMeterForSide('top')}
              maxMeter={gasConfig.cranks.top}
              isOddGrid={gridSize % 2 === 1}
              isActive={activeCranks.includes('top')}
              isLocked={isSideLocked('top')}
              isRolling={isRolling}
              isDragging={draggingSide === 'top'}
              isSettling={settlingSide === 'top'}
              crankRef={crankRefs.top}
              onPointerDown={handleCrankPointerDown('top')}
              onWheel={handleCrankWheel('top')}
            />
          ) : (
            <div className="w-12 h-12 pointer-events-none invisible" aria-hidden="true" />
          )}
        </div>

        {/* Top-Right Corner: Enemy HP, Shield & Attack Gauge */}
        <div className="col-start-3 row-start-1 z-40">
          <EnemyStatusCorner hp={enemyHp} shield={enemyShield} attack={enemyAttack} />
        </div>

        {/* Left Crank */}
        <div className="col-start-1 row-start-2 z-40">
          {devFeatures.cranks.left ? (
            <SideCrank
              side="left"
              knobAngle={knobAngles.left}
              exactMeter={getExactMeterForSide('left')}
              maxMeter={gasConfig.cranks.left}
              isOddGrid={gridSize % 2 === 1}
              isActive={activeCranks.includes('left')}
              isLocked={isSideLocked('left')}
              isRolling={isRolling}
              isDragging={draggingSide === 'left'}
              isSettling={settlingSide === 'left'}
              crankRef={crankRefs.left}
              onPointerDown={handleCrankPointerDown('left')}
              onWheel={handleCrankWheel('left')}
            />
          ) : (
            <div className="w-12 h-12 pointer-events-none invisible" aria-hidden="true" />
          )}
        </div>

        {/* Center Board + Stationary Highlight Sockets + Overlapping Orbiting Trays */}
        <div className="col-start-2 row-start-2 relative aspect-square w-[min(calc(100vw-7.5rem),calc(100dvh-7.5rem),680px)] sm:w-[min(calc(100vw-8.5rem),calc(100dvh-8.5rem),700px)]">
          {/* Stationary Base Layer: 4 Fixed Highlight Slots + NxN Center Grid */}
          <div className="relative z-10 w-full h-full pointer-events-none">
            <StationarySlot
              style={{
                left: `${2 * unitPct}%`,
                top: '0%',
                width: `${gridSize * unitPct}%`,
                height: `${2 * unitPct}%`,
              }}
              isHighlighted={highlightedSides.includes('top')}
              isRolling={isRolling}
              isOrderFocus={orderFocusSide === 'top'}
            />
            <StationarySlot
              style={{
                left: '0%',
                top: `${2 * unitPct}%`,
                width: `${2 * unitPct}%`,
                height: `${gridSize * unitPct}%`,
              }}
              isHighlighted={highlightedSides.includes('left')}
              isRolling={isRolling}
              isOrderFocus={orderFocusSide === 'left'}
            />
            <StationarySlot
              style={{
                left: `${(gridSize + 2) * unitPct}%`,
                top: `${2 * unitPct}%`,
                width: `${2 * unitPct}%`,
                height: `${gridSize * unitPct}%`,
              }}
              isHighlighted={highlightedSides.includes('right')}
              isRolling={isRolling}
              isOrderFocus={orderFocusSide === 'right'}
            />
            <StationarySlot
              style={{
                left: `${2 * unitPct}%`,
                top: `${(gridSize + 2) * unitPct}%`,
                width: `${gridSize * unitPct}%`,
                height: `${2 * unitPct}%`,
              }}
              isHighlighted={highlightedSides.includes('bottom')}
              isRolling={isRolling}
              isOrderFocus={orderFocusSide === 'bottom'}
            />

            {/* Center NxN Grid */}
            <div
              style={{
                left: `${2 * unitPct}%`,
                top: `${2 * unitPct}%`,
                width: `${gridSize * unitPct}%`,
                height: `${gridSize * unitPct}%`,
              }}
              className="absolute p-[3px] pointer-events-auto"
            >
              <div
                className="relative w-full h-full bg-[#161b23] rounded-lg shadow-2xl ring-1 ring-white/15 overflow-hidden"
                role="grid"
              >
                {/* Rotating Board Turntable: moves floor + players together on release */}
                <div
                  key={`board-${gridSize}-${boardResetSeq}`}
                  style={{
                    transform: `rotate(${boardTurns * 90}deg)`,
                  }}
                  className="relative w-full h-full origin-center transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none will-change-transform"
                >
                  {/* Visual Floor Tiles Layer: rotates independently when holding */}
                  <div
                    style={{
                      gridTemplateColumns: `repeat(${gridSize}, minmax(0, 1fr))`,
                      gridTemplateRows: `repeat(${gridSize}, minmax(0, 1fr))`,
                      transform: `rotate(${floorOnlyTurns * 90}deg)`,
                    }}
                    className="pointer-events-none relative w-full h-full grid origin-center transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none will-change-transform"
                  >
                    {cells.map(({ x, y }) => {
                      const isChecker = (x + y) % 2 === 0;
                      const isEven = gridSize % 2 === 0;
                      const evenMid = gridSize / 2;
                      const oddMid = Math.floor(gridSize / 2);
                      const isOddCenterTile =
                        devFeatures.centerSpin && !isEven && x === oddMid && y === oddMid;

                      return (
                        <div
                          key={`floor-${x}-${y}`}
                          className={[
                            'relative w-full h-full flex items-center justify-center',
                            devFeatures.centerSpin && isEven && x === evenMid - 1
                              ? 'pr-[5px] sm:pr-[7px]'
                              : '',
                            devFeatures.centerSpin && isEven && x === evenMid
                              ? 'pl-[5px] sm:pl-[7px]'
                              : '',
                            devFeatures.centerSpin && isEven && y === evenMid - 1
                              ? 'pb-[5px] sm:pb-[7px]'
                              : '',
                            devFeatures.centerSpin && isEven && y === evenMid
                              ? 'pt-[5px] sm:pt-[7px]'
                              : '',
                          ].join(' ')}
                        >
                          <span
                            className={[
                              'relative flex items-center justify-center w-[90%] h-[90%] rounded-[12%]',
                              isOddCenterTile
                                ? 'bg-[#1d2430] ring-1 ring-white/10 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),inset_0_-1px_3px_rgba(0,0,0,0.4)]'
                                : isChecker
                                  ? 'bg-[#1b212b]'
                                  : 'bg-[#1f2632]',
                            ].join(' ')}
                          >
                            {isOddCenterTile && (
                              <span className="w-[78%] h-[78%] rounded-full bg-[#171d27]/85 ring-1 ring-white/8 shadow-[inset_0_1px_3px_rgba(0,0,0,0.45)]" />
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Clickable Move Cells (aligned with players inside turntable) */}
                  <div
                    style={{
                      gridTemplateColumns: `repeat(${gridSize}, minmax(0, 1fr))`,
                      gridTemplateRows: `repeat(${gridSize}, minmax(0, 1fr))`,
                    }}
                    className="absolute inset-0 z-[5] grid"
                  >
                    {cells.map(({ x, y }) => {
                      const isBlocked =
                        devFeatures.centerSpin && isBlockedCenterTile({ x, y }, gridSize);
                      const isValidMove =
                        !isBlocked && validPlayerMoves.some((m) => m.x === x && m.y === y);

                      if (isBlocked) {
                        return (
                          <div
                            key={`cell-blocked-${x}-${y}`}
                            className="pointer-events-none w-full h-full"
                          />
                        );
                      }

                      return (
                        <button
                          key={`cell-${x}-${y}`}
                          type="button"
                          tabIndex={isValidMove ? 0 : -1}
                          onClick={() => attemptPlayerMove({ x, y })}
                          className={[
                            'group relative w-full h-full flex items-center justify-center focus:outline-none',
                            isValidMove ? 'cursor-pointer' : 'cursor-default',
                          ].join(' ')}
                        >
                          <span
                            className={[
                              'relative flex items-center justify-center w-[90%] h-[90%] rounded-[12%] transition-colors duration-150 motion-reduce:transition-none group-focus-visible:ring-2 group-focus-visible:ring-emerald-400',
                              isValidMove
                                ? 'group-hover:bg-emerald-400/12 group-active:scale-[0.95]'
                                : '',
                            ].join(' ')}
                          >
                            {isValidMove && (
                              <span className="w-[34%] h-[34%] rounded-full bg-emerald-400/35 ring-1 ring-emerald-400/50 transition-transform duration-150 motion-reduce:transition-none group-hover:scale-125" />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Sliding Token Layer (rides smoothly with the rotating board) */}
                  <div className="pointer-events-none absolute inset-0 z-10">
                    {/* Player Token */}
                    <div
                      style={{
                        width: `${100 / gridSize}%`,
                        height: `${100 / gridSize}%`,
                        transform: `translate3d(${player.x * 100}%, ${player.y * 100}%, 0)`,
                      }}
                      className="absolute top-0 left-0 flex items-center justify-center transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                    >
                      <div
                        key={playerPulse?.kind === 'damage' ? playerPulse.id : 'p-stable'}
                        className={[
                          'relative w-[68%] h-[68%] flex items-center justify-center',
                          playerPulse?.kind === 'damage'
                            ? 'animate-[hitShake_240ms_ease-out]'
                            : '',
                        ].join(' ')}
                      >
                        {/* Player Shield Halo */}
                        {playerShield !== 0 && (
                          <span
                            className={[
                              'absolute -inset-[9%] rounded-full transition-all duration-200',
                              playerShield > 0
                                ? playerShield >= 10
                                  ? 'ring-2 ring-sky-400/85 shadow-[0_0_14px_rgba(56,189,248,0.45)]'
                                  : 'ring-[1.5px] ring-sky-400/65 shadow-[0_0_10px_rgba(56,189,248,0.3)]'
                                : 'ring-[1.5px] ring-dashed ring-rose-500/80',
                            ].join(' ')}
                          />
                        )}

                        {/* Impact Pulse Ring on Player */}
                        {playerPulse && (
                          <span
                            key={playerPulse.id}
                            className={[
                              'absolute -inset-[6%] rounded-full animate-[impactRing_360ms_ease-out_forwards]',
                              playerPulse.kind === 'shield_up'
                                ? 'ring-2 ring-sky-300'
                                : playerPulse.kind === 'attack_launch'
                                  ? 'ring-2 ring-emerald-300'
                                  : 'ring-2 ring-rose-400',
                            ].join(' ')}
                          />
                        )}

                        <div
                          className={[
                            'w-[88%] h-[88%] rounded-full bg-emerald-500 flex items-center justify-center transition-all duration-150 motion-reduce:transition-none',
                            phase === 'player_turn' && turn === 'player'
                              ? 'border-2 border-[#1b212b] ring-2 ring-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.45)] scale-100'
                              : 'shadow-[0_0_16px_rgba(16,185,129,0.35)] opacity-90 scale-95',
                          ].join(' ')}
                        >
                          <span
                            className={[
                              'w-2/5 h-2/5 rounded-full transition-colors duration-200',
                              playerAttack <= 0
                                ? 'bg-rose-400/90'
                                : playerAttack < BASE_ATTACK
                                  ? 'bg-amber-300/95'
                                  : 'bg-emerald-100/90',
                            ].join(' ')}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Enemy Token */}
                    <div
                      style={{
                        width: `${100 / gridSize}%`,
                        height: `${100 / gridSize}%`,
                        transform: `translate3d(${enemy.x * 100}%, ${enemy.y * 100}%, 0)`,
                      }}
                      className="absolute top-0 left-0 flex items-center justify-center transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
                    >
                      <div
                        key={enemyPulse?.kind === 'damage' ? enemyPulse.id : 'e-stable'}
                        className={[
                          'relative w-[68%] h-[68%] flex items-center justify-center transition-all duration-150 motion-reduce:transition-none',
                          turn === 'enemy' ? 'scale-105' : 'scale-95 opacity-95',
                          enemyPulse?.kind === 'damage'
                            ? 'animate-[hitShake_240ms_ease-out]'
                            : '',
                        ].join(' ')}
                      >
                        {/* Enemy Shield Halo */}
                        {enemyShield !== 0 && (
                          <span
                            className={[
                              'absolute -inset-[9%] rounded-full transition-all duration-200',
                              enemyShield > 0
                                ? enemyShield >= 10
                                  ? 'ring-2 ring-sky-400/85 shadow-[0_0_14px_rgba(56,189,248,0.45)]'
                                  : 'ring-[1.5px] ring-sky-400/65 shadow-[0_0_10px_rgba(56,189,248,0.3)]'
                                : 'ring-[1.5px] ring-dashed ring-amber-400/85',
                            ].join(' ')}
                          />
                        )}

                        {enemyPulse && (
                          <span
                            key={enemyPulse.id}
                            className={[
                              'absolute -inset-[6%] rounded-full animate-[impactRing_360ms_ease-out_forwards]',
                              enemyPulse.kind === 'shield_up'
                                ? 'ring-2 ring-sky-300'
                                : enemyPulse.kind === 'attack_launch'
                                  ? 'ring-2 ring-rose-300'
                                  : enemyPulse.kind === 'shield_down'
                                    ? 'ring-2 ring-amber-400'
                                    : 'ring-2 ring-emerald-300',
                            ].join(' ')}
                          />
                        )}

                        <div
                          className={[
                            'w-[68%] h-[68%] rotate-45 rounded-[14%] bg-rose-500 flex items-center justify-center transition-all duration-150 motion-reduce:transition-none',
                            turn === 'enemy'
                              ? 'border-2 border-[#1b212b] ring-2 ring-rose-300 shadow-[0_0_16px_rgba(244,63,94,0.45)]'
                              : 'shadow-[0_0_16px_rgba(244,63,94,0.35)]',
                          ].join(' ')}
                        >
                          <span
                            className={[
                              'w-2/5 h-2/5 rounded-[18%] transition-colors duration-200',
                              enemyAttack <= 0
                                ? 'bg-slate-300/80'
                                : enemyAttack < BASE_ATTACK
                                  ? 'bg-amber-300/95'
                                  : 'bg-rose-100/90',
                            ].join(' ')}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Two Subtle Center Rotation Buttons + Floor Spin Meter */}
                {devFeatures.centerSpin && (
                  <CenterBoardButton
                    key={`center-btn-${gridSize}-${boardResetSeq}`}
                    gridSize={gridSize}
                    disabled={
                      phase !== 'player_turn' ||
                      isRolling ||
                      isBoardRotating ||
                      floorSpinsLeft <= 0 ||
                      gameResult !== null
                    }
                    isRotating={isBoardRotating}
                    spinsLeft={floorSpinsLeft}
                    maxSpins={gasConfig.floorSpins}
                    onSpinBoardAndPlayers={handleSpinBoardAndPlayers}
                    onSpinFloorOnly={handleSpinFloorOnly}
                    onFloorHoldEnd={handleFloorHoldEnd}
                  />
                )}

                {/* Game Over Overlay (Zero Text: Winner Emblem + Replay Button) */}
                {gameResult !== null && (
                  <div className="absolute inset-0 z-30 bg-[#0e1116]/72 backdrop-blur-[2px] flex flex-col items-center justify-center gap-5">
                    <div
                      className={[
                        'w-12 h-12 flex items-center justify-center',
                        gameResult === 'win'
                          ? 'rounded-full bg-emerald-500 ring-4 ring-emerald-300/60 shadow-[0_0_28px_rgba(16,185,129,0.6)]'
                          : 'rotate-45 rounded-lg bg-rose-500 ring-4 ring-rose-300/60 shadow-[0_0_28px_rgba(244,63,94,0.6)]',
                      ].join(' ')}
                    />
                    <button
                      type="button"
                      onClick={() => resetGame()}
                      aria-label="Restart"
                      className="w-12 h-12 rounded-full bg-[#1a2230] hover:bg-[#232e40] active:scale-95 ring-1 ring-white/25 text-slate-100 flex items-center justify-center shadow-lg transition-all cursor-pointer"
                    >
                      <ReplayIcon className="w-5 h-5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Side Token Trays: 8 Half-Trays when sectioned, unified during locked merge or active tank-track scroll */}
          <div className="pointer-events-none absolute inset-0">
            {ALL_SIDES.map((side) => {
              const conveyorEnabled = devFeatures.conveyors[side];
              if (conveyorEnabled && activeConveyorSide === side) {
                return (
                  <ConveyorUnifiedTrayView
                    key={`${gridSize}-conveyor-${side}`}
                    tokens={getCombinedSideTokens(halfTrays, side)}
                    pose={getUnifiedSidePose(side, gridSize)}
                    unitPct={unitPct}
                    trackProgress={conveyorProgress}
                    isInHighlightedSlot={!isRolling && highlightedSides.includes(side)}
                    isOrderFocus={!isRolling && orderFocusSide === side}
                    meter={conveyorMeters[side]}
                    maxMeter={gasConfig.conveyors[side]}
                    isHolding={holdingConveyorSide === side}
                    showConveyorBar={conveyorEnabled}
                  />
                );
              }

              const [cw, ccw] = SIDE_NEIGHBORS[side];
              const sideHasOpenCrank = (s: SideKey) =>
                devFeatures.cranks[s] && crankMeters[s] > 0;
              const isMerged =
                activeSide !== side &&
                activeSide !== cw &&
                activeSide !== ccw &&
                !sideHasOpenCrank(side) &&
                !sideHasOpenCrank(cw) &&
                !sideHasOpenCrank(ccw);

              if (isMerged) {
                return (
                  <HalfTrayView
                    key={`${gridSize}-unified-${side}`}
                    tokens={getCombinedSideTokens(halfTrays, side)}
                    pose={getUnifiedSidePose(side, gridSize)}
                    unitPct={unitPct}
                    isElevated={false}
                    isInHighlightedSlot={!isRolling && highlightedSides.includes(side)}
                    isOrderFocus={!isRolling && orderFocusSide === side}
                    meter={conveyorMeters[side]}
                    maxMeter={gasConfig.conveyors[side]}
                    segStartFrac={0}
                    segEndFrac={1}
                    isConveyorHolding={holdingConveyorSide === side}
                    showConveyorBar={conveyorEnabled}
                    canSwapTokens={canSwapTokens}
                    selectedSwapTokenId={selectedSwapTokenId}
                    hiddenTokenIds={hiddenSwapTokenIds}
                    onTokenClick={handleTokenSwapClick}
                  />
                );
              }

              const [firstSlot] = SIDE_PAIR_SLOTS[side];
              const firstCols = Math.max(
                1,
                Math.floor(halfTrays[firstSlot].tokens.length / 2)
              );

              return SIDE_PAIR_SLOTS[side].map((slot, slotPosIdx) => {
                const tray = halfTrays[slot];
                const loopIdx = activeLoopList ? activeLoopList.indexOf(slot) : -1;
                const isInActiveLoop = activeSide !== null && loopIdx !== -1;
                const pose = isInActiveLoop
                  ? sampleLoopPose(
                      gridSize,
                      splitParity,
                      activeSide,
                      loopIdx,
                      activeProgressCW
                    )
                  : restPoses[slot];
                const slotSide = getSideForSlot(slot);
                const isHighlighted =
                  !isRolling && !isInActiveLoop && highlightedSides.includes(slotSide);
                const isOrderFocus =
                  !isRolling && !isInActiveLoop && orderFocusSide === slotSide;

                const segStartFrac = slotPosIdx === 0 ? 0 : firstCols / gridSize;
                const segEndFrac = slotPosIdx === 0 ? firstCols / gridSize : 1;

                return (
                  <HalfTrayView
                    key={`${gridSize}-${tray.id}`}
                    tokens={tray.tokens}
                    pose={pose}
                    unitPct={unitPct}
                    isElevated={isInActiveLoop}
                    isInHighlightedSlot={isHighlighted}
                    isOrderFocus={isOrderFocus}
                    meter={conveyorMeters[slotSide]}
                    maxMeter={gasConfig.conveyors[slotSide]}
                    segStartFrac={segStartFrac}
                    segEndFrac={segEndFrac}
                    isConveyorHolding={holdingConveyorSide === slotSide}
                    showConveyorBar={devFeatures.conveyors[slotSide]}
                    canSwapTokens={canSwapTokens}
                    selectedSwapTokenId={selectedSwapTokenId}
                    hiddenTokenIds={hiddenSwapTokenIds}
                    onTokenClick={handleTokenSwapClick}
                  />
                );
              });
            })}
          </div>

          {/* Per-Side Hold Buttons Docked at the Outer Tip of Each Centerline Track Bar */}
          {ALL_SIDES.map((side) =>
            devFeatures.conveyors[side] ? (
              <ConveyorTrackControl
                key={`conveyor-${side}`}
                side={side}
                gridSize={gridSize}
                unitPct={unitPct}
                meter={conveyorMeters[side]}
                isHolding={holdingConveyorSide === side}
                disabled={
                  phase !== 'player_turn' ||
                  isRolling ||
                  isBoardRotating ||
                  gameResult !== null
                }
                onStartHold={handleConveyorHoldStart}
                onEndHold={handleConveyorHoldEnd}
              />
            ) : null
          )}

          {/* Falling Token + Player-to-Enemy Attack Projectile Layer */}
          <div className="pointer-events-none absolute inset-0 z-35">
            {fallingToken && (
              <div
                key={fallingToken.id}
                style={{
                  width: `${unitPct}%`,
                  height: `${unitPct}%`,
                  left: `${(fallingToken.active ? fallingToken.toStage.x : fallingToken.fromStage.x) * unitPct}%`,
                  top: `${(fallingToken.active ? fallingToken.toStage.y : fallingToken.fromStage.y) * unitPct}%`,
                  transform: `translate(-50%, -50%) scale(${fallingToken.active ? 1.05 : 1.18})`,
                }}
                className="absolute flex items-center justify-center transition-[left,top,transform] duration-[270ms] ease-[cubic-bezier(0.45,0,0.85,0.65)]"
              >
                <TokenBadge
                  token={fallingToken.token}
                  counterAngle={0}
                  isReady={false}
                  isFloating
                />
              </div>
            )}

            {flyingSwaps.map((swapItem) => (
              <div
                key={swapItem.id}
                style={{
                  width: `${unitPct}%`,
                  height: `${unitPct}%`,
                  left: `${(swapItem.active ? swapItem.toStage.x : swapItem.fromStage.x) * unitPct}%`,
                  top: `${(swapItem.active ? swapItem.toStage.y : swapItem.fromStage.y) * unitPct}%`,
                  transform: `translate(-50%, -50%) scale(${swapItem.active ? swapItem.toScale : 1.18})`,
                }}
                className="absolute flex items-center justify-center transition-[left,top,transform] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              >
                <TokenBadge
                  token={swapItem.token}
                  counterAngle={0}
                  isReady={false}
                  isFloating
                />
              </div>
            ))}

            {attackBolt && (
              <div
                key={attackBolt.id}
                style={{
                  width: `${unitPct}%`,
                  height: `${unitPct}%`,
                  left: `${(attackBolt.active ? attackBolt.toStage.x : attackBolt.fromStage.x) * unitPct}%`,
                  top: `${(attackBolt.active ? attackBolt.toStage.y : attackBolt.fromStage.y) * unitPct}%`,
                  transform: `translate(-50%, -50%) rotate(${attackBolt.angleDeg + 135}deg) scale(${attackBolt.damage >= BASE_ATTACK ? 1.22 : 0.96})`,
                }}
                className="absolute flex items-center justify-center transition-[left,top] duration-[210ms] ease-out"
              >
                <div
                  className={[
                    'w-[82%] h-[82%] rounded-full ring-2 flex items-center justify-center',
                    attackBolt.owner === 'player'
                      ? 'bg-emerald-400/25 ring-emerald-300 shadow-[0_0_24px_rgba(52,211,153,0.75)] text-emerald-200'
                      : 'bg-rose-400/25 ring-rose-300 shadow-[0_0_24px_rgba(251,113,133,0.75)] text-rose-200',
                  ].join(' ')}
                >
                  <AttackIcon className="w-[72%] h-[72%]" />
                </div>
              </div>
            )}

            {weakenedFlashes.map((flash) => (
              <div
                key={flash.id}
                style={{
                  left: `${flash.stagePos.x * unitPct}%`,
                  top: `${flash.stagePos.y * unitPct}%`,
                }}
                className="absolute animate-[weakenedFlash_850ms_ease-out_forwards] motion-reduce:animate-none"
              >
                <span
                  className={[
                    'drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)] whitespace-nowrap',
                    flash.size === 'lg'
                      ? 'text-sm sm:text-base font-black tabular-nums tracking-tight'
                      : 'text-[11px] sm:text-xs font-extrabold uppercase tracking-wider',
                    flash.tone === 'restore'
                      ? 'text-violet-300'
                      : flash.tone === 'shred' || flash.tone === 'shield_damage'
                        ? 'text-sky-300'
                        : flash.tone === 'damage'
                          ? 'text-rose-400'
                          : flash.tone === 'neutral'
                            ? 'text-slate-300'
                            : 'text-amber-300',
                  ].join(' ')}
                >
                  {flash.text}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Right Crank */}
        <div className="col-start-3 row-start-2 z-40">
          {devFeatures.cranks.right ? (
            <SideCrank
              side="right"
              knobAngle={knobAngles.right}
              exactMeter={getExactMeterForSide('right')}
              maxMeter={gasConfig.cranks.right}
              isOddGrid={gridSize % 2 === 1}
              isActive={activeCranks.includes('right')}
              isLocked={isSideLocked('right')}
              isRolling={isRolling}
              isDragging={draggingSide === 'right'}
              isSettling={settlingSide === 'right'}
              crankRef={crankRefs.right}
              onPointerDown={handleCrankPointerDown('right')}
              onWheel={handleCrankWheel('right')}
            />
          ) : (
            <div className="w-12 h-12 pointer-events-none invisible" aria-hidden="true" />
          )}
        </div>

        {/* Bottom-Left Corner: Player HP, Shield & Attack Gauge */}
        <div className="col-start-1 row-start-3 z-40">
          <PlayerStatusCorner hp={playerHp} shield={playerShield} attack={playerAttack} />
        </div>

        {/* Bottom Crank */}
        <div className="col-start-2 row-start-3 z-40">
          {devFeatures.cranks.bottom ? (
            <SideCrank
              side="bottom"
              knobAngle={knobAngles.bottom}
              exactMeter={getExactMeterForSide('bottom')}
              maxMeter={gasConfig.cranks.bottom}
              isOddGrid={gridSize % 2 === 1}
              isActive={activeCranks.includes('bottom')}
              isLocked={isSideLocked('bottom')}
              isRolling={isRolling}
              isDragging={draggingSide === 'bottom'}
              isSettling={settlingSide === 'bottom'}
              crankRef={crankRefs.bottom}
              onPointerDown={handleCrankPointerDown('bottom')}
              onWheel={handleCrankWheel('bottom')}
            />
          ) : (
            <div className="w-12 h-12 pointer-events-none invisible" aria-hidden="true" />
          )}
        </div>

        {/* Bottom-Right Corner: Token Swap Meter + Dev Console Button */}
        <div className="col-start-3 row-start-3 z-40 relative">
          {devFeatures.tokenSwap && (
            <div className="absolute right-[calc(100%+8px)] top-0">
              <TokenSwapMeter
                swapsLeft={swapsLeft}
                maxSwaps={gasConfig.swaps}
                hasSelection={selectedSwapTokenId !== null}
              />
            </div>
          )}
          <DevConsoleCorner
            features={devFeatures}
            isOpen={devConsoleOpen}
            onToggleOpen={() => setDevConsoleOpen((prev) => !prev)}
          />
        </div>
      </div>

      {devConsoleOpen && (
        <DevConsoleModal
          features={devFeatures}
          playerHp={playerHp}
          enemyHp={enemyHp}
          playerAttack={playerAttack}
          enemyAttack={enemyAttack}
          tokenTuning={tokenTuning}
          gasConfig={gasConfig}
          crankMeters={crankMeters}
          conveyorMeters={conveyorMeters}
          floorSpinsLeft={floorSpinsLeft}
          swapsLeft={swapsLeft}
          onAdjustHp={adjustCombatantHp}
          onAdjustAttack={adjustCombatantAttack}
          onAdjustTokenTuning={adjustTokenTuning}
          onAdjustSideGas={adjustSideGas}
          onAdjustLimitGas={adjustLimitGas}
          onToggleSimple={toggleSimpleDevFeature}
          onToggleSideFeature={toggleSideDevFeature}
          onToggleGroupAll={toggleGroupAllDevFeature}
          onSetAll={setAllDevFeatures}
          onResetGame={() => resetGame()}
          onClose={() => setDevConsoleOpen(false)}
        />
      )}
    </main>
  );
}
