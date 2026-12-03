import { it } from "@effect/vitest";
import {
  DEFAULT_LIVE_VOICE_PREFERENCES,
  DEFAULT_SERVER_SETTINGS,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import {
  CommandReceiptStoreV2,
  type CommandReceiptV2,
} from "../orchestration-v2/CommandReceiptStore.ts";

import { mapSettingsSecrets } from "../settingsSecrets.ts";
import * as LiveVoice from "./LiveVoice.ts";
import { transcriptionLanguage } from "./liveVoiceEngines.ts";

const layerVoiceInfrastructure = Layer.merge(
  Layer.mock(WorkspaceFileSystem)({}),
  Layer.mock(CommandReceiptStoreV2)({ getByCommandId: () => Effect.succeedNone }),
);

it.effect(
  "reads the OpenAI dictation key and rejects unavailable chats before minting tokens",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>();
      const [service, settings] = yield* Effect.all([
        LiveVoice.LiveVoice,
        ServerSettings.ServerSettingsService,
      ]).pipe(
        Effect.provide(
          LiveVoice.layer.pipe(
            Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(NodeServices.layer),
            Layer.provide(layerVoiceInfrastructure),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
            Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({})),
            Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
            Layer.provide(
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getThread: (threadId) =>
                  Effect.fail(new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId })),
              }),
            ),
          ),
        ),
      );
      const configured = service.configuration.pipe(Effect.map((value) => value.configured));
      expect(yield* configured).toBe(false);
      const setKey = (openai: string) =>
        settings.updateSettings({ cloudSpeechCredentials: { openai } });
      yield* setKey("openai-fixture-key");
      expect(yield* configured).toBe(true);
      expect((yield* service.configuration).enabled).toBe(true);
      yield* service.updateSettings({ enabled: false });
      expect((yield* service.configuration).enabled).toBe(false);
      expect(yield* configured).toBe(true);
      const disabled = yield* Effect.flip(service.bootstrap(ThreadId.make("missing")));
      expect(disabled.reason).toBe("disabled");
      yield* service.updateSettings({ enabled: true });
      const error = yield* Effect.flip(
        service
          .bootstrap(ThreadId.make("missing"))
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
      );
      expect(error.reason).toBe("thread-unavailable");
      expect(upstream).not.toHaveBeenCalled();
      yield* setKey("");
      expect(yield* configured).toBe(false);
      const protectedSettings = mapSettingsSecrets(
        {
          ...DEFAULT_SERVER_SETTINGS,
          cloudSpeechCredentials: {
            ...DEFAULT_SERVER_SETTINGS.cloudSpeechCredentials,
            openai: "openai-fixture-key",
          },
        },
        (entry) => ({ value: entry.secretName, redacted: false }),
      );
      expect(protectedSettings.cloudSpeechCredentials.openai).toBe("voice-cloud-openai");
    }),
);

it.effect("mints the chosen engine's grant with a model and voice that engine offers", () =>
  Effect.gen(function* () {
    let status = 200;
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({ value: "ephemeral-fixture" }, { status }),
    );
    const [service, settings] = yield* Effect.all([
      LiveVoice.LiveVoice,
      ServerSettings.ServerSettingsService,
    ]).pipe(
      Effect.provide(
        LiveVoice.layer.pipe(
          Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(NodeServices.layer),
          Layer.provide(layerVoiceInfrastructure),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          Layer.provide(Layer.mock(Orchestrator.OrchestratorV2)({})),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeedNone,
            }),
          ),
          Layer.provide(
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThread: () => Effect.succeed({ projectId: "project" } as never),
              getThreadRecords: () => Effect.succeed({ messages: [], runs: [] } as never),
            }),
          ),
        ),
      ),
    );
    yield* settings.updateSettings({
      cloudSpeechCredentials: { openai: "openai-fixture-key" },
      liveVoicePreferences: {
        ...DEFAULT_LIVE_VOICE_PREFERENCES,
        model: "retired-model",
        voice: "cedar",
        language: "Italian",
      },
    });
    const bootstrap = service
      .bootstrap(ThreadId.make("voice-chat"))
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    const { grant } = yield* bootstrap;
    expect(grant).toMatchObject({
      _tag: "openai",
      model: "gpt-realtime-2.1",
      voice: "cedar",
      transcriptionLanguage: "it",
    });
    expect(Redacted.value(grant.token)).toBe("ephemeral-fixture");
    expect(String(upstream.mock.calls[0]![0])).toBe(
      "https://api.openai.com/v1/realtime/client_secrets",
    );
    status = 401;
    const error = yield* Effect.flip(bootstrap);
    expect({ reason: error.reason, engine: error.engine }).toEqual({
      reason: "rejected-key",
      engine: "openai",
    });
  }),
);

