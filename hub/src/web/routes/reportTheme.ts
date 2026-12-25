/**
 * The one look of every Matemind report: the markdown share page uses it, and a full HTML page links it from
 * /share/r/_kit/report.css and /share/r/_kit/report.js. A page sits on the reading canvas (Spaces 7, v1.2.2: white,
 * dark #1c1c1f; no card), with a table of contents beside it once it has three sections. Every block takes a note; the reader copies the
 * notes and the picked decisions back to the agent in one go.
 */

export const REPORT_KIT_CSS_PATH = '/share/r/_kit/report.css'
export const REPORT_KIT_JS_PATH = '/share/r/_kit/report.js'

// Keep this CSS ASCII: the bundler writes other characters of a String.raw template as \u escapes, which CSS reads wrong.
export const REPORT_CSS = String.raw`
:root{color-scheme:light dark;
--bg:#fff;--card:#fff;--fg:#111114;--fg2:#3c3c43;--muted:#68686f;--line:#e4e4e9;--line2:#f0f0f2;
--soft:#efeff3;--soft2:#efeff3;--hover:#f8f8f9;--code:#efeff3;
--hint-bg:#fff8e1;--hint-fg:#5b4a14;--note:#fff1b8;--mark:#fff6d6;--accent:#ffd166;
--ok-bg:#cdebd8;--ok-fg:#106d3f;--warn-bg:#fdecc8;--warn-fg:#a33a0d;--bad-bg:#fde2e4;--bad-fg:#b42639;--info-bg:#e3ecff;--info-fg:#1f4fbf;
--pri-bg:#111114;--pri-fg:#ffffff;--shadow:0 1px 3px rgba(20,20,40,.04),0 10px 30px rgba(20,20,40,.06)}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){
--bg:#1c1c1f;--card:#1c1c1f;--fg:#f2f2f5;--fg2:#d4d4da;--muted:#a6a6ae;--line:#34343a;--line2:#2a2a2f;
--soft:#2a2a2f;--soft2:#34343a;--hover:#2a2a2f;--code:#2a2a2f;
--hint-bg:#2d2614;--hint-fg:#f3dc9b;--note:#3a3216;--mark:#2b2614;--accent:#c9a23f;
--ok-bg:#163a26;--ok-fg:#8fe0b0;--warn-bg:#3a2c10;--warn-fg:#f4c46a;--bad-bg:#3d1a1d;--bad-fg:#ff9aa1;--info-bg:#18264a;--info-fg:#9cb8ff;
--pri-bg:#f2f2f5;--pri-fg:#111114;--shadow:0 0 0 .5px rgba(255,255,255,.07),0 10px 30px rgba(0,0,0,.35)}}
:root[data-theme=dark]{
--bg:#1c1c1f;--card:#1c1c1f;--fg:#f2f2f5;--fg2:#d4d4da;--muted:#a6a6ae;--line:#34343a;--line2:#2a2a2f;
--soft:#2a2a2f;--soft2:#34343a;--hover:#2a2a2f;--code:#2a2a2f;
--hint-bg:#2d2614;--hint-fg:#f3dc9b;--note:#3a3216;--mark:#2b2614;--accent:#c9a23f;
--ok-bg:#163a26;--ok-fg:#8fe0b0;--warn-bg:#3a2c10;--warn-fg:#f4c46a;--bad-bg:#3d1a1d;--bad-fg:#ff9aa1;--info-bg:#18264a;--info-fg:#9cb8ff;
--pri-bg:#f2f2f5;--pri-fg:#111114;--shadow:0 0 0 .5px rgba(255,255,255,.07),0 10px 30px rgba(0,0,0,.35)}
*{box-sizing:border-box}html{scroll-behavior:smooth}button{padding:0}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/24px -apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,"PingFang SC","Noto Sans CJK SC",sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration-color:var(--muted);text-underline-offset:2px}
.layout{max-width:900px;margin:0 auto;padding:40px 24px 120px}
.layout.has-toc{max-width:1240px;display:grid;grid-template-columns:220px minmax(0,1fr);gap:32px}
nav.toc{position:sticky;top:24px;align-self:start;font-size:13px;max-height:calc(100vh - 48px);overflow:auto;line-height:20px}
nav.toc a{display:block;color:var(--muted);text-decoration:none;padding:12px;line-height:20px;border-radius:8px}
nav.toc a:hover,nav.toc a.on{background:var(--soft2);color:var(--fg)}
nav.toc .cnt{float:right;background:var(--accent);color:#111114;border-radius:999px;padding:0 8px;font-size:12px;line-height:20px}
/* reading canvas: the document is the page itself, not a card on a ground */
.doc{background:none;border-radius:0;box-shadow:none;padding:40px 48px;min-width:0}
h1{font-weight:400;font-size:20px;line-height:32px;letter-spacing:0;margin:0 0 12px}
h2{font-weight:500;font-size:16px;letter-spacing:0;margin:48px 0 8px;padding-top:8px;border-top:1px solid var(--line2);line-height:24px}
h3{font-weight:500;font-size:16px;margin:28px 0 8px;line-height:24px}
h4,h5,h6{font-weight:500;font-size:15px;margin:20px 0 4px;color:var(--fg2);line-height:24px}
p{margin:8px 0}ul,ol{margin:8px 0;padding-left:24px}li{margin:4px 0}
hr{border:0;border-top:1px solid var(--line2);margin:32px 0}
strong,b{font-weight:500}
code{font:13px/20px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code);border-radius:8px;padding:0px 4px}
pre{background:var(--soft);border-radius:12px;padding:16px 16px;overflow:auto;font-size:12px;line-height:20px}
pre code{background:none;padding:0;font-size:inherit}
.tw{overflow-x:auto;margin:12px -40px 12px 0;padding-right:40px}
table{width:100%;border-collapse:collapse;font-size:13px;line-height:20px}
th{text-align:left;font-weight:500;font-size:12px;color:var(--muted);padding:8px 12px 8px 0;white-space:nowrap;line-height:20px}
td{border-top:1px solid var(--line);padding:8px 12px 8px 0;vertical-align:top}
th,td{min-width:4.5em}th:first-child,td:first-child{min-width:6em}
.hint{background:var(--hint-bg);color:var(--hint-fg);border-radius:12px;padding:12px 16px;font-size:13px;margin:8px 0 16px;line-height:20px}
blockquote{margin:12px 0;padding:4px 0 4px 16px;border-left:3px solid var(--line);color:var(--muted)}
blockquote p{margin:4px 0}
.doc>h1+p,.doc>.meta+p{font-size:15px;line-height:24px;color:var(--fg);margin:4px 0 16px}
img{max-width:100%}
figure{margin:16px 0}
figure img,.doc>p>img{display:block;max-width:100%;border-radius:16px;box-shadow:none}
figure.shot{max-width:340px;margin:16px auto}figure.shot img{width:100%;border-radius:16px}
figure.dia{padding:8px;background:var(--soft);border-radius:16px}figure.dia img,figure.dia svg{width:100%;height:auto;display:block;box-shadow:none;border-radius:8px}
figcaption{margin-top:8px;color:var(--muted);font-size:13px;text-align:center;line-height:20px}
.inline-media video{display:block;width:100%;max-height:80vh;border-radius:16px;background:#000}
.inline-media audio{width:100%}
input[type=checkbox]{pointer-events:none;accent-color:#2e9e5b;margin:0 8px 0 0}
li:has(>input[type=checkbox]){list-style:none;margin-left:-20px}
/* layout blocks: stats, bars, timeline, split, cards, details, callouts, gallery */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:16px 0 20px}
.tile{background:var(--soft);border-radius:16px;padding:16px 16px}
.tile .tv{font-size:20px;line-height:24px;font-weight:500;letter-spacing:0;font-variant-numeric:tabular-nums}
.tile .tk{font-size:13px;color:var(--fg2);margin-top:4px;line-height:20px}.tile .tn{font-size:12px;color:var(--muted);line-height:20px}
.tile.key{background:var(--pri-bg);color:var(--pri-fg)}.tile.key .tk,.tile.key .tn{color:inherit;opacity:.72}
.callout{border-radius:16px;padding:12px 16px;margin:12px 0;background:var(--soft2)}
.callout .cl{font-size:12px;font-weight:500;letter-spacing:.04em;margin-bottom:4px;line-height:20px}
.callout p{margin:4px 0}
.callout.info{background:var(--info-bg)}.callout.info .cl{color:var(--info-fg)}
.callout.ok{background:var(--ok-bg)}.callout.ok .cl{color:var(--ok-fg)}
.callout.warn{background:var(--hint-bg)}.callout.warn .cl{color:var(--warn-fg)}
.callout.bad{background:var(--bad-bg)}.callout.bad .cl{color:var(--bad-fg)}
.bars{margin:16px 0;display:flex;flex-direction:column;gap:8px}
.bar-row{display:grid;grid-template-columns:minmax(80px,180px) 1fr 80px;gap:12px;align-items:center;font-size:13px;line-height:20px}
.bar-row .bt{height:10px;border-radius:999px;background:var(--soft2);overflow:hidden}
.bar-row .bt span{display:block;height:100%;border-radius:999px;background:var(--muted);opacity:.45}
.bar-row.key .bt span{background:var(--fg);opacity:1}.bar-row.key .bl{font-weight:500}
.bar-row .bv{text-align:right;font-variant-numeric:tabular-nums;color:var(--fg2)}
.timeline{list-style:none;margin:16px 0;padding:0}
.timeline .tl-item{position:relative;display:grid;grid-template-columns:110px 1fr;gap:12px;margin:0;padding:0 0 16px 24px}
.timeline .tl-item::before{content:"";position:absolute;left:5px;top:14px;bottom:-2px;width:2px;background:var(--line)}
.timeline .tl-item:last-child::before{display:none}
.timeline .tl-item::after{content:"";position:absolute;left:0;top:6px;width:12px;height:12px;border-radius:50%;border:2px solid var(--muted);background:var(--card)}
.timeline .done::after{background:#2e9e5b;border-color:#2e9e5b}
.timeline .now::after{background:var(--accent);border-color:var(--accent);box-shadow:0 0 0 4px var(--mark)}
.timeline .now .tlx{font-weight:500}
.timeline .blocked::after{background:var(--bad-fg);border-color:var(--bad-fg)}
.timeline .next .tlx{color:var(--fg2)}
.tlw{font-size:13px;color:var(--muted);padding-top:0px;font-variant-numeric:tabular-nums;line-height:20px}
.split{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start;margin:16px 0}
.split.media{grid-template-columns:5fr 7fr}.split.media:has(>.col.m:last-child){grid-template-columns:7fr 5fr}
.split .col>:first-child{margin-top:0}.split figure{margin:0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:16px 0}
.card{background:var(--soft);border-radius:16px;padding:16px 16px}
.card>:first-child{margin-top:0}.card>:last-child{margin-bottom:0}
.card h3,.card h4{margin:0 0 8px;font-size:15px;color:var(--fg);line-height:24px}
.card.rec{box-shadow:inset 0 0 0 2px #6fbf8f}
details.fold{background:var(--soft);border-radius:16px;margin:12px 0}
details.fold>summary{cursor:pointer;list-style:none;min-height:44px;display:flex;align-items:center;gap:8px;padding:0 16px;font-weight:500;font-size:15px;line-height:24px}
details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary::before{content:"\25B8";color:var(--muted);transition:transform .15s}
details.fold[open]>summary::before{transform:rotate(90deg)}
.fold-body{padding:0 16px 12px}.fold-body>:first-child{margin-top:0}
.gallery{display:flex;flex-wrap:wrap;gap:16px 12px;margin:16px 0;align-items:flex-start}
.gallery figure,.gallery figure.shot{margin:0;max-width:100%;flex:0 0 auto}
.gallery figure img,.gallery figure.shot img{height:280px;width:auto;max-width:100%;object-fit:contain;border-radius:12px;box-shadow:0 0 0 1px var(--line)}
.gallery figcaption{font-size:12px;line-height:20px}
.doc img{cursor:zoom-in}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
th.rec{color:var(--ok-fg)}td.rec,th.rec{background:color-mix(in srgb,var(--ok-bg) 45%,transparent)}
td .pill{white-space:nowrap}
pre{position:relative}
.copy{position:absolute;top:6px;right:6px;font:inherit;font-size:12px;border:0;border-radius:8px;padding:4px 12px;background:var(--card);color:var(--fg2);box-shadow:0 0 0 1px var(--line);cursor:pointer;opacity:0;transition:opacity .15s}
pre:hover .copy,.copy:focus{opacity:1}
@media (hover:none){.copy{opacity:.8}}
#lb{position:fixed;inset:0;z-index:50;background:rgba(10,10,12,.92);display:none;flex-direction:column;align-items:center;justify-content:center}
#lb.on{display:flex}#lb img{max-width:92vw;max-height:84vh;border-radius:8px;cursor:default}
#lb .cap{color:#ddd;font-size:13px;margin-top:12px;max-width:80vw;text-align:center;line-height:20px}
#lb button{position:absolute;width:44px;height:44px;border:0;border-radius:50%;background:rgba(255,255,255,.14);color:#fff;font-size:20px;cursor:pointer;line-height:28px}
#lb .x{top:16px;right:16px}#lb .pv{left:16px;top:50%}#lb .nx{right:16px;top:50%}
#lb .dl{position:absolute;top:16px;right:72px;height:44px;padding:0 16px;border-radius:22px;background:rgba(255,255,255,.14);color:#fff;font-size:14px;line-height:44px;text-decoration:none}
a.dl{font-size:13px;margin-left:4px}
.meta{display:flex;flex-wrap:wrap;gap:8px;align-items:center;color:var(--muted);font-size:13px;margin:0 0 20px;line-height:20px}
.pill{display:inline-block;border-radius:999px;padding:0px 12px;font-size:12px;background:var(--soft2);color:var(--fg2);line-height:20px}
.pill.ok{background:var(--ok-bg);color:var(--ok-fg)}.pill.warn{background:var(--warn-bg);color:var(--warn-fg)}
.pill.bad{background:var(--bad-bg);color:var(--bad-fg)}.pill.info{background:var(--info-bg);color:var(--info-fg)}
.muted{color:var(--muted);font-size:12px;line-height:20px}
/* assets that the text does not use */
.asset-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.asset-card{margin:0;background:var(--soft);border-radius:16px;overflow:hidden}
.asset-card figcaption{padding:12px 12px;font-size:12px;text-align:left;line-height:20px}
.asset-card img{border-radius:0;box-shadow:none;width:100%}
.asset-title{font-weight:500;color:var(--fg)}
.asset-preview{display:flex;align-items:center;justify-content:center;min-height:160px;text-decoration:none;color:inherit}
.asset-preview-media{padding:8px}.asset-preview-media video,.asset-preview-media audio{width:100%;max-height:240px}
.asset-ext{font-size:20px;font-weight:500;letter-spacing:1px;color:var(--muted);line-height:28px}
.asset-actions{display:flex;gap:12px;margin-top:8px}
/* decisions */
.dec{background:var(--soft);border-radius:16px;padding:16px 16px;margin:12px 0}
.dq{display:flex;gap:12px;align-items:flex-start}
.dq .no{flex:none;width:24px;height:24px;border-radius:50%;background:var(--pri-bg);color:var(--pri-fg);display:grid;place-items:center;font-size:12px;margin-top:4px;line-height:20px}
.opts{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 8px 36px}
.seg{font:inherit;font-size:13px;color:var(--fg);border:0;border-radius:999px;min-height:36px;padding:8px 16px;background:var(--card);box-shadow:0 0 0 1px var(--line);cursor:pointer}
.seg.rec{box-shadow:0 0 0 1px #6fbf8f}.seg.on{background:var(--pri-bg);color:var(--pri-fg);box-shadow:none}
.dnote{margin-left:36px;width:calc(100% - 34px);font:inherit;font-size:13px;color:var(--fg);border:0;border-radius:12px;padding:8px 12px;background:var(--card);box-shadow:0 0 0 1px var(--line)}
/* notes */
.blk{position:relative;border-radius:8px;transition:background .15s}
.blk:hover{background:var(--hover)}
.blk.has-c{background:var(--mark);box-shadow:-4px 0 0 var(--accent)}
tr.blk.has-c td:first-child{box-shadow:inset 4px 0 0 var(--accent)}
.cbtn{position:absolute;right:-36px;top:2px;width:28px;height:28px;border-radius:50%;border:0;background:var(--pri-bg);color:var(--pri-fg);font-size:15px;cursor:pointer;opacity:0;transition:opacity .15s;display:grid;place-items:center;z-index:2;line-height:24px}
.cbtn::after{content:'';position:absolute;inset:-8px;border-radius:50%}
.blk:hover>.cbtn,.cbtn:focus{opacity:1}
td.cbtd{width:0;min-width:0;padding:0;border:0;position:relative}
tr.blk .cbtn{right:-34px}
.stats>.blk>.cbtn,.cards>.blk>.cbtn{right:6px;top:6px}
.tile.key>.cbtn{background:var(--pri-fg);color:var(--pri-bg)}
#dclear{display:none}
.blk.tap{background:var(--hover);box-shadow:0 0 0 2px var(--line)}
/* The key tile keeps its dark fill on hover, tap and comment: the light hover fill made its light text unreadable. */
.tile.key.blk:hover,.tile.key.blk.tap,.tile.key.blk.has-c{background:var(--pri-bg)}
.tile.key.blk:hover{box-shadow:0 0 0 2px var(--line)}
#tapbar{position:absolute;z-index:20;display:none;gap:4px;padding:4px;border-radius:999px;background:var(--pri-bg);box-shadow:0 8px 24px rgba(0,0,0,.2)}
#tapbar button{font:inherit;font-size:15px;border:0;background:transparent;color:var(--pri-fg);border-radius:999px;min-height:36px;padding:0 16px;cursor:pointer}
#tapbar button+button{opacity:.75}
@media (hover:none){.cbtn,td.cbtd{display:none!important}}
.notes{margin:4px 0 8px;display:flex;flex-direction:column;gap:4px}
.note{font-size:13px;background:var(--note);border-radius:12px;padding:8px 12px;cursor:pointer;line-height:20px}
.note q{color:var(--muted);quotes:none}.note q::before{content:"\300C"}.note q::after{content:"\300D";margin-right:4px}
tr.nrow td{border-top:0;padding:0 0 8px}
#selbtn{position:absolute;z-index:20;display:none;background:var(--pri-bg);color:var(--pri-fg);border:0;border-radius:999px;padding:8px 12px;font:inherit;font-size:13px;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.18)}
#mask{position:fixed;inset:0;background:rgba(17,17,20,.28);display:none;z-index:30}
#composer{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(520px,calc(100vw - 32px));background:var(--card);border-radius:16px;padding:20px;z-index:31;display:none;box-shadow:0 20px 60px rgba(0,0,0,.25)}
#composer .lbl{font-size:12px;color:var(--muted);line-height:20px}
#composer .qt{font-size:13px;background:var(--soft);border-radius:12px;padding:8px 12px;margin:8px 0;max-height:120px;overflow:auto;line-height:20px}
#composer textarea{width:100%;min-height:110px;font:inherit;font-size:15px;color:var(--fg);border:0;border-radius:12px;padding:12px 12px;background:var(--soft2);resize:vertical}
#composer .row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
#drawer{position:fixed;top:0;right:0;bottom:0;width:min(420px,100vw);background:var(--card);box-shadow:-10px 0 40px rgba(0,0,0,.12);transform:translateX(100%);transition:transform .25s;z-index:25;display:flex;flex-direction:column}
#drawer.on{transform:none}
#drawer header{display:flex;align-items:center;padding:16px 20px;border-bottom:1px solid var(--line2);font-weight:500}
#drawer header .x{margin-left:auto}
#dlist{overflow:auto;padding:12px 20px 80px;font-size:13px;line-height:20px}
#dlist .it{padding:12px 0;border-bottom:1px solid var(--line2);cursor:pointer}#dlist .it .w{font-size:12px;color:var(--muted);line-height:20px}
#dlist h4{margin:16px 0 4px;font-size:12px;color:var(--muted);font-weight:500;line-height:20px}
.bar{position:fixed;left:0;right:0;bottom:0;z-index:22;background:color-mix(in srgb,var(--card) 88%,transparent);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);box-shadow:0 -1px 0 var(--line);display:none}
.bar.on{display:block}
.bar .in{max-width:1240px;margin:0 auto;padding:12px 24px;display:flex;align-items:center;gap:12px}
.bar .st{flex:1;font-size:15px;color:var(--fg2);min-width:0;line-height:24px}.bar .st b{color:var(--fg)}
.btn{font:inherit;font-size:15px;font-weight:500;border:0;border-radius:999px;min-height:44px;padding:0 20px;cursor:pointer;white-space:nowrap}
.btn.pri{background:var(--pri-bg);color:var(--pri-fg)}.btn.sec{background:var(--soft2);color:var(--fg)}.btn.dan{background:transparent;color:var(--bad-fg)}
.btn:active{transform:scale(.96)}
.toast{position:fixed;left:50%;bottom:84px;transform:translate(-50%,8px);background:var(--pri-bg);color:var(--pri-fg);font-size:13px;border-radius:12px;padding:8px 16px;opacity:0;transition:opacity .2s,transform .2s;pointer-events:none;z-index:40;line-height:20px}
.toast.on{opacity:1;transform:translate(-50%,0)}
@media (max-width:900px){.layout,.layout.has-toc{display:block;padding:16px 12px 120px}nav.toc{display:none}
.split,.split.media,.split.media:has(>.col.m:last-child){grid-template-columns:1fr}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.gallery figure img,.gallery figure.shot img{height:180px}
/* on a phone a gallery is one row that scrolls sideways: its height stays 180px while the pictures load, so the text below does not jump */
.gallery{flex-wrap:nowrap;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;padding-bottom:2px}.gallery::-webkit-scrollbar{display:none}.gallery figure img,.gallery figure.shot img{max-width:80vw;min-width:96px}
.timeline .tl-item{grid-template-columns:1fr;gap:0}.bar-row{grid-template-columns:90px 1fr 64px}
.layout,.layout.has-toc{padding:8px 8px 84px}.doc{padding:24px 32px 24px 16px;margin-right:0;border-radius:16px}h1{font-size:20px;line-height:28px}.cbtn,tr.blk .cbtn{right:-27px;width:22px;height:22px;font-size:12px;line-height:20px}.stats>.blk>.cbtn,.cards>.blk>.cbtn{right:4px;top:4px}.tw{margin-right:-32px;padding-right:32px}.bar .in{padding:8px 12px;gap:8px}.bar .st{font-size:12px;line-height:16px}.bar .st span{display:block;white-space:nowrap}.bar .st .sep{display:none}.bar .btn{min-height:40px;padding:0 12px;font-size:13px;line-height:20px}#clear{display:none}#dclear{display:inline-block;margin-left:auto}#drawer header .x{margin-left:8px}.toast{bottom:68px}}
@media (hover:none) and (max-width:900px){.doc{padding:24px 16px 24px}.tw{margin-right:0;padding-right:0}}

/* embedded in the app (?embed=1): no ground, card, contents or note bar; the app frames it */
/* transparent: the page shows the app's reading canvas through the frame, so no second ground shows (Spaces 7) */
html.embed,html.embed body{background:transparent}
html.embed .layout,html.embed .layout.has-toc{display:block;max-width:none;padding:0 16px}
html.embed nav.toc{display:none}
/* inside the app: the frame grows with the page, and like the app it shows no scrollbars; tables and code still scroll sideways */
html.embed,html.embed *{scrollbar-width:none}
html.embed ::-webkit-scrollbar{display:none;width:0;height:0}
html.embed{overflow-y:hidden}
html.embed .doc{padding:0;margin:0;border-radius:0;box-shadow:none;background:none}
html.embed .doc>.meta{display:none}
html.embed .bar,html.embed #drawer,html.embed .cbtn,html.embed td.cbtd{display:none!important}
html.embed .tw{margin-right:0;padding-right:0}
/* after the last decision: how many are picked, take all suggested options, send */
.decbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:12px 0 24px;padding:12px 16px;border-radius:16px;background:var(--soft)}
.decbar .dst{flex:1;min-width:120px;font-size:13px;color:var(--muted);line-height:20px}
.decbar .btn{min-height:40px}
/* contents on a phone: a sticky bar names the part you are reading; tap it for the list */
.secbar{display:none;position:sticky;top:0;z-index:15;background:color-mix(in srgb,var(--card) 92%,transparent);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);box-shadow:inset 0 -1px 0 var(--line2)}
.secbar>button{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;padding:0 16px;border:0;background:none;font:inherit;font-size:13px;color:var(--muted);cursor:pointer;text-align:left}
.secbar>button b{flex:1;min-width:0;font-weight:500;font-size:15px;color:var(--fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:24px}
.secbar>button::after{content:"";width:8px;height:8px;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(45deg);margin-top:-4px}
.secbar.open>button::after{transform:rotate(-135deg);margin-top:4px}
.seclist{display:none;max-height:60vh;overflow:auto;padding:0 16px 8px;border-top:1px solid var(--line2)}
.secbar.open .seclist{display:block}
.seclist a{display:block;min-height:44px;line-height:44px;color:var(--fg);text-decoration:none;font-size:15px;border-top:1px solid var(--line2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.seclist a:first-child{border-top:0}.seclist a.on{font-weight:500}
@media (max-width:900px){.secbar{display:block}h2{scroll-margin-top:56px}}
html.embed .secbar{display:none!important}
@media print{body{background:#fff}.doc{box-shadow:none;padding:0}nav.toc,.bar,.cbtn,#selbtn{display:none!important}}
`

