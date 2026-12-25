import type { MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { jwtVerify } from 'jose'

/**
 * MATEMIND_PUBLIC_SHARES_DISABLED=1: /share/** is no longer public. A request passes only with a valid login JWT,
 * taken from ?token= (the report iframe), the matemind_share cookie, or an Authorization header; anything else is 404.
 * The first request with ?token= sets the cookie (path /share, HttpOnly), so the images and files inside the report
 * page load without a token in their own URLs. /share/r/_kit/* (CSS, JS, the guide) holds no content and stays open.
 * Used on a trial instance whose data was copied before shares were revoked elsewhere.
 */
export const SHARE_COOKIE = 'matemind_share'

export function createPrivateSharesMiddleware(jwtSecret: Uint8Array): MiddlewareHandler {
    return async (c, next) => {
        const path = c.req.path
        if (!path.startsWith('/share/') || path.startsWith('/share/r/_kit/')) {
            await next()
            return
        }
        const authorization = c.req.header('authorization')
        const fromHeader = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined
        const fromQuery = c.req.query('token') || undefined
        const fromCookie = getCookie(c, SHARE_COOKIE) || undefined
        for (const token of [fromQuery, fromHeader, fromCookie]) {
            if (!token) continue
            try {
                const verified = await jwtVerify(token, jwtSecret, { algorithms: ['HS256'] })
                if (token === fromQuery && token !== fromCookie) {
                    const exp = typeof verified.payload.exp === 'number' ? verified.payload.exp : undefined
                    setCookie(c, SHARE_COOKIE, token, {
                        path: '/share',
                        httpOnly: true,
                        secure: new URL(c.req.url).protocol === 'https:',
                        sameSite: 'Lax',
                        ...(exp ? { expires: new Date(exp * 1000) } : {}),
                    })
                }
                await next()
                return
            } catch {
                // try the next source
            }
        }
        return c.text('Not found', 404)
    }
}
