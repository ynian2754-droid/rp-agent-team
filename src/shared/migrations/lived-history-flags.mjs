// Wire defaults from the 0.7.19 extension protocol. The preset migration owns these legacy literals.
const paths = {
  world: '/canon/world',
  events: '/canon/events',
  hidden: '/canon/hidden',
  situations: '/situations',
  selves: '/selves',
  memories: '/memories',
  practices: '/practices',
  readings: '/readings',
  storyNotes: '/story/notes',
  direction: '/story/direction',
  packs: '/story/packs',
  settingsLog: '/story/settings-log'
}

const vocab = {
  perception: {
    firsthand: '亲历',
    witnessed: '目击',
    hearsay: '听说',
    perceptible: '可察觉',
    unknown: '不知'
  },
  shown: {
    presented: '已呈现',
    trace: '仅痕迹',
    unshown: '未呈现',
    pending: '待呈现'
  },
  eventSource: {
    user: '用户',
    adjudication: '裁定',
    userSpecified: '用户指定',
    offstage: '幕外',
    reveal: '揭示',
    supplement: '补充',
    retroactive: '找补',
    correction: '更正',
    transcript: '正文',
    overreach: '正文越权',
    summary: '摘要',
    opening: '开卷'
  },
  eventWeight: {
    ordinary: '寻常',
    important: '要紧',
    turning: '转折'
  },
  hiddenStatus: {
    hidden: '隐'
  },
  worldMode: {
    adjudicate: '裁定',
    opening: '开卷'
  },
  player: {
    placeholder: '你',
    label: '用户角色'
  },
  fileMode: {
    simulate: '推演',
    dossier: '建档',
    offstage: '幕外',
    relay: '接力'
  },
  stimulusTiming: {
    now: '现在',
    later: '稍后'
  },
  fixedRef: {
    scene: '此刻场面',
    situation: '处境'
  },
  issueKind: {
    playerControl: '替用户角色写',
    missingGround: '依据不在材料包',
    departureGrounds: '背离缺依据',
    ungroundedFact: '未确立的事'
  },
  marker: {
    opening: '【开卷】'
  }
}

