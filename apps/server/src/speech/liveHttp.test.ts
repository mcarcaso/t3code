import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HttpServer from "effect/http/HttpServer";
import { it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  DEFAULT_LIVE_VOICE_PREFERENCES,
  AuthSessionId,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentLiveVoiceHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { expect } from "vite-plus/test";
import * as LiveVoice from "./LiveVoice.ts";
import * as LiveHttp from "./liveHttp.ts";

it.effect(
  "requires settings permission to change live voice settings and sends only an ephemeral credential to an authorized chat client",
  () =>
    Effect.gen(function* () {
      const scopes = new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]);
      const auth = Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
        effect.pipe(
          Effect.provideService(EnvironmentAuthenticatedPrincipal, {
            sessionId: AuthSessionId.make("test"),
            subject: "test",
            method: "bearer-access-token",
            scopes,
          }),
        ),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(
        HttpApiBuilder.layer(HttpApi.make("environment").add(EnvironmentLiveVoiceHttpApi)).pipe(
          Layer.provide(LiveHttp.layer),
          Layer.provide(auth),
          Layer.provide(HttpServer.layerServices),
          Layer.provide(NodeServices.layer),
          Layer.provide(
            Layer.mock(LiveVoice.LiveVoice)({
              configuration: Effect.succeed({
                configured: true,
                enabled: true,
                preferences: DEFAULT_LIVE_VOICE_PREFERENCES,
              }),
              updateSettings: () => Effect.void,
              bootstrap: (_threadId, options) =>
                Effect.succeed({
                  grant: {
                    _tag: "openai",
                    token: Redacted.make("ephemeral-fixture"),
                    model: "gpt-realtime-2.1",
                    voice: "marin",
                  },
                  instructions: options?.includeWorkspaceInstructions
                    ? "Workspace instructions"
                    : "Test",
                  history: [],
                }),
            }),
          ),
        ),
      );
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const context = yield* Layer.build(NodeServices.layer);
      const call = (path: string, payload: unknown) =>
        Effect.promise(() =>
          handler(
            new Request(`http://localhost/api/voice/live/${path}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload),
            }),
            context,
          ),
        );
      expect(
        (yield* call("settings", { preferences: DEFAULT_LIVE_VOICE_PREFERENCES })).status,
      ).toBe(403);
      scopes.add(AuthSettingsWriteScope);
      expect(
        (yield* call("settings", { preferences: DEFAULT_LIVE_VOICE_PREFERENCES })).status,
      ).toBe(204);
      const bootstrap = yield* call("bootstrap", { threadId: "chat-1" });
      expect(bootstrap.status).toBe(200);
      const body = yield* Effect.promise(() => bootstrap.text());
      expect(body).toContain("ephemeral-fixture");
      expect(body).not.toContain("Workspace instructions");
      scopes.add(AuthFilesystemReadScope);
      const withFileScope = yield* call("bootstrap", { threadId: "chat-1" });
      expect(yield* Effect.promise(() => withFileScope.text())).toContain("Workspace instructions");
    }).pipe(Effect.scoped),
);
