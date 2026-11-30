/**
 * The session_command tool: the model runs the CLI's own commands
 * (/context, /compact, /export, /sessions, /failover) instead of asking the
 * owner to type them. The REPL supplies the handlers; this pins the contract
 * between them.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_SCHEMA, runTool } from '../lib/tools.mjs';
import { SESSION_COMMANDS, SESSION_COMMAND_TOOL, runSessionCommand } from '../lib/session-commands.mjs';

describe('session_command is a real tool', () => {
  it('is in the schema the model is given, with a closed list of commands', () => {
    const tool = TOOL_SCHEMA.find((t) => t.name === 'session_command');
    assert.deepEqual(tool, SESSION_COMMAND_TOOL);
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
    assert.equal(result, 'session export failed: disk full');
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
