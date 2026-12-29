import { BACKGROUND_MARK } from '@matemind/protocol/v2'

/** What the user wrote for this item. Under it Matemind may have put background, also the sentences that are for other items: they are not said here. */
export const ownWords = (text: string): string => text.split(BACKGROUND_MARK)[0]!
