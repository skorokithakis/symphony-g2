# Agent notes

## Manifests

This repository is public. The real Symphony origin must never be committed.

- `app.json` is the committed manifest. Its network whitelist has the
  placeholder `https://symphony.example.com`. Keep it that way.
- `app.local.json` is the manifest used for real builds. It is gitignored and
  exists only on the maintainer's machine. It has the real Symphony origin in
  the whitelist. Never print its origin in commits, tickets, gnosis entries or
  the README.
- The two files must stay identical except for that origin. When you change
  anything in `app.json` (permissions, whitelist hosts, `min_sdk_version`,
  `name` and so on), make the same change in `app.local.json`. If
  `app.local.json` does not exist, stop and ask the user. Do not create it with
  a guessed origin.

## Release

To ship a new version:

1. Bump `version` in `app.json`, `app.local.json` and `package.json`. All
   three must have the same value.
2. Build and pack from the local manifest, never from `app.json`:

   ```bash
   npm run build
   npx evenhub pack app.local.json dist -o symphony.ehpk
   npx evenhub upload symphony.ehpk -m "<changelog>"
   npx evenhub promote <version> --to beta
   ```

3. Commit and push only the committed files. `app.local.json`, `dist/` and
   `*.ehpk` are gitignored.

`npx evenhub login` is interactive, so ask the user to run it if
`npx evenhub self-check` shows the session is not valid.

Before you push, make sure that the diff does not contain the real origin.
