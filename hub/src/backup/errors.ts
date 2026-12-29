/** Why a backup did not work, in words for the user. `again`: the same thing may work in a few minutes. */
export type BackupErrorCode = 'config' | 'key' | 'login' | 'permission' | 'bucket' | 'offline' | 'storage' | 'foreign' | 'disk' | 'database' | 'busy' | 'interrupted' | 'damaged' | 'missing' | 'other'

export class BackupError extends Error {
    constructor(readonly code: BackupErrorCode, message: string, readonly again = false) {
        super(message)
        this.name = 'BackupError'
    }
}

export const asBackupError = (e: unknown): BackupError => {
    if (e instanceof BackupError) return e
    const code = (e as { code?: string } | null)?.code
    if (code === 'ENOSPC') return new BackupError('disk', '这台机器的硬盘满了', true)
    return new BackupError('other', e instanceof Error ? e.message : String(e), true)
}
