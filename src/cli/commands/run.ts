import type { Command } from "commander";
import path from "node:path";
import { IpcClient } from "../../daemon/ipc.js";
import { loadConfig, resolveDefaultSandbox, resolveModel, resolveRoleBinding, type CodedeckConfig } from "../../config/config.js";
import { CODEX_SANDBOXES, parseEffort, parseSandbox, REASONING_EFFORTS } from "../../core/driver.js";
import type { ReasoningEffort } from "../../core/driver.js";
import { exitCodeForOutcome, type FailureInfo } from "../../core/errors.js";
import type { AgentEvent } from "../../core/events.js";
import { formatRetryAt, isTerminalStatus, normalizeAgentId, shortSessionId, type AgentId, type Session } from "../../core/session.js";
import { findCatalogModel, findClosestModel, loadDiskModelsCache, modelNames, resolveModelEffort } from "../../core/models.js";
import { parseRole, resolvePluginDir, resolveRolePrompt, ROLES } from "../../core/roles.js";
import { getCliInvocation, getCliName } from "../cli-name.js";
import { LOST_CONTACT_GRACE_MS } from "./logs.js";

export function runIdFromEnvironment(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.CODEDECK_RUN_ID || null;
}

/**
 * The session dispatching this run. A worker's harness carries its own id in
 * CODEDECK_SESSION_ID, so a reviewer a worker starts hangs off that worker.
 * An `open` session is the run root and its id is CODEDECK_RUN_ID.
 */
export function parentIdFromEnvironment(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.CODEDECK_SESSION_ID || env.CODEDECK_RUN_ID || null;
}

