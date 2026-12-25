/**
 * Secrets out of a log line. The request log prints the URL with its query: the web passes its JWT as ?token= to the
 * event streams, a login link carries the CLI token as ?token=, a share asset its token.
 * The value goes; the name stays, so the line still says what was asked.
 */
const SECRET_PARAM = /([?&](?:token|access_token|key|api_key|apikey|secret|password|auth|sig|signature)=)[^&\s#"']+/gi

export function redactUrlSecrets(line: string): string {
    return line.replace(SECRET_PARAM, '$1[redacted]')
}

/** A token as it may be shown: its first 4 characters, enough to tell two apart. */
export const tokenHint = (token: string): string => (token.length > 8 ? `${token.slice(0, 4)}…（${token.length} 位）` : '…')