const texts = {
  guidance: {
    materialSelection: 'Submit the material-selection sheet from your instructions. The host supplies all packet fields from authorized originals.',
    focusContext: 'Use the current adjudication packet first. When a missing fact can change this beat, read only the necessary excerpt from an authorized source with rp_team_read_context or rp_team_search_context. Do not infer access to anything else.',
    directDraftReview: 'Use only the current draft, adjudication and supplied evidence. Submit one verdict using rp_team_submit_internal({ {fields} }). The host ends the activation on an accepted verdict.',
    scopedReview: 'The host prepared the complete material for this review. Use only the current request and its attached evidence. Submit one verdict using rp_team_submit_internal({ summary, data: { pass, issues } }). The host ends the activation on an accepted verdict.',
    focusedWorld: 'Start with rp_team_world_start and finish with rp_team_world_submit. They validate against the authorized state definitions. {fileLabel} returns its ref; use {"$ref":"{fileRef}","pointer":"/groups"} (your actual ref) to forward its groups. Additional source tools read only the configured character_card, worldbook or recent_history projections. Use existing state and memory tools only for a concrete missing fact or current version.',
    simulation: 'Submit the complete simulation once with rp_team_submit_internal({ summary, data: { beats, stateOps } }). The host checks and stages stateOps and supplies each beat’s wrote field. Use only the assigned material packet. There are no direct state or collaboration tools in this activation.',
    chronicle: 'Use the prepared chronicle_material and submit once using rp_team_submit_internal({ summary, data: { state, events } }). The host validates and stages the batch. The accepted submission ends the activation.',
    singleGroup: 'The host prepared material_selection for the sole actor. Select evidence and immediately call rp_team_clerk_single_group once. The host handles simulation, retries, configured review and the final handoff.',
    writer: 'rp_team_publish({ body }) publishes the turn. rp_team_request({ to, handoffId, summary, data }) waits and returns the target’s { ref, summary, data }; rp_team_send takes the same arguments and does not wait. Handoffs: {handoffs}. To pass on a result you received, write {"$ref":"<its ref>"} in data instead of copying it. State paths read namespace:path; the state tools take { namespace, path }. rp_team_read_state reads: {readable}. rp_team_write_state writes: {writable}; take expectedVersion from rp_team_state_version first. rp_team_read_context({ source, path }) and rp_team_search_context({ source, query }) read only the context categories listed above. rp_team_memory_search({ collectionId, query }) searches the records you may read: {collections}.'
  },
  tool: {
    directReviewLead: 'Submit the verdict for this draft{suffix}.',
    directReviewPassages: ' and the numbers of its ledger evidence passages',
    directReviewExcerpts: ' and its ledger presentation excerpts',
    directReviewVerdict: ' with pass and issues',
    simulationSubmit: 'Submit complete beats and stateOps together. Accepted output stages all valid changes and ends this activation.',
    scopedReviewSubmit: 'Submit the verdict for this exact handoff with data {pass, issues}.',
    chronicleSubmit: 'Submit the chronicle batch once with data {state, events}. The host validates and stages it atomically.',
    singleGroup: 'Select evidence for the sole eligible actor once. The host requests their simulation, runs the configured review and retry, then returns the accepted result to world.',
    worldStart: 'Append verbatim-derived user stimuli once. Supply file to start the clerk immediately; omit file only for an adjudication without simulation. Pass an optional independent settings log update separately.',
    backgroundEvents: 'Ordered {key, record} entries for wall-clock or offstage facts already certain without actor results.',
    backgroundPatch: 'Changed clocks, agendas, or offstage_until already certain without actor results.',
    worldSubmit: 'Validate and submit the adjudication and its ordered events, hidden records and state writes atomically. Accepted submission ends this activation.',
    worldPatch: 'Changed now fields and situations by name, plus changed clocks, agendas, ties, or offstage_until. Omit unchanged and prepared fields.',
    worldStartSummary: 'Briefly identify this beat.',
    stimulusContent: 'A verbatim passage from the current user input.',
    fileFirst: 'The name of the person who must act first. Omit if unspecified.',
    sceneCues: 'Currently observable details that could change each character’s response, also when an outcome is not known. List only characters who can perceive them.',
    simulationDeparts: 'A real departure as one sentence. Omit when absent.',
    writerPresentation: 'Optional event coverage from presentationCandidates. Use one to three short exact quotes from the draft per event.',
    chronicleSourceId: 'For a transcript, the id of the published passage supplied by the host.',
    chronicleQuote: 'For a transcript, a verbatim passage. It becomes the event content.',
    chronicleContent: 'Only a summary writes its own content. A transcript uses quote.'
  },
  review: {
    passSummary: '核验通过',
    issuesSummary: '核验发现问题',
    playerControlNote: '回执把用户角色列成了推演行动者。',
    missingGroundNote: '依据 {ref} 不在 {who} 的授权材料里。',
    departureGroundsNote: '背离需要来自至少两个时期的在先记录，本轮刺激不能充作先例。',
    simulationCorrection: '{notes} 只改 grounds 和依赖无效依据的部分，使用该人物材料包中的 ground_refs。',
    recoverRevision: '宿主已补交刚才的正文，核验要求修改。仅按下列问题修一次，直接用 rp_team_publish 的 body 提交修订稿。\n{issues}',
    recoverUnanswered: '宿主补交了刚才的正文，但正文核验未返回。按预设用 rp_team_publish 的 body 提交刚才的原稿。',
    recoveryReceipt: '正文核验回执'
  },
  worldError: {
    playerMismatch: 'The host fills file.player with {player}. Omit player or use exactly that name; the user role is never one of the card characters.',
    openingWithWorld: 'The world record already has people present, so this turn is not an opening. Send mode {adjudicate} for a beat with consequences, or write a light reply without the world. Use {marker} only when the author asks for a new opening.',
    needStimuliAndFile: 'Provide a stimuli array and a file object when dispatching the clerk',
    hostFileFields: 'The host supplies file.mode and file.stimulus',
    stimulusRequired: 'Provide at least one stimulus when omitting file',
    stimulusOrder: 'List distinct nonempty verbatim input passages in their original order as stimuli',
    stimulusSource: 'Each stimulus needs a user event record, with source {user}',
    backgroundShape: 'Background accepts only events and worldPatch',
    backgroundEvent: 'Give each independent background event a unique key and source {offstage} or {supplement}',
    patchFields: 'worldPatch accepts only {fields}',
    patchObject: 'worldPatch.{key} must be an object',
    patchNowFields: 'worldPatch.now accepts only storyTime, place, present, doing',
    patchEmptyKey: 'worldPatch.{key} requires nonempty keys',
    resultData: 'Provide the world handoff result in data',
    resultArrays: 'Events, hidden records and state changes must be arrays',
    patchRequiresStart: 'Use the start tool before submitting a worldPatch',
    resultEvent: 'events[{index}] needs an adjudicated event record. Use the start tool for the current input.',
    localKey: 'events[{index}] needs a unique nonempty local key',
    statePath: 'State changes must be under {world}, {situations}, or {settingsLog}',
    establishedRef: 'established[{index}].event must reference an active event ID or an exact prepared or submitted key.{availableKeys}',
    availableKeys: ' Available keys: {keys}.',
    collectionMissing: 'No configured {id} collection is available',
    collectionUninitialized: 'The {id} collection must be initialized',
    collectionDuplicate: 'Duplicate {id} record in this batch',
    stateVersion: 'Provide a value and the version read for {path}',
    unknownLocalKey: 'Use a previously declared local event key in $event',
    stateAuthority: 'World adjudication requires state authority'
  },
  pack: {
    practiceNote: '这是你过去在类似处境里实际做过的事，不是你必须做的事；习惯的力量来自省力，不来自正确。',
    firstDossier: '写下你的第一版自述',
    noSelf: '此人尚无自述'
  },
  packError: {
    missingPacket: 'An active material-selection packet is required',
    unknownSlot: 'Select material for slot 1 or 2',
    invalidGroup: 'Select a nonempty group of distinct characters in the world request, excluding the player',
    changedGroup: 'Keep the same group in each slot for this activation',
    foreignEvidence: 'Select evidence only for people in this group',
    repeatUnknown: 'Repeat must identify a previous material request to this same slot',
    repeatGroup: 'A repeat cannot change the group',
    repeatMode: 'A repeat may only override its mode for a relay',
    invalidIndices: 'Supply existing zero-based {title} indices',
    relaySelection: 'Select relay actions using a previous peer result ref and speakers',
    relayPeer: 'Relay ref must name a completed material handoff to the other slot',
    relaySpeaker: 'Select a speaker from the peer result',
    evidenceShape: 'Each person needs an evidence object'
  },
  clerk: {
    defaultSummary: '调卷交回本拍材料',
    reviewSummary: '核验本组实际材料与回执',
    retryFailed: '推演重试失败',
    reviewTimeout: '核验超时',
    redoFailed: '核验要求重推，重推失败',
    redoReviewTimeout: '重推核验超时',
    redoRejected: '重推未通过核验',
    reviewPassed: '已通过核验'
  },
  clerkError: {
    invalidGroup: 'Use the single-group tool only when all present characters share one group without relay. Use the normal handoffs for multiple groups.',
    missingSimulation: 'The first simulation handoff is required',
    alreadyDispatched: 'The single-group tool must be used before any simulation dispatch for this activation'
  },
  error: {
    invalidGroundChoice: '依据选项 {ref} 不在 {who} 的 ground_choices 中。请选择该人物自己的编号。',
    materialSelectionMissing: 'This activation does not own a material selection',
    materialSlotMismatch: 'Material slot does not match its target',
    materialGroupsOverlap: 'Parallel material packs must have disjoint groups',
    draftLaneMismatch: 'Both draft-review lanes must receive the same original draft and world result',
    worldStartAuthority: 'Start the adjudication handoff once per activation with state authority',
    worldSubmitAuthority: 'World batch requires state authority and an active terminal submission',
    clerkTerminalCall: 'The clerk pipeline requires one active terminal tool call',
    noSimulationWrites: 'No accepted simulation writes for this handoff',
    simulationInactive: 'This simulation is no longer accepting a result',
    simulationWriteAuthority: 'This member has no state-write authority',
    chronicleWriteAuthority: 'Chronicle batch requires state authority and an active terminal submission',
    reviewIncomplete: '正文未取得两路核验回执，请按正文核验失败流程处理。',
    draftRejected: '正式稿仍包含核验指出的原句。请先修正这些原句再发布。',
    reviewRequired: '世事已经回传，这一拍的正文要先用 rp_team_request 送 {handoffId}，不能直接发布。核验回传 pass 为 false，或核验出错、超时之后，才用 rp_team_publish。',
    publishGuard: '正文里有不能发布的写法：{hits}。只改这几处，其余一字不动，用 rp_team_publish 重发一次。',
    registerUserStimulus: 'Register current user stimuli through rp_team_world_start',
    invalidLegacyPhase: 'Invalid Lived History execution phase'
  },
  simulationError: {
    invalidDeparts: 'departs must describe one departure as a string, or be omitted',
    incompleteSubmission: 'Submit data with beats and stateOps arrays for the assigned group',
    unassignedBeat: 'Each beat must belong to a distinct assigned person other than the player',
    unassignedWrite: 'stateOps[{index}] may write only assigned people other than the player',
    invalidStateOperation: 'stateOps[{index}] must name one supported record or field and provide its value'
  },
  reviewError: {
    packBeatMismatch: 'Each simulation review pack needs the corresponding array of beats',
    missingVerdict: 'Review must return pass and issues',
    verdictConsistency: 'Review pass must be true exactly when issues is empty',
    draftQuote: 'Quote the exact words from the reviewed draft for each issue'
  },
  presentationError: {
    missingPassageList: 'Return presentation as an array alongside pass and issues',
    outcomeNotUnique: 'Each presentation event must uniquely identify one supplied review_outcomes row',
    quoteNotVerbatim: 'Every presentation quote must be an exact passage from the current draft',
    noNumberedPassages: 'This review has no numbered draft passages',
    passageOutcomeNotUnique: 'Each presentation event must uniquely identify a supplied review_outcomes row',
    invalidPassageNumber: 'Use only distinct passage numbers from this draft’s review_passages'
  },
  chronicleError: {
    invalidSubmission: 'Submit data with a state object and an events array',
    tooManyEvents: 'Submit at most eight event operations',
    summaryFields: 'State may contain only practices, readings and storyNotes',
    clockList: 'state.storyNotes.clocks_near must be an array of strings',
    invalidRecord: 'events[{index}].record must be a presented transcript or summary with host-managed identity and activity',
    transcriptQuote: 'events[{index}] must cite sourceId and quote an exact passage from its published assistant text',
    transcriptSource: 'events[{index}].sourceId must name the published passage it quotes, one of {ids}',
    transcriptElsewhere: 'events[{index}].quote is in {found}, so its sourceId must be {found}',
    transcriptVerbatim: 'events[{index}].quote is not an exact passage of {sourceId}: {difference}. Copy the passage character for character, or quote a shorter passage that stops before the difference',
    unreadableEvents: 'No readable events collection is available',
    unknownOperation: 'events[{index}] must be add, shown, or archive',
    invalidKey: 'events[{index}] needs a unique nonempty key',
    invalidStatus: 'events[{index}] needs one presented/trace status for an event',
    repeatedArchive: 'events[{index}] repeats an archive',
    eventsUnavailable: 'The events collection is unavailable',
    inactiveEvent: 'Use the ID of an active event from this activation',
    invalidSummary: 'A summary needs distinct active event IDs and at most 200 characters',
    nonSummaryCovers: 'Only summaries may cover earlier events',
    duplicateTranscript: 'This exact transcript is already in the event ledger; reuse its existing ID',
    archiveConditions: 'Archive only a presented non-turning event covered by an active summary',
    inaccessibleChanges: 'Provide accessible named changes for {kind}',
    invalidChange: 'Invalid {kind} change for {key}',
    unknownLocalKey: 'Use a declared local event key in $event'
  }
}

