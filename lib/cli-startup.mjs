import { readBuildInfo, formatBuildLine } from './build-info.mjs';

/** Version comes from package.json so there is one place to bump it. */
export async function versionString() {
  return formatBuildLine(await readBuildInfo().catch(() => ({})));
}

/** Stand-in for readline in one-shot mode: nothing ever prompts. */
export function quietIo() {
  return {
    closed: false,
    question: (_q, cb) => cb(''),
    close() {},
  };
}
