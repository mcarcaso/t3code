/**
 * A saved voice conversation, recorded without a run. The partial index on it is only used when
 * the turn-start read spells this text the same way.
 */
export const VOICE_SAVE_MESSAGE_CONDITION = `run_id IS NULL AND role = 'user' AND json_valid(payload_json) AND json_type(payload_json, '$.context.voiceConversation') = 'object'`;
