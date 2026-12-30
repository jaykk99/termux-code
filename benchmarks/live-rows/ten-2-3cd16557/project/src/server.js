import { listBooks, getBook } from './db.js';
export function handle(path) {
  if (path === '/health') return { ok: true };
  if (path === '/books') return listBooks();
  const id = path.split("/")[2];
  return getBook(Number(id));
}