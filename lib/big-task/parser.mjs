// Complete dependency-free Markdown parser project, returned as a file map.
//
// The project sources live in String.raw template literals so their regex
// escapes survive verbatim. Inside those literals the section sign stands
// in for a backtick character (which would end the literal); parserFiles()
// swaps it back, so every returned file is ordinary, clean source. Inner
// code deliberately uses string concatenation instead of template literals.

const BACKTICK = String.fromCharCode(96);
const PLACEHOLDER = '§';

const FILES = {
  'src/lexer.mjs': String.raw`// Block and inline tokenizer for a small, dependency-free Markdown dialect.
//
// tokenizeBlocks(markdown) splits a document into block tokens:
//   heading, paragraph, code, blockquote, hr, list, table
// tokenizeInline(text) splits one run of text into inline tokens:
//   text, strong, em, del, code, link, image, br
// Inline containers (strong/em/del/link) carry recursively tokenized
// children, so the parser never has to re-scan raw markup.

export function normalizeNewlines(input) {
  if (typeof input !== 'string') {
    throw new TypeError('markdown input must be a string');
  }
  return input.replace(/\r\n?/g, '\n');
}

function expandTabs(line) {
  let out = '';
  for (const ch of line) {
    if (ch === '\t') {
      const pad = 4 - (out.length % 4);
      out += ' '.repeat(pad);
    } else {
      out += ch;
    }
  }
  return out;
}

function isBlank(line) {
  return /^[ \t]*$/.test(line);
}

function matchHeading(line) {
  const m = /^ {0,3}(#{1,6})(?:[ \t]+|$)(.*)$/.exec(line);
  if (!m) return null;
  const text = m[2].replace(/[ \t]+#+[ \t]*$/, '').trim();
  return { depth: m[1].length, text };
}

function matchFence(line) {
  const m = /^ {0,3}(§{3,}|~{3,})[ \t]*([^ \t§~]*)[^§~]*$/.exec(line);
  if (!m) return null;
  return { marker: m[1][0], length: m[1].length, lang: m[2] || '' };
}

function isFenceClose(line, fence) {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (const ch of trimmed) {
    if (ch !== fence.marker) return false;
  }
  return true;
}

function isHr(line) {
  return /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
}

function matchBlockquote(line) {
  const m = /^ {0,3}>[ \t]?(.*)$/.exec(line);
  return m ? m[1] : null;
}

function matchListItem(line) {
  const expanded = expandTabs(line);
  const m = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/.exec(expanded);
  if (!m) return null;
  const ordered = /\d/.test(m[2][0]);
  const start = ordered ? parseInt(m[2], 10) : null;
  let text = m[3];
  let checked = null;
  const task = /^\[( |x|X)\][ \t]+(.*)$/.exec(text);
  if (task) {
    checked = task[1].toLowerCase() === 'x';
    text = task[2];
  }
  return { indent: m[1].length, ordered, start, text, checked };
}

export function splitTableRow(line) {
  const cells = [];
  let current = '';
  let inCode = false;
  const trimmed = line.trim();
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (ch === '§') {
      inCode = !inCode;
      current += ch;
    } else if (ch === '|' && !inCode) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  if (cells.length > 1 && cells[0].trim() === '') cells.shift();
  if (cells.length > 1 && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

function parseTableDelimiter(line) {
  if (!line || !line.includes('-')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const align = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) align.push('center');
    else if (right) align.push('right');
    else if (left) align.push('left');
    else align.push(null);
  }
  return align;
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return false;
  if (!lines[index].includes('|')) return false;
  const align = parseTableDelimiter(lines[index + 1]);
  if (!align) return false;
  return splitTableRow(lines[index]).length === align.length;
}

function setextDepth(line) {
  if (/^ {0,3}=+[ \t]*$/.test(line)) return 1;
  if (/^ {0,3}-+[ \t]*$/.test(line)) return 2;
  return 0;
}

function startsBlock(lines, index) {
  const line = lines[index];
  if (isBlank(line)) return true;
  if (matchHeading(line)) return true;
  if (matchFence(line)) return true;
  if (isHr(line)) return true;
  if (matchBlockquote(line) !== null) return true;
  if (matchListItem(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function readFencedCode(lines, start, fence) {
  const body = [];
  let i = start + 1;
  while (i < lines.length && !isFenceClose(lines[i], fence)) {
    body.push(lines[i]);
    i += 1;
  }
  const closed = i < lines.length;
  if (!closed) {
    while (body.length > 0 && body[body.length - 1] === '') body.pop();
  }
  const token = {
    type: 'code',
    lang: fence.lang,
    text: body.join('\n'),
    raw: lines.slice(start, closed ? i + 1 : i).join('\n'),
  };
  return { token, next: closed ? i + 1 : i };
}

function readIndentedCode(lines, start) {
  const body = [];
  let i = start;
  while (i < lines.length) {
    const line = expandTabs(lines[i]);
    if (line.startsWith('    ')) {
      body.push(line.slice(4));
      i += 1;
    } else if (isBlank(line) && i + 1 < lines.length &&
        expandTabs(lines[i + 1]).startsWith('    ')) {
      body.push('');
      i += 1;
    } else {
      break;
    }
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop();
  const token = {
    type: 'code',
    lang: '',
    text: body.join('\n'),
    raw: lines.slice(start, i).join('\n'),
  };
  return { token, next: i };
}

function readBlockquote(lines, start) {
  const inner = [];
  let i = start;
  while (i < lines.length) {
    const quoted = matchBlockquote(lines[i]);
    if (quoted !== null) {
      inner.push(quoted);
      i += 1;
      continue;
    }
    if (isBlank(lines[i]) && i + 1 < lines.length &&
        matchBlockquote(lines[i + 1]) !== null) {
      inner.push('');
      i += 1;
      continue;
    }
    // Lazy continuation: a plain line directly under quoted text.
    if (inner.length > 0 && inner[inner.length - 1] !== '' &&
        !startsBlock(lines, i)) {
      inner.push(lines[i].trim());
      i += 1;
      continue;
    }
    break;
  }
  const token = {
    type: 'blockquote',
    text: inner.join('\n'),
    raw: lines.slice(start, i).join('\n'),
  };
  return { token, next: i };
}

function readList(lines, start) {
  const items = [];
  let i = start;
  while (i < lines.length) {
    const item = matchListItem(lines[i]);
    if (item) {
      items.push(item);
      i += 1;
      continue;
    }
    if (items.length === 0) break;
    if (isBlank(lines[i])) {
      // A blank line only belongs to the list when an item or an
      // indented continuation follows it.
      let j = i + 1;
      while (j < lines.length && isBlank(lines[j])) j += 1;
      if (j < lines.length && (matchListItem(lines[j]) ||
          /^ {2,}\S/.test(expandTabs(lines[j])))) {
        i = j;
        continue;
      }
      break;
    }
    const expanded = expandTabs(lines[i]);
    const indent = /^ */.exec(expanded)[0].length;
    const last = items[items.length - 1];
    if (indent >= 2 && indent > last.indent && !isHr(lines[i])) {
      last.text += '\n' + expanded.trim();
      i += 1;
      continue;
    }
    break;
  }
  const first = items[0];
  const token = {
    type: 'list',
    ordered: first.ordered,
    start: first.ordered ? first.start : null,
    items,
    raw: lines.slice(start, i).join('\n'),
  };
  return { token, next: i };
}

function readTable(lines, start) {
  const header = splitTableRow(lines[start]);
  const align = parseTableDelimiter(lines[start + 1]);
  const rows = [];
  let i = start + 2;
  while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
    const cells = splitTableRow(lines[i]);
    while (cells.length < header.length) cells.push('');
    rows.push(cells.slice(0, header.length));
    i += 1;
  }
  const token = {
    type: 'table',
    header,
    align,
    rows,
    raw: lines.slice(start, i).join('\n'),
  };
  return { token, next: i };
}

function readParagraph(lines, start) {
  // Keep trailing spaces on every line: two of them mark a hard break.
  const body = [lines[start].replace(/^ +/, '')];
  let i = start + 1;
  if (i < lines.length) {
    const depth = setextDepth(lines[i]);
    if (depth > 0 && body[0].trim() !== '') {
      const token = {
        type: 'heading',
        depth,
        text: body[0].trim(),
        raw: lines.slice(start, i + 1).join('\n'),
      };
      return { token, next: i + 1 };
    }
  }
  while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i)) {
    // Keep trailing double spaces: they mark a hard line break inline.
    body.push(lines[i].replace(/^ +/, ''));
    i += 1;
  }
  const token = {
    type: 'paragraph',
    text: body.join('\n').trim(),
    raw: lines.slice(start, i).join('\n'),
  };
  return { token, next: i };
}

export function tokenizeBlocks(markdown) {
  const lines = normalizeNewlines(markdown).split('\n');
  const tokens = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }
    const fence = matchFence(line);
    if (fence) {
      const read = readFencedCode(lines, i, fence);
      tokens.push(read.token);
      i = read.next;
      continue;
    }
    const heading = matchHeading(line);
    if (heading) {
      tokens.push({
        type: 'heading',
        depth: heading.depth,
        text: heading.text,
        raw: line,
      });
      i += 1;
      continue;
    }
    if (isHr(line)) {
      tokens.push({ type: 'hr', raw: line });
      i += 1;
      continue;
    }
    if (matchBlockquote(line) !== null) {
      const read = readBlockquote(lines, i);
      tokens.push(read.token);
      i = read.next;
      continue;
    }
    if (isTableStart(lines, i)) {
      const read = readTable(lines, i);
      tokens.push(read.token);
      i = read.next;
      continue;
    }
    if (matchListItem(line)) {
      const read = readList(lines, i);
      tokens.push(read.token);
      i = read.next;
      continue;
    }
    if (expandTabs(line).startsWith('    ')) {
      const read = readIndentedCode(lines, i);
      tokens.push(read.token);
      i = read.next;
      continue;
    }
    const read = readParagraph(lines, i);
    tokens.push(read.token);
    i = read.next;
  }
  return tokens;
}

// ---- inline ---------------------------------------------------------------

const ESCAPABLE = '\\§*_{}[]()#+-.!|~<>';

function findClosing(text, from, delimiter) {
  let index = text.indexOf(delimiter, from);
  while (index !== -1) {
    const content = text.slice(from, index);
    const escaped = index > 0 && text[index - 1] === '\\';
    if (!escaped && content.length > 0 &&
        !/^\s/.test(content) && !/\s$/.test(content)) {
      return index;
    }
    index = text.indexOf(delimiter, index + 1);
  }
  return -1;
}

function findMatchingBracket(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingParen(text, openIndex) {
  let depth = 0;
  let quote = '';
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function parseLinkDestination(raw) {
  const trimmed = raw.trim();
  if (trimmed === '') return { href: '', title: null };
  let href = '';
  let rest = '';
  if (trimmed.startsWith('<')) {
    const close = trimmed.indexOf('>');
    if (close === -1) return null;
    href = trimmed.slice(1, close);
    rest = trimmed.slice(close + 1).trim();
  } else {
    const splitAt = trimmed.search(/\s/);
    if (splitAt === -1) {
      href = trimmed;
    } else {
      href = trimmed.slice(0, splitAt);
      rest = trimmed.slice(splitAt).trim();
    }
  }
  let title = null;
  if (rest !== '') {
    const quoted = /^"([^"]*)"$/.exec(rest) || /^'([^']*)'$/.exec(rest) ||
      /^\(([^)]*)\)$/.exec(rest);
    if (!quoted) return null;
    title = quoted[1];
  }
  return { href, title };
}

function tryParseLink(text, start, isImage, options) {
  const openBracket = isImage ? start + 1 : start;
  const closeBracket = findMatchingBracket(text, openBracket);
  if (closeBracket === -1) return null;
  if (text[closeBracket + 1] !== '(') return null;
  const closeParen = findClosingParen(text, closeBracket + 1);
  if (closeParen === -1) return null;
  const destination = parseLinkDestination(
    text.slice(closeBracket + 2, closeParen));
  if (!destination) return null;
  const label = text.slice(openBracket + 1, closeBracket);
  const next = closeParen + 1;
  if (isImage) {
    return {
      token: {
        type: 'image',
        src: destination.href,
        alt: label,
        title: destination.title,
      },
      next,
    };
  }
  return {
    token: {
      type: 'link',
      href: destination.href,
      title: destination.title,
      children: tokenizeInlineInternal(label, { inLink: true }),
    },
    next,
  };
}

function tryParseAutolink(text, start) {
  const rest = text.slice(start);
  const url = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*)>/.exec(rest);
  if (url) {
    return {
      token: {
        type: 'link',
        href: url[1],
        title: null,
        children: [{ type: 'text', value: url[1] }],
      },
      next: start + url[0].length,
    };
  }
  const email = /^<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/.exec(rest);
  if (email) {
    return {
      token: {
        type: 'link',
        href: 'mailto:' + email[1],
        title: null,
        children: [{ type: 'text', value: email[1] }],
      },
      next: start + email[0].length,
    };
  }
  return null;
}

function isWordChar(ch) {
  return ch !== undefined && /[A-Za-z0-9]/.test(ch);
}

function tokenizeInlineInternal(text, options) {
  const tokens = [];
  let buffer = '';
  const flush = () => {
    if (buffer !== '') {
      tokens.push({ type: 'text', value: buffer });
      buffer = '';
    }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && text[i + 1] === '\n') {
      flush();
      tokens.push({ type: 'br' });
      i += 2;
      continue;
    }
    if (ch === '\\' && ESCAPABLE.includes(text[i + 1] || '')) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }
    if (text.startsWith('  \n', i)) {
      flush();
      tokens.push({ type: 'br' });
      i += 3;
      while (text[i] === ' ') i += 1;
      continue;
    }
    if (ch === '§') {
      let run = 0;
      while (text[i + run] === '§') run += 1;
      const marker = '§'.repeat(run);
      const close = text.indexOf(marker, i + run);
      if (close !== -1) {
        let value = text.slice(i + run, close).replace(/\n/g, ' ');
        if (value.length > 1 && value.startsWith(' ') &&
            value.endsWith(' ') && value.trim() !== '') {
          value = value.slice(1, -1);
        }
        flush();
        tokens.push({ type: 'code', value });
        i = close + run;
        continue;
      }
      buffer += marker;
      i += run;
      continue;
    }
    if (ch === '!' && text[i + 1] === '[') {
      const parsed = tryParseLink(text, i, true, options);
      if (parsed) {
        flush();
        tokens.push(parsed.token);
        i = parsed.next;
        continue;
      }
    }
    if (ch === '[' && !options.inLink) {
      const parsed = tryParseLink(text, i, false, options);
      if (parsed) {
        flush();
        tokens.push(parsed.token);
        i = parsed.next;
        continue;
      }
    }
    if (ch === '<') {
      const parsed = tryParseAutolink(text, i);
      if (parsed) {
        flush();
        tokens.push(parsed.token);
        i = parsed.next;
        continue;
      }
    }
    if (text.startsWith('~~', i)) {
      const close = findClosing(text, i + 2, '~~');
      if (close !== -1) {
        flush();
        tokens.push({
          type: 'del',
          children: tokenizeInlineInternal(text.slice(i + 2, close), options),
        });
        i = close + 2;
        continue;
      }
    }
    if (text.startsWith('***', i) || text.startsWith('___', i)) {
      const marker = text.slice(i, i + 3);
      const close = findClosing(text, i + 3, marker);
      if (close !== -1) {
        flush();
        tokens.push({
          type: 'strong',
          children: [{
            type: 'em',
            children: tokenizeInlineInternal(text.slice(i + 3, close), options),
          }],
        });
        i = close + 3;
        continue;
      }
    }
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const marker = text.slice(i, i + 2);
      const close = findClosing(text, i + 2, marker);
      if (close !== -1) {
        flush();
        tokens.push({
          type: 'strong',
          children: tokenizeInlineInternal(text.slice(i + 2, close), options),
        });
        i = close + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const intraword = ch === '_' && isWordChar(text[i - 1]) &&
        isWordChar(text[i + 1]);
      if (!intraword) {
        const close = findClosing(text, i + 1, ch);
        const closeIntraword = ch === '_' && close !== -1 &&
          isWordChar(text[close - 1]) && isWordChar(text[close + 1]);
        if (close !== -1 && !closeIntraword) {
          flush();
          tokens.push({
            type: 'em',
            children: tokenizeInlineInternal(text.slice(i + 1, close), options),
          });
          i = close + 1;
          continue;
        }
      }
    }
    buffer += ch;
    i += 1;
  }
  flush();
  return tokens;
}

export function tokenizeInline(text) {
  if (typeof text !== 'string') {
    throw new TypeError('inline input must be a string');
  }
  return tokenizeInlineInternal(text, { inLink: false });
}

export function inlineText(tokens) {
  let out = '';
  for (const token of tokens || []) {
    if (token.type === 'text' || token.type === 'code') out += token.value;
    else if (token.type === 'image') out += token.alt || '';
    else if (token.type === 'br') out += '\n';
    else if (token.children) out += inlineText(token.children);
  }
  return out;
}
`,
  'src/parser.mjs': String.raw`// AST builder: block tokens from the lexer become document nodes whose
// text-bearing parts are already tokenized inline.
//
// Node shapes:
//   { type: 'document', children: [...] }
//   { type: 'heading', depth, children }
//   { type: 'paragraph', children }
//   { type: 'code', lang, value }
//   { type: 'blockquote', children: [block nodes] }
//   { type: 'hr' }
//   { type: 'list', ordered, start, items: [listItem] }
//   { type: 'listItem', checked, children: [inline nodes, maybe a list] }
//   { type: 'table', align, header: [tableCell], rows: [[tableCell]] }
//   { type: 'tableCell', children }
// Inline nodes keep the lexer shapes: text, strong, em, del, code,
// link, image, br.

import { tokenizeBlocks, tokenizeInline, inlineText } from './lexer.mjs';

export function parseInline(text) {
  return tokenizeInline(text);
}

function headingNode(token) {
  return {
    type: 'heading',
    depth: Math.min(6, Math.max(1, token.depth)),
    children: tokenizeInline(token.text),
  };
}

function paragraphNode(token) {
  return { type: 'paragraph', children: tokenizeInline(token.text) };
}

function codeNode(token) {
  return { type: 'code', lang: token.lang || '', value: token.text };
}

function blockquoteNode(token) {
  // Quoted text is a document of its own, so quotes can hold headings,
  // lists, code and even nested quotes.
  return { type: 'blockquote', children: parseBlocks(token.text) };
}

function tableCell(text) {
  return { type: 'tableCell', children: tokenizeInline(text) };
}

function tableNode(token) {
  return {
    type: 'table',
    align: token.align.slice(),
    header: token.header.map(tableCell),
    rows: token.rows.map((row) => row.map(tableCell)),
  };
}

function listItemNode(item) {
  return {
    type: 'listItem',
    checked: item.checked,
    children: tokenizeInline(item.text),
  };
}

// Builds one list starting at items[index]. Items indented further than
// baseIndent become a nested list inside the previous item. Returns the
// list node plus the index of the first item not consumed, so a change
// from bullets to numbers (or back) at one level yields sibling lists.
function buildList(items, index, baseIndent, ordered) {
  const first = items[index];
  const list = {
    type: 'list',
    ordered,
    start: ordered ? first.start : null,
    items: [],
  };
  let i = index;
  while (i < items.length) {
    const item = items[i];
    if (item.indent < baseIndent) break;
    if (item.indent > baseIndent) {
      if (list.items.length === 0) break;
      const nested = buildList(items, i, item.indent, item.ordered);
      const parent = list.items[list.items.length - 1];
      parent.children.push(nested.list);
      i = nested.next;
      continue;
    }
    if (item.ordered !== ordered) break;
    list.items.push(listItemNode(item));
    i += 1;
  }
  return { list, next: i };
}

function listNodes(token) {
  const lists = [];
  let i = 0;
  while (i < token.items.length) {
    const item = token.items[i];
    const built = buildList(token.items, i, item.indent, item.ordered);
    if (built.next === i) {
      // Defensive: never spin forever on a malformed item stream.
      lists.push({
        type: 'list',
        ordered: item.ordered,
        start: item.ordered ? item.start : null,
        items: [listItemNode(item)],
      });
      i += 1;
    } else {
      lists.push(built.list);
      i = built.next;
    }
  }
  return lists;
}

function tokenToNodes(token) {
  switch (token.type) {
    case 'heading':
      return [headingNode(token)];
    case 'paragraph':
      return [paragraphNode(token)];
    case 'code':
      return [codeNode(token)];
    case 'blockquote':
      return [blockquoteNode(token)];
    case 'hr':
      return [{ type: 'hr' }];
    case 'table':
      return [tableNode(token)];
    case 'list':
      return listNodes(token);
    default:
      throw new Error('unknown block token type: ' + token.type);
  }
}

function parseBlocks(markdown) {
  const children = [];
  for (const token of tokenizeBlocks(markdown)) {
    for (const node of tokenToNodes(token)) {
      children.push(node);
    }
  }
  return children;
}

export function parse(markdown) {
  if (typeof markdown !== 'string') {
    throw new TypeError('parse expects a markdown string');
  }
  return { type: 'document', children: parseBlocks(markdown) };
}

// Depth-first walk over every node, inline nodes included. The visitor
// receives (node, parent); returning false skips that node's children.
export function walk(node, visitor, parent = null) {
  if (!node || typeof node !== 'object') return;
  if (visitor(node, parent) === false) return;
  const groups = [];
  if (Array.isArray(node.children)) groups.push(node.children);
  if (Array.isArray(node.items)) groups.push(node.items);
  if (Array.isArray(node.header)) groups.push(node.header);
  if (Array.isArray(node.rows)) {
    for (const row of node.rows) groups.push(row);
  }
  for (const group of groups) {
    for (const child of group) walk(child, visitor, node);
  }
}

export function findAll(node, type) {
  const found = [];
  walk(node, (child) => {
    if (child.type === type) found.push(child);
  });
  return found;
}

// Plain-text view of a document or node: handy for titles, search
// indexes and summaries. Block boundaries become blank lines.
export function toPlainText(node) {
  if (!node || typeof node !== 'object') return '';
  switch (node.type) {
    case 'document':
    case 'blockquote':
      return node.children.map(toPlainText).filter(Boolean).join('\n\n');
    case 'heading':
    case 'paragraph':
    case 'tableCell':
      return inlineText(node.children);
    case 'code':
      return node.value;
    case 'hr':
      return '';
    case 'list':
      return node.items.map((item, index) => {
        const marker = node.ordered
          ? String((node.start || 1) + index) + '. '
          : '- ';
        return marker + toPlainText(item);
      }).join('\n');
    case 'listItem': {
      const parts = [];
      let inline = [];
      const flushInline = () => {
        if (inline.length > 0) {
          parts.push(inlineText(inline));
          inline = [];
        }
      };
      for (const child of node.children) {
        if (child.type === 'list') {
          flushInline();
          parts.push(toPlainText(child));
        } else {
          inline.push(child);
        }
      }
      flushInline();
      return parts.filter(Boolean).join('\n');
    }
    case 'table': {
      const head = node.header.map(toPlainText).join(' | ');
      const body = node.rows.map(
        (row) => row.map(toPlainText).join(' | '));
      return [head].concat(body).join('\n');
    }
    default:
      return inlineText([node]);
  }
}

export function firstHeadingText(ast) {
  const headings = findAll(ast, 'heading');
  if (headings.length === 0) return '';
  return inlineText(headings[0].children).trim();
}

export default parse;
`,
  'src/render.mjs': String.raw`// Safe HTML renderer for the parser AST.
//
// Safety model: raw HTML in the source is never passed through. Every
// text node and attribute value is escaped, and link/image URLs go
// through sanitizeUrl, which blocks script-bearing schemes even when
// they are padded with control characters or written as HTML entities.

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

function decodeEntities(value) {
  let out = value;
  for (let round = 0; round < 3; round += 1) {
    const next = out
      .replace(/&#x([0-9a-fA-F]+);?/g, (whole, hex) => {
        const code = parseInt(hex, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      })
      .replace(/&#(\d+);?/g, (whole, dec) => {
        const code = parseInt(dec, 10);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      })
      .replace(/&colon;/gi, ':')
      .replace(/&tab;/gi, '\t')
      .replace(/&newline;/gi, '\n');
    if (next === out) break;
    out = next;
  }
  return out;
}

const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp);base64,[a-z0-9+/=]+$/i;

// Returns a URL that is safe to place in href/src, or '#' when the URL
// carries a dangerous or unknown scheme. Relative URLs, fragments and
// protocol-relative URLs pass through unchanged.
export function sanitizeUrl(url, options = {}) {
  if (typeof url !== 'string') return '#';
  // Browsers strip tabs and newlines inside URLs, so a scheme split by
  // them must be judged after the same cleanup.
  const cleaned = url.replace(/[\t\r\n]/g, '').trim();
  if (cleaned === '') return '#';
  let probe = decodeEntities(cleaned);
  try {
    probe = decodeURIComponent(probe);
  } catch (error) {
    // A malformed percent escape cannot hide a scheme from a browser;
    // judge the undecoded form instead of failing open or closed here.
    probe = decodeEntities(cleaned);
  }
  probe = probe.replace(/[\u0000-\u0020\u007f]/g, '').toLowerCase();
  if (probe.startsWith('data:')) {
    if (options.isImage && SAFE_DATA_IMAGE.test(cleaned)) return cleaned;
    return '#';
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/.exec(probe);
  if (schemeMatch && !ALLOWED_SCHEMES.has(schemeMatch[1])) return '#';
  return cleaned;
}

export function sanitizeHref(href) {
  return sanitizeUrl(href, { isImage: false });
}

function titleAttr(node) {
  if (node.title === null || node.title === undefined) return '';
  return ' title="' + escapeAttr(node.title) + '"';
}

export function renderInline(children) {
  let out = '';
  for (const node of children || []) {
    out += renderInlineNode(node);
  }
  return out;
}

function renderInlineNode(node) {
  switch (node.type) {
    case 'text':
      return escapeHtml(node.value);
    case 'strong':
      return '<strong>' + renderInline(node.children) + '</strong>';
    case 'em':
      return '<em>' + renderInline(node.children) + '</em>';
    case 'del':
      return '<del>' + renderInline(node.children) + '</del>';
    case 'code':
      return '<code>' + escapeHtml(node.value) + '</code>';
    case 'br':
      return '<br>';
    case 'link': {
      const href = escapeAttr(sanitizeHref(node.href));
      return '<a href="' + href + '"' + titleAttr(node) + '>' +
        renderInline(node.children) + '</a>';
    }
    case 'image': {
      const src = escapeAttr(sanitizeUrl(node.src, { isImage: true }));
      return '<img src="' + src + '" alt="' + escapeAttr(node.alt || '') +
        '"' + titleAttr(node) + '>';
    }
    case 'list':
      return '\n' + renderList(node) + '\n';
    default:
      if (Array.isArray(node.children)) return renderInline(node.children);
      return '';
  }
}

function renderListItem(item) {
  let inner = '';
  if (item.checked !== null && item.checked !== undefined) {
    inner += '<input type="checkbox" disabled' +
      (item.checked ? ' checked' : '') + '> ';
  }
  inner += renderInline(item.children);
  return '<li>' + inner + '</li>';
}

function renderList(node) {
  const tag = node.ordered ? 'ol' : 'ul';
  const start = node.ordered && node.start && node.start !== 1
    ? ' start="' + String(node.start) + '"'
    : '';
  const items = node.items.map(renderListItem).join('\n');
  return '<' + tag + start + '>\n' + items + '\n</' + tag + '>';
}

function alignAttr(align) {
  return align ? ' align="' + escapeAttr(align) + '"' : '';
}

function renderTable(node) {
  const headCells = node.header.map((cell, index) =>
    '<th' + alignAttr(node.align[index]) + '>' +
    renderInline(cell.children) + '</th>').join('');
  let out = '<table>\n<thead>\n<tr>' + headCells + '</tr>\n</thead>';
  if (node.rows.length > 0) {
    const bodyRows = node.rows.map((row) => {
      const cells = row.map((cell, index) =>
        '<td' + alignAttr(node.align[index]) + '>' +
        renderInline(cell.children) + '</td>').join('');
      return '<tr>' + cells + '</tr>';
    }).join('\n');
    out += '\n<tbody>\n' + bodyRows + '\n</tbody>';
  }
  out += '\n</table>';
  return out;
}

function renderCode(node) {
  const lang = /^[A-Za-z0-9_+-]+$/.test(node.lang || '')
    ? node.lang
    : '';
  const classAttr = lang ? ' class="language-' + escapeAttr(lang) + '"' : '';
  const body = escapeHtml(node.value);
  const trailing = body === '' || body.endsWith('\n') ? '' : '\n';
  return '<pre><code' + classAttr + '>' + body + trailing + '</code></pre>';
}

export function renderBlock(node) {
  switch (node.type) {
    case 'heading': {
      const depth = Math.min(6, Math.max(1, node.depth || 1));
      return '<h' + depth + '>' + renderInline(node.children) +
        '</h' + depth + '>';
    }
    case 'paragraph':
      return '<p>' + renderInline(node.children) + '</p>';
    case 'code':
      return renderCode(node);
    case 'blockquote': {
      const inner = node.children.map(renderBlock).join('\n');
      return '<blockquote>\n' + inner + '\n</blockquote>';
    }
    case 'hr':
      return '<hr>';
    case 'list':
      return renderList(node);
    case 'table':
      return renderTable(node);
    case 'document':
      return renderHtml(node);
    default:
      if (Array.isArray(node.children)) {
        return '<p>' + renderInline(node.children) + '</p>';
      }
      return '';
  }
}

export function renderHtml(ast) {
  if (!ast || typeof ast !== 'object') {
    throw new TypeError('renderHtml expects an AST node');
  }
  if (ast.type !== 'document') return renderBlock(ast);
  return ast.children.map(renderBlock).join('\n');
}

export default renderHtml;
`,
  'src/cli.mjs': String.raw`#!/usr/bin/env node
// Convert a Markdown file (or stdin) to HTML on stdout.
//
//   node src/cli.mjs README.md
//   node src/cli.mjs --full --title "Notes" notes.md > notes.html
//   cat notes.md | node src/cli.mjs

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse, firstHeadingText } from './parser.mjs';
import { renderHtml, escapeHtml } from './render.mjs';

export const VERSION = '1.0.0';

export function usage() {
  return [
    'Usage: md2html [options] [file.md]',
    '',
    'Convert Markdown to HTML and write it to stdout.',
    'With no file (or file "-"), Markdown is read from stdin.',
    '',
    'Options:',
    '  --full           Wrap the output in a complete HTML document',
    '  --title <text>   Document title for --full',
    '                   (default: first heading, else "Document")',
    '  -h, --help       Show this help and exit',
    '  -v, --version    Show the version and exit',
    '',
    'Examples:',
    '  node src/cli.mjs notes.md',
    '  node src/cli.mjs --full notes.md > notes.html',
    '  echo "# Hi" | node src/cli.mjs',
  ].join('\n');
}

export function parseArgs(argv) {
  const options = { file: null, full: false, title: null, help: false, version: false };
  let onlyFiles = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!onlyFiles && arg === '--') {
      onlyFiles = true;
    } else if (!onlyFiles && (arg === '-h' || arg === '--help')) {
      options.help = true;
    } else if (!onlyFiles && (arg === '-v' || arg === '--version')) {
      options.version = true;
    } else if (!onlyFiles && arg === '--full') {
      options.full = true;
    } else if (!onlyFiles && arg === '--title') {
      if (i + 1 >= argv.length) throw new Error('--title needs a value');
      options.title = argv[i + 1];
      i += 1;
    } else if (!onlyFiles && arg.startsWith('--title=')) {
      options.title = arg.slice('--title='.length);
    } else if (!onlyFiles && arg.startsWith('-') && arg !== '-') {
      throw new Error('unknown option: ' + arg);
    } else if (options.file === null) {
      options.file = arg;
    } else {
      throw new Error('expected at most one file, got: ' + arg);
    }
  }
  return options;
}

async function readStdin(stream) {
  const chunks = [];
  stream.setEncoding('utf8');
  for await (const chunk of stream) chunks.push(chunk);
  return chunks.join('');
}

export function toFullDocument(bodyHtml, title) {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + escapeHtml(title) + '</title>',
    '</head>',
    '<body>',
    bodyHtml,
    '</body>',
    '</html>',
  ].join('\n');
}

export function convert(markdown, options = {}) {
  const ast = parse(markdown);
  const body = renderHtml(ast);
  if (!options.full) return body;
  const title = options.title || firstHeadingText(ast) || 'Document';
  return toFullDocument(body, title);
}

// io is injectable so tests can drive the CLI without a real terminal:
// { stdout, stderr, stdinText, readFile } all optional.
export async function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    stderr.write('md2html: ' + error.message + '\n');
    stderr.write(usage() + '\n');
    return 2;
  }
  if (options.help) {
    stdout.write(usage() + '\n');
    return 0;
  }
  if (options.version) {
    stdout.write(VERSION + '\n');
    return 0;
  }
  let markdown;
  try {
    if (options.file === null || options.file === '-') {
      markdown = io.stdinText !== undefined
        ? io.stdinText
        : await readStdin(io.stdin || process.stdin);
    } else if (io.readFile) {
      markdown = await io.readFile(options.file, 'utf8');
    } else {
      markdown = await readFile(options.file, 'utf8');
    }
  } catch (error) {
    const where = options.file ? ' ' + options.file : '';
    stderr.write('md2html: cannot read' + where + ': ' + error.message + '\n');
    return 1;
  }
  stdout.write(convert(markdown, options) + '\n');
  return 0;
}

const entry = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : '';
if (import.meta.url === entry) {
  main().then(
    (code) => { process.exitCode = code; },
    (error) => {
      process.stderr.write('md2html: ' + error.message + '\n');
      process.exitCode = 1;
    },
  );
}
`,
  'test/lexer.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tokenizeBlocks,
  tokenizeInline,
  splitTableRow,
  parseLinkDestination,
  inlineText,
} from '../src/lexer.mjs';

