// A stand-in for a person's own speech programs (D502, read-aloud-d502).
// `say`: reads text on standard input and writes it, with the SPEECH_ settings it was given, to
// spoken.txt (a real one would play it); `say slow` then waits, to be stopped.
// `hear <file>`: prints what a speech-to-text program would, with the recording's size.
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
} else if (mode === "show") {
  console.log(existsSync("spoken.txt") ? readFileSync("spoken.txt", "utf8") : "nothing spoken");
} else {
  console.error("say | hear <file> | show");
  process.exit(2);
}
