import { teamError } from '../shared/schema.mjs'
import { parsePointer, readPath } from './handoff-refs.mjs'
import { versionForPath } from './state-store.mjs'

/** Match recorded appends to the current ledger without treating arbitrary state edits as appends. */
export function collectPresentationCandidates(options, collection, ledger, fresh) {
  if (!Array.isArray(ledger)) return []
  const { namespace, path } = collection
  const appended = new Map()
  for (const record of fresh) {
    if (record.namespace === namespace) appended.set(record.path, record)
  }
  const statusParts = parsePointer(options.statusField)
  const excludedParts = options.excludeSources && parsePointer(options.excludeSources.field)
  const candidates = []
  for (const [index, row] of ledger.entries()) {
    if (!row || row.active === false || typeof row.id !== 'string' || typeof row.content !== 'string') continue
    const recordPath = `${path}/${index}`
    const original = appended.get(recordPath)
    if (!original || original.id !== row.id) continue
    const current = readPath(row, statusParts)
    if (!options.candidates.statusIn.includes(current) ||
      (excludedParts && options.excludeSources.values.includes(readPath(row, excludedParts)))) continue
    candidates.push({ event: row.id, content: row.content, current, agentId: original.memberId,
      namespace, path: recordPath + options.statusField })
  }
  return candidates
}

/** Bind exact occurrences while allowing a draft to proceed with absent or ambiguous writer proof. */
export function bindWriterPresentation(outcomes, draft, presentation = [], { maxQuotes = Infinity } = {}) {
  if (typeof draft !== 'string') return []
  const proof = new Map()
  for (const { event, content } of outcomes) {
    if (uniqueOccurrence(draft, content)) {
      proof.set(event, { event, coverage: 'full', quotes: [content], starts: [draft.indexOf(content)], exact: true })
      continue
    }
    const matching = presentation.filter(entry => entry?.event === event)
    if (matching.length === 1 && validPassages(matching[0], draft, maxQuotes)) {
      proof.set(event, bindPassages(matching[0], draft))
    }
  }
  return [...proof.values()]
}

/** Accept review evidence only for visible candidates and unambiguous excerpts of the bound draft. */
export function validatePresentationProof(outcomes, draft, presentation) {
  function invalid(message) { throw teamError('RP_TEAM_HANDOFF_RESPONSE_INVALID', message) }
  if (!Array.isArray(presentation)) invalid('Presentation evidence must be an array')
  const remaining = new Set(outcomes.map(row => row.event))
  return presentation.map(entry => {
    if (!remaining.delete(entry?.event)) invalid('Presentation evidence must name a visible candidate once')
    if (!validPassages(entry, draft, Infinity)) invalid('Presentation evidence must contain distinct verbatim excerpts with unique draft occurrences')
    return bindPassages(entry, draft)
  })
}

function validPassages({ coverage, quotes }, draft, maxQuotes) {
  return ['full', 'partial'].includes(coverage) && Array.isArray(quotes) && quotes.length > 0 && quotes.length <= maxQuotes &&
    new Set(quotes).size === quotes.length && quotes.every(quote => uniqueOccurrence(draft, quote))
}

function bindPassages({ event, coverage, quotes }, draft) {
  return { event, coverage, quotes, starts: quotes.map(quote => draft.indexOf(quote)) }
}

/** Calculate a single versioned status change from the actual final text and scoped proof. */
export function presentationTarget(candidate, evidence, values, versions) {
  const { agentId, event, content, current, namespace, path } = candidate
  const { body, draft, proof, rejected = [], complete, allowIndependent, independentStart,
    keepPendingWhenIncomplete = false, downgradeIssueKinds = [] } = evidence
  let shown = values.none
  if (!complete) {
    if (keepPendingWhenIncomplete || current === values.keepPending) shown = values.keepPending
  } else {
    const rejectedText = rejected.map(issue => issue?.quote).filter(quote => typeof quote === 'string' && quote.length > 0)
    const independent = allowIndependent && uniqueOccurrence(body, content) && !rejectedText.some(quote =>
      content.includes(quote) || quote.includes(content) ||
      (independentStart >= 0 && draftSpansOverlap(draft, independentStart, content.length, quote)))
    if (independent) {
      shown = values.full
    } else if (proof?.quotes.length) {
      const retained = proof.quotes.filter((quote, index) => {
        const start = proof.starts?.[index]
        return body.includes(quote) && (start === undefined || countOccurrences(body, quote) >= countOccurrences(draft, quote)) &&
          !rejectedText.some(text => draftSpansOverlap(draft, start ?? draft.indexOf(quote), quote.length, text))
      }).length
      if (retained) {
        const downgraded = !proof.exact && rejected.some(issue => downgradeIssueKinds.includes(issue?.kind))
        shown = retained === proof.quotes.length && proof.coverage !== 'partial' && !downgraded ? values.full : values.partial
      }
    }
  }
  if (shown === current) return undefined
  return { agentId, event, from: current, shown, target: { namespace, path, value: shown,
    expectedVersion: versionForPath(versions, namespace, path) } }
}

export function uniqueOccurrence(body, quote) {
  return typeof body === 'string' && typeof quote === 'string' && Boolean(quote.trim()) && countOccurrences(body, quote) === 1
}

function countOccurrences(body, text) {
  let count = 0
  for (let offset = body.indexOf(text); offset !== -1; offset = body.indexOf(text, offset + 1)) count++
  return count
}

function draftSpansOverlap(draft, start, length, rejected) {
  for (let offset = draft.indexOf(rejected); offset !== -1; offset = draft.indexOf(rejected, offset + 1)) {
    if (start < offset + rejected.length && offset < start + length) return true
  }
  return false
}
