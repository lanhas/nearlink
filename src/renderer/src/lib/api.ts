import type { NearlinkAPI } from '../../../shared/types'

/** The preload bridge; undefined when the page is opened outside the desktop app. */
export const api: NearlinkAPI = window.nearlink

/** User-facing text for an error, without Electron's IPC prefix. */
export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/, '')
}
