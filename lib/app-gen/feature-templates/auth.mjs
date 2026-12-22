// Authentication, password hashing, sessions and role permissions.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { usersCrud, sessionsCrud, ConflictError } from './store.mjs';
import { AuthError, PermissionError } from './errors.mjs';
import { recordAudit } from './audit.mjs';

export const ROLES = ['admin', 'manager', 'clerk', 'viewer'];
export const ROLE_PERMISSIONS = {
  admin: ['*'],
  manager: ['users:manage', 'stock:read', 'stock:write', 'invoice:read', 'invoice:write', 'payment:read', 'payment:write', 'refund:write', 'csv:import', 'csv:export', 'reports:view', 'audit:view'],
  clerk: ['stock:read', 'invoice:read', 'invoice:write', 'payment:read', 'payment:write', 'csv:export', 'reports:view'],
  viewer: ['stock:read', 'invoice:read', 'payment:read', 'reports:view', 'csv:export'],
};
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

export function normalizeEmail(email) {
  const value = String(email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(value)) throw new AuthError('a valid email address is required');
  return value;
}

export function validatePassword(password) {
  const value = String(password ?? '');
  if (value.length < 8) throw new AuthError('password must be at least 8 characters');
  if (value.length > 200) throw new AuthError('password is too long');
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    throw new AuthError('password must contain at least one letter and one digit');
  }
  return value;
}

export function hashPassword(password, saltHex = randomBytes(16).toString('hex')) {
  validatePassword(password);
  const derived = scryptSync(String(password), saltHex, 32).toString('hex');
  return `scrypt$${saltHex}$${derived}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const candidate = scryptSync(String(password ?? ''), parts[1], 32);
  const expected = Buffer.from(parts[2], 'hex');
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

export function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

export function permissionsFor(role) {
  return [...(ROLE_PERMISSIONS[role] || [])];
}

export function hasPermission(roleOrUser, permission) {
  const role = typeof roleOrUser === 'string' ? roleOrUser : roleOrUser?.role;
  const granted = ROLE_PERMISSIONS[role] || [];
  return granted.includes('*') || granted.includes(permission);
}

export function requirePermission(user, permission) {
  if (!user) throw new AuthError('authentication required');
  if (!hasPermission(user, permission)) {
    throw new PermissionError(`role ${user.role || 'unknown'} cannot ${permission}`);
  }
  return user;
}

export function listUsers(store) {
  return usersCrud.list(store, { limit: 1000, offset: 0 }).rows.map(sanitizeUser);
}

export function findUserByEmail(store, email) {
  const normalized = normalizeEmail(email);
  return usersCrud.findBy(store, 'email', normalized)[0] || null;
}

export function createUser(store, input, actorId = 'system') {
  const email = normalizeEmail(input.email);
  const password = validatePassword(input.password);
  const role = input.role || 'clerk';
  if (!ROLES.includes(role)) throw new AuthError(`unknown role ${role}; use ${ROLES.join(', ')}`);
  if (findUserByEmail(store, email)) throw new ConflictError('user email already in use: ' + email);
  const user = usersCrud.create(store, {
    email,
    name: String(input.name || email.split('@')[0]).trim() || 'User',
    passwordHash: hashPassword(password),
    role,
    active: input.active !== false,
    failedLogins: 0,
  });
  recordAudit(store, { actorId, action: 'auth.user.create', entity: 'users', entityId: user.id, detail: `${email} ${role}` });
  return sanitizeUser(user);
}

export function bootstrapAdmin(store, input = {}) {
  const existing = usersCrud.list(store, { limit: 1, offset: 0 }).total;
  if (existing > 0) throw new ConflictError('bootstrap is closed: users already exist');
  const email = input.email || 'admin@local.test';
  const password = input.password || 'admin-pass-123';
  return createUser(store, { email, password, name: input.name || 'Administrator', role: 'admin' }, 'bootstrap');
}

function tokenDigest(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function createSession(store, user, { ttlMs = SESSION_TTL_MS, now = Date.now() } = {}) {
  const token = randomBytes(32).toString('hex');
  const tokenHash = tokenDigest(token);
  const expiresAtMs = Number(now) + Number(ttlMs);
  const session = sessionsCrud.create(store, {
    tokenHash,
    userId: user.id,
    role: user.role,
    expiresAtMs,
    revoked: false,
  });
  return { token, session: { id: session.id, userId: session.userId, role: session.role, expiresAtMs }, user: sanitizeUser(user) };
}

export function authenticate(store, email, password, { now = Date.now(), ttlMs = SESSION_TTL_MS } = {}) {
  const user = findUserByEmail(store, email);
  if (!user) throw new AuthError('invalid email or password');
  if (!user.active) throw new AuthError('user account is disabled');
  if (user.lockedUntil && Date.parse(user.lockedUntil) > now) {
    throw new AuthError('account is temporarily locked; try again later');
  }
  const ok = verifyPassword(password, user.passwordHash);
  if (!ok) {
    const failedLogins = (user.failedLogins || 0) + 1;
    const patch = { failedLogins };
    if (failedLogins >= MAX_FAILED_LOGINS) patch.lockedUntil = new Date(now + LOCKOUT_MS).toISOString();
    usersCrud.update(store, user.id, patch, user.version);
    recordAudit(store, { actorId: user.id, action: 'auth.login.fail', entity: 'users', entityId: user.id, detail: `attempt ${failedLogins}` });
    throw new AuthError('invalid email or password');
  }
  const updated = usersCrud.update(store, user.id, {
    failedLogins: 0,
    lockedUntil: undefined,
    lastLoginAt: new Date(now).toISOString(),
  }, user.version);
  const issued = createSession(store, updated, { ttlMs, now });
  recordAudit(store, { actorId: user.id, action: 'auth.login', entity: 'users', entityId: user.id, detail: user.email });
  return { ...issued, permissions: permissionsFor(user.role) };
}

export function verifyToken(store, token, now = Date.now()) {
  if (!token) throw new AuthError('missing bearer token');
  const digest = tokenDigest(token);
  const session = sessionsCrud.findBy(store, 'tokenHash', digest)[0];
  if (!session) throw new AuthError('invalid session token');
  if (session.revoked) throw new AuthError('session was revoked');
  if (Number(session.expiresAtMs) <= Number(now)) throw new AuthError('session expired');
  const user = usersCrud.get(store, session.userId);
  if (!user || !user.active) throw new AuthError('user account is unavailable');
  return { session, user: sanitizeUser(user), permissions: permissionsFor(user.role) };
}

export function logout(store, token) {
  const digest = tokenDigest(token);
  const session = sessionsCrud.findBy(store, 'tokenHash', digest)[0];
  if (!session) return { revoked: false };
  const updated = sessionsCrud.update(store, session.id, { revoked: true }, session.version);
  recordAudit(store, { actorId: session.userId, action: 'auth.logout', entity: 'sessions', entityId: session.id });
  return { revoked: true, sessionId: updated.id };
}

export function changePassword(store, userId, currentPassword, newPassword, actorId = userId) {
  const user = usersCrud.get(store, userId);
  if (!user) throw new AuthError('user not found');
  if (!verifyPassword(currentPassword, user.passwordHash)) throw new AuthError('current password is incorrect');
  const passwordHash = hashPassword(newPassword);
  const updated = usersCrud.update(store, user.id, { passwordHash }, user.version);
  recordAudit(store, { actorId, action: 'auth.password.change', entity: 'users', entityId: user.id });
  return sanitizeUser(updated);
}
