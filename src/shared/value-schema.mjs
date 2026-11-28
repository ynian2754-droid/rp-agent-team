const VALUE_TYPES = new Set(['any', 'string', 'number', 'integer', 'boolean', 'object', 'array', 'null'])
const SCHEMA_KEYS = new Set(['type', 'properties', 'required', 'items', 'enum', 'minimum', 'maximum', 'oneOf', 'additionalProperties', 'description'])

/** Normalize the deliberately small, data-only value schema supported by RP Team. */
export function normalizeValueSchema(schema, label = 'valueSchema') {
  if (!isRecord(schema)) throw schemaError(`${label} must be an object`)
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYS.has(key)) throw schemaError(`${label} has unsupported key ${key}`)
  }

  const result = {}
  if (schema.description !== undefined) {
    if (typeof schema.description !== 'string') throw schemaError(`${label}.description must be a string`)
    result.description = schema.description
  }
  if (schema.oneOf !== undefined) {
    if (Object.keys(schema).some(key => key !== 'oneOf' && key !== 'description')) {
      throw schemaError(`${label}.oneOf permits only description alongside its branches`)
    }
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length < 2) {
      throw schemaError(`${label}.oneOf must be an array of at least two value schemas`)
    }
    result.oneOf = schema.oneOf.map((branch, index) => normalizeValueSchema(branch, `${label}.oneOf[${index}]`))
    return result
  }
  if (schema.type !== undefined) {
    if (!VALUE_TYPES.has(schema.type)) throw schemaError(`${label}.type must be a supported value type`)
    result.type = schema.type
  }
  if (schema.properties !== undefined) {
    if (!isRecord(schema.properties)) throw schemaError(`${label}.properties must be an object`)
    if (result.type !== undefined && result.type !== 'object' && result.type !== 'any') {
      throw schemaError(`${label}.properties requires type object or any`)
    }
    result.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [
      key, normalizeValueSchema(value, `${label}.properties.${key}`)
    ]))
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some(key => typeof key !== 'string')) {
      throw schemaError(`${label}.required must be an array of property names`)
    }
    if (new Set(schema.required).size !== schema.required.length) throw schemaError(`${label}.required cannot contain duplicates`)
    result.required = [...schema.required]
  }
  if (schema.additionalProperties !== undefined) {
    if (typeof schema.additionalProperties !== 'boolean') throw schemaError(`${label}.additionalProperties must be a boolean`)
    if (result.type !== undefined && result.type !== 'object' && result.type !== 'any') {
      throw schemaError(`${label}.additionalProperties requires type object or any`)
    }
    result.additionalProperties = schema.additionalProperties
  }
  if (schema.items !== undefined) {
    if (result.type !== undefined && result.type !== 'array' && result.type !== 'any') {
      throw schemaError(`${label}.items requires type array or any`)
    }
    result.items = normalizeValueSchema(schema.items, `${label}.items`)
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum)) throw schemaError(`${label}.enum must be an array of JSON values`)
    result.enum = schema.enum.map((value, index) => cloneJson(value, `${label}.enum[${index}]`))
  }
  if (schema.minimum !== undefined) {
    if (!Number.isFinite(schema.minimum)) throw schemaError(`${label}.minimum must be a finite number`)
    result.minimum = schema.minimum
  }
  if (schema.maximum !== undefined) {
    if (!Number.isFinite(schema.maximum)) throw schemaError(`${label}.maximum must be a finite number`)
    result.maximum = schema.maximum
  }
  if (result.minimum !== undefined && result.maximum !== undefined && result.minimum > result.maximum) {
    throw schemaError(`${label}.minimum cannot exceed maximum`)
  }
  if ((result.minimum !== undefined || result.maximum !== undefined)
    && result.type !== undefined && result.type !== 'number' && result.type !== 'integer' && result.type !== 'any') {
    throw schemaError(`${label}.minimum and maximum require type number, integer or any`)
  }
  return result
}

/** The raw native arguments are independent from the handoff's completed response envelope. */
export function submitParameterSchema(handoff) {
  if (handoff?.submitTool !== true) return undefined
  if (handoff.submitSchema) return handoff.submitSchema
  const response = handoff.responseSchema
  return {
    type: 'object',
    properties: {
      summary: { type: 'string' },
      data: response.properties && Object.hasOwn(response.properties, 'data') ? response.properties.data : { type: 'any' }
    },
    required: ['summary', 'data']
  }
}

export function declaresSubmitBatchField(schema, field) {
  return Object.hasOwn(schema?.properties ?? {}, field)
}

