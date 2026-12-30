/**
 * Feature expansion for an existing library app: reservations + fines.
 *
 * featureFiles(existing) takes { relativePath: content } for an app with
 * src/library.mjs (class Library: checkout/returnBook/addBook/addMember/
 * toJSON over data {books, members, loans}), src/store.mjs
 * (loadStore/saveStore), src/cli.mjs (add-book/checkout/return commands)
 * and README.md. It returns { relativePath: content } for the new and
 * patched files, or null when any anchor it needs is missing, so callers
 * can fall back instead of writing a half-patched app.
 *
 * Patching is anchor-based, never whole-file replacement of the existing
 * modules: library methods are renamed and wrapped (original bodies and
 * signatures keep working), the constructor gains reservations/fines
 * defaults, store load/save gain default-merging wrappers, and the CLI
 * gains reserve/cancel/fines/pay alongside the original commands.
 * Generated sources below deliberately avoid template literals so they
 * can live inside this file's template strings without escaping games.
 */

const RESERVATIONS_SOURCE = `// Reservations: a FIFO queue per book.
//
// A reservation record is
//   { id, bookId, memberId, reservedAt, createdAt, expiresAt, status }
// with status 'active' while it holds a place in the queue. Cancelling,
// expiring, or checking the book out removes the record, so the array
// only ever holds live reservations. Functions take the reservations
// array (mutated in place) so they work on plain store data as well as
// through the Library class.

export const RESERVATION_EXPIRY_DAYS = 7;
export const DEFAULT_EXPIRY_DAYS = RESERVATION_EXPIRY_DAYS;

const DAY_MS = 24 * 60 * 60 * 1000;

function toTime(value) {
  if (value === undefined || value === null) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function toISO(time) {
  return new Date(time).toISOString();
}

function isActive(reservation) {
  return reservation && typeof reservation === 'object' &&
    reservation.status !== 'cancelled' && reservation.status !== 'canceled' &&
    reservation.status !== 'expired' && reservation.status !== 'fulfilled' &&
    reservation.status !== 'consumed';
}

function asArray(value, label) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && Array.isArray(value.reservations)) {
    return value.reservations;
  }
  throw new TypeError(label + ' expects a reservations array');
}

function uniqueId(reservations) {
  let n = reservations.length + 1;
  let id = 'reservation-' + n;
  while (reservations.some((r) => r && r.id === id)) {
    n += 1;
    id = 'reservation-' + n;
  }
  return id;
}

// reserve(reservations, bookId, memberId, options?)
// reserve(reservations, { bookId, memberId, now?, expiryDays? })
// options: { now | reservedAt | date, expiryDays | days }
// Returns the reservation record. Reserving the same book twice as the
// same member is idempotent: the existing record is returned and the
// queue does not gain a duplicate entry.
export function reserve(reservations, bookId, memberId, options) {
  const list = asArray(reservations, 'reserve');
  let opts = options && typeof options === 'object' ? options : {};
  if (bookId && typeof bookId === 'object') {
    opts = Object.assign({}, bookId, opts);
    memberId = bookId.memberId !== undefined ? bookId.memberId : memberId;
    bookId = bookId.bookId;
  }
  if (bookId === undefined || bookId === null || bookId === '') {
    throw new Error('reserve requires a bookId');
  }
  if (memberId === undefined || memberId === null || memberId === '') {
    throw new Error('reserve requires a memberId');
  }
  const existing = list.find((r) => isActive(r) &&
    String(r.bookId) === String(bookId) && String(r.memberId) === String(memberId));
  if (existing) return existing;
  const reservedTime = toTime(opts.now !== undefined ? opts.now :
    opts.reservedAt !== undefined ? opts.reservedAt : opts.date);
  const start = reservedTime === null ? Date.now() : reservedTime;
  const expiryDays = Number(opts.expiryDays !== undefined ? opts.expiryDays :
    opts.days !== undefined ? opts.days : RESERVATION_EXPIRY_DAYS);
  const days = Number.isFinite(expiryDays) && expiryDays >= 0
    ? expiryDays : RESERVATION_EXPIRY_DAYS;
  const reservation = {
    id: opts.id !== undefined ? opts.id : uniqueId(list),
    bookId: bookId,
    memberId: memberId,
    reservedAt: toISO(start),
    createdAt: toISO(start),
    expiresAt: toISO(start + days * DAY_MS),
    status: 'active',
  };
  list.push(reservation);
  return reservation;
}

// Active reservations for one book, oldest first. Ties (and records
// without a usable date) keep insertion order, so the queue is stable.
export function queueFor(reservations, bookId) {
  const list = Array.isArray(reservations) ? reservations :
    Array.isArray(bookId) ? bookId : asArray(reservations, 'queueFor');
  const wanted = Array.isArray(reservations) ? bookId : reservations;
  return list
    .map((reservation, index) => ({ reservation: reservation, index: index }))
    .filter((entry) => isActive(entry.reservation) &&
      String(entry.reservation.bookId) === String(wanted))
    .sort((a, b) => {
      const at = toTime(a.reservation.reservedAt !== undefined
        ? a.reservation.reservedAt : a.reservation.createdAt);
      const bt = toTime(b.reservation.reservedAt !== undefined
        ? b.reservation.reservedAt : b.reservation.createdAt);
      if (at !== null && bt !== null && at !== bt) return at - bt;
      return a.index - b.index;
    })
    .map((entry) => entry.reservation);
}

export function nextInQueue(reservations, bookId) {
  const queue = queueFor(reservations, bookId);
  return queue.length ? queue[0] : null;
}

// isHeldFor(reservations, bookId, memberId): true when the book is held
// for that member, i.e. they are next in queue. Without a memberId it
// answers whether anyone holds the book.
export function isHeldFor(reservations, bookId, memberId) {
  const next = nextInQueue(reservations, bookId);
  if (!next) return false;
  if (memberId === undefined || memberId === null) return true;
  return String(next.memberId) === String(memberId);
}

// cancelReservation(reservations, bookId, memberId)
// cancelReservation(reservations, reservationId)
// cancelReservation(reservations, { bookId, memberId } | { id })
// Removes and returns the reservation, or null when there is no match.
export function cancelReservation(reservations, bookId, memberId) {
  const list = asArray(reservations, 'cancelReservation');
  let wantedBook = bookId;
  let wantedMember = memberId;
  let wantedId = null;
  if (bookId && typeof bookId === 'object') {
    wantedBook = bookId.bookId;
    wantedMember = bookId.memberId !== undefined ? bookId.memberId : memberId;
    wantedId = bookId.id !== undefined ? bookId.id : null;
  } else if (memberId === undefined || memberId === null) {
    wantedId = bookId;
    wantedBook = undefined;
  }
  const index = list.findIndex((r) => {
    if (!isActive(r)) return false;
    if (wantedId !== null && wantedId !== undefined && String(r.id) === String(wantedId)) {
      return true;
    }
    if (wantedBook === undefined || wantedBook === null) return false;
    if (String(r.bookId) !== String(wantedBook)) return false;
    if (wantedMember === undefined || wantedMember === null) return true;
    return String(r.memberId) === String(wantedMember);
  });
  if (index === -1) return null;
  return list.splice(index, 1)[0];
}

// Removes reservations whose expiry has passed and returns them.
// expireReservations(reservations, now?, expiryDays?)
// expireReservations(reservations, { now?, expiryDays? | days? })
// A record expires at its expiresAt, or expiryDays after reservedAt
// when it has no expiresAt. Undated records never expire here.
export function expireReservations(reservations, now, expiryDays) {
  const list = asArray(reservations, 'expireReservations');
  let at = now;
  let days = expiryDays;
  if (now && typeof now === 'object' && !(now instanceof Date)) {
    at = now.now !== undefined ? now.now : now.date;
    days = now.expiryDays !== undefined ? now.expiryDays : now.days;
  }
  const nowTime = toTime(at);
  const cutoff = nowTime === null ? Date.now() : nowTime;
  const span = Number(days === undefined ? RESERVATION_EXPIRY_DAYS : days);
  const spanMs = (Number.isFinite(span) && span >= 0 ? span : RESERVATION_EXPIRY_DAYS) * DAY_MS;
  const removed = [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const reservation = list[i];
    if (!isActive(reservation)) continue;
    let expires = toTime(reservation.expiresAt);
    if (expires === null) {
      const start = toTime(reservation.reservedAt !== undefined
        ? reservation.reservedAt : reservation.createdAt);
      if (start !== null) expires = start + spanMs;
    }
    if (expires !== null && expires <= cutoff) {
      removed.unshift(list.splice(i, 1)[0]);
    }
  }
  return removed;
}
`;

