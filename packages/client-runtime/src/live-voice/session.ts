import { msg } from "gt-i18n";
import {
  VoiceConversation,
  type VoiceConversationDependencies,
  type VoiceConversationState,
} from "./conversation.ts";

interface VoiceSession {
  readonly environmentId: string;
  readonly threadId: string;
  readonly conversation: VoiceConversation;
}

let session: VoiceSession | null = null;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;
const emit = () => {
  for (const listener of listeners) listener();
};
let snapshot: {
  readonly session: VoiceSession | null;
  readonly state: VoiceConversationState | null;
} = { session: null, state: null };
let starting = Promise.resolve();
const changed = () => {
  snapshot = { session, state: session?.conversation.snapshot() ?? null };
  emit();
};

export const liveVoiceSession = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  snapshot: () => snapshot,
  current: () => session,
  start(environmentId: string, threadId: string, dependencies: VoiceConversationDependencies) {
    const next = starting.then(async () => {
      if (session) {
        if (
          session.environmentId === environmentId &&
          session.threadId === threadId &&
          ["connecting", "listening", "speaking"].includes(session.conversation.snapshot().phase)
        )
          return;
        await session.conversation.hangUp();
        if (session.conversation.snapshot().unsaved)
          throw new Error(msg("Save or discard the previous voice conversation first."));
      }
      unsubscribe?.();
      const conversation = new VoiceConversation(dependencies);
      session = { environmentId, threadId, conversation };
      unsubscribe = conversation.subscribe(changed);
      changed();
      await conversation.start();
    });
    starting = next.catch(() => {});
    return next;
  },
};