/**
 * The note layer. Each paragraph, heading, list item, table row, figure and decision becomes a block that takes
 * a note (the + at its right, or a text selection). Notes and picks stay in this browser; "复制给 Claude" puts
 * all of them on the clipboard as one message. In a sandboxed page storage throws, so the notes last until reload.
 */
export const REPORT_JS = String.raw`(function(){
var EMBED=/[?&]embed=1/.test(location.search)||document.documentElement.classList.contains('embed'),THEME=(location.search.match(/[?&]theme=(dark|light)/)||[])[1];
if(EMBED)document.documentElement.classList.add('embed');
// links inside the page stay in the page; everything else opens outside the app (base target _blank)
if(EMBED)Array.prototype.forEach.call(document.querySelectorAll('a[href^="#"]'),function(x){x.target='_self'});if(THEME)document.documentElement.setAttribute('data-theme',THEME);
var doc=document.querySelector('.doc');if(!doc)return;
// the app sizes its frame to the page and takes quotes into its composer
function toApp(msg){try{parent.postMessage(msg,'*')}catch(e){}}
if(EMBED){var lastH=0,postH=function(){var h=Math.ceil(doc.getBoundingClientRect().bottom+(window.scrollY||0));if(h>0&&h!==lastH){lastH=h;toApp({type:'matemind-report-height',h:h})}};
  // the document's own bottom: documentElement.scrollHeight never drops below the frame, so a short reply kept a blank tail
  if(window.ResizeObserver)new ResizeObserver(postH).observe(doc);window.addEventListener('load',postH);postH();
  // the frame holds the wheel and the keys: pass sideways swipes and arrow keys to the app, which flips pages
  if(!window.__matemindFrameBridge){window.__matemindFrameBridge=1;
  var sideScroll=function(el,dx){for(;el&&el!==document.body&&el.nodeType===1;el=el.parentElement){if(el.scrollWidth>el.clientWidth+1){var ox=getComputedStyle(el).overflowX;if((ox==='auto'||ox==='scroll')&&(dx<0?el.scrollLeft>0:el.scrollLeft+el.clientWidth<el.scrollWidth-1))return true}}return false};
  window.addEventListener('wheel',function(e){if(Math.abs(e.deltaX)>Math.abs(e.deltaY)&&!sideScroll(e.target,e.deltaX)){e.preventDefault();toApp({type:'matemind-report-wheel',dx:e.deltaX,dy:e.deltaY})}else toApp({type:'matemind-report-scroll',dy:e.deltaY})},{passive:false});var tg=null;window.addEventListener('touchstart',function(e){if(e.touches.length!==1){tg=null;return}var t=e.touches[0];if(t.screenX<=24){tg=null;return}tg={x:t.screenX,y:t.screenY,lock:null,el:e.target}},{passive:true});window.addEventListener('touchmove',function(e){if(!tg||e.touches.length!==1)return;var t=e.touches[0],dx=t.screenX-tg.x,dy=t.screenY-tg.y;if(!tg.lock){if(Math.abs(dx)+Math.abs(dy)<8)return;var sel=String(window.getSelection?window.getSelection():'').trim();if(!sel&&Math.abs(dx)>Math.abs(dy)*1.15&&!sideScroll(tg.el,-dx)){tg.lock='x';toApp({type:'matemind-report-touch',phase:'start',x:tg.x})}else{tg.lock='y';return}}if(tg.lock==='x'){e.preventDefault();toApp({type:'matemind-report-touch',phase:'move',x:t.screenX})}},{passive:false});var tEnd=function(){if(tg&&tg.lock==='x')toApp({type:'matemind-report-touch',phase:'end'});tg=null};window.addEventListener('touchend',tEnd,{passive:true});window.addEventListener('touchcancel',tEnd,{passive:true});
  document.addEventListener('keydown',function(e){if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||(e.key!=='ArrowLeft'&&e.key!=='ArrowRight'))return;var t=e.target;if(t&&t.closest&&t.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"]'))return;toApp({type:'matemind-report-key',key:e.key})})}}
var KEY='matemind-report-notes:'+location.pathname;
var S={comments:[],decs:{},dnotes:{}};
try{var o=JSON.parse(localStorage.getItem(KEY)||'{}');if(o&&typeof o==='object'){S.comments=o.comments||[];S.decs=o.decs||{};S.dnotes=o.dnotes||{}}}catch(e){}
function persist(){try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}}
function save(){persist();render();paintDecbar();if(EMBED)notifyApp()}
function notifyApp(){toApp({type:'matemind-report-notes',count:S.comments.length,picked:Object.keys(S.decs).length,decisions:$$('.dec',doc).length,text:exportText()})}
function $(s){return document.querySelector(s)}function $$(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))}
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function mk(tag,attrs,html){var el=document.createElement(tag);for(var k in attrs)el.setAttribute(k,attrs[k]);if(html)el.innerHTML=html;return el}
function toast(t){var el=$('#toast');el.textContent=t;el.classList.add('on');clearTimeout(el._t);el._t=setTimeout(function(){el.classList.remove('on')},1800)}

// chrome: selection button, composer, drawer, bar, toast
document.body.appendChild(mk('button',{id:'selbtn',type:'button'},'批注所选'));
document.body.appendChild(mk('div',{id:'mask'}));
document.body.appendChild(mk('div',{id:'composer',role:'dialog','aria-label':'写批注'},'<div class="lbl" id="c-where"></div><div class="qt" id="c-quote"></div><textarea id="c-text" placeholder="写下意见、问题或要改成什么（⌘/Ctrl + Enter 保存）"></textarea><div class="row"><button class="btn dan" id="c-del" type="button">删除</button><span style="flex:1"></span><button class="btn sec" id="c-cancel" type="button">取消</button><button class="btn pri" id="c-save" type="button">保存</button></div>'));
document.body.appendChild(mk('aside',{id:'drawer'},'<header>全部批注与选择<button class="btn dan" id="dclear" type="button">清空</button><button class="btn sec x" id="dx" type="button">关闭</button></header><div id="dlist"></div>'));
document.body.appendChild(mk('div',{'class':'bar'},'<div class="in"><div class="st" id="st"></div><button class="btn sec" id="open" type="button">查看全部</button><button class="btn dan" id="clear" type="button">清空</button><button class="btn pri" id="copy" type="button">复制给 Claude</button><button class="btn pri" id="send" type="button" style="display:none">发回会话</button></div>'));
document.body.appendChild(mk('div',{'class':'toast',id:'toast'}));

// table of contents from the h2s, once there are three
var h2s=$$('h2',doc);
h2s.forEach(function(h,i){if(!h.id)h.id='s'+(i+1)});
var toc=document.querySelector('nav.toc');
if(h2s.length>=3){
  if(EMBED){
    // the app shows the contents and scrolls; it needs the parts and where they are
    var postToc=function(){toApp({type:'matemind-report-toc',items:h2s.map(function(h){return {id:h.id,title:plain(h),top:Math.round(h.getBoundingClientRect().top+window.scrollY)}})})};
    if(window.ResizeObserver)new ResizeObserver(postToc).observe(document.body);window.addEventListener('load',postToc);postToc();
  }else{
    var sb=mk('div',{'class':'secbar'});sb.innerHTML='<button type="button"><span>目录</span><b></b><span class="sc"></span></button><div class="seclist"></div>';
    var sl=sb.querySelector('.seclist'),sbb=sb.querySelector('b'),sbc=sb.querySelector('.sc');
    h2s.forEach(function(h){var a=mk('a',{href:'#'+h.id});a.textContent=plain(h);a.addEventListener('click',function(){sb.classList.remove('open')});sl.appendChild(a)});
    sb.querySelector('button').addEventListener('click',function(){sb.classList.toggle('open')});
    document.body.insertBefore(sb,document.body.firstChild);
    var curSec=function(){var y=window.scrollY+64,k=-1;h2s.forEach(function(h,i){if(h.getBoundingClientRect().top+window.scrollY<=y)k=i});
      sbb.textContent=k<0?'':plain(h2s[k]);sbc.textContent=k<0?h2s.length+' 节':(k+1)+'/'+h2s.length;
      $$('a',sl).forEach(function(a,i){a.classList.toggle('on',i===k)})};
    window.addEventListener('scroll',curSec,{passive:true});curSec();
  }
}
if(!toc&&h2s.length>=3&&doc.parentElement.classList.contains('layout')){
  toc=mk('nav',{'class':'toc'});
  h2s.forEach(function(h){var a=mk('a',{href:'#'+h.id});a.textContent=h.textContent;toc.appendChild(a)});
  doc.parentElement.insertBefore(toc,doc);doc.parentElement.classList.add('has-toc');
}

// tall screenshots (phones) show narrow; wide ones use the full width
$$('img',doc).forEach(function(img){
  function fit(){var f=img.closest('figure');if(f&&img.naturalHeight>img.naturalWidth*1.4)f.classList.add('shot')}
  if(img.complete)fit();else img.addEventListener('load',fit);
});
// tables scroll on a phone
$$('table',doc).forEach(function(t){if(!t.parentElement.classList.contains('tw')){var w=mk('div',{'class':'tw'});t.parentNode.insertBefore(w,t);w.appendChild(t)}});
// tables: numbers align right, status words become pills, a (推荐) column is marked
var TONES={'通过':'ok','完成':'ok','已完成':'ok','已上线':'ok','正常':'ok','成功':'ok','pass':'ok','done':'ok','ok':'ok','✅':'ok',
'失败':'bad','阻塞':'bad','错误':'bad','不通过':'bad','fail':'bad','failed':'bad','error':'bad','blocked':'bad','❌':'bad',
'进行中':'warn','待定':'warn','待确认':'warn','部分':'warn','风险':'warn','pending':'warn','wip':'warn','⚠️':'warn',
'未开始':'','跳过':'','不适用':'','n/a':'','skip':''};
var NUM=/^[-+~≈]?[\d,.]+\s*(%|ms|s|秒|分钟|小时|天|元|美元|件|个|次|条|份|万|亿|k|K|M|MB|GB|x|倍)?$/;
$$('table',doc).forEach(function(t){
  var heads=$$('thead th',t),rows=$$('tbody tr',t);
  heads.forEach(function(th,i){
    var col=rows.map(function(r){return r.cells[i]}).filter(Boolean);
    var vals=col.map(function(c){return c.textContent.trim()}).filter(Boolean);
    if(vals.length&&vals.every(function(v){return NUM.test(v)})){th.classList.add('num');col.forEach(function(c){c.classList.add('num')})}
    if(/推荐|recommended/i.test(th.textContent)){th.classList.add('rec');col.forEach(function(c){c.classList.add('rec')})}
  });
  rows.forEach(function(r){$$('td',r).forEach(function(c){var v=c.textContent.trim(),k=v.toLowerCase();
    if(c.children.length===0&&Object.prototype.hasOwnProperty.call(TONES,k))c.innerHTML='<span class="pill'+(TONES[k]?' '+TONES[k]:'')+'">'+esc(v)+'</span>'})});
});
// copy button on code
$$('pre',doc).forEach(function(pre){var b=mk('button',{'class':'copy',type:'button'});b.textContent='复制';
  b.addEventListener('click',function(e){e.stopPropagation();var code=pre.querySelector('code'),t=(code||pre).textContent;
    var done=function(){b.textContent='已复制';setTimeout(function(){b.textContent='复制'},1500)};
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).then(done,done);else done()});
  pre.appendChild(b)});
// lightbox: click an image to see it large; arrows move within its gallery
var lb=mk('div',{id:'lb',role:'dialog','aria-label':'查看图片'},'<img alt=""><div class="cap"></div><a class="dl" download>下载</a><button class="x" type="button" aria-label="关闭">×</button><button class="pv" type="button" aria-label="上一张">‹</button><button class="nx" type="button" aria-label="下一张">›</button>');
document.body.appendChild(lb);var lbSet=[],lbAt=0;
function dlUrl(src){var u=new URL(src,location.href);if(/\/share\/r\/[^/]+\/assets\//.test(u.pathname))u.searchParams.set('download','1');return u.href}
function capOf(img){var f=img.closest('figure'),c=f&&f.querySelector('figcaption');return c?c.textContent:(img.alt||'')}
function lbShow(i){lbAt=(i+lbSet.length)%lbSet.length;var img=lbSet[lbAt];lb.querySelector('img').src=img.currentSrc||img.src;lb.querySelector('.dl').href=dlUrl(img.currentSrc||img.src);
  var f=img.closest('figure'),c=f&&f.querySelector('figcaption');lb.querySelector('.cap').textContent=c?c.textContent:(img.alt||'');
  lb.querySelector('.pv').style.display=lb.querySelector('.nx').style.display=lbSet.length>1?'':'none';lb.classList.add('on')}
function lbClose(){lb.classList.remove('on')}
$$('img',doc).forEach(function(img){if(img.closest('a'))return;img.addEventListener('click',function(){
  var g=img.closest('.gallery');lbSet=g?$$('img',g):[img];
  // Inside the app the frame is as tall as the report, so a fixed viewer here would sit off screen: the app shows it.
  if(EMBED){toApp({type:'matemind-report-image',index:lbSet.indexOf(img),items:lbSet.map(function(x){var src=new URL(x.currentSrc||x.src,location.href).href;return{src:src,caption:capOf(x),download:dlUrl(src)}})});return}
  lbShow(lbSet.indexOf(img))})});
lb.addEventListener('click',function(e){if(e.target===lb)lbClose()});
lb.querySelector('.x').onclick=lbClose;lb.querySelector('.pv').onclick=function(){lbShow(lbAt-1)};lb.querySelector('.nx').onclick=function(){lbShow(lbAt+1)};
document.addEventListener('keydown',function(e){if(!lb.classList.contains('on'))return;if(e.key==='Escape')lbClose();if(e.key==='ArrowLeft')lbShow(lbAt-1);if(e.key==='ArrowRight')lbShow(lbAt+1)});
// the table of contents follows the section in view
if(toc&&'IntersectionObserver' in window){var links={};$$('a',toc).forEach(function(a){links[a.getAttribute('href').slice(1)]=a});
  var io=new IntersectionObserver(function(es){es.forEach(function(en){if(en.isIntersecting){$$('a.on',toc).forEach(function(a){a.classList.remove('on')});var a=links[en.target.id];if(a)a.classList.add('on')}})},{rootMargin:'0px 0px -70% 0px'});
  h2s.forEach(function(h){io.observe(h)})}
// local time
$$('time[data-local]').forEach(function(t){var d=new Date(t.getAttribute('datetime'));if(!isNaN(d))t.textContent=d.toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})});

// blocks
function plain(el){var c=el.cloneNode(true);$$('.cbtn,.notes',c).forEach(function(x){x.remove()});return c.textContent.trim()}
function sectionOf(el){var n=el;while(n&&n.parentElement&&n.parentElement!==doc)n=n.parentElement;var p=n;while(p&&p.tagName!=='H2')p=p.previousElementSibling;return p}
var n=0;
$$('h2,h3,h4,p,li,tbody tr,figure,pre,blockquote,.dec,.callout,.tile,.card,.bar-row,details.fold',doc).forEach(function(el){
  if(el.closest('.blk')&&!el.matches('li,tbody tr'))return; // a paragraph in a list item belongs to the item
  if(el.matches('li')&&el.querySelector('li'))return;
  if(el.matches('p')&&!el.textContent.trim()&&!el.querySelector('img'))return;
  n++;el.classList.add('blk');el.dataset.cid='b'+n;
  var sec=sectionOf(el),st=sec?plain(sec):'';
  var txt=(el.matches('tbody tr')?(el.cells[0]?el.cells[0].textContent:''):(el.dataset.dec||el.textContent)).trim().replace(/\s+/g,' ').slice(0,24);
  el.dataset.label=(st&&el!==sec?st+' · ':'')+txt;
  var b=mk('button',{'class':'cbtn',type:'button',title:'批注这里'});b.textContent='+';
  b.addEventListener('click',function(e){e.stopPropagation();openComposer(el.dataset.cid,'')});
  if(el.tagName==='TR'){var td=mk('td',{'class':'cbtd'});td.appendChild(b);el.appendChild(td)}else el.appendChild(b);
});

// touch: no + beside each block. Tap a block, then 批注 or 复制 in the pill under it.
var TOUCH=EMBED||!!(window.matchMedia&&matchMedia('(hover: none)').matches),tapped=null;
var tapbar=mk('div',{id:'tapbar'},'<button type="button" data-a="note">批注</button>'+'<button type="button" data-a="copy">复制</button>');document.body.appendChild(tapbar);
function copyText(t){function fb(){var ta=mk('textarea');ta.style.cssText='position:fixed;left:-9999px;top:0';ta.value=t;document.body.appendChild(ta);ta.select();try{document.execCommand('copy')}catch(e){}ta.remove()}
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).catch(fb);else fb()}
function untap(){if(tapped)tapped.classList.remove('tap');tapped=null;tapbar.style.display='none'}
function tapOn(el){untap();tapped=el;el.classList.add('tap');tapbar.style.display='flex';
  var r=el.getBoundingClientRect(),d=doc.getBoundingClientRect(),w=tapbar.offsetWidth,h=tapbar.offsetHeight;
  var y=Math.max(r.top+6,Math.min(r.bottom+6,innerHeight-h-80)),x=Math.max(d.left+8,Math.min(r.right-w,d.right-w-8));
  tapbar.style.top=(scrollY+y)+'px';tapbar.style.left=(scrollX+x)+'px'}
if(TOUCH){
  doc.addEventListener('click',function(e){
    if(String(window.getSelection?window.getSelection():'').trim())return;
    if(e.target.closest('a,button,input,textarea,select,summary,img,video,audio,.notes'))return;
    var el=e.target.closest('.blk[data-cid]');if(!el)return;
    if(el===tapped)untap();else tapOn(el)});
  document.addEventListener('click',function(e){if(tapped&&!e.target.closest('.doc,#tapbar'))untap()});
  tapbar.addEventListener('click',function(e){var a=e.target.closest('button');if(!a||!tapped)return;var el=tapped;untap();
    if(a.dataset.a==='note')openComposer(el.dataset.cid,'');else{copyText(plain(el));toast('已复制这一段')}});
  try{if(!localStorage.getItem('matemind-report-taphint')){localStorage.setItem('matemind-report-taphint','1');setTimeout(function(){toast('点任意一段，就能批注或复制')},1200)}}catch(e){}
}

// selection note
var selbtn=$('#selbtn'),selCtx=null;
function onSel(){
  var s=window.getSelection(),t=s&&s.toString().trim();
  if(!t||!s.rangeCount){selbtn.style.display='none';return}
  var node=s.anchorNode&&(s.anchorNode.nodeType===1?s.anchorNode:s.anchorNode.parentElement);
  var blk=node&&node.closest('.doc .blk[data-cid]');if(!blk){selbtn.style.display='none';return}
  var r=s.getRangeAt(0).getBoundingClientRect();
  selCtx={cid:blk.dataset.cid,quote:t.slice(0,300)};
  selbtn.style.left=(window.scrollX+r.left+r.width/2-50)+'px';selbtn.style.top=(window.scrollY+r.bottom+8)+'px';selbtn.style.display='block';
}
document.addEventListener('mouseup',function(){setTimeout(onSel,0)});
document.addEventListener('touchend',function(){setTimeout(onSel,250)});
selbtn.addEventListener('mousedown',function(e){e.preventDefault()});
selbtn.addEventListener('click',function(){if(selCtx)openComposer(selCtx.cid,selCtx.quote);selbtn.style.display='none';window.getSelection().removeAllRanges()});

// composer
var editing=null;
function byCid(cid){return document.querySelector('[data-cid="'+cid+'"]')}
var noteAck=false;
function openComposer(cid,quote,existing,local){
  if(EMBED&&!local){var at=byCid(cid);noteAck=false;toApp({type:'matemind-report-note-request',cid:cid,label:at?at.dataset.label:'',quote:quote||'',text:existing?existing.text:'',id:existing?existing.id:null});
    setTimeout(function(){if(!noteAck)openComposer(cid,quote,existing,true)},600);return}
  var el=byCid(cid);editing={cid:cid,quote:quote,id:existing?existing.id:null};
  $('#c-where').textContent=el?el.dataset.label:'';
  $('#c-quote').style.display=quote?'block':'none';$('#c-quote').textContent=quote?'「'+quote+'」':'';
  $('#c-text').value=existing?existing.text:'';
  $('#c-del').style.display=existing?'inline-block':'none';
  if(EMBED){var cb=$('#composer'),near=byCid(cid);cb.style.position='absolute';cb.style.top=(window.scrollY+(near?near.getBoundingClientRect().bottom:0)+8)+'px';cb.style.transform='translateX(-50%)'}
  $('#mask').style.display='block';$('#composer').style.display='block';setTimeout(function(){$('#c-text').focus()},30);
}
function closeComposer(){$('#mask').style.display='none';$('#composer').style.display='none';editing=null}
$('#mask').onclick=closeComposer;$('#c-cancel').onclick=closeComposer;
$('#c-save').onclick=function(){
  var t=$('#c-text').value.trim();if(!t){toast('先写点什么');return}
  if(editing.id){S.comments.forEach(function(c){if(c.id===editing.id)c.text=t})}
  else{var el=byCid(editing.cid);S.comments.push({id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),cid:editing.cid,label:el?el.dataset.label:'',quote:editing.quote,text:t,ts:Date.now()})}
  closeComposer();save();toast('已保存批注');
};
$('#c-del').onclick=function(){var id=editing.id;S.comments=S.comments.filter(function(c){return c.id!==id});closeComposer();save();toast('已删除')};
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeComposer();if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&editing)$('#c-save').click()});

// decisions
var decs=$$('.dec',doc);
var decbar=null;
if(decs.length){
  decbar=mk('div',{'class':'decbar'},'<span class="dst"></span><button class="btn sec" type="button" data-a="rec">全部按推荐</button><button class="btn pri" type="button" data-a="send">确认发送</button>');
  var lastDec=decs[decs.length-1];lastDec.parentNode.insertBefore(decbar,lastDec.nextSibling);
  decbar.querySelector('[data-a="rec"]').addEventListener('click',function(){
    decs.forEach(function(d){var r=d.querySelector('.seg.rec');if(r&&!S.decs[d.dataset.dec])S.decs[d.dataset.dec]=r.dataset.opt});save()});
  decbar.querySelector('[data-a="send"]').addEventListener('click',function(){
    if(!Object.keys(S.decs).length&&!S.comments.length){toast('还没有选');return}
    if(EMBED){toApp({type:'matemind-report-send',text:exportText()});return}
    var sb2=$('#send');if(sb2&&sb2.style.display!=='none')sb2.click();else $('#copy').click()});
}
function paintDecbar(){if(!decbar)return;var n=Object.keys(S.decs).length;
  decbar.querySelector('.dst').textContent='待决已选 '+n+'/'+decs.length+(S.comments.length?' · 批注 '+S.comments.length+' 条':'');
  decbar.querySelector('[data-a="send"]').textContent=EMBED||($('#send')&&$('#send').style.display!=='none')?'确认发送':'确认并复制'}
decs.forEach(function(d){
  var k=d.dataset.dec;
  $$('.seg',d).forEach(function(b){b.addEventListener('click',function(e){e.stopPropagation();if(S.decs[k]===b.dataset.opt)delete S.decs[k];else S.decs[k]=b.dataset.opt;save()})});
  var inp=d.querySelector('.dnote');if(!inp)return;
  if(S.dnotes[k])inp.value=S.dnotes[k];
  inp.addEventListener('input',function(){if(inp.value.trim())S.dnotes[k]=inp.value;else delete S.dnotes[k];persist()});
  inp.addEventListener('change',save);
});

function order(cid){return +String(cid).slice(1)}
function sorted(){return S.comments.slice().sort(function(a,b){return order(a.cid)-order(b.cid)||a.ts-b.ts})}
function render(){
  $$('.notes,.nrow').forEach(function(x){x.remove()});$$('.has-c').forEach(function(x){x.classList.remove('has-c')});
  var by={};S.comments.forEach(function(c){(by[c.cid]=by[c.cid]||[]).push(c)});
  Object.keys(by).forEach(function(cid){
    var el=byCid(cid);if(!el)return;el.classList.add('has-c');
    var box=mk('div',{'class':'notes'});
    by[cid].forEach(function(c){var x=mk('div',{'class':'note'},(c.quote?'<q>'+esc(c.quote)+'</q>':'')+esc(c.text));x.onclick=function(e){e.stopPropagation();openComposer(cid,c.quote,c)};box.appendChild(x)});
    if(el.tagName==='TR'){var tr=mk('tr',{'class':'nrow'}),td=mk('td');td.colSpan=el.children.length;td.appendChild(box);tr.appendChild(td);el.after(tr)}
    else if(el.tagName==='LI'||el.classList.contains('dec'))el.appendChild(box);
    else el.after(box);
  });
  $$('.dec',doc).forEach(function(d){$$('.seg',d).forEach(function(b){b.classList.toggle('on',S.decs[d.dataset.dec]===b.dataset.opt)})});
  if(toc)$$('a',toc).forEach(function(a){
    var h=document.getElementById(a.getAttribute('href').slice(1)),k=0;
    S.comments.forEach(function(c){var el=byCid(c.cid);if(el&&(el===h||sectionOf(el)===h))k++});
    var cnt=a.querySelector('.cnt');if(k){if(!cnt){cnt=mk('span',{'class':'cnt'});a.appendChild(cnt)}cnt.textContent=k}else if(cnt)cnt.remove();
  });
  var nD=Object.keys(S.decs).length;
  $('#st').innerHTML=(TOUCH&&!S.comments.length?'<span>点任意一段可批注</span>':'<span>批注 <b>'+S.comments.length+'</b> 条</span>')+(decs.length?'<span class="sep"> · </span><span>待决已选 <b>'+nD+'</b>/'+decs.length+'</span>':'');
  $('.bar').classList.toggle('on',S.comments.length>0||decs.length>0);
  renderDrawer();
}
function renderDrawer(){
  var h='',cs=sorted();
  if(cs.length)h+='<h4>批注</h4>'+cs.map(function(c){return '<div class="it" data-go="'+c.cid+'"><div class="w">'+esc(c.label)+'</div>'+(c.quote?'<div class="w">「'+esc(c.quote)+'」</div>':'')+'<div>'+esc(c.text)+'</div></div>'}).join('');
  var ds=decs.filter(function(d){return S.decs[d.dataset.dec]||S.dnotes[d.dataset.dec]});
  if(ds.length)h+='<h4>待决问题</h4>'+ds.map(function(d){var k=d.dataset.dec;return '<div class="it" data-go="'+d.dataset.cid+'">'+esc(k)+'：<b>'+esc(S.decs[k]||'未选')+'</b>'+(S.dnotes[k]?'<div>'+esc(S.dnotes[k])+'</div>':'')+'</div>'}).join('');
  var L=$('#dlist');L.innerHTML=h||'<p class="muted">'+(TOUCH?'还没有批注。点任意一段，再点「批注」；或者长按选中文字，点「批注所选」。':'还没有批注。把鼠标移到任何一段、一行上，点右侧的「+」；或者选中一段文字，点「批注所选」。')+'</p>';
  $$('[data-go]',L).forEach(function(it){it.onclick=function(){var el=byCid(it.dataset.go);if(el){$('#drawer').classList.remove('on');el.scrollIntoView({block:'center'})}}});
}
$('#open').onclick=function(){$('#drawer').classList.add('on')};$('#dx').onclick=function(){$('#drawer').classList.remove('on')};
function exportText(){
  var h1=document.querySelector('h1'),cs=sorted(),lines=['《'+(h1?h1.textContent.trim():document.title)+'》批注',(/^https?:/.test(location.protocol)?location.origin+location.pathname:''),''];
  lines.push('一、批注（'+cs.length+' 条）');
  cs.forEach(function(c,i){lines.push((i+1)+'. 【'+c.label+'】'+(c.quote?'引文「'+c.quote+'」：':'')+c.text)});
  if(!cs.length)lines.push('（无）');
  if(decs.length){lines.push('','二、待决问题');decs.forEach(function(d,i){var k=d.dataset.dec;lines.push((i+1)+'. '+k+'：'+(S.decs[k]||'未选')+(S.dnotes[k]?'（'+S.dnotes[k]+'）':''))})}
  return lines.join('\n');
}
$('#copy').onclick=function(){
  var t=exportText();
  function fallback(){var ta=mk('textarea');ta.style.cssText='position:fixed;left:-9999px;top:0';ta.value=t;document.body.appendChild(ta);ta.select();try{document.execCommand('copy')}catch(e){}ta.remove()}
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(t).catch(fallback);else fallback();
  toast('已复制，粘贴发给 Claude 即可');
};
// Send to the session. Only the signed-in owner can: the page borrows the Matemind web login kept in this
// browser (same site). Anyone else, and a sandboxed page, keeps "复制给 Claude".
var TOKEN=(location.pathname.match(/^\/share\/r\/([A-Za-z0-9_-]{16,})$/)||[])[1];
function keysWith(prefix){var out=[];try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&k.indexOf(prefix)===0)out.push(localStorage.getItem(k))}}catch(e){}return out}
function cachedJwt(){var found=null;keysWith('matemind_auth_cache::').forEach(function(raw){try{var t=JSON.parse(raw).token,p=JSON.parse(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));if(p.exp*1000>Date.now()+60000)found=t}catch(e){}});return found}
function freshJwt(){var keys=keysWith('matemind_access_token::');if(!keys.length)return Promise.reject(new Error('没有登录 Matemind'));
  return fetch('/api/auth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accessToken:keys[0]})}).then(function(r){if(!r.ok)throw new Error('登录失效');return r.json()}).then(function(j){return j.token})}
function postNotes(jwt,text){return fetch('/api/report-shares/'+encodeURIComponent(TOKEN)+'/notes',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+jwt},body:JSON.stringify({text:text})})}
var canSend=!!TOKEN&&(!!cachedJwt()||keysWith('matemind_access_token::').length>0);
if(canSend){$('#send').style.display='';$('#copy').className='btn sec'}
// The signed-in owner opened the page: the report leaves 报告未看 on the staff page. Silent when it cannot.
paintDecbar();
$('#send').onclick=function(){
  if(!S.comments.length&&!Object.keys(S.decs).length&&!Object.keys(S.dnotes).length){toast('还没有批注或选择');return}
  var btn=$('#send'),text=exportText();btn.disabled=true;btn.textContent='发送中…';
  var first=cachedJwt();
  (first?postNotes(first,text).then(function(r){return r.status===401?freshJwt().then(function(j){return postNotes(j,text)}):r}):freshJwt().then(function(j){return postNotes(j,text)}))
  .then(function(r){if(r.ok)return;return r.json().catch(function(){return{}}).then(function(e){throw new Error(e.error||('HTTP '+r.status))})})
  .then(function(){S.sentAt=Date.now();persist();toast('已发回会话')})
  .catch(function(e){$('#copy').click();toast('没发出去（'+e.message+'），已复制，请粘贴给会话')})
  .then(function(){btn.disabled=false;btn.textContent='发回会话'});
};
$('#dclear').onclick=function(){$('#clear').onclick()};
$('#clear').onclick=function(){if(confirm('清空本页所有批注和选择？')){S={comments:[],decs:{},dnotes:{}};$$('.dnote').forEach(function(i){i.value=''});save();toast('已清空')}};
if(EMBED){
  window.addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data||{};
    if(d.type==='matemind-report-note-ack'){noteAck=true}
    else if(d.type==='matemind-report-note-save'&&d.text){
      if(d.id){S.comments.forEach(function(c){if(c.id===d.id)c.text=d.text})}
      else{var el=byCid(d.cid);S.comments.push({id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),cid:d.cid,label:el?el.dataset.label:'',quote:d.quote||'',text:d.text,ts:Date.now()})}
      save()}
    else if(d.type==='matemind-report-note-delete'){S.comments=S.comments.filter(function(c){return c.id!==d.id});save()}
    else if(d.type==='matemind-report-notes-clear'){S={comments:[],decs:{},dnotes:{}};$$('.dnote').forEach(function(i){i.value=''});save()}
  });
  setTimeout(notifyApp,0);
}
render();
})();`