test('ATX headings carry depth and trimmed text', () => {
  const tokens = tokenizeBlocks('# Title\n\n### Deep section ##\n');
  assert.equal(tokens.length, 2);
  assert.deepEqual(
    tokens.map((t) => [t.type, t.depth, t.text]),
    [['heading', 1, 'Title'], ['heading', 3, 'Deep section']],
  );
});

test('setext headings use underline depth', () => {
  const tokens = tokenizeBlocks('Big\n===\n\nSmall\n---\n');
  assert.deepEqual(
    tokens.map((t) => [t.type, t.depth, t.text]),
    [['heading', 1, 'Big'], ['heading', 2, 'Small']],
  );
});

test('a hash without a space is a paragraph, not a heading', () => {
  const tokens = tokenizeBlocks('#hashtag vibes\n');
  assert.equal(tokens[0].type, 'paragraph');
  assert.equal(tokens[0].text, '#hashtag vibes');
});

test('paragraphs join wrapped lines and split on blank lines', () => {
  const tokens = tokenizeBlocks('one\ntwo\n\nthree\n');
  assert.deepEqual(tokens.map((t) => t.text), ['one\ntwo', 'three']);
});

test('fenced code keeps language and literal body', () => {
  const md = '§§§js\nconst a = 1;\n# not a heading\n§§§\n';
  const tokens = tokenizeBlocks(md);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].type, 'code');
  assert.equal(tokens[0].lang, 'js');
  assert.equal(tokens[0].text, 'const a = 1;\n# not a heading');
});

