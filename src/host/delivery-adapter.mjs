export const TEAM_DELIVERY_PROVIDER = 'rp-team-local'
export const TEAM_DELIVERY_MODEL = 'team-delivery'

/** A truthful local LLM route: it returns the Team's body and never fabricates usage. */
export function createTeamDeliveryAdapter(deliver, LlmAdapter) {
  const Adapter = LlmAdapter ?? class {
    providerRetryPolicy() { return undefined }
    imageRequestPricing() { return undefined }
    async resolveModel(provider, model) { return { provider, id: model, name: 'RP Team local delivery' } }
    async prepareCall(provider, model, signal) {
      return { model: await this.resolveModel(provider, model, signal), stream: options => this.stream(options) }
    }
  }
  return new class extends Adapter {
    providerInfo(provider) { return { id: provider, name: 'RP Team local delivery' } }
    listModels() { return Promise.resolve([]) }
    async resolveModel(provider, model, signal) {
      signal?.throwIfAborted()
      if (provider !== TEAM_DELIVERY_PROVIDER || model !== TEAM_DELIVERY_MODEL) {
        throw new Error('Unknown RP Team local delivery route')
      }
      // DSH checks capacity when switching routes. Local delivery only emits the already prepared body.
      return { provider, id: model, name: 'RP Team local delivery', context: { contextWindow: Number.MAX_SAFE_INTEGER } }
    }
    async *stream(options) {
      if (options.provider !== TEAM_DELIVERY_PROVIDER || options.model !== TEAM_DELIVERY_MODEL) {
        throw new Error('Unknown RP Team local delivery route')
      }
      options.signal?.throwIfAborted()
      // The Team may release the body before the turn is over, when the writer is done and only background members
      // are still working. The reader then sees the text at once; the stream finishes when the whole turn has settled.
      let release
      const released = new Promise(resolve => { release = text => resolve({ released: text }) })
      const settled = Promise.resolve(deliver(options, release)).then(body => ({ body }), error => ({ error }))
      const first = await Promise.race([released, settled])
      options.signal?.throwIfAborted()
      if (first.released !== undefined) yield { type: 'text-delta', index: 0, text: first.released }
      const final = first.released === undefined ? first : await settled
      options.signal?.throwIfAborted()
      if (final.error) throw final.error
      if (typeof final.body !== 'string' || !final.body.trim()) {
        throw new Error('RP Team local delivery requires one non-empty assistant body')
      }
      if (first.released === undefined) yield { type: 'text-delta', index: 0, text: final.body }
      else if (final.body !== first.released) throw new Error('RP Team local delivery changed its body after releasing it')
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }()
}
