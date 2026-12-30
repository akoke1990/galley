import { and, eq, inArray, isNull } from 'drizzle-orm';
import { chatConnector, ConnectorError, type ChatNotificationInput } from '@galley/connectors';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { toConfig } from './release.js';

export const NOTIFICATION_EVENTS = [
  'review_requested',
  'review_approved',
  'changes_requested',
  'comment_mention',
  'signature_drift',
  'rollout_complete',
] as const;

type Channel = typeof t.notificationChannels.$inferSelect;
/** One alert to one channel. How it went is kept with the channel, where an admin sees it. */
export async function notifyChannel(d: Deps, ch: Channel, conn: typeof t.connections.$inferSelect, event: ChatNotificationInput): Promise<void> {
  const keep = (x: Partial<Pick<Channel, 'lastSentAt' | 'lastError'>>) => d.db.update(t.notificationChannels).set(x).where(eq(t.notificationChannels.id, ch.id));
  try { await chatConnector(toConfig(conn, d.env.SECRET_KEY)).notify(event); } catch (e) { await keep({ lastError: (e instanceof ConnectorError ? e.message : 'Galley could not send this alert.').slice(0, 300) }); throw e; }
  await keep({ lastSentAt: new Date(), lastError: null });
}

/** Tells every channel that asked for this kind of news. It never throws, because nobody's work should stop when a chat does. */
export async function dispatchNotification(
  d: Deps,
  tenantId: string,
  event: ChatNotificationInput,
): Promise<{ sent: number; failed: number }> {
  const rows = await d.db
    .select({ ch: t.notificationChannels, conn: t.connections })
    .from(t.notificationChannels)
    .innerJoin(t.connections, eq(t.connections.id, t.notificationChannels.connectionId))
    .where(and(
      eq(t.notificationChannels.tenantId, tenantId),
      eq(t.notificationChannels.enabled, true),
      isNull(t.connections.disconnectedAt),
      inArray(t.connections.provider, ['slack', 'teams']),
    ));

  const targets = rows.filter((r) => r.ch.events.includes(event.kind));
  if (!targets.length) return { sent: 0, failed: 0 };

  const went = await Promise.allSettled(targets.map(({ ch, conn }) => notifyChannel(d, ch, conn, event))), sent = went.filter((x) => x.status === 'fulfilled').length;
  return { sent, failed: went.length - sent };
}
