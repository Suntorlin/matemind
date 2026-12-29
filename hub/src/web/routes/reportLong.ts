/**
 * The long-text look: bigger type and a narrower column, for a handbook that people read from start to end.
 * Off by default. A line of its own in the markdown switches it on:
 *
 *   [//]: # (matemind:long)
 *
 * That is markdown's usual way to write a comment (a link definition nobody uses), so every other place that shows the
 * text (the app, an app still on an old version, the notes folder) leaves it out without knowing about it. A fenced
 * block or an HTML comment would show there.
 */

import { fencedRanges } from './reportBlocks'

const LONG_MARK = /^ {0,3}\[\/\/\]:[ \t]*#[ \t]*\(matemind:long\)[ \t]*$/gm

/** Whether the text asks for the long-text look, and the text without the line that asks. The line inside a code example is an example. */
export function takeLongMark(markdown: string): { long: boolean; markdown: string } {
    const code = fencedRanges(markdown)
    let long = false
    const rest = markdown.replace(LONG_MARK, (line, at: number) => {
        if (code.some(([start, end]) => at >= start && at < end)) return line
        long = true
        return ''
    })
    return { long, markdown: rest }
}

// Goes after REPORT_CSS. ASCII only, see there.
export const LONG_CSS = String.raw`
:root{--read-mark:#ffe58a;--read-on-mark:#111114}
body{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,"PingFang SC","Apple SD Gothic Neo","Noto Sans CJK SC",sans-serif;font-size:17px;line-height:28px;text-autospace:normal;line-break:strict;overflow-wrap:break-word}
/* text 688 wide, 48 on both sides for the note buttons */
.layout{max-width:784px;padding:48px 48px 120px}
.layout.has-toc{max-width:1064px;grid-template-columns:240px minmax(0,688px);gap:40px}
.doc{padding:0;max-width:688px}
h1{font-size:34px;line-height:40px;font-weight:700;margin:0 0 12px;text-wrap:balance}
h2{font-size:28px;line-height:36px;font-weight:500;margin:64px 0 8px;padding-top:0;border-top:0;text-wrap:balance}
h3{font-size:22px;line-height:28px;font-weight:500;margin:48px 0 8px;text-wrap:balance}
h4{font-size:20px;line-height:28px;font-weight:500;margin:40px 0 8px;color:var(--fg);text-wrap:balance}
h5,h6{font-size:17px;line-height:28px;font-weight:500;margin:28px 0 8px;color:var(--fg)}
h2+h3,h3+h4,h4+h4{margin-top:24px}
p,ul,ol{margin:16px 0}
:is(h1,h2,h3,h4)+:is(p,ul,ol){margin-top:8px}
.doc>.meta+p,.doc>h1+p{font-size:17px;line-height:28px;margin:16px 0}
p{text-wrap:pretty}
p:has(+ :is(ul,ol):not(.timeline)),p:has(+ .tw){margin-bottom:8px}.doc p+.tw{margin-top:8px}p+:is(ul,ol):not(.timeline){margin-top:8px}
ul,ol{padding-left:24px}li{margin:8px 0;text-wrap:pretty}li::marker{color:var(--muted);font-variant-numeric:tabular-nums}
li>:is(ul,ol){margin:8px 0}
li:has(>input[type=checkbox]){margin-left:-24px;padding-left:28px;text-indent:-28px}
input[type=checkbox]{width:16px;height:16px;margin:0 8px 0 0;vertical-align:-2px;text-indent:0}
blockquote{border-left-width:2px;padding:0 0 0 16px;margin:24px 0;color:var(--fg2)}
hr{margin:32px 0}
code{font-size:15px;line-height:24px;border-radius:4px;overflow-wrap:anywhere}
pre{font-size:15px;line-height:24px;padding:16px;white-space:pre-wrap;overflow-wrap:anywhere;margin:24px 0}
/* tables in the size of the text; the 40 at the right is the place of the note button */
.tw{margin:24px -40px 24px 0;padding-right:40px}
table{font-size:17px;line-height:24px}
th{font-size:17px;line-height:24px;font-weight:400;padding:8px 12px 8px 0;white-space:normal;vertical-align:bottom}
td{padding:12px 12px 11px 0;border-top:1px solid var(--line)}
th,td{min-width:3.5em}th:first-child,td:first-child{min-width:3em}
:is(th,td).num{white-space:nowrap}
table:has(tr>:nth-child(5):not(.cbtd)) :is(th,td):not(.cbtd):not(.num){min-width:6em}
/* a table too wide for a phone scrolls sideways: its first column stays, its end fades */
@media (max-width:900px){.tw{overscroll-behavior-x:contain;scrollbar-width:none}
.tw:has(tr>:nth-child(5):not(.cbtd)) :is(th,td):first-child{position:sticky;left:0;background:var(--bg);z-index:1}}
@media (hover:none) and (max-width:900px){.tw{margin-right:0;padding-right:0}}
@supports (animation-timeline:scroll(self inline)){@media (hover:none) and (max-width:900px){.tw{animation:tw-fade linear both;animation-timeline:scroll(self inline)}}
@keyframes tw-fade{0%,95%{-webkit-mask:linear-gradient(to left,transparent,#000 32px);mask:linear-gradient(to left,transparent,#000 32px)}96%,100%{-webkit-mask:none;mask:none}}}
.callout{border-radius:12px;padding:12px 16px;margin:24px 0}
.callout .cl{font-size:17px;line-height:28px;letter-spacing:0;margin:0}
.callout p{margin:0}.callout p+p{margin-top:8px}
/* an IMPORTANT callout before the first part is the one highlighted sentence of the text */
.callout.key:not(h2~.callout.key){background:var(--read-mark);color:var(--read-on-mark);border-radius:0;padding:8px 12px;margin:16px 0}
.callout.key:not(h2~.callout.key) .cl{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
details.fold{background:none;border-radius:0;margin:24px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
details.fold+details.fold{margin-top:-25px}
details.fold>summary{font-size:17px;line-height:24px;font-weight:500;min-height:48px;padding:12px 0;gap:12px}
details.fold>summary::before{content:none}
details.fold>summary::after{content:"";flex:none;width:8px;height:8px;margin:-4px 4px 0 auto;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(45deg);transition:transform .25s ease-out}
details.fold[open]>summary::after{transform:rotate(-135deg);margin-top:4px}
.fold-body{padding:0 0 16px}.fold-body>.tw:first-child{margin-top:0}
.meta{font-size:13px;line-height:20px;margin:0 0 16px}
.pill{font-size:13px}td .pill{font-size:15px;line-height:24px}
figcaption,.gallery figcaption,.tile .tk,.tile .tn,.bar-row{font-size:15px;line-height:24px}
.tile .tv{font-size:28px;line-height:36px}
.timeline{margin:24px 0}.timeline .tl-item{margin:0}.tlw{font-size:17px;line-height:28px}.timeline .tl-item::after{top:8px}.timeline .tl-item::before{top:20px;bottom:-8px}
.card h3,.card h4{font-size:17px;line-height:28px}
.seg,.note{font-size:15px}.seg{min-height:44px}.dnote{font-size:16px}
@media (max-width:900px){.layout,.layout.has-toc{max-width:none;padding:0 0 84px}
.doc{padding:24px 32px 24px 16px;margin:0 auto;max-width:736px}h1{font-size:34px;line-height:40px}}
@media (hover:none) and (max-width:900px){.doc{padding:24px 16px;max-width:720px}}
html.embed .tw{margin-right:0;padding-right:0}
html.embed .doc{max-width:688px;margin:0 auto}
@media print{body{font-size:11pt;line-height:17pt}table,th,.callout .cl{font-size:11pt;line-height:16pt}.tw{animation:none}h1{font-size:22pt;line-height:28pt}h2{font-size:18pt;line-height:24pt}h3{font-size:14pt;line-height:20pt}h4{font-size:12pt;line-height:18pt}}
`
