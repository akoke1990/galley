'use client';
import { useEffect, useState } from 'react';
import { get, post, useData } from '@/lib/api';
import { words } from '@/lib/doc';
import type { Connection } from '@/lib/types';
import { Button, Loading, Modal, Note, Panel, Picker, Select, Tag, useAction } from '../kit';
import { useSpace } from '../workspace';

interface VendorSubmitResp {
  connection_id: string;
  provider: string;
  test_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  preview_url: string | null;
}

interface VendorCapture {
  client: string;
  imageUrl: string;
  status: string;
}

interface VendorStatusResp {
  connection_id: string;
  provider: string;
  test_id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  captures: VendorCapture[];
}

interface VendorJob {
  connectionId: string;
  provider: string;
  testId: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  previewUrl: string | null;
  captures: VendorCapture[];
  error?: string;
}

const PROVIDER_NAME: Record<string, string> = {
  litmus: 'Litmus',
  eoa: 'Email on Acid',
};

const statusTone = (s: string) => {
  const v = s.toLowerCase();
  if (['done', 'complete', 'completed', 'finished', 'available'].includes(v)) return 'go' as const;
  if (['failed', 'error', 'bounced', 'cancelled', 'canceled'].includes(v)) return 'stop' as const;
  return 'wait' as const;
};

