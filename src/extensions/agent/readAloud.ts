// Read aloud (D502): an answer spoken, from the speaker button under it. By default with this
// computer's own voices (nothing to download, nothing sent anywhere); agent.readAloud.provider
// names a speech service instead (any server with an OpenAI-compatible /audio/speech: OpenAI,
// or Kokoro / Piper and others run on this computer), or "command" for a program of the
// person's own that gets the text on its standard input. Commands: agent.readAloud,
// agent.readAloud.stop, agent.readAloud.voices. State: ide://agent/readAloud.
import { type SpeakRoute, speakRoute, speechChunks, speechText } from "../../core/agent/speak";
import { aiIpc, scratchIpc } from "../../core/ipc/agent";
import { execIpc } from "../../core/ipc/process";
import type { DisposableStore } from "../../core/lifecycle/index";
import { effect, type ReadonlySignal, signal, untracked } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import type { ProviderRegistry } from "./providers";
import type { SessionManager } from "./sessions";

/** One utterance of a system voice: engines stumble on long ones. */
const SYSTEM_PIECE = 240;
/** One request to a service: short enough to start soon, long enough to sound whole. */
const SERVICE_PIECE = 900;
/** A program of one's own may read a long answer; then it is stopped. */
const COMMAND_TIMEOUT_MS = 20 * 60_000;

type Provider = ReturnType<ProviderRegistry["providers"]>[number];

export interface ReadAloud {
  /** What is being read: `<session>:<item>`, "text" for other text, or null. */
  readonly reading: ReadonlySignal<string | null>;
}

/** The key of an answer being read. */
export const readingKey = (session: string, item: string): string => `${session}:${item}`;

function clamp(value: unknown, low: number, high: number, otherwise: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(high, Math.max(low, value))
    : otherwise;
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** This computer's voices; the list can arrive a moment after the page asks. */
async function systemVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = typeof speechSynthesis === "undefined" ? null : speechSynthesis;
  if (!synth) return [];
  const now = synth.getVoices();
  if (now.length) return now;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1500);
    synth.addEventListener(
      "voiceschanged",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
  return synth.getVoices();
}

/** The voice named (its name, or a part of it), else the system's default for the language. */
function pickSystemVoice(
  voices: readonly SpeechSynthesisVoice[],
  named: string,
): SpeechSynthesisVoice | undefined {
  const want = named.trim().toLowerCase();
  if (want) {
    const found =
      voices.find((v) => v.name.toLowerCase() === want) ??
      voices.find((v) => v.name.toLowerCase().includes(want)) ??
      voices.find((v) => v.lang.toLowerCase() === want);
    if (found) return found;
  }
  const language = navigator.language.toLowerCase();
  return (
    voices.find((v) => v.default) ??
    voices.find((v) => v.lang.toLowerCase() === language) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(language.slice(0, 2))) ??
    voices[0]
  );
}

