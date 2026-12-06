import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

/*
 * Development-only setting defaults from the shell, so the simulator does not
 * need the form filled in on every run (it does not reliably keep the bridge
 * storage). A production build gets empty strings: anything defined here is
 * inlined into the bundle, and a packed .ehpk can be extracted by anyone.
 */
const ENVIRONMENT_DEFAULTS = {
  __DEFAULT_SYMPHONY_BASE_URL__: 'SYMPHONY_BASE_URL',
  __DEFAULT_SYMPHONY_TOKEN__: 'SYMPHONY_API_KEY',
  __DEFAULT_SONIOX_API_KEY__: 'SONIOX_API_KEY',
  __DEFAULT_SONIOX_REGION__: 'SONIOX_REGION',
}

export default defineConfig(({ command }) => ({
  define: {
    ...Object.fromEntries(
      Object.entries(ENVIRONMENT_DEFAULTS).map(([constant, variable]) => [
        constant,
        JSON.stringify(command === 'serve' ? (process.env[variable] ?? '') : ''),
      ]),
    ),
    /*
     * Shown on the settings page so the user can tell which build the glasses
     * run. The release steps keep package.json and app.json on the same
     * version, so either would do.
     */
    __APP_VERSION__: JSON.stringify(
      JSON.parse(readFileSync('package.json', 'utf8')).version,
    ),
  },
  // `host: true` keeps the dev server reachable from the phone over the LAN,
  // which is what the QR sideload flow needs.
  server: { host: true, port: 5173 },
  build: { target: 'esnext' },
}))
