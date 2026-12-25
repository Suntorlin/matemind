/** Words written and not sent yet: kept on this device, by what they are about. */
const DRAFT = 'matemind.draft.'
export const DRAFTED = 'matemind:draft'
export const readDraft = (key?: string) => { try { return key ? localStorage.getItem(DRAFT + key) ?? '' : '' } catch { return '' } }
export const writeDraft = (key: string | undefined, text: string) => { if (!key) return; try { if (text) localStorage.setItem(DRAFT + key, text); else localStorage.removeItem(DRAFT + key) } catch { /* no storage: the words live as long as the page */ } }
/** Two texts in one box: the one that comes back first, then what was typed since. */
export const both = (back: string, now: string) => (!now.trim() || now === back ? back : !back.trim() ? now : `${back}\n${now}`)
/** Puts words back into the box of `key`, also when it is on screen: a message taken back, or kept for the network and then refused. What is in the box stays. */
export function returnDraft(key: string, text: string) { writeDraft(key, both(text, readDraft(key))); window.dispatchEvent(new CustomEvent(DRAFTED, { detail: key })) }
/** The words are kept in another place now, so the box must not have them a second time after a reload. */
export const dropDraft = (key: string, text: string) => { if (readDraft(key).trim() === text.trim()) writeDraft(key, '') }
/** What is still written in a box that is not on screen. */
export const draftIn = (key: string) => readDraft(key).trim()
