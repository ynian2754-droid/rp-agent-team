import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stateChoices, stateKey, stableContent, conditionNode, conditionBufferKey, comparePresets, previewIsStale,
  stateEditRequest, removedChildKey, effectivePromptPreviews, previewHandoffChoices, previewHandoffSample, previewMemberMaterials } from '../src/client/author-model.js'
import { createDraftState, editConfig, editMember, markSaved, removeKnowledgeScopeDraft, removeMemoryCollectionDraft,
  removeMemberDraft, replaceDraft, sectionForField } from '../src/client/draft-state.js'
import { createKeyedStore } from '../src/client/keyed-store.js'
import { createClientApi } from '../src/client/api.js'
import { createAgent, defaultTeamConfig, examplePresets, normalizeTeamConfig, exportPreset, parsePreset } from '../src/shared/schema.mjs'
import { authoringExamples } from '../src/shared/author-examples.mjs'
import { removeAgent, setBatchSubmitField } from '../src/client/editor-model.js'
import { applyDefinitionForms, definitionForms, statePath } from '../src/client/state-editor-model.js'
import { memberIssues } from '../src/client/summaries.js'

test('nested state fields keep escaped identity and selectable ACL addresses', () => {
 const choices=stateChoices([{namespace:'shared',path:'/body',type:'object',valueSchema:{type:'object',properties:{'pulse/rate':{type:'number'},'~secret':{type:'string'}}}}])
 assert.deepEqual(choices.map(x=>x.path),['/body','/body/pulse~1rate','/body/~0secret'])
 assert.equal(new Set(choices.map(stateKey)).size,3)
})
test('condition groups preserve typed values; preview invalidates on inputs, sources and draft', () => {
 const leaf={op:'compare',namespace:'shared',path:'/pulse',operator:'gt',value:12}
 assert.deepEqual(conditionNode('all',leaf),{op:'all',conditions:[leaf]})
 assert.deepEqual(conditionNode('any',conditionNode('all',leaf)),{op:'any',conditions:[leaf]})
 assert.deepEqual(conditionNode('leaf',conditionNode('not',conditionNode('all',leaf))),leaf)
 assert.equal(conditionBufferKey('chat/rule','chat/rule',leaf,'all'),'chat/rule/0')
 assert.equal(conditionBufferKey('chat/rule/0','chat/rule',conditionNode('all',leaf),'leaf'),'chat/rule')
 assert.equal(conditionBufferKey('chat/rule/1','chat/rule',conditionNode('all',leaf),'leaf'),null)
 assert.equal(conditionBufferKey('other/rule','chat/rule',leaf,'all'),'other/rule')
 const draft={id:'a'},preview={draftContent:stableContent(draft),sourceVersion:'a',inputText:'hey',manualAgentIds:['actor']}
 assert.equal(previewIsStale(preview,draft,'a','hey',['actor']),false)
 for(const args of [[{id:'b'},'a','hey',['actor']],[draft,'b','hey',['actor']],[draft,'a','new',['actor']],[draft,'a','hey',[]]]) assert.equal(previewIsStale(preview,...args),true)
})
test('state editing sends the captured revision/anchor and a unique operation once', async () => {
 const snapshot={conversationId:'c',revision:4,worldHash:'w',anchor:{sessionId:'s',eventSeq:9}}
 const request=stateEditRequest(snapshot,[{namespace:'shared',path:'/a',operation:'set',value:null}])
 assert.equal(request.expectedRevision,4);assert.deepEqual(request.anchor,snapshot.anchor)
 assert.notEqual(request.operationId,stateEditRequest(snapshot,[]).operationId)
 let calls=0
 const api=createClientApi({getConfig:async()=>({}),applyStateEdit:async p=>{calls++;assert.equal(p,request);return {ok:false,error:{code:'CONFLICT',message:'State changed'}}}})
 await assert.rejects(api.author('applyStateEdit',request),{code:'CONFLICT'})
 assert.equal(calls,1)
})
test('removing handoffs/triggers removes only the corresponding invalid draft markers', () => {
 const config=examplePresets()[0], id=config.agents[0].id
 let draft=createDraftState({config,revision:1})
 draft.invalid={[`${id}:handoff-one-name`]:true,[`${id}:handoff-two-name`]:true,[`${id}:typed-condition-0`]:true}
 draft=editMember(draft,id,{communication:{...config.agents[0].communication,handoffs:[{id:'two'}]}})
 assert.equal(draft.invalid[`${id}:handoff-one-name`],undefined)
 assert.equal(draft.invalid[`${id}:handoff-two-name`],true)
 draft=editMember(draft,id,{triggers:[{type:'always'}]})
 assert.equal(draft.invalid[`${id}:typed-condition-0`],undefined)
 assert.equal(sectionForField('typed-condition-0'),'trigger');assert.equal(sectionForField('handoff-x-name'),'communication')
 const issues=memberIssues(config.agents[0],config,undefined,[`${id}:typed-condition-0`,`${id}:handoff-x-name`])
 assert.deepEqual(issues.filter(item=>item.code==='invalidInput').map(item=>item.section),['trigger','communication'])
})
test('buffer cleanup is scoped to a conversation and informs mounted consumers', () => {
 const store=createKeyedStore(()=>null);store.update('a/value',{text:'draft'});store.update('b/value',{text:'keep'})
 let changes=0;store.subscribe('a/value',()=>changes++)
 store.removeWhere(key=>key.startsWith('a/'))
 assert.equal(store.get('a/value'),null);assert.equal(changes,1);assert.equal(store.get('b/value').text,'keep')
})
test('library differences include actual field changes with before/after values', () => {
 const config=examplePresets()[0], next=structuredClone(config)
 next.agents[0].context.sources=[]
 assert.deepEqual(comparePresets(config,next).map(x=>x.field),['context'])
 assert.equal(comparePresets(config,next)[0].before,config.agents[0].context)
})

