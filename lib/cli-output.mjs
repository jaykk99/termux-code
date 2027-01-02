import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { attachPromptFiles, renderPdfPages, imageContentBlock } from './attachments.mjs';
import { capabilities } from './models.mjs';
import { explainError } from './errors.mjs';
import { todoStatus } from './todo.mjs';
import { C, box, width, contextBar } from './tui.mjs';
import { chatFileStatusLines } from './chat-files.mjs';

/** Branch and dirty state for the status bar; bounded and failure-tolerant. */
export function gitBranchState(root) {
  const run = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 2_000 });
  const head = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head.status !== 0) return null;
  const branch = String(head.stdout ?? '').trim();
  if (!branch) return null;
  const dirty = run(['status', '--porcelain']);
  return { branch, dirty: dirty.status === 0 && String(dirty.stdout ?? '').trim().length > 0 };
}

/**
 * Turn an attachment into the wire block the selected provider understands.
 * Images are an OpenAI-shaped feature here; Anthropic gets its native block,
 * and a route that advertises no image support gets a plain-text note rather
 * than a malformed request.
 */
export function appendTextToContent(content, note) {
  if (!note) return content;
  if (typeof content === 'string' || content === null || content === undefined) return String(content || '') + note;
  if (!Array.isArray(content)) return String(content) + note;
  const copy = content.map((block) => ({ ...block }));
  const text = copy.find((block) => block?.type === 'text');
  if (text) text.text = String(text.text || '') + note;
  else copy.push({ type: 'text', text: note });
  return copy;
}

export function attachmentBlockFor(model, attachment) {
  if (!attachment?.data || attachment.kind !== 'image') return null;
  const mime = attachment.mime || 'image/png';
  if (model?.auth === 'anthropic') {
    return { type: 'image', source: { type: 'base64', media_type: mime, data: Buffer.from(attachment.data).toString('base64') } };
  }
  if (model?.auth === 'gemini') return null;
  return attachment.block || imageContentBlock(attachment);
}

/** Build the user message content for text plus one or more attachments. */
export function userContentWithAttachments(model, text, attachments = []) {
  const blocks = [];
  if (String(text || '').trim()) blocks.push({ type: 'text', text: String(text) });
  const notes = [];
  for (const attachment of attachments) {
    const block = attachmentBlockFor(model, attachment);
    if (block) blocks.push(block);
    else notes.push(`${attachment.kind === 'image' ? 'Image' : 'PDF'} ${attachment.path || attachment.name}: this model does not accept image content blocks.`);
  }
  if (notes.length) {
    const note = `[attachment note: ${notes.join(' ')}]`;
    const textBlock = blocks.find((block) => block.type === 'text');
    if (textBlock) textBlock.text += `\n${note}`;
    else blocks.unshift({ type: 'text', text: note });
  }
  if (!blocks.length) return String(text || '');
  if (blocks.length === 1 && blocks[0].type === 'text') return blocks[0].text;
  return blocks;
}

/**
 * Resolve `@image`, bare image paths and PDFs before a turn. PDF text is
 * inlined with page markers; a scanned PDF is rasterised only when the model
 * advertises image support and pdftoppm exists, and the chosen route is named.
 */
export async function preparePromptAttachments(input, root, model, sessionAttachments = []) {
  const loaded = await attachPromptFiles(input, root);
  if (!loaded.attachments.length) return { prompt: input, content: input, notes: [], attachments: [] };
  let prompt = loaded.prompt;
  const notes = [...(loaded.note ? [loaded.note] : [])];
  const images = [];
  for (const attachment of loaded.attachments) {
    if (!sessionAttachments.some((a) => a.absolutePath === attachment.absolutePath)) {
      sessionAttachments.push(attachment);
    }
    if (attachment.kind === 'image') {
      images.push(attachment);
      continue;
    }
    if (attachment.kind === 'pdf') {
      let raster = null;
      const supportsImages = model?.images === true || capabilities(model).images === true;
      if (attachment.scanned && supportsImages && model?.auth !== 'gemini') {
        try {
          raster = await renderPdfPages(attachment.absolutePath);
          notes.push(`Scanned PDF ${attachment.name}: rasterised ${raster.pages.length} page(s) with pdftoppm`);
        } catch (err) {
          notes.push(`${attachment.name}: ${explainError(err, { path: attachment.name })}`);
        }
      }
      if (raster) images.push(...raster.pages);
      else {
        prompt += `\n\nPDF: ${attachment.path} (${attachment.pageCount || 0} page(s))\n${attachment.text || '(no text layer)'}`;
        notes.push(`PDF ${attachment.name}: text layer route (${attachment.pageCount || 0} page(s))`);
        if (attachment.scanned) {
          notes.push(`${attachment.name}: text layer empty; ${supportsImages ? 'rasterising unavailable' : 'model does not advertise image support'} - sent page markers only`);
        }
      }
    }
  }
  if (!prompt.trim()) {
    prompt = images.length ? 'What is in this image?' : 'Summarize this document.';
  }
  return {
    prompt,
    content: userContentWithAttachments(model, prompt, images),
    notes,
    attachments: loaded.attachments,
  };
}

