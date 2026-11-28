import { validateArgs } from '@deepseek-ai/dsh-tools'

// A model that writes one large nested submission sometimes miscounts the closing brackets at its end: the content is
// complete, one closer is missing or doubled. DSH then ends the step with MALFORMED_RESPONSE and the arguments text.
// When exactly one way of restoring that single closer yields arguments the tool accepts, the host can submit them.

const MAX_LENGTH = 200_000
const MAX_CANDIDATES = 5_000
const VALID_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't'])

/** The tool name and arguments text DSH attaches to a malformed tool call, or undefined for any other failure. */
export function malformedToolCall(message) {
  const match = /^Tool call "([^"]+)": ([\s\S]*?)\n\nReceived arguments:\n([\s\S]*)$/u.exec(String(message ?? ''))
  return match ? { tool: match[1], error: match[2], args: match[3] } : undefined
}

/** The same string-literal repair DSH applies before parsing: escape raw control characters, keep only valid escapes. */
function repairStrings(text) {
  let out = ''
  let inString = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (!inString) {
      out += char
      if (char === '"') inString = true
      continue
    }
    if (char === '"') { out += char; inString = false; continue }
    if (char === '\\') {
      const next = text[index + 1]
      if (next === 'u' && /^[0-9a-fA-F]{4}$/u.test(text.slice(index + 2, index + 6))) { out += text.slice(index, index + 6); index += 5; continue }
      if (next !== undefined && VALID_ESCAPES.has(next)) { out += char + next; index += 1; continue }
      out += '\\\\'
      continue
    }
    const code = char.codePointAt(0)
    out += code <= 0x1f ? '\\u' + code.toString(16).padStart(4, '0') : char
  }
  return out
}

/** Closer positions, the places a closer may follow a value, and the brackets still open at the end. */
function scan(text) {
  const open = []
  const closers = []
  const slots = new Set()
  let inString = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      if (char === '\\') index++
      else if (char === '"') { inString = false; slots.add(index + 1) }
      continue
    }
    if (char === '"') inString = true
    else if (char === '{' || char === '[') open.push(char)
    else if (char === '}' || char === ']') { open.pop(); closers.push(index); slots.add(index + 1) }
    else if (/[0-9el]/u.test(char) && /[\s,}\]]/u.test(text[index + 1] ?? ' ')) slots.add(index + 1)
  }
  return { open, closers, slots: [...slots] }
}

/**
 * Restore one missing or extra closing bracket. `accept(value)` decides whether a parsed candidate is a valid
 * submission. Returns { value, kind, at } for exactly one distinct accepted value, otherwise { reason, candidates }.
 */
export function repairClosers(text, accept) {
  if (typeof text !== 'string' || !text.trim()) return { reason: 'no-candidate', candidates: 0 }
  if (text.length > MAX_LENGTH) return { reason: 'too-large', candidates: 0 }
  const source = repairStrings(text)
  const { open, closers, slots } = scan(source)
  const tries = []
  if (open.length) {
    const closer = open.at(-1) === '{' ? '}' : ']'
    for (const at of slots) tries.push({ kind: 'insert', at, text: source.slice(0, at) + closer + source.slice(at) })
  }
  for (const at of closers) tries.push({ kind: 'delete', at, text: source.slice(0, at) + source.slice(at + 1) })
  if (tries.length > MAX_CANDIDATES) return { reason: 'too-large', candidates: 0 }
  const accepted = new Map()
  for (const candidate of tries) {
    let value
    try { value = JSON.parse(candidate.text) } catch { continue }
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !accept(value)) continue
    const key = JSON.stringify(value)
    if (!accepted.has(key)) accepted.set(key, { value, kind: candidate.kind, at: candidate.at })
  }
  if (accepted.size === 1) return [...accepted.values()][0]
  return { reason: accepted.size ? 'ambiguous' : 'no-candidate', candidates: accepted.size }
}

/** Restore one closer in a tool call's arguments against that tool's DSH parameter specification. */
export function repairToolArguments(text, parameters) {
  return repairClosers(text, value => validateArgs(parameters, value).length === 0)
}
