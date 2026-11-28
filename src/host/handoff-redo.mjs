import { teamError } from './run-state.mjs'
import { validateVerdict } from './verdicts.mjs'

export async function executeHandoffRedo({
  policy, data, attempt, review, repeat = repeatRequest, retryAfterReview = true
}) {
  let requestData = data
  let retries = policy.retryFailed ?? 0
  let redos = 0
  for (;;) {
    let receipt = await attempt(requestData)
    while (receipt.failed && retries > 0 && (retryAfterReview || redos === 0)) {
      retries--
      requestData = repeat(requestData, receipt)
      receipt = await attempt(requestData)
    }
    const outcome = { attempt: receipt, redos }
    if (receipt.failed) return { ...outcome, status: 'target-failed', error: receipt.error }
    if (!policy.review) return { ...outcome, status: 'completed' }

    let verdict
    try {
      const response = await review(renderReviewRequest(policy.reviewRequest, receipt.ref))
      if (!response || response.incomplete) return { ...outcome, status: 'review-failed' }
      verdict = response.data
      validateVerdict(verdict)
    } catch (error) {
      return { ...outcome, status: 'review-failed', error }
    }
    if (verdict.pass) return { ...outcome, status: 'completed', verdict }
    if (redos >= (policy.maxRedo ?? 0)) return { ...outcome, status: 'review-rejected', verdict }
    requestData = repeat(requestData, receipt, verdict.issues, policy.issuesField)
    redos++
  }
}

function renderReviewRequest(template, ref) {
  if (template === '$self') {
    if (typeof ref !== 'string' || !ref) throw teamError('RP_TEAM_HANDOFF_REF_INVALID', 'The redo attempt has no reference for $self')
    return ref
  }
  if (Array.isArray(template)) return template.map(value => renderReviewRequest(value, ref))
  if (template !== null && typeof template === 'object') {
    return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, renderReviewRequest(value, ref)]))
  }
  return template
}

function repeatRequest(data, _receipt, issues, issuesField) {
  if (issues === undefined) return data
  if (data !== undefined && (data === null || typeof data !== 'object' || Array.isArray(data))) {
    throw teamError('RP_TEAM_HANDOFF_REQUEST_INVALID', 'Redo needs object request data to attach review issues')
  }
  return { ...data, [issuesField]: issues }
}