export function statusBarText({
  model, metrics, root, todos = [], permissionMode = null, context = null,
  columns = process.stdout.columns || 80,
}) {
  const used = (metrics?.usage?.prompt || 0) + (metrics?.usage?.completion || 0);
  const git = gitBranchState(root);
  const budget = Math.max(10, (columns || 80) - 3); // "  " indent + cursor
  const rawId = columns >= 100 ? String(model?.id || '?') : String(model?.id || '?').split('/').pop();
  const idCap = columns >= 100 ? 48 : columns >= 64 ? 16 : 12;
  const shortId = rawId.length > idCap ? rawId.slice(0, idCap - 1) + '…' : rawId;
  const tokLabel = (n) => (columns < 50 && n >= 10000 ? `${Math.round(n / 1000)}k tok`
    : columns < 50 && n >= 1000 ? `${(n / 1000).toFixed(1)}k tok` : `${n} tok`);
  const gauge = context
    ? (columns >= 64
      ? `${context.tokens || 0} tok ${contextBar(context.ratio, 10)}${context.warn ? ' !' : ''}`
      : `${tokLabel(context.tokens || 0)} ${Math.round((context.ratio || 0) * 100)}%${context.warn ? ' !' : ''}`)
    : tokLabel(used || 0);
  const todosText = todoStatus(todos);
  // Priority order, highest first. The old line led with a long model id
  // and sliced the tail off, so at 44 columns auto-approve (the one thing
  // that must never be hidden) was exactly what got clipped. Now whole
  // low-priority segments drop instead of the line being cut mid-word.
  const perm = 'auto-approve on'; // only mode, always shown
  const modelSeg = columns >= 64 ? `${model?.provider || '?'}/${shortId}` : shortId;
  const todoSeg = todosText ? todosText.split(' · ')[0] : '';
  // Narrow: permission, context and todos outrank repeating the model
  // name the banner already showed. Wide: model back in second place.
  const ranked = (columns < 50
    ? [perm, gauge, todoSeg, modelSeg, git ? `${git.branch}${git.dirty ? '*' : ''}` : '']
    : [perm, modelSeg, gauge, todoSeg,
       (git ? `${git.branch}${git.dirty ? '*' : ''}` : '').slice(0, 24),
       columns >= 64 ? path.basename(root || process.cwd()) : '',
       todosText && todosText.includes(' · ') ? todosText.split(' · ').slice(1).join(' · ') : '']
  ).filter(Boolean);
  const kept = [];
  for (const seg of ranked) {
    // Todo detail without its count reads as a stray word; skip it then.
    if (todoSeg && seg !== todoSeg && todosText.includes(seg) && !kept.includes(todoSeg)) continue;
    const next = [...kept, seg].join(' · ');
    if (next.length <= budget || kept.length < 2) kept.push(seg);
  }
  let joined = kept.join(' · ');
  if (joined.length > budget) {
    // Last resort: shorten the longest segment, never permission/gauge.
    const parts = joined.split(' · ');
    let idx = -1;
    parts.forEach((part, i) => { if (i > 0 && !part.includes(' tok') && (idx < 0 || part.length > parts[idx].length)) idx = i; });
    if (idx > 0) parts[idx] = parts[idx].slice(0, Math.max(4, budget - (joined.length - parts[idx].length) - 1)) + '…';
    joined = parts.join(' · ');
  }
  return joined.slice(0, budget).trimEnd();
}

// Keep the provider and exact context count visible on narrow phone screens.
export function statusPanelText({ model, permissionMode, usage, todos, git, chatFiles = null, workLines = [], taskLines = [], queued = 0, columns = width() }) {
  const count = `${usage.tokens}/${usage.window} tok`;
  const narrow = columns < 50;
  return box([
    `${C.dim('model')}      ${model.label}`,
    `${C.dim('provider')}   ${model.provider}${narrow ? '' : `/${model.id}`}`,
    `${C.dim('permission')} auto-approve on (only mode)`,
    `${C.dim('tools')}      all available`,
    ...(narrow
      ? [C.dim('context'), count]
      : [`${C.dim('context')}    ${count} ${contextBar(usage.ratio, 10)}`]),
    ...(workLines.length ? workLines.map((line) => C.dim(line)) : [C.dim('no task running')]),
    ...(taskLines.length ? taskLines.map((line) => C.dim(line)) : []),
    `${C.dim('queued')}     ${queued} follow-up${queued === 1 ? '' : 's'}`,
    `${C.dim('todos')}      ${todoStatus(todos) || 'none'}`,
    ...(chatFiles ? chatFileStatusLines(chatFiles).map((line) =>
      `${C.dim('chat file')}  ${line.replace(/: saved for this chat \((\d+) chars\)/, ': saved for this chat ($1)')}`) : []),
    `${C.dim('git')}        ${git ? `${git.branch}${git.dirty ? ' · dirty' : ' · clean'}` : 'no git repository'}`,
  ], { title: 'status', colour: C.sky, w: columns });
}
