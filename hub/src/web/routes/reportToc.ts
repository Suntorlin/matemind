/**
 * The contents of a report: "##", "###" and "####", as a column beside the text and, on a phone, as a bar that opens
 * a full-screen list. Both are the same list. Part of the report kit: reportTheme.ts puts it into REPORT_CSS and REPORT_JS.
 *
 * Links to a part: "##" keeps #s1, #s2 … (its place in the report). A numbered sub-heading ("3.1 …") is #3.1, any other
 * one is a short hash of its words. The address follows the reader, so a copied address opens at the part being read.
 */

// ASCII only, see REPORT_CSS.
export const TOC_CSS = String.raw`
/* contents: a column beside the text; the current part has a ground and a heavier type */
.layout.has-toc{max-width:1240px;display:grid;grid-template-columns:240px minmax(0,1fr);gap:32px}
html:has(.layout.has-toc){scroll-behavior:auto} /* the script decides: a near part scrolls smoothly, a far one and the way back are instant */
:is(h2,h3,h4):focus,.doc:focus{outline:none}
h2,h3,h4{scroll-margin-top:32px}
.skip{position:absolute;left:16px;top:-80px;z-index:50;background:var(--pri-bg);color:var(--pri-fg);padding:12px 16px;border-radius:999px;font-size:15px;line-height:20px;text-decoration:none}
.skip:focus{top:16px}
nav.toc{position:sticky;top:24px;align-self:start;max-height:calc(100vh - 48px);overflow-y:auto;overscroll-behavior:contain;padding:0 0 8px;scrollbar-width:none}
nav.toc::-webkit-scrollbar{display:none}
nav.toc ol{list-style:none;margin:0;padding:0}nav.toc li{margin:0}
nav.toc .toc-h{display:none}
nav.toc .tr{display:flex;align-items:stretch;border-radius:8px}
nav.toc .tr a{flex:1;min-width:0;display:flex;align-items:center;min-height:32px;padding:4px 8px;font-size:15px;line-height:20px;color:var(--muted);text-decoration:none;border-radius:8px;overflow-wrap:anywhere;text-wrap:pretty}
nav.toc .l1>.tr a,nav.toc .tr a.path{color:var(--fg)}
nav.toc .l2>.tr a{padding-left:20px}nav.toc .l3>.tr a{padding-left:36px}
@media (hover:hover){nav.toc .tr:hover{background:var(--hover)}nav.toc .tr:hover a{color:var(--fg)}}
nav.toc .tr.on{background:var(--soft2)}nav.toc .tr.on a{color:var(--fg);font-weight:500}
nav.toc .tr button{flex:none;width:32px;border:0;background:none;border-radius:8px;cursor:pointer;display:grid;place-items:center;color:var(--muted)}
nav.toc .tr button::before,.secbar>button::after{content:"";flex:none;width:7px;height:7px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);transition:transform .2s ease-out}
nav.toc .tr button[aria-expanded=true]::before,.secbar>button::after{transform:translateY(-2px) rotate(45deg)}
nav.toc .cnt{flex:none;margin-left:8px;background:var(--accent);color:#111114;border-radius:999px;padding:0 8px;font-size:12px;line-height:20px}
nav.toc :is(a,button):focus-visible,.secbar>button:focus-visible{outline:2px solid var(--fg);outline-offset:-2px}
/* a phone: a sticky bar names the part you are reading; a tap opens the list over the whole screen */
.secbar{display:none;position:sticky;top:0;z-index:15;padding-top:env(safe-area-inset-top);background:color-mix(in srgb,var(--card) 92%,transparent);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);box-shadow:inset 0 -1px 0 var(--line2)}
.secbar>button{display:flex;align-items:center;gap:8px;width:100%;min-height:48px;padding:0 16px;border:0;background:none;font:inherit;color:var(--muted);cursor:pointer;text-align:left}
.secbar>button b{flex:1;min-width:0;font-weight:500;font-size:15px;color:var(--fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:24px}
@media (min-width:901px){nav.toc.phone{display:none}}
@media (max-width:900px){.layout.has-toc{display:block}nav.toc{display:none}.secbar{display:block}
h2,h3,h4{scroll-margin-top:calc(64px + env(safe-area-inset-top))}
nav.toc.open{display:block;position:fixed;inset:0;align-self:stretch;min-height:100%;z-index:40;max-height:none;background:var(--bg);padding:0 0 calc(24px + env(safe-area-inset-bottom))}
nav.toc.open .toc-h{display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;z-index:1;min-height:48px;padding:env(safe-area-inset-top) 4px 0 16px;background:var(--bg);box-shadow:inset 0 -1px 0 var(--line2);font-size:17px;font-weight:500}
nav.toc .toc-x{width:44px;height:44px;border:0;background:none;color:var(--fg);cursor:pointer;display:grid;place-items:center}
nav.toc .toc-x::before{content:"";width:16px;height:16px;background:linear-gradient(45deg,transparent calc(50% - .8px),currentColor calc(50% - .8px) calc(50% + .8px),transparent calc(50% + .8px)),linear-gradient(-45deg,transparent calc(50% - .8px),currentColor calc(50% - .8px) calc(50% + .8px),transparent calc(50% + .8px))}
nav.toc>ol{padding:8px}
nav.toc .tr a{min-height:44px;padding:8px;font-size:17px;line-height:24px}
nav.toc .l2>.tr a{padding-left:24px}nav.toc .l3>.tr a{padding-left:40px}
nav.toc .tr button{width:44px}
html.toc-open{overflow:hidden}html.toc-open .toast{display:none}}
@media print{nav.toc,.secbar,.skip{display:none!important}.layout.has-toc{display:block}}
`

