import { voiceConversationTimeline } from "@t3tools/client-runtime/live-voice";
import { useLayoutEffect, useRef, useState } from "react";
import type { VoiceConversationRecord } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";

const taskLabels = {
  queued: msg({ context: "voice task status" })`Queued`,
  running: msg({ context: "voice task status" })`Working`,
  waiting: msg({ context: "voice task status" })`Waiting`,
  completed: msg({ context: "voice task status" })`Completed`,
  failed: msg({ context: "voice task status" })`Failed`,
};

export type VoiceConversationStatus = "saved" | "saving" | "connecting" | "stopped" | "live";

const statusLabels: Record<VoiceConversationStatus, string | Msg> = {
  saved: msg({ context: "voice conversation status" })`Saved`,
  saving: msg("Saving…"),
  connecting: msg("Connecting…"),
  stopped: msg({ context: "voice conversation status" })`Stopped`,
  live: msg({ context: "voice conversation status: in progress" })`Live`,
};

export function VoiceConversationCard({
  conversation,
  status = "saved",
  error = null,
  active = false,
}: {
  conversation: VoiceConversationRecord;
  status?: VoiceConversationStatus;
  error?: string | null;
  active?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const statusLabel = messages(statusLabels[status]);
  const expansionKey = `${conversation.id}:${active ? "live" : "ended"}`;
  const [expansion, setExpansion] = useState<{ key: string; value: boolean } | null>(null);
  const expanded = expansion?.key === expansionKey ? expansion.value : active;
  const toggleExpanded = () => setExpansion({ key: expansionKey, value: !expanded });
  const body = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows transcript growth inside the card unless the reader has scrolled back
  useLayoutEffect(() => {
    if (!expanded || (conversation.turns.length === 0 && conversation.tasks.length === 0)) return;
    if (following.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [conversation.turns, conversation.tasks, expanded]);
  return (
    <section
      className="my-2 overflow-hidden rounded-2xl border border-border bg-card"
      aria-label={gt`Voice conversation`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={toggleExpanded}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="text-sm font-medium">
          <T>Voice conversation</T>
        </span>
        <span className="text-xs text-muted-foreground">
          {
            // A live call shows its status in the body, so the header only toggles.
            active
              ? expanded
                ? gt`Hide`
                : gt`Show`
              : expanded
                ? gt`${{ status: statusLabel }} · Hide`
                : gt`${{ status: statusLabel }} · Show`
          }
        </span>
      </button>
      {error && (
        <p role="alert" className="px-4 pb-3 text-sm">
          <T>
            Voice stopped: <Var>{error}</Var>
          </T>
        </p>
      )}
      {expanded && (
        <div
          ref={body}
          className="h-80 space-y-3 overflow-y-auto px-3 pb-3"
          onScroll={(event) => {
            const element = event.currentTarget;
            following.current =
              element.scrollHeight - element.scrollTop - element.clientHeight < 40;
          }}
        >
          {conversation.turns.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {status === "connecting" ? gt`Connecting…` : gt`Listening…`}
            </p>
          )}
          {voiceConversationTimeline(conversation).map((entry) => {
            if (entry.type === "turn") {
              const turn = entry.turn;
              return (
                <div
                  key={`turn:${turn.id ?? turn.text}`}
                  className={turn.role === "user" ? "flex justify-end" : "flex justify-start"}
                >
                  <div
                    className={
                      turn.role === "user"
                        ? "max-w-[90%] whitespace-pre-wrap rounded-xl bg-muted px-3 py-2 text-sm"
                        : "whitespace-pre-wrap px-1 py-1 text-sm"
                    }
                  >
                    {turn.text}
                  </div>
                </div>
              );
            }
            const task = entry.task;
            const taskStatus =
              status === "saved" && !["completed", "failed"].includes(task.status)
                ? gt({ context: "voice task status" })`Sent`
                : messages(taskLabels[task.status]);
            return (
              <div
                key={`task:${task.id}`}
                className="space-y-1 rounded-xl border border-border bg-muted/40 p-3"
              >
                <p className="text-xs font-medium">
                  {task.sideChat ? (
                    <T>
                      ↗ Side chat · <Var>{taskStatus}</Var>
                    </T>
                  ) : task.joined ? (
                    <T>
                      ↗ Added to task · <Var>{taskStatus}</Var>
                    </T>
                  ) : (
                    <T>
                      ↗ Chat agent · <Var>{taskStatus}</Var>
                    </T>
                  )}
                </p>
                <p className="whitespace-pre-wrap text-sm">{task.question ?? gt`Agent request`}</p>
                {task.result && (
                  <p className="whitespace-pre-wrap text-sm text-muted-foreground">{task.result}</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function VoiceAgentRequestCard({ question }: { question: string }) {
  const gt = useGT();
  return (
    <section
      className="my-2 space-y-1 rounded-xl border border-border bg-muted/40 p-3"
      aria-label={gt`Chat agent request from voice`}
    >
      <p className="text-xs font-medium text-muted-foreground">
        <T>↗ From voice · Chat agent request</T>
      </p>
      <p className="whitespace-pre-wrap text-sm">{question}</p>
    </section>
  );
}
