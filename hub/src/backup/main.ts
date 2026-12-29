/** Runs one backup command: `bun hub/src/backup/main.ts list`. A file of its own, so that importing job.ts starts nothing. */
import { backupJob } from './job'

process.exit(await backupJob(process.argv.slice(2)))