test('an unclosed fence runs to end of input', () => {
  const tokens = tokenizeBlocks('§§§\nopen ended\n');
  assert.equal(tokens[0].type, 'code');
  assert.equal(tokens[0].text, 'open ended');
});

test('tilde fences and indented code blocks work', () => {
  const tilde = tokenizeBlocks('~~~py\nprint(1)\n~~~\n');
  assert.equal(tilde[0].lang, 'py');
  const indented = tokenizeBlocks('para\n\n    code line\n    next\n');
  assert.equal(indented[1].type, 'code');
  assert.equal(indented[1].text, 'code line\nnext');
});

test('blockquote strips markers and keeps inner lines', () => {
  const tokens = tokenizeBlocks('> quoted\n> more\n\nafter\n');
  assert.equal(tokens[0].type, 'blockquote');
  assert.equal(tokens[0].text, 'quoted\nmore');
  assert.equal(tokens[1].text, 'after');
});

test('horizontal rules accept dashes, stars and underscores', () => {
  const tokens = tokenizeBlocks('---\n\n***\n\n_ _ _\n');
  assert.deepEqual(tokens.map((t) => t.type), ['hr', 'hr', 'hr']);
});

test('unordered and ordered lists record items and start', () => {
  const bullets = tokenizeBlocks('- a\n- b\n');
  assert.equal(bullets[0].type, 'list');
  assert.equal(bullets[0].ordered, false);
  assert.deepEqual(bullets[0].items.map((i) => i.text), ['a', 'b']);
  const numbered = tokenizeBlocks('3. three\n4. four\n');
  assert.equal(numbered[0].ordered, true);
  assert.equal(numbered[0].start, 3);
});

