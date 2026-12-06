import type { Settings } from './settings'

export type TicketSummary = {
  id: string
  title: string
  state: string
  repo: string | null
  model: string | null
  created_at: string
  updated_at: string
  state_changed_at: string
  allowed_actions: string[]
}

export type QuestionKind = 'choose-one' | 'choose-many' | 'free-text'

export type QuestionOption = {
  label: string
  detail: string
  recommended: boolean
}

export type Question = {
  kind: QuestionKind
  question: string
  options: QuestionOption[]
}

export type TicketComment = {
  id: string
  author: string
  kind: string | null
  body: string
  questions: Question[]
  created_at: string
}

export type TicketDetail = TicketSummary & {
  description: string
  agent_status: string | null
  comments: TicketComment[]
}

/*
 * Symphony puts the useful part of a failure in `error` and the next step in
 * `hint`. The glasses only have room for one short line, so the client keeps
 * just the error text and the caller renders it.
 */
type RequestOptions = {
  method?: 'GET' | 'POST'
  body?: unknown
}

/*
 * A hung request would otherwise hold the only refresh slot forever and stop
 * the queue from ever recovering.
 */
const REQUEST_TIMEOUT_MS = 10000

async function request<T>(
  settings: Settings,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const baseUrl = settings.symphonyBaseUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = {
    Authorization: `Bearer ${settings.symphonyToken}`,
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers,
    // Symphony refuses POSTs without a Content-Length, which fetch only adds
    // for a body. Always passing one keeps the empty-body POSTs valid.
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  if (!response.ok) {
    /*
     * Error bodies are JSON, but a proxy in front of Symphony can answer with
     * HTML. Falling back to the status keeps that case to a short line instead
     * of an unhandled parse error.
     */
    const body = (await response
      .json()
      .catch(() => null)) as { error?: unknown } | null
    const message =
      typeof body?.error === 'string'
        ? body.error
        : `Symphony returned ${response.status}`
    throw new Error(message)
  }

  return (await response.json()) as T
}

export async function listNeedsInputTickets(
  settings: Settings,
): Promise<TicketSummary[]> {
  const query = `?state=${encodeURIComponent('Needs Input')}`
  const data = await request<{ tickets: TicketSummary[] }>(
    settings,
    `/tickets${query}`,
  )
  return data.tickets
}

export async function getTicket(
  settings: Settings,
  id: string,
): Promise<TicketDetail> {
  return request<TicketDetail>(settings, `/tickets/${encodeURIComponent(id)}`)
}

export async function postComment(
  settings: Settings,
  id: string,
  body: string,
): Promise<TicketComment> {
  return request<TicketComment>(
    settings,
    `/tickets/${encodeURIComponent(id)}/comments`,
    { method: 'POST', body: { body } },
  )
}

export async function runAction(
  settings: Settings,
  id: string,
  action: string,
): Promise<TicketDetail> {
  return request<TicketDetail>(
    settings,
    `/tickets/${encodeURIComponent(id)}/actions`,
    { method: 'POST', body: { action } },
  )
}
