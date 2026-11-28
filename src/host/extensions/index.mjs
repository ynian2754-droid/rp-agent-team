import * as context from './lived-history/activation-context.mjs'
import * as tools from './lived-history/activation-tools.mjs'
import * as handoffs from './lived-history/handoff-hooks.mjs'
import * as runtime from './lived-history/runtime-hooks.mjs'

/** Host extension hooks are bound here, leaving core callers unaware of the preset. */
export const extensions = Object.freeze({ context, tools, handoffs, runtime })
