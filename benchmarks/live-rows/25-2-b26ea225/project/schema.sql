-- Schema for customers/invoices/line-items

CREATE TABLE customers (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL
);

CREATE TABLE invoices (
    id SERIAL PRIMARY KEY,
    customer_id INTEGER REFERENCES customers(id),
    invoice_date DATE NOT NULL,
    total_amount BIGINT NOT NULL -- Stored in cents
);

CREATE TABLE line_items (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER REFERENCES invoices(id),
    product_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price BIGINT NOT NULL -- Stored in cents
);

-- Migration Script Example (Conceptual - Actual migration tool will handle versioning)
-- For a simple setup, this is a conceptual script for initial setup:
-- CREATE TABLE customers (
--     id SERIAL PRIMARY KEY,
--     name VARCHAR(255) NOT NULL
-- );
-- CREATE TABLE invoices (
--     id SERIAL PRIMARY KEY,
--     customer_id INTEGER REFERENCES customers(id),
--     invoice_date DATE NOT NULL,
--     total_amount BIGINT NOT NULL
-- );
-- CREATE TABLE line_items (
--     id SERIAL PRIMARY KEY,
--     invoice_id INTEGER REFERENCES invoices(id),
     -- ...
-- );

-- Seed Data will be added via a separate script or direct INSERTs.