test('removing a condition or schema field preserves unfinished sibling buffers at their new positions', () => {
 const store=createKeyedStore(()=>null)
 store.update('chat/condition/0',{text:'remove'});store.update('chat/condition/1/not',{text:'unfinished'})
 store.update('other/condition/1',{text:'keep'})
 store.remapKeys(key=>removedChildKey(key,'chat/condition',0))
 assert.equal(store.get('chat/condition/0/not').text,'unfinished')
 assert.equal(store.has('chat/condition/1/not'),false)
 assert.equal(store.get('other/condition/1').text,'keep')
 assert.equal(removedChildKey('chat/schema/field-2/enum','chat/schema',1,'field-'),'chat/schema/field-1/enum')
 assert.equal(removedChildKey('chat/schema/items/enum','chat/schema',1,'field-'),'chat/schema/items/enum')
})
test('handoff contracts preserve old V2 data and reject malformed rules; deletion follows typed targets', () => {
 const old=examplePresets()[0];assert.equal(Object.hasOwn(normalizeTeamConfig(old).agents[0].communication,'handoffs'),false)
 const next=authoringExamples()[0];assert.equal(next.agents[0].communication.handoffs[0].mode,'await');assert.equal(exportPreset(next).dependencies.minimumPluginVersion,'0.3.0')
 const rule=next.agents[0].communication.handoffs[0]
 for(const patch of [{mode:'unknown'},{timeoutMs:0},{responseSelectors:['bad']},{to:'missing'}]) {const invalid=structuredClone(next);Object.assign(invalid.agents[0].communication.handoffs[0],patch);assert.throws(()=>normalizeTeamConfig(invalid))}
 const duplicate=structuredClone(next);duplicate.agents[0].communication.handoffs.push(rule);assert.throws(()=>normalizeTeamConfig(duplicate),/Duplicate handoff/)
 const remaining=normalizeTeamConfig(removeAgent(next,'environment'));assert.equal(remaining.agents[0].communication.handoffs.length,0)
 // The references switch survives editing elsewhere in the team and raises the required plugin version.
 const forwarding=structuredClone(next);forwarding.agents[0].communication.handoffs[0].references=true
 const third=forwarding.agents.find(agent=>agent.id!==forwarding.agents[0].id&&agent.id!==rule.to)
 const kept=normalizeTeamConfig(third?removeAgent(forwarding,third.id):forwarding)
 assert.equal(kept.agents[0].communication.handoffs[0].references,true);assert.equal(exportPreset(kept).dependencies.minimumPluginVersion,'0.7.4')
})

