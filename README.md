![Dashboard de Estudos](docs/images/cover.svg)

# Dashboard de Estudos

**Personal study tracker with structured roadmap, local persistence, and optional cloud sync.**

![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3ECF8E?style=flat-square&logo=supabase&logoColor=white)

**Status:** Active development · **Live app:** https://dashboard-estudos-ai-cfo.marianavagostini.workers.dev/

## Visual Preview

![Current overview](docs/assets/overview-current.png)

![Import a JSON report](docs/assets/import-json-current.png)

![Paste a Gemini report](docs/assets/import-paste-current.png)

![Import demo](docs/assets/import-demo.gif)

## Key Features

- **Implemented:** 21 modules and 84 stages in a structured learning roadmap
- **Implemented:** study progress tracking and topic status management
- **Implemented:** prerequisite-based learning organization
- **Implemented:** local persistence with IndexedDB and import/export backup
- **Implemented:** PWA manifest, service worker, and offline navigation fallback
- **Implemented:** optional Supabase synchronization when configured and authenticated
- **Implemented:** Gemini/ChatGPT study-report import by JSON file or pasted text, with optional session metadata
- **Implemented:** unknown topics routed to Estudos Livres (free studies) without manual catalog mapping
- **Implemented:** import preview and explicit user confirmation before completion is recorded

## Architecture

![Architecture](docs/images/architecture.svg)

```mermaid
flowchart LR
    User --> ReactUI[React + TypeScript UI]
    ReactUI --> State[Roadmap and progress state]
    State --> IndexedDB[(IndexedDB)]
    State -. optional sync .-> Supabase[(Supabase)]
```

## How It Works

1. The user opens a roadmap module and updates stage progress.
2. React components render roadmap, milestones, and settings views.
3. Study data persists locally in IndexedDB, so core use works offline.
4. When Supabase is configured, data can synchronize across devices.


## Getting Started

```bash
git clone https://github.com/marianavagostini-byte/dashboard-estudos-ai-cfo.git
cd dashboard-estudos-ai-cfo
npm install
npm run dev
```

Open `http://localhost:5173/`.

## Testing

```bash
npm test
npm run test:pwa
npm run test:reports
```

## Configuration

Optional Supabase sync uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Never use a service-role key in the browser.

## Author

**Mariana Vieira** · [GitHub](https://github.com/marianavagostini-byte) · [LinkedIn](https://www.linkedin.com/in/mariana-vieira-1b4980213/)

## Gemini Import Flow

```mermaid
flowchart LR
    Gemini[Study with Gemini] --> JSON[Report JSON v3]
    JSON --> Preview[Preview and validation]
    Preview --> Confirm[Explicit confirmation]
    Confirm --> Topics[Catalog or free topics]
    Topics --> IndexedDB[(IndexedDB)]
```

The report `session` field is optional. Free topics outside the catalog are imported into Estudos Livres with their own identifiers; importing alone does not mark learning as proven.

## Backup and Restore

```mermaid
flowchart LR
    IndexedDB[(IndexedDB)] --> Export[Export backup JSON]
    Export --> File[Local backup file]
    File --> Import[Import with preview]
    Import --> IndexedDB
```

## PWA / Offline

```mermaid
flowchart LR
    FirstLoad[First load online] --> SW[Service worker caches app shell]
    SW --> Offline[Offline navigation]
    Offline --> IndexedDB[(IndexedDB data)]
```

Core study features work offline after the first load. Supabase sync is optional and never required to open the app.
