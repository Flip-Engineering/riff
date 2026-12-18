# Agent operations

Agents use the same queue, validation and reference resolution as the Studio,
through a documented HTTP surface. No page globals, selectors or UI text are
involved. `GET /api/capabilities` advertises the surface under `agent_surface`:
its version, compatibility requirements, and for every operation its method,
path, input schema and output schema.

## Listening to an edited master

An edited master is primary audio, separate from a generated library recording or
a comparison reference. An artist or agent can submit it through the already
running Studio owner's review service, without reading credentials or changing
OS accounts. Enable reviews and save a key through that Studio's normal settings.
The maintained helper uses the same request safety, review queue and cancellation
boundary. It never imports a track, rewrites its recipe or starts music generation.

Prepare an artist-owned JSON manifest:

```json
{
  "master": "/artist/work/edited-master.wav",
  "master_sha256": "<SHA-256 of the exact master file>",
  "master_bytes": 123456,
  "duration": 12.5,
  "source_recipe": {"title": "My song", "style": "Artist's direction", "lyrics": "Artist's words", "seed": "42"},
  "edit_context": {"notes": "Artist's edit notes, source details and timeline"},
  "model": "<artist-selected audio-capable OpenRouter model>",
  "focus": "Artist's listening question",
  "keep_lyrics": true
}
```

Optional `source_track_id` associates a real library track without selecting its
original audio. Primary-master reviews have an empty `track_id` and stay separate
from that track's review history, whose playback cues use the original recording.
The optional source association is retained as `source_track_id`.
`source_recipe` and `edit_context` remain artist-authored JSON;
the primary-master prompt includes both. The helper's local `master` path is read
only on the artist's machine and is never sent as a server path.

```sh
# Local preparation only; no upload, key access or provider contact.
python3 scripts/review_master.py --request request.json --request-id artist-edit-001 --output receipt.json
# Explicitly upload and queue, optionally waiting for the saved result.
python3 scripts/review_master.py --request request.json --request-id artist-edit-001 --output receipt.json --submit --wait
```

Add `--studio http://127.0.0.1:7878` to select the existing Studio origin. The helper
verifies local bytes/hash, then uploads exact bytes with `POST /api/review/masters?sha256=...`
and `Content-Type: application/octet-stream`. The service probes and preserves the
master under an opaque content identity, returning `sha256`, `bytes`, `duration`
and `format`. Timing must match the artist's manifest within 1 ms. No new audio
size, duration or artistic limits are imposed; the existing JSON context budget
and supported audio-container checks apply. Clip checks can be stopped through
the existing `POST /api/review/references/cancel` operation, which stops all upload probes.

`POST /api/reviews` accepts `request_id`, `master: {sha256, bytes, duration}`,
`source_recipe`, `edit_context`, `model`, `focus`, `keep_lyrics`, and optional
`source_track_id`. Mutations require `X-Riff-Request: 1`; JSON requests use
`Content-Type: application/json`. No server filesystem paths or commands are
accepted. Reuse the **same artist request ID and identical inputs** after a lost
response. Concurrent requests and retries return the original saved review,
including failed, cancelled or interrupted requests. Changed inputs with the same
ID are rejected. A new ID authorizes another attempt and can incur another charge;
the client and queue never automatically retry an uncertain paid request.

Read `GET /api/reviews/{id}` or cancel with
`POST /api/reviews/{id}/cancel` and an empty JSON object. Queue acceptance is not
proof of listening. A completed result retains the exact original master receipt,
source/edit context, selected model and options, transcoded `sent_audio` receipt
with source `edited_master`, and `result` including the complete redacted provider
response, response ID, model and usage. Unsupported, partial, failed and cancelled
responses must be assessed as such; cancellation cannot undo provider contact or
guarantee no charge. Audio is transcoded to MP3 for transport, with sent byte count
and SHA-256 recorded separately from the original master. Notes and symbolic
context are not transcription or proof of measured audio properties.

