import {
  VOICE_CONVERSATION_HISTORY_COVERAGE,
  ContextHandoffId,
  TurnItemId,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts";

/**
 * New handoffs for voice saves this provider thread has not been handed yet. An existing one is
 * carried like any other handoff, so a delivered save is left to native history and compaction.
 */
export function voiceConversationHandoffs(input: {
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  readonly run: Pick<OrchestrationV2Run, "id" | "ordinal" | "freshContext">;
  readonly providerThread: Pick<OrchestrationV2ProviderThread, "id">;
}): OrchestrationV2ContextHandoff[] {
  if (input.run.freshContext === true) return [];
  return input.messages.flatMap((message) => {
    const voice = message.context?.voiceConversation;
    if (
      !voice ||
      message.runId !== null ||
      input.handoffs.some(
        (handoff) =>
          handoff.summaryMessageId === message.id &&
          handoff.toProviderThreadId === input.providerThread.id,
      )
    )
      return [];
    return [
      {
        id: ContextHandoffId.make(`voice-context:${voice.id}:${input.providerThread.id}`),
        threadId: message.threadId,
        targetRunId: input.run.id,
        fromProviderThreadIds: [],
        toProviderThreadId: input.providerThread.id,
        coveredRunOrdinals: { from: input.run.ordinal, to: input.run.ordinal },
        strategy: "manual_context" as const,
        status: "ready" as const,
        summaryMessageId: message.id,
        summaryText: message.text,
        history: {
          coverage: VOICE_CONVERSATION_HISTORY_COVERAGE,
          omittedItems: 0,
          messages: [
            {
              role: "user" as const,
              text: message.text,
              threadId: message.threadId,
              runId: null,
              itemId: TurnItemId.make(`voice-conversation:${voice.id}`),
              providerThreadId: null,
              status: "completed",
              kind: "voice_conversation",
            },
          ],
        },
        createdByProviderInstanceId: null,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
      },
    ];
  });
}
