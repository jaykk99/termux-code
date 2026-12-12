/**
 * The CLI's own commands, reachable from a tool call instead of from the
 * keyboard. The REPL owns the state these act on (the transcript, the session
 * store, the failover tracker), so it supplies the handlers; this module only
 * validates the command name and shapes the answer. Nothing here touches the
 * filesystem or the network on its own, and a name outside COMMANDS is
 * rejected, so a model cannot invent a command or reach a slash command that
 * would change the session behind the owner's back.
 */

export const SESSION_COMMANDS = Object.freeze(['context', 'compact', 'export', 'sessions', 'failover']);

export const SESSION_COMMAND_TOOL = {
  name: 'session_command',
  description:
    'Run one of this CLI session\'s own commands yourself instead of telling the user to type it. ' +
    'context = how much of the context window is used (/context); compact = summarize older messages now (/compact); ' +
    'export = write this conversation as Markdown inside the workspace (/export); sessions = list saved sessions (/sessions); ' +
    'failover = which providers failed this run and which models were blacklisted (/failover). ' +
    'Other commands already exist as tools: project overview is repo_map (/map), rollback is checkpoint with action restore (/undo), ' +
    'scanning is recon_anything (/recon), browser and device cover /browser and /device. ' +
    'Never answer a request for one of these with "run /command": call the tool.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', enum: [...SESSION_COMMANDS], description: 'The session command to run.' },
      path: { type: 'string', description: 'For export: destination file inside the workspace. Defaults to the sessions directory.' },
    },
    required: ['command'],
  },
};

export async function runSessionCommand(args = {}, ctx = {}) {
  const name = String(args?.command ?? '').trim().toLowerCase();
  const usage = 'Use one of: ' + SESSION_COMMANDS.join(', ') + '.';
  if (!SESSION_COMMANDS.includes(name)) {
    const near = SESSION_COMMANDS.find((c) => c.startsWith(name) || name.startsWith(c));
    return 'Unknown session command "' + name + '". ' + usage +
      (near ? ' Did you mean "' + near + '"?' : '') +
      ' Do not retry an unsupported command.';
  }
  const handler = ctx?.session?.[name];
  if (typeof handler !== 'function') {
    return 'session_command is not available in this run: no interactive session is attached, so there is nothing to ' + name +
      '. Do that work with the file tools, or say plainly that this command needs the interactive CLI. Do not ask the user to type it here.';
  }
  try {
    const result = await handler(args);
    if (typeof result === 'string') return result;
    return JSON.stringify(result ?? null, null, 2);
  } catch (error) {
    return 'session ' + name + ' failed: ' + String(error?.message || error) + '. Continue with the file tools; do not retry the same command.';
  }
}
