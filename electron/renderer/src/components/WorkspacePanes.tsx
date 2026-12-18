import { useEffect, useRef, useState, type CSSProperties } from 'react';

type Pane = 'sidebar' | 'list';
type Widths = Partial<Record<Pane, number>>;
const key = 'mn:workspace-widths';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function readSizes(): Widths {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '{}');
    return Object.fromEntries(
      ['sidebar', 'list'].flatMap((k) => (Number.isFinite(data[k]) ? [[k, data[k]]] : [])),
    );
  } catch {
    return {};
  }
}

export function useWorkspacePanes(detailId: string | undefined) {
  const [widths, setWidths] = useState(readSizes);
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    setFocused(false);
  }, [detailId]);
  useEffect(() => {
    const resize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify(widths));
      } catch {
        /* optional preference */
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [widths]);
  const compact = windowWidth < 1080;
  const sidebarMax = Math.max(168, Math.min(320, windowWidth - (compact ? 528 : 840)));
  const sidebar = clamp(widths.sidebar ?? Math.min(234, windowWidth * 0.158), 168, sidebarMax);
  const listMax = Math.max(312, Math.min(600, windowWidth - sidebar - 528));
  const list = clamp(widths.list ?? Math.min(380, windowWidth * 0.255), 312, listMax);
  const style = { '--sidebar-size': sidebar + 'px', '--list-size': list + 'px' } as CSSProperties;
  const resize = (pane: Pane, size?: number) => setWidths((old) => ({ ...old, [pane]: size }));
  return {
    compact,
    focused: !!detailId && focused,
    toggle: () => setFocused((value) => !value),
    style,
    sidebar: (
      <Separator
        name="Sidebar"
        width={sidebar}
        min={168}
        max={sidebarMax}
        start={0}
        onResize={(value) => resize('sidebar', value)}
      />
    ),
    list: (
      <Separator
        name="Meeting list"
        width={list}
        min={312}
        max={listMax}
        start={sidebar}
        onResize={(value) => resize('list', value)}
      />
    ),
  };
}

function Separator({
  name,
  width,
  min,
  max,
  start,
  onResize,
}: {
  name: string;
  width: number;
  min: number;
  max: number;
  start: number;
  onResize: (value?: number) => void;
}) {
  const drag = useRef(0);
  const change = (n: number) => onResize(clamp(Math.round(n), min, max));
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={name + ' width'}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={Math.floor(max)}
      aria-valuenow={Math.round(width)}
      title={'Resize ' + name.toLowerCase() + ' · Double-click to reset'}
      className="pane-divider"
      style={{ left: start + width }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = e.clientX - width;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) change(e.clientX - drag.current);
      }}
      onDoubleClick={() => onResize()}
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Enter') onResize();
        else
          change(e.key === 'Home' ? min : e.key === 'End' ? max : width + (e.key === 'ArrowLeft' ? -12 : 12));
      }}
    />
  );
}