const FINES_SOURCE = `// Overdue fines: $1 per overdue day, checkout blocked above $10 unpaid.
//
// A fine record is
//   { id, memberId, bookId, loanId, amount, paidAmount, paid, waived,
//     status, dueDate, returnedAt, createdAt, daysOverdue }
// status is 'unpaid', 'paid', or 'waived'. Partial payments accumulate
// in paidAmount; the balance owed is amount - paidAmount while unpaid.

export const FINE_PER_DAY = 1;
export const DAILY_FINE_RATE = FINE_PER_DAY;
export const OVERDUE_FINE_PER_DAY = FINE_PER_DAY;
export const FINE_BLOCK_THRESHOLD = 10;
export const BLOCK_THRESHOLD = FINE_BLOCK_THRESHOLD;

const DAY_MS = 24 * 60 * 60 * 1000;

function toTime(value) {
  if (value === undefined || value === null) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function roundCents(value) {
  return Math.round(value * 100) / 100;
}

// Whole calendar days from due date to return date (UTC dates, so the
// time of day a book comes back does not change the count).
export function overdueDays(loan, returnDate) {
  const dueValue = loan && typeof loan === 'object'
    ? (loan.dueDate !== undefined ? loan.dueDate :
      loan.due !== undefined ? loan.due : loan.returnBy)
    : loan;
  const due = toTime(dueValue);
  const back = toTime(returnDate === undefined ? new Date() : returnDate);
  if (due === null || back === null) return 0;
  const dueDay = Math.floor(due / DAY_MS);
  const backDay = Math.floor(back / DAY_MS);
  return Math.max(0, backDay - dueDay);
}

// fineForLoan(loan, returnDate?, rate?) -> amount owed as a number.
// fineForLoan(loan, { returnDate? | now?, rate? | perDay? })
// Also accepts a bare due date as the first argument.
export function fineForLoan(loan, returnDate, rate) {
  let back = returnDate;
  let perDay = rate;
  if (returnDate && typeof returnDate === 'object' && !(returnDate instanceof Date)) {
    back = returnDate.returnDate !== undefined ? returnDate.returnDate : returnDate.now;
    perDay = returnDate.rate !== undefined ? returnDate.rate : returnDate.perDay;
  }
  const parsed = Number(perDay === undefined ? FINE_PER_DAY : perDay);
  const effectiveRate = Number.isFinite(parsed) && parsed >= 0 ? parsed : FINE_PER_DAY;
  return roundCents(overdueDays(loan, back) * effectiveRate);
}

function fineAmount(fine) {
  if (!fine || typeof fine !== 'object') return 0;
  const raw = fine.amount !== undefined ? fine.amount :
    fine.balance !== undefined ? fine.balance :
    fine.fine !== undefined ? fine.fine : fine.total;
  const amount = Number(raw);
  return Number.isFinite(amount) ? amount : 0;
}

export function fineBalance(fine) {
  if (!fine || typeof fine !== 'object') return 0;
  if (fine.paid === true || fine.waived === true) return 0;
  if (fine.status === 'paid' || fine.status === 'waived') return 0;
  const paidAmount = Number(fine.paidAmount);
  const alreadyPaid = Number.isFinite(paidAmount) ? paidAmount : 0;
  return roundCents(Math.max(0, fineAmount(fine) - alreadyPaid));
}

function asArray(value, label) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && Array.isArray(value.fines)) return value.fines;
  throw new TypeError(label + ' expects a fines array');
}

function uniqueId(fines) {
  let n = fines.length + 1;
  let id = 'fine-' + n;
  while (fines.some((f) => f && f.id === id)) {
    n += 1;
    id = 'fine-' + n;
  }
  return id;
}

// Creates and appends a fine for an overdue loan; returns the record,
// or null when the loan is not overdue (or already fined for this loan).
export function createFine(fines, loan, returnDate, rate) {
  const list = asArray(fines, 'createFine');
  if (!loan || typeof loan !== 'object') throw new Error('createFine requires a loan');
  const back = returnDate === undefined ? new Date() : returnDate;
  const amount = fineForLoan(loan, back, rate);
  if (amount <= 0) return null;
  const loanId = loan.id !== undefined ? loan.id :
    loan.loanId !== undefined ? loan.loanId : null;
  if (loanId !== null && list.some((f) => f && String(f.loanId) === String(loanId))) {
    return null;
  }
  const backTime = toTime(back);
  const fine = {
    id: uniqueId(list),
    memberId: loan.memberId !== undefined ? loan.memberId : loan.member,
    bookId: loan.bookId !== undefined ? loan.bookId : loan.book,
    loanId: loanId,
    amount: amount,
    paidAmount: 0,
    paid: false,
    waived: false,
    status: 'unpaid',
    dueDate: loan.dueDate !== undefined ? loan.dueDate :
      loan.due !== undefined ? loan.due : loan.returnBy,
    returnedAt: backTime === null ? new Date().toISOString() : new Date(backTime).toISOString(),
    createdAt: new Date().toISOString(),
    daysOverdue: overdueDays(loan, back),
  };
  list.push(fine);
  return fine;
}

// totalFines(fines, memberId?) -> unpaid balance, for one member or all.
export function totalFines(fines, memberId) {
  let list = fines;
  let member = memberId;
  if (!Array.isArray(list) && Array.isArray(memberId)) {
    list = memberId;
    member = fines;
  }
  list = asArray(list, 'totalFines');
  let total = 0;
  for (const fine of list) {
    if (member !== undefined && member !== null &&
        String(fine && fine.memberId) !== String(member)) continue;
    total += fineBalance(fine);
  }
  return roundCents(total);
}

// Blocked strictly above the threshold: exactly $10 unpaid still borrows.
export function isBlocked(fines, memberId, threshold) {
  let limit = threshold;
  if (memberId && typeof memberId === 'object' && !Array.isArray(memberId)) {
    limit = memberId.threshold;
    memberId = memberId.memberId;
  }
  const parsed = Number(limit === undefined ? FINE_BLOCK_THRESHOLD : limit);
  const effective = Number.isFinite(parsed) ? parsed : FINE_BLOCK_THRESHOLD;
  if (typeof fines === 'number') return fines > effective;
  return totalFines(fines, memberId) > effective;
}

function findFine(list, id) {
  return list.find((f) => f && String(f.id) === String(id)) || null;
}

function settleFine(fine, amount, now) {
  const balance = fineBalance(fine);
  const payment = amount === undefined || amount === null ? balance : Number(amount);
  if (!Number.isFinite(payment) || payment <= 0) {
    throw new Error('payFine requires a positive amount');
  }
  const applied = Math.min(payment, balance);
  const paidSoFar = Number(fine.paidAmount);
  fine.paidAmount = roundCents((Number.isFinite(paidSoFar) ? paidSoFar : 0) + applied);
  if (fineBalance(fine) <= 0) {
    fine.paid = true;
    fine.status = 'paid';
    fine.paidAt = now;
  } else {
    fine.status = 'unpaid';
  }
  return applied;
}

// payFine(fines, fineId, amount?) pays one fine (in full by default)
// and returns it. payFine(fines, memberId, amount?) pays that member's
// oldest unpaid fines first and returns the fines it touched.
export function payFine(fines, idOrMember, amount) {
  const list = asArray(fines, 'payFine');
  if (idOrMember === undefined || idOrMember === null || idOrMember === '') {
    throw new Error('payFine requires a fine id or memberId');
  }
  const now = new Date().toISOString();
  const single = findFine(list, idOrMember);
  if (single) {
    if (fineBalance(single) <= 0) return single;
    settleFine(single, amount, now);
    return single;
  }
  const mine = list.filter((f) => f && String(f.memberId) === String(idOrMember) &&
    fineBalance(f) > 0);
  if (!mine.length) throw new Error('Fine not found: ' + idOrMember);
  let remaining = amount === undefined || amount === null ? Infinity : Number(amount);
  if (!Number.isFinite(remaining) && remaining !== Infinity) {
    throw new Error('payFine requires a positive amount');
  }
  if (remaining <= 0) throw new Error('payFine requires a positive amount');
  const touched = [];
  for (const fine of mine) {
    if (remaining <= 0) break;
    const applied = settleFine(fine, Math.min(remaining, fineBalance(fine)), now);
    remaining = roundCents(remaining - applied);
    touched.push(fine);
  }
  return touched;
}

// waiveFine(fines, fineId) waives one fine and returns it.
// waiveFine(fines, memberId) waives every unpaid fine for the member
// and returns the waived fines.
export function waiveFine(fines, idOrMember) {
  const list = asArray(fines, 'waiveFine');
  if (idOrMember === undefined || idOrMember === null || idOrMember === '') {
    throw new Error('waiveFine requires a fine id or memberId');
  }
  const now = new Date().toISOString();
  const waive = (fine) => {
    fine.waived = true;
    fine.status = 'waived';
    fine.waivedAt = now;
    return fine;
  };
  const single = findFine(list, idOrMember);
  if (single) return waive(single);
  const mine = list.filter((f) => f && String(f.memberId) === String(idOrMember) &&
    fineBalance(f) > 0);
  if (!mine.length) throw new Error('Fine not found: ' + idOrMember);
  return mine.map(waive);
}
`;

