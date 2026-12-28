'use client';
import { Popover } from '@base-ui/react/popover'; import { useDraggable } from '@dnd-kit/core'; import type { BrandBook, ModuleDef, ModuleInstance } from '@galley/ast';
import { useWide } from '@/lib/wide'; import { Icon } from '../icons'; import { IconButton, Tip } from '../kit'; import { Miniature } from '../miniature';
/** The picture and name are the drag handle. Add is the same thing for a keyboard. */
function Card({ d, brand, onAdd }: { d: ModuleDef; brand: BrandBook; onAdd: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `lib:${d.key}` });
  return <li ref={setNodeRef} className={`flex items-center gap-1 rounded-ctl pr-1 transition-colors duration-150 hover:bg-well ${isDragging ? 'opacity-60' : ''}`}><Tip label={d.rationale} side="right"><button type="button" {...listeners} {...attributes} tabIndex={-1} aria-hidden className="flex min-w-0 flex-1 cursor-grab touch-none items-center gap-3 p-1.5 text-left active:cursor-grabbing"><span className="flex h-11 w-15 shrink-0 items-center justify-center overflow-hidden rounded-md bg-desk"><Miniature modules={[d]} brand={brand} width={52} className="max-h-9 rounded-[3px] shadow-sheet" /></span><span className="line-clamp-2 min-w-0 text-sm leading-tight">{d.name}</span></button></Tip><IconButton icon="plus" label={`Add ${d.name}`} onClick={onAdd} tip="right" /></li>;
}
/** Every section this library allows, opened when someone wants one. While a section is being dragged the list hides but stays in place, because it holds the thing being dragged. */
export function Catalogue({ open, onOpen, list, brand, below, onAdd, dragging }: { open: boolean; onOpen: (o: boolean) => void; list: ModuleDef[]; brand: BrandBook; below?: ModuleInstance; onAdd: (key: string) => void; dragging: boolean }) {
  const wide = useWide();
  return <Popover.Root open={open} onOpenChange={(o) => { if (!dragging) onOpen(o); }}>
    <Popover.Trigger className="mt-3 flex min-h-9 w-full items-center justify-center gap-2 rounded-ctl border border-dashed border-edge px-2 text-sm font-semibold transition-colors duration-150 hover:border-act hover:bg-act-wash hover:text-act-dark data-popup-open:border-act data-popup-open:bg-act-wash data-popup-open:text-act-dark"><Icon n="plus" size={14} />Add a section</Popover.Trigger>
    <Popover.Portal><Popover.Positioner side={wide ? 'right' : 'bottom'} align="start" sideOffset={wide ? 14 : 6} collisionPadding={10} className={`z-40 outline-none ${dragging ? 'pointer-events-none invisible' : ''}`}>
      <Popover.Popup data-layer className="flex max-h-[min(36rem,var(--available-height))] w-70 max-w-[calc(100vw-1.25rem)] flex-col rounded-[14px] bg-sheet p-2 shadow-lift outline-none motion-safe:animate-pop"><Popover.Title className="px-2 pt-1.5 text-[0.9375rem] font-semibold">Add a section</Popover.Title><Popover.Description className="px-2 pt-0.5 pb-2 text-xs text-soft">{wide ? 'Drag it onto the page, or add it ' : 'It goes '}{below ? <>below <strong>{below.name}</strong>.</> : 'at the end.'}</Popover.Description>
        <ul className="grid min-h-0 gap-0.5 overflow-y-auto overscroll-contain">{list.map((d) => <Card key={d.key} d={d} brand={brand} onAdd={() => onAdd(d.key)} />)}</ul></Popover.Popup></Popover.Positioner></Popover.Portal></Popover.Root>;
}
