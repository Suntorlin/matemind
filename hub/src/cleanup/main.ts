/** Runs one cleanup command: `bun hub/src/cleanup/main.ts list`. A file of its own, so that importing job.ts starts nothing. */
import { cleanupJob } from './job'

process.exit(await cleanupJob(process.argv.slice(2)))
