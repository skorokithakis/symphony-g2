import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * The committed manifest carries a placeholder where the Symphony origin goes,
 * because this repository is public and the daemon's hostname is private. The
 * real origin arrives only through SYMPHONY_G2_ORIGIN at pack time and is
 * written to the OS temp dir, so a manifest that contains it can never be
 * committed or picked up by the build into dist/.
 *
 * Run through `npm run pack`, which builds first and runs from the repo root.
 */
const ORIGIN_VARIABLE = 'SYMPHONY_G2_ORIGIN'
// Quoted with the JSON delimiter so a longer entry that merely starts with the
// placeholder text is not treated as a match.
const PLACEHOLDER = '"https://symphony.example.com"'
const COMMITTED_MANIFEST = 'app.json'
const OUTPUT_PACKAGE = 'symphony.ehpk'

function fail(message) {
  console.error(`pack: ${message}`)
  process.exit(1)
}

const configured = process.env[ORIGIN_VARIABLE]
if (!configured) {
  fail(`${ORIGIN_VARIABLE} is not set. Set it to the https:// URL of your Symphony daemon.`)
}

/*
 * The whitelist takes origins, but the value is often copied from the daemon's
 * base URL, which may carry a path. Reducing it to its origin accepts both
 * forms. The value is not echoed in errors, because this script runs in CI
 * logs and Symphony sandboxes.
 */
let url
try {
  url = new URL(configured)
} catch {
  fail(`${ORIGIN_VARIABLE} is not a valid URL.`)
}
if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
  fail(`${ORIGIN_VARIABLE} must be an https:// URL without credentials.`)
}
const origin = url.origin

const committed = readFileSync(COMMITTED_MANIFEST, 'utf8')
if (!committed.includes(PLACEHOLDER)) {
  fail(`${COMMITTED_MANIFEST} has no ${PLACEHOLDER} entry to replace.`)
}

let packStatus = 1
const temporaryDirectory = mkdtempSync(join(tmpdir(), 'symphony-g2-pack-'))
try {
  const generatedManifest = join(temporaryDirectory, COMMITTED_MANIFEST)
  writeFileSync(generatedManifest, committed.replaceAll(PLACEHOLDER, JSON.stringify(origin)))

  // `npx` is used rather than the bare binary so the script also works when
  // node_modules/.bin is not on PATH. The origin is passed only through the
  // generated file, never on the command line, and `evenhub pack` does not
  // echo the manifest.
  const result = spawnSync('npx', ['evenhub', 'pack', generatedManifest, 'dist', '-o', OUTPUT_PACKAGE], {
    stdio: 'inherit',
  })
  if (result.error) {
    throw result.error
  }
  // A null status means the child was killed by a signal, which is a failure.
  packStatus = result.status ?? 1
} finally {
  // The exit happens after this block on purpose: `process.exit()` inside the
  // `try` would end the process before the manifest with the origin is removed.
  rmSync(temporaryDirectory, { recursive: true, force: true })
}

process.exit(packStatus)

