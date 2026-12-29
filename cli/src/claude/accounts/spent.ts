import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { logger } from '@/ui/logger';

const FILE = 'claude-accounts-spent.json';
const SpentSchema = z.record(z.string(), z.object({ until: z.number(), at: z.number() }));

/**
 * The accounts of this machine whose quota is used up, and until when. A session that is refused writes it down here,
 * so the next one does not start on that account and hears the same. Only what a refusal or the usage page said:
 * no request is made for it, and the account settings of the user stay as they are. Without a folder it is kept in memory.
 */
export class SpentAccounts {
    private memory: z.infer<typeof SpentSchema> = {};
    private readonly file: string | null;

    constructor(home?: string) {
        this.file = home ? join(home, FILE) : null;
    }

    private read(): z.infer<typeof SpentSchema> {
        if (!this.file) return this.memory;
        try {
            return SpentSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
        } catch {
            return {};
        }
    }

    /** Another session may write at the same moment and win: then this account is refused once more and written down again. */
    private write(next: z.infer<typeof SpentSchema>): void {
        if (!this.file) { this.memory = next; return; }
        const own = `${this.file}.${process.pid}`;
        try {
            writeFileSync(own, JSON.stringify(next), { mode: 0o600 });
            renameSync(own, this.file);
        } catch (error) {
            logger.debug('[accounts] spent accounts not written down', error);
            rmSync(own, { force: true });
        }
    }

    /** Until when (ms) the account is out of quota, or null. */
    until(id: string, now: number = Date.now()): number | null {
        const entry = this.read()[id];
        return entry && entry.until > now ? entry.until : null;
    }

    mark(id: string, until: number, now: number = Date.now()): void {
        const kept = Object.entries(this.read()).filter(([, entry]) => entry.until > now);
        this.write({ ...Object.fromEntries(kept), [id]: { until, at: now } });
    }

    /** It answered in a turn that began after the refusal: it has quota again, whatever the refusal said. */
    clear(id: string, turnBeganAt: number): void {
        const all = this.read();
        if (!all[id] || all[id].at >= turnBeganAt) return;
        const { [id]: _gone, ...rest } = all;
        this.write(rest);
    }
}
