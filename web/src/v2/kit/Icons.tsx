import type { SVGProps } from 'react'

type P = SVGProps<SVGSVGElement>
const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'aria-hidden': true } as const

export const IconInbox = (p: P) => (
    <svg {...base} strokeWidth={1.8} strokeLinejoin="round" {...p}><path d="M3 13l2.5-7h13L21 13v6H3z" /><path d="M3 13h5l1 2h6l1-2h5" /></svg>
)
export const IconItems = (p: P) => (
    <svg {...base} strokeWidth={1.8} strokeLinecap="round" {...p}><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r="1.2" /><circle cx="4.5" cy="12" r="1.2" /><circle cx="4.5" cy="18" r="1.2" /></svg>
)
export const IconStaff = (p: P) => (
    <svg {...base} strokeWidth={1.8} {...p}><circle cx="9" cy="9" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><circle cx="17" cy="8" r="2.5" /><path d="M17 13.5c2.4 0 4 1.6 4.5 4.5" /></svg>
)
export const IconMe = (p: P) => (
    <svg {...base} strokeWidth={1.8} {...p}><circle cx="12" cy="8.5" r="3.8" /><path d="M4.5 20c1-3.6 4-5.6 7.5-5.6s6.5 2 7.5 5.6" /></svg>
)
export const IconClip = (p: P) => (
    <svg {...base} strokeWidth={1.8} strokeLinecap="round" {...p}><path d="M20 11.5l-8 8a5 5 0 01-7-7l8.5-8.5a3.5 3.5 0 015 5L10 17.5a2 2 0 01-3-3l7.5-7.5" /></svg>
)
export const IconMic = (p: P) => (
    <svg {...base} strokeWidth={1.8} strokeLinecap="round" {...p}><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0013 0M12 18v2.5" /></svg>
)
export const IconBack = (p: P) => (
    <svg {...base} width={22} height={22} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M15 5l-7 7 7 7" /></svg>
)
export const IconDown = (p: P) => (
    <svg {...base} width={14} height={14} strokeWidth={2} strokeLinecap="round" {...p}><path d="M6 9l6 6 6-6" /></svg>
)
export const IconUp = (p: P) => (
    <svg {...base} width={14} height={14} strokeWidth={2} strokeLinecap="round" {...p}><path d="M6 15l6-6 6 6" /></svg>
)
export const IconSearch = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" {...p}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
)
export const IconX = (p: P) => (
    <svg {...base} width={14} height={14} strokeWidth={2} strokeLinecap="round" {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>
)
export const IconCheck = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
)
export const IconNext = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M9 5l7 7-7 7" /></svg>
)
export const IconPlus = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" {...p}><path d="M12 5v14M5 12h14" /></svg>
)
/* Counts: one picture for one meaning, the same on every page (Stat). */
export const IconAsk = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 114 2c-1 .7-1.5 1.200-1.500 2.200M12 17v.1" /></svg>
)
export const IconRun = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M13 3L5 14h6l-1 7 8-11h-6z" /></svg>
)
export const IconPause = (p: P) => (
    <svg {...base} strokeWidth={2.4} strokeLinecap="round" {...p}><path d="M9 6v12M15 6v12" /></svg>
)
export const IconDone = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="12" cy="12" r="9" /><path d="M8 12.500l2.700 2.700L16 9.500" /></svg>
)
export const IconStuck = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M12 4l9 16H3zM12 10v4M12 17v.1" /></svg>
)
export const IconMemory = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3zM5 17a3 3 0 013-3h11M9 8h6" /></svg>
)
export const IconClock = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
)
export const IconRepeat = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 11a7 7 0 0112-4l3 3M20 13a7 7 0 01-12 4l-3-3M19 5v5h-5M5 19v-5h5" /></svg>
)
export const IconGear = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" {...p}><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
)
export const IconGallery = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinejoin="round" {...p}><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 16l4-4 4 4 3-3 5 5" /><circle cx="15.500" cy="8.500" r="1.200" /></svg>
)
export const IconChart = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" {...p}><path d="M5 20v-7M12 20V4M19 20v-11" /></svg>
)
export const IconTerminal = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9l3 3-3 3M13 15h4" /></svg>
)
export const IconFolder = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinejoin="round" {...p}><path d="M3 6h6l2 2.500h10V19H3z" /></svg>
)
/** Read it again. */
export const IconReload = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M20 5v5h-5M19.500 10A8 8 0 1020 13.500" /></svg>
)
export const IconCopy = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinejoin="round" {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 9V4H4v11h5" /></svg>
)
export const IconDownload = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M12 4v11M7 10.500l5 5 5-5M5 20h14" /></svg>
)
/** Opens in a new tab of the browser. */
export const IconOut = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" /></svg>
)
/** 推荐: the option the employee would take. */
export const IconStar = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinejoin="round" {...p}><path d="M12 4l2.400 5 5.600.700-4.100 3.800 1.100 5.500-5-2.800-5 2.800 1.100-5.500L4 9.700 9.600 9z" /></svg>
)
/** Only the user can answer it: money, publishing, deleting, access. */
export const IconLock = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></svg>
)
/** 以后别问我. */
export const IconMute = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M7 9.500A5 5 0 0116.500 8M17 11c0 4 1.500 5 1.500 5H9M7 12c-.200 3-1.500 4-1.500 4M10.500 19.500h3M4 4l16 16" /></svg>
)
/** 报告: what an employee handed in. */
export const IconFile = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinejoin="round" {...p}><path d="M6 3.5h8l4 4v13H6z" /><path d="M14 3.5v4h4" /></svg>
)
/** 先记下: written down, not started. */
export const IconNote = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinejoin="round" {...p}><path d="M6 3.5h12v17l-6-4-6 4z" /></svg>
)
/** Not finished: half of the circle that IconDone fills. */
export const IconHalf = (p: P) => (
    <svg {...base} strokeWidth={2} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 010 18z" fill="currentColor" stroke="none" /></svg>
)
/** A question that did not come to the user. */
export const IconSettled = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 5h16v11h-9l-4 4v-4H4z" /><path d="M9 10.500l2.200 2.200 4-4" /></svg>
)
/** Sent back and done again. */
export const IconRedo = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 5v5h5" /><path d="M4.500 10A8 8 0 114 13.500" /></svg>
)
/** 合成一件事: two things under one bracket. */
export const IconJoin = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M9 7H7.500a5 5 0 000 10H9M15 7h1.500a5 5 0 010 10H15M8.500 12h7" /></svg>
)
/** 拆开: the bond is gone. */
export const IconApart = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M9 7H7.500a5 5 0 000 10H9M15 7h1.500a5 5 0 010 10H15M12 4v2M12 18v2" /></svg>
)
/* Actions of a menu. */
/** How it thinks: two sliders. */
export const IconBrain = (p: P) => (
    <svg {...base} strokeWidth={1.8} strokeLinecap="round" {...p}><path d="M4 8h9M19 8h1M4 16h1M11 16h9" /><circle cx="16" cy="8" r="2.6" /><circle cx="8" cy="16" r="2.6" /></svg>
)
export const IconMore = (p: P) => (
    <svg {...base} strokeWidth={2.600} strokeLinecap="round" {...p}><path d="M5 12v.01M12 12v.01M19 12v.01" /></svg>
)
export const IconPin = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7" /></svg>
)
export const IconArchive = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 5h16v4H4zM5.500 9v10h13V9M10 13h4" /></svg>
)
export const IconRename = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 20l1-4L16.500 4.500l3 3L8 19z" /></svg>
)
export const IconGive = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 12h13M12 6.500L17.500 12 12 17.500M21 5v14" /></svg>
)
export const IconSay = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 5h16v11H11l-4 4v-4H4z" /></svg>
)
/** A workbench of the user's own, on another site. */
export const IconBench = (p: P) => (
    <svg {...base} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...p}><path d="M4 5h16v10H4zM9 19h6M12 15v4" /></svg>
)
