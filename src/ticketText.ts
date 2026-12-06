import { TEXT_INNER_BOX } from './glasses'
import { LINE_HEIGHT, paginate, truncateToLines } from './paginate'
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

/*
 * Two lines of the container are withheld from every page. The footer takes
 * the line after the reply, and the last line stays empty as a guard: pretext's
 * glyph widths were compared with the glasses for most characters, not all, so
 * a page that renders one line taller than measured pushes its footer onto
 * that line instead of off the screen.
 */
const FOOTER_LINES = 2

const PAGE_BOX = {
  width: TEXT_INNER_BOX.width,
  height: TEXT_INNER_BOX.height - FOOTER_LINES * LINE_HEIGHT,
}

/*
 * The whole ticket text, before paging. main.ts compares this between polls to
 * tell an unchanged ticket, which keeps its page, from a new reply or another
 * ticket, which starts at page 1.
 */
export function ticketMessage(
  ticket: TicketDetail,
  reply: TicketComment,
): string {
  /*
   * A title longer than a page would run on to page 2, where the reader
   * expects the reply to start, so it is cut to page 1 instead. The reply is
   * never cut for that reason: it continues on the next page.
   */
  const header = truncateToLines(`${ticket.id} · ${ticket.title}`, PAGE_BOX)
  const body = stripQuestionCallouts(stripFooter(reply.body), reply.questions)
  return body === '' ? header : `${header}\n\n${body}`
}

/*
 * One string per page, each with its footer as its last line. The footer
 * makes every page's text different, so turning a page is never mistaken for
 * redrawing the text that is already on screen.
 */
export function ticketPages(message: string, questionCount: number): string[] {
  const questions =
    questionCount === 0
      ? ''
      : ` · ${questionCount} question${questionCount === 1 ? '' : 's'}. Press to answer.`

  /*
   * paginate() keeps every page within the bytes left by its footer, and the
   * last page has the longest one. The page count is only known after the
   * split, so the split is repeated with the longer footer whenever the count
   * gained a digit; that can happen only from 9 to 10, 99 to 100 and so on.
   */
  const separator = '\n'
  const footerBytes = (pages: number): number =>
    textBytes(`${separator}${pages}/${pages}${questions}`)
  let budgeted = 1
  let content: string[] = []
  let gainedDigit = false
  do {
    content = paginate(message, PAGE_BOX, MAX_TEXT_BYTES - footerBytes(budgeted))
    gainedDigit = String(content.length).length > String(budgeted).length
    budgeted = content.length
  } while (gainedDigit)

  return content.map((page, index) => {
    const footer = `${index + 1}/${content.length}${questions}`
    /*
     * paginate() breaks text between words, so a single word longer than the
     * byte budget, such as a URL, still arrives here over the limit. Nothing
     * can be done with the rest on a later page, so it is cut.
     */
    const budget = MAX_TEXT_BYTES - textBytes(separator + footer)
    return `${truncateWithMarker(page, budget).trimEnd()}${separator}${footer}`
  })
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
