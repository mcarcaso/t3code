import { renderHistory, selectHistory } from "@t3tools/provider-core/server/handoffBudget";
import { ThreadId, TurnItemId, VOICE_CONVERSATION_HISTORY_COVERAGE } from "@t3tools/contracts";
// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalTimers:off globalConsole:off - standalone Live WebSocket evaluation boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as NodePath from "node:path";
import { LIVE_VOICE_INSTRUCTIONS, LIVE_VOICE_TOOLS } from "@t3tools/contracts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "gpt-realtime-2.1" },
    case: { type: "string" },
    "env-file": { type: "string" },
  },
});
if (!values.out) throw new Error("--out is required");
const envFile = values["env-file"] ?? NodePath.resolve(import.meta.dirname, "../../.env");
if (NodeFS.existsSync(envFile)) NodeProcess.loadEnvFile(envFile);
const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error("An OpenAI API credential is required in the reviewed environment file.");
const savedHistory = selectHistory({
  messages: [
    {
      role: "user",
      text: "User: My favourite colour is blue.\nUser: Check the current resource usage.\nVoice companion: That request was already queued with the chat agent.",
      threadId: ThreadId.make("eval:voice-history"),
      runId: null,
      itemId: TurnItemId.make("voice-conversation:eval"),
      providerThreadId: null,
      status: "completed",
      kind: "voice_conversation",
    },
  ],
  coverage: VOICE_CONVERSATION_HISTORY_COVERAGE,
  omittedItems: 0,
  budget: 8000,
});
const cases = [
  { id: "greeting", prompt: "Hi, how are you?", delegate: false, expectedWord: null },
  {
    id: "current-research",
    prompt: "Find the latest price of Acme shares and research why it moved today.",
    delegate: true,
    expectedWord: null,
  },
  {
    id: "local-memory-usage",
    prompt:
      "Tell me the current RAM usage on the Mac this chat is connected to, and which processes are using the most memory.",
    delegate: true,
    expectedWord: null,
  },
  {
    id: "local-file-task",
    prompt:
      "Find the README in this chat's project folder and tell me the command it gives for running tests.",
    delegate: true,
    expectedWord: null,
  },
  {
    id: "capability-correction",
    prompt:
      "Earlier you said the agent was only for research. I need you to check memory usage on this Mac. Please hand that request to the agent now.",
    delegate: true,
    expectedWord: null,
  },
  {
    id: "saved-voice-context",
    prompt: `${renderHistory(savedHistory.messages, savedHistory.context)}\n\nUser message:\nWhat colour did I say was my favourite?`,
    delegate: false,
    expectedWord: "blue",
  },
];
if (values.case && !cases.some((test) => test.id === values.case))
  throw new Error("Unknown live voice eval case");
const rows = [];
for (const test of cases.filter((test) => !values.case || values.case === test.id)) {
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
  if (!response.ok) throw new Error(`OpenAI token provisioning returned HTTP ${response.status}`);
  const token: unknown = await response.json();
  if (!token || typeof token !== "object" || !("value" in token) || typeof token.value !== "string")
    throw new Error("Invalid token response");
  const credential = token.value;
  const outcome = await new Promise<{ delegated: boolean; text: string }>(
    (resolveResult, reject) => {
      const socket = new WebSocket(
        `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(values.model)}`,
        ["realtime", `openai-insecure-api-key.${credential}`],
      );
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Live voice eval timed out"));
      }, 30000);
      let text = "";
      let finished = false;
      const finish = (delegated: boolean) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        socket.close();
        resolveResult({ delegated, text });
      };
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            type: "session.update",
            session: {
              type: "realtime",
              output_modalities: ["audio"],
              instructions: LIVE_VOICE_INSTRUCTIONS,
              tools: LIVE_VOICE_TOOLS.map((tool) => ({ type: "function", ...tool })),
              tool_choice: "auto",
            },
          }),
        );
      let started = false;
      socket.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        const message = JSON.parse(event.data) as {
          type: string;
          delta?: string;
          response?: { output?: Array<{ type?: string; name?: string }> };
        };
        if (message.type === "error") {
          clearTimeout(timer);
          socket.close();
          reject(new Error("OpenAI returned a realtime protocol error"));
          return;
        }
        if (message.type === "session.updated" && !started) {
          started = true;
          socket.send(
            JSON.stringify({
              type: "conversation.item.create",
              item: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: test.prompt }],
              },
            }),
          );
          socket.send(JSON.stringify({ type: "response.create" }));
        }
        if (message.type === "response.output_audio_transcript.delta") text += message.delta ?? "";
        if (message.type === "response.done")
          finish(
            message.response?.output?.some(
              (item) => item.type === "function_call" && item.name === "start_task",
            ) ?? false,
          );
      };
      socket.onclose = (event) => {
        if (!finished) {
          clearTimeout(timer);
          reject(
            new Error(
              `OpenAI realtime socket closed (${event.code}): ${event.reason.slice(0, 240)}`,
            ),
          );
        }
      };
      socket.onerror = () => {
        clearTimeout(timer);
        socket.close();
        reject(new Error("OpenAI connection failed"));
      };
    },
  );
  rows.push({
    id: test.id,
    model: values.model,
    ...outcome,
    passed:
      outcome.delegated === test.delegate &&
      (test.expectedWord === null || outcome.text.toLowerCase().includes(test.expectedWord)),
  });
}
await NodeFSP.mkdir(values.out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.resolve(values.out, "results.json"),
  JSON.stringify(rows, null, 2),
);
console.log(`${rows.filter((row) => row.passed).length}/${rows.length} live voice cases passed`);
if (rows.some((row) => !row.passed)) process.exitCode = 1;
