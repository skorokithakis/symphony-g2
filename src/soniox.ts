/*
 * Soniox real-time transcription over its WebSocket API. The protocol details
 * here come from https://docs.soniox.com/api-reference/stt/websocket-api:
 * the session starts with a JSON configuration frame, raw PCM goes in binary
 * frames, an empty text frame ends the stream, and the server replies with
 * `finished: true` before closing.
 */

const SONIOX_WEBSOCKET_PATH = '/transcribe-websocket'

/*
 * A Soniox key only works against the domain of the region its project was
 * created in; the user's own location is irrelevant. "us" is both the default
 * region and the one whose host takes no subdomain, so an empty setting keeps
 * the original endpoint. See https://docs.soniox.com/data-residency.
 */
function transcriptionUrl(region: string): string {
  const normalized = region.trim().toLowerCase()
  if (normalized === '' || normalized === 'us') {
    return `wss://stt-rt.soniox.com${SONIOX_WEBSOCKET_PATH}`
  }
  return `wss://stt-rt.${normalized}.soniox.com${SONIOX_WEBSOCKET_PATH}`
}

/*
 * The glasses microphone emits 16 kHz mono s16le PCM, which also matches the
 * audio_format the ticket asks for.
 */
const CONFIGURATION = {
  model: 'stt-rt-v6',
  audio_format: 'pcm_s16le',
  sample_rate: 16000,
  num_channels: 1,
  language_hints: ['en'],
}

/*
 * Covers a handshake that never completes and a finish that never returns, so
 * neither can leave the glasses stuck on the recording screen.
 */
const SESSION_TIMEOUT_MS = 10000

type SonioxToken = {
  text: string
  is_final: boolean
}

type SonioxResponse = {
  tokens?: SonioxToken[]
  finished?: boolean
  error_message?: string
}

export type TranscriptionSession = {
  sendAudio: (chunk: Uint8Array) => void
  finish: () => Promise<string>
  abort: () => void
}

/*
 * The `<fin>` and `<end>` markers are protocol signals rather than speech.
 */
function isProtocolMarker(text: string): boolean {
  return text === '<fin>' || text === '<end>'
}

export function startTranscription(
  apiKey: string,
  region: string,
  onError: (error: Error) => void,
): TranscriptionSession {
  /*
   * The key goes in the configuration frame, not in the soniox-api-key
   * subprotocol. Both work from Node, but with the subprotocol the simulator's
   * WebView got "incorrect API key provided" for a key that was valid.
   */
  const socket = new WebSocket(transcriptionUrl(region))

  let finalText = ''
  let configurationSent = false
  let settled = false
  let finishRequested = false
  let failure: Error | null = null
  let connectionTimer: number | null = null
  let finishTimer: number | null = null
  let finishPromise: Promise<string> | null = null
  let resolveFinish: ((text: string) => void) | null = null
  let rejectFinish: ((error: Error) => void) | null = null

  /*
   * Audio can arrive while the handshake is still in progress. Holding those
   * chunks means a long press does not drop the first syllable.
   */
  let bufferedAudio: Uint8Array[] = []

  /*
   * Everything terminal goes through here, so the socket, timer and buffer
   * are released exactly once however the session ends.
   */
  function cleanup(): void {
    if (connectionTimer !== null) {
      window.clearTimeout(connectionTimer)
      connectionTimer = null
    }
    if (finishTimer !== null) {
      window.clearTimeout(finishTimer)
      finishTimer = null
    }
    bufferedAudio = []
    socket.close()
  }

  function succeed(): void {
    if (settled) return
    settled = true
    cleanup()
    resolveFinish?.(finalText.trim())
  }

  function fail(error: Error): void {
    if (settled) return
    settled = true
    failure = error
    cleanup()
    /*
     * Once the caller has asked for the transcript it is already awaiting
     * finish(), so reporting the error there avoids running the recording
     * error path twice.
     */
    if (!finishRequested) onError(error)
    rejectFinish?.(error)
  }

  connectionTimer = window.setTimeout(() => {
    fail(new Error('Soniox did not connect'))
  }, SESSION_TIMEOUT_MS)

  socket.onopen = () => {
    if (settled) return
    if (connectionTimer !== null) {
      window.clearTimeout(connectionTimer)
      connectionTimer = null
    }
    socket.send(JSON.stringify({ ...CONFIGURATION, api_key: apiKey }))
    configurationSent = true
    for (const chunk of bufferedAudio) socket.send(chunk)
    bufferedAudio = []
    if (finishRequested) socket.send('')
  }

  socket.onmessage = (event) => {
    if (settled || typeof event.data !== 'string') return

    let response: SonioxResponse
    try {
      response = JSON.parse(event.data) as SonioxResponse
    } catch {
      fail(new Error('Soniox sent an unreadable response'))
      return
    }

    if (response.error_message !== undefined) {
      fail(new Error(response.error_message))
      return
    }

    for (const token of response.tokens ?? []) {
      if (token.is_final && !isProtocolMarker(token.text)) {
        finalText += token.text
      }
    }

    if (response.finished === true) succeed()
  }

  /*
   * An error frame is followed by a normal close, so this only catches
   * failures where the browser never delivered a readable frame.
   */
  socket.onerror = () => {
    fail(new Error('Could not reach Soniox'))
  }

  socket.onclose = () => {
    fail(new Error('Soniox closed the connection before finishing'))
  }

  function sendAudio(chunk: Uint8Array): void {
    if (settled || finishRequested) return
    if (configurationSent && socket.readyState === WebSocket.OPEN) {
      socket.send(chunk)
      return
    }
    bufferedAudio.push(chunk)
  }

  function finish(): Promise<string> {
    if (settled) {
      if (failure !== null) return Promise.reject(failure)
      return Promise.resolve(finalText.trim())
    }

    if (finishPromise !== null) return finishPromise

    finishRequested = true
    finishPromise = new Promise<string>((resolve, reject) => {
      resolveFinish = resolve
      rejectFinish = reject
    })
    finishTimer = window.setTimeout(() => {
      fail(new Error('Soniox did not finish the transcript'))
    }, SESSION_TIMEOUT_MS)
    if (socket.readyState === WebSocket.OPEN) socket.send('')
    return finishPromise
  }

  function abort(): void {
    if (settled) return
    settled = true
    cleanup()
    rejectFinish?.(new Error('Recording cancelled'))
  }

  return { sendAudio, finish, abort }
}
