/**
 * The backup process, and the same commands for a person in a terminal. It is a process of its own, so a run takes no time
 * from the hub, and it stands back for everything else on the machine (nice).
 *
 *   matemind hub backup run | list | restore … | test | help
 *   bun hub/src/backup/main.ts …     from the source, also on a machine without a hub
 */
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { homedir, setPriority } from 'node:os'
import { parseArgs } from 'node:util'
import { DEFAULT_FOLDER, identityIn, readConfig, readCredentials, tidyStorage, type BackupConfig, type Credentials } from './config'
import { asBackupError, BackupError } from './errors'
import { pushReports, type GithubLast } from './github'
import { Restorer, type What } from './restore'
import { claimFolder, runBackup, setupOf } from './run'
import { Sealer } from './seal'
import { placesOf } from './sources'
import { runJob } from './state'
import { RemoteFolder } from './storage'

const HELP = `matemind hub backup run                       back up now, with the settings of 设置 › 备份
matemind hub backup list                      the backups that are in the storage
matemind hub backup restore <what> --to DIR   bring something back into a new folder
    what: database | memory | all | report <report id>
    --date 2026-01-15                     of that day; without it the newest
matemind hub backup test                      write, read and delete one small file
matemind hub backup github                    push the text of the reports to the private repository

On a machine without these settings, give them this way (nothing secret on the command line):
    --key-file key.txt                    the encryption key
    MATEMIND_BACKUP_ENDPOINT, MATEMIND_BACKUP_BUCKET, MATEMIND_BACKUP_FOLDER (${DEFAULT_FOLDER}), MATEMIND_BACKUP_REGION
    MATEMIND_BACKUP_ACCESS_KEY_ID, MATEMIND_BACKUP_SECRET_ACCESS_KEY
`

const places = () => placesOf(process.env, homedir())
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`)

/** From the environment when it names a storage, else the settings of this machine. */
function accessOf(keyFile?: string): { config: BackupConfig; credentials: Credentials; identity: string } {
    const env = process.env, endpoint = env.MATEMIND_BACKUP_ENDPOINT, dataDir = places().dataDir
    const identity = keyFile ? identityIn(readKeyFile(keyFile)) : null
    if (!endpoint) { const s = setupOf(dataDir); return identity ? { ...s, identity } : s }
    const accessKeyId = env.MATEMIND_BACKUP_ACCESS_KEY_ID, secretAccessKey = env.MATEMIND_BACKUP_SECRET_ACCESS_KEY, bucket = env.MATEMIND_BACKUP_BUCKET
    if (!accessKeyId || !secretAccessKey || !bucket) throw new BackupError('config', '还缺 MATEMIND_BACKUP_BUCKET、MATEMIND_BACKUP_ACCESS_KEY_ID 或 MATEMIND_BACKUP_SECRET_ACCESS_KEY')
    if (!identity) throw new BackupError('config', '还缺加密密钥：--key-file key.txt')
    const storage = tidyStorage({ kind: 's3', accountId: '', endpoint, bucket, folder: env.MATEMIND_BACKUP_FOLDER ?? '', region: env.MATEMIND_BACKUP_REGION ?? (endpoint.includes('.r2.cloudflarestorage.com') ? 'auto' : '') })
    return { config: { storage } as BackupConfig, credentials: { accessKeyId, secretAccessKey }, identity }
}
const readKeyFile = (path: string): string => { if (!existsSync(path)) throw new BackupError('config', `没有这个文件：${path}`); return readFileSync(path, 'utf8') }

async function run(): Promise<void> {
    const at = places()
    const last = await runJob(at.dataDir, 'backup', (step) => runBackup({ places: at, setup: setupOf(at.dataDir), onStep: step }))
    console.log(`备份好了。这次传了 ${mb(last.sent)}，存储里一共 ${mb(last.stored)}${last.unread ? `。有 ${last.unread} 个文件本机读不到` : ''}`)
}

export async function backupJob(args: string[]): Promise<number> {
    process.umask(0o077)
    try {
        const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: { to: { type: 'string' }, date: { type: 'string' }, 'key-file': { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
        const [command, what, id] = positionals
        if (o.help || !command || command === 'help') { console.log(HELP); return 0 }
        if (command === 'run') { try { setPriority(15) } catch { /* not allowed here */ } await run(); return 0 }
        if (command === 'github') {
            try { setPriority(15) } catch { /* not allowed here */ }
            const at = places(), config = readConfig(at.dataDir).github, token = readCredentials(at.dataDir).githubToken
            const r = await runJob<GithubLast>(at.dataDir, 'github', (step) => pushReports({ dataDir: at.dataDir, dbPath: at.dbPath, config, token, onStep: step }))
            console.log(`${r.commit ? `推好了，新增 ${r.added}，更新 ${r.changed}` : '没有变化，不用推'}。仓库里一共 ${r.total} 份${r.held.length ? `。${r.held.length} 份里像有密钥，没有推` : ''}`)
            return 0
        }
        if (command === 'test') {
            const dataDir = places().dataDir, config = readConfig(dataDir), credentials = readCredentials(dataDir)
            await new RemoteFolder(config, credentials as Credentials, [1000]).probe()
            console.log('能写、能读、能删')
            return 0
        }
        if (command !== 'list' && command !== 'restore') throw new BackupError('config', `没有这个命令：${command}\n\n${HELP}`)
        const a = accessOf(o['key-file']), remote = new RemoteFolder(a.config, a.credentials), sealer = await Sealer.open(a.identity)
        await claimFolder(remote, sealer.recipient, { write: false }).catch((e: unknown) => { throw e instanceof BackupError && e.code === 'foreign' ? new BackupError('key', '这把加密密钥不是这些备份的那一把') : e })
        const from = new Restorer(remote, sealer, console.log)
        if (command === 'list') {
            const days = await from.days()
            console.log(days.length ? ['日子        哪一次           数据库      记忆', ...days.map((d) => [d.day, d.run, d.database === null ? '清掉了' : mb(d.database), d.memory === null ? '没有' : mb(d.memory)].join('  '))].join('\n') : '还没有备份')
            return 0
        }
        const kind = what === 'db' ? 'database' : what
        if (!['database', 'memory', 'all', 'report'].includes(kind ?? '') || !o.to || (kind === 'report' && !id)) throw new BackupError('config', `要写恢复什么、放到哪里\n\n${HELP}`)
        const r = await from.restore((kind === 'report' ? { kind, id } : { kind }) as What, o.to, o.date, places().dataDir)
        chmodSync(r.folder, 0o700)
        console.log([`放在 ${r.folder}：${r.files} 个文件，${mb(r.bytes)}`, ...r.notes, ...(r.bad.length ? [`有 ${r.bad.length} 个文件没取回来，或者和备份时的不一样：`, ...r.bad.slice(0, 20)] : ['每个文件都和备份时的一样'])].join('\n'))
        return r.bad.length ? 1 : 0
    } catch (e) {
        // The words only: never the request, the settings or a stack.
        console.error(`没办成：${asBackupError(e).message}`)
        return 1
    }
}

/** Which job this process was started for, with its arguments: `hub backup …`, `hub cleanup …`, or without the "hub". */
export function jobArgs(argv: readonly string[]): { job: 'backup' | 'cleanup'; args: string[] } | null {
    const args = argv.slice(2), at = args[0] === 'hub' || args[0] === 'server' ? 1 : 0, job = args[at]
    return job === 'backup' || job === 'cleanup' ? { job, args: args.slice(at + 1) } : null
}
