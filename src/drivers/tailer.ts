import fs from "node:fs";

// Bytes read per readSync call, and per pump before yielding to the event
// loop. A pump with more unread bytes continues on setImmediate instead of
// waiting for the next watch event or poll tick, so a backlog drains at disk
// speed without one pump monopolizing the loop.
const READ_CHUNK_BYTES = 1024 * 1024;
const PUMP_BUDGET_BYTES = 8 * 1024 * 1024;
// After a drain has read everything present when it started, follow a file
// that still grows (a surviving process-group member) for at most this long.
const DRAIN_FOLLOW_MS = 1000;
const NEWLINE = 0x0a;

// Incremental line reader over a FILE — the replacement for stdio pipes.
// The harness writes its output to disk, so a daemon restart never breaks
// the stream: the new daemon reopens the file at the persisted offset and
// keeps parsing where the old one stopped. A pipe, by contrast, dies with
// the daemon and EPIPEs the child (the crash class this removes).
//
// Lines are split on raw 0x0A bytes (never part of a multibyte UTF-8
// sequence) and each complete line is decoded on its own, so offsets are
// byte positions in the file and invalid UTF-8 cannot make them drift.
export class FileTailer {
  // Bytes actually read (including a partial trailing line held back).
  private readOffset = 0;
  // Bytes up to the end of the last COMPLETE line — the persistable cursor.
  private lineOffset = 0;
  // Bytes of the unterminated trailing line, kept raw until its newline.
  private partial: Buffer[] = [];
  private partialLength = 0;
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private continuation: NodeJS.Immediate | null = null;
  private stopped = false;

  constructor(
    private readonly filePath: string,
    private readonly opts: { startOffset?: number; onLine: (line: string, offset: number) => void; pollMs?: number },
  ) {}

  start(): void {
    if (this.stopped) return;
    const start = this.opts.startOffset ?? 0;
    this.readOffset = start;
    this.lineOffset = start;
    this.pump();
    try {
      this.watcher = fs.watch(this.filePath, () => this.pump());
      // The file may not exist yet (spawn raced us) or may sit on a mount
      // without watch support — the poll below covers both.
      this.watcher.on("error", () => {});
    } catch {}
    this.pollTimer = setInterval(() => this.pump(), this.opts.pollMs ?? 300);
  }

  stop(): void {
    this.stopped = true;
    try {
      this.watcher?.close();
    } catch {}
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.continuation) clearImmediate(this.continuation);
    this.watcher = null;
    this.pollTimer = null;
    this.continuation = null;
  }

  // Byte position after the last fully consumed line. A partial trailing
  // line is NOT counted, so a persisted offset never re-emits half a line
  // after a restart.
  get consumedOffset(): number {
    return this.lineOffset;
  }

  // Drain the entire file to EOF, including a partial trailing line. The
  // writer is known to be dead, so everything on disk is read, however large.
  flush(): void {
    if (this.stopped) return;
    this.drainToEof();
    this.finishPartial();
  }

  // Shutdown-drain variant of flush(): pumps to EOF but SILENTLY DROPS a
  // trailing partial line (unterminated bytes) instead of emitting it. The
  // daemon's handleShutdown path uses this so a power cut mid-line cannot
  // synthesize an error/failed event; normal flush() is unchanged.
  drainForShutdown(): void {
    if (this.stopped) return;
    this.drainToEof();
    this.partial = [];
    this.partialLength = 0;
  }

  private drainToEof(): void {
    // Everything present now is read with no cutoff: the bytes a dead writer
    // left are finite, and the terminal frame is usually the last line.
    this.readAvailable(Number.POSITIVE_INFINITY);
    // A process-group survivor may still append; follow it briefly.
    const deadline = Date.now() + DRAIN_FOLLOW_MS;
    while (!this.stopped && Date.now() < deadline) {
      const before = this.readOffset;
      this.readAvailable(Number.POSITIVE_INFINITY);
      if (this.readOffset === before) break;
    }
  }

  private pump(): void {
    if (this.stopped) return;
    const more = this.readAvailable(PUMP_BUDGET_BYTES);
    if (more && !this.stopped && !this.continuation) {
      this.continuation = setImmediate(() => {
        this.continuation = null;
        this.pump();
      });
    }
  }

  // Reads up to `budget` bytes of what the file holds now and delivers every
  // complete line in them. Returns true when unread bytes remain.
  private readAvailable(budget: number): boolean {
    let size: number;
    try {
      size = fs.statSync(this.filePath).size;
    } catch {
      return false; // not created yet
    }
    if (size < this.readOffset) {
      // Truncated (log rewritten): both cursors and the partial line restart.
      this.readOffset = 0;
      this.lineOffset = 0;
      this.partial = [];
      this.partialLength = 0;
    }
    if (size === this.readOffset) return false;

    let fd: number;
    try {
      fd = fs.openSync(this.filePath, "r");
    } catch {
      return false;
    }
    try {
      const end = Math.min(size, this.readOffset + budget);
      while (this.readOffset < end && !this.stopped) {
        const len = Math.min(end - this.readOffset, READ_CHUNK_BYTES);
        const buf = Buffer.allocUnsafe(len);
        let bytesRead: number;
        try {
          bytesRead = fs.readSync(fd, buf, 0, len, this.readOffset);
        } catch {
          return false;
        }
        if (bytesRead === 0) return false; // shrank under us; next pump resets
        const base = this.readOffset;
        this.readOffset += bytesRead;
        this.consume(buf.subarray(0, bytesRead), base);
      }
    } finally {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    return this.readOffset < size;
  }

  // `chunk` holds the file bytes starting at absolute position `base`.
  private consume(chunk: Buffer, base: number): void {
    let start = 0;
    let newline = chunk.indexOf(NEWLINE, start);
    while (newline !== -1) {
      // onLine may stop the tailer; nothing after that is delivered, and the
      // rest of the chunk is not kept as a partial line either.
      if (this.stopped) return;
      const tail = chunk.subarray(start, newline);
      const bytes =
        this.partialLength > 0 ? Buffer.concat([...this.partial, tail], this.partialLength + tail.length) : tail;
      this.partial = [];
      this.partialLength = 0;
      this.lineOffset = base + newline + 1;
      // Empty lines still advance the safe cursor; parsers may ignore them.
      this.opts.onLine(bytes.toString("utf8"), this.lineOffset);
      start = newline + 1;
      newline = chunk.indexOf(NEWLINE, start);
    }
    if (start < chunk.length) {
      const rest = chunk.subarray(start);
      // Copy a short remainder so it does not pin the whole read buffer.
      this.partial.push(start === 0 ? rest : Buffer.from(rest));
      this.partialLength += rest.length;
    }
  }

  private finishPartial(): void {
    if (this.stopped || this.partialLength === 0) return;
    const bytes = Buffer.concat(this.partial, this.partialLength);
    this.partial = [];
    this.partialLength = 0;
    this.lineOffset += bytes.length;
    this.opts.onLine(bytes.toString("utf8"), this.lineOffset);
  }
}
