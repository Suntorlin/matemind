#!/usr/bin/env bun
/**
 * bun run scripts/build-bundle.ts [--keep <n>]
 * Packs the CLI of the checked-out commit into cli/.bundle/<commit>/ and makes it the current one (see src/bundle.ts).
 * New session processes use it at once; running ones keep the pack they started with. Takes under a second.
 * A pack is only ever used for the commit it was made from. Older packs go when they are not among the newest <n> (default 5) and no living process holds them.
 */
import { $ } from 'bun';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BUNDLE_COMMIT, BUNDLE_DIR, BUNDLE_ENTRY, bundleEntry, checkedOutCommit } from '../src/bundle';

const cli = dirname(import.meta.dir);
const repo = dirname(cli);
const root = join(cli, BUNDLE_DIR);
const keep = Number(process.argv[process.argv.indexOf('--keep') + 1]) || 5;

const commit = checkedOutCommit(repo);
if (!commit) throw new Error('cannot tell the commit that is checked out');
const dirty = (await $`git -C ${repo} status --porcelain --untracked-files=no -- cli shared`.text()).trim();
if (dirty) throw new Error(`cli or shared has changes that are not committed:\n${dirty}`);

const alive = (pid: string) => {
    try { process.kill(Number(pid), 0); return true; } catch (e) { return (e as { code?: string }).code === 'EPERM'; }
};
const packs = () => readdirSync(root).filter((d) => /^[0-9a-f]{9}$/.test(d));
/** Why a pack cannot be used, or null: it is of this commit and loads. */
const fault = (path: string): string | null => {
    try {
        if (readFileSync(join(path, BUNDLE_COMMIT), 'utf8') !== commit) return 'it is of another commit';
    } catch {
        return 'it does not say its commit';
    }
    const check = Bun.spawnSync([process.execPath, '-e', `const m = await import(${JSON.stringify(join(path, BUNDLE_ENTRY))}); if (typeof m.runCli !== 'function') process.exit(3); process.exit(0)`], { cwd: cli, stderr: 'pipe' });
    return check.exitCode === 0 ? null : `it does not load (exit ${check.exitCode}): ${check.stderr.toString().slice(0, 500)}`;
};

mkdirSync(root, { recursive: true });
const dir = commit.slice(0, 9);
if (existsSync(join(root, dir)) && fault(join(root, dir)) === null) {
    // This very commit was packed before (a deploy back to it). Processes may run from it, so it is not written again.
    console.log(`pack ${dir} is there already`);
} else {
    const fresh = join(root, `${dir}.new`);
    rmSync(fresh, { recursive: true, force: true });
    const built = await Bun.build({
        entrypoints: [join(cli, 'src/commands/runCli.ts')],
        outdir: fresh,
        target: 'bun',
        splitting: true,
        // Names stay, for readable stack traces.
        minify: { whitespace: true, syntax: true, identifiers: false },
        // Moved to maps/ below: Bun loads a map that lies beside its file into every process (6 MB).
        sourcemap: 'external',
        define: { MATEMIND_PACKED: 'true' },
        // The hub runs from the source (src/index.ts), so it does not belong here. The other two are not there without a
        // build step of their own; they are only loaded in compiled binaries or with DEV set.
        external: ['*/hub/src/index', 'react-devtools-core', '*embeddedAssets.generated'],
    });
    if (!built.success) throw new AggregateError(built.logs, 'build failed');
    mkdirSync(join(fresh, 'maps'));
    for (const file of readdirSync(fresh).filter((f) => f.endsWith('.map'))) renameSync(join(fresh, file), join(fresh, 'maps', file));
    const size = built.outputs.filter((o) => o.path.endsWith('.js')).reduce((sum, o) => sum + o.size, 0);
    writeFileSync(join(fresh, BUNDLE_COMMIT), commit);
    // The pack must load before anybody is sent to it, and the checkout must not have moved while it was made.
    const wrong = fault(fresh) ?? (checkedOutCommit(repo) === commit ? null : 'another commit was checked out meanwhile');
    if (wrong) throw new Error(`the new pack is not used: ${wrong}`);
    rmSync(join(root, dir), { recursive: true, force: true });
    renameSync(fresh, join(root, dir));
    console.log(`packed ${dir}: ${built.outputs.length} files, ${(size / 1e6).toFixed(1)} MB`);
}
const file = join(root, 'current.json');
writeFileSync(`${file}.new`, JSON.stringify({ commit, at: new Date().toISOString() }));
renameSync(`${file}.new`, file);
// The same question every new session asks.
if (bundleEntry(cli, {}) !== join(root, dir, BUNDLE_ENTRY)) { rmSync(file, { force: true }); throw new Error('sessions would not take this pack'); }

const byAge = packs().sort((a, b) => statSync(join(root, b)).mtimeMs - statSync(join(root, a)).mtimeMs);
for (const old of byAge.slice(keep)) {
    if (old === dir) continue;
    const pids = join(root, old, 'pids');
    if (existsSync(pids) && readdirSync(pids).some(alive)) { console.log(`pack ${old} stays: a process runs from it`); continue; }
    rmSync(join(root, old), { recursive: true, force: true });
    console.log(`pack ${old} removed`);
}