export function usesExtendedValueSchema(schema) {
  return Boolean(schema && (schema.type === 'integer' || schema.oneOf || schema.description !== undefined ||
    schema.additionalProperties !== undefined || usesExtendedValueSchema(schema.items) ||
    Object.values(schema.properties ?? {}).some(usesExtendedValueSchema)))
}

/** Convert the shared raw input schema into DSH's implicit argument property map. */
export function compileSubmitParameters(rawSchema, label = 'submitSchema') {
  const schema = normalizeValueSchema(rawSchema, label)
  if (schema.type !== 'object' || schema.items || schema.enum || schema.oneOf || schema.minimum !== undefined || schema.maximum !== undefined) {
    throw schemaError(`${label} must describe an object argument map with properties and required keys`)
  }
  if (schema.additionalProperties === false) {
    throw schemaError(`${label}.additionalProperties cannot close the native root argument map; put closed fields inside an object argument`)
  }
  return compileParameterProperties(schema, label)
}

function compileParameterProperties(schema, label) {
  const properties = schema.properties ?? {}
  const required = new Set(schema.required)
  const keys = new Set([...Object.keys(properties), ...required])
  return Object.fromEntries([...keys].map(key => {
    const declared = Object.hasOwn(properties, key)
    if (!declared && schema.additionalProperties === false) {
      throw schemaError(`${label}.required includes undeclared property ${key} in a closed object`)
    }
    return [key, {
      ...compileParameterValue(declared ? properties[key] : {}, `${label}.properties.${key}`),
      ...(required.has(key) ? { required: true } : {})
    }]
  }))
}

function compileParameterValue(schema, label) {
  const description = schema.description === undefined ? {} : { description: schema.description }
  if (schema.oneOf) return { oneOf: schema.oneOf.map((branch, index) => compileParameterValue(branch, `${label}.oneOf[${index}]`)), ...description }
  if (schema.minimum !== undefined || schema.maximum !== undefined) {
    throw schemaError(`${label} minimum/maximum are not supported by native tool arguments; use a separate responseSchema constraint`)
  }
  const object = Boolean(schema.properties || schema.required?.length || schema.additionalProperties !== undefined)
  const array = Boolean(schema.items)
  const type = schema.type && schema.type !== 'any' ? schema.type : object ? 'object' : array ? 'array' : 'json'
  if ((object && type !== 'object') || (array && type !== 'array')) throw schemaError(`${label} combines incompatible native argument shapes`)
  if (schema.enum && (!['string', 'number', 'integer', 'boolean', 'null'].includes(type) ||
    !schema.enum.length || schema.enum.some(value => !matchesType(value, type)))) {
    throw schemaError(`${label}.enum requires a nonempty list of values matching a single native scalar type`)
  }
  return {
    type,
    ...description,
    ...(schema.enum ? { enum: schema.enum } : {}),
    ...(schema.items ? { items: compileParameterValue(schema.items, `${label}.items`) } : {}),
    ...(type === 'object' ? {
      additionalProperties: schema.additionalProperties !== false,
      ...(schema.properties || schema.required?.length ? { properties: compileParameterProperties(schema, label) } : {})
    } : {})
  }
}

/** Return validation issues with JSON-Pointer paths relative to the supplied value. */
export function validateValueSchema(value, schema) {
  if (schema === undefined) return []
  const normalized = normalizeValueSchema(schema)
  const issues = []
  validate(value, normalized, '', issues)
  return issues
}

const MAX_REPORTED_ISSUES = 8

/**
 * Join validation issues into one message so a model can fix a whole value in one retry instead of one field per
 * call. Each issue reads `${prefix}${path} ${message}`; past `limit` the rest are counted.
 */
export function formatValueIssues(issues, { prefix = '', emptyPath = '', limit = MAX_REPORTED_ISSUES } = {}) {
  const shown = issues.slice(0, limit).map(issue => `${prefix}${issue.path || emptyPath} ${issue.message}`)
  const more = issues.length - shown.length
  return `${shown.join('; ')}${more > 0 ? `; and ${more} more problem${more === 1 ? '' : 's'}` : ''}`
}

const MAX_LISTED_ENUM_VALUES = 16
const MAX_SCHEMA_DESCRIPTION = 1600

/**
 * A compact, model-readable shape of a value schema: `{name*: string, tags: [string], kind: "a"|"b"}`.
 * `*` marks a required key. Long schemas are cut at MAX_SCHEMA_DESCRIPTION characters.
 */
export function describeValueSchema(schema) {
  const text = describe(normalizeValueSchema(schema))
  return text.length > MAX_SCHEMA_DESCRIPTION ? `${text.slice(0, MAX_SCHEMA_DESCRIPTION - 1)}…` : text
}

