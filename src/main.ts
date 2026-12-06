import {
  AudioInputSource,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import {
  MENU_DONE_ITEM_ID,
  rebuildQuestionPage,
  rebuildTextPage,
  rebuildTicketListPage,
  showGlassesText,
  startGlassesPage,
} from './glasses'
import {
  finishNote,
  finishQuestionAnswer,
  handleRow,
  showQuestionAt,
  showReview,
  type FlowScreens,
  type QuestionFlow,
} from './flow'
import { latestTurnEndingReply, newestFirst, ticketRow } from './queue'
import { answerBody } from './questions'
import { startTranscription, type TranscriptionSession } from './soniox'
import {
  getTicket,
  listNeedsInputTickets,
  postComment,
  runAction,
  type TicketComment,
  type TicketDetail,
  type TicketSummary,
} from './symphony'
import {
  loadSettings,
  missingSymphonySettings,
  saveSettings,
  SETTING_LABELS,
  type Settings,
} from './settings'
import {
  errorText,
  replyConfirmText,
  settingsText,
  ticketMessage,
  ticketPages,
} from './ticketText'
import './style.css'

const POLL_INTERVAL_MS = 3000
const NOTHING_NEEDS_INPUT = 'Nothing needs input'
const WAITING_FOR_REPLY = "Waiting for the agent's reply"

/*
 * The bridge must be ready before any SDK call; on hardware this waits for the
 * WebView to expose it.
 */
const bridge = await waitForEvenAppBridge()

function field(id: string): HTMLInputElement {
  const element = document.getElementById(id)
  if (!(element instanceof HTMLInputElement)) {
    throw new Error(`Settings field #${id} is missing from index.html`)
  }
  return element
}

const symphonyBaseUrlInput = field('symphony-base-url')
const symphonyTokenInput = field('symphony-token')
const sonioxApiKeyInput = field('soniox-api-key')
const sonioxRegionInput = field('soniox-region')

const form = document.getElementById('settings-form')
if (!(form instanceof HTMLFormElement)) {
  throw new Error('Settings form is missing from index.html')
}

const status = document.getElementById('status')
if (!status) throw new Error('Status element is missing from index.html')

const version = document.getElementById('version')
if (!version) throw new Error('Version element is missing from index.html')
version.textContent = `Version ${__APP_VERSION__}`

function readForm(): Settings {
  return {
    symphonyBaseUrl: symphonyBaseUrlInput.value.trim(),
    symphonyToken: symphonyTokenInput.value.trim(),
    sonioxApiKey: sonioxApiKeyInput.value.trim(),
    sonioxRegion: sonioxRegionInput.value.trim(),
  }
}

function fillForm(settings: Settings): void {
  symphonyBaseUrlInput.value = settings.symphonyBaseUrl
  symphonyTokenInput.value = settings.symphonyToken
  sonioxApiKeyInput.value = settings.sonioxApiKey
  sonioxRegionInput.value = settings.sonioxRegion
}

/*
 * `reply` is null while the agent has not ended its turn since the last human
 * comment. Such a ticket is open and polled, but shows a waiting notice
 * instead of pages.
 */
type CurrentTicket = {
  ticket: TicketDetail
  reply: TicketComment | null
}
type Confirming = { ticket: TicketDetail; transcript: string }

type RecordingTarget =
  | { kind: 'reply'; ticket: TicketDetail }
  | { kind: 'question'; flow: QuestionFlow; index: number }
  | { kind: 'note'; flow: QuestionFlow }

type Recording = { target: RecordingTarget; session: TranscriptionSession }

let settings = await loadSettings(bridge)
let current: CurrentTicket | null = null
let recording: Recording | null = null
let confirming: Confirming | null = null
let flow: QuestionFlow | null = null
let textLayout = true
let menuOpen = false
let menuTicketId: string | null = null

/* Invalidates a poll whose fetch started before a screen transition. */
let transition = 0

/* Invalidates a queued gesture captured before the screen changed. */
let screenGeneration = 1

/*
 * The start screen. `listTickets` holds the rows the last poll returned, in
 * display order, so the list can be shown again without waiting for a poll.
 * `listShown` says whether the page built from them is on screen.
 */
let listTickets: TicketSummary[] = []
let listShown = false

/* Re-drawing identical text would reset the container's scroll position. */
let shownText: string | null = null

/*
 * The ticket text is paged. `pages` and `pageIndex` describe the ticket text
 * on screen and are only valid while `current` is set with a reply; without
 * one `pages` is empty. `pageKey` is what the pages were made from, the
 * message and the question count that the footer shows: the same key keeps
 * the page when a poll repeats the ticket or the question flow returns to it,
 * and any other key starts at page 1.
 */
let pageKey: string | null = null
let pages: string[] = []
let pageIndex = 0

/*
 * Every screen change runs here, one at a time, so an input event, a settings
 * save and a poll result can never interleave their bridge calls.
 */
let transitionQueue: Promise<void> = Promise.resolve()
let transitionActive = false

function enqueue(task: () => Promise<void> | void): Promise<void> {
  const next = transitionQueue.then(task).catch((error) => {
    console.error('Screen transition failed:', error)
  })
  transitionQueue = next
  return next
}

function enqueueTransition(task: () => Promise<void> | void): Promise<void> {
  return enqueue(async () => {
    transitionActive = true
    transition += 1
    try {
      await task()
    } finally {
      transitionActive = false
      if (refreshAgain) requestRefresh()
    }
  })
}

/* Gestures are captured now and dropped if the screen changed before they run. */
function onGesture(task: () => Promise<void> | void): void {
  const generation = screenGeneration
  void enqueueTransition(() => {
    if (generation !== screenGeneration) return
    return task()
  })
}

async function render(text: string): Promise<boolean> {
  if (textLayout && text === shownText) return true
  const shown = textLayout
    ? await showGlassesText(bridge, text)
    : await rebuildTextPage(bridge, text)
  if (shown) {
    shownText = text
    textLayout = true
    listShown = false
    screenGeneration += 1
  }
  return shown
}

/*
 * Each list page replaces the text container, so the next text screen has to
 * be a full rebuild rather than a text upgrade.
 */
async function showListPage(rows: string[]): Promise<boolean> {
  if (!(await rebuildTicketListPage(bridge, rows))) return false
  shownText = null
  textLayout = false
  screenGeneration += 1
  return true
}

async function showQuestionPage(question: string, rows: string[]): Promise<boolean> {
  if (!(await rebuildQuestionPage(bridge, question, rows))) return false
  shownText = null
  textLayout = false
  listShown = false
  screenGeneration += 1
  return true
}

/*
 * Draws the start screen from `tickets`: the list, or a text screen when
 * there is nothing to list. The rows are remembered only once they are on
 * screen, so a press always resolves against the list that was drawn.
 */
async function showTicketList(tickets: TicketSummary[]): Promise<boolean> {
  const shown =
    tickets.length === 0
      ? await render(NOTHING_NEEDS_INPUT)
      : await showListPage(tickets.map(ticketRow))
  if (!shown) return false
  listTickets = tickets
  listShown = tickets.length > 0
  return true
}

/*
 * A poll must not rebuild a list whose rows read the same, because every
 * rebuild moves the focus back to the first row. The drawn labels are what
 * is compared: a change hidden by the row byte limit does not move the focus.
 */
function sameRows(left: string[], right: string[]): boolean {
  return (
    left.length === right.length && left.every((row, index) => row === right[index])
  )
}

const screens: FlowScreens = { renderText: render, renderQuestion: showQuestionPage }

function isViewing(): boolean {
  return recording === null && confirming === null && flow === null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* One network refresh at a time, with at most one rerun pending. */
let refreshing = false
let refreshAgain = false

function requestRefresh(): void {
  refreshAgain = true
  /* A fetch must not start halfway through a state transition. */
  if (transitionActive || refreshing) return
  void drainRefresh()
}

async function drainRefresh(): Promise<void> {
  refreshing = true
  while (refreshAgain && !transitionActive) {
    refreshAgain = false
    await runRefresh()
  }
  refreshing = false
  if (refreshAgain && !transitionActive) requestRefresh()
}

/*
 * The fetch runs outside the transition queue. Applying its result goes
 * through the queue and is dropped if any transition happened meanwhile.
 *
 * On the start screen the poll fetches the list summaries only; fetching
 * every ticket's detail would be one request per ticket every three seconds.
 * With a ticket open it fetches that ticket alone.
 */
async function runRefresh(): Promise<void> {
  if (!isViewing() || menuOpen) return
  const epoch = transition

  try {
    const missing = missingSymphonySettings(settings)
    if (missing.length > 0) {
      const labels = missing.map((key) => SETTING_LABELS[key])
      await enqueue(() => applyText(epoch, settingsText(labels)))
      return
    }

    if (current === null) {
      const summaries = await listNeedsInputTickets(settings)
      if (epoch !== transition) return
      await enqueue(() => applyList(epoch, summaries))
      return
    }

    const ticket = await getTicket(settings, current.ticket.id)
    if (epoch !== transition) return
    await enqueue(() => applyTicket(epoch, ticket))
  } catch (error) {
    await enqueue(() => applyText(epoch, errorText(errorMessage(error))))
  }
}

async function applyList(epoch: number, summaries: TicketSummary[]): Promise<void> {
  if (epoch !== transition) return
  const tickets = newestFirst(summaries)
  if (listShown && sameRows(tickets.map(ticketRow), listTickets.map(ticketRow))) {
    return
  }
  await showTicketList(tickets)
}

async function applyTicket(epoch: number, ticket: TicketDetail): Promise<void> {
  if (epoch !== transition) return
  if (ticket.state !== 'Needs Input') {
    await returnToTicketList()
    return
  }
  await showTicket(ticket)
}

/*
 * The screen of an open ticket from a fresh detail: the page the reader was
 * on when the reply is unchanged, page 1 for a new reply, or the waiting
 * notice while the agent has not replied yet. Like every screen change, the
 * state is committed only once the glasses show it, so a failed draw is
 * retried by the next poll.
 */
async function showTicket(ticket: TicketDetail): Promise<void> {
  const reply = latestTurnEndingReply(ticket.comments)
  if (reply === null) {
    if (!(await render(WAITING_FOR_REPLY))) return
    pageKey = null
    pages = []
    pageIndex = 0
    current = { ticket, reply: null }
    return
  }

  const count = reply.questions.length
  const message = ticketMessage(ticket, reply)
  const key = `${count}\n${message}`
  const unchanged = key === pageKey
  const index = unchanged ? pageIndex : 0
  const list = unchanged ? pages : ticketPages(message, count)

  /* Input may only act on a ticket that is actually on screen. */
  if (!(await render(list[index]))) return
  /*
   * A new reply whose first page reads the same as the old one's (the same
   * header, a reply that starts with the same words) is not redrawn, so the
   * generation is moved here: gestures queued for the old reply must not
   * turn the page of the new one.
   */
  if (!unchanged) screenGeneration += 1
  pageKey = key
  pages = list
  pageIndex = index
  current = { ticket, reply }
}

/*
 * An error replaces whatever was on screen without ending an open ticket, so
 * the next poll goes back to that ticket instead of to the list.
 */
async function applyText(epoch: number, text: string): Promise<void> {
  if (epoch !== transition) return
  await render(text)
}

/*
 * Leaves the open ticket for the start screen. The rows are the ones from
 * before the ticket was opened, so they may still list it; the refresh brings
 * the list up to date. The ticket stays active until the list is on screen:
 * clearing it first would leave its page on screen with the gestures of the
 * list, where a double press opens the exit dialog.
 */
async function returnToTicketList(): Promise<boolean> {
  if (!(await showTicketList(listTickets))) return false
  current = null
  requestRefresh()
  return true
}

/* The ticket's own screen: the page the reader is on, or the waiting notice. */
function ticketScreenText(): string | null {
  if (current === null) return null
  return current.reply === null ? WAITING_FOR_REPLY : pages[pageIndex]
}

/*
 * Input may only act on a ticket whose own page or waiting notice is what is
 * shown. While a poll error line has replaced it, press, long press and Done
 * do nothing until the next poll brings the ticket back.
 */
function ticketScreenShown(): boolean {
  return textLayout && shownText !== null && shownText === ticketScreenText()
}

/*
 * `pages` always belongs to `current`, so this shows the page the reader was
 * on after a reply was discarded or the question flow was cancelled, or the
 * waiting notice if the agent has not replied yet.
 */
async function showCurrentTicket(): Promise<boolean> {
  const text = ticketScreenText()
  return text === null ? showTicketList(listTickets) : render(text)
}

/*
 * A negative step goes to the previous page, a positive one to the next. A
 * swipe past the first or last page leaves the screen as it is. The page only
 * changes once the glasses show the new one, so a failed upgrade can be
 * retried with another swipe.
 */
async function turnPage(step: number): Promise<void> {
  /*
   * Swipes belong to the ticket page, not to a recording, a confirm screen,
   * the question flow, the list or the menu. An error line can be on screen
   * while `current` is still set, so the shown text is what decides.
   */
  if (!isViewing() || menuOpen || current === null) return
  if (current.reply === null) return
  if (!textLayout || shownText !== pages[pageIndex]) return
  const target = pageIndex + step
  if (target < 0 || target >= pages.length) return
  if (await render(pages[target])) pageIndex = target
}

/*
 * The SDK documents false as failure, but simulator 0.9.5 returns false on
 * every stop even though the microphone does stop. Audio that still arrives
 * after a stop is dropped by the finished Soniox session.
 */
async function turnOffMicrophone(): Promise<void> {
  if (!(await bridge.audioControl(false))) {
    console.warn('audioControl(false) returned false')
  }
}

async function stopRecording(active: Recording): Promise<void> {
  recording = null
  active.session.abort()
  await turnOffMicrophone()
}

async function showTargetError(
  target: RecordingTarget,
  message: string,
): Promise<void> {
  const line = errorText(message)
  if (target.kind === 'question') {
    await showQuestionAt(
      target.flow,
      target.index,
      target.flow.selected,
      screens,
      line,
    )
  } else if (target.kind === 'note') {
    await showReview(target.flow, screens, line)
  } else {
    await render(line)
  }
}

async function beginRecording(target: RecordingTarget): Promise<void> {
  if (settings.sonioxApiKey === '') {
    await showTargetError(target, 'The Soniox API key is not set')
    return
  }

  let active: Recording | null = null
  const session = startTranscription(
    settings.sonioxApiKey,
    settings.sonioxRegion,
    (error) => {
      void enqueueTransition(async () => {
        if (active === null || recording !== active) return
        await stopRecording(active)
        await showTargetError(active.target, errorMessage(error))
      })
    },
  )
  active = { target, session }
  recording = active
  await render('Listening...')

  if (!(await bridge.audioControl(true, AudioInputSource.Glasses))) {
    await stopRecording(active)
    await showTargetError(target, 'Could not start the microphone')
  }
}

async function handleLongPressStart(): Promise<void> {
  if (recording !== null || menuOpen) return

  if (flow !== null) {
    if (flow.screen === 'voice') {
      await beginRecording({ kind: 'question', flow, index: flow.index })
    } else if (flow.screen === 'review') {
      await beginRecording({ kind: 'note', flow })
    }
    return
  }

  if (confirming !== null || current === null) return
  if (!ticketScreenShown()) return
  if (!current.ticket.allowed_actions.includes('reply')) return
  await beginRecording({ kind: 'reply', ticket: current.ticket })
}

async function finishRecording(): Promise<void> {
  const active = recording
  if (active === null) return

  await turnOffMicrophone()

  let transcript: string
  try {
    transcript = (await active.session.finish()).trim()
  } catch (error) {
    recording = null
    await showTargetError(active.target, errorMessage(error))
    return
  }
  recording = null

  const target = active.target
  /*
   * Silence (often the wrong input device in the simulator) used to return to
   * the previous screen with no message, which looked like the reply was lost.
   */
  if (transcript === '') {
    await showTargetError(target, 'No speech heard. Hold and speak again.')
    return
  }
  if (target.kind === 'reply') {
    if (!(await render(replyConfirmText(transcript)))) return
    confirming = { ticket: target.ticket, transcript }
    return
  }

  if (target.kind === 'question') {
    await finishQuestionAnswer(target.flow, transcript, screens)
    return
  }
  await finishNote(target.flow, transcript, screens)
}

async function cancelFlow(): Promise<void> {
  if (await showCurrentTicket()) flow = null
}

async function openQuestionFlow(): Promise<void> {
  const active = current
  /* A ticket with no reply yet has no questions to answer. */
  if (active === null || active.reply === null) return
  if (active.reply.questions.length === 0) return
  if (!ticketScreenShown()) return
  if (!active.ticket.allowed_actions.includes('reply')) return

  const opened: QuestionFlow = {
    ticket: active.ticket,
    questions: active.reply.questions,
    index: 0,
    answers: new Map(),
    selected: new Set(),
    screen: 'question',
    note: null,
    rows: [],
  }
  if (await showQuestionAt(opened, 0, new Set(), screens)) flow = opened
}

/*
 * A list press is either a row of the question flow or a row of the start
 * screen. The generation check in onGesture has already made sure the screen
 * is the one the press was made on, so the row index refers to `listTickets`
 * as drawn and not to a newer poll result. The row name is checked against
 * the drawn row as well, because a poll can have reordered the list between
 * the press and its delivery; the old index would then open another ticket.
 * Row zero arrives with no index, because protobuf omits zero.
 */
async function handleListSelect(index?: number, name?: string): Promise<void> {
  if (flow !== null) {
    await handleRow(flow, index, name, screens)
    return
  }
  if (!listShown) return
  const ticket = listTickets[index ?? 0]
  if (ticket === undefined) return
  if (name !== undefined && name !== ticketRow(ticket)) return
  await openTicket(ticket.id)
}

/*
 * The list stays on screen until the ticket's page is ready, so a failed
 * fetch or draw leaves it usable and another press can retry. A row can be
 * stale and name a ticket that has left Needs Input; that is left to the
 * poll, which rebuilds the list without it.
 */
async function openTicket(id: string): Promise<void> {
  let ticket: TicketDetail
  try {
    ticket = await getTicket(settings, id)
  } catch (error) {
    await render(errorText(errorMessage(error)))
    return
  }

  if (ticket.state === 'Needs Input') {
    await showTicket(ticket)
    return
  }
  requestRefresh()
}

/* One post path for the plain confirm screen and the question review. */
async function sendBody(
  ticketId: string,
  body: string,
  retry: (errorLine: string) => Promise<unknown>,
): Promise<boolean> {
  try {
    await postComment(settings, ticketId, body)
    return true
  } catch (error) {
    await retry(errorText(errorMessage(error)))
    return false
  }
}

async function sendReview(active: QuestionFlow): Promise<void> {
  const body = answerBody(active.questions, active.answers, active.note)
  if (body === '') {
    await cancelFlow()
    return
  }

  if (!(await sendBody(active.ticket.id, body, (line) => showReview(active, screens, line)))) return
  flow = null
  await returnToTicketList()
}

async function sendReply(): Promise<void> {
  if (confirming === null) return

  const active = confirming
  const retry = (line: string) =>
    render(replyConfirmText(active.transcript, line))
  if (!(await sendBody(active.ticket.id, active.transcript, retry))) return
  /*
   * Cleared before the list is drawn, so a second press can never post the
   * transcript again even if drawing the list fails.
   */
  confirming = null
  await returnToTicketList()
}

async function discardReply(): Promise<void> {
  if (confirming === null) return
  if (await showCurrentTicket()) confirming = null
}

async function completeTicket(ticket: TicketDetail): Promise<void> {
  /* Menu items cannot be disabled, so report the refusal visibly. */
  if (!ticket.allowed_actions.includes('done')) {
    await render(errorText(`${ticket.id} cannot be marked done now`))
    return
  }

  let updated: TicketDetail
  try {
    updated = await runAction(settings, ticket.id, 'done')
  } catch (error) {
    await render(errorText(errorMessage(error)))
    return
  }

  /*
   * When the list cannot be drawn the ticket stays on screen until the next
   * poll. The detail Symphony returned has the ticket past done, so Done
   * cannot run twice on it.
   */
  if (!(await returnToTicketList()) && current !== null) {
    current = { ticket: updated, reply: current.reply }
  }
}

async function handleClick(): Promise<void> {
  if (recording !== null) return
  if (confirming !== null) {
    await sendReply()
    return
  }
  if (flow !== null) {
    if (flow.screen === 'review') await sendReview(flow)
    return
  }
  await openQuestionFlow()
}

async function handleDoubleClick(): Promise<void> {
  if (confirming !== null) {
    await discardReply()
    return
  }
  /* An accidental double press must not throw away a recording. */
  if (recording !== null) return
  if (flow !== null) {
    await cancelFlow()
    return
  }
  if (current !== null) {
    await returnToTicketList()
    return
  }

  // Mode 1 shows the system confirmation dialog; mode 0 from the root page is
  // rejected during app review.
  await bridge.shutDownPageContainer(1)
}

/*
 * The menu is on every screen, so an item can also be chosen on the start
 * screen, where there is no ticket to act on.
 */
async function selectMenuItem(itemID: number): Promise<void> {
  if (!isViewing() || menuTicketId === null) return
  if (itemID !== MENU_DONE_ITEM_ID) return
  if (!ticketScreenShown()) return
  const ticket = current?.ticket
  if (ticket === undefined || ticket.id !== menuTicketId) return
  await completeTicket(ticket)
}

async function saveSettingsAndRefresh(): Promise<void> {
  const saved = readForm()
  if (!(await saveSettings(bridge, saved))) {
    status!.textContent = 'Could not save the settings.'
    return
  }

  settings = saved
  fillForm(saved)
  status!.textContent = 'Saved.'

  /* Clear old state before awaiting the mic, so it cannot reach the new server. */
  current = null
  confirming = null
  flow = null

  /*
   * The rows on screen belong to the old server. A press queued on them must
   * not fetch its id from the new one, so the rows are dropped and the
   * generation moves; the poll draws the new server's list.
   */
  listTickets = []
  listShown = false
  screenGeneration += 1

  const active = recording
  if (active !== null) await stopRecording(active)
  requestRefresh()
}

const initialMissing = missingSymphonySettings(settings)
const initialText =
  initialMissing.length > 0
    ? settingsText(initialMissing.map((key) => SETTING_LABELS[key]))
    : 'Loading...'

fillForm(settings)
await startGlassesPage(bridge, initialText, {
  onMenuItemSelected: (itemID) => onGesture(() => selectMenuItem(itemID)),
  onClick: () => onGesture(handleClick),
  onListSelect: (index, name) =>
    onGesture(() => handleListSelect(index, name)),
  onDoubleClick: () => onGesture(handleDoubleClick),
  onForegroundEnter: () => {
    const ticketId = current?.ticket.id ?? null
    void enqueueTransition(() => {
      menuTicketId = ticketId
      menuOpen = true
    })
  },
  onForegroundExit: () => {
    void enqueueTransition(() => {
      menuOpen = false
      menuTicketId = null
      requestRefresh()
    })
  },
  onLongPressStart: () => onGesture(handleLongPressStart),
  onLongPressRelease: () => {
    void enqueueTransition(finishRecording)
  },
  onScrollTop: () => onGesture(() => turnPage(-1)),
  onScrollBottom: () => onGesture(() => turnPage(1)),
  onAudio: (pcm) => {
    recording?.session.sendAudio(pcm)
  },
})
shownText = initialText

requestRefresh()
window.setInterval(requestRefresh, POLL_INTERVAL_MS)

form.addEventListener('submit', (event) => {
  event.preventDefault()
  void enqueueTransition(saveSettingsAndRefresh)
})
