# Live voice handoff

Checks the actual OpenAI Realtime model against the production instructions and
function declarations. The synthetic cases come from the requested hybrid voice
workflow: ordinary conversation stays in voice, while research, local resource checks, and file work become agent tasks. The capability-correction case checks that a previous research-only claim does not block delegation. The saved-voice-context case checks that historical context answers a new question without repeating an earlier task. No tools are executed and no personal context is supplied.

From `evals`, run `pnpm live-voice --out runs/live-voice`. Use `--case greeting`
for one case, `--model` to select an OpenAI Realtime model, and `--env-file` for an
explicit reviewed environment file containing `OPENAI_API_KEY`. Keys never appear
in arguments or reports.

Each case opens one paid realtime session and requests one short response. Audio
output and text context are billed at the selected model's current API rates.
Run multiple samples when comparing instruction changes.

The smoke tests use the production shared adapter. Supply an owner-only key file
(never the key itself as an argument), an output path, and optionally a raw 24 kHz
mono PCM16 synthetic utterance with `--pcm-file`:

```sh
node live-voice/openai-smoke.ts --key-file /private/path/key --out /tmp/openai-voice-result.json
```

It checks prior chat recall, audio output and a local-computer request handed to
`create_agent_task`, then returns a synthetic queued result. It does not execute
agent work. With `--pcm-file`, that request is spoken audio and input transcription
is also checked. Each run makes one short, billed OpenAI Realtime session.

`completion-smoke.ts` takes the same `--key-file`, `--out` and `--pcm-file` options and
runs the server bootstrap plus the shared conversation through a synthetic task that
completes after ten seconds, checking that the result is announced aloud.
