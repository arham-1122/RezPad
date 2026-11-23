# Reflow — Pick Up Where You Left Off.

**A privacy-first Windows desktop application designed to help you recover your workflow after interruptions.**

Reflow is a local-first productivity and context-recovery application that helps users understand what they were working on before an interruption and return to it without having to reconstruct everything manually.

It captures relevant desktop activity, browser context, and work sessions locally, providing a structured view of recent activity and helping users resume where they left off.

**No cloud accounts. No remote data collection. Your activity stays on your device.**

---

## Overview

Switching between applications, taking breaks, restarting a computer, or getting interrupted can make it difficult to remember exactly where you left off.

Reflow aims to solve this problem by maintaining a local record of work context, including desktop application activity and browser sessions.

Instead of relying on users to remember every open task, Reflow provides a way to revisit their recent working context and continue more easily.

## Key Features

- **Desktop Activity Tracking:** Monitors the active Windows application and detects application switching.
- **Browser Context Tracking:** Uses a Chrome extension to capture relevant browser tab activity.
- **Local Activity Storage:** Stores activity and session information in a local SQLite database.
- **Application Switching Detection:** Tracks transitions between desktop applications and browser sessions.
- **Interruption Awareness:** Manages activity session lifecycles around interruptions, idle periods, and Windows lifecycle events.
- **Privacy-First Architecture:** Keeps activity information on the local device rather than sending it to a cloud service.
- **Lightweight Design:** Prioritizes efficient background monitoring and minimal resource consumption.

## Technology Stack

| Technology | Purpose |
|---|---|
| Electron | Cross-process desktop application architecture |
| React | User interface |
| TypeScript | Type-safe application development |
| SQLite | Local activity and session persistence |
| better-sqlite3 | SQLite database integration |
| Chrome Extension APIs | Browser activity and tab events |
| Native Messaging | Communication between Chrome and the desktop application |
| Windows APIs | Active-window and desktop activity tracking |

## Architecture

Reflow consists of three main components:

### 1. Desktop Application
Built with Electron, React, and TypeScript.

Responsible for:
- Rendering the application interface.
- Managing application lifecycle events.
- Coordinating activity tracking services.
- Managing local data and session recovery.

### 2. Windows Activity Tracking
Monitors the foreground application and detects transitions between applications.

Responsible for:
- Identifying the currently active desktop application.
- Detecting application switching.
- Managing desktop activity sessions.
- Handling monitoring and Windows lifecycle transitions.

### 3. Chrome Extension
Communicates with the desktop application through Chrome Native Messaging.

Responsible for:
- Observing relevant browser tab events.
- Sending browser activity information to the native application.
- Supporting synchronization between browser context and desktop activity.

### Data Flow

```text
        Windows Desktop
              |
              v
     Active Window Tracking
              |
              v
       Electron Application
              |
              +-------------------+
              |                   |
              v                   v
       Activity Service     Native Messaging
              |                   |
              v                   v
        SQLite Database     Chrome Extension
                                  |
                                  v
                            Browser Events
```

## Privacy & Security

Privacy is a core design principle of Reflow.

- Activity data is stored locally using SQLite.
- No cloud synchronization is required.
- No user account is required.
- No remote backend is required.
- Browser communication uses Chrome Native Messaging.
- The application is designed to avoid unnecessary background activity and data collection.

## Project Structure

The project is organized around the desktop application, activity-tracking services, database layer, and Chrome extension.

```text
Reflow/
│
├── extensions/
│   └── chrome/
│       ├── background.js
│       └── manifest.json
│
├── src/
│   ├── main/
│   ├── renderer/
│   ├── services/
│   └── ...
│
├── package.json
└── README.md
```

*Note: The directory tree above is illustrative. Update it to match the actual repository structure before publishing.*

## Development Status

**Currently in active development.**

The project is being developed incrementally, with a focus on application reliability, accurate activity tracking, lifecycle management, and efficient background performance.

Current development priorities include:
- Reliable desktop and browser activity synchronization.
- Accurate session lifecycle management.
- Windows sleep, lock, and resume handling.
- Race-condition prevention and event consistency.
- Background performance optimization.
- Recovery experience improvements.

## Design Principles

Reflow is built around a few important principles:

1. **Privacy First:** Keep personal activity information on the user's device.
2. **Reliability:** Prioritize accurate activity tracking and consistent session records.
3. **Lightweight Performance:** Avoid unnecessary CPU, memory, disk, and battery consumption.
4. **Simplicity:** Help users resume work without adding complexity to their workflow.
5. **User Control:** Keep the user in control of their locally stored information.

## Roadmap

- [x] Core Electron application architecture
- [x] Windows foreground activity tracking
- [x] Chrome extension integration
- [x] Native Messaging communication
- [x] Local SQLite activity persistence
- [ ] Finalize browser and desktop lifecycle edge cases
- [ ] Background performance optimization
- [ ] Improve interruption recovery experience
- [ ] Final packaging and release validation

## Getting Started

### Prerequisites

- Windows 10 or Windows 11
- Node.js
- npm
- Google Chrome

### Installation

Clone the repository:

```bash
git clone https://github.com/YOUR_USERNAME/reflow.git
cd reflow
```

Install dependencies:

```bash
npm install
```

### Running the Application

Check the available scripts in `package.json` and run the development command configured for the project.

For example, if the project defines a `dev` script:

```bash
npm run dev
```

### Chrome Extension Setup

1. Open Google Chrome.
2. Navigate to `chrome://extensions/`.
3. Enable Developer mode.
4. Select Load unpacked.
5. Select the project's Chrome extension directory.
6. Configure the Native Messaging host registration required by the desktop application.

*The native host registration and extension configuration must match the actual local installation paths.*

## Contributing

Reflow is currently under active development. Contributions, suggestions, and technical feedback are welcome.

Please open an issue before proposing major architectural changes.

## License

License information will be added before the first public release.

---

**Reflow — Pick up where you left off.**
