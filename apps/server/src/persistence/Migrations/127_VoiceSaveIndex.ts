import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { VOICE_SAVE_MESSAGE_CONDITION } from "../../orchestration-v2/voiceSaveMessage.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Every turn start reads the thread's voice saves; without this it scans all its messages.
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_voice_save_idx
    ON orchestration_v2_projection_messages(thread_id, created_at, message_id)
    WHERE ${VOICE_SAVE_MESSAGE_CONDITION}
  `);
});
