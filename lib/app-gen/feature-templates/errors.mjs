// Shared application errors with HTTP statuses and structured details.

export class AppError extends Error {
  constructor(message, { code = 'APP_ERROR', status = 400, details = [] } = {}) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = Array.isArray(details) ? details : [String(details)];
  }
}

export class AuthError extends AppError {
  constructor(message, details = []) {
    super(message, { code: 'AUTH_FAILED', status: 401, details });
    this.category = 'business';
  }
}

export class PermissionError extends AppError {
  constructor(message = 'permission denied', details = []) {
    super(message, { code: 'FORBIDDEN', status: 403, details });
    this.category = 'business';
  }
}

export class MoneyError extends AppError {
  constructor(message, details = []) {
    super(message, { code: 'MONEY_INVALID', status: 422, details });
    this.category = 'business';
  }
}

export class InventoryError extends AppError {
  constructor(message, details = []) {
    super(message, { code: 'INVENTORY_ERROR', status: 409, details });
    this.category = 'business';
  }
}

export class InvoiceError extends AppError {
  constructor(message, details = []) {
    super(message, { code: 'INVOICE_ERROR', status: 409, details });
    this.category = 'business';
  }
}

export class PaymentError extends AppError {
  constructor(message, details = []) {
    super(message, { code: 'PAYMENT_ERROR', status: 409, details });
    this.category = 'business';
  }
}

export class CsvError extends AppError {
  constructor(message, details = []) {
    super(message, { code: 'CSV_ERROR', status: 422, details });
    this.category = 'business';
  }
}

export function errorDetails(error) {
  if (!(error instanceof Error)) return { message: String(error), details: [] };
  const list = Array.isArray(error.errors) ? error.errors : (error.details || []);
  return { message: error.message, code: error.code || error.name || 'ERROR', details: list };
}

export function toHttpError(error) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const safe = status >= 500 && process.env.NODE_ENV === 'production';
  const body = {
    error: safe ? 'internal error' : (error?.message || 'internal error'),
    code: error?.code || (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST'),
  };
  const details = Array.isArray(error?.errors) ? error.errors : error?.details;
  if (Array.isArray(details) && details.length) body.details = details;
  return { status, body };
}

export function assertCondition(condition, ErrorClass, message, details = []) {
  if (!condition) throw new ErrorClass(message, details);
  return condition;
}

export function requireFields(input, names, ErrorClass = AppError) {
  const missing = [];
  const source = input && typeof input === 'object' ? input : {};
  for (const name of names) {
    const value = source[name];
    if (value === undefined || value === null || value === '') missing.push(name);
  }
  if (missing.length) {
    throw new ErrorClass(`missing required field(s): ${missing.join(', ')}`, missing);
  }
  return source;
}

export function collectErrors() {
  const items = [];
  return {
    add(path, message) { items.push({ path, message }); },
    get length() { return items.length; },
    all() { return [...items]; },
    throwIfAny(ErrorClass = AppError) {
      if (items.length) throw new ErrorClass(items.map((i) => `${i.path}: ${i.message}`).join('; '), items);
    },
  };
}