export const livedHistoryDefaults = { version: 1, namespace: 'shared', paths, vocab, texts }

/** Keys added after declaration version 1. Older declarations may omit them and receive these defaults. */
export const livedHistoryAddedKeys = {
  vocab: { worldMode: ['opening'], player: ['placeholder', 'label'] },
  texts: {
    worldError: ['playerMismatch', 'openingWithWorld'], guidance: ['writer'], error: ['reviewRequired', 'publishGuard'],
    chronicleError: ['transcriptSource', 'transcriptElsewhere', 'transcriptVerbatim']
  }
}

export const legacyRoutes = {
  adjudicate: 'ask-world',
  file: 'ask-file',
  simulate: ['ask-sim-1', 'ask-sim-2'],
  simulationReview: 'check-sim',
  draftReview: { fact: 'check-draft', presentation: 'check-draft-presentation' }
}
export const legacySimulatorSlots = ['sim-1', 'sim-2']
export const legacyCollectionIds = { events: 'events', hidden: 'hidden' }

/** Convert only known legacy capabilities in an otherwise normalized configuration. */
export function migrateLivedHistoryFlags(config, mapping, invalid) {
  const modes = config.agents.some(agent => agent.communication.handoffs?.some(rule => rule.simulation || rule.materialPack))
  const legacy = config.agents.some(({ execution }) => execution.livedHistoryPhase || Object.keys(mapping).some(key => execution[key]))
  const boundOptions = (config.authorParameters ?? []).flatMap(parameter => parameter.bindings.flatMap(({ target }) => {
    const prefix = '/execution/'
    const flag = target.kind === 'agent' && target.path.startsWith(prefix) && target.path.slice(prefix.length)
    return flag && Object.hasOwn(mapping, flag) ? [{ target, mapping: mapping[flag] }] : []
  }))
  if (!legacy && !modes && !boundOptions.length) return config
  if (config.extensions !== undefined || config.agents.some(agent => agent.execution.extension ||
    agent.communication.handoffs?.some(rule => rule.extensionRole))) {
    throw invalid('extensions.livedHistory cannot combine legacy flags with explicit extension declarations')
  }

  const byId = new Map(config.agents.map(agent => [agent.id, agent]))
  const role = agent => agent.execution.extension?.role
  const assign = (agent, extensionRole) => {
    if (!agent.execution.extension) agent.execution.extension = { id: 'livedHistory', role: extensionRole, options: {} }
    return agent.execution.extension.options
  }
  for (const agent of config.agents) {
    const phase = agent.execution.livedHistoryPhase
    delete agent.execution.livedHistoryPhase
    if (phase === 'world') assign(agent, 'adjudicator')
    if (phase === 'chronicle') assign(agent, 'chronicler').legacyChronicle = true
    if (phase === 'chronicleProvenance') assign(agent, 'chronicler').chronicleProvenance = true
    for (const [key, [extensionRole, option]] of Object.entries(mapping)) {
      if (agent.execution[key]) assign(agent, extensionRole)[option] = true
      delete agent.execution[key]
    }
    if (role(agent) === 'adjudicator' && phase !== 'world') agent.execution.extension.options.worldFacts = false
  }
  for (const { target, mapping: [extensionRole, option] } of boundOptions) {
    const agent = byId.get(target.agentId)
    if (!role(agent) && extensionRole === 'adjudicator') assign(agent, extensionRole).worldFacts = false
    const options = assign(agent, extensionRole)
    options[option] ??= false
    target.path = `/execution/extension/options/${option}`
  }

  for (const agent of config.agents) {
    for (const rule of agent.communication.handoffs ?? []) {
      const target = byId.get(rule.to)
      if (rule.id === 'ask-world' && rule.mode === 'await' && (role(agent) === 'writer' || role(target) === 'adjudicator')) {
        if (role(target) === undefined) assign(target, 'adjudicator').worldFacts = false
        assign(agent, 'writer')
        if (role(agent) === 'writer' && role(target) === 'adjudicator') rule.extensionRole = 'adjudicate'
      }
    }
  }
  for (const agent of config.agents) {
    for (const rule of agent.communication.handoffs ?? []) {
      const target = byId.get(rule.to)
      const { simulation, materialPack } = rule
      delete rule.simulation
      delete rule.materialPack
      if (simulation || materialPack) {
        assign(agent, 'clerk')
        const options = assign(target, 'simulator')
        const slot = legacySimulatorSlots.indexOf(target.id) + 1
        if (slot) options.slot = slot
        rule.extensionRole = 'simulate'
        if (!materialPack) rule.extensionMode = 'submitOnly'
        if (!simulation) rule.extensionMode = 'materialOnly'
      } else if (role(agent) === 'adjudicator' && rule.id === 'ask-file' && rule.mode === 'await') {
        assign(target, 'clerk')
        if (role(target) === 'clerk') rule.extensionRole = 'file'
      }
    }
  }
  for (const agent of config.agents) {
    const handoffs = agent.communication.handoffs ?? []
    for (const rule of handoffs) {
      const target = byId.get(rule.to)
      if (role(agent) === 'clerk' && rule.id === 'check-sim' && rule.compactReview === 'simulation' && rule.scopedReview) {
        assign(target, 'reviewer')
        if (role(target) === 'reviewer') rule.extensionRole = 'simulationReview'
      }
      if (role(agent) === 'writer' && ['check-draft', 'check-draft-presentation'].includes(rule.id) &&
        rule.compactReview === 'draft' && rule.scopedReview) {
        assign(target, 'reviewer')
        if (role(target) === 'reviewer') rule.extensionRole = 'draftReview'
      }
    }
    if (role(agent) === 'writer' && !handoffs.some(rule => rule.extensionRole === 'adjudicate')) {
      agent.execution.extension.options.legacyWithoutAdjudication = true
    }
  }

  // Old teams could use only part of the extension without declaring unrelated state.
  const namespace = livedHistoryDefaults.namespace
  const compatiblePaths = Object.fromEntries(Object.entries(paths).filter(([key, path]) =>
    config.state.definitions.some(definition => definition.namespace === namespace && definition.path === path) &&
    (!['events', 'hidden'].includes(key) || config.memory?.collections?.some(collection => collection.namespace === namespace && collection.path === path))))
  config.extensions = { livedHistory: { ...livedHistoryDefaults, paths: compatiblePaths } }
  return config
}