test('list items record indent and task checkbox state', () => {
  const tokens = tokenizeBlocks('- [x] done\n  - [ ] nested pending\n');
  assert.equal(tokens[0].items[0].checked, true);
  assert.equal(tokens[0].items[0].text, 'done');
  assert.equal(tokens[0].items[1].checked, false);
  assert.equal(tokens[0].items[1].indent, 2);
});

test('tables capture header, alignment and rows', () => {
  const md = '| Name | Score | Note |\n|:-----|------:|:----:|\n| Jo | 9 | ok |\n';
  const tokens = tokenizeBlocks(md);
  assert.equal(tokens[0].type, 'table');
  assert.deepEqual(tokens[0].header, ['Name', 'Score', 'Note']);
  assert.deepEqual(tokens[0].align, ['left', 'right', 'center']);
  assert.deepEqual(tokens[0].rows, [['Jo', '9', 'ok']]);
});

test('splitTableRow respects escaped pipes and code spans', () => {
  assert.deepEqual(splitTableRow('| a \\| b | §x|y§ |'), ['a | b', '§x|y§']);
});

test('CRLF input is normalized before tokenizing', () => {
  const tokens = tokenizeBlocks('# Hi\r\n\r\nbody\r\n');
  assert.deepEqual(tokens.map((t) => t.type), ['heading', 'paragraph']);
});

