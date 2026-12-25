import { describe, expect, it } from 'vitest';
import { ageOf, BackgroundWatch, innerCommand, leftoverTrees, openTerminals, parseLsof, parsePs, type Proc } from './sleep';

const SH = "/bin/zsh -c source /x/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval '";
const p = (pid: number, ppid: number, command: string): Proc => ({ pid, ppid, rssKb: 1024, ageSec: 5, command });

describe('what a session leaves running', () => {
    const procs = [
        p(100, 1, 'bun cli/src/index.ts claude'), p(101, 100, 'claude --output-format stream-json'),
        p(102, 101, 'node some-mcp-server'), // belongs to the session
        p(110, 101, `${SH}sleep 900'`), p(111, 110, 'sleep 900'),
        p(120, 101, `${SH}npm run dev'`), p(121, 120, 'node dev'), p(122, 121, 'node worker'),
        p(130, 1, 'python3 -m http.server 8080'), p(131, 130, 'python3 child'),
        p(200, 1, 'claude other session'), p(201, 200, `${SH}make'`),
    ];
    it('takes what the commands started, also what left its parent; not Claude, its MCP servers or another session', () => {
        const trees = leftoverTrees(procs, 100, new Set([110, 111, 120, 121, 122, 130, 131]));
        expect(trees.map((t) => [t.top.pid, t.all.map((x) => x.pid), t.detached])).toEqual([[110, [110, 111], false], [120, [120, 121, 122], false], [130, [130, 131], true]]);
    });
    it('sees a terminal that is open on the page', () => {
        expect(openTerminals(procs, 100)).toBe(0);
        expect(openTerminals([...procs, p(140, 100, '/bin/zsh'), p(141, 100, '-bash'), p(142, 1, '/bin/zsh')], 100)).toBe(2);
    });
    it('reads ps, lsof and the shell around a command', () => {
        expect([ageOf('02:31'), ageOf('01:02:03'), ageOf('3-00:00:10')]).toEqual([151, 3723, 259_210]);
        expect(parsePs('  12     1   2048 01:00 node a b\nbad\n')).toEqual([{ pid: 12, ppid: 1, rssKb: 2048, ageSec: 60, command: 'node a b' }]);
        expect(innerCommand(`${SH}echo '\\''hi'\\'' there' < /dev/null && pwd -P >| /tmp/x`)).toBe("echo 'hi' there");
        expect(innerCommand('python3 -m http.server')).toBe('python3 -m http.server');
        const net = parseLsof('p10\nf3\nn127.0.0.1:8080\nTST=LISTEN\nTQR=0\nf4\nn127.0.0.1:8080->127.0.0.1:5000\nTST=ESTABLISHED\np11\nf3\nn10.0.0.1:5001->1.2.3.4:443\nTST=ESTABLISHED\n');
        expect([[...net.get(10)!.ports], net.get(10)!.to, [...net.get(11)!.ports], net.get(11)!.to]).toEqual([[8080], [8080], [], [5001]]);
    });
});

describe('what a conversation has going', () => {
    const use = (name: string, input: object = {}) => ({ type: 'assistant', session_id: 'c1', message: { content: [{ type: 'tool_use', name, input }] } });
    const tasks = (...types: string[]) => ({ type: 'system', subtype: 'background_tasks_changed', session_id: 'c1', tasks: types.map((task_type) => ({ task_type, description: `do ${task_type}` })) });
    it('sub-agents and monitors count until they end; commands are left to their processes', () => {
        const w = new BackgroundWatch();
        w.observe(tasks('local_bash', 'local_agent'));
        expect(w.busy()).toEqual(['后台任务：do local_agent']);
        w.observe(tasks('local_bash'));
        expect(w.busy()).toEqual([]);
        expect(w.conversations()).toEqual(['c1']);
    });
    it('timers of the session: until deleted, or until the time is over', () => {
        const w = new BackgroundWatch();
        w.observe(use('CronCreate'));
        expect(w.busy()).toEqual(['1 个会话内定时']);
        w.observe(use('CronDelete'));
        w.observe(use('ScheduleWakeup', { delaySeconds: 600 }), 1_000_000);
        expect(w.busy(1_000_000 + 600_000)).toHaveLength(1);
        expect(w.busy(1_000_000 + 661_000)).toEqual([]);
        w.observe(use('ScheduleWakeup', { delaySeconds: 600 }), 1_000_000);
        w.observe(use('ScheduleWakeup', { stop: true }), 1_000_000);
        expect(w.busy(1_000_001)).toEqual([]);
    });
});
