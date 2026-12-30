/**
 * The shortcuts the interactive editor and TUI picker actually implement.
 * Keep this next to the code it documents: /keymap is generated from this data,
 * so a new binding that is not listed here is a documentation bug, not a new
 * feature.
 */

export const KEYMAP = Object.freeze([
  { context: 'editor', keys: 'Enter', action: 'submit the prompt' },
  { context: 'editor', keys: 'Shift+Enter / Option+Enter', action: 'insert a newline' },
  { context: 'editor', keys: 'trailing \\ + Enter', action: 'continue on a new line' },
  { context: 'editor', keys: '← / →', action: 'move one character' },
  { context: 'editor', keys: '↑ / ↓', action: 'move between lines; first/last line walks history' },
  { context: 'editor', keys: 'Home / End', action: 'start or end of the current line' },
  { context: 'editor', keys: 'Ctrl-A / Ctrl-E', action: 'start or end of the current line' },
  { context: 'editor', keys: 'Ctrl-K / Ctrl-U', action: 'kill to end / start of the line' },
  { context: 'editor', keys: 'Ctrl-D', action: 'close an empty prompt' },
  { context: 'editor', keys: 'Ctrl-C', action: 'cancel the prompt or interrupt the running turn' },
  { context: 'editor', keys: 'Tab', action: 'complete an @file path' },
  { context: 'editor', keys: 'bracketed / large paste', action: 'insert the whole block without submitting' },
  { context: 'editor', keys: 'Backspace', action: 'delete before the cursor' },
  { context: 'queue', keys: 'Enter while a task runs', action: 'queue the message to send after the task, in order' },
  { context: 'queue', keys: '/queue', action: 'see queued messages; /queue remove-last, /queue clear, /queue send' },
  { context: 'queue', keys: 'Ctrl-C while a task runs', action: 'stop the task; queued messages are kept and held, not auto-sent' },
  { context: 'picker', keys: '↑ / ↓ or k / j', action: 'move the selection' },
  { context: 'picker', keys: 'Enter', action: 'choose the highlighted item' },
  { context: 'picker', keys: 'Esc', action: 'cancel the picker' },
  { context: 'picker', keys: 'typing / Backspace', action: 'filter the list' },
]);

export function keymapRows() {
  return KEYMAP.map((row) => ({ ...row }));
}

export function formatKeymap() {
  const width = Math.max(...KEYMAP.map((row) => row.keys.length));
  return KEYMAP.map((row) => `${row.keys.padEnd(width)}  ${row.action}`).join('\n');
}
