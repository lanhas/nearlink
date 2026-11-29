// electron-builder afterPack hook. The official Electron zip stores 0777/0666 file modes
// and they are extracted verbatim, so a deb built from them would install world-writable
// files under /opt. Normalize: directories and executables 0755, other files 0644.
// The deb's post-install script still adjusts chrome-sandbox where it needs setuid.
const { chmod, lstat, readdir } = require('node:fs/promises')
const { join } = require('node:path')

async function normalize(path) {
  const info = await lstat(path)
  if (info.isSymbolicLink()) return
  if (info.isDirectory()) {
    await chmod(path, 0o755)
    for (const entry of await readdir(path)) await normalize(join(path, entry))
  } else await chmod(path, info.mode & 0o111 ? 0o755 : 0o644)
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'linux') await normalize(context.appOutDir)
}