const RESERVATIONS_TEST_SOURCE = `import test from 'node:test';
import assert from 'node:assert/strict';
import { Library } from '../src/library.mjs';
import {
  reserve, cancelReservation, expireReservations,
  queueFor, nextInQueue, isHeldFor,
} from '../src/reservations.mjs';

function makeLibrary() {
  // Accept either addBook({id, title}) or addBook(id, title) style APIs.
  try {
    const library = new Library();
    library.addBook({ id: 'b1', title: 'Dune' });
    library.addBook({ id: 'b2', title: 'Emma' });
    library.addMember({ id: 'm1', name: 'Ada' });
    library.addMember({ id: 'm2', name: 'Ben' });
    library.addMember({ id: 'm3', name: 'Cid' });
    const books = library.toJSON().books || [];
    const members = library.toJSON().members || [];
    if (books.some((b) => String(b.id !== undefined ? b.id : b.bookId) === 'b1') &&
        members.some((m) => String(m.id !== undefined ? m.id : m.memberId) === 'm1')) {
      return library;
    }
  } catch { /* fall through to positional form */ }
  const library = new Library();
  library.addBook('b1', 'Dune');
  library.addBook('b2', 'Emma');
  library.addMember('m1', 'Ada');
  library.addMember('m2', 'Ben');
  library.addMember('m3', 'Cid');
  return library;
}

function activeLoan(library, bookId) {
  return (library.toJSON().loans || []).find((loan) =>
    String(loan.bookId !== undefined ? loan.bookId : loan.book) === bookId &&
    !loan.returnedAt && !loan.returned);
}

test('queue keeps reservation order and nextInQueue is the head', () => {
  const reservations = [];
  reserve(reservations, 'b1', 'm2', { now: '2026-01-01T00:00:00.000Z' });
  reserve(reservations, 'b1', 'm3', { now: '2026-01-02T00:00:00.000Z' });
  reserve(reservations, 'b2', 'm1', { now: '2026-01-01T12:00:00.000Z' });
  assert.deepEqual(queueFor(reservations, 'b1').map((r) => r.memberId), ['m2', 'm3']);
  assert.equal(nextInQueue(reservations, 'b1').memberId, 'm2');
  assert.equal(nextInQueue(reservations, 'nope'), null);
  assert.equal(isHeldFor(reservations, 'b1', 'm2'), true);
  assert.equal(isHeldFor(reservations, 'b1', 'm3'), false);
  assert.equal(isHeldFor(reservations, 'b1'), true);
  assert.equal(isHeldFor(reservations, 'nope', 'm2'), false);
});

test('reserving twice as the same member does not duplicate the queue entry', () => {
  const reservations = [];
  const first = reserve(reservations, 'b1', 'm1');
  const second = reserve(reservations, 'b1', 'm1');
  assert.equal(second.id, first.id);
  assert.equal(reservations.length, 1);
  assert.equal(first.status, 'active');
  assert.ok(first.expiresAt > first.reservedAt);
});

test('cancelReservation removes the entry and advances the queue', () => {
  const reservations = [];
  reserve(reservations, 'b1', 'm1');
  reserve(reservations, 'b1', 'm2');
  const removed = cancelReservation(reservations, 'b1', 'm1');
  assert.equal(removed.memberId, 'm1');
  assert.equal(nextInQueue(reservations, 'b1').memberId, 'm2');
  assert.equal(cancelReservation(reservations, 'b1', 'm1'), null);
  const byId = cancelReservation(reservations, reservations[0].id);
  assert.equal(byId.memberId, 'm2');
  assert.equal(reservations.length, 0);
});

test('expireReservations drops stale reservations and keeps fresh ones', () => {
  const reservations = [];
  reserve(reservations, 'b1', 'm1', { now: '2026-01-01T00:00:00.000Z' });
  reserve(reservations, 'b1', 'm2', { now: '2026-01-06T00:00:00.000Z' });
  const removed = expireReservations(reservations, '2026-01-09T00:00:00.000Z');
  assert.deepEqual(removed.map((r) => r.memberId), ['m1']);
  assert.deepEqual(queueFor(reservations, 'b1').map((r) => r.memberId), ['m2']);
});

test('expiry days are configurable per reservation', () => {
  const reservations = [];
  const short = reserve(reservations, 'b1', 'm1',
    { now: '2026-01-01T00:00:00.000Z', expiryDays: 2 });
  assert.equal(short.expiresAt, '2026-01-03T00:00:00.000Z');
  assert.equal(expireReservations(reservations, '2026-01-02T00:00:00.000Z').length, 0);
  assert.equal(expireReservations(reservations, '2026-01-04T00:00:00.000Z').length, 1);
});

test('library defaults reservations to an empty array in data and toJSON', () => {
  const library = makeLibrary();
  assert.deepEqual(library.toJSON().reservations, []);
  assert.deepEqual(library.toJSON().fines, []);
  const seeded = new Library({
    books: [], members: [], loans: [],
    reservations: [{ id: 'r1', bookId: 'b1', memberId: 'm1', status: 'active' }],
    fines: [],
  });
  assert.equal(seeded.toJSON().reservations.length, 1);
  assert.equal(seeded.nextInQueue('b1').memberId, 'm1');
});

test('a reserved book is held for the reserver and the reservation is consumed', () => {
  const library = makeLibrary();
  const reservation = library.reserve('b1', 'm2');
  assert.equal(reservation.bookId, 'b1');
  assert.throws(() => library.checkout('b1', 'm1', '2026-02-01'), /held|reserved/i);
  library.checkout('b1', 'm2', '2026-02-01');
  assert.equal(activeLoan(library, 'b1').memberId, 'm2');
  assert.deepEqual(library.toJSON().reservations, []);
});

test('only the head of the queue can check out, then the next member is held', () => {
  const library = makeLibrary();
  library.reserve('b1', 'm2');
  library.reserve('b1', 'm3');
  assert.throws(() => library.checkout('b1', 'm3', '2026-02-01'), /held|reserved/i);
  library.checkout('b1', 'm2', '2026-02-01');
  library.returnBook('b1', '2026-01-20');
  assert.equal(library.nextInQueue('b1').memberId, 'm3');
  assert.throws(() => library.checkout('b1', 'm1', '2026-02-10'), /held|reserved/i);
  library.checkout('b1', 'm3', '2026-02-10');
  assert.deepEqual(library.toJSON().reservations, []);
});

test('library cancel frees the book for anyone', () => {
  const library = makeLibrary();
  library.reserve('b1', 'm2');
  const removed = library.cancel('b1', 'm2');
  assert.equal(removed.memberId, 'm2');
  library.checkout('b1', 'm1', '2026-02-01');
  assert.equal(activeLoan(library, 'b1').memberId, 'm1');
});
`;

