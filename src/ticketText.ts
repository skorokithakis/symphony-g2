import { measureTextWrap } from '@evenrealities/pretext'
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
 * The footer takes the last line of the container and the page text gets every
 * line above it. Each page is padded with blank lines so the footer is always
 * on the bottom line, not right after the text. There is no guard line:
 * pretext's glyph widths were compared with the glasses for most characters,
 * not all, so a page that renders one line taller than measured pushes its
 * footer off the screen. Stavros chose that over losing a line of text on
 * every page.
 */
const FOOTER_LINES = 1

const PAGE_BOX = {
  width: TEXT_INNER_BOX.width,
  height: TEXT_INNER_BOX.height - FOOTER_LINES * LINE_HEIGHT,
}

const PAGE_LINES = Math.floor(PAGE_BOX.height / LINE_HEIGHT)

/*
 * What goes between a page's text and its footer: the newline that ends the
 * text, then one filler line for each line the text leaves free. Each filler
 * line holds a single space, because the firmware may drop empty lines: with
 * empty filler lines, the footer was seen right under the text on the glasses,
 * though it is not known whether the glasses ran that build. A cut overlong
 * word can measure more than PAGE_LINES lines, so the count never goes below
 * zero.
 */
function separatorFor(textLines: number): string {
  return `\n${' \n'.repeat(Math.max(0, PAGE_LINES - textLines))}`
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
   *
   * The filler lines that push the footer to the bottom line are counted too.
   * A page has at least one line, so at most PAGE_LINES - 1 of them are
   * needed, and the budget always reserves that many.
   */
  const longestSeparator = separatorFor(1)
  const footerBytes = (pages: number): number =>
    textBytes(`${longestSeparator}${pages}/${pages}${questions}`)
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
    const budget = MAX_TEXT_BYTES - textBytes(longestSeparator + footer)
    const text = truncateWithMarker(page, budget).trimEnd()
    const lines = measureTextWrap(text, PAGE_BOX.width).lineCount
    return `${text}${separatorFor(lines)}${footer}`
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
