# Changelog

## 0.9.11

- A chronicle transcript that fails the published-quote check is now sent back with its cause instead of one text for every case: the quote is found in another passage (`texts.chronicleError.transcriptElsewhere`, naming that passage), `sourceId` names no passage of the batch (`transcriptSource`, listing the IDs and, when the quote is near one passage, where it departs from it), or the quote departs from the passage it names (`transcriptVerbatim`, showing the last matching characters and what the quote and the source have next). An empty quote keeps `transcriptQuote`. In test Q a chronicler changed one character of a quote, could not tell from the old text whether the quote or the `sourceId` was wrong, deleted every `sourceId`, and lost the batch. Older declarations, the frozen 0.8.0 and 0.9.0 formats included, receive the new texts as defaults, so only the wording of the refusal changes for them; exports omit the texts unless an author changed them.
- New chronicler option `sourceInputs`. With it, each passage in `chronicle_sources` also carries `user_input`, the user message right before it, so the chronicler can tell a user's own action from one the prose wrote on her behalf. Without the option the sources are unchanged. Validation still accepts quotes only from the passage `text`. In test Q a chronicler without the user messages flagged a sheet the user had handed over herself as written on her behalf.
- A preset that uses `sourceInputs` or changes one of the three new texts requires plugin 0.9.11.

## 0.9.10

- New member option `execution.bracketRepair`. A submit-only activation (a chronicler, a simulator or a scoped reviewer, whose only tool is `rp_team_submit_internal`) sometimes ends a large nested submission with one closing bracket too few or too many; DSH then ends the step with `MALFORMED_RESPONSE`. With the option, the host restores that one closer: it tries each place a missing closer could go and each closer that could be extra, keeps the results that parse and pass the tool's parameter contract, and submits the arguments through the tool when exactly one distinct result remains. The submission takes the path a model call takes, with the same contract, host checks and writes, and the activation counts as completed even though DSH reports the turn as failed. When no result or more than one remains, or the host rejects the restored submission, the failure is handled as before and a member's `malformedRetries` still applies. The trace records `activation.submit_repaired` (where the closer was inserted or deleted) or `activation.submit_repair_skipped` (`no-candidate`, `ambiguous`, `rejected` or `too-large`), without the arguments text; `activation.native_completed` carries `repaired: true`. Restoring works after the body has been published, which `malformedRetries` does not. In probes P2 to P4, six of eighteen chronicler submissions failed this way, each off by one closer at its end.
- `chronicleSubmitSchema(declaration, { eventReferences, recordShown })` can build a chronicle contract that accepts what the chronicler prompt teaches and the host already handles: with `eventReferences` an item of `record.because` or `record.covers` may be `{ "$event": "<key of an event added in this batch>" }`, which the host replaces with that event's ID; with `recordShown` an added `record` may carry `shown`, which the host replaces with its own status. Both are off by default, so a preset that embeds no contract keeps the one it was published with and the frozen 0.8.0 and 0.9.0 formats behave as before; a preset opts in by embedding the contract built with them. Four of eighteen chronicler submissions in probes P2 to P4 were sent back for one of these and had to be rewritten.
- A preset that uses `bracketRepair` requires plugin 0.9.10.

## 0.9.9

- Runs on ElecKoi 0.3.3 with DSH 0.2.2-rc.3. Member activations start through `subagents.startActivation` with a child Session ID the plugin reserves, and are interrupted through `subagents.interrupt`; the plugin no longer reads team member lists or a marker in the member description. The separate native-service entry is gone; `cordis.patch.yml` loads `dist/host/index.mjs`. See COMPATIBILITY.md for the host supplement.

## 0.9.8

