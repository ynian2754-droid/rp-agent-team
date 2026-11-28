import { React } from './react.js'
import { t } from './i18n.js'
import { Check, Field, More } from './fields.jsx'
import { ValueSchemaEditor } from './value-schema-editor.jsx'
import { PathPicker } from './path-picker.jsx'
import { TypedField, typedBuffers } from './typed-field.jsx'
import { pruneHandoffReferences, setBatchSubmitField } from './editor-model.js'
import { declaresSubmitBatchField, submitParameterSchema } from '../shared/value-schema.mjs'
import { CitationFields, ProvenanceFields, SubmitBatchFields, submitSchemaError } from './submission-contract-fields.jsx'
import { allowsSummarylessSubmit, handoffMode, memberOption } from '../shared/extensions/lived-history.mjs'

export function HandoffEditor({ member, config, edit, conversationId, setInvalid }) {
  const handoffs = member.communication.handoffs || []
  const bufferKey = (id, field) => `${conversationId}/${member.id}/${id}${field ? `/${field}` : ''}`
  const invalid = (id, key, value) => setInvalid?.(`handoff-${id}-${key}`, value)
  const clearBuffer = (id, field) => {
    const key = bufferKey(id, field)
    typedBuffers.removeWhere(path => path === key || path.startsWith(`${key}/`))
    invalid(id, field ? key : key + '/', false)
  }
  const change = (next, prune = false) => {
    const result = prune ? pruneHandoffReferences(next) : next
    if (prune) {
      for (const item of handoffs) {
        const kept = result.find(other => other.id === item.id)
        if (!kept) clearBuffer(item.id)
        else if (item.redo?.review && !kept.redo?.review) clearBuffer(item.id, 'redo')
      }
    }
    edit({ communication: { ...member.communication, handoffs: result } })
  }
  const update = (id, patch, prune) => change(handoffs.map(item => item.id === id ? { ...item, ...patch } : item), prune)
  const changeMode = (item, mode) => {
    const prune = item.mode === 'await' && mode !== 'await' && Boolean(item.verdict)
    if (mode === 'notify' && !item.submitTool) clearBuffer(item.id, 'response')
    if (mode !== 'await' && item.redo?.review && !prune) clearBuffer(item.id, 'redo')
    if (mode === 'notify' && item.provenance) clearBuffer(item.id, 'provenance')
    const submitSchema = mode === 'notify' && item.submitSchema
      ? ['writes', 'appends'].reduce((schema, field) => declaresSubmitBatchField(schema, field) ? setBatchSubmitField(schema, field, false) : schema, item.submitSchema)
      : item.submitSchema
    if (submitSchema !== item.submitSchema) clearBuffer(item.id, 'submit')
    update(item.id, {
      mode,
      ...(mode === 'notify' ? { terminal: undefined, verdict: undefined, submitSchema, provenance: undefined } : {}),
      ...(mode !== 'await' ? { autoPublish: undefined, parallel: undefined, group: undefined, redo: undefined, citations: undefined } : {})
    }, prune)
  }
  const fields = schema => {
    const result = [{ path: '/summary', label: t('author.summary') }, { path: '/data', label: t('author.payload') }]
    const walk = (item, path) => { for (const [name, child] of Object.entries(item?.properties || {})) { const next = `${path}/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`; result.push({ path: next, label: next }); walk(child, next) } }
    walk(schema, ''); return result
  }
  return <section className="rp-team-block">
    <div className="rp-team-state-section-head"><h3>{t('author.handoffs')}</h3><button type="button" className="rp-team-quiet is-bordered" disabled={!config.agents.length} onClick={() => change([...handoffs, {
      id: `handoff-${crypto.randomUUID()}`, to: config.agents.find(agent => agent.id !== member.id)?.id || member.id, mode: 'notify', timeoutMs: 300000, onFailure: 'return_error'
    }])}>{t('author.addHandoff')}</button></div>
    <p className="rp-team-note">{t('author.handoffHelp')}</p>
    {handoffs.map((item, index) => {
      const target = config.agents.find(agent => agent.id === item.to)
      const apply = (patch, prune) => update(item.id, patch, prune)
      const buffer = field => bufferKey(item.id, field)
      const setFieldInvalid = (key, value) => invalid(item.id, key, value)
      const clear = field => clearBuffer(item.id, field)
      return <details className="rp-team-author-card" key={item.id} open>
        <summary>{t('author.handoffNumber', { n: index + 1 })} · {target?.name || item.to}</summary>
        <div className="rp-team-author-card-body">
          <Field label={t('author.handoffTarget')}><select value={item.to} onChange={event => apply({ to: event.target.value })}>{config.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></Field>
          {item.extensionRole ? <Field label={t('author.handoffExtensionRole')}><input value={item.extensionRole} readOnly /></Field> : null}
          <Field label={t('author.continueMode')}><select value={item.mode} onChange={event => changeMode(item, event.target.value)}>{['notify', 'await', 'resume'].map(mode => <option key={mode} value={mode}>{t(`author.mode.${mode}`)}</option>)}</select></Field>
          <p className="rp-team-note">{t(`author.modeHint.${item.mode}`)}</p>
          {item.mode !== 'notify' ? <Field label={t('author.waitSeconds')}><input type="number" min="1" value={(item.timeoutMs || 300000) / 1000} onChange={event => apply({ timeoutMs: Number(event.target.value) * 1000 })} /></Field> : null}
          <Field label={t('author.handoffFailure')}><select value={item.onFailure || 'return_error'} onChange={event => apply({ onFailure: event.target.value })}><option value="return_error">{t('author.returnError')}</option><option value="stop">{t('author.stopRun')}</option></select></Field>
          <Check label={t('author.handoffReferences')} hint={t('author.handoffReferencesHelp')} checked={item.references === true} onChange={checked => apply({ references: checked ? true : undefined })} />
          {item.mode !== 'notify' ? <Check label={t('author.handoffTerminal')} hint={t('author.handoffTerminalHelp')} checked={item.terminal === true} onChange={checked => apply({ terminal: checked ? true : undefined, ...(checked && !item.responseSchema ? { responseSchema: { type: 'any' } } : {}) })} /> : null}
          {item.mode === 'await' ? <Check label={t('author.handoffParallel')} hint={t('author.handoffParallelHelp')} checked={Boolean(item.group) || item.parallel === true} disabled={Boolean(item.group)} onChange={checked => apply({ parallel: checked ? true : undefined })} /> : null}
          <SubmitControls item={item} target={target} config={config} apply={apply} buffer={buffer} clear={clear} setInvalid={setFieldInvalid} />
          {item.mode === 'await' ? <CitationFields value={item.citations} submitTool={item.submitTool}
            schema={item.submitTool ? submitParameterSchema(item) : undefined}
            onChange={citations => apply({ citations, ...(citations && !item.responseSchema ? { responseSchema: { type: 'any' } } : {}) })} /> : null}
          {item.mode !== 'notify' ? <VerdictControls item={item} handoffs={handoffs} agents={config.agents} apply={apply} /> : null}
          {item.mode === 'await' && !item.group ? <RedoControls item={item} handoffs={handoffs} apply={apply} buffer={buffer} clear={clear} setInvalid={setFieldInvalid} /> : null}
          {(item.mode === 'notify' && !item.submitTool ? ['request'] : ['request', 'response']).map(direction => <More key={direction} summary={t(`author.${direction}Rules`)}>
            <ValueSchemaEditor value={item[`${direction}Schema`] || { type: 'any' }} bufferKey={buffer(direction)} onChange={schema => apply({ [`${direction}Schema`]: schema })}
              onInvalid={setFieldInvalid} />
            <PathPicker fields={fields(item[`${direction}Schema`])} label={t('author.deliverFields')} value={item[`${direction}Selectors`]} onChange={selectors => apply({ [`${direction}Selectors`]: selectors })} />
          </More>)}
          <button type="button" className="rp-team-link is-danger" onClick={() => change(handoffs.filter(other => other.id !== item.id), true)}>{t('author.removeHandoff')}</button>
        </div>
      </details>
    })}
  </section>
}

function SubmitControls({ item, target, config, apply, buffer, clear, setInvalid }) {
  const managed = Boolean(config.extensions && (handoffMode(item, 'simulation') && memberOption(target, 'typedSimulation') ||
    allowsSummarylessSubmit({ ...item, submitSchema: undefined }, target)))
  const responseSchema = item.responseSchema || { type: 'any' }
  const defaultSchema = () => submitParameterSchema({ submitTool: true, responseSchema })
  const schemaError = item.submitTool
    ? submitSchemaError(item.submitSchema ?? defaultSchema(), !allowsSummarylessSubmit(item, target))
    : ''
  const updateSchema = submitSchema => {
    if (item.provenance && !declaresSubmitBatchField(submitSchema, 'appends')) {
      clear('provenance')
      apply({ submitSchema, provenance: undefined })
    } else apply({ submitSchema })
  }
  return <>
    <Check label={t('author.handoffSubmitTool')} hint={t(managed ? 'author.handoffSubmitManaged' : 'author.handoffSubmitToolHelp')}
      checked={item.submitTool === true} disabled={managed} onChange={checked => {
        if (!checked) {
          clear('submit')
          clear('provenance')
          if (item.mode === 'notify') clear('response')
        }
        apply(checked ? { submitTool: true, responseSchema } : {
          submitTool: undefined, submitSchema: undefined, provenance: undefined,
          ...(item.citations?.choices ? { citations: { ...item.citations, choices: false } } : {})
        })
      }} />
    {item.submitTool ? <>
      <Check label={t('author.handoffSubmitOverride')} checked={item.submitSchema !== undefined} onChange={checked => {
        if (!checked) clear('submit')
        updateSchema(checked ? defaultSchema() : undefined)
      }} />
      {item.mode !== 'notify' ? <>
        <SubmitBatchFields schema={item.submitSchema} fallback={defaultSchema()} onChange={schema => {
          clear('submit')
          updateSchema(schema)
        }} />
        <ProvenanceFields value={item.provenance} enabled={declaresSubmitBatchField(item.submitSchema, 'appends')}
          onChange={provenance => apply({ provenance })} buffer={buffer} clear={clear} setInvalid={setInvalid} />
      </> : null}
      {item.submitSchema !== undefined ? <Field label={t('author.handoffSubmitSchema')} hint={t('author.handoffSubmitSchemaHelp')} error={schemaError}>
        <TypedField chooseType={false} value={item.submitSchema} bufferKey={buffer('submit')} onChange={updateSchema}
          onInvalid={value => setInvalid(buffer('submit'), value)} />
      </Field> : schemaError ? <p className="rp-team-field-error" role="alert">{schemaError}</p> : null}
    </> : null}
  </>
}

function VerdictControls({ item, handoffs, agents, apply }) {
  const enabled = item.verdict !== undefined
  const quoteFrom = item.verdict?.quoteFrom
  const pointerInvalid = quoteFrom !== undefined && quoteFrom !== '' && (!quoteFrom.startsWith('/') || /~(?![01])/u.test(quoteFrom))
  const group = item.group?.trim()
  const lanes = group ? handoffs.filter(rule => rule.group?.trim() === group) : []
  const targets = new Set(lanes.map(rule => rule.to))
  const dependsOnPeer = (target, seen = new Set()) => {
    if (seen.has(target)) return false
    seen.add(target)
    return (agents.find(agent => agent.id === target)?.execution.after || []).some(peer => targets.has(peer) || dependsOnPeer(peer, seen))
  }
  const groupError = !group ? '' : lanes.length < 2 ? t('author.handoffGroupSizeError')
    : targets.size !== lanes.length || lanes.some(rule => dependsOnPeer(rule.to)) ? t('author.handoffGroupTargetError') : ''
  return <>
    <Check label={t('author.handoffVerdict')} hint={t('author.handoffVerdictHelp')} checked={enabled}
      onChange={checked => apply(checked ? { verdict: {} } : { verdict: undefined, group: undefined }, !checked)} />
    {enabled ? <>
      <Check label={t('author.handoffQuoteCheck')} checked={quoteFrom !== undefined}
        onChange={checked => apply({ verdict: checked ? { quoteFrom: '' } : {} })} />
      {quoteFrom !== undefined ? <Field label={t('author.handoffQuoteFrom')} hint={t('author.handoffQuoteFromHelp')} error={pointerInvalid ? t('author.handoffQuotePointerError') : ''}>
        <input spellCheck={false} value={quoteFrom} onChange={event => apply({ verdict: { quoteFrom: event.target.value } })} />
      </Field> : null}
      {item.mode === 'await' && !item.redo ? <Field label={t('author.handoffGroup')} hint={t('author.handoffGroupHelp')} error={groupError}>
        <input value={item.group ?? ''} onChange={event => {
          const name = event.target.value
          apply({ group: name.trim() ? name : undefined, ...(name.trim() && item.parallel === false ? { parallel: undefined } : {}) }, !name.trim() && Boolean(group))
        }} />
      </Field> : null}
    </> : null}
  </>
}

function RedoControls({ item, handoffs, apply, buffer, clear, setInvalid }) {
  const redo = item.redo
  const change = patch => apply({ redo: { ...redo, ...patch } })
  const reviewer = handoffs.find(rule => rule.id === redo?.review)
  const reviewers = handoffs.filter(rule => rule.mode === 'await' && rule.verdict && !createsReviewCycle(item.id, rule, handoffs))
  const reviewGroup = reviewer?.group?.trim()
  const reviewLanes = reviewGroup ? handoffs.filter(rule => rule.group?.trim() === reviewGroup) : [reviewer]
  const missingReferences = hasSelfReference(redo?.reviewRequest) && reviewLanes.some(rule => !rule?.references)
  const invalidReviewer = redo?.review && !reviewers.includes(reviewer)
  return <>
    <Check label={t('author.handoffRedo')} checked={redo !== undefined} onChange={checked => {
      if (!checked) clear('redo')
      apply({ redo: checked ? { retryFailed: 1 } : undefined })
    }} />
    {redo ? <>
      <RedoCount label={t('author.handoffRetryFailed')} value={redo.retryFailed ?? 0} onChange={retryFailed => change({ retryFailed })} />
      <Field label={t('author.handoffRedoReview')} error={invalidReviewer ? t('author.handoffRedoReviewError') : ''}>
        <select value={redo.review ?? ''} onChange={event => {
          const review = event.target.value
          if (review) change({ review, reviewRequest: redo.reviewRequest === undefined ? {} : redo.reviewRequest })
          else {
            clear('redo')
            apply({ redo: { retryFailed: redo.retryFailed } })
          }
        }}>
          <option value="">{t('author.handoffRedoNoReview')}</option>
          {invalidReviewer ? <option value={redo.review} disabled>{redo.review}</option> : null}
          {reviewers.map(rule => <option key={rule.id} value={rule.id}>{rule.id}</option>)}
        </select>
      </Field>
      {redo.review ? <>
        <Field label={t('author.handoffRedoReviewRequest')} hint={t('author.handoffRedoReviewRequestHelp')} error={missingReferences ? t('author.handoffRedoReferenceError') : ''}>
          <TypedField value={redo.reviewRequest === undefined ? {} : redo.reviewRequest} bufferKey={buffer('redo')}
            onChange={reviewRequest => change({ reviewRequest })} onInvalid={value => setInvalid(buffer('redo'), value)} />
        </Field>
        <RedoCount label={t('author.handoffRedoMax')} value={redo.maxRedo ?? 0} onChange={maxRedo => change({ maxRedo })} />
        {redo.maxRedo > 0 || redo.issuesField !== undefined ? <Field label={t('author.handoffRedoIssuesField')}
          error={redo.maxRedo > 0 && !redo.issuesField?.trim() ? t('author.handoffRedoIssuesError') : ''}>
          <input value={redo.issuesField ?? ''} onChange={event => change({ issuesField: event.target.value.trim() ? event.target.value : undefined })} />
        </Field> : null}
      </> : null}
    </> : null}
  </>
}

function RedoCount({ label, value, onChange }) {
  const error = Number.isSafeInteger(value) && value >= 0 ? '' : t('author.handoffCountError')
  return <Field label={label} error={error}><input type="number" min="0" step="1" value={value}
    onChange={event => onChange(event.target.value === '' ? '' : Number(event.target.value))} /></Field>
}

function createsReviewCycle(sourceId, reviewer, handoffs) {
  const seen = new Set()
  for (let next = reviewer; next && !seen.has(next.id); next = handoffs.find(rule => rule.id === next.redo?.review)) {
    if (next.id === sourceId) return true
    seen.add(next.id)
  }
  return false
}

function hasSelfReference(value) {
  return value === '$self' || Boolean(value && typeof value === 'object' && Object.values(value).some(hasSelfReference))
}
