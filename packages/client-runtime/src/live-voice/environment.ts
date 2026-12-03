import { VoiceConversationRecord, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import type { PreparedConnection } from "../connection/model.ts";
import {
  bootstrapLiveVoice,
  createLiveVoiceTask,
  finishLiveVoice,
  getLiveVoiceTask,
} from "../voice-input/environment.ts";
import type { VoiceConversationDependencies } from "./conversation.ts";
import type { LiveVoiceAudioFactory } from "./types.ts";

export interface PendingVoiceSave {
  readonly id: string;
  readonly transcript: string;
  readonly conversation?: VoiceConversationRecord | undefined;
}

/** Device storage for one chat's transcript while its save is in flight, so a failed save can be recovered. */
export interface PendingVoiceSaveStore {
  readonly read: () => Promise<string | null>;
  readonly write: (value: string) => void;
  readonly remove: () => void;
}

export type RunEnvironmentSpeech = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  options?: Effect.RunOptions,
) => Promise<A>;

export const pendingVoiceSaveKey = (environmentId: string, threadId: string) =>
  `t3-live-voice-pending:${environmentId}:${threadId}`;

const decodePendingVoiceSave = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      transcript: Schema.String,
      conversation: Schema.optional(Schema.Unknown),
    }),
  ),
);
const isVoiceConversationRecord = Schema.is(VoiceConversationRecord);

/** The transcript waiting to be saved in this chat, if any. Unreadable storage counts as none. */
export async function readPendingVoiceSave(
  store: PendingVoiceSaveStore,
): Promise<PendingVoiceSave | null> {
  const stored = await store.read().catch(() => null);
  if (stored === null) return null;
  const value = decodePendingVoiceSave(stored);
  if (value._tag === "None") return null;
  const { id, transcript, conversation } = value.value;
  return isVoiceConversationRecord(conversation)
    ? { id, transcript, conversation }
    : { id, transcript };
}

/** Storage only backs up the save, so a full or unavailable store must not block it. */
function keep(step: () => void) {
  try {
    step();
  } catch {
    // The server save still runs; only crash recovery is lost.
  }
}

export interface LiveVoiceEnvironment {
  readonly getPrepared: () => PreparedConnection | null;
  readonly threadId: ThreadId;
  readonly store: PendingVoiceSaveStore;
  readonly run: RunEnvironmentSpeech;
}

/** Saves a transcript left over from an earlier call, then clears it from the device. */
export async function savePendingVoiceSave(
  environment: LiveVoiceEnvironment,
  pending: PendingVoiceSave,
) {
  const prepared = connected(environment.getPrepared());
  await environment.run(finishLiveVoice(prepared, { threadId: environment.threadId, ...pending }));
  keep(environment.store.remove);
}

function connected(prepared: PreparedConnection | null): PreparedConnection {
  if (!prepared) throw new Error(msg("The chat's environment is disconnected."));
  return prepared;
}

export function liveVoiceDependencies(
  environment: LiveVoiceEnvironment & {
    readonly newId: () => string;
    readonly createAudio: LiveVoiceAudioFactory;
    readonly prepareAudio?: VoiceConversationDependencies["prepareAudio"];
  },
): VoiceConversationDependencies {
  const { threadId, store, run } = environment;
  const checkpoint: NonNullable<VoiceConversationDependencies["checkpoint"]> = (
    id,
    transcript,
    conversation,
  ) => keep(() => store.write(JSON.stringify({ id, transcript, conversation })));
  return {
    newId: environment.newId,
    createAudio: environment.createAudio,
    prepareAudio: environment.prepareAudio,
    checkpoint,
    clearCheckpoint: () => keep(store.remove),
    bootstrap: async (signal) =>
      run(bootstrapLiveVoice(connected(environment.getPrepared()), threadId), { signal }),
    createTask: async (id, question, transcript, options) =>
      run(
        createLiveVoiceTask(connected(environment.getPrepared()), {
          threadId,
          id,
          question,
          transcript,
          ...options,
        }),
      ),
    getTask: async (id, signal, taskThreadId) =>
      run(
        getLiveVoiceTask(connected(environment.getPrepared()), {
          threadId,
          id,
          ...(taskThreadId === undefined ? {} : { taskThreadId }),
        }),
        { signal },
      ),
    finish: async (id, transcript, conversation) => {
      if (conversation) checkpoint(id, transcript, conversation);
      else keep(() => store.write(JSON.stringify({ id, transcript })));
      await savePendingVoiceSave(environment, { id, transcript, conversation });
    },
  };
}
