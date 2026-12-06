import {
  AudioInputSource,
  waitForEvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import {
  MENU_DONE_ITEM_ID,
  MENU_SKIP_ITEM_ID,
  rebuildQuestionPage,
  rebuildTextPage,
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
import { latestTurnEndingReply, orderQueue } from './queue'
import { answerBody } from './questions'
import { startTranscription, type TranscriptionSession } from './soniox'
import {
  getTicket,
  listNeedsInputTickets,
  postComment,
  runAction,
  type TicketComment,
  type TicketDetail,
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

type CurrentTicket = { ticket: TicketDetail; reply: TicketComment }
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

/* Each skip gets a new number so skipping a ticket again moves it to the tail. */
let skipOrder = 0
const skips = new Map<string, number>()

/* Re-drawing identical text would reset the container's scroll position. */
let shownText: string | null = null

/*
 * The ticket text is paged. `pages` and `pageIndex` describe the ticket text
 * on screen and are only valid while `current` is set. `pageKey` is what the
 * pages were made from, the message and the question count that the footer
 * shows: the same key keeps the page when a poll repeats the ticket or the
 * question flow returns to it, and any other key starts at page 1.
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
    screenGeneration += 1
  }
  return shown
}

async function showQuestionPage(question: string, rows: string[]): Promise<boolean> {
  if (!(await rebuildQuestionPage(bridge, question, rows))) return false
  shownText = null
  textLayout = false
  screenGeneration += 1
  return true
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

    const summaries = await listNeedsInputTickets(settings)
    if (epoch !== transition) return
    const tickets = orderQueue(summaries, skips)

    for (const summary of tickets) {
      if (epoch !== transition) return
      const ticket = await getTicket(settings, summary.id)
      if (ticket.state !== 'Needs Input') continue

      const reply = latestTurnEndingReply(ticket.comments)
      if (reply === null) continue

      await enqueue(() => applyTicket(epoch, ticket, reply))
      return
    }

    await enqueue(() => applyText(epoch, 'Nothing needs input'))
  } catch (error) {
    await enqueue(() => applyText(epoch, errorText(errorMessage(error))))
  }
}

async function applyTicket(
  epoch: number,
  ticket: TicketDetail,
  reply: TicketComment,
): Promise<void> {
  if (epoch !== transition) return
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

async function applyText(epoch: number, text: string): Promise<void> {
  if (epoch !== transition) return
  if (await render(text)) current = null
}

/*
 * `pages` always belongs to `current`, so this shows the page the reader was
 * on after a reply was discarded or the question flow was cancelled.
 */
async function showCurrentTicket(): Promise<boolean> {
  if (current === null) return render('Nothing needs input')
  return render(pages[pageIndex])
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
   * the question flow or the menu. An error line can be on screen while
   * `current` is still set, so the shown text is what decides.
   */
  if (!isViewing() || menuOpen || current === null) return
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
  if (active === null || active.reply.questions.length === 0) return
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

async function handleListSelect(index?: number, name?: string): Promise<void> {
  if (flow !== null) await handleRow(flow, index, name, screens)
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
  current = null
  requestRefresh()
}

async function sendReply(): Promise<void> {
  if (confirming === null) return

  const active = confirming
  const retry = (line: string) =>
    render(replyConfirmText(active.transcript, line))
  if (!(await sendBody(active.ticket.id, active.transcript, retry))) return
  confirming = null
  current = null
  requestRefresh()
}

async function discardReply(): Promise<void> {
  if (confirming === null) return
  if (await showCurrentTicket()) confirming = null
}

function skipTicket(ticket: TicketDetail): void {
  skips.set(ticket.id, ++skipOrder)
  if (current?.ticket.id === ticket.id) current = null
  requestRefresh()
}

async function completeTicket(ticket: TicketDetail): Promise<void> {
  /* Menu items cannot be disabled, so report the refusal visibly. */
  if (!ticket.allowed_actions.includes('done')) {
    await render(errorText(`${ticket.id} cannot be marked done now`))
    return
  }

  try {
    await runAction(settings, ticket.id, 'done')
  } catch (error) {
    await render(errorText(errorMessage(error)))
    return
  }

  if (current?.ticket.id === ticket.id) current = null
  requestRefresh()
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

  // Mode 1 shows the system confirmation dialog; mode 0 from the root page is
  // rejected during app review.
  await bridge.shutDownPageContainer(1)
}

async function selectMenuItem(itemID: number): Promise<void> {
  if (!isViewing() || menuTicketId === null) return
  const ticket = current?.ticket
  if (ticket === undefined || ticket.id !== menuTicketId) return

  if (itemID === MENU_SKIP_ITEM_ID) skipTicket(ticket)
  else if (itemID === MENU_DONE_ITEM_ID) await completeTicket(ticket)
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
