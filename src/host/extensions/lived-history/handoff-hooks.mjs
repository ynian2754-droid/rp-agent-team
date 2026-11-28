import { authoredReviewSelectors, declarationFor, extensionText, handoffHasRole, handoffMode, isDraftLane, memberOption,
  migratedDraftProjection, requestHasRole, reviewTransport, scopedReviewTransport } from '../../../shared/extensions/lived-history.mjs'
import { mergeVerdicts } from '../../verdicts.mjs'
import { prepareReviewData } from './lived-history-review.mjs'
import { writerUsesPresentation } from './lived-history-publication.mjs'
export { authoredReviewSelectors, handoffMode, migratedDraftProjection, prepareReviewData, reviewTransport, scopedReviewTransport }

export function legacyReviewMessages(config, row) {
  return row.scopedReview ? declarationFor(config).texts.reviewError : undefined
}

export function isLegacyDraftGroup(rule) {
  return Boolean(rule?.group && reviewTransport(rule) === 'draft' && scopedReviewTransport(rule))
}

export function materialPackGuidance(config) {
  return { materialPack: true, requestData: extensionText(config, 'guidance.materialSelection') }
}

export function batchErrorText(config, key) { return extensionText(config, 'error.' + key) }

export function parallelDraftReviewLanes(member, config) {
  const lanes = member?.communication?.handoffs?.filter(rule => handoffHasRole(rule, 'draftReview', config)) ?? []
  if (!lanes.some(isLegacyDraftGroup) && !memberOption(member, 'parallelDraftReview')) return undefined
  const primary = lanes.find(rule => rule.autoPublish)
  const peer = lanes.find(rule => !rule.autoPublish)
  if (lanes.length !== 2 || !primary || !peer || primary.to === peer.to || !lanes.every(rule =>
    rule.mode === 'await' && rule.parallel && rule.terminal && rule.references && scopedReviewTransport(rule) && reviewTransport(rule) === 'draft')) return undefined
  return [primary, peer]
}

export function parallelDraftReviewPeer(member) { return parallelDraftReviewLanes(member)?.[1] }

export function isPresentationReview(config, row) { return isDraftLane(config, row, 'presentation') }

export function reviewReference({ rule, sender, recipient, resolved, run, executionId }) {
  const writerPresentationMode = reviewTransport(rule) === 'draft' && writerUsesPresentation(run.config, sender)
  const worldRef = reviewTransport(rule) === 'draft' &&
    (writerPresentationMode || memberOption(recipient, 'dialoguePremises') || memberOption(recipient, 'reviewPresentation') ||
      memberOption(recipient, 'independentPremises'))
    ? resolved?.refs.find(ref => ref.at === '/world_return' && ref.side === 'result' && !ref.pointer) : undefined
  const world = worldRef && run.handoffRequests.find(row => row.from === sender.id &&
    row.sourceExecutionId === String(executionId ?? '') && requestHasRole(run.config, row, 'adjudicate') &&
    row.ref === worldRef.ref && row.status === 'completed')
  const worldReviewRequestId = world?.requestId
  return { writerPresentationMode, world, worldReviewRequestId }
}

export function writerPresentationForReview({ config, writerPresentationMode, rule, projected, onWriterPresentation, sender, world, presentation }) {
  let writerPresentation
  if (writerPresentationMode) {
    writerPresentation = isPresentationReview(config, rule) ? [] : onWriterPresentation?.({
      writer: sender, world, draft: projected.data?.draft, presentation
    }) ?? []
  }
  return writerPresentation
}

export function mergeDraftReviewIssues(draft, verdicts) {
  return mergeVerdicts(verdicts, { quoteText: draft, requireQuote: true, expectedCount: 2 })
}

export function isAdjudicationHandoff(member, id, config) {
  const handoff = member.communication?.handoffs?.find(rule => rule.id === id)
  return handoffHasRole(handoff ?? { id }, 'adjudicate', config)
}

export function matchesWorldReviewFile(config, world, file, worldExecutionId) {
  return !(!requestHasRole(config, world, 'adjudicate') || world.status !== 'running' || world.targetExecutionId !== worldExecutionId ||
      !requestHasRole(config, file, 'file') || file.status !== 'completed' || file.from !== world.to)
}
