const books = new Map([[1, { id: 1, title: "Dune" }]]);
export const listBooks = () => [...books.values()];
export const getBook = (id) => books.get(id) ?? null;
// schema: CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL);