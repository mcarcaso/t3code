import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import {
  ContextHandoffId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { voiceConversationHandoffs } from "./VoiceConversationContext.ts";
import { deliverContextHandoffs } from "./ContextHandoffDelivery.ts";

it.effect(
  "hands a voice save to each provider thread once, retaining it after a refused prompt",
  () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-11-13T12:00:00Z");
      const threadId = ThreadId.make("thread:voice-history");
      const providerThread: OrchestrationV2ProviderThread = {
        id: ProviderThreadId.make("provider:voice"),
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: "native:one",
          strength: "strong",
        },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const message = {
        id: MessageId.make("voice:one"),
        threadId,
        runId: null,
        nodeId: null,
        role: "user" as const,
        createdBy: "user" as const,
        creationSource: "web" as const,
        text: "User: My favourite colour is blue.\nVoice companion: Got it.",
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
        context: {
          version: 1 as const,
          records: [],
          voiceConversation: {
            id: "one",
            turns: [{ role: "user" as const, text: "My favourite colour is blue." }],
            tasks: [],
          },
        },
      };
      let saved = voiceConversationHandoffs({
        messages: [message],
        handoffs: [],
        run: { id: RunId.make("run:next"), ordinal: 1 },
        providerThread,
      });
      expect(saved).toHaveLength(1);
      expect(saved[0]?.id).toEqual(ContextHandoffId.make("voice-context:one:provider:voice"));
      const deliver = () =>
        deliverContextHandoffs({
          handoffs: saved,
          providerThread,
          budget: 8000,
          alreadyDeliveredItemIds: new Set(),
          persist: (value) =>
            Effect.sync(() => {
              saved = [value];
            }),
        });
      const first = yield* deliver();
      expect(first.context).toContain("favourite colour is blue");
      expect(first.context).toContain("Historical");
      yield* first.delivered;
      expect((yield* deliver()).context).toBe("");
      yield* first.unsent;
      expect((yield* deliver()).context).toContain("favourite colour is blue");
      // Once handed over, later turns, compaction, and native resets rely on ordinary history.
      const nextNative = {
        ...providerThread,
        nativeThreadRef: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: "native:two",
          strength: "strong" as const,
        },
      };
      expect(
        voiceConversationHandoffs({
          messages: [message],
          handoffs: saved,
          run: { id: RunId.make("run:later"), ordinal: 2 },
          providerThread: nextNative,
        }),
      ).toEqual([]);
      expect(
        voiceConversationHandoffs({
          messages: [message],
          handoffs: saved,
          run: { id: RunId.make("run:switch"), ordinal: 3 },
          providerThread: { id: ProviderThreadId.make("provider:other") },
        }),
      ).toHaveLength(1);
      expect(
        voiceConversationHandoffs({
          messages: [message],
          handoffs: [],
          run: { id: RunId.make("run:fresh"), ordinal: 4, freshContext: true },
          providerThread,
        }),
      ).toEqual([]);
    }),
);
