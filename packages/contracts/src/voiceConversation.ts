import * as Schema from "effect/Schema";

export const VOICE_CONVERSATION_HISTORY_COVERAGE =
  "Saved voice conversation, recorded without an agent turn. Voice companion claims are provisional, not verified actions.";

export const VoiceConversationRecord = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  turns: Schema.Array(
    Schema.Struct({
      id: Schema.optional(Schema.Number),
      role: Schema.Literals(["user", "assistant", "system"]),
      text: Schema.String.check(Schema.isMaxLength(512_000)),
    }),
  ).check(Schema.isMaxLength(4000)),
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      question: Schema.optional(Schema.String),
      afterTurnId: Schema.optional(Schema.Number),
      status: Schema.Literals(["queued", "running", "waiting", "completed", "failed"]),
      result: Schema.NullOr(Schema.String),
      threadId: Schema.optional(Schema.String),
      sideChat: Schema.optional(Schema.Boolean),
      joined: Schema.optional(Schema.Boolean),
    }),
  ).check(Schema.isMaxLength(1000)),
}).check(Schema.makeFilter((value) => JSON.stringify(value).length <= 512_000));
export type VoiceConversationRecord = typeof VoiceConversationRecord.Type;
