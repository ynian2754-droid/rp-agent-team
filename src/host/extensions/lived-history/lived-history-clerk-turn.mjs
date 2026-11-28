import { executeHandoffRedo } from '../../handoff-redo.mjs'
import { declarationFor, handoffHasRole, handoffMode, legacyHandoffId, reviewTransport, scopedReviewTransport, simulationSlot } from '../../../shared/extensions/lived-history.mjs'
import { teamError } from '../../../shared/schema.mjs'

/** Run the existing handoffs without asking the model to repackage a single group's results. */
export async function finishSingleGroupClerk({
  source, member, config, args, request, latestSimulation, acceptSimulation, submit
}) {
  const { clerk, clerkError } = declarationFor(config).texts
  const selection = args.selection
  if (!source || !Array.isArray(selection?.group) || selection.slot !== 1 ||
      selection.repeat !== undefined || selection.mode !== undefined ||
      (selection.relay !== undefined && (!Array.isArray(selection.relay) || selection.relay.length !== 0)) ||
      selection.check_issues !== undefined ||
      !selection.group.length || new Set(selection.group).size !== selection.group.length ||
      selection.group.length !== source.present.length || !selection.group.every(person => source.present.includes(person))) {
    throw teamError('RP_TEAM_MATERIAL_PACK_INVALID', clerkError.invalidGroup)
  }
  const simulation = member.communication.handoffs?.find(rule =>
    handoffHasRole(rule, 'simulate', config) && (config
      ? simulationSlot(config.agents.find(agent => agent.id === rule.to)) === 1
      : rule.id === legacyHandoffId('simulate', 1)) && handoffMode(rule, 'simulation') && handoffMode(rule, 'materialPack') && rule.terminal && rule.mode === 'await')
  const review = member.communication.handoffs?.find(rule =>
    handoffHasRole(rule, 'simulationReview', config) && reviewTransport(rule) === 'simulation' && scopedReviewTransport(rule) && rule.terminal && rule.mode === 'await')
  if (!simulation) throw teamError('RP_TEAM_MATERIAL_PACK_INVALID', clerkError.missingSimulation)
  if (latestSimulation()) {
    throw teamError('RP_TEAM_MATERIAL_PACK_INVALID', clerkError.alreadyDispatched)
  }

  const choices = selection.group
  const summary = typeof args.summary === 'string' && args.summary.trim() || clerk.defaultSummary
  const simulate = async data => {
    const previous = latestSimulation()
    try {
      const result = await request({ to: simulation.to, handoffId: simulation.id, summary, data })
      return { ref: result.ref }
    } catch (error) {
      const failed = latestSimulation()
      // Input validation and cancellation did not produce a failed simulation to retry.
      if (!failed || failed.ref === previous?.ref || failed.status !== 'failed') throw error
      return { ref: failed.ref, failed: true }
    }
  }
  const empty = checkStatus => submit({ summary, data: {
    groups: [], relays: 0, untreated: choices, ...(checkStatus ? { check: checkStatus } : {})
  } })

  const outcome = await executeHandoffRedo({
    policy: { retryFailed: 1, review: review?.id, maxRedo: 1, issuesField: 'check_issues', reviewRequest: {
      packs: [{ $ref: '$self', side: 'request' }], beats: [{ $ref: '$self', pointer: '/beats' }]
    } },
    data: selection, attempt: simulate, retryAfterReview: false,
    repeat: (_data, turn, issues, issuesField) => ({ slot: 1, repeat: turn.ref,
      ...(issues === undefined ? {} : { [issuesField]: issues }) }),
    review: review ? async data => {
      const verdict = await request({ to: review.to, handoffId: review.id, summary: clerk.reviewSummary, data })
      return verdict.data ? verdict : undefined
    } : undefined
  })
  if (outcome.status === 'target-failed') return empty(outcome.redos ? clerk.redoFailed : review ? clerk.retryFailed : undefined)
  if (outcome.status === 'review-failed') {
    if (outcome.error && outcome.error.code !== 'RP_TEAM_HANDOFF_TIMEOUT') throw outcome.error
    return empty(outcome.redos ? clerk.redoReviewTimeout : clerk.reviewTimeout)
  }
  if (outcome.status === 'review-rejected') return empty(clerk.redoRejected)
  const turn = outcome.attempt

  const accepted = await acceptSimulation({ ref: turn.ref })
  return submit({ summary, data: {
    groups: [{ slot: 1, people: choices, beats: { $ref: turn.ref, pointer: '/beats' } }],
    relays: 0, untreated: [], ...(review ? { check: clerk.reviewPassed } : {})
  } }, accepted)
}