export function registerReadAloud(
  sub: DisposableStore,
  services: WorkbenchServices,
  providers: ProviderRegistry,
  sessions: SessionManager,
): ReadAloud {
  const { dispatcher, settings, notifications, state, workspace } = services;
  const reading = signal<string | null>(null);
  /** Each start gets a number: a piece that finishes after a stop or a new start does nothing. */
  let turn = 0;
  let stopCurrent: (() => void) | null = null;
  let commandSeq = 0;
  let last: { engine: string; error?: string } | null = null;

  const text = (key: string) => settings.peek<string>(key) ?? "";
  const speed = () => clamp(settings.peek<number>("agent.readAloud.speed"), 0.5, 3, 1);
  const volume = () => clamp(settings.peek<number>("agent.readAloud.volume"), 0, 1, 1);
  const route = (): SpeakRoute<Provider> =>
    speakRoute({
      chosen: text("agent.readAloud.provider"),
      providers: providers.providers(),
      model: text("agent.readAloud.model"),
      voice: text("agent.readAloud.voice"),
      command: text("agent.readAloud.command"),
    });

  const stop = (): boolean => {
    const was = reading.peek() !== null;
    turn++;
    const end = stopCurrent;
    stopCurrent = null;
    end?.();
    reading.value = null;
    return was;
  };
  sub.add({ dispose: () => void stop() });

  /** Ends a reading that is still the current one. */
  const finish = (mine: number, error?: unknown) => {
    if (mine !== turn) return;
    stopCurrent = null;
    reading.value = null;
    if (error === undefined) return;
    const message = error instanceof Error ? error.message : String(error);
    if (last) last.error = message;
    notifications.show("error", message, { title: "Read aloud" });
  };

  /** Resolves once the first piece is being said; the rest goes on by itself. */
  const speakSystem = async (pieces: string[], named: string, mine: number): Promise<string> => {
    const voices = await systemVoices();
    if (mine !== turn) return "";
    if (!voices.length)
      throw new Error(
        "This computer offers no built-in voices here. Choose a speech service or a program of your own under Settings > Read aloud.",
      );
    const voice = pickSystemVoice(voices, named);
    const synth = speechSynthesis;
    // Anything left from before (another window's page shares the queue on some systems).
    synth.cancel();
    stopCurrent = () => synth.cancel();
    // Kept until done: an utterance the page no longer holds can lose its events.
    const held: SpeechSynthesisUtterance[] = [];
    await new Promise<void>((resolve, reject) => {
      let started = false;
      const say = (index: number) => {
        const piece = pieces[index];
        if (mine !== turn) return;
        if (piece === undefined) {
          finish(mine);
          return;
        }
        const utterance = new SpeechSynthesisUtterance(piece);
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        }
        utterance.rate = speed();
        utterance.volume = volume();
        utterance.onstart = () => {
          started = true;
          resolve();
        };
        utterance.onend = () => {
          // A voice at volume 0 may never report a start.
          started = true;
          resolve();
          say(index + 1);
        };
        utterance.onerror = (event) => {
          if (mine !== turn || event.error === "canceled" || event.error === "interrupted") {
            resolve();
            return;
          }
          const problem = new Error(`The system voice stopped: ${event.error}.`);
          if (started) finish(mine, problem);
          else reject(problem);
        };
        held.push(utterance);
        synth.speak(utterance);
      };
      say(0);
    });
    return voice ? `this computer (${voice.name})` : "this computer";
  };

  const speakService = async (
    pieces: string[],
    r: Extract<SpeakRoute<Provider>, { kind: "provider" }>,
    mine: number,
  ): Promise<string> => {
    const instructions = text("agent.readAloud.instructions").trim();
    const fetchPiece = async (piece: string): Promise<string> => {
      const spoken = await aiIpc.speak(
        { id: r.provider.id, kind: r.provider.kind, baseUrl: r.provider.baseUrl },
        {
          model: r.model,
          voice: r.voice,
          text: piece,
          speed: speed(),
          ...(instructions && { instructions }),
        },
      );
      return URL.createObjectURL(new Blob([bytesOf(spoken.audio)], { type: spoken.mime }));
    };
    const failed = (err: unknown) =>
      new Error(
        `Read aloud (${r.provider.name}, ${r.model}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    const audio = new Audio();
    const urls: string[] = [];
    stopCurrent = () => {
      audio.pause();
      audio.removeAttribute("src");
      for (const url of urls) URL.revokeObjectURL(url);
    };
    let next: Promise<string> | null = null;
    const play = async (index: number, url: string): Promise<void> => {
      if (mine !== turn) {
        URL.revokeObjectURL(url);
        return;
      }
      urls.push(url);
      const following = pieces[index + 1];
      // The next piece is fetched while this one plays: no gap between them.
      next = following === undefined ? null : fetchPiece(following);
      next?.catch(() => {});
      audio.src = url;
      audio.volume = volume();
      await audio.play();
    };
    audio.onended = () => {
      const index = urls.length;
      if (mine !== turn) return;
      if (!next) {
        stopCurrent?.();
        finish(mine);
        return;
      }
      void next
        .then((url) => play(index, url))
        .catch((err) => {
          stopCurrent?.();
          finish(mine, failed(err));
        });
    };
    audio.onerror = () => {
      if (mine !== turn || !audio.src) return;
      stopCurrent?.();
      finish(mine, failed("the audio couldn't be played"));
    };
    try {
      await play(0, await fetchPiece(pieces[0] ?? ""));
    } catch (err) {
      throw failed(err);
    }
    return `${r.provider.name} (${r.model}, ${r.voice})`;
  };

  const speakCommand = async (said: string, command: string, mine: number): Promise<string> => {
    const id = `read-aloud-${++commandSeq}`;
    let output = "";
    // With no folder open, a folder of the IDE's own: a program needs somewhere to run.
    const cwd = workspace.root.peek() ?? (await scratchIpc.dir("speech"));
    if (mine !== turn) return "";
    stopCurrent = () => void execIpc.cancel(id).catch(() => {});
    void execIpc
      .run(
        id,
        command,
        {
          cwd,
          timeoutMs: COMMAND_TIMEOUT_MS,
          stdin: said,
          env: {
            SPEECH_SPEED: String(speed()),
            SPEECH_VOLUME: String(volume()),
            SPEECH_VOICE: text("agent.readAloud.voice"),
          },
        },
        (chunk) => {
          if (output.length < 4000) output += chunk;
        },
      )
      .then(
        (result) => {
          if (result.cancelled || result.exitCode === 0) finish(mine);
          else
            finish(
              mine,
              new Error(
                `The read-aloud program ${result.timedOut ? "took too long" : `ended with code ${result.exitCode}`}${output.trim() ? `: ${output.trim().slice(-400)}` : "."}`,
              ),
            );
        },
        (err) => finish(mine, err),
      );
    return "your program";
  };

  /** Starts reading `markdown`; resolves once it is being said. */
  const speak = async (
    markdown: string,
    key: string,
  ): Promise<{ engine: string; characters: number }> => {
    stop();
    const said = speechText(markdown);
    if (!said) throw new Error("There is nothing to read aloud there (only code).");
    const r = route();
    if (r.kind === "setup") throw new Error(`Read aloud isn't set up: ${r.why}`);
    const mine = ++turn;
    reading.value = key;
    last = { engine: r.kind };
    try {
      const engine =
        r.kind === "system"
          ? await speakSystem(speechChunks(said, SYSTEM_PIECE), r.voice, mine)
          : r.kind === "provider"
            ? await speakService(speechChunks(said, SERVICE_PIECE), r, mine)
            : await speakCommand(said, r.command, mine);
      last = { engine };
      return { engine, characters: said.length };
    } catch (err) {
      if (mine === turn) {
        const end = stopCurrent;
        stopCurrent = null;
        end?.();
        reading.value = null;
      }
      last = { engine: r.kind, error: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  };

  const sessionInput = s.string().describe("Session id (default: the active session)").optional();
  sub.add(
    dispatcher.register({
      id: "agent.readAloud",
      title: "Read the answer aloud",
      category: "Agent",
      description:
        "Reads text aloud: `text` (Markdown is fine; code blocks are named, not read), or an answer of a chat (`item`, by default the chat's latest answer). Uses what Settings > Read aloud names: this computer's own voices by default (agent.readAloud.voice picks one, agent.readAloud.voices lists them), a speech service (agent.readAloud.provider = a provider id with an OpenAI-compatible /audio/speech, plus agent.readAloud.model and agent.readAloud.voice), or a program of the person's own (provider \"command\", agent.readAloud.command; the text arrives on its standard input). Returns once speaking has started; anything already being read stops. ide://agent/readAloud says what would be used and what is being read.",
      input: s.object({
        text: s.string().describe("Text to read instead of an answer").optional(),
        session: sessionInput,
        item: s.string().describe("The answer's item id (default: the latest answer)").optional(),
      }),
      effects: ["network", "exec"],
      run: async ({ text: given, session, item }) => {
        if (settings.peek<boolean>("agent.readAloud.enabled") === false)
          throw new Error("Read aloud is off (the setting agent.readAloud.enabled).");
        if (given !== undefined) return speak(given, "text");
        const chat = sessions.require(session);
        const answer = item
          ? chat.items.find((i) => i.id === item)
          : chat.items.findLast((i) => i.type === "assistant" && i.text.trim().length > 0);
        if (answer?.type !== "assistant" || !answer.text.trim())
          throw new Error("There is no answer to read in that chat.");
        return { ...(await speak(answer.text, readingKey(chat.id, answer.id))), item: answer.id };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.readAloud.stop",
      title: "Stop reading aloud",
      category: "Agent",
      description: "Stops what is being read aloud, if anything.",
      input: s.empty(),
      effects: [],
      run: () => ({ stopped: stop() }),
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.readAloud.voices",
      title: "List this computer's voices",
      category: "Agent",
      description:
        "The voices this computer offers for reading aloud (name, language, whether it is the default and whether it works offline). Put a name, or a part of one, in agent.readAloud.voice to use it.",
      input: s.empty(),
      effects: ["read"],
      palette: false,
      run: async () => ({
        chosen: text("agent.readAloud.voice"),
        voices: (await systemVoices()).map((v) => ({
          name: v.name,
          language: v.lang,
          default: v.default,
          offline: v.localService,
        })),
      }),
    }),
  );
  sub.add(
    state.register("ide://agent/readAloud", {
      description:
        "Read aloud: whether the speaker button shows under answers, what would speak now (this computer's voices, a speech service with its model and voice, a program of the person's own, or what is missing), the speed and volume, what is being read (session and item), and how the last reading went.",
      get: () => {
        const r = route();
        const now = reading.peek();
        const [session, item] = now && now !== "text" ? now.split(":") : [];
        return {
          enabled: settings.peek<boolean>("agent.readAloud.enabled") !== false,
          route:
            r.kind === "provider"
              ? { kind: r.kind, provider: r.provider.id, model: r.model, voice: r.voice }
              : r.kind === "command"
                ? { kind: r.kind }
                : r.kind === "system"
                  ? { kind: r.kind, voice: r.voice || "default" }
                  : { kind: r.kind, why: r.why },
          speed: speed(),
          volume: volume(),
          reading: now === null ? null : now === "text" ? { text: true } : { session, item },
          ...(last && { last }),
        };
      },
    }),
  );
  // The choice changed mid-sentence: what was being said was the old one's.
  sub.add(
    effect(() => {
      for (const key of ["enabled", "provider", "model", "voice", "command", "speed", "volume"])
        settings.get<unknown>(`agent.readAloud.${key}`);
      untracked(() => {
        if (reading.peek() !== null) stop();
      });
      return undefined;
    }),
  );

  return { reading };
}