- A 「经历」 member reads only the text its turn needs. A prompt may wrap rare-case text in `[[rare:marker,marker]] … [[/rare]]`; the host drops the block when the current input carries none of the markers and the world record has people present, and keeps it whenever either is unknown. A clerk prompt may hold `[[clerk:single]] … [[/clerk]]` and `[[clerk:groups]] … [[/clerk]]`; the member gets the one that matches the tools of its activation. Any prompt, including text an author option inserts, may hold `[[role:writer,simulator]] … [[/role]]`; the block reaches only members whose extension role is listed, so one option can carry a separate part for each member.
- New member option `lean`. A lean writer gets a short tool guidance (`texts.guidance.writer`: its handoffs, its readable and writable state paths, how to pass a result by reference) in place of the generic guidance with full handoff schemas, and is offered nine tools: publish, request, send, the three state tools it uses, the two context readers and memory search, plus file reading on a turn that has files. A lean adjudicator is offered seven tools on an adjudication turn; in every other mode it keeps all of them. Without the option nothing changes.
- Member requests drop more host text written for a coding assistant: the `harness:source` and `app:web-surface` sections, and the runtime context about the harness checkout, the web surface, the file sandbox, approvals and delegation. A member has only the team tools, so none of it applies. The working directory stays, because the host requires it.
- New member option `reviewAfterWorld`. Once the writer's adjudication request in this activation has completed, the host refuses `rp_team_publish` with a body of its own (`RP_TEAM_DRAFT_REVIEW_REQUIRED`, text `texts.error.reviewRequired`) until the writer has sent its draft review. After any draft review was sent, whether it passed, failed or timed out, the writer may publish as before. A turn without adjudication, or with a failed adjudication, is not affected. In the small test M7 a writer skipped the review once in five world turns.
- New declaration key `publishGuard`: up to 40 rules `{ pattern, label, flags? }` (flags `i` and `u` only; a pattern that does not compile is rejected on import). Before a body reaches the user the host checks it against these rules. A body the writer publishes itself is refused once per activation with `RP_TEAM_PUBLISH_GUARD` and text `texts.error.publishGuard`, which lists each matched passage with its label. A draft that review approved for exact publication is not published when it matches; the writer receives the review result with `pass: false` and one `publish_guard` issue per match, so its existing failed-review fallback applies. A body that still matches after the one refusal is published, so the writer is never caught in a loop. The trace records `publication.guard` with the matched passages and whether the body was refused or allowed. Without the key nothing is checked. In probe P3 a writer at `high` reasoning effort left a line of its own self-check in a published body.
- Declarations written before `texts.guidance.writer`, `texts.error.reviewRequired` and `texts.error.publishGuard` still load and take the defaults. Exports leave these keys out while they hold the default. The `lean` and `reviewAfterWorld` options, the turn and role blocks, a publish guard and a customized writer guidance, refusal or guard text require plugin 0.9.8.

## 0.9.7

- The reader sees the body as soon as the writer is done. When the output agent's activation completes with a staged body and the agent's only trigger is `always`, local delivery emits that body at once and keeps the stream open until every member has finished and the turn is staged with the host. A background member such as a chronicler no longer delays the text. The turn still commits as a whole; if a member fails after the release, the stream fails instead of finishing. The trace records `publication.body_released`.

## 0.9.6

- A member receives its instructions once. They used to travel twice in every first request: in the scoped system section and again at the head of the spawn prompt. The spawn prompt now carries one identity line and the context packet.
- The member system section no longer names the run or the activation, so it is the same text in every turn and a provider can cache it. The identity line in the spawn prompt still names both.
- Member requests drop the host's `ui:deliverable-file-references` section. It tells a coding assistant how to link and present files, which no team member does. The host's working-directory context is required by the host and stays.
- A preset reasoning effort that the inherited conversation model does not offer is ignored for that member and recorded as `model.parameter_ignored`; the member runs with the conversation's effort. A member whose preset names its own model still fails with `RP_TEAM_UNSUPPORTED_MODEL_PARAMETER`, as before.

## 0.9.5

