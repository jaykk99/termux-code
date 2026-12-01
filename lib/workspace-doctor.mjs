import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

const PROJECTS = Object.freeze({
  javascript: ['package.json'], python: ['pyproject.toml', 'requirements.txt', 'pytest.ini'],
  rust: ['Cargo.toml'], go: ['go.mod'], make: ['Makefile'],
});
const COMMANDS = Object.freeze(['git', 'node', 'npm', 'python', 'python3', 'cargo', 'go', 'make', 'rg']);

// Report presence only. Never invoke a binary, read project content or print PATH.
export async function workspaceDoctor(root, { searchPath = process.env.PATH || '', nodeVersion = process.versions.node } = {}) {
  const workspace = path.resolve(root);
  const stat = await fs.stat(workspace);
  if (!stat.isDirectory()) throw new Error('Workspace is not a directory');
  const directories = [...new Set(String(searchPath).split(path.delimiter).filter(p => path.isAbsolute(p)))].slice(0, 128);
  const projects = [];
  for (const [name, markers] of Object.entries(PROJECTS)) {
    for (const marker of markers) {
      const info = await fs.lstat(path.join(workspace, marker)).catch(() => null);
      if (info?.isFile()) { projects.push(name); break; }
    }
  }
  const commands = {};
  for (const command of COMMANDS) {
    commands[command] = false;
    for (const directory of directories) {
      const file = path.join(directory, command);
      const info = await fs.stat(file).catch(() => null);
      if (!info?.isFile()) continue;
      if (await fs.access(file, constants.X_OK).then(() => true, () => false)) {
        commands[command] = true;
        break;
      }
    }
  }
  return { nodeSupported: Number(String(nodeVersion).split('.')[0]) >= 18, projects, commands,
    pathEntriesTruncated: new Set(String(searchPath).split(path.delimiter).filter(p => path.isAbsolute(p))).size > directories.length,
    note: 'Presence only; tool execution, versions, project tests and provider connectivity are not verified.' };
}
