/** Is a question about how something looks, and which picture does an option mean? For the pictures on the card of a question (hub/src/v2/desk/card.ts). */

/** What one looks at, and what is asked of it: 「封面用哪张？」, 「这个画面可以吗？」, 「第三稿行不行」. */
const THING = '(?:封面|画风|风格|配色|颜色|字体|logo|标志|图标|海报|插图|配图|样图|头图|首图|主视觉|概念图|画面|样子|图|界面|动画|原型|截图|效果|视频|排版|版式|这版|这张|第\\S{1,2}[版稿])'
const ASKED = '(?:用哪|选哪|哪[个种款张版幅套]|怎么选|定哪|行不行|行吗|可以吗|可以定稿|定稿|好看吗|对吗|像吗|顺吗|满意)'
const LOOKS = new RegExp(`(?:哪|几)\\s*(?:一)?\\s*(?:张|幅|款|版)|哪一?[个种]${THING}|${THING}[^，,。？?]{0,10}${ASKED}|\\bwhich (?:cover|image|picture|logo|style|colou?r|look)\\b`, 'i')
/** 「海报多少钱」, 「哪版价格」: a number, no look. */
const MONEY = /价|费|多少钱/

/** Nobody can answer it well without a look. In doubt no. */
export const asksLook = (question: string): boolean => LOOKS.test(question) && !MONEY.test(question)

/** 「A 书架」, 「B：窗边」, 「S2 窗边」, 「3 号」, 「1 夜景」: what an option, or the words of a picture, calls the picture it means. Not 「3 个方向」. */
export const pictureCode = (label: string): string | undefined =>
    /^(?:只?用|选|要|就)?\s*(?:方案|版本|图)?\s*([A-H]|[A-Za-z]\d{1,2}|\d{1,2}\s*号|第[一二三四五六1-9]张|\d{1,2}(?=[:：、]|\s+(?![个种张条段天月日时分秒项件步次份版号集%])\S))(?![A-Za-z0-9.%])/.exec(label)?.[1]?.replace(/\s/g, '')
