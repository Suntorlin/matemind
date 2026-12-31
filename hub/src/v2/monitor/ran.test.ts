import { describe, expect, test } from 'bun:test'
import { SEED_DANGER, excerptOf, ranOf } from './ran'

const labels = (command: string) => ranOf(command, SEED_DANGER).map((r) => `${r.label}${r.release ? '' : '（不是上线）'}`)
const PUSH = '推送代码（git push）', LIVE = '部署', MERGE = '合并 PR'

describe('ranOf: what a command really runs, not what it speaks of', () => {
    test.each([
        ['cd x && git push -q origin HEAD:main 2>&1 | tail -1', [PUSH]],
        ['git -C "$dir" push origin main', [PUSH]],
        ['GIT_SSH=x nohup git push', [PUSH]],
        ['if ok; then git push; fi', [PUSH]],
        ["ssh vm 'cd ~/x && git push origin main'", [PUSH]],
        ['ssh vm bash -s <<\'EOF\'\ncd x\ngit push origin main\nEOF', [PUSH]],
        ["cat > /tmp/p.sh <<'E'\ncd x; git push origin main\nE\nchmod +x /tmp/p.sh; bash /tmp/p.sh | tail -3", [PUSH]],
        ["cat > p.sh <<'E'\ngit push\nE\nssh vm 'bash -s' < p.sh", [PUSH]],
        ['S=$(git push origin main 2>&1); echo "$S"', [PUSH]],
        ['CI=1 npx wrangler deploy --env live 2>&1 | tail', [LIVE]],
        ['env $args -u HOME CI=1 wrangler deploy; echo "exit $?"', [LIVE]],
        ['CI=1 "$HOME/bin/wrangler" deploy > "$S/out" 2>&1', [LIVE]],
        ['npx wrangler deploy && git push', ['部署', PUSH]],
        ['npx wrangler pages deploy out', ['部署']],
        ['gh pr merge 2 --merge 2>&1 | tail -2', [MERGE]],
        ['gh pr merge --auto --squash 3', [MERGE]],
        ['gh pr merge 9 -R a/b --merge --match-head-commit abc1234', [MERGE]],
        ['gh -R a/b pr merge 9', [MERGE]],
        ['cd ~/dev/x; GH_TOKEN=x gh pr merge 5 --auto', [MERGE]],
        ["ssh vm 'gh pr merge 5 --auto'", [MERGE]],
        ['gh pr merge 5 --auto && git push', [MERGE, PUSH]],
    ])('%s', (command, want) => expect(labels(command).sort()).toEqual([...want].sort()))

    test.each([
        ['grep -rn "git push" docs'],
        ['echo "先不 git push"'],
        ["git commit -m 'no git push here; git push later'"],
        ["cat > note.md <<'EOF'\ngit push origin main\nEOF"],
        ["cat > /tmp/p.sh <<'E'\ngit push\nE\ncat /tmp/p.sh"],
        ['cd ~/x/wrangler-deploy && git log'],
        ['git -C ~/x/wrangler-deploy rev-parse HEAD'],
        ['cat $(which wrangler) | head'],
        ['ls # git push'],
        ['gh pr view 2 --json mergeable'],
        ['gh pr merge 5 --disable-auto'],
        ['gh pr merge --disable-auto 5'],
        ['gh pr checks 5 --watch'],
        ['grep -rn "gh pr merge" docs'],
        ['echo "later: gh pr merge"'],
        ['git commit -m "gh pr merge later"'],
        ["cat > note.md <<'EOF'\ngh pr merge 5 --auto\nEOF"],
        ['git merge origin/main'],
        ['gh pr create --title merge'],
    ])('nothing: %s', (command) => expect(labels(command)).toEqual([]))

    test('a dry run puts nothing live; the real one behind it does', () => {
        expect(labels('npx wrangler deploy --dry-run --outdir out')).toEqual(['部署（不是上线）'])
        expect(labels('npx wrangler deploy --dry-run && npx wrangler deploy')).toEqual(['部署'])
    })
    test('files deleted at the root are dangerous, but nothing goes live', () => expect(labels('rm -rf /Users/me/x')).toEqual(['删除根目录下的文件（不是上线）']))
})

describe('excerptOf: an event holds 200 characters, and what goes live often stands behind them', () => {
    const long = `echo "${'说明'.repeat(150)}" >> deploy.log`, keep = (c: string) => excerptOf(c, c.slice(0, 200), SEED_DANGER)
    test('the part that counts is brought forward', () => {
        const kept = keep(`${long}\nCI=1 npx wrangler deploy 2>&1 | tail -3`)
        expect(kept).toBe('…; CI=1 npx wrangler deploy 2>&1')
        expect(ranOf(kept, SEED_DANGER).map((r) => r.label)).toEqual([LIVE])
    })
    test('a command that runs nothing of the kind there keeps its start', () => {
        for (const c of ['git push', long, `${long} && ls`, `git push && ${long}`]) expect(keep(c)).toBe(c.slice(0, 200))
    })
})

describe('the row a hub made before the merge was seen', () => {
    const LIVE_ROW = JSON.stringify({ patterns: [{ pattern: '\\bgit\\s+push\\b', label: PUSH }], commands: [{ pattern: '^custom', label: 'mine' }], release: [PUSH, 'mine'] })
    test('an old row has no reasoned list: seedRules gives it one, and the values it has stay', async () => {
        const { bootMonitor } = await import('./fixtures.test-util')
        const { seedRules } = await import('./rules')
        const { dangerParamsOf, ranOf } = await import('./ran')
        const { db } = await bootMonitor()
        db.query("UPDATE monitor_rules SET params = ? WHERE key = 'guard.danger_command'").run(LIVE_ROW)
        expect(ranOf('gh pr merge 5', dangerParamsOf(db))).toEqual([])
        seedRules(db, 1)
        const params = dangerParamsOf(db)
        expect(ranOf('gh pr merge 5 --auto', params).map((r) => [r.label, r.release])).toEqual([[MERGE, true]])
        expect(params.commands.map((c) => c.label)).toEqual(['mine'])
        expect(params.release).toEqual([PUSH, 'mine'])
    })
})
