/**
 * What the report tools answer the agent, in a few lines. Echoing the whole report (markdown, every asset, every
 * share) back into the agent's context cost tokens on every call and carried nothing the agent needs.
 */
type JsonObject = Record<string, unknown>;

/** The answer when the hub has no public links (MATEMIND_PUBLIC_SHARES_DISABLED, trial instance): no address at all. */
export const NO_PUBLIC_SHARES = '报告已在 Matemind 里，用户能直接看；这个实例没有公开链接，不要生成、检查或向用户提。';

/** report_create / report_update: the public share and the asset count. */
export function reportLine(payload: JsonObject): string {
    const report = payload.report as JsonObject | undefined;
    const assets = Array.isArray(report?.assets) ? report.assets.length : 0;
    const tail = assets ? `\nAssets: ${assets}` : '';
    if (report?.publicShares === 'disabled') return `${NO_PUBLIC_SHARES}${tail}`;
    const url = typeof report?.publicShareUrl === 'string' ? report.publicShareUrl : null;
    return `${url ? `Public share: ${url}` : ''}${tail}`;
}

/** report_create_share: null = the instance has no public links (answer NO_PUBLIC_SHARES alone, no payload). */
export function shareLine(payload: JsonObject, reportId: string): string | null {
    if (payload.publicShares === 'disabled') return null;
    const share = payload.share as JsonObject | undefined;
    const shareUrl = typeof share?.shareUrl === 'string' ? share.shareUrl : null;
    return shareUrl ? `Report share created: ${shareUrl}` : `Report share created for ${reportId}`;
}