test('check-page prompt snapshots resolve variants, retain each incoming sender and stay tied to the checked draft', () => {
  const config = defaultTeamConfig()
  config.output.agentId = 'planner'
  const sharedPrompt = 'Voice {{param:voice}}.\n[[for-handoff:inspect, retry]]Check the list.[[/for-handoff]]\nFinish.'
  config.agents = [
    createAgent({ id: 'planner', name: 'Sender', outputAuthority: { user: true },
      communication: { requestTo: ['reader'], handoffs: [
        { id: 'inspect', to: 'reader', mode: 'await' },
        { id: 'notice', to: 'reader', mode: 'notify' }
      ] } }),
    createAgent({ id: 'observer', name: 'Sender',
      communication: { requestTo: ['reader'], handoffs: [{ id: 'inspect', to: 'reader', mode: 'resume' }] } }),
    createAgent({ id: 'reader', name: 'Reader', systemPrompt: sharedPrompt, communication: { requestFrom: ['planner', 'observer'] } })
  ]
  config.authorParameters = [
    { id: 'composition', name: 'Composition', type: 'choice', default: 'full', options: [
      { label: 'Full', value: 'full' },
      { label: 'Compact', value: 'compact', structure: { excludeAgents: ['observer'],
        prompts: { reader: 'Compact {{param:voice}}. [[for-handoff:inspect]]Inspect once.[[/for-handoff]]' } } }
    ], bindings: [] },
    { id: 'voice', name: 'Voice', type: 'text', default: 'plain', bindings: [
      { mode: 'text', target: { kind: 'agent', agentId: 'reader', path: '/systemPrompt' } }
    ] }
  ]
  const values = { composition: 'full', voice: 'quiet' }
  const prompts = effectivePromptPreviews(config, values)
  assert.deepEqual(prompts.get('reader'), [
    { handoffId: null, text: 'Voice quiet.\n\nFinish.' },
    { from: 'planner', fromName: 'Sender', handoffId: 'inspect', text: 'Voice quiet.\nCheck the list.\nFinish.' },
    { from: 'observer', fromName: 'Sender', handoffId: 'inspect', text: 'Voice quiet.\nCheck the list.\nFinish.' }
  ])
  const preview = { draftContent: stableContent(config), parameterContent: stableContent(values), prompts }
  assert.equal(previewIsStale(preview, config, undefined, undefined, undefined, values), false)
  const choices = previewHandoffChoices(config, values)
  assert.deepEqual(choices.map(({ from, to, handoffId }) => [from, to, handoffId]), [
    ['planner', 'reader', 'inspect'], ['observer', 'reader', 'inspect']
  ])
  assert.notEqual(choices[0].key, choices[1].key)
  const sample = { route: choices[0].key, summary: ' Exact ', data: '{"people":{"B":2,"A":1}}' }
  const incoming = previewHandoffSample(choices[0], sample)
  assert.deepEqual(incoming, { from: 'planner', to: 'reader', handoffId: 'inspect', summary: ' Exact ', data: { people: { B: 2, A: 1 } } })
  assert.deepEqual(Object.keys(incoming.data.people), ['B', 'A'])
  assert.deepEqual(previewHandoffSample(choices[0], { data: ' ', summary: '' }), { from: 'planner', to: 'reader', handoffId: 'inspect' })
  assert.equal(previewHandoffSample(undefined, { data: '{', summary: '' }), undefined)
  assert.throws(() => previewHandoffSample(choices[0], { data: '{', summary: '' }), SyntaxError)
  const samplePreview = { ...preview, incomingContent: stableContent(sample) }
  assert.equal(previewIsStale(samplePreview, config, undefined, undefined, undefined, values, sample), false)
  for (const edit of [{ route: choices[1].key }, { summary: 'New' }, { data: '{"people":{"A":1,"B":2}}' }]) {
    assert.equal(previewIsStale(samplePreview, config, undefined, undefined, undefined, values, { ...sample, ...edit }), true)
  }
  const compactValues = { composition: 'compact', voice: 'brief' }
  assert.equal(previewIsStale(preview, config, undefined, undefined, undefined, compactValues), true)
  const compact = effectivePromptPreviews(config, compactValues)
  assert.equal(compact.has('observer'), false)
  assert.deepEqual(previewHandoffChoices(config, compactValues).map(route => route.key), [choices[0].key])
  assert.deepEqual(compact.get('reader'), [
    { handoffId: null, text: 'Compact brief. ' },
    { from: 'planner', fromName: 'Sender', handoffId: 'inspect', text: 'Compact brief. Inspect once.' }
  ])
  assert.equal(preview.prompts.get('reader')[1].text, 'Voice quiet.\nCheck the list.\nFinish.')
  assert.equal(config.agents[2].systemPrompt, sharedPrompt)
})