test('inline strong, em and code nest properly', () => {
  const tokens = tokenizeInline('a **bold _and em_** and §code§');
  assert.equal(tokens[0].value, 'a ');
  assert.equal(tokens[1].type, 'strong');
  assert.equal(inlineText(tokens[1].children), 'bold and em');
  assert.equal(tokens[1].children[1].type, 'em');
  assert.equal(tokens[3].type, 'code');
  assert.equal(tokens[3].value, 'code');
});

test('triple markers produce strong wrapping em', () => {
  const tokens = tokenizeInline('***both***');
  assert.equal(tokens[0].type, 'strong');
  assert.equal(tokens[0].children[0].type, 'em');
  assert.equal(inlineText(tokens), 'both');
});

test('underscores inside words do not start emphasis', () => {
  const tokens = tokenizeInline('use snake_case_names here');
  assert.deepEqual(tokens, [{ type: 'text', value: 'use snake_case_names here' }]);
});

test('backslash escapes produce literal punctuation', () => {
  const tokens = tokenizeInline('not \\*emphasis\\* or \\[a link\\]');
  assert.equal(inlineText(tokens), 'not *emphasis* or [a link]');
});

test('links and images parse destination and title', () => {
  const link = tokenizeInline('[site](https://example.com "Home")');
  assert.equal(link[0].type, 'link');
  assert.equal(link[0].href, 'https://example.com');
  assert.equal(link[0].title, 'Home');
  assert.equal(inlineText(link[0].children), 'site');
  const image = tokenizeInline('![a cat](cat.png)');
  assert.equal(image[0].type, 'image');
  assert.equal(image[0].alt, 'a cat');
  assert.equal(image[0].src, 'cat.png');
});