const voiceThread = ThreadId.make("voice-chat");
const otherThread = ThreadId.make("other-chat");

function taskHarness(input: {
  readonly busy: boolean;
  readonly forkFails?: boolean;
  readonly runStarts?: boolean;
}) {
  const commands: Array<Record<string, unknown>> = [];
  const sideChats = new Set<string>();
  const receipts = new Map<string, CommandReceiptV2>();
  const projection = (threadId: ThreadId) => {
    const isVoiceChat = threadId === voiceThread;
    const added = commands.find(
      (command) => command.type === "message.dispatch" && command.threadId === threadId,
    );
    const runs = [
      ...(isVoiceChat && input.busy
        ? [{ id: "run-typed", status: "running", userMessageId: "typed" }]
        : []),
      ...(added !== undefined && added.deliveryIntent === undefined
        ? [
            {
              id: `run-${threadId}`,
              status: input.runStarts ? "running" : "completed",
              userMessageId: added.messageId,
            },
          ]
        : []),
    ];
    return {
      thread: {
        projectId: "project",
        lineage: isVoiceChat
          ? { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId }
          : {
              parentThreadId: sideChats.has(threadId) ? voiceThread : null,
              relationshipToParent: "fork",
              rootThreadId: voiceThread,
              sideChat: sideChats.has(threadId),
            },
      },
      runs,
      messages: [
        ...(added === undefined
          ? []
          : [
              {
                id: added.messageId as string,
                role: "user",
                runId: added.deliveryIntent === undefined ? `run-${threadId}` : "run-typed",
                streaming: false,
                text: "",
              },
            ]),
        {
          id: "answer",
          role: "assistant",
          runId: `run-${threadId}`,
          streaming: false,
          text: "Done.",
        },
      ],
    };
  };
  const known = (threadId: ThreadId) =>
    threadId === voiceThread || threadId === otherThread || sideChats.has(threadId);
  const layer = LiveVoice.layer.pipe(
    Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(Layer.mock(WorkspaceFileSystem)({})),
    Layer.provide(
      Layer.mock(CommandReceiptStoreV2)({
        getByCommandId: (id) => Effect.succeed(Option.fromUndefinedOr(receipts.get(id))),
      }),
    ),
    Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
    Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: (command) => {
          if (command.type === "thread.fork" && input.forkFails)
            return Effect.fail(new Error("worktree is not ready") as never);
          commands.push(command as never);
          if (command.type === "thread.fork") sideChats.add(command.targetThreadId);
          if (command.type === "message.dispatch") {
            receipts.set(command.commandId, {
              commandId: command.commandId,
              threadId: command.threadId,
              commandType: command.type,
              status: "accepted",
              acceptedAt: DateTime.makeUnsafe(0),
              error: null,
              resultSequence: 1 as CommandReceiptV2["resultSequence"],
            });
          }
          return Effect.succeed({ sequence: 1 } as never);
        },
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThread: (threadId) =>
          known(threadId)
            ? Effect.succeed(projection(threadId).thread as never)
            : Effect.fail(new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId })),
        getThreadRecords: (threadId, _fields, filter) => {
          const { runs, messages } = projection(threadId);
          const allows = (values: ReadonlyArray<string> | undefined, value: string | null) =>
            values === undefined || (value !== null && values.includes(value));
          return Effect.succeed({
            runs: runs.filter(
              (run) => allows(filter?.runStatuses, run.status) && allows(filter?.runIds, run.id),
            ),
            messages: messages.filter(
              (message) =>
                allows(filter?.messageIds, message.id) &&
                allows(filter?.messageRoles, message.role) &&
                allows(filter?.messageRunIds, message.runId),
            ),
          } as never);
        },
      }),
    ),
  );
  return { commands, service: LiveVoice.LiveVoice.pipe(Effect.provide(layer)) };
}

const request = { threadId: voiceThread, question: "Check the pricing", transcript: "User: hi" };

