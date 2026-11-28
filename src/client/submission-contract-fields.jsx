import { React } from './react.js'
import { t } from './i18n.js'
import { Check, Field, More } from './fields.jsx'
import { TypedField, typedBuffers } from './typed-field.jsx'
import { removedChildKey } from './author-model.js'
import { valueError } from './state-editor-model.js'
import { setBatchSubmitField } from './editor-model.js'
import { compileSubmitParameters, declaresSubmitBatchField, submitParameterSchema } from '../shared/value-schema.mjs'

export function SubmitBatchFields({ schema, fallback, onChange }) {
  return <div className="rp-team-checks">
    {['writes', 'appends'].map((field, index) => <Check key={field}
      label={t(index === 0 ? 'author.batchWrites' : 'author.batchAppends')}
      hint={t(index === 0 ? 'author.batchWritesHelp' : 'author.batchAppendsHelp')}
      checked={declaresSubmitBatchField(schema, field)}
      onChange={enabled => onChange(setBatchSubmitField(schema ?? fallback, field, enabled))} />)}
  </div>
}

export function standaloneSubmitDefault() {
  return submitParameterSchema({ submitTool: true, responseSchema: { type: 'any' } })
}

export function submitSchemaError(schema, requireSummary = true) {
  try {
    compileSubmitParameters(schema)
    if (requireSummary && (schema.properties?.summary?.type !== 'string' || !schema.required?.includes('summary'))) {
      return t('author.handoffSubmitSummaryError')
    }
  } catch (error) {
    return error.message
  }
  return ''
}

export function ContractInput({ label, value, onChange, pointer = false, root = false, concrete = false, optional = false, error = '' }) {
  const text = typeof value === 'string' ? value : ''
  const invalidPointer = pointer && !validContractPointer(text, { root, concrete })
  const missing = !pointer && !optional && !text.trim()
  return <Field label={t(`author.${label}`)} error={error || (invalidPointer ? t('author.contractPointer') : missing ? t('author.contractRequired') : '')}>
    <input value={text} spellCheck={!pointer} onChange={event => onChange(event.target.value)} />
  </Field>
}

export function ContractStringList({ label, values, onChange, pointer = false, required = false }) {
  const items = Array.isArray(values) ? values : []
  const trimmed = items.map(text => typeof text === 'string' ? text.trim() : '')
  const duplicate = new Set(trimmed).size !== trimmed.length
  return <fieldset className="rp-team-rule-node">
    <legend>{t(`author.${label}`)}</legend>
    {required && !items.length ? <small className="rp-team-field-error">{t('author.contractRequired')}</small> : null}
    {duplicate ? <small className="rp-team-field-error">{t('author.contractListUnique')}</small> : null}
    {items.map((value, index) => <div key={index} className="rp-team-publisher-row">
      <Field label={t('author.contractRow', { n: index + 1 })} error={pointer && !validContractPointer(value, { concrete: true }) ? t('author.contractPointer')
        : !trimmed[index] ? t('author.contractRequired') : ''}>
        <input value={typeof value === 'string' ? value : ''} spellCheck={!pointer}
          onChange={event => onChange(items.map((item, i) => i === index ? event.target.value : item))} />
      </Field>
      <RemoveRow onClick={() => onChange(items.filter((_item, i) => i !== index))} />
    </div>)}
    <AddRow onClick={() => onChange([...items, ''])} />
  </fieldset>
}

export function validContractPointer(value, { root = false, concrete = false } = {}) {
  return (root && value === '') || (typeof value === 'string' && value.startsWith('/') && !/~(?![01])/u.test(value) &&
    (!concrete || !value.split('/').some(segment => segment === '*' || segment === '{actor}')))
}

function pathParts(value) {
  return (value ?? '').slice(1).split('/').map(part => part.replace(/~1/gu, '/').replace(/~0/gu, '~'))
}

function actorCoordinates(value) {
  const parts = pathParts(value)
  return parts.slice(0, parts.lastIndexOf('*') + 1)
}

function NumberField({ label, value, onChange }) {
  return <Field label={t(`author.${label}`)} error={Number.isSafeInteger(value) && value > 0 ? '' : t('author.contractPositive')}>
    <input type="number" min="1" step="1" value={value ?? ''} onChange={event => onChange(event.target.value === '' ? '' : Number(event.target.value))} />
  </Field>
}

function RemoveRow({ onClick }) {
  return <button type="button" className="rp-team-link is-danger" onClick={onClick}>{t('remove')}</button>
}

function AddRow({ onClick }) {
  return <button type="button" className="rp-team-quiet is-bordered" onClick={onClick}>{t('author.contractAdd')}</button>
}

function RuleRows({ title, rows = [], onChange, create, onRemove, children }) {
  return <fieldset className="rp-team-rule-node">
    <legend>{t(`author.${title}`)}</legend>
    {rows.map((row, index) => <fieldset className="rp-team-rule-node" key={index}>
      <legend>{t('author.contractRow', { n: index + 1 })}</legend>
      {children(row, patch => onChange(rows.map((current, i) => i === index ? { ...current, ...patch } : current)), index)}
      <RemoveRow onClick={() => {
        onRemove?.(index)
        onChange(rows.filter((_row, i) => i !== index))
      }} />
    </fieldset>)}
    <AddRow onClick={() => onChange([...rows, create()])} />
  </fieldset>
}

