'use client';
import { useCallback, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, Modal, Note } from '../kit';

const PREVIEW_SIZE = 240;
const EXPORT_SIZE = 256;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.05;
const NUDGE_PX = 12;

interface Offset {
  x: number;
  y: number;
}

export interface PhotoCropModalProps {
  file: File | null;
  onClose: () => void;
  onConfirm: (file: File) => void | Promise<void>;
  busy?: boolean;
}

function imageGeometry(img: HTMLImageElement, zoom: number, size: number) {
  const baseScale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
  const drawW = img.naturalWidth * baseScale * zoom;
  const drawH = img.naturalHeight * baseScale * zoom;
  const maxX = Math.max(0, (drawW - size) / 2);
  const maxY = Math.max(0, (drawH - size) / 2);
  return { drawW, drawH, maxX, maxY };
}

function clampOffset(img: HTMLImageElement | null, zoom: number, next: Offset): Offset {
  if (!img || !img.naturalWidth || !img.naturalHeight) return { x: 0, y: 0 };
  const { maxX, maxY } = imageGeometry(img, zoom, PREVIEW_SIZE);
  return {
    x: Math.max(-maxX, Math.min(maxX, next.x)),
    y: Math.max(-maxY, Math.min(maxY, next.y)),
  };
}

/** Zero-dependency circular headshot cropper that exports a crisp 256x256 Retina PNG. */
export function PhotoCropModal({ file, onClose, onConfirm, busy = false }: PhotoCropModalProps) {
  const zoomId = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number } | null>(null);

  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setImg(null);
    setLoadError(null);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
    setExporting(false);
    dragRef.current = null;
    if (!file) return;

    let cancelled = false;
    const url = URL.createObjectURL(file);
    const el = new Image();
    el.onload = () => {
      if (cancelled) return;
      if (!el.naturalWidth || !el.naturalHeight) {
        setLoadError('Could not read image dimensions. Choose a PNG, JPG, or WebP photo.');
        return;
      }
      setImg(el);
      setOffset({ x: 0, y: 0 });
    };
    el.onerror = () => {
      if (!cancelled) setLoadError('Could not load that image. Choose a PNG, JPG, or WebP photo.');
    };
    el.src = url;
    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const drawPreview = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.round(PREVIEW_SIZE * dpr);
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    ctx.fillStyle = '#eef2ef';
    ctx.fillRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);

    if (img) {
      const { drawW, drawH } = imageGeometry(img, zoom, PREVIEW_SIZE);
      const clamped = clampOffset(img, zoom, offset);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        img,
        (PREVIEW_SIZE - drawW) / 2 + clamped.x,
        (PREVIEW_SIZE - drawH) / 2 + clamped.y,
        drawW,
        drawH,
      );
    }

    const half = PREVIEW_SIZE / 2;
    const radius = half - 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    ctx.arc(half, half, radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(26, 33, 29, 0.52)';
    ctx.fill('evenodd');

    ctx.beginPath();
    ctx.arc(half, half, radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }, [img, zoom, offset]);

  useEffect(() => {
    drawPreview();
  }, [drawPreview]);

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!img || busy || exporting) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const clamped = clampOffset(img, zoom, offset);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: clamped.x,
      origY: clamped.y,
    };
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !img) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = rect.width ? PREVIEW_SIZE / rect.width : 1;
    const scaleY = rect.height ? PREVIEW_SIZE / rect.height : 1;
    const dx = (e.clientX - drag.startX) * scaleX;
    const dy = (e.clientY - drag.startY) * scaleY;
    setOffset(clampOffset(img, zoom, { x: drag.origX + dx, y: drag.origY + dy }));
  };

  const endDrag = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      setDragging(false);
    }
  };

  const handleZoom = (nextZoom: number) => {
    const bounded = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    setZoom(bounded);
    setOffset((cur) => clampOffset(img, bounded, cur));
  };

  const nudge = (dx: number, dy: number) => {
    setOffset((cur) => clampOffset(img, zoom, { x: cur.x + dx, y: cur.y + dy }));
  };

  const reset = () => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };

  const confirmCropped = async () => {
    if (!file || !img) return;
    setExporting(true);
    setLoadError(null);
    try {
      const out = document.createElement('canvas');
      out.width = EXPORT_SIZE;
      out.height = EXPORT_SIZE;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('Could not prepare the crop canvas.');

      const { drawW, drawH } = imageGeometry(img, zoom, PREVIEW_SIZE);
      const clamped = clampOffset(img, zoom, offset);
      const ratio = EXPORT_SIZE / PREVIEW_SIZE;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        img,
        (EXPORT_SIZE - drawW * ratio) / 2 + clamped.x * ratio,
        (EXPORT_SIZE - drawH * ratio) / 2 + clamped.y * ratio,
        drawW * ratio,
        drawH * ratio,
      );

      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not export the cropped photo.');
      const stem = file.name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-').slice(0, 60) || 'headshot';
      const cropped = new File([blob], `${stem}-256.png`, { type: 'image/png' });
      await onConfirm(cropped);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Could not export the cropped photo.');
    } finally {
      setExporting(false);
    }
  };

  const working = busy || exporting;

  return (
    <Modal open={!!file} onClose={() => { if (!working) onClose(); }} title="Crop headshot">
      <div className="space-y-4">
        <p className="text-sm text-soft">
          Center your face inside the circle. Galley exports a crisp 256×256 Retina PNG for email signatures.
        </p>

        {loadError && <Note tone="stop" role="alert">{loadError}</Note>}

        <div className="flex flex-col items-center gap-3">
          <div className="overflow-hidden rounded-xl bg-desk shadow-[0_0_0_1px_var(--color-line)]">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label="Circular headshot crop preview"
              style={{ width: PREVIEW_SIZE, height: PREVIEW_SIZE }}
              className={`block max-w-full touch-none select-none ${img && !working ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'}`}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            />
          </div>
          <p className="text-center text-xs text-soft">
            Drag the photo to reposition, or use the controls below.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <label htmlFor={zoomId} className="text-sm font-semibold">Zoom</label>
            <span className="font-mono text-xs text-soft tabular-nums">{zoom.toFixed(2)}×</span>
          </div>
          <input
            id={zoomId}
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={ZOOM_STEP}
            value={zoom}
            disabled={!img || working}
            aria-valuetext={`${zoom.toFixed(2)} times`}
            onChange={(e) => handleZoom(Number(e.target.value))}
            className="h-6 w-full cursor-pointer accent-act disabled:cursor-not-allowed"
          />
        </div>

        <div role="group" aria-label="Position photo" className="flex flex-wrap items-center justify-center gap-1.5">
          <Button small icon="left" disabled={!img || working} onClick={() => nudge(-NUDGE_PX, 0)}>Left</Button>
          <Button small icon="right" disabled={!img || working} onClick={() => nudge(NUDGE_PX, 0)}>Right</Button>
          <Button small icon="up" disabled={!img || working} onClick={() => nudge(0, -NUDGE_PX)}>Up</Button>
          <Button small icon="down" disabled={!img || working} onClick={() => nudge(0, NUDGE_PX)}>Down</Button>
          <Button small look="quiet" disabled={!img || working} onClick={reset}>Reset</Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button look="main" icon="check" busy={working} disabled={!img} onClick={() => void confirmCropped()}>
            Use cropped photo
          </Button>
          <Button disabled={working || !file} onClick={() => { if (file) void onConfirm(file); }}>
            Upload original
          </Button>
          <Button look="quiet" disabled={working} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
