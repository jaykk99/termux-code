// kinds-expression.mjs - deterministic generators for expression-language
// module kinds in the generalized swarm. Each generator takes a ctx of
// { pascal, camel, name, kind, features, importPath, domain } and returns
// { code, test } strings: a self-contained Node ESM module (no external
// deps, no fs, no network) plus a node:test file that passes against it.
//
// Generated modules export exactly three names:
//   class <pascal>, function create<pascal>(options),
//   const <camel>Info = { name, kind, domain, features }
// The module name and domain are baked into strings and error messages so
// modules generated for different domains differ in more than identifiers.

function header(ctx, blurb) {
  return [
    '// ' + ctx.name + ' (' + ctx.kind + ') for ' + ctx.domain + '.',
    '// ' + blurb,
    '// Features: ' + (ctx.features.length ? ctx.features.join(', ') : 'core'),
    '// Self-contained Node ESM. No external dependencies.',
    '',
  ].join('\n');
}

function infoBlock(ctx) {
  return [
    'const MODULE_NAME = ' + JSON.stringify(ctx.name) + ';',
    'const MODULE_DOMAIN = ' + JSON.stringify(ctx.domain) + ';',
    'const MODULE_KIND = ' + JSON.stringify(ctx.kind) + ';',
    '',
    'export const ' + ctx.camel + 'Info = {',
    '  name: MODULE_NAME,',
    '  kind: MODULE_KIND,',
    '  domain: MODULE_DOMAIN,',
    '  features: ' + JSON.stringify(ctx.features) + ',',
    '};',
    '',
  ].join('\n');
}

function testFile(ctx, body) {
  return (
    "import test from 'node:test';\n" +
    "import assert from 'node:assert/strict';\n" +
    'import { create' + ctx.pascal + ', ' + ctx.pascal + ', ' + ctx.camel +
    "Info } from '" + ctx.importPath + "';\n\n" +
    body
  );
}

function lexerKind(ctx) {
  const code =
    header(ctx, 'Tokenizer for expressions, formulas, and small scripts.') +
    infoBlock(ctx) +
    String.raw`const KEYWORDS = new Set([
  'let', 'if', 'else', 'while', 'fn', 'return', 'true', 'false', 'null',
  'for', 'break', 'continue',
]);
const MULTI_OPERATORS = [
  '===', '!==', '...', '==', '!=', '<=', '>=', '&&', '||', '**',
  '++', '--', '+=', '-=', '*=', '/=', '%=', '=>',
];
const SINGLE_OPERATORS = '+-*/%<>=!&|^~?:.;';
const PUNCTUATION = '()[]{},';
const CELL_PATTERN = /^[A-Za-z]{1,3}[0-9]+$/;

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function isAlpha(ch) {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_' ||
    ch === '$'
  );
}

function isAlnum(ch) {
  return isAlpha(ch) || isDigit(ch);
}

function isHexDigit(ch) {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function lexError(message, line, column, index) {
  const err = new Error(
    MODULE_NAME + ' (' + MODULE_DOMAIN + '): ' + message +
      ' at line ' + line + ', column ' + column + ' (index ' + index + ')',
  );
  err.line = line;
  err.column = column;
  err.index = index;
  return err;
}

function escapeValue(esc) {
  switch (esc) {
    case 'n': return '\n';
    case 't': return '\t';
    case 'r': return '\r';
    case 'b': return '\b';
    case 'f': return '\f';
    case '0': return '\0';
    case '\\': return '\\';
    case "'": return "'";
    case '"': return '"';
    default: return esc;
  }
}

// Scan input into tokens shaped { type, value, start, end, line, column }.
// Types: number, string, identifier, keyword, cell, range, operator,
// punctuation, eof. Cell refs look like A1 or AB12; a range is A1:B9.
// Line comments (//) and block comments (/* */) are skipped. Any other
// unexpected character throws an Error carrying line, column, and index.
function scanTokens(input) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let column = 1;

  function peek(offset) {
    return input[i + (offset || 0)];
  }

  function advance() {
    const ch = input[i];
    i += 1;
    if (ch === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    return ch;
  }

  function push(type, value, start, startLine, startColumn, extra) {
    const token = {
      type: type,
      value: value,
      start: start,
      end: i,
      line: startLine,
      column: startColumn,
    };
    if (extra) Object.assign(token, extra);
    tokens.push(token);
  }

  while (i < input.length) {
    const ch = peek();
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }
    const start = i;
    const startLine = line;
    const startColumn = column;

    if (ch === '/' && peek(1) === '/') {
      while (i < input.length && peek() !== '\n') advance();
      continue;
    }
    if (ch === '/' && peek(1) === '*') {
      advance();
      advance();
      let closed = false;
      while (i < input.length) {
        if (peek() === '*' && peek(1) === '/') {
          advance();
          advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        throw lexError('Unterminated block comment', startLine, startColumn, start);
      }
      continue;
    }

    if (isDigit(ch) || (ch === '.' && isDigit(peek(1)))) {
      let text = '';
      let dotSeen = false;
      while (i < input.length && (isDigit(peek()) || peek() === '.')) {
        if (peek() === '.') {
          if (dotSeen) break;
          dotSeen = true;
        }
        text += advance();
      }
      if (peek() === 'e' || peek() === 'E') {
        let j = i + 1;
        if (input[j] === '+' || input[j] === '-') j += 1;
        if (isDigit(input[j])) {
          text += advance();
          if (peek() === '+' || peek() === '-') text += advance();
          while (isDigit(peek())) text += advance();
        }
      }
      if (isAlpha(peek())) {
        throw lexError(
          'Invalid number ' + JSON.stringify(text + peek()),
          startLine, startColumn, start,
        );
      }
      push('number', Number(text), start, startLine, startColumn, { raw: text });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = advance();
      let value = '';
      let closed = false;
      while (i < input.length) {
        const c = peek();
        if (c === quote) {
          advance();
          closed = true;
          break;
        }
        if (c === '\n') break;
        if (c === '\\') {
          advance();
          if (i >= input.length) break;
          const esc = advance();
          if (esc === 'u') {
            let hex = '';
            while (hex.length < 4 && isHexDigit(peek())) hex += advance();
            if (hex.length !== 4) {
              throw lexError('Invalid unicode escape', startLine, startColumn, start);
            }
            value += String.fromCharCode(parseInt(hex, 16));
          } else {
            value += escapeValue(esc);
          }
        } else {
          value += advance();
        }
      }
      if (!closed) {
        throw lexError('Unterminated string', startLine, startColumn, start);
      }
      push('string', value, start, startLine, startColumn);
      continue;
    }

    if (isAlpha(ch)) {
      let word = '';
      while (i < input.length && isAlnum(peek())) word += advance();
      if (KEYWORDS.has(word)) {
        push('keyword', word, start, startLine, startColumn);
        continue;
      }
      if (CELL_PATTERN.test(word) && peek() === ':') {
        let j = i + 1;
        let tail = '';
        while (j < input.length && isAlnum(input[j])) {
          tail += input[j];
          j += 1;
        }
        if (CELL_PATTERN.test(tail)) {
          advance();
          let tailWord = '';
          while (i < input.length && isAlnum(peek())) tailWord += advance();
          push('range', word + ':' + tailWord, start, startLine, startColumn, {
            from: word,
            to: tailWord,
          });
          continue;
        }
      }
      if (CELL_PATTERN.test(word)) {
        push('cell', word, start, startLine, startColumn);
        continue;
      }
      push('identifier', word, start, startLine, startColumn);
      continue;
    }

    let matched = null;
    for (const op of MULTI_OPERATORS) {
      if (input.startsWith(op, i)) {
        matched = op;
        break;
      }
    }
    if (matched) {
      for (let k = 0; k < matched.length; k += 1) advance();
      push('operator', matched, start, startLine, startColumn);
      continue;
    }
    if (PUNCTUATION.includes(ch)) {
      advance();
      push('punctuation', ch, start, startLine, startColumn);
      continue;
    }
    if (SINGLE_OPERATORS.includes(ch)) {
      advance();
      push('operator', ch, start, startLine, startColumn);
      continue;
    }
    throw lexError(
      'Unexpected character ' + JSON.stringify(ch), line, column, i,
    );
  }

  tokens.push({
    type: 'eof', value: null, start: i, end: i, line: line, column: column,
  });
  return tokens;
}

export class ${ctx.pascal} {
  constructor(options = {}) {
    this.options = options;
    this.name = MODULE_NAME;
    this.domain = MODULE_DOMAIN;
    this.kind = MODULE_KIND;
    this.lastTokens = [];
  }

  tokenize(input) {
    if (typeof input !== 'string') {
      throw new TypeError(
        MODULE_NAME + ': tokenize expects a string, got ' + typeof input,
      );
    }
    const tokens = scanTokens(input);
    this.lastTokens = tokens;
    return tokens;
  }

  // Accepts source text or a token array from tokenize(). The trailing
  // eof token is excluded from the counts.
  stats(input) {
    const tokens = typeof input === 'string' ? this.tokenize(input) : input;
    if (!Array.isArray(tokens)) {
      throw new TypeError(MODULE_NAME + ': stats expects a string or tokens');
    }
    const byType = {};
    let lines = 1;
    let total = 0;
    for (const token of tokens) {
      if (token.line > lines) lines = token.line;
      if (token.type === 'eof') continue;
      total += 1;
      byType[token.type] = (byType[token.type] || 0) + 1;
    }
    return {
      total: total,
      byType: byType,
      lines: lines,
      keywords: byType.keyword || 0,
      identifiers: byType.identifier || 0,
      cells: byType.cell || 0,
      ranges: byType.range || 0,
      numbers: byType.number || 0,
      strings: byType.string || 0,
    };
  }

  isKeyword(word) {
    return KEYWORDS.has(word);
  }

  keywords() {
    return Array.from(KEYWORDS).sort();
  }

  describe() {
    return (
      MODULE_NAME + ' is a ' + MODULE_KIND + ' for ' + MODULE_DOMAIN +
      ' with features: ' +
      (${ctx.camel}Info.features.join(', ') || 'core')
    );
  }
}

export function create${ctx.pascal}(options = {}) {
  return new ${ctx.pascal}(options);
}
`;

  const test = testFile(ctx, String.raw`test('tokenizes identifiers, operators, and numbers with positions', () => {
  const lexer = create${ctx.pascal}();
  const tokens = lexer.tokenize('total + 42.5');
  assert.equal(tokens[0].type, 'identifier');
  assert.equal(tokens[0].value, 'total');
  assert.equal(tokens[0].start, 0);
  assert.equal(tokens[0].end, 5);
  assert.equal(tokens[0].line, 1);
  assert.equal(tokens[0].column, 1);
  assert.deepEqual(
    { type: tokens[1].type, value: tokens[1].value },
    { type: 'operator', value: '+' },
  );
  assert.equal(tokens[2].type, 'number');
  assert.equal(tokens[2].value, 42.5);
  assert.equal(tokens[2].column, 9);
  assert.equal(tokens[3].type, 'eof');
});

test('recognizes keywords and decodes string escapes', () => {
  const lexer = create${ctx.pascal}();
  const tokens = lexer.tokenize('let label = "a\\nb"');
  assert.deepEqual(
    tokens.slice(0, 4).map((t) => t.type + ':' + String(t.value)),
    ['keyword:let', 'identifier:label', 'operator:=', 'string:a\nb'],
  );
  for (const word of ['if', 'while', 'fn', 'return', 'true', 'false', 'null']) {
    assert.equal(lexer.isKeyword(word), true, word);
    assert.equal(lexer.tokenize(word)[0].type, 'keyword', word);
  }
  assert.equal(lexer.isKeyword('total'), false);
  assert.ok(lexer.keywords().includes('let'));
});

test('tokenizes cell refs and ranges', () => {
  const lexer = create${ctx.pascal}();
  const tokens = lexer.tokenize('SUM(A1:B9) + C3');
  const range = tokens.find((t) => t.type === 'range');
  assert.equal(range.value, 'A1:B9');
  assert.equal(range.from, 'A1');
  assert.equal(range.to, 'B9');
  const cell = tokens.find((t) => t.type === 'cell');
  assert.equal(cell.value, 'C3');
  assert.equal(tokens[0].type, 'identifier');
  assert.equal(tokens[0].value, 'SUM');
});

test('tokenizes parens, commas, and multi-character operators', () => {
  const lexer = create${ctx.pascal}();
  const tokens = lexer.tokenize('max(a, b) >= 10 && c != 3');
  const values = tokens.filter((t) => t.type !== 'eof').map((t) => t.value);
  assert.deepEqual(values, ['max', '(', 'a', ',', 'b', ')', '>=', 10, '&&', 'c', '!=', 3]);
  const paren = tokens.find((t) => t.value === '(');
  assert.equal(paren.type, 'punctuation');
});

test('tracks line and column across lines and skips comments', () => {
  const lexer = create${ctx.pascal}();
  const tokens = lexer.tokenize('let x = 1; // set x\n/* block */ x + 2');
  const secondX = tokens.filter((t) => t.value === 'x')[1];
  assert.equal(secondX.line, 2);
  assert.equal(secondX.column, 13);
  assert.equal(tokens.some((t) => t.value === 'set'), false);
  assert.equal(tokens.some((t) => t.value === 'block'), false);
});

test('throws with position on a bad character', () => {
  const lexer = create${ctx.pascal}();
  assert.throws(
    () => lexer.tokenize('ok @ nope'),
    (err) => {
      assert.match(err.message, /Unexpected character "@"/);
      assert.match(err.message, /line 1, column 4/);
      assert.equal(err.line, 1);
      assert.equal(err.column, 4);
      assert.equal(err.index, 3);
      return true;
    },
  );
  assert.throws(() => lexer.tokenize('"unterminated'), /Unterminated string/);
  assert.throws(() => lexer.tokenize(42), TypeError);
});

test('stats counts tokens by type and info is exported', () => {
  const lexer = new ${ctx.pascal}();
  const stats = lexer.stats('let total = A1 + 2');
  assert.equal(stats.total, 6);
  assert.equal(stats.keywords, 1);
  assert.equal(stats.identifiers, 1);
  assert.equal(stats.cells, 1);
  assert.equal(stats.numbers, 1);
  assert.equal(stats.lines, 1);
  assert.equal(${ctx.camel}Info.name, ${JSON.stringify(ctx.name)});
  assert.equal(${ctx.camel}Info.kind, ${JSON.stringify(ctx.kind)});
  assert.ok(lexer.describe().includes(${JSON.stringify(ctx.domain)}));
});
`);

  return { code, test };
}

