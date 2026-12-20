import { describe, expect, it } from "vitest";
import { CONSOLE_CLIENT_JS, poll, type PollEnvironment } from "../src/web/console-client.js";

function environment() {
  const timers: { fn: () => void; ms: number }[] = [];
  const listeners: (() => void)[] = [];
  const env = {
    timers,
    document: { hidden: false, addEventListener: (_type: string, listener: () => void) => { listeners.push(listener); } },
    setTimeout: (fn: () => void, ms: number) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimeout: (timer: unknown) => { const index = timers.indexOf(timer as never); if (index >= 0) timers.splice(index, 1); },
    fire: () => { const timer = timers.shift()!; timer.fn(); },
    show: (hidden: boolean) => { env.document.hidden = hidden; listeners.forEach((listener) => listener()); },
  };
  return env satisfies PollEnvironment & Record<string, unknown>;
}

const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

describe("poll", () => {
  it("runs at once and waits a full period after each run settles", async () => {
    const env = environment();
    let runs = 0;
    poll(() => { runs += 1; }, 2000, env);
    await settle();
    expect(runs).toBe(1);
    expect(env.timers.map((timer) => timer.ms)).toEqual([2000]);
    env.fire();
    await settle();
    expect(runs).toBe(2);
    expect(env.timers).toHaveLength(1);
  });

  it("never stacks a second run behind a slow one", async () => {
    const env = environment();
    let release: () => void = () => {};
    let runs = 0;
    const poller = poll(() => { runs += 1; return new Promise<void>((resolve) => { release = resolve; }); }, 2000, env);
    await settle();
    // No timer while the first run is in flight, and an explicit call joins it.
    expect(env.timers).toEqual([]);
    void poller.now();
    await settle();
    expect(runs).toBe(1);
    release();
    await settle();
    expect(env.timers).toHaveLength(1);
  });

  it("keeps polling after a failed run", async () => {
    const env = environment();
    let runs = 0;
    poll(() => { runs += 1; throw new Error("offline"); }, 2000, env);
    await settle();
    env.fire();
    await settle();
    expect(runs).toBe(2);
    expect(env.timers).toHaveLength(1);
  });

  it("stops while the tab is hidden and runs at once when it is shown", async () => {
    const env = environment();
    let runs = 0;
    poll(() => { runs += 1; }, 2000, env);
    await settle();
    env.show(true);
    env.fire();
    await settle();
    expect(runs).toBe(1);
    expect(env.timers).toEqual([]);
    env.show(false);
    await settle();
    expect(runs).toBe(2);
    expect(env.timers).toHaveLength(1);
  });

  it("waits one period first when asked, and stops for good", async () => {
    const env = environment();
    let runs = 0;
    const poller = poll(() => { runs += 1; }, 30_000, env, true);
    await settle();
    expect(runs).toBe(0);
    expect(env.timers.map((timer) => timer.ms)).toEqual([30_000]);
    poller.stop();
    expect(env.timers).toEqual([]);
    env.show(false);
    await settle();
    expect(runs).toBe(0);
  });

  it("ships in the console client script", () => {
    expect(CONSOLE_CLIENT_JS).toContain("function poll(");
  });
});
