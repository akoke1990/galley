import { createHash, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { renderVendorConnector } from '@galley/connectors';
import { GalleyError, authorize, can } from '@galley/governance';
import { t } from '../db/index.js';
import { audit, checkReceipt, issueReceipt } from '../services/audit.js';
import { loadEmail } from '../services/documents.js';
import { EvidenceService } from '../services/evidence.js';
import type { PresenceUser } from '../services/presence.js';
import { loadConnection, toConfig, upstream } from '../services/release.js';
import { signatureToSend } from '../services/banners.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string() });

function timingSafeEquals(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export function v3Routes(app: App, s: Services) {
  const { d, docs, signatures } = s;
  const { db, env } = d;

  // ---------- Real-time presence ----------
  const collabTags = ['Collaboration'];

  app.get('/v1/emails/:id/presence', {
    schema: {
      tags: collabTags,
      summary: 'List active viewers or subscribe to Server-Sent Events presence updates',
      params: Id,
    },
  }, async (req, reply) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    await loadEmail(db, a, req.params.id);

    const accept = String(req.headers.accept ?? '').toLowerCase();
    if (accept.includes('text/event-stream')) {
      reply.hijack();
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      const send = (active: PresenceUser[]) => {
        if (!reply.raw.destroyed) {
          reply.raw.write(`event: presence\ndata: ${JSON.stringify({ active })}\n\n`);
        }
      };
      send(s.presence.list(a.tenantId, req.params.id));
      const unsub = s.presence.subscribe(a.tenantId, req.params.id, send);
      // The stream stays open for hours, so it asks again whether this person may still look: they may have signed out, or lost the library.
      const ping = setInterval(() => {
        void s.actor(req).then((x) => { authorize(x, 'email.read', 'emails:read'); return loadEmail(db, x, req.params.id); })
          .then(() => { if (!reply.raw.destroyed) reply.raw.write(': keepalive\n\n'); }, () => { cleanup(); reply.raw.end(); });
      }, d.liveCheckMs ?? 20_000);
      ping.unref?.();
      let closed = false;
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        unsub();
      };
      req.raw.on('close', cleanup);
      reply.raw.on('close', cleanup);
      return reply;
    }

    return { data: { active: s.presence.list(a.tenantId, req.params.id) } };
  });

  app.post('/v1/emails/:id/presence', {
    schema: {
      tags: collabTags,
      summary: 'Record a presence heartbeat for the signed-in user on an email',
      params: Id,
      body: z.object({ tab: z.string().trim().min(1).max(40).optional() }).strict().optional(),
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    await loadEmail(db, a, req.params.id);
    const active = s.presence.heartbeat(a.tenantId, req.params.id, a, req.body?.tab ?? 'edit');
    return { data: { active } };
  });

  app.delete('/v1/emails/:id/presence', {
    schema: {
      tags: collabTags,
      summary: 'Remove the signed-in user from an email presence room immediately',
      params: Id,
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    await loadEmail(db, a, req.params.id);
    const active = s.presence.leave(a.tenantId, req.params.id, a.userId);
    return { data: { active } };
  });

  // ---------- Mentionable workspace users ----------
  app.get('/v1/users/mentionable', {
    schema: {
      tags: collabTags,
      summary: 'List active workspace users available for @mention autocomplete in comments',
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    if (a.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'The staff list is for people signed in to Galley.');
    const rows = await db
      .select({ id: t.users.id, name: t.users.name, email: t.users.email, role: t.users.role })
      .from(t.users)
      .where(and(eq(t.users.tenantId, a.tenantId), eq(t.users.disabled, false)))
      .orderBy(asc(t.users.name));
    return { data: rows };
  });

  // ---------- In-VPC Transport Relay Lookup ----------
  const sigRollTags = ['Signatures: rollout'];

  /** The relay's key speaks for one company. With several on one server, the setting has to say which. */
  const relayTenant = async (): Promise<string> => {
    const rows = await db.select({ id: t.tenants.id }).from(t.tenants).where(env.RELAY_TENANT ? eq(t.tenants.slug, env.RELAY_TENANT) : undefined).limit(2);
    if (rows.length !== 1) throw new GalleyError('INVALID_STATE', env.RELAY_TENANT ? 'RELAY_TENANT does not match a company on this server.' : 'This server has more than one company. Set RELAY_TENANT to the one this relay serves.');
    return rows[0]!.id;
  };

  app.get('/v1/relay/signature', {
    config: { rateLimit: { max: 3000, timeWindow: '1 minute' } },
    schema: {
      tags: sigRollTags,
      summary: 'The signature a rollout gave one person, for a mail relay',
      description: 'Returns 404 until a rollout has reached the person, and again after it was undone. `internal` comes along when the approved design leaves something out between colleagues, with the domains that count as theirs.',
      querystring: z.object({
        email: z.email(),
        mode: z.enum(['full', 'compact']).default('full'),
      }),
    },
  }, async (req, reply) => {
    // Employee details belong to people in the app, so an assistant's or service's token never opens this, whatever its scopes. The relay has its own key.
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    let tenantId: string;
    if (bearer && env.RELAY_API_TOKEN && timingSafeEquals(bearer, env.RELAY_API_TOKEN)) tenantId = await relayTenant();
    else { const actor = await s.actor(req); authorize(actor, 'signature.rollout'); tenantId = actor.tenantId; }

    const emailAddr = req.query.email.trim().toLowerCase();
    const [emp] = await db
      .select()
      .from(t.employees)
      .where(and(
        eq(t.employees.email, emailAddr),
        isNull(t.employees.leftAt),
        eq(t.employees.tenantId, tenantId),
      ))
      .limit(1);
    if (!emp) throw new GalleyError('NOT_FOUND', 'No active employee found for that address.');

    const [placed] = await signatures.place(db, emp.tenantId, [emp.id]);
    // What a rollout really gave this person. An approved design nobody has rolled out, or one that was undone, is not theirs.
    const [row] = await db.select({ r: t.signatureReleases }).from(t.signatureMailboxes).innerJoin(t.signatureReleases, eq(t.signatureReleases.id, t.signatureMailboxes.releaseId)).where(eq(t.signatureMailboxes.employeeId, emp.id)).orderBy(desc(t.signatureMailboxes.appliedAt)).limit(1);
    if (!placed || placed.person.left || !row) throw new GalleyError('NOT_FOUND', 'No signature has been rolled out to that person.');

    const sent = await signatureToSend(s.d, db, row.r, placed.person, { reply: req.query.mode === 'compact' });
    if (!sent.html && !sent.text) throw new GalleyError('NOT_FOUND', 'No signature content rendered for that employee.');

    reply.header('cache-control', 'no-store');
    return { data: { ...sent, marker: 'data-galley-sig' } };
  });

  // ---------- Real-Device Render Vendors (Litmus / Email on Acid) ----------
  const renderTags = ['Render tests'];

  const pickRenderVendor = async (tenantId: string, connectionId?: string) => {
    if (connectionId) {
      const conn = await loadConnection(db, tenantId, connectionId);
      if (conn.provider !== 'litmus' && conn.provider !== 'eoa') {
        throw new GalleyError('VALIDATION', `${conn.name} is not a real-device render vendor (Litmus or Email on Acid).`);
      }
      return conn;
    }
    const [picked] = await db
      .select()
      .from(t.connections)
      .where(and(
        eq(t.connections.tenantId, tenantId),
        inArray(t.connections.provider, ['litmus', 'eoa']),
        isNull(t.connections.disconnectedAt),
      ))
      .orderBy(asc(t.connections.createdAt))
      .limit(1);
    if (!picked) {
      throw new GalleyError('INVALID_STATE', 'Connect Litmus or Email on Acid in Settings to run real-device render tests.');
    }
    return picked;
  };

  app.post('/v1/emails/:id/render-vendor', {
    config: { rateLimit: { max: 30, timeWindow: '5 minutes' } },
    schema: {
      tags: renderTags,
      summary: 'Submit compiled email HTML to Litmus or Email on Acid for real-device captures',
      params: Id,
      body: z.object({
        connection_id: z.string().optional(),
        variant_key: z.string().optional(),
        clients: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
      }).strict().optional(),
    },
  }, async (req, reply) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'renders:write');
    const { row, variants } = await docs.compile(a, req.params.id, false);
    const v = req.body?.variant_key ? variants.find((x) => x.key === req.body!.variant_key) : variants.at(-1);
    if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');

    const conn = await pickRenderVendor(a.tenantId, req.body?.connection_id);
    let submitted: Awaited<ReturnType<ReturnType<typeof renderVendorConnector>['submit']>>;
    try {
      submitted = await renderVendorConnector(toConfig(conn, env.SECRET_KEY)).submit({
        name: row.name,
        subject: v.doc.settings.subject || row.name,
        html: v.html,
        ...(req.body?.clients?.length ? { clients: req.body.clients } : {}),
      });
    } catch (e) {
      throw upstream(e);
    }

    await db.transaction((tx) => audit(tx, a, 'render.vendor_submitted', { type: 'email', id: row.id }, {
      connectionId: conn.id,
      provider: conn.provider,
      testId: submitted.testId,
      status: submitted.status,
      variant: v.key,
    }));

    return reply.code(201).send({
      data: {
        connection_id: conn.id,
        provider: conn.provider,
        test_id: submitted.testId,
        status: submitted.status,
        preview_url: submitted.previewUrl ?? null,
      },
    });
  });

  app.get('/v1/emails/:id/render-vendor/:testId', {
    schema: {
      tags: renderTags,
      summary: 'Poll real-device render vendor status and screenshot captures',
      description: 'Only for a test that was run for this email. The connection it was sent to is remembered.',
      params: Id.extend({ testId: z.string().min(1).max(120) }),
      querystring: z.object({ connection_id: z.string().optional().describe('No longer needed') }),
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    await loadEmail(db, a, req.params.id);

    // The vendor would show any test in its account. Only one run for this email is this person's to see.
    const [run] = await db.select({ data: t.auditLog.data }).from(t.auditLog).where(and(eq(t.auditLog.tenantId, a.tenantId), eq(t.auditLog.action, 'render.vendor_submitted'), eq(t.auditLog.targetId, req.params.id), sql`${t.auditLog.data}->>'testId' = ${req.params.testId}`)).limit(1);
    if (!run) throw new GalleyError('NOT_FOUND', 'That test wasn’t run for this email.');
    const conn = await loadConnection(db, a.tenantId, String(run.data.connectionId));
    let polled: Awaited<ReturnType<ReturnType<typeof renderVendorConnector>['status']>>;
    try {
      polled = await renderVendorConnector(toConfig(conn, env.SECRET_KEY)).status(req.params.testId);
    } catch (e) {
      throw upstream(e);
    }

    return {
      data: {
        connection_id: conn.id,
        provider: conn.provider,
        test_id: polled.testId,
        status: polled.status,
        captures: polled.captures,
      },
    };
  });

  // ---------- Approval records ----------
  const auditTags = ['Audit'], evidence = new EvidenceService(d, s.reviews, s.release);

  app.get('/v1/emails/:id/evidence', {
    schema: {
      tags: auditTags,
      summary: 'Issue a sealed approval record',
      description: 'Only for a version every stage has approved. Galley runs the quality checks and recomputes the audit log first, and refuses with the reasons if anything is off. The seal needs this server’s key, so check a record with `POST /v1/evidence/check`. `zip` holds the record, a readable PDF and the pages reviewers saw. `pdf` is only the readable copy.',
      params: Id,
      querystring: z.object({ format: z.enum(['json', 'pdf', 'zip']).default('json') }),
    },
  }, async (req, reply) => {
    const f = await evidence.issue(await s.actor(req), req.params.id, req.query.format);
    if ('record' in f) return { data: f.record };
    return reply.header('content-disposition', `attachment; filename="${f.name}"`).header('x-content-type-options', 'nosniff').type(f.mime).send(Buffer.from(f.body));
  });

  app.post('/v1/evidence/check', {
    schema: {
      tags: auditTags,
      summary: 'Check an approval record',
      description: 'Send what evidence.json holds as `record`. To check the files that came with it, send the name and SHA-256 of each one. `genuine` says this workspace issued the record and nothing in it changed. `current` says whether that approval still stands.',
      body: z.object({ record: z.record(z.string(), z.unknown()), files: z.array(z.object({ name: z.string().max(300), sha256: z.string().regex(/^[0-9a-f]{64}$/i) }).strict()).max(200).default([]) }).strict(),
    },
  }, async (req) => ({ data: await evidence.check(await s.actor(req), req.body) }));

  // ---------- External Audit Head Anchor ----------
  app.get('/v1/audit/anchor', {
    schema: {
      tags: auditTags,
      summary: 'Get a signed receipt of where the audit log stands',
      description: 'Checks the whole log first. Keep the receipt somewhere Galley cannot change it. If anyone rewrites the log later, `POST /v1/audit/anchor/check` shows it.',
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'audit.read', 'emails:read');
    return { data: await issueReceipt(db, env.SECRET_KEY, a.tenantId) };
  });
  app.post('/v1/audit/anchor/check', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      tags: auditTags,
      summary: 'Check a signed receipt against the audit log',
      description: 'Send a receipt, or a record that `deploy/scripts/anchor-audit-head.sh` stored. `genuine` means this workspace issued it and nobody changed it. `matches` means the log still says everything it said then.',
      body: z.record(z.string(), z.unknown()),
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'audit.read', 'emails:read');
    return { data: await checkReceipt(db, env.SECRET_KEY, a.tenantId, req.body) };
  });

  // ---------- Manual SLA Scheduler Trigger ----------
  const rvTags = ['Review'];

  app.post('/v1/scheduler/sla-check', {
    schema: {
      tags: rvTags,
      summary: 'Run overdue review SLA check and dispatch deduplicated reminders for the current tenant',
    },
  }, async (req) => {
    const a = await s.actor(req);
    authorize(a, can(a.role, 'settings.manage') ? 'settings.manage' : 'review.request');
    const data = await s.scheduler.runSlaCheck(a.tenantId);
    return { data };
  });
}
