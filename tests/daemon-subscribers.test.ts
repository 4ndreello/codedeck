import { EventEmitter } from "node:events";
import type net from "node:net";
import { describe, expect, it } from "vitest";
import { Daemon } from "../src/daemon/daemon.js";
import { makeDaemonTestContext, registerDaemonTestHooks } from "./helpers/daemon-seam.js";

let daemon: Daemon | undefined;
const testContext = makeDaemonTestContext("daemon-subscribers-");
registerDaemonTestHooks(testContext, () => daemon, () => { daemon = undefined; });

interface SubscriberSeam {
  subscribers: Map<string, Set<net.Socket>>;
  addSubscriber(sessionId: string, socket: net.Socket): void;
}

function fakeSubscriber(): net.Socket & EventEmitter {
  return new EventEmitter() as unknown as net.Socket & EventEmitter;
}

describe("daemon subscribers", () => {
  it("drops a session's subscriber set when its last socket goes", () => {
    daemon = new Daemon();
    const d = daemon as unknown as SubscriberSeam;
    const a = fakeSubscriber();
    const b = fakeSubscriber();
    d.addSubscriber("s1", a);
    d.addSubscriber("s1", b);

    a.emit("close");
    expect(d.subscribers.get("s1")?.size).toBe(1);

    b.emit("error", new Error("reset"));
    b.emit("close");
    expect(d.subscribers.has("s1")).toBe(false);
  });
});
