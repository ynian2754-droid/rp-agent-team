import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const kinds = ['chineseLiterals', 'handoffNames', 'coreIdentifiers', 'statePathsAndCollections']
const identifier = /lived[- ]?history|recoverSkippedDraftReview/iu
const han = /\p{Script=Han}/u
const handoff = /(?<![\w-])(?:ask-world|ask-file|ask-sim-1|ask-sim-2|check-sim|check-draft(?:-presentation)?)(?![\w-])/igu
const statePath = /\/(?:canon\/(?:world|events|hidden)|situations|selves|memories|practices|readings|story\/(?:notes|direction|packs|settings-log))(?![\w-])/gu
const collectionIds = new Set(['events', 'hidden'])
const ratchetIdentifiers = new Set([
  'worldTurn', 'worldStart', 'worldSubmit', 'worldSubmitReady', 'worldResultFields', 'simulation',
  'simulationSubmitParameters', 'chronicle', 'chronicleSource', 'scopedReview', 'singleGroup', 'packSource',
  'directDraftReview', 'writerPresentationReview', 'writerPresentation', 'requestWorldWithPresentation',
  'isAdjudicationHandoff', 'parallelDraftReviewLanes', 'chooseRecoveryReview', 'recoverDraftReview'
])

const migration = 'src/shared/migrations/lived-history-flags.mjs'
const chineseAllowlist = new Set(['src/host/author-state.mjs', 'src/shared/author-examples.mjs'])
const referenceExample = '): every handoff result you receive carries a ref such as "ask-file#1" (your 1st ask-file request this run). In data for a handoff marked references:true you may write {"$ref": "ask-file#1"} instead of copying that result\'s data; add "pointer": "/groups" to take one part of it, or "side": "request" to forward the data you sent in that request. The host replaces the reference with the exact original before validation, so never re-type what a reference can carry. Only requests you sent in this run can be referenced.'

const emptyCounts = () => Object.fromEntries(kinds.map(kind => [kind, 0]))

function* sources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* sources(path)
    else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|json)$/u.test(entry.name)) yield path
  }
}

function scan(path, sourceRoot) {
  const file = relative(sourceRoot, path).split(sep).join('/')
  const counts = emptyCounts()
  const locations = []
  const ratchet = {}
  if (file === migration) return { file, counts, locations, ratchet }
  const extension = file.startsWith('src/host/extensions/lived-history/') ||
    file === 'src/shared/extensions/lived-history.mjs'
  const core = !file.startsWith('src/host/extensions/') && !file.startsWith('src/shared/extensions/')
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)

  function record(kind, text, node) {
    counts[kind]++
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
    locations.push({ kind, line: line + 1, column: character + 1, text })
  }

  function visit(node) {
    const literal = ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)
    const regex = ts.isRegularExpressionLiteral(node)
    if (literal || ts.isIdentifier(node) || regex) {
      const text = node.text
      if (core && !regex && ratchetIdentifiers.has(text)) ratchet[text] = (ratchet[text] ?? 0) + 1
      // Registry import paths select the extension module. They are not runtime identifiers.
      const registryImport = ts.isStringLiteral(node) && ts.isImportDeclaration(node.parent) && (
        file === 'src/host/extensions/index.mjs' && [
          './lived-history/activation-context.mjs', './lived-history/activation-tools.mjs',
          './lived-history/handoff-hooks.mjs', './lived-history/runtime-hooks.mjs'
        ].includes(text) || file === 'src/shared/schema.mjs' && text === './extensions/lived-history.mjs')
      if (!extension && !registryImport && identifier.test(text)) record('coreIdentifiers', text, node)
      if (literal || regex) {
        if (han.test(text) && !chineseAllowlist.has(file)) record('chineseLiterals', text, node)
        const allowedReference = file === 'src/host/agent-context.mjs' && text === referenceExample
        if (!allowedReference) {
          for (const match of text.matchAll(handoff)) record('handoffNames', match[0], node)
        }
        // The legacy world patch regex factors the initial slash out of its alternatives.
        const paths = regex ? text.replaceAll('\\/', '/').replace(/\/\(\?:([^()]+)\)/gu,
          (_group, alternatives) => alternatives.split('|').map(path => `/${path}`).join('|')) : text
        for (const match of paths.matchAll(statePath)) {
          record('statePathsAndCollections', match[0], node)
        }
        if (collectionIds.has(text)) record('statePathsAndCollections', text, node)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return { file, counts, locations, ratchet: Object.fromEntries(Object.entries(ratchet).sort()) }
}

export function scanConvergence(sourceRoot) {
  return ['src/host', 'src/shared'].flatMap(folder =>
    [...sources(join(sourceRoot, folder))].sort().map(path => scan(path, sourceRoot)))
}

export function ratchetCounts(rows) {
  return Object.fromEntries(rows.filter(row => Object.keys(row.ratchet).length).map(row => [row.file, row.ratchet]))
}

export function ratchetIncreases(current, baseline) {
  return Object.entries(current).flatMap(([file, counts]) => Object.entries(counts).flatMap(([name, count]) => {
    const limit = baseline[file]?.[name] ?? 0
    return count > limit ? [`${file} ${name}: ${limit} -> ${count}`] : []
  }))
}

function main(args) {
  const rows = scanConvergence(root)
  if (args.includes('--ratchet')) {
    const current = ratchetCounts(rows)
    const file = join(root, 'scripts', 'convergence-ratchet.json')
    if (args.includes('--print')) {
      console.log(JSON.stringify(current, null, 2))
      return
    }
    const baseline = JSON.parse(readFileSync(file, 'utf8'))
    const increases = ratchetIncreases(current, baseline)
    if (increases.length) {
      console.error(increases.join('\n'))
      process.exitCode = 1
      return
    }
    if (args.includes('--update')) writeFileSync(file, JSON.stringify(current, null, 2) + '\n')
    console.log('Convergence ratchet passed')
    if (!args.includes('--expect-zero')) return
  }
  const counts = emptyCounts()
  const details = args.includes('--details')
  for (const row of rows) {
    for (const kind of kinds) counts[kind] += row.counts[kind]
    if (Object.values(row.counts).some(Boolean)) {
      console.log(`${row.file} ${JSON.stringify(row.counts)}`)
      if (details) {
        for (const { kind, line, column, text } of row.locations) {
          console.log(`  ${line}:${column} ${kind} ${JSON.stringify(text)}`)
        }
      }
    }
  }
  console.log(`TOTAL ${JSON.stringify(counts)}`)
  if (args.includes('--expect-zero') && Object.values(counts).some(Boolean)) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