Credentials stay in the Studio owner's existing keychain worker. On Linux,
Secret Service derives missing session values only from the current effective
account, verifying ownership of HOME, the private runtime directory and filesystem
bus socket. Explicit owned nonstandard sessions remain supported. Missing or
wrong-owner session paths fail before provider contact; launch Studio in its own
unlocked desktop/keyring session. Never substitute another user's HOME, copy keys,
or switch OS identity to send a review. Real artist-selected listening validation
remains a separate step after delivery.

## Requests

- Base path: `/api/v1/operations`. The version is in the path and in
  `agent_surface.version`. Additive changes keep `v1`; a breaking change is
  published under a new base path while the earlier one keeps working.
- Reads are plain `GET`. Every `POST` needs `X-Riff-Request: 1` and
  `Content-Type: application/json`, as for the rest of the API.
- Invoke an operation with `POST /api/v1/operations/{name}` and a JSON body.
  Unknown input fields are refused.
- Errors are `{"error": "..."}` with 400 (invalid input), 403 (not a Studio
  request, including a reference or ID of the wrong type), 404 (unknown ID), 409
  (idempotency conflict, or a second `operation.resume` of an operation that is
  already being resumed, decided inside the write transaction so concurrent calls
  queue exactly one job), 500 (an unexpected failure, with a message) or 503 (library
  unavailable). A request never ends by dropping the connection.
- Receipts and references contain opaque IDs and captured provenance, copied
  field by field from a fixed list, so they carry no filesystem paths. Recipes and
  other text you sent or the take produced are returned exactly as recorded and are
  never rewritten. Error messages, which are free text, show this installation's
  directories as `<library>`, `<data>` or `<riff>`.

## Operation routes

`GET /api/capabilities` supplies these methods and routes through `agent_surface.operations`. Required fields below are top-level JSON body properties. The operation descriptions and examples that follow explain how to use them.

<!-- [[[cog
from capabilities import describe
from source_docs import table

operations = describe()["agent_surface"]["operations"]
cog.outl(table(["Operation", "Method", "Route", "Required body fields"],
               ([name, op["method"], op["path"], ", ".join(op.get("input_schema", {}).get("required", []))]
                for name, op in sorted(operations.items()))))
]]] -->
| Operation | Method | Route | Required body fields |
| --- | --- | --- | --- |
| family.create | POST | /api/v1/operations/family.create | name, takes |
| family.get | GET | /api/v1/families/{family_id} |  |
| family.list | GET | /api/v1/families |  |
| family.rename | POST | /api/v1/operations/family.rename | family_id, name |
| get | GET | /api/v1/operations/{operation_id} |  |
| inputs.compare | POST | /api/v1/operations/inputs.compare | subjects |
| list | GET | /api/v1/operations |  |
| operation.cancel | POST | /api/v1/operations/operation.cancel | operation_id |
| operation.resume | POST | /api/v1/operations/operation.resume | operation_id |
| recipe.validate | POST | /api/v1/operations/recipe.validate | recipe |
| references.resolve | POST | /api/v1/operations/references.resolve |  |
| study.create | POST | /api/v1/operations/study.create | recipe |
| take.develop | POST | /api/v1/operations/take.develop | source |
| take.replay | POST | /api/v1/operations/take.replay | source, replay |
| take.select | POST | /api/v1/operations/take.select | take |
| walzer.mix | POST | /api/v1/operations/walzer.mix | base, layer |
| walzer.render | POST | /api/v1/operations/walzer.render | abc |
<!-- [[[end]]] -->

