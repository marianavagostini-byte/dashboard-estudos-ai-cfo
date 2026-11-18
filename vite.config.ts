import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { serviceWorkerPlugin } from './pwa/vitePwa.ts'

// https://vite.dev/config/
// GitHub Pages serves project sites from /<repository>/, while local development,
// previews and Cloudflare Pages stay at the root. The GitHub Pages workflow sets GITHUB_ACTIONS=true.
const repositoryBase = '/dashboard-estudos-ai-cfo/'

export default defineConfig({
  base: process.env.GITHUB_ACTIONS === 'true' ? repositoryBase : '/',
  plugins: [react(), serviceWorkerPlugin()],
})
