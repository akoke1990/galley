'use client';
import { useEffect, useRef, useState } from 'react';
/** A finished signature at the size there is. No scripts run in the frame; the page only reads how tall it is. */
export function Drawn({ html, title, wide = 560, className = '' }: { html: string; title: string; /** The width the signature is laid out at. */ wide?: number; className?: string }) {
  const box = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null), [room, setRoom] = useState(0), [tall, setTall] = useState(180), k = room ? Math.min(1, room / wide) : 1;
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(() => setRoom(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, []);
  const measure = () => { const d = frame.current?.contentDocument; if (!d?.body) return; const b = [...d.body.children].map((c) => c.getBoundingClientRect().bottom); setTall(Math.ceil(Math.max(40, ...b) + 24)); };
  // A different width breaks lines elsewhere, so the height is read again.
  useEffect(measure, [room]);
  return <div ref={box} className={`overflow-hidden bg-white ${className}`} style={{ height: tall * k }}><iframe ref={frame} title={title} srcDoc={html} sandbox="allow-same-origin" scrolling="no" onLoad={measure} className="block origin-top-left border-0" style={{ width: Math.max(wide, room), height: tall, ...(k < 1 ? { transform: `scale(${k})` } : {}) }} /></div>;
}
/** A fragment on a page of its own, the way a mail window would show it. */
export const page = (html: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Signature</title></head><body style="margin:0;padding:24px;background:#fff">${html}</body></html>`;