function reviewOptionsConfig() {
  const config = defaultTeamConfig()
  const responseSchema = { type: 'object', properties: { data: { type: 'object' } } }
  const review = (to, id) => ({
    id, to, mode: 'await', terminal: true, references: true, submitTool: true, responseSchema,
    verdict: { quoteFrom: '/draft' }, group: 'crosscheck'
  })
  const source = {
    id: 'prepare', to: 'worker', mode: 'await', terminal: true, references: true, submitTool: true, responseSchema,
    redo: { retryFailed: 2, review: 'facts', reviewRequest: { draft: { $ref: '$self', pointer: '/draft' } },
      maxRedo: 1, issuesField: 'notes' }
  }
  config.output.agentId = 'planner'
  const targets = ['checker-a', 'checker-b', 'worker', 'spare']
  config.agents = [
    createAgent({ id: 'planner', outputAuthority: { user: true },
      communication: { requestTo: targets, handoffs: [source, review('checker-a', 'facts'),
        review('checker-b', 'pacing'), { id: 'ordinary', to: 'spare', mode: 'await', requestSelectors: ['/data'] }] } }),
    ...targets.map(id => createAgent({ id,
      triggers: [{ type: 'requested_by_agent', from: ['planner'] }],
      communication: { requestFrom: ['planner'] } }))
  ]
  return normalizeTeamConfig(config)
}

test('imported submit, verdict, group and redo options survive a normal editor save', () => {
  const config = reviewOptionsConfig()
  const prepared = parsePreset(JSON.stringify(exportPreset(config)))
  const initial = createDraftState({ config: defaultTeamConfig(), revision: 1 })
  const imported = replaceDraft(initial, prepared, 'imported')
  assert.deepEqual(imported.draft.agents[0].communication.handoffs, config.agents[0].communication.handoffs)
  const communication = imported.draft.agents[0].communication
  const handoffs = communication.handoffs.map(rule => rule.id === 'prepare'
    ? { ...rule, redo: { ...rule.redo, retryFailed: 3 } } : rule)
  const edited = editMember(imported, 'planner', { name: 'Planning member', communication: { ...communication, handoffs } })
  const saved = markSaved(edited, { revision: 2, config: normalizeTeamConfig(edited.draft) }, edited.draft)
  assert.equal(saved.dirty, false)
  assert.equal(saved.draft.agents[0].name, 'Planning member')
  assert.deepEqual(saved.draft.agents[0].communication.handoffs, handoffs)
  assert.equal(saved.draft.agents[0].communication.handoffs[0].redo.retryFailed, 3)
})