/** Real-device inbox captures via connected Litmus or Email on Acid accounts. */
export function VendorRendersPanel() {
  const { email, audience } = useSpace();
  const conns = useData<Connection[]>('/v1/connections');
  const [connId, setConnId] = useState('');
  const [variantKey, setVariantKey] = useState(audience.key);
  const [job, setJob] = useState<VendorJob | null>(null);
  const [zoom, setZoom] = useState<VendorCapture | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const { busy, run } = useAction();

  // Keep selected variant in sync if the campaign's variants change.
  useEffect(() => {
    if (!email.variants.some((v) => v.key === variantKey)) {
      setVariantKey(audience.key);
    }
  }, [email.variants, variantKey, audience.key]);

  // Poll vendor capture status until done or failed.
  useEffect(() => {
    if (!job || job.status === 'done' || job.status === 'failed') return;
    let alive = true;
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ connection_id: job.connectionId });
      void get<VendorStatusResp>(`/v1/emails/${email.id}/render-vendor/${encodeURIComponent(job.testId)}?${qs}`)
        .then(
          (res) => {
            if (!alive) return;
            setJob((prev) =>
              prev && prev.testId === res.test_id
                ? { ...prev, status: res.status, captures: res.captures, error: undefined }
                : prev,
            );
          },
          (e: Error) => {
            if (!alive) return;
            setJob((prev) => (prev ? { ...prev, status: 'failed', error: e.message } : prev));
          },
        );
    }, 1500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [email.id, job]);

  if (email.channel !== 'email') return null;

  const list =
    conns.data?.filter(
      (c) => c.kind === 'render' && (!c.library_ids.length || c.library_ids.includes(email.library.id)),
    ) ?? [];
  const activeConn = list.find((c) => c.id === connId) ?? list[0];

  const submit = () => {
    if (!activeConn) return;
    void run('submit', async () => {
      const res = await post<VendorSubmitResp>(`/v1/emails/${email.id}/render-vendor`, {
        connection_id: activeConn.id,
        variant_key: variantKey,
      });
      setBrokenImages({});
      setJob({
        connectionId: res.connection_id,
        provider: res.provider,
        testId: res.test_id,
        status: res.status,
        previewUrl: res.preview_url,
        captures: [],
      });
    });
  };

  const providerLabel = (p: string) => PROVIDER_NAME[p] ?? words(p);

  return (
    <Panel
      title="Real-device inbox captures"
      action={
        activeConn && (
          <div className="flex items-center gap-1.5">
            <Tag tone="plain">{providerLabel(activeConn.provider)}</Tag>
            {activeConn.sandbox && <Tag>Sandbox</Tag>}
          </div>
        )
      }
    >
      <div className="space-y-3.5">
        <p className="max-w-[65ch] text-sm text-soft">
          Submit compiled HTML to a connected Litmus or Email on Acid account for real-device client captures.
        </p>

        {!conns.data ? (
          <Loading error={conns.error} what="Checking render vendors" />
        ) : !activeConn ? (
          <Note>
            No real-device render vendor is connected yet. An admin can connect Litmus or Email on Acid under Connections.
          </Note>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              {list.length > 1 ? (
                <div className="min-w-48 flex-1">
                  <Select
                    label="Render vendor"
                    value={activeConn.id}
                    onChange={setConnId}
                    options={list.map((c) => ({
                      value: c.id,
                      label: `${c.name}${c.sandbox ? ' (Sandbox)' : ''}`,
                    }))}
                  />
                </div>
              ) : (
                <p className="text-sm">
                  Connected: <strong>{activeConn.name}</strong>
                </p>
              )}

              {email.variants.length > 1 && (
                <Picker
                  small
                  label="Audience"
                  icon="segments"
                  className="!w-52 max-sm:!w-full"
                  value={variantKey}
                  onChange={setVariantKey}
                  options={email.variants.map((v) => ({ value: v.key, label: v.label }))}
                />
              )}

              <Button icon="renders" busy={busy === 'submit'} onClick={submit}>
                Run real-device captures
              </Button>
            </div>

            {job && (
              <div className="space-y-3 border-t border-line pt-3.5">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Tag tone={statusTone(job.status)}>{words(job.status)}</Tag>
                  <span className="font-semibold">{providerLabel(job.provider)}</span>
                  <span className="font-mono text-xs text-soft break-all">{job.testId}</span>
                  {job.previewUrl && (
                    <a
                      href={job.previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-auto font-semibold text-act underline underline-offset-4"
                    >
                      Open vendor preview
                    </a>
                  )}
                </div>

                {job.error && (
                  <Note tone="stop" role="alert">
                    {job.error}
                  </Note>
                )}

                {(job.status === 'queued' || job.status === 'running') && (
                  <Loading what={`Waiting on ${providerLabel(job.provider)} captures`} />
                )}

                {job.captures.length > 0 && (
                  <ul className="grid grid-cols-2 gap-4 rounded-sheet bg-desk p-4 md:grid-cols-3 xl:grid-cols-4 max-sm:gap-3 max-sm:p-3">
                    {job.captures.map((cap, idx) => {
                      const imgKey = `${cap.client}:${idx}`;
                      const showImg = !!cap.imageUrl && !brokenImages[imgKey];
                      return (
                        <li key={imgKey} className="space-y-1.5">
                          {showImg ? (
                            <button
                              type="button"
                              onClick={() => setZoom(cap)}
                              className="paper block h-56 w-full overflow-hidden transition-transform hover:-translate-y-0.5"
                            >
                              <img
                                src={cap.imageUrl}
                                alt={`${cap.client} real-device capture`}
                                loading="lazy"
                                className="h-full w-full object-cover object-top"
                                onError={() => setBrokenImages((b) => ({ ...b, [imgKey]: true }))}
                              />
                            </button>
                          ) : (
                            <div className="flex h-36 flex-col items-center justify-center rounded-xl border border-line bg-sheet p-3 text-center">
                              <Tag tone={statusTone(cap.status)}>{words(cap.status)}</Tag>
                              <p className="mt-2 text-xs text-soft">
                                {cap.imageUrl ? 'Preview ready in vendor link' : 'Waiting for image'}
                              </p>
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <span className="truncate text-sm font-semibold">{cap.client}</span>
                            <Tag tone={statusTone(cap.status)}>{words(cap.status)}</Tag>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <Modal open={!!zoom} onClose={() => setZoom(null)} title={zoom?.client ?? ''} wide>
        {zoom && (
          <img
            src={zoom.imageUrl}
            alt={`${zoom.client} real-device capture`}
            className="mx-auto max-w-full rounded-lg shadow-sheet"
          />
        )}
      </Modal>
    </Panel>
  );
}
