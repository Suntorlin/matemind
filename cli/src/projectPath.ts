import { dirname, resolve, join } from 'path';
import { fileURLToPath } from 'url';
import { configuration } from '@/configuration';
import packageJson from '../package.json';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Bun embeds compiled code in a virtual filesystem: /$bunfs/ (Linux/macOS) or /~BUN/ (Windows) */
const bunMain = globalThis.Bun?.main ?? '';
const isCompiled = bunMain.includes('$bunfs') || bunMain.includes('/~BUN/');

/** Set by scripts/build-bundle.ts: this code lies in cli/.bundle/<commit>/ and not in cli/src/. */
declare const MATEMIND_PACKED: boolean | undefined;
const isPacked = typeof MATEMIND_PACKED !== 'undefined' && MATEMIND_PACKED;

export function projectPath(): string {
    return isPacked ? resolve(__dirname, '..', '..') : resolve(__dirname, '..');
}

export function runtimePath(): string {
    if (!isCompiled) {
        return projectPath();
    }

    return join(configuration.happyHomeDir, 'runtime', packageJson.version);
}

export function isBunCompiled(): boolean {
    return isCompiled;
}