/**
 * Added to a report's own full HTML page when the app shows it (?embed=1). Such a page may not load the kit, so
 * without this the app never learns its height: the frame stays at its first 480px and the page scrolls inside it
 * with its own scrollbar. This posts the height, hides scrollbars like the app, and passes sideways swipes and
 * arrow keys to the app as the kit does. When the page loads the kit too, only one of them forwards.
 */
export const EMBED_PAGE_JS = String.raw`(function(){
function toApp(m){try{parent.postMessage(m,'*')}catch(e){}}
var st=document.createElement('style');st.textContent='html,html *{scrollbar-width:none}html ::-webkit-scrollbar{display:none;width:0;height:0}html{overflow-y:hidden}';(document.head||document.documentElement).appendChild(st);
var last=0;function contentH(){var b=document.body;if(!b)return document.documentElement.scrollHeight;var cs=getComputedStyle(b);return b.getBoundingClientRect().bottom+(window.scrollY||0)+(parseFloat(cs.marginBottom)||0)}
function postH(){var h=Math.min(200000,Math.ceil(contentH()));if(h>0&&Math.abs(h-last)>1){last=h;toApp({type:'matemind-report-height',h:h})}}
if(window.ResizeObserver){var ro=new ResizeObserver(postH);ro.observe(document.documentElement);if(document.body)ro.observe(document.body)}
window.addEventListener('load',postH);document.addEventListener('DOMContentLoaded',postH);postH();
Array.prototype.forEach.call(document.images||[],function(im){if(!im.complete)im.addEventListener('load',postH)});
if(window.__matemindFrameBridge)return;window.__matemindFrameBridge=1;
function sideScroll(el,dx){for(;el&&el!==document.body&&el.nodeType===1;el=el.parentElement){if(el.scrollWidth>el.clientWidth+1){var ox=getComputedStyle(el).overflowX;if((ox==='auto'||ox==='scroll')&&(dx<0?el.scrollLeft>0:el.scrollLeft+el.clientWidth<el.scrollWidth-1))return true}}return false}
window.addEventListener('wheel',function(e){if(Math.abs(e.deltaX)>Math.abs(e.deltaY)&&!sideScroll(e.target,e.deltaX)){e.preventDefault();toApp({type:'matemind-report-wheel',dx:e.deltaX,dy:e.deltaY})}else toApp({type:'matemind-report-scroll',dy:e.deltaY})},{passive:false});var tg=null;window.addEventListener('touchstart',function(e){if(e.touches.length!==1){tg=null;return}var t=e.touches[0];if(t.screenX<=24){tg=null;return}tg={x:t.screenX,y:t.screenY,lock:null,el:e.target}},{passive:true});window.addEventListener('touchmove',function(e){if(!tg||e.touches.length!==1)return;var t=e.touches[0],dx=t.screenX-tg.x,dy=t.screenY-tg.y;if(!tg.lock){if(Math.abs(dx)+Math.abs(dy)<8)return;var sel=String(window.getSelection?window.getSelection():'').trim();if(!sel&&Math.abs(dx)>Math.abs(dy)*1.15&&!sideScroll(tg.el,-dx)){tg.lock='x';toApp({type:'matemind-report-touch',phase:'start',x:tg.x})}else{tg.lock='y';return}}if(tg.lock==='x'){e.preventDefault();toApp({type:'matemind-report-touch',phase:'move',x:t.screenX})}},{passive:false});var tEnd=function(){if(tg&&tg.lock==='x')toApp({type:'matemind-report-touch',phase:'end'});tg=null};window.addEventListener('touchend',tEnd,{passive:true});window.addEventListener('touchcancel',tEnd,{passive:true});
document.addEventListener('keydown',function(e){if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||(e.key!=='ArrowLeft'&&e.key!=='ArrowRight'))return;var t=e.target;if(t&&t.closest&&t.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"]'))return;toApp({type:'matemind-report-key',key:e.key})});
})()`

/** A report's own page as the app shows it: the page, with EMBED_PAGE_JS at the end of its body. */
export function embedFullPage(html: string): string {
    const script = `<script>${EMBED_PAGE_JS}</script>`
    const at = html.toLowerCase().lastIndexOf('</body>')
    return at < 0 ? html + script : html.slice(0, at) + script + html.slice(at)
}
