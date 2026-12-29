/**
 * The files of the pages, for the routes. Import this from the app only, not from boot.ts: then the bundler knows that the app
 * is there before any page, and keeps in one file what they share. index.html asks for the file of the first page (pageFiles.ts).
 */
export const PAGES = {
    home: () => import('./screens/Home'),
    review: () => import('./screens/Review'),
    handover: () => import('./screens/Handover'),
    items: () => import('./screens/Items'),
    item: () => import('./screens/Item'),
    report: () => import('./screens/ReportPage'),
    staff: () => import('./screens/Staff'),
    person: () => import('./screens/Person'),
    me: () => import('./screens/Me'),
    overview: () => import('./screens/Overview'),
    memory: () => import('./screens/Memory'),
    gallery: () => import('./screens/Gallery'),
    schedules: () => import('./screens/Schedules'),
    runtime: () => import('./screens/Runtime'),
    settings: () => import('./screens/Settings'),
}
/** The other pages, one after the other while nothing else is to do: then a page opens at once, also without a network. */
export async function restOfPages() {
    for (const page of Object.values(PAGES)) {
        await new Promise<void>((r) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => r(), { timeout: 2_000 }); else setTimeout(r, 200) })
        // Not there now: it is asked for again when it is opened.
        await page().catch(() => undefined)
    }
}
