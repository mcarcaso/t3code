import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import type { MenuAction } from "@react-native-menu/menu";
import * as Option from "effect/Option";
import { msg, T, useGT, useMessages } from "gt-react-native";
import {
  LIVE_VOICE_ENGINES,
  liveVoiceEngineChoice,
  type LiveVoiceConfiguration,
  type LiveVoiceEngineId,
  type LiveVoicePreferences,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import {
  getLiveVoiceConfiguration,
  updateLiveVoiceSettings,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentPresentation } from "../../state/environments";
import { usePreparedConnection, useEnvironmentScope } from "../../state/session";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Sheet } from "../../components/ui/Sheet";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { SettingsSection } from "./components/SettingsSection";
import { CloudVoiceKeySheet } from "./CloudVoiceSection";
import { runEnvironmentSpeech } from "../voice-input/runEnvironmentSpeech";

const SAVE_FAILED = msg("Could not save live voice settings. Check the connection and retry.");
const ENGINE_IDS = Object.keys(LIVE_VOICE_ENGINES) as LiveVoiceEngineId[];

export function LiveVoiceSettingsSection({
  environment,
}: {
  environment: EnvironmentPresentation;
}) {
  const { environmentId, label } = environment;
  const gt = useGT();
  const messages = useMessages();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [configuration, setConfiguration] = useState<LiveVoiceConfiguration | null>(null);
  // The last configuration the environment accepted; failed saves and abandoned edits return to it.
  const saved = useRef<LiveVoiceConfiguration | null>(null);
  // A msg() string, resolved where it renders so a language switch updates it.
  const [message, setMessage] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingEnabled, setSettingEnabled] = useState(false);
  const [editor, setEditor] = useState<"key" | "language" | "instructions" | null>(null);
  const accept = (value: LiveVoiceConfiguration) => {
    saved.current = value;
    setConfiguration(value);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads remote live-voice settings when the settings environment connects
  useEffect(() => {
    if (!prepared) return;
    let cancelled = false;
    void runEnvironmentSpeech(getLiveVoiceConfiguration(prepared))
      .then((value) => {
        if (cancelled) return;
        saved.current = value;
        setConfiguration(value);
      })
      .catch(() => {
        if (!cancelled) setMessage(msg("Could not load live voice settings."));
      });
    return () => {
      cancelled = true;
    };
  }, [prepared]);
  const persist = async (preferences: LiveVoicePreferences) => {
    const previous = saved.current;
    if (!prepared || !previous || !canWrite) return;
    setConfiguration({ ...previous, preferences });
    setMessage(null);
    try {
      await runEnvironmentSpeech(updateLiveVoiceSettings(prepared, { preferences }));
      accept(await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)));
    } catch {
      setConfiguration(previous);
      setMessage(SAVE_FAILED);
    }
  };
  const closeKey = async () => {
    setEditor(null);
    if (!prepared) return;
    try {
      accept(await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)));
    } catch {
      setMessage(msg("Could not load live voice settings."));
    }
  };
  if (!configuration)
    return (
      <SettingsSection title={gt`Voice mode · ${{ label }}`}>
        <Text className="px-4 py-3">
          {message
            ? messages(message)
            : prepared
              ? gt`Loading…`
              : gt`Connect this environment to configure live voice.`}
        </Text>
      </SettingsSection>
    );
  const { configured, preferences } = configuration;
  const enabled = environment.serverConfig?.settings.liveVoiceEnabled ?? configuration.enabled;
  const changeEnabled = async (next: boolean) => {
    if (!prepared || !canWrite || !configured || settingEnabled) return;
    setSettingEnabled(true);
    setMessage(null);
    try {
      await runEnvironmentSpeech(updateLiveVoiceSettings(prepared, { enabled: next }));
      accept(await runEnvironmentSpeech(getLiveVoiceConfiguration(prepared)));
    } catch {
      setMessage(SAVE_FAILED);
    }
    setSettingEnabled(false);
  };
  const choice = liveVoiceEngineChoice(preferences);
  const { engine } = choice;
  const disabled = !canWrite;
  const editPreferences = (
    next: Partial<Pick<LiveVoicePreferences, "language" | "instructions">>,
  ) => setConfiguration({ ...configuration, preferences: { ...preferences, ...next } });
  // Closing a text editor saves its edit; an emptied language is discarded instead.
  const closeEditor = () => {
    const previous = saved.current;
    setEditor(null);
    if (!previous) return;
    if (!preferences.language.trim()) setConfiguration(previous);
    else if (
      preferences.language !== previous.preferences.language ||
      preferences.instructions !== previous.preferences.instructions
    )
      void persist(preferences);
  };
  const editorTitle = {
    language: gt`Spoken response language`,
    instructions: gt`Additional instructions`,
  };
  return (
    <>
      <SettingsSection title={label}>
        <ListRowLayout
          label={gt`Voice mode`}
          description={
            configured
              ? gt`Talk to a voice assistant while your coding agent works.`
              : gt`Add a voice provider to enable voice mode.`
          }
          meta={
            <Pressable
              accessibilityRole="button"
              disabled={!canWrite}
              onPress={() => (configured ? setShowSettings(true) : setEditor("key"))}
            >
              <Text className="text-accent underline">
                {configured ? gt`Voice settings` : gt`Set up voice mode`}
              </Text>
            </Pressable>
          }
          accessory={
            <ThemedSwitch
              accessibilityLabel={gt`Voice mode`}
              disabled={disabled || !configured || settingEnabled}
              value={configured && enabled}
              onValueChange={(next) => void changeEnabled(next)}
            />
          }
        />
        {message && !editor && !showSettings && (
          <Text accessibilityRole="alert">{messages(message)}</Text>
        )}
      </SettingsSection>
      {showSettings && editor === null && (
        <Sheet title={gt`Voice settings`} onClose={() => setShowSettings(false)}>
          <ScrollView contentContainerClassName="p-4">
            <SettingsSection
              title={label}
              footer={gt`Changes apply to the next voice conversation. API billing is separate from your chat subscription.`}
            >
              {ENGINE_IDS.length > 1 ? (
                <VoiceSelectionRow
                  label={gt`Provider`}
                  value={preferences.engine}
                  disabled={disabled}
                  options={ENGINE_IDS}
                  title={(id) => LIVE_VOICE_ENGINES[id as LiveVoiceEngineId].name}
                  onSelect={(id) => {
                    const next = LIVE_VOICE_ENGINES[id as LiveVoiceEngineId];
                    void persist({
                      ...preferences,
                      engine: id as LiveVoiceEngineId,
                      model: next.models[0],
                      voice: next.voices[0],
                    });
                  }}
                />
              ) : (
                <ListRowLayout label={gt`Provider`} detail={engine.name} />
              )}
              <VoiceSelectionRow
                label={gt`Model`}
                value={choice.model}
                disabled={disabled}
                options={engine.models}
                onSelect={(model) => void persist({ ...preferences, model })}
              />
              <VoiceSelectionRow
                label={gt`Voice`}
                value={choice.voice}
                disabled={disabled}
                options={engine.voices}
                onSelect={(voice) => void persist({ ...preferences, voice })}
              />
              <ListActionRow
                label={gt`API key`}
                detail={
                  configured
                    ? gt({ context: "API key state" })`Saved`
                    : gt({ context: "API key state" })`Not configured`
                }
                disabled={disabled}
                onPress={() => {
                  setMessage(null);
                  setEditor("key");
                }}
              />
              <ListActionRow
                label={gt`Response language`}
                detail={preferences.language}
                disabled={disabled}
                onPress={() => setEditor("language")}
              />
              <ListActionRow
                label={gt`Additional instructions`}
                detail={
                  preferences.instructions.trim()
                    ? gt({ context: "additional voice instructions are set" })`Custom`
                    : gt({ context: "no additional voice instructions" })`None`
                }
                disabled={disabled}
                onPress={() => setEditor("instructions")}
              />
              {message && !editor && (
                <Text accessibilityRole="alert" className="px-4 py-3">
                  {messages(message)}
                </Text>
              )}
            </SettingsSection>
          </ScrollView>
        </Sheet>
      )}
      {editor === "key" && (
        <CloudVoiceKeySheet
          environment={environment}
          provider={engine.credential}
          {...(!configured && { enableLiveVoice: true as const })}
          onClose={() => void closeKey()}
        />
      )}
      {editor && editor !== "key" && (
        <Sheet title={editorTitle[editor]} onClose={closeEditor}>
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
          >
            <View className="gap-4 p-4">
              {editor === "language" && (
                <>
                  <AppTextInput
                    accessibilityLabel={gt`Spoken response language`}
                    value={preferences.language}
                    editable={!disabled}
                    maxLength={80}
                    onChangeText={(language) => editPreferences({ language })}
                  />
                  <Text className="text-sm text-foreground-muted">
                    <T>
                      Replies stay in this language even when a short word is heard in another
                      language.
                    </T>
                  </Text>
                </>
              )}
              {editor === "instructions" && (
                <AppTextInput
                  accessibilityLabel={gt`Additional voice instructions`}
                  multiline
                  maxLength={4000}
                  value={preferences.instructions}
                  editable={!disabled}
                  placeholder={gt`Tone, pronunciation or other preferences`}
                  style={{ minHeight: 180, textAlignVertical: "top" }}
                  onChangeText={(instructions) => editPreferences({ instructions })}
                />
              )}
              <Button
                label={gt({ context: "button that closes the sheet" })`Done`}
                tone="primary"
                disabled={editor === "language" && !preferences.language.trim()}
                onPress={closeEditor}
              />
            </View>
          </ScrollView>
        </Sheet>
      )}
    </>
  );
}

function VoiceSelectionRow(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly options: ReadonlyArray<string>;
  /** Shown for an option instead of its id. */
  readonly title?: (id: string) => string;
  readonly onSelect: (id: string) => void;
}) {
  const title = props.title ?? ((id: string) => id);
  return (
    <Menu
      actions={props.options.map((option): MenuAction => ({
        id: option,
        title: title(option),
        state: option === props.value ? "on" : "off",
        attributes: { disabled: props.disabled },
      }))}
      onPressAction={({ nativeEvent }) => {
        if (!props.disabled) props.onSelect(nativeEvent.event);
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.label}, ${title(props.value)}`}
        accessibilityState={{ disabled: props.disabled }}
        disabled={props.disabled}
        className="bg-grouped-card active:opacity-70"
      >
        <ListRowLayout
          label={props.label}
          detail={title(props.value)}
          disabled={props.disabled}
          accessory={
            <SymbolView
              name="chevron.down"
              size={14}
              tintColorClassName="accent-chevron"
              type="monochrome"
            />
          }
        />
      </Pressable>
    </Menu>
  );
}
