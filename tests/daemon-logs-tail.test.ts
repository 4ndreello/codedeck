import { describe, expect, it } from "vitest";
import { createEvent } from "../src/core/events.js";
import { Daemon } from "../src/daemon/daemon.js";
import {
  fakeSocket,
  makeDaemonTestContext,
  registerDaemonTestHooks,
  seed,
  seam,
} from "./helpers/daemon-seam.js";

let daemon: Daemon | undefined;
const testContext = makeDaemonTestContext("daemon-logs-tail-");
registerDaemonTestHooks(testContext, () => daemon, () => { daemon = undefined; });

describe("session.logs on a long session", () => {
  it.each([false, true])("returns the newest 1000 events, ending at the terminal frame (follow=%s)", async (follow) => {
    daemon = new Daemon();
    const id = "long000000000001";
    seed(daemon, id, "completed");
    const events = seam(daemon).events;
    for (let i = 1; i <= 1004; i++) {
      events.append(id, createEvent({ type: "message", sessionId: id, role: "assistant", content: `msg-${i}` }));
    }
    events.append(id, createEvent({ type: "session.completed", sessionId: id, reason: "completed" }));

    const { writes, socket } = fakeSocket();
    await seam(daemon).handleRequest(
      { id: testContext.nextRequestId("logs"), method: "session.logs", params: { id, follow } },
      socket,
    );
    const response = JSON.parse(writes[0]) as { result: { events: Array<{ type: string; content?: string }> } };
    const got = response.result.events;

    expect(got).toHaveLength(1000);
    expect(got[0].content).toBe("msg-6");
    expect(got[998].content).toBe("msg-1004");
    expect(got[999].type).toBe("session.completed");
  });
});