const FINES_TEST_SOURCE = `import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.mjs';
import {
  fineForLoan, totalFines, payFine, waiveFine, isBlocked, FINE_PER_DAY,
} from '../src/fines.mjs';
import { loadStore, saveStore } from '../src/store.mjs';

function makeLibrary() {
  // Accept either addBook({id, title}) or addBook(id, title) style APIs.
  try {
    const library = new Library();
    library.addBook({ id: 'b1', title: 'Dune' });
    library.addBook({ id: 'b2', title: 'Emma' });
    library.addMember({ id: 'm1', name: 'Ada' });
    library.addMember({ id: 'm2', name: 'Ben' });
    const books = library.toJSON().books || [];
    const members = library.toJSON().members || [];
    if (books.some((b) => String(b.id !== undefined ? b.id : b.bookId) === 'b1') &&
        members.some((m) => String(m.id !== undefined ? m.id : m.memberId) === 'm1')) {
      return library;
    }
  } catch { /* fall through to positional form */ }
  const library = new Library();
  library.addBook('b1', 'Dune');
  library.addBook('b2', 'Emma');
  library.addMember('m1', 'Ada');
  library.addMember('m2', 'Ben');
  return library;
}

function activeLoan(library, bookId) {
  return (library.toJSON().loans || []).find((loan) =>
    String(loan.bookId !== undefined ? loan.bookId : loan.book) === bookId &&
    !loan.returnedAt && !loan.returned);
}

test('fineForLoan charges the per-day rate only for overdue days', () => {
  const loan = { bookId: 'b1', memberId: 'm1', dueDate: '2026-01-10' };
  assert.equal(FINE_PER_DAY, 1);
  assert.equal(fineForLoan(loan, '2026-01-09'), 0);
  assert.equal(fineForLoan(loan, '2026-01-10'), 0);
  assert.equal(fineForLoan(loan, '2026-01-13'), 3);
  assert.equal(fineForLoan(loan, '2026-01-13', 0.5), 1.5);
  assert.equal(fineForLoan('2026-01-10', '2026-01-12'), 2);
});

test('totalFines counts unpaid balances per member', () => {
  const fines = [
    { id: 'fine-1', memberId: 'm1', amount: 4, paidAmount: 1, status: 'unpaid' },
    { id: 'fine-2', memberId: 'm1', amount: 6, paid: true, status: 'paid' },
    { id: 'fine-3', memberId: 'm2', amount: 2.5, status: 'unpaid' },
    { id: 'fine-4', memberId: 'm2', amount: 9, waived: true, status: 'waived' },
  ];
  assert.equal(totalFines(fines, 'm1'), 3);
  assert.equal(totalFines(fines, 'm2'), 2.5);
  assert.equal(totalFines(fines), 5.5);
});

test('payFine settles a fine in full or in part', () => {
  const fines = [{ id: 'fine-1', memberId: 'm1', amount: 8, paidAmount: 0, status: 'unpaid' }];
  payFine(fines, 'fine-1', 3);
  assert.equal(totalFines(fines, 'm1'), 5);
  assert.equal(fines[0].status, 'unpaid');
  const paid = payFine(fines, 'fine-1');
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paid, true);
  assert.equal(totalFines(fines, 'm1'), 0);
  assert.throws(() => payFine(fines, 'missing'), /not found/i);
});

test('payFine by member pays oldest fines first', () => {
  const fines = [
    { id: 'fine-1', memberId: 'm1', amount: 4, paidAmount: 0, status: 'unpaid' },
    { id: 'fine-2', memberId: 'm1', amount: 4, paidAmount: 0, status: 'unpaid' },
  ];
  payFine(fines, 'm1', 6);
  assert.equal(fines[0].status, 'paid');
  assert.equal(totalFines(fines, 'm1'), 2);
});

test('waiveFine clears the balance without payment', () => {
  const fines = [
    { id: 'fine-1', memberId: 'm1', amount: 7, paidAmount: 0, status: 'unpaid' },
    { id: 'fine-2', memberId: 'm1', amount: 3, paidAmount: 0, status: 'unpaid' },
  ];
  const waived = waiveFine(fines, 'fine-1');
  assert.equal(waived.status, 'waived');
  assert.equal(totalFines(fines, 'm1'), 3);
  waiveFine(fines, 'm1');
  assert.equal(totalFines(fines, 'm1'), 0);
});

test('isBlocked is strictly above the $10 threshold', () => {
  const at = [{ id: 'fine-1', memberId: 'm1', amount: 10, status: 'unpaid' }];
  const over = [{ id: 'fine-1', memberId: 'm1', amount: 10.01, status: 'unpaid' }];
  assert.equal(isBlocked(at, 'm1'), false);
  assert.equal(isBlocked(over, 'm1'), true);
  assert.equal(isBlocked(over, 'm2'), false);
});

test('returning an overdue book creates a fine; on-time return does not', () => {
  const library = makeLibrary();
  library.checkout('b1', 'm1', '2026-01-10');
  library.returnBook('b1', '2026-01-15');
  const fines = library.toJSON().fines;
  assert.equal(fines.length, 1);
  assert.equal(fines[0].memberId, 'm1');
  assert.equal(fines[0].bookId, 'b1');
  assert.equal(fines[0].amount, 5);
  assert.equal(fines[0].status, 'unpaid');
  assert.equal(library.totalFines('m1'), 5);

  const punctual = makeLibrary();
  punctual.checkout('b1', 'm1', '2999-01-10');
  punctual.returnBook('b1');
  assert.deepEqual(punctual.toJSON().fines, []);
});

test('unpaid fines over $10 block checkout until paid or waived', () => {
  const library = makeLibrary();
  library.checkout('b1', 'm1', '2026-01-01');
  library.returnBook('b1', '2026-01-20');
  assert.equal(library.totalFines('m1'), 19);
  assert.equal(library.isBlocked('m1'), true);
  assert.throws(() => library.checkout('b2', 'm1', '2026-02-01'), /blocked|fines/i);
  library.checkout('b2', 'm2', '2026-02-01');
  assert.equal(activeLoan(library, 'b2').memberId, 'm2');
  library.returnBook('b2', '2026-01-25');

  const fine = library.toJSON().fines[0];
  library.payFine(fine.id, 9);
  assert.equal(library.totalFines('m1'), 10);
  assert.equal(library.isBlocked('m1'), false);
  library.checkout('b1', 'm1', '2026-02-01');
  assert.equal(activeLoan(library, 'b1').memberId, 'm1');
  library.returnBook('b1', '2026-01-28');
  library.waiveFine(fine.id);
  assert.equal(library.totalFines('m1'), 0);
});

test('exactly $10 of fines does not block checkout', () => {
  const library = makeLibrary();
  library.checkout('b1', 'm1', '2026-01-01');
  library.returnBook('b1', '2026-01-11');
  assert.equal(library.totalFines('m1'), 10);
  library.checkout('b2', 'm1', '2026-02-01');
  assert.equal(activeLoan(library, 'b2').memberId, 'm1');
});

test('store defaults include reservations and fines and load merges them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'library-store-'));
  const file = join(dir, 'data.json');
  writeFileSync(file, JSON.stringify({ books: [{ id: 'b1' }], members: [], loans: [] }));
  const loaded = loadStore(file);
  assert.deepEqual(loaded.reservations, []);
  assert.deepEqual(loaded.fines, []);
  assert.equal(loaded.books[0].id, 'b1');
  saveStore(file, { books: [], members: [], loans: [] });
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(saved.reservations, []);
  assert.deepEqual(saved.fines, []);
  const fresh = loadStore(join(dir, 'missing.json'));
  assert.deepEqual(fresh, { books: [], members: [], loans: [], reservations: [], fines: [] });
});
`;

// ---------------------------------------------------------------------------
// Small source scanners. Existing files are patched by anchors, so the
// patchers need matching-brace/paren lookup that skips strings, template
// literals, comments, and regex literals instead of counting raw braces.
// ---------------------------------------------------------------------------

function skipQuoted(code, start) {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length) {
    if (code[i] === '\\') { i += 2; continue; }
    if (code[i] === quote) return i + 1;
    if (code[i] === '\n' && quote !== '`') return i;
    i += 1;
  }
  return i;
}

function skipTemplate(code, start) {
  let i = start + 1;
  while (i < code.length) {
    if (code[i] === '\\') { i += 2; continue; }
    if (code[i] === '`') return i + 1;
    if (code[i] === '$' && code[i + 1] === '{') {
      const close = findMatching(code, i + 1, '{', '}');
      if (close === -1) return code.length;
      i = close + 1;
      continue;
    }
    i += 1;
  }
  return i;
}

