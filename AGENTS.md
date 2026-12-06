# Agent notes

## Manifests

This repository is public. The real Symphony origin must never be committed or
printed (in commits, tickets, gnosis entries, the README or terminal output).

- `app.json` is the only manifest. Its network whitelist has the placeholder
  `https://symphony.example.com`. Keep it that way.
- The real origin comes from the `SYMPHONY_G2_ORIGIN` environment variable at
  pack time. `npm run pack` builds the app, replaces the placeholder in a copy
  of `app.json` written to the OS temp dir, and packs `symphony.ehpk` from that
  copy. Only the origin of the value is used, so a base URL with a path also
  works. It fails if the variable is unset, is not an `https://` URL, or the
  placeholder is missing from `app.json`.
- Never ask for the value of `SYMPHONY_G2_ORIGIN` and never write it to a file
  in the repository.

## Release

To ship a new version:

1. Bump `version` in `app.json` and `package.json`. Both must have the same
   value.
2. With `SYMPHONY_G2_ORIGIN` set in the environment, build, pack and upload:

   ```bash
   npm run pack
   npx evenhub upload symphony.ehpk -m "<changelog>"
   npx evenhub promote <version> --to beta
   ```

3. Commit and push only the committed files. `dist/` and `*.ehpk` are
   gitignored.

`npx evenhub login` is interactive, so ask the user to run it if
`npx evenhub self-check` shows the session is not valid.

Before you push, make sure that the diff does not contain the real origin.
