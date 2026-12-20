import type { Command } from "commander";
import { IpcClient } from "../../daemon/ipc.js";
import { isTerminalStatus } from "../../core/session.js";
import { exitCodeForOutcome } from "../../core/errors.js";

export function formatEvent(ev: any): string {
  const t = new Date(ev.timestamp).toLocaleTimeString();
  switch (ev.type) {
    case "session.started":
      return `[${t}] ● Session started ${ev.nativeSessionId ? `(native ${String(ev.nativeSessionId).slice(0, 8)})` : ""}`;
    case "turn.started":
      return `[${t}] ▶ Turn started${ev.prompt ? `: ${String(ev.prompt).slice(0, 100)}` : ""}`;
    case "message":
      return `[${t}] ${ev.role === "user" ? "▶" : "●"} ${ev.role}: ${String(ev.content)}`;
    case "text.delta":
      return ev.delta;
    case "tool.started":
      return `[${t}] → ${ev.tool.name} ${ev.tool.input ? JSON.stringify(ev.tool.input).slice(0, 120) : ""}`;
    case "tool.completed":
      return `[${t}] ✓ ${ev.tool.name} ${ev.tool.success === false ? "failed" : "done"}${ev.tool.output ? `: ${String(ev.tool.output).slice(0, 200)}` : ""}`;
    case "file.changed":
      return `[${t}] ✎ ${ev.change} ${ev.path}`;
    case "usage.updated":
      return `[${t}] ◐ usage: ${JSON.stringify(ev.usage)}`;
    case "turn.completed":
      return `[${t}] ◑ turn completed (${ev.reason || ""})`;
    case "session.completed":
      return `[${t}] ● Session completed ${ev.reason || ""}`;
    case "session.failed":
      {
        const f = ev.failure;
        const tag = f ? ` [${f.blame}${f.retryable ? ", retryable" : ""}]` : "";
        return `[${t}] ✗ Session failed${tag}: ${ev.error}`;
      }
    case "session.fallback":
      return `[${t}] ↘ Fallback to tier ${ev.tier}: ${ev.from.harness}/${ev.from.model} -> ${ev.to.harness}/${ev.to.model} (${ev.reason})`;
    case "error":
      return `[${t}] ✗ Error: ${ev.error}`;
    case "permission.requested":
      return `[${t}] ? Permission requested: ${ev.tool || ev.description || ""}`;
    default:
      return `[${t}] ${ev.type} ${JSON.stringify(ev).slice(0, 200)}`;
  }
}

export function registerLogsCommand(program: Command): void {
  program
    .command("logs")
    .description("Show normalized session logs (human, JSON, or raw)")
    .argument("<id>", "session id (prefix allowed, e.g. a83f)")
    .option("--follow", "follow logs in real time (Ctrl+C to detach, session keeps running)")
    .option("--json", "output JSON array of normalized events (NDJSON with --follow)")
    .option("--raw", "output raw harness payloads (debug)")
    .action(async (id: string, opts: any) => {
      const client = new IpcClient();
      try { await client.ensureDaemonStarted(); } catch {}
      let result: any;
      try {
        result = await client.request("session.logs", { id, follow: !!opts.follow, json: !!opts.json, raw: !!opts.raw });
      } catch (e) {
        console.error(e instanceof Error ? e.message : String(e));
        process.exit(1);
      }

      const events = result.events || [];

      if (opts.json) {
        if (!opts.follow) {
          console.log(JSON.stringify(events, null, 2));
          return;
        }
        // Follow mode streams NDJSON: one event per line, history first, so
        // the whole stdout stays parseable line by line.
        for (const ev of events) console.log(JSON.stringify(ev));
      } else if (opts.raw) {
        for (const ev of events) {
          console.log(JSON.stringify(ev.raw || ev, null, 2));
        }
        if (!opts.follow) return;
      } else {
        for (const ev of events) {
          if (ev.type === "text.delta") {
            // For logs non-follow, show deltas as they are but maybe skip to avoid spam?
            // We'll show them
            process.stdout.write(ev.delta);
          } else {
            console.log(formatEvent(ev));
          }
        }
        if (!opts.follow) {
          // If terminal not reached and follow not requested, just exit
          return;
        }
      }

      if (!opts.follow) return;

      // Human banners go to stderr in --json so stdout carries only NDJSON.
      const banner = (line: string) => {
        if (opts.json) console.error(line);
        else console.log(line);
      };

      // Follow mode: subscribe
      banner(`\n— following ${id} (Ctrl+C to exit) —\n`);

      let off = () => {};
      let followDone = false;
      let settling: Promise<void> | null = null;
      const onEvent = (ev: any) => {
        if (opts.json) {
          console.log(JSON.stringify(ev));
        } else if (opts.raw) {
          console.log(JSON.stringify(ev.raw || ev, null, 2));
        } else {
          if (ev.type === "text.delta") process.stdout.write(ev.delta);
          else console.log(formatEvent(ev));
        }
        if (ev.type === "session.completed" || ev.type === "session.failed") {
          void finishIfTerminal(ev);
        }
      };

      const finish = (session: { status?: string; failure?: any }, label: string): void => {
        if (followDone) return;
        followDone = true;
        banner(label);
        off();
        process.exit(exitCodeForOutcome(session));
      };

      // A terminal frame is not the end while the daemon is still switching
      // tiers: it persists the intermediate USAGE_LIMIT failure with the row
      // left working and starts the next tier. Only a terminal row ends the
      // follow, and its outcome sets the exit code (same mapping as run/wait).
      const finishIfTerminal = (ev?: any): Promise<void> => {
        if (followDone) return Promise.resolve();
        settling ??= (async () => {
          try {
            const info: any = await client.request("session.get", { id });
            const { status, failure } = info.session;
            if (!isTerminalStatus(status)) return;
            finish({ status, failure }, `\n— session ${status} —`);
          } catch {
            // Store unreachable: the terminal frame is all we have.
            if (!ev) return;
            const outcome = ev.type === "session.failed"
              ? { status: "failed", failure: ev.failure }
              : { status: "completed" };
            finish(outcome, `\n— session ${outcome.status} —`);
          } finally {
            settling = null;
          }
        })();
        return settling;
      };

      // The stream ending (done frame or socket close) is not an outcome by
      // itself: read the row, and keep polling below if it is still active.
      off = client.subscribe(id, onEvent, () => {
        if (!followDone) banner("\n— stream ended —");
        void finishIfTerminal();
      }, (err) => {
        console.error(`Subscribe error: ${err.message}`);
        process.exit(1);
      });


      process.on("SIGINT", () => {
        banner("\nDetached.");
        off();
        process.exit(0);
      });

      // Also poll status as fallback
      const poll = async () => {
        while (!followDone) {
          await new Promise((r) => setTimeout(r, 2000));
          if (followDone) return;
          try {
            const info: any = await client.request("session.get", { id });
            const { status, failure } = info.session;
            if (isTerminalStatus(status)) finish({ status, failure }, `\nSession ${status}`);
          } catch {}
        }
      };
      poll();
    });
}
