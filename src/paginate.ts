import { measureTextWrap } from '@evenrealities/pretext'
import { textBytes } from './text'

/*
 * Ported from the `paginate` and `splitParagraph` functions of Even Realities'
 * evenhub-templates `text-heavy` example. It splits text with pretext's glyph
 * measurements, the same ones LVGL uses on the G2 firmware, so a page fills
 * the container without clipping. A character budget cannot do that: the
 * number of characters per line depends on the script (Latin, CJK) and the
 * kerning of each pair.
 *
 * The box is the container's inner size, width and height minus padding and
 * border. EvenHub's LVGL build has a fixed line height.
 *
 * The template only counts lines. A byte budget is enforced here as well,
 * because the text container has a UTF-8 byte limit that lines alone do not
 * respect: eight lines of Greek or Cyrillic fit the screen and still exceed
 * it. The budget is what a page may use, so the caller passes the container
 * limit less whatever it appends to each page. A paragraph that would cross
 * either limit moves to the next page instead of being cut.
 */
export const LINE_HEIGHT = 27

export type PaginateBox = {
  width: number
  height: number
}

function linesIn(box: PaginateBox): number {
  return Math.max(1, Math.floor(box.height / LINE_HEIGHT))
}

export function paginate(
  source: string,
  box: PaginateBox,
  byteBudget: number,
): string[] {
  const maxLines = linesIn(box)
  const paragraphs = source
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '')

  const pages: string[] = []
  let buffer: string[] = []
  let bufferLines = 0

  const flush = (): void => {
    if (buffer.length === 0) return
    pages.push(buffer.join('\n\n'))
    buffer = []
    bufferLines = 0
  }

  for (const paragraph of paragraphs) {
    const paragraphLines = measureTextWrap(paragraph, box.width).lineCount

    if (paragraphLines > maxLines || textBytes(paragraph) > byteBudget) {
      flush()
      pages.push(...splitParagraph(paragraph, box.width, maxLines, byteBudget))
      continue
    }

    /* One line for the blank between two paragraphs on the same page. */
    const cost = paragraphLines + (buffer.length > 0 ? 1 : 0)
    const joined = [...buffer, paragraph].join('\n\n')
    if (bufferLines + cost > maxLines || textBytes(joined) > byteBudget) {
      flush()
      buffer.push(paragraph)
      bufferLines = paragraphLines
    } else {
      buffer.push(paragraph)
      bufferLines += cost
    }
  }
  flush()
  return pages
}

function splitParagraph(
  text: string,
  width: number,
  maxLines: number,
  byteBudget: number,
): string[] {
  const tokens = text.split(/(\s+)/)
  const chunks: string[] = []
  let current = ''

  for (const token of tokens) {
    const candidate = current + token
    const { lineCount } = measureTextWrap(candidate, width)
    if (
      (lineCount > maxLines || textBytes(candidate) > byteBudget) &&
      current.trim() !== ''
    ) {
      chunks.push(current.trim())
      current = token.replace(/^\s+/, '')
    } else {
      current = candidate
    }
  }
  if (current.trim() !== '') chunks.push(current.trim())
  return chunks
}

/*
 * Cuts text to the line budget of a box and marks the cut with an ellipsis,
 * where paginate() would spread the surplus over further pages. It is for a
 * heading that belongs to one page and has nowhere else to go.
 */
export function truncateToLines(text: string, box: PaginateBox): string {
  const maxLines = linesIn(box)
  if (measureTextWrap(text, box.width).lineCount <= maxLines) return text

  /*
   * Measuring every prefix would be quadratic, and the line count grows with
   * the prefix length, so a binary search finds the longest prefix that still
   * fits once the ellipsis is appended. Splitting by code point keeps a
   * surrogate pair, such as an emoji, intact.
   */
  const characters = Array.from(text)
  let fitting = 0
  let tooLong = characters.length
  while (fitting < tooLong) {
    const middle = Math.ceil((fitting + tooLong) / 2)
    const prefix = `${characters.slice(0, middle).join('')}…`
    if (measureTextWrap(prefix, box.width).lineCount <= maxLines) {
      fitting = middle
    } else {
      tooLong = middle - 1
    }
  }
  return `${characters.slice(0, fitting).join('').trimEnd()}…`
}