function parserKind(ctx) {
  const code =
    header(ctx, 'Recursive-descent parser producing a plain-object AST.') +
    infoBlock(ctx) +
    String.raw`const KEYWORDS = new Set([
  'let', 'if', 'else', 'while', 'fn', 'return', 'true', 'false', 'null',
]);
const MULTI_OPERATORS = [
  '===', '!==', '==', '!=', '<=', '>=', '&&', '||', '**',
  '+=', '-=', '*=', '/=', '%=',
];
const SINGLE_OPERATORS = '+-*/%<>=!?:.;';
const PUNCTUATION = '()[]{},';
const ASSIGNMENT_OPERATORS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function isAlpha(ch) {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_' ||
    ch === '$'
  );
}

function parseError(message, token) {
  const line = token ? token.line : 1;
  const column = token ? token.column : 1;
  const err = new Error(
    MODULE_NAME + ' (' + MODULE_DOMAIN + '): ' + message +
      ' at line ' + line + ', column ' + column,
  );
  err.line = line;
  err.column = column;
  return err;
}

// Minimal self-contained tokenizer: numbers, strings, identifiers
// (cell refs like A1 lex as identifiers), keywords, operators, and
// punctuation, each with line and column for error reporting.
function tokenizeForParser(input) {
  const tokens = [];
  let i = 0;
  let line = 1;
  let column = 1;

  function peek(offset) {
    return input[i + (offset || 0)];
  }

  function advance() {
    const ch = input[i];
    i += 1;
    if (ch === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    return ch;
  }

  function push(type, value, startLine, startColumn) {
    tokens.push({ type: type, value: value, line: startLine, column: startColumn });
  }

  while (i < input.length) {
    const ch = peek();
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }
    const startLine = line;
    const startColumn = column;
    if (ch === '/' && peek(1) === '/') {
      while (i < input.length && peek() !== '\n') advance();
      continue;
    }
    if (isDigit(ch) || (ch === '.' && isDigit(peek(1)))) {
      let text = '';
      let dotSeen = false;
      while (i < input.length && (isDigit(peek()) || peek() === '.')) {
        if (peek() === '.') {
          if (dotSeen) break;
          dotSeen = true;
        }
        text += advance();
      }
      if (peek() === 'e' || peek() === 'E') {
        let j = i + 1;
        if (input[j] === '+' || input[j] === '-') j += 1;
        if (isDigit(input[j])) {
          text += advance();
          if (peek() === '+' || peek() === '-') text += advance();
          while (isDigit(peek())) text += advance();
        }
      }
      push('number', Number(text), startLine, startColumn);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = advance();
      let value = '';
      let closed = false;
      while (i < input.length) {
        const c = peek();
        if (c === quote) {
          advance();
          closed = true;
          break;
        }
        if (c === '\n') break;
        if (c === '\\') {
          advance();
          const esc = advance();
          if (esc === 'n') value += '\n';
          else if (esc === 't') value += '\t';
          else if (esc === 'r') value += '\r';
          else value += esc;
        } else {
          value += advance();
        }
      }
      if (!closed) {
        throw parseError('Unterminated string', { line: startLine, column: startColumn });
      }
      push('string', value, startLine, startColumn);
      continue;
    }
    if (isAlpha(ch)) {
      let word = '';
      while (i < input.length && (isAlpha(peek()) || isDigit(peek()))) {
        word += advance();
      }
      push(KEYWORDS.has(word) ? 'keyword' : 'identifier', word, startLine, startColumn);
      continue;
    }
    let matched = null;
    for (const op of MULTI_OPERATORS) {
      if (input.startsWith(op, i)) {
        matched = op;
        break;
      }
    }
    if (matched) {
      for (let k = 0; k < matched.length; k += 1) advance();
      push('operator', matched, startLine, startColumn);
      continue;
    }
    if (PUNCTUATION.includes(ch)) {
      advance();
      push('punctuation', ch, startLine, startColumn);
      continue;
    }
    if (SINGLE_OPERATORS.includes(ch)) {
      advance();
      push('operator', ch, startLine, startColumn);
      continue;
    }
    throw parseError(
      'Unexpected character ' + JSON.stringify(ch),
      { line: line, column: column },
    );
  }
  tokens.push({ type: 'eof', value: null, line: line, column: column });
  return tokens;
}

// Grammar, loosest to tightest binding:
//   assignment (=, +=, ...; right associative, identifier/member/index)
//   or (||) -> and (&&) -> equality (==, !=, ===, !==)
//   -> comparison (<, <=, >, >=) -> additive (+, -)
//   -> multiplicative (*, /, %) -> power (**; right associative)
//   -> unary (-, !, +) -> postfix call/member/index -> primary
// Statements: let, if/else, while, return, fn declarations, blocks,
// and expression statements. Semicolons are optional terminators.
class DescentParser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek() {
    return this.tokens[this.pos];
  }

  advance() {
    const token = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return token;
  }

  check(value) {
    const token = this.peek();
    return token.value === value &&
      (token.type === 'operator' || token.type === 'punctuation' ||
        token.type === 'keyword');
  }

  match(value) {
    if (!this.check(value)) return false;
    this.advance();
    return true;
  }

  expect(value) {
    if (!this.check(value)) {
      throw parseError(
        'Expected ' + JSON.stringify(value) + ' but found ' +
          JSON.stringify(this.peek().value),
        this.peek(),
      );
    }
    return this.advance();
  }

  expectIdentifier(what) {
    const token = this.peek();
    if (token.type !== 'identifier') {
      throw parseError(
        'Expected ' + what + ' but found ' + JSON.stringify(token.value), token,
      );
    }
    return this.advance().value;
  }

  parseProgram() {
    const body = [];
    while (this.peek().type !== 'eof') {
      body.push(this.parseStatement());
    }
    return { type: 'Program', body: body };
  }

  parseBlock() {
    this.expect('{');
    const body = [];
    while (!this.check('}')) {
      if (this.peek().type === 'eof') {
        throw parseError('Unterminated block, expected "}"', this.peek());
      }
      body.push(this.parseStatement());
    }
    this.expect('}');
    return { type: 'BlockStatement', body: body };
  }

  parseStatement() {
    const token = this.peek();
    if (this.check('{')) return this.parseBlock();
    if (token.type === 'keyword') {
      if (token.value === 'let') return this.parseLet();
      if (token.value === 'if') return this.parseIf();
      if (token.value === 'while') return this.parseWhile();
      if (token.value === 'return') return this.parseReturn();
      if (token.value === 'fn') return this.parseFunctionDeclaration();
    }
    const expression = this.parseExpression();
    this.match(';');
    return { type: 'ExpressionStatement', expression: expression };
  }

  parseLet() {
    this.expect('let');
    const name = this.expectIdentifier('a variable name after let');
    let init = null;
    if (this.match('=')) init = this.parseExpression();
    this.match(';');
    return { type: 'VariableDeclaration', name: name, init: init };
  }

  parseIf() {
    this.expect('if');
    this.expect('(');
    const test = this.parseExpression();
    this.expect(')');
    const consequent = this.parseStatement();
    let alternate = null;
    if (this.match('else')) alternate = this.parseStatement();
    return {
      type: 'IfStatement', test: test,
      consequent: consequent, alternate: alternate,
    };
  }

  parseWhile() {
    this.expect('while');
    this.expect('(');
    const test = this.parseExpression();
    this.expect(')');
    const body = this.parseStatement();
    return { type: 'WhileStatement', test: test, body: body };
  }

  parseReturn() {
    this.expect('return');
    let argument = null;
    if (!this.check(';') && !this.check('}') && this.peek().type !== 'eof') {
      argument = this.parseExpression();
    }
    this.match(';');
    return { type: 'ReturnStatement', argument: argument };
  }

  parseFunctionDeclaration() {
    this.expect('fn');
    const name = this.expectIdentifier('a function name after fn');
    this.expect('(');
    const params = [];
    if (!this.check(')')) {
      params.push(this.expectIdentifier('a parameter name'));
      while (this.match(',')) {
        params.push(this.expectIdentifier('a parameter name'));
      }
    }
    this.expect(')');
    const body = this.parseBlock();
    return {
      type: 'FunctionDeclaration', name: name, params: params, body: body,
    };
  }

  parseExpression() {
    return this.parseAssignment();
  }

  parseAssignment() {
    const left = this.parseOr();
    const token = this.peek();
    if (token.type === 'operator' && ASSIGNMENT_OPERATORS.has(token.value)) {
      if (
        left.type !== 'Identifier' &&
        left.type !== 'MemberExpression' &&
        left.type !== 'IndexExpression'
      ) {
        throw parseError('Invalid assignment target', token);
      }
      this.advance();
      const right = this.parseAssignment();
      return {
        type: 'AssignmentExpression', operator: token.value,
        left: left, right: right,
      };
    }
    return left;
  }

  parseBinary(parseOperand, operators, nodeType) {
    let left = parseOperand();
    while (
      this.peek().type === 'operator' && operators.includes(this.peek().value)
    ) {
      const operator = this.advance().value;
      const right = parseOperand();
      left = { type: nodeType, operator: operator, left: left, right: right };
    }
    return left;
  }

  parseOr() {
    return this.parseBinary(() => this.parseAnd(), ['||'], 'LogicalExpression');
  }

  parseAnd() {
    return this.parseBinary(
      () => this.parseEquality(), ['&&'], 'LogicalExpression',
    );
  }

  parseEquality() {
    return this.parseBinary(
      () => this.parseComparison(),
      ['==', '!=', '===', '!=='],
      'BinaryExpression',
    );
  }

  parseComparison() {
    return this.parseBinary(
      () => this.parseAdditive(),
      ['<', '<=', '>', '>='],
      'BinaryExpression',
    );
  }

  parseAdditive() {
    return this.parseBinary(
      () => this.parseMultiplicative(), ['+', '-'], 'BinaryExpression',
    );
  }

  parseMultiplicative() {
    return this.parseBinary(
      () => this.parsePower(), ['*', '/', '%'], 'BinaryExpression',
    );
  }

  parsePower() {
    const left = this.parseUnary();
    if (this.check('**')) {
      this.advance();
      const right = this.parsePower();
      return {
        type: 'BinaryExpression', operator: '**', left: left, right: right,
      };
    }
    return left;
  }

  parseUnary() {
    const token = this.peek();
    if (
      token.type === 'operator' &&
      (token.value === '-' || token.value === '!' || token.value === '+')
    ) {
      this.advance();
      return {
        type: 'UnaryExpression', operator: token.value,
        argument: this.parseUnary(),
      };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let node = this.parsePrimary();
    for (;;) {
      if (this.match('(')) {
        const args = [];
        if (!this.check(')')) {
          args.push(this.parseExpression());
          while (this.match(',')) args.push(this.parseExpression());
        }
        this.expect(')');
        node = { type: 'CallExpression', callee: node, arguments: args };
      } else if (this.match('.')) {
        const property = this.expectIdentifier('a property name after "."');
        node = {
          type: 'MemberExpression', object: node,
          property: property, computed: false,
        };
      } else if (this.match('[')) {
        const index = this.parseExpression();
        this.expect(']');
        node = { type: 'IndexExpression', object: node, index: index };
      } else {
        return node;
      }
    }
  }

  parsePrimary() {
    const token = this.peek();
    if (token.type === 'number' || token.type === 'string') {
      this.advance();
      return { type: 'Literal', value: token.value };
    }
    if (token.type === 'keyword') {
      if (token.value === 'true' || token.value === 'false') {
        this.advance();
        return { type: 'Literal', value: token.value === 'true' };
      }
      if (token.value === 'null') {
        this.advance();
        return { type: 'Literal', value: null };
      }
    }
    if (token.type === 'identifier') {
      this.advance();
      return { type: 'Identifier', name: token.value };
    }
    if (this.match('(')) {
      const inner = this.parseExpression();
      this.expect(')');
      return inner;
    }
    if (this.match('[')) {
      const elements = [];
      if (!this.check(']')) {
        elements.push(this.parseExpression());
        while (this.match(',')) elements.push(this.parseExpression());
      }
      this.expect(']');
      return { type: 'ArrayExpression', elements: elements };
    }
    if (this.match('{')) {
      const properties = [];
      if (!this.check('}')) {
        properties.push(this.parseProperty());
        while (this.match(',')) properties.push(this.parseProperty());
      }
      this.expect('}');
      return { type: 'ObjectExpression', properties: properties };
    }
    throw parseError(
      'Unexpected token ' + JSON.stringify(token.value), token,
    );
  }

  parseProperty() {
    const token = this.peek();
    if (token.type !== 'identifier' && token.type !== 'string') {
      throw parseError('Expected a property key', token);
    }
    this.advance();
    this.expect(':');
    const value = this.parseExpression();
    return { key: token.value, value: value };
  }
}

export class ${ctx.pascal} {
  constructor(options = {}) {
    this.options = options;
    this.name = MODULE_NAME;
    this.domain = MODULE_DOMAIN;
    this.kind = MODULE_KIND;
    this.lastAst = null;
  }

  parse(input) {
    if (typeof input !== 'string') {
      throw new TypeError(
        MODULE_NAME + ': parse expects a string, got ' + typeof input,
      );
    }
    const parser = new DescentParser(tokenizeForParser(input));
    const ast = parser.parseProgram();
    this.lastAst = ast;
    return ast;
  }

  validate(input) {
    try {
      return { ok: true, ast: this.parse(input), error: null };
    } catch (err) {
      return { ok: false, ast: null, error: err.message };
    }
  }

  countNodes(node) {
    if (!node || typeof node !== 'object') return 0;
    let count = typeof node.type === 'string' ? 1 : 0;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) count += this.countNodes(item);
      } else if (value && typeof value === 'object') {
        count += this.countNodes(value);
      }
    }
    return count;
  }

  describe() {
    return (
      MODULE_NAME + ' is a ' + MODULE_KIND + ' for ' + MODULE_DOMAIN +
      ' with features: ' +
      (${ctx.camel}Info.features.join(', ') || 'core')
    );
  }
}

export function create${ctx.pascal}(options = {}) {
  return new ${ctx.pascal}(options);
}
`;

  const test = testFile(ctx, String.raw`function firstExpression(parser, source) {
  return parser.parse(source).body[0].expression;
}

test('respects arithmetic precedence', () => {
  const parser = create${ctx.pascal}();
  const expr = firstExpression(parser, '1 + 2 * 3');
  assert.equal(expr.type, 'BinaryExpression');
  assert.equal(expr.operator, '+');
  assert.equal(expr.left.value, 1);
  assert.equal(expr.right.operator, '*');
  const grouped = firstExpression(parser, '(1 + 2) * 3');
  assert.equal(grouped.operator, '*');
  assert.equal(grouped.left.operator, '+');
  const logic = firstExpression(parser, 'a || b && c == d');
  assert.equal(logic.type, 'LogicalExpression');
  assert.equal(logic.operator, '||');
  assert.equal(logic.right.operator, '&&');
  assert.equal(logic.right.right.operator, '==');
});

test('power is right associative and unary binds tightly', () => {
  const parser = create${ctx.pascal}();
  const expr = firstExpression(parser, '2 ** 3 ** 2');
  assert.equal(expr.operator, '**');
  assert.equal(expr.left.value, 2);
  assert.equal(expr.right.operator, '**');
  const unary = firstExpression(parser, '-x + !ready');
  assert.equal(unary.left.type, 'UnaryExpression');
  assert.equal(unary.left.operator, '-');
  assert.equal(unary.right.operator, '!');
});

test('parses calls, member access, and indexing', () => {
  const parser = create${ctx.pascal}();
  const expr = firstExpression(parser, 'user.scores[0] + max(a, b)');
  assert.equal(expr.left.type, 'IndexExpression');
  assert.equal(expr.left.object.type, 'MemberExpression');
  assert.equal(expr.left.object.property, 'scores');
  assert.equal(expr.left.index.value, 0);
  assert.equal(expr.right.type, 'CallExpression');
  assert.equal(expr.right.callee.name, 'max');
  assert.equal(expr.right.arguments.length, 2);
});

test('parses let, if/else, while, and return statements', () => {
  const parser = create${ctx.pascal}();
  const ast = parser.parse(
    'let total = 0; while (total < 10) { total += 1; } ' +
    'if (total == 10) { return total; } else { return 0; }',
  );
  assert.equal(ast.type, 'Program');
  assert.equal(ast.body[0].type, 'VariableDeclaration');
  assert.equal(ast.body[0].name, 'total');
  assert.equal(ast.body[0].init.value, 0);
  assert.equal(ast.body[1].type, 'WhileStatement');
  assert.equal(ast.body[1].test.operator, '<');
  assert.equal(ast.body[1].body.type, 'BlockStatement');
  assert.equal(ast.body[2].type, 'IfStatement');
  assert.equal(ast.body[2].consequent.body[0].type, 'ReturnStatement');
  assert.equal(ast.body[2].alternate.body[0].argument.value, 0);
});

test('parses assignment, compound assignment, and fn declarations', () => {
  const parser = create${ctx.pascal}();
  const assign = firstExpression(parser, 'total += price * qty');
  assert.equal(assign.type, 'AssignmentExpression');
  assert.equal(assign.operator, '+=');
  assert.equal(assign.left.name, 'total');
  assert.equal(assign.right.operator, '*');
  const ast = parser.parse('fn add(a, b) { return a + b; }');
  assert.equal(ast.body[0].type, 'FunctionDeclaration');
  assert.equal(ast.body[0].name, 'add');
  assert.deepEqual(ast.body[0].params, ['a', 'b']);
  assert.equal(ast.body[0].body.body[0].type, 'ReturnStatement');
});

test('parses literals, arrays, and objects', () => {
  const parser = create${ctx.pascal}();
  const decl = parser.parse('let x = [1, "two", true, null];').body[0];
  assert.equal(decl.name, 'x');
  assert.deepEqual(
    decl.init.elements.map((el) => el.value),
    [1, 'two', true, null],
  );
  const ast = parser.parse('let config = { retries: 3, label: "fast" };');
  const init = ast.body[0].init;
  assert.equal(init.type, 'ObjectExpression');
  assert.equal(init.properties[0].key, 'retries');
  assert.equal(init.properties[1].value.value, 'fast');
  const list = parser.parse('let xs = [1, 2, 3];').body[0].init;
  assert.equal(list.type, 'ArrayExpression');
  assert.equal(list.elements.length, 3);
});

test('throws with position on malformed input and validate reports it', () => {
  const parser = create${ctx.pascal}();
  assert.throws(() => parser.parse('1 +'), /Unexpected token null at line 1/);
  assert.throws(() => parser.parse('let = 3'), /variable name after let/);
  assert.throws(() => parser.parse('if true) { }'), /Expected "\("/);
  assert.throws(() => parser.parse('1 = 2'), /Invalid assignment target/);
  const bad = parser.validate('while (');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /line 1, column/);
  const good = parser.validate('let x = 1;');
  assert.equal(good.ok, true);
  assert.ok(parser.countNodes(good.ast) >= 3);
  assert.equal(${ctx.camel}Info.kind, ${JSON.stringify(ctx.kind)});
  assert.ok(parser.describe().includes(${JSON.stringify(ctx.domain)}));
});
`);

  return { code, test };
}

