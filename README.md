# RezPad — Pick Up Where You Left Off

<p align="left">
  <img src="resumecue/resources/icon.png" width="72" height="72" alt="RezPad Official Logo" />
</p>

RezPad (`resumecue/`) is a privacy-first, 100% local-only Windows desktop productivity and context-recovery application.

## Repository Layout

- `resumecue/` — Electron + React + TypeScript + SQLite desktop application, official RezPad brand assets (`resources/`, `build/icon.ico`, `build/brand-assets/`), C# Chrome Native Messaging host (`native-host/`), Windows NSIS packaging config (`build/`, `electron-builder.yml`), and Vitest test suite (`test/`). See [resumecue/README.md](./resumecue/README.md) for architecture, build, test, and installer details.
- `extensions/chrome/` — Google Chrome Manifest V3 extension (**RezPad Companion**) with official multi-size icons (`icons/icon-{16,32,48,128}.png`) that reports active tab transitions only while RezPad monitoring is active and not in standby.
- `extensions/scripts/` — Development helper scripts (`install-host.bat`, `install-host.ps1`, `uninstall-host.ps1`) to register or unregister the Chrome Native Messaging host manifest.

## Quick Start

```bash
cd resumecue
npm install
npm run typecheck
npm test
npm run dev
```

## Key Shortcuts & Privacy Defaults

- **Global Region Capture Shortcut:** `Ctrl + Alt + Shift + S` (active only when Monitoring is ON and user is active).
- **Default Launch State:** Monitoring is always **OFF** on every fresh launch.
- **Local Storage Location:** `%APPDATA%\ResumeCue\` (preserved on upgrade and uninstall).
