import { declarationFor, renderExtensionText, simulationSubmitSchema } from '../../../shared/extensions/lived-history.mjs'
import { compileSubmitParameters } from '../../../shared/value-schema.mjs'
import { teamError } from '../../../shared/schema.mjs'
import { compileNativeCitationEnum } from '../../citations.mjs'
import { versionForPath } from '../../state-store.mjs'

const wholeSelfFields = new Set(['account', 'last'])
const keyedSelfFields = new Set(['commitments', 'toward', 'carrying', 'wants'])
const isKey = value => typeof value === 'string' && value.trim().length > 0 && !/^\d+$/u.test(value)
export const typedSimulationParameters = simulationParameters()

export function simulationParameters(groundChoices = [], declaration = declarationFor(),
  parameters = compileSubmitParameters(simulationSubmitSchema(declaration)), field = '/beats/*/grounds/*/ref') {
  return compileNativeCitationEnum(parameters, field, groundChoices)
}

export function normalizeSimulationSubmission(data, declaration = declarationFor()) {
  return { ...data, beats: data.beats.map(beat => {
    const { departs, ...fields } = beat
    if (departs === undefined || departs === null || (Array.isArray(departs) && departs.length === 0)) return fields
    if (typeof departs !== 'string') {
      throw teamError('RP_TEAM_SIMULATION_INVALID', declaration.texts.simulationError.invalidDeparts)
    }
    return beat
  }) }
}

export function simulationTargets(pack, { beats, stateOps } = {}, versions, declaration = declarationFor()) {
  const { namespace, paths, texts: { simulationError } } = declaration
  if (!Array.isArray(pack?.group) || !Array.isArray(beats) || !Array.isArray(stateOps)) {
    throw teamError('RP_TEAM_SIMULATION_INVALID', simulationError.incompleteSubmission)
  }
  const group = new Set(pack.group.filter(person => person !== pack.player))
  const acted = new Set()
  for (const beat of beats) {
    if (!group.has(beat?.who) || acted.has(beat.who)) {
      throw teamError('RP_TEAM_SIMULATION_FORBIDDEN', simulationError.unassignedBeat)
    }
    acted.add(beat.who)
  }
  return stateOps.map((operation, index) => {
    const { person, area, path, value } = operation ?? {}
    if (!group.has(person)) {
      throw teamError('RP_TEAM_SIMULATION_FORBIDDEN', renderExtensionText(simulationError.unassignedWrite, { index }))
    }
    if (!Array.isArray(path) || !path.every(isKey) || !validField(area, path, value)) {
      throw teamError('RP_TEAM_SIMULATION_INVALID', renderExtensionText(simulationError.invalidStateOperation, { index }))
    }
    const pointer = paths[area] + '/' + [person, ...path].map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')
    return { namespace, person, path: pointer, value, expectedVersion: versionForPath(versions, namespace, pointer) }
  })
}

function validField(area, path, value) {
  if (area === 'memories' && path.length === 2 && path[1] === 'archived') return value === true
  if (!value || Array.isArray(value) || typeof value !== 'object') return false
  if (area === 'memories') return path.length === 1
  if (area !== 'selves') return false
  return (wholeSelfFields.has(path[0]) && path.length === 1) ||
    (keyedSelfFields.has(path[0]) && path.length === 2)
}
