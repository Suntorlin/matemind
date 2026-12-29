import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUNDLE_COMMIT, BUNDLE_ENTRY, bundleEntry, checkedOutCommit, holdBundle } from './bundle';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
let repo: string;
const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
const pack = (commit: string, stamp = commit) => {
    const dir = commit.slice(0, 9);
    put(`cli/.bundle/${dir}/${BUNDLE_ENTRY}`, '');
    put(`cli/.bundle/${dir}/${BUNDLE_COMMIT}`, stamp);
    put('cli/.bundle/current.json', JSON.stringify({ commit }));
    return join(repo, 'cli/.bundle', dir, BUNDLE_ENTRY);
};
beforeEach(() => { repo = mkdtempSync(join(tmpdir(), 'bundle-')); });
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('checkedOutCommit', () => {
    it('reads a clone, on a commit and on a branch', () => {
        put('.git/HEAD', `${A}\n`);
        expect(checkedOutCommit(repo)).toBe(A);
        put('.git/HEAD', 'ref: refs/heads/main\n');
        expect(checkedOutCommit(repo)).toBeNull();
        put('.git/refs/heads/main', `${B}\n`);
        expect(checkedOutCommit(repo)).toBe(B);
    });
    it('reads a worktree, whose branches are in the common folder', () => {
        put('.git', `gitdir: ${join(repo, 'main.git/worktrees/w')}\n`);
        put('main.git/worktrees/w/HEAD', 'ref: refs/heads/x\n');
        put('main.git/worktrees/w/commondir', '../..\n');
        put('main.git/refs/heads/x', `${B}\n`);
        expect(checkedOutCommit(repo)).toBe(B);
        put('main.git/worktrees/w/HEAD', `${A}\n`);
        expect(checkedOutCommit(repo)).toBe(A);
    });
});

describe('bundleEntry', () => {
    const entry = (env = {}) => bundleEntry(join(repo, 'cli'), env);
    it('gives the pack of the commit that is checked out', () => {
        put('.git/HEAD', A);
        expect(entry()).toBeNull();
        const file = pack(A);
        expect(entry()).toBe(file);
        expect(entry({ MATEMIND_CLI_BUNDLE: 'off' })).toBeNull();
    });
    it('never takes a pack of another commit, whatever names it', () => {
        put('.git/HEAD', B);
        // The pointer stayed behind.
        pack(A);
        expect(entry()).toBeNull();
        // The pointer names this commit, but no pack of it is there.
        put('cli/.bundle/current.json', JSON.stringify({ commit: B }));
        expect(entry()).toBeNull();
        put('cli/.bundle/current.json', JSON.stringify({ commit: B, dir: A.slice(0, 9) }));
        expect(entry()).toBeNull();
        // The folder has the right name and the wrong content, or does not say.
        pack(B, A);
        expect(entry()).toBeNull();
        pack(B, '');
        expect(entry()).toBeNull();
        pack(B);
        expect(entry()).not.toBeNull();
    });
    it('falls back to the source: no file, a broken or strange pointer', () => {
        put('.git/HEAD', A);
        pack(A);
        rmSync(join(repo, 'cli/.bundle', A.slice(0, 9)), { recursive: true });
        expect(entry()).toBeNull();
        for (const text of ['', '{', '[]', 'null', '{}', JSON.stringify({ commit: 7 }), JSON.stringify({ commit: '../../elsewhere' })]) {
            put('cli/.bundle/current.json', text);
            expect(entry()).toBeNull();
        }
    });
    it('marks the pack as held by a process', () => {
        const file = pack(A);
        holdBundle(file, 4711);
        expect(readdirSync(join(dirname(file), 'pids'))).toEqual(['4711']);
        expect(() => holdBundle('/does/not/exist/x.js', 1)).not.toThrow();
        expect(existsSync('/does/not')).toBe(false);
    });
});
