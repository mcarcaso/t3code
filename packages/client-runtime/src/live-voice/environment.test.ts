import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { mFallback } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { BearerConnectionTarget, type PreparedConnection } from "../connection/model.ts";
import { liveVoiceDependencies, type PendingVoiceSaveStore } from "./environment.ts";
import { liveVoiceErrorText } from "./errors.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: "Remote environment",
  httpBaseUrl: "https://remote.example.test",
  socketUrl: "wss://remote.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "token" },
  target: new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Remote environment",
    connectionId: "connection-1",
  }),
};

function dependencies(respond: (path: string) => Response, store: PendingVoiceSaveStore) {
  const paths: string[] = [];
  const client = HttpClient.make((request) => {
    const path = new URL(request.url).pathname;
    paths.push(path);
    return Effect.succeed(HttpClientResponse.fromWeb(request, respond(path)));
  });
  return {
    paths,
    voice: liveVoiceDependencies({
      getPrepared: () => PREPARED,
      threadId: ThreadId.make("thread-1"),
      store,
      newId: () => "id",
      createAudio: async () => {
        throw new Error("No audio in this test");
      },
      run: (effect, options) =>
        // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- stands in for the apps' Promise-based runEnvironmentSpeech, which this boundary takes
        Effect.runPromise(
          effect.pipe(Effect.provideService(HttpClient.HttpClient, client)),
          options,
        ),
    }),
  };
}

const memoryStore = (): PendingVoiceSaveStore & { value: string | null } => {
  const store = {
    value: null as string | null,
    read: async () => store.value,
    write: (value: string) => {
      store.value = value;
    },
    remove: () => {
      store.value = null;
    },
  };
  return store;
};

it("shows the server's live voice reason, naming the engine, instead of the transport error", async () => {
  const { voice } = dependencies(
    () =>
      Response.json(
        { _tag: "LiveVoiceError", reason: "rejected-key", engine: "openai" },
        { status: 422 },
      ),
    memoryStore(),
  );
  const error = await voice.bootstrap(new AbortController().signal).catch((cause) => cause);
  expect(mFallback(liveVoiceErrorText(error))).toBe(
    "OpenAI rejected this API key. Update it in Settings → Labs → Voice mode.",
  );
});

it("saves a transcript when device storage fails, and keeps it for recovery when the save fails", async () => {
  const broken: PendingVoiceSaveStore = {
    read: async () => null,
    write: () => {
      throw new Error("Quota exceeded");
    },
    remove: () => {
      throw new Error("Storage unavailable");
    },
  };
  const saved = dependencies(() => new Response(null, { status: 204 }), broken);
  await saved.voice.finish("call-1", "User: hi");
  expect(saved.paths).toEqual(["/api/voice/live/finish"]);

  const store = memoryStore();
  const failed = dependencies(() => new Response(null, { status: 500 }), store);
  await expect(failed.voice.finish("call-2", "User: hi")).rejects.toBeDefined();
  expect(JSON.parse(store.value!)).toMatchObject({ id: "call-2", transcript: "User: hi" });
});
