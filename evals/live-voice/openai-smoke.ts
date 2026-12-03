// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalTimers:off globalConsole:off - standalone real API smoke test; never logs credentials.
import * as NodeFSP from "node:fs/promises";
import * as NodeUtil from "node:util";
import { LIVE_VOICE_INSTRUCTIONS, LIVE_VOICE_TOOLS } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { openaiRealtimeVoice } from "../../packages/client-runtime/src/live-voice/openai.ts";
import type { LiveVoiceSession } from "../../packages/client-runtime/src/live-voice/types.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    model: { type: "string", default: "gpt-realtime-2.1" },
    "pcm-file": { type: "string" },
    "key-file": { type: "string" },
    out: { type: "string" },
  },
});
if (!values["key-file"] || !values.out) throw new Error("--key-file and --out are required");
const key = (await NodeFSP.readFile(values["key-file"], "utf8")).trim();
const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
  method: "POST",
  redirect: "error",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    expires_after: { anchor: "created_at", seconds: 60 },
    session: { type: "realtime", model: values.model },
  }),
  signal: AbortSignal.timeout(15000),
});
if (!response.ok) throw new Error(`OpenAI provisioning returned HTTP ${response.status}`);
const token = (await response.json()) as { value: string };
if (typeof token.value !== "string")
  throw new Error("OpenAI did not return an ephemeral credential");
const abort = new AbortController();
let session: LiveVoiceSession;
let audioBytes = 0;
let inputTranscript = "";
let capture: ((pcm: string) => void) | undefined;
const inputAudio = values["pcm-file"] ? await NodeFSP.readFile(values["pcm-file"]) : null;
const feedInput = async () => {
  if (!inputAudio || !capture) return;
  const pcm = Buffer.concat([Buffer.alloc(24000), inputAudio, Buffer.alloc(48000)]);
  for (let offset = 0; offset < pcm.length && !abort.signal.aborted; offset += 4800) {
    capture(pcm.subarray(offset, offset + 4800).toString("base64"));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
let transcript = "";
let delegated = false;
let toolQuestion = "";
let stage: "history" | "tool" | "ack" = "history";
let historyPassed = false;
await new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => {
    abort.abort();
    reject(new Error("OpenAI smoke timed out"));
  }, 45000);
  const fail = (message: string) => {
    clearTimeout(timer);
    abort.abort();
    reject(new Error(message));
  };
  void openaiRealtimeVoice
    .connect({
      grant: {
        _tag: "openai",
        token: Redacted.make(token.value),
        model: values.model,
        voice: "marin",
      },
      instructions: LIVE_VOICE_INSTRUCTIONS,
      tools: LIVE_VOICE_TOOLS,
      signal: abort.signal,
      createAudio: async (onInput, config) => {
        capture = onInput;
        if (config.inputSampleRate !== 24000 || config.outputSampleRate !== 24000)
          throw new Error("Unexpected PCM rates");
        return {
          setMuted() {},
          interrupt() {},
          close() {},
          async play(pcm) {
            audioBytes += Buffer.from(pcm, "base64").length;
          },
        };
      },
      onOpen: () => {
        session.addHistory([
          { role: "user", text: "My favourite colour is blue." },
          { role: "assistant", text: "Understood." },
          { role: "user", text: "What colour did I say was my favourite?" },
        ]);
        session.requestResponse("Answer the latest user message in one sentence.");
      },
      onEvent: (event) => {
        if (event.type === "transcript" && event.role === "user") inputTranscript = event.text;
        if (event.type === "tool_call") {
          delegated = event.name === "start_task";
          const input = event.input as { request?: unknown } | null;
          toolQuestion = typeof input?.request === "string" ? input.request : "";
          stage = "ack";
          session.submitToolResult(
            event.callId,
            { status: "queued", id: "smoke-task" },
            "Briefly acknowledge that this request was queued; do not claim it has completed.",
          );
        }
        if (event.type === "transcript" && event.role === "assistant" && event.final) {
          transcript += event.text + "\n";
          if (stage === "history") {
            historyPassed = event.text.toLowerCase().includes("blue");
            stage = "tool";
            if (inputAudio) void feedInput().catch(() => fail("Input audio test failed"));
            else {
              session.addHistory([
                {
                  role: "user",
                  text: "Tell me the current RAM usage on the Mac this chat is connected to and which processes use the most memory.",
                },
              ]);
              session.requestResponse("Handle the latest user request using the available tool.");
            }
          } else if (stage === "ack") {
            clearTimeout(timer);
            abort.abort();
            resolve();
          }
        }
      },
      onError: (message) => fail(typeof message === "string" ? message : "OpenAI voice error"),
    })
    .then((value) => {
      session = value;
    })
    .catch(() => fail("OpenAI adapter connection failed"));
});
const result = {
  model: values.model,
  historyPassed,
  delegated,
  toolQuestion,
  audioBytes,
  inputTranscript,
  transcript,
  passed:
    historyPassed &&
    delegated &&
    /RAM|memory/i.test(toolQuestion) &&
    audioBytes > 0 &&
    (!inputAudio || /memory/i.test(inputTranscript)),
};
await NodeFSP.writeFile(values.out, JSON.stringify(result, null, 2), { mode: 0o600 });
console.log(JSON.stringify({ historyPassed, delegated, audioBytes, passed: result.passed }));
if (!result.passed) process.exitCode = 1;
