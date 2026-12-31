/**
 * What the desk needs from other contexts. The desk imports none of them; boot.ts passes the adapters
 * in ./wiring.ts, tests may pass fakes.
 */
import type { ItemStanding, ItemSummary, Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import type { Past } from './habits'

export interface DeskInbox {
    /** stillOpen: a memory card got words only; they are kept as a note. */
    answer(id: string, choice: string, note?: string): { ok: true; stillOpen?: true } | Refusal
    reopen(id: string): { ok: true } | Refusal
    /** Closed without an answer: nothing is sent to the line that asked. */
    dismiss(id: string): { ok: true } | Refusal
}

export interface DeskLines {
    /** Queues a message from the user on a line. A paused line keeps it pending and starts no session. */
    postAsUser(lineId: string, text: string, requestId: string): Promise<{ queueId: string } | Refusal>
    /** A note of Matemind to a line, not in the name of the user. It wakes a line that sleeps. The same id is one note. */
    tell(lineId: string, text: string, requestId: string): Promise<{ ok: true } | Refusal>
    /** Takes back a message that waits in a queue. sent = a session has it already. */
    recall(queueId: string): 'recalled' | 'sent' | 'none'
    /** messageTakeBack: the user takes back their own waiting words, as an idempotent command of the line scheduler. */
    takeBack(queueId: string, requestId: string): Promise<{ ok: true } | Refusal>
    /** The same for the last answer of an inbox decision. */
    recallInboxAnswer(inboxItemId: string): 'recalled' | 'sent' | 'none'
    /** Nothing may start on this line now. During the trial some employees are let go already. */
    frozen(lineId: string): boolean
    isPaused(lineId: string): boolean
    /** Reason of the hold that stops the line (draft, trial, spawn_failed, …); null = not held. */
    pauseReason(lineId: string): string | null
    /** Where items stand (lines/standing.ts), by their ids. */
    standings(lineIds: string[]): Map<string, ItemStanding & Pick<ItemSummary, 'helper'>>
}

/** A memory or an earlier decision of the user that may already answer a question. */
export interface Ruling {
    ref: string // memory:<id> or decision:<id>
    text: string
}

export interface DeskMemory {
    /** The user's rules and past decisions the line can see, nearest to the question first. */
    rulings(lineId: string, question: string): Promise<Ruling[]>
    /** What the user told somebody in their own words about not being asked, or not handling something, any more. An answer of theirs holds for every employee, a memory where it is kept. Nearest to the question first; shared:
     *  how many words that say something they must have in common with it. */
    stops(lineId: string, question: string, shared: number): Ruling[]
    /** What the user decided, of every employee and as it stands now, newest first. */
    decided(): Past[]
    /** An active 「以后别问我」 rule of this employee for exactly this question. */
    muted(employeeId: string, key: string): Ruling | null
    /** Keeps the user's own words as an active rule for one employee. Same key = same rule. */
    keepRule(input: { employeeId: string; text: string; key: string; sourceRefs: string[] }): string
    /** A decision is raw material (decision_records); it is not judged here. */
    recordDecision(input: { question: string; options: string[]; choice: string; lineId: string | null; sourceRef: string }): void
    /** Puts back what the answer of a memory card changed. false = changed again since, so nothing was touched. */
    takeBackCard(inboxItemId: string): boolean
    /** The user took a decision back: rules that came only from it stop, with an undo. */
    withdraw(sourceRef: string): void
}

export interface DeskPorts {
    inbox: DeskInbox
    lines: DeskLines
    memory: DeskMemory
    /** Words that may leave the machine for the judge: links with their host only; null = there is a secret in them. */
    safe(text: string): string | null
    /** The same with names of accounts, addresses and numbers taken out: enough to tell what a question is about. */
    masked(text: string): string | null
}

export type DeskPortsFactory = (kernel: V2Kernel) => DeskPorts
