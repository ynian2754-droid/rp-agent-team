import { React } from './react.js'
import { t } from './i18n.js'
import { Check, Field } from './fields.jsx'
import { drafts } from './client-state.js'
import { editConfig, removeKnowledgeScopeDraft, removeMemoryCollectionDraft } from './draft-state.js'
import { stateChoices, stateKey } from './author-model.js'
import { pathParts, statePath } from './state-editor-model.js'
import { TypedField, typedBuffers } from './typed-field.jsx'
import { ContractStringList, validContractPointer } from './submission-contract-fields.jsx'
import { valueSchemaAtPath } from '../shared/value-schema.mjs'

export const TURN_BUDGET = { maxRequests: 32, maxReportedTokens: 64000, maxElapsedMs: 180000 }
export const TASK_BUDGET = { maxRequests: 64, maxReportedTokens: 128000, maxElapsedMs: 600000 }
export function BudgetFields({ value = {}, onChange, defaults, title }) {
  const set = (key, text) => {
    const next = { ...value }
    if (text === '') delete next[key]
    else next[key] = Number(text) * (key === 'maxElapsedMs' ? 1000 : 1)
    onChange(next)
  }
  return <fieldset className="rp-team-group"><legend>{title || t('budget.title')}</legend><p className="rp-team-note">{t('budget.help')}</p>
    <div className="rp-team-grid">{['maxRequests', 'maxReportedTokens', 'maxElapsedMs'].map(key => <Field key={key} label={t(`budget.${key}`)} hint={defaults ? t('defaultValue', { n: defaults[key] / (key === 'maxElapsedMs' ? 1000 : 1) }) : t('budget.disabled')}>
      <input type="number" min="1" step="1" value={value[key] === undefined ? '' : value[key] / (key === 'maxElapsedMs' ? 1000 : 1)} onChange={event => set(key, event.target.value)} />
    </Field>)}</div>
  </fieldset>
}

export function MemoryDefinitions({ conversationId, editor }) {
  const collections = editor.draft.memory?.collections || []
  const states = stateChoices(editor.draft.state.definitions.filter(row => row.type === 'array'))
    .filter(choice => editor.draft.state.definitions.some(row => row.type === 'array' && stateKey(row) === stateKey(choice)))
  const set = list => drafts.update(conversationId, state => editConfig(state, { ...state.draft, memory: { collections: list } }))
  const edit = (id, changes) => set(collections.map(row => row.id === id ? { ...row, ...changes } : row))
  return <section className="rp-team-block"><h3>{t('memory.definitions')}</h3><p className="rp-team-note">{t('memory.defineHelp')}</p>
    {collections.map(collection => <details className="rp-team-author-card" key={collection.id}><summary>{collection.name} <small>{collection.namespace} · {collection.path}</small></summary><div className="rp-team-author-card-body">
      <Field label={t('name')} hint={t('stableIdHint', { id: collection.id })}><input value={collection.name} onChange={event => edit(collection.id, { name: event.target.value })} /></Field>
      <Field label={t('description')}><textarea rows={2} value={collection.description || ''} onChange={event => edit(collection.id, { description: event.target.value })} /></Field>
      <Field label={t('memory.location')}><select value={stateKey(collection)} onChange={event => { const row = states.find(row => stateKey(row) === event.target.value); if (row) edit(collection.id, { namespace: row.namespace, path: row.path }) }}>
        {!states.some(row => stateKey(row) === stateKey(collection)) ? <option value={stateKey(collection)}>{collection.namespace} · {collection.path}</option> : null}
        {states.map(row => <option key={stateKey(row)} value={stateKey(row)}>{row.label}</option>)}
      </select></Field>
      <button type="button" className="rp-team-quiet is-danger" onClick={() => drafts.update(conversationId,
        state => removeMemoryCollectionDraft(state, collection.id))}>{t('remove')}</button>
    </div></details>)}
    <button type="button" className="rp-team-quiet is-bordered" disabled={!states.length} onClick={() => set([...collections, { id: `memory-${crypto.randomUUID()}`, name: t('memory.new'), namespace: states[0].namespace, path: states[0].path }])}>{t('memory.addCollection')}</button>
    {!states.length ? <p className="rp-team-note">{t('memory.needArray')}</p> : null}
  </section>
}

