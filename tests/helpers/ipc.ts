import { registerHooks } from 'node:module'

// Node test files run in isolated workers. Register only the supplied Electron doubles.
export async function loadIPC(electron: object) {
  const mock = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== 'electron') return next(specifier, context)
      const code =
        'export const {app,clipboard,ClipboardItem,dialog,ipcMain,Menu,nativeImage,shell,net,protocol,nativeTheme} = globalThis.mockElectron'
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) }
    }
  })

  Object.assign(globalThis, { mockElectron: electron })
  try {
    return await import('../../src/main/ipc')
  } finally {
    Reflect.deleteProperty(globalThis, 'mockElectron')
    mock.deregister()
  }
}
