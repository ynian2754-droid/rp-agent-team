import { chronicleSubmitSchema, declarationFor, directDraftSubmitSchema, memberOption, memberPhase, renderExtensionText } from '../../../shared/extensions/lived-history.mjs'
import { compileSubmitParameters } from '../../../shared/value-schema.mjs'
import { writerPresentationParameter, writerUsesPresentation } from './lived-history-publication.mjs'
import { worldStartParameters, worldSubmitParameters } from './lived-history-world.mjs'
import { normalizeSimulationSubmission, simulationParameters } from './lived-history-simulation.mjs'

export function submitTool({ config, member, simulation, submissionParameters, simulationSubmitParameters, scopedReview, chronicle,
  directDraftReview: directReview, writerPresentationReview, submitInternal, requiredSummary }) {
  if (!simulation && !scopedReview && !chronicle) return undefined
  const declaration = declarationFor(config)
  const { tool, review } = declaration.texts
  const directDraftReview = scopedReview === 'draft' && (directReview ?? memberOption(member, 'directDraftReview'))
  const reviewPresentation = directDraftReview && memberOption(member, 'reviewPresentation') && !writerPresentationReview
  const passageChoices = reviewPresentation && memberOption(member, 'passageChoices')
  const typedSimulation = simulation && (simulationSubmitParameters || memberOption(member, 'typedSimulation'))
  const presentationFields = submissionParameters?.presentation?.items?.properties
  // Some legacy review requests carry writer proofs even when the target supports reviewer proofs.
  const preparedReview = Boolean(presentationFields) === Boolean(reviewPresentation) &&
    (!reviewPresentation || Boolean(presentationFields.passages) === Boolean(passageChoices))
    ? submissionParameters : undefined
  return {
    description: directDraftReview ? renderExtensionText(tool.directReviewLead, {
      suffix: passageChoices ? tool.directReviewPassages : reviewPresentation ? tool.directReviewExcerpts : tool.directReviewVerdict
    }) : simulation ? tool.simulationSubmit : scopedReview ? tool.scopedReviewSubmit : tool.chronicleSubmit,
    parameters: directDraftReview ? preparedReview ?? compileSubmitParameters(directDraftSubmitSchema(reviewPresentation, passageChoices))
      : simulationSubmitParameters ?? submissionParameters ?? (typedSimulation ? simulationParameters([], declaration)
        : chronicle && memberPhase(member) === 'chronicleProvenance' ? compileSubmitParameters(chronicleSubmitSchema(declaration)) : undefined),
    execute: directDraftReview
      ? ({ pass, issues, presentation, ...batch }, exec) => submitInternal({ ...batch, summary: pass ? review.passSummary : review.issuesSummary, data: { pass, issues },
        ...(reviewPresentation ? { presentation } : {}) }, exec)
      : (args, exec) => submitInternal({ ...args, summary: requiredSummary(args.summary),
        ...(typedSimulation ? { data: normalizeSimulationSubmission(args.data, declaration) } : {}) }, exec)
  }
}

export function registerTurnTools({ config, register, output, member, simulation, scopedReview, chronicle, singleGroup, worldStart, worldSubmit,
  worldResultFields, requiredSummary }) {
  if (simulation || scopedReview || chronicle) return true
  const declaration = declarationFor(config)
  const { tool } = declaration.texts
  if (singleGroup) {
    register({
      name: 'rp_team_clerk_single_group',
      description: tool.singleGroup,
      parameters: { summary: { type: 'string', required: true }, selection: { type: 'json', required: true } },
      output, execute: singleGroup
    })
    return true
  }
  const preparedWorld = memberOption(member, 'preparedWorldClose')
  if (worldStart) register({
    name: 'rp_team_world_start',
    description: tool.worldStart,
    parameters: memberOption(member, 'focused')
      ? {
        ...worldStartParameters(declaration, memberOption(member, 'sceneCues')),
        ...(preparedWorld ? { background: { type: 'object', additionalProperties: false, properties: {
          events: { type: 'json', description: tool.backgroundEvents },
          worldPatch: { type: 'json', description: tool.backgroundPatch }
        } } } : {})
      } : {
      summary: { type: 'string', required: true }, stimuli: { type: 'json', required: true }, file: { type: 'json' },
      settingsLog: { type: 'json' }
    }, output, execute: worldStart
  })
  if (worldSubmit) register({
    name: 'rp_team_world_submit',
    description: tool.worldSubmit,
    parameters: worldSubmitParameters({ preparedWorld, requiredDataFields: worldResultFields, texts: declaration.texts }),
    output, execute: (args, exec) => worldSubmit({ ...args, summary: requiredSummary(args.summary) }, exec)
  })
  return false
}

export function requestPresentationParameter(member, config) {
  return writerUsesPresentation(config, member) ? { presentation: writerPresentationParameter(declarationFor(config)) } : {}
}

const leanWriterTools = ['rp_team_publish', 'rp_team_request', 'rp_team_send', 'rp_team_read_state', 'rp_team_state_version', 'rp_team_write_state',
  'rp_team_read_context', 'rp_team_search_context', 'rp_team_memory_search']
const leanWorldTurnTools = ['rp_team_world_start', 'rp_team_world_submit', 'rp_team_read_state', 'rp_team_state_version', 'rp_team_read_context', 'rp_team_search_context',
  'rp_team_memory_search']

/** The tools a lean member is offered, or undefined for the full set. A writer keeps file reading only when the turn has files. */
export function offeredTools(agent, { worldTurn, attachments } = {}) {
  if (!memberOption(agent, 'lean')) return undefined
  const role = agent.execution.extension.role
  if (role === 'writer') return new Set(attachments ? [...leanWriterTools, 'rp_team_read_attachment'] : leanWriterTools)
  if (role === 'adjudicator' && worldTurn) return new Set(leanWorldTurnTools)
}
