'use client';
import { useState } from 'react';
import { post } from '@/lib/api';
import { words } from '@/lib/doc';
import { Button, Check, Note, Panel, Picker, Tag, Working, useAction } from '../kit';
import { useSpace } from '../workspace';

interface VisionFinding {
  id: string;
  profileId: string;
  profileLabel: string;
  severity: 'high' | 'medium' | 'low';
  category: string;
  title: string;
  detail: string;
  suggestion: string;
  source: 'metric' | 'vision_model';
}

interface VisionQaResp {
  advisory: true;
  /** Null when there was nothing to check. */
  score: number | null;
  summary: string;
  findings: VisionFinding[];
  /** Why no model looked at the pictures. */
  unreviewed?: string;
  writer: { label: string; model: string; sample: boolean };
}

const VISION_PROFILES = [
  { id: 'gmail-web', label: 'Gmail Web' },
  { id: 'apple-mail-ios', label: 'Apple Mail iOS' },
  { id: 'apple-mail-ios-dark', label: 'Apple Mail iOS (Dark)' },
  { id: 'outlook-classic', label: 'Outlook classic' },
  { id: 'gmail-android-dark', label: 'Gmail Android (Dark)' },
];

/** Advisory. Measures each screenshot, and asks the workspace's model to look at it when there is one. */
export function VisionQaPanel() {
  const { email, audience } = useSpace();
  const [profiles, setProfiles] = useState<string[]>(['gmail-web', 'apple-mail-ios', 'apple-mail-ios-dark']);
  const [variantKey, setVariantKey] = useState(audience.key);
  const [result, setResult] = useState<VisionQaResp | null>(null);
  const { busy, run } = useAction();

  if (email.channel === 'signature') return null;

  const scoreTone = (s: number) => (s >= 85 ? 'go' : s >= 60 ? 'wait' : 'stop');
  const sevTone = (s: VisionFinding['severity']) => (s === 'high' ? 'stop' : s === 'medium' ? 'wait' : 'plain');

  const runQa = () =>
    run('vision', async () => {
      const r = await post<VisionQaResp>(`/v1/emails/${email.id}/ai/vision-qa`, {
        variant_key: variantKey,
        profiles,
      });
      setResult(r);
    });

  return (
    <Panel title="Visual QA" action={<Tag tone="wait">Advisory</Tag>}>
      <div className="space-y-3.5">
        <p className="text-sm text-soft">Measures screenshots on desktop, on phones and in dark mode for wrapped buttons, weak contrast, overflow and missing dark logos. If your workspace has an AI model, it looks at them too.</p>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold">Client profiles</legend>
          <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {VISION_PROFILES.map((p) => (
              <Check
                key={p.id}
                label={p.label}
                checked={profiles.includes(p.id)}
                onChange={(on) => setProfiles((l) => (on ? [...l, p.id] : l.filter((x) => x !== p.id)))}
              />
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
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
          <Button icon="spark" busy={busy === 'vision'} disabled={!profiles.length} onClick={() => void runQa()}>
            {result ? 'Re-run visual QA' : 'Run visual QA'}
          </Button>
        </div>

        {busy === 'vision' && (
          <Working what="Checking the screenshots">Nothing is changed.</Working>
        )}

        {result && busy !== 'vision' && (
          <div className="space-y-3.5 border-t border-line pt-3.5">
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-well p-3.5">
              {result.score === null ? (
                <Tag tone="wait">No score</Tag>
              ) : (
                <>
                  <div className="flex items-baseline gap-1.5">
                    <span className="title text-3xl">{result.score}</span>
                    <span className="text-xs text-soft">/ 100</span>
                  </div>
                  <Tag tone={scoreTone(result.score)}>Visual score</Tag>
                </>
              )}
              <Tag tone="wait">Advisory only</Tag>
              <p className="w-full text-sm text-ink-2">{result.summary}</p>
            </div>

            {result.unreviewed && <Note tone="wait">This score comes from measurements only. {result.unreviewed}</Note>}

            {result.findings.length === 0 ? (
              result.score !== null && !result.unreviewed && <Note tone="go">Nothing was flagged in the views you chose.</Note>
            ) : (
              <ul className="space-y-2.5">
                {result.findings.map((f) => (
                  <li key={f.id} className="space-y-1.5 rounded-xl border border-line bg-sheet p-3.5 text-sm">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Tag tone={sevTone(f.severity)}>{words(f.severity)}</Tag>
                      <Tag tone="plain">{f.profileLabel}</Tag>
                      <Tag tone="plain">{words(f.category)}</Tag>
                    </div>
                    <p className="font-semibold">{f.title}</p>
                    <p className="text-ink-2">{f.detail}</p>
                    {f.suggestion && <p className="text-xs text-soft">Suggestion: {f.suggestion}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
