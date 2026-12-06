import { MAX_LIST_ROWS, listItemText } from './questions'
import type { TicketComment, TicketSummary } from './symphony'

/*
 * A turn ends only on these kinds. `workspace`, `attachments` and `ignored`
 * are notices posted while the agent is still working, so treating them as
 * replies would show a stale or incomplete message as if the agent were
 * waiting for an answer.
 */
export function isTurnEndingKind(kind: string): boolean {
  return (
    kind === 'final' ||
    kind.startsWith('final · ') ||
    kind.startsWith('context: ') ||
    kind === 'error' ||
    kind === 'cleanup' ||
    kind === 'qa' ||
    kind === 'restart'
  )
}

/*
 * A restart notice can explicitly say that no answer is needed. It is there
 * to explain the restart, not to hand the turn back to the user.
 */
const NO_REPLY_NEEDED = /no reply needed/i

function isReplyComment(comment: TicketComment): boolean {
  if (
    comment.author !== 'agent' ||
    comment.kind === null ||
    !isTurnEndingKind(comment.kind)
  ) {
    return false
  }
  return !(
    comment.kind === 'restart' && NO_REPLY_NEEDED.test(comment.body)
  )
}

/*
 * The daemon can move a ticket to Needs Input before it posts the error
 * comment, so the state alone is not enough. A reply counts only when it comes
 * after the newest human comment; without that check a ticket the user has
 * just answered would keep showing its previous answer until the next poll.
 * When several turn-ending comments follow the human reply, the newest one is
 * the message the agent is waiting on.
 */
export function latestTurnEndingReply(
  comments: TicketComment[],
): TicketComment | null {
  let lastHumanIndex = -1
  for (const [index, comment] of comments.entries()) {
    if (comment.author === 'human') lastHumanIndex = index
  }

  let reply: TicketComment | null = null
  for (const comment of comments.slice(lastHumanIndex + 1)) {
    if (isReplyComment(comment)) reply = comment
  }
  return reply
}

/*
 * The start screen lists the ticket the agent most recently started waiting
 * on first, because that is the one the user is most likely to have in mind.
 * Symphony lists tickets by updated_at, which changes when a notice lands, so
 * the order is computed here from state_changed_at. The id only breaks a tie
 * so the order stays the same between polls; it is not a second sort key.
 * Beyond the SDK's row limit the oldest tickets are dropped, since the list
 * cannot scroll to them anyway.
 */
export function newestFirst(tickets: TicketSummary[]): TicketSummary[] {
  return [...tickets]
    .sort((left, right) => {
      const difference =
        Date.parse(right.state_changed_at) - Date.parse(left.state_changed_at)
      return difference !== 0 ? difference : left.id.localeCompare(right.id)
    })
    .slice(0, MAX_LIST_ROWS)
}

/* One row of the start screen, cut to the SDK's list item limit. */
export function ticketRow(ticket: TicketSummary): string {
  return listItemText(`${ticket.id} · ${ticket.title}`)
}

