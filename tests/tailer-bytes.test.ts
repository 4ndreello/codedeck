import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import { FileTailer } from "../src/drivers/tailer.js";
import { sleep } from "../src/utils/process.js";
import { destroyTailer, setupTailer, type TailerHarness } from "./helpers/tailer-harness.js";

let t: TailerHarness | undefined;
let extra: FileTailer | undefined;

afterEach(() => {
  extra?.stop();
  extra = undefined;
  destroyTailer(t?.dir, t?.tailer);
});

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await sleep(10);
}

describe("FileTailer byte-based lines", () => {
  it("decodes a multibyte character split across two reads", async () => {
    const { lines, file, tailer } = (t = setupTailer("tailer-bytes-"));
    const word = Buffer.from("café\n", "utf8"); // é = 0xc3 0xa9
    tailer.start();
    fs.writeFileSync(file, word.subarray(0, 4)); // "caf" + 0xc3
    await sleep(80);
    fs.appendFileSync(file, word.subarray(4)); // 0xa9 + "\n"
    await waitFor(() => lines.length === 1, 1000);
    expect(lines).toEqual(["café"]);
    expect(tailer.consumedOffset).toBe(word.length);
  });

  it("keeps byte offsets exact when a line holds invalid UTF-8", async () => {
    const { file } = (t = setupTailer("tailer-bytes-"));
    const first = Buffer.concat([Buffer.from("bad: "), Buffer.from([0xff, 0xfe, 0xff]), Buffer.from(" bytes\n")]);
    const second = Buffer.from("next line\n");
    fs.writeFileSync(file, Buffer.concat([first, second]));
    const offsets: number[] = [];
    const seen: string[] = [];
    t.tailer = new FileTailer(file, {
      pollMs: 20,
      onLine: (line, offset) => {
        seen.push(line);
        offsets.push(offset);
      },
    });
    t.tailer.start();
    await waitFor(() => offsets.length === 2, 1000);
    expect(offsets).toEqual([first.length, first.length + second.length]);
    expect(seen[0]).toBe("bad: \ufffd\ufffd\ufffd bytes");
    expect(t.tailer.consumedOffset).toBe(first.length + second.length);

    // A restart at the persisted offset of the first line resumes exactly on
    // the second line, not in the middle of it.
    const resumed: string[] = [];
    extra = new FileTailer(file, { startOffset: offsets[0], pollMs: 20, onLine: (line) => resumed.push(line) });
    extra.start();
    await waitFor(() => resumed.length === 1, 1000);
    expect(resumed).toEqual(["next line"]);
  });

  it("delivers a large single line promptly and whole", async () => {
    const { lines, file, tailer } = (t = setupTailer("tailer-bytes-"));
    const big = "x".repeat(8 * 1024 * 1024);
    fs.writeFileSync(file, `${big}\n{"type":"result"}\n`);
    const started = Date.now();
    tailer.start();
    await waitFor(() => lines.length === 2, 3000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.length).toBe(big.length);
    expect(lines[1]).toBe('{"type":"result"}');
    expect(tailer.consumedOffset).toBe(big.length + 1 + 18);
  });

  it("catches up a multi-megabyte backlog without waiting for poll ticks", async () => {
    const { file } = (t = setupTailer("tailer-bytes-"));
    const line = "y".repeat(99);
    const count = 30_000; // ~3 MB
    fs.writeFileSync(file, `${line}\n`.repeat(count));
    const lines: string[] = [];
    // Default poll interval, as SessionRuntime uses it.
    const tailer = (t.tailer = new FileTailer(file, { onLine: (l) => lines.push(l) }));
    const started = Date.now();
    tailer.start();
    await waitFor(() => lines.length === count, 3000);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(lines).toHaveLength(count);
    expect(tailer.consumedOffset).toBe(count * 100);
  });

  it("flush reads past a huge line to the terminal line after it", async () => {
    const { lines, file, tailer } = (t = setupTailer("tailer-bytes-"));
    tailer.start();
    await sleep(30);
    const huge = "z".repeat(32 * 1024 * 1024);
    fs.writeFileSync(file, `${huge}\n{"type":"result"}`);
    tailer.flush();
    expect(lines).toHaveLength(2);
    expect(lines[0]!.length).toBe(huge.length);
    expect(lines[1]).toBe('{"type":"result"}');
    expect(tailer.consumedOffset).toBe(huge.length + 1 + 17);
  });

  it("drainForShutdown reads a huge backlog but drops the trailing partial", async () => {
    const { lines, file, tailer } = (t = setupTailer("tailer-bytes-"));
    tailer.start();
    await sleep(30);
    const huge = "w".repeat(16 * 1024 * 1024);
    fs.writeFileSync(file, `${huge}\ndone\nhalf`);
    tailer.drainForShutdown();
    expect(lines.map((l) => l.length)).toEqual([huge.length, 4]);
    expect(tailer.consumedOffset).toBe(huge.length + 1 + 5);
  });

  it("delivers nothing after onLine stops it mid-chunk", async () => {
    const { file } = (t = setupTailer("tailer-bytes-"));
    // All 1000 lines sit in one read chunk, so a stop at line 3 must cut the
    // loop over that chunk, not only the next read.
    fs.writeFileSync(file, "line\n".repeat(1000) + "tail");
    const seen: string[] = [];
    const tailer = (t.tailer = new FileTailer(file, {
      pollMs: 20,
      onLine: (line) => {
        seen.push(line);
        if (seen.length === 3) tailer.stop();
      },
    }));
    tailer.start();
    await sleep(60);
    expect(seen).toHaveLength(3);
    expect(tailer.consumedOffset).toBe(15);

    // flush() after a stop inside onLine emits no trailing partial either.
    const flushed: string[] = [];
    const flusher = (extra = new FileTailer(file, {
      pollMs: 20,
      onLine: (line) => {
        flushed.push(line);
        if (flushed.length === 3) flusher.stop();
      },
    }));
    flusher.flush();
    expect(flushed).toHaveLength(3);
  });
});
