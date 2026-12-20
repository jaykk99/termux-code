# Personal Finance Tracker

A Node.js (ESM, standard library only) application generated from a
compact spec by termux-code templates. Edit the spec and re-expand,
or extend the domain module (src/domain.mjs) by hand.

## Run

```bash
node src/app.mjs help
node src/app.mjs list
node src/app.mjs serve --port 3000
```

Data persists to a JSON file (`--db <file>` or the app env var),
saved atomically with a checksum envelope and backup recovery.

## Collections

- **accounts**: name, type, institution, notes
- **transactions**: date, description, amount, category
- **budgets**: name, amount, startDate, endDate, status

## Commands

- `add` — Add a account
- `list` — List accounts
- `show` — Show one by id
- `update` — Update fields
- `remove` — Remove by id
- `search` — Search accounts
- `transition` — Move to a new status
- `transactions` — List transactions
- `report` — Summary report
- `export` — Export all data as JSON

## HTTP routes

- `GET /health`
- `GET /accounts`
- `POST /accounts`
- `GET /accounts/search`
- `GET /accounts/:id`
- `PATCH /accounts/:id`
- `DELETE /accounts/:id`
- `POST /accounts/:id/transition`
- `GET /reports/summary`

## Tests

```bash
npm test
```

## Layout

- `src/validation.mjs` field schemas and validation
- `src/store.mjs` indexed in-memory store, transactions, versioning
- `src/persistence.mjs` atomic JSON persistence with recovery
- `src/search.mjs` inverted-index search, filters, pagination
- `src/domain.mjs` status transitions, pricing, summary reports
- `src/cli.mjs` typed flag parser and command handlers
- `src/router.mjs` HTTP router with 404/405 and error shapes
- `src/app.mjs` entry point wiring store, CLI and server
