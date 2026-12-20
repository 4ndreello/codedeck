import type { Session } from "../../src/core/session.js";
import type { AgentEvent } from "../../src/core/events.js";
import { vi } from "vitest";

export type SignalListener = { event: string; listener: (...args: unknown[]) => void };

export function mockFollowProcess(exits: number[], signalListeners: SignalListener[]) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exits.push(code ?? 0);
  }) as never);
  const originalOn = process.on.bind(process);
  vi.spyOn(process, "on").mockImplementation(((event: string, listener: (...args: unknown[]) => void) => {
    signalListeners.push({ event, listener });
    return originalOn(event, listener as (...args: any[]) => void);
  }) as typeof process.on);
}

export function followSession(id: string, agent: Session["agent"], overrides: Partial<Session> = {}): Session {
  const now = new Date();
  return {
    id, agent, status: "working", cwd: "/tmp",
    createdAt: now, updatedAt: now, ...overrides,
  };
}

export function followCompletedEvent(sessionId: string): AgentEvent {
  return { type: "session.completed", sessionId, timestamp: new Date().toISOString(), reason: "completed" };
}
