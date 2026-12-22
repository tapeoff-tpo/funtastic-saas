import { spawnSync } from 'node:child_process'

// Build-only credential must be a DB-enforced read-only role; application runtime
// continues to use DATABASE_URL supplied by the deployment platform.
if (!process.env.BUILD_DATABASE_URL) throw new Error('BUILD_DATABASE_URL required')
const env = { ...process.env, DATABASE_URL: process.env.BUILD_DATABASE_URL }
delete env.BUILD_DATABASE_URL
for (const args of [['scripts/verify-readonly-build.mjs'], ['node_modules/next/dist/bin/next', 'build']]) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', env })
  if (result.error || result.status !== 0) process.exit(result.status || 1)
}
