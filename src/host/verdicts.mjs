import { parsePointer, readPath } from './handoff-refs.mjs'
import { teamError } from './run-state.mjs'

const messages = {
  missingVerdict: 'Verdict must return pass and issues',
  verdictConsistency: 'Verdict pass must be true exactly when issues is empty',
  draftQuote: 'Quote the exact words from the configured request text for each issue'
}

/** A quote source belongs to raw request data before the recipient's selector projection. */
export function verdictQuoteText(options, rawData) {
  if (options?.quoteFrom === undefined) return undefined
  const pointer = parsePointer(options.quoteFrom)
  const text = pointer === null ? rawData : readPath(rawData, pointer)
  return typeof text === 'string' ? text : undefined
}

export function validateVerdict(verdict, { quoteText, requireQuote = false, messages: wording = messages } = {}) {
  const problem = verdictProblem(verdict, quoteText, requireQuote)
  if (problem) throw teamError('RP_TEAM_HANDOFF_RESPONSE_INVALID', wording[problem])
}

function verdictProblem(verdict, quoteText, requireQuote) {
  if (typeof verdict?.pass !== 'boolean' || !Array.isArray(verdict.issues)) return 'missingVerdict'
  if (verdict.pass !== (verdict.issues.length === 0)) return 'verdictConsistency'
  if (requireQuote && verdict.issues.some(issue => typeof issue?.quote !== 'string' || !issue.quote.trim() ||
    typeof quoteText !== 'string' || !quoteText.includes(issue.quote))) return 'draftQuote'
}

/** Keep individual replies intact while combining a sender's independently validated verdict lanes. */
export function mergeVerdicts(verdicts, { quoteText, requireQuote = false, expectedCount = verdicts.length } = {}) {
  let incomplete = verdicts.length !== expectedCount
  const issues = []
  const seen = new Map()
  for (const verdict of verdicts) {
    if (verdictProblem(verdict, quoteText, requireQuote)) {
      incomplete = true
      continue
    }
    for (const issue of verdict.issues) {
      if (typeof issue?.kind !== 'string' || typeof issue?.quote !== 'string' || !issue.quote) {
        issues.push(issue)
        continue
      }
      const key = JSON.stringify([issue.kind, issue.quote])
      const earlier = seen.get(key)
      if (!earlier) {
        const copy = { ...issue }
        seen.set(key, { issue: copy, notes: new Set(issue.note ? [issue.note] : []) })
        issues.push(copy)
      } else if (issue.note && !earlier.notes.has(issue.note)) {
        earlier.notes.add(issue.note)
        earlier.issue.note = [...earlier.notes].join('\n')
      }
    }
  }
  if (typeof quoteText === 'string') {
    const position = issue => {
      const index = typeof issue?.quote === 'string' && issue.quote ? quoteText.indexOf(issue.quote) : -1
      return index < 0 ? Infinity : index
    }
    issues.sort((left, right) => position(left) - position(right))
  }
  return { verdict: { pass: !incomplete && issues.length === 0, issues }, incomplete }
}
