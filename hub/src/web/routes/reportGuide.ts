/**
 * The report layout guide: one page that shows each layout block, what it is for and how to write it.
 * It renders with the same renderer as every report, so it is also the visual test of the kit.
 * Agents read the markdown at /share/r/_kit/guide.md; people read the page at /share/r/_kit/guide.
 */

const S = '/share/r/_kit/sample'

function pattern(title: string, when: string, source: string): string {
    return `## ${title}

${when}

${source}

~~~~details 写法
~~~markdown
${source}
~~~
~~~~
`
}

export const REPORT_GUIDE_MD = `# Matemind 报告布局规范

每份报告都按同一个层次写：先结论，再证据，最后细节和待决。下面每一种布局都是 markdown 写法，hub 负责排版。不要自己写 HTML 和样式。

\`\`\`stats
*1 句 | 标题写结果 | 不写过程
3 秒 | 读者看懂结论 | 首段 + 关键数字
≤ 7 | 每节段落数 | 多了就拆或折叠
\`\`\`

## 页面骨架

一份报告从上到下分 5 层。每层只做一件事。

\`\`\`timeline
第 1 层 | **标题和导语**：标题写结果；首段写结论和关键数字，页面会自动放大首段 | done
第 2 层 | **关键数字**：2–4 个数字用 stats | done
第 3 层 | **分节正文**：每个 \`## \` 讲一件事，节首第一句就是这节的结论 | now
第 4 层 | **证据**：表格、截图、对比图放在结论后面 | next
第 5 层 | **细节和待决**：日志、代码、长清单放 details；要用户定的事放最后，用 decide | next
\`\`\`

> [!TIP]
> 3 节以上自动出现目录，手机上在顶部。读者可以在任意一块上写批注，点「发回会话」直接发给写报告的会话。

${pattern('关键数字 stats', '报告开头放 2–4 个最重要的数字。每行一块：`数值 | 标签 | 备注`。行首加 `*` 标出最关键的一个。', `\`\`\`stats
*265 | 整页 HTML 报告 | 占 37%
713 | 近 14 天报告
448 | markdown 报告
\`\`\``)}
${pattern('提示框 callout', '风险、建议、补充说明用提示框，不要混在正文里。共 5 种：NOTE 说明、TIP 建议、IMPORTANT 重点、WARNING 风险、CAUTION 严重。普通的 `>` 只用来引用原文。', `> [!WARNING]
> 已发出的整页 HTML 报告不会换样式。

> [!NOTE]
> 本页由线上 hub 直接渲染。

> 原文引用：「每次对话的最终回复都要带公网链接。」`)}
${pattern('表格 table', '比较 3 项以上、每项有 3 个以上属性时用表格。方案做列、维度做行；列名带「（推荐）」的整列会被标出。数字列自动右对齐；单元格只写「通过 / 失败 / 进行中 / 未开始」这类状态词时，自动变成彩色标签。', `| 维度 | 渲染器内置样式（推荐） | 只改提示词 | 各会话自己写 HTML |
| --- | --- | --- | --- |
| 工作量 | 2 天 | 0.5 天 | 0 天 |
| 能否保证统一 | 能 | 不能 | 不能 |
| 验证结果 | 通过 | 失败 | 未开始 |`)}
${pattern('条形图 bars', '只比较一组数量时用条形图，不要用表格。每行 `标签 | 数值`；行首 `*` 标出要读者看的那一条，不标就突出最大值。', `\`\`\`bars
整页 HTML | 265
*markdown | 448
任务页 | 0
\`\`\``)}
${pattern('时间线 timeline', '讲经过、计划或里程碑时用时间线。每行 `时间 | 事件 | 状态`，状态写 done、now、next、blocked（或 完成、进行中、待办、阻塞）。', `\`\`\`timeline
12-04 10:00 | 发现报告样式不统一 | done
12-04 16:40 | 新样式上线 | done
12-04 17:30 | 布局规范 | now
12-05 | 收集批注再调整 | next
\`\`\``)}
${pattern('图文 split', '一张图配一段解释时用图文两栏；两边都是文字时就是左右对比。两栏之间用单独一行 `---` 分开。手机上自动变成上下排列。', `\`\`\`split
![首页截图](${S}/wide.svg)
---
### 首页改了什么
1. 结论放到第一屏。
2. 关键数字做成数字块。
3. 细节默认折叠。
\`\`\`

\`\`\`split
### 之前
各会话自己写样式，字体和颜色都不一样。
---
### 之后
同一套样式，读者不用重新适应。
\`\`\``)}
${pattern('图集 gallery', '3 张以上截图放在相邻的行（中间不空行），自动排成图集。点图放大，用左右方向键翻页。只有一张图时单独一行写，竖长的手机截图会自动变窄。', `![登录页](${S}/phone.svg)
![首页](${S}/wide.svg)
![设置页](${S}/square.svg)
![订单页](${S}/phone.svg)`)}
${pattern('卡片 cards', '并列的 2–4 个方案、角色或模块用卡片。卡片之间用 `---` 分开；标题带「（推荐）」的卡片会被标出。', `\`\`\`cards
### 只提醒（推荐）
不改变现有流程。会话收到提醒后自己改。
---
### 直接拒绝
最严格。旧会话会发布失败。
---
### 不处理
样式继续不统一。
\`\`\``)}
${pattern('折叠 details', '日志、代码、文件清单、完整数据这类「需要时才看」的内容放折叠块。围栏行 details 后面写标题。里面有代码块时，外层用 4 个反引号。', `\`\`\`details 附录：改动的文件
- \`hub/src/web/routes/reportBlocks.ts\`
- \`hub/src/web/routes/reportTheme.ts\`
\`\`\``)}
${pattern('待决 decide', '需要用户拍板的事放在报告最后。第一行写问题；每个 `- ` 是一个选项；推荐的选项末尾写「（推荐）」。查完、定稿了再出题。题的正上方写一句背景；要看图才能选的，图也放在那里，图注写选项的名字，没有图就先补图。同一件东西的几处小改合成一道，选项写「都改」和「有几处不改，我写明第几处」；删除和花钱的不合并。同一题在别的报告或提问卡里还开着，或用户已经定过，不再出题，正文写一句「等那边定」。', `\`\`\`decide
这套布局还要调整吗？
- 可以了（推荐）
- 还要改，见批注
\`\`\``)}
## 长文大字样式