function evaluatorKind(ctx) {
  const code =
    header(ctx, 'Expression evaluator for formulas and computed values.') +
    infoBlock(ctx) +
    String.raw`const CELL_PATTERN = /^[A-Za-z]{1,3}[0-9]+$/;
const MAX_RANGE_CELLS = 10000;

function evalError(message) {
  return new Error(MODULE_NAME + ' (' + MODULE_DOMAIN + '): ' + message);
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function isAlpha(ch) {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    ch === '_' ||
    ch === '$'
  );
}

// Mini tokenizer for expressions: numbers, strings, identifiers (cell
// refs like A1 included), operators, parens, brackets, commas, colons.
function tokenizeExpression(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    const start = i;
    if (isDigit(ch) || (ch === '.' && isDigit(input[i + 1]))) {
      let text = '';
      let dotSeen = false;
      while (i < input.length && (isDigit(input[i]) || input[i] === '.')) {
        if (input[i] === '.') {
          if (dotSeen) break;
          dotSeen = true;
        }
        text += input[i];
        i += 1;
      }
      if (input[i] === 'e' || input[i] === 'E') {
        let j = i + 1;
        if (input[j] === '+' || input[j] === '-') j += 1;
        if (isDigit(input[j])) {
          text += input[i];
          i += 1;
          if (input[i] === '+' || input[i] === '-') {
            text += input[i];
            i += 1;
          }
          while (isDigit(input[i])) {
            text += input[i];
            i += 1;
          }
        }
      }
      tokens.push({ type: 'number', value: Number(text), index: start });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let value = '';
      let closed = false;
      while (i < input.length) {
        const c = input[i];
        if (c === quote) {
          i += 1;
          closed = true;
          break;
        }
        if (c === '\\') {
          i += 1;
          const esc = input[i];
          i += 1;
          if (esc === 'n') value += '\n';
          else if (esc === 't') value += '\t';
          else if (esc === 'r') value += '\r';
          else value += esc;
        } else {
          value += c;
          i += 1;
        }
      }
      if (!closed) throw evalError('Unterminated string at index ' + start);
      tokens.push({ type: 'string', value: value, index: start });
      continue;
    }
    if (isAlpha(ch)) {
      let word = '';
      while (i < input.length && (isAlpha(input[i]) || isDigit(input[i]))) {
        word += input[i];
        i += 1;
      }
      tokens.push({ type: 'identifier', value: word, index: start });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||', '**'].includes(two)) {
      tokens.push({ type: 'operator', value: two, index: start });
      i += 2;
      continue;
    }
    if ('+-*/%<>=!?:.,()[]'.includes(ch)) {
      tokens.push({ type: 'operator', value: ch, index: start });
      i += 1;
      continue;
    }
    throw evalError(
      'Unexpected character ' + JSON.stringify(ch) + ' at index ' + start,
    );
  }
  tokens.push({ type: 'eof', value: null, index: input.length });
  return tokens;
}

// Expression grammar: ternary ?: over or/and/equality/comparison/
// additive/multiplicative/power (right associative)/unary/postfix.
// A cell range like A1:B9 parses to a RangeExpression node.
class ExprParser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek() {
    return this.tokens[this.pos];
  }

  advance() {
    const token = this.tokens[this.pos];
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return token;
  }

  check(value) {
    return this.peek().value === value && this.peek().type === 'operator';
  }

  match(value) {
    if (!this.check(value)) return false;
    this.advance();
    return true;
  }

  expect(value) {
    if (!this.check(value)) {
      throw evalError(
        'Expected ' + JSON.stringify(value) + ' but found ' +
          JSON.stringify(this.peek().value) +
          ' at index ' + this.peek().index,
      );
    }
    this.advance();
  }

  parse() {
    const node = this.parseTernary();
    if (this.peek().type !== 'eof') {
      throw evalError(
        'Unexpected token ' + JSON.stringify(this.peek().value) +
          ' at index ' + this.peek().index,
      );
    }
    return node;
  }

  parseTernary() {
    const test = this.parseOr();
    if (this.match('?')) {
      const consequent = this.parseTernary();
      this.expect(':');
      const alternate = this.parseTernary();
      return {
        type: 'ConditionalExpression', test: test,
        consequent: consequent, alternate: alternate,
      };
    }
    return test;
  }

  parseBinary(parseOperand, operators, nodeType) {
    let left = parseOperand();
    while (
      this.peek().type === 'operator' && operators.includes(this.peek().value)
    ) {
      const operator = this.advance().value;
      const right = parseOperand();
      left = { type: nodeType, operator: operator, left: left, right: right };
    }
    return left;
  }

  parseOr() {
    return this.parseBinary(() => this.parseAnd(), ['||'], 'LogicalExpression');
  }

  parseAnd() {
    return this.parseBinary(
      () => this.parseEquality(), ['&&'], 'LogicalExpression',
    );
  }

  parseEquality() {
    return this.parseBinary(
      () => this.parseComparison(), ['==', '!='], 'BinaryExpression',
    );
  }

  parseComparison() {
    return this.parseBinary(
      () => this.parseAdditive(), ['<', '<=', '>', '>='], 'BinaryExpression',
    );
  }

  parseAdditive() {
    return this.parseBinary(
      () => this.parseMultiplicative(), ['+', '-'], 'BinaryExpression',
    );
  }

  parseMultiplicative() {
    return this.parseBinary(
      () => this.parsePower(), ['*', '/', '%'], 'BinaryExpression',
    );
  }

  parsePower() {
    const left = this.parseUnary();
    if (this.match('**')) {
      return {
        type: 'BinaryExpression', operator: '**',
        left: left, right: this.parsePower(),
      };
    }
    return left;
  }

  parseUnary() {
    const token = this.peek();
    if (
      token.type === 'operator' &&
      (token.value === '-' || token.value === '!' || token.value === '+')
    ) {
      this.advance();
      return {
        type: 'UnaryExpression', operator: token.value,
        argument: this.parseUnary(),
      };
    }
    return this.parsePostfix();
  }

  parsePostfix() {
    let node = this.parsePrimary();
    for (;;) {
      if (this.match('(')) {
        const args = [];
        if (!this.check(')')) {
          args.push(this.parseTernary());
          while (this.match(',')) args.push(this.parseTernary());
        }
        this.expect(')');
        node = { type: 'CallExpression', callee: node, arguments: args };
      } else if (this.match('.')) {
        const token = this.peek();
        if (token.type !== 'identifier') {
          throw evalError(
            'Expected a property name at index ' + token.index,
          );
        }
        this.advance();
        node = {
          type: 'MemberExpression', object: node, property: token.value,
        };
      } else if (this.match('[')) {
        const index = this.parseTernary();
        this.expect(']');
        node = { type: 'IndexExpression', object: node, index: index };
      } else {
        return node;
      }
    }
  }

  parsePrimary() {
    const token = this.peek();
    if (token.type === 'number' || token.type === 'string') {
      this.advance();
      return { type: 'Literal', value: token.value };
    }
    if (token.type === 'identifier') {
      this.advance();
      if (token.value === 'true') return { type: 'Literal', value: true };
      if (token.value === 'false') return { type: 'Literal', value: false };
      if (token.value === 'null') return { type: 'Literal', value: null };
      if (CELL_PATTERN.test(token.value) && this.check(':')) {
        const save = this.pos;
        this.advance();
        const tail = this.peek();
        if (tail.type === 'identifier' && CELL_PATTERN.test(tail.value)) {
          this.advance();
          return {
            type: 'RangeExpression', from: token.value, to: tail.value,
          };
        }
        this.pos = save;
      }
      return { type: 'Identifier', name: token.value };
    }
    if (this.match('(')) {
      const inner = this.parseTernary();
      this.expect(')');
      return inner;
    }
    if (this.match('[')) {
      const elements = [];
      if (!this.check(']')) {
        elements.push(this.parseTernary());
        while (this.match(',')) elements.push(this.parseTernary());
      }
      this.expect(']');
      return { type: 'ArrayExpression', elements: elements };
    }
    throw evalError(
      'Unexpected token ' + JSON.stringify(token.value) +
        ' at index ' + token.index,
    );
  }
}

function toNumber(value, context) {
  if (typeof value === 'number') {
    if (Number.isNaN(value)) throw evalError(context + ' is NaN');
    return value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (!Number.isNaN(num)) return num;
  }
  throw evalError(
    context + ' must be a number, got ' +
      (Array.isArray(value) ? 'array' : typeof value) + ' ' +
      JSON.stringify(value),
  );
}

function truthy(value) {
  return Boolean(value);
}

function valuesEqual(left, right) {
  if (left === right) return true;
  const numeric = (v) =>
    typeof v === 'number' ||
    (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));
  if (numeric(left) && numeric(right)) {
    return Number(left) === Number(right);
  }
  return false;
}

function columnToNumber(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

function numberToColumn(n) {
  let letters = '';
  let rest = n;
  while (rest > 0) {
    const rem = (rest - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    rest = Math.floor((rest - 1) / 26);
  }
  return letters;
}

function parseCellRef(ref) {
  const match = /^([A-Za-z]+)([0-9]+)$/.exec(ref);
  if (!match) throw evalError('Invalid cell reference ' + JSON.stringify(ref));
  return { column: columnToNumber(match[1]), row: Number(match[2]) };
}

// Expand A1:B9 against env. Cells missing from env are skipped, the
// spreadsheet convention, so SUM over a sparse range still works.
function expandRange(from, to, env) {
  const a = parseCellRef(from);
  const b = parseCellRef(to);
  const colMin = Math.min(a.column, b.column);
  const colMax = Math.max(a.column, b.column);
  const rowMin = Math.min(a.row, b.row);
  const rowMax = Math.max(a.row, b.row);
  const count = (colMax - colMin + 1) * (rowMax - rowMin + 1);
  if (count > MAX_RANGE_CELLS) {
    throw evalError(
      'Range ' + from + ':' + to + ' covers ' + count +
        ' cells, over the limit of ' + MAX_RANGE_CELLS,
    );
  }
  const values = [];
  for (let row = rowMin; row <= rowMax; row += 1) {
    for (let col = colMin; col <= colMax; col += 1) {
      const key = numberToColumn(col) + row;
      if (Object.prototype.hasOwnProperty.call(env, key)) {
        values.push(env[key]);
      } else if (
        Object.prototype.hasOwnProperty.call(env, key.toLowerCase())
      ) {
        values.push(env[key.toLowerCase()]);
      }
    }
  }
  return values;
}

function lookupVariable(name, env) {
  if (Object.prototype.hasOwnProperty.call(env, name)) return env[name];
  if (CELL_PATTERN.test(name)) {
    const upper = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(env, upper)) return env[upper];
    const lower = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(env, lower)) return env[lower];
  }
  throw evalError('Unknown variable ' + JSON.stringify(name));
}

function flattenNumbers(values, fnName) {
  const numbers = [];
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else if (value !== null && value !== undefined && value !== '') {
      numbers.push(toNumber(value, fnName + ' argument'));
    }
  };
  for (const value of values) walk(value);
  return numbers;
}

const AGGREGATES = {
  SUM: (nums) => nums.reduce((acc, n) => acc + n, 0),
  AVERAGE: (nums) => {
    if (nums.length === 0) throw evalError('AVERAGE of no values');
    return nums.reduce((acc, n) => acc + n, 0) / nums.length;
  },
  MIN: (nums) => {
    if (nums.length === 0) throw evalError('MIN of no values');
    return Math.min.apply(null, nums);
  },
  MAX: (nums) => {
    if (nums.length === 0) throw evalError('MAX of no values');
    return Math.max.apply(null, nums);
  },
  COUNT: (nums) => nums.length,
};

const BUILTIN_NAMES = Object.keys(AGGREGATES).concat(['ABS', 'ROUND']);

function evaluateNode(node, env, customFunctions) {
  if (!node || typeof node.type !== 'string') {
    throw evalError('Invalid expression node ' + JSON.stringify(node));
  }
  switch (node.type) {
    case 'Literal':
      return node.value;
    case 'Identifier':
      return lookupVariable(node.name, env);
    case 'ArrayExpression':
      return node.elements.map((el) => evaluateNode(el, env, customFunctions));
    case 'RangeExpression':
      return expandRange(node.from, node.to, env);
    case 'ConditionalExpression':
      return truthy(evaluateNode(node.test, env, customFunctions))
        ? evaluateNode(node.consequent, env, customFunctions)
        : evaluateNode(node.alternate, env, customFunctions);
    case 'UnaryExpression': {
      const value = evaluateNode(node.argument, env, customFunctions);
      if (node.operator === '!') return !truthy(value);
      if (node.operator === '-') return -toNumber(value, 'Unary - operand');
      if (node.operator === '+') return toNumber(value, 'Unary + operand');
      throw evalError('Unknown unary operator ' + JSON.stringify(node.operator));
    }
    case 'LogicalExpression': {
      const left = evaluateNode(node.left, env, customFunctions);
      if (node.operator === '&&') {
        return truthy(left)
          ? truthy(evaluateNode(node.right, env, customFunctions))
          : false;
      }
      if (node.operator === '||') {
        return truthy(left)
          ? true
          : truthy(evaluateNode(node.right, env, customFunctions));
      }
      throw evalError(
        'Unknown logical operator ' + JSON.stringify(node.operator),
      );
    }
    case 'BinaryExpression':
      return evaluateBinary(node, env, customFunctions);
    case 'MemberExpression': {
      const object = evaluateNode(node.object, env, customFunctions);
      const property =
        typeof node.property === 'string'
          ? node.property
          : node.property && node.property.name;
      if (object === null || object === undefined) {
        throw evalError(
          'Cannot read property ' + JSON.stringify(property) +
            ' of ' + String(object),
        );
      }
      return object[property];
    }
    case 'IndexExpression': {
      const object = evaluateNode(node.object, env, customFunctions);
      const index = evaluateNode(node.index, env, customFunctions);
      if (object === null || object === undefined) {
        throw evalError('Cannot index into ' + String(object));
      }
      return object[index];
    }
    case 'CallExpression':
      return evaluateCall(node, env, customFunctions);
    default:
      throw evalError('Unsupported node type ' + JSON.stringify(node.type));
  }
}

function evaluateBinary(node, env, customFunctions) {
  const left = evaluateNode(node.left, env, customFunctions);
  const right = evaluateNode(node.right, env, customFunctions);
  switch (node.operator) {
    case '+':
      if (typeof left === 'string' || typeof right === 'string') {
        return String(left) + String(right);
      }
      return toNumber(left, 'Left operand of +') +
        toNumber(right, 'Right operand of +');
    case '-':
      return toNumber(left, 'Left operand of -') -
        toNumber(right, 'Right operand of -');
    case '*':
      return toNumber(left, 'Left operand of *') *
        toNumber(right, 'Right operand of *');
    case '/': {
      const divisor = toNumber(right, 'Right operand of /');
      if (divisor === 0) throw evalError('Division by zero');
      return toNumber(left, 'Left operand of /') / divisor;
    }
    case '%': {
      const divisor = toNumber(right, 'Right operand of %');
      if (divisor === 0) throw evalError('Modulo by zero');
      return toNumber(left, 'Left operand of %') % divisor;
    }
    case '**':
      return Math.pow(
        toNumber(left, 'Left operand of **'),
        toNumber(right, 'Right operand of **'),
      );
    case '==':
      return valuesEqual(left, right);
    case '!=':
      return !valuesEqual(left, right);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const bothNumbers =
        typeof left !== 'string' || typeof right !== 'string';
      const a = bothNumbers ? toNumber(left, 'Comparison operand') : left;
      const b = bothNumbers ? toNumber(right, 'Comparison operand') : right;
      if (node.operator === '<') return a < b;
      if (node.operator === '<=') return a <= b;
      if (node.operator === '>') return a > b;
      return a >= b;
    }
    default:
      throw evalError(
        'Unknown binary operator ' + JSON.stringify(node.operator),
      );
  }
}

function evaluateCall(node, env, customFunctions) {
  const callee = node.callee;
  const name =
    typeof callee === 'string'
      ? callee
      : callee && (callee.name || callee.property);
  if (!name) throw evalError('Call target must be a function name');
  const args = (node.arguments || []).map((arg) =>
    evaluateNode(arg, env, customFunctions),
  );
  const upper = String(name).toUpperCase();
  if (customFunctions.has(upper)) {
    return customFunctions.get(upper).apply(null, args);
  }
  if (Object.prototype.hasOwnProperty.call(AGGREGATES, upper)) {
    return AGGREGATES[upper](flattenNumbers(args, upper));
  }
  if (upper === 'ABS') {
    if (args.length !== 1) {
      throw evalError('ABS expects 1 argument, got ' + args.length);
    }
    return Math.abs(toNumber(args[0], 'ABS argument'));
  }
  if (upper === 'ROUND') {
    if (args.length < 1 || args.length > 2) {
      throw evalError('ROUND expects 1 or 2 arguments, got ' + args.length);
    }
    const digits = args.length === 2 ? toNumber(args[1], 'ROUND digits') : 0;
    const factor = Math.pow(10, digits);
    return Math.round(toNumber(args[0], 'ROUND argument') * factor) / factor;
  }
  throw evalError(
    'Unknown function ' + JSON.stringify(name) +
      '. Builtins: ' + BUILTIN_NAMES.join(', '),
  );
}

export class ${ctx.pascal} {
  constructor(options = {}) {
    this.options = options;
    this.name = MODULE_NAME;
    this.domain = MODULE_DOMAIN;
    this.kind = MODULE_KIND;
    this.env = Object.assign({}, options.env || {});
    this.customFunctions = new Map();
    if (options.functions) {
      for (const entry of Object.entries(options.functions)) {
        this.registerFunction(entry[0], entry[1]);
      }
    }
  }

  // Accepts an expression string or an AST node object (Literal,
  // Identifier, Binary/Logical/Unary/Call/Member/Index/Array/Range/
  // Conditional expressions). env values override constructor env.
  evaluate(astOrString, env = {}) {
    const merged = Object.assign({}, this.env, env);
    let node = astOrString;
    if (typeof astOrString === 'string') {
      node = new ExprParser(tokenizeExpression(astOrString)).parse();
    }
    return evaluateNode(node, merged, this.customFunctions);
  }

  set(name, value) {
    this.env[name] = value;
    return this;
  }

  get(name) {
    return lookupVariable(name, this.env);
  }

  has(name) {
    return Object.prototype.hasOwnProperty.call(this.env, name);
  }

  registerFunction(name, fn) {
    if (typeof fn !== 'function') {
      throw new TypeError(
        MODULE_NAME + ': registerFunction expects a function for ' +
          JSON.stringify(name),
      );
    }
    this.customFunctions.set(String(name).toUpperCase(), fn);
    return this;
  }

  builtinNames() {
    return BUILTIN_NAMES.slice();
  }

  describe() {
    return (
      MODULE_NAME + ' is a ' + MODULE_KIND + ' for ' + MODULE_DOMAIN +
      ' with features: ' +
      (${ctx.camel}Info.features.join(', ') || 'core')
    );
  }
}

export function create${ctx.pascal}(options = {}) {
  return new ${ctx.pascal}(options);
}
`;

  const test = testFile(ctx, String.raw`test('evaluates arithmetic with precedence, parens, and power', () => {
  const ev = create${ctx.pascal}();
  assert.equal(ev.evaluate('1 + 2 * 3'), 7);
  assert.equal(ev.evaluate('(1 + 2) * 3'), 9);
  assert.equal(ev.evaluate('2 ** 3 ** 2'), 512);
  assert.equal(ev.evaluate('10 % 3'), 1);
  assert.equal(ev.evaluate('-4 + 10 / 4'), -1.5);
  assert.equal(ev.evaluate('1 > 2 ? "big" : "small"'), 'small');
});

test('resolves variables and cell-ref variables from env', () => {
  const ev = create${ctx.pascal}();
  assert.equal(ev.evaluate('price * qty', { price: 4, qty: 3 }), 12);
  assert.equal(ev.evaluate('A1 + B2', { A1: 5, B2: 3 }), 8);
  assert.equal(ev.evaluate('a1 * 2', { A1: 21 }), 42);
  ev.set('taxRate', 0.1);
  assert.equal(ev.evaluate('100 * taxRate'), 10);
  assert.equal(ev.evaluate('100 * taxRate', { taxRate: 0.2 }), 20);
  assert.equal(ev.get('taxRate'), 0.1);
  assert.equal(ev.has('taxRate'), true);
});

test('aggregate builtins work over args, arrays, and ranges', () => {
  const ev = create${ctx.pascal}();
  assert.equal(ev.evaluate('SUM(1, 2, 3)'), 6);
  assert.equal(ev.evaluate('sum([1, 2], 3)'), 6);
  assert.equal(ev.evaluate('AVERAGE(2, 4, 6)'), 4);
  assert.equal(ev.evaluate('MIN(3, 1, 2)'), 1);
  assert.equal(ev.evaluate('MAX(3, 1, 2)'), 3);
  assert.equal(ev.evaluate('COUNT(1, 2, 3)'), 3);
  const env = { A1: 10, A2: 20, A3: 30, B1: 1 };
  assert.equal(ev.evaluate('SUM(A1:A3)', env), 60);
  assert.equal(ev.evaluate('SUM(A1:B3)', env), 61);
  assert.equal(ev.evaluate('COUNT(A1:A9)', env), 3);
});

test('comparison and logic return booleans with short circuit', () => {
  const ev = create${ctx.pascal}();
  assert.equal(ev.evaluate('x > 5 && x < 10', { x: 7 }), true);
  assert.equal(ev.evaluate('x > 5 && x < 10', { x: 12 }), false);
  assert.equal(ev.evaluate('1 == 1 || missing > 0'), true);
  assert.equal(ev.evaluate('false && missing > 0'), false);
  assert.equal(ev.evaluate('!false'), true);
  assert.equal(ev.evaluate('3 != 3'), false);
  assert.equal(ev.evaluate('"b" > "a"'), true);
});

test('ABS, ROUND, string concat, member and index access', () => {
  const ev = create${ctx.pascal}();
  assert.equal(ev.evaluate('ABS(-7)'), 7);
  assert.equal(ev.evaluate('ROUND(3.14159, 2)'), 3.14);
  assert.equal(ev.evaluate('ROUND(2.5)'), 3);
  assert.equal(ev.evaluate('"total: " + 42'), 'total: 42');
  const env = { user: { name: 'J' }, scores: [9, 8] };
  assert.equal(ev.evaluate('user.name', env), 'J');
  assert.equal(ev.evaluate('scores[1] + scores[0]', env), 17);
});

test('division by zero and unknown names throw clear errors', () => {
  const ev = create${ctx.pascal}();
  assert.throws(() => ev.evaluate('1 / 0'), /Division by zero/);
  assert.throws(() => ev.evaluate('1 % 0'), /Modulo by zero/);
  assert.throws(() => ev.evaluate('nope + 1'), /Unknown variable "nope"/);
  assert.throws(() => ev.evaluate('WAT(1)'), /Unknown function "WAT"/);
  assert.throws(() => ev.evaluate('AVERAGE()'), /AVERAGE of no values/);
  assert.throws(() => ev.evaluate('1 +'), /Unexpected token/);
});

test('evaluates AST objects and custom functions', () => {
  const ev = new ${ctx.pascal}();
  const ast = {
    type: 'BinaryExpression', operator: '+',
    left: { type: 'Literal', value: 20 },
    right: {
      type: 'CallExpression',
      callee: { type: 'Identifier', name: 'SUM' },
      arguments: [
        { type: 'Literal', value: 1 },
        { type: 'Literal', value: 2 },
      ],
    },
  };
  assert.equal(ev.evaluate(ast), 23);
  ev.registerFunction('DOUBLE', (n) => n * 2);
  assert.equal(ev.evaluate('DOUBLE(21)'), 42);
  assert.ok(ev.builtinNames().includes('SUM'));
  assert.equal(${ctx.camel}Info.kind, ${JSON.stringify(ctx.kind)});
  assert.ok(ev.describe().includes(${JSON.stringify(ctx.domain)}));
});
`);

  return { code, test };
}

