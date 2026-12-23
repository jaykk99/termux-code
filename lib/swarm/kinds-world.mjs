// Deterministic generators for world and domain module kinds.
// Each generator returns self-contained ESM code plus node:test tests.

function esc(value) {
  return String(value == null ? "" : value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}
function infoLines(ctx, kind, description) {
  const P = ctx.pascal;
  const C = ctx.camel;
  return [
    "export const " + C + "Info = Object.freeze({",
    '  name: "' + esc(ctx.name) + '",',
    '  kind: "' + kind + '",',
    '  domain: "' + esc(ctx.domain || ctx.name) + '",',
    '  description: "' + esc(description) + '",',
    "  version: 1,",
    "});",
    "export function create" + P + "(options) {",
    "  return new " + P + "(options || {});",
    "}",
  ].join("\n");
}
function testHead(ctx) {
  return [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    "import { create" + ctx.pascal + ", " + ctx.pascal + ' } from "' + ctx.importPath + '";',
    "",
  ].join("\n");
}
function approxHelper() {
  return "function approx(a, b, eps) { assert.ok(Math.abs(a - b) < (eps || 1e-9), String(a) + \" !~= \" + String(b)); }\n";
}

function vectorKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: vector math for ${ctx.domain || ctx.name}
function num(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(label + " must be a finite number");
  return n;
}
function coerce(input, label) {
  if (input instanceof ${P}) return input;
  if (Array.isArray(input)) return new ${P}(input[0] || 0, input[1] || 0, input[2] || 0);
  if (input && typeof input === "object") return new ${P}(input.x || 0, input.y || 0, input.z || 0);
  throw new TypeError((label || "vector") + " must be a vector, array, or {x,y,z}");
}
export class ${P} {
  constructor(x, y, z) {
    if (x && typeof x === "object") {
      const v = Array.isArray(x) ? { x: x[0], y: x[1], z: x[2] } : x;
      this.x = num(v.x || 0, "x");
      this.y = num(v.y || 0, "y");
      this.z = num(v.z || 0, "z");
    } else {
      this.x = num(x || 0, "x");
      this.y = num(y || 0, "y");
      this.z = num(z || 0, "z");
    }
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
  }
  static create(x, y, z) { return new ${P}(x, y, z); }
  static from(input) { return coerce(input).clone(); }
  static zero() { return new ${P}(0, 0, 0); }
  static add(a, b) { return coerce(a).add(b); }
  static sub(a, b) { return coerce(a).sub(b); }
  static scale(a, s) { return coerce(a).scale(s); }
  static dot(a, b) { return coerce(a).dot(b); }
  static cross(a, b) { return coerce(a).cross(b); }
  static lerp(a, b, t) { return coerce(a).lerp(b, t); }
  create(x, y, z) { return new ${P}(x, y, z); }
  clone() { return new ${P}(this.x, this.y, this.z); }
  set(x, y, z) {
    const v = coerce(x && typeof x === "object" ? x : { x: x, y: y, z: z });
    this.x = v.x; this.y = v.y; this.z = v.z;
    return this;
  }
  add(other) {
    const v = coerce(other, "addend");
    return new ${P}(this.x + v.x, this.y + v.y, this.z + v.z);
  }
  sub(other) {
    const v = coerce(other, "subtrahend");
    return new ${P}(this.x - v.x, this.y - v.y, this.z - v.z);
  }
  subtract(other) { return this.sub(other); }
  scale(factor) {
    const s = num(factor, "scale factor");
    return new ${P}(this.x * s, this.y * s, this.z * s);
  }
  divide(divisor) {
    const d = num(divisor, "divisor");
    if (d === 0) throw new RangeError("cannot divide a vector by zero");
    return this.scale(1 / d);
  }
  negate() { return this.scale(-1); }
  dot(other) {
    const v = coerce(other, "dot operand");
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }
  cross(other) {
    const v = coerce(other, "cross operand");
    return new ${P}(
      this.y * v.z - this.z * v.y,
      this.z * v.x - this.x * v.z,
      this.x * v.y - this.y * v.x
    );
  }
  lengthSquared() { return this.dot(this); }
  length() { return Math.sqrt(this.lengthSquared()); }
  magnitude() { return this.length(); }
  normalize() {
    const len = this.length();
    if (len === 0) return new ${P}(0, 0, 0);
    return this.scale(1 / len);
  }
  normalized() { return this.normalize(); }
  rotate(angle) {
    const a = num(angle, "angle");
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new ${P}(this.x * c - this.y * s, this.x * s + this.y * c, this.z);
  }
  angle() { return Math.atan2(this.y, this.x); }
  angleTo(other) {
    const v = coerce(other, "angle operand");
    const denom = this.length() * v.length();
    if (denom === 0) return 0;
    const ratio = Math.max(-1, Math.min(1, this.dot(v) / denom));
    return Math.acos(ratio);
  }
  distance(other) { return this.sub(other).length(); }
  distanceSquared(other) { return this.sub(other).lengthSquared(); }
  lerp(other, t) {
    const v = coerce(other, "lerp target");
    const k = num(t, "lerp t");
    return new ${P}(
      this.x + (v.x - this.x) * k,
      this.y + (v.y - this.y) * k,
      this.z + (v.z - this.z) * k
    );
  }
  clamp(min, max) {
    const lo = coerce(min, "clamp min");
    const hi = coerce(max, "clamp max");
    const pick = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
    return new ${P}(pick(this.x, lo.x, hi.x), pick(this.y, lo.y, hi.y), pick(this.z, lo.z, hi.z));
  }
  clampLength(maxLength) {
    const max = num(maxLength, "maxLength");
    if (max < 0) throw new RangeError("maxLength must not be negative");
    const len = this.length();
    if (len <= max || len === 0) return this.clone();
    return this.scale(max / len);
  }
  reflect(normal) {
    const n = coerce(normal, "normal").normalize();
    return this.sub(n.scale(2 * this.dot(n)));
  }
  project(other) {
    const v = coerce(other, "projection axis");
    const denom = v.lengthSquared();
    if (denom === 0) return new ${P}(0, 0, 0);
    return v.scale(this.dot(v) / denom);
  }
  equals(other, eps) {
    const v = coerce(other, "comparison");
    const e = eps == null ? 1e-12 : num(eps, "epsilon");
    return Math.abs(this.x - v.x) <= e && Math.abs(this.y - v.y) <= e && Math.abs(this.z - v.z) <= e;
  }
  isZero(eps) { return this.equals(new ${P}(0, 0, 0), eps); }
  toArray() { return [this.x, this.y, this.z]; }
  toObject() { return { x: this.x, y: this.y, z: this.z }; }
  toString() { return "${esc(ctx.name)}(" + this.x + ", " + this.y + ", " + this.z + ")"; }
}
` + infoLines(ctx, "vector", "Vector math module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + approxHelper() + `
test("${ctx.name} create and add/sub", () => {
  const a = create${P}({ x: 1, y: 2, z: 3 });
  assert.ok(a instanceof ${P});
  assert.deepEqual(a.add({ x: 4, y: 5, z: 6 }).toArray(), [5, 7, 9]);
  assert.deepEqual(a.sub([1, 1, 1]).toArray(), [0, 1, 2]);
  assert.deepEqual(a.create(7, 8, 9).toArray(), [7, 8, 9]);
});
test("${ctx.name} scale dot cross", () => {
  const a = create${P}({ x: 1, y: 0, z: 0 });
  const b = create${P}({ x: 0, y: 1, z: 0 });
  assert.deepEqual(a.scale(3).toArray(), [3, 0, 0]);
  assert.equal(a.dot(b), 0);
  assert.deepEqual(a.cross(b).toArray(), [0, 0, 1]);
});
test("${ctx.name} length normalize distance", () => {
  const a = create${P}({ x: 3, y: 4 });
  approx(a.length(), 5);
  approx(a.normalize().length(), 1);
  approx(a.distance({ x: 0, y: 0 }), 5);
  assert.deepEqual(create${P}({}).normalize().toArray(), [0, 0, 0]);
});
test("${ctx.name} rotate and lerp", () => {
  const a = create${P}({ x: 1, y: 0 });
  const r = a.rotate(Math.PI / 2);
  approx(r.x, 0); approx(r.y, 1);
  assert.deepEqual(a.lerp({ x: 3, y: 2 }, 0.5).toArray(), [2, 1, 0]);
});
test("${ctx.name} clamp and statics", () => {
  const a = create${P}({ x: -5, y: 5, z: 1 });
  assert.deepEqual(a.clamp({ x: 0, y: 0, z: 0 }, { x: 2, y: 2, z: 2 }).toArray(), [0, 2, 1]);
  assert.deepEqual(${P}.add({ x: 1, y: 1 }, { x: 2, y: 2 }).toArray(), [3, 3, 0]);
  approx(a.clampLength(1).length(), 1);
});
test("${ctx.name} rejects bad input", () => {
  assert.throws(() => create${P}({ x: "nope" }), TypeError);
  assert.throws(() => create${P}({ x: 1 }).divide(0), RangeError);
});
`;
  return { code, test };
}

function bodiesKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: rigid body collection for ${ctx.domain || ctx.name}
function num(value, fallback, label) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(label + " must be a finite number");
  return n;
}
function gravityVector(gravity) {
  if (gravity == null) return { x: 0, y: -9.8 };
  if (typeof gravity === "number") return { x: 0, y: gravity };
  return { x: num(gravity.x, 0, "gravity.x"), y: num(gravity.y, 0, "gravity.y") };
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.gravity = gravityVector(opts.gravity);
    this.bodies = new Map();
    this.nextId = 1;
    this.time = 0;
    this.stepCount = 0;
    if (Array.isArray(opts.bodies)) for (const b of opts.bodies) this.addBody(b);
  }
  addBody(spec) {
    const input = spec || {};
    const mass = num(input.mass, 1, "mass");
    if (mass <= 0) throw new RangeError("mass must be positive");
    const radius = num(input.radius, 1, "radius");
    if (radius < 0) throw new RangeError("radius must not be negative");
    const id = input.id != null ? String(input.id) : "body-" + this.nextId++;
    if (this.bodies.has(id)) throw new Error("${esc(ctx.name)} duplicate body id: " + id);
    if (input.id != null && id.startsWith("body-")) {
      const n = Number(id.slice(5));
      if (Number.isInteger(n) && n >= this.nextId) this.nextId = n + 1;
    }
    const body = {
      id: id,
      x: num(input.x, 0, "x"),
      y: num(input.y, 0, "y"),
      vx: num(input.vx, 0, "vx"),
      vy: num(input.vy, 0, "vy"),
      ax: num(input.ax, 0, "ax"),
      ay: num(input.ay, 0, "ay"),
      mass: mass,
      radius: radius,
      restitution: num(input.restitution, 0, "restitution"),
      fixed: Boolean(input.fixed),
      label: input.label != null ? String(input.label) : id,
    };
    this.bodies.set(id, body);
    return body;
  }
  add(spec) { return this.addBody(spec); }
  get(id) { return this.bodies.get(String(id)) || null; }
  has(id) { return this.bodies.has(String(id)); }
  remove(id) { return this.bodies.delete(String(id)); }
  removeBody(id) { return this.remove(id); }
  clear() { this.bodies.clear(); this.time = 0; this.stepCount = 0; }
  list() { return Array.from(this.bodies.values()); }
  ids() { return Array.from(this.bodies.keys()); }
  get size() { return this.bodies.size; }
  count() { return this.bodies.size; }
  applyForce(id, force) {
    const body = this.get(id);
    if (!body) throw new Error("${esc(ctx.name)} unknown body: " + id);
    if (body.fixed) return body;
    body.ax += num(force && force.x, 0, "force.x") / body.mass;
    body.ay += num(force && force.y, 0, "force.y") / body.mass;
    return body;
  }
  applyImpulse(id, impulse) {
    const body = this.get(id);
    if (!body) throw new Error("${esc(ctx.name)} unknown body: " + id);
    if (body.fixed) return body;
    body.vx += num(impulse && impulse.x, 0, "impulse.x") / body.mass;
    body.vy += num(impulse && impulse.y, 0, "impulse.y") / body.mass;
    return body;
  }
  step(dt, options) {
    const stepSize = num(dt, 0, "dt");
    if (stepSize < 0) throw new RangeError("dt must not be negative");
    const opts = options || {};
    const gravity = gravityVector(opts.gravity == null ? this.gravity : opts.gravity);
    const damping = num(opts.damping, 0, "damping");
    if (damping < 0 || damping > 1) throw new RangeError("damping must be between 0 and 1");
    for (const body of this.bodies.values()) {
      if (body.fixed) { body.ax = 0; body.ay = 0; continue; }
      const ax = gravity.x + body.ax;
      const ay = gravity.y + body.ay;
      body.vx += ax * stepSize;
      body.vy += ay * stepSize;
      if (damping > 0) {
        const keep = Math.max(0, 1 - damping * stepSize);
        body.vx *= keep;
        body.vy *= keep;
      }
      body.x += body.vx * stepSize;
      body.y += body.vy * stepSize;
      body.ax = 0;
      body.ay = 0;
    }
    this.time += stepSize;
    this.stepCount += 1;
    return this.list();
  }
  run(seconds, dt, options) {
    const total = num(seconds, 0, "seconds");
    const stepSize = dt == null ? 1 / 60 : num(dt, 0, "dt");
    if (total < 0 || stepSize <= 0) throw new RangeError("seconds and dt must be positive");
    let elapsed = 0;
    while (elapsed < total - 1e-12) {
      const h = Math.min(stepSize, total - elapsed);
      this.step(h, options);
      elapsed += h;
    }
    return this.list();
  }
  momentum() {
    let x = 0; let y = 0;
    for (const b of this.bodies.values()) { x += b.mass * b.vx; y += b.mass * b.vy; }
    return { x: x, y: y };
  }
  kineticEnergy() {
    let total = 0;
    for (const b of this.bodies.values()) total += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy);
    return total;
  }
  totalMass() {
    let total = 0;
    for (const b of this.bodies.values()) total += b.mass;
    return total;
  }
  centerOfMass() {
    const mass = this.totalMass();
    if (mass === 0) return { x: 0, y: 0 };
    let x = 0; let y = 0;
    for (const b of this.bodies.values()) { x += b.mass * b.x; y += b.mass * b.y; }
    return { x: x / mass, y: y / mass };
  }
  stats() {
    return {
      name: this.moduleName, domain: this.domain, count: this.size,
      time: this.time, steps: this.stepCount, totalMass: this.totalMass(),
      momentum: this.momentum(), kineticEnergy: this.kineticEnergy(),
      centerOfMass: this.centerOfMass(),
    };
  }
  snapshot() {
    return {
      name: this.moduleName, time: this.time, stepCount: this.stepCount,
      nextId: this.nextId, gravity: { x: this.gravity.x, y: this.gravity.y },
      bodies: this.list().map(function (b) { return Object.assign({}, b); }),
    };
  }
  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.bodies)) throw new TypeError("snapshot with bodies array required");
    this.bodies.clear();
    this.time = num(snapshot.time, 0, "snapshot.time");
    this.stepCount = num(snapshot.stepCount, 0, "snapshot.stepCount");
    this.nextId = num(snapshot.nextId, 1, "snapshot.nextId");
    if (snapshot.gravity) this.gravity = gravityVector(snapshot.gravity);
    for (const b of snapshot.bodies) this.addBody(Object.assign({}, b));
    return this;
  }
}
` + infoLines(ctx, "bodies", "Body collection module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + approxHelper() + `
test("${ctx.name} add get list remove", () => {
  const w = create${P}();
  assert.ok(w instanceof ${P});
  const a = w.addBody({ x: 1, y: 2, vx: 3, vy: 4, mass: 2, radius: 0.5 });
  assert.equal(w.get(a.id), a);
  assert.equal(w.list().length, 1);
  assert.equal(w.remove(a.id), true);
  assert.equal(w.get(a.id), null);
});
test("${ctx.name} step integrates gravity", () => {
  const w = create${P}({ gravity: { x: 0, y: -10 } });
  const a = w.addBody({ x: 0, y: 100, vx: 5, vy: 0 });
  w.step(1);
  approx(a.vy, -10); approx(a.x, 5); approx(a.y, 90);
  w.step(1, { gravity: { x: 0, y: 0 } });
  approx(a.y, 80);
});
test("${ctx.name} momentum and kinetic energy", () => {
  const w = create${P}();
  w.addBody({ vx: 2, vy: 0, mass: 3 });
  w.addBody({ vx: -1, vy: 4, mass: 1 });
  assert.deepEqual(w.momentum(), { x: 5, y: 4 });
  approx(w.kineticEnergy(), 0.5 * 3 * 4 + 0.5 * 1 * 17);
  approx(w.totalMass(), 4);
});
test("${ctx.name} fixed bodies and forces", () => {
  const w = create${P}({ gravity: 0 });
  const a = w.addBody({ x: 0, y: 0, mass: 2 });
  const f = w.addBody({ x: 9, y: 9, fixed: true });
  w.applyForce(a.id, { x: 4, y: 0 });
  w.step(1, { gravity: 0 });
  approx(a.vx, 2); approx(a.x, 2);
  approx(f.x, 9);
});
test("${ctx.name} snapshot restore and validation", () => {
  const w = create${P}();
  w.addBody({ id: "hero", x: 3, y: 4 });
  const snap = w.snapshot();
  w.clear();
  assert.equal(w.size, 0);
  w.restore(snap);
  assert.equal(w.get("hero").x, 3);
  assert.throws(() => w.addBody({ mass: 0 }), RangeError);
  assert.throws(() => w.addBody({ id: "hero" }), /duplicate/);
});
test("${ctx.name} center of mass and run", () => {
  const w = create${P}({ gravity: 0 });
  w.addBody({ x: 0, y: 0, mass: 1, vx: 1 });
  w.addBody({ x: 10, y: 0, mass: 1 });
  approx(w.centerOfMass().x, 5);
  w.run(2, 0.5, { gravity: 0 });
  approx(w.list()[0].x, 2);
  assert.equal(w.stats().count, 2);
});
`;
  return { code, test };
}

function forcesKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: force models for ${ctx.domain || ctx.name}
function num(value, fallback, label) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(label + " must be a finite number");
  return n;
}
function vec(input, label) {
  if (!input || typeof input !== "object") throw new TypeError(label + " must be an object");
  return { x: num(input.x, 0, label + ".x"), y: num(input.y, 0, label + ".y") };
}
export function gravityForce(body, gravity) {
  const mass = num(body && body.mass, 1, "mass");
  let g;
  if (gravity == null) g = { x: 0, y: -9.8 };
  else if (typeof gravity === "number") g = { x: 0, y: gravity };
  else g = vec(gravity, "gravity");
  return { x: mass * g.x, y: mass * g.y };
}
export function springForce(body, anchor, stiffness, restLength) {
  const pos = vec(body, "body");
  const target = vec(anchor, "anchor");
  const k = num(stiffness, 1, "stiffness");
  const rest = num(restLength, 0, "restLength");
  const dx = pos.x - target.x;
  const dy = pos.y - target.y;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return { x: 0, y: 0 };
  const magnitude = -k * (dist - rest);
  return { x: (dx / dist) * magnitude, y: (dy / dist) * magnitude };
}
export function dragForce(body, coefficient) {
  const c = num(coefficient, 0.1, "drag coefficient");
  const vx = num(body && body.vx, 0, "vx");
  const vy = num(body && body.vy, 0, "vy");
  const speed = Math.hypot(vx, vy);
  return { x: -c * speed * vx, y: -c * speed * vy };
}
export function linearDragForce(body, coefficient) {
  const c = num(coefficient, 0.1, "drag coefficient");
  return { x: -c * num(body && body.vx, 0, "vx"), y: -c * num(body && body.vy, 0, "vy") };
}
export function windForce(body, wind, coefficient) {
  const c = num(coefficient, 1, "wind coefficient");
  const w = vec(wind, "wind");
  const vx = num(body && body.vx, 0, "vx");
  const vy = num(body && body.vy, 0, "vy");
  return { x: c * (w.x - vx), y: c * (w.y - vy) };
}
export function frictionForce(body, coefficient, normalForce) {
  const mu = num(coefficient, 0.1, "friction coefficient");
  const normal = num(normalForce, Math.abs(num(body && body.mass, 1, "mass") * 9.8), "normalForce");
  const vx = num(body && body.vx, 0, "vx");
  const vy = num(body && body.vy, 0, "vy");
  const speed = Math.hypot(vx, vy);
  if (speed === 0) return { x: 0, y: 0 };
  const magnitude = mu * normal;
  return { x: -(vx / speed) * magnitude, y: -(vy / speed) * magnitude };
}
export function thrustForce(direction, magnitude) {
  const d = vec(direction, "direction");
  const len = Math.hypot(d.x, d.y);
  const m = num(magnitude, 1, "magnitude");
  if (len === 0) return { x: 0, y: 0 };
  return { x: (d.x / len) * m, y: (d.y / len) * m };
}
export function attractionForce(body, target, strength, minDistance) {
  const pos = vec(body, "body");
  const t = vec(target, "target");
  const s = num(strength, 1, "strength");
  const minD = num(minDistance, 0.001, "minDistance");
  const dx = t.x - pos.x;
  const dy = t.y - pos.y;
  const dist = Math.max(minD, Math.hypot(dx, dy));
  const magnitude = s / (dist * dist);
  return { x: (dx / dist) * magnitude, y: (dy / dist) * magnitude };
}
export function sumForces(forces) {
  let x = 0; let y = 0;
  for (const f of forces || []) { const v = vec(f, "force"); x += v.x; y += v.y; }
  return { x: x, y: y };
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.gravity = opts.gravity == null ? { x: 0, y: -9.8 } : opts.gravity;
    this.registry = new Map();
    this.applications = 0;
    if (opts.registerDefaults !== false) this.registerDefaults();
  }
  registerDefaults() {
    const self = this;
    this.register("gravity", function (body) { return gravityForce(body, self.gravity); });
    this.register("drag", function (body, opts) { return dragForce(body, opts && opts.coefficient); });
    this.register("wind", function (body, opts) {
      return windForce(body, (opts && opts.wind) || { x: 0, y: 0 }, opts && opts.coefficient);
    });
    return this;
  }
  register(name, fn) {
    if (!name || typeof fn !== "function") throw new TypeError("register needs a name and a function");
    this.registry.set(String(name), fn);
    return this;
  }
  unregister(name) { return this.registry.delete(String(name)); }
  has(name) { return this.registry.has(String(name)); }
  listForces() { return Array.from(this.registry.keys()); }
  gravityForce(body, gravity) { return gravityForce(body, gravity == null ? this.gravity : gravity); }
  springForce(body, anchor, stiffness, restLength) { return springForce(body, anchor, stiffness, restLength); }
  dragForce(body, coefficient) { return dragForce(body, coefficient); }
  windForce(body, wind, coefficient) { return windForce(body, wind, coefficient); }
  frictionForce(body, coefficient, normalForce) { return frictionForce(body, coefficient, normalForce); }
  thrustForce(direction, magnitude) { return thrustForce(direction, magnitude); }
  attractionForce(body, target, strength, minDistance) { return attractionForce(body, target, strength, minDistance); }
  resolveForce(body, entry) {
    if (typeof entry === "function") return vec(entry(body), "force result");
    if (typeof entry === "string") {
      const fn = this.registry.get(entry);
      if (!fn) throw new Error("${esc(ctx.name)} unknown force: " + entry);
      return vec(fn(body, {}), "force result");
    }
    if (entry && typeof entry === "object" && entry.name) {
      const fn = this.registry.get(String(entry.name));
      if (!fn) throw new Error("${esc(ctx.name)} unknown force: " + entry.name);
      return vec(fn(body, entry.options || entry), "force result");
    }
    return vec(entry, "force");
  }
  totalForce(body, forces) {
    const list = forces == null ? this.listForces() : forces;
    const resolved = [];
    for (const entry of list) resolved.push(this.resolveForce(body, entry));
    return sumForces(resolved);
  }
  applyAll(body, forces, dt) {
    if (!body || typeof body !== "object") throw new TypeError("body object required");
    const step = num(dt, 1, "dt");
    if (step < 0) throw new RangeError("dt must not be negative");
    const mass = num(body.mass, 1, "mass");
    if (mass <= 0) throw new RangeError("mass must be positive");
    const total = this.totalForce(body, forces);
    body.vx = num(body.vx, 0, "vx") + (total.x / mass) * step;
    body.vy = num(body.vy, 0, "vy") + (total.y / mass) * step;
    body.x = num(body.x, 0, "x") + body.vx * step;
    body.y = num(body.y, 0, "y") + body.vy * step;
    this.applications += 1;
    return { body: body, force: total, acceleration: { x: total.x / mass, y: total.y / mass } };
  }
  apply(body, forces, dt) { return this.applyAll(body, forces, dt); }
  stats() {
    return { name: this.moduleName, domain: this.domain, registered: this.listForces(), applications: this.applications };
  }
}
` + infoLines(ctx, "forces", "Force models module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + approxHelper() + `
test("${ctx.name} gravity force scales with mass", () => {
  const f = create${P}();
  assert.ok(f instanceof ${P});
  assert.deepEqual(f.gravityForce({ mass: 2 }, { x: 0, y: -10 }), { x: 0, y: -20 });
  assert.deepEqual(f.gravityForce({ mass: 1 }, -5), { x: 0, y: -5 });
});
test("${ctx.name} spring force pulls toward anchor", () => {
  const f = create${P}();
  const force = f.springForce({ x: 10, y: 0 }, { x: 0, y: 0 }, 2, 0);
  approx(force.x, -20); approx(force.y, 0);
  assert.deepEqual(f.springForce({ x: 0, y: 0 }, { x: 0, y: 0 }, 2, 0), { x: 0, y: 0 });
});
test("${ctx.name} drag and wind oppose relative motion", () => {
  const f = create${P}();
  const drag = f.dragForce({ vx: 3, vy: 4 }, 0.1);
  assert.ok(drag.x < 0 && drag.y < 0);
  assert.deepEqual(f.windForce({ vx: 1, vy: 1 }, { x: 3, y: 5 }, 2), { x: 4, y: 8 });
});
test("${ctx.name} registry applyAll integrates", () => {
  const f = create${P}({ gravity: { x: 0, y: -10 } });
  assert.ok(f.listForces().includes("gravity"));
  const body = { x: 0, y: 100, vx: 0, vy: 0, mass: 2 };
  const result = f.applyAll(body, ["gravity"], 1);
  approx(body.vy, -10); approx(body.y, 90);
  approx(result.force.y, -20);
});
test("${ctx.name} custom forces and raw vectors", () => {
  const f = create${P}({ registerDefaults: false });
  f.register("push", () => ({ x: 4, y: 0 }));
  const body = { x: 0, y: 0, vx: 0, vy: 0, mass: 2 };
  f.applyAll(body, ["push", { x: 0, y: 2 }], 1);
  approx(body.vx, 2); approx(body.vy, 1);
  assert.equal(f.unregister("push"), true);
  assert.throws(() => f.applyAll(body, ["push"], 1), /unknown force/);
});
test("${ctx.name} friction and thrust", () => {
  const f = create${P}();
  const fr = f.frictionForce({ vx: 10, vy: 0, mass: 1 }, 0.5, 10);
  approx(fr.x, -5);
  assert.deepEqual(f.thrustForce({ x: 0, y: 5 }, 10), { x: 0, y: 10 });
});
`;
  return { code, test };
}

function collisionKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: collision detection for ${ctx.domain || ctx.name}
function num(value, fallback, label) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(label + " must be a finite number");
  return n;
}
function circle(input, label) {
  if (!input || typeof input !== "object") throw new TypeError(label + " must be an object");
  return {
    x: num(input.x, 0, label + ".x"), y: num(input.y, 0, label + ".y"),
    radius: num(input.radius, 1, label + ".radius"),
  };
}
function box(input, label) {
  if (!input || typeof input !== "object") throw new TypeError(label + " must be an object");
  const width = num(input.width, num(input.w, 0, label + ".w"), label + ".width");
  const height = num(input.height, num(input.h, 0, label + ".h"), label + ".height");
  return { x: num(input.x, 0, label + ".x"), y: num(input.y, 0, label + ".y"), width: width, height: height };
}
export function circlesOverlap(a, b) {
  const ca = circle(a, "a");
  const cb = circle(b, "b");
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const radii = ca.radius + cb.radius;
  return dx * dx + dy * dy < radii * radii;
}
export function circleDistance(a, b) {
  const ca = circle(a, "a");
  const cb = circle(b, "b");
  return Math.hypot(cb.x - ca.x, cb.y - ca.y) - ca.radius - cb.radius;
}
export function aabbOverlap(a, b) {
  const ba = box(a, "a");
  const bb = box(b, "b");
  return ba.x < bb.x + bb.width && ba.x + ba.width > bb.x &&
    ba.y < bb.y + bb.height && ba.y + ba.height > bb.y;
}
export function pointInCircle(point, c) {
  const p = circle(point, "point");
  const cc = circle(c, "circle");
  return Math.hypot(p.x - cc.x, p.y - cc.y) <= cc.radius;
}
export function pointInAabb(point, b) {
  const bb = box(b, "box");
  const x = num(point && point.x, 0, "point.x");
  const y = num(point && point.y, 0, "point.y");
  return x >= bb.x && x <= bb.x + bb.width && y >= bb.y && y <= bb.y + bb.height;
}
export function circleAabbOverlap(c, b) {
  const cc = circle(c, "circle");
  const bb = box(b, "box");
  const nearestX = Math.max(bb.x, Math.min(cc.x, bb.x + bb.width));
  const nearestY = Math.max(bb.y, Math.min(cc.y, bb.y + bb.height));
  const dx = cc.x - nearestX;
  const dy = cc.y - nearestY;
  return dx * dx + dy * dy < cc.radius * cc.radius;
}
export function resolveCircleCollision(a, b, restitution) {
  if (!a || !b) throw new TypeError("two bodies required");
  const e = restitution == null ? num(a.restitution, num(b.restitution, 0, "restitution"), "restitution") : num(restitution, 0, "restitution");
  if (e < 0 || e > 1) throw new RangeError("restitution must be between 0 and 1");
  const ca = circle(a, "a");
  const cb = circle(b, "b");
  let dx = cb.x - ca.x;
  let dy = cb.y - ca.y;
  let dist = Math.hypot(dx, dy);
  const radii = ca.radius + cb.radius;
  if (dist >= radii) return { collided: false, overlap: 0, normal: { x: 0, y: 0 } };
  if (dist === 0) { dx = 1; dy = 0; dist = 0.000001; }
  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = radii - dist;
  const massA = a.fixed ? Infinity : num(a.mass, 1, "a.mass");
  const massB = b.fixed ? Infinity : num(b.mass, 1, "b.mass");
  const invA = massA === Infinity ? 0 : 1 / massA;
  const invB = massB === Infinity ? 0 : 1 / massB;
  const invTotal = invA + invB;
  if (invTotal === 0) return { collided: true, overlap: overlap, normal: { x: nx, y: ny } };
  a.x -= nx * overlap * (invA / invTotal);
  a.y -= ny * overlap * (invA / invTotal);
  b.x += nx * overlap * (invB / invTotal);
  b.y += ny * overlap * (invB / invTotal);
  const rvx = num(b.vx, 0, "b.vx") - num(a.vx, 0, "a.vx");
  const rvy = num(b.vy, 0, "b.vy") - num(a.vy, 0, "a.vy");
  const velAlongNormal = rvx * nx + rvy * ny;
  let impulse = 0;
  if (velAlongNormal < 0) {
    impulse = (-(1 + e) * velAlongNormal) / invTotal;
    a.vx = num(a.vx, 0, "a.vx") - impulse * invA * nx;
    a.vy = num(a.vy, 0, "a.vy") - impulse * invA * ny;
    b.vx = num(b.vx, 0, "b.vx") + impulse * invB * nx;
    b.vy = num(b.vy, 0, "b.vy") + impulse * invB * ny;
  }
  return { collided: true, overlap: overlap, normal: { x: nx, y: ny }, impulse: impulse };
}
export function findPairs(bodies) {
  const list = bodies || [];
  const pairs = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (circlesOverlap(list[i], list[j])) pairs.push([list[i], list[j]]);
    }
  }
  return pairs;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.restitution = num(opts.restitution, 0, "restitution");
    this.resolutions = 0;
    this.checks = 0;
  }
  circlesOverlap(a, b) { this.checks += 1; return circlesOverlap(a, b); }
  aabbOverlap(a, b) { this.checks += 1; return aabbOverlap(a, b); }
  circleAabbOverlap(c, b) { this.checks += 1; return circleAabbOverlap(c, b); }
  pointInCircle(point, c) { return pointInCircle(point, c); }
  pointInAabb(point, b) { return pointInAabb(point, b); }
  circleDistance(a, b) { return circleDistance(a, b); }
  resolveCircleCollision(a, b, restitution) {
    const result = resolveCircleCollision(a, b, restitution == null ? this.restitution : restitution);
    if (result.collided) this.resolutions += 1;
    return result;
  }
  resolve(a, b, restitution) { return this.resolveCircleCollision(a, b, restitution); }
  findPairs(bodies) { this.checks += 1; return findPairs(bodies); }
  resolveAll(bodies, restitution) {
    const pairs = this.findPairs(bodies);
    const results = [];
    for (const pair of pairs) results.push(this.resolveCircleCollision(pair[0], pair[1], restitution));
    return results;
  }
  sweepCircle(body, others) {
    const hits = [];
    for (const other of others || []) {
      if (other !== body && circlesOverlap(body, other)) hits.push(other);
    }
    return hits;
  }
  stats() {
    return { name: this.moduleName, domain: this.domain, checks: this.checks, resolutions: this.resolutions, restitution: this.restitution };
  }
}
` + infoLines(ctx, "collision", "Collision module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + approxHelper() + `
test("${ctx.name} circles overlap", () => {
  const c = create${P}();
  assert.ok(c instanceof ${P});
  assert.equal(c.circlesOverlap({ x: 0, y: 0, radius: 2 }, { x: 3, y: 0, radius: 2 }), true);
  assert.equal(c.circlesOverlap({ x: 0, y: 0, radius: 1 }, { x: 5, y: 0, radius: 1 }), false);
  approx(c.circleDistance({ x: 0, y: 0, radius: 1 }, { x: 5, y: 0, radius: 1 }), 3);
});
test("${ctx.name} aabb overlap and points", () => {
  const c = create${P}();
  assert.equal(c.aabbOverlap({ x: 0, y: 0, width: 4, height: 4 }, { x: 3, y: 3, width: 4, height: 4 }), true);
  assert.equal(c.aabbOverlap({ x: 0, y: 0, width: 2, height: 2 }, { x: 5, y: 5, width: 2, height: 2 }), false);
  assert.equal(c.pointInAabb({ x: 1, y: 1 }, { x: 0, y: 0, width: 2, height: 2 }), true);
  assert.equal(c.pointInCircle({ x: 0, y: 0 }, { x: 0, y: 0, radius: 2 }), true);
});
test("${ctx.name} resolve separates and bounces", () => {
  const c = create${P}();
  const a = { x: 0, y: 0, vx: 2, vy: 0, mass: 1, radius: 1 };
  const b = { x: 1.5, y: 0, vx: -2, vy: 0, mass: 1, radius: 1 };
  const result = c.resolveCircleCollision(a, b, 1);
  assert.equal(result.collided, true);
  assert.ok(b.x - a.x >= 2 - 1e-9);
  approx(a.vx, -2); approx(b.vx, 2);
});
test("${ctx.name} resolve no collision is a no-op", () => {
  const c = create${P}();
  const a = { x: 0, y: 0, vx: 1, vy: 0, mass: 1, radius: 1 };
  const b = { x: 10, y: 0, vx: 0, vy: 0, mass: 1, radius: 1 };
  assert.equal(c.resolveCircleCollision(a, b, 0.5).collided, false);
  assert.equal(a.vx, 1);
});
test("${ctx.name} findPairs", () => {
  const c = create${P}();
  const bodies = [
    { id: "a", x: 0, y: 0, radius: 2 },
    { id: "b", x: 3, y: 0, radius: 2 },
    { id: "c", x: 20, y: 0, radius: 1 },
  ];
  const pairs = c.findPairs(bodies);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0][0].id, "a");
  assert.equal(c.sweepCircle(bodies[0], bodies).length, 1);
});
test("${ctx.name} fixed body resolution", () => {
  const c = create${P}();
  const a = { x: 0, y: 0, vx: 0, vy: 0, mass: 1, radius: 1, fixed: true };
  const b = { x: 1.5, y: 0, vx: -1, vy: 0, mass: 1, radius: 1 };
  c.resolveCircleCollision(a, b, 0);
  approx(a.x, 0);
  assert.ok(b.x >= 2 - 1e-9);
});
`;
  return { code, test };
}

function worldKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: physics world for ${ctx.domain || ctx.name}
function num(value, fallback, label) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(label + " must be a finite number");
  return n;
}
function gravityVector(gravity) {
  if (gravity == null) return { x: 0, y: -9.8 };
  if (typeof gravity === "number") return { x: 0, y: gravity };
  return { x: num(gravity.x, 0, "gravity.x"), y: num(gravity.y, 0, "gravity.y") };
}
function resolvePair(a, b, defaultRestitution) {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  let dist = Math.hypot(dx, dy);
  const radii = a.radius + b.radius;
  if (dist >= radii) return false;
  if (dist === 0) { dx = 1; dy = 0; dist = 0.000001; }
  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = radii - dist;
  const invA = a.fixed ? 0 : 1 / a.mass;
  const invB = b.fixed ? 0 : 1 / b.mass;
  const invTotal = invA + invB;
  if (invTotal === 0) return true;
  a.x -= nx * overlap * (invA / invTotal);
  a.y -= ny * overlap * (invA / invTotal);
  b.x += nx * overlap * (invB / invTotal);
  b.y += ny * overlap * (invB / invTotal);
  const rvx = b.vx - a.vx;
  const rvy = b.vy - a.vy;
  const velAlongNormal = rvx * nx + rvy * ny;
  if (velAlongNormal < 0) {
    const e = Math.max(a.restitution, b.restitution, defaultRestitution || 0);
    const impulse = (-(1 + e) * velAlongNormal) / invTotal;
    a.vx -= impulse * invA * nx;
    a.vy -= impulse * invA * ny;
    b.vx += impulse * invB * nx;
    b.vy += impulse * invB * ny;
  }
  return true;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.gravity = gravityVector(opts.gravity);
    this.substeps = Math.max(1, Math.floor(num(opts.substeps, 1, "substeps")));
    this.restitution = num(opts.restitution, 0, "restitution");
    this.damping = num(opts.damping, 0, "damping");
    this.bounds = opts.bounds || null;
    this.bodies = new Map();
    this.nextId = 1;
    this.time = 0;
    this.stepCount = 0;
    this.collisionCount = 0;
    if (Array.isArray(opts.bodies)) for (const b of opts.bodies) this.addBody(b);
  }
  addBody(spec) {
    const input = spec || {};
    const mass = num(input.mass, 1, "mass");
    if (mass <= 0) throw new RangeError("mass must be positive");
    const radius = num(input.radius, 1, "radius");
    if (radius < 0) throw new RangeError("radius must not be negative");
    const id = input.id != null ? String(input.id) : "body-" + this.nextId++;
    if (this.bodies.has(id)) throw new Error("${esc(ctx.name)} duplicate body id: " + id);
    if (input.id != null && id.startsWith("body-")) {
      const n = Number(id.slice(5));
      if (Number.isInteger(n) && n >= this.nextId) this.nextId = n + 1;
    }
    const body = {
      id: id,
      x: num(input.x, 0, "x"),
      y: num(input.y, 0, "y"),
      vx: num(input.vx, 0, "vx"),
      vy: num(input.vy, 0, "vy"),
      mass: mass,
      radius: radius,
      restitution: num(input.restitution, this.restitution, "restitution"),
      fixed: Boolean(input.fixed),
      label: input.label != null ? String(input.label) : id,
    };
    this.bodies.set(id, body);
    return body;
  }
  add(spec) { return this.addBody(spec); }
  get(id) { return this.bodies.get(String(id)) || null; }
  has(id) { return this.bodies.has(String(id)); }
  remove(id) { return this.bodies.delete(String(id)); }
  removeBody(id) { return this.remove(id); }
  clear() { this.bodies.clear(); this.time = 0; this.stepCount = 0; this.collisionCount = 0; }
  list() { return Array.from(this.bodies.values()); }
  ids() { return Array.from(this.bodies.keys()); }
  get size() { return this.bodies.size; }
  applyBounds(body) {
    if (!this.bounds || body.fixed) return;
    const minX = num(this.bounds.minX, -Infinity, "bounds.minX");
    const maxX = num(this.bounds.maxX, Infinity, "bounds.maxX");
    const minY = num(this.bounds.minY, -Infinity, "bounds.minY");
    const maxY = num(this.bounds.maxY, Infinity, "bounds.maxY");
    const e = body.restitution;
    if (body.x - body.radius < minX) { body.x = minX + body.radius; body.vx = Math.abs(body.vx) * e; }
    if (body.x + body.radius > maxX) { body.x = maxX - body.radius; body.vx = -Math.abs(body.vx) * e; }
    if (body.y - body.radius < minY) { body.y = minY + body.radius; body.vy = Math.abs(body.vy) * e; }
    if (body.y + body.radius > maxY) { body.y = maxY - body.radius; body.vy = -Math.abs(body.vy) * e; }
  }
  integrate(h, gravity) {
    for (const body of this.bodies.values()) {
      if (body.fixed) continue;
      body.vx += gravity.x * h;
      body.vy += gravity.y * h;
      if (this.damping > 0) {
        const keep = Math.max(0, 1 - this.damping * h);
        body.vx *= keep;
        body.vy *= keep;
      }
      body.x += body.vx * h;
      body.y += body.vy * h;
      this.applyBounds(body);
    }
  }
  collide() {
    const list = this.list();
    let hits = 0;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (resolvePair(list[i], list[j], this.restitution)) hits += 1;
      }
    }
    this.collisionCount += hits;
    return hits;
  }
  step(dt, options) {
    const stepSize = num(dt, 1 / 60, "dt");
    if (stepSize < 0) throw new RangeError("dt must not be negative");
    const opts = options || {};
    const gravity = gravityVector(opts.gravity == null ? this.gravity : opts.gravity);
    const substeps = Math.max(1, Math.floor(num(opts.substeps, this.substeps, "substeps")));
    const h = stepSize / substeps;
    for (let s = 0; s < substeps; s++) {
      this.integrate(h, gravity);
      this.collide();
    }
    this.time += stepSize;
    this.stepCount += 1;
    return this.list();
  }
  run(seconds, dt, options) {
    const total = num(seconds, 0, "seconds");
    const stepSize = dt == null ? 1 / 60 : num(dt, 0, "dt");
    if (total < 0 || stepSize <= 0) throw new RangeError("seconds and dt must be positive");
    let elapsed = 0;
    while (elapsed < total - 1e-12) {
      const h = Math.min(stepSize, total - elapsed);
      this.step(h, options);
      elapsed += h;
    }
    return this.list();
  }
  kineticEnergy() {
    let total = 0;
    for (const b of this.bodies.values()) total += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy);
    return total;
  }
  potentialEnergy() {
    let total = 0;
    for (const b of this.bodies.values()) total += b.mass * (-this.gravity.y) * b.y + b.mass * (-this.gravity.x) * b.x;
    return total;
  }
  totalEnergy() { return this.kineticEnergy() + this.potentialEnergy(); }
  momentum() {
    let x = 0; let y = 0;
    for (const b of this.bodies.values()) { x += b.mass * b.vx; y += b.mass * b.vy; }
    return { x: x, y: y };
  }
  totalMass() {
    let total = 0;
    for (const b of this.bodies.values()) total += b.mass;
    return total;
  }
  centerOfMass() {
    const mass = this.totalMass();
    if (mass === 0) return { x: 0, y: 0 };
    let x = 0; let y = 0;
    for (const b of this.bodies.values()) { x += b.mass * b.x; y += b.mass * b.y; }
    return { x: x / mass, y: y / mass };
  }
  stats() {
    return {
      name: this.moduleName,
      domain: this.domain,
      count: this.size,
      time: this.time,
      steps: this.stepCount,
      collisions: this.collisionCount,
      substeps: this.substeps,
      gravity: { x: this.gravity.x, y: this.gravity.y },
      totalMass: this.totalMass(),
      momentum: this.momentum(),
      kineticEnergy: this.kineticEnergy(),
      potentialEnergy: this.potentialEnergy(),
      totalEnergy: this.totalEnergy(),
      centerOfMass: this.centerOfMass(),
    };
  }
  snapshot() {
    return {
      name: this.moduleName,
      domain: this.domain,
      time: this.time,
      stepCount: this.stepCount,
      collisionCount: this.collisionCount,
      nextId: this.nextId,
      gravity: { x: this.gravity.x, y: this.gravity.y },
      substeps: this.substeps,
      restitution: this.restitution,
      damping: this.damping,
      bodies: this.list().map(function (b) { return Object.assign({}, b); }),
    };
  }
  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.bodies)) throw new TypeError("snapshot with bodies array required");
    this.bodies.clear();
    this.time = num(snapshot.time, 0, "snapshot.time");
    this.stepCount = num(snapshot.stepCount, 0, "snapshot.stepCount");
    this.collisionCount = num(snapshot.collisionCount, 0, "snapshot.collisionCount");
    this.nextId = num(snapshot.nextId, 1, "snapshot.nextId");
    if (snapshot.gravity) this.gravity = gravityVector(snapshot.gravity);
    if (snapshot.substeps != null) this.substeps = Math.max(1, Math.floor(num(snapshot.substeps, 1, "substeps")));
    if (snapshot.restitution != null) this.restitution = num(snapshot.restitution, 0, "restitution");
    if (snapshot.damping != null) this.damping = num(snapshot.damping, 0, "damping");
    for (const b of snapshot.bodies) this.addBody(Object.assign({}, b));
    return this;
  }
}
` + infoLines(ctx, "world", "Physics world module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + approxHelper() + `
test("${ctx.name} addBody and gravity step", () => {
  const w = create${P}({ gravity: { x: 0, y: -10 } });
  assert.ok(w instanceof ${P});
  const a = w.addBody({ x: 0, y: 100, vx: 5, vy: 0 });
  w.step(1);
  approx(a.vy, -10); approx(a.x, 5); approx(a.y, 90);
  assert.equal(w.stats().count, 1);
});
test("${ctx.name} collisions separate bodies", () => {
  const w = create${P}({ gravity: 0, restitution: 1 });
  const a = w.addBody({ x: 0, y: 0, vx: 2, vy: 0, radius: 1, mass: 1 });
  const b = w.addBody({ x: 1.5, y: 0, vx: -2, vy: 0, radius: 1, mass: 1 });
  w.step(0.01);
  assert.ok(b.x - a.x >= 2 - 1e-6);
  assert.ok(w.stats().collisions >= 1);
  approx(a.vx, -2, 1e-6); approx(b.vx, 2, 1e-6);
});
test("${ctx.name} substeps and run", () => {
  const w = create${P}({ gravity: 0, substeps: 4 });
  const a = w.addBody({ x: 0, y: 0, vx: 10, vy: 0 });
  w.run(1, 0.25);
  approx(a.x, 10);
  approx(w.stats().time, 1);
  assert.equal(w.stats().substeps, 4);
});
test("${ctx.name} totalEnergy and momentum", () => {
  const w = create${P}({ gravity: { x: 0, y: -10 } });
  w.addBody({ x: 0, y: 10, vx: 3, vy: 4, mass: 2 });
  approx(w.kineticEnergy(), 25);
  approx(w.potentialEnergy(), 200);
  approx(w.totalEnergy(), 225);
  assert.deepEqual(w.momentum(), { x: 6, y: 8 });
});
test("${ctx.name} snapshot restore", () => {
  const w = create${P}({ gravity: 0 });
  w.addBody({ id: "hero", x: 3, y: 4, vx: 1 });
  w.step(1);
  const snap = w.snapshot();
  const x = w.get("hero").x;
  w.clear();
  assert.equal(w.size, 0);
  w.restore(snap);
  approx(w.get("hero").x, x);
  approx(w.stats().time, 1);
});
test("${ctx.name} bounds bounce and validation", () => {
  const w = create${P}({ gravity: 0, restitution: 1, bounds: { minY: 0 } });
  const a = w.addBody({ x: 0, y: 1.2, vy: -10, radius: 1 });
  w.step(0.1);
  assert.ok(a.y >= 1 - 1e-9);
  assert.ok(a.vy > 0);
  assert.throws(() => w.addBody({ mass: -1 }), RangeError);
  assert.throws(() => w.step(-1), RangeError);
});
`;
  return { code, test };
}

function objectsKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: content-addressed object store for ${ctx.domain || ctx.name}
import { createHash } from "node:crypto";
function toBuffer(content) {
  if (typeof content === "string") return Buffer.from(content, "utf8");
  if (Buffer.isBuffer(content)) return Buffer.from(content);
  if (content instanceof Uint8Array) return Buffer.from(content);
  if (content == null) return Buffer.alloc(0);
  return Buffer.from(JSON.stringify(content), "utf8");
}
export function hashContent(content) {
  return createHash("sha256").update(toBuffer(content)).digest("hex");
}
function normalizeEntries(entries) {
  const list = [];
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || entry.name == null || entry.id == null) throw new TypeError("tree entries need name and id");
      list.push({ name: String(entry.name), id: String(entry.id), type: entry.type ? String(entry.type) : "blob" });
    }
  } else if (entries && typeof entries === "object") {
    for (const name of Object.keys(entries)) {
      const value = entries[name];
      if (value && typeof value === "object") list.push({ name: name, id: String(value.id), type: value.type ? String(value.type) : "blob" });
      else list.push({ name: name, id: String(value), type: "blob" });
    }
  } else {
    throw new TypeError("tree entries must be an array or object");
  }
  list.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
  const seen = new Set();
  for (const entry of list) {
    if (!entry.name) throw new TypeError("tree entry name must not be empty");
    if (seen.has(entry.name)) throw new Error("${esc(ctx.name)} duplicate tree entry: " + entry.name);
    seen.add(entry.name);
  }
  return list;
}
function serializeTree(entries) {
  return entries.map(function (e) { return e.type + " " + e.id + " " + e.name; }).join("\\n");
}
function parseTree(text) {
  if (!text) return [];
  return text.split("\\n").filter(Boolean).map(function (line) {
    const first = line.indexOf(" ");
    const second = line.indexOf(" ", first + 1);
    return { type: line.slice(0, first), id: line.slice(first + 1, second), name: line.slice(second + 1) };
  });
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.objects = new Map();
    if (opts.snapshot) this.restore(opts.snapshot);
  }
  hashContent(content) { return hashContent(content); }
  hash(content) { return hashContent(content); }
  putBlob(content) {
    const data = toBuffer(content);
    const id = hashContent(data);
    if (!this.objects.has(id)) {
      this.objects.set(id, { id: id, type: "blob", data: data, size: data.length });
    }
    return id;
  }
  put(content) { return this.putBlob(content); }
  getBlob(id) {
    const obj = this.objects.get(String(id));
    if (!obj) return null;
    if (obj.type !== "blob") throw new Error("${esc(ctx.name)} object is not a blob: " + id);
    return Buffer.from(obj.data);
  }
  getBlobText(id) {
    const data = this.getBlob(id);
    return data == null ? null : data.toString("utf8");
  }
  putTree(entries) {
    const normalized = normalizeEntries(entries);
    for (const entry of normalized) {
      if (!this.objects.has(entry.id)) throw new Error("${esc(ctx.name)} tree references missing object: " + entry.id);
    }
    const text = serializeTree(normalized);
    const data = Buffer.from(text, "utf8");
    const id = hashContent(Buffer.concat([Buffer.from("tree\\n", "utf8"), data]));
    if (!this.objects.has(id)) {
      this.objects.set(id, { id: id, type: "tree", data: data, entries: normalized, size: data.length });
    }
    return id;
  }
  getTree(id) {
    const obj = this.objects.get(String(id));
    if (!obj) return null;
    if (obj.type !== "tree") throw new Error("${esc(ctx.name)} object is not a tree: " + id);
    const entries = obj.entries ? obj.entries.map(function (e) { return Object.assign({}, e); }) : parseTree(obj.data.toString("utf8"));
    return entries;
  }
  get(id) {
    const obj = this.objects.get(String(id));
    if (!obj) return null;
    return { id: obj.id, type: obj.type, size: obj.size };
  }
  typeOf(id) {
    const obj = this.objects.get(String(id));
    return obj ? obj.type : null;
  }
  has(id) { return this.objects.has(String(id)); }
  list(type) {
    const out = [];
    for (const obj of this.objects.values()) {
      if (type && obj.type !== type) continue;
      out.push({ id: obj.id, type: obj.type, size: obj.size });
    }
    out.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
    return out;
  }
  ids(type) { return this.list(type).map(function (o) { return o.id; }); }
  get size() { return this.objects.size; }
  verify(id) {
    const obj = this.objects.get(String(id));
    if (!obj) return false;
    if (obj.type === "blob") return hashContent(obj.data) === obj.id;
    if (obj.type === "tree") {
      const expected = hashContent(Buffer.concat([Buffer.from("tree\\n", "utf8"), obj.data]));
      if (expected !== obj.id) return false;
      for (const entry of this.getTree(id)) if (!this.objects.has(entry.id)) return false;
      return true;
    }
    return false;
  }
  verifyAll() {
    for (const id of this.objects.keys()) if (!this.verify(id)) return false;
    return true;
  }
  walkTree(treeId, prefix) {
    const entries = this.getTree(treeId);
    if (!entries) throw new Error("${esc(ctx.name)} unknown tree: " + treeId);
    const base = prefix || "";
    const out = [];
    for (const entry of entries) {
      const path = base ? base + "/" + entry.name : entry.name;
      out.push({ path: path, id: entry.id, type: entry.type });
      if (entry.type === "tree") out.push.apply(out, this.walkTree(entry.id, path));
    }
    return out;
  }
  stats() {
    let blobs = 0; let trees = 0; let bytes = 0;
    for (const obj of this.objects.values()) {
      if (obj.type === "blob") blobs += 1;
      if (obj.type === "tree") trees += 1;
      bytes += obj.size;
    }
    return { name: this.moduleName, domain: this.domain, total: this.size, blobs: blobs, trees: trees, bytes: bytes };
  }
  snapshot() {
    return {
      name: this.moduleName,
      objects: Array.from(this.objects.values()).map(function (obj) {
        return { id: obj.id, type: obj.type, data: obj.data.toString("base64"), entries: obj.entries || null };
      }),
    };
  }
  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.objects)) throw new TypeError("snapshot with objects array required");
    this.objects.clear();
    for (const raw of snapshot.objects) {
      const data = Buffer.from(raw.data, "base64");
      this.objects.set(raw.id, { id: raw.id, type: raw.type, data: data, entries: raw.entries || undefined, size: data.length });
    }
    return this;
  }
}
` + infoLines(ctx, "objects", "Object store module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} hashContent is sha256 hex", () => {
  const store = create${P}();
  assert.ok(store instanceof ${P});
  const id = store.hashContent("hello");
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, store.hashContent("hello"));
  assert.notEqual(id, store.hashContent("hello!"));
});
test("${ctx.name} putBlob and getBlob round trip", () => {
  const store = create${P}();
  const id = store.putBlob("file contents");
  assert.equal(store.getBlobText(id), "file contents");
  assert.equal(store.has(id), true);
  assert.equal(store.putBlob("file contents"), id);
  assert.equal(store.size, 1);
  assert.equal(store.getBlob("missing"), null);
});
test("${ctx.name} trees reference blobs", () => {
  const store = create${P}();
  const a = store.putBlob("aaa");
  const b = store.putBlob("bbb");
  const tree = store.putTree([{ name: "b.txt", id: b }, { name: "a.txt", id: a }]);
  const entries = store.getTree(tree);
  assert.deepEqual(entries.map((e) => e.name), ["a.txt", "b.txt"]);
  assert.equal(store.typeOf(tree), "tree");
  assert.throws(() => store.putTree([{ name: "x", id: "missing" }]), /missing object/);
});
test("${ctx.name} nested trees walk", () => {
  const store = create${P}();
  const leaf = store.putBlob("leaf");
  const inner = store.putTree({ "leaf.txt": leaf });
  const root = store.putTree([{ name: "dir", id: inner, type: "tree" }]);
  const paths = store.walkTree(root).map((e) => e.path);
  assert.deepEqual(paths, ["dir", "dir/leaf.txt"]);
});
test("${ctx.name} verify and list", () => {
  const store = create${P}();
  const a = store.putBlob("data");
  const tree = store.putTree({ "a.txt": a });
  assert.equal(store.verify(a), true);
  assert.equal(store.verify(tree), true);
  assert.equal(store.verify("nope"), false);
  assert.equal(store.verifyAll(), true);
  assert.equal(store.list("blob").length, 1);
  assert.equal(store.stats().trees, 1);
});
test("${ctx.name} snapshot restore", () => {
  const store = create${P}();
  const a = store.putBlob("persist me");
  const snap = store.snapshot();
  const copy = create${P}({ snapshot: snap });
  assert.equal(copy.getBlobText(a), "persist me");
  assert.equal(copy.verifyAll(), true);
});
`;
  return { code, test };
}

function commitsKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: commit graph for ${ctx.domain || ctx.name}
import { createHash } from "node:crypto";
function hashText(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
function normalizeParents(parents) {
  if (parents == null) return [];
  const list = Array.isArray(parents) ? parents : [parents];
  const out = [];
  for (const parent of list) {
    const id = String(parent);
    if (!out.includes(id)) out.push(id);
  }
  return out;
}
export function hashCommit(commit) {
  const parts = [
    "tree " + commit.tree,
    "parents " + commit.parents.join(","),
    "author " + commit.author,
    "time " + commit.time,
    "message " + commit.message,
  ];
  return hashText(parts.join("\\n"));
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.commits = new Map();
    this.counter = 0;
    if (opts.snapshot) this.restore(opts.snapshot);
  }
  createCommit(spec) {
    const input = spec || {};
    if (input.tree == null || String(input.tree) === "") throw new TypeError("commit tree is required");
    const parents = normalizeParents(input.parents == null ? input.parent : input.parents);
    for (const parent of parents) {
      if (!this.commits.has(parent)) throw new Error("${esc(ctx.name)} unknown parent commit: " + parent);
    }
    this.counter += 1;
    const commit = {
      tree: String(input.tree),
      message: input.message == null ? "" : String(input.message),
      parents: parents,
      author: input.author == null ? "unknown" : String(input.author),
      time: input.time == null ? this.counter : Number(input.time),
    };
    if (!Number.isFinite(commit.time)) throw new TypeError("commit time must be a finite number");
    commit.id = hashCommit(commit);
    if (!this.commits.has(commit.id)) this.commits.set(commit.id, commit);
    return commit.id;
  }
  commit(spec) { return this.createCommit(spec); }
  get(id) {
    const commit = this.commits.get(String(id));
    if (!commit) return null;
    return Object.assign({}, commit, { parents: commit.parents.slice() });
  }
  has(id) { return this.commits.has(String(id)); }
  list() {
    return Array.from(this.commits.values()).map(function (c) {
      return Object.assign({}, c, { parents: c.parents.slice() });
    });
  }
  get size() { return this.commits.size; }
  parentsOf(id) {
    const commit = this.get(id);
    return commit ? commit.parents : null;
  }
  childrenOf(id) {
    const target = String(id);
    const out = [];
    for (const commit of this.commits.values()) {
      if (commit.parents.includes(target)) out.push(commit.id);
    }
    return out;
  }
  log(headId, limit) {
    if (!this.commits.has(String(headId))) throw new Error("${esc(ctx.name)} unknown commit: " + headId);
    const max = limit == null ? Infinity : Number(limit);
    const seen = new Set();
    const queue = [String(headId)];
    const out = [];
    while (queue.length > 0 && out.length < max) {
      const id = queue.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      const commit = this.commits.get(id);
      out.push(Object.assign({}, commit, { parents: commit.parents.slice() }));
      for (const parent of commit.parents) {
        if (!seen.has(parent) && !queue.includes(parent)) queue.push(parent);
      }
      queue.sort((a, b) => {
        const ca = this.commits.get(a);
        const cb = this.commits.get(b);
        if (cb.time !== ca.time) return cb.time - ca.time;
        return a < b ? -1 : 1;
      });
    }
    return out;
  }
  ancestors(headId) {
    return this.log(headId).map(function (c) { return c.id; });
  }
  isAncestor(ancestorId, descendantId) {
    const ancestor = String(ancestorId);
    if (!this.commits.has(ancestor) || !this.commits.has(String(descendantId))) return false;
    return this.ancestors(descendantId).includes(ancestor);
  }
  commonAncestor(aId, bId) {
    if (!this.commits.has(String(aId)) || !this.commits.has(String(bId))) return null;
    const ancestorsA = this.log(aId);
    const setB = new Set(this.ancestors(bId));
    for (const commit of ancestorsA) {
      if (setB.has(commit.id)) return commit.id;
    }
    return null;
  }
  distance(fromId, toId) {
    const log = this.log(fromId);
    const index = log.findIndex(function (c) { return c.id === String(toId); });
    return index;
  }
  roots() {
    const out = [];
    for (const commit of this.commits.values()) if (commit.parents.length === 0) out.push(commit.id);
    return out;
  }
  heads() {
    const referenced = new Set();
    for (const commit of this.commits.values()) for (const p of commit.parents) referenced.add(p);
    const out = [];
    for (const id of this.commits.keys()) if (!referenced.has(id)) out.push(id);
    return out;
  }
  stats() {
    return {
      name: this.moduleName, domain: this.domain, commits: this.size,
      roots: this.roots().length, heads: this.heads().length,
    };
  }
  snapshot() {
    return { name: this.moduleName, counter: this.counter, commits: this.list() };
  }
  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.commits)) throw new TypeError("snapshot with commits array required");
    this.commits.clear();
    this.counter = Number(snapshot.counter || 0);
    for (const raw of snapshot.commits) {
      const commit = Object.assign({}, raw, { parents: normalizeParents(raw.parents) });
      commit.id = raw.id || hashCommit(commit);
      this.commits.set(commit.id, commit);
    }
    return this;
  }
}
` + infoLines(ctx, "commits", "Commit graph module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
function chain(store) {
  const a = store.createCommit({ tree: "t1", message: "first", author: "J", time: 1 });
  const b = store.createCommit({ tree: "t2", message: "second", parents: [a], author: "J", time: 2 });
  const c = store.createCommit({ tree: "t3", message: "third", parents: [b], author: "J", time: 3 });
  return { a, b, c };
}
test("${ctx.name} createCommit hashes deterministically", () => {
  const s1 = create${P}();
  assert.ok(s1 instanceof ${P});
  const id = s1.createCommit({ tree: "abc", message: "init", author: "J", time: 10 });
  assert.match(id, /^[0-9a-f]{64}$/);
  const s2 = create${P}();
  assert.equal(s2.createCommit({ tree: "abc", message: "init", author: "J", time: 10 }), id);
  assert.equal(s1.get(id).message, "init");
});
test("${ctx.name} log walks ancestors in order", () => {
  const store = create${P}();
  const ids = chain(store);
  assert.deepEqual(store.log(ids.c).map((c) => c.message), ["third", "second", "first"]);
  assert.deepEqual(store.log(ids.c, 2).map((c) => c.message), ["third", "second"]);
});
test("${ctx.name} isAncestor", () => {
  const store = create${P}();
  const ids = chain(store);
  assert.equal(store.isAncestor(ids.a, ids.c), true);
  assert.equal(store.isAncestor(ids.c, ids.a), false);
  assert.equal(store.isAncestor(ids.a, ids.a), true);
  assert.equal(store.isAncestor("missing", ids.c), false);
});
test("${ctx.name} commonAncestor with a merge", () => {
  const store = create${P}();
  const base = store.createCommit({ tree: "t0", message: "base", time: 1 });
  const left = store.createCommit({ tree: "tl", message: "left", parents: [base], time: 2 });
  const right = store.createCommit({ tree: "tr", message: "right", parents: [base], time: 3 });
  const merge = store.createCommit({ tree: "tm", message: "merge", parents: [left, right], time: 4 });
  assert.equal(store.commonAncestor(left, right), base);
  assert.equal(store.commonAncestor(merge, right), right);
  assert.equal(store.log(merge).length, 4);
});
test("${ctx.name} unknown parents and heads", () => {
  const store = create${P}();
  assert.throws(() => store.createCommit({ tree: "t", parents: ["missing"] }), /unknown parent/);
  const ids = chain(store);
  assert.deepEqual(store.heads(), [ids.c]);
  assert.deepEqual(store.roots(), [ids.a]);
  assert.deepEqual(store.childrenOf(ids.a), [ids.b]);
});
test("${ctx.name} snapshot restore", () => {
  const store = create${P}();
  const ids = chain(store);
  const copy = create${P}({ snapshot: store.snapshot() });
  assert.equal(copy.size, 3);
  assert.equal(copy.get(ids.b).tree, "t2");
  assert.equal(copy.stats().commits, 3);
});
`;
  return { code, test };
}

function diffKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: line diff for ${ctx.domain || ctx.name}
function toLines(input) {
  if (Array.isArray(input)) return input.map(function (line) { return String(line); });
  if (input == null) return [];
  const text = String(input);
  if (text === "") return [];
  return text.split("\\n");
}
export function diffLines(a, b) {
  const left = toLines(a);
  const right = toLines(b);
  const n = left.length;
  const m = right.length;
  const table = [];
  for (let i = 0; i <= n; i++) table.push(new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (left[i] === right[j]) table[i][j] = table[i + 1][j + 1] + 1;
      else table[i][j] = Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      ops.push({ type: "equal", line: left[i], aIndex: i, bIndex: j });
      i += 1; j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ type: "delete", line: left[i], aIndex: i, bIndex: j });
      i += 1;
    } else {
      ops.push({ type: "insert", line: right[j], aIndex: i, bIndex: j });
      j += 1;
    }
  }
  while (i < n) { ops.push({ type: "delete", line: left[i], aIndex: i, bIndex: j }); i += 1; }
  while (j < m) { ops.push({ type: "insert", line: right[j], aIndex: i, bIndex: j }); j += 1; }
  return ops;
}
export function formatDiff(ops, options) {
  const opts = options || {};
  const lines = [];
  if (opts.header !== false) {
    lines.push("--- " + (opts.fromLabel || "a"));
    lines.push("+++ " + (opts.toLabel || "b"));
  }
  for (const op of ops || []) {
    if (op.type === "equal") lines.push(" " + op.line);
    else if (op.type === "delete") lines.push("-" + op.line);
    else if (op.type === "insert") lines.push("+" + op.line);
    else throw new TypeError("unknown diff op type: " + op.type);
  }
  return lines.join("\\n");
}
export function applyPatch(a, ops) {
  const left = toLines(a);
  const out = [];
  let cursor = 0;
  for (const op of ops || []) {
    if (op.type === "equal") {
      if (left[cursor] !== op.line) throw new Error("${esc(ctx.name)} patch mismatch at line " + cursor);
      out.push(op.line);
      cursor += 1;
    } else if (op.type === "delete") {
      if (left[cursor] !== op.line) throw new Error("${esc(ctx.name)} patch mismatch at line " + cursor);
      cursor += 1;
    } else if (op.type === "insert") {
      out.push(op.line);
    } else {
      throw new TypeError("unknown diff op type: " + op.type);
    }
  }
  if (cursor !== left.length) throw new Error("${esc(ctx.name)} patch did not consume all input lines");
  return out;
}
export function diffStats(ops) {
  let equal = 0; let inserted = 0; let deleted = 0;
  for (const op of ops || []) {
    if (op.type === "equal") equal += 1;
    else if (op.type === "insert") inserted += 1;
    else if (op.type === "delete") deleted += 1;
  }
  return { equal: equal, inserted: inserted, deleted: deleted, changed: inserted + deleted, total: equal + inserted + deleted };
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.fromLabel = opts.fromLabel || "a";
    this.toLabel = opts.toLabel || "b";
    this.comparisons = 0;
  }
  diffLines(a, b) {
    this.comparisons += 1;
    return diffLines(a, b);
  }
  diff(a, b) { return this.diffLines(a, b); }
  formatDiff(ops, options) {
    const opts = Object.assign({ fromLabel: this.fromLabel, toLabel: this.toLabel }, options || {});
    return formatDiff(ops, opts);
  }
  format(a, b, options) { return this.formatDiff(this.diffLines(a, b), options); }
  applyPatch(a, ops) { return applyPatch(a, ops); }
  apply(a, ops) { return applyPatch(a, ops); }
  stats(ops) {
    if (ops) return diffStats(ops);
    return { name: this.moduleName, domain: this.domain, comparisons: this.comparisons };
  }
  summarize(a, b) {
    const ops = this.diffLines(a, b);
    const counts = diffStats(ops);
    return {
      name: this.moduleName,
      domain: this.domain,
      equal: counts.equal,
      inserted: counts.inserted,
      deleted: counts.deleted,
      changed: counts.changed,
      identical: counts.changed === 0,
      text: this.formatDiff(ops),
    };
  }
  isIdentical(a, b) {
    const left = toLines(a);
    const right = toLines(b);
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
    return true;
  }
  changedLines(a, b) {
    return this.diffLines(a, b).filter(function (op) { return op.type !== "equal"; });
  }
}
` + infoLines(ctx, "diff", "Line diff module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} identical inputs are all equal", () => {
  const d = create${P}();
  assert.ok(d instanceof ${P});
  const ops = d.diffLines("a\\nb\\nc", "a\\nb\\nc");
  assert.deepEqual(ops.map((o) => o.type), ["equal", "equal", "equal"]);
  assert.equal(d.isIdentical("a\\nb", "a\\nb"), true);
  assert.equal(d.stats(ops).changed, 0);
});
test("${ctx.name} insert and delete detection", () => {
  const d = create${P}();
  const ops = d.diffLines(["a", "b", "c"], ["a", "x", "c", "d"]);
  const stats = d.stats(ops);
  assert.equal(stats.equal, 2);
  assert.equal(stats.deleted, 1);
  assert.equal(stats.inserted, 2);
});
test("${ctx.name} applyPatch reconstructs target", () => {
  const d = create${P}();
  const a = "one\\ntwo\\nthree\\nfour";
  const b = "one\\nTWO\\nthree\\nfive\\nsix";
  const ops = d.diffLines(a, b);
  assert.deepEqual(d.applyPatch(a, ops), b.split("\\n"));
  assert.equal(d.applyPatch(a, ops).join("\\n"), b);
});
test("${ctx.name} applyPatch from empty and to empty", () => {
  const d = create${P}();
  assert.deepEqual(d.applyPatch("", d.diffLines("", "x\\ny")), ["x", "y"]);
  assert.deepEqual(d.applyPatch("x\\ny", d.diffLines("x\\ny", "")), []);
  assert.deepEqual(d.diffLines("", ""), []);
});
test("${ctx.name} formatDiff prefixes lines", () => {
  const d = create${P}({ fromLabel: "old.txt", toLabel: "new.txt" });
  const text = d.format("a\\nb", "a\\nc");
  assert.ok(text.includes("--- old.txt"));
  assert.ok(text.includes("+++ new.txt"));
  assert.ok(text.includes("-b"));
  assert.ok(text.includes("+c"));
  assert.ok(text.includes(" a"));
});
test("${ctx.name} summarize and patch mismatch", () => {
  const d = create${P}();
  const summary = d.summarize("a", "b");
  assert.equal(summary.identical, false);
  assert.equal(summary.changed, 2);
  const ops = d.diffLines("a\\nb", "a\\nc");
  assert.throws(() => d.applyPatch("x\\ny", ops), /patch mismatch/);
});
`;
  return { code, test };
}

function refsKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: branch and tag refs for ${ctx.domain || ctx.name}
function validateName(name, label) {
  const value = String(name == null ? "" : name);
  if (!value) throw new TypeError(label + " name must not be empty");
  if (value.startsWith("/") || value.endsWith("/")) throw new TypeError(label + " name must not start or end with /: " + value);
  if (value.includes("..") || value.includes("//")) throw new TypeError(label + " name is invalid: " + value);
  if (/[\\s~^:?*[\\\\]/.test(value)) throw new TypeError(label + " name has invalid characters: " + value);
  if (value.endsWith(".lock")) throw new TypeError(label + " name must not end with .lock: " + value);
  if (value === "HEAD") throw new TypeError(label + " name must not be HEAD");
  return value;
}
function validateId(id) {
  const value = String(id == null ? "" : id);
  if (!value) throw new TypeError("ref target id must not be empty");
  if (/\\s/.test(value)) throw new TypeError("ref target id must not contain whitespace: " + value);
  return value;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.branches = new Map();
    this.tags = new Map();
    this.head = null;
    if (opts.branches) for (const name of Object.keys(opts.branches)) this.setBranch(name, opts.branches[name]);
    if (opts.tags) for (const name of Object.keys(opts.tags)) this.setTag(name, opts.tags[name]);
    if (opts.head) this.setHead(opts.head);
    if (opts.snapshot) this.restore(opts.snapshot);
  }
  setBranch(name, id) {
    const key = validateName(name, "branch");
    this.branches.set(key, validateId(id));
    return this.branches.get(key);
  }
  getBranch(name) {
    const value = this.branches.get(String(name));
    return value == null ? null : value;
  }
  hasBranch(name) { return this.branches.has(String(name)); }
  listBranches() {
    return Array.from(this.branches.entries())
      .map(function (entry) { return { name: entry[0], id: entry[1] }; })
      .sort(function (a, b) { return a.name < b.name ? -1 : 1; });
  }
  branchNames() { return this.listBranches().map(function (b) { return b.name; }); }
  deleteBranch(name) { return this.branches.delete(String(name)); }
  setTag(name, id, options) {
    const key = validateName(name, "tag");
    const opts = options || {};
    if (this.tags.has(key) && !opts.force) throw new Error("${esc(ctx.name)} tag already exists: " + key);
    this.tags.set(key, validateId(id));
    return this.tags.get(key);
  }
  getTag(name) {
    const value = this.tags.get(String(name));
    return value == null ? null : value;
  }
  hasTag(name) { return this.tags.has(String(name)); }
  listTags() {
    return Array.from(this.tags.entries())
      .map(function (entry) { return { name: entry[0], id: entry[1] }; })
      .sort(function (a, b) { return a.name < b.name ? -1 : 1; });
  }
  tagNames() { return this.listTags().map(function (t) { return t.name; }); }
  deleteTag(name) { return this.tags.delete(String(name)); }
  deleteRef(name) {
    const key = String(name);
    if (key.startsWith("refs/heads/")) return this.deleteBranch(key.slice("refs/heads/".length));
    if (key.startsWith("refs/tags/")) return this.deleteTag(key.slice("refs/tags/".length));
    const fromBranch = this.deleteBranch(key);
    const fromTag = this.deleteTag(key);
    return fromBranch || fromTag;
  }
  setHead(branchName) {
    const key = validateName(branchName, "branch");
    if (!this.branches.has(key)) throw new Error("${esc(ctx.name)} HEAD branch does not exist: " + key);
    this.head = key;
    return this.head;
  }
  getHead() {
    if (!this.head) return null;
    return { branch: this.head, id: this.getBranch(this.head) };
  }
  resolve(name) {
    if (name == null || String(name) === "") return null;
    const key = String(name);
    if (key === "HEAD") {
      const head = this.getHead();
      return head ? head.id : null;
    }
    if (key.startsWith("refs/heads/")) return this.getBranch(key.slice("refs/heads/".length));
    if (key.startsWith("refs/tags/")) return this.getTag(key.slice("refs/tags/".length));
    const branch = this.getBranch(key);
    if (branch != null) return branch;
    const tag = this.getTag(key);
    if (tag != null) return tag;
    if (/^[0-9a-f]{4,64}$/i.test(key)) return key;
    return null;
  }
  resolveRef(name) {
    const key = String(name);
    if (key === "HEAD" && this.head) return { kind: "branch", name: this.head, id: this.getBranch(this.head) };
    if (this.branches.has(key)) return { kind: "branch", name: key, id: this.branches.get(key) };
    if (this.tags.has(key)) return { kind: "tag", name: key, id: this.tags.get(key) };
    const raw = this.resolve(key);
    return raw == null ? null : { kind: "raw", name: key, id: raw };
  }
  renameBranch(oldName, newName) {
    const id = this.getBranch(oldName);
    if (id == null) throw new Error("${esc(ctx.name)} unknown branch: " + oldName);
    const key = validateName(newName, "branch");
    if (this.branches.has(key)) throw new Error("${esc(ctx.name)} branch already exists: " + key);
    this.branches.delete(String(oldName));
    this.branches.set(key, id);
    if (this.head === String(oldName)) this.head = key;
    return id;
  }
  refsPointingAt(id) {
    const target = String(id);
    const out = [];
    for (const b of this.listBranches()) if (b.id === target) out.push({ kind: "branch", name: b.name, id: b.id });
    for (const t of this.listTags()) if (t.id === target) out.push({ kind: "tag", name: t.name, id: t.id });
    return out;
  }
  stats() {
    return {
      name: this.moduleName, domain: this.domain,
      branches: this.branches.size, tags: this.tags.size, head: this.head,
    };
  }
  snapshot() {
    return {
      name: this.moduleName,
      head: this.head,
      branches: Object.fromEntries(this.branches),
      tags: Object.fromEntries(this.tags),
    };
  }
  restore(snapshot) {
    if (!snapshot || typeof snapshot !== "object") throw new TypeError("snapshot object required");
    this.branches.clear();
    this.tags.clear();
    this.head = null;
    const branches = snapshot.branches || {};
    const tags = snapshot.tags || {};
    for (const name of Object.keys(branches)) this.setBranch(name, branches[name]);
    for (const name of Object.keys(tags)) this.setTag(name, tags[name], { force: true });
    if (snapshot.head) this.setHead(snapshot.head);
    return this;
  }
}
` + infoLines(ctx, "refs", "Refs module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} branches set get list", () => {
  const refs = create${P}();
  assert.ok(refs instanceof ${P});
  refs.setBranch("main", "abc123");
  refs.setBranch("dev", "def456");
  assert.equal(refs.getBranch("main"), "abc123");
  assert.deepEqual(refs.branchNames(), ["dev", "main"]);
  refs.setBranch("main", "aaa111");
  assert.equal(refs.getBranch("main"), "aaa111");
});
test("${ctx.name} tags are immutable without force", () => {
  const refs = create${P}();
  refs.setTag("v1", "abc123");
  assert.equal(refs.getTag("v1"), "abc123");
  assert.throws(() => refs.setTag("v1", "other1"), /already exists/);
  refs.setTag("v1", "other1", { force: true });
  assert.equal(refs.getTag("v1"), "other1");
  assert.deepEqual(refs.tagNames(), ["v1"]);
});
test("${ctx.name} resolve prefers branch then tag then raw", () => {
  const refs = create${P}();
  refs.setBranch("release", "branch1");
  refs.setTag("release", "tag0001");
  refs.setTag("v2", "tag0002");
  assert.equal(refs.resolve("release"), "branch1");
  assert.equal(refs.resolve("v2"), "tag0002");
  assert.equal(refs.resolve("deadbeef"), "deadbeef");
  assert.equal(refs.resolve("nope"), null);
  assert.equal(refs.resolve("refs/tags/v2"), "tag0002");
});
test("${ctx.name} HEAD tracking", () => {
  const refs = create${P}();
  refs.setBranch("main", "abc123");
  refs.setHead("main");
  assert.deepEqual(refs.getHead(), { branch: "main", id: "abc123" });
  assert.equal(refs.resolve("HEAD"), "abc123");
  refs.renameBranch("main", "trunk");
  assert.equal(refs.getHead().branch, "trunk");
  assert.throws(() => refs.setHead("missing"), /does not exist/);
});
test("${ctx.name} deleteRef and validation", () => {
  const refs = create${P}();
  refs.setBranch("dev", "abc123");
  refs.setTag("v1", "abc123");
  assert.equal(refs.deleteRef("refs/heads/dev"), true);
  assert.equal(refs.getBranch("dev"), null);
  assert.equal(refs.deleteRef("v1"), true);
  assert.equal(refs.deleteRef("v1"), false);
  assert.throws(() => refs.setBranch("bad name", "abc"), TypeError);
  assert.throws(() => refs.setBranch("", "abc"), TypeError);
  assert.throws(() => refs.setTag("v2", ""), TypeError);
});
test("${ctx.name} snapshot restore and pointing", () => {
  const refs = create${P}();
  refs.setBranch("main", "abc123");
  refs.setTag("v1", "abc123");
  refs.setHead("main");
  assert.equal(refs.refsPointingAt("abc123").length, 2);
  const copy = create${P}({ snapshot: refs.snapshot() });
  assert.equal(copy.resolve("HEAD"), "abc123");
  assert.equal(copy.stats().tags, 1);
});
`;
  return { code, test };
}

function sheetKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: spreadsheet for ${ctx.domain || ctx.name}
function parseRef(ref) {
  const match = /^([A-Za-z]+)([0-9]+)$/.exec(String(ref || "").trim());
  if (!match) throw new TypeError("${esc(ctx.name)} invalid cell reference: " + ref);
  const letters = match[1].toUpperCase();
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = Number(match[2]);
  if (row < 1) throw new TypeError("${esc(ctx.name)} invalid cell row: " + ref);
  return { ref: letters + row, col: col, row: row, letters: letters };
}
function colLetters(col) {
  let n = col;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
function expandRange(startRef, endRef) {
  const a = parseRef(startRef);
  const b = parseRef(endRef);
  const refs = [];
  const minCol = Math.min(a.col, b.col);
  const maxCol = Math.max(a.col, b.col);
  const minRow = Math.min(a.row, b.row);
  const maxRow = Math.max(a.row, b.row);
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) refs.push(colLetters(col) + row);
  }
  return refs;
}
function tokenize(formula) {
  const tokens = [];
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i];
    if (ch === " " || ch === "\\t") { i += 1; continue; }
    if ("+-*/(),:".includes(ch)) { tokens.push({ type: ch, value: ch }); i += 1; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let seenDot = false;
      while (j < formula.length && /[0-9.]/.test(formula[j])) {
        if (formula[j] === ".") {
          if (seenDot) throw new Error("${esc(ctx.name)} bad number in formula: " + formula);
          seenDot = true;
        }
        j += 1;
      }
      tokens.push({ type: "number", value: Number(formula.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i;
      while (j < formula.length && /[A-Za-z0-9]/.test(formula[j])) j += 1;
      const word = formula.slice(i, j).toUpperCase();
      if (/^[A-Z]+[0-9]+$/.test(word)) tokens.push({ type: "ref", value: word });
      else tokens.push({ type: "name", value: word });
      i = j;
      continue;
    }
    throw new Error("${esc(ctx.name)} unexpected character in formula: " + ch);
  }
  tokens.push({ type: "eof", value: null });
  return tokens;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.cells = new Map();
    if (opts.cells) {
      for (const ref of Object.keys(opts.cells)) this.setCell(ref, opts.cells[ref]);
    }
    if (opts.snapshot) this.restore(opts.snapshot);
  }
  setCell(ref, value) {
    const parsed = parseRef(ref);
    if (value == null || value === "") {
      this.cells.delete(parsed.ref);
      return null;
    }
    this.cells.set(parsed.ref, value);
    return value;
  }
  set(ref, value) { return this.setCell(ref, value); }
  getCell(ref) {
    const parsed = parseRef(ref);
    return this.cells.has(parsed.ref) ? this.cells.get(parsed.ref) : null;
  }
  hasCell(ref) { return this.cells.has(parseRef(ref).ref); }
  clearCell(ref) { return this.cells.delete(parseRef(ref).ref); }
  clear(ref) {
    if (ref == null) { this.cells.clear(); return true; }
    return this.clearCell(ref);
  }
  listCells() {
    return Array.from(this.cells.keys()).sort(function (a, b) {
      const pa = parseRef(a);
      const pb = parseRef(b);
      if (pa.row !== pb.row) return pa.row - pb.row;
      return pa.col - pb.col;
    });
  }
  entries() {
    const self = this;
    return this.listCells().map(function (ref) {
      return { ref: ref, raw: self.cells.get(ref), value: self.getValue(ref) };
    });
  }
  getValue(ref) {
    return this.evaluateRef(parseRef(ref).ref, new Set());
  }
  value(ref) { return this.getValue(ref); }
  evaluateRef(ref, visiting) {
    if (visiting.has(ref)) {
      throw new Error("${esc(ctx.name)} circular reference involving " + ref);
    }
    if (!this.cells.has(ref)) return 0;
    const raw = this.cells.get(ref);
    if (typeof raw === "number") return raw;
    if (typeof raw === "boolean") return raw;
    const text = String(raw);
    if (!text.startsWith("=")) {
      const asNumber = Number(text);
      return text.trim() !== "" && Number.isFinite(asNumber) ? asNumber : text;
    }
    visiting.add(ref);
    try {
      const tokens = tokenize(text.slice(1));
      const state = { tokens: tokens, pos: 0, visiting: visiting };
      const result = this.parseExpression(state);
      if (state.tokens[state.pos].type !== "eof") {
        throw new Error("${esc(ctx.name)} trailing tokens in formula for " + ref + ": " + text);
      }
      return result;
    } finally {
      visiting.delete(ref);
    }
  }
  peek(state) { return state.tokens[state.pos]; }
  consume(state, type) {
    const token = state.tokens[state.pos];
    if (type && token.type !== type) {
      throw new Error("${esc(ctx.name)} expected " + type + " in formula, got " + token.type);
    }
    state.pos += 1;
    return token;
  }
  parseExpression(state) {
    let value = this.parseTerm(state);
    while (this.peek(state).type === "+" || this.peek(state).type === "-") {
      const op = this.consume(state).type;
      const rhs = this.parseTerm(state);
      value = op === "+" ? this.asNumber(value) + this.asNumber(rhs) : this.asNumber(value) - this.asNumber(rhs);
    }
    return value;
  }
  parseTerm(state) {
    let value = this.parseFactor(state);
    while (this.peek(state).type === "*" || this.peek(state).type === "/") {
      const op = this.consume(state).type;
      const rhs = this.parseFactor(state);
      if (op === "*") value = this.asNumber(value) * this.asNumber(rhs);
      else {
        const divisor = this.asNumber(rhs);
        if (divisor === 0) throw new Error("${esc(ctx.name)} division by zero in formula");
        value = this.asNumber(value) / divisor;
      }
    }
    return value;
  }
  parseFactor(state) {
    const token = this.peek(state);
    if (token.type === "-") { this.consume(state); return -this.asNumber(this.parseFactor(state)); }
    if (token.type === "+") { this.consume(state); return this.parseFactor(state); }
    if (token.type === "(") {
      this.consume(state, "(");
      const value = this.parseExpression(state);
      this.consume(state, ")");
      return value;
    }
    if (token.type === "number") { this.consume(state); return token.value; }
    if (token.type === "ref") {
      this.consume(state);
      if (this.peek(state).type === ":") {
        throw new Error("${esc(ctx.name)} range used outside a function: " + token.value);
      }
      return this.evaluateRef(token.value, state.visiting);
    }
    if (token.type === "name") return this.parseFunction(state);
    throw new Error("${esc(ctx.name)} unexpected token in formula: " + token.type);
  }
  parseFunction(state) {
    const name = this.consume(state, "name").value;
    this.consume(state, "(");
    const values = [];
    if (this.peek(state).type !== ")") {
      for (;;) {
        if (this.peek(state).type === "ref" && state.tokens[state.pos + 1] && state.tokens[state.pos + 1].type === ":") {
          const start = this.consume(state, "ref").value;
          this.consume(state, ":");
          const end = this.consume(state, "ref").value;
          for (const ref of expandRange(start, end)) values.push(this.evaluateRef(ref, state.visiting));
        } else {
          values.push(this.parseExpression(state));
        }
        if (this.peek(state).type === ",") { this.consume(state, ","); continue; }
        break;
      }
    }
    this.consume(state, ")");
    return this.applyFunction(name, values);
  }
  applyFunction(name, values) {
    const numbers = values.map((v) => this.asNumber(v));
    if (name === "SUM") return numbers.reduce(function (a, b) { return a + b; }, 0);
    if (name === "AVERAGE" || name === "AVG") {
      if (numbers.length === 0) throw new Error("${esc(ctx.name)} AVERAGE needs at least one value");
      return numbers.reduce(function (a, b) { return a + b; }, 0) / numbers.length;
    }
    if (name === "MIN") return Math.min.apply(null, numbers);
    if (name === "MAX") return Math.max.apply(null, numbers);
    if (name === "COUNT") return numbers.length;
    if (name === "ABS") return Math.abs(numbers[0] || 0);
    if (name === "ROUND") {
      const places = numbers.length > 1 ? numbers[1] : 0;
      const factor = Math.pow(10, places);
      return Math.round((numbers[0] || 0) * factor) / factor;
    }
    throw new Error("${esc(ctx.name)} unknown function: " + name);
  }
  asNumber(value) {
    if (typeof value === "number") return value;
    if (typeof value === "boolean") return value ? 1 : 0;
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error("${esc(ctx.name)} expected a numeric cell value, got: " + value);
    return n;
  }
  dependenciesOf(ref) {
    const raw = this.getCell(ref);
    if (typeof raw !== "string" || !raw.startsWith("=")) return [];
    const found = new Set();
    const pattern = /([A-Za-z]+[0-9]+)(?::([A-Za-z]+[0-9]+))?/g;
    let match;
    const formula = raw.slice(1).toUpperCase();
    while ((match = pattern.exec(formula)) !== null) {
      if (match[2]) for (const r of expandRange(match[1], match[2])) found.add(r);
      else found.add(parseRef(match[1]).ref);
    }
    return Array.from(found);
  }
  stats() {
    let formulas = 0;
    for (const raw of this.cells.values()) if (typeof raw === "string" && raw.startsWith("=")) formulas += 1;
    return { name: this.moduleName, domain: this.domain, cells: this.cells.size, formulas: formulas, values: this.cells.size - formulas };
  }
  snapshot() {
    return { name: this.moduleName, cells: Object.fromEntries(this.cells) };
  }
  restore(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || !snapshot.cells) throw new TypeError("snapshot with cells object required");
    this.cells.clear();
    for (const ref of Object.keys(snapshot.cells)) this.setCell(ref, snapshot.cells[ref]);
    return this;
  }
}
` + infoLines(ctx, "sheet", "Spreadsheet module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} plain values and arithmetic formulas", () => {
  const sheet = create${P}();
  assert.ok(sheet instanceof ${P});
  sheet.setCell("A1", 10);
  sheet.setCell("A2", "=A1*2+5");
  sheet.setCell("A3", "=(A1+A2)/3");
  assert.equal(sheet.getCell("A2"), "=A1*2+5");
  assert.equal(sheet.getValue("A1"), 10);
  assert.equal(sheet.getValue("A2"), 25);
  assert.equal(sheet.getValue("A3"), 35 / 3);
});
test("${ctx.name} dependency recalc on change", () => {
  const sheet = create${P}();
  sheet.setCell("A1", 1);
  sheet.setCell("B1", "=A1+1");
  sheet.setCell("C1", "=B1+1");
  assert.equal(sheet.getValue("C1"), 3);
  sheet.setCell("A1", 10);
  assert.equal(sheet.getValue("B1"), 11);
  assert.equal(sheet.getValue("C1"), 12);
  assert.deepEqual(sheet.dependenciesOf("C1"), ["B1"]);
});
test("${ctx.name} SUM and AVERAGE over ranges", () => {
  const sheet = create${P}();
  sheet.setCell("A1", 1); sheet.setCell("A2", 2);
  sheet.setCell("B1", 3); sheet.setCell("B2", 4);
  sheet.setCell("C1", "=SUM(A1:B2)");
  sheet.setCell("C2", "=AVERAGE(A1:B2)");
  sheet.setCell("C3", "=SUM(A1:A2,100)");
  assert.equal(sheet.getValue("C1"), 10);
  assert.equal(sheet.getValue("C2"), 2.5);
  assert.equal(sheet.getValue("C3"), 103);
});
test("${ctx.name} circular references throw", () => {
  const sheet = create${P}();
  sheet.setCell("A1", "=B1+1");
  sheet.setCell("B1", "=A1+1");
  assert.throws(() => sheet.getValue("A1"), /circular reference/);
  sheet.setCell("C1", "=C1");
  assert.throws(() => sheet.getValue("C1"), /circular reference/);
});
test("${ctx.name} clear listCells and text cells", () => {
  const sheet = create${P}();
  sheet.setCell("B2", "hello");
  sheet.setCell("A1", 5);
  assert.equal(sheet.getValue("B2"), "hello");
  assert.deepEqual(sheet.listCells(), ["A1", "B2"]);
  sheet.clear("A1");
  assert.equal(sheet.getCell("A1"), null);
  assert.equal(sheet.getValue("A1"), 0);
  sheet.clear();
  assert.deepEqual(sheet.listCells(), []);
});
test("${ctx.name} errors and snapshot", () => {
  const sheet = create${P}();
  sheet.setCell("A1", "=1/0");
  assert.throws(() => sheet.getValue("A1"), /division by zero/);
  sheet.setCell("A1", "=NOPE(A2)");
  assert.throws(() => sheet.getValue("A1"), /unknown function/);
  assert.throws(() => sheet.setCell("1A", 5), TypeError);
  sheet.setCell("A1", 7);
  const copy = create${P}({ snapshot: sheet.snapshot() });
  assert.equal(copy.getValue("A1"), 7);
  assert.equal(sheet.stats().cells, 1);
});
`;
  return { code, test };
}

function genericKind(ctx) {
  const P = ctx.pascal;
  const features = Array.isArray(ctx.features) ? ctx.features.map(String) : [];
  const plausible = features.filter(function (f) { return /^[A-Za-z][A-Za-z0-9_]*$/.test(f); });
  const required = plausible.length ? plausible.slice(0, 6) : ["title"];
  const requiredJson = JSON.stringify(required);
  const featuresJson = JSON.stringify(features);
  const code = `// ${ctx.name}: domain service for ${ctx.domain || ctx.name}
const REQUIRED_FIELDS = ${requiredJson};
const FEATURES = ${featuresJson};
function cloneValue(value) {
  if (value == null || typeof value !== "object") return value;
  return JSON.parse(JSON.stringify(value));
}
function isBlank(value) {
  return value == null || (typeof value === "string" && value.trim() === "");
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.features = FEATURES.slice();
    this.requiredFields = Array.isArray(opts.requiredFields) ? opts.requiredFields.slice() : REQUIRED_FIELDS.slice();
    this.clock = typeof opts.clock === "function" ? opts.clock : (typeof opts.now === "function" ? opts.now : function () { return Date.now(); });
    this.records = new Map();
    this.nextId = 1;
    this.listeners = new Map();
    this.history = [];
    this.createdCount = 0;
    this.updatedCount = 0;
    this.removedCount = 0;
    if (opts.snapshot) this.restore(opts.snapshot);
    if (Array.isArray(opts.records)) for (const record of opts.records) this.createRecord(record);
  }
  now() {
    const value = this.clock();
    return value instanceof Date ? value.getTime() : Number(value);
  }
  validate(data, partial) {
    const errors = [];
    const input = data || {};
    if (!partial) {
      for (const field of this.requiredFields) {
        const aliases = field === "title" ? ["title", "name"] : [field];
        const present = aliases.some(function (alias) { return !isBlank(input[alias]); });
        if (!present) errors.push(field + " is required");
      }
    } else {
      for (const field of this.requiredFields) {
        if (field in input && isBlank(input[field])) errors.push(field + " must not be blank");
      }
    }
    if ("id" in input && input.id != null && typeof input.id !== "string" && typeof input.id !== "number") {
      errors.push("id must be a string or number");
    }
    return { valid: errors.length === 0, errors: errors };
  }
  assertValid(data, partial) {
    const result = this.validate(data, partial);
    if (!result.valid) throw new Error("${esc(ctx.name)} validation failed: " + result.errors.join("; "));
    return true;
  }
  createRecord(data) {
    const input = Object.assign({}, data || {});
    this.assertValid(input, false);
    let id = input.id != null ? String(input.id) : null;
    if (id != null && this.records.has(id)) throw new Error("${esc(ctx.name)} duplicate record id: " + id);
    if (id == null) {
      do { id = "rec-" + this.nextId++; } while (this.records.has(id));
    } else if (id.startsWith("rec-")) {
      const n = Number(id.slice(4));
      if (Number.isInteger(n) && n >= this.nextId) this.nextId = n + 1;
    }
    const timestamp = this.now();
    const record = Object.assign({}, cloneValue(input), {
      id: id,
      createdAt: input.createdAt == null ? timestamp : input.createdAt,
      updatedAt: input.updatedAt == null ? timestamp : input.updatedAt,
    });
    this.records.set(id, record);
    this.createdCount += 1;
    this.emit("created", cloneValue(record));
    return cloneValue(record);
  }
  create(data) { return this.createRecord(data); }
  add(data) { return this.createRecord(data); }
  get(id) {
    const record = this.records.get(String(id));
    return record ? cloneValue(record) : null;
  }
  has(id) { return this.records.has(String(id)); }
  update(id, patch) {
    const key = String(id);
    const existing = this.records.get(key);
    if (!existing) throw new Error("${esc(ctx.name)} unknown record: " + key);
    const changes = Object.assign({}, patch || {});
    delete changes.id;
    delete changes.createdAt;
    this.assertValid(changes, true);
    const updated = Object.assign({}, existing, cloneValue(changes), { id: key, updatedAt: this.now() });
    this.records.set(key, updated);
    this.updatedCount += 1;
    this.emit("updated", cloneValue(updated));
    return cloneValue(updated);
  }
  remove(id) {
    const key = String(id);
    const existing = this.records.get(key);
    if (!existing) return false;
    this.records.delete(key);
    this.removedCount += 1;
    this.emit("removed", cloneValue(existing));
    return true;
  }
  delete(id) { return this.remove(id); }
  clear() {
    const count = this.records.size;
    this.records.clear();
    this.emit("cleared", { count: count });
    return count;
  }
  list(options) {
    const opts = options || {};
    let out = Array.from(this.records.values()).map(cloneValue);
    if (opts.sortBy) {
      const field = String(opts.sortBy);
      const dir = opts.descending ? -1 : 1;
      out.sort(function (a, b) {
        if (a[field] < b[field]) return -1 * dir;
        if (a[field] > b[field]) return 1 * dir;
        return 0;
      });
    }
    if (opts.offset) out = out.slice(Number(opts.offset));
    if (opts.limit != null) out = out.slice(0, Number(opts.limit));
    return out;
  }
  get size() { return this.records.size; }
  count() { return this.records.size; }
  search(text) {
    const query = String(text == null ? "" : text).trim().toLowerCase();
    if (!query) return this.list();
    const terms = query.split(/\\s+/);
    const scored = [];
    for (const record of this.records.values()) {
      const haystack = Object.values(record)
        .filter(function (v) { return typeof v === "string" || typeof v === "number"; })
        .join(" ")
        .toLowerCase();
      let score = 0;
      for (const term of terms) if (haystack.includes(term)) score += 1;
      if (score === terms.length) scored.push({ record: cloneValue(record), score: score });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.map(function (entry) { return entry.record; });
  }
  filter(field, value) {
    const key = String(field);
    return this.list().filter(function (record) {
      const actual = record[key];
      if (Array.isArray(actual)) return actual.includes(value);
      return actual === value;
    });
  }
  find(predicate) {
    if (typeof predicate !== "function") throw new TypeError("find needs a predicate function");
    return this.list().filter(predicate);
  }
  on(event, handler) {
    if (typeof handler !== "function") throw new TypeError("event handler must be a function");
    const key = String(event);
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key).add(handler);
    return () => this.off(key, handler);
  }
  off(event, handler) {
    const set = this.listeners.get(String(event));
    if (!set) return false;
    if (!handler) { this.listeners.delete(String(event)); return true; }
    return set.delete(handler);
  }
  emit(event, payload) {
    const entry = { event: String(event), payload: cloneValue(payload), at: this.now() };
    this.history.push(entry);
    const handlers = new Set();
    const specific = this.listeners.get(String(event));
    const wildcard = this.listeners.get("*");
    if (specific) for (const h of specific) handlers.add(h);
    if (wildcard) for (const h of wildcard) handlers.add(h);
    for (const handler of handlers) handler(entry.payload, entry);
    return entry;
  }
  eventHistory(event) {
    const entries = event ? this.history.filter(function (e) { return e.event === String(event); }) : this.history;
    return cloneValue(entries);
  }
  stats() {
    return {
      name: this.moduleName,
      domain: this.domain,
      features: this.features.slice(),
      requiredFields: this.requiredFields.slice(),
      records: this.records.size,
      created: this.createdCount,
      updated: this.updatedCount,
      removed: this.removedCount,
      events: this.history.length,
    };
  }
  snapshot() {
    return {
      name: this.moduleName,
      domain: this.domain,
      nextId: this.nextId,
      createdCount: this.createdCount,
      updatedCount: this.updatedCount,
      removedCount: this.removedCount,
      records: this.list(),
      history: cloneValue(this.history),
    };
  }
  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.records)) throw new TypeError("snapshot with records array required");
    this.records.clear();
    this.nextId = Number(snapshot.nextId || 1);
    this.createdCount = Number(snapshot.createdCount || 0);
    this.updatedCount = Number(snapshot.updatedCount || 0);
    this.removedCount = Number(snapshot.removedCount || 0);
    this.history = cloneValue(snapshot.history || []);
    for (const raw of snapshot.records) {
      const record = cloneValue(raw);
      this.records.set(String(record.id), record);
    }
    return this;
  }
}
` + infoLines(ctx, "generic", "Domain service module for " + (ctx.domain || ctx.name)) + "\n";
  const firstField = required[0];
  const makeData = required.map(function (f) { return f + ': "' + f + ' value"'; }).join(", ");
  const test = testHead(ctx) + `
