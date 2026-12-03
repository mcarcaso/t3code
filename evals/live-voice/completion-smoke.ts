import * as Schema from "effect/Schema";
import { VoiceConversation } from "../../packages/client-runtime/src/live-voice/conversation.ts";
import { openaiRealtimeVoice } from "../../packages/client-runtime/src/live-voice/openai.ts";
// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalTimers:off globalConsole:off globalDate:off - real OpenAI smoke boundary with synthetic conversation only.
import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SecretResolver from "../../packages/secret-provider-core/src/server/SecretResolver.ts";
import { LiveVoicePreferences } from "@t3tools/contracts";
import * as LiveVoice from "../../apps/server/src/speech/LiveVoice.ts";
import * as ServerSettings from "../../apps/server/src/serverSettings.ts";
import { CommandReceiptStoreV2 } from "../../apps/server/src/orchestration-v2/CommandReceiptStore.ts";
import { WorkspaceFileSystem } from "../../apps/server/src/workspace/WorkspaceFileSystem.ts";
import * as ProjectionStore from "../../apps/server/src/orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "../../apps/server/src/orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../../apps/server/src/project/ProjectService.ts";
import {
  v2Projection,
  v2ThreadId,
} from "../../packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import type { LiveVoiceSession } from "../../packages/client-runtime/src/live-voice/types.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    "key-file": { type: "string" },
    out: { type: "string" },
    "pcm-file": { type: "string" },
    "mute-after-speech": { type: "boolean" },
    "settings-file": { type: "string" },
  },
});
if (!values["key-file"] || !values.out) throw new Error("--key-file and --out are required");
const key = (await NodeFSP.readFile(values["key-file"], "utf8")).trim();
const preferences = Schema.decodeUnknownSync(LiveVoicePreferences)(
  values["settings-file"]
    ? JSON.parse(await NodeFSP.readFile(values["settings-file"], "utf8")).liveVoicePreferences
    : {},
);
const state = await Effect.runPromise(
  Effect.gen(function* () {
    const live = yield* LiveVoice.LiveVoice;
    const bootstrap = yield* live.bootstrap(v2ThreadId);
    return { bootstrap, configuration: yield* live.configuration };
  }).pipe(
    Effect.provide(
      LiveVoice.layer.pipe(
        Layer.provide(
          ServerSettings.ServerSettingsService.layerTest({
            liveVoicePreferences: preferences,
            cloudSpeechCredentials: { openai: key },
          }),
        ),
        Layer.provide(NodeServices.layer),
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        Layer.provide(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(v2Projection.thread),
            getThreadRecords: () => Effect.succeed(v2Projection),
          }),
        ),
        Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({})),
        Layer.provide(Layer.mock(CommandReceiptStoreV2)({})),
        Layer.provide(Layer.mock(WorkspaceFileSystem)({})),
        Layer.provide(
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        ),
      ),
    ),
    Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
      const response = await fetch(input, init);
      if (!response.ok) {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const detail = (await response
          .clone()
          .json()
          .catch(() => ({}))) as {
          detail?: Array<{ loc?: Array<string | number> }> | { status?: string; message?: string };
        };
        console.log({
          host: url.host,
          path: url.pathname,
          status: response.status,
          error: !Array.isArray(detail.detail) ? detail.detail?.status : undefined,
          validation: Array.isArray(detail.detail)
            ? detail.detail.map((item) => item.loc)
            : undefined,
        });
      }
      return response;
    }),
  ),
);

const connect = openaiRealtimeVoice.connect;
const wireEvents: Array<{
  type?: string;
  event_id?: string;
  item_id?: string;
  response_id?: string;
}> = [];
const NativeSocket = globalThis.WebSocket;
class DiagnosticSocket extends NativeSocket {
  constructor(...args: ConstructorParameters<typeof NativeSocket>) {
    super(...args);
    this.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      const { type, event_id, item_id, response_id } = JSON.parse(event.data);
      wireEvents.push({ type, event_id, item_id, response_id });
    });
  }
}
globalThis.WebSocket = DiagnosticSocket;
const pcm = values["pcm-file"] ? await NodeFSP.readFile(values["pcm-file"]) : null;
let capture: (pcm: string) => void;
let session: LiveVoiceSession;
let audioBytes = 0;
let requested = false;
let taskStarted = 0;
let finalResultReceived = false;
let completionAudioBaseline: number | null = null;
let stopCapture = false;
const events: unknown[] = [];
const result =
  "The check is complete. The most memory-hungry process is Violet Lantern, using 321 megabytes.";
// Wraps the production adapter to observe its events and drive the synthetic request.
openaiRealtimeVoice.connect = async (options) => {
  session = await connect({
    ...options,
    onEvent: (event) => {
      events.push(event);
      if (
        event.type === "transcript" &&
        event.role === "assistant" &&
        event.final !== false &&
        /violet lantern/i.test(event.text)
      )
        finalResultReceived = true;
      options.onEvent(event);
    },
    onOpen: () => {
      options.onOpen();
      setTimeout(() => {
        if (pcm) {
          void (async () => {
            for (let offset = 0; offset < pcm.length; offset += 4800) {
              if (stopCapture) break;
              capture(pcm.subarray(offset, offset + 4800).toString("base64"));
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (values["mute-after-speech"]) {
              conversation.toggleMute();
              return;
            }
            // Real clients continue sending silence, including while the assistant speaks.
            for (let i = 0; i < 350; i++) {
              if (stopCapture) break;
              capture(Buffer.alloc(4800).toString("base64"));
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          })();
        } else {
          session.addHistory([
            { role: "user", text: "Check memory usage on the Mac connected to this chat." },
          ]);
          session.requestResponse("Handle the latest user request using start_task.");
        }
      }, 100);
    },
  });
  return session;
};
const conversation = new VoiceConversation({
  newId: () => "completion-smoke",
  bootstrap: async () => state.bootstrap,
  createAudio: async (onInput) => {
    capture = onInput;
    return {
      setMuted() {},
      interrupt() {},
      close() {},
      async play(pcm) {
        audioBytes += Buffer.from(pcm, "base64").length;
      },
    };
  },
  createTask: async (id) => {
    requested = true;
    taskStarted = Date.now();
    return { id, status: "queued", result: null };
  },
  getTask: async (id) => {
    const completed = Date.now() - taskStarted > 10000;
    if (completed && completionAudioBaseline === null) completionAudioBaseline = audioBytes;
    return { id, status: completed ? "completed" : "running", result: completed ? result : null };
  },
  finish: async () => {},
});
await conversation.start();
const started = Date.now();
while (Date.now() - started < 45000) {
  if (conversation.snapshot().error) break;
  if (finalResultReceived && conversation.snapshot().phase === "listening") break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}
const snapshot = conversation.snapshot();
const passed =
  requested &&
  finalResultReceived &&
  completionAudioBaseline !== null &&
  audioBytes > completionAudioBaseline;
stopCapture = true;
await conversation.hangUp();
await NodeFSP.writeFile(
  values.out,
  JSON.stringify({ passed, requested, audioBytes, snapshot, events, wireEvents }, null, 2),
  { mode: 0o600 },
);
console.log({
  passed,
  requested,
  audioBytes,
  error: snapshot.error,
  transcripts: snapshot.transcript,
});
if (!passed) process.exitCode = 1;
