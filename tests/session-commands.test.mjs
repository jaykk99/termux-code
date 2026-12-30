/**
 * The session_command tool: the model runs the CLI's own commands
 * (/context, /compact, /export, /sessions, /failover) instead of asking the
 * owner to type them. The REPL supplies the handlers; this pins the contract
 * between them.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';
import { exportSession } from '../lib/session-export.mjs';
import { SESSION_COMMANDS, SESSION_COMMAND_TOOL, runSessionCommand } from '../lib/session-commands.mjs';

describe('session_command is a real tool', () => {
  it('is in the schema the model is given, with a closed list of commands', () => {
    const tool = TOOL_SCHEMA.find((t) => t.name === 'session_command');
    // The shipped copy carries the documented description (lib/tool-docs.mjs);
    // the contract that matters here is the name and the closed command list.
    assert.equal(tool.name, SESSION_COMMAND_TOOL.name);
    assert.deepEqual(tool.parameters, SESSION_COMMAND_TOOL.parameters);
    assert.deepEqual(tool.parameters.properties.command.enum, [...SESSION_COMMANDS]);
    // The description has to say the thing the prompt cannot enforce alone.
    assert.match(tool.description, /Never answer a request for one of these with "run \/command"/);
  });

  it('runs the handler the session supplied and returns its answer', async () => {
    const seen = [];
    const result = await runTool('session_command', { command: 'context' }, {
      root: '.',
      session: { context: async () => { seen.push('context'); return { messages: 4, chars: 120 }; } },
    });
    assert.deepEqual(seen, ['context']);
    assert.match(String(result), /"messages": 4/);
    assert.match(String(result), /"chars": 120/);
  });

  it('rejects a command it does not have, without calling anything', async () => {
    const result = await runSessionCommand({ command: 'rm -rf /' }, { session: { context: () => 'nope' } });
    assert.match(result, /Unknown session command/);
    assert.match(result, /context, compact, export, sessions, failover/);
  });

  it('says so plainly when no interactive session is attached instead of asking for a command', async () => {
    const result = await runSessionCommand({ command: 'sessions' }, {});
    assert.match(result, /not available in this run/);
    assert.match(result, /Do not ask the user to type it/);
  });

  it('reports a failing command as a result, never as a crash', async () => {
    const result = await runSessionCommand({ command: 'export' }, {
      session: { export: async () => { throw new Error('disk full'); } },
    });
    assert.match(result, /^session export failed: disk full\./);
    assert.match(result, /Continue with the file tools/);
  });

  it('passes the export path through to the session handler', async () => {
    let got = null;
    await runSessionCommand({ command: 'export', path: 'notes/chat.md' }, {
      session: { export: async (args) => { got = args.path; return { exportedTo: 'notes/chat.md' }; } },
    });
    assert.equal(got, 'notes/chat.md');
  });

  it('keeps export, sessions and failover in the shipped command list', () => {
    assert.deepEqual([...SESSION_COMMANDS], ['context', 'compact', 'export', 'sessions', 'failover']);
  });
});

describe('session_command(export) — a first-turn export writes the file', () => {
  const store = (md) => ({ exportMarkdown: async () => md });

  it('saves an unsaved session before exporting instead of refusing', async () => {
    // Regression: the session id is created by the first save, which happens at
    // the end of a turn, so exporting during the first turn answered "not been
    // saved yet" and wrote nothing.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-export-'));
    try {
      const session = { meta: { id: '' } };
      let saves = 0;
      const result = await exportSession({
        session,
        sessionsDir: path.join(dir, 'sessions'),
        root: dir,
        store: store('# chat\n'),
        ensureSaved: async () => {
          saves++;
          session.meta = { id: 'abc123', title: 'chat' };
          return session;
        },
      });
      assert.equal(saves, 1, 'the session must be saved before the id is checked');
      assert.equal(result.exportedTo, path.join(dir, 'sessions', 'abc123.md'));
      assert.equal(await readFile(result.exportedTo, 'utf8'), '# chat\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not save a session that already has an id', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-export-'));
    try {
      let saves = 0;
      const result = await exportSession({
        session: { meta: { id: 'saved1' } },
        sessionsDir: path.join(dir, 'sessions'),
        root: dir,
        store: store('# chat\n'),
        ensureSaved: async () => { saves++; return null; },
      });
      assert.equal(saves, 0);
      assert.equal(result.exportedTo, path.join(dir, 'sessions', 'saved1.md'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('says it could not save rather than crashing when the save fails', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-export-'));
    try {
      const result = await exportSession({
        session: { meta: { id: '' } },
        sessionsDir: path.join(dir, 'sessions'),
        root: dir,
        store: store('# chat\n'),
        ensureSaved: async () => ({ meta: { id: '' } }),
      });
      assert.match(result, /could not be saved/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
