import { LIVE_VOICE_ENGINES, LiveVoiceError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { isMsg, msg, type Msg } from "gt-i18n";

const isLiveVoiceError = Schema.is(LiveVoiceError);

function serverReason({ reason, engine }: LiveVoiceError): string | Msg {
  if (reason === "disabled") return msg("Voice mode is off in Settings → Labs.");
  if (reason === "thread-unavailable") return msg("This chat is unavailable.");
  if (engine === undefined) return msg("Voice mode failed. Check the connection and try again.");
  const provider = LIVE_VOICE_ENGINES[engine].name;
  switch (reason) {
    case "missing-key":
      return msg`Add a ${{ provider }} API key in Settings → Labs → Voice mode to start voice mode.`;
    case "rejected-key":
      return msg`${{ provider }} rejected this API key. Update it in Settings → Labs → Voice mode.`;
    case "permission-denied":
      return msg`The ${{ provider }} API key does not have access to live voice. Update its permissions in your ${{ provider }} account.`;
    case "unavailable":
      return msg`Voice mode failed. Check your ${{ provider }} API key, balance and connection.`;
  }
}

/** Why a call could not start or stopped, for the UI to resolve in the reader's language. */
export function liveVoiceErrorText(error: unknown): string | Msg {
  const cause = error instanceof Error ? error.cause : undefined;
  if (isLiveVoiceError(error)) return serverReason(error);
  if (isLiveVoiceError(cause)) return serverReason(cause);
  if (isMsg(cause)) return cause;
  return error instanceof Error ? error.message : msg("Could not start voice mode.");
}
