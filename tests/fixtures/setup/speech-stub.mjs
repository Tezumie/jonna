// A stand-in for a person's own speech programs (D502, read-aloud-d502).
// `say`: reads text on standard input and writes it, with the SPEECH_ settings it was given, to
// spoken.txt (a real one would play it); `say slow` then waits, to be stopped.
// `hear <file>`: prints what a speech-to-text program would, with the recording's size.
// `serve <port>`: a voice server that comes up after a moment (D505).
// `show`: prints spoken.txt. `asked`: prints what the mock speech service was sent.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";

const [mode, argument] = process.argv.slice(2);
if (mode === "say") {
  let text = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) text += chunk;
  writeFileSync(
    "spoken.txt",
    `speed=${process.env.SPEECH_SPEED} voice=${process.env.SPEECH_VOICE}\n${text}\n`,
  );
  if (argument === "slow") await new Promise((done) => setTimeout(done, 60_000));
} else if (mode === "hear") {
  const header = readFileSync(argument).subarray(0, 4).toString("latin1");
  console.log(`jason heard ${header} of ${statSync(argument).size} bytes`);
} else if (mode === "asked") {
  // What the mock speech service was last sent.
  // Short lines: a terminal wraps long ones.
  const asked = await (await fetch("http://127.0.0.1:11999/speech/last")).json();
  const last = asked.speech.at(-1) ?? {};
  console.log(`said: ${last.input}`);
  console.log(`with: ${last.model} ${last.voice} ${last.response_format}`);
  console.log(`how: ${last.speed} ${last.instructions}`);
  // The last three requests' lengths: an answer's first piece is short (D505).
  console.log(
    `sizes: ${asked.speech
      .slice(-3)
      .map((r) => r.input.length)
      .join(" ")}`,
  );
} else if (mode === "serve") {
  // A voice server that takes a moment to come up (a model loading), then answers
  // POST /v1/audio/speech with a short quiet tone (D505).
  const { createServer } = await import("node:http");
  const rate = 8000;
  const samples = rate / 5;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  await new Promise((done) => setTimeout(done, 1500));
  createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length });
      res.end(wav);
    });
  }).listen(Number(argument), "127.0.0.1", () => console.log("voice server ready"));
} else if (mode === "show") {
  console.log(existsSync("spoken.txt") ? readFileSync("spoken.txt", "utf8") : "nothing spoken");
} else {
  console.error("say | hear <file> | show");
  process.exit(2);
}
