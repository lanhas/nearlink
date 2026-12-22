import { net, protocol } from 'electron'
import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mediaResponse } from './core/media'
import type { Store } from './core/store'

const privileges = { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }

/** Must run before the app is ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'nearlink', privileges },
    { scheme: 'nearlink-media', privileges }
  ])
}

/** Local path of a shared or fully received file, or '' while it is incomplete. */
export function transferPath(store: Store, id: string): string {
  const file = store.transfer(id)
  if (!file) return ''
  return file.direction === 'send' ? file.sourcePath : file.state === 'complete' ? file.localPath : ''
}

export function handleProtocols(rendererRoot: string, store: () => Store): void {
  // The production interface is served from the bundle only; no arbitrary file reads.
  protocol.handle('nearlink', (request) => {
    const url = new URL(request.url)
    if (url.host !== 'app') return new Response('Not found', { status: 404 })
    const target = resolve(
      rendererRoot,
      '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)
    )
    if (!target.startsWith(rendererRoot + sep)) return new Response('Forbidden', { status: 403 })
    return net.fetch(pathToFileURL(target).toString())
  })
  // Image previews resolve registered attachment ids, never paths.
  protocol.handle('nearlink-media', (request) => mediaResponse(request, (id) => store().transfer(id)))
}
