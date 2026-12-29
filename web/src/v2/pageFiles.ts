/**
 * Which file of screens/ an address opens. vite.config.ts writes it into index.html, so the browser asks for the page together
 * with the app and not after it. An address that is not here still opens, one round trip later. pageFiles.test.ts holds it to the routes.
 */
export const PAGE_FILES: [address: string, file: string][] = [
    ['^/$', 'Home'], ['^/review$', 'Review'], ['^/handover$', 'Handover'], ['^/items$', 'Items'], ['^/(?:items|c)/[^/]+$', 'Item'], ['^/r/[^/]+$', 'ReportPage'],
    ['^/staff$', 'Staff'], ['^/staff/[^/]+$', 'Person'], ['^/me$', 'Me'], ['^/me/overview$', 'Overview'], ['^/me/memory$', 'Memory'], ['^/me/gallery$', 'Gallery'],
    ['^/me/schedules$', 'Schedules'], ['^/me/runtime$', 'Runtime'], ['^/me/settings$', 'Settings'],
]
