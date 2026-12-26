import { lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { UPDATE_FILES } from './manifest'

export const JOB_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const packages = new Set(Object.values(UPDATE_FILES).flatMap((name) => [name, name + '.part']))
const metadata = new Set(['update.json', 'update.json.sig'])

/** Discard only files owned by the downloader. Helpers keep their job records, logs and backups. */
export async function discardPackage(root: string, id: string): Promise<void> {
  if (!JOB_ID.test(id)) return
  const directory = join(root, id)
  try {
    if (!(await lstat(directory)).isDirectory()) return
    const entries = await readdir(directory, { withFileTypes: true })
    const names = new Set(entries.map((entry) => entry.name))
    // A detached helper may still be replacing the app. Allow a day for interrupted jobs
    // without a result (including failed authorization) before reclaiming their installer.
    if (names.has('job.json') && !names.has('result.json')) {
      const job = await lstat(join(directory, 'job.json'))
      if (Date.now() - job.mtimeMs < 24 * 60 * 60 * 1000) return
    }
    const cacheOnly = entries.every((entry) => packages.has(entry.name) || metadata.has(entry.name))
    for (const entry of entries) {
      if (entry.isFile() && (packages.has(entry.name) || (cacheOnly && metadata.has(entry.name))))
        await unlink(join(directory, entry.name))
    }
    if (cacheOnly) await rmdir(directory)
  } catch {
    // Locked or missing files must not prevent launch or a newer download. Retry on next startup.
  }
}

/** Run before enabling IPC, when no downloads can be in progress. */
export async function pruneUpdateCache(root: string, keep?: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name !== keep) await discardPackage(root, entry.name)
  }
}
