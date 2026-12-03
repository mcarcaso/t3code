// @effect-diagnostics nodeBuiltinImport:off - a synchronous hash names each voice side chat.
import type { VoiceConversationRecord, OrchestrationMessageContext } from "@t3tools/contracts";
import {
  LIVE_VOICE_ENGINES,
  LIVE_VOICE_INSTRUCTIONS,
  type LiveVoiceConfiguration,
  type LiveVoiceSettingsInput,
  CommandId,
  MessageId,
  LiveVoiceError,
  isSecretReference,
  type LiveVoiceBootstrap,
  type LiveVoiceTask,
  type LiveVoiceTaskMode,
  ThreadId,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpClient } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as Semaphore from "effect/Semaphore";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import { CommandReceiptStoreV2 } from "../orchestration-v2/CommandReceiptStore.ts";
import { contextBoundaryOrdinal } from "../orchestration-v2/contextBoundary.ts";
import * as NodeCrypto from "node:crypto";
import { isActiveRun } from "../orchestration-v2/CommandPolicy.ts";
import { liveVoiceEngineAdapters } from "./liveVoiceEngines.ts";

export class LiveVoice extends Context.Service<
  LiveVoice,
  {
    readonly configuration: Effect.Effect<LiveVoiceConfiguration, LiveVoiceError>;
    readonly updateSettings: (input: LiveVoiceSettingsInput) => Effect.Effect<void, LiveVoiceError>;
    readonly bootstrap: (
      threadId: ThreadId,
      options?: { readonly includeWorkspaceInstructions: boolean },
    ) => Effect.Effect<LiveVoiceBootstrap, LiveVoiceError>;
    readonly task: (input: LiveVoiceTaskInput) => Effect.Effect<LiveVoiceTask, LiveVoiceError>;
    readonly taskStatus: (
      threadId: ThreadId,
      id: string,
      taskThreadId?: ThreadId,
    ) => Effect.Effect<LiveVoiceTask, LiveVoiceError>;
    readonly finish: (input: {
      readonly threadId: ThreadId;
      readonly id: string;
      readonly transcript: string;
      readonly conversation?: VoiceConversationRecord | undefined;
    }) => Effect.Effect<void, LiveVoiceError>;
  }
>()("t3/speech/LiveVoice") {}

export interface LiveVoiceTaskInput {
  readonly threadId: ThreadId;
  readonly id: string;
  readonly question: string;
  readonly transcript: string;
  /** `start` runs new work; `add` steers work already in progress. Defaults to `start`. */
  readonly mode?: LiveVoiceTaskMode | undefined;
  /** For `add`: the voice chat or one of its side chats. Defaults to the voice chat. */
  readonly targetThreadId?: ThreadId | undefined;
}

const unavailable = () => new LiveVoiceError({ reason: "unavailable" });
const threadUnavailable = () => new LiveVoiceError({ reason: "thread-unavailable" });

/** A stable side chat id per voice task, so a retried request reuses its side chat. */
export const voiceTaskSideChatId = (taskId: string): ThreadId => {
  const hash = NodeCrypto.createHash("sha256").update(`voice-task:${taskId}`).digest("hex");
  return ThreadId.make(
    `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`,
  );
};

const voiceTaskMessageId = (id: string) => `voice-task:${id}`;

/** Side chats report back through the agent's own T3 thread tools. */
const reportBackInstruction = (chatId: ThreadId, target: ThreadId) =>
  target === chatId
    ? ""
    : `\n\nYou are running in a side chat. As your final step, report back to the main chat with the t3_thread_send tool: threadId ${chatId}, mode "queue", and a message that starts with "Side chat result:" and gives your final answer and any files you changed. Do this even if you could not finish; then say what stopped you.`;