/** Runs inside REPORT_JS, after its helpers ($$, mk, plain, toApp) and before the note layer. It leaves `toc` for the note counts. */
export const TOC_JS = String.raw`
var h2s=$$('h2',doc),toc=null;
h2s.forEach(function(h,i){if(!h.id)h.id='s'+(i+1)}); // links sent before keep working
// ### and #### count as direct children of the text only: headings inside cards, columns and folds stay out
var tocHeads=h2s.concat(Array.prototype.filter.call(doc.children,function(e){return /^H[34]$/.test(e.tagName)}))
  .sort(function(a,b){return a.compareDocumentPosition(b)&4?-1:1});
tocHeads.forEach(function(h){
  if(h.id)return;
  var t=plain(h),num=t.match(/^\d+(?:\.\d+)+/),base=num?num[0]:'h',x=5381,i;
  if(!num){for(i=0;i<t.length;i++)x=((x*33)^t.charCodeAt(i))>>>0;base+=x.toString(36)}
  var id=base;for(i=2;document.getElementById(id);i++)id=base+'-'+i;
  h.id=id;
});
if(h2s.length>=3&&EMBED){
  // the app shows the contents and scrolls; it needs the parts and where they are
  var postToc=function(){toApp({type:'matemind-report-toc',items:h2s.map(function(h){return {id:h.id,title:plain(h),top:Math.round(h.getBoundingClientRect().top+window.scrollY)}})})};
  if(window.ResizeObserver)new ResizeObserver(postToc).observe(document.body);window.addEventListener('load',postToc);postToc();
}
if(h2s.length>=3&&!EMBED)(function(){
  // the tree; a skipped level (## then ####) hangs on the nearest heading above it
  var tree=[],all=[];
  tocHeads.forEach(function(h){
    var n={h:h,level:+h.tagName.charAt(1)-1,title:plain(h),kids:[],up:null,open:false,user:undefined},p=all[all.length-1];
    while(p&&p.level>=n.level)p=p.up;
    if(!p&&n.level>1)return; // a sub-heading before the first ##
    n.up=p||null;(p?p.kids:tree).push(n);all.push(n);
  });

  // the list. Titles go in as text, never as HTML.
  var layout=doc.parentElement,beside=layout.classList.contains('layout')&&!document.querySelector('nav.toc');
  toc=mk('nav',{'class':beside?'toc':'toc phone',id:'matemind-toc','aria-label':'目录'},'<div class="toc-h"><span>目录</span><button type="button" class="toc-x" aria-label="关闭目录"></button></div>');
  var lists=0;
  function list(nodes,box){
    var ol=mk('ol');box.appendChild(ol);
    nodes.forEach(function(n){
      var li=mk('li',{'class':'l'+n.level}),row=mk('div',{'class':'tr'}),a=n.a=mk('a',{href:'#'+n.h.id});
      a.textContent=n.title;row.appendChild(a);li.appendChild(row);ol.appendChild(li);
      a.addEventListener('click',function(e){if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();go(n)});
      if(!n.kids.length)return;
      n.sub=list(n.kids,li);n.sub.id='matemind-toc-'+(++lists);
      n.b=mk('button',{type:'button','aria-controls':n.sub.id,'aria-label':n.title+'，下级目录'});row.appendChild(n.b);
      n.b.addEventListener('click',function(){n.user=!n.open;draw()});
    });
    return ol;
  }
  list(tree,toc);
  if(beside){layout.insertBefore(toc,doc);layout.classList.add('has-toc')}else document.body.appendChild(toc);
  if(!doc.id)doc.id='matemind-doc';doc.tabIndex=-1;
  var skip=mk('a',{'class':'skip',href:'#'+doc.id});skip.textContent='跳到正文';
  skip.addEventListener('click',function(e){e.preventDefault();doc.focus({preventScroll:true})});
  var bar=mk('div',{'class':'secbar'},'<button type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="matemind-toc"><b></b></button>'),opener=bar.firstChild;
  document.body.insertBefore(bar,document.body.firstChild);document.body.insertBefore(skip,bar);

  var now=null,drawn=false,shown=false,pushed=false,phone=matchMedia('(max-width:900px)');
  function isIn(n,top){for(;n;n=n.up)if(n===top)return true;return false}
  // only the branch being read is open; what the reader opened or closed by hand wins
  function draw(){
    all.forEach(function(n){if(!n.b)return;n.open=n.user!==undefined?n.user:isIn(now,n);n.b.setAttribute('aria-expanded',n.open);n.sub.hidden=!n.open});
    var on=now,n;for(n=now;n;n=n.up)if(n.up&&!n.up.open)on=n.up; // the current part is inside a closed branch: the branch is marked
    all.forEach(function(n){
      n.a.parentNode.classList.toggle('on',n===on);n.a.classList.toggle('path',n!==on&&isIn(now,n));
      if(n===on)n.a.setAttribute('aria-current','location');else n.a.removeAttribute('aria-current');
    });
    return on;
  }
  // moves the list only, never the page
  function reveal(n,middle){
    if(!n||toc.scrollHeight<=toc.clientHeight+1)return;
    var r=n.a.parentNode.getBoundingClientRect(),y=r.top-toc.getBoundingClientRect().top,h=toc.clientHeight;
    if(middle||y<h*.15||y+r.height>h*.85)toc.scrollTop+=y-h*(middle?.4:.33);
  }
  function nameOf(n){
    if(!n)return '目录';
    var top=n;while(top.up)top=top.up;
    var m=top.title.match(/^(\d{1,2})[.、]\s*(.*)$/),rest=n===top?(m?m[2]:top.title):n.title;
    return m?'第 '+m[1]+' 章 · '+rest:rest;
  }

  // The part being read: the last heading above a line near the top. A part the reader chose stays the current one while
  // the page stands still, also when it is too near the end to reach the line; any scroll of the reader hands over again.
  // A chosen part is also held in place (pin) while pictures above it load, until the reader scrolls.
  var chosen=null,pin=false,rest=null,raf=0,restTimer=0,addressTimer=0;
  function topOf(n){return n.h.getBoundingClientRect().top}
  function free(){chosen=null;pin=false}
  function hold(){
    if(!pin||shown||rest===null||Math.abs(topOf(chosen)-parseFloat(getComputedStyle(chosen.h).scrollMarginTop))<=2)return;
    chosen.h.scrollIntoView({behavior:'instant',block:'start'});rest=topOf(chosen);
  }
  function sync(){
    if(shown)return;
    var line=bar.offsetHeight+40,n=null,i,page=document.documentElement;
    if(chosen)n=chosen;
    else if(window.scrollY>0&&window.scrollY+innerHeight>=page.scrollHeight-2)n=all[all.length-1];
    else for(i=0;i<all.length;i++){if(!all[i].h.getClientRects().length)continue;if(topOf(all[i])>line)break;n=all[i]}
    if(n===now&&drawn)return;
    for(i=now;i;i=i.up)if(!isIn(n,i))i.user=undefined; // leaving a branch ends what was opened or closed by hand in it
    now=n;drawn=true;
    var on=draw();if(!toc.matches(':hover'))reveal(on);
    opener.firstChild.textContent=nameOf(n);opener.setAttribute('aria-label',n?'打开目录，现在读到：'+nameOf(n):'打开目录');
    clearTimeout(addressTimer);addressTimer=setTimeout(function(){
      if(shown)return; // no new history entry: back still leaves the report
      try{history.replaceState(history.state,'',now?'#'+now.h.id:location.pathname+location.search)}catch(e){}
    },400);
  }
  function onScroll(){
    if(chosen&&rest!==null&&Math.abs(topOf(chosen)-rest)>8)free();
    clearTimeout(restTimer);restTimer=setTimeout(function(){if(chosen){rest=topOf(chosen);hold()}},150);
    if(!raf)raf=requestAnimationFrame(function(){raf=0;sync()});
  }
  window.addEventListener('scroll',onScroll,{passive:true});window.addEventListener('resize',onScroll);
  ['wheel','touchmove'].forEach(function(t){window.addEventListener(t,function(e){if(!toc.contains(e.target))free()},{passive:true})});
  if(window.ResizeObserver)new ResizeObserver(hold).observe(doc);

  function jump(n,atOnce){
    for(var d=n.h.closest('details');d;d=d.parentElement.closest('details'))d.open=true;
    var far=atOnce||Math.abs(topOf(n))>innerHeight*2||matchMedia('(prefers-reduced-motion:reduce)').matches;
    chosen=n;pin=true;rest=null;
    n.h.scrollIntoView({behavior:far?'instant':'smooth',block:'start'});
    n.h.tabIndex=-1;n.h.focus({preventScroll:true}); // a screen reader goes on from here
    onScroll();sync();
  }
  // The entry left behind keeps the place: with a part in the address, the browser goes back to the start of that part.
  function push(state,url){
    try{history.replaceState({y:window.scrollY},'');history.pushState(state,'',url);return true}catch(e){return false}
  }
  function go(n){
    var url='#'+n.h.id;
    if(shown){var had=pushed;hide();if(had)history.replaceState(null,'',url);else push(null,url)} // takes the place of the entry the open list made
    else push(null,url);
    jump(n);
  }

  doc.addEventListener('click',function(e){ // a link in the text to a part goes there the same way
    var a=e.target.closest('a[href^="#"]'),n=a&&!(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)&&named(a.hash);
    if(n){e.preventDefault();go(n)}
  });

  // on a phone the list opens over the page and the back key closes it
  function others(){return Array.prototype.filter.call(document.body.children,function(e){return e.tagName!=='SCRIPT'&&!e.contains(toc)}).concat(doc)}
  function show(){
    shown=true;toc.classList.add('open');toc.setAttribute('role','dialog');toc.setAttribute('aria-modal','true');
    opener.setAttribute('aria-expanded','true');document.documentElement.classList.add('toc-open');
    others().forEach(function(e){e.inert=true});reveal(draw(),true);toc.querySelector('.toc-x').focus({preventScroll:true});
  }
  function hide(){
    shown=pushed=false;toc.classList.remove('open');toc.removeAttribute('role');toc.removeAttribute('aria-modal');
    opener.setAttribute('aria-expanded','false');document.documentElement.classList.remove('toc-open');
    others().forEach(function(e){e.inert=false});
  }
  function close(){if(pushed)history.back();else{hide();opener.focus({preventScroll:true})}}
  opener.addEventListener('click',function(){pushed=push({toc:1});show()});
  toc.querySelector('.toc-x').addEventListener('click',close);
  window.addEventListener('popstate',function(e){
    var y=e.state&&e.state.y;
    if(y!==undefined&&y!==null){free();setTimeout(function(){window.scrollTo({top:y,behavior:'instant'})},0)}
    if(e.state&&e.state.toc){if(phone.matches){pushed=true;show()}}
    else if(shown){hide();setTimeout(function(){opener.focus({preventScroll:true})},0)} // later: going back puts the focus on the part in the address
  });
  phone.addEventListener('change',function(){if(shown&&!phone.matches)close();drawn=false;sync()});
  toc.addEventListener('keydown',function(e){
    if(e.key==='Escape'&&shown){e.preventDefault();close();return}
    if(e.altKey||e.ctrlKey||e.metaKey)return;
    var seen=all.filter(function(n){return n.a.offsetParent}),i=seen.findIndex(function(n){return n.a===e.target||n.b===e.target}),n=seen[i],to=null;
    if(!n)return;
    if(e.key==='ArrowDown')to=seen[i+1];else if(e.key==='ArrowUp')to=seen[i-1];
    else if(e.key==='Home')to=seen[0];else if(e.key==='End')to=seen[seen.length-1];
    else if(e.key==='ArrowRight'){if(n.b&&!n.open){n.user=true;draw();to=n}else to=n.kids[0]}
    else if(e.key==='ArrowLeft'){if(n.b&&n.open){n.user=false;draw();to=n}else to=n.up}
    else return;
    e.preventDefault();e.stopPropagation();if(to){to.a.focus({preventScroll:true});reveal(to)}
  });

  // A link to one part: its id is set here, after the browser looked for it. On a reload or on the way back the reader
  // comes to where they were, not to the start of the part.
  function named(hash){var id='';try{id=decodeURIComponent(hash.slice(1))}catch(e){}return all.find(function(n){return n.h.id===id})}
  var entry=window.performance&&performance.getEntriesByType&&performance.getEntriesByType('navigation')[0];
  var state=history.state,fresh=!entry||entry.type==='navigate';
  if(state&&state.toc)try{history.replaceState(null,'')}catch(e){}
  if(fresh&&named(location.hash))jump(named(location.hash),true);
  else if(!fresh&&location.hash&&state&&state.y>=0){
    // Safari goes to the start of the part in the address instead, so the place is kept here too, until the reader scrolls
    var moved=false,putBack=function(){if(!moved)window.scrollTo({top:state.y,behavior:'instant'})};
    ['wheel','touchstart','keydown'].forEach(function(t){window.addEventListener(t,function(){moved=true},{passive:true,once:true})});
    putBack();window.addEventListener('load',function(){putBack();setTimeout(putBack,50)});
  }
  function keep(){if(!shown)try{history.replaceState({y:window.scrollY},'')}catch(e){}}
  window.addEventListener('pagehide',keep);document.addEventListener('visibilitychange',function(){if(document.hidden)keep()});
  window.addEventListener('hashchange',function(){chosen=named(location.hash)||null;pin=false;rest=null;onScroll()});
  sync();
})();
`
