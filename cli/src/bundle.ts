/**
 * The packed CLI. A session process that loads the source keeps about 145 MB for the code alone; packed it is about 70 MB.
 * scripts/build-bundle.ts writes one folder per commit under cli/.bundle and names the current one in current.json.
 * src/index.ts stays the entry (the runner, hooks and old processes start it by path) and goes on into the pack here.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const BUNDLE_DIR = '.bundle';
/** The module a pack is entered by: src/commands/runCli.ts. */
export const BUNDLE_ENTRY = 'runCli.js';
/** In every pack: the full commit it was made from. */
export const BUNDLE_COMMIT = 'commit';

const read = (path: string): string | null => {
    try {
        return readFileSync(path, 'utf8').trim();
    } catch {
        return null;
    }
};

/** The commit a checkout stands on, read from its files (no git process at every start). Null: cannot tell. */
export function checkedOutCommit(repo: string): string | null {
    const dotGit = join(repo, '.git');
    const pointer = read(dotGit);
    const gitDir = pointer?.startsWith('gitdir:') ? resolve(repo, pointer.slice('gitdir:'.length).trim()) : dotGit;
    const head = read(join(gitDir, 'HEAD'));
    if (!head) return null;
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref: (\S+)$/.exec(head)?.[1];
    if (!ref) return null;
    const common = read(join(gitDir, 'commondir'));
    const value = read(join(gitDir, ref)) ?? (common ? read(join(resolve(gitDir, common), ref)) : null);
    return value && /^[0-9a-f]{40}$/.test(value) ? value : null;
}

/**
 * The file to enter the pack by, or null: no pack, switched off, or not made from the commit that is checked out.
 * A pack of another commit must never run, also when cli/ and shared/ are the same: the pointer, the folder and the
 * commit written in the pack must all name the checked-out commit.
 */
export function bundleEntry(cliRoot: string, env: NodeJS.ProcessEnv = process.env): string | null {
    if (env.MATEMIND_CLI_BUNDLE === 'off') return null;
    const raw = read(join(cliRoot, BUNDLE_DIR, 'current.json'));
    if (!raw) return null;
    let named: unknown;
    try {
        named = (JSON.parse(raw) as { commit?: unknown } | null)?.commit;
    } catch {
        return null;
    }
    if (typeof named !== 'string' || named !== checkedOutCommit(dirname(cliRoot))) return null;
    const dir = join(cliRoot, BUNDLE_DIR, named.slice(0, 9));
    if (read(join(dir, BUNDLE_COMMIT)) !== named) return null;
    const entry = join(dir, BUNDLE_ENTRY);
    return existsSync(entry) ? entry : null;
}

/** Says that this process runs from the pack, so that a later build does not remove it (parts are loaded when first needed). */
export function holdBundle(entry: string, pid: number = process.pid): void {
    try {
        const dir = join(dirname(entry), 'pids');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, String(pid)), '');
    } catch {
        // Only the clean-up reads it; it also keeps the newest packs.
    }
}
