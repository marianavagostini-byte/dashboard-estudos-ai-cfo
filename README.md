# Study Dashboard — AI Personal CFO

## Project Overview

A personal study management application designed to organize programming learning paths and track learning progress through a structured roadmap. The application provides tools to manage study topics, monitor progress, organize learning prerequisites, and maintain study data.

## Key Features

- 21 modules and 84 stages in a structured learning roadmap
- Study progress tracking and topic status management
- Prerequisite-based learning organization
- Local data persistence using IndexedDB
- Data import and export for backup and recovery
- Modular application architecture

## Technology Stack

- **Frontend:** React, TypeScript, JavaScript, Vite
- **Database:** IndexedDB
- **Cloud Synchronization:** Optional Supabase integration
- **Version Control:** Git and GitHub

## Architecture

The application uses a modular structure that separates roadmap definitions, data persistence, progress management, and optional cloud synchronization. This separation helps keep the application organized and makes individual responsibilities easier to maintain.

## Getting Started

### Prerequisites

- Node.js 20 or later
- npm
- A modern browser with IndexedDB support

Clone the repository and install the dependencies:

```bash
git clone https://github.com/marianavagostini-byte/dashboard-estudos-ai-cfo.git
cd dashboard-estudos-ai-cfo
npm install
npm run dev
```

Open `http://localhost:5173/` in your browser to access the application.

### Production Build

To generate the production build, run:

```bash
npm run build
```

The generated production assets are placed in the `dist/` directory.

## Testing

The repository provides the following test commands:

```bash
npm test
npm run test:pwa
npm run test:reports
```

Run these commands to execute the corresponding test suites. Test results should be verified from the actual execution output.

## Data and Synchronization

**Local persistence:** The application uses IndexedDB as its primary local data storage. Core study management functionality operates in the browser without requiring a cloud service. Data import and export support backup and recovery.

**Cloud synchronization:** Supabase synchronization is optional and requires configuration through the following environment variables:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Synchronization requires a configured and authenticated environment. Production end-to-end synchronization has not been independently validated.

## PWA and Offline

The project includes Progressive Web App (PWA) functionality:

- Web app manifest
- Service worker
- Static asset caching
- Offline navigation fallback
- Content Security Policy and security headers

The service worker handles application assets and offline navigation behavior. It does not replace IndexedDB as the application's local persistence mechanism.

## Deployment

The repository includes configuration for static deployment through Cloudflare Pages and a Vite base-path adjustment for GitHub Actions builds.

Cloudflare Workers and D1 database integration are not part of the currently implemented application. Deployment configuration should be reviewed against the target hosting environment before publication.

## Current Scope and Limitations

- The application currently focuses on study organization and learning progress tracking.
- AI-powered personal finance functionality is not part of the current core application.
- Supabase synchronization requires external configuration and authentication.
- Production cloud synchronization has not been independently validated.
- Deployment configuration does not, by itself, establish that a production deployment is active.

## Future Development

Potential improvements include:

- More advanced learning analytics and reports
- Expanded automated and end-to-end testing
- Improved synchronization monitoring and recovery
- Additional integrations and AI-assisted study workflows
- Further improvements to architecture, security, and deployment