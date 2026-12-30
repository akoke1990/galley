'use client';
import { useState } from 'react';
import type { Declined, ModuleMigrationDiff } from '@galley/governance';
import { post } from '@/lib/api';
import type { EmailFull } from '@/lib/types';
import { Button, Panel, Tag, useAction, useToast } from '../kit';
import { useSpace } from '../workspace';

interface Plan {
  diff: ModuleMigrationDiff;
  declined: Declined[];
}

/** One section's move to its module's newest version. What would change is always shown before anything does. */
export function SectionUpdate({ moduleId }: { moduleId: number }) {
  const { email, doc, canEdit, write, reload } = useSpace(), { busy, run } = useAction(), toast = useToast();
  // A plan is only good for the version it was made from.
  const [seen, setSeen] = useState<(Plan & { at: number }) | null>(null), plan = seen?.at === email.save_version ? seen : null;

  const look = () =>
    run('look', async () => {
      const at = email.save_version, found = await post<Plan>(`/v1/emails/${email.id}/modules/${moduleId}/upgrade`, { apply: false });
      setSeen({ ...found, at });
    });
  const update = ({ diff, declined }: Plan) =>
    run('update', async () => {
      const name = doc.modules.find((m) => m.id === moduleId)?.name ?? 'The section';
      await write([{ op: 'update_module_version', moduleId }]);
      // write() answers false for refused copy too, so the campaign itself says whether the update went in.
      const now = (await reload()) as EmailFull | undefined;
      if (now?.doc.modules.some((m) => m.id === moduleId && m.version === diff.toVersion)) toast(`${name} now uses v${diff.toVersion}${declined.length ? ', with its own copy where yours didn’t fit' : ''}.`, 'go');
    });

  if (!canEdit) return null;
  if (!plan) return <Button small busy={busy === 'look'} onClick={() => void look()}>See what changes</Button>;
  return (
    <div role="status" className="space-y-2.5 rounded-lg bg-sheet p-3 text-sm text-ink shadow-sheet">
      {plan.declined.length > 0 && (
        <div>
          <p className="font-semibold text-wait">v{plan.diff.toVersion} doesn’t allow this, so its own copy goes in</p>
          <ul className="mt-1 space-y-1.5">
            {plan.declined.map((d, i) => (
              <li key={i}>
                {d.message}
                {typeof d.attempted === 'string' && d.attempted && <q className="mt-0.5 block text-ink-2 break-words whitespace-pre-wrap">{d.attempted}</q>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.diff.warnings.length > 0 && <ul className="list-disc space-y-0.5 pl-4">{plan.diff.warnings.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      <dl className="space-y-1">
        {([['Kept', plan.diff.preserved], ['New', plan.diff.added], ['Gone', plan.diff.removed]] as const).map(([what, names]) => names.length > 0 && (
          <div key={what} className="flex gap-2"><dt className="w-10 shrink-0 font-semibold">{what}</dt><dd className="min-w-0 break-words text-ink-2">{names.join(', ')}</dd></div>
        ))}
      </dl>
      <Button small look="main" busy={busy === 'update'} onClick={() => void update(plan)}>Update to v{plan.diff.toVersion}</Button>
    </div>
  );
}

/** Every section whose module has a newer version. */
export function ModuleUpgradePanel() {
  const { email, doc } = useSpace(), list = email.module_updates;
  if (!list.length) return null;
  return (
    <Panel title="Module updates" action={<Tag tone={list.some((u) => u.blocking) ? 'stop' : 'wait'}>{list.length}</Tag>}>
      <ul className="space-y-3">
        {list.map((u) => {
          const mod = doc.modules.find((m) => m.id === u.moduleId);
          return (
            <li key={`${u.moduleId}:${u.rule}`} className="space-y-2.5 rounded-xl border border-line bg-well p-3.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{mod ? `${mod.name} (v${mod.version})` : 'This section'}</p>
                  <p className="text-xs text-ink-2">{u.message}</p>
                </div>
                <Tag tone={u.blocking ? 'stop' : 'wait'}>{u.blocking ? 'Required' : 'Optional'}</Tag>
              </div>
              {u.rule === 'module-outdated' && <SectionUpdate moduleId={u.moduleId} />}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
