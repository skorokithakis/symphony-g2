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
 * Symphony lists tickets by updated_at, which changes when a notice lands, not
 * by when the agent started waiting. The queue needs the latter so the oldest
 * waiting ticket stays in front. Skipped tickets move behind every ticket that
 * has not been skipped, in skip order, so repeated skips cycle the whole queue.
 */
export function orderQueue(
  tickets: TicketSummary[],
  skips: ReadonlyMap<string, number>,
): TicketSummary[] {
  const ordered = [...tickets].sort((left, right) => {
    const difference =
      Date.parse(left.state_changed_at) - Date.parse(right.state_changed_at)
    return difference !== 0 ? difference : left.id.localeCompare(right.id)
  })

  return [
    ...ordered.filter((ticket) => !skips.has(ticket.id)),
    ...ordered
      .filter((ticket) => skips.has(ticket.id))
      .sort(
        (left, right) =>
          (skips.get(left.id) ?? 0) - (skips.get(right.id) ?? 0),
      ),
  ]
}
