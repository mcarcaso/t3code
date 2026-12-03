import { useEnvironment } from "../../state/environments";
import { useNavigate } from "@tanstack/react-router";
import { randomUUID } from "../../lib/utils";
import { useState, useSyncExternalStore } from "react";
import * as Option from "effect/Option";
import { AudioLinesIcon, SquareIcon } from "lucide-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  liveVoiceDependencies,
  liveVoiceErrorText,
  liveVoiceSession,
  pendingVoiceSaveKey,
  readPendingVoiceSave,
  savePendingVoiceSave,
  type PendingVoiceSave,
  type PendingVoiceSaveStore,
} from "@t3tools/client-runtime/live-voice";
import { getLiveVoiceConfiguration } from "@t3tools/client-runtime/voice-input";
import {
  readPreparedConnection,
  usePreparedConnection,
  useEnvironmentScope,
} from "../../state/session";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { beginLiveVoiceAudio } from "../../speech/audioTransport";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { T, useGT, useMessages } from "gt-react";

function localPendingStore(key: string): PendingVoiceSaveStore {
  return {
    read: async () => localStorage.getItem(key),
    write: (value) => localStorage.setItem(key, value),
    remove: () => localStorage.removeItem(key),
  };
}

export function LiveVoiceButton({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const enabled = useEnvironment(environmentId)?.serverConfig?.settings.liveVoiceEnabled !== false;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const navigate = useNavigate();
  const { session, state } = useSyncExternalStore(
    liveVoiceSession.subscribe,
    liveVoiceSession.snapshot,
  );
  const voiceRunning =
    session !== null &&
    state !== null &&
    ["connecting", "listening", "speaking", "saving"].includes(state.phase);
  const active =
    voiceRunning && session.environmentId === environmentId && session.threadId === threadId;
  const elsewhere = voiceRunning && !active;
  const finishing = active && state?.phase === "saving";
  const [starting, setStarting] = useState(false);
  const [open, setOpen] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingVoiceSave | null>(null);
  const environment = {
    getPrepared: () => readPreparedConnection(environmentId),
    threadId,
    store: localPendingStore(pendingVoiceSaveKey(environmentId, threadId)),
    run: runEnvironmentSpeech,
  };
  const startVoice = async (audio = beginLiveVoiceAudio()) =>
    liveVoiceSession
      .start(
        environmentId,
        threadId,
        liveVoiceDependencies({
          ...environment,
          newId: randomUUID,
          prepareAudio: audio.prepare,
          createAudio: audio.createAudio,
        }),
      )
      .finally(audio.close);
  const openVoice = async () => {
    if (starting || voiceRunning) return;
    setStarting(true);
    setError(null);
    let audio: ReturnType<typeof beginLiveVoiceAudio> | undefined;
    try {
      audio = beginLiveVoiceAudio();
    } catch (error) {
      setError(messages(liveVoiceErrorText(error)));
    }
    const stored = await readPendingVoiceSave(environment.store);
    setPending(stored);
    const ready = prepared
      ? await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared), {
          signal: AbortSignal.timeout(15_000),
        }).then(
          ({ configured, enabled }) => configured && enabled,
          () => {
            setError(gt`Could not load voice configuration. Check the environment connection.`);
            return false;
          },
        )
      : false;
    setConfigured(ready);
    if (ready && !stored && audio) {
      const started = await startVoice(audio).then(
        () => true,
        (error: unknown) => {
          setError(messages(liveVoiceErrorText(error)));
          return false;
        },
      );
      setStarting(false);
      if (started) return;
    } else {
      audio?.close();
    }
    setOpen(true);
    setStarting(false);
  };
  const recover = async () => {
    if (!pending) return;
    try {
      await savePendingVoiceSave(environment, pending);
      setPending(null);
    } catch {
      setError(gt`The transcript could not be saved. Check the connection and retry.`);
    }
  };
  const discard = () => {
    try {
      environment.store.remove();
    } catch {
      // A store that cannot be cleared has nothing this chat can read back either.
    }
    setPending(null);
    setError(null);
  };
  if (!enabled && !active) return null;
  return (
    <>
      <button
        type="button"
        className="relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-message-action text-message-action-foreground shadow-xs hover:bg-message-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 sm:size-8"
        aria-label={
          finishing
            ? gt`Saving voice conversation`
            : active
              ? gt`Stop voice conversation`
              : elsewhere
                ? gt`Voice active in another chat`
                : starting
                  ? gt`Connecting voice`
                  : gt`Voice mode`
        }
        aria-pressed={Boolean(active)}
        disabled={elsewhere || finishing || (!active && (!prepared || !canOperate || starting))}
        onClick={() => {
          if (active && session) void session.conversation.hangUp();
          else void openVoice();
        }}
      >
        {active ? (
          <SquareIcon className="size-4 fill-current" />
        ) : (
          <AudioLinesIcon className="size-5" />
        )}
        {starting && !active && (
          <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-background bg-foreground" />
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              <T>Voice mode</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Configure your voice assistant in Settings → Labs. Tasks use this chat’s selected
                agent.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Button
              onClick={() => {
                setOpen(false);
                void navigate({ to: "/settings/labs" });
              }}
            >
              <T>Open voice mode settings</T>
            </Button>
            {pending && (
              <div className="grid gap-2">
                <p>
                  <T>A previous voice transcript is waiting to be saved.</T>
                </p>
                <div className="flex gap-2">
                  <Button onClick={() => void recover()}>
                    <T>Recover transcript</T>
                  </Button>
                  <Button variant="outline" onClick={discard}>
                    <T>Discard transcript</T>
                  </Button>
                </div>
              </div>
            )}
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button
              disabled={!configured || !!pending}
              onClick={() => {
                if (!prepared) return;
                setOpen(false);
                startVoice().catch((error: unknown) => {
                  setError(messages(liveVoiceErrorText(error)));
                  setOpen(true);
                });
              }}
            >
              <T>Start conversation</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
