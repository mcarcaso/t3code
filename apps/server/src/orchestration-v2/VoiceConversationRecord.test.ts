import * as ProjectService from "../project/ProjectService.ts";
import * as LiveVoice from "../speech/LiveVoice.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Redacted from "effect/Redacted";
import { vi } from "vite-plus/test";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { voiceConversationHandoffs } from "./VoiceConversationContext.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for guest shares"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "voice-conversation" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const threadId = ThreadId.make("thread:voice-conversation");
const voiceLayer = LiveVoice.layer.pipe(
  Layer.provide(Layer.mock(WorkspaceFileSystem)({})),
  Layer.provide(CommandReceiptStore.layer),
  Layer.provide(layerTest),
  Layer.provide(NodeServices.layer),
  Layer.provide(
    ServerSettings.ServerSettingsService.layerTest({
      cloudSpeechCredentials: { openai: "long-lived-openai-fixture" },
    }),
  ),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
  Layer.provide(Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone })),
);

it.effect("saves a voice conversation once without creating an agent run or provider work", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-voice-conversation"),
      threadId,
      projectId: ProjectId.make("project:voice-conversation"),
      title: "Review me",
      modelSelection: { instanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const live = yield* LiveVoice.LiveVoice;
    const conversation = {
      id: "session-one",
      turns: [
        { role: "user" as const, text: "Please remember the context." },
        { role: "assistant" as const, text: "Understood." },
      ],
      tasks: [],
    };
    yield* live.finish({
      threadId,
      id: conversation.id,
      transcript: "User: Please remember the context.\nVoice companion: Understood.",
      conversation,
    });
    yield* live.finish({
      threadId,
      id: conversation.id,
      transcript: "duplicate retry",
      conversation,
    });
    const projection = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
      threadId,
    );
    assert.lengthOf(projection.runs, 0);
    assert.lengthOf(projection.nodes, 0);
    assert.lengthOf(projection.providerTurns, 0);
    assert.lengthOf(projection.messages, 1);
    assert.lengthOf(projection.turnItems, 1);
    assert.lengthOf(projection.visibleTurnItems, 1);
    assert.equal(projection.visibleTurnItems[0]?.item.type, "user_message");
    assert.deepEqual(projection.messages[0]?.context?.voiceConversation, conversation);
    assert.equal(projection.turnItems[0]?.runId, null);
    assert.equal(
      projection.messages[0]?.text,
      "User: Please remember the context.\nVoice companion: Understood.",
    );
    yield* TestClock.adjust("1 second");
    const task = yield* live.task({
      threadId,
      id: "task-one",
      question: "Check the current resource usage",
      transcript: "Earlier voice context",
    });
    const afterTask = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
      threadId,
    );
    assert.lengthOf(afterTask.runs, 1);
    assert.equal(task.id, "task-one");
    assert.deepEqual(
      afterTask.messages.find((message) => message.context?.voiceTask)?.context?.voiceTask,
      { id: "task-one", question: "Check the current resource usage" },
    );
    yield* TestClock.adjust("1 second");
    const secondConversation = { ...conversation, id: "session-two" };
    yield* live.finish({
      threadId,
      id: secondConversation.id,
      transcript: "A later voice conversation.",
      conversation: secondConversation,
    });
    const afterSave = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
      threadId,
    );
    const savedItem = afterSave.turnItems.find(
      (item) =>
        item.type === "user_message" &&
        item.context?.voiceConversation?.id === secondConversation.id,
    );
    assert.isDefined(savedItem);
    assert.isAbove(
      savedItem!.ordinal,
      Math.max(...afterTask.turnItems.map((item) => item.ordinal)),
    );
    assert.equal(afterSave.visibleTurnItems.at(-1)?.item.id, savedItem!.id);
    assert.equal(savedItem!.runId, null);
    assert.lengthOf(afterSave.runs, afterTask.runs.length);
    const upstream = vi.fn<typeof fetch>(async () =>
      Response.json({ value: "ephemeral-openai-fixture" }),
    );
    const bootstrap = yield* live
      .bootstrap(threadId)
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    assert.deepInclude(bootstrap.grant, {
      _tag: "openai",
      model: "gpt-realtime-2.1",
      voice: "marin",
    });
    assert.equal(Redacted.value(bootstrap.grant.token), "ephemeral-openai-fixture");
    assert.isTrue(
      bootstrap.history.some((message) => message.text.includes("Please remember the context.")),
    );
    assert.include(bootstrap.instructions, "start_task starts new, separate work");
    const request = upstream.mock.calls[0]?.[0];
    assert.equal(
      request instanceof Request ? request.url : String(request),
      "https://api.openai.com/v1/realtime/client_secrets",
    );
    yield* live.updateSettings({
      preferences: {
        engine: "openai",
        language: "English",
        instructions: "Keep it brief",
        model: "gpt-realtime-2.1-mini",
        voice: "cedar",
      },
    });
    const miniBootstrap = yield* live
      .bootstrap(threadId)
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    assert.deepInclude(miniBootstrap.grant, { model: "gpt-realtime-2.1-mini", voice: "cedar" });
    assert.include(miniBootstrap.instructions, "Always respond in English");
    assert.include(miniBootstrap.instructions, "Keep it brief");
    const miniBody = upstream.mock.calls[1]?.[1]?.body;
    assert.deepInclude(yield* Effect.promise(() => new Response(miniBody).json()), {
      session: { type: "realtime", model: "gpt-realtime-2.1-mini" },
    });
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const taskRun = afterTask.runs[0]!;
    const startContext = yield* store.getTurnStartContext(threadId, taskRun.id);
    // The later save follows the task run, so only the earlier one is handed to it.
    assert.deepEqual(
      startContext.messages.flatMap((message) =>
        message.context?.voiceConversation ? [message.context.voiceConversation] : [],
      ),
      [conversation],
    );
    const [handoff] = voiceConversationHandoffs({
      messages: startContext.messages,
      handoffs: startContext.contextHandoffs,
      run: taskRun,
      providerThread: { id: taskRun.providerThreadId! },
    });
    yield* store.apply({
      id: EventId.make("event:voice-handoff"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: handoff!.createdAt,
      payload: handoff!,
    });
    // A save its provider thread was handed is not decoded on later turn starts.
    assert.isUndefined(
      (yield* store.getTurnStartContext(threadId, taskRun.id)).messages.find(
        (message) => message.context?.voiceConversation,
      ),
    );
    yield* store.apply({
      id: EventId.make("event:voice-fresh-context"),
      type: "run.updated",
      threadId,
      runId: taskRun.id,
      occurredAt: taskRun.requestedAt,
      payload: { ...taskRun, freshContext: true },
    });
    const afterClear = yield* live
      .bootstrap(threadId)
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    assert.isFalse(
      afterClear.history.some((message) => message.text.includes("Please remember the context.")),
    );
    assert.isTrue(
      afterClear.history.some((message) => message.text.includes("A later voice conversation.")),
    );
  }).pipe(Effect.provide(Layer.mergeAll(layerTest, voiceLayer))),
);
