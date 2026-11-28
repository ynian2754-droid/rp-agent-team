import { isDeepStrictEqual } from 'node:util'
import { MISSING, parsePointer, readPath } from './handoff-refs.mjs'

const allow = () => true
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const at = (value, pointer) => readPath(value, parsePointer(pointer) ?? [])
const append = (path, key) => `${path}/${String(key).replace(/~/gu, '~0').replace(/\//gu, '~1')}`
const usableName = name => typeof name === 'string' && Boolean(name.trim())

export function resolveKnowledgeSubjects(subjects, { requestData, characterName } = {}) {
  const selected = 'fixed' in subjects ? subjects.fixed
    : 'fromRequest' in subjects ? at(requestData, subjects.fromRequest) : characterName
  const list = typeof selected === 'string' ? [selected] : selected
  if (!Array.isArray(list) || !list.length || !list.every(usableName)) return undefined
  return [...new Set(list)]
}

export function knowledgeRecordActive(record, scope, isReadable = allow) {
  return isRecord(record) && isReadable('/active') && record.active !== false &&
    Object.entries(scope.activeWhen ?? {}).every(([path, expected]) => isReadable(path) && isDeepStrictEqual(at(record, path), expected))
}

/** Determine each subject's effective view after the caller has projected normal state ACL. */
export function knowledgeViews(record, subjects, scope, { content, isReadable = allow, allowBlankView = false } = {}) {
  if (!subjects.length || !knowledgeRecordActive(record, scope, isReadable)) return undefined
  const fallback = isReadable('/content') ? content ?? record.content : undefined
  const views = []
  for (const subject of subjects) {
    const view = subjectView(record, subject, scope, fallback, isReadable, allowBlankView)
    if (!view) return undefined
    views.push({ subject, ...view })
  }
  return scope.sameView && !knowledgeViewsMatch(views) ? undefined : views
}

export function knowledgeViewsMatch(views) {
  return views.every(view => view.text === views[0]?.text)
}

function subjectView(record, subject, scope, fallback, isReadable, allowBlankView) {
  let listView
  for (const rule of scope.knowers) {
    const entries = at(record, rule.list)
    if (!Array.isArray(entries)) continue
    for (const [index, entry] of entries.entries()) {
      const prefix = append(rule.list, index)
      if (rule.who === undefined) {
        if (entry === subject && isReadable(prefix) && typeof fallback === 'string') listView = { text: fallback }
        continue
      }
      if (at(entry, rule.who) !== subject || !isReadable(prefix + rule.who) || !isReadable(prefix + rule.mode) ||
        !isReadable(prefix + rule.view)) continue
      const mode = at(entry, rule.mode)
      const text = at(entry, rule.view)
      const known = (scope.knowingModes ?? []).includes(mode)
      const conditional = (scope.conditionalModes ?? []).some(option => option.mode === mode && option.requires === 'view')
      if (conditional && typeof text === 'string' && (allowBlankView ? text : text.trim())) return { text, entry }
      if (!known) continue
      if (typeof text === 'string') return { text, entry }
      if ((text === MISSING || text === null) && typeof fallback === 'string') return { text: fallback, entry }
    }
  }
  return listView
}

export function filterKnowledgePersonal(value, { privateField, doneField }, {
  multi = false, onPrivate, isReadable = allow, path = ''
} = {}) {
  function visit(current, prefix) {
    if (Array.isArray(current)) return current.map((item, index) => visit(item, append(prefix, index))).filter(item => item !== undefined)
    if (!isRecord(current)) return current
    if (multi && privateField !== undefined && (!isReadable(prefix + privateField) || at(current, privateField) === true)) {
      onPrivate?.()
      return undefined
    }
    if (doneField !== undefined) {
      const done = at(current, doneField)
      if (!isReadable(prefix + doneField) || (done !== MISSING && done)) return undefined
    }
    return Object.fromEntries(Object.entries(current).flatMap(([key, item]) => {
      const visible = visit(item, append(prefix, key))
      return visible === undefined ? [] : [[key, visible]]
    }))
  }
  return visit(value, path)
}

export function projectScopedRecords(scope, subjects, records = [], subjectMaps = {}, {
  isReadable = allow, isSubjectReadable = allow
} = {}) {
  const visibleRecords = records.flatMap((record, index) => {
    const views = knowledgeViews(record, subjects, scope, { isReadable: path => isReadable(index, path) })
    if (!views) return []
    const visible = structuredClone(record)
    for (const { list } of scope.knowers) removePointer(visible, list)
    const texts = Object.fromEntries(views.map(({ subject, text }) => [subject, text]))
    if (knowledgeViewsMatch(views)) visible.content = views[0].text
    else {
      delete visible.content
      visible.views = texts
    }
    return [visible]
  })
  const visibleMaps = Object.fromEntries((scope.subjectMaps ?? []).flatMap(spec => {
    const map = Object.hasOwn(subjectMaps, spec.path) ? subjectMaps[spec.path] : undefined
    if (!isRecord(map)) return []
    const rows = subjects.flatMap(subject => {
      if (!Object.hasOwn(map, subject)) return []
      const value = filterKnowledgePersonal(map[subject], spec, {
        multi: subjects.length > 1, isReadable: isSubjectReadable, path: append(spec.path, subject)
      })
      return value === undefined ? [] : [[subject, value]]
    })
    return [[spec.path, Object.fromEntries(rows)]]
  }))
  return { scope: scope.id, subjects, records: visibleRecords, subjectMaps: visibleMaps }
}

function removePointer(record, path) {
  const parts = parsePointer(path)
  if (!parts?.length) return
  const leaf = parts.pop()
  const container = readPath(record, parts)
  if (container !== null && typeof container === 'object' && Object.hasOwn(container, leaf)) delete container[leaf]
}
