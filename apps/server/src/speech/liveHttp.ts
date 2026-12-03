import {
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  type AuthEnvironmentScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as LiveVoice from "./LiveVoice.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "liveVoice",
  Effect.fnUntraced(function* (handlers) {
    const live = yield* LiveVoice.LiveVoice;
    const guard = Effect.fnUntraced(function* (
      name: string,
      scope: AuthEnvironmentScope = AuthOrchestrationOperateScope,
    ) {
      yield* annotateEnvironmentRequest(name);
      return yield* requireEnvironmentScope(scope);
    });
    return handlers
      .handle(
        "configuration",
        Effect.fn("liveVoice.configuration")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* live.configuration;
        }),
      )
      .handle(
        "settings",
        Effect.fn("liveVoice.settings")(function* (args) {
          yield* guard(args.endpoint.name, AuthSettingsWriteScope);
          yield* live.updateSettings(args.payload);
        }),
      )
      .handle(
        "bootstrap",
        Effect.fn("liveVoice.bootstrap")(function* (args) {
          const principal = yield* guard(args.endpoint.name);
          return yield* live.bootstrap(args.payload.threadId, {
            includeWorkspaceInstructions: principal.scopes.has(AuthFilesystemReadScope),
          });
        }),
      )
      .handle(
        "task",
        Effect.fn("liveVoice.task")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* live.task(args.payload);
        }),
      )
      .handle(
        "taskStatus",
        Effect.fn("liveVoice.taskStatus")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* live.taskStatus(
            args.query.threadId,
            args.query.id,
            args.query.taskThreadId,
          );
        }),
      )
      .handle(
        "finish",
        Effect.fn("liveVoice.finish")(function* (args) {
          yield* guard(args.endpoint.name);
          yield* live.finish(args.payload);
        }),
      );
  }),
);
