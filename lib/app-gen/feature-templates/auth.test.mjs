import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import {
  hashPassword, verifyPassword, createUser, bootstrapAdmin, authenticate, verifyToken,
  logout, changePassword, hasPermission, requirePermission, listUsers, normalizeEmail, validatePassword,
} from '../src/auth.mjs';
import { AuthError, PermissionError } from '../src/errors.mjs';
import { recordAudit, verifyAuditChain } from '../src/audit.mjs';

test('password hashes use salted scrypt and verify safely', () => {
  const first = hashPassword('secret123');
  const second = hashPassword('secret123');
  assert.notEqual(first, second);
  assert.match(first, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(verifyPassword('secret123', first), true);
  assert.equal(verifyPassword('wrong123', first), false);
  assert.equal(verifyPassword('secret123', 'broken'), false);
});

test('password and email validation reject weak input', () => {
  assert.equal(normalizeEmail('  Admin@Example.COM '), 'admin@example.com');
  assert.throws(() => normalizeEmail('not-an-email'), AuthError);
  assert.throws(() => validatePassword('short'), /at least 8/);
  assert.throws(() => validatePassword('abcdefgh'), /letter and one digit/);
  assert.equal(validatePassword('abc12345'), 'abc12345');
});

test('bootstrap creates exactly one admin then closes', () => {
  const ctx = createContext({});
  const admin = bootstrapAdmin(ctx.store, { email: 'owner@shop.test', password: 'owner-pass-1', name: 'Owner' });
  assert.equal(admin.role, 'admin');
  assert.equal(admin.passwordHash, undefined);
  assert.equal(listUsers(ctx.store).length, 1);
  assert.throws(() => bootstrapAdmin(ctx.store, {}), /already exist/);
});

test('login issues a session token and tracks failures', () => {
  const ctx = createContext({});
  createUser(ctx.store, { email: 'clerk@shop.test', password: 'clerk-pass-1', name: 'Clerk', role: 'clerk' });
  const login = authenticate(ctx.store, 'clerk@shop.test', 'clerk-pass-1');
  assert.match(login.token, /^[0-9a-f]{64}$/);
  assert.equal(login.user.email, 'clerk@shop.test');
  assert.equal(login.permissions.includes('invoice:write'), true);
  const verified = verifyToken(ctx.store, login.token);
  assert.equal(verified.user.id, login.user.id);
  assert.equal(verified.session.role, 'clerk');
  assert.throws(() => authenticate(ctx.store, 'clerk@shop.test', 'bad-pass-9'), /invalid email or password/);
  assert.throws(() => verifyToken(ctx.store, 'not-a-token'), /invalid session/);
});

test('logout revokes the session and password change works', () => {
  const ctx = createContext({});
  const user = createUser(ctx.store, { email: 'mgr@shop.test', password: 'manager-pass-1', name: 'Manager', role: 'manager' });
  const login = authenticate(ctx.store, 'mgr@shop.test', 'manager-pass-1');
  assert.equal(logout(ctx.store, login.token).revoked, true);
  assert.throws(() => verifyToken(ctx.store, login.token), /revoked/);
  changePassword(ctx.store, user.id, 'manager-pass-1', 'manager-pass-2');
  assert.throws(() => authenticate(ctx.store, 'mgr@shop.test', 'manager-pass-1'), AuthError);
  assert.ok(authenticate(ctx.store, 'mgr@shop.test', 'manager-pass-2').token);
});

test('role permissions gate privileged actions', () => {
  assert.equal(hasPermission('admin', 'users:manage'), true);
  assert.equal(hasPermission('manager', 'payment:write'), true);
  assert.equal(hasPermission('clerk', 'refund:write'), false);
  assert.equal(hasPermission('viewer', 'stock:write'), false);
  assert.doesNotThrow(() => requirePermission({ role: 'manager' }, 'reports:view'));
  assert.throws(() => requirePermission({ role: 'viewer' }, 'stock:write'), PermissionError);
  assert.throws(() => requirePermission(null, 'reports:view'), AuthError);
});

test('audit entries chain by hash', () => {
  const ctx = createContext({});
  const first = recordAudit(ctx.store, { actorId: 'u1', action: 'test.one', entity: 'x', entityId: '1' });
  const second = recordAudit(ctx.store, { actorId: 'u1', action: 'test.two', entity: 'x', entityId: '2' });
  assert.equal(second.prevHash, first.hash);
  assert.equal(verifyAuditChain(ctx.store).ok, true);
  assert.equal(verifyAuditChain(ctx.store).entries, 2);
});
