#!/usr/bin/env bun
/** v1 → v2 data migration. See hub/src/v2/migrate/cli.ts for the options. */
import { main } from '../src/v2/migrate/cli'

process.exit(await main())
