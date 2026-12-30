import type { Actor, Role } from '@galley/governance';

export interface PresenceUser {
  userId: string;
  name: string;
  role: Role;
  tab: string;
  at: string;
}

interface PresenceEntry extends PresenceUser {
  expiresAt: number;
}

type Listener = (active: PresenceUser[]) => void;

const DEFAULT_TTL_MS = 45_000;

/**
 * In-memory per-document presence tracker with 45s TTL and SSE subscriber fan-out,
 * scoped strictly by `tenantId:emailId`.
 */
export class PresenceService {
  private rooms = new Map<string, Map<string, PresenceEntry>>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(private ttlMs = DEFAULT_TTL_MS) {}

  private key(tenantId: string, emailId: string): string {
    return `${tenantId}:${emailId}`;
  }

  private prune(roomKey: string, now = Date.now()): PresenceUser[] {
    const room = this.rooms.get(roomKey);
    if (!room) return [];
    for (const [uid, entry] of room) {
      if (entry.expiresAt <= now) room.delete(uid);
    }
    if (!room.size) {
      this.rooms.delete(roomKey);
      return [];
    }
    return [...room.values()]
      .map(({ expiresAt: _exp, ...u }) => u)
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  }

  private broadcast(roomKey: string, active: PresenceUser[]): void {
    const subs = this.listeners.get(roomKey);
    if (!subs?.size) return;
    for (const fn of subs) {
      try {
        fn(active);
      } catch {
        // Ignore broken stream listeners; close handler cleans them up.
      }
    }
  }

  list(tenantId: string, emailId: string): PresenceUser[] {
    return this.prune(this.key(tenantId, emailId));
  }

  heartbeat(
    tenantId: string,
    emailId: string,
    actor: Pick<Actor, 'userId' | 'name' | 'role'>,
    tab = 'edit',
  ): PresenceUser[] {
    const roomKey = this.key(tenantId, emailId);
    const now = Date.now();
    let room = this.rooms.get(roomKey);
    if (!room) {
      room = new Map<string, PresenceEntry>();
      this.rooms.set(roomKey, room);
    }
    room.set(actor.userId, {
      userId: actor.userId,
      name: actor.name,
      role: actor.role,
      tab,
      at: new Date(now).toISOString(),
      expiresAt: now + this.ttlMs,
    });
    const active = this.prune(roomKey, now);
    this.broadcast(roomKey, active);
    return active;
  }

  leave(tenantId: string, emailId: string, userId: string): PresenceUser[] {
    const roomKey = this.key(tenantId, emailId);
    const room = this.rooms.get(roomKey);
    room?.delete(userId);
    const active = this.prune(roomKey);
    this.broadcast(roomKey, active);
    return active;
  }

  subscribe(tenantId: string, emailId: string, listener: Listener): () => void {
    const roomKey = this.key(tenantId, emailId);
    let subs = this.listeners.get(roomKey);
    if (!subs) {
      subs = new Set<Listener>();
      this.listeners.set(roomKey, subs);
    }
    subs.add(listener);
    return () => {
      subs.delete(listener);
      if (!subs.size) this.listeners.delete(roomKey);
    };
  }
}