function functionsKind(ctx) {
  const code =
    header(ctx, 'Named function registry with arity-checked builtins.') +
    infoBlock(ctx) +
    String.raw`const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;

function registryError(message) {
  return new Error(MODULE_NAME + ' (' + MODULE_DOMAIN + '): ' + message);
}

function typeName(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  return typeof value;
}

// Flatten array arguments one level at a time and require every leaf
// to be a finite number, so sum([1, 2], 3) and sum(1, 2, 3) agree.
function numericArgs(fnName, args) {
  const numbers = [];
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value !== 'number' || Number.isNaN(value)) {
      throw new TypeError(
        MODULE_NAME + ': ' + fnName + ' expects numeric arguments, got ' +
          typeName(value) + ' ' + JSON.stringify(value) +
          ' at position ' + (numbers.length + 1),
      );
    }
    numbers.push(value);
  };
  for (const arg of args) walk(arg);
  return numbers;
}

function stringArg(fnName, value) {
  if (typeof value !== 'string') {
    throw new TypeError(
      MODULE_NAME + ': ' + fnName + ' expects a string, got ' +
        typeName(value) + ' ' + JSON.stringify(value),
    );
  }
  return value;
}

function builtinDefinitions() {
  return [
    ['sum', (...args) =>
      numericArgs('sum', args).reduce((acc, n) => acc + n, 0),
      { minArgs: 0, maxArgs: Infinity, description: 'Add all numbers' }],
    ['average', (...args) => {
      const nums = numericArgs('average', args);
      if (nums.length === 0) throw registryError('average of no values');
      return nums.reduce((acc, n) => acc + n, 0) / nums.length;
    }, { minArgs: 1, maxArgs: Infinity, description: 'Mean of numbers' }],
    ['min', (...args) => {
      const nums = numericArgs('min', args);
      if (nums.length === 0) throw registryError('min of no values');
      return Math.min.apply(null, nums);
    }, { minArgs: 1, maxArgs: Infinity, description: 'Smallest number' }],
    ['max', (...args) => {
      const nums = numericArgs('max', args);
      if (nums.length === 0) throw registryError('max of no values');
      return Math.max.apply(null, nums);
    }, { minArgs: 1, maxArgs: Infinity, description: 'Largest number' }],
    ['count', (...args) => numericArgs('count', args).length,
      { minArgs: 0, maxArgs: Infinity, description: 'Count numbers' }],
    ['abs', (value) => Math.abs(numericArgs('abs', [value])[0]),
      { minArgs: 1, maxArgs: 1, description: 'Absolute value' }],
    ['round', (value, digits) => {
      const num = numericArgs('round', [value])[0];
      const places = digits === undefined
        ? 0
        : numericArgs('round', [digits])[0];
      const factor = Math.pow(10, places);
      return Math.round(num * factor) / factor;
    }, { minArgs: 1, maxArgs: 2, description: 'Round to decimal places' }],
    ['sqrt', (value) => {
      const num = numericArgs('sqrt', [value])[0];
      if (num < 0) {
        throw registryError('sqrt of negative number ' + num);
      }
      return Math.sqrt(num);
    }, { minArgs: 1, maxArgs: 1, description: 'Square root' }],
    ['len', (value) => {
      if (typeof value === 'string' || Array.isArray(value)) {
        return value.length;
      }
      throw new TypeError(
        MODULE_NAME + ': len expects a string or array, got ' +
          typeName(value),
      );
    }, { minArgs: 1, maxArgs: 1, description: 'Length of string or array' }],
    ['upper', (value) => stringArg('upper', value).toUpperCase(),
      { minArgs: 1, maxArgs: 1, description: 'Uppercase a string' }],
    ['lower', (value) => stringArg('lower', value).toLowerCase(),
      { minArgs: 1, maxArgs: 1, description: 'Lowercase a string' }],
    ['concat', (...args) => args.map((arg) => String(arg)).join(''),
      { minArgs: 0, maxArgs: Infinity, description: 'Join values as text' }],
  ];
}

// Registry of named functions. Names are case-insensitive: registering
// "Double" makes has('double') and call('DOUBLE', x) work, while list()
// reports the name as first registered. Builtins load by default; pass
// { builtins: false } for an empty registry.
export class ${ctx.pascal} {
  constructor(options = {}) {
    this.options = options;
    this.name = MODULE_NAME;
    this.domain = MODULE_DOMAIN;
    this.kind = MODULE_KIND;
    this.entries = new Map();
    if (options.builtins !== false) this.loadBuiltins();
    if (options.functions) {
      for (const entry of Object.entries(options.functions)) {
        this.register(entry[0], entry[1]);
      }
    }
  }

  loadBuiltins() {
    for (const definition of builtinDefinitions()) {
      this.register(definition[0], definition[1], Object.assign(
        {}, definition[2], { builtin: true, replace: true },
      ));
    }
    return this;
  }

  // meta: { minArgs = 0, maxArgs = Infinity, description = '',
  //         replace = false, builtin = false }
  register(name, fn, meta = {}) {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
      throw registryError(
        'Invalid function name ' + JSON.stringify(name) +
          '; names start with a letter and use letters, digits, _ or -',
      );
    }
    if (typeof fn !== 'function') {
      throw new TypeError(
        MODULE_NAME + ': register expects a function for ' +
          JSON.stringify(name) + ', got ' + typeName(fn),
      );
    }
    const key = name.toLowerCase();
    if (this.entries.has(key) && !meta.replace) {
      throw registryError(
        'Function ' + JSON.stringify(name) +
          ' is already registered; pass { replace: true } to override',
      );
    }
    const minArgs = meta.minArgs === undefined ? 0 : meta.minArgs;
    const maxArgs = meta.maxArgs === undefined ? Infinity : meta.maxArgs;
    if (
      typeof minArgs !== 'number' || typeof maxArgs !== 'number' ||
      minArgs < 0 || maxArgs < minArgs
    ) {
      throw registryError(
        'Invalid arity for ' + JSON.stringify(name) + ': minArgs ' +
          minArgs + ', maxArgs ' + maxArgs,
      );
    }
    this.entries.set(key, {
      name: name,
      fn: fn,
      description: meta.description || '',
      minArgs: minArgs,
      maxArgs: maxArgs,
      builtin: Boolean(meta.builtin),
    });
    return this;
  }

  call(name, ...args) {
    const entry = this.entries.get(String(name).toLowerCase());
    if (!entry) {
      throw registryError(
        'Unknown function ' + JSON.stringify(name) +
          '. Registered: ' + this.names().join(', '),
      );
    }
    if (args.length < entry.minArgs || args.length > entry.maxArgs) {
      const range = entry.maxArgs === Infinity
        ? 'at least ' + entry.minArgs
        : entry.minArgs === entry.maxArgs
          ? 'exactly ' + entry.minArgs
          : 'between ' + entry.minArgs + ' and ' + entry.maxArgs;
      throw registryError(
        entry.name + ' expects ' + range + ' argument(s), got ' +
          args.length,
      );
    }
    return entry.fn.apply(null, args);
  }

  has(name) {
    return this.entries.has(String(name).toLowerCase());
  }

  describe(name) {
    const entry = this.entries.get(String(name).toLowerCase());
    if (!entry) return null;
    return {
      name: entry.name,
      description: entry.description,
      minArgs: entry.minArgs,
      maxArgs: entry.maxArgs,
      builtin: entry.builtin,
    };
  }

  names() {
    return Array.from(this.entries.values())
      .map((entry) => entry.name)
      .sort();
  }

  list() {
    return this.names().map((name) => this.describe(name));
  }

  // Returns true when a function was removed, false when the name was
  // not registered. Builtins can be unregistered like any other entry;
  // loadBuiltins() restores them.
  unregister(name) {
    return this.entries.delete(String(name).toLowerCase());
  }

  get size() {
    return this.entries.size;
  }

  describeRegistry() {
    return (
      MODULE_NAME + ' is a ' + MODULE_KIND + ' for ' + MODULE_DOMAIN +
      ' with ' + this.size + ' function(s): ' + this.names().join(', ')
    );
  }
}

export function create${ctx.pascal}(options = {}) {
  return new ${ctx.pascal}(options);
}
`;

  const test = testFile(ctx, String.raw`test('math builtins sum, average, min, max, and count', () => {
  const registry = create${ctx.pascal}();
  assert.equal(registry.call('sum', 1, 2, 3), 6);
  assert.equal(registry.call('sum'), 0);
  assert.equal(registry.call('sum', [1, 2], 3), 6);
  assert.equal(registry.call('average', 2, 4, 6), 4);
  assert.equal(registry.call('min', 3, 1, 2), 1);
  assert.equal(registry.call('max', 3, 1, 2), 3);
  assert.equal(registry.call('count', [1, 2], 3), 3);
  assert.equal(registry.call('SUM', 5, 5), 10);
});

test('abs, round, and sqrt with domain checks', () => {
  const registry = create${ctx.pascal}();
  assert.equal(registry.call('abs', -7), 7);
  assert.equal(registry.call('round', 3.14159, 2), 3.14);
  assert.equal(registry.call('round', 2.5), 3);
  assert.equal(registry.call('sqrt', 81), 9);
  assert.throws(() => registry.call('sqrt', -1), /sqrt of negative/);
  assert.throws(() => registry.call('abs', 'x'), /expects numeric/);
});

test('string builtins len, upper, lower, and concat', () => {
  const registry = create${ctx.pascal}();
  assert.equal(registry.call('len', 'hello'), 5);
  assert.equal(registry.call('len', [1, 2, 3]), 3);
  assert.equal(registry.call('upper', 'abc'), 'ABC');
  assert.equal(registry.call('lower', 'ABC'), 'abc');
  assert.equal(registry.call('concat', 'a', 1, 'b'), 'a1b');
  assert.equal(registry.call('concat'), '');
  assert.throws(() => registry.call('upper', 3), /expects a string/);
  assert.throws(() => registry.call('len', 3), /string or array/);
});

test('register, call, has, and list custom functions', () => {
  const registry = create${ctx.pascal}();
  registry.register('Double', (n) => n * 2, {
    minArgs: 1, maxArgs: 1, description: 'Twice the input',
  });
  assert.equal(registry.has('double'), true);
  assert.equal(registry.has('DOUBLE'), true);
  assert.equal(registry.call('double', 21), 42);
  const listed = registry.list();
  const entry = listed.find((item) => item.name === 'Double');
  assert.equal(entry.description, 'Twice the input');
  assert.equal(entry.builtin, false);
  assert.equal(entry.minArgs, 1);
  assert.ok(listed.some((item) => item.name === 'sum' && item.builtin));
  assert.equal(registry.describe('missing'), null);
});

test('arity checks, unknown functions, and duplicates throw', () => {
  const registry = create${ctx.pascal}();
  assert.throws(() => registry.call('abs'), /exactly 1 argument/);
  assert.throws(() => registry.call('abs', 1, 2), /exactly 1 argument/);
  assert.throws(() => registry.call('average'), /at least 1 argument/);
  assert.throws(() => registry.call('round', 1, 2, 3), /between 1 and 2/);
  assert.throws(() => registry.call('nope', 1), /Unknown function "nope"/);
  assert.throws(
    () => registry.register('sum', () => 0),
    /already registered/,
  );
  registry.register('sum', () => 99, { replace: true });
  assert.equal(registry.call('sum', 1), 99);
});

test('unregister removes entries and reports what happened', () => {
  const registry = create${ctx.pascal}();
  registry.register('temp', () => 1);
  assert.equal(registry.has('temp'), true);
  assert.equal(registry.unregister('temp'), true);
  assert.equal(registry.has('temp'), false);
  assert.equal(registry.unregister('temp'), false);
  assert.equal(registry.unregister('sum'), true);
  assert.throws(() => registry.call('sum', 1), /Unknown function/);
  registry.loadBuiltins();
  assert.equal(registry.call('sum', 1, 2), 3);
});

test('invalid registrations throw and empty registry works', () => {
  const registry = new ${ctx.pascal}({ builtins: false });
  assert.equal(registry.size, 0);
  assert.deepEqual(registry.list(), []);
  assert.throws(() => registry.register('9bad', () => 1), /Invalid function name/);
  assert.throws(() => registry.register('ok', 42), TypeError);
  assert.throws(
    () => registry.register('ok', () => 1, { minArgs: 3, maxArgs: 1 }),
    /Invalid arity/,
  );
  assert.equal(${ctx.camel}Info.kind, ${JSON.stringify(ctx.kind)});
  assert.ok(registry.describeRegistry().includes(${JSON.stringify(ctx.domain)}));
});
`);

  return { code, test };
}

export const EXPRESSION_KINDS = {
  lexer: lexerKind,
  parser: parserKind,
  evaluator: evaluatorKind,
  functions: functionsKind,
};
