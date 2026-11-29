# Changelog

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