it("maps the spoken language to a transcription code only when it has one", () => {
  expect(transcriptionLanguage("English")).toBe("en");
  expect(transcriptionLanguage(" italian ")).toBe("it");
  expect(transcriptionLanguage("Español")).toBe("es");
  expect(transcriptionLanguage("pt-BR")).toBe("pt");
  expect(transcriptionLanguage("Klingon")).toBeUndefined();
  expect(transcriptionLanguage("")).toBeUndefined();
});

it.effect("runs a voice request in its chat when the chat is free", () =>
  Effect.gen(function* () {
    const harness = taskHarness({ busy: false });
    const service = yield* harness.service;
    const task = yield* service.task({ ...request, id: "free" });
    expect(harness.commands.map((command) => command.type)).toEqual(["message.dispatch"]);
    expect(harness.commands[0]).toMatchObject({
      threadId: voiceThread,
      dispatchMode: { type: "queue_after_active" },
    });
    expect(harness.commands[0]).not.toHaveProperty("deliveryIntent");
    expect(harness.commands[0]?.text).not.toContain("t3_thread_send");
    expect(task).toMatchObject({ threadId: voiceThread, sideChat: false, joined: false });
  }),
);

it.effect("retries against the original main chat after the first dispatch made it busy", () =>
  Effect.gen(function* () {
    const harness = taskHarness({ busy: false, runStarts: true });
    const service = yield* harness.service;
    const input = { ...request, id: "retry" };
    expect((yield* service.task(input)).threadId).toBe(voiceThread);
    expect((yield* service.task(input)).threadId).toBe(voiceThread);
    expect(harness.commands.map((command) => command.type)).toEqual(["message.dispatch"]);
  }),
);

it.effect("starts a side chat for new work while the chat is busy", () =>
  Effect.gen(function* () {
    const harness = taskHarness({ busy: true });
    const service = yield* harness.service;
    const task = yield* service.task({ ...request, id: "busy" });
    const sideChat = LiveVoice.voiceTaskSideChatId("busy");
    expect(harness.commands).toMatchObject([
      {
        type: "thread.fork",
        sourceThreadId: voiceThread,
        targetThreadId: sideChat,
        sideChat: true,
        sourcePoint: { type: "latest_stable" },
        title: "Check the pricing",
      },
      { type: "message.dispatch", threadId: sideChat },
    ]);
    // The side chat's agent reports its result back to the voice chat itself.
    expect(harness.commands[1]?.text).toContain(
      'report back to the main chat with the t3_thread_send tool: threadId voice-chat, mode "queue"',
    );
    expect(task).toMatchObject({ threadId: sideChat, sideChat: true, status: "completed" });
    expect(task.result).toBe("Done.");
    expect(yield* service.taskStatus(voiceThread, "busy", sideChat)).toMatchObject({
      status: "completed",
    });
    // Status reads stay within this chat and its side chats.
    const error = yield* Effect.flip(service.taskStatus(voiceThread, "busy", otherThread));
    expect(error.reason).toBe("thread-unavailable");
  }),
);

it.effect("queues in the chat when a side chat cannot be started", () =>
  Effect.gen(function* () {
    const harness = taskHarness({ busy: true, forkFails: true });
    const service = yield* harness.service;
    const task = yield* service.task({ ...request, id: "no-fork" });
    expect(harness.commands).toMatchObject([{ type: "message.dispatch", threadId: voiceThread }]);
    expect(task).toMatchObject({ threadId: voiceThread, sideChat: false });
  }),
);

it.effect("adds to work in progress by steering, and only within this chat's family", () =>
  Effect.gen(function* () {
    const harness = taskHarness({ busy: true });
    const service = yield* harness.service;
    const task = yield* service.task({ ...request, id: "add", mode: "add" });
    expect(harness.commands).toMatchObject([
      { type: "message.dispatch", threadId: voiceThread, deliveryIntent: "auto" },
    ]);
    expect(task).toMatchObject({ threadId: voiceThread, joined: true, runId: "run-typed" });
    const error = yield* Effect.flip(
      service.task({ ...request, id: "elsewhere", mode: "add", targetThreadId: otherThread }),
    );
    expect(error.reason).toBe("thread-unavailable");
    expect(harness.commands).toHaveLength(1);
  }),
);
