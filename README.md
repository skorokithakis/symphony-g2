# Symphony for Even G2

An Even Realities G2 plugin for
[Symphony](https://github.com/skorokithakis/symphony), a self-hosted web UI
that runs your coding agent on tickets. The phone settings page configures it,
and the glasses list the tickets that need your input, with a Done
action. A long press dictates a reply with [Soniox](https://soniox.com).

## Use it with your own Symphony

Even Hub only lets a plugin reach the origins listed in its manifest, and the
list is fixed when the package is built. There is no shared public build, so
you pack and upload your own private one:

1. Set the `SYMPHONY_G2_ORIGIN` environment variable to the origin of your
   Symphony daemon, such as `https://symphony.example.com`. It must use
   `https://`. A path is ignored, because the whitelist takes only the origin.
2. Change `package_id` in `app.json` to one you own (package ids are unique on
   Even Hub).
3. Build, pack and upload it as described in [Publish](#publish), and add your
   Even Hub account as a tester.
4. Open the plugin's settings page on the phone and fill in your Symphony base
   URL, Symphony API token and Soniox API key.

Symphony must allow cross-origin requests to `/api/v1`, because the plugin
calls it directly from the phone's WebView.

## Run

```bash
npm install
npm run dev        # Vite dev server on http://localhost:5173
npm run simulate   # simulator pointed at the dev server
```

`npm run simulate` needs the dev server running in another terminal. The
simulator opens a window with the 576x288 glasses canvas and the phone WebView.
The script calls the simulator's wrapper directly because npm does not reliably
link its binary when the package is installed with its optional native
dependencies.

The script records through `--aid alsa:pulse`, the input path that was tested
with real speech; with the default ALSA device the simulator heard nothing.
It uses the default PulseAudio/PipeWire source; pick another one with
`PULSE_SOURCE=<source name> npm run simulate` (`pactl list short sources`).

To try it on real glasses, make sure the phone can reach this machine and run:

```bash
npx evenhub qr --url http://<your-lan-ip>:5173
```

Then scan the QR code with the Even Realities app.

## Settings

The phone page has four fields, saved through the SDK bridge local storage
(not `window.localStorage`):

- Symphony base URL
- Symphony API token
- Soniox API key
- Soniox region

The glasses need the Symphony base URL and token; until both are set they show
a short reminder. The Soniox key is only needed for voice replies and does not
hold up the ticket list. Double-press on the glasses opens the system exit
dialog.

The Soniox region is free text and optional. Leave it empty or set `us` for the
default `wss://stt-rt.soniox.com` endpoint; any other value `<region>` uses
`wss://stt-rt.<region>.soniox.com`. The value is trimmed and lowercased. A
Soniox key only works with the domain of the region its project was created in,
regardless of where the user is. See the
[data residency docs](https://docs.soniox.com/data-residency). The app manifest
whitelists only `us`, `eu`, `jp` and `in`, so another region cannot connect
until a new version adds its host to `app.json`.

For development, `npm run dev` reads `SYMPHONY_BASE_URL`, `SYMPHONY_API_KEY`,
`SONIOX_API_KEY` and `SONIOX_REGION` from its environment and uses them for
any setting that is not stored. A value saved in the form takes precedence.
`npm run build` never includes them, so a packed `.ehpk` carries no keys.

## Ticket list

The glasses poll `GET /api/v1/tickets?state=Needs Input` every three seconds
and show the newest ticket first, by `state_changed_at`, as `<id> · <title>`.
The list holds at most 20 tickets; older ones are left out. Press a row to
open that ticket. While a ticket is open, the poll fetches only that ticket
and the glasses return to the list when it leaves Needs Input. The list is
redrawn only when its rows change, because redrawing moves the selection back
to the first row. When no ticket needs input the glasses show `Nothing needs
input`.

An open ticket shows the header and the latest agent comment that ends a turn,
meaning a comment whose kind is `final`, `final · ...`, `context: ...`,
`error`, `cleanup`, `qa` or `restart` after the last human comment. Notices
such as `workspace` do not count. Until there is such a comment, the ticket
shows `Waiting for the agent's reply`.

The header shows the ticket id and title, followed by the agent's message with
its `*Symphony · ...*` footer removed. A long reply is split into screen-sized
pages, and each page ends with a `<page>/<total>` footer. Swipe down for the
next page and swipe up for the previous one; a swipe past the first or last
page does nothing. Polling leaves an unchanged ticket on its page. A new reply
or another ticket starts at page 1.

A title longer than one page is cut with an ellipsis. A run of text without
spaces that is longer than a page, such as a long URL, is cut off at the
screen edge.

The contextual menu has one item, **Done**, which runs the `done` action when
the open ticket's `allowed_actions` includes it. It does nothing on the list.

Network and API failures show a short error line with Symphony's `error` text,
and polling continues. Double-press on an open ticket returns to the list.

## Voice replies

When the open ticket's `allowed_actions` includes `reply`, holding the
glasses starts the microphone and shows `Listening...`. Releasing it stops the
microphone, ends the Soniox stream and waits for the final tokens before
showing the transcript with `Press to send, double press to discard`.

- Press posts the transcript as a comment and returns to the list.
- Double press discards it and returns to the ticket.
- An empty transcript returns to the ticket without posting anything.
- Soniox and post failures show a short error line. A failed post keeps the
  transcript on the confirming screen so another press can retry it.

Polling is paused while recording, confirming or showing the contextual menu,
so the screen does not change under the user. Double-press on the ticket list
still opens the system exit dialog.

## Question cards

When the agent's reply has question cards, the ticket view removes the
`> [!QUESTION]` callouts and ends with `N questions. Press to answer.` Pressing
opens the first question:

- `choose-one` options advance as soon as one is pressed.
- `choose-many` options toggle with `[ ]` / `[x]`; `Next` records the selection.
- Every question has `Answer by voice`, which opens `Hold to speak`, and `Skip
  question`.
- The review page shows the exact comment body. Press sends it, holding records
  a voice note (a second note replaces the first), and double press discards.
- If nothing was answered and there is no note, pressing on the review page
  returns to the ticket without posting.

Double press on a question, `Hold to speak` or review page cancels the flow.
The posted body keeps each answer under its `> question` line and puts the
voice note last.

## Build

```bash
npm run build
```

To produce an installable package, `npm run pack` builds the app and packs
`symphony.ehpk` from a manifest generated from `app.json` with the placeholder
origin replaced by `SYMPHONY_G2_ORIGIN`. It fails if that variable is unset or
is not an `https://` URL.

## Publish

The plugin is installed through the Even Hub beta channel, with your own
account as a tester. The committed `app.json` has a placeholder in its network
whitelist, so the package is built from a manifest generated at pack time:
`npm run pack` builds the app, replaces `https://symphony.example.com` with
the value of `SYMPHONY_G2_ORIGIN` in a copy of `app.json` written to the OS
temp dir, and packs `symphony.ehpk` from it (see
[Use it with your own Symphony](#use-it-with-your-own-symphony)). To ship a
new version, bump `version` in `app.json` and `package.json`, then:

```bash
npm run pack
npx evenhub upload symphony.ehpk -m "<changelog>"
npx evenhub promote <version> --to beta
```

`npx evenhub login` is interactive; `npx evenhub self-check` shows whether the
session is still valid. A tester can only install once their invitation is
accepted (`npx evenhub testers` shows `Active`).

## Layout

| File | Purpose |
| --- | --- |
| `index.html` | Phone page markup: the settings form. |
| `src/main.ts` | Entry point: form wiring, polling, ticket list, menu, voice replies and question flow. |
| `src/settings.ts` | Settings type, bridge local storage reads and writes. |
| `src/symphony.ts` | Symphony `/api/v1` client: tickets, comments, questions and actions. |
| `src/soniox.ts` | Soniox real-time WebSocket transcription session. |
| `src/queue.ts` | Ticket list ordering and row text, and the turn-ending reply rule. |
| `src/questions.ts` | Question callout stripping, list rows and answer body formatting. |
| `src/flow.ts` | Question-page and review-page state transitions. |
| `src/text.ts` | UTF-8 byte truncation, preview budgets and the text container limit. |
| `src/paginate.ts` | Splitting text into pages with the glasses' glyph widths. |
| `src/ticketText.ts` | Glasses text formatting, ticket pages and footer stripping. |
| `src/glasses.ts` | Startup page, text/list rebuilds, menu, input dispatch and exit handling. |
| `src/style.css` | Phone page styling. |
| `app.json` | Even Hub manifest, including network and microphone permissions. |

`app.json` whitelists the Soniox regional endpoints (`wss://stt-rt.soniox.com` for
the default region, plus the `eu`, `jp` and `in` hosts) for speech-to-text and a
placeholder Symphony origin, `https://symphony.example.com`. `npm run pack`
replaces the placeholder with the real origin from `SYMPHONY_G2_ORIGIN` when it
builds the package.

## License

AGPL-3.0. See `LICENSE`.
