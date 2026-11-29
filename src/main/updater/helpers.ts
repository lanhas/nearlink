// Helpers run outside the application being replaced. Paths are passed as data,
// never interpolated into a command. They wait for the old app to close first.
export function windowsHelperPayload(): string {
  return Buffer.from(windowsHelper, 'utf16le').toString('base64')
}

export function windowsHelperArguments(script = windowsBootstrap): string[] {
  // PowerShell's documented UTF-16LE command transport preserves multiline
  // source across Windows argument quoting. No execution policy is changed.
  return [
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')
  ]
}

// Chromium does not mark every descriptor close-on-exec, so helpers inherit the old
// instance's sockets and would pass them on to the new version. Bash can close
// descriptors above 9; plain sh cannot, so this is skipped there. Run with -c so no
// descriptor is reading the script itself.
export const closeInherited = [
  'if [ -n "${BASH_VERSION:-}" ]; then',
  '  for fd in $(ls /proc/$$/fd 2>/dev/null || ls /dev/fd); do',
  '    if [ "$fd" -gt 2 ]; then eval "exec $fd>&-"; fi',
  '  done 2>/dev/null',
  'fi',
  ''
].join('\n')

// macOS app bundles and Linux AppImages: swap the application while it is closed, start
// the new version and restore the previous one if it does not report healthy in time.
export const posixHelper = String.raw`set -u
${closeInherited}old_pid="$1"
target="$2"
candidate="$3"
backup="$4"
stage="$5"
job="$6"
id="$7"
executable="$8"
package="$9"
moved=0
installed=0
new_pid=""
rollback() {
  if [ -n "$new_pid" ]; then kill "$new_pid" 2>/dev/null || true; sleep 1; fi
  if [ "$moved" = 1 ] && [ -e "$backup" ]; then
    if [ "$installed" = 1 ]; then /bin/rm -rf "$target"; fi
    /bin/mv "$backup" "$target" || exit 3
  fi
  "$executable" --nearlink-update-failed >> "$job/relaunch.log" 2>&1 &
  printf '{"status":"failed","pid":%s}' "$!" > "$job/result.json"
  exit 1
}
printf ready > "$job/helper-ready"
count=0
while kill -0 "$old_pid" 2>/dev/null; do
  count=$((count + 1))
  if [ "$count" -ge 300 ]; then exit 2; fi
  sleep 0.2
done
# Give the old instance's child processes a moment to exit as well.
sleep 1
/bin/mv "$target" "$backup" || rollback
moved=1
/bin/mv "$candidate" "$target" || rollback
installed=1
"$executable" "--nearlink-update-job=$id" >> "$job/relaunch.log" 2>&1 &
new_pid=$!
count=0
while [ ! -f "$job/healthy.json" ]; do
  count=$((count + 1))
  if [ "$count" -ge 225 ]; then rollback; fi
  if ! kill -0 "$new_pid" 2>/dev/null; then
    # It may have reported healthy just before exiting.
    if [ -f "$job/healthy.json" ]; then break; fi
    rollback
  fi
  sleep 0.2
done
if [ -n "$stage" ]; then /bin/rm -rf "$stage"; else /bin/rm -f "$backup"; fi
/bin/rm -f "$package"
# Written last, so it marks a finished update including cleanup.
printf '%s' '{"status":"complete"}' > "$job/result.json"
`

// After a package install: wait for the running version to exit, then start the new one.
export const relaunchHelper = String.raw`${closeInherited}old_pid="$1"
shift
count=0
while kill -0 "$old_pid" 2>/dev/null; do
  count=$((count + 1))
  if [ "$count" -ge 300 ]; then exit 2; fi
  sleep 0.2
done
sleep 1
exec "$@"
`

// Runs as root through pkexec with the package path, its SHA-256 and the expected
// version as arguments. The checks run on a root-owned copy, so the file cannot be
// swapped by another process between verification and installation.
export const debInstallScript = String.raw`set -eu
package="$1"
sha256="$2"
version="$3"
stage="$(mktemp -d /tmp/nearlink-update.XXXXXXXX)"
trap 'rm -rf "$stage"' EXIT
cp -- "$package" "$stage/nearlink.deb"
if ! printf '%s  %s\n' "$sha256" "$stage/nearlink.deb" | sha256sum --check --status; then
  echo 'Package checksum mismatch.' >&2
  exit 3
fi
if [ "$(dpkg-deb --field "$stage/nearlink.deb" Package)" != nearlink ] || [ "$(dpkg-deb --field "$stage/nearlink.deb" Version)" != "$version" ]; then
  echo 'Unexpected package name or version.' >&2
  exit 4
fi
export DEBIAN_FRONTEND=noninteractive
if command -v apt-get >/dev/null 2>&1; then
  apt-get install -y -o DPkg::Lock::Timeout=120 "$stage/nearlink.deb"
else
  dpkg -i "$stage/nearlink.deb"
fi
`