function describe(schema) {
  if (schema.oneOf) return `oneOf(${schema.oneOf.map(describe).join(' | ')})`
  if (schema.enum) return listEnum(schema.enum, ' | ')
  if (schema.properties || schema.required?.length) {
    const required = new Set(schema.required ?? [])
    const keys = [...new Set([...Object.keys(schema.properties ?? {}), ...required])]
    return `{${keys.map(key => `${key}${required.has(key) ? '*' : ''}: ${schema.properties?.[key] ? describe(schema.properties[key]) : 'any'}`).join(', ')}}`
  }
  if (schema.items) return `[${describe(schema.items)}]`
  const range = schema.minimum !== undefined || schema.maximum !== undefined
    ? ` ${schema.minimum ?? ''}..${schema.maximum ?? ''}` : ''
  return `${schema.type ?? 'any'}${range}`
}

function listEnum(values, separator) {
  const shown = values.slice(0, MAX_LISTED_ENUM_VALUES).map(value => JSON.stringify(value))
  const more = values.length - shown.length
  return `${shown.join(separator)}${more > 0 ? `${separator}… (${more} more)` : ''}`
}

/** Resolve a nested schema for a value addressed by a JSON Pointer. */
export function valueSchemaAtPath(schema, segments) {
  let current = schema
  for (const segment of segments) {
    if (!current) return undefined
    if (current.properties && Object.hasOwn(current.properties, segment)) {
      current = current.properties[segment]
    } else if (current.items && /^\d+$/u.test(segment)) {
      current = current.items
    } else {
      return undefined
    }
  }
  return current
}

function validate(value, schema, path, issues) {
  if (schema.oneOf) {
    const matches = schema.oneOf.filter(branch => {
      const branchIssues = []
      validate(value, branch, path, branchIssues)
      return branchIssues.length === 0
    }).length
    if (matches !== 1) issues.push({ path, message: `must match exactly one oneOf branch (matched ${matches})` })
    return
  }
  if (schema.type && !matchesType(value, schema.type)) {
    issues.push({ path, message: `must be ${schema.type}` })
    return
  }
  if (schema.enum && !schema.enum.some(candidate => jsonEqual(candidate, value))) {
    issues.push({ path, message: `must be one of ${listEnum(schema.enum, ', ')}` })
  }
  if (schema.minimum !== undefined || schema.maximum !== undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push({ path, message: 'must be a finite number' })
    } else {
      if (schema.minimum !== undefined && value < schema.minimum) issues.push({ path, message: `must be at least ${schema.minimum}` })
      if (schema.maximum !== undefined && value > schema.maximum) issues.push({ path, message: `must be at most ${schema.maximum}` })
    }
  }
  if (schema.required?.length || schema.properties || schema.additionalProperties !== undefined) {
    if (!isRecord(value)) {
      issues.push({ path, message: 'must be an object' })
    } else {
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(value, key)) issues.push({ path: joinPointer(path, key), message: 'is required' })
      }
      for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
        if (Object.hasOwn(value, key)) validate(value[key], childSchema, joinPointer(path, key), issues)
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(schema.properties ?? {}, key)) issues.push({ path: joinPointer(path, key), message: 'is not a declared property' })
        }
      }
    }
  }
  if (schema.items) {
    if (!Array.isArray(value)) {
      issues.push({ path, message: 'must be an array' })
    } else {
      value.forEach((item, index) => validate(item, schema.items, joinPointer(path, String(index)), issues))
    }
  }
}

function matchesType(value, type) {
  if (type === 'any') return true
  if (type === 'null') return value === null
  if (type === 'object') return isRecord(value)
  if (type === 'array') return Array.isArray(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'integer') return Number.isInteger(value)
  return typeof value === type
}

function cloneJson(value, label) {
  if (!isJsonValue(value)) throw schemaError(`${label} must be a JSON value`)
  return JSON.parse(JSON.stringify(value))
}

export function isJsonValue(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object' || seen.has(value)) return false
  const isArray = Array.isArray(value)
  const prototype = Object.getPrototypeOf(value)
  if (!isArray && prototype !== null && prototype !== Object.prototype) return false
  seen.add(value)
  const values = isArray ? [...value] : Object.values(value)
  const valid = values.every(item => isJsonValue(item, seen))
  seen.delete(value)
  return valid
}

function jsonEqual(left, right) { return stableJson(left) === stableJson(right) }
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}
function joinPointer(parent, segment) { return `${parent}/${segment.replace(/~/g, '~0').replace(/\//g, '~1')}` }
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function schemaError(message) { return Object.assign(new Error(message), { code: 'RP_TEAM_INVALID_CONFIG' }) }
