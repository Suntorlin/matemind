/**
 * Trial-instance guard: MATEMIND_ALLOWED_WORKDIRS is a ':'-separated list of folder roots.
 * When it is set, the runner refuses to start a session outside these roots (a v2 trial
 * instance must not work in a real repository). Unset = no restriction.
 */
import os from 'os';
import path from 'path';

export function allowedWorkdirRoots(env: Record<string, string | undefined> = process.env): string[] | null {
  const raw = env.MATEMIND_ALLOWED_WORKDIRS?.trim();
  if (!raw) return null;
  return raw
    .split(':')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => path.resolve(p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p));
}

/** Null when allowed; otherwise the refusal message. */
export function checkWorkdirAllowed(directory: string, roots: string[] | null): string | null {
  if (!roots) return null;
  const dir = path.resolve(directory.startsWith('~') ? path.join(os.homedir(), directory.slice(1)) : directory);
  const ok = roots.some((root) => dir === root || dir.startsWith(root + path.sep));
  return ok ? null : `This runner only starts sessions under ${roots.join(', ')} (MATEMIND_ALLOWED_WORKDIRS); refused: ${directory}`;
}
