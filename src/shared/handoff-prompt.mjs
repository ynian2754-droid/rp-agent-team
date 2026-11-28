const handoffSections = /\[\[for-handoff:([^\]\r\n]*)\]\]([\s\S]*?)\[\[\/for-handoff\]\]/gu

export function hasHandoffPromptSections(prompt) {
  return (prompt ?? '').search(handoffSections) !== -1
}

/** Render the author's flat sections for the active incoming handoff, retaining literal whitespace. */
export function renderHandoffPrompt(prompt, handoffId) {
  return (prompt ?? '').replace(handoffSections, (_block, ids, content) =>
    ids.split(',').some(id => id.trim() === handoffId) ? content : '')
}