test('deleting a review member cleans redundant groups and redo links while preserving surviving handoff options', () => {
  const config = reviewOptionsConfig()
  const original = config.agents[0].communication.handoffs
  const previous = createDraftState({ config, revision: 2 })
  const removedRule = 'planner:handoff-facts-chat/planner/facts/request/enum'
  const removedRedo = 'planner:handoff-prepare-chat/planner/prepare/redo'
  const retainedSchema = 'planner:handoff-prepare-chat/planner/prepare/response/enum'
  previous.invalid = { [removedRule]: true, [removedRedo]: true, [retainedSchema]: true }
  previous.rawJson = { [removedRule]: '[', [removedRedo]: '{', [retainedSchema]: '[' }
  const updated = removeAgent(previous.draft, 'checker-a')
  const { state, typedPrefixes } = removeMemberDraft(previous, updated, 'checker-a', 'chat')
  assert.deepEqual(state.invalid, { [retainedSchema]: true })
  assert.deepEqual(state.rawJson, { [retainedSchema]: '[' })
  assert.deepEqual(typedPrefixes, ['chat/checker-a/', 'chat/planner/prepare/redo', 'chat/planner/facts/'])
  const cleaned = normalizeTeamConfig(state.draft).agents[0].communication.handoffs
  const [prepare, pacing, ordinary] = cleaned
  assert.deepEqual(cleaned.map(rule => rule.id), ['prepare', 'pacing', 'ordinary'])
  assert.deepEqual(prepare.redo, { retryFailed: 2 })
  assert.equal(prepare.submitTool, true)
  assert.deepEqual(pacing.verdict, original[2].verdict)
  assert.equal(pacing.submitTool, true)
  assert.equal(Object.hasOwn(pacing, 'group'), false)
  assert.deepEqual(ordinary, original[3])
})

const loadKnowledgeExample = () => parsePreset(readFileSync(new URL('../examples/knowledge-ledger-minimal.json', import.meta.url), 'utf8'))

test('the check view keeps the host material and missing reasons without inventing replacements', () => {
  const scopedRecords = { scope: 'reading-room', subjects: ['Lin'], records: [{ id: 'old', content: 'Visible' }], subjectMaps: {} }
  const citationCatalog = [{ actor: 'Lin', entries: [{ ref: 'G1', id: 'old', time: 'Yesterday', historical: true, shared: false }] }]
  const unresolved = { type: 'scoped_records', scope: 'another', reasonCode: 'collection-unavailable', path: '/locked' }
  const noIncoming = { type: 'citation_catalog', reasonCode: 'request-citations-unresolved' }
  const other = { type: 'recent_history', selector: '/0/content' }
  const view = previewMemberMaterials({ context: { scoped_records: scopedRecords, citation_catalog: citationCatalog, current_input: { text: 'Check' } },
    missingSelections: [unresolved, other] })
  assert.deepEqual(view, { scopedRecords, citationCatalog, reasons: [unresolved], context: { current_input: { text: 'Check' } }, missingSelections: [other] })
  const unavailable = previewMemberMaterials({ missingSelections: [noIncoming] })
  assert.equal(unavailable.scopedRecords, undefined)
  assert.equal(unavailable.citationCatalog, undefined)
  assert.deepEqual(unavailable.reasons, [noIncoming])
})

