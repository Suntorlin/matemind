import { useState, type ComponentType, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/IconButton'
import { TextField } from '@/components/ui/TextField'
import { Chip } from '@/components/ui/Chip'
import { Badge, CountBadge, DotBadge } from '@/components/ui/badge'
import { StatusText } from '@/components/ui/StatusText'
import { Switch } from '@/components/ui/Switch'
import { ListGroup, ListRow } from '@/components/ui/ListRow'
import { FitText } from '@/components/ui/FitText'
import { FeedRow } from '@/components/ui/FeedRow'
import { Orb } from '@/components/mobile/SessionAvatar'
import { CheckRow } from '@/components/ui/CheckRow'
import { SegmentedControl } from '@/components/ui/FormControls'
import { ViewTabs } from '@/components/ui/ViewTabs'
import { ScrollRow } from '@/components/ui/ScrollRow'
import { SwitchChip } from '@/components/ui/SettingChip'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Spinner } from '@/components/Spinner'
import { ActionTile } from '@/components/mobile/ActionTile'
import { OptionRow } from '@/components/ToolCard/OptionRow'
import * as Icons from '@/components/mobile/icons'
import { CONTEXT_MENU_SURFACE, ContextMenuItem } from '@/components/mobile/ContextMenu'
import { ReportKitSection } from './ReportKitSection'
import {
    ClearIcon,
    CloseIcon,
    ExternalLinkIcon,
    FileIcon,
    GlobeIcon,
    PlusIcon,
    RefreshIcon,
    SendArrowIcon,
    SlidersIcon,
    TerminalIcon
} from '@/components/mobile/icons'

function Section(props: { title: string; note?: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-4 border-t border-[var(--social-border)] pt-8">
            <div>
                <h2 className="text-title font-semibold tracking-[-0.01em]">{props.title}</h2>
                {props.note ? <p className="mt-1 max-w-2xl text-footnote text-[var(--social-fg-muted)]">{props.note}</p> : null}
            </div>
            {props.children}
        </section>
    )
}

function Spec(props: { label: string; children: ReactNode }) {
    return (
        <div className="flex flex-col gap-2">
            <div className="text-footnote text-[var(--social-fg-muted)]">{props.label}</div>
            {props.children}
        </div>
    )
}

const SWATCHES: Array<[string, string, string]> = [
    ['--social-surface', '页面底色', 'bg-[var(--social-surface)]'],
    ['--social-muted', '次级填充 / 输入栏', 'bg-[var(--social-muted)]'],
    ['--social-hover', '悬停 / 分组底', 'bg-[var(--social-hover)]'],
    ['--social-border', '边框', 'bg-[var(--social-border)]'],
    ['--social-divider', '行内分隔线', 'bg-[var(--social-divider)]'],
    ['--social-fg', '主文字', 'bg-[var(--social-fg)]'],
    ['--social-fg-muted', '次要文字', 'bg-[var(--social-fg-muted)]'],
    ['--social-fg-subtle', '占位 / 图标', 'bg-[var(--social-fg-subtle)]'],
    ['--social-primary', '主按钮', 'bg-[var(--social-primary)]'],
    ['--social-badge', '未读徽标 (品牌红)', 'bg-[var(--social-badge)]'],
    ['--social-danger', '危险', 'bg-[var(--social-danger)]'],
    ['--social-success', '成功', 'bg-[var(--social-success)]']
]

const RADII: Array<[string, string, string, string]> = [
    ['full', '9999', '胶囊 · 按钮 · 地址栏 · 头像 · 标签', 'rounded-full'],
    ['2xl', '16', '卡片 · 面板 · 弹层 · 分组列表', 'rounded-2xl'],
    ['xl', '12', '表单输入框 · 列表行', 'rounded-xl'],
    ['md', '8', '小标签 · 代码块', 'rounded-md']
]

