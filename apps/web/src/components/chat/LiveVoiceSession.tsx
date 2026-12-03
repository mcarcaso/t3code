import { EnvironmentId } from "@t3tools/contracts";
import { VoiceConversationCard } from "./VoiceConversationCard";
import { useEffect, useSyncExternalStore } from "react";
import { useEnvironment } from "../../state/environments";
import {
  ChevronDownIcon,
  MicIcon,
  MicOffIcon,
  Volume2Icon,
  VolumeXIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { liveVoiceSession } from "@t3tools/client-runtime/live-voice";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { liveVoiceDevices } from "../../speech/audioTransport";
import type { BrowserMicrophone } from "../../speech/browserMicrophones";
import { T, useGT, useMessages } from "gt-react";

/** Picks this call's microphone or speaker; shown only when there is more than one to pick. */
function LiveVoiceDeviceMenu(props: {
  readonly label: string;
  readonly devices: ReadonlyArray<BrowserMicrophone>;
  readonly selected: string;
  readonly onSelect: (deviceId: string) => Promise<void>;
}) {
  const gt = useGT();
  if (props.devices.length < 2) return null;
  return (
    <Menu>
      <MenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label={props.label} />}>
        <ChevronDownIcon className="size-3" />
      </MenuTrigger>
      <MenuPopup align="end" side="top">
        <MenuRadioGroup
          value={props.selected}
          onValueChange={(deviceId: string) => void props.onSelect(deviceId).catch(() => {})}
        >
          <MenuRadioItem value="" closeOnClick>
            {gt`System default`}
          </MenuRadioItem>
          {props.devices.map((device) => (
            <MenuRadioItem key={device.deviceId} value={device.deviceId} closeOnClick>
              {device.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function LiveVoiceControls() {
  const gt = useGT();
  const messages = useMessages();
  const { session, state } = useSyncExternalStore(
    liveVoiceSession.subscribe,
    liveVoiceSession.snapshot,
  );
  const devices = useSyncExternalStore(liveVoiceDevices.subscribe, liveVoiceDevices.snapshot);
  const enabled =
    useEnvironment(session ? EnvironmentId.make(session.environmentId) : null)?.serverConfig
      ?.settings.liveVoiceEnabled !== false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the external audio session when a device disables voice on this environment
  useEffect(() => {
    if (!enabled && session) void session.conversation.hangUp();
  }, [enabled, session]);
  if (!session || !state) return null;
  if (state.phase === "idle" && !state.unsaved) return null;
  const live = state.phase === "listening" || state.phase === "speaking";
  const stopped = state.phase === "error";
  return (
    <div
      className="fixed bottom-24 right-4 z-50 flex max-w-xs items-center gap-1 rounded-full border border-border bg-popover px-2 py-1 shadow-lg"
      aria-label={gt`Live voice controls`}
    >
      <span role="status" className="px-2 text-xs text-muted-foreground">
        {state.phase === "connecting"
          ? gt`Connecting…`
          : state.phase === "saving"
            ? gt`Saving…`
            : state.phase === "error"
              ? gt`Voice stopped`
              : state.muted
                ? gt`Mic muted`
                : state.phase === "speaking"
                  ? gt({ context: "live voice status: the assistant is talking" })`Speaking`
                  : gt({ context: "live voice status: the assistant is listening" })`Listening`}
      </span>
      {live && (
        <>
          <Button
            size="icon"
            variant="ghost"
            aria-label={state.muted ? gt`Unmute microphone` : gt`Mute microphone`}
            aria-pressed={state.muted}
            onClick={() => session.conversation.toggleMute()}
          >
            {state.muted ? <MicOffIcon className="size-4" /> : <MicIcon className="size-4" />}
          </Button>
          {devices && (
            <LiveVoiceDeviceMenu
              label={gt`Choose microphone`}
              devices={devices.microphones}
              selected={devices.microphoneId}
              onSelect={liveVoiceDevices.selectMicrophone}
            />
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label={state.speakerMuted ? gt`Unmute speaker` : gt`Mute speaker`}
            aria-pressed={state.speakerMuted}
            onClick={() => session.conversation.toggleSpeakerMute()}
          >
            {state.speakerMuted ? (
              <VolumeXIcon className="size-4" />
            ) : (
              <Volume2Icon className="size-4" />
            )}
          </Button>
          {devices && (
            <LiveVoiceDeviceMenu
              label={gt`Choose speaker`}
              devices={devices.speakers}
              selected={devices.speakerId}
              onSelect={liveVoiceDevices.selectSpeaker}
            />
          )}
        </>
      )}
      {(live || state.phase === "connecting") && (
        <Button
          size="icon"
          variant="ghost"
          aria-label={gt`Stop voice conversation`}
          onClick={() => void session.conversation.hangUp()}
        >
          <SquareIcon className="size-4" />
        </Button>
      )}
      {state.error && (
        <span role="alert" className="max-w-40 text-xs">
          {messages(state.error)}
        </span>
      )}
      {stopped &&
        (state.unsaved ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void session.conversation.saveTranscript()}
            >
              <T>Save transcript</T>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => session.conversation.discardTranscript()}
            >
              <T>Discard</T>
            </Button>
          </>
        ) : (
          <Button
            size="icon"
            variant="ghost"
            aria-label={gt`Dismiss`}
            onClick={() => void session.conversation.hangUp()}
          >
            <XIcon className="size-4" />
          </Button>
        ))}
    </div>
  );
}

type LiveVoiceSnapshot = ReturnType<typeof liveVoiceSession.snapshot>;

function threadLiveVoice(
  { session, state }: LiveVoiceSnapshot,
  environmentId: string,
  threadId: string | null,
  savedConversationIds: ReadonlyArray<string>,
) {
  if (
    !session ||
    !state ||
    session.environmentId !== environmentId ||
    session.threadId !== threadId
  )
    return null;
  if (savedConversationIds.includes(session.conversation.id())) return null;
  if (
    !state.error &&
    state.transcript.length === 0 &&
    !state.unsaved &&
    !["connecting", "listening", "speaking", "saving"].includes(state.phase)
  )
    return null;
  return { session, state };
}

/**
 * Whether this thread's timeline ends with the live voice conversation. A boolean, so the
 * chat view does not re-render on every transcript delta; the card subscribes on its own.
 */
export function useThreadHasLiveVoice(
  environmentId: string,
  threadId: string | null,
  savedConversationIds: ReadonlyArray<string>,
) {
  return useSyncExternalStore(
    liveVoiceSession.subscribe,
    () =>
      threadLiveVoice(
        liveVoiceSession.snapshot(),
        environmentId,
        threadId,
        savedConversationIds,
      ) !== null,
  );
}

export function LiveVoiceMessages(props: {
  environmentId: string;
  threadId: string | null;
  savedConversationIds: ReadonlyArray<string>;
}) {
  const messages = useMessages();
  const voice = threadLiveVoice(
    useSyncExternalStore(liveVoiceSession.subscribe, liveVoiceSession.snapshot),
    props.environmentId,
    props.threadId,
    props.savedConversationIds,
  );
  if (voice === null) return null;
  const { session, state } = voice;
  return (
    <div className="chat-content-lane">
      <VoiceConversationCard
        conversation={{
          id: session.conversation.id(),
          turns: state.transcript,
          tasks: state.tasks,
        }}
        active={["connecting", "listening", "speaking"].includes(state.phase)}
        error={state.error && messages(state.error)}
        status={
          state.phase === "idle" && !state.unsaved
            ? "saved"
            : state.phase === "saving"
              ? "saving"
              : state.phase === "connecting"
                ? "connecting"
                : state.phase === "error"
                  ? "stopped"
                  : "live"
        }
      />
    </div>
  );
}
