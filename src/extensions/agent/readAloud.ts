// Read aloud (D502): an answer spoken, from the speaker button under it. By default with this
// computer's own voices (nothing to download, nothing sent anywhere); agent.readAloud.provider
// names a speech service instead (any server with an OpenAI-compatible /audio/speech: OpenAI,
// or Kokoro / Piper and others run on this computer), or "command" for a program of the
// person's own that gets the text on its standard input. Commands: agent.readAloud,
// agent.readAloud.stop, agent.readAloud.voices. State: ide://agent/readAloud.
import {
  type SpeakRoute,
  speakRoute,
  speechChunks,
  speechPieces,
  speechText,
} from "../../core/agent/speak";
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
/** A service's first request: a sentence or two, so speaking starts soon (D505). */
const SERVICE_FIRST = 120;
/** Its later requests, made while earlier ones play: long enough to sound whole. */
const SERVICE_PIECE = 400;
/** How many pieces are made ahead of the one playing. */
const AHEAD = 2;
/** How long a voice server just started may take to answer (loading its model). */
const SERVER_START_MS = 90_000;
/** A program of one's own may read a long answer; then it is stopped. */
const COMMAND_TIMEOUT_MS = 20 * 60_000;

type Provider = ReturnType<ProviderRegistry["providers"]>[number];

