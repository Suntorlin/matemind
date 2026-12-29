import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { hasMessage } from './claudeCheckSession';

const dir = mkdtempSync(join(tmpdir(), 'check-session-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (text: string) => {
    const path = join(dir, `${Math.random()}.jsonl`);
    writeFileSync(path, text);
    return path;
};

describe('hasMessage', () => {
    it('finds a message behind other lines, whatever the piece size', () => {
        const path = file('{"type":"summary"}\nnot json\n\n{"type":"user","uuid":"会话-1"}\n{"type":"x"}\n');
        for (const size of [1, 7, 64, 65536]) expect(hasMessage(path, size)).toBe(true);
    });
    it('finds one in a last line without a newline, and in a line longer than a piece', () => {
        expect(hasMessage(file('{"type":"mode"}\n{"uuid":"a"}'), 5)).toBe(true);
        expect(hasMessage(file(JSON.stringify({ text: '图'.repeat(50_000), uuid: 'a' }) + '\n'))).toBe(true);
    });
    it('says no without a message', () => {
        for (const text of ['', '\n\n', '{"type":"mode"}\n{"uuid":3}\n', '{"uuid":"cut']) expect(hasMessage(file(text), 8)).toBe(false);
    });
});