- Members now see the card opening. The product keeps the opening outside the native Session, so `recent_history` and `full_history` used to start at the first user message. The opening now leads both when the product has one and the history does not already start with it.
- A JSON tool argument sent as a JSON-encoded string, such as handoff `data` or the clerk's `selection`, is parsed back into the object or array it encodes before the host checks it. Some models serialize nested tool arguments this way. These parameters now ask for JSON values, but their schemas stay open so the host can repair a string. String parameters are left as written.

## 0.9.4

- 「经历」 identity is host-owned. When the host supplies a user name, it fills `player` in the file handoff and rejects a different name. A placeholder name such as 「你」 becomes the unnamed user role (`vocab.player.label`), never a card character. `file.player` in `rp_team_world_start` is now optional.
- An opening request (`vocab.worldMode.opening`) is rejected when the world record already has people present, unless the current input carries the opening marker.
- State writes below an object path first fill that path's declared default, and `stage()` validates the state `commit()` will persist. An object committed without its required keys is repaired when the next run begins, so one partial write no longer blocks every later run.
- Declarations written before these keys still load: missing `vocab.player`, `vocab.worldMode.opening` and the two new `texts.worldError` entries take their defaults. Exports leave these keys out while they hold their defaults, so the preset still imports into older plugins. Customized values require plugin 0.9.4.

## 0.9.3

- Configure up to three malformed-response retries per member activation. The native model step retries with completed handoffs intact.
- Record first-chunk, reasoning, text, tool-argument and completion timings, plus provider-reported token counts, for member model requests. The timing event contains no message or tool-argument content.
- Let authors add a read-only `state_snapshot` context source. The host applies the member's state permissions to every selected path.

## 0.9.0