export const windowsHelper = String.raw`
$ErrorActionPreference = 'Stop'
$job = Get-Content -LiteralPath $env:NEARLINK_UPDATE_JOB_FILE -Raw -Encoding UTF8 | ConvertFrom-Json
$moved = $false
$started = $null
function Log-Update($message) {
  # Logging must never change the outcome of an update.
  try { [IO.File]::AppendAllText((Join-Path $job.directory 'helper-trace.log'), ((Get-Date -Format o) + ' ' + $message + [Environment]::NewLine)) } catch {}
}
function Move-WithRetry($from, $to) {
  for ($attempt = 0; $attempt -lt 50; $attempt++) {
    try { Move-Item -LiteralPath $from -Destination $to -ErrorAction Stop; return }
    catch { if ($attempt -eq 49) { throw }; Start-Sleep -Milliseconds 200 }
  }
}
# Files can stay locked for a while after an update, for example while an antivirus scans
# the old EXE. Retry, then leave the file in place instead of failing.
function Remove-WithRetry($path) {
  for ($attempt = 0; $attempt -lt 150; $attempt++) {
    try {
      if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction Stop }
      return
    } catch { Start-Sleep -Milliseconds 200 }
  }
  Log-Update "Could not remove $path; it was left in place."
}
try {
  Log-Update "Helper $PID started; waiting for application $($job.pid)"
  [IO.File]::WriteAllText((Join-Path $job.directory 'helper-ready'), ('{"pid":' + $PID + '}'))
  for ($attempt = 0; Get-Process -Id $job.pid -ErrorAction SilentlyContinue; $attempt++) {
    if ($attempt -ge 300) { throw 'The running application did not exit.' }
    Start-Sleep -Milliseconds 200
  }
  Log-Update 'Application exited'
  if ($job.mode -eq 'portable') {
    Move-WithRetry $job.target $job.backup
    $moved = $true
    Move-WithRetry $job.candidate $job.target
  } else {
    Log-Update 'Starting silent installer'
    $installer = Start-Process -FilePath $job.package -ArgumentList @('/S', '--updated') -PassThru
    if (!$installer.WaitForExit(180000)) { throw 'Installer did not finish in time.' }
    Log-Update "Installer exited with code $($installer.ExitCode)"
    if ($installer.ExitCode -ne 0) { throw "Installer exited with code $($installer.ExitCode)." }
  }
  Remove-Item Env:NEARLINK_UPDATE_JOB_FILE -ErrorAction SilentlyContinue
  Remove-Item Env:NEARLINK_UPDATE_HELPER_COMMAND -ErrorAction SilentlyContinue
  $started = Start-Process -FilePath $job.target -ArgumentList "--nearlink-update-job=$($job.id)" -PassThru
  Log-Update "Relaunched application $($started.Id)"
  for ($attempt = 0; !(Test-Path -LiteralPath (Join-Path $job.directory 'healthy.json')); $attempt++) {
    if ($attempt -ge 225) { throw 'The updated application did not start.' }
    Start-Sleep -Milliseconds 200
    $started.Refresh()
  }
  Log-Update 'Updated application is healthy'
} catch {
  $_ | Out-File -LiteralPath (Join-Path $job.directory 'helper-error.log') -Encoding UTF8
  if ($started -and !$started.HasExited) { Stop-Process -Id $started.Id -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
  if ($moved -and (Test-Path -LiteralPath $job.backup)) {
    Remove-Item -LiteralPath $job.target -Force -ErrorAction SilentlyContinue
    Move-WithRetry $job.backup $job.target
  }
  [IO.File]::WriteAllText((Join-Path $job.directory 'result.json'), '{"status":"failed"}')
  if (Test-Path -LiteralPath $job.target) { Start-Process -FilePath $job.target -ArgumentList '--nearlink-update-failed' }
  exit 1
}
# The new version is installed and healthy. Nothing below may roll it back: cleanup is
# best effort, and the result is written last so it marks the final state.
if ($moved) { Remove-WithRetry $job.backup }
Remove-WithRetry $job.package
try { [IO.File]::WriteAllText((Join-Path $job.directory 'result.json'), '{"status":"complete"}') }
catch { Log-Update "Could not write the result: $_" }
`

// libuv assigns direct non-detached children to a kill-on-parent-exit job, but
// permits their children to run independently (SILENT_BREAKAWAY_OK). The small
// launcher runs PowerShell normally; its helper can then finish after GUI exit.
const windowsBootstrap = String.raw`
$ErrorActionPreference = 'Stop'
$job = Get-Content -LiteralPath $env:NEARLINK_UPDATE_JOB_FILE -Raw -Encoding UTF8 | ConvertFrom-Json
$helper = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $env:NEARLINK_UPDATE_HELPER_COMMAND) -WindowStyle Hidden -PassThru
[IO.File]::WriteAllText((Join-Path $job.directory 'bootstrap.json'), ('{"pid":' + $helper.Id + '}'))
Wait-Process -Id $job.pid -Timeout 65 -ErrorAction SilentlyContinue
`
