// Complete terminal roguelike engine, generated as an in-memory file map.
// Inner sources deliberately avoid template literals so they can be embedded
// verbatim with String.raw without escaping hazards.
export function gameFiles() {
  return {
    'src/rng.mjs': String.raw`// Seeded deterministic random number generation (mulberry32).
// The same seed always produces the same sequence, which makes dungeon
// generation, combat and whole games reproducible and easy to test.

export function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  const text = String(seed === undefined || seed === null ? 'roguelike' : seed);
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0x5bd1e995);
  hash ^= hash >>> 15;
  return hash >>> 0;
}

export function createRng(seed) {
  let state = hashSeed(seed);
  if (state === 0) state = 0x9e3779b9;

  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function int(min, max) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi < lo) throw new RangeError('int: max must be >= min');
    return lo + Math.floor(next() * (hi - lo + 1));
  }

  function range(min, max) {
    if (!(max > min)) throw new RangeError('range: max must be > min');
    return min + next() * (max - min);
  }

  function chance(probability) {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return next() < probability;
  }

  function pick(items) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new RangeError('pick: items must be a non-empty array');
    }
    return items[Math.floor(next() * items.length)];
  }

  function shuffle(items) {
    const copy = Array.from(items);
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function weightedPick(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new RangeError('weightedPick: entries must be non-empty');
    }
    let total = 0;
    for (const entry of entries) {
      if (!(entry.weight > 0)) throw new RangeError('weightedPick: weights must be positive');
      total += entry.weight;
    }
    let roll = next() * total;
    for (const entry of entries) {
      roll -= entry.weight;
      if (roll < 0) return entry.value;
    }
    return entries[entries.length - 1].value;
  }

  function dice(count, sides) {
    if (count < 1 || sides < 2) throw new RangeError('dice: need count >= 1 and sides >= 2');
    let total = 0;
    for (let i = 0; i < count; i += 1) total += int(1, sides);
    return total;
  }

  function getState() {
    return state >>> 0;
  }

  function setState(saved) {
    const value = Number(saved);
    if (!Number.isFinite(value)) throw new TypeError('setState: state must be a number');
    state = Math.floor(value) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    return state;
  }

  function fork(label) {
    return createRng(hashSeed(String(state) + ':' + String(label)));
  }

  return {
    seed: seed === undefined ? 'roguelike' : seed,
    next, int, range, chance, pick, shuffle, weightedPick, dice,
    getState, setState, fork,
    save: getState,
    restore: setState,
  };
}

export default createRng;
`,
    'src/map.mjs': String.raw`// Dungeon generation: rectangular rooms joined by L-shaped corridors.
// Every room centre is connected to the previous room, so the whole
// dungeon is guaranteed reachable from the player spawn point.
import { createRng } from './rng.mjs';

export const TILE = Object.freeze({
  WALL: '#',
  FLOOR: '.',
  STAIRS_DOWN: '>',
  STAIRS_UP: '<',
});

export function roomCenter(room) {
  return {
    x: Math.floor(room.x + room.width / 2),
    y: Math.floor(room.y + room.height / 2),
  };
}

export function roomsOverlap(a, b, padding) {
  const pad = padding === undefined ? 1 : padding;
  return (
    a.x - pad < b.x + b.width &&
    a.x + a.width + pad > b.x &&
    a.y - pad < b.y + b.height &&
    a.y + a.height + pad > b.y
  );
}

export function createEmptyMap(width, height) {
  if (width < 10 || height < 8) throw new RangeError('map must be at least 10x8');
  const tiles = [];
  for (let y = 0; y < height; y += 1) {
    tiles.push(new Array(width).fill(TILE.WALL));
  }
  return { width, height, tiles, rooms: [], stairsDown: null, stairsUp: null };
}

export function inBounds(map, x, y) {
  return x >= 0 && y >= 0 && x < map.width && y < map.height;
}

export function tileAt(map, x, y) {
  if (!inBounds(map, x, y)) return TILE.WALL;
  return map.tiles[y][x];
}

export function setTile(map, x, y, tile) {
  if (!inBounds(map, x, y)) return false;
  map.tiles[y][x] = tile;
  return true;
}

export function isWalkable(map, x, y) {
  const tile = tileAt(map, x, y);
  return tile === TILE.FLOOR || tile === TILE.STAIRS_DOWN || tile === TILE.STAIRS_UP;
}

export function isWall(map, x, y) {
  return tileAt(map, x, y) === TILE.WALL;
}

export function carveRoom(map, room) {
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) {
      setTile(map, x, y, TILE.FLOOR);
    }
  }
  map.rooms.push(room);
  return room;
}

function carveHorizontal(map, x1, x2, y) {
  const step = x1 <= x2 ? 1 : -1;
  for (let x = x1; x !== x2 + step; x += step) setTile(map, x, y, TILE.FLOOR);
}

function carveVertical(map, y1, y2, x) {
  const step = y1 <= y2 ? 1 : -1;
  for (let y = y1; y !== y2 + step; y += step) setTile(map, x, y, TILE.FLOOR);
}

export function carveCorridor(map, from, to, rng) {
  const horizontalFirst = rng ? rng.chance(0.5) : true;
  if (horizontalFirst) {
    carveHorizontal(map, from.x, to.x, from.y);
    carveVertical(map, from.y, to.y, to.x);
  } else {
    carveVertical(map, from.y, to.y, from.x);
    carveHorizontal(map, from.x, to.x, to.y);
  }
}

export function floorTiles(map) {
  const floors = [];
  for (let y = 0; y < map.height; y += 1) {
    for (let x = 0; x < map.width; x += 1) {
      if (isWalkable(map, x, y)) floors.push({ x, y });
    }
  }
  return floors;
}

export function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

export function randomFloorTile(map, rng, options) {
  const opts = options || {};
  const floors = floorTiles(map).filter((tile) => {
    if (opts.avoid && opts.avoid.some((p) => p.x === tile.x && p.y === tile.y)) return false;
    if (opts.minDistanceFrom && manhattan(tile, opts.minDistanceFrom) < (opts.minDistance || 0)) return false;
    return true;
  });
  if (floors.length === 0) return null;
  return rng.pick(floors);
}

export function findSpawnPoints(map, rng, monsterCount, itemCount) {
  const playerSpawn = roomCenter(map.rooms[0]);
  const used = [playerSpawn, map.stairsDown, map.stairsUp].filter(Boolean);
  const monsterSpawns = [];
  for (let i = 0; i < monsterCount; i += 1) {
    const spot = randomFloorTile(map, rng, {
      avoid: used, minDistanceFrom: playerSpawn, minDistance: 6,
    }) || randomFloorTile(map, rng, { avoid: used });
    if (!spot) break;
    monsterSpawns.push(spot);
    used.push(spot);
  }
  const itemSpawns = [];
  for (let i = 0; i < itemCount; i += 1) {
    const spot = randomFloorTile(map, rng, { avoid: used });
    if (!spot) break;
    itemSpawns.push(spot);
    used.push(spot);
  }
  return { playerSpawn, monsterSpawns, itemSpawns };
}

export function neighbors(map, x, y) {
  const dirs = [{ dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 }];
  const result = [];
  for (const dir of dirs) {
    const nx = x + dir.dx;
    const ny = y + dir.dy;
    if (isWalkable(map, nx, ny)) result.push({ x: nx, y: ny, dx: dir.dx, dy: dir.dy });
  }
  return result;
}

export function hasLineOfSight(map, from, to) {
  let x = from.x;
  let y = from.y;
  const dx = Math.abs(to.x - x);
  const dy = Math.abs(to.y - y);
  const stepX = x < to.x ? 1 : -1;
  const stepY = y < to.y ? 1 : -1;
  let error = dx - dy;
  while (x !== to.x || y !== to.y) {
    const doubled = error * 2;
    if (doubled > -dy) { error -= dy; x += stepX; }
    if (doubled < dx) { error += dx; y += stepY; }
    if ((x !== to.x || y !== to.y) && isWall(map, x, y)) return false;
  }
  return true;
}

export function reachableTiles(map, start) {
  const seen = new Set();
  const queue = [start];
  seen.add(start.x + ',' + start.y);
  while (queue.length > 0) {
    const current = queue.shift();
    for (const next of neighbors(map, current.x, current.y)) {
      const key = next.x + ',' + next.y;
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(next);
      }
    }
  }
  return seen;
}

export function generateMap(rngOrSeed, options) {
  const rng = rngOrSeed && typeof rngOrSeed.next === 'function'
    ? rngOrSeed : createRng(rngOrSeed);
  const opts = options || {};
  const width = opts.width || 48;
  const height = opts.height || 24;
  const maxRooms = opts.maxRooms || 10;
  const attempts = opts.roomAttempts || 80;
  const map = createEmptyMap(width, height);

  for (let attempt = 0; attempt < attempts && map.rooms.length < maxRooms; attempt += 1) {
    const roomWidth = rng.int(4, 9);
    const roomHeight = rng.int(3, 6);
    const room = {
      x: rng.int(1, width - roomWidth - 2),
      y: rng.int(1, height - roomHeight - 2),
      width: roomWidth,
      height: roomHeight,
    };
    if (map.rooms.some((other) => roomsOverlap(room, other, 1))) continue;
    if (map.rooms.length > 0) {
      const previous = roomCenter(map.rooms[map.rooms.length - 1]);
      carveRoom(map, room);
      carveCorridor(map, previous, roomCenter(room), rng);
    } else {
      carveRoom(map, room);
    }
  }
  if (map.rooms.length === 0) {
    carveRoom(map, { x: 2, y: 2, width: 6, height: 4 });
  }
  const first = roomCenter(map.rooms[0]);
  const last = roomCenter(map.rooms[map.rooms.length - 1]);
  map.stairsUp = { x: first.x, y: first.y };
  map.stairsDown = map.rooms.length > 1 ? { x: last.x, y: last.y } : { x: first.x + 2, y: first.y };
  setTile(map, map.stairsUp.x, map.stairsUp.y, TILE.STAIRS_UP);
  setTile(map, map.stairsDown.x, map.stairsDown.y, TILE.STAIRS_DOWN);
  return map;
}

export function serializeMap(map) {
  return {
    width: map.width,
    height: map.height,
    rows: map.tiles.map((row) => row.join('')),
    rooms: map.rooms,
    stairsDown: map.stairsDown,
    stairsUp: map.stairsUp,
  };
}

export function deserializeMap(data) {
  if (!data || !Array.isArray(data.rows)) throw new TypeError('deserializeMap: bad data');
  return {
    width: data.width,
    height: data.height,
    tiles: data.rows.map((row) => row.split('')),
    rooms: data.rooms || [],
    stairsDown: data.stairsDown || null,
    stairsUp: data.stairsUp || null,
  };
}

export function renderMap(map, marks) {
  const overlay = new Map();
  for (const mark of marks || []) overlay.set(mark.x + ',' + mark.y, mark.char);
  const lines = [];
  for (let y = 0; y < map.height; y += 1) {
    let line = '';
    for (let x = 0; x < map.width; x += 1) {
      line += overlay.get(x + ',' + y) || map.tiles[y][x];
    }
    lines.push(line);
  }
  return lines.join('\n');
}
`,
    'src/entities.mjs': String.raw`// Player, monsters, combat, experience and inventory.
// Entities are plain objects so a whole game serialises to JSON cleanly.

let nextId = 1;
function freshId(prefix) {
  const id = prefix + '-' + nextId;
  nextId += 1;
  return id;
}

export const ITEM_TYPES = Object.freeze({
  potion: { kind: 'potion', name: 'healing potion', char: '!', heal: 12, value: 25 },
  greaterPotion: { kind: 'greaterPotion', name: 'greater healing potion', char: '!', heal: 25, value: 60 },
  sword: { kind: 'sword', name: 'short sword', char: '/', attackBonus: 3, value: 80 },
  axe: { kind: 'axe', name: 'battle axe', char: '/', attackBonus: 5, value: 140 },
  armor: { kind: 'armor', name: 'leather armor', char: '[', defenseBonus: 2, value: 90 },
  shield: { kind: 'shield', name: 'wooden shield', char: '[', defenseBonus: 1, value: 50 },
  gold: { kind: 'gold', name: 'pile of gold', char: '$', value: 30 },
  scroll: { kind: 'scroll', name: 'scroll of fire', char: '?', damage: 10, value: 70 },
});

export const MONSTER_TYPES = Object.freeze({
  rat: { kind: 'rat', name: 'cave rat', char: 'r', maxHp: 6, attack: 3, defense: 0, xp: 10, speed: 1 },
  goblin: { kind: 'goblin', name: 'goblin', char: 'g', maxHp: 12, attack: 5, defense: 1, xp: 25, speed: 1 },
  orc: { kind: 'orc', name: 'orc brute', char: 'o', maxHp: 22, attack: 8, defense: 2, xp: 50, speed: 1 },
  skeleton: { kind: 'skeleton', name: 'skeleton', char: 's', maxHp: 16, attack: 7, defense: 1, xp: 40, speed: 1 },
  troll: { kind: 'troll', name: 'cave troll', char: 'T', maxHp: 40, attack: 12, defense: 3, xp: 120, speed: 1 },
  bat: { kind: 'bat', name: 'vampire bat', char: 'b', maxHp: 8, attack: 4, defense: 0, xp: 15, speed: 1 },
});

export function createItem(kind, x, y) {
  const spec = ITEM_TYPES[kind];
  if (!spec) throw new RangeError('unknown item kind: ' + kind);
  return {
    id: freshId('item'),
    kind: spec.kind,
    name: spec.name,
    char: spec.char,
    heal: spec.heal || 0,
    damage: spec.damage || 0,
    attackBonus: spec.attackBonus || 0,
    defenseBonus: spec.defenseBonus || 0,
    value: spec.value || 0,
    x: x === undefined ? null : x,
    y: y === undefined ? null : y,
  };
}

export function createPlayer(name, x, y) {
  const player = {
    id: 'player',
    kind: 'player',
    name: name || 'Hero',
    char: '@',
    x: x || 0,
    y: y || 0,
    level: 1,
    xp: 0,
    maxHp: 30,
    hp: 30,
    attack: 7,
    defense: 2,
    gold: 0,
    inventory: [],
    weapon: null,
    armor: null,
  };
  addItem(player, createItem('potion'));
  addItem(player, createItem('potion'));
  return player;
}

export function createMonster(kind, x, y, depth) {
  const spec = MONSTER_TYPES[kind];
  if (!spec) throw new RangeError('unknown monster kind: ' + kind);
  const scale = 1 + Math.max(0, (depth || 1) - 1) * 0.25;
  const maxHp = Math.round(spec.maxHp * scale);
  return {
    id: freshId(kind),
    kind: spec.kind,
    name: spec.name,
    char: spec.char,
    x: x || 0,
    y: y || 0,
    level: depth || 1,
    maxHp,
    hp: maxHp,
    attack: Math.round(spec.attack * scale),
    defense: spec.defense,
    xp: Math.round(spec.xp * scale),
    speed: spec.speed,
    inventory: [],
  };
}

export function randomMonsterKind(rng, depth) {
  const level = depth || 1;
  const entries = [
    { value: 'rat', weight: 30 },
    { value: 'bat', weight: 20 },
    { value: 'goblin', weight: 30 },
    { value: 'skeleton', weight: level >= 2 ? 20 : 8 },
    { value: 'orc', weight: level >= 2 ? 18 : 5 },
    { value: 'troll', weight: level >= 3 ? 8 : 1 },
  ];
  return rng.weightedPick(entries);
}

export function isAlive(entity) {
  return Boolean(entity) && entity.hp > 0;
}

export function effectiveAttack(entity) {
  let total = entity.attack || 0;
  if (entity.weapon) total += entity.weapon.attackBonus || 0;
  return total;
}

export function effectiveDefense(entity) {
  let total = entity.defense || 0;
  if (entity.armor) total += entity.armor.defenseBonus || 0;
  return total;
}

export function takeDamage(entity, amount) {
  const dealt = Math.max(0, Math.floor(amount));
  entity.hp = Math.max(0, entity.hp - dealt);
  return { dealt, killed: entity.hp <= 0, hp: entity.hp };
}

export function heal(entity, amount) {
  if (!isAlive(entity)) return { healed: 0, hp: entity.hp };
  const before = entity.hp;
  entity.hp = Math.min(entity.maxHp, entity.hp + Math.max(0, Math.floor(amount)));
  return { healed: entity.hp - before, hp: entity.hp };
}

// One swing. 10% miss, 10% critical (double), otherwise attack minus
// defense plus a small random spread, always at least 1 on a hit.
export function attack(attacker, defender, rng) {
  if (!isAlive(attacker)) return { hit: false, damage: 0, killed: false, reason: 'attacker-dead' };
  if (!isAlive(defender)) return { hit: false, damage: 0, killed: true, reason: 'defender-dead' };
  const roll = rng ? rng.next() : Math.random();
  if (roll < 0.1) {
    return { hit: false, critical: false, damage: 0, killed: false, defenderHp: defender.hp };
  }
  const critical = roll > 0.9;
  const spread = rng ? rng.int(0, 3) : Math.floor(Math.random() * 4);
  let damage = effectiveAttack(attacker) - effectiveDefense(defender) + spread;
  if (critical) damage *= 2;
  damage = Math.max(1, damage);
  const result = takeDamage(defender, damage);
  return {
    hit: true,
    critical,
    damage: result.dealt,
    killed: result.killed,
    defenderHp: defender.hp,
    xp: result.killed ? (defender.xp || 0) : 0,
  };
}

export function xpForLevel(level) {
  if (level <= 1) return 0;
  return Math.floor(50 * Math.pow(level - 1, 1.6));
}

export function xpToNextLevel(player) {
  return Math.max(0, xpForLevel(player.level + 1) - player.xp);
}

export function gainXp(player, amount) {
  const gained = Math.max(0, Math.floor(amount));
  player.xp += gained;
  let levelsGained = 0;
  while (player.xp >= xpForLevel(player.level + 1)) {
    player.level += 1;
    levelsGained += 1;
    player.maxHp += 6;
    player.attack += 1;
    if (player.level % 2 === 0) player.defense += 1;
    player.hp = player.maxHp;
  }
  return { gained, levelsGained, level: player.level, xp: player.xp };
}

export function addItem(player, item) {
  if (item.kind === 'gold') {
    player.gold += item.value;
    return { added: false, gold: player.gold, item };
  }
  player.inventory.push(item);
  return { added: true, gold: player.gold, item };
}

export function findItem(player, ref) {
  if (typeof ref === 'number') return player.inventory[ref] || null;
  return player.inventory.find((item) => item.id === ref || item.kind === ref || item.name === ref) || null;
}

export function removeItem(player, ref) {
  const item = findItem(player, ref);
  if (!item) return null;
  player.inventory = player.inventory.filter((entry) => entry.id !== item.id);
  if (player.weapon && player.weapon.id === item.id) player.weapon = null;
  if (player.armor && player.armor.id === item.id) player.armor = null;
  return item;
}

export function equipItem(player, ref) {
  const item = findItem(player, ref);
  if (!item) return { ok: false, reason: 'not-found' };
  if (item.attackBonus > 0) {
    player.weapon = item;
    return { ok: true, slot: 'weapon', item };
  }
  if (item.defenseBonus > 0) {
    player.armor = item;
    return { ok: true, slot: 'armor', item };
  }
  return { ok: false, reason: 'not-equippable', item };
}

// Use a consumable by index, id, kind or name. Potions heal, scrolls
// report their damage so the game layer can apply it to a target.
export function useItem(player, ref) {
  const item = findItem(player, ref);
  if (!item) return { ok: false, reason: 'not-found' };
  if (item.heal > 0) {
    if (player.hp >= player.maxHp) return { ok: false, reason: 'full-hp', item };
    const result = heal(player, item.heal);
    removeItem(player, item.id);
    return { ok: true, item, healed: result.healed, hp: player.hp };
  }
  if (item.damage > 0) {
    removeItem(player, item.id);
    return { ok: true, item, damage: item.damage };
  }
  if (item.attackBonus > 0 || item.defenseBonus > 0) {
    const equipped = equipItem(player, item.id);
    return { ok: equipped.ok, item, slot: equipped.slot, reason: equipped.reason };
  }
  return { ok: false, reason: 'not-usable', item };
}

export function describeEntity(entity) {
  return entity.name + ' (HP ' + entity.hp + '/' + entity.maxHp +
    ', ATK ' + effectiveAttack(entity) + ', DEF ' + effectiveDefense(entity) + ')';
}

export function describeInventory(player) {
  if (player.inventory.length === 0) return 'Inventory is empty. Gold: ' + player.gold;
  const lines = player.inventory.map((item, index) => {
    let suffix = '';
    if (player.weapon && player.weapon.id === item.id) suffix = ' [equipped weapon]';
    if (player.armor && player.armor.id === item.id) suffix = ' [equipped armor]';
    return '  ' + (index + 1) + '. ' + item.name + suffix;
  });
  return 'Inventory (gold: ' + player.gold + '):\n' + lines.join('\n');
}
`,
    'src/game.mjs': String.raw`// Turn loop and whole-game state. createGame builds a dungeon from a
// seed, movePlayer advances one turn, monsters then act, and the game
// is won by reaching the stairs down (>) or lost when the player dies.
import { createRng } from './rng.mjs';
import {
  generateMap, findSpawnPoints, isWalkable, tileAt, TILE,
  serializeMap, deserializeMap, renderMap, manhattan, hasLineOfSight,
} from './map.mjs';
import {
  createPlayer, createMonster, createItem, randomMonsterKind,
  attack, gainXp, addItem, useItem, isAlive, describeEntity,
} from './entities.mjs';

export const DIRECTIONS = Object.freeze({
  north: { dx: 0, dy: -1 }, up: { dx: 0, dy: -1 }, w: { dx: 0, dy: -1 }, k: { dx: 0, dy: -1 },
  south: { dx: 0, dy: 1 }, down: { dx: 0, dy: 1 }, s: { dx: 0, dy: 1 }, j: { dx: 0, dy: 1 },
  west: { dx: -1, dy: 0 }, left: { dx: -1, dy: 0 }, a: { dx: -1, dy: 0 }, h: { dx: -1, dy: 0 },
  east: { dx: 1, dy: 0 }, right: { dx: 1, dy: 0 }, d: { dx: 1, dy: 0 }, l: { dx: 1, dy: 0 },
});

const LOOT_KINDS = ['potion', 'potion', 'greaterPotion', 'sword', 'axe', 'armor', 'shield', 'gold', 'gold', 'scroll'];

export function createGame(seed, options) {
  const opts = options || {};
  const actualSeed = seed === undefined ? 'roguelike' : seed;
  const rng = createRng(actualSeed);
  const depth = opts.depth || 1;
  const map = generateMap(rng, {
    width: opts.width || 48,
    height: opts.height || 24,
    maxRooms: opts.maxRooms || 10,
  });
  const monsterCount = opts.monsterCount === undefined ? 8 : opts.monsterCount;
  const itemCount = opts.itemCount === undefined ? 6 : opts.itemCount;
  const spawns = findSpawnPoints(map, rng, monsterCount, itemCount);
  const player = createPlayer(opts.name || 'Hero', spawns.playerSpawn.x, spawns.playerSpawn.y);
  const monsters = spawns.monsterSpawns.map((spot) =>
    createMonster(randomMonsterKind(rng, depth), spot.x, spot.y, depth));
  const groundItems = spawns.itemSpawns.map((spot) =>
    createItem(rng.pick(LOOT_KINDS), spot.x, spot.y));
  const game = {
    seed: actualSeed,
    depth,
    rng,
    map,
    player,
    monsters,
    groundItems,
    turn: 0,
    kills: 0,
    status: 'playing',
    log: [],
  };
  addLog(game, 'You enter the dungeon. Find the stairs down (>).');
  addLog(game, monsters.length + ' monsters lurk in the dark.');
  return game;
}

export function addLog(game, message) {
  game.log.push(message);
  if (game.log.length > 100) game.log = game.log.slice(-100);
  return message;
}

export function isOver(game) {
  return game.status !== 'playing';
}

export function monsterAt(game, x, y) {
  return game.monsters.find((m) => isAlive(m) && m.x === x && m.y === y) || null;
}

export function itemsAt(game, x, y) {
  return game.groundItems.filter((item) => item.x === x && item.y === y);
}

export function resolveDirection(dir) {
  if (dir && typeof dir === 'object' && Number.isFinite(dir.dx) && Number.isFinite(dir.dy)) {
    return { dx: Math.sign(dir.dx), dy: Math.sign(dir.dy) };
  }
  const found = DIRECTIONS[String(dir || '').toLowerCase()];
  return found ? { dx: found.dx, dy: found.dy } : null;
}

function pickupAtPlayer(game, events) {
  const here = itemsAt(game, game.player.x, game.player.y);
  for (const item of here) {
    game.groundItems = game.groundItems.filter((entry) => entry.id !== item.id);
    const result = addItem(game.player, item);
    if (item.kind === 'gold') {
      events.push('You pick up ' + item.value + ' gold (total ' + result.gold + ').');
    } else {
      events.push('You pick up a ' + item.name + '.');
    }
    addLog(game, events[events.length - 1]);
  }
}

function checkEnd(game, events) {
  if (!isAlive(game.player)) {
    game.status = 'lost';
    events.push('You die on turn ' + game.turn + '. Game over.');
    addLog(game, events[events.length - 1]);
    return true;
  }
  if (tileAt(game.map, game.player.x, game.player.y) === TILE.STAIRS_DOWN) {
    game.status = 'won';
    events.push('You descend the stairs and escape the dungeon. You win!');
    addLog(game, events[events.length - 1]);
    return true;
  }
  return false;
}

export function monsterTurn(game) {
  const events = [];
  if (isOver(game)) return events;
  for (const monster of game.monsters) {
    if (!isAlive(monster) || !isAlive(game.player)) continue;
    const distance = manhattan(monster, game.player);
    if (distance === 1) {
      const result = attack(monster, game.player, game.rng);
      const message = result.hit
        ? 'The ' + monster.name + ' hits you for ' + result.damage + ' damage.'
        : 'The ' + monster.name + ' misses you.';
      events.push(message);
      addLog(game, message);
      continue;
    }
    const seesPlayer = distance <= 8 && hasLineOfSight(game.map, monster, game.player);
    let step = null;
    if (seesPlayer) {
      const options = [
        { dx: Math.sign(game.player.x - monster.x), dy: 0 },
        { dx: 0, dy: Math.sign(game.player.y - monster.y) },
      ].filter((d) => d.dx !== 0 || d.dy !== 0);
      options.sort((a, b) => {
        const da = manhattan({ x: monster.x + a.dx, y: monster.y + a.dy }, game.player);
        const db = manhattan({ x: monster.x + b.dx, y: monster.y + b.dy }, game.player);
        return da - db;
      });
      step = options.find((d) => {
        const nx = monster.x + d.dx;
        const ny = monster.y + d.dy;
        return isWalkable(game.map, nx, ny) && !monsterAt(game, nx, ny) &&
          !(game.player.x === nx && game.player.y === ny);
      }) || null;
    } else if (game.rng.chance(0.3)) {
      const wander = game.rng.pick([
        { dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 },
      ]);
      const nx = monster.x + wander.dx;
      const ny = monster.y + wander.dy;
      if (isWalkable(game.map, nx, ny) && !monsterAt(game, nx, ny) &&
          !(game.player.x === nx && game.player.y === ny)) {
        step = wander;
      }
    }
    if (step) {
      monster.x += step.dx;
      monster.y += step.dy;
    }
  }
  game.monsters = game.monsters.filter((monster) => isAlive(monster));
  if (!isAlive(game.player) && game.status === 'playing') checkEnd(game, events);
  return events;
}

// Move (or attack) in a direction: a name like 'north', a key like 'w',
// or an {dx, dy} object. Bumping a wall does not consume a turn.
export function movePlayer(game, dir) {
  const events = [];
  if (isOver(game)) return { ok: false, reason: 'game-over', events };
  const step = resolveDirection(dir);
  if (!step || (step.dx === 0 && step.dy === 0)) {
    return { ok: false, reason: 'bad-direction', events };
  }
  const nx = game.player.x + step.dx;
  const ny = game.player.y + step.dy;
  const target = monsterAt(game, nx, ny);
  if (target) {
    game.turn += 1;
    const result = attack(game.player, target, game.rng);
    if (!result.hit) {
      events.push('You swing at the ' + target.name + ' and miss.');
    } else if (result.killed) {
      game.kills += 1;
      events.push('You slay the ' + target.name + ' (+' + result.xp + ' XP).');
      const levelResult = gainXp(game.player, result.xp);
      if (levelResult.levelsGained > 0) {
        events.push('You reach level ' + game.player.level + '! HP restored.');
      }
      game.monsters = game.monsters.filter((monster) => monster.id !== target.id);
    } else {
      events.push('You hit the ' + target.name + ' for ' + result.damage +
        ' damage' + (result.critical ? ' (critical!)' : '') + '.');
    }
    for (const event of events) addLog(game, event);
    if (!checkEnd(game, events)) events.push(...monsterTurn(game));
    return { ok: true, attacked: true, events };
  }
  if (!isWalkable(game.map, nx, ny)) {
    events.push('A wall blocks your way.');
    return { ok: false, reason: 'blocked', events };
  }
  game.turn += 1;
  game.player.x = nx;
  game.player.y = ny;
  pickupAtPlayer(game, events);
  if (!checkEnd(game, events)) events.push(...monsterTurn(game));
  return { ok: true, moved: true, events };
}

export function waitTurn(game) {
  if (isOver(game)) return { ok: false, reason: 'game-over', events: [] };
  game.turn += 1;
  const events = ['You wait a turn.'];
  addLog(game, events[0]);
  events.push(...monsterTurn(game));
  return { ok: true, events };
}

export function playerUseItem(game, ref) {
  if (isOver(game)) return { ok: false, reason: 'game-over', events: [] };
  const result = useItem(game.player, ref === undefined ? 'potion' : ref);
  const events = [];
  if (!result.ok) {
    events.push('Cannot use that (' + result.reason + ').');
    return { ok: false, reason: result.reason, events };
  }
  game.turn += 1;
  if (result.healed !== undefined) {
    events.push('You drink a ' + result.item.name + ' and heal ' + result.healed + ' HP.');
  } else if (result.damage !== undefined) {
    const nearest = game.monsters
      .filter((monster) => isAlive(monster))
      .sort((a, b) => manhattan(a, game.player) - manhattan(b, game.player))[0];
    if (nearest && manhattan(nearest, game.player) <= 5) {
      nearest.hp = Math.max(0, nearest.hp - result.damage);
      events.push('Flames engulf the ' + nearest.name + ' for ' + result.damage + ' damage.');
      if (!isAlive(nearest)) {
        game.kills += 1;
        gainXp(game.player, nearest.xp);
        game.monsters = game.monsters.filter((monster) => monster.id !== nearest.id);
        events.push('The ' + nearest.name + ' burns to ash (+' + nearest.xp + ' XP).');
      }
    } else {
      events.push('The scroll fizzles with no monster in range.');
    }
  } else {
    events.push('You equip the ' + result.item.name + '.');
  }
  for (const event of events) addLog(game, event);
  if (!checkEnd(game, events)) events.push(...monsterTurn(game));
  return { ok: true, events };
}

export function renderGame(game) {
  const marks = [];
  for (const item of game.groundItems) marks.push({ x: item.x, y: item.y, char: item.char });
  for (const monster of game.monsters) {
    if (isAlive(monster)) marks.push({ x: monster.x, y: monster.y, char: monster.char });
  }
  marks.push({ x: game.player.x, y: game.player.y, char: '@' });
  const header = describeEntity(game.player) + '  Level ' + game.player.level +
    '  XP ' + game.player.xp + '  Gold ' + game.player.gold +
    '  Turn ' + game.turn + '  Kills ' + game.kills + '  Status ' + game.status;
  const recent = game.log.slice(-4).join('\n');
  return header + '\n' + renderMap(game.map, marks) + (recent ? '\n' + recent : '');
}

export function saveGame(game) {
  return JSON.stringify({
    version: 1,
    seed: game.seed,
    depth: game.depth,
    rngState: game.rng.getState(),
    map: serializeMap(game.map),
    player: game.player,
    monsters: game.monsters,
    groundItems: game.groundItems,
    turn: game.turn,
    kills: game.kills,
    status: game.status,
    log: game.log,
  });
}

export function loadGame(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  if (!data || data.version !== 1 || !data.player || !data.map) {
    throw new TypeError('loadGame: not a version 1 save');
  }
  const rng = createRng(data.seed);
  rng.setState(data.rngState);
  return {
    seed: data.seed,
    depth: data.depth || 1,
    rng,
    map: deserializeMap(data.map),
    player: data.player,
    monsters: data.monsters || [],
    groundItems: data.groundItems || [],
    turn: data.turn || 0,
    kills: data.kills || 0,
    status: data.status || 'playing',
    log: data.log || [],
  };
}
`,
    'src/cli.mjs': String.raw`#!/usr/bin/env node
// Playable terminal CLI. Line input works everywhere, including pipes:
//   printf 'd\nd\nq\n' | node src/cli.mjs --seed demo
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createGame, movePlayer, waitTurn, playerUseItem, renderGame, isOver } from './game.mjs';
import { describeInventory } from './entities.mjs';

export function parseArgs(argv) {
  const options = { seed: 'roguelike', name: 'Hero', help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--seed') {
      i += 1;
      if (i >= argv.length) throw new Error('--seed needs a value');
      options.seed = argv[i];
    } else if (arg.startsWith('--seed=')) {
      options.seed = arg.slice('--seed='.length);
    } else if (arg === '--name') {
      i += 1;
      if (i >= argv.length) throw new Error('--name needs a value');
      options.name = argv[i];
    } else if (arg.startsWith('--name=')) {
      options.name = arg.slice('--name='.length);
    } else {
      throw new Error('unknown argument: ' + arg);
    }
  }
  return options;
}

export function helpText() {
  return [
    'Terminal Roguelike',
    '',
    'Usage: node src/cli.mjs [--seed <seed>] [--name <name>] [--help]',
    '',
    'Goal: reach the stairs down (>) without dying. Bump a monster to attack it.',
    '',
    'Commands (one per line, Enter to confirm):',
    '  w/a/s/d or north/west/south/east   move or attack',
    '  . or wait                          wait one turn',
    '  u [item]                           use a potion, scroll, weapon or armor',
    '  i or inventory                     show inventory and gold',
    '  look                               redraw the dungeon',
    '  help                               show this help',
    '  q or quit                          quit the game',
    '',
    'Map legend: @ you, # wall, . floor, > stairs down, < stairs up,',
    'letters are monsters, ! potion, / weapon, [ armor, $ gold, ? scroll.',
    '',
    'The same --seed always generates the same dungeon.',
  ].join('\n');
}

export function handleCommand(game, rawInput) {
  const input = String(rawInput || '').trim().toLowerCase();
  if (input === '') return { quit: false, events: [], redraw: false };
  if (input === 'q' || input === 'quit' || input === 'exit') {
    return { quit: true, events: ['Farewell, ' + game.player.name + '.'], redraw: false };
  }
  if (input === 'help' || input === '?') {
    return { quit: false, events: [helpText()], redraw: false };
  }
  if (input === 'i' || input === 'inventory') {
    return { quit: false, events: [describeInventory(game.player)], redraw: false };
  }
  if (input === 'look' || input === 'l' && false) {
    return { quit: false, events: [], redraw: true };
  }
  if (input === '.' || input === 'wait') {
    const result = waitTurn(game);
    return { quit: false, events: result.events, redraw: true };
  }
  if (input === 'u' || input.startsWith('u ') || input.startsWith('use')) {
    const parts = input.split(/\s+/);
    const ref = parts.length > 1 ? parts.slice(1).join(' ') : 'potion';
    const numeric = Number(ref);
    const result = playerUseItem(game, Number.isInteger(numeric) && numeric > 0 ? numeric - 1 : ref);
    return { quit: false, events: result.events, redraw: true };
  }
  // Allow chained movement keys such as "ddd" or "wasd" in one line.
  if (/^[wasd]+$/.test(input) && input.length > 1) {
    const events = [];
    for (const key of input) {
      if (isOver(game)) break;
      events.push(...movePlayer(game, key).events);
    }
    return { quit: false, events, redraw: true };
  }
  const result = movePlayer(game, input);
  if (!result.ok && result.reason === 'bad-direction') {
    return { quit: false, events: ['Unknown command: ' + input + ' (type help)'], redraw: false };
  }
  return { quit: false, events: result.events, redraw: true };
}

export async function main(argv, input, output) {
  const out = output || process.stdout;
  let options;
  try {
    options = parseArgs(argv || []);
  } catch (error) {
    out.write('Error: ' + error.message + '\n' + helpText() + '\n');
    return 2;
  }
  if (options.help) {
    out.write(helpText() + '\n');
    return 0;
  }
  const game = createGame(options.seed, { name: options.name });
  out.write(renderGame(game) + '\n');
  out.write('Move with w/a/s/d, u potion, i inventory, q quit.\n');
  const rl = createInterface({ input: input || process.stdin, terminal: false });
  let exitCode = 0;
  for await (const line of rl) {
    const result = handleCommand(game, line);
    for (const event of result.events) out.write(event + '\n');
    if (result.quit) break;
    if (result.redraw) out.write(renderGame(game) + '\n');
    if (isOver(game)) {
      out.write(game.status === 'won' ? 'Victory!\n' : 'Defeat.\n');
      break;
    }
  }
  rl.close();
  return exitCode;
}

const invokedDirectly = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    process.stderr.write('Fatal: ' + error.message + '\n');
    process.exitCode = 1;
  });
}
`,
    'test/rng.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng, hashSeed } from '../src/rng.mjs';

test('same seed produces the same sequence', () => {
  const a = createRng('dungeon');
  const b = createRng('dungeon');
  const seqA = Array.from({ length: 20 }, () => a.next());
  const seqB = Array.from({ length: 20 }, () => b.next());
  assert.deepEqual(seqA, seqB);
});

test('different seeds produce different sequences', () => {
  const a = createRng(1);
  const b = createRng(2);
  assert.notDeepEqual(
    Array.from({ length: 10 }, () => a.next()),
    Array.from({ length: 10 }, () => b.next()));
});

test('next stays in [0, 1)', () => {
  const rng = createRng(42);
  for (let i = 0; i < 1000; i += 1) {
    const value = rng.next();
    assert.ok(value >= 0 && value < 1, 'value out of range: ' + value);
  }
});

test('int is inclusive and bounded', () => {
  const rng = createRng('ints');
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const value = rng.int(1, 6);
    assert.ok(value >= 1 && value <= 6);
    seen.add(value);
  }
  assert.equal(seen.size, 6);
  assert.throws(() => rng.int(5, 4), RangeError);
});

test('range, chance, pick and dice behave', () => {
  const rng = createRng(7);
  for (let i = 0; i < 100; i += 1) {
    const value = rng.range(2, 3);
    assert.ok(value >= 2 && value < 3);
  }
  assert.equal(rng.chance(0), false);
  assert.equal(rng.chance(1), true);
  assert.ok(['a', 'b'].includes(rng.pick(['a', 'b'])));
  assert.throws(() => rng.pick([]), RangeError);
  const roll = rng.dice(2, 6);
  assert.ok(roll >= 2 && roll <= 12);
});

test('shuffle returns a permutation without mutating input', () => {
  const rng = createRng('shuffle');
  const input = [1, 2, 3, 4, 5, 6, 7, 8];
  const shuffled = rng.shuffle(input);
  assert.deepEqual(input, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual([...shuffled].sort((a, b) => a - b), input);
});

test('weightedPick respects zero-ish weights and validates', () => {
  const rng = createRng(99);
  const entries = [{ value: 'common', weight: 1000 }, { value: 'rare', weight: 1 }];
  let rare = 0;
  for (let i = 0; i < 200; i += 1) if (rng.weightedPick(entries) === 'rare') rare += 1;
  assert.ok(rare < 10);
  assert.throws(() => rng.weightedPick([{ value: 'x', weight: 0 }]), RangeError);
});

test('state save and restore replays the sequence', () => {
  const rng = createRng('state');
  rng.next(); rng.next();
  const saved = rng.getState();
  const expected = [rng.next(), rng.next(), rng.next()];
  rng.setState(saved);
  assert.deepEqual([rng.next(), rng.next(), rng.next()], expected);
  rng.restore(saved);
  assert.equal(rng.save(), saved);
});

test('hashSeed is stable and fork is deterministic', () => {
  assert.equal(hashSeed('abc'), hashSeed('abc'));
  assert.notEqual(hashSeed('abc'), hashSeed('abd'));
  const parentA = createRng('parent');
  const parentB = createRng('parent');
  assert.equal(parentA.fork('loot').next(), parentB.fork('loot').next());
});
`,
    'test/map.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../src/rng.mjs';
import {
  generateMap, isWalkable, tileAt, TILE, floorTiles, reachableTiles,
  findSpawnPoints, serializeMap, deserializeMap, renderMap, hasLineOfSight,
} from '../src/map.mjs';

test('generated map has rooms, stairs and the requested size', () => {
  const map = generateMap(createRng('map-one'), { width: 40, height: 20 });
  assert.equal(map.width, 40);
  assert.equal(map.height, 20);
  assert.ok(map.rooms.length >= 3);
  assert.equal(tileAt(map, map.stairsDown.x, map.stairsDown.y), TILE.STAIRS_DOWN);
  assert.equal(tileAt(map, map.stairsUp.x, map.stairsUp.y), TILE.STAIRS_UP);
});

test('same seed generates the identical dungeon', () => {
  const a = generateMap(createRng('twin'), {});
  const b = generateMap(createRng('twin'), {});
  assert.deepEqual(serializeMap(a).rows, serializeMap(b).rows);
  const c = generateMap(createRng('other'), {});
  assert.notDeepEqual(serializeMap(a).rows, serializeMap(c).rows);
});

test('every floor tile is reachable from the stairs up', () => {
  for (const seed of ['a', 'b', 'c', 'd', 'e']) {
    const map = generateMap(createRng(seed), {});
    const reachable = reachableTiles(map, map.stairsUp);
    assert.equal(reachable.size, floorTiles(map).length, 'seed ' + seed + ' has isolated floors');
  }
});

test('border tiles are walls and out of bounds is not walkable', () => {
  const map = generateMap(createRng('border'), {});
  for (let x = 0; x < map.width; x += 1) {
    assert.equal(isWalkable(map, x, 0), false);
    assert.equal(isWalkable(map, x, map.height - 1), false);
  }
  assert.equal(isWalkable(map, -1, 5), false);
  assert.equal(isWalkable(map, 5, 999), false);
});

test('spawn points are walkable, distinct and monsters start away', () => {
  const rng = createRng('spawns');
  const map = generateMap(rng, {});
  const spawns = findSpawnPoints(map, rng, 8, 6);
  assert.ok(isWalkable(map, spawns.playerSpawn.x, spawns.playerSpawn.y));
  assert.equal(spawns.monsterSpawns.length, 8);
  assert.equal(spawns.itemSpawns.length, 6);
  const keys = [spawns.playerSpawn, ...spawns.monsterSpawns, ...spawns.itemSpawns]
    .map((p) => p.x + ',' + p.y);
  assert.equal(new Set(keys).size, keys.length);
  for (const spot of spawns.monsterSpawns) {
    assert.ok(isWalkable(map, spot.x, spot.y));
  }
});

test('serialize and deserialize round-trip the map', () => {
  const map = generateMap(createRng('roundtrip'), {});
  const restored = deserializeMap(JSON.parse(JSON.stringify(serializeMap(map))));
  assert.deepEqual(serializeMap(restored), serializeMap(map));
  assert.throws(() => deserializeMap(null), TypeError);
});

test('renderMap overlays marks and line of sight sees open floor', () => {
  const map = generateMap(createRng('render'), { width: 30, height: 16 });
  const text = renderMap(map, [{ x: map.stairsUp.x, y: map.stairsUp.y, char: '@' }]);
  assert.ok(text.includes('@'));
  assert.equal(text.split('\n').length, 16);
  assert.equal(hasLineOfSight(map, map.stairsUp, map.stairsUp), true);
});
`,
    'test/entities.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../src/rng.mjs';
import {
  createPlayer, createMonster, createItem, attack, heal, gainXp,
  xpForLevel, addItem, useItem, equipItem, isAlive, effectiveAttack,
  describeInventory,
} from '../src/entities.mjs';

test('player starts healthy with two potions', () => {
  const player = createPlayer('Ada', 3, 4);
  assert.equal(player.name, 'Ada');
  assert.equal(player.hp, player.maxHp);
  assert.equal(player.level, 1);
  assert.equal(player.inventory.filter((i) => i.kind === 'potion').length, 2);
});

test('monsters scale with depth and reject unknown kinds', () => {
  const shallow = createMonster('orc', 1, 1, 1);
  const deep = createMonster('orc', 1, 1, 5);
  assert.ok(deep.maxHp > shallow.maxHp);
  assert.ok(deep.xp > shallow.xp);
  assert.throws(() => createMonster('dragon', 0, 0), RangeError);
  assert.throws(() => createItem('jetpack'), RangeError);
});

test('attack damages, can kill, and reports xp', () => {
  const rng = createRng('combat');
  const player = createPlayer('Hero', 0, 0);
  player.attack = 50;
  const rat = createMonster('rat', 1, 0, 1);
  let result = attack(player, rat, rng);
  for (let i = 0; i < 20 && isAlive(rat); i += 1) result = attack(player, rat, rng);
  assert.equal(isAlive(rat), false);
  assert.equal(result.killed, true);
  assert.ok(result.xp > 0);
  const deadSwing = attack(rat, player, rng);
  assert.equal(deadSwing.hit, false);
});

test('heal caps at maxHp and does not revive the dead', () => {
  const player = createPlayer('Hero', 0, 0);
  player.hp = player.maxHp - 3;
  assert.equal(heal(player, 100).healed, 3);
  assert.equal(player.hp, player.maxHp);
  player.hp = 0;
  assert.equal(heal(player, 10).healed, 0);
  assert.equal(player.hp, 0);
});

test('gainXp levels up, raises stats and restores hp', () => {
  const player = createPlayer('Hero', 0, 0);
  player.hp = 1;
  const beforeAttack = player.attack;
  const result = gainXp(player, xpForLevel(2));
  assert.equal(result.levelsGained, 1);
  assert.equal(player.level, 2);
  assert.equal(player.hp, player.maxHp);
  assert.ok(player.attack > beforeAttack);
  const multi = gainXp(player, xpForLevel(6));
  assert.ok(multi.levelsGained >= 3);
});

test('inventory: gold banks, potions heal once, gear equips', () => {
  const player = createPlayer('Hero', 0, 0);
  addItem(player, createItem('gold'));
  assert.ok(player.gold > 0);
  assert.equal(player.inventory.some((i) => i.kind === 'gold'), false);
  player.hp = 5;
  const drank = useItem(player, 'potion');
  assert.equal(drank.ok, true);
  assert.ok(player.hp > 5);
  player.hp = player.maxHp;
  assert.equal(useItem(player, 'potion').ok, false);
  const sword = createItem('sword');
  addItem(player, sword);
  const baseAttack = effectiveAttack(player);
  assert.equal(equipItem(player, sword.id).ok, true);
  assert.equal(effectiveAttack(player), baseAttack + sword.attackBonus);
  assert.ok(describeInventory(player).includes('short sword'));
  assert.equal(useItem(player, 'nonexistent').ok, false);
});
`,
    'test/game.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, movePlayer, waitTurn, playerUseItem, saveGame, loadGame,
  isOver, renderGame, monsterAt,
} from '../src/game.mjs';
import { isWalkable } from '../src/map.mjs';

test('createGame is deterministic for a seed', () => {
  const a = createGame('fixed-seed');
  const b = createGame('fixed-seed');
  assert.deepEqual(a.player.x, b.player.x);
  assert.deepEqual(
    a.monsters.map((m) => [m.kind, m.x, m.y]),
    b.monsters.map((m) => [m.kind, m.x, m.y]));
  assert.equal(a.status, 'playing');
  assert.ok(a.monsters.length > 0);
});

test('player, monsters and items stand on walkable tiles', () => {
  const game = createGame('walkable');
  assert.ok(isWalkable(game.map, game.player.x, game.player.y));
  for (const monster of game.monsters) assert.ok(isWalkable(game.map, monster.x, monster.y));
  for (const item of game.groundItems) assert.ok(isWalkable(game.map, item.x, item.y));
});

test('bumping a wall does not consume a turn', () => {
  const game = createGame('walls');
  game.monsters = [];
  // Stand on a floor tile next to a wall, then bump into that wall.
  let placed = null;
  for (let y = 1; y < game.map.height - 1 && !placed; y += 1) {
    for (let x = 1; x < game.map.width - 1 && !placed; x += 1) {
      if (isWalkable(game.map, x, y) && !isWalkable(game.map, x, y - 1)) {
        placed = { x, y };
      }
    }
  }
  assert.ok(placed, 'dungeon should have a floor tile below a wall');
  game.player.x = placed.x;
  game.player.y = placed.y;
  const before = game.turn;
  const blocked = movePlayer(game, 'north');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'blocked');
  assert.equal(game.turn, before);
  assert.equal(game.player.y, placed.y);
  assert.equal(movePlayer(game, 'sideways').ok, false);
});

test('moving onto a monster attacks instead of moving', () => {
  const game = createGame('bump');
  const monster = game.monsters[0];
  monster.x = game.player.x + 1;
  monster.y = game.player.y;
  monster.hp = 1;
  game.player.attack = 99;
  const startX = game.player.x;
  let result = movePlayer(game, 'east');
  for (let i = 0; i < 20 && monsterAt(game, monster.x, monster.y); i += 1) {
    result = movePlayer(game, 'east');
  }
  assert.equal(game.player.x, startX);
  assert.equal(result.attacked, true);
  assert.ok(game.kills >= 1);
});

test('reaching the stairs down wins and ends the game', () => {
  const game = createGame('win');
  game.monsters = [];
  game.player.x = game.map.stairsDown.x - 1;
  game.player.y = game.map.stairsDown.y;
  // Carve certainty: if the tile west of the stairs is a wall, step from
  // the stairs tile itself by waiting after teleporting onto it via a move.
  const result = movePlayer(game, 'east');
  if (!result.ok) {
    game.player.x = game.map.stairsDown.x;
    game.player.y = game.map.stairsDown.y;
    movePlayer(game, 'east');
    if (!isOver(game)) movePlayer(game, 'west');
  }
  assert.equal(game.status, 'won');
  assert.equal(isOver(game), true);
  assert.equal(movePlayer(game, 'east').ok, false);
});

test('player death loses the game', () => {
  const game = createGame('lose');
  game.player.hp = 1;
  const monster = game.monsters[0];
  monster.x = game.player.x + 1;
  monster.y = game.player.y;
  monster.attack = 99;
  for (let i = 0; i < 30 && !isOver(game); i += 1) waitTurn(game);
  assert.equal(game.status, 'lost');
});

test('wait and potion use advance turns', () => {
  const game = createGame('turns');
  game.monsters = [];
  assert.equal(waitTurn(game).ok, true);
  assert.equal(game.turn, 1);
  game.player.hp = 5;
  const result = playerUseItem(game, 'potion');
  assert.equal(result.ok, true);
  assert.ok(game.player.hp > 5);
  assert.equal(game.turn, 2);
});

test('save and load round-trip full state including rng', () => {
  const game = createGame('save-me');
  game.monsters = game.monsters.slice(0, 3);
  waitTurn(game);
  const saved = saveGame(game);
  const loaded = loadGame(saved);
  assert.equal(loaded.seed, 'save-me');
  assert.equal(loaded.turn, game.turn);
  assert.deepEqual(loaded.player, game.player);
  assert.equal(loaded.monsters.length, 3);
  assert.equal(loaded.rng.next(), game.rng.next());
  assert.throws(() => loadGame('{"version":99}'), TypeError);
});

test('renderGame shows the player, hud and log', () => {
  const game = createGame('render');
  const text = renderGame(game);
  assert.ok(text.includes('@'));
  assert.ok(text.includes('Turn 0'));
  assert.ok(text.includes('enter the dungeon'));
});
`,
    'src/combat.mjs': String.raw`// Extended combat: damage calculation, critical hits, status effects
// (poison, stun, regen, weakness) and fleeing. Builds on entities.mjs;
// the core attack() stays simple while this module adds tactical depth.
import {
  effectiveAttack, effectiveDefense, takeDamage, heal, isAlive, gainXp,
} from './entities.mjs';

export const STATUS = Object.freeze({
  POISON: 'poison',
  STUN: 'stun',
  REGEN: 'regen',
  WEAKNESS: 'weakness',
  STRENGTH: 'strength',
});

export const STATUS_INFO = Object.freeze({
  poison: { name: 'poisoned', harmful: true, tickDamage: 2 },
  stun: { name: 'stunned', harmful: true, tickDamage: 0 },
  regen: { name: 'regenerating', harmful: false, tickDamage: -3 },
  weakness: { name: 'weakened', harmful: true, tickDamage: 0 },
  strength: { name: 'strengthened', harmful: false, tickDamage: 0 },
});

export function ensureStatusList(entity) {
  if (!Array.isArray(entity.statusEffects)) entity.statusEffects = [];
  return entity.statusEffects;
}

export function hasStatus(entity, kind) {
  return ensureStatusList(entity).some((effect) => effect.kind === kind && effect.turnsLeft > 0);
}

export function getStatus(entity, kind) {
  return ensureStatusList(entity).find((effect) => effect.kind === kind) || null;
}

// Applying the same status again refreshes duration and keeps the
// stronger potency instead of stacking duplicates.
export function applyStatus(entity, kind, turns, potency) {
  if (!STATUS_INFO[kind]) throw new RangeError('unknown status: ' + kind);
  if (!isAlive(entity)) return { applied: false, reason: 'dead' };
  const list = ensureStatusList(entity);
  const existing = list.find((effect) => effect.kind === kind);
  const duration = Math.max(1, Math.floor(turns || 3));
  const power = potency === undefined ? 1 : potency;
  if (existing) {
    existing.turnsLeft = Math.max(existing.turnsLeft, duration);
    existing.potency = Math.max(existing.potency, power);
    return { applied: true, refreshed: true, effect: existing };
  }
  const effect = { kind, turnsLeft: duration, potency: power };
  list.push(effect);
  return { applied: true, refreshed: false, effect };
}

export function removeStatus(entity, kind) {
  const before = ensureStatusList(entity).length;
  entity.statusEffects = ensureStatusList(entity).filter((effect) => effect.kind !== kind);
  return entity.statusEffects.length !== before;
}

export function clearHarmfulStatuses(entity) {
  const before = ensureStatusList(entity).length;
  entity.statusEffects = ensureStatusList(entity)
    .filter((effect) => !STATUS_INFO[effect.kind].harmful);
  return before - entity.statusEffects.length;
}

// Advance every status by one turn: poison damages, regen heals,
// durations count down and expired effects are removed.
export function tickStatusEffects(entity) {
  const events = [];
  if (!isAlive(entity)) return events;
  const remaining = [];
  for (const effect of ensureStatusList(entity)) {
    const info = STATUS_INFO[effect.kind];
    if (effect.kind === STATUS.POISON) {
      const damage = Math.max(1, info.tickDamage * effect.potency);
      const result = takeDamage(entity, damage);
      events.push(entity.name + ' takes ' + damage + ' poison damage.');
      if (result.killed) events.push(entity.name + ' succumbs to poison.');
    } else if (effect.kind === STATUS.REGEN) {
      const result = heal(entity, Math.abs(info.tickDamage) * effect.potency);
      if (result.healed > 0) events.push(entity.name + ' regenerates ' + result.healed + ' HP.');
    }
    effect.turnsLeft -= 1;
    if (effect.turnsLeft > 0 && isAlive(entity)) {
      remaining.push(effect);
    } else if (isAlive(entity)) {
      events.push(entity.name + ' is no longer ' + info.name + '.');
    }
  }
  entity.statusEffects = remaining;
  return events;
}

export function isStunned(entity) {
  return hasStatus(entity, STATUS.STUN);
}

export function attackModifier(entity) {
  let modifier = 0;
  const weakness = getStatus(entity, STATUS.WEAKNESS);
  if (weakness) modifier -= 2 * weakness.potency;
  const strength = getStatus(entity, STATUS.STRENGTH);
  if (strength) modifier += 2 * strength.potency;
  return modifier;
}

// Pure damage calculation, separated from applying it so callers can
// preview outcomes. Options: critChance, missChance, bonus, piercing.
export function calculateDamage(attacker, defender, rng, options) {
  const opts = options || {};
  const critChance = opts.critChance === undefined ? 0.1 : opts.critChance;
  const missChance = opts.missChance === undefined ? 0.1 : opts.missChance;
  const roll = rng ? rng.next() : Math.random();
  if (roll < missChance) {
    return { hit: false, critical: false, damage: 0, roll };
  }
  const critical = roll >= 1 - critChance;
  const spread = rng ? rng.int(0, 3) : Math.floor(Math.random() * 4);
  const defense = Math.max(0, effectiveDefense(defender) - (opts.piercing || 0));
  let damage = effectiveAttack(attacker) + attackModifier(attacker) +
    (opts.bonus || 0) - defense + spread;
  if (critical) damage = Math.floor(damage * 1.8);
  damage = Math.max(1, damage);
  return { hit: true, critical, damage, roll };
}

// Full strike: status checks, damage, optional on-hit status infliction,
// death handling and XP award when the player lands the killing blow.
export function strike(attacker, defender, rng, options) {
  const opts = options || {};
  if (!isAlive(attacker)) return { ok: false, reason: 'attacker-dead', events: [] };
  if (!isAlive(defender)) return { ok: false, reason: 'defender-dead', events: [] };
  if (isStunned(attacker)) {
    return {
      ok: false, reason: 'stunned', hit: false, damage: 0, killed: false,
      events: [attacker.name + ' is stunned and cannot act.'],
    };
  }
  const calc = calculateDamage(attacker, defender, rng, opts);
  const events = [];
  if (!calc.hit) {
    events.push(attacker.name + ' misses ' + defender.name + '.');
    return { ok: true, hit: false, critical: false, damage: 0, killed: false, events };
  }
  const result = takeDamage(defender, calc.damage);
  events.push(attacker.name + ' hits ' + defender.name + ' for ' + calc.damage +
    ' damage' + (calc.critical ? ' (critical!)' : '') + '.');
  if (!result.killed && opts.inflict && rng && rng.chance(opts.inflictChance || 0.3)) {
    applyStatus(defender, opts.inflict, opts.inflictTurns || 3, opts.inflictPotency || 1);
    events.push(defender.name + ' is ' + STATUS_INFO[opts.inflict].name + '.');
  }
  let xpAwarded = 0;
  if (result.killed) {
    events.push(defender.name + ' dies.');
    if (attacker.kind === 'player' && defender.xp) {
      xpAwarded = defender.xp;
      const levelResult = gainXp(attacker, xpAwarded);
      events.push('+' + xpAwarded + ' XP.');
      if (levelResult.levelsGained > 0) {
        events.push(attacker.name + ' reaches level ' + attacker.level + '!');
      }
    }
  }
  return {
    ok: true, hit: true, critical: calc.critical, damage: calc.damage,
    killed: result.killed, defenderHp: defender.hp, xpAwarded, events,
  };
}

// Fleeing succeeds more often against slow or stunned monsters and when
// the fleer is healthy; failure leaves the fleer open to a free hit.
export function fleeChance(fleer, opponents) {
  const threats = (opponents || []).filter((opponent) => isAlive(opponent));
  if (threats.length === 0) return 1;
  let chance = 0.55;
  chance += (fleer.hp / fleer.maxHp) * 0.2;
  chance -= (threats.length - 1) * 0.08;
  if (threats.every((opponent) => isStunned(opponent))) chance += 0.3;
  if (isStunned(fleer)) chance -= 0.4;
  return Math.min(0.95, Math.max(0.05, chance));
}

export function attemptFlee(fleer, opponents, rng) {
  const chance = fleeChance(fleer, opponents);
  const roll = rng ? rng.next() : Math.random();
  const escaped = roll < chance;
  const events = [escaped
    ? fleer.name + ' escapes!'
    : fleer.name + ' fails to escape!'];
  let freeHit = null;
  if (!escaped) {
    const attacker = (opponents || []).find((opponent) => isAlive(opponent) && !isStunned(opponent));
    if (attacker) {
      freeHit = strike(attacker, fleer, rng, { bonus: 1 });
      events.push(...freeHit.events);
    }
  }
  return { escaped, chance, roll, freeHit, events };
}

export function describeStatuses(entity) {
  const list = ensureStatusList(entity).filter((effect) => effect.turnsLeft > 0);
  if (list.length === 0) return entity.name + ' has no status effects.';
  const parts = list.map((effect) =>
    STATUS_INFO[effect.kind].name + ' (' + effect.turnsLeft + ' turns)');
  return entity.name + ' is ' + parts.join(', ') + '.';
}
`,
    'src/inventory.mjs': String.raw`// Inventory management with weight limits, equipment slots and loot
// tables. Complements entities.mjs: items gain weight here and every
// add is checked against carrying capacity before it succeeds.
import {
  createItem, ITEM_TYPES, findItem, removeItem, useItem, equipItem,
} from './entities.mjs';

export const ITEM_WEIGHTS = Object.freeze({
  potion: 1,
  greaterPotion: 1,
  sword: 4,
  axe: 7,
  armor: 8,
  shield: 5,
  gold: 0,
  scroll: 1,
});

export const DEFAULT_CAPACITY = 40;

export function itemWeight(item) {
  if (item.weight !== undefined) return item.weight;
  return ITEM_WEIGHTS[item.kind] === undefined ? 2 : ITEM_WEIGHTS[item.kind];
}

export function inventoryWeight(player) {
  return player.inventory.reduce((total, item) => total + itemWeight(item), 0);
}

export function capacityOf(player) {
  return player.capacity === undefined ? DEFAULT_CAPACITY : player.capacity;
}

export function freeCapacity(player) {
  return Math.max(0, capacityOf(player) - inventoryWeight(player));
}

export function canCarry(player, item) {
  return itemWeight(item) <= freeCapacity(player);
}

export function isEncumbered(player) {
  return inventoryWeight(player) > capacityOf(player) * 0.8;
}

// Weight-checked add. Gold never takes space and banks immediately,
// matching addItem in entities.mjs.
export function addToInventory(player, item) {
  if (item.kind === 'gold') {
    player.gold += item.value;
    return { ok: true, banked: true, gold: player.gold, item };
  }
  if (!canCarry(player, item)) {
    return {
      ok: false, reason: 'too-heavy', item,
      weight: inventoryWeight(player), capacity: capacityOf(player),
    };
  }
  player.inventory.push(item);
  return { ok: true, banked: false, item, weight: inventoryWeight(player) };
}

export function dropItem(player, ref, x, y) {
  const item = removeItem(player, ref);
  if (!item) return { ok: false, reason: 'not-found' };
  item.x = x === undefined ? player.x : x;
  item.y = y === undefined ? player.y : y;
  return { ok: true, item };
}

export function countByKind(player, kind) {
  return player.inventory.filter((item) => item.kind === kind).length;
}

export function itemsByKind(player, kind) {
  return player.inventory.filter((item) => item.kind === kind);
}

export function totalValue(player) {
  return player.inventory.reduce((total, item) => total + (item.value || 0), 0) + player.gold;
}

export function sortInventory(player) {
  player.inventory.sort((a, b) => a.name.localeCompare(b.name));
  return player.inventory;
}

export function useFromInventory(player, ref) {
  return useItem(player, ref);
}

export function equipFromInventory(player, ref) {
  return equipItem(player, ref);
}

export function unequip(player, slot) {
  if (slot === 'weapon' && player.weapon) {
    const item = player.weapon;
    player.weapon = null;
    return { ok: true, item };
  }
  if (slot === 'armor' && player.armor) {
    const item = player.armor;
    player.armor = null;
    return { ok: true, item };
  }
  return { ok: false, reason: 'nothing-equipped' };
}

export function equippedSummary(player) {
  return {
    weapon: player.weapon ? player.weapon.name : 'bare hands',
    armor: player.armor ? player.armor.name : 'clothes',
    weight: inventoryWeight(player),
    capacity: capacityOf(player),
    encumbered: isEncumbered(player),
  };
}

// Weighted loot tables per depth band. Deeper dungeon, better gear.
export function lootTable(depth) {
  const level = depth || 1;
  return [
    { value: 'potion', weight: 30 },
    { value: 'gold', weight: 25 },
    { value: 'scroll', weight: 10 },
    { value: 'greaterPotion', weight: level >= 2 ? 14 : 5 },
    { value: 'sword', weight: level >= 2 ? 10 : 6 },
    { value: 'shield', weight: 8 },
    { value: 'armor', weight: level >= 2 ? 9 : 4 },
    { value: 'axe', weight: level >= 3 ? 9 : 2 },
  ];
}

export function rollLoot(rng, depth, count) {
  const items = [];
  const total = count === undefined ? 1 : count;
  for (let i = 0; i < total; i += 1) {
    items.push(createItem(rng.weightedPick(lootTable(depth))));
  }
  return items;
}

export function rollMonsterDrop(rng, monster, depth) {
  const dropChance = monster && monster.kind === 'troll' ? 0.9 : 0.35;
  if (!rng.chance(dropChance)) return null;
  const items = rollLoot(rng, depth, 1);
  if (monster) {
    items[0].x = monster.x;
    items[0].y = monster.y;
  }
  return items[0];
}

export function describeItem(item) {
  const parts = [item.name];
  if (item.heal) parts.push('heals ' + item.heal + ' HP');
  if (item.damage) parts.push('deals ' + item.damage + ' damage');
  if (item.attackBonus) parts.push('+' + item.attackBonus + ' attack');
  if (item.defenseBonus) parts.push('+' + item.defenseBonus + ' defense');
  parts.push(itemWeight(item) + ' lb');
  parts.push(item.value + ' gold value');
  return parts.join(', ');
}

export function describeInventoryDetailed(player) {
  const summary = equippedSummary(player);
  const lines = [
    'Carrying ' + summary.weight + '/' + summary.capacity + ' lb' +
      (summary.encumbered ? ' (encumbered)' : '') + ', gold: ' + player.gold,
    'Weapon: ' + summary.weapon + '   Armor: ' + summary.armor,
  ];
  if (player.inventory.length === 0) lines.push('  (empty)');
  player.inventory.forEach((item, index) => {
    lines.push('  ' + (index + 1) + '. ' + describeItem(item));
  });
  return lines.join('\n');
}

export function knownItemKinds() {
  return Object.keys(ITEM_TYPES);
}

export function findInInventory(player, ref) {
  return findItem(player, ref);
}
`,
    'src/quests.mjs': String.raw`// Quests: definitions, accepting, progress tracking, completion and
// rewards. Progress is recorded from game events (kills, pickups,
// reaching the stairs) and rewards pay out XP, gold and items.
import { createItem, gainXp } from './entities.mjs';
import { addToInventory } from './inventory.mjs';

export const QUEST_TYPES = Object.freeze({
  KILL: 'kill',
  COLLECT: 'collect',
  REACH: 'reach',
  SURVIVE: 'survive',
});

export const QUEST_DEFINITIONS = Object.freeze([
  {
    id: 'rat-problem', name: 'Rat Problem', type: 'kill', target: 'rat', goal: 3,
    description: 'Slay 3 cave rats.', reward: { xp: 40, gold: 20, item: 'potion' },
  },
  {
    id: 'goblin-menace', name: 'Goblin Menace', type: 'kill', target: 'goblin', goal: 3,
    description: 'Slay 3 goblins.', reward: { xp: 80, gold: 50, item: 'sword' },
  },
  {
    id: 'monster-hunter', name: 'Monster Hunter', type: 'kill', target: 'any', goal: 8,
    description: 'Slay 8 monsters of any kind.', reward: { xp: 150, gold: 100, item: 'armor' },
  },
  {
    id: 'troll-slayer', name: 'Troll Slayer', type: 'kill', target: 'troll', goal: 1,
    description: 'Slay a cave troll.', reward: { xp: 200, gold: 150, item: 'axe' },
  },
  {
    id: 'treasure-hunter', name: 'Treasure Hunter', type: 'collect', target: 'gold', goal: 3,
    description: 'Collect 3 piles of gold.', reward: { xp: 60, gold: 75, item: null },
  },
  {
    id: 'well-stocked', name: 'Well Stocked', type: 'collect', target: 'potion', goal: 2,
    description: 'Collect 2 healing potions.', reward: { xp: 40, gold: 0, item: 'greaterPotion' },
  },
  {
    id: 'deep-delver', name: 'Deep Delver', type: 'reach', target: 'stairs', goal: 1,
    description: 'Reach the stairs down.', reward: { xp: 100, gold: 50, item: null },
  },
  {
    id: 'endurance', name: 'Endurance', type: 'survive', target: 'turns', goal: 50,
    description: 'Survive 50 turns in the dungeon.', reward: { xp: 90, gold: 40, item: 'shield' },
  },
]);

export function questDefinition(id) {
  return QUEST_DEFINITIONS.find((quest) => quest.id === id) || null;
}

export function createQuestLog() {
  return { active: {}, completed: [], claimed: [] };
}

export function availableQuests(log) {
  return QUEST_DEFINITIONS.filter((quest) =>
    !log.active[quest.id] && !log.completed.includes(quest.id));
}

export function acceptQuest(log, id) {
  const definition = questDefinition(id);
  if (!definition) return { ok: false, reason: 'unknown-quest' };
  if (log.active[id]) return { ok: false, reason: 'already-active' };
  if (log.completed.includes(id)) return { ok: false, reason: 'already-completed' };
  log.active[id] = { id, progress: 0, goal: definition.goal, acceptedTurn: null };
  return { ok: true, quest: definition, entry: log.active[id] };
}

export function abandonQuest(log, id) {
  if (!log.active[id]) return { ok: false, reason: 'not-active' };
  delete log.active[id];
  return { ok: true, id };
}

export function questProgress(log, id) {
  const entry = log.active[id];
  if (entry) return { progress: entry.progress, goal: entry.goal, done: entry.progress >= entry.goal };
  if (log.completed.includes(id)) {
    const definition = questDefinition(id);
    return { progress: definition.goal, goal: definition.goal, done: true };
  }
  return null;
}

function advance(log, definition, amount, events) {
  const entry = log.active[definition.id];
  if (!entry || entry.progress >= entry.goal) return;
  entry.progress = Math.min(entry.goal, entry.progress + amount);
  if (entry.progress >= entry.goal) {
    events.push('Quest complete: ' + definition.name + ' (claim your reward).');
  } else {
    events.push(definition.name + ': ' + entry.progress + '/' + entry.goal);
  }
}

// Record one game event against every active quest. Events look like
// {type:'kill', target:'rat'}, {type:'collect', target:'gold'},
// {type:'reach', target:'stairs'} or {type:'survive', amount:1}.
export function recordQuestEvent(log, event) {
  const events = [];
  if (!event || !event.type) return events;
  for (const definition of QUEST_DEFINITIONS) {
    if (!log.active[definition.id]) continue;
    if (definition.type !== event.type) continue;
    if (definition.type === 'kill') {
      if (definition.target === 'any' || definition.target === event.target) {
        advance(log, definition, event.amount || 1, events);
      }
    } else if (definition.type === 'collect') {
      if (definition.target === event.target) {
        advance(log, definition, event.amount || 1, events);
      }
    } else if (definition.type === 'reach') {
      if (definition.target === event.target) advance(log, definition, 1, events);
    } else if (definition.type === 'survive') {
      advance(log, definition, event.amount || 1, events);
    }
  }
  return events;
}

export function completableQuests(log) {
  return QUEST_DEFINITIONS.filter((definition) => {
    const entry = log.active[definition.id];
    return entry && entry.progress >= entry.goal;
  });
}

// Claim a finished quest: pays XP and gold, grants the reward item
// (respecting inventory weight; a too-heavy item is reported, not lost
// silently) and moves the quest to completed.
export function completeQuest(log, id, player) {
  const definition = questDefinition(id);
  if (!definition) return { ok: false, reason: 'unknown-quest', events: [] };
  const entry = log.active[id];
  if (!entry) return { ok: false, reason: 'not-active', events: [] };
  if (entry.progress < entry.goal) {
    return { ok: false, reason: 'incomplete', progress: entry.progress, goal: entry.goal, events: [] };
  }
  const events = ['Quest rewarded: ' + definition.name + '.'];
  const reward = definition.reward;
  let itemResult = null;
  if (reward.xp > 0) {
    const levelResult = gainXp(player, reward.xp);
    events.push('+' + reward.xp + ' XP.');
    if (levelResult.levelsGained > 0) events.push(player.name + ' reaches level ' + player.level + '!');
  }
  if (reward.gold > 0) {
    player.gold += reward.gold;
    events.push('+' + reward.gold + ' gold.');
  }
  if (reward.item) {
    const item = createItem(reward.item);
    itemResult = addToInventory(player, item);
    events.push(itemResult.ok
      ? 'Received a ' + item.name + '.'
      : 'Reward item (' + item.name + ') is too heavy to carry.');
  }
  delete log.active[id];
  log.completed.push(id);
  log.claimed.push(id);
  return { ok: true, quest: definition, reward, itemResult, events };
}

export function claimAllCompletable(log, player) {
  const results = [];
  for (const definition of completableQuests(log)) {
    results.push(completeQuest(log, definition.id, player));
  }
  return results;
}

export function describeQuest(log, id) {
  const definition = questDefinition(id);
  if (!definition) return 'Unknown quest: ' + id;
  const progress = questProgress(log, id);
  const state = progress
    ? progress.progress + '/' + progress.goal + (progress.done ? ' (complete)' : '')
    : 'not accepted';
  const reward = definition.reward;
  const rewardText = reward.xp + ' XP, ' + reward.gold + ' gold' +
    (reward.item ? ', ' + reward.item : '');
  return definition.name + ' - ' + definition.description +
    ' [' + state + '] Reward: ' + rewardText;
}

export function describeQuestLog(log) {
  const lines = ['Quests:'];
  const activeIds = Object.keys(log.active);
  if (activeIds.length === 0 && log.completed.length === 0) {
    lines.push('  (none accepted)');
  }
  for (const id of activeIds) lines.push('  * ' + describeQuest(log, id));
  for (const id of log.completed) lines.push('  done: ' + describeQuest(log, id));
  const available = availableQuests(log);
  if (available.length > 0) {
    lines.push('Available: ' + available.map((quest) => quest.id).join(', '));
  }
  return lines.join('\n');
}

export function serializeQuestLog(log) {
  return JSON.parse(JSON.stringify(log));
}

export function deserializeQuestLog(data) {
  if (!data || typeof data !== 'object') return createQuestLog();
  return {
    active: data.active || {},
    completed: Array.isArray(data.completed) ? data.completed : [],
    claimed: Array.isArray(data.claimed) ? data.claimed : [],
  };
}
`,
    'src/render.mjs': String.raw`// ASCII rendering: dungeon view, HUD, health bar and message log.
// Pure string builders over game state, so they are trivially testable
// and reusable by the CLI or any other front end.
import { renderMap } from './map.mjs';
import { isAlive, effectiveAttack, effectiveDefense } from './entities.mjs';
import { inventoryWeight, capacityOf } from './inventory.mjs';

export function healthBar(hp, maxHp, width) {
  const size = width || 20;
  const fraction = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 0;
  const filled = Math.round(fraction * size);
  return '[' + '#'.repeat(filled) + '-'.repeat(size - filled) + ']';
}

export function hpLabel(entity) {
  return 'HP ' + entity.hp + '/' + entity.maxHp + ' ' + healthBar(entity.hp, entity.maxHp, 16);
}

export function renderHud(game) {
  const player = game.player;
  const lines = [
    player.name + ' the level ' + player.level + ' delver   Turn ' + game.turn +
      '   Depth ' + (game.depth || 1) + '   Status ' + game.status,
    hpLabel(player) + '   XP ' + player.xp + '   Gold ' + player.gold +
      '   Kills ' + game.kills,
    'ATK ' + effectiveAttack(player) + '   DEF ' + effectiveDefense(player) +
      '   Carrying ' + inventoryWeight(player) + '/' + capacityOf(player) + ' lb' +
      '   Monsters left ' + game.monsters.filter((m) => isAlive(m)).length,
  ];
  if (Array.isArray(player.statusEffects) && player.statusEffects.length > 0) {
    const effects = player.statusEffects
      .map((effect) => effect.kind + '(' + effect.turnsLeft + ')')
      .join(' ');
    lines.push('Effects: ' + effects);
  }
  return lines.join('\n');
}

export function mapMarks(game) {
  const marks = [];
  for (const item of game.groundItems) marks.push({ x: item.x, y: item.y, char: item.char });
  for (const monster of game.monsters) {
    if (isAlive(monster)) marks.push({ x: monster.x, y: monster.y, char: monster.char });
  }
  marks.push({ x: game.player.x, y: game.player.y, char: '@' });
  return marks;
}

export function renderAsciiMap(game) {
  return renderMap(game.map, mapMarks(game));
}

// Viewport rendering centred on the player, for small terminals.
// Out-of-map cells render as spaces so the frame keeps its shape.
export function renderViewport(game, viewWidth, viewHeight) {
  const width = viewWidth || 31;
  const height = viewHeight || 15;
  const marks = new Map();
  for (const mark of mapMarks(game)) marks.set(mark.x + ',' + mark.y, mark.char);
  const startX = game.player.x - Math.floor(width / 2);
  const startY = game.player.y - Math.floor(height / 2);
  const lines = [];
  for (let y = startY; y < startY + height; y += 1) {
    let line = '';
    for (let x = startX; x < startX + width; x += 1) {
      if (x < 0 || y < 0 || x >= game.map.width || y >= game.map.height) {
        line += ' ';
      } else {
        line += marks.get(x + ',' + y) || game.map.tiles[y][x];
      }
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function renderMessageLog(game, count) {
  const limit = count === undefined ? 5 : count;
  const messages = game.log.slice(-limit);
  if (messages.length === 0) return '(no messages yet)';
  return messages.map((message) => '> ' + message).join('\n');
}

export function renderLegend() {
  return [
    '@ you    # wall    . floor    > stairs down    < stairs up',
    'r rat  b bat  g goblin  s skeleton  o orc  T troll',
    '! potion  / weapon  [ armor  $ gold  ? scroll',
  ].join('\n');
}

export function renderFrame(game, options) {
  const opts = options || {};
  const mapText = opts.viewport
    ? renderViewport(game, opts.viewWidth, opts.viewHeight)
    : renderAsciiMap(game);
  const parts = [renderHud(game), mapText, renderMessageLog(game, opts.logLines)];
  if (opts.legend) parts.push(renderLegend());
  if (game.status === 'won') parts.push('*** You escaped the dungeon. Victory! ***');
  if (game.status === 'lost') parts.push('*** You died in the dungeon. ***');
  return parts.join('\n');
}

export function renderMonsterList(game) {
  const alive = game.monsters.filter((monster) => isAlive(monster));
  if (alive.length === 0) return 'No monsters remain.';
  return alive.map((monster) =>
    monster.char + ' ' + monster.name + ' at (' + monster.x + ',' + monster.y + ') ' +
    hpLabel(monster)).join('\n');
}

export function frameWidth(frame) {
  return frame.split('\n').reduce((max, line) => Math.max(max, line.length), 0);
}
`,
    'src/save.mjs': String.raw`// Versioned save files with an integrity checksum. Wraps the core
// saveGame/loadGame JSON from game.mjs, adds quest and status state,
// and refuses tampered or future-version saves with clear errors.
import { saveGame, loadGame } from './game.mjs';
import { serializeQuestLog, deserializeQuestLog } from './quests.mjs';

export const SAVE_VERSION = 2;
export const SAVE_KIND = 'terminal-roguelike-save';

// FNV-1a checksum, hex encoded. Detects corruption and casual edits;
// it is an integrity check, not a security signature.
export function checksum(text) {
  let hash = 2166136261 >>> 0;
  const value = String(text);
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ('0000000' + (hash >>> 0).toString(16)).slice(-8);
}

export function verifyChecksum(text, expected) {
  return checksum(text) === expected;
}

function collectStatusEffects(game) {
  const byId = {};
  const entities = [game.player, ...game.monsters];
  for (const entity of entities) {
    if (Array.isArray(entity.statusEffects) && entity.statusEffects.length > 0) {
      byId[entity.id] = entity.statusEffects;
    }
  }
  return byId;
}

function restoreStatusEffects(game, byId) {
  if (!byId) return;
  const entities = [game.player, ...game.monsters];
  for (const entity of entities) {
    if (byId[entity.id]) entity.statusEffects = byId[entity.id];
  }
}

// Serialise a game (plus optional quest log on game.quests) to a JSON
// string: {kind, version, savedAtTurn, payload, checksum}.
export function serializeGame(game) {
  const payloadObject = {
    core: JSON.parse(saveGame(game)),
    quests: game.quests ? serializeQuestLog(game.quests) : null,
    statusEffects: collectStatusEffects(game),
  };
  const payload = JSON.stringify(payloadObject);
  return JSON.stringify({
    kind: SAVE_KIND,
    version: SAVE_VERSION,
    savedAtTurn: game.turn,
    seed: game.seed,
    payload,
    checksum: checksum(payload),
  });
}

export function parseSaveHeader(json) {
  let data;
  try {
    data = typeof json === 'string' ? JSON.parse(json) : json;
  } catch (error) {
    throw new TypeError('save file is not valid JSON');
  }
  if (!data || typeof data !== 'object') throw new TypeError('save file is empty');
  return data;
}

// Load a save produced by serializeGame. Version 1 saves (the raw core
// format from game.mjs) are migrated transparently.
export function deserializeGame(json) {
  const data = parseSaveHeader(json);
  if (data.kind !== SAVE_KIND) {
    if (data.version === 1 && data.player && data.map) {
      const migrated = loadGame(data);
      migrated.quests = deserializeQuestLog(null);
      return migrated;
    }
    throw new TypeError('not a ' + SAVE_KIND + ' file');
  }
  if (data.version > SAVE_VERSION) {
    throw new RangeError('save version ' + data.version +
      ' is newer than supported version ' + SAVE_VERSION);
  }
  if (typeof data.payload !== 'string' || !data.checksum) {
    throw new TypeError('save file is missing its payload or checksum');
  }
  if (!verifyChecksum(data.payload, data.checksum)) {
    throw new Error('save file checksum mismatch: file is corrupted or edited');
  }
  const payloadObject = JSON.parse(data.payload);
  const game = loadGame(payloadObject.core);
  game.quests = deserializeQuestLog(payloadObject.quests);
  restoreStatusEffects(game, payloadObject.statusEffects);
  return game;
}

export function isValidSave(json) {
  try {
    deserializeGame(json);
    return true;
  } catch (error) {
    return false;
  }
}

export function saveSummary(json) {
  const data = parseSaveHeader(json);
  if (data.kind === SAVE_KIND) {
    const payloadObject = JSON.parse(data.payload);
    return {
      kind: data.kind,
      version: data.version,
      seed: data.seed,
      turn: data.savedAtTurn,
      status: payloadObject.core.status,
      playerName: payloadObject.core.player.name,
      playerLevel: payloadObject.core.player.level,
      checksumOk: verifyChecksum(data.payload, data.checksum),
    };
  }
  return {
    kind: 'legacy',
    version: data.version || 0,
    seed: data.seed,
    turn: data.turn || 0,
    status: data.status || 'playing',
    playerName: data.player ? data.player.name : null,
    playerLevel: data.player ? data.player.level : null,
    checksumOk: null,
  };
}

// In-memory save slots, handy for tests and for a CLI save/load command
// without touching the filesystem.
export function createSaveSlots() {
  const slots = new Map();
  return {
    save(name, game) {
      slots.set(name, serializeGame(game));
      return { ok: true, name, turn: game.turn };
    },
    load(name) {
      if (!slots.has(name)) return { ok: false, reason: 'empty-slot', name };
      return { ok: true, name, game: deserializeGame(slots.get(name)) };
    },
    has(name) {
      return slots.has(name);
    },
    remove(name) {
      return slots.delete(name);
    },
    list() {
      return Array.from(slots.entries()).map(([name, json]) => ({
        name, summary: saveSummary(json),
      }));
    },
    exportSlot(name) {
      return slots.get(name) || null;
    },
    importSlot(name, json) {
      deserializeGame(json);
      slots.set(name, typeof json === 'string' ? json : JSON.stringify(json));
      return { ok: true, name };
    },
  };
}
`,
    'test/combat.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../src/rng.mjs';
import { createPlayer, createMonster } from '../src/entities.mjs';
import {
  calculateDamage, strike, applyStatus, tickStatusEffects, hasStatus,
  removeStatus, isStunned, attemptFlee, fleeChance, describeStatuses, STATUS,
} from '../src/combat.mjs';

test('calculateDamage respects miss and crit chances', () => {
  const player = createPlayer('Hero', 0, 0);
  const orc = createMonster('orc', 1, 0, 1);
  const miss = calculateDamage(player, orc, createRng(1), { missChance: 1 });
  assert.equal(miss.hit, false);
  assert.equal(miss.damage, 0);
  const crit = calculateDamage(player, orc, createRng(1), { missChance: 0, critChance: 1 });
  assert.equal(crit.hit, true);
  assert.equal(crit.critical, true);
  assert.ok(crit.damage >= 1);
  const normal = calculateDamage(player, orc, createRng(1), { missChance: 0, critChance: 0 });
  assert.ok(crit.damage > normal.damage);
});

test('strike damages, kills, and awards xp to the player', () => {
  const rng = createRng('strike');
  const player = createPlayer('Hero', 0, 0);
  player.attack = 99;
  const rat = createMonster('rat', 1, 0, 1);
  let result = strike(player, rat, rng, { missChance: 0 });
  assert.equal(result.killed, true);
  assert.ok(result.xpAwarded > 0);
  assert.ok(player.xp > 0);
  result = strike(player, rat, rng);
  assert.equal(result.ok, false);
});

test('poison ticks down and expires, regen heals', () => {
  const player = createPlayer('Hero', 0, 0);
  applyStatus(player, STATUS.POISON, 2, 1);
  assert.equal(hasStatus(player, 'poison'), true);
  const hpBefore = player.hp;
  tickStatusEffects(player);
  assert.ok(player.hp < hpBefore);
  tickStatusEffects(player);
  assert.equal(hasStatus(player, 'poison'), false);
  player.hp = 10;
  applyStatus(player, STATUS.REGEN, 2, 1);
  tickStatusEffects(player);
  assert.ok(player.hp > 10);
  assert.throws(() => applyStatus(player, 'cursed', 2), RangeError);
});

test('reapplying a status refreshes instead of stacking', () => {
  const goblin = createMonster('goblin', 0, 0, 1);
  applyStatus(goblin, STATUS.POISON, 2, 1);
  const again = applyStatus(goblin, STATUS.POISON, 5, 2);
  assert.equal(again.refreshed, true);
  assert.equal(goblin.statusEffects.length, 1);
  assert.equal(goblin.statusEffects[0].turnsLeft, 5);
  assert.equal(removeStatus(goblin, 'poison'), true);
  assert.ok(describeStatuses(goblin).includes('no status'));
});

test('stunned attackers cannot strike and weakness lowers damage', () => {
  const rng = createRng('stun');
  const player = createPlayer('Hero', 0, 0);
  const orc = createMonster('orc', 1, 0, 1);
  applyStatus(player, STATUS.STUN, 2, 1);
  assert.equal(isStunned(player), true);
  const blocked = strike(player, orc, rng, { missChance: 0 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'stunned');
  removeStatus(player, 'stun');
  const strong = calculateDamage(player, orc, createRng(5), { missChance: 0, critChance: 0 });
  applyStatus(player, STATUS.WEAKNESS, 3, 1);
  const weak = calculateDamage(player, orc, createRng(5), { missChance: 0, critChance: 0 });
  assert.ok(weak.damage < strong.damage);
});

test('fleeing is easier with no or stunned opponents', () => {
  const player = createPlayer('Hero', 0, 0);
  const orc = createMonster('orc', 1, 0, 1);
  assert.equal(fleeChance(player, []), 1);
  const normal = fleeChance(player, [orc]);
  applyStatus(orc, STATUS.STUN, 2, 1);
  assert.ok(fleeChance(player, [orc]) > normal);
  const escaped = attemptFlee(player, [], createRng(3));
  assert.equal(escaped.escaped, true);
});

test('failed flee grants a free hit', () => {
  const rng = createRng('flee-fail');
  const player = createPlayer('Hero', 0, 0);
  player.hp = 2;
  applyStatus(player, STATUS.STUN, 5, 1);
  const troll = createMonster('troll', 1, 0, 1);
  let result = attemptFlee(player, [troll], rng);
  for (let i = 0; i < 30 && result.escaped; i += 1) {
    result = attemptFlee(player, [troll], rng);
  }
  assert.equal(result.escaped, false);
  assert.ok(result.events.length >= 1);
});
`,
    'test/inventory.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../src/rng.mjs';
import { createPlayer, createItem, createMonster, effectiveAttack } from '../src/entities.mjs';
import {
  addToInventory, inventoryWeight, canCarry, dropItem, countByKind,
  rollLoot, rollMonsterDrop, lootTable, describeInventoryDetailed,
  equipFromInventory, unequip, totalValue, sortInventory,
} from '../src/inventory.mjs';

test('weight limit blocks heavy hauls', () => {
  const player = createPlayer('Hero', 0, 0);
  player.capacity = 12;
  assert.equal(addToInventory(player, createItem('armor')).ok, true);
  const blocked = addToInventory(player, createItem('axe'));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'too-heavy');
  assert.ok(inventoryWeight(player) <= 12);
  assert.equal(canCarry(player, createItem('potion')), true);
});

test('gold banks without weight and value adds up', () => {
  const player = createPlayer('Hero', 0, 0);
  const weightBefore = inventoryWeight(player);
  const result = addToInventory(player, createItem('gold'));
  assert.equal(result.banked, true);
  assert.equal(inventoryWeight(player), weightBefore);
  assert.ok(totalValue(player) >= player.gold);
});

test('drop removes the item and places it on the floor', () => {
  const player = createPlayer('Hero', 4, 5);
  const sword = createItem('sword');
  addToInventory(player, sword);
  const dropped = dropItem(player, sword.id);
  assert.equal(dropped.ok, true);
  assert.equal(dropped.item.x, 4);
  assert.equal(dropped.item.y, 5);
  assert.equal(countByKind(player, 'sword'), 0);
  assert.equal(dropItem(player, 'missing').ok, false);
});

test('equip and unequip change effective attack', () => {
  const player = createPlayer('Hero', 0, 0);
  const axe = createItem('axe');
  addToInventory(player, axe);
  const base = effectiveAttack(player);
  assert.equal(equipFromInventory(player, axe.id).ok, true);
  assert.ok(effectiveAttack(player) > base);
  assert.equal(unequip(player, 'weapon').ok, true);
  assert.equal(effectiveAttack(player), base);
  assert.equal(unequip(player, 'weapon').ok, false);
});

test('loot tables roll real items and deepen with depth', () => {
  const rng = createRng('loot');
  const items = rollLoot(rng, 3, 20);
  assert.equal(items.length, 20);
  for (const item of items) assert.ok(item.name.length > 0);
  const shallowAxe = lootTable(1).find((e) => e.value === 'axe').weight;
  const deepAxe = lootTable(4).find((e) => e.value === 'axe').weight;
  assert.ok(deepAxe > shallowAxe);
});

test('monster drops land on the monster tile or not at all', () => {
  const rng = createRng('drops');
  const troll = createMonster('troll', 7, 8, 3);
  let drops = 0;
  for (let i = 0; i < 50; i += 1) {
    const drop = rollMonsterDrop(rng, troll, 3);
    if (drop) {
      drops += 1;
      assert.equal(drop.x, 7);
      assert.equal(drop.y, 8);
    }
  }
  assert.ok(drops > 20, 'trolls should usually drop loot');
});

test('detailed description and sorting work', () => {
  const player = createPlayer('Hero', 0, 0);
  addToInventory(player, createItem('sword'));
  const text = describeInventoryDetailed(player);
  assert.ok(text.includes('Carrying'));
  assert.ok(text.includes('short sword'));
  sortInventory(player);
  const names = player.inventory.map((item) => item.name);
  assert.deepEqual(names, [...names].sort());
});
`,
    'test/quests.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer } from '../src/entities.mjs';
import {
  createQuestLog, acceptQuest, recordQuestEvent, completeQuest,
  completableQuests, availableQuests, describeQuestLog, abandonQuest,
  questProgress, serializeQuestLog, deserializeQuestLog,
} from '../src/quests.mjs';

test('accepting quests validates ids and duplicates', () => {
  const log = createQuestLog();
  assert.equal(acceptQuest(log, 'rat-problem').ok, true);
  assert.equal(acceptQuest(log, 'rat-problem').ok, false);
  assert.equal(acceptQuest(log, 'nope').ok, false);
  assert.ok(availableQuests(log).every((q) => q.id !== 'rat-problem'));
});

test('kill events advance matching quests only', () => {
  const log = createQuestLog();
  acceptQuest(log, 'rat-problem');
  acceptQuest(log, 'goblin-menace');
  recordQuestEvent(log, { type: 'kill', target: 'rat' });
  assert.equal(questProgress(log, 'rat-problem').progress, 1);
  assert.equal(questProgress(log, 'goblin-menace').progress, 0);
  recordQuestEvent(log, { type: 'kill', target: 'rat' });
  recordQuestEvent(log, { type: 'kill', target: 'rat' });
  assert.equal(questProgress(log, 'rat-problem').done, true);
  assert.deepEqual(completableQuests(log).map((q) => q.id), ['rat-problem']);
});

test('completing a quest pays xp, gold and an item', () => {
  const log = createQuestLog();
  const player = createPlayer('Hero', 0, 0);
  acceptQuest(log, 'rat-problem');
  const early = completeQuest(log, 'rat-problem', player);
  assert.equal(early.ok, false);
  assert.equal(early.reason, 'incomplete');
  for (let i = 0; i < 3; i += 1) recordQuestEvent(log, { type: 'kill', target: 'rat' });
  const goldBefore = player.gold;
  const potionsBefore = player.inventory.filter((i) => i.kind === 'potion').length;
  const result = completeQuest(log, 'rat-problem', player);
  assert.equal(result.ok, true);
  assert.ok(player.xp > 0);
  assert.ok(player.gold > goldBefore);
  assert.ok(player.inventory.filter((i) => i.kind === 'potion').length > potionsBefore);
  assert.equal(completeQuest(log, 'rat-problem', player).ok, false);
});

test('collect, reach and survive quests track their events', () => {
  const log = createQuestLog();
  acceptQuest(log, 'treasure-hunter');
  acceptQuest(log, 'deep-delver');
  acceptQuest(log, 'endurance');
  recordQuestEvent(log, { type: 'collect', target: 'gold' });
  recordQuestEvent(log, { type: 'collect', target: 'potion' });
  assert.equal(questProgress(log, 'treasure-hunter').progress, 1);
  recordQuestEvent(log, { type: 'reach', target: 'stairs' });
  assert.equal(questProgress(log, 'deep-delver').done, true);
  recordQuestEvent(log, { type: 'survive', amount: 50 });
  assert.equal(questProgress(log, 'endurance').done, true);
});

test('any-kill quest counts every monster kind', () => {
  const log = createQuestLog();
  acceptQuest(log, 'monster-hunter');
  for (const kind of ['rat', 'bat', 'goblin', 'orc']) {
    recordQuestEvent(log, { type: 'kill', target: kind });
  }
  assert.equal(questProgress(log, 'monster-hunter').progress, 4);
});

test('abandon, describe and serialise the log', () => {
  const log = createQuestLog();
  acceptQuest(log, 'troll-slayer');
  assert.ok(describeQuestLog(log).includes('Troll Slayer'));
  assert.equal(abandonQuest(log, 'troll-slayer').ok, true);
  assert.equal(abandonQuest(log, 'troll-slayer').ok, false);
  acceptQuest(log, 'well-stocked');
  recordQuestEvent(log, { type: 'collect', target: 'potion' });
  const restored = deserializeQuestLog(JSON.parse(JSON.stringify(serializeQuestLog(log))));
  assert.equal(questProgress(restored, 'well-stocked').progress, 1);
  assert.deepEqual(deserializeQuestLog(null).completed, []);
});
`,
    'test/render.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/game.mjs';
import {
  healthBar, renderHud, renderAsciiMap, renderViewport,
  renderMessageLog, renderFrame, renderLegend, renderMonsterList, frameWidth,
} from '../src/render.mjs';

test('healthBar fills proportionally and clamps', () => {
  assert.equal(healthBar(10, 10, 10), '[##########]');
  assert.equal(healthBar(0, 10, 10), '[----------]');
  assert.equal(healthBar(5, 10, 10), '[#####-----]');
  assert.equal(healthBar(99, 10, 4), '[####]');
});

test('hud shows name, hp, turn and monsters left', () => {
  const game = createGame('hud', { name: 'Ada' });
  const hud = renderHud(game);
  assert.ok(hud.includes('Ada'));
  assert.ok(hud.includes('HP ' + game.player.hp + '/' + game.player.maxHp));
  assert.ok(hud.includes('Turn 0'));
  assert.ok(hud.includes('Monsters left ' + game.monsters.length));
});

test('ascii map matches dungeon size and marks the player', () => {
  const game = createGame('ascii');
  const lines = renderAsciiMap(game).split('\n');
  assert.equal(lines.length, game.map.height);
  for (const line of lines) assert.equal(line.length, game.map.width);
  assert.ok(lines.join('').includes('@'));
  assert.ok(lines.join('').includes('>'));
});

test('viewport centres on the player at the requested size', () => {
  const game = createGame('viewport');
  const lines = renderViewport(game, 21, 11).split('\n');
  assert.equal(lines.length, 11);
  for (const line of lines) assert.equal(line.length, 21);
  assert.equal(lines[5][10], '@');
});

test('message log shows only the latest messages', () => {
  const game = createGame('log');
  game.log = ['one', 'two', 'three', 'four'];
  const text = renderMessageLog(game, 2);
  assert.ok(!text.includes('one'));
  assert.ok(text.includes('> three'));
  assert.ok(text.includes('> four'));
  game.log = [];
  assert.ok(renderMessageLog(game).includes('no messages'));
});

test('frame combines hud, map and log and announces the end', () => {
  const game = createGame('frame');
  const frame = renderFrame(game, { legend: true });
  assert.ok(frame.includes('@'));
  assert.ok(frame.includes('stairs down'));
  assert.ok(frameWidth(frame) >= game.map.width);
  game.status = 'won';
  assert.ok(renderFrame(game).includes('Victory'));
  game.status = 'lost';
  assert.ok(renderFrame(game).includes('You died'));
  assert.ok(renderLegend().includes('troll'));
});

test('monster list names living monsters with positions', () => {
  const game = createGame('monsters');
  const text = renderMonsterList(game);
  assert.equal(text.split('\n').length, game.monsters.length);
  game.monsters = [];
  assert.ok(renderMonsterList(game).includes('No monsters'));
});
`,
    'test/save.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, saveGame, waitTurn } from '../src/game.mjs';
import {
  serializeGame, deserializeGame, checksum, verifyChecksum,
  isValidSave, saveSummary, createSaveSlots, SAVE_VERSION,
} from '../src/save.mjs';
import { createQuestLog, acceptQuest, recordQuestEvent } from '../src/quests.mjs';
import { applyStatus } from '../src/combat.mjs';

test('checksum is stable and detects edits', () => {
  assert.equal(checksum('dungeon'), checksum('dungeon'));
  assert.notEqual(checksum('dungeon'), checksum('dungeom'));
  assert.equal(verifyChecksum('dungeon', checksum('dungeon')), true);
  assert.equal(verifyChecksum('dungeon', 'deadbeef'), false);
});

test('serialize and deserialize round-trip a full game', () => {
  const game = createGame('save-roundtrip', { name: 'Ada' });
  waitTurn(game);
  const json = serializeGame(game);
  const loaded = deserializeGame(json);
  assert.equal(loaded.seed, 'save-roundtrip');
  assert.equal(loaded.turn, game.turn);
  assert.deepEqual(loaded.player, game.player);
  assert.equal(loaded.monsters.length, game.monsters.length);
  assert.equal(loaded.rng.next(), game.rng.next());
  assert.equal(isValidSave(json), true);
});

test('quest log and status effects survive saving', () => {
  const game = createGame('save-quests');
  game.quests = createQuestLog();
  acceptQuest(game.quests, 'rat-problem');
  recordQuestEvent(game.quests, { type: 'kill', target: 'rat' });
  applyStatus(game.player, 'poison', 3, 1);
  const loaded = deserializeGame(serializeGame(game));
  assert.equal(loaded.quests.active['rat-problem'].progress, 1);
  assert.equal(loaded.player.statusEffects[0].kind, 'poison');
});

test('tampered saves are rejected', () => {
  const game = createGame('tamper');
  const data = JSON.parse(serializeGame(game));
  data.payload = data.payload.replace('Hero', 'Haxx');
  assert.throws(() => deserializeGame(JSON.stringify(data)), /checksum/);
  assert.equal(isValidSave(JSON.stringify(data)), false);
  assert.equal(isValidSave('not json at all'), false);
});

test('future versions and foreign files are rejected clearly', () => {
  const game = createGame('versions');
  const data = JSON.parse(serializeGame(game));
  data.version = SAVE_VERSION + 1;
  assert.throws(() => deserializeGame(JSON.stringify(data)), RangeError);
  assert.throws(() => deserializeGame('{"kind":"other"}'), TypeError);
});

test('legacy version 1 core saves migrate', () => {
  const game = createGame('legacy');
  const legacy = saveGame(game);
  const loaded = deserializeGame(legacy);
  assert.equal(loaded.seed, 'legacy');
  assert.deepEqual(loaded.quests.completed, []);
  const summary = saveSummary(legacy);
  assert.equal(summary.kind, 'legacy');
});

test('save summary and slots work', () => {
  const slots = createSaveSlots();
  const game = createGame('slots', { name: 'Ada' });
  assert.equal(slots.load('a').ok, false);
  slots.save('a', game);
  assert.equal(slots.has('a'), true);
  const loaded = slots.load('a');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.game.player.name, 'Ada');
  const summary = saveSummary(slots.exportSlot('a'));
  assert.equal(summary.playerName, 'Ada');
  assert.equal(summary.checksumOk, true);
  assert.equal(slots.list().length, 1);
  slots.importSlot('b', slots.exportSlot('a'));
  assert.equal(slots.list().length, 2);
  assert.equal(slots.remove('b'), true);
});
`,
    'README.md': String.raw`# Terminal Roguelike

A complete, dependency-free terminal roguelike game engine in Node.js
(ES modules, Node 18+). Every dungeon is generated from a seed, so the
same seed always builds the same dungeon with the same monsters and loot.

## How to play

    node src/cli.mjs --seed my-dungeon --name Hero

Goal: reach the stairs down ('>') without dying. Bump into a monster to
attack it. Pick up loot by walking over it.

Commands (one per line, press Enter):

| Command | Action |
| --- | --- |
| 'w' 'a' 's' 'd' (or north/west/south/east) | move or attack |
| 'ddd' | chained moves in one line |
| '.' or 'wait' | wait one turn |
| 'u' or 'u potion' or 'u 2' | use an inventory item |
| 'i' | show inventory and gold |
| 'look' | redraw the dungeon |
| 'help' | show help |
| 'q' | quit |

Map legend: '@' you, '#' wall, '.' floor, '>' stairs down, '<' stairs up,
letters are monsters (r rat, b bat, g goblin, s skeleton, o orc, T troll),
'!' potion, '/' weapon, '[' armor, '$' gold, '?' scroll.

Piped input works too:

    printf 'd\nd\nq\n' | node src/cli.mjs --seed demo

## Run

    node src/cli.mjs --help
    node src/cli.mjs --seed 42

## Test

    npm test

Tests use the built-in 'node:test' runner; there are no dependencies
to install.

## Engine layout

- 'src/rng.mjs' - seeded RNG (mulberry32): next/int/range/pick/shuffle/
  chance/weightedPick/dice, with state save and restore.
- 'src/map.mjs' - dungeon generation: rooms, corridors, stairs, spawn
  points, walkability, line of sight, reachability, serialisation.
- 'src/entities.mjs' - player, monsters, items, combat, XP and levels,
  inventory, equipping.
- 'src/game.mjs' - turn loop: createGame(seed), movePlayer, monsterTurn,
  wait/use-item turns, win/lose, JSON save/load, rendering.
- 'src/combat.mjs' - damage calculation, criticals, status effects
  (poison/stun/regen/weakness/strength), fleeing.
- 'src/inventory.mjs' - weight-limited inventory, equipment, loot tables.
- 'src/quests.mjs' - quest definitions, accept/progress/complete, rewards.
- 'src/render.mjs' - ASCII map, viewport, HUD, health bar, message log.
- 'src/save.mjs' - versioned save files with checksum, legacy migration,
  in-memory save slots.
- 'src/cli.mjs' - playable terminal front end ('--seed', '--name', '--help').

## Using the engine from code

    import { createGame, movePlayer, renderGame } from './src/game.mjs';

    const game = createGame('my-seed');
    console.log(renderGame(game));
    const result = movePlayer(game, 'east');
    console.log(result.events.join('\n'));

    import { serializeGame, deserializeGame } from './src/save.mjs';
    const restored = deserializeGame(serializeGame(game));
`,
  };
}

export default gameFiles;
