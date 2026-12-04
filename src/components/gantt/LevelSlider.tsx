import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { levelLabel } from '@/lib/levels';

interface Props {
  /** Deepest level present, 0-based (L1 = 0). */
  max: number;
  /** The level the open rows correspond to; null when rows were toggled by hand. */
  value: number | null;
  /** Where to show the thumb when value is null (the last level picked). */
  fallback: number;
  /** Items per level, for the tooltips. */
  counts: number[];
  onChange: (level: number) => void;
  label: string;
  /** Tooltip of a stop: receives the stop's label (e.g. "L2") and its item count. */
  stopTitle: (label: string, count: number) => string;
  customTitle: string;
}

// Spacing between level stops and how far the hover magnification reaches.
const STEP = 22;
const REACH = 1.6 * STEP;
const ZOOM = 0.7;

// A stepped slider with a stop per level present. Hovering magnifies the
// stops under the pointer (dock-style), so the levels on offer read at a
// glance; click or drag along it to pick one. Stops up to the picked level
// are "open" (blue); deeper ones stay neutral.
export function LevelSlider({ max, value, fallback, counts, onChange, label, stopTitle, customTitle }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const dragging = useRef(false);
  const current = value ?? Math.min(fallback, max);
  const stops = Array.from({ length: max + 1 }, (_, i) => i);
  const width = (max + 1) * STEP;

  function localX(e: React.PointerEvent): number {
    const r = ref.current!.getBoundingClientRect();
    return e.clientX - r.left;
  }
  function levelAt(x: number): number {
    return Math.max(0, Math.min(max, Math.floor(x / STEP)));
  }
  function pick(x: number) {
    const l = levelAt(x);
    if (l !== value) onChange(l);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    let next: number | null = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, current - 1);
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(max, current + 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = max;
    if (next === null) return;
    e.preventDefault();
    onChange(next);
  }

  // Track runs between the centres of the first and last stops.
  const half = STEP / 2;
  const fill = current * STEP;

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={max + 1}
      aria-valuenow={current + 1}
      aria-valuetext={value === null ? customTitle : levelLabel(current)}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.setPointerCapture(e.pointerId);
        dragging.current = true;
        pick(localX(e));
      }}
      onPointerMove={(e) => {
        const x = localX(e);
        setHoverX(x);
        if (dragging.current) pick(x);
      }}
      onPointerUp={(e) => {
        dragging.current = false;
        ref.current?.releasePointerCapture(e.pointerId);
      }}
      onPointerLeave={() => {
        if (!dragging.current) setHoverX(null);
      }}
      className="relative h-8 shrink-0 cursor-pointer select-none touch-none rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
      style={{ width }}
    >
      {/* Track + filled part up to the picked level. */}
      <div
        className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded bg-neutral-300 dark:bg-neutral-700"
        style={{ left: half, width: width - STEP }}
      />
      <div
        className={cn(
          'absolute top-1/2 h-0.5 -translate-y-1/2 rounded bg-blue-500',
          value === null && 'opacity-40',
        )}
        style={{ left: half, width: fill }}
      />
      {stops.map((l) => {
        const centre = l * STEP + half;
        const near = hoverX === null ? 0 : Math.max(0, 1 - Math.abs(hoverX - centre) / REACH);
        const scale = 1 + ZOOM * near;
        const picked = l === current;
        const open = l <= current;
        return (
          <div
            key={l}
            title={stopTitle(levelLabel(l), counts[l] ?? 0)}
            className="absolute top-1/2 flex items-center justify-center"
            style={{
              left: l * STEP,
              width: STEP,
              height: 18,
              transform: `translateY(-50%) scale(${scale})`,
              transition: hoverX === null ? 'transform 150ms ease-out' : 'transform 60ms linear',
              zIndex: Math.round(near * 10) + (picked ? 20 : 0),
            }}
          >
            <span
              className={cn(
                'px-1 rounded text-[9px] leading-[14px] font-medium tabular-nums border',
                picked
                  ? value === null
                    ? 'bg-white dark:bg-neutral-900 border-blue-400 text-blue-600 dark:text-blue-400 border-dashed'
                    : 'bg-blue-600 border-blue-600 text-white shadow-sm'
                  : open
                    ? 'bg-blue-50 dark:bg-blue-950 border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300'
                    : 'bg-white dark:bg-neutral-900 border-neutral-300 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400',
              )}
            >
              {levelLabel(l)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
