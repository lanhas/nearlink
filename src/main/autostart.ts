/** Passed by login items so the app starts in the tray instead of opening a window. */
export const HIDDEN_FLAG = '--hidden'

/** Quotes one Exec argument per the Desktop Entry spec, including its string-level escaping. */
export function desktopExecArgument(value: string): string {
  const escaped = value.replaceAll('%', '%%')
  if (/^[\w/.+,:=@-]+$/.test(escaped)) return escaped
  return `"${escaped.replace(/(["`$\\])/g, '\\$1')}"`.replaceAll('\\', '\\\\')
}

export function linuxAutostartEntry(executable: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Nearlink',
    'Name[zh_CN]=Nearlink 邻线',
    'Comment=Receive LAN messages and files in the background',
    'Comment[zh_CN]=在后台接收局域网消息与文件',
    `Exec=${desktopExecArgument(executable)} ${HIDDEN_FLAG}`,
    'Icon=nearlink',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    ''
  ].join('\n')
}
