import { describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import type { RequestMethod } from "../src/daemon/protocol.js";
import {
  fakeSocket,
  makeDaemonTestContext,
  registerDaemonTestHooks,
  seam,
} from "./helpers/daemon-seam.js";

let daemon: Daemon | undefined;
const testContext = makeDaemonTestContext("board-daemon-");
registerDaemonTestHooks(testContext, () => daemon, () => { daemon = undefined; });

async function request(method: RequestMethod, params: unknown = {}): Promise<Record<string, any>> {
  const { writes, socket } = fakeSocket();
  await seam(daemon!).handleRequest(
    { id: testContext.nextRequestId("board"), method, params },
    socket,
  );
  return JSON.parse(writes[0]);
}

describe("board daemon methods", () => {
  it("adds a card and lists it back through the daemon", async () => {
    daemon = new Daemon();

    const added = await request("board.add", {
      project: "/repo",
      title: "  Login flow ",
      author: "human",
    });
    expect(added.result.card).toMatchObject({
      id: 1,
      project: "/repo",
      title: "Login flow",
      stage: "backlog",
      column: "backlog",
      attention: false,
      sessions: [],
    });

    const listed = await request("board.list", { project: "/repo" });
    expect(listed.result.cards).toEqual([added.result.card]);

    const log = await request("board.log", { cardId: 1 });
    expect(log.result.log).toHaveLength(1);
    expect(log.result.log[0]).toMatchObject({ type: "created", author: "human" });
  });

  it("answers an unknown board method with the daemon's unknown-method error", async () => {
    daemon = new Daemon();

    const response = await request("board.nonsense" as RequestMethod, {});

    expect(response.error).toEqual({
      code: "UNKNOWN_METHOD",
      message: "Unknown method board.nonsense",
    });
  });
});
