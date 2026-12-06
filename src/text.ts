/*
 * The display docs describe a 1000-character limit, but the firmware and the
 * simulator reject a text container above 999 UTF-8 bytes. Bytes are the real
 * constraint, and using them also keeps a multi-byte title from passing the
 * character check and then failing on the glasses.
 */
export const MAX_TEXT_BYTES = 999
const TRUNCATION_SUFFIX = '\n(truncated)'
const encoder = new TextEncoder()

/*
 * Iterating by code point avoids cutting a surrogate pair in half when a title
 * or message contains an emoji. The loop stops on the character that would
 * cross the byte budget instead of slicing the encoded bytes, so the result
 * stays valid text.
 */
export function truncateToBytes(text: string, budget: number): string {
  let used = 0
  let result = ''
  for (const character of text) {
    const bytes = encoder.encode(character).length
    if (used + bytes > budget) break
    used += bytes
    result += character
  }
  return result
}

export function truncateWithMarker(text: string, budget: number): string {
  if (encoder.encode(text).length <= budget) return text

  const markerBudget = budget - encoder.encode(TRUNCATION_SUFFIX).length
  return truncateToBytes(text, markerBudget).trimEnd() + TRUNCATION_SUFFIX
}

export function limitText(text: string): string {
  return truncateWithMarker(text, MAX_TEXT_BYTES)
}

export function truncateWithEllipsis(text: string, budget: number): string {
  if (encoder.encode(text).length <= budget) return text
  return (
    truncateToBytes(text, budget - encoder.encode('…').length).trimEnd() + '…'
  )
}

export function textBytes(text: string): number {
  return encoder.encode(text).length
}

/*
 * Both confirm screens reserve room for their instructions and an optional
 * error line, so the sendable body never pushes the controls off screen.
 */
const MAX_PREVIEW_ERROR_BYTES = 200

export function previewText(
  body: string,
  instructions: string,
  errorLine?: string,
): string {
  const prefix =
    errorLine === undefined
      ? ''
      : `${truncateToBytes(errorLine, MAX_PREVIEW_ERROR_BYTES)}\n\n`
  const suffix = `\n\n${instructions}`
  const budget = MAX_TEXT_BYTES - textBytes(prefix + suffix)
  return `${prefix}${truncateWithMarker(body, budget)}${suffix}`
}