/** `run --card` takes a positive integer, checked before any request. */
export function parseCardOption(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  const value = String(raw).trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid --card "${String(raw)}": expected a positive integer card id.`);
  }
  const cardId = Number(value);
  if (!Number.isSafeInteger(cardId) || cardId <= 0) {
    throw new Error(`Invalid --card "${String(raw)}": expected a positive integer card id.`);
  }
  return cardId;
}

export function registerRunCommand(program: Command): void {
  program
    .command("run")
    .description("Start a new agent session (creates a CodeDeck session, not a raw harness call)")
    .argument("<prompt>", "prompt for the agent (e.g. \"implement authentication\")")
    .option("--agent <agent>", "agent to use: claude | codex | opencode | omp | antigravity | grok (ignored for a role with a binding; default: claude or config.defaultAgent)")
    .option("--model <model>", "model to use (e.g. claude-opus-5, gpt-5; ignored for a role with a binding)")
    .option("--effort <level>", `reasoning effort: ${REASONING_EFFORTS.join(" | ")} (required unless the role binds one; optional on opencode and on models that take none)`)
    .option("--role <role>", `prefix the prompt with a CodeDeck role: ${ROLES.join(" | ")} (3-letter prefixes accepted)`)
    .option("--fast", "use the priority service tier (1.5x speed) — codex and omp only")
    .option("--sandbox <mode>", `codex sandbox: ${CODEX_SANDBOXES.join(" | ")} (default: workspace-write)`)
    .option("--dangerously-bypass-approvals-and-sandbox", "codex: bypass sandbox and approvals (sets sandbox to danger-full-access)")
    .option("--name <name>", "human-readable session name (slug for branch)")
    .option("--card <id>", "board card this session works on (positive integer)")
    .option("--cwd <cwd>", "working directory (default: current directory)")
    .option("--worktree", "create isolated git worktree at ~/.codedeck/worktrees/<hash>/<id>")
    .option("--no-worktree", "do not create worktree, run in current directory")
    .option("--bg, --detach", "run in background: print session id and exit")
    .option("--json", "output JSON instead of human-readable text")
    .addHelpText("after", `
Examples:
  $ ${getCliInvocation()} run "implement authentication" --agent claude
  $ ${getCliInvocation()} run "fix the tests" --agent codex --model gpt-5 --bg
  $ ${getCliInvocation()} run "refactor" --agent codex --model gpt-5.6-luna --effort max --fast
  $ ${getCliInvocation()} run "refactor module" --agent opencode --worktree --name refactor
  $ ${getCliInvocation()} run "investigate bug" --agent omp --cwd ./my-project --json
  $ ${getCliInvocation()} run "summarize this module" --agent grok --effort high
Power: a poweroff/reboot marks running sessions interrupted (exit 3).
Resume with: ${getCliName()} send <id> "continue"
`)
    .action(async (prompt: string, opts: any) => {
      const cwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd();
      let cardId: number | undefined;
      try {
        cardId = parseCardOption(opts.card);
      } catch (e) {
        console.error(`[CARD_NOT_FOUND] ${e instanceof Error ? e.message : String(e)}`);
        process.exit(3); // usage error — infra class
      }
      const { slugify } = await import("../../git/worktree.js");
      const sessionName = opts.name ?? slugify(prompt);
      const cfg: CodedeckConfig = loadConfig();
      // A bound role owns both halves. The worker dispatches the role and the
      // role decides the harness and model; --agent/--model cannot override a
      // bound role. They used to, which let every worker force the run onto its
      // own harness and silently discard the role's configured choice. Without a
      // binding (no role, or a role nobody bound) the flags still choose.
      const binding = resolveRoleBinding(parseRole(opts.role), cfg);
      let agent: AgentId;
      let model: string | undefined;
      if (binding) {
        agent = binding.harness;
        model = binding.model;
        if (opts.agent && opts.agent !== binding.harness) {
          console.error(
            `Warning: --agent ${opts.agent} ignored; role "${opts.role}" is bound to ${binding.harness}. Change it with ${getCliName()} setup.`,
          );
        }
        if (opts.model && opts.model !== binding.model) {
          console.error(
            `Warning: --model ${opts.model} ignored; role "${opts.role}" is bound to ${binding.model} on ${binding.harness}.`,
          );
        }
      } else {
        const resolvedAgent = opts.agent ? normalizeAgentId(opts.agent) ?? opts.agent : undefined;
        agent = (resolvedAgent || cfg.defaultAgent || "claude") as AgentId;
        model = resolveModel(agent, opts.model, cfg);
        if (parseRole(opts.role)) {
          console.error(
            `Warning: role "${opts.role}" is not bound; using ${agent}${model ? ` / ${model}` : ""} fallback. Change it with ${getCliName()} setup.`,
          );
        }
      }

      // `open` hands the role to Claude as `--agent`, which no other harness
      // has. Here it becomes a prompt prefix instead, so a codex or opencode
      // worker gets the same contract through the only channel it shares.
      // v1 boundary: `run --role orchestrator` does not get native tool scoping.
      let rolePrompt: string;
      try {
        rolePrompt = resolveRolePrompt(resolvePluginDir(), opts.role, prompt);
      } catch (e) {
        console.error(e instanceof Error ? e.message : String(e));
        process.exit(3); // usage error — infra class
      }

      // Validate here so a typo fails before a session row is created; codex
      // would otherwise reject it at spawn time, leaving a dead session behind.
      // --effort wins, then the role's own binding. No global fallback: a run
      // without either fails loud, unless the catalog says the model takes no
      // effort or the harness is opencode, which then picks its own.
      let effort: ReasoningEffort | undefined;
      if (opts.effort) {
        try {
          effort = parseEffort(opts.effort);
        } catch (e) {
          console.error(e instanceof Error ? e.message : String(e));
          process.exit(3); // usage error — infra class
        }
      } else {
        effort = binding?.effort;
      }
      // Fit the pair to the catalog before the session row exists, so the row
      // stores the level the harness actually gets: an effort alias becomes
      // its base id and level, an unlisted level is clamped, and a model that
      // takes no effort gets none.
      const catalogEntry = model ? findCatalogModel(loadDiskModelsCache(), agent, model) : undefined;
      if (model) {
        const fitted = resolveModelEffort(catalogEntry, model, effort);
        if (fitted.warning) console.error(fitted.warning);
        model = fitted.model;
        effort = fitted.effort;
      }
      const takesNoEffort = catalogEntry?.reasoningEfforts?.length === 0;
      if (effort === undefined && agent !== "opencode" && !takesNoEffort) {
        console.error(`No effort bound to this run. Run ${getCliName()} setup to bind one or pass --effort (${REASONING_EFFORTS.join(" | ")}).`);
        process.exit(3); // usage error — infra class
      }
      // Opencode takes effort as the model variant; a model that already names
      // one keeps it, and the effort is dropped rather than stored as a lie.
      // Loaded only for opencode: a static import put the driver on every CLI start.
      const opencode = agent === "opencode" ? await import("../../drivers/opencode/driver.js") : undefined;
      if (opencode && effort !== undefined && model && opencode.withOpencodeVariant(model, effort).dropped) {
        console.error(`Warning: model "${model}" already names a variant; ignoring effort "${effort}".`);
        effort = undefined;
      }

      let sandbox;
      if (opts.sandbox) {
        try {
          sandbox = parseSandbox(opts.sandbox);
        } catch (e) {
          console.error(e instanceof Error ? e.message : String(e));
          process.exit(3);
        }
      } else {
        sandbox = resolveDefaultSandbox(cfg);
      }
      // --dangerously-bypass-approvals-and-sandbox is sugar for
      // --sandbox danger-full-access plus bypass flag; keep it codex-only.
      const dangerouslyBypass = !!opts.dangerouslyBypassApprovalsAndSandbox;
      if (dangerouslyBypass && !sandbox) sandbox = "danger-full-access" as const;
      if (dangerouslyBypass && sandbox && sandbox !== "danger-full-access") {
        console.error('Warning: --dangerously-bypass-approvals-and-sandbox implies --sandbox danger-full-access; overriding sandbox to danger-full-access.');
        sandbox = "danger-full-access" as const;
      }

      // Claude exposes no service-tier flag, so --fast cannot be honoured there.
      // Warn and clear it so the persisted session does not claim a priority
      // tier that was never applied — the driver ignores it anyway.
      const effectiveFast = agent !== "claude" && !!opts.fast;
      if (opts.fast && agent === "claude") {
        console.error("Warning: --fast has no effect on claude (no service tier flag); continuing without it.");
      }

      const effectiveSandbox = agent === "codex" ? sandbox : undefined;
      if (opts.sandbox && sandbox && agent !== "codex") {
        console.error(`Warning: --sandbox has no effect on ${agent} (only codex supports -s); continuing without it.`);
      }
      if (dangerouslyBypass && agent !== "codex") {
        console.error(`Warning: --dangerously-bypass-approvals-and-sandbox has no effect on ${agent} (only codex); continuing without it.`);
      }

      if (model) {
        const cached = loadDiskModelsCache();
        if (cached && Array.isArray(cached)) {
          const harnessData = cached.find((h) => h.agent === agent);
          if (harnessData && harnessData.providers.length > 0) {
            const knownIds = modelNames(harnessData);
            if (!knownIds.includes(model)) {
              const suggestion = findClosestModel(model, knownIds);
              if (suggestion) {
                console.error(
                  `Warning: Model "${model}" is not recognized for agent "${agent}". Did you mean "${suggestion}"? Continuing anyway...`,
                );
              } else {
                console.error(
                  `Warning: Model "${model}" is not in known catalog for agent "${agent}". Continuing anyway...`,
                );
              }
            }
          }
        }
      }

      const client = new IpcClient();
      try {
        await client.ensureDaemonStarted();
      } catch (e) {
        console.error(`Failed to start daemon: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(3); // infra: daemon unavailable
      }

      const background = !!opts.detach;
      // Pass the effective answer explicitly so the daemon receives the
      // configured binding and defaults.
      const params: any = {
        prompt: rolePrompt,
        rawPrompt: prompt,
        runId: runIdFromEnvironment(),
        parentId: parentIdFromEnvironment(),
        role: parseRole(opts.role),
        agent,
        model,
        effort,
        fast: effectiveFast,
        sandbox: effectiveSandbox,
        dangerouslyBypassApprovalsAndSandbox: agent === "codex" ? dangerouslyBypass : undefined,
        name: sessionName,
        cwd,
        worktree: opts.worktree ?? (cfg.worktree === true ? true : undefined),
        noWorktree: opts.noWorktree ?? (opts.worktree === undefined && cfg.worktree === false ? true : undefined),
        detach: background,
      };
      if (cardId !== undefined) params.cardId = cardId;

      let result: any;
      try {
        result = await client.request("session.create", params);
      } catch (e) {
        // The daemon's error code carries the reason (CARD_NOT_FOUND,
        // CARD_ARCHIVED, ...); without it the line cannot be acted on.
        const code = e && typeof e === "object" && typeof (e as { code?: unknown }).code === "string"
          ? ` [${(e as { code: string }).code}]`
          : "";
        console.error(`Failed to create session${code}: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(3); // infra: daemon rejected session creation
      }

      if (Array.isArray(result.skippedTiers)) {
        for (const skipped of result.skippedTiers) {
          console.error(
            `Skipped ${skipped.harness}${skipped.model ? ` / ${skipped.model}` : ""} (cooldown until ${skipped.until}).`,
          );
        }
      }

      const session = result.session;
      const displayId = shortSessionId(session.id);
      if (opts.json) {
        // Session object only in background mode, where it is the entire output.
        // Blocking --json keeps stdout a pure NDJSON event stream; every
        // event carries sessionId, so follow-ups never need the bare row.
        if (background) console.log(JSON.stringify(session));
      } else {
        console.log(`Session ${displayId} created (${session.agent})`);
        if (session.worktree) console.log(`Worktree: ${session.worktree} Branch: ${session.branch}`);
      }

      if (background) {
        // Just show id and exit
        if (!opts.json) console.log(`\nUse: ${getCliInvocation()} logs ${displayId} --follow`);
        process.exit(0);
      }

      // ---- follow ---------------------------------------------------------
      // Agent contract: `--json` emits one NDJSON event per line on stdout and
      // NOTHING else touches stdout; human mode streams the pretty renderer.
      // Exit codes: 0 completed/stopped · 1 task failed · 2 harness crashed
      // (retryable) · 3 infra/usage — see exitCodeForOutcome in core/errors.
      if (!opts.json) console.log(`\nFollowing logs for ${displayId} (Ctrl+C to detach)...\n`);

      let followDone = false;
      let outcome: { status: string; failure?: FailureInfo } | null = null;
      let settlePromise: Promise<boolean> | null = null;
      let unsubscribe = () => {};
      // Waiting out a usage limit can take hours, and a daemon restart in the
      // middle does not end it: only then is losing the daemon not the end.
      let waitingOnLimit = false;
      let streamEnded = false;
      let lostSince: number | undefined;

      const renderEvent = (ev: AgentEvent) => {
        if (opts.json) {
          console.log(JSON.stringify(ev));
        } else if (ev.type === "message") {
          console.log(`[${ev.role || "assistant"}] ${ev.content}`);
        } else if (ev.type === "text.delta") {
          process.stdout.write(ev.delta);
        } else if (ev.type === "tool.started") {
          console.log(`\n→ tool: ${ev.tool.name} ${ev.tool.input ? JSON.stringify(ev.tool.input).slice(0, 200) : ""}`);
        } else if (ev.type === "tool.completed") {
          console.log(`✓ tool: ${ev.tool.name} ${ev.tool.success === false ? "failed" : "completed"}`);
        } else if (ev.type === "session.completed") {
          console.log(`\n✓ Session ${displayId} completed`);
        } else if (ev.type === "session.failed") {
          const tag = ev.failure ? ` [${ev.failure.blame}${ev.failure.retryable ? ", retryable" : ""}]` : "";
          console.log(`\n✗ Session ${displayId} failed${tag}: ${ev.error}`);
        } else if (ev.type === "session.waiting") {
          console.log(`\n⏸ Session ${displayId} hit its usage limit, retrying at ${formatRetryAt(ev.until)} (attempt ${ev.attempt})`);
        } else if (ev.type === "error") {
          console.log(`\n! Error: ${ev.error}`);
        }
        if (ev.type === "session.completed") {
          outcome = { status: "completed" };
        } else if (ev.type === "session.failed") {
          outcome = { status: "failed", failure: ev.failure };
        }
        if (ev.type === "session.waiting") waitingOnLimit = true;
        else if (ev.type === "turn.started") waitingOnLimit = false;
      };

      // A terminal frame is only the end of the follow when the store says the
      // session is over. The daemon persists the intermediate USAGE_LIMIT
      // failure while the row stays working and the next tier starts; exiting
      // on that frame would drop a fallback that is still running.
      const finishIfTerminal = (): Promise<boolean> => {
        if (followDone) return Promise.resolve(true);
        if (!settlePromise) {
          settlePromise = (async () => {
            try {
              const info = await client.request<{ session: Session }>("session.get", { id: session.id });
              if (!isTerminalStatus(info.session.status)) return false;
              followDone = true;
              unsubscribe();
              process.exit(exitCodeForOutcome({ status: info.session.status, failure: info.session.failure }));
              return true;
            } catch {
              if (waitingOnLimit) return false;
              // Store AND stream both lost: the terminal frame is all we have.
              followDone = true;
              unsubscribe();
              process.exit(exitCodeForOutcome(outcome ?? { status: "failed" }));
              return true;
            } finally {
              settlePromise = null;
            }
          })();
        }
        return settlePromise;
      };

      const onEvent = (ev: AgentEvent) => {
        renderEvent(ev);
        if (ev.type === "session.completed" || ev.type === "session.failed") {
          void finishIfTerminal();
        }
      };

      // The done frame and the socket close both report the end of a stream;
      // the generation drops a late one from a stream already replaced.
      let streamGen = 0;
      const openStream = () => {
        const gen = ++streamGen;
        streamEnded = false;
        unsubscribe = client.subscribe(session.id, onEvent, () => {
          if (gen !== streamGen) return;
          streamEnded = true;
          if (!followDone && !opts.json) console.log(`\n— log stream ended —`);
          void finishIfTerminal();
        }, (err) => {
          console.error(`Subscribe error: ${err.message}`);
        });
      };
      openStream();

      // Also fetch initial logs that may have been missed before subscribe.
      // The reply carries the row the events were read with: a replayed
      // USAGE_LIMIT failure is intermediate when that row is still active.
      try {
        const logs = await client.request<{ session?: Session; events?: AgentEvent[] }>("session.logs", { id: session.id });
        const replayed = logs.events || [];
        for (const ev of replayed) renderEvent(ev);
        const sawTerminal = replayed.some((ev) => ev.type === "session.completed" || ev.type === "session.failed");
        if (sawTerminal) {
          if (logs.session && isTerminalStatus(logs.session.status)) {
            followDone = true;
            unsubscribe();
            process.exit(exitCodeForOutcome({ status: logs.session.status, failure: logs.session.failure }));
          } else if (logs.session === undefined) {
            await finishIfTerminal();
          }
          // A non-terminal row means the daemon is switching tiers: keep following.
        }
      } catch {}

      // Handle Ctrl+C: detach but keep session running
      process.on("SIGINT", () => {
        if (!opts.json) {
          console.log(`\nDetached from ${displayId}. Session continues in background.`);
          console.log(`Run: ${getCliInvocation()} logs ${displayId} --follow  to reattach`);
          console.log(`     ${getCliInvocation()} stop ${displayId}     to stop`);
        }
        unsubscribe();
        process.exit(0);
      });

      // Poll status until terminal if subscribe fails
      const poll = async () => {
        while (!followDone) {
          const { promise: tick, resolve: woke } = Promise.withResolvers<void>();
          setTimeout(woke, 2000);
          await tick;
          try {
            const info = await client.request<{ session: Session }>("session.get", { id: session.id });
            const status = info.session.status;
            if (isTerminalStatus(status)) {
              if (!opts.json) console.log(`\nSession ${displayId} is ${status}`);
              unsubscribe();
              process.exit(exitCodeForOutcome({ status, failure: info.session.failure }));
            }
            lostSince = undefined;
            if (streamEnded && waitingOnLimit) {
              if (!opts.json) console.log(`\n— log stream resumed —`);
              unsubscribe();
              openStream();
            }
          } catch {
            if (!waitingOnLimit || !streamEnded) continue;
            lostSince ??= Date.now();
            if (Date.now() - lostSince < LOST_CONTACT_GRACE_MS) continue;
            followDone = true;
            console.error(`Lost contact with the daemon; ${displayId} goes on when it is back.`);
            process.exit(3);
          }
        }
      };
      poll();
    });
}
