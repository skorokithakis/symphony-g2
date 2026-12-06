import type { Question, QuestionOption } from './symphony'
import {
  previewText,
  textBytes,
  truncateToBytes,
  truncateWithEllipsis,
} from './text'

/*
 * The SDK rejects a list with more than 20 items or an item above 63 UTF-8
 * bytes. Both limits also apply to the ticket list on the start screen.
 */
export const MAX_LIST_ROWS = 20
export const MAX_LIST_ITEM_BYTES = 63
const MAX_QUESTION_BYTES = 120
const MAX_HEADING_ERROR_BYTES = 60
const REVIEW_INSTRUCTIONS =
  'Press to send, hold for a note, double press to discard'
const QUESTION_CALLOUT = '> [!QUESTION]'

export type AnswerValue =
  | { type: 'label'; label: string }
  | { type: 'labels'; labels: string[] }
  | { type: 'text'; text: string }

export type QuestionRow = {
  label: string
  action: 'option' | 'next' | 'voice' | 'skip'
  optionIndex?: number
}

/*
 * Only callouts whose question text matches a parsed question card are
 * stripped. Other quotes in the reply are ordinary message content.
 */
export function stripQuestionCallouts(
  body: string,
  questions: Question[],
): string {
  const cardQuestions = new Set(questions.map((card) => card.question.trim()))
  const kept: string[] = []
  let inCallout = false
  for (const line of body.split('\n')) {
    if (line.startsWith(QUESTION_CALLOUT)) {
      const text = line.slice(QUESTION_CALLOUT.length).trim()
      if (cardQuestions.has(text)) {
        inCallout = true
        continue
      }
    }
    if (inCallout) {
      if (line.startsWith('>')) continue
      inCallout = false
    }
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/*
 * Symphony treats a comment containing `*Symphony · ` as a bot comment, so
 * copied question and option text must not contain a literal asterisk.
 */
function plain(text: string): string {
  return text.replaceAll('*', '∗')
}

export function listItemText(text: string): string {
  return truncateToBytes(text, MAX_LIST_ITEM_BYTES).trimEnd()
}

function optionRow(
  option: QuestionOption,
  many: boolean,
  selected: boolean,
): string {
  const text =
    option.detail === '' ? option.label : `${option.label} - ${option.detail}`
  const box = many ? (selected ? '[x] ' : '[ ] ') : ''
  const star = option.recommended ? '★ ' : ''
  return listItemText(`${box}${star}${text}`)
}

export function questionRows(
  question: Question,
  selected: ReadonlySet<number>,
): QuestionRow[] {
  const rows: QuestionRow[] = []

  if (question.kind !== 'free-text') {
    /* Leave room for the fixed rows so the list never exceeds 20 items. */
    const fixed = question.kind === 'choose-many' ? 3 : 2
    const limit = MAX_LIST_ROWS - fixed
    for (const [index, option] of question.options.slice(0, limit).entries()) {
      rows.push({
        label: optionRow(option, question.kind === 'choose-many', selected.has(index)),
        action: 'option',
        optionIndex: index,
      })
    }
  }

  if (question.kind === 'choose-many') rows.push({ label: 'Next', action: 'next' })
  rows.push({ label: 'Answer by voice', action: 'voice' })
  rows.push({ label: 'Skip question', action: 'skip' })
  return rows
}

export function questionHeading(question: Question, errorLine?: string): string {
  if (errorLine === undefined) {
    return truncateWithEllipsis(question.question, MAX_QUESTION_BYTES)
  }
  const error = truncateWithEllipsis(errorLine, MAX_HEADING_ERROR_BYTES)
  const budget = MAX_QUESTION_BYTES - textBytes(error) - 2
  return `${error}\n\n${truncateWithEllipsis(question.question, budget)}`
}

/*
 * This is the layout the Symphony web UI sends: each answer keeps its question
 * next to it, and any free text or voice note comes last.
 */
export function answerBody(
  questions: Question[],
  answers: ReadonlyMap<number, AnswerValue>,
  note: string | null,
): string {
  const blocks: string[] = []

  for (const [index, question] of questions.entries()) {
    const value = answers.get(index)
    if (value === undefined) continue

    let answer: string
    if (value.type === 'label') {
      answer = plain(value.label)
    } else if (value.type === 'labels') {
      answer = value.labels.map((label) => `- ${plain(label)}`).join('\n')
    } else {
      answer = value.text
    }
    blocks.push(`> ${plain(question.question)}\n\n${answer}`)
  }

  if (note !== null && note !== '') blocks.push(note)
  return blocks.join('\n\n')
}

export function reviewText(body: string, errorLine?: string): string {
  return previewText(body, REVIEW_INSTRUCTIONS, errorLine)
}