const outcomeValues = { full: 'shown', partial: 'trace', none: 'unshown', keepPending: 'pending' }
const statusType = field => !field.type || ['string', 'any'].includes(field.type)
const reservedStatusRoots = new Set(['id', 'content', 'active', 'createdAt', 'updatedAt'])

function CollectionField({ collections, value, onChange }) {
  const missing = !collections.some(row => row.id === value)
  return <Field label={t('author.resourceCollection')} error={missing ? t('author.resourceCollectionMissing') : ''}>
    <select value={value} onChange={event => onChange(event.target.value)}>
      {missing ? <option value={value}>{value || t('author.resourceCollectionMissing')}</option> : null}
      {collections.map(row => <option key={row.id} value={row.id}>{row.name} · {row.namespace}{row.path}</option>)}
    </select>
  </Field>
}

function recordPaths(config, collection, accepts) {
  if (!collection) return []
  const binding = config.state.definitions.find(row => stateKey(row) === stateKey(collection))
  const collect = (schema, parent = []) => Object.entries(schema?.properties ?? {}).flatMap(([key, field]) => {
    const parts = [...parent, key]
    return [...(accepts(field) ? [statePath(parts)] : []), ...collect(field, parts)]
  })
  return collect(binding?.valueSchema?.items)
}

function RecordPointer({ label, value, onChange, choices = [], optional = false, concrete = false, missing = false }) {
  const list = React.useId()
  const valid = (optional && !value) || validContractPointer(value, { concrete })
  const error = !valid ? t('author.contractPointer') : missing ? t('author.presentationStatusMissing') : ''
  return <>
    <Field label={label} error={error}><input spellCheck={false} list={choices.length ? list : undefined} value={value ?? ''}
      onChange={event => onChange(optional && !event.target.value ? undefined : event.target.value)} /></Field>
    {choices.length ? <datalist id={list}>{choices.map(path => <option key={path} value={path} />)}</datalist> : null}
  </>
}

function RemoveRow({ onClick }) {
  return <button type="button" className="rp-team-quiet is-danger" onClick={onClick}>{t('remove')}</button>
}

function AddRow({ onClick, label = t('author.contractAdd'), disabled }) {
  return <button type="button" className="rp-team-quiet is-bordered" onClick={onClick} disabled={disabled}>{label}</button>
}

