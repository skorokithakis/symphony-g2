import {
  answerBody,
  questionHeading,
  questionRows,
  reviewText,
  type AnswerValue,
  type QuestionRow,
} from './questions'
import type { Question, TicketDetail } from './symphony'

export type FlowScreen = 'question' | 'voice' | 'review'

export type QuestionFlow = {
  ticket: TicketDetail
  questions: Question[]
  index: number
  answers: Map<number, AnswerValue>
  selected: Set<number>
  screen: FlowScreen
  note: string | null
  rows: QuestionRow[]
}

export type FlowScreens = {
  renderText: (text: string) => Promise<boolean>
  renderQuestion: (heading: string, rows: string[]) => Promise<boolean>
}

/*
 * Interactive state is committed only after the page that shows it has been
 * drawn successfully. A failed rebuild leaves the previous screen usable.
 */
export async function showQuestionAt(
  active: QuestionFlow,
  index: number,
  selected: Set<number>,
  screens: FlowScreens,
  errorLine?: string,
): Promise<boolean> {
  const question = active.questions[index]
  if (question === undefined) return showReview(active, screens, errorLine)

  const rows = questionRows(question, selected)
  const shown = await screens.renderQuestion(
    questionHeading(question, errorLine),
    rows.map((row) => row.label),
  )
  if (!shown) return false

  active.index = index
  active.selected = selected
  active.screen = 'question'
  active.rows = rows
  return true
}

export async function nextQuestion(
  active: QuestionFlow,
  screens: FlowScreens,
): Promise<boolean> {
  return showQuestionAt(active, active.index + 1, new Set(), screens)
}

export async function showReview(
  active: QuestionFlow,
  screens: FlowScreens,
  errorLine?: string,
): Promise<boolean> {
  const body = answerBody(active.questions, active.answers, active.note)
  if (!(await screens.renderText(reviewText(body, errorLine)))) return false
  active.screen = 'review'
  return true
}

export async function finishQuestionAnswer(
  active: QuestionFlow,
  transcript: string,
  screens: FlowScreens,
): Promise<void> {
  active.answers.set(active.index, { type: 'text', text: transcript })
  await nextQuestion(active, screens)
}

export async function finishNote(
  active: QuestionFlow,
  transcript: string,
  screens: FlowScreens,
): Promise<void> {
  active.note = transcript
  await showReview(active, screens)
}

export function rowIndex(
  active: QuestionFlow,
  index?: number,
  name?: string,
): number {
  if (index !== undefined && index >= 0 && index < active.rows.length) {
    return index
  }
  if (name !== undefined) {
    const matches = active.rows
      .map((row, rowNumber) => (row.label === name ? rowNumber : -1))
      .filter((rowNumber) => rowNumber >= 0)
    if (matches.length === 1) return matches[0]
  }
  return active.rows.length > 0 ? 0 : -1
}

export async function handleRow(
  active: QuestionFlow,
  index: number | undefined,
  name: string | undefined,
  screens: FlowScreens,
): Promise<void> {
  if (active.screen !== 'question') return
  const row = active.rows[rowIndex(active, index, name)]
  if (row === undefined) return

  const question = active.questions[active.index]
  if (row.action === 'option' && row.optionIndex !== undefined) {
    const option = question.options[row.optionIndex]
    if (option === undefined) return
    if (question.kind === 'choose-one') {
      active.answers.set(active.index, { type: 'label', label: option.label })
      await nextQuestion(active, screens)
    } else if (question.kind === 'choose-many') {
      const selected = new Set(active.selected)
      if (selected.has(row.optionIndex)) selected.delete(row.optionIndex)
      else selected.add(row.optionIndex)
      await showQuestionAt(active, active.index, selected, screens)
    }
    return
  }

  if (row.action === 'next') {
    const labels = question.options
      .filter((_, optionIndex) => active.selected.has(optionIndex))
      .map((option) => option.label)
    if (labels.length > 0) {
      active.answers.set(active.index, { type: 'labels', labels })
    }
    await nextQuestion(active, screens)
    return
  }

  if (row.action === 'voice') {
    if (await screens.renderText('Hold to speak')) active.screen = 'voice'
    return
  }

  await nextQuestion(active, screens)
}
