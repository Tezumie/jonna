// Which Node.js can run the extension host (src/workers/extension.node.ts): 18 or newer (`node:`
// modules, fs.cp, fetch). A `node` on PATH that is older used to be started all the same and
// ended at once; the IDE now reads its version first (nodeRuntime.ts) and says what to do.

/** The oldest Node.js major version the extension host runs on. */
export const MIN_NODE_MAJOR = 18;

/** The major version in what `node --version` prints ("v16.20.2"), or null when it isn't one. */
export function nodeMajor(versionOutput: string): number | null {
  const m = /(?:^|\s)v?(\d{1,3})\.\d+\.\d+/.exec(versionOutput.trim());
  return m ? Number(m[1]) : null;
}

/** `node --version`'s answer as a version ("16.20.2"), for messages. */
export function nodeVersionText(versionOutput: string): string {
  return /\d+\.\d+\.\d+/.exec(versionOutput)?.[0] ?? versionOutput.trim().slice(0, 40);
}

/** Whether that Node.js is too old for extensions (false when the version can't be read). */
export function nodeTooOld(versionOutput: string): boolean {
  const major = nodeMajor(versionOutput);
  return major !== null && major < MIN_NODE_MAJOR;
}

/** What the user is told when the only Node.js found is too old. */
export function tooOldNodeMessage(versionOutput: string): string {
  return `The Node.js on PATH is ${nodeVersionText(versionOutput)}, too old to run extensions: they need Node.js ${MIN_NODE_MAJOR} or newer. Install a current Node.js from nodejs.org (with fnm or nvm, make a new version the default for all programs, not only your shell), then reload extensions.`;
}
