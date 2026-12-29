import { spawn } from "node:child_process";

// Windows only: `node hidden-console.js <verbatim|quoted> <cmd> [args...]`.
//
// A harness has to outlive the daemon, so it is spawned detached, and on
// Windows detached means no console at all. Every console program it then
// starts without asking for a hidden window (an MCP server, git, a shell)
// gets a visible one of its own. This process is the detached one instead: it
// gives the harness a hidden console, and whatever the harness starts
// inherits it.
//
// It lives exactly as long as the harness: it forwards the exit code, and
// Windows kills a non-detached child of Node when Node dies, so the recorded
// PID still stands for the whole session.
//
// No relative imports and only erasable types: the tests run this file as is.
const [mode, cmd, ...args] = process.argv.slice(2);

const child = spawn(cmd!, args, {
  stdio: "inherit",
  windowsHide: true,
  windowsVerbatimArguments: mode === "verbatim",
});

child.once("error", (error) => {
  // The wording is matched by classifyFailure (src/core/errors.ts).
  process.stderr.write(`codedeck: could not start the harness: ${error.message}\n`);
  process.exit(1);
});
child.once("exit", (code) => process.exit(code ?? 1));
