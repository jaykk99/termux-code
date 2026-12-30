-- ============================================================
-- Seed script: Invoicing System with 500 rows
-- ============================================================

-- Drop tables if they exist (for clean seed)

DROP TABLE IF EXISTS invoice_attachments;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS line_items;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS customers;

-- Recreate tables

CREATE TABLE customers (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       VARCHAR(255) NOT NULL,
    email      VARCHAR(255),
    phone      VARCHAR(30),
    address    TEXT,
    city       VARCHAR(100),
    state      VARCHAR(50),
    postal_code VARCHAR(20),
    country    VARCHAR(100),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        VARCHAR(255) NOT NULL,
    description TEXT,
    unit_price  BIGINT NOT NULL,          -- in cents
    sku         VARCHAR(100) UNIQUE NOT NULL,
    category    VARCHAR(100),
    active      BOOLEAN NOT NULL DEFAULT 1,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE invoices (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id   INTEGER NOT NULL,
    invoice_number VARCHAR(50) NOT NULL UNIQUE,
    invoice_date  DATE NOT NULL,
    due_date      DATE NOT NULL,
    subtotal      BIGINT NOT NULL DEFAULT 0,     -- in cents
    tax           BIGINT NOT NULL DEFAULT 0,     -- in cents
    discount     BIGINT NOT NULL DEFAULT 0,     -- in cents
    total_amount  BIGINT NOT NULL DEFAULT 0,     -- in cents
    status        VARCHAR(30) NOT NULL DEFAULT 'draft',
    payment_terms VARCHAR(100),
    notes         TEXT,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
);

CREATE TABLE line_items (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id    INTEGER NOT NULL,
    product_id    INTEGER NOT NULL,
    quantity      INTEGER NOT NULL DEFAULT 1,
    unit_price    BIGINT NOT NULL,             -- in cents
    line_total    BIGINT NOT NULL,             -- in cents
    description   TEXT,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT
);

CREATE TABLE payments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id    INTEGER NOT NULL,
    amount        BIGINT NOT NULL,             -- in cents
    payment_date  TIMESTAMP NOT NULL,
    method        VARCHAR(50) NOT NULL,
    transaction_id VARCHAR(255),
    reference     VARCHAR(255),
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE RESTRICT
);

CREATE TABLE invoice_attachments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id    INTEGER NOT NULL,
    file_name     VARCHAR(255) NOT NULL,
    file_path     TEXT NOT NULL,
    file_type     VARCHAR(100),
    uploaded_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
);

-- ============================================================
-- Insert 25 customers
-- ============================================================

INSERT INTO customers (name, email, phone, address, city, state, postal_code, country) VALUES