function CitationSources({ title, value, onChange, personal }) {
  return <RuleRows title={title} rows={value} onChange={onChange}
    create={() => ({ from: personal ? '/evidence' : '/stimulus', id: '/id', ...(personal ? { historical: true } : {}) })}>
    {(row, set) => <>
      <ContractInput label="citationList" value={row.from} pointer root concrete onChange={from => set({ from })} />
      <ContractInput label="citationId" value={row.id} pointer root concrete onChange={id => set({ id })} />
      <Check label={t('author.citationTime')} checked={row.time !== undefined} onChange={enabled => set({ time: enabled ? '/when' : undefined })} />
      {row.time !== undefined ? <ContractInput label="citationTime" value={row.time} pointer root concrete onChange={time => set({ time })} /> : null}
      {personal ? <Check label={t('author.citationHistorical')} checked={row.historical === true} onChange={historical => set({ historical })} /> : null}
    </>}
  </RuleRows>
}

function defaultCitations() {
  return { field: '/beats/*/grounds/*/ref', actor: '/beats/*/who', choices: false,
    catalog: { perActor: '/people/{actor}', entries: [{ from: '/evidence', id: '/id', time: '/when', historical: true }], fixed: [], shared: [] },
    rules: [] }
}

export function CitationFields({ value, onChange, submitTool, schema }) {
  if (!value) return <Check label={t('author.citations')} hint={t('author.citationsHelp')} checked={false}
    onChange={enabled => onChange(enabled ? defaultCitations() : undefined)} />
  const set = patch => onChange({ ...value, ...patch })
  const catalog = value.catalog
  const changeCatalog = patch => set({ catalog: { ...catalog, ...patch } })
  const coordinates = actorCoordinates(value.actor)
  const wholeActor = pathParts(catalog.perActor)
  const missingTemplate = wholeActor.filter(part => part === '{actor}').length !== 1 || wholeActor.some(part => part === '*' || (part.includes('{') && part !== '{actor}'))
  const referenceParts = pathParts(value.field)
  let nativeError = false
  if (value.choices) {
    try {
      const argument = referenceParts.reduce((node, part) => part === '*' ? node?.items : node?.properties?.[part],
        compileSubmitParameters(schema).data)
      nativeError = argument?.type !== 'string' || Boolean(argument.enum)
    } catch { nativeError = true }
  }
  const refError = value.field === value.actor || coordinates.some((part, index) => referenceParts[index] !== part)
    ? t('author.contractCoordinates') : nativeError ? t('author.citationChoicesError') : ''
  return <>
    <Check label={t('author.citations')} hint={t('author.citationsHelp')} checked
      onChange={enabled => { if (!enabled) onChange(undefined) }} />
    <More summary={t('author.citations')} startOpen>
      <ContractInput label="citationActor" value={value.actor} pointer onChange={actor => set({ actor })} />
      <ContractInput label="citationReference" value={value.field} pointer error={refError} onChange={field => set({ field })} />
      <Check label={t('author.citationChoices')} checked={value.choices === true} disabled={!submitTool} onChange={choices => set({ choices })} />
      <ContractInput label="citationActorRoot" value={catalog.perActor} pointer
        error={missingTemplate ? t('author.citationActorRootError') : ''} onChange={perActor => changeCatalog({ perActor })} />
      <CitationSources title="citationEntries" value={catalog.entries} personal onChange={entries => changeCatalog({ entries })} />
      <ContractStringList label="citationFixed" values={catalog.fixed} onChange={fixed => changeCatalog({ fixed })} />
      <CitationSources title="citationShared" value={catalog.shared} onChange={shared => changeCatalog({ shared })} />
      <Check label={t('author.citationForbid')} checked={Boolean(value.forbidActor)}
        onChange={enabled => set({ forbidActor: enabled ? { field: '/player', issueKind: 'user-control' } : undefined })} />
      {value.forbidActor ? <>
        <ContractInput label="scopePointer" value={value.forbidActor.field} pointer root concrete onChange={field => set({ forbidActor: { ...value.forbidActor, field } })} />
        <ContractInput label="citationIssue" value={value.forbidActor.issueKind} onChange={issueKind => set({ forbidActor: { ...value.forbidActor, issueKind } })} />
      </> : null}
      <RuleRows title="citationRules" rows={value.rules} onChange={rules => set({ rules })}
        create={() => ({ when: '/beats/*/departs', count: 2, historicalOnly: true, excludeShared: true, issueKind: 'missing-history', note: '' })}>
        {(rule, patch) => {
          const whenCoordinates = actorCoordinates(rule.when)
          const mismatch = whenCoordinates.length !== coordinates.length || whenCoordinates.some((part, i) => part !== coordinates[i])
          return <>
            <ContractInput label="citationWhen" value={rule.when} pointer error={mismatch ? t('author.contractCoordinates') : ''} onChange={when => patch({ when })} />
            <NumberField label="citationCount" value={rule.count} onChange={count => patch({ count })} />
            <Check label={t('author.citationHistoricalOnly')} checked={rule.historicalOnly === true} onChange={historicalOnly => patch({ historicalOnly })} />
            <Check label={t('author.citationExcludeShared')} checked={rule.excludeShared === true} onChange={excludeShared => patch({ excludeShared })} />
            <ContractInput label="citationIssue" value={rule.issueKind} onChange={issueKind => patch({ issueKind })} />
            <ContractInput label="citationNote" value={rule.note} onChange={note => patch({ note })} />
          </>
        }}
      </RuleRows>
    </More>
  </>
}

