import { afterEach, beforeEach, expect, it } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { AgentEvent } from "../src/core/events.js";
import { seam, seed } from "./helpers/daemon-seam.js";
import { completedEvent, makeFakeDriver, registerDrivers, tierEnvironment } from "./helpers/tier-daemon.js";

let env: ReturnType<typeof tierEnvironment>;
let daemon: Daemon;

beforeEach(() => {
  env = tierEnvironment("daemon-native-id");
  daemon = new Daemon();
});
afterEach(() => {
  try { seam(daemon).db.close(); } catch {}
  env.cleanup();
});

// opencode takes longer than the start waits for the id (2 s) to say anything.
it("records the native id of a harness that only gives it with its first event", async () => {
  const oc = makeFakeDriver("opencode", { nativeIdForStart: () => "" });
  registerDrivers(oc);
  seed(daemon, "s1", "working", { agent: "opencode", cwd: env.workDir });
  const seen: Array<string | undefined> = [];
  const events = (async function* (): AsyncIterable<AgentEvent> {
    oc.handles.get("s1")!.nativeSessionId = "ses_late";
    yield { type: "message", sessionId: "s1", timestamp: new Date().toISOString(), role: "assistant", content: "hi", sourceKey: "log:1:0" } as AgentEvent;
    seen.push(seam(daemon).sessions.get("s1")?.nativeSessionId);
    yield completedEvent("s1");
  })();
  const session = await oc.driver.start({ sessionId: "s1", prompt: "x", cwd: env.workDir });
  oc.driver.events = () => events;
  await (seam(daemon) as unknown as { attachDriverEvents(...args: unknown[]): Promise<void> }).attachDriverEvents("s1", oc.driver, session);
  expect(seen).toEqual(["ses_late"]);
  expect(seam(daemon).sessions.get("s1")).toMatchObject({ status: "completed", nativeSessionId: "ses_late" });
});