Refresh from the repository root with `uv run --no-project docs/source_docs.py`. Add `--check` to inspect the difference. CI discovers [Cog blocks](https://cog.readthedocs.io/en/latest/) in Markdown and attaches an applicable patch when source changes affect a guide.

## Operations

| Name | Effect |
|---|---|
| `GET /api/v1/operations` | Recorded operations, newest first. Filters: `family`, `status` (one of `queued`, `running`, `cancelling`, `done`, `planned`, `performed`, `synthesized`, `cancelled`, `interrupted`, `failed`; anything else is a 400), `parent`, `since`. `limit` is the page size you choose; without it every match is returned. With it, pass the returned `next_cursor` as `cursor` for the next page. |
| `GET /api/v1/operations/{id}` | Poll one operation and read its receipt. Accepts an operation ID, or the ID of the job or take it queued. |
| `recipe.validate` | Runs the submit-time validation and reference resolution on `{"recipe": {...}}` and queues nothing. Returns `valid`, and either the `effective_recipe`, `references` and `parent`, or an `error`. |
| `references.resolve` | Verifies `score_source`, `performance_source`, `acoustic_source` and `parent_track_id`, or with `{"subject": id}` lists the references that take, job or operation offers. Each result is `verified`, `incompatible` or `unavailable`, with provenance. |
| `study.create` | Queues `{"recipe": {...}}` and returns identity before any work runs. Optional `family_id` (an existing family), `parent` (`{"kind": "track\|job\|operation", "id": ...}`) and `idempotency_key`. |
| `inputs.compare` | `{"subjects": [id, id, ...]}` with takes, jobs or operations. Returns the recorded inputs the subjects `shared`, and the `differences` with each subject's value and whether it was recorded. The field list is the one the lineage view uses, plus the composed score and performance hash. |
| `take.develop` | Develops a take into a new one, for example a longer take from a study. `{"source": id, "changes": {...}}`. Keeps the seed, the verified composed score and the verified saved performance by default; a saved performance fixes the length, so it is skipped (with a note) when `changes` sets a new length. Every recorded input can be replaced in `changes`. Records the parent, the family, what was retained and the selection it came from. **The issues' "promote" is this operation.** Optional `review_id` names a saved producer review of the source take; the new take records that review's reference clips (`review_references`: ID, SHA-256 and label) as provenance, the same as a take queued from the Studio. |
| `take.replay` | `{"source": id, "replay": "score" \| "performance" \| "sound"}`. Replays the take's exact composed score, saved performance or saved sound as a new take, retaining the seed. A stage that cannot be replayed is an error, not a silent fallback. `changes` apply as for develop; for `sound` only `decoder` and `title`. |
| `take.select` | `{"take": id, "rationale": "..."}`. Records a durable choice of a completed take within its family. Append-only: a later choice is added to the history, never replaces it. Queues nothing. |
| `operation.resume` | `{"operation_id": id}`. For an interrupted, failed or cancelled operation. Queues a new operation, linked by `resumes`, that continues from the last captured stage (saved sound, then performance, then composed score, then a plain rerun) with the same seed. It happens only when called: Riff never resumes or re-queues a cancelled or interrupted take by itself. `POST /api/jobs/{id}/retry` is the same call. |
| `operation.cancel` | `{"operation_id": id}`. Cancels the job. Completed stages stay in the receipt. |
| `family.create` | `{"name": "...", "takes": [recipe, ...], "shared": {...}, "context": {...}}`. Creates a named family and queues one study per take. See Study families. |
| `GET /api/v1/families/{id}` | A family's name, shared inputs, takes with their differences, and selection history. |
| `GET /api/v1/families` | Families, most recently active first. `named=true\|false`, `limit` and `cursor` as for operations. |
| `family.rename` | `{"family_id": id, "name": "..."}`. Names a family started implicitly, or renames one. Changes only the name. |

The Studio's `POST /api/generations` and `POST /api/plans` run the same
implementation, so a take queued from the form has the same operation record as
one queued by an agent. Their responses keep their shape and add `operation_id`,
`family_id` and `replayed`.

## Walzer parts and mixes

The Studio uses two synchronous operations from the same catalog an agent
can read at `/api/capabilities`. Each successful POST returns 201 with the new
library track ID. Both operations create a new recording on every submission.
Use `GET /api/tracks/{id}/audio` to listen and `GET /api/tracks/{id}` for
the saved recipe. The local library holds the inputs and the output together.

`POST /api/v1/operations/walzer.render` plays selected voices from an ABC
score through the local Walzer synthesizer. The positions in `voices` start
at zero, in ABCJS playback order. Omit the field for the full arrangement.
The returned `frames`, `rate` and `pcm_sha256` describe the rendered PCM.

```json
{"title":"First passage","abc":"X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\nCDEF|[CEG]4|","voices":[0],"sound":"pluck"}
```

`POST /api/v1/operations/walzer.mix` combines a Walzer part and any other
library recording. Use the rendered part's ID for `layer` and the backing
recording's ID for `base`.

```json
{"base":"<backing track ID>","layer":"<Walzer track ID>","balance":0.35,"offset":0.3}
```

Riff resamples both sources to 48 kHz. A balance of 0.35 uses 65% of the
backing signal and 35% of the part. At 0.3 seconds the part starts at frame
14,400. The file runs to the later end time. The returned `offset` reflects
the actual entrance after sample rounding. Riff keeps links to the base and
layer so the mix can be remade with different settings. The mix is a stereo
16-bit WAV. It can itself be the base of a further mix.

## Deriving takes

`take.develop` and `take.replay` build the new recipe on the server from the
source's recorded inputs, so an agent does not hydrate a draft from page state.
`source` is a take, job or operation ID. Every recorded input is carried
(words, direction, mode, duration, solver, steps, sampling controls, adapters).
References are chosen with `retain`, a list of `seed`, `score` and
`performance`; they cannot be set in `changes`.

- `take.develop` defaults to `["seed", "score", "performance"]`: whatever the source
  verifiably has. A default that cannot be kept (no composed score, planning set to
  Direct, edited notation supplied, no saved performance, or a new length in
  `changes` while a performance is kept) is skipped and explained in
  `derivation.notes`. Naming it in `retain` makes it an error instead.
- `retain: []` carries the inputs only, which is an ordinary variation with a new
  seed.
- A retained performance fixes the duration, so the new take is as long as the
  performance. To make a longer or shorter take, set `changes.max_seconds` (the
  default then skips the performance with a note) or leave `performance` out of
  `retain`; naming `performance` in `retain` together with `max_seconds` is refused. Retained scores and performances are verified when the draft is
  built, and again by the queue.
- `enqueue: false` returns `{draft, derivation, parent, validation}` and queues
  nothing. The Studio uses it to fill the editor.
- The new take's `parent_track_id` is the source take, so the lineage view shows
  the link. Its operation `parent` is the source operation, and it joins that
  operation's family.

The receipt's `derivation` records the source, what was `retained`, `notes`, the
input `changed` against the source (the lineage difference format), and the
`selection` it came from: the one passed as `selection`, or the source take's
latest selection in its family.

## Study families

A family groups studies and everything grown from them. It is the `family_id` every
operation already carries: a new study starts one, and `take.develop`,
`take.replay` and `operation.resume` join their source's family. Naming adds a
label and a place for provenance without changing any recorded take.

- `family.create` takes one or more study recipes in `takes`. Recipe fields that
  every study has can be given once in `shared`; each study is `{...shared, ...take}`.
  Every study is validated before any is queued. Each study's own key is derived
  from the family and the take's position in `takes`. Repeating the same request
  (same `idempotency_key`, same `takes` in the same order) after a failure
  therefore queues only the studies still missing and returns the same family.
  Changing or reordering `takes` under one key is a different request and is
  refused with 409. Without an `idempotency_key` a repeat starts a second family, so a refusal
  part way then names the family: read it with `GET /api/v1/families/{id}` and add the rest with
  `study.create` and that `family_id`. There is no limit on the number of takes.
- `study.create` with `family_id` adds a study to an existing family. The family's
  declared `shared` inputs are provenance and are never merged into that study; send
  the whole recipe.
- `family.rename` names a family that began implicitly, or renames one. It changes
  only the name.
- `context` is free JSON the caller wants kept with the family, for example the
  brief it started from. It is set by `family.create`, returned unchanged, and not
  changed by `family.rename`.

`GET /api/v1/families/{id}` returns:

- `declared_shared`: the shared recipe fields the caller declared at creation.
  Provenance only.
- `common`: the recorded inputs every study actually has in common, computed from
  the takes (same field list as `inputs.compare`, plus the composed score and
  performance). This is what the Studio shows as shared.
- `takes`, oldest first, each with `role` (`study`, `develop`, `replay`,
  `resume`), `status`, `seed`, `stages`, `outputs`, editable `settings`,
  `parent`, `children`, `selected`, and `diff`. For a study, `diff` lists the
  recorded inputs where it differs from the other studies, so the studies' own
  differences (seed, length, solver, score source, planning mode, acoustic
  settings) are what you read. For a developed, replayed or resumed take, `diff`
  lists its changes against the take it continues, with `before` and `value`
  (null if that take is unavailable). A value that was never recorded has
  `recorded: false` and is not treated as a default.
- `selection`: the current choice and the full history from `take.select`.

To promote a chosen study, call `take.select` with a rationale, then
`take.develop` with the take and the controls to change. The new take keeps the
seed and verified score by default and records its parent, family and selection.
The studies' own recipes are never edited.

## Identity

`study.create` returns `operation_id`, `job_id`, `family_id`, `parent`, `status`
and the receipt from the call that queues the job. The operation record and the
job are written in one database transaction, so there is no job without an
operation record or the reverse, including when recording fails.

`family_id` groups related work. A new study starts a family; a take with a
recorded parent (`parent_track_id` or `performance_source`) joins its parent's
family. `parent` is the take this one continues, or `null`.

## Idempotency

Send `idempotency_key` in the body, or an `Idempotency-Key` header on the Studio
routes. A key is unique per operation name.

- Same key, same input: the original operation is returned with `replayed: true`
  and HTTP 200. Nothing is queued.
- Same key, different input: HTTP 409 with both request digests. Nothing is
  queued.
- No key: the request is not deduplicated.

Keys are kept for the life of the operation record. Choose a key per intended
take, and reuse it when a response is lost.

## Receipts

A receipt binds, at the time the server accepted the work:

- `request`: the input exactly as submitted.
- `effective_recipe`: the recipe after validation and defaults, as queued.
- `references`: each resolved reference with its opaque ID and captured
  provenance (score hash, token count and source job; performance frames and
  hash; saved sound metadata; adapter receipts).
- `runtime`: the Riff version and engine capabilities.
- `seed`.

and, read live from the job so it is complete after a restart:

- `job`: status, error and timestamps.
- `stages`: `plan`, `performance`, `sound` and `audio`, each `not_applicable`,
  `pending`, `reused` (with `from`), `done`, `failed` (with `error`) or
  `not_produced` once the job has ended without it.
- `symbolic_plan`: the composed score's identity.
- `outputs`: `track_id`, `score_source`, `performance_source` and
  `acoustic_source` IDs that later operations accept.
- `errors`, `result_recipe` (the job's recipe now, with captured stage
  artifacts) and `terminal`.

Operation records are stored in the library database. Jobs made before this
surface existed have no record: `GET` on their job ID returns a receipt derived
from the job row with `recorded: false` and the missing fields named in
`unrecorded`. `request`, `references` and `runtime` are not reconstructed.

## The Studio and agents share one implementation

Every take the Studio queues (the main form, studies, score composition, saved
sound finishing and producer recommendations) is posted to `/api/generations` or
`/api/plans`, which call the same `Operations.submit` as `study.create`. Validation,
reference resolution, the queue and the operation record are therefore one code
path. The Studio sends an `Idempotency-Key` with each submit and keeps it only
when no response arrived, so asking again for the same recipe after a lost
response returns the take already queued instead of queueing a second one.

The Studio's editor still fills itself from a take in browser code. It holds
fields only the page has (readable notation, draft text, undo), and the browser
tests that cover score replay mock the API with synthetic recipes. The study
families work (#10) did not change this: its Develop form calls `take.develop`
directly, but Refine this performance, Render performance and variation still fill
the editor in browser code. Moving them onto the server drafts (`enqueue: false`)
is a separate follow-up. Until then the two are held together by tests rather
than by construction:

- `tests/agent-parity.mjs` drives the real controls against a real server and checks
  that the recipe the Studio builds for **Refine this performance**, for **Render
  performance** in the history, and for a variation equals, after validation, the
  draft `take.replay` or `take.develop` returns for the same take. A change to what
  the server carries over, or to what the page carries over, fails it.
- Finishing a saved sound (**Finish audio**) is not covered in the browser, because
  the browser fixture has no native saved-sound artifacts. `tests/test_operations.py`
  checks that `take.replay` with `replay: "sound"` queues exactly the take the
  Studio's `{acoustic_source, decoder, title}` request does, using a stub of the
  saved-sound service.
