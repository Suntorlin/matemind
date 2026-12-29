import { logger } from "@/ui/logger";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { getProjectPath } from "./path";

export function claudeCheckSession(sessionId: string, path: string, configDir?: string) {
    const projectDir = getProjectPath(path, configDir);

    // Check if session id is in the project dir
    const sessionFile = join(projectDir, `${sessionId}.jsonl`);
    const sessionExists = existsSync(sessionFile);
    if (!sessionExists) {
        logger.debug(`[claudeCheckSession] Path ${sessionFile} does not exist`);
        return false;
    }

    return hasMessage(sessionFile);
}

/**
 * True when one line of the transcript is a message (has a uuid). Reads in small pieces and stops at the first hit:
 * a transcript can be hundreds of MB, and Bun keeps about three times the size of a whole-file read in this process.
 */
export function hasMessage(file: string, chunkBytes = 64 * 1024): boolean {
    const isMessage = (line: Buffer) => {
        try {
            return typeof JSON.parse(line.toString('utf-8')).uuid === 'string';
        } catch {
            return false;
        }
    };
    const fd = openSync(file, 'r');
    try {
        const chunk = Buffer.allocUnsafe(chunkBytes);
        let pending: Buffer[] = [];
        for (let read = readSync(fd, chunk, 0, chunkBytes, null); read > 0; read = readSync(fd, chunk, 0, chunkBytes, null)) {
            let from = 0;
            for (let end = chunk.indexOf(10, from); end >= 0 && end < read; end = chunk.indexOf(10, from)) {
                pending.push(chunk.subarray(from, end));
                if (isMessage(pending.length === 1 ? pending[0]! : Buffer.concat(pending))) return true;
                pending = [];
                from = end + 1;
            }
            // The chunk is used again, so the rest of an unfinished line is copied.
            if (from < read) pending.push(Buffer.from(chunk.subarray(from, read)));
        }
        return pending.length > 0 && isMessage(Buffer.concat(pending));
    } finally {
        closeSync(fd);
    }
}
