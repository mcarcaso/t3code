import { useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { File, Paths } from "expo-file-system";
import { uuidv4 as uuid } from "../../lib/uuid";
import * as Option from "effect/Option";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts";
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
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { environmentSession, usePreparedConnection } from "../../state/session";
import { useEnvironmentServerConfig } from "../../state/entities";
import { appAtomRegistry } from "../../state/atom-registry";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { createLiveVoiceAudioTransport, prepareLiveVoiceAudio } from "./audioTransport";

function filePendingStore(key: string): PendingVoiceSaveStore {
  const file = () => new File(Paths.document, encodeURIComponent(key));
  return {
    read: async () => (file().exists ? file().text() : null),
    write: (value) => file().write(value),
    remove: () => {
      const current = file();
      if (current.exists) current.delete();
    },
  };
}

export function LiveVoiceDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const prepared = Option.getOrNull(usePreparedConnection(props.environmentId));
  const navigation = useNavigation();
  const [needsSetup, setNeedsSetup] = useState(false);
  const [configured, setConfigured] = useState(false);
  // A msg() string, resolved where it renders so a language switch updates it.
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingVoiceSave | null>(null);
  const pendingKey = pendingVoiceSaveKey(props.environmentId, props.threadId);
  const environment = {
    getPrepared: () =>
      Option.getOrNull(
        appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(props.environmentId)),
      ),
    threadId: props.threadId,
    store: filePendingStore(pendingKey),
    run: runEnvironmentSpeech,
  };
  const startVoice = () =>
    liveVoiceSession.start(
      props.environmentId,
      props.threadId,
      liveVoiceDependencies({
        ...environment,
        newId: uuid,
        createAudio: createLiveVoiceAudioTransport,
        prepareAudio: prepareLiveVoiceAudio,
      }),
    );
  // Stays mounted, hidden, while a configured chat connects, so a failure can still show here.
  const start = () => {
    setNeedsSetup(false);
    startVoice().then(props.onClose, (error: unknown) => {
      setError(messages(liveVoiceErrorText(error)));
      setNeedsSetup(true);
    });
  };
  const startWhenConfigured = useEffectEvent(start);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes remote configuration and recovers a pending local save when the dialog opens
  useEffect(() => {
    if (!prepared) return;
    let cancelled = false;
    void Promise.all([
      runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)),
      readPendingVoiceSave(filePendingStore(pendingKey)),
    ]).then(
      ([value, stored]) => {
        if (cancelled) return;
        setConfigured(value.configured && value.enabled);
        setPending(stored);
        if (value.configured && value.enabled && !stored) startWhenConfigured();
        else setNeedsSetup(true);
      },
      () => {
        if (cancelled) return;
        setError(msg("Could not load voice configuration."));
        setNeedsSetup(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [prepared, pendingKey]);
  const close = props.onClose;
  const recover = async () => {
    if (!pending) return;
    try {
      await savePendingVoiceSave(environment, pending);
      setPending(null);
    } catch {
      setError(msg("Could not save the previous transcript. Check the connection and retry."));
    }
  };
  const discard = () => {
    try {
      environment.store.remove();
    } catch {
      // A file that cannot be removed cannot be read back for this chat either.
    }
    setPending(null);
    setError(null);
  };
  const shownError = prepared ? error : msg("Connect to the chat's environment first.");
  return (
    <Modal
      visible={needsSetup || !prepared}
      animationType="slide"
      onRequestClose={close}
      presentationStyle="pageSheet"
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView style={{ flex: 1 }}>
            <View className="flex-row items-center justify-between p-4">
              <Text className="text-xl font-t3-semibold">
                <T>Voice mode</T>
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Close voice mode`}
                onPress={close}
              >
                <Text>
                  <T>Close</T>
                </Text>
              </Pressable>
            </View>
            <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
              <Text>
                <T>
                  Choose your voice assistant, API keys, voice and instructions in Settings → Labs.
                </T>
              </Text>
              <Button
                label={gt`Open voice mode settings`}
                onPress={() => {
                  props.onClose();
                  navigation.navigate("SettingsLabs");
                }}
              />
              {pending && (
                <View className="mt-4 gap-2">
                  <Text>
                    <T>A previous voice transcript is waiting to be saved.</T>
                  </Text>
                  <Button onPress={() => void recover()} label={gt`Recover transcript`} />
                  <Button tone="text" onPress={discard} label={gt`Discard transcript`} />
                </View>
              )}
              {shownError && (
                <Text accessibilityRole="alert" className="mt-3 text-danger">
                  {messages(shownError)}
                </Text>
              )}
            </ScrollView>
            <View className="gap-3 p-4">
              <Button
                disabled={!prepared || !configured || !!pending}
                onPress={start}
                label={gt`Start conversation`}
              />
            </View>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}

export function LiveVoiceButton(props: {
  readonly size?: "regular" | "large";
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly disabled?: boolean;
}) {
  const { session, state } = useSyncExternalStore(
    liveVoiceSession.subscribe,
    liveVoiceSession.snapshot,
  );
  const voiceRunning =
    session !== null &&
    state !== null &&
    ["connecting", "listening", "speaking", "saving"].includes(state.phase);
  const active =
    voiceRunning &&
    session.environmentId === props.environmentId &&
    session.threadId === props.threadId;
  const elsewhere = voiceRunning && !active;
  const saving = active && state?.phase === "saving";
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const enabled =
    useEnvironmentServerConfig(props.environmentId)?.settings.liveVoiceEnabled !== false;
  if (!enabled && !active) return null;
  return (
    <>
      <ComposerActionButton
        size={props.size}
        accessibilityLabel={
          saving
            ? gt`Saving voice conversation`
            : active
              ? gt`Stop voice conversation`
              : elsewhere
                ? gt`Voice active in another chat`
                : gt`Voice mode`
        }
        disabled={elsewhere || saving || (!active && (props.disabled || open))}
        icon={active ? "stop.fill" : "waveform"}
        variant={active ? "danger" : "primary"}
        onPress={() => {
          if (active && session) void session.conversation.hangUp();
          else setOpen(true);
        }}
      />
      {open && (
        <LiveVoiceDialog
          environmentId={props.environmentId}
          threadId={props.threadId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