test('knowledge, presentation, citations, provenance and batch fields survive a normal import, draft edit and save', () => {
  const example = loadKnowledgeExample()
  const original = createDraftState({ config: defaultTeamConfig(), revision: 1 })
  const imported = replaceDraft(original, example, 'imported')
  let edited = editConfig(imported, { ...imported.draft,
    knowledge: { scopes: imported.draft.knowledge.scopes.map(scope => ({ ...scope, sameView: false })) },
    presentation: { ...imported.draft.presentation, downgradeIssueKinds: ['unsupported-source'] }
  })
  const writer = edited.draft.agents.find(agent => agent.id === 'writer')
  const [collect, review] = writer.communication.handoffs
  const withoutWrites = setBatchSubmitField(collect.submitSchema, 'writes', false)
  assert.equal(Object.hasOwn(withoutWrites.properties, 'writes'), false)
  assert.equal(withoutWrites.properties.appends, collect.submitSchema.properties.appends)
  const submitSchema = setBatchSubmitField(withoutWrites, 'writes', true)
  assert.equal(submitSchema.properties.writes.items.properties.expectedVersion.type, 'integer')
  assert.equal(submitSchema.properties.appends, collect.submitSchema.properties.appends)
  const updated = {
    ...collect, submitSchema,
    citations: { ...collect.citations, rules: collect.citations.rules.map(rule => ({ ...rule, count: 3 })) },
    provenance: { ...collect.provenance, maxOps: collect.provenance.maxOps + 1 }
  }
  edited = editMember(edited, writer.id, { communication: { ...writer.communication, handoffs: [updated, review] } })
  const archivist = edited.draft.agents.find(agent => agent.id === 'archivist')
  edited = editMember(edited, archivist.id, { execution: { ...archivist.execution, submitSchema, provenance: updated.provenance } })
  const hostSaved = normalizeTeamConfig(edited.draft)
  const saved = markSaved(edited, { config: hostSaved, revision: 2 }, edited.draft)
  assert.equal(saved.dirty, false)
  assert.deepEqual(parsePreset(JSON.stringify(exportPreset(saved.draft))), hostSaved)
  assert.equal(saved.draft.knowledge.scopes[0].sameView, false)
  assert.deepEqual(saved.draft.presentation.downgradeIssueKinds, ['unsupported-source'])
  const savedHandoff = saved.draft.agents[0].communication.handoffs[0]
  assert.equal(savedHandoff.citations.rules[0].count, 3)
  assert.equal(savedHandoff.provenance.maxOps, collect.provenance.maxOps + 1)
  assert.deepEqual(savedHandoff.submitSchema.properties.writes.items.required, ['namespace', 'path', 'value', 'expectedVersion'])
  assert.deepEqual(savedHandoff.submitSchema.properties.appends, collect.submitSchema.properties.appends)
  assert.deepEqual(saved.draft.agents[1].execution.provenance, savedHandoff.provenance)
})