export function KnowledgeDefinitions({ conversationId, editor, validation }) {
  const config = editor.draft
  const scopes = config.knowledge?.scopes ?? []
  const collections = config.memory?.collections ?? []
  const update = change => drafts.update(conversationId, change)
  const set = change => update(state => editConfig(state, { ...state.draft, knowledge: { scopes: change(state.draft.knowledge?.scopes ?? []) } }))
  const patch = (id, changes) => set(rows => rows.map(scope => scope.id === id ? { ...scope, ...changes } : scope))
  const start = () => {
    const collection = collections[0]
    if (!collection) return
    const list = recordPaths(config, collection, field => field.type === 'array')[0] ?? '/known_to'
    set(rows => [...rows, { id: `scope-${crypto.randomUUID()}`, collection: collection.id, knowers: [{ list }],
      knowingModes: [], conditionalModes: [], sameView: false, activeWhen: {}, subjectMaps: [] }])
  }
  return <section className="rp-team-block"><h3>{t('author.knowledgeSettings')}</h3>
    <p className="rp-team-note">{t('author.knowledgeSettingsHelp')}</p>
    {scopes.map(scope => {
      const collection = collections.find(row => row.id === scope.collection)
      const paths = recordPaths(config, collection, field => field.type === 'array')
      const maps = config.state.definitions.filter(row => row.namespace === collection?.namespace && row.type === 'object' && row.path)
      const replace = (key, index, row) => patch(scope.id, { [key]: scope[key].map((item, n) => n === index ? row : item) })
      const remove = (key, index) => patch(scope.id, { [key]: scope[key].filter((_item, n) => n !== index) })
      const buffer = `${conversationId}/knowledge/${scope.id}/active`
      return <details className="rp-team-author-card" key={scope.id}><summary>{collection?.name ?? scope.collection} <small>{scope.id}</small></summary>
        <div className="rp-team-author-card-body">
          <CollectionField collections={collections} value={scope.collection} onChange={collection => patch(scope.id, { collection })} />
          <fieldset className="rp-team-group"><legend>{t('author.knowledgeKnowers')}</legend>
            {(scope.knowers ?? []).map((row, index) => <fieldset className="rp-team-group" key={index}>
              <legend>{t('author.contractRow', { n: index + 1 })}</legend>
              <Field label={t('author.knowledgeKnowerType')}><select value={row.who === undefined ? 'names' : 'records'}
                onChange={event => replace('knowers', index, event.target.value === 'names' ? { list: row.list }
                  : { list: row.list, who: '/who', mode: '/how', view: '/what' })}>
                <option value="names">{t('author.knowledgeNames')}</option><option value="records">{t('author.knowledgeRecords')}</option>
              </select></Field>
              <RecordPointer label={t('author.knowledgeList')} value={row.list} choices={paths} onChange={list => replace('knowers', index, { ...row, list })} />
              {row.who === undefined ? null : <div className="rp-team-grid">{['who', 'mode', 'view'].map(key => <RecordPointer key={key}
                label={t(`author.knowledgeFields.${key}`)} value={row[key]} onChange={value => replace('knowers', index, { ...row, [key]: value })} />)}</div>}
              <RemoveRow onClick={() => remove('knowers', index)} />
            </fieldset>)}
            <AddRow onClick={() => patch(scope.id, { knowers: [...scope.knowers, { list: paths[0] ?? '/known_to' }] })} />
          </fieldset>
          <ContractStringList label="knowledgeModes" values={scope.knowingModes} onChange={knowingModes => patch(scope.id, { knowingModes })} />
          <ContractStringList label="knowledgeConditionalModes" values={scope.conditionalModes?.map(row => row.mode)}
            onChange={values => patch(scope.id, { conditionalModes: values.map(mode => ({ mode, requires: 'view' })) })} />
          <Check label={t('author.knowledgeSameView')} checked={Boolean(scope.sameView)} onChange={sameView => patch(scope.id, { sameView })} />
          <fieldset className="rp-team-group"><legend>{t('author.knowledgeActiveWhen')}</legend>
            <p className="rp-team-note">{t('author.knowledgeActiveHint')}</p>
            <TypedField value={scope.activeWhen ?? {}} chooseType={false} bufferKey={buffer} onChange={activeWhen => patch(scope.id, { activeWhen })}
              onInvalid={invalid => update(state => {
                const next = { ...state.invalid }, key = `$team:knowledge-${scope.id}`
                if (invalid) next[key] = true
                else delete next[key]
                return { ...state, invalid: next }
              })} />
          </fieldset>
          <fieldset className="rp-team-group"><legend>{t('author.knowledgeSubjectMaps')}</legend>
            {(scope.subjectMaps ?? []).map((map, index) => <fieldset className="rp-team-group" key={index}>
              <legend>{t('author.contractRow', { n: index + 1 })}</legend>
              <Field label={t('author.knowledgeMapPath')} error={maps.some(row => row.path === map.path) ? '' : t('author.knowledgeMapMissing')}>
                <select value={map.path} onChange={event => replace('subjectMaps', index, { ...map, path: event.target.value })}>
                  {!maps.some(row => row.path === map.path) ? <option value={map.path}>{map.path || t('author.knowledgeMapMissing')}</option> : null}
                  {maps.map(row => <option key={row.path} value={row.path}>{row.path}</option>)}
                </select>
              </Field>
              <div className="rp-team-grid">{['privateField', 'doneField'].map(key => <RecordPointer key={key} optional
                label={t(`author.knowledgeFields.${key}`)} value={map[key]} onChange={value => {
                  const row = { ...map }
                  if (value === undefined) delete row[key]
                  else row[key] = value
                  replace('subjectMaps', index, row)
                }} />)}</div>
              <RemoveRow onClick={() => remove('subjectMaps', index)} />
            </fieldset>)}
            <AddRow disabled={!maps.some(row => !scope.subjectMaps?.some(map => map.path === row.path))} onClick={() => {
              const current = scope.subjectMaps ?? []
              const choice = maps.find(row => !current.some(map => map.path === row.path))
              if (choice) patch(scope.id, { subjectMaps: [...current, { path: choice.path, privateField: '/private', doneField: '/done' }] })
            }} />
          </fieldset>
          <RemoveRow onClick={() => {
            typedBuffers.removeWhere(key => key === buffer)
            update(state => removeKnowledgeScopeDraft(state, scope.id))
          }} />
        </div>
      </details>
    })}
    <AddRow onClick={start} disabled={!collections.length} label={t('author.knowledgeAdd')} />
    {!collections.length ? <p className="rp-team-note">{t('author.resourceCollectionRequired')}</p> : null}
    {validation?.startsWith('knowledge.') ? <p className="rp-team-callout is-error" role="alert">{validation}</p> : null}
  </section>
}