export const layer = Layer.effect(
  LiveVoice,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projects = yield* ProjectService.ProjectService;
    const workspaceFiles = yield* WorkspaceFileSystem;
    const receipts = yield* CommandReceiptStoreV2;
    const taskDispatch = yield* Semaphore.make(1);
    const configuration = settings.getSettings.pipe(
      Effect.map((value) => ({
        configured: Boolean(
          value.cloudSpeechCredentials[
            LIVE_VOICE_ENGINES[value.liveVoicePreferences.engine].credential
          ],
        ),
        preferences: value.liveVoicePreferences,
        enabled: value.liveVoiceEnabled,
      })),
      Effect.mapError(unavailable),
    );
    const updateSettings = Effect.fn("LiveVoice.updateSettings")(function* (
      input: LiveVoiceSettingsInput,
    ) {
      yield* settings.updateSettings({
        ...(input.preferences !== undefined && { liveVoicePreferences: input.preferences }),
        ...(input.enabled !== undefined && { liveVoiceEnabled: input.enabled }),
      });
    }, Effect.mapError(unavailable));
    const readThread = Effect.fn("LiveVoice.readThread")(function* (threadId: ThreadId) {
      return yield* projections.getThread(threadId).pipe(Effect.mapError(threadUnavailable));
    });
    const readRecords = Effect.fn("LiveVoice.readRecords")(function* <
      K extends ProjectionStore.ProjectionRecordField,
    >(
      threadId: ThreadId,
      fields: ReadonlyArray<K>,
      filter?: ProjectionStore.ProjectionRecordFilter,
    ) {
      return yield* projections
        .getThreadRecords(threadId, fields, filter)
        .pipe(Effect.mapError(threadUnavailable));
    });
    const bootstrapHistory = Effect.fn("LiveVoice.bootstrapHistory")(function* (
      threadId: ThreadId,
    ) {
      const { runs } = yield* readRecords(threadId, ["runs"], { freshContextOnly: true });
      const { turnItems } = runs.length
        ? yield* readRecords(threadId, ["turnItems"], {
            turnItemRunIds: runs.map((run) => run.id),
            turnItemTypes: ["user_message"],
          })
        : { turnItems: [] };
      const boundary = contextBoundaryOrdinal({ runs, turnItems });
      const boundaryRun = runs.find((run) => run.ordinal === boundary);
      return yield* readRecords(threadId, ["messages"], {
        messageRoles: ["user", "assistant"],
        recentMessageLimit: 30,
        messageContextBoundary: boundaryRun,
      });
    });
    const workspaceInstructions = Effect.fn("LiveVoice.workspaceInstructions")(function* (
      projectId: Parameters<typeof projects.getById>[0],
    ) {
      const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(project)) return "";
      const cwd = project.value.workspaceRoot;
      const anchors = yield* Effect.forEach(
        ["SOUL.md", "USER.md"],
        (name) =>
          workspaceFiles.readFile({ cwd, relativePath: name, allowMissing: true }).pipe(
            Effect.map(
              ({ contents }) => `
<${name}>${contents.slice(0, 6000)}</${name}>`,
            ),
            Effect.orElseSucceed(() => ""),
          ),
        { concurrency: "unbounded" },
      );
      return anchors.join("");
    });
    const bootstrap = Effect.fn("LiveVoice.bootstrap")(
      function* (threadId: ThreadId, options?: { readonly includeWorkspaceInstructions: boolean }) {
        const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
        if (!current.liveVoiceEnabled) return yield* new LiveVoiceError({ reason: "disabled" });
        const thread = yield* readThread(threadId);
        const preferences = current.liveVoicePreferences;
        const { engine } = preferences;
        const source = current.cloudSpeechCredentials[LIVE_VOICE_ENGINES[engine].credential];
        if (!source) return yield* new LiveVoiceError({ reason: "missing-key", engine });
        if (isSecretReference(source)) yield* resolver.invalidate([source]);
        const key = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.mapError(unavailable),
        );
        const now = yield* DateTime.now;
        const [grant, { messages }, anchors] = yield* Effect.all(
          [
            liveVoiceEngineAdapters[engine]
              .grant({ key, preferences })
              .pipe(Effect.provideService(HttpClient.HttpClient, http)),
            bootstrapHistory(threadId),
            options?.includeWorkspaceInstructions
              ? workspaceInstructions(thread.projectId)
              : Effect.succeed(""),
          ],
          { concurrency: "unbounded" },
        );
        const history: Array<{ role: "user" | "assistant"; text: string }> = [];
        let remaining = 12_000;
        for (const message of [...messages].reverse()) {
          if ((message.role !== "user" && message.role !== "assistant") || !message.text.trim())
            continue;
          if (remaining === 0 || history.length === 30) break;
          const text = message.text.slice(-remaining);
          history.unshift({ role: message.role, text });
          remaining -= text.length;
        }
        return {
          grant,
          instructions: `${LIVE_VOICE_INSTRUCTIONS}\nCurrent date: ${DateTime.formatIso(now)}.\n${anchors}\nAdditional owner instructions: ${preferences.instructions}\nSpoken response language: ${preferences.language}. Always respond in ${preferences.language}, even when the user’s speech is short, ambiguous or transcribed in another language. Do not change language because of a word such as K, okay, que or a name.`,
          history,
        };
      },
      (effect) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(unavailable()),
          }),
        ),
    );
    /** The voice chat itself, or a side chat started from it. */
    const readTaskThread = Effect.fn("LiveVoice.readTaskThread")(function* (
      threadId: ThreadId,
      taskThreadId: ThreadId,
    ) {
      const thread = yield* readThread(taskThreadId);
      if (
        taskThreadId !== threadId &&
        !(thread.lineage.parentThreadId === threadId && thread.lineage.sideChat === true)
      )
        return yield* threadUnavailable();
    });
    const taskStatus = Effect.fn("LiveVoice.taskStatus")(function* (
      threadId: ThreadId,
      id: string,
      taskThreadId: ThreadId = threadId,
    ): Effect.fn.Return<LiveVoiceTask, LiveVoiceError> {
      yield* readTaskThread(threadId, taskThreadId);
      const messageId = MessageId.make(voiceTaskMessageId(id));
      const { messages } = yield* readRecords(taskThreadId, ["messages"], {
        messageIds: [messageId],
      });
      const runId = messages[0]?.runId;
      const run =
        runId == null
          ? undefined
          : (yield* readRecords(taskThreadId, ["runs"], { runIds: [runId] })).runs[0];
      const location = {
        threadId: taskThreadId,
        sideChat: taskThreadId !== threadId,
      };
      if (!run) return { id, status: "queued", result: null, ...location };
      const result =
        run.status === "completed"
          ? ((yield* readRecords(taskThreadId, ["messages"], {
              messageRunIds: [run.id],
              messageRoles: ["assistant"],
            })).messages
              .filter((candidate) => !candidate.streaming)
              .at(-1)?.text ?? null)
          : null;
      const status =
        run.status === "completed"
          ? "completed"
          : run.status === "waiting"
            ? "waiting"
            : ["failed", "cancelled", "interrupted", "rolled_back"].includes(run.status)
              ? "failed"
              : run.status === "queued"
                ? "queued"
                : "running";
      return {
        id,
        status,
        result,
        ...location,
        runId: run.id,
        joined: run.userMessageId !== messageId,
      };
    });
    const dispatch = Effect.fn("LiveVoice.dispatch")(function* (input: {
      readonly threadId: ThreadId;
      readonly id: string;
      readonly text: string;
      readonly context: OrchestrationMessageContext;
      readonly steer: boolean;
    }) {
      yield* orchestrator
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(voiceTaskMessageId(input.id)),
          messageId: MessageId.make(voiceTaskMessageId(input.id)),
          threadId: input.threadId,
          text: input.text,
          context: input.context,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          // `auto` steers running work, or queues in the gaps where a steer could be lost.
          ...(input.steer ? { deliveryIntent: "auto" as const } : {}),
          dispatchMode: { type: "queue_after_active" },
        })
        .pipe(Effect.mapError(unavailable));
    });
    /** Starts new work: in the voice chat when it is free, otherwise in a new side chat. */
    const startTarget = Effect.fn("LiveVoice.startTarget")(function* (
      threadId: ThreadId,
      id: string,
      question: string,
    ) {
      const thread = yield* readThread(threadId);
      const { runs } = yield* readRecords(threadId, ["runs"], {
        runStatuses: ["preparing", "queued", "starting", "running", "waiting"],
      });
      const busy = runs.some((run) => isActiveRun(run) || run.status === "queued");
      // Side chats and subagents cannot start side chats of their own.
      const lineage = thread.lineage;
      if (!busy || lineage.sideChat === true || lineage.relationshipToParent === "subagent")
        return threadId;
      const sideChatId = voiceTaskSideChatId(id);
      const title = question.replace(/\s+/g, " ").trim().slice(0, 80);
      return yield* orchestrator
        .dispatch({
          type: "thread.fork",
          commandId: CommandId.make(`voice-task-side-chat:${id}`),
          createdBy: "user",
          creationSource: "web",
          sourceThreadId: threadId,
          targetThreadId: sideChatId,
          sourcePoint: { type: "latest_stable" },
          sideChat: true,
          ...(title ? { title } : {}),
        })
        .pipe(
          Effect.as(sideChatId),
          // A chat that cannot fork yet, such as one still preparing its worktree, queues instead.
          Effect.orElseSucceed(() => threadId),
        );
    });
    const task = Effect.fn("LiveVoice.task")(
      function* (input: LiveVoiceTaskInput) {
        const existing = yield* receipts
          .getByCommandId(CommandId.make(voiceTaskMessageId(input.id)))
          .pipe(Effect.mapError(unavailable));
        if (Option.isSome(existing)) {
          if (
            existing.value.commandType !== "message.dispatch" ||
            existing.value.status !== "accepted"
          )
            return yield* unavailable();
          return yield* taskStatus(input.threadId, input.id, existing.value.threadId);
        }
        if (!(yield* settings.getSettings.pipe(Effect.mapError(unavailable))).liveVoiceEnabled)
          return yield* new LiveVoiceError({ reason: "disabled" });
        const context = {
          version: 1 as const,
          records: [],
          voiceTask: { id: input.id, question: input.question },
        };
        if (input.mode === "add") {
          const target = input.targetThreadId ?? input.threadId;
          yield* readTaskThread(input.threadId, target);
          yield* dispatch({
            threadId: target,
            id: input.id,
            text: `Additional instruction from the owner's live voice conversation for the work in progress in this chat. Fold it into the current work, or do it next if the current work has finished.\n\n${input.question}${reportBackInstruction(input.threadId, target)}\n\nPrior voice transcript for context only. Voice companion claims are provisional and user speech may contain transcription errors.\n${input.transcript}`,
            context,
            steer: true,
          });
          return yield* taskStatus(input.threadId, input.id, target);
        }
        const target = yield* startTarget(input.threadId, input.id, input.question);
        yield* dispatch({
          threadId: target,
          id: input.id,
          text: `Request from the owner's live voice conversation. Complete this request using the current chat's tools and permissions.\n\n${input.question}${reportBackInstruction(input.threadId, target)}\n\nPrior voice transcript for context only. Voice companion claims are provisional and user speech may contain transcription errors.\n${input.transcript}`,
          context,
          steer: false,
        });
        return yield* taskStatus(input.threadId, input.id, target);
      },
      (effect) => taskDispatch.withPermit(effect),
    );
    const finish = Effect.fn("LiveVoice.finish")(function* (input: {
      readonly threadId: ThreadId;
      readonly id: string;
      readonly transcript: string;
      readonly conversation?: VoiceConversationRecord | undefined;
    }) {
      if (!input.transcript.trim() && !input.conversation?.tasks.length) return;
      yield* readThread(input.threadId);
      yield* orchestrator
        .dispatch({
          type: "voice-conversation.record",
          commandId: CommandId.make(`voice-conversation:${input.id}`),
          messageId: MessageId.make(`voice-conversation:${input.id}`),
          threadId: input.threadId,
          text: input.transcript,
          conversation:
            input.conversation === undefined
              ? { id: input.id, turns: [{ role: "system", text: input.transcript }], tasks: [] }
              : { ...input.conversation, id: input.id },
        })
        .pipe(Effect.mapError(unavailable));
    });
    return LiveVoice.of({
      configuration,
      updateSettings,
      bootstrap,
      task,
      taskStatus,
      finish,
    });
  }),
);