test('autolinks cover URLs and email addresses', () => {
  const url = tokenizeInline('see <https://example.com/x> now');
  assert.equal(url[1].type, 'link');
  assert.equal(url[1].href, 'https://example.com/x');
  const mail = tokenizeInline('<jo@example.com>');
  assert.equal(mail[0].href, 'mailto:jo@example.com');
});

test('unmatched markers stay literal text', () => {
  assert.equal(inlineText(tokenizeInline('a ** b')), 'a ** b');
  assert.equal(inlineText(tokenizeInline('[broken](no close')), '[broken](no close');
});

test('parseLinkDestination handles angle brackets and junk', () => {
  assert.deepEqual(parseLinkDestination('<a b.html> "T"'),
    { href: 'a b.html', title: 'T' });
  assert.equal(parseLinkDestination('x.html trailing junk'), null);
});

test('non-string input throws a TypeError', () => {
  assert.throws(() => tokenizeBlocks(null), TypeError);
  assert.throws(() => tokenizeInline(42), TypeError);
});
`,
  'test/parser.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parse,
  parseInline,
  walk,
  findAll,
  toPlainText,
  firstHeadingText,
} from '../src/parser.mjs';

test('parse returns a document of block children', () => {
  const ast = parse('# Title\n\nHello **world**.\n');
  assert.equal(ast.type, 'document');
  assert.deepEqual(ast.children.map((n) => n.type), ['heading', 'paragraph']);
  assert.equal(ast.children[0].depth, 1);
  assert.equal(ast.children[1].children[1].type, 'strong');
});

test('empty and blank input parse to an empty document', () => {
  assert.deepEqual(parse(''), { type: 'document', children: [] });
  assert.deepEqual(parse('\n\n  \n').children, []);
});

test('parse rejects non-string input', () => {
  assert.throws(() => parse(undefined), TypeError);
  assert.throws(() => parse({}), TypeError);
});

test('code blocks keep language and raw value', () => {
  const ast = parse('§§§rust\nfn main() {}\n§§§\n');
  assert.deepEqual(ast.children[0], {
    type: 'code',
    lang: 'rust',
    value: 'fn main() {}',
  });
});

test('blockquote children are parsed blocks, recursively', () => {
  const ast = parse('> # Inside\n> text\n> > nested\n');
  const quote = ast.children[0];
  assert.equal(quote.type, 'blockquote');
  assert.deepEqual(quote.children.map((n) => n.type),
    ['heading', 'paragraph', 'blockquote']);
  assert.equal(quote.children[2].children[0].type, 'paragraph');
});

test('nested lists hang off the parent item', () => {
  const ast = parse('- a\n  - a1\n  - a2\n- b\n');
  const list = ast.children[0];
  assert.equal(list.items.length, 2);
  const nested = list.items[0].children.find((n) => n.type === 'list');
  assert.ok(nested, 'first item should contain a nested list');
  assert.equal(nested.items.length, 2);
  assert.equal(toPlainText(nested.items[1]).trim(), 'a2');
});

test('switching bullet to numbered starts a sibling list', () => {
  const ast = parse('- a\n1. one\n2. two\n');
  assert.deepEqual(ast.children.map((n) => n.type), ['list', 'list']);
  assert.equal(ast.children[0].ordered, false);
  assert.equal(ast.children[1].ordered, true);
  assert.equal(ast.children[1].start, 1);
});

test('task items expose checked state', () => {
  const ast = parse('- [x] shipped\n- [ ] pending\n- plain\n');
  assert.deepEqual(ast.children[0].items.map((i) => i.checked),
    [true, false, null]);
});

test('tables become header and row cells with inline children', () => {
  const ast = parse('| A | B |\n|---|---|\n| **1** | 2 |\n| 3 |\n');
  const table = ast.children[0];
  assert.equal(table.type, 'table');
  assert.equal(table.header.length, 2);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0][0].children[0].type, 'strong');
  // Short rows are padded so every row matches the header width.
  assert.equal(table.rows[1].length, 2);
  assert.deepEqual(table.rows[1][1].children, []);
});

test('inline links, images and code appear in paragraphs', () => {
  const ast = parse('See [docs](d.md), ![logo](l.png) and §x§.\n');
  const kinds = ast.children[0].children.map((n) => n.type);
  assert.deepEqual(kinds, ['text', 'link', 'text', 'image', 'text', 'code', 'text']);
  assert.equal(ast.children[0].children[1].href, 'd.md');
  assert.equal(ast.children[0].children[3].alt, 'logo');
});

test('horizontal rule and heading depths are preserved', () => {
  const ast = parse('###### Six\n\n---\n');
  assert.equal(ast.children[0].depth, 6);
  assert.deepEqual(ast.children[1], { type: 'hr' });
});

test('parseInline is exported for direct use', () => {
  const nodes = parseInline('a *b* c');
  assert.deepEqual(nodes.map((n) => n.type), ['text', 'em', 'text']);
});

test('walk visits blocks and inline nodes depth-first', () => {
  const ast = parse('# T\n\n- [x](y.html)\n');
  const seen = [];
  walk(ast, (node) => seen.push(node.type));
  assert.deepEqual(seen, [
    'document', 'heading', 'text',
    'list', 'listItem', 'link', 'text',
  ]);
});

test('walk can prune a subtree by returning false', () => {
  const ast = parse('- a\n  - deep\n');
  const seen = [];
  walk(ast, (node) => {
    seen.push(node.type);
    if (node.type === 'listItem') return false;
    return undefined;
  });
  assert.ok(!seen.includes('text'));
});

test('findAll collects matching nodes anywhere in the tree', () => {
  const ast = parse('[a](1) and [b](2)\n\n> [c](3)\n');
  assert.deepEqual(findAll(ast, 'link').map((n) => n.href), ['1', '2', '3']);
});

test('toPlainText renders a readable outline', () => {
  const ast = parse('# Title\n\nHello **world**.\n\n1. one\n2. two\n');
  const text = toPlainText(ast);
  assert.match(text, /Title/);
  assert.match(text, /Hello world\./);
  assert.match(text, /1\. one/);
  assert.match(text, /2\. two/);
});

test('firstHeadingText finds the title or returns empty', () => {
  assert.equal(firstHeadingText(parse('intro\n\n# Real Title\n')), 'Real Title');
  assert.equal(firstHeadingText(parse('no heading\n')), '');
});

test('a realistic document parses end to end', () => {
  const md = [
    '# Release notes',
    '',
    'Shipped **fast** parsing with §code§ spans.',
    '',
    '- lexer',
    '- parser',
    '  - nested detail',
    '',
    '> quoted wisdom',
    '',
    '| Part | Lines |',
    '|------|------:|',
    '| core | 500 |',
    '',
    '§§§sh',
    'npm test',
    '§§§',
  ].join('\n');
  const ast = parse(md);
  assert.deepEqual(ast.children.map((n) => n.type), [
    'heading', 'paragraph', 'list', 'blockquote', 'table', 'code',
  ]);
  assert.equal(firstHeadingText(ast), 'Release notes');
});
`,
  'test/render.test.mjs': String.raw`import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parser.mjs';
import {
  renderHtml,
  renderBlock,
  escapeHtml,
  sanitizeUrl,
  sanitizeHref,
} from '../src/render.mjs';
import { main, parseArgs, convert, usage } from '../src/cli.mjs';

function html(markdown) {
  return renderHtml(parse(markdown));
}

test('headings, paragraphs and emphasis render as HTML', () => {
  assert.equal(html('# Hi\n\nA **bold** and *calm* line.\n'),
    '<h1>Hi</h1>\n<p>A <strong>bold</strong> and <em>calm</em> line.</p>');
});

test('raw HTML in the source is escaped, never passed through', () => {
  const out = html('Hello <script>alert(1)</script> & <b>bye</b>\n');
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(out.includes('&amp;'));
});

test('escapeHtml covers quotes for attribute contexts', () => {
  assert.equal(escapeHtml('"a" & \'b\' <c>'),
    '&quot;a&quot; &amp; &#39;b&#39; &lt;c&gt;');
});

test('javascript: links are blocked in every disguise', () => {
  const attempts = [
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](&#106;avascript:alert(1))',
    '[x](java&#9;script:alert(1))',
    '[x](vbscript:msgbox)',
    '[x](data:text/html;base64,PHNjcmlwdD4=)',
  ];
  for (const md of attempts) {
    const out = html(md);
    assert.ok(out.includes('href="#"'), md + ' -> ' + out);
    assert.ok(!/href="[^"]*(javascript|vbscript|data:)/i.test(out), out);
  }
});

test('safe links survive: web, mail, relative, fragment', () => {
  assert.ok(html('[a](https://example.com)').includes('href="https://example.com"'));
  assert.ok(html('[a](mailto:jo@example.com)').includes('href="mailto:jo@example.com"'));
  assert.ok(html('[a](../docs/page.md)').includes('href="../docs/page.md"'));
  assert.ok(html('[a](#section)').includes('href="#section"'));
  assert.ok(html('[a](//cdn.example.com/x)').includes('href="//cdn.example.com/x"'));
});

test('a quote in a URL cannot break out of the attribute', () => {
  const out = html('[x](https://e.com/"onclick="alert(1))');
  assert.ok(!out.includes('"onclick="'), out);
  assert.ok(out.includes('&quot;'), out);
});

test('image alt text and titles are escaped', () => {
  const out = html('![" onerror="alert(1)](x.png)');
  assert.ok(!out.includes('onerror="alert'), out);
  assert.ok(out.includes('&quot;'), out);
  const titled = html('[a](b.html "say \\"hi\\"")');
  assert.ok(!titled.includes('title="say "hi""'), titled);
});

test('data images are allowed, data documents are not', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(sanitizeUrl(png, { isImage: true }), png);
  assert.equal(sanitizeUrl(png), '#');
  assert.equal(sanitizeUrl('data:text/html,<script>', { isImage: true }), '#');
  assert.equal(sanitizeHref('file:///etc/passwd'), '#');
  assert.equal(sanitizeHref(''), '#');
  assert.equal(sanitizeHref(null), '#');
});

test('code blocks escape markup and carry a language class', () => {
  const out = html('§§§html\n<b>&amp;</b>\n§§§\n');
  assert.equal(out,
    '<pre><code class="language-html">&lt;b&gt;&amp;amp;&lt;/b&gt;\n</code></pre>');
});

test('a bogus language tag cannot inject attributes', () => {
  const ast = { type: 'document', children: [
    { type: 'code', lang: 'x" onclick="evil', value: 'y' },
  ] };
  const out = renderHtml(ast);
  assert.ok(!out.includes('onclick'), out);
  assert.ok(!out.includes('class='), out);
});

test('lists render nested items, start numbers and checkboxes', () => {
  const out = html('3. three\n4. four\n');
  assert.ok(out.startsWith('<ol start="3">'), out);
  const tasks = html('- [x] done\n- [ ] pending\n');
  assert.ok(tasks.includes('<input type="checkbox" disabled checked> done'));
  assert.ok(tasks.includes('<input type="checkbox" disabled> pending'));
  const nested = html('- a\n  - b\n');
  assert.equal((nested.match(/<ul>/g) || []).length, 2);
  assert.ok(nested.includes('<li>b</li>'));
});

test('blockquote, rule and table render structurally', () => {
  assert.equal(html('> hi\n'), '<blockquote>\n<p>hi</p>\n</blockquote>');
  assert.equal(html('---\n'), '<hr>');
  const table = html('| A | B |\n|:--|--:|\n| 1 | 2 |\n');
  assert.ok(table.includes('<th align="left">A</th>'), table);
  assert.ok(table.includes('<td align="right">2</td>'), table);
  assert.ok(table.includes('<tbody>'), table);
});

test('hard line breaks become br elements', () => {
  const out = html('first  \nsecond\n');
  assert.ok(out.includes('first<br>second'), out);
});

test('renderBlock handles a lone node and rejects junk', () => {
  assert.equal(renderBlock({ type: 'hr' }), '<hr>');
  assert.throws(() => renderHtml(null), TypeError);
});

test('cli parseArgs understands flags and rejects bad usage', () => {
  assert.deepEqual(parseArgs(['--full', 'a.md']),
    { file: 'a.md', full: true, title: null, help: false, version: false });
  assert.equal(parseArgs(['--title=Hi there']).title, 'Hi there');
  assert.equal(parseArgs(['-']).file, '-');
  assert.throws(() => parseArgs(['--nope']), /unknown option/);
  assert.throws(() => parseArgs(['a.md', 'b.md']), /at most one file/);
  assert.throws(() => parseArgs(['--title']), /needs a value/);
});

test('cli convert wraps a full document with the heading as title', () => {
  const out = convert('# My <Title>\n\nbody\n', { full: true });
  assert.ok(out.startsWith('<!doctype html>'));
  assert.ok(out.includes('<title>My &lt;Title&gt;</title>'));
  assert.ok(out.includes('<h1>My &lt;Title&gt;</h1>'));
});

test('cli main reads stdin, prints help, and reports missing files', async () => {
  let printed = '';
  const stdout = { write: (s) => { printed += s; } };
  let errors = '';
  const stderr = { write: (s) => { errors += s; } };
  const code = await main([], { stdout, stderr, stdinText: '# From stdin\n' });
  assert.equal(code, 0);
  assert.equal(printed, '<h1>From stdin</h1>\n');

  printed = '';
  assert.equal(await main(['--help'], { stdout, stderr }), 0);
  assert.ok(printed.includes('Usage:'));
  assert.ok(usage().includes('--full'));

  const missing = await main(['nope.md'], {
    stdout,
    stderr,
    readFile: async () => { throw new Error('ENOENT'); },
  });
  assert.equal(missing, 1);
  assert.ok(errors.includes('cannot read nope.md'));

  assert.equal(await main(['--bogus'], { stdout, stderr }), 2);
});
`,
  'README.md': String.raw`# md2html — a tiny Markdown parser

A complete, dependency-free Markdown parser for Node.js (ES modules,
Node 18+). It tokenizes, builds an AST, and renders safe HTML. Raw HTML
in the source is always escaped, and dangerous link schemes such as
§javascript:§ are blocked, so the output is safe to embed in a page.

## Layout

| File | What it does |
|------|--------------|
| §src/lexer.mjs§ | §tokenizeBlocks§ and §tokenizeInline§ |
| §src/parser.mjs§ | §parse(markdown)§ returning a document AST |
| §src/render.mjs§ | §renderHtml(ast)§, §escapeHtml§, §sanitizeUrl§ |
| §src/cli.mjs§ | command-line converter |
| §test/§ | §node:test§ suites for each layer |

## Command-line usage

Convert a file to HTML on stdout:

§§§sh
node src/cli.mjs notes.md
node src/cli.mjs notes.md > notes.html
§§§

Read Markdown from stdin when no file is given (or the file is §-§):

§§§sh
echo "# Hello" | node src/cli.mjs
cat notes.md | node src/cli.mjs -
§§§

Wrap the fragment in a complete HTML document. The title comes from
§--title§ when given, otherwise from the first heading:

§§§sh
node src/cli.mjs --full notes.md > notes.html
node src/cli.mjs --full --title "My Notes" notes.md
§§§

§--help§ prints usage; §--version§ prints the version. Unknown options
exit with status 2, unreadable files with status 1.

## Library usage

§§§js
import { parse } from './src/parser.mjs';
import { renderHtml } from './src/render.mjs';

const ast = parse('# Title\n\nHello **world**.');
console.log(ast.children[0].type); // "heading"
console.log(renderHtml(ast));
// <h1>Title</h1>
// <p>Hello <strong>world</strong>.</p>
§§§

The AST root is §{ type: 'document', children: [...] }§. Block nodes
are §heading§ (with §depth§), §paragraph§, §code§ (with §lang§ and
§value§), §blockquote§, §hr§, §list§ / §listItem§ and §table§ with
§tableCell§ children. Inline nodes are §text§, §strong§, §em§, §del§,
§code§, §link§, §image§ and §br§; containers carry §children§.

Helpers in §src/parser.mjs§: §parseInline§, §walk§ (depth-first, return
§false§ to prune), §findAll(ast, type)§, §toPlainText§ and
§firstHeadingText§. Helpers in §src/lexer.mjs§: §inlineText§,
§splitTableRow§ and §parseLinkDestination§.

## Supported syntax

Blocks:

- ATX headings §#§ to §######§, with optional closing hashes
- Setext headings underlined with §===§ or §---§
- Paragraphs (wrapped lines join; two trailing spaces make a §<br>§)
- Fenced code with §§§ or §~~~§, optional language, unclosed fences
  run to the end of input; indented code blocks (four spaces)
- Blockquotes with §>§, including nested quotes and other blocks inside
- Horizontal rules: §---§, §***§, §___§ and spaced variants
- Unordered lists (§-§, §*§, §+§) and ordered lists (§1.§ or §1)§,
  keeping a non-1 start number), nested by indentation, task items
  §- [ ]§ / §- [x]§, and indented continuation lines
- Tables with a delimiter row and left / center / right alignment;
  escaped pipes (§\|§) and pipes inside code spans stay in the cell

Inline:

- §**strong**§ / §__strong__§, §*em*§ / §_em_§, §***both***§,
  §~~strikethrough~~§ — underscores inside words (§snake_case§) are
  left alone
- Code spans with one or more backticks
- Links §[text](href "title")§ and images §![alt](src "title")§,
  angle-bracket destinations, nested brackets in the label
- Autolinks §<https://example.com>§ and §<jo@example.com>§
- Backslash escapes for punctuation, e.g. §\*not emphasis\*§

## Security

- Every text node and attribute value is HTML-escaped; source markup
  such as §<script>§ renders as visible text, never as an element.
- §sanitizeUrl§ allows §http§, §https§, §mailto§, §tel§, relative
  URLs, fragments and protocol-relative URLs. Anything else —
  §javascript:§, §vbscript:§, §data:text/html§, §file:§, unknown
  schemes — becomes §#§, including disguises padded with tabs or
  written as HTML entities (§&#106;avascript:§).
- §data:image/...;base64§ URLs are allowed for images only.
- Code-block language tags are restricted to word characters before
  they become a §class§ attribute.

## Limitations

This is a focused dialect, not full CommonMark: no reference-style
links, footnotes, definition lists, HTML blocks (escaped instead),
link titles spanning lines, or loose-list paragraph wrapping. List
nesting is indentation-based ("nested-ish"): indent a sublist by at
least two spaces under its parent item.

## Development

§§§sh
npm test        # node --test, no dependencies to install
§§§

Requires Node 18 or newer for the built-in test runner. There is no
build step and nothing to install.
`,
};

export function parserFiles() {
  const out = {};
  for (const [path, content] of Object.entries(FILES)) {
    out[path] = content.split(PLACEHOLDER).join(BACKTICK);
  }
  return out;
}

export default parserFiles;