export function PresentationSettings({ conversationId, editor, validation }) {
  const config = editor.draft, policy = config.presentation, collections = config.memory?.collections ?? []
  const collection = collections.find(row => row.id === policy?.collection)
  const choices = item => recordPaths(config, item, statusType).filter(path => !reservedStatusRoots.has(pathParts(path)[0]))
  const statusPaths = choices(collection)
  const schema = collection && config.state.definitions.find(row => stateKey(row) === stateKey(collection))?.valueSchema?.items
  const parts = policy?.statusField ? pathParts(policy.statusField) : []
  const statusSchema = parts.length && !reservedStatusRoots.has(parts[0]) && valueSchemaAtPath(schema, parts)
  const change = next => drafts.update(conversationId, state => {
    const draft = { ...state.draft }
    if (next) draft.presentation = next
    else delete draft.presentation
    return editConfig(state, draft)
  })
  const patch = changes => change({ ...policy, ...changes })
  return <section className="rp-team-block"><h3>{t('author.presentationSettings')}</h3>
    <Check checked={Boolean(policy)} disabled={!policy && !collections.length} label={t('author.presentationEnable')}
      hint={collections.length ? t('author.presentationHelp') : t('author.resourceCollectionRequired')} onChange={enabled => {
        const first = collections[0]
        const paths = choices(first)
        const statusField = ['/shown', '/status'].find(path => paths.includes(path)) ?? paths[0] ?? '/shown'
        change(enabled ? { collection: first.id, statusField,
          candidates: { statusIn: ['pending', 'shown'] }, values: { ...outcomeValues }, proof: 'writer', downgradeIssueKinds: [] } : undefined)
      }} />
    {policy ? <div className="rp-team-author-card-body">
      <CollectionField value={policy.collection} collections={collections} onChange={collection => patch({ collection })} />
      <RecordPointer value={policy.statusField} choices={statusPaths} label={t('author.presentationStatusField')} concrete
        missing={!statusSchema || !statusType(statusSchema)} onChange={statusField => patch({ statusField })} />
      <ContractStringList label="presentationCandidateStatus" values={policy.candidates.statusIn} required
        onChange={statusIn => patch({ candidates: { statusIn } })} />
      <fieldset className="rp-team-group"><legend>{t('author.presentationMapping')}</legend><div className="rp-team-grid">
        {Object.keys(outcomeValues).map(key => <Field key={key} label={t(`author.presentationLabels.${key}`)}>
          <input value={policy.values[key]} onChange={event => patch({ values: { ...policy.values, [key]: event.target.value } })} />
        </Field>)}
      </div></fieldset>
      <Field label={t('author.presentationProof')}><select value={policy.proof} onChange={event => patch({ proof: event.target.value })}>
        <option value="writer">{t('author.presentationWriter')}</option><option value="review">{t('author.presentationReview')}</option>
      </select></Field>
      <ContractStringList label="presentationDowngrade" values={policy.downgradeIssueKinds}
        onChange={downgradeIssueKinds => patch({ downgradeIssueKinds })} />
      <Check label={t('author.presentationExclude')} checked={Boolean(policy.excludeSources)} onChange={enabled => {
        const next = { ...policy }
        if (enabled) next.excludeSources = { field: '/source', values: [] }
        else delete next.excludeSources
        change(next)
      }} />
      {policy.excludeSources ? <>
        <RecordPointer value={policy.excludeSources.field} label={t('author.presentationSourceField')} concrete
          onChange={field => patch({ excludeSources: { ...policy.excludeSources, field } })} />
        <ContractStringList label="presentationExcludedSources" values={policy.excludeSources.values} required
          onChange={values => patch({ excludeSources: { ...policy.excludeSources, values } })} />
      </> : null}
    </div> : null}
    {validation?.startsWith('presentation.') ? <p className="rp-team-callout is-error" role="alert">{validation}</p> : null}
  </section>
}