function sample(extra) {
  return Object.assign({ ${makeData} }, extra || {});
}
test("${ctx.name} createRecord assigns id and timestamps", () => {
  let tick = 1000;
  const svc = create${P}({ clock: () => tick });
  assert.ok(svc instanceof ${P});
  const record = svc.createRecord(sample());
  assert.equal(record.id, "rec-1");
  assert.equal(record.createdAt, 1000);
  assert.equal(record.updatedAt, 1000);
  tick = 2000;
  const updated = svc.update(record.id, { note: "changed" });
  assert.equal(updated.updatedAt, 2000);
  assert.equal(updated.createdAt, 1000);
});
test("${ctx.name} get list remove", () => {
  const svc = create${P}({ clock: () => 1 });
  const a = svc.createRecord(sample());
  const b = svc.createRecord(sample({ tag: "second" }));
  assert.equal(svc.get(a.id).id, a.id);
  assert.equal(svc.list().length, 2);
  assert.equal(svc.remove(b.id), true);
  assert.equal(svc.get(b.id), null);
  assert.equal(svc.remove(b.id), false);
});
test("${ctx.name} validation requires fields", () => {
  const svc = create${P}();
  const result = svc.validate({});
  assert.equal(result.valid, false);
  assert.ok(result.errors.length >= 1);
  assert.throws(() => svc.createRecord({}), /validation failed/);
  assert.equal(svc.validate(sample()).valid, true);
});
test("${ctx.name} search and filter", () => {
  const svc = create${P}({ clock: () => 1 });
  svc.createRecord(sample({ note: "alpha beta", group: "x" }));
  svc.createRecord(sample({ note: "gamma", group: "y" }));
  assert.equal(svc.search("alpha").length, 1);
  assert.equal(svc.search("alpha beta").length, 1);
  assert.equal(svc.search("missing").length, 0);
  assert.equal(svc.filter("group", "y").length, 1);
});
test("${ctx.name} events on off emit history", () => {
  const svc = create${P}({ clock: () => 5 });
  const seen = [];
  const off = svc.on("created", (record) => seen.push(record.id));
  const record = svc.createRecord(sample());
  off();
  svc.createRecord(sample());
  assert.deepEqual(seen, [record.id]);
  assert.equal(svc.eventHistory("created").length, 2);
  svc.emit("custom", { ok: true });
  assert.equal(svc.eventHistory("custom")[0].payload.ok, true);
});
test("${ctx.name} stats snapshot restore", () => {
  const svc = create${P}({ clock: () => 9 });
  const record = svc.createRecord(sample());
  svc.update(record.id, { note: "n" });
  const stats = svc.stats();
  assert.equal(stats.records, 1);
  assert.equal(stats.created, 1);
  assert.equal(stats.updated, 1);
  const copy = create${P}({ snapshot: svc.snapshot() });
  assert.equal(copy.get(record.id).note, "n");
  assert.equal(copy.list().length, 1);
});
`;
  return { code, test };
}

function pipelineKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: transform pipeline for ${ctx.domain || ctx.name}
function isPromiseLike(value) {
  return value != null && typeof value.then === "function";
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.stages = [];
    this.runs = 0;
    this.successes = 0;
    this.failures = 0;
    this.stageRuns = new Map();
    if (Array.isArray(opts.stages)) {
      for (const stage of opts.stages) {
        if (Array.isArray(stage)) this.addStage(stage[0], stage[1], stage[2]);
        else this.addStage(stage.name, stage.fn || stage.run, stage);
      }
    }
  }
  addStage(name, fn, options) {
    const key = String(name == null ? "" : name);
    if (!key) throw new TypeError("stage name must not be empty");
    if (typeof fn !== "function") throw new TypeError("stage " + key + " needs a function");
    if (this.stages.some(function (s) { return s.name === key; })) {
      throw new Error("${esc(ctx.name)} duplicate stage: " + key);
    }
    const opts = options || {};
    const retries = opts.retries == null ? (opts.retry == null ? 0 : Number(opts.retry)) : Number(opts.retries);
    if (!Number.isInteger(retries) || retries < 0) throw new RangeError("retries must be a non-negative integer");
    this.stages.push({ name: key, fn: fn, retries: retries });
    this.stageRuns.set(key, 0);
    return this;
  }
  add(name, fn, options) { return this.addStage(name, fn, options); }
  use(name, fn, options) {
    if (typeof name === "function") return this.addStage("stage-" + (this.stages.length + 1), name, fn);
    return this.addStage(name, fn, options);
  }
  removeStage(name) {
    const key = String(name);
    const before = this.stages.length;
    this.stages = this.stages.filter(function (s) { return s.name !== key; });
    return this.stages.length !== before;
  }
  hasStage(name) {
    const key = String(name);
    return this.stages.some(function (s) { return s.name === key; });
  }
  listStages() {
    return this.stages.map(function (s) { return { name: s.name, retries: s.retries }; });
  }
  stageNames() { return this.stages.map(function (s) { return s.name; }); }
  clear() { this.stages = []; this.stageRuns.clear(); return this; }
  get size() { return this.stages.length; }
  wrapError(stage, cause, attempts) {
    const message = cause && cause.message ? cause.message : String(cause);
    const error = new Error("${esc(ctx.name)} stage \\"" + stage.name + "\\" failed after " + attempts + " attempt(s): " + message);
    error.stage = stage.name;
    error.cause = cause;
    error.attempts = attempts;
    return error;
  }
  runStageSync(stage, value, context) {
    let attempts = 0;
    let lastError = null;
    while (attempts <= stage.retries) {
      attempts += 1;
      this.stageRuns.set(stage.name, (this.stageRuns.get(stage.name) || 0) + 1);
      try {
        const result = stage.fn(value, context);
        if (isPromiseLike(result)) {
          throw new Error("stage returned a promise; use runAsync for async stages");
        }
        return result;
      } catch (error) {
        lastError = error;
      }
    }
    throw this.wrapError(stage, lastError, attempts);
  }
  run(input, context) {
    this.runs += 1;
    const ctx = context || {};
    let value = input;
    try {
      for (const stage of this.stages) {
        value = this.runStageSync(stage, value, ctx);
      }
    } catch (error) {
      this.failures += 1;
      throw error;
    }
    this.successes += 1;
    return value;
  }
  async runStageAsync(stage, value, context) {
    let attempts = 0;
    let lastError = null;
    while (attempts <= stage.retries) {
      attempts += 1;
      this.stageRuns.set(stage.name, (this.stageRuns.get(stage.name) || 0) + 1);
      try {
        return await stage.fn(value, context);
      } catch (error) {
        lastError = error;
      }
    }
    throw this.wrapError(stage, lastError, attempts);
  }
  async runAsync(input, context) {
    this.runs += 1;
    const ctx = context || {};
    let value = input;
    try {
      for (const stage of this.stages) {
        value = await this.runStageAsync(stage, value, ctx);
      }
    } catch (error) {
      this.failures += 1;
      throw error;
    }
    this.successes += 1;
    return value;
  }
  tryRun(input, context) {
    try {
      return { ok: true, value: this.run(input, context), error: null };
    } catch (error) {
      return { ok: false, value: null, error: error };
    }
  }
  stats() {
    const stageRuns = {};
    for (const entry of this.stageRuns.entries()) stageRuns[entry[0]] = entry[1];
    return {
      name: this.moduleName,
      domain: this.domain,
      stages: this.stageNames(),
      runs: this.runs,
      successes: this.successes,
      failures: this.failures,
      stageRuns: stageRuns,
    };
  }
}
` + infoLines(ctx, "pipeline", "Pipeline module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} runs stages in order", () => {
  const pipe = create${P}();
  assert.ok(pipe instanceof ${P});
  pipe.addStage("double", (n) => n * 2);
  pipe.addStage("plus", (n) => n + 1);
  assert.equal(pipe.run(3), 7);
  assert.deepEqual(pipe.stageNames(), ["double", "plus"]);
});
test("${ctx.name} empty pipeline returns input", () => {
  const pipe = create${P}();
  assert.equal(pipe.run("x"), "x");
  assert.deepEqual(pipe.listStages(), []);
});
test("${ctx.name} retry recovers from transient failure", () => {
  const pipe = create${P}();
  let calls = 0;
  pipe.addStage("flaky", (n) => {
    calls += 1;
    if (calls < 3) throw new Error("not yet");
    return n + 10;
  }, { retries: 2 });
  assert.equal(pipe.run(1), 11);
  assert.equal(calls, 3);
  assert.equal(pipe.stats().stageRuns.flaky, 3);
});
test("${ctx.name} errors wrap the stage name", () => {
  const pipe = create${P}();
  pipe.addStage("ok", (n) => n);
  pipe.addStage("boom", () => { throw new Error("kaboom"); });
  assert.throws(() => pipe.run(1), /stage "boom" failed.*kaboom/);
  const result = pipe.tryRun(1);
  assert.equal(result.ok, false);
  assert.equal(result.error.stage, "boom");
  assert.equal(pipe.stats().failures, 2);
});
test("${ctx.name} removeStage and duplicates", () => {
  const pipe = create${P}();
  pipe.addStage("a", (n) => n + 1);
  assert.throws(() => pipe.addStage("a", (n) => n), /duplicate stage/);
  assert.equal(pipe.hasStage("a"), true);
  assert.equal(pipe.removeStage("a"), true);
  assert.equal(pipe.removeStage("a"), false);
  assert.equal(pipe.run(5), 5);
});
test("${ctx.name} runAsync supports async stages", async () => {
  const pipe = create${P}();
  pipe.addStage("async-double", async (n) => n * 2);
  pipe.addStage("sync-plus", (n) => n + 3);
  assert.equal(await pipe.runAsync(4), 11);
  assert.equal(pipe.stats().successes, 1);
});
`;
  return { code, test };
}

function workflowKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: state workflow for ${ctx.domain || ctx.name}
function stateName(value, label) {
  const name = String(value == null ? "" : value).trim();
  if (!name) throw new TypeError(label + " state name must not be empty");
  return name;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.states = new Set();
    this.transitions = new Map();
    this.guards = new Map();
    this.listeners = new Set();
    this.history = [];
    this.data = {};
    const states = opts.states || ["idle", "active", "done"];
    for (const state of states) this.addState(state);
    const transitions = opts.transitions || { idle: ["active"], active: ["done", "idle"], done: ["idle"] };
    if (Array.isArray(transitions)) {
      for (const entry of transitions) {
        if (Array.isArray(entry)) this.addTransition(entry[0], entry[1], entry[2]);
        else this.addTransition(entry.from, entry.to, entry.guard);
      }
    } else {
      for (const from of Object.keys(transitions)) {
        const targets = Array.isArray(transitions[from]) ? transitions[from] : [transitions[from]];
        for (const to of targets) this.addTransition(from, to);
      }
    }
    if (opts.guards) {
      for (const key of Object.keys(opts.guards)) {
        const parts = key.split("->");
        if (parts.length === 2) this.addGuard(parts[0].trim(), parts[1].trim(), opts.guards[key]);
      }
    }
    this.initial = stateName(opts.initial || opts.start || states[0] || "idle", "initial");
    this.addState(this.initial);
    this.current = this.initial;
    this.enteredAtStep = 0;
    this.step = 0;
  }
  addState(name) {
    const key = stateName(name, "state");
    this.states.add(key);
    if (!this.transitions.has(key)) this.transitions.set(key, new Set());
    return this;
  }
  hasState(name) { return this.states.has(String(name)); }
  listStates() { return Array.from(this.states); }
  addTransition(from, to, guard) {
    const source = stateName(from, "from");
    const target = stateName(to, "to");
    this.addState(source);
    this.addState(target);
    this.transitions.get(source).add(target);
    if (guard != null) this.addGuard(source, target, guard);
    return this;
  }
  removeTransition(from, to) {
    const set = this.transitions.get(String(from));
    if (!set) return false;
    this.guards.delete(String(from) + "->" + String(to));
    return set.delete(String(to));
  }
  addGuard(from, to, guard) {
    if (typeof guard !== "function") throw new TypeError("guard must be a function");
    this.guards.set(stateName(from, "from") + "->" + stateName(to, "to"), guard);
    return this;
  }
  listTransitions() {
    const out = [];
    for (const entry of this.transitions.entries()) {
      for (const to of entry[1]) out.push({ from: entry[0], to: to });
    }
    return out;
  }
  allowedFrom(state) {
    const set = this.transitions.get(String(state));
    return set ? Array.from(set) : [];
  }
  nextStates() { return this.allowedFrom(this.current); }
  can(to, data) {
    const target = String(to);
    const set = this.transitions.get(this.current);
    if (!set || !set.has(target)) return false;
    const guard = this.guards.get(this.current + "->" + target);
    if (!guard) return true;
    return Boolean(guard(Object.assign({}, this.data, data || {}), { from: this.current, to: target }));
  }
  is(state) { return this.current === String(state); }
  transition(to, data) {
    const target = stateName(to, "to");
    if (!this.states.has(target)) throw new Error("${esc(ctx.name)} unknown state: " + target);
    const set = this.transitions.get(this.current);
    if (!set || !set.has(target)) {
      throw new Error("${esc(ctx.name)} cannot transition from " + this.current + " to " + target);
    }
    const merged = Object.assign({}, this.data, data || {});
    const guard = this.guards.get(this.current + "->" + target);
    if (guard && !guard(merged, { from: this.current, to: target })) {
      throw new Error("${esc(ctx.name)} guard blocked transition from " + this.current + " to " + target);
    }
    const from = this.current;
    this.data = merged;
    this.current = target;
    this.step += 1;
    this.enteredAtStep = this.step;
    const entry = { from: from, to: target, data: Object.assign({}, data || {}), step: this.step };
    this.history.push(entry);
    for (const listener of Array.from(this.listeners)) listener(entry, this);
    return this.current;
  }
  go(to, data) { return this.transition(to, data); }
  onTransition(listener) {
    if (typeof listener !== "function") throw new TypeError("listener must be a function");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  reset(data) {
    const from = this.current;
    this.current = this.initial;
    this.data = Object.assign({}, data || {});
    this.step += 1;
    this.enteredAtStep = this.step;
    const entry = { from: from, to: this.initial, data: Object.assign({}, data || {}), step: this.step, reset: true };
    this.history.push(entry);
    for (const listener of Array.from(this.listeners)) listener(entry, this);
    return this.current;
  }
  getHistory() {
    return this.history.map(function (entry) {
      return Object.assign({}, entry, { data: Object.assign({}, entry.data) });
    });
  }
  stats() {
    return {
      name: this.moduleName,
      domain: this.domain,
      current: this.current,
      initial: this.initial,
      states: this.listStates(),
      transitions: this.listTransitions().length,
      history: this.history.length,
      step: this.step,
    };
  }
  snapshot() {
    return {
      name: this.moduleName,
      current: this.current,
      initial: this.initial,
      data: Object.assign({}, this.data),
      history: this.getHistory(),
      step: this.step,
    };
  }
  restore(snapshot) {
    if (!snapshot || !snapshot.current) throw new TypeError("snapshot with current state required");
    this.addState(snapshot.current);
    this.current = String(snapshot.current);
    this.data = Object.assign({}, snapshot.data || {});
    this.history = Array.isArray(snapshot.history) ? snapshot.history.map(function (e) { return Object.assign({}, e); }) : [];
    this.step = Number(snapshot.step || this.history.length);
    return this;
  }
}
` + infoLines(ctx, "workflow", "Workflow module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} default workflow transitions", () => {
  const flow = create${P}();
  assert.ok(flow instanceof ${P});
  assert.equal(flow.current, "idle");
  assert.equal(flow.can("active"), true);
  assert.equal(flow.can("done"), false);
  flow.transition("active");
  assert.equal(flow.current, "active");
  flow.transition("done");
  assert.equal(flow.is("done"), true);
});
test("${ctx.name} invalid transitions throw", () => {
  const flow = create${P}();
  assert.throws(() => flow.transition("done"), /cannot transition/);
  assert.throws(() => flow.transition("nope"), /unknown state/);
  assert.equal(flow.current, "idle");
});
test("${ctx.name} custom states and transitions", () => {
  const flow = create${P}({
    states: ["draft", "review", "published"],
    transitions: { draft: ["review"], review: ["published", "draft"], published: [] },
    initial: "draft",
  });
  flow.transition("review");
  assert.deepEqual(flow.nextStates().sort(), ["draft", "published"]);
  flow.transition("published");
  assert.equal(flow.current, "published");
  assert.deepEqual(flow.listStates(), ["draft", "review", "published"]);
});
test("${ctx.name} guards block transitions", () => {
  const flow = create${P}({
    states: ["open", "closed"],
    transitions: [["open", "closed"]],
    initial: "open",
  });
  flow.addGuard("open", "closed", (data) => Boolean(data.approved));
  assert.equal(flow.can("closed"), false);
  assert.equal(flow.can("closed", { approved: true }), true);
  assert.throws(() => flow.transition("closed"), /guard blocked/);
  flow.transition("closed", { approved: true });
  assert.equal(flow.current, "closed");
});
test("${ctx.name} history listeners and reset", () => {
  const flow = create${P}();
  const seen = [];
  flow.onTransition((entry) => seen.push(entry.from + "->" + entry.to));
  flow.transition("active", { job: 1 });
  flow.transition("done");
  assert.deepEqual(seen, ["idle->active", "active->done"]);
  assert.equal(flow.getHistory().length, 2);
  assert.equal(flow.getHistory()[0].data.job, 1);
  flow.reset();
  assert.equal(flow.current, "idle");
});
test("${ctx.name} addTransition and snapshot", () => {
  const flow = create${P}({ states: ["a"], transitions: {}, initial: "a" });
  flow.addTransition("a", "b");
  assert.equal(flow.can("b"), true);
  flow.transition("b");
  const copy = create${P}({ states: ["a", "b"], transitions: { a: ["b"] }, initial: "a" });
  copy.restore(flow.snapshot());
  assert.equal(copy.current, "b");
  assert.equal(flow.stats().transitions, 1);
  assert.equal(flow.removeTransition("a", "b"), true);
});
`;
  return { code, test };
}

function validationKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: schema validation for ${ctx.domain || ctx.name}
function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}
function checkType(value, type) {
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "array") return Array.isArray(value);
  if (type === "object") return value != null && typeof value === "object" && !Array.isArray(value);
  if (type === "any") return true;
  return typeOf(value) === type;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.schema = {};
    this.validations = 0;
    if (opts.schema) this.defineSchema(opts.schema);
  }
  defineSchema(schema) {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
      throw new TypeError("schema must be an object mapping fields to rules");
    }
    const next = {};
    for (const field of Object.keys(schema)) {
      const rule = schema[field] || {};
      if (typeof rule !== "object" || Array.isArray(rule)) throw new TypeError("rule for " + field + " must be an object");
      next[field] = Object.assign({}, rule);
      if (next[field].pattern != null && !(next[field].pattern instanceof RegExp)) {
        next[field].pattern = new RegExp(String(next[field].pattern));
      }
      if (next[field].enum != null && !Array.isArray(next[field].enum)) {
        throw new TypeError("enum for " + field + " must be an array");
      }
    }
    this.schema = next;
    return this;
  }
  addField(field, rule) {
    const next = Object.assign({}, this.schema);
    next[String(field)] = rule || {};
    return this.defineSchema(next);
  }
  fields() { return Object.keys(this.schema); }
  validateField(field, value) {
    const rule = this.schema[String(field)];
    if (!rule) return [];
    return this.checkField(String(field), value, rule, value !== undefined);
  }
  checkField(field, value, rule, present) {
    const errors = [];
    const missing = !present || value === undefined || value === null || (typeof value === "string" && value === "" && rule.required);
    if (rule.required && missing) {
      errors.push(field + " is required");
      return errors;
    }
    if (!present || value === undefined || value === null) return errors;
    if (rule.type && !checkType(value, rule.type)) {
      errors.push(field + " must be of type " + rule.type + ", got " + typeOf(value));
      return errors;
    }
    if (rule.enum && !rule.enum.includes(value)) {
      errors.push(field + " must be one of: " + rule.enum.join(", "));
    }
    if (typeof value === "number") {
      if (rule.min != null && value < rule.min) errors.push(field + " must be at least " + rule.min);
      if (rule.max != null && value > rule.max) errors.push(field + " must be at most " + rule.max);
    }
    if (typeof value === "string" || Array.isArray(value)) {
      if (rule.minLength != null && value.length < rule.minLength) {
        errors.push(field + " must have length at least " + rule.minLength);
      }
      if (rule.maxLength != null && value.length > rule.maxLength) {
        errors.push(field + " must have length at most " + rule.maxLength);
      }
      if (rule.min != null && typeof value === "string" && value.length < rule.min) {
        errors.push(field + " must have length at least " + rule.min);
      }
      if (rule.max != null && typeof value === "string" && value.length > rule.max) {
        errors.push(field + " must have length at most " + rule.max);
      }
    }
    if (rule.pattern && typeof value === "string" && !rule.pattern.test(value)) {
      errors.push(field + " does not match pattern " + rule.pattern);
    }
    if (typeof rule.validate === "function") {
      const result = rule.validate(value);
      if (result !== true) errors.push(typeof result === "string" ? result : field + " is invalid");
    }
    return errors;
  }
  validate(obj, options) {
    this.validations += 1;
    const opts = options || {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return { valid: false, errors: ["value must be an object"] };
    }
    const errors = [];
    for (const field of Object.keys(this.schema)) {
      const rule = this.schema[field];
      const present = field in obj;
      const fieldErrors = this.checkField(field, obj[field], rule, present);
      for (const error of fieldErrors) errors.push(error);
    }
    if (opts.strict) {
      for (const key of Object.keys(obj)) {
        if (!(key in this.schema)) errors.push(key + " is not allowed");
      }
    }
    return { valid: errors.length === 0, errors: errors };
  }
  isValid(obj) { return this.validate(obj).valid; }
  assertValid(obj, options) {
    const result = this.validate(obj, options);
    if (!result.valid) {
      const error = new Error("${esc(ctx.name)} validation failed: " + result.errors.join("; "));
      error.errors = result.errors;
      throw error;
    }
    return obj;
  }
  stats() {
    return {
      name: this.moduleName,
      domain: this.domain,
      fields: this.fields(),
      validations: this.validations,
    };
  }
}
` + infoLines(ctx, "validation", "Validation module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
function makeValidator() {
  const v = create${P}();
  v.defineSchema({
    name: { required: true, type: "string", min: 2, max: 20 },
    age: { type: "integer", min: 0, max: 150 },
    email: { type: "string", pattern: /^[^@]+@[^@]+$/ },
    role: { enum: ["admin", "member", "guest"] },
  });
  return v;
}
test("${ctx.name} valid object passes", () => {
  const v = makeValidator();
  assert.ok(v instanceof ${P});
  const result = v.validate({ name: "Jay", age: 30, email: "a@b.ca", role: "admin" });
  assert.deepEqual(result, { valid: true, errors: [] });
  assert.equal(v.isValid({ name: "Jo" }), true);
});
test("${ctx.name} required and type errors", () => {
  const v = makeValidator();
  const result = v.validate({ age: "old" });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("name is required")));
  assert.ok(result.errors.some((e) => e.includes("age must be of type integer")));
});
test("${ctx.name} min max bounds", () => {
  const v = makeValidator();
  assert.ok(v.validate({ name: "J" }).errors.some((e) => e.includes("name")));
  assert.ok(v.validate({ name: "Jay", age: -1 }).errors.some((e) => e.includes("at least 0")));
  assert.ok(v.validate({ name: "Jay", age: 999 }).errors.some((e) => e.includes("at most 150")));
  assert.deepEqual(v.validateField("age", 42), []);
  assert.equal(v.validateField("age", -5).length, 1);
});
test("${ctx.name} pattern and enum", () => {
  const v = makeValidator();
  assert.ok(v.validate({ name: "Jay", email: "nope" }).errors.some((e) => e.includes("email")));
  assert.ok(v.validate({ name: "Jay", role: "boss" }).errors.some((e) => e.includes("role must be one of")));
  assert.equal(v.validate({ name: "Jay", role: "guest" }).valid, true);
});
test("${ctx.name} assertValid throws with errors", () => {
  const v = makeValidator();
  assert.equal(v.assertValid({ name: "Jay" }).name, "Jay");
  assert.throws(() => v.assertValid({}), /validation failed: name is required/);
  try {
    v.assertValid({});
    assert.fail("should have thrown");
  } catch (error) {
    assert.ok(Array.isArray(error.errors));
  }
});
test("${ctx.name} strict mode and schema via options", () => {
  const v = create${P}({ schema: { id: { required: true, type: "number" } } });
  assert.equal(v.validate({ id: 1, extra: 2 }).valid, true);
  assert.equal(v.validate({ id: 1, extra: 2 }, { strict: true }).valid, false);
  assert.deepEqual(v.fields(), ["id"]);
  assert.equal(v.validate(null).valid, false);
});
`;
  return { code, test };
}

function searchKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: full-text search index for ${ctx.domain || ctx.name}
export function tokenize(text) {
  return String(text == null ? "" : text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(function (token) { return token.length > 0; });
}
function termFrequencies(tokens) {
  const counts = new Map();
  for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
  return counts;
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.documents = new Map();
    this.index = new Map();
    this.searches = 0;
    if (opts.snapshot) this.restore(opts.snapshot);
    if (Array.isArray(opts.documents)) {
      for (const doc of opts.documents) this.addDocument(doc.id, doc.text, doc.meta);
    }
  }
  tokenize(text) { return tokenize(text); }
  addDocument(id, text, meta) {
    const key = String(id == null ? "" : id);
    if (!key) throw new TypeError("document id must not be empty");
    if (this.documents.has(key)) this.removeDocument(key);
    const body = String(text == null ? "" : text);
    const tokens = tokenize(body);
    const frequencies = termFrequencies(tokens);
    const doc = { id: key, text: body, meta: Object.assign({}, meta || {}), length: tokens.length };
    this.documents.set(key, doc);
    for (const entry of frequencies.entries()) {
      const term = entry[0];
      if (!this.index.has(term)) this.index.set(term, new Map());
      this.index.get(term).set(key, entry[1]);
    }
    return { id: key, length: tokens.length };
  }
  add(id, text, meta) { return this.addDocument(id, text, meta); }
  removeDocument(id) {
    const key = String(id);
    const doc = this.documents.get(key);
    if (!doc) return false;
    for (const term of new Set(tokenize(doc.text))) {
      const postings = this.index.get(term);
      if (postings) {
        postings.delete(key);
        if (postings.size === 0) this.index.delete(term);
      }
    }
    this.documents.delete(key);
    return true;
  }
  remove(id) { return this.removeDocument(id); }
  has(id) { return this.documents.has(String(id)); }
  get(id) {
    const doc = this.documents.get(String(id));
    return doc ? { id: doc.id, text: doc.text, meta: Object.assign({}, doc.meta), length: doc.length } : null;
  }
  listDocuments() {
    return Array.from(this.documents.values()).map(function (doc) {
      return { id: doc.id, text: doc.text, meta: Object.assign({}, doc.meta), length: doc.length };
    });
  }
  get size() { return this.documents.size; }
  clear() { this.documents.clear(); this.index.clear(); }
  search(query, options) {
    this.searches += 1;
    const opts = options || {};
    const limit = opts.limit == null ? 10 : Number(opts.limit);
    const terms = tokenize(query);
    if (terms.length === 0 || this.documents.size === 0) return [];
    const scores = new Map();
    const totalDocs = this.documents.size;
    for (const term of terms) {
      const postings = this.index.get(term);
      if (!postings) continue;
      const idf = Math.log(1 + totalDocs / postings.size);
      for (const entry of postings.entries()) {
        const docId = entry[0];
        const tf = entry[1];
        const doc = this.documents.get(docId);
        const normalized = doc && doc.length > 0 ? tf / doc.length : tf;
        const contribution = (tf + normalized) * idf;
        scores.set(docId, (scores.get(docId) || 0) + contribution);
      }
    }
    const results = [];
    for (const entry of scores.entries()) {
      const doc = this.documents.get(entry[0]);
      if (!doc) continue;
      results.push({
        id: doc.id,
        score: entry[1],
        text: doc.text,
        meta: Object.assign({}, doc.meta),
      });
    }
    results.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.id < b.id ? -1 : 1;
    });
    return limit >= 0 ? results.slice(0, limit) : results;
  }
  searchIds(query, options) {
    return this.search(query, options).map(function (r) { return r.id; });
  }
  terms() { return Array.from(this.index.keys()).sort(); }
  documentFrequency(term) {
    const postings = this.index.get(String(term).toLowerCase());
    return postings ? postings.size : 0;
  }
  stats() {
    let totalTokens = 0;
    for (const doc of this.documents.values()) totalTokens += doc.length;
    return {
      name: this.moduleName,
      domain: this.domain,
      documents: this.documents.size,
      terms: this.index.size,
      totalTokens: totalTokens,
      averageLength: this.documents.size ? totalTokens / this.documents.size : 0,
      searches: this.searches,
    };
  }
  snapshot() {
    return {
      name: this.moduleName,
      documents: this.listDocuments().map(function (doc) {
        return { id: doc.id, text: doc.text, meta: doc.meta };
      }),
    };
  }
  restore(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.documents)) throw new TypeError("snapshot with documents array required");
    this.clear();
    for (const doc of snapshot.documents) this.addDocument(doc.id, doc.text, doc.meta);
    return this;
  }
}
` + infoLines(ctx, "search", "Search index module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
function seeded() {
  const index = create${P}();
  index.addDocument("a", "the quick brown fox jumps");
  index.addDocument("b", "the lazy dog sleeps all day");
  index.addDocument("c", "quick quick quick hare runs");
  return index;
}
test("${ctx.name} tokenize splits and lowercases", () => {
  const index = create${P}();
  assert.ok(index instanceof ${P});
  assert.deepEqual(index.tokenize("Hello, World! 42"), ["hello", "world", "42"]);
  assert.deepEqual(index.tokenize(""), []);
});
test("${ctx.name} search finds matching documents", () => {
  const index = seeded();
  assert.deepEqual(index.searchIds("fox"), ["a"]);
  assert.deepEqual(index.searchIds("missing"), []);
  assert.equal(index.search("the").length, 2);
});
test("${ctx.name} ranking favors term frequency", () => {
  const index = seeded();
  const results = index.search("quick");
  assert.equal(results[0].id, "c");
  assert.equal(results[1].id, "a");
  assert.ok(results[0].score > results[1].score);
});
test("${ctx.name} limit and meta", () => {
  const index = create${P}();
  index.addDocument("x", "apple banana", { kind: "fruit" });
  index.addDocument("y", "apple cherry", { kind: "fruit" });
  const results = index.search("apple", { limit: 1 });
  assert.equal(results.length, 1);
  assert.equal(results[0].meta.kind, "fruit");
});
test("${ctx.name} remove and replace documents", () => {
  const index = seeded();
  assert.equal(index.removeDocument("a"), true);
  assert.deepEqual(index.searchIds("fox"), []);
  index.addDocument("b", "fox now lives here");
  assert.deepEqual(index.searchIds("fox"), ["b"]);
  assert.equal(index.removeDocument("missing"), false);
  assert.equal(index.has("b"), true);
});
test("${ctx.name} stats snapshot restore", () => {
  const index = seeded();
  const stats = index.stats();
  assert.equal(stats.documents, 3);
  assert.ok(stats.terms > 5);
  assert.equal(index.documentFrequency("quick"), 2);
  const copy = create${P}({ snapshot: index.snapshot() });
  assert.deepEqual(copy.searchIds("hare"), ["c"]);
  assert.equal(copy.get("a").text.includes("fox"), true);
});
`;
  return { code, test };
}

function errorsKind(ctx) {
  const P = ctx.pascal;
  const code = `// ${ctx.name}: structured errors for ${ctx.domain || ctx.name}
export function makeError(message, options) {
  const opts = options || {};
  const error = new Error(message == null ? "error" : String(message));
  error.name = opts.name ? String(opts.name) : "${esc(ctx.name)}Error";
  error.line = opts.line == null ? null : Number(opts.line);
  error.column = opts.column == null ? null : Number(opts.column);
  error.code = opts.code == null ? null : String(opts.code);
  if (opts.cause !== undefined) error.cause = opts.cause;
  error.isStructured = true;
  return error;
}
export function formatError(error, source) {
  if (!error) return "";
  const message = error.message ? String(error.message) : String(error);
  const location = [];
  if (error.line != null) location.push("line " + error.line);
  if (error.column != null) location.push("column " + error.column);
  let header = message;
  if (error.code) header = "[" + error.code + "] " + header;
  if (location.length) header += " (" + location.join(", ") + ")";
  const lines = [header];
  if (source != null && error.line != null) {
    const sourceLines = String(source).split("\\n");
    const index = Number(error.line) - 1;
    if (index >= 0 && index < sourceLines.length) {
      const text = sourceLines[index];
      lines.push(text);
      const column = error.column == null ? 1 : Math.max(1, Number(error.column));
      lines.push(" ".repeat(column - 1) + "^");
    }
  }
  return lines.join("\\n");
}
export function collect(fn) {
  if (typeof fn !== "function") throw new TypeError("collect needs a function");
  try {
    return { value: fn(), error: null };
  } catch (error) {
    return { value: null, error: error };
  }
}
export async function collectAsync(fn) {
  if (typeof fn !== "function") throw new TypeError("collectAsync needs a function");
  try {
    return { value: await fn(), error: null };
  } catch (error) {
    return { value: null, error: error };
  }
}
export class ErrorBag {
  constructor() {
    this.items = [];
  }
  add(error, options) {
    const normalized = typeof error === "string" ? makeError(error, options) : error;
    if (!normalized || typeof normalized !== "object") throw new TypeError("error object or message required");
    this.items.push(normalized);
    return normalized;
  }
  addMessage(message, options) { return this.add(makeError(message, options)); }
  list() { return this.items.slice(); }
  get size() { return this.items.length; }
  get length() { return this.items.length; }
  hasErrors() { return this.items.length > 0; }
  clear() { this.items = []; return this; }
  messages() {
    return this.items.map(function (error) { return error.message ? String(error.message) : String(error); });
  }
  formatAll(source) {
    return this.items.map(function (error) { return formatError(error, source); }).join("\\n");
  }
  throwIfAny() {
    if (this.items.length === 0) return false;
    if (this.items.length === 1) throw this.items[0];
    const error = makeError(this.items.length + " errors occurred: " + this.messages().join("; "), { code: "MULTIPLE" });
    error.errors = this.list();
    throw error;
  }
}
export class ${P} {
  constructor(options) {
    const opts = options || {};
    this.moduleName = "${esc(ctx.name)}";
    this.domain = "${esc(ctx.domain || ctx.name)}";
    this.source = opts.source == null ? null : String(opts.source);
    this.bag = new ErrorBag();
    this.created = 0;
  }
  makeError(message, options) {
    this.created += 1;
    return makeError(message, options);
  }
  error(message, options) { return this.makeError(message, options); }
  formatError(error, source) {
    return formatError(error, source == null ? this.source : source);
  }
  format(error, source) { return this.formatError(error, source); }
  collect(fn) { return collect(fn); }
  collectAsync(fn) { return collectAsync(fn); }
  newBag() { return new ErrorBag(); }
  createBag() { return new ErrorBag(); }
  get ErrorBag() { return ErrorBag; }
  add(error, options) { return this.bag.add(error, options); }
  list() { return this.bag.list(); }
  clear() { this.bag.clear(); return this; }
  hasErrors() { return this.bag.hasErrors(); }
  throwIfAny() { return this.bag.throwIfAny(); }
  setSource(source) {
    this.source = source == null ? null : String(source);
    return this;
  }
  stats() {
    return {
      name: this.moduleName,
      domain: this.domain,
      created: this.created,
      collected: this.bag.size,
      hasSource: this.source != null,
    };
  }
}
` + infoLines(ctx, "errors", "Structured errors module for " + (ctx.domain || ctx.name)) + "\n";
  const test = testHead(ctx) + `
test("${ctx.name} makeError carries location and code", () => {
  const errors = create${P}();
  assert.ok(errors instanceof ${P});
  const error = errors.makeError("bad token", { line: 3, column: 5, code: "E_PARSE" });
  assert.equal(error.message, "bad token");
  assert.equal(error.line, 3);
  assert.equal(error.column, 5);
  assert.equal(error.code, "E_PARSE");
});
test("${ctx.name} formatError shows caret line", () => {
  const errors = create${P}();
  const source = "first line\\nsecond line\\nthird line";
  const error = errors.makeError("oops", { line: 2, column: 3, code: "E1" });
  const text = errors.formatError(error, source);
  assert.ok(text.includes("[E1] oops (line 2, column 3)"));
  assert.ok(text.includes("second line"));
  assert.ok(text.includes("  ^"));
});
test("${ctx.name} formatError without source", () => {
  const errors = create${P}();
  assert.equal(errors.formatError(errors.makeError("plain")), "plain");
  assert.equal(errors.formatError(null), "");
});
test("${ctx.name} collect returns value or error", () => {
  const errors = create${P}();
  assert.deepEqual(errors.collect(() => 42), { value: 42, error: null });
  const failed = errors.collect(() => { throw errors.makeError("nope", { code: "X" }); });
  assert.equal(failed.value, null);
  assert.equal(failed.error.code, "X");
});
test("${ctx.name} ErrorBag add list clear throwIfAny", () => {
  const errors = create${P}();
  const bag = errors.newBag();
  assert.equal(bag.hasErrors(), false);
  assert.equal(bag.throwIfAny(), false);
  bag.add("first problem");
  bag.add(errors.makeError("second problem", { line: 1 }));
  assert.equal(bag.size, 2);
  assert.deepEqual(bag.messages(), ["first problem", "second problem"]);
  assert.throws(() => bag.throwIfAny(), /2 errors occurred/);
  bag.clear();
  assert.equal(bag.size, 0);
});
test("${ctx.name} single error bag rethrows it and stats", async () => {
  const errors = create${P}({ source: "a\\nb" });
  errors.add("only one");
  assert.throws(() => errors.throwIfAny(), /only one/);
  assert.equal(errors.list().length, 1);
  errors.clear();
  assert.equal(errors.hasErrors(), false);
  const result = await errors.collectAsync(async () => "done");
  assert.equal(result.value, "done");
  assert.equal(errors.stats().hasSource, true);
});
`;
  return { code, test };
}

export const WORLD_KINDS = {
  vector: vectorKind,
  bodies: bodiesKind,
  forces: forcesKind,
  collision: collisionKind,
  world: worldKind,
  objects: objectsKind,
  commits: commitsKind,
  diff: diffKind,
  refs: refsKind,
  sheet: sheetKind,
  generic: genericKind,
  pipeline: pipelineKind,
  workflow: workflowKind,
  validation: validationKind,
  search: searchKind,
  errors: errorsKind,
};
