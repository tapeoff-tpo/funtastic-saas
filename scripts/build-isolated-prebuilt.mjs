import { spawnSync } from 'node:child_process'

// External CI supplies only a DB-enforced read-only build credential.
// Never reuse the application runtime credential in the build process.
if (!process.env.BUILD_DATABASE_URL) throw new Error('BUILD_DATABASE_URL required')
if (process.env.DATABASE_URL) throw new Error('runtime DATABASE_URL must not be present in isolated build')
const env = { ...process.env, DATABASE_URL: process.env.BUILD_DATABASE_URL }
delete env.BUILD_DATABASE_URL
for (const args of [['scripts/verify-readonly-build.mjs'], ['node_modules/next/dist/bin/next', 'build']]) {
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' })
  if (result.error || result.status !== 0) process.exit(result.status || 1)
}
