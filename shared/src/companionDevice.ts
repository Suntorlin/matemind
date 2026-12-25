import { z } from 'zod'

/**
 * 小哈的硬件层协议：小脑（网页或手机里的语音控制器）和一个外形设备（屏幕、玩偶、舵机）之间的消息。
 *
 * 和传输方式无关：WebSocket、蓝牙、串口、同一台电脑里另一个标签页（BroadcastChannel）都发同样的 JSON。
 * 设计：
 * - 动作是「发出去不等完成」的提示（expects_response=false），设备回执只用于审计，不代表任务完成。
 * - 每条消息都有有效期。过期、旧轮次、旧序号一律丢弃。断线就清屏，不重放。
 * - 设备不收文字、录音、凭据、工具名，也不收模型生成的坐标。动作只能从设备自己报的能力表里选。
 */
export const DEVICE_PROTOCOL = 1

export const deviceModes = ['idle', 'listening', 'thinking', 'speaking', 'unavailable'] as const
/** look/rest 留给实体设备；网页形象目前只支持 nod/wave。 */
export const deviceGestures = ['nod', 'wave', 'look', 'rest'] as const
export const deviceButtons = ['talk', 'stop', 'mute'] as const

const id = z.string().min(1).max(64)
const count = z.number().int().nonnegative()

/** 主机 → 设备：当前状态。waiting 是还在等大脑回复的问题数，设备可以用它亮一盏「在想」的灯。 */
export const DeviceFrameMessage = z.object({
    type: z.literal('frame'), v: z.literal(DEVICE_PROTOCOL),
    epoch: id, turn: count, seq: count,
    mode: z.enum(deviceModes),
    level: z.number().min(0).max(1),
    waiting: count.max(9),
    expiresAt: count
}).strict()

/** 主机 → 设备：一个动作请求。 */
export const DeviceMotionMessage = z.object({
    type: z.literal('motion'), v: z.literal(DEVICE_PROTOCOL),
    epoch: id, turn: count, seq: count,
    gesture: z.enum(deviceGestures),
    expiresAt: count
}).strict()

/** 设备 → 主机：连上后先报自己是谁、能做什么。 */
export const DeviceHelloMessage = z.object({
    type: z.literal('hello'), v: z.literal(DEVICE_PROTOCOL),
    deviceId: id,
    model: z.string().min(1).max(64),
    capabilities: z.object({
        gestures: z.array(z.enum(deviceGestures)).max(deviceGestures.length),
        screen: z.object({ width: count.max(4096), height: count.max(4096) }).strict().optional(),
        speaker: z.boolean(),
        microphone: z.boolean(),
        buttons: z.array(z.enum(deviceButtons)).max(deviceButtons.length).default([])
    }).strict()
}).strict()

/** 设备 → 主机：动作回执。accepted 只表示收到，finished 才是做完；超时算「未知」。 */
export const DeviceReceiptMessage = z.object({
    type: z.literal('receipt'), v: z.literal(DEVICE_PROTOCOL),
    epoch: id, turn: count, seq: count,
    state: z.enum(['accepted', 'finished', 'rejected'])
}).strict()

/** 设备 → 主机：实体按键。按键只能开始、停止或静音，不能确认任何操作。 */
export const DeviceButtonMessage = z.object({
    type: z.literal('button'), v: z.literal(DEVICE_PROTOCOL),
    name: z.enum(deviceButtons)
}).strict()

export const DeviceInbound = z.discriminatedUnion('type', [DeviceHelloMessage, DeviceReceiptMessage, DeviceButtonMessage])
export const DeviceOutbound = z.discriminatedUnion('type', [DeviceFrameMessage, DeviceMotionMessage])

export type DeviceHello = z.infer<typeof DeviceHelloMessage>
export type DeviceInboundMessage = z.infer<typeof DeviceInbound>
export type DeviceOutboundMessage = z.infer<typeof DeviceOutbound>
export type DeviceGesture = typeof deviceGestures[number]
export type DeviceButton = typeof deviceButtons[number]