手册这类要从头读到尾的长文，可以在标题下面空一行，单独写一行 \`[//]: # (matemind:long)\`，再空一行接正文，分享页就换成大字号、窄栏的长文样式；用户同意了才打开，其他报告不要写。

## 交互

| 交互 | 读者怎么用 | 作者要做什么 |
| --- | --- | --- |
| 批注 | 点任意一块右侧的「+」，或选中文字点「批注所选」 | 什么都不用做 |
| 发回会话 | 点底部「发回会话」，批注和选择直接发给写报告的会话 | 报告用 report_create 创建，会话就自动关联 |
| 看大图 | 点图片放大，方向键翻页，Esc 关闭 | 图片用 asset 放进正文 |
| 目录 | 3 节以上自动出现，最多三级，跟着滚动高亮当前节；地址也跟着变，复制地址就是当前这一节 | 用 \`## \`、\`### \`、\`#### \` 分节 |
| 复制代码 | 鼠标移到代码块上点「复制」 | 代码放进代码块 |

## 不要这样写

> [!CAUTION]
> 不要用 html_path 写整页 HTML 来做排版。markdown 能表达的都用 markdown。画廊、交互原型这类 markdown 做不到的才用整页 HTML，并且要引用 /share/r/_kit/report.css。

- 不要在标题里写过程（「调研了…」「尝试了…」），写结果。
- 不要把截图堆在报告最后。截图放在它证明的那句话后面。
- 不要用表格只比较一个数，用 bars。
- 不要一节超过 7 段，拆节或折叠。
`

/** Grey placeholder pictures for the guide: a wide screen, a phone and a square. */
export function sampleSvg(name: string): string | null {
    const sizes: Record<string, [number, number, string]> = {
        'wide.svg': [1600, 1000, 'Desktop 16:10'],
        'phone.svg': [780, 1690, 'Phone 9:19.5'],
        'square.svg': [1200, 1200, 'Square 1:1']
    }
    const size = sizes[name]
    if (!size) return null
    const [w, h, label] = size
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`
        + `<rect width="${w}" height="${h}" fill="#e9e9ee"/>`
        + `<rect x="${w * 0.08}" y="${h * 0.08}" width="${w * 0.5}" height="${h * 0.06}" rx="${h * 0.02}" fill="#d4d4dc"/>`
        + `<rect x="${w * 0.08}" y="${h * 0.2}" width="${w * 0.84}" height="${h * 0.32}" rx="${h * 0.03}" fill="#fff"/>`
        + `<rect x="${w * 0.08}" y="${h * 0.58}" width="${w * 0.4}" height="${h * 0.3}" rx="${h * 0.03}" fill="#fff"/>`
        + `<rect x="${w * 0.52}" y="${h * 0.58}" width="${w * 0.4}" height="${h * 0.3}" rx="${h * 0.03}" fill="#fff"/>`
        + `<text x="${w / 2}" y="${h * 0.38}" font-family="sans-serif" font-size="${Math.round(w * 0.05)}" fill="#9a9aa2" text-anchor="middle">${label}</text></svg>`
}
