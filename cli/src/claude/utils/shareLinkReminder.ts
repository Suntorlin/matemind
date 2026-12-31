import type { MessageMeta } from '@/api/types';
import type { ClaudeHookEvent, HookResponse } from '@/claude/hooks';

/** A report share link (`https://<host>/share/r/<token>`), the public link the user reads a turn's result through. */
const SHARE_LINK = /https:\/\/[^\s)>\]]+\/share\/r\/[A-Za-z0-9_-]{16,}/;

const REASON = [
    '最终回复里没有公网链接。按用户的规则，每次对话的最终回复都要带公网链接。',
    '请用 matemind MCP 的 report_create（截图、录屏用 report_add_asset，并用 ![说明](asset://<id>) 插进正文对应位置）发布本轮的结论或证据，',
    '用 curl 确认链接返回 200，再把 /share/r/<token> 链接写进最终回复。'
].join('');

/** At most this many characters, with no table and no code, is a short answer that needs no report. */
const SHORT_ANSWER_MAX = 200;

/** A one- or two-line answer: the app shows it as a page on its own, so it needs no report. */
export function isShortAnswer(reply: string): boolean {
    return reply.length <= SHORT_ANSWER_MAX && !reply.includes('```') && !/^\s*\|.*\|\s*$/m.test(reply);
}

/**
 * With `settings.json` `requireShareLink` on, a Stop whose last reply has no share link is held once (a short
 * answer of a line or two passes): Claude gets
 * the reason and goes on to publish one. A Stop that a hook already held (`stop_hook_active`) passes, so the
 * agent is never held twice in a row.
 */
export function shareLinkReminder(event: ClaudeHookEvent, enabled: boolean): HookResponse | undefined {
    if (!enabled || event.hook_event_name !== 'Stop' || event.stop_hook_active) return undefined;
    const reply = event.last_assistant_message?.trim();
    if (!reply || SHARE_LINK.test(reply) || isShortAnswer(reply)) return undefined;
    return { exit_code: 0, stdout: JSON.stringify({ decision: 'block', reason: REASON }) };
}

/** The reports this turn made or changed, by their public link: what 'new' asks for. The MCP server of the session adds, the end of the turn empties. */
export class TurnReports {
    private readonly links = new Map<string, string>();

    add(url: string | null | undefined): void {
        const token = url && /\/share\/r\/([A-Za-z0-9_-]{16,})/.exec(url)?.[1];
        if (token) this.links.set(token, url);
    }

    /** The newest one, when the reply names none of them. */
    missing(reply: string): string | null {
        const tokens = [...this.links.keys()];
        return tokens.length && !tokens.some((token) => reply.includes(token)) ? this.links.get(tokens.at(-1)!)! : null;
    }

    clear(): void { this.links.clear(); }
}

/**
 * With `requireShareLink: 'new'`: a turn that made or changed a report and does not say where it is, is held once. A turn without a report
 * passes, however long the reply: with `true`, most replies with a link carried only links the user had already.
 */
export function newReportReminder(event: ClaudeHookEvent, reports: TurnReports): HookResponse | undefined {
    if (event.hook_event_name !== 'Stop') return undefined;
    const reply = event.last_assistant_message?.trim(), url = reply && !event.stop_hook_active ? reports.missing(reply) : null;
    if (!url) { reports.clear(); return undefined; }
    return { exit_code: 0, stdout: JSON.stringify({ decision: 'block', reason: `这一轮新建或更新了报告，回复里没有它的链接：${url} 。把原来的回复重写一遍，带上这个链接，不用再发报告。` }) };
}

/**
 * Who reads the reply of this turn. The link is a rule of the user for replies to them; what a clone says goes to the one who sent it, by
 * line_deliver. The hub says so with each round (`round.readBy`). It holds until the next words come: Claude also goes on by itself, when
 * a command in the background ends.
 */
export class TurnReader {
    private line = false;

    /** Every message goes through here. Words without a round and without a source were typed by the user; a start context or a notice changes nothing. */
    take(meta: MessageMeta | undefined): void {
        if (meta?.round) this.line = meta.round.readBy === 'line';
        else if (!meta?.source) this.line = false;
    }

    get isLine(): boolean { return this.line; }
}

type FetchJson = (path: string, init?: RequestInit) => Promise<Record<string, unknown>>;
const noPublicShares = new Map<string, boolean>();

/**
 * True when the hub has no public report links (MATEMIND_PUBLIC_SHARES_DISABLED, a trial instance): then a share link
 * cannot be asked for, and the reminder stands aside (otherwise every turn of an employee was held).
 * The runner's environment says it when it has the flag; else the hub's whoami (publicShares), asked once per session.
 * An answer that cannot be had keeps the reminder as it was.
 */
export async function hubHasNoPublicShares(sessionId: string, fetchJson: FetchJson, env: Record<string, string | undefined> = process.env): Promise<boolean> {
    if (env.MATEMIND_PUBLIC_SHARES_DISABLED === '1') return true;
    const known = noPublicShares.get(sessionId);
    if (known !== undefined) return known;
    try {
        const payload = await fetchJson(`/api/protocol/whoami?brief=1&sessionId=${encodeURIComponent(sessionId)}`, { signal: AbortSignal.timeout(3000) });
        // A hub that does not say (an older one) has public links, as before; asked once like the others.
        const off = payload.publicShares === false;
        noPublicShares.set(sessionId, off);
        return off;
    } catch {
        return false;
    }
}

/** The link check at the end of a turn. `wanted`: `requireShareLink` of settings.json, false when the hub has no public links; not read for a turn that goes to another line. */
export async function holdForLink(event: ClaudeHookEvent, turn: { reader: TurnReader; reports: TurnReports }, wanted: () => Promise<boolean | 'new' | undefined>): Promise<HookResponse | undefined> {
    if (event.hook_event_name !== 'Stop') return undefined;
    if (turn.reader.isLine) { turn.reports.clear(); return undefined; }
    const want = await wanted();
    return want === 'new' ? newReportReminder(event, turn.reports) : shareLinkReminder(event, want === true);
}