- Declare what each character or group knows with `knowledge.scopes` and `scoped_records`. The host applies existing state access rules before checking each character’s knowledge and filtering private or completed notes.
- Attach `citations` to waiting handoffs. The host builds a per-actor catalog from authorized request data, can expose valid references as numbered native choices, and checks those references before accepting a result. Verdict handoffs can use a host-generated precheck for a referenced result.
- Use `presentation` to reconcile fresh ledger entries against the final published text. Proof can come from the writer or a bound reviewer. The ledger status commits with the reply.
- Require `provenance` for transcript excerpts. The host checks exact quotes against authorized, already published assistant messages and applies the configured duplicate and archive checks.
- Typed submissions can include versioned state writes and ordered appends as one batch. `$local` references resolve to IDs allocated within that batch. A rejected batch stages no writes.
- The author editor exposes these declarations in Chinese and English. The read-only Rehearsal Check previews effective prompts, knowledge records and citation choices from saved state and an optional sample handoff without starting a model call. [Creator manual](docs/user-manual.zh-CN.md)
- The three-member reading-room example exercises all five declarations in an offline runtime test. You can import it as a preset. [Example preset](examples/knowledge-ledger-minimal.json)
- 「经历」 enhanced 0.3.21 and standard 0.3.19 require plugin 0.9.0 or later. [Preset repository](https://github.com/ynian2754-droid/rp-agent-team-presets)

## 0.8.0

- Team configuration schema 2 supports declared extension roles, state paths, vocabulary and texts. The 「经历」 extension reads those declarations. Existing 「经历」 configurations migrate to the declared form when loaded.
- Handoff selectors accept `*` for array entries. `submitTool` exposes a native typed submission tool. Its optional `submitSchema` describes the raw arguments independently of the `responseSchema` used for the completed reply.
- Handoffs can validate a `verdict` against an exact quote source. A `group` runs its verdict lanes in parallel and merges their issues in source order. Automatic publication requires a complete passing result. Await handoffs can configure `redo` for failed target attempts or a reviewer’s rejection.
- Use `[[for-handoff]]` blocks to select member prompt sections by inbound handoff. The author editor exposes the handoff controls and shows the declared extension settings. Rehearsal Check previews effective prompts without calling a model.
- DSH parses simulation tool arguments as submitted. Configure the provider’s `MALFORMED_RESPONSE` retry policy to retry malformed model output within the run budget. [Installation and retry settings](docs/install-guide.zh-CN.md)
- 「经历」 enhanced 0.3.20 and standard 0.3.18 use these declarations and require plugin 0.8.0 or later. [Preset downloads](https://github.com/ynian2754-droid/rp-agent-team-presets)

## 0.7.19

- Author choice options can select the active team roster and replace full member prompts. The parameter editor shows the effective roster before saving, and the host freezes it for each turn.

## 0.7.18

- Enhanced draft review can run fact and presentation checks concurrently. The host merges exact-quote issues in draft order and uses the joined verdict for publication and ledger reconciliation.

## 0.7.17

- Draft reviewers can use independent pre-turn evidence to check factual claims made in dialogue. Current-turn reports of speech supply speech evidence.
- Event presentation anchors travel with the writer’s draft. The reviewer returns only `pass` and `issues`, and the host reconciles event status against the final published text.

## 0.7.16

- Simulators can select evidence from the current material pack through a native tool enum. The host resolves each choice to the original evidence reference and checks its actor scope.
- Opted-in draft review selects numbered prose passages for ledger presentation. The host binds unique exact matches, resolves the references back to original text, and verifies them against the publication.

## 0.7.15

- Opted-in adjudication can prepare independent outcomes at dispatch and submit only changed world fields after the clerk returns.
- Enhanced draft review links current adjudicated events with exact prose excerpts. Publication derives their presentation status from the final text within the existing turn transaction.

## 0.7.14

- Opted-in simulation submissions expose a typed tool contract, normalize empty departure fields, and repair the observed extra closing brace on an otherwise valid submission before the native parser.
- Focused adjudication forwards visible current scene cues alongside the existing midpoint facts, without turning an ongoing process into a completed event.
- Direct draft review checks the factual premises of character dialogue and may inspect directly linked, already presented evidence under the existing permissions.

## 0.7.13

- Opted-in adjudicators start a regular decision with the current handoff, scene evidence and objective state. They can retrieve their authorized originals on demand.
- Opted-in draft reviewers submit only `pass` and `issues`. The enhanced preset guides one complete pass with a focused follow-up on concrete doubts.

## 0.7.12

- Opted-in simulation members receive a per-character list of valid grounds, including qualified references to visible self records. Submission checks those references before a remote review or staged state write. A character's self-description does not count as a historical precedent.

## 0.7.11

- The 「经历」 turn tools register the user's stimulus and start the clerk in one call. World outcomes and their ordered event appends are validated with the final handoff and staged in one batch.
- The optional single-character clerk path dispatches the selected pack, runs configured simulation review and retry, and forwards the accepted result without repackaging. Rejected simulation writes never enter the journal.
- The enhanced preset recovers a complete narrator draft that stops without using the review tool. The host sends the original draft to the configured reviewer and preserves its existing revision and publication rules.

## 0.7.10

- Members may opt in to ordered tail appends. The host assigns each new record's index, even if other members update existing records in the same turn. Updates and archives still check collection versions.

## 0.7.9

- The 「经历」 provenance-aware chronicle accepts verified excerpts of published prose, keeps a typed batch contract, and rejects an exact event already present at the same story time.

## 0.7.8

- Scoped reviews receive only the current handoff and its authorized evidence, and submit a verdict through a single tool.
- The 「经历」 preset can prepare world facts before adjudication and reuse authorized material prepared before the clerk handoff.
- Chroniclers can submit event changes and summary updates as one atomic batch.

## 0.7.7

- 「经历」can opt into host-built material packs and one terminal simulation submission containing both the result and a batch of scoped state changes.
- A timed-out simulation is interrupted before retry. Its handoff timer starts when the native activation binds.
- Compact reviews preserve semantic checks and exact draft publication. The publisher can authorize publication of its original draft on approval.

## 0.7.6

- Await handoffs explicitly enabled for parallel execution can be sent together with `rp_team_request_many`. The caller uses one scheduler wait and receives an ordered result or error for each target.
- Independent context, state, message and memory reads can run in the host's parallel tool batches.
- A timed-out terminal reviewer with no state, draft, publication or external tool access releases its native turn so it cannot extend the wait for an available draft.

## 0.7.5

- Structured handoffs can declare `terminal: true`. A valid final result ends the target's model turn after the result is saved. Invalid results still return validation feedback to the target.
- `rp_team_publish` can publish the exact approved text from a completed terminal handoff by reference.
- Uses the same Windows host supplement as 0.7.4 on ElecKoi v0.3.0.

## 0.7.4

- A handoff can allow references with `references: true`. In data sent through it, and in the target's answer, a member may write `{"$ref": "ask-file#1"}` in place of a result it received or a request it sent earlier in the run. `pointer` takes one part of the data and `side: "request"` forwards the request instead of the result. The host substitutes the exact original before the selectors and schema run, so models no longer re-type long nested results. Each request is numbered `<handoffId>#<n>` per sender. Members that can write references receive each await result as `{ref, summary, data}`; other members still receive `{summary, data}`.
- A reference that names nothing, has no result yet or whose pointer finds nothing is rejected as `RP_TEAM_HANDOFF_REF_INVALID`. The tool error lists the references the member can use. Used references are traced as `handoff.refs_resolved`.
- When a handoff target fails, the requester no longer receives the target's raw model output. Upstream errors are cut before `Received arguments:`. Malformed tool arguments are reported as "Target X failed: its model produced malformed arguments for tool Y". Other messages are shortened to 400 characters. The request record, the trace and the member error keep the full text.
- DSH `llm/retry` events in member Sessions are traced as `model.retry` with the retry count and error code.
- The handoff editor has a "Forward verbatim" switch. Presets, portable presets and components that use references declare `minimumPluginVersion: 0.7.4`. Plugin 0.7.3 rejects them on import.
- Uses the same host supplements as 0.7.2.

## 0.7.3

- Each request hop adds one level of activation depth. Before, a hop was counted twice, so `maxDepth` 3 allowed only one hop and a chain such as A → B → C → D stopped before C. A requester resumed by a `resume` handoff runs again at its own depth instead of one level deeper.
- A rejected state write lists up to eight problems of the value at once, each with its path, instead of only the first. The error code is still `RP_TEAM_STATE_TYPE_MISMATCH`.
- A handoff target's `rp_team_submit_internal` is checked against the incoming handoff's `responseSchema` when it is submitted. A mismatch comes back as a tool error that lists every problem, so the target can fix it and submit again. Before, the check ran only after the target had ended, and a mismatch failed the handoff.
- Handoff request and response errors also list up to eight problems. A value outside an enum names the allowed values. Author-parameter and state-default errors in configurations use the same format.
- Members see the declared shape of each state path they may write, with required keys marked, so an empty default array no longer hides what each item needs.
- An activation started by a member's message or state write sits one level below that member, so chains of messages or state changes respect `maxDepth`. The message or write still succeeds when the triggered activation would be too deep; only that activation is blocked.
- Model-input trace events name the member whose Session made the request. Before, every scheduled member's requests were recorded under the output agent.
- Uses the same host supplements as 0.7.2.

## 0.7.2

- Support the ElecKoi v0.2.21 Windows host supplement. Team state reads and edits use the host's live variable paths when available and preserve variable origins across renames.
- Report context capacity for the local delivery route so an existing Session can switch to Team publication.

## 0.7.1

- Preserve the order of staged state writes when other operations intervene. A run can append two array elements and then update the first before committing.

## 0.7.0

Settings that toggle like preset entries:
- Choice, switch and number parameters can be bound with "Replace text marker". A choice inserts the text the author wrote for the chosen option (`options[].text`). A switch inserts `textOn` or `textOff`, and an empty or missing text inserts nothing. A number inserts its decimal value.
- Every option of a choice that inserts text must declare `text`, and a switch that inserts text must declare `textOn` or `textOff`. `textOn` and `textOff` are only valid on switches.
- Parameters can declare a `group`. The parameters page shows each group together and, for choices and switches that insert text, the text their current setting inserts.
- The author editor edits groups, option texts and switch texts, and offers "Replace text marker" for text, number, choice and switch parameters.
- Presets, portable presets and components that use groups or these insertions declare `minimumPluginVersion: 0.7.0`.

Runtime fixes since 0.5.1:
- Trigger cooldowns and between-turn `state_changed` triggers work again. Each turn snapshot carries the user inputs that are still on the Session surface. History and turn counting ignore events whose `surfaceOp` is not `append`.
- A stage call that the Host rejects before writing a turn row now fails the run locally. Before, the chat stayed blocked with `RP_TEAM_COMMIT_PENDING`.
- Startup recovery survives a run persisted as `publishing`, and one bad record no longer breaks the Team API. Runs interrupted before staging are failed, their state is released, and they can be retried.
- A retry no longer applies the state writes of members that run again, including the publisher, twice. Conditions and events do not restart members whose results the retry reuses.
- A late settlement of an older run no longer clears the newer run's Session mapping. Cancelling a finished run does nothing.
- The elapsed-time budget no longer discards a reply after the Host acknowledged it.
- Members read world settings as their editable source text, the same text a write replaces. A write to a setting without an editable entry fails immediately.
- A trial worker is not started after shutdown has begun.
- Writing a state key and then removing it in the same run no longer makes later reads, staging and commit fail with `RP_TEAM_STATE_PATH_UNDEFINED`. A path written again after a later write or removal of its parent keeps the newer value instead of losing it.
- Starting a turn no longer slows down as the chat grows:
  - committed runs are checked newest first, stopping at the first active one;
  - parsed run records are cached until their directory changes;
  - usage and model-input writes are batched every 250 ms;
  - only the newest runs of a chat stay in memory.

Team panel fixes since 0.5.1:
- The host reports why a retry is blocked (`retryBlockedReason`: team off, or configuration changed). Switching the team off and on keeps a retry valid.
- Members started by a condition or a retry show readable causes. Skipped members show the scheduler's recorded reason. A round that ended before scheduling no longer invents trigger reasons. A run whose details failed to load offers a reload instead of claiming "0/N took part".
- Removing a member drops triggers that only accepted that member, instead of opening them to every member.
- Adopting a trial result asks first when the draft has unsaved changes.
- The composer status opens the latest round instead of pinning one.
- The next-round forecast and the configuration check show triggers that are cooling down. The "check is out of date" hint re-reads the source version after each check and when the window regains focus.
- Author calls track several in-flight requests, so an older answer no longer overwrites a newer one. Late answers no longer revert edits made meanwhile.
- The enable switch retries once after a revision conflict and maps known errors to readable text.
- Trajectory filter bar, attempt and execution labels, and remaining client messages follow the app language.

## 0.4.0

- Added a separate DSH rehearsal space for author-written multi-turn scenarios and two-configuration comparisons.
- Added seven use-parameter types with stable member references and safe config-field or prompt bindings.
- Added interval, state-change, message and keyword event triggers with branch-aware cooldowns.
- Added permission-aware memory search and record tools on existing shared, private and world state.
- Added per-run request, provider-reported token and elapsed-time budgets, including nested calls and compaction.
- Preserved schema version 2 and added the ElecKoi 0.2.4 host integration patch.

See [the acceptance report](docs/acceptance-0.4.0.md) for verification scope and limits.