function skipRegex(code, start) {
  let i = start + 1;
  let inClass = false;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '\n') return start + 1;
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      i += 1;
      while (i < code.length && /[a-z]/i.test(code[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return i;
}

function regexAllowedBefore(code, index) {
  let i = index - 1;
  while (i >= 0 && /\s/.test(code[i])) i -= 1;
  if (i < 0) return true;
  if ('(,=:[!&|?;{+-*%<>^~'.includes(code[i])) return true;
  const word = /[A-Za-z_$][\w$]*$/.exec(code.slice(0, i + 1));
  return Boolean(word && ['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void']
    .includes(word[0]));
}

// Index of the delimiter matching code[openIndex], or -1.
function findMatching(code, openIndex, open, close) {
  let depth = 0;
  let i = openIndex;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i);
      i = end === -1 ? code.length : end + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') { i = skipQuoted(code, i); continue; }
    if (ch === '`') { i = skipTemplate(code, i); continue; }
    if (ch === '/' && regexAllowedBefore(code, i)) { i = skipRegex(code, i); continue; }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

// Split on commas that are not nested in (), {}, [], or strings.
function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') { i = skipQuoted(text, i); continue; }
    if (ch === '`') { i = skipTemplate(text, i); continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

// First plain call `name(...)` in code: { args, start } or null.
// Definitions (`function name(`) and method calls (`x.name(`) are skipped.
function findCall(code, name) {
  const pattern = new RegExp('\\b' + name + '\\s*\\(', 'g');
  let match;
  while ((match = pattern.exec(code)) !== null) {
    const before = code.slice(Math.max(0, match.index - 24), match.index);
    if (/\bfunction\s*$/.test(before) || /\.\s*$/.test(before)) continue;
    const openParen = code.indexOf('(', match.index);
    const closeParen = findMatching(code, openParen, '(', ')');
    if (closeParen === -1) return null;
    const inner = code.slice(openParen + 1, closeParen);
    return { args: inner.trim() === '' ? [] : splitTopLevel(inner), start: match.index };
  }
  return null;
}

function prependAfterShebang(code, block) {
  if (code.startsWith('#!')) {
    const newline = code.indexOf('\n');
    if (newline !== -1) return code.slice(0, newline + 1) + block + code.slice(newline + 1);
  }
  return block + code;
}

// ---------------------------------------------------------------------------
// src/library.mjs: rename checkout/returnBook/toJSON and wrap them, add
// reservation/fine methods, and default reservations/fines in the
// constructor. Original method bodies are untouched.
// ---------------------------------------------------------------------------

const LIBRARY_IMPORTS =
  "import { reserve as __reserveBook, cancelReservation as __cancelReservation, " +
  "expireReservations as __expireReservations, queueFor as __queueFor, " +
  "nextInQueue as __nextInQueue, isHeldFor as __isHeldFor } from './reservations.mjs';\n" +
  "import { createFine as __createFine, totalFines as __totalFines, " +
  "payFine as __payFine, waiveFine as __waiveFine, isBlocked as __isBlocked } " +
  "from './fines.mjs';\n";

// A method definition inside a class body: `name(...)`, `async name(...)`,
// or an arrow-function class field `name = (...) => ...`.
function findMethod(classBody, name) {
  const methodPattern = new RegExp(
    '(^|[\\n{;])([ \\t]*)(async[ \\t]+)?(' + name + ')([ \\t]*\\()', 'g');
  let match;
  while ((match = methodPattern.exec(classBody)) !== null) {
    const nameIndex = match.index + match[1].length + match[2].length +
      (match[3] ? match[3].length : 0);
    return { nameIndex, isAsync: Boolean(match[3]) };
  }
  const fieldPattern = new RegExp(
    '(^|[\\n{;])([ \\t]*)(' + name + ')([ \\t]*=[ \\t]*)(async[ \\t]*)?\\(', 'g');
  while ((match = fieldPattern.exec(classBody)) !== null) {
    const nameIndex = match.index + match[1].length + match[2].length;
    return { nameIndex, isAsync: Boolean(match[5]) };
  }
  return null;
}

function libraryMethods(checkoutAsync, returnAsync) {
  const checkoutKeyword = checkoutAsync ? 'async ' : '';
  const checkoutAwait = checkoutAsync ? 'await ' : '';
  const returnKeyword = returnAsync ? 'async ' : '';
  const returnAwait = returnAsync ? 'await ' : '';
  return `
  // --- Reservations and fines (added by feature expansion) ---
  __ensureFeatureData() {
    if (this.data && typeof this.data === 'object') {
      if (!Array.isArray(this.data.reservations)) {
        this.data.reservations = Array.isArray(this.reservations) ? this.reservations : [];
      }
      if (!Array.isArray(this.data.fines)) {
        this.data.fines = Array.isArray(this.fines) ? this.fines : [];
      }
      this.reservations = this.data.reservations;
      this.fines = this.data.fines;
    } else {
      if (!Array.isArray(this.reservations)) this.reservations = [];
      if (!Array.isArray(this.fines)) this.fines = [];
    }
    return this;
  }

  __featureReservations() {
    this.__ensureFeatureData();
    return this.data && typeof this.data === 'object'
      ? this.data.reservations : this.reservations;
  }

  __featureFines() {
    this.__ensureFeatureData();
    return this.data && typeof this.data === 'object' ? this.data.fines : this.fines;
  }

  __featureCollection(name) {
    this.__ensureFeatureData();
    if (this.data && typeof this.data === 'object' && Array.isArray(this.data[name])) {
      return this.data[name];
    }
    return Array.isArray(this[name]) ? this[name] : [];
  }

  __validateFeatureTarget(bookId, memberId) {
    const idOf = (item) => (item && typeof item === 'object'
      ? (item.id !== undefined ? item.id
        : item.bookId !== undefined ? item.bookId : item.memberId)
      : item);
    const books = this.__featureCollection('books');
    if (bookId !== undefined && bookId !== null && books.length &&
        !books.some((book) => String(idOf(book)) === String(bookId))) {
      throw new Error('Book not found: ' + bookId);
    }
    const members = this.__featureCollection('members');
    if (memberId !== undefined && memberId !== null && members.length &&
        !members.some((member) => String(idOf(member)) === String(memberId))) {
      throw new Error('Member not found: ' + memberId);
    }
  }

  ${checkoutKeyword}checkout(bookId, memberId, dueDate) {
    this.__ensureFeatureData();
    if (__isBlocked(this.__featureFines(), memberId)) {
      throw new Error('Member ' + memberId + ' is blocked by unpaid fines over $10');
    }
    const reservations = this.__featureReservations();
    const next = __nextInQueue(reservations, bookId);
    if (next && String(next.memberId) !== String(memberId)) {
      throw new Error('Book ' + bookId + ' is reserved and held for member ' + next.memberId);
    }
    const result = ${checkoutAwait}this.__checkoutOriginal(bookId, memberId, dueDate);
    if (next) __cancelReservation(reservations, next.id);
    return result;
  }

  ${returnKeyword}returnBook(bookId, returnDate) {
    this.__ensureFeatureData();
    const loan = this.__featureCollection('loans').find((entry) => entry &&
      String(entry.bookId !== undefined ? entry.bookId : entry.book) === String(bookId) &&
      !entry.returnedAt && !entry.returned &&
      entry.status !== 'returned' && entry.status !== 'completed') || null;
    const result = ${returnAwait}this.__returnBookOriginal(bookId, returnDate);
    const fineLoan = loan || (result && typeof result === 'object' &&
      (result.dueDate !== undefined || result.due !== undefined) ? result : null);
    const fine = fineLoan ? __createFine(this.__featureFines(), fineLoan, returnDate) : null;
    return result === undefined ? (fine || loan) : result;
  }

  reserve(bookId, memberId, options) {
    this.__ensureFeatureData();
    let book = bookId;
    let member = memberId;
    let opts = options;
    if (bookId && typeof bookId === 'object') {
      book = bookId.bookId;
      member = bookId.memberId;
      opts = Object.assign({}, bookId, options || {});
    }
    this.__validateFeatureTarget(book, member);
    return __reserveBook(this.__featureReservations(), book, member, opts);
  }

  cancel(bookId, memberId) {
    this.__ensureFeatureData();
    return __cancelReservation(this.__featureReservations(), bookId, memberId);
  }

  cancelReservation(bookId, memberId) {
    return this.cancel(bookId, memberId);
  }

  expireReservations(now, expiryDays) {
    this.__ensureFeatureData();
    return __expireReservations(this.__featureReservations(), now, expiryDays);
  }

  queueFor(bookId) {
    this.__ensureFeatureData();
    return __queueFor(this.__featureReservations(), bookId);
  }

  nextInQueue(bookId) {
    this.__ensureFeatureData();
    return __nextInQueue(this.__featureReservations(), bookId);
  }

  isHeldFor(bookId, memberId) {
    this.__ensureFeatureData();
    return __isHeldFor(this.__featureReservations(), bookId, memberId);
  }

  finesFor(memberId) {
    this.__ensureFeatureData();
    const fines = this.__featureFines();
    if (memberId === undefined || memberId === null) return fines.slice();
    return fines.filter((fine) => fine && String(fine.memberId) === String(memberId));
  }

  totalFines(memberId) {
    this.__ensureFeatureData();
    return __totalFines(this.__featureFines(), memberId);
  }

  isBlocked(memberId) {
    this.__ensureFeatureData();
    return __isBlocked(this.__featureFines(), memberId);
  }

  payFine(idOrMember, amount) {
    this.__ensureFeatureData();
    return __payFine(this.__featureFines(), idOrMember, amount);
  }

  waiveFine(idOrMember) {
    this.__ensureFeatureData();
    return __waiveFine(this.__featureFines(), idOrMember);
  }

  toJSON() {
    this.__ensureFeatureData();
    const base = this.__toJSONOriginal();
    const data = base && typeof base === 'object' ? base : {};
    return Object.assign({}, data, {
      reservations: this.__featureReservations(),
      fines: this.__featureFines(),
    });
  }
`;
}

function constructorInitSnippet(paramName) {
  const source = paramName
    ? "(typeof " + paramName + " !== 'undefined' && " + paramName +
      " && typeof " + paramName + " === 'object' ? " + paramName + ' : {})'
    : '{}';
  return `
    // Reservations and fines default to empty arrays (feature expansion).
    {
      const __featureSource = ${source};
      const __featureReservations = Array.isArray(__featureSource.reservations)
        ? __featureSource.reservations
        : (typeof reservations !== 'undefined' && Array.isArray(reservations)
          ? reservations : null);
      const __featureFines = Array.isArray(__featureSource.fines)
        ? __featureSource.fines
        : (typeof fines !== 'undefined' && Array.isArray(fines) ? fines : null);
      if (this.data && typeof this.data === 'object') {
        if (__featureReservations && (!Array.isArray(this.data.reservations) ||
            (this.data.reservations.length === 0 && __featureReservations.length > 0))) {
          this.data.reservations = __featureReservations;
        }
        if (__featureFines && (!Array.isArray(this.data.fines) ||
            (this.data.fines.length === 0 && __featureFines.length > 0))) {
          this.data.fines = __featureFines;
        }
        if (!Array.isArray(this.data.reservations)) this.data.reservations = [];
        if (!Array.isArray(this.data.fines)) this.data.fines = [];
        this.reservations = this.data.reservations;
        this.fines = this.data.fines;
      } else {
        if (__featureReservations && (!Array.isArray(this.reservations) ||
            (this.reservations.length === 0 && __featureReservations.length > 0))) {
          this.reservations = __featureReservations;
        }
        if (__featureFines && (!Array.isArray(this.fines) ||
            (this.fines.length === 0 && __featureFines.length > 0))) {
          this.fines = __featureFines;
        }
        if (!Array.isArray(this.reservations)) this.reservations = [];
        if (!Array.isArray(this.fines)) this.fines = [];
      }
    }
  `;
}

function patchLibrary(content) {
  if (content.includes('__checkoutOriginal') || content.includes('reservations.mjs')) {
    return null;
  }
  const classMatch = /\bclass\s+Library\b/.exec(content);
  if (!classMatch) return null;
  const classOpen = content.indexOf('{', classMatch.index);
  if (classOpen === -1) return null;
  const classClose = findMatching(content, classOpen, '{', '}');
  if (classClose === -1) return null;
  const classBody = content.slice(classOpen, classClose);

  for (const word of ['books', 'members', 'loans']) {
    if (!new RegExp('\\b' + word + '\\b').test(content)) return null;
  }
  for (const name of ['addBook', 'addMember']) {
    if (!findMethod(classBody, name)) return null;
  }
  const checkout = findMethod(classBody, 'checkout');
  const returnBook = findMethod(classBody, 'returnBook');
  const toJSON = findMethod(classBody, 'toJSON');
  if (!checkout || !returnBook || !toJSON) return null;

  const constructorMatch = /(^|[\n{;])([ \t]*)constructor[ \t]*\(/.exec(classBody);
  if (!constructorMatch) return null;
  const paramsOpen = classOpen + constructorMatch.index +
    constructorMatch[0].length - 1;
  const paramsClose = findMatching(content, paramsOpen, '(', ')');
  if (paramsClose === -1) return null;
  const paramsText = content.slice(paramsOpen + 1, paramsClose).trim();
  const firstParam = splitTopLevel(paramsText)[0] || '';
  const paramMatch = /^([A-Za-z_$][\w$]*)\s*(=|$)/.exec(firstParam);
  const paramName = paramMatch ? paramMatch[1] : null;
  const constructorOpen = content.indexOf('{', paramsClose);
  if (constructorOpen === -1 || constructorOpen > classClose) return null;
  const constructorClose = findMatching(content, constructorOpen, '{', '}');
  if (constructorClose === -1 || constructorClose > classClose) return null;

  // A destructured constructor ({ books, members, loans }) would drop
  // seeded reservations/fines before the init snippet can see them, so
  // add the missing names to the destructuring itself.
  let destructureEdit = null;
  if (firstParam.startsWith('{')) {
    const destructureOpen = content.indexOf('{', paramsOpen);
    const destructureClose = findMatching(content, destructureOpen, '{', '}');
    if (destructureClose !== -1 && destructureClose < paramsClose) {
      const inner = content.slice(destructureOpen + 1, destructureClose);
      const missing = ['reservations', 'fines']
        .filter((name) => !new RegExp('\\b' + name + '\\b').test(inner));
      if (missing.length) {
        const trimmed = inner.trim();
        const separator = trimmed === '' || trimmed.endsWith(',') ? ' ' : ', ';
        destructureEdit = {
          at: destructureClose,
          remove: 0,
          insert: separator + missing.map((name) => name + ' = []').join(', ') + ' ',
        };
      }
    }
  }

  // Apply edits from the end of the file backwards so offsets stay valid.
  const edits = [
    { at: classClose, remove: 0, insert: libraryMethods(checkout.isAsync, returnBook.isAsync) },
    { at: constructorClose, remove: 0, insert: constructorInitSnippet(paramName) },
    { at: classOpen + toJSON.nameIndex, remove: 'toJSON'.length, insert: '__toJSONOriginal' },
    { at: classOpen + returnBook.nameIndex, remove: 'returnBook'.length, insert: '__returnBookOriginal' },
    { at: classOpen + checkout.nameIndex, remove: 'checkout'.length, insert: '__checkoutOriginal' },
    ...(destructureEdit ? [destructureEdit] : []),
  ].sort((a, b) => b.at - a.at);
  let patched = content;
  for (const edit of edits) {
    patched = patched.slice(0, edit.at) + edit.insert + patched.slice(edit.at + edit.remove);
  }
  return prependAfterShebang(patched, LIBRARY_IMPORTS);
}

function libraryExportStyle(content) {
  if (/export\s+class\s+Library\b/.test(content)) return 'named';
  const listMatch = /export\s*\{([^}]*)\}/.exec(content);
  if (listMatch && /\bLibrary\b/.test(listMatch[1])) {
    return /\bLibrary\s+as\s+default\b/.test(listMatch[1]) ? 'default' : 'named';
  }
  if (/export\s+default\s+(?:class\s+)?Library\b/.test(content)) return 'default';
  return null;
}

// ---------------------------------------------------------------------------
// src/store.mjs: load merges reservations/fines defaults into old data,
// save normalizes them in. Original functions are renamed and wrapped.
// ---------------------------------------------------------------------------

function renameStoreFunction(content, name) {
  const functionPattern = new RegExp(
    '(^|\\n)([ \\t]*)(export[ \\t]+)?(async[ \\t]+)?function[ \\t]+' + name + '\\b');
  let match = functionPattern.exec(content);
  if (match) {
    const replacement = match[1] + match[2] + (match[4] || '') +
      'function __' + name + 'Original';
    return {
      content: content.slice(0, match.index) + replacement +
        content.slice(match.index + match[0].length),
      isAsync: Boolean(match[4]),
    };
  }
  const variablePattern = new RegExp(
    '(^|\\n)([ \\t]*)(export[ \\t]+)?(const|let|var)[ \\t]+' + name +
    '\\b([ \\t]*=[ \\t]*)(async[ \\t]*)?');
  match = variablePattern.exec(content);
  if (match) {
    const replacement = match[1] + match[2] + match[4] + ' __' + name +
      'Original' + match[5] + (match[6] || '');
    return {
      content: content.slice(0, match.index) + replacement +
        content.slice(match.index + match[0].length),
      isAsync: Boolean(match[6]),
    };
  }
  return null;
}

function storeWrapper(name, isAsync, exported) {
  const exportKeyword = exported ? 'export ' : '';
  if (name === 'loadStore') {
    return isAsync
      ? exportKeyword + 'async function loadStore(...args) {\n' +
        '  return __mergeStoreDefaults(await __loadStoreOriginal(...args));\n}\n'
      : exportKeyword + 'function loadStore(...args) {\n' +
        '  return __mergeStoreDefaults(__loadStoreOriginal(...args));\n}\n';
  }
  return isAsync
    ? exportKeyword + 'async function saveStore(...args) {\n' +
      '  return __saveStoreOriginal(...args.map(__normalizeStoreArg));\n}\n'
    : exportKeyword + 'function saveStore(...args) {\n' +
      '  return __saveStoreOriginal(...args.map(__normalizeStoreArg));\n}\n';
}

function patchStore(content) {
  if (content.includes('__loadStoreOriginal') || content.includes('__mergeStoreDefaults')) {
    return null;
  }
  const load = renameStoreFunction(content, 'loadStore');
  if (!load) return null;
  const save = renameStoreFunction(load.content, 'saveStore');
  if (!save) return null;
  let patched = save.content.replace(
    /\{\s*books\s*:\s*\[\]\s*,\s*members\s*:\s*\[\]\s*,\s*loans\s*:\s*\[\]\s*\}/g,
    '{ books: [], members: [], loans: [], reservations: [], fines: [] }');
  // An existing `export { loadStore, saveStore }` list exports the
  // wrappers below, so they must not also carry their own export.
  const listMatch = /export\s*\{([^}]*)\}/.exec(content);
  const inList = (name) => Boolean(listMatch && new RegExp('\\b' + name + '\\b').test(listMatch[1]));
  patched += `
// Reservations and fines defaults (added by feature expansion): data
// written before they existed loads with empty arrays, and saves always
// carry both keys.
function __mergeStoreDefaults(data) {
  const base = data && typeof data === 'object' ? data : {};
  return Object.assign(
    { books: [], members: [], loans: [], reservations: [], fines: [] },
    base,
    {
      books: Array.isArray(base.books) ? base.books : [],
      members: Array.isArray(base.members) ? base.members : [],
      loans: Array.isArray(base.loans) ? base.loans : [],
      reservations: Array.isArray(base.reservations) ? base.reservations : [],
      fines: Array.isArray(base.fines) ? base.fines : [],
    });
}

function __normalizeStoreArg(arg) {
  if (arg && typeof arg === 'object' && !Array.isArray(arg) &&
      ('books' in arg || 'members' in arg || 'loans' in arg ||
       'reservations' in arg || 'fines' in arg)) {
    return __mergeStoreDefaults(arg);
  }
  return arg;
}

${storeWrapper('loadStore', load.isAsync, !inList('loadStore'))}
${storeWrapper('saveStore', save.isAsync, !inList('saveStore'))}`;
  return patched;
}

function storeExportStyle(content) {
  const namedLoad = /export\s+(?:async\s+)?(?:function|const|let|var)\s+loadStore\b/.test(content);
  const namedSave = /export\s+(?:async\s+)?(?:function|const|let|var)\s+saveStore\b/.test(content);
  const listMatch = /export\s*\{([^}]*)\}/.exec(content);
  const inList = (name) => Boolean(listMatch && new RegExp('\\b' + name + '\\b').test(listMatch[1]));
  if ((namedLoad || inList('loadStore')) && (namedSave || inList('saveStore'))) return 'named';
  if (/export\s+default\b/.test(content)) return 'default';
  return null;
}

// Parameter names of a store function definition, or null.
function storeFunctionParams(content, name) {
  const patterns = [
    new RegExp('(?:async[ \\t]+)?function[ \\t]+' + name + '[ \\t]*\\('),
    new RegExp('\\b' + name + '\\b[ \\t]*=[ \\t]*(?:async[ \\t]*)?(?:function[ \\t]*)?\\('),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(content);
    if (!match) continue;
    const openParen = content.indexOf('(', match.index);
    const closeParen = findMatching(content, openParen, '(', ')');
    if (closeParen === -1) return null;
    const inner = content.slice(openParen + 1, closeParen).trim();
    return inner === '' ? [] : splitTopLevel(inner);
  }
  return null;
}

// The store test in the generated fines suite matches the store's real
// signature: path-style stores get a file round-trip, others only check
// that load merges the new defaults.
function finesTestSource(storeContent) {
  const loadParams = storeFunctionParams(storeContent, 'loadStore') || [];
  const saveParams = storeFunctionParams(storeContent, 'saveStore') || [];
  if (loadParams.length >= 1 && saveParams.length >= 2) return FINES_TEST_SOURCE;
  const marker = "\ntest('store defaults";
  const cut = FINES_TEST_SOURCE.indexOf(marker);
  const head = cut === -1 ? FINES_TEST_SOURCE : FINES_TEST_SOURCE.slice(0, cut + 1);
  if (loadParams.length >= 1) {
    return head + `test('store defaults include reservations and fines and load merges them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'library-store-'));
  const file = join(dir, 'data.json');
  writeFileSync(file, JSON.stringify({ books: [{ id: 'b1' }], members: [], loans: [] }));
  const loaded = loadStore(file);
  assert.deepEqual(loaded.reservations, []);
  assert.deepEqual(loaded.fines, []);
  assert.equal(loaded.books[0].id, 'b1');
});
`;
  }
  return head + `test('store defaults include reservations and fines', () => {
  const loaded = loadStore();
  assert.ok(Array.isArray(loaded.books));
  assert.ok(Array.isArray(loaded.members));
  assert.ok(Array.isArray(loaded.loans));
  assert.ok(Array.isArray(loaded.reservations));
  assert.ok(Array.isArray(loaded.fines));
});
`;
}

// ---------------------------------------------------------------------------
// src/cli.mjs: add reserve/cancel/fines/pay next to add-book/checkout/
// return. The new commands share one self-contained handler that loads
// through the same store path expression the existing commands use,
// runs the Library method, and saves back in the same argument order.
// ---------------------------------------------------------------------------

function cliHelperSource(loadCallCode, saveCallCode) {
  return `async function __featureCommand(command, __loadPath, __savePath) {
  try {
    const commandIndex = process.argv.indexOf(command, 2);
    const args = commandIndex >= 0 ? process.argv.slice(commandIndex + 1)
      : process.argv.slice(3);
    const data = await ${loadCallCode};
    const library = new __FeatureLibrary(data || {});
    let result;
    if (command === 'reserve') {
      if (args.length < 2) throw new Error('Usage: reserve <bookId> <memberId>');
      result = library.reserve(args[0], args[1]);
    } else if (command === 'cancel') {
      if (args.length < 1) throw new Error('Usage: cancel <bookId> <memberId>');
      result = library.cancel(args[0], args[1]);
      if (!result) throw new Error('Reservation not found for book ' + args[0]);
    } else if (command === 'fines') {
      const fines = library.finesFor(args[0]);
      console.log(JSON.stringify(
        { fines: fines, total: library.totalFines(args[0]) }, null, 2));
      process.exitCode = 0;
      return;
    } else if (command === 'pay') {
      if (args.length < 1) throw new Error('Usage: pay <fineId|memberId> [amount]');
      result = library.payFine(args[0],
        args[1] === undefined ? undefined : Number(args[1]));
    } else {
      throw new Error('Unknown command: ' + command);
    }
    await ${saveCallCode};
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = 0;
  } catch (error) {
    console.error(error && error.message ? error.message : String(error));
    process.exitCode = 1;
  }
}

`;
}

function patchCli(content, libraryContent, storeContent) {
  if (content.includes('__featureCommand')) return null;
  for (const command of ['add-book', 'checkout', 'return']) {
    if (!new RegExp("['\"]" + command + "['\"]").test(content)) return null;
  }
  const libraryStyle = libraryExportStyle(libraryContent);
  const storeStyle = storeExportStyle(storeContent);
  if (!libraryStyle || !storeStyle) return null;

  // Reuse the existing commands' store path expression and save order.
  const loadCall = findCall(content, 'loadStore');
  const saveCall = findCall(content, 'saveStore');
  const loadPathExpr = loadCall && loadCall.args.length ? loadCall.args[0] : null;
  const dataLike = (arg) => /toJSON|\.data\b/.test(arg) ||
    /^(data|store|state|library|lib|db|database)$/.test(arg.trim());
  let savePathExpr = null;
  let saveOrder = 'data';
  if (saveCall && saveCall.args.length >= 2) {
    if (dataLike(saveCall.args[0]) && !dataLike(saveCall.args[1])) {
      saveOrder = 'data-path';
      savePathExpr = saveCall.args[1];
    } else {
      saveOrder = 'path-data';
      savePathExpr = saveCall.args[0];
    }
  } else if (!saveCall && loadPathExpr) {
    saveOrder = 'path-data';
    savePathExpr = loadPathExpr;
  }
  const loadCallCode = loadPathExpr
    ? '__featureLoadStore(__loadPath)' : '__featureLoadStore()';
  const saveCallCode = saveOrder === 'path-data'
    ? '__featureSaveStore(__savePath, library.toJSON())'
    : saveOrder === 'data-path'
      ? '__featureSaveStore(library.toJSON(), __savePath)'
      : '__featureSaveStore(library.toJSON())';
  const callFor = (commandExpr) => '__featureCommand(' + commandExpr + ', ' +
    (loadPathExpr || 'undefined') + ', ' + (savePathExpr || 'undefined') + ')';

  let patched = null;

  // Strategy 1: switch (command) { case 'add-book': ... }
  const switchPattern = /\bswitch\s*\(/g;
  let switchMatch;
  while (patched === null && (switchMatch = switchPattern.exec(content)) !== null) {
    const openParen = content.indexOf('(', switchMatch.index);
    const closeParen = findMatching(content, openParen, '(', ')');
    if (closeParen === -1) continue;
    const openBrace = content.indexOf('{', closeParen);
    if (openBrace === -1) continue;
    const closeBrace = findMatching(content, openBrace, '{', '}');
    if (closeBrace === -1) continue;
    const body = content.slice(openBrace, closeBrace);
    const hasCases = ['add-book', 'checkout', 'return'].every((command) =>
      new RegExp("case\\s+['\"]" + command + "['\"]\\s*:").test(body));
    if (!hasCases) continue;
    const expr = content.slice(openParen + 1, closeParen).trim();
    const defaultMatch = /\bdefault\s*:/.exec(body);
    const insertAt = defaultMatch ? openBrace + defaultMatch.index : closeBrace;
    const cases = "    case 'reserve':\n    case 'cancel':\n" +
      "    case 'fines':\n    case 'pay':\n" +
      '      // The feature handler saves itself; holding the exit code\n' +
      '      // stops a trailing save in the original CLI overwriting it.\n' +
      '      process.exitCode = 1;\n      ' + callFor(expr) + ';\n      break;\n';
    patched = content.slice(0, insertAt) + cases + content.slice(insertAt);
  }

  // Strategy 2: if / else-if chain comparing the command string.
  if (patched === null) {
    const exprPattern = '([A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*|\\[[^\\]]+\\])?)';
    const branchPatterns = [
      new RegExp('\\bif\\s*\\(\\s*' + exprPattern +
        "\\s*===?\\s*(['\"])(add-book|checkout|return)\\2\\s*\\)", 'g'),
      new RegExp("\\bif\\s*\\(\\s*(['\"])(add-book|checkout|return)\\1" +
        '\\s*===?\\s*' + exprPattern + '\\s*\\)', 'g'),
    ];
    const branches = [];
    branchPatterns.forEach((pattern, patternIndex) => {
      let match;
      while ((match = pattern.exec(content)) !== null) {
        branches.push({
          index: match.index,
          end: match.index + match[0].length,
          expr: patternIndex === 0 ? match[1] : match[3],
          command: patternIndex === 0 ? match[3] : match[2],
        });
      }
    });
    const commandsFound = new Set(branches.map((branch) => branch.command));
    if (['add-book', 'checkout', 'return'].every((c) => commandsFound.has(c))) {
      branches.sort((a, b) => a.index - b.index);
      const last = branches[branches.length - 1];
      let cursor = last.end;
      while (cursor < content.length && /\s/.test(content[cursor])) cursor += 1;
      let blockEnd = -1;
      if (content[cursor] === '{') {
        const close = findMatching(content, cursor, '{', '}');
        if (close !== -1) blockEnd = close + 1;
      } else {
        const semicolon = content.indexOf(';', cursor);
        if (semicolon !== -1) blockEnd = semicolon + 1;
      }
      if (blockEnd !== -1) {
        let after = blockEnd;
        while (after < content.length && /\s/.test(content[after])) after += 1;
        const insertAt = content.startsWith('else', after) ? after : blockEnd;
        const branch = "\nelse if (['reserve', 'cancel', 'fines', 'pay'].includes(" +
          last.expr + ')) {\n  process.exitCode = 1;\n  ' + callFor(last.expr) + ';\n}\n';
        patched = content.slice(0, insertAt) + branch + content.slice(insertAt);
      }
    }
  }

  // Strategy 3: a commands/handlers object keyed by command name.
  if (patched === null) {
    const objectPattern = /(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*\{/g;
    let objectMatch;
    while (patched === null && (objectMatch = objectPattern.exec(content)) !== null) {
      const openBrace = content.indexOf('{', objectMatch.index);
      const closeBrace = findMatching(content, openBrace, '{', '}');
      if (closeBrace === -1) continue;
      const body = content.slice(openBrace, closeBrace);
      const hasKeys = ['add-book', 'checkout', 'return'].every((command) =>
        new RegExp("['\"]" + command + "['\"]\\s*:").test(body));
      if (!hasKeys) continue;
      let before = closeBrace - 1;
      while (before > openBrace && /\s/.test(content[before])) before -= 1;
      const needsComma = content[before] !== '{' && content[before] !== ',';
      const entries = (needsComma ? ',\n' : '\n') +
        ['reserve', 'cancel', 'fines', 'pay'].map((command) =>
          "  '" + command + "': () => { process.exitCode = 1; return " +
          callFor("'" + command + "'") + '; },'
        ).join('\n') + '\n';
      patched = content.slice(0, closeBrace) + entries + content.slice(closeBrace);
    }
  }

  if (patched === null) return null;
  const imports = (libraryStyle === 'named'
    ? "import { Library as __FeatureLibrary } from './library.mjs';\n"
    : "import __FeatureLibrary from './library.mjs';\n") +
    (storeStyle === 'named'
      ? "import { loadStore as __featureLoadStore, saveStore as __featureSaveStore } " +
        "from './store.mjs';\n"
      : "import __featureStore from './store.mjs';\n" +
        'const __featureLoadStore = __featureStore.loadStore;\n' +
        'const __featureSaveStore = __featureStore.saveStore;\n');
  return prependAfterShebang(patched, imports + cliHelperSource(loadCallCode, saveCallCode));
}

// ---------------------------------------------------------------------------
// README.md
// ---------------------------------------------------------------------------

function patchReadme(content) {
  if (content.includes('## Reservations and fines')) return content;
  const section = `## Reservations and fines

Reserve a book, cancel a reservation, inspect fines, and pay them:

    node src/cli.mjs reserve <bookId> <memberId>
    node src/cli.mjs cancel <bookId> <memberId>
    node src/cli.mjs fines [memberId]
    node src/cli.mjs pay <fineId|memberId> [amount]

Reservations queue first-come, first-served per book and expire after
7 days. A reserved book is held for the member at the head of the
queue: only they can check it out, and doing so consumes the
reservation. Returning a book late adds a fine of $1 per overdue day.
Checkout is blocked while a member's unpaid fines total more than
$10; paying (in full or in part) or waiving fines lifts the block
once the balance is $10 or less.
`;
  const base = content.replace(/\s*$/, '\n');
  return (base === '\n' ? '' : base + '\n') + section;
}

// Generated tests import Library/loadStore/saveStore the same way the
// existing app exports them (named or default).
function adaptTestImports(source, libraryContent, storeContent) {
  let adapted = source;
  if (libraryExportStyle(libraryContent) === 'default') {
    adapted = adapted.replace(
      "import { Library } from '../src/library.mjs';",
      "import Library from '../src/library.mjs';");
  }
  if (storeContent && storeExportStyle(storeContent) === 'default') {
    adapted = adapted.replace(
      "import { loadStore, saveStore } from '../src/store.mjs';",
      "import store from '../src/store.mjs';\nconst { loadStore, saveStore } = store;");
  }
  return adapted;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function featureFiles(existing) {
  if (!existing || typeof existing !== 'object') return null;
  const library = existing['src/library.mjs'];
  const store = existing['src/store.mjs'];
  const cli = existing['src/cli.mjs'];
  const readme = existing['README.md'];
  if (typeof library !== 'string' || typeof store !== 'string' ||
      typeof cli !== 'string' || typeof readme !== 'string') {
    return null;
  }
  const patchedLibrary = patchLibrary(library);
  if (patchedLibrary === null) return null;
  const patchedStore = patchStore(store);
  if (patchedStore === null) return null;
  const patchedCli = patchCli(cli, library, store);
  if (patchedCli === null) return null;
  return {
    'src/reservations.mjs': RESERVATIONS_SOURCE,
    'src/fines.mjs': FINES_SOURCE,
    'src/library.mjs': patchedLibrary,
    'src/store.mjs': patchedStore,
    'src/cli.mjs': patchedCli,
    'test/reservations.test.mjs': adaptTestImports(RESERVATIONS_TEST_SOURCE, library, store),
    'test/fines.test.mjs': adaptTestImports(finesTestSource(store), library, store),
    'README.md': patchReadme(readme),
  };
}

export default featureFiles;