export interface ReadAloud {
  /** What is being read: `<session>:<item>`, "text" for other text, or null. */
  readonly reading: ReadonlySignal<string | null>;
  /** The reading is asked for and no sound has started yet (D505): its button shows it. */
  readonly preparing: ReadonlySignal<boolean>;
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
  const preparing = signal(false);
  /** Each start gets a number: a piece that finishes after a stop or a new start does nothing. */
  let turn = 0;
  let stopCurrent: (() => void) | null = null;
  let commandSeq = 0;
  /**
   * Part of every program's id (D508): each window's page counts from one, and two pages
   * naming their programs alike took each other's place in the list of what runs.
   */
  const page = crypto.randomUUID().slice(0, 8);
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
      local: (baseUrl) =>
        ({ id: "local-voice", name: "Local voice server", kind: "openai", baseUrl }) as Provider,
    });

  const stop = (): boolean => {
    const was = reading.peek() !== null;
    turn++;
    const end = stopCurrent;
    stopCurrent = null;
    end?.();
    preparing.value = false;
    reading.value = null;
    return was;
  };
  sub.add({ dispose: () => void stop() });

  /** Ends a reading that is still the current one. */
  const finish = (mine: number, error?: unknown) => {
    if (mine !== turn) return;
    stopCurrent = null;
    preparing.value = false;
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

  /**
   * The voice server the person names (agent.readAloud.server, D505): a program the IDE starts
   * the first time something is read and keeps running, so its model is loaded once and not
   * for every answer. It ends with the window, or when its setting changes.
   */
  const server: { id: string | null; command: string; output: string; exit: string | null } = {
    id: null,
    command: "",
    output: "",
    exit: null,
  };
  let serverSeq = 0;
  const stopServer = () => {
    const id = server.id;
    server.id = null;
    if (id) void execIpc.cancel(id).catch(() => {});
  };
  sub.add({ dispose: stopServer });
  const ensureServer = async (): Promise<void> => {
    const command = text("agent.readAloud.server").trim();
    if (!command) {
      stopServer();
      return;
    }
    if (server.id && server.command === command) return;
    stopServer();
    const id = `read-aloud-server-${page}-${++serverSeq}`;
    const cwd = workspace.root.peek() ?? (await scratchIpc.dir("speech"));
    server.id = id;
    server.command = command;
    server.output = "";
    server.exit = null;
    void execIpc
      .run(id, command, { cwd, timeoutMs: 7 * 24 * 3_600_000 }, (chunk) => {
        server.output = (server.output + chunk).slice(-2000);
      })
      .then(
        (result) => {
          if (server.id !== id) return;
          server.id = null;
          server.exit = result.cancelled ? "stopped" : `ended with code ${result.exitCode}`;
        },
        (err) => {
          if (server.id !== id) return;
          server.id = null;
          server.exit = err instanceof Error ? err.message : String(err);
        },
      );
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
    /** Each piece's audio, asked for up to AHEAD pieces before it is needed. */
    const made = new Map<number, Promise<string>>();
    const make = (index: number): Promise<string> | null => {
      const piece = pieces[index];
      if (piece === undefined) return null;
      let asked = made.get(index);
      if (!asked) {
        asked = fetchPiece(piece);
        // Looked at when its turn comes; until then a failure is nobody's.
        asked.catch(() => {});
        made.set(index, asked);
      }
      return asked;
    };
    stopCurrent = () => {
      audio.pause();
      audio.removeAttribute("src");
      for (const asked of made.values())
        void asked.then(
          (url) => URL.revokeObjectURL(url),
          () => {},
        );
    };
    let playing = 0;
    const play = async (index: number, url: string): Promise<void> => {
      if (mine !== turn) return;
      playing = index;
      // The next pieces are made while this one plays: no gap between them.
      for (let ahead = 1; ahead <= AHEAD; ahead++) make(index + ahead);
      audio.src = url;
      audio.volume = volume();
      await audio.play();
      if (mine === turn) preparing.value = false;
    };
    audio.onended = () => {
      if (mine !== turn) return;
      const index = playing + 1;
      const next = make(index);
      if (!next) {
        stopCurrent?.();
        finish(mine);
        return;
      }
      // A voice slower than its own speech: the next piece isn't made yet. The line runs
      // around Stop again until it plays (D531: a silent gap looked like it had stopped).
      preparing.value = true;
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
      // The server is asked first and started only when nothing answers there (D508): another
      // window, or the person, may have it running already, and a second copy can't have the
      // port. One just started is still loading its model: asked again until it answers.
      let started = false;
      let until = 0;
      for (;;) {
        try {
          const first = fetchPiece(pieces[0] ?? "");
          made.set(0, first);
          await play(0, await first);
          break;
        } catch (err) {
          const refused = /can't connect/i.test(err instanceof Error ? err.message : String(err));
          if (mine !== turn) return "";
          if (!refused || !text("agent.readAloud.server").trim()) throw err;
          if (!started) {
            started = true;
            await ensureServer();
            until = Date.now() + SERVER_START_MS;
            continue;
          }
          if (Date.now() > until) throw err;
          if (!server.id)
            throw new Error(
              `the voice server ${server.exit ?? "isn't running"}${server.output.trim() ? `: ${server.output.trim().slice(-400)}` : ""}`,
            );
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      }
    } catch (err) {
      throw failed(err);
    }
    return `${r.provider.name} (${r.model}, ${r.voice})`;
  };

  const speakCommand = async (said: string, command: string, mine: number): Promise<string> => {
    const id = `read-aloud-${page}-${++commandSeq}`;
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
    // A program of the person's own makes its sound itself: when it starts isn't known.
    preparing.value = r.kind !== "command";
    reading.value = key;
    last = { engine: r.kind };
    try {
      const engine =
        r.kind === "system"
          ? await speakSystem(speechChunks(said, SYSTEM_PIECE), r.voice, mine)
          : r.kind === "provider"
            ? await speakService(speechPieces(said, SERVICE_FIRST, SERVICE_PIECE), r, mine)
            : await speakCommand(said, r.command, mine);
      last = { engine };
      if (mine === turn) preparing.value = false;
      return { engine, characters: said.length };
    } catch (err) {
      if (mine === turn) {
        const end = stopCurrent;
        stopCurrent = null;
        end?.();
        preparing.value = false;
        reading.value = null;
      }
      last = { engine: r.kind, error: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  };

  /**
   * Answers read without a press (D505): every finished answer of the chat in front
   * (agent.readAloud.auto), or a chat's next one, once (agent.readAloud.next).
   */
  const once = new Set<string>();
  const statuses = new Map<string, string>();
  const readFinished = (chat: ReturnType<SessionManager["require"]>) => {
    const asked = once.delete(chat.id);
    if (settings.peek<boolean>("agent.readAloud.enabled") === false) return;
    const auto =
      settings.peek<boolean>("agent.readAloud.auto") === true && sessions.active.peek() === chat.id;
    if (!asked && !auto) return;
    // The answer of the turn that just ended: nothing older is read again.
    const from = chat.items.findLastIndex((i) => i.type === "user");
    const answer = chat.items.findLast(
      (i, index) => index > from && i.type === "assistant" && i.text.trim().length > 0,
    );
    if (answer?.type !== "assistant") return;
    void speak(answer.text, readingKey(chat.id, answer.id)).catch((err) =>
      notifications.show("error", err instanceof Error ? err.message : String(err), {
        title: "Read aloud",
      }),
    );
  };
  sub.add(
    effect(() => {
      // A chat opened later is watched too: the count changes with each one.
      sessions.members.value;
      sessions.listVersion.value;
      const open = sessions.all();
      for (const chat of open) {
        const now = chat.status.value;
        const before = statuses.get(chat.id);
        statuses.set(chat.id, now);
        if (before !== undefined && before !== "idle" && now === "idle")
          untracked(() => readFinished(chat));
      }
      for (const id of [...statuses.keys()])
        if (!open.some((chat) => chat.id === id)) {
          statuses.delete(id);
          once.delete(id);
        }
      return undefined;
    }),
  );

  const sessionInput = s.string().describe("Session id (default: the active session)").optional();
  sub.add(
    dispatcher.register({
      id: "agent.readAloud",
      title: "Read the answer aloud",
      category: "Agent",
      description:
        "Reads text aloud: `text` (Markdown is fine; code blocks are named, not read), or an answer of a chat (`item`, by default the chat's latest answer). Uses what Settings > Read aloud names: this computer's own voices by default (agent.readAloud.voice picks one, agent.readAloud.voices lists them), a speech service (agent.readAloud.provider = a provider id with an OpenAI-compatible /audio/speech, plus agent.readAloud.model and agent.readAloud.voice), or a program of the person's own (provider \"command\", agent.readAloud.command; the text arrives on its standard input). `last: 2` reads the chat's last two answers, oldest first. To have a chat's next finished answer read by itself use agent.readAloud.next, and for every answer the setting agent.readAloud.auto. Returns once speaking has started; anything already being read stops. ide://agent/readAloud says what would be used and what is being read.",
      input: s.object({
        text: s.string().describe("Text to read instead of an answer").optional(),
        session: sessionInput,
        item: s.string().describe("The answer's item id (default: the latest answer)").optional(),
        last: s
          .number()
          .describe("Read this many of the chat's latest answers, oldest first (1 to 20)")
          .optional(),
      }),
      effects: ["network", "exec"],
      run: async ({ text: given, session, item, last: count }) => {
        if (settings.peek<boolean>("agent.readAloud.enabled") === false)
          throw new Error("Read aloud is off (the setting agent.readAloud.enabled).");
        if (given !== undefined) return speak(given, "text");
        const chat = sessions.require(session);
        if (count !== undefined && item === undefined) {
          const answers = chat.items
            .filter((i) => i.type === "assistant" && i.text.trim().length > 0)
            .slice(-Math.min(20, Math.max(1, Math.floor(count))));
          const newest = answers[answers.length - 1];
          if (!newest) throw new Error("There is no answer to read in that chat.");
          return {
            ...(await speak(
              answers.map((i) => (i.type === "assistant" ? i.text : "")).join("\n\n"),
              readingKey(chat.id, newest.id),
            )),
            items: answers.map((i) => i.id),
          };
        }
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
      id: "agent.readAloud.next",
      title: "Read the next answer aloud",
      category: "Agent",
      description:
        "Has a chat's next finished answer read aloud by itself, once: call it during a turn and that turn's final answer is read when it ends (`off: true` takes it back). For every answer of the chat in front, set agent.readAloud.auto instead. Answers already there are read with agent.readAloud.",
      input: s.object({
        session: sessionInput,
        off: s.boolean().describe("Don't read the next answer after all").optional(),
      }),
      effects: ["write"],
      run: ({ session, off }) => {
        if (settings.peek<boolean>("agent.readAloud.enabled") === false)
          throw new Error("Read aloud is off (the setting agent.readAloud.enabled).");
        const chat = sessions.require(session);
        if (off) once.delete(chat.id);
        else once.add(chat.id);
        return { session: chat.id, next: !off };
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
          ...(now !== null && { preparing: preparing.peek() }),
          auto: settings.peek<boolean>("agent.readAloud.auto") === true,
          next: [...once],
          ...(text("agent.readAloud.server").trim() && {
            server: {
              running: server.id !== null,
              ...(server.exit && { ended: server.exit }),
              ...(server.output.trim() && { output: server.output.trim().slice(-600) }),
            },
          }),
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
      const serverCommand = (settings.get<string>("agent.readAloud.server") ?? "").trim();
      untracked(() => {
        if (reading.peek() !== null) stop();
        // Another program, or none: the one running was the old setting's.
        if (server.id && server.command !== serverCommand) stopServer();
      });
      return undefined;
    }),
  );

  return { reading, preparing };
}