function defaultProvenance() {
  return { sourceField: '/source', transcriptSources: ['transcript'], summarySource: 'summary',
    quoteField: '/quote', sourceIdField: '/sourceId', contentFrom: 'quote', dedupeBy: ['/storyTime', '/content'], maxOps: 8 }
}

function defaultArchive() {
  return { requireCoveringSummary: { coversField: '/covers' }, forbidWhen: [{ field: '/weight', equals: 'turning' }],
    requireStatusIn: { field: '/shown', values: ['shown', 'trace'] } }
}

export function ProvenanceFields({ value, enabled, onChange, buffer, clear, setInvalid }) {
  const set = patch => onChange({ ...value, ...patch })
  const archive = value?.archive
  const setArchive = patch => set({ archive: { ...archive, ...patch } })
  const blockers = buffer('provenance/archive')
  const removeBlocker = index => {
    const remaining = typedBuffers.remapKeys(key => removedChildKey(key, blockers, index))
    setInvalid(blockers + '/', false)
    for (const [key, draft] of remaining) {
      if (key.startsWith(blockers + '/') && draft?.form && valueError(draft.form)) setInvalid(key, true)
    }
  }
  return <>
    <Check label={t('author.provenance')} hint={t(enabled ? 'author.provenanceHelp' : 'author.provenanceRequiresAppend')}
      checked={Boolean(value)} disabled={!enabled && !value} onChange={checked => {
        if (!checked) clear('provenance')
        onChange(checked ? defaultProvenance() : undefined)
      }} />
    {value ? <More summary={t('author.provenance')} startOpen>
      <ContractInput label="provenanceSource" value={value.sourceField} pointer concrete onChange={sourceField => set({ sourceField })} />
      <ContractStringList label="provenanceTranscripts" values={value.transcriptSources} required onChange={transcriptSources => set({ transcriptSources })} />
      <ContractInput label="provenanceSummary" value={value.summarySource} onChange={summarySource => set({ summarySource })} />
      <ContractInput label="provenanceQuote" value={value.quoteField} pointer concrete onChange={quoteField => set({ quoteField })} />
      <ContractInput label="provenanceSourceId" value={value.sourceIdField} pointer concrete onChange={sourceIdField => set({ sourceIdField })} />
      <ContractStringList label="provenanceDedupe" values={value.dedupeBy} pointer required onChange={dedupeBy => set({ dedupeBy })} />
      <NumberField label="provenanceMax" value={value.maxOps} onChange={maxOps => set({ maxOps })} />
      <Check label={t('author.provenanceArchive')} checked={Boolean(archive)} onChange={checked => {
        if (!checked) clear('provenance/archive')
        set({ archive: checked ? defaultArchive() : undefined })
      }} />
      {archive ? <>
        <ContractInput label="provenanceCovers" value={archive.requireCoveringSummary.coversField} pointer concrete
          onChange={coversField => setArchive({ requireCoveringSummary: { coversField } })} />
        <ContractInput label="provenanceStatus" value={archive.requireStatusIn.field} pointer concrete
          onChange={field => setArchive({ requireStatusIn: { ...archive.requireStatusIn, field } })} />
        <ContractStringList label="provenanceStatusValues" values={archive.requireStatusIn.values} required
          onChange={values => setArchive({ requireStatusIn: { ...archive.requireStatusIn, values } })} />
        <RuleRows title="provenanceForbid" rows={archive.forbidWhen} onChange={forbidWhen => setArchive({ forbidWhen })}
          create={() => ({ field: '/weight', equals: 'turning' })} onRemove={removeBlocker}>
          {(row, update, index) => {
            const key = blockers + '/' + index
            return <>
              <ContractInput label="provenanceStatus" value={row.field} pointer concrete onChange={field => update({ field })} />
              <fieldset className="rp-team-rule-node"><legend>{t('author.provenanceEquals')}</legend>
                <TypedField bufferKey={key} value={row.equals} onChange={equals => update({ equals })} onInvalid={invalid => setInvalid(key, invalid)} />
              </fieldset>
            </>
          }}
        </RuleRows>
      </> : null}
    </More> : null}
  </>
}
