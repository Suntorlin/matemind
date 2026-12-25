import { describe, expect, it } from 'vitest';
import os from 'os';
import path from 'path';
import { allowedWorkdirRoots, checkWorkdirAllowed } from './allowedWorkdirs';

describe('MATEMIND_ALLOWED_WORKDIRS', () => {
  it('unset means no restriction', () => {
    expect(allowedWorkdirRoots({})).toBeNull();
    expect(checkWorkdirAllowed('/anything', null)).toBeNull();
  });
  it('allows the root and folders under it, refuses others and look-alike prefixes', () => {
    const roots = allowedWorkdirRoots({ MATEMIND_ALLOWED_WORKDIRS: '~/.matemind/work:/tmp/v2' })!;
    expect(roots[0]).toBe(path.join(os.homedir(), '.matemind/work'));
    expect(checkWorkdirAllowed('~/.matemind/work', roots)).toBeNull();
    expect(checkWorkdirAllowed(path.join(os.homedir(), '.matemind/work/matemind'), roots)).toBeNull();
    expect(checkWorkdirAllowed('/tmp/v2/a/b', roots)).toBeNull();
    expect(checkWorkdirAllowed(path.join(os.homedir(), 'dev/matemind'), roots)).toContain('refused');
    expect(checkWorkdirAllowed(path.join(os.homedir(), '.matemind/work-evil'), roots)).toContain('refused');
    expect(checkWorkdirAllowed('/tmp/v2/../etc', roots)).toContain('refused');
  });
});
