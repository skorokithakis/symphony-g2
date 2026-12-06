import { stripQuestionCallouts } from './questions'
import type { TicketComment, TicketDetail } from './symphony'
import {
  MAX_TEXT_BYTES,
  limitText,
  previewText,
  textBytes,
  truncateWithMarker,
} from './text'

/*
 * Every agent comment ends with an italic metadata footer such as
 * `*Symphony · final*`. It is bookkeeping, not part of the answer, and it also
 * carries the kind already provided separately in the comment object.
 */
const SYMPHONY_FOOTER = /\n*\*Symphony · [^\n]*\*\s*$/

function stripFooter(body: string): string {
  return body.replace(SYMPHONY_FOOTER, '').trimEnd()
}

export function ticketText(ticket: TicketDetail, reply: TicketComment): string {
  const header = `${ticket.id} · ${ticket.title}`
  const body = stripQuestionCallouts(stripFooter(reply.body), reply.questions)
  const message = body === '' ? header : `${header}\n\n${body}`
  if (reply.questions.length === 0) return limitText(message)

  const count = reply.questions.length
  const suffix = `\n\n${count} question${count === 1 ? '' : 's'}. Press to answer.`
  const budget = MAX_TEXT_BYTES - textBytes(suffix)
  return truncateWithMarker(message, budget) + suffix
}

/*
 * Symphony errors and fetch failures can both contain newlines. Collapsing
 * them keeps the message a single short line, so an error does not look like
 * an agent reply with several paragraphs.
 */
export function errorText(message: string): string {
  return limitText(`Error: ${message.replace(/\s+/g, ' ').trim()}`)
}

export function settingsText(labels: string[]): string {
  return limitText(`Settings needed: ${labels.join(', ')}`)
}

export function replyConfirmText(transcript: string, errorLine?: string): string {
  return previewText(
    transcript,
    'Press to send, double press to discard',
    errorLine,
  )
}
