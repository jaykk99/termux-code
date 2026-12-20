# Recipe Box CLI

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

- **recipes**: title, cuisine, servings, prepMinutes, instructions, status
- **ingredients**: name, calories, unit, category, wholeFoodBoolean
- **meal-plans**: name, day, recipeId, servings, notes

## Commands

- `add` — Add a recipe
- `list` — List recipes
- `show` — Show one by id
- `update` — Update fields
- `remove` — Remove by id
- `search` — Search recipes
- `transition` — Move to a new status
- `ingredients` — List ingredients
- `report` — Summary report
- `export` — Export all data as JSON

## HTTP routes

- `GET /health`
- `GET /recipes`
- `POST /recipes`
- `GET /recipes/search`
- `GET /recipes/:id`
- `PATCH /recipes/:id`
- `DELETE /recipes/:id`
- `POST /recipes/:id/transition`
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
