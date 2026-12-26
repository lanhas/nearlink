# Changelog

## 0.3.2 — 2026-12-27

- Match delivery acknowledgements to the event and recipient. Withdraw unsent messages immediately, and let direct messages through while a group waits for its invitation.
- Compare equal-sized files without a verified baseline by content. Recheck folders before moving them to the trash and protect nested case or Unicode name conflicts. Upgrade both devices for checked folder removal.
- Keep each draft's sending state across navigation, preserve late attachments, and release attachment slots when a batch fails. Open the latest messages when following a notification from a search result.
- Retry cancelled downloads even when all receive slots are busy. Verify regular files as well as images before replacing a Save As destination.
- Report a successful update after the conversation loads. Reclaim obsolete and interrupted downloads while keeping the current update and its logs.

## 0.3.1 — 2026-12-22

- Search within a conversation by text, file name, sender or date and jump back to the matching message. Browse files, images, videos and links from the conversation sidebar.
- Copy text across messages, review recipients and attachments before forwarding, and hide notification previews in Settings.
- Filter both file panes independently and narrow the transfer list by name, sender, direction and status. Older messages retain their attachment status beyond the recent transfer list.
- Verify images before saving and recheck attachments before forwarding. Improve transfer progress after retries and when several devices receive the same file.
- Keep the selected shared folder when it goes offline. Recheck permissions and settings before syncing, and wait for a direction change to take effect before allowing another action.

## 0.3.0 — 2026-12-07

- Files: a two-pane browser for folders other devices share. Upload, download, drag between panes, rename, delete and create folders, with a job queue that reports progress and per-item errors.
- Shared folders: each device is granted read-only or read-write access by its certificate; paths stay inside the folder, links are refused and deleted items go to the system trash.
- Folder sync: one click makes the other side match, sending only changed files and propagating deletions; switching the direction pulls the other side's changes back. A baseline of the last sync detects changes made on the receiving side, and the first sync or a sync that would lose such changes asks for confirmation first. Exclusion rules follow .gitignore and skip node_modules, virtual environments and system files by default.
- Pasting files copied in Finder, Explorer or a Linux file manager attaches them instead of pasting their names.
- Right-click menu on messages: copy text or links, open, reveal or save attachments, forward to another conversation and delete on this device. The hover copy button is gone; text fields get a native edit menu.
- The installed app, shortcuts, window title and notifications are named just "Nearlink".
- File operations report connection problems in words instead of error codes.

## 0.2.1 — 2026-11-29

First published release with Linux packages; 0.2.0 was tagged but stopped by the release checks.

- A periodic reconnect round that was still waiting when the node stopped read the closed database; quitting or updating with an offline device could raise an error.
- Quitting while a file was arriving could run the pending window refresh after the database closed; the refresh is now cancelled when the node stops, and stopping twice (quitting again, or quitting during an update) shuts down only once.
- Windows updates: once the new version reports healthy, cleanup is retried and never rolls the update back; the result is written last.

## 0.2.0 — 2026-11-29

- Linux x64 packages: `.deb` for Ubuntu/Debian with desktop entry, hicolor icons and AppArmor profile, plus an AppImage. Package file modes are normalized; the Electron archive ships world-writable files.
- Linux desktop integration: native window frame, `desktopName`/`app_id` matching the desktop entry, Ctrl+Q and zoom menus, tray unread state, launcher badge, XDG autostart.
- In-app updates on Linux: deb through pkexec with verification of a root-owned copy, AppImage swap with rollback. Update helpers no longer pass inherited sockets to the new version.
- Redesigned interface: readable type scale, conversation previews, follow-system appearance, settings, clickable links, search keyboard navigation, details drawer on narrow windows.
- Receive requests beyond three concurrent downloads queue instead of failing; avatars are center-cropped; peer refreshes no longer redraw the interface every few seconds; cached SQL statements and indexes for history pages.

## 0.1.0 — 2026-10-30

- TypeScript/Electron desktop application for macOS arm64 and Windows x64.
- Local SQLite history, device profiles, direct conversations, fixed-member groups and local notes.
- UDP discovery, manual IPv4 connections, certificate-based TLS and durable offline outbox.
- Images, native attachments, clipboard paste, streaming file ranges, restart/resume and SHA-256 verification.
- Search, device inventory, transfer history, system notifications, tray and light/dark appearance.
- Native platform CI, application smoke tests and GitHub Releases with installers and checksums.