test('removing a scope, a collection or its state definition clears only the dependent declarations and buffers', () => {
  const config = loadKnowledgeExample()
  const editor = createDraftState({ config, revision: 1 })
  const removed = ['$team:knowledge-reading-room', 'writer:context', 'archivist:context']
  const retained = 'reviewer:parameters'
  editor.invalid = Object.fromEntries([...removed, retained].map(key => [key, true]))
  editor.rawJson = Object.fromEntries([...removed, retained].map(key => [key, '{']))
  const checkScopeBindings = state => {
    assert.equal(state.draft.knowledge, undefined)
    assert.equal(state.draft.agents.some(agent => agent.context.sources.some(source => source.type === 'scoped_records')), false)
    assert.deepEqual(state.invalid, { [retained]: true })
    assert.deepEqual(state.rawJson, { [retained]: '{' })
    assert.deepEqual(state.draft.agents[0].communication.handoffs, config.agents[0].communication.handoffs)
    assert.doesNotThrow(() => normalizeTeamConfig(state.draft))
  }
  const scopeRemoved = removeKnowledgeScopeDraft(editor, 'reading-room')
  checkScopeBindings(scopeRemoved)
  assert.deepEqual(scopeRemoved.draft.memory, config.memory)
  assert.deepEqual(scopeRemoved.draft.presentation, config.presentation)

  const collectionRemoved = removeMemoryCollectionDraft(editor, 'ledger')
  checkScopeBindings(collectionRemoved)
  assert.deepEqual(collectionRemoved.draft.memory.collections, [])
  assert.equal(collectionRemoved.draft.presentation, undefined)
  assert.deepEqual(collectionRemoved.draft.state, config.state)

  const formPath = form => statePath(form.parts)
  const forms = definitionForms(config.state.definitions)
  const renamed = applyDefinitionForms(editor, forms.map(form => {
    if (formPath(form) === '/ledger') return { ...form, parts: ['book'] }
    if (formPath(form) === '/selves') return { ...form, parts: ['people'] }
    return form
  }))
  assert.equal(renamed.draft.memory.collections[0].path, '/book')
  assert.equal(renamed.draft.knowledge.scopes[0].subjectMaps[0].path, '/people')
  assert.deepEqual(renamed.draft.presentation, config.presentation)
  assert.doesNotThrow(() => normalizeTeamConfig(renamed.draft))
  const mapRemoved = applyDefinitionForms(editor, forms.filter(form => formPath(form) !== '/selves'))
  assert.equal(mapRemoved.draft.knowledge.scopes[0].subjectMaps.length, 0)
  assert.deepEqual(mapRemoved.draft.presentation, config.presentation)
  const stateRemoved = applyDefinitionForms(editor, forms.filter(form => formPath(form) !== '/ledger'))
  checkScopeBindings(stateRemoved)
  assert.equal(stateRemoved.draft.presentation, undefined)
  assert.deepEqual(stateRemoved.draft.memory.collections, [])
})

test('removing a typed route or its member clears its K2/K4/K5 edits without disturbing another lane', () => {
  const config = loadKnowledgeExample()
  const typedKeys = ['citations', 'provenance', 'submit'].map(field => 'writer:handoff-collect-chat/writer/collect/' + field)
  const other = 'writer:handoff-review-chat/writer/review/response/enum'
  const initialize = template => {
    const state = createDraftState({ config: template, revision: 1 })
    state.invalid = Object.fromEntries([...typedKeys, other].map(key => [key, true]))
    state.rawJson = Object.fromEntries([...typedKeys, other].map(key => [key, '{']))
    return state
  }
  const previous = initialize(config)
  const writer = previous.draft.agents[0]
  const communication = { ...writer.communication, handoffs: writer.communication.handoffs.filter(rule => rule.id !== 'collect') }
  const routeRemoved = editMember(previous, writer.id, { communication })
  assert.deepEqual(routeRemoved.invalid, { [other]: true })
  assert.deepEqual(routeRemoved.rawJson, { [other]: '{' })
  assert.deepEqual(routeRemoved.draft.agents[0].communication.handoffs, [config.agents[0].communication.handoffs[1]])
  assert.deepEqual(previewHandoffChoices(routeRemoved.draft).map(route => route.handoffId), ['review'])

  const forms = definitionForms(config.state.definitions).map(form => ['/ledger', '/selves'].includes(statePath(form.parts))
    ? { ...form, namespace: 'private:archivist' } : form)
  const privateConfig = normalizeTeamConfig(applyDefinitionForms(previous, forms).draft)
  const privateEditor = initialize(privateConfig)
  const memberRemoved = removeMemberDraft(privateEditor, removeAgent(privateEditor.draft, 'archivist'), 'archivist', 'chat')
  assert.deepEqual(memberRemoved.state.invalid, { [other]: true })
  assert.deepEqual(memberRemoved.state.rawJson, { [other]: '{' })
  assert.ok(memberRemoved.typedPrefixes.includes('chat/writer/collect/'))
  assert.equal(memberRemoved.state.draft.knowledge, undefined)
  assert.equal(memberRemoved.state.draft.presentation, undefined)
  assert.deepEqual(memberRemoved.state.draft.memory.collections, [])
  assert.doesNotThrow(() => normalizeTeamConfig(memberRemoved.state.draft))
})