const TYPE: Array<[string, string, string]> = [
    ['text-title', '20/24 · 400', '页面标题'],
    ['text-appbar font-semibold', '17/24 · 500', '窗格 / 顶栏标题'],
    ['text-headline font-semibold', '16/24 · 500', '卡片标题 · 输入框文字'],
    ['text-body', '15/20 · 400', '正文 · 列表行标题'],
    ['text-footnote', '13/16 · 400', '分组标题 · 键值 · 标签'],
    ['text-caption', '12/16 · 400', '说明 · 摘要'],
    ['text-micro', '11/12 · 400', '计数角标（最小字号）']
]

export function DesignShowcase() {
    const [seg, setSeg] = useState<'a' | 'b' | 'c'>('a')
    const [tab, setTab] = useState<'overview' | 'identity' | 'memory' | 'performance' | 'sessions'>('overview')
    const [chip, setChip] = useState('all')
    const [on, setOn] = useState(true)
    const [direct, setDirect] = useState(true)
    const [kept, setKept] = useState<Record<string, boolean>>({ a: true, b: true, c: false })
    const [url, setUrl] = useState('http://localhost:3000/')

    return (
        <div className="mx-auto flex max-w-[1120px] flex-col gap-10 px-5 py-10 text-[var(--social-fg)]">
            <header>
                <div className="text-footnote text-[var(--social-fg-muted)]">Matemind · Spaces v1.2.1 接入</div>
                <h1 className="mt-1 text-display font-normal tracking-[-0.02em]">按 Spaces 设计系统</h1>
                <p className="mt-2 max-w-2xl text-body text-[var(--social-fg-muted)]">
                    画布灰 + 白卡片 + 阴影；字重 ≤ 500；行高和间距取 4 的倍数；状态色带形状图标；44px 触控目标、16px 输入字号。
                    所有业务页面只允许用下面这些基础件，不再手写 <code className="rounded-md bg-[var(--social-muted)] px-2 py-1 text-footnote">rounded-xl border px-3</code>。
                </p>
            </header>

            <Section title="1 · 颜色 Token" note="--social-* 是唯一来源；旧的 --app-* 别名已删除，Telegram 主题变量已移除。亮 / 暗两套同名。">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {SWATCHES.map(([name, label, cls]) => (
                        <div key={name} className="overflow-hidden rounded-3xl bg-[var(--social-surface)] shadow-[var(--shadow-card)]">
                            <div className={`h-14 ${cls}`} />
                            <div className="px-3 py-2">
                                <div className="text-footnote font-semibold">{label}</div>
                                <FitText kind="id" text={name} className="text-caption text-[var(--social-fg-muted)]" />
                            </div>
                        </div>
                    ))}
                </div>
            </Section>

            <Section title="2 · 圆角 · 字号 · 触控" note="圆角只有四档；字号只用命名档 text-caption / footnote / body / headline / title / display（rem，跟随字号设置），字重只用 400 与 600；任何可点元素的点击区不小于 44px。">
                <div className="grid gap-6 sm:grid-cols-2">
                    <Spec label="圆角 4 档">
                        <div className="flex flex-col gap-2">
                            {RADII.map(([name, px, use, cls]) => (
                                <div key={name} className="flex items-center gap-3">
                                    <div className={`h-11 w-16 shrink-0 border border-[var(--social-fg-subtle)] bg-[var(--social-muted)] ${cls}`} />
                                    <div className="min-w-0">
                                        <div className="text-footnote font-semibold">{name} <span className="font-normal text-[var(--social-fg-muted)]">{px}px</span></div>
                                        <FitText kind="title" text={use} className="text-caption text-[var(--social-fg-muted)]" />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </Spec>
                    <Spec label="字号 / 字重">
                        <div className="flex flex-col gap-2">
                            {TYPE.map(([cls, spec, use]) => (
                                <div key={spec} className="flex items-baseline justify-between gap-3 border-b border-[var(--social-divider)] pb-2">
                                    <span className={cls}>Matemind 远程协作 Aa</span>
                                    <span className="shrink-0 text-caption text-[var(--social-fg-muted)]">{spec} · {use}</span>
                                </div>
                            ))}
                        </div>
                    </Spec>
                </div>
            </Section>

            <Section title="3 · 按钮 Button / IconButton" note="胶囊形，默认 44px（手机触控）；sm 36px 给桌面工具栏。一个视图只放一个实心主按钮；破坏性操作用红色实心，仅出现在确认框里。">
                <div className="grid gap-6 sm:grid-cols-2">
                    <Spec label="变体 · 默认 44px">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button>主要</Button>
                            <Button variant="secondary">次要</Button>
                            <Button variant="outline">描边</Button>
                            <Button variant="ghost">文字</Button>
                            <Button variant="destructive">删除</Button>
                        </div>
                    </Spec>
                    <Spec label="尺寸 · lg 48 / 默认 44 / sm 36">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button size="lg">大按钮</Button>
                            <Button>默认</Button>
                            <Button size="sm">小按钮</Button>
                            <Button size="sm" variant="secondary">小次要</Button>
                        </div>
                    </Spec>
                    <Spec label="带图标 / 禁用">
                        <div className="flex flex-wrap items-center gap-2">
                            <Button><PlusIcon className="h-4 w-4" />新建会话</Button>
                            <Button variant="secondary"><ExternalLinkIcon className="h-4 w-4" />新窗口打开</Button>
                            <Button disabled>不可用</Button>
                        </div>
                    </Spec>
                    <Spec label="IconButton · 44 / 36 · 必须带 label">
                        <div className="flex flex-wrap items-center gap-2">
                            <IconButton label="刷新"><RefreshIcon className="h-[18px] w-[18px]" /></IconButton>
                            <IconButton label="设置" variant="muted"><SlidersIcon className="h-[18px] w-[18px]" /></IconButton>
                            <IconButton label="发送" variant="filled"><SendArrowIcon className="h-[18px] w-[18px]" /></IconButton>
                            <IconButton label="关闭" size="sm"><CloseIcon className="h-4 w-4" /></IconButton>
                            <IconButton label="发送" size="sm" variant="filled"><SendArrowIcon className="h-4 w-4" /></IconButton>
                        </div>
                    </Spec>
                </div>
            </Section>

            <Section title="4 · 输入 TextField" note="44px 高、16px 字（小于 16px iOS 会自动放大页面）。field 是带边框的表单输入；pill 是无边框的地址栏 / 搜索栏，左右可放图标与按钮。">
                <div className="grid gap-6 sm:grid-cols-2">
                    <Spec label="field · 默认 / 错误 / 禁用">
                        <div className="flex flex-col gap-2">
                            <TextField placeholder="会话名称" />
                            <TextField defaultValue="not a url" invalid />
                            <TextField placeholder="不可编辑" disabled />
                        </div>
                    </Spec>
                    <Spec label="pill · 地址栏 / 搜索">
                        <div className="flex flex-col gap-2">
                            <TextField
                                variant="pill"
                                value={url}
                                onChange={(event) => setUrl(event.target.value)}
                                leading={<GlobeIcon className="h-4 w-4" />}
                                trailing={(
                                    <>
                                        <IconButton label="清除" size="sm"><ClearIcon className="h-4 w-4" /></IconButton>
                                        <IconButton label="刷新" size="sm"><RefreshIcon className="h-4 w-4" /></IconButton>
                                    </>
                                )}
                            />
                            <TextField
                                variant="pill"
                                placeholder="搜索会话"
                                leading={<GlobeIcon className="h-4 w-4" />}
                            />
                        </div>
                    </Spec>
                </div>
            </Section>

            <Section title="5 · 选择 · 标签 · 开关" note="Chip 32px 胶囊，选中变黑底；分段控件用于 2–3 个互斥选项；开关保持单色。">
                <div className="grid gap-6 sm:grid-cols-2">
                    <Spec label="Chip（单选 / 筛选）">
                        <div className="flex flex-wrap gap-2">
                            {['all', 'claude', 'codex', 'gemini'].map((id) => (
                                <Chip key={id} selected={chip === id} onClick={() => setChip(id)}>{id}</Chip>
                            ))}
                        </div>
                    </Spec>
                    <Spec label="SegmentedControl">
                        <SegmentedControl
                            label="demo"
                            value={seg}
                            onChange={setSeg}
                            options={[{ value: 'a', label: '本地' }, { value: 'b', label: '远程' }, { value: 'c', label: '混合' }]}
                        />
                    </Spec>
                    <Spec label="ViewTabs · 同级视图切换（.s-tabs，一行，放不下横滑 + 末端渐隐）">
                        <ViewTabs
                            label="demo-tabs"
                            value={tab}
                            onChange={setTab}
                            options={[{ value: 'overview', label: '概览' }, { value: 'identity', label: '身份' }, { value: 'memory', label: '记忆' }, { value: 'performance', label: '表现' }, { value: 'sessions', label: '会话' }]}
                        />
                    </Spec>
                    <Spec label="ScrollRow · 横滑行（末端 32px 渐隐）">
                        <ScrollRow className="gap-2">
                            {['#design', '#matemind', '#spaces', '#report', '#review', '#release'].map((tag) => <Chip key={tag}>{tag}</Chip>)}
                        </ScrollRow>
                    </Spec>
                    <Spec label="Badge · 状态胶囊（柔和底色、无描边，可带状态点）">
                        <div className="flex flex-wrap items-center gap-2">
                            <Badge>默认</Badge>
                            <Badge variant="solid">新</Badge>
                            <Badge variant="info" dot>同步中</Badge>
                            <Badge variant="success" dot live>运行中</Badge>
                            <Badge variant="warning" dot>待确认</Badge>
                            <Badge variant="destructive">失败</Badge>
                            <Badge variant="warning">待确认</Badge>
                        </div>
                    </Spec>
                    <Spec label="StatusText · 行内状态（形状图标 + 状态色）">
                        <div className="flex flex-wrap items-center gap-4 text-footnote">
                            <StatusText tone="positive">已完成</StatusText>
                            <StatusText tone="caution">1 个待批准</StatusText>
                            <StatusText tone="critical">登录已失效</StatusText>
                            <StatusText tone="info">已同步</StatusText>
                        </div>
                    </Spec>
                    <Spec label="CountBadge / DotBadge · 未读（critical 底、白字 11px，贴在头像或图标右上角）">
                        <div className="flex items-center gap-6">
                            {[3, 28, 120].map((n) => (
                                <div key={n} className="relative">
                                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--social-muted)] text-body font-semibold">AI</div>
                                    <CountBadge count={n} className="absolute -right-1 -top-1" />
                                </div>
                            ))}
                            <div className="relative">
                                <IconButton label="消息" variant="muted"><TerminalIcon className="h-[18px] w-[18px]" /></IconButton>
                                <DotBadge className="absolute right-0.5 top-0.5" />
                            </div>
                        </div>
                    </Spec>
                    <Spec label="Switch">
                        <div className="flex items-center gap-3">
                            <Switch checked={on} onCheckedChange={setOn} ariaLabel="demo" />
                            <span className="text-footnote text-[var(--social-fg-muted)]">{on ? '开' : '关'}</span>
                        </div>
                    </Spec>
                </div>
            </Section>

            <Section title="6 · 列表 ListGroup / ListRow" note="iOS 分组列表：16px 圆角容器 + 行间 hairline，行高 ≥52px，可点的行右侧加 chevron。用于设置、会话详情、账号管理。">
                <div className="max-w-md">
                    <ListGroup title="会话">
                        <ListRow icon={<TerminalIcon className="h-[18px] w-[18px]" />} title="终端" subtitle="在右侧打开" onClick={() => undefined} />
                        <ListRow icon={<GlobeIcon className="h-[18px] w-[18px]" />} title="预览" trailing="localhost:3000" onClick={() => undefined} />
                        <ListRow icon={<FileIcon className="h-[18px] w-[18px]" />} title="文件" onClick={() => undefined} />
                        <ListRow title="通知" trailing={<Switch checked={on} onCheckedChange={setOn} ariaLabel="notify" />} />
                        <ListRow title="归档会话" destructive onClick={() => undefined} />
                    </ListGroup>
                </div>
                <div className="max-w-md">
                    <p className="pb-2 text-footnote text-[var(--social-fg-muted)]">CheckRow：可勾选的行（任务卡里的验收标准）。取消勾选后划线但仍可见；点右侧铅笔改这一行。</p>
                    <div className="overflow-hidden rounded-3xl bg-[var(--social-surface)] shadow-[var(--shadow-card)] px-2">
                        {[
                            { id: 'a', text: 'bun run test 全部通过', how: '验证：bun run test', source: '仓库约定', warn: false },
                            { id: 'b', text: '报告结论先行，带关键数字', how: '验证：看报告第一段', source: '你的原则', warn: false },
                            { id: 'c', text: '引导面板 3 秒内出现', how: '验证：Playwright 计时', source: '本次推断', warn: true }
                        ].map((row) => (
                            <CheckRow
                                key={row.id}
                                checked={kept[row.id] ?? false}
                                onCheckedChange={(checked) => setKept((current) => ({ ...current, [row.id]: checked }))}
                                label={row.text}
                                title={row.text}
                                subtitle={row.how}
                                onEdit={() => undefined}
                                editLabel="改这一行"
                                tag={<Badge variant={row.warn ? 'warning' : 'default'}>{row.source}</Badge>}
                            />
                        ))}
                    </div>
                </div>
            </Section>

            <Section title="6b · 放不下的文字 FitText" note="按文字是什么来适配，不默认截尾：键值换行、标题两行、窄标签挑放得下的最长写法、标识符省略中间、预览才截断。截了的悬停能看全文。">
                <div className="grid gap-4 sm:grid-cols-2">
                    <ListGroup>
                        <ListRow title="账号" trailing={<span className="block w-40"><FitText kind="value" text="机器默认登录 · test@example.com" className="text-right" /></span>} />
                        <ListRow title="目录" trailing={<span className="block w-32"><FitText kind="id" text="/Users/me/dev/projects/app" /></span>} />
                        <ListRow title="一个很长的会话标题，会在两行之内显示完，而不是只剩半句话然后省略号" />
                    </ListGroup>
                    <div className="sm:col-span-2">
                        <FeedRow
                            avatar={<Orb seed="feed-demo" size={44} />}
                            title="一个很长的会话标题，在列表里最多两行，不会只剩半句话"
                            aside="3 分钟前"
                            status={<span className="shrink-0 font-semibold text-[var(--social-fg)]">正在思考 ·</span>}
                            subtitle="app · opus-5-5 · #agent · #infra"
                            end={<span className="shrink-0 text-caption tabular-nums text-[var(--social-fg-subtle)]">2/5</span>}
                        />
                    </div>
                    <div className="flex gap-4">
                        {['规划 · Implement this design from Figma', '形象创建与新风格 Figma 改版实现（Web+API）'].map((text) => (
                            <span key={text} className="w-14">
                                <FitText kind="label" text={text} candidates={[text.replace(/^[^·]{1,8}\s+·\s+/, ''), text.length > 20 ? '形象改版' : 'Figma 设计']} className="text-center text-caption" />
                            </span>
                        ))}
                    </div>
                </div>
            </Section>

            <Section title="7 · 浮层 · 一键切换 · 停靠面板" note="浮层只有两种：菜单（CONTEXT_MENU_SURFACE，下拉与右键菜单）和浮层卡片（.social-float-card，会话信息）。二选一的设置用 SwitchChip，点一下就切换。终端 / 预览在桌面端停靠在聊天左右，默认右侧。">
                <div className="grid gap-6 md:grid-cols-3">
                    <Spec label="SwitchChip · 点一下切换">
                        <SwitchChip title="发送方式" valueLabel={`发送 · ${direct ? '直发' : '排队'}`} onToggle={() => setDirect((value) => !value)} />
                    </Spec>
                    <Spec label="菜单 · 下拉（最近路径、历史地址）">
                        <div className={`${CONTEXT_MENU_SURFACE} max-w-xs`}>
                            <ContextMenuItem label="~/projects/matemind" onSelect={() => undefined} />
                            <ContextMenuItem label="~/dev/shop" onSelect={() => undefined} />
                        </div>
                    </Spec>
                    <Spec label="浮层卡片 .social-float-card">
                        <div className="social-float-card max-w-xs rounded-2xl p-4 text-footnote text-[var(--social-fg)]">
                            不透明底色加浮层阴影；只用于锚在按钮下方的小卡片。底下内容不能透出来，否则影响阅读。
                        </div>
                    </Spec>
                </div>
            </Section>

            <Section title="8 · 卡片 · 空状态 · 加载 · 小号控件" note="卡片只有 Card 一种；空列表和空面板一律用 EmptyState；加载只用 Spinner；28px 的小按钮用 size=&quot;xs&quot;，点击区仍是 44px。">
                <div className="grid gap-6 md:grid-cols-3">
                    <Spec label="Card">
                        <Card className="p-4 text-footnote">页面底色、细边框、16px 圆角、无阴影。</Card>
                    </Spec>
                    <Spec label="EmptyState · inline">
                        <Card><EmptyState title="还没有评审循环" /></Card>
                    </Spec>
                    <Spec label="EmptyState · page">
                        <Card>
                            <EmptyState variant="page" title="选一个会话开始" subtitle="运行中的会话头像带彩色外圈。" action={{ label: '新会话', onClick: () => undefined }} />
                        </Card>
                    </Spec>
                    <Spec label="Spinner · xs / sm / md / lg">
                        <div className="flex items-center gap-4">
                            <Spinner size="xs" label={null} />
                            <Spinner size="sm" label={null} />
                            <Spinner size="md" label={null} />
                            <Spinner size="lg" label={null} />
                        </div>
                    </Spec>
                    <Spec label="小号 · Button xs / IconButton xs / Chip sm">
                        <div className="flex flex-wrap items-center gap-3">
                            <Button size="xs" variant="secondary">复制</Button>
                            <IconButton size="xs" label="关闭"><CloseIcon className="h-4 w-4" /></IconButton>
                            <Chip size="sm">报告</Chip>
                        </div>
                    </Spec>
                    <Spec label="ActionTile · OptionRow">
                        <div className="flex flex-col gap-3">
                            <div className="grid grid-cols-3 gap-2">
                                <ActionTile icon={<FileIcon className="h-5 w-5" />} label="文件" onClick={() => undefined} />
                                <ActionTile icon={<TerminalIcon className="h-5 w-5" />} label="终端" onClick={() => undefined} />
                                <ActionTile icon={<GlobeIcon className="h-5 w-5" />} label="预览" badge={2} onClick={() => undefined} />
                            </div>
                            <OptionRow checked title="方案 A" description="改动最小" disabled={false} onClick={() => undefined} />
                            <OptionRow checked={false} title="方案 B" disabled={false} onClick={() => undefined} />
                        </div>
                    </Spec>
                </div>
            </Section>

            <Section title="9 · 图标" note="只从 components/mobile/icons.tsx 引入；同一动作全站用同一个图标。缺图标就加到这个文件，不在组件里另写。">
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                    {Object.entries(Icons)
                        .filter(([name, Icon]) => name.endsWith('Icon') && typeof Icon === 'function')
                        .map(([name, Icon]) => {
                            const Glyph = Icon as ComponentType<{ className?: string }>
                            return (
                                <div key={name} className="flex flex-col items-center gap-2 rounded-xl border border-[var(--social-border)] px-1 py-3">
                                    <Glyph className="h-5 w-5" />
                                    <FitText kind="id" text={name.replace(/Icon$/, '')} className="w-full text-center text-caption text-[var(--social-fg-muted)]" />
                                </div>
                            )
                        })}
                </div>
            </Section>

            <Section title="10 · 结果报告 Report kit" note="负责人实时报告的组件（components/report/）：决策卡、进度列表、验收清单、风险卡、底部对话与验收栏。业务页用真实数据接入；固定文案走 i18n（report.*）。">
                <ReportKitSection />
            </Section>
        </div>
    )
}
