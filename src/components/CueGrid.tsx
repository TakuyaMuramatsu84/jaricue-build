import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAppStore } from "../store";
import { useAllCueProgress } from "../hooks/useCueProgress";
import { fireTrigger } from "../hooks/fireTrigger";
import { isTauri, onFileDrop, pickAudioFiles, type DropPoint } from "../platform";
import { getPadPages, resolveCue, type Cue } from "../types";
import {
  PlusCircle,
  PrepIcon,
  SPRING_BOUNCY,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  addAudioPathsAt,
  cueDisplayName,
  prefersReducedMotion,
  reorderCuesWithPages,
  type DropTargetSpec,
} from "./prepIcons";

const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus", "aif", "aiff", "wma"]);

interface TempPageState {
  anchorCueId: string;
  before: boolean;
}

interface TileDropPoint {
  anchorCueId: string;
  before: boolean;
  newPage: boolean;
  x: number;
  top: number;
  h: number;
}

interface DragSession {
  pointerId: number;
  cueId: string;
  sourceEl: HTMLElement;
  x0: number;
  y0: number;
  x: number;
  y: number;
  active: boolean;
  cueIds: string[];
  ghost: HTMLElement | null;
  line: HTMLDivElement | null;
  drop: TileDropPoint | null;
  rafId: number;
}

interface SnapshotEntry {
  rect: DOMRect;
  cloneHtml: string;
  className: string;
}

/** How far above or below a page gap's middle a drop still lands in it (P08: the 1em strip alone was too thin). */
const GAP_CATCH_PX = 18;

function gapAt(list: HTMLElement, hit: Element | null, x: number, y: number): HTMLElement | null {
  const direct = hit?.closest<HTMLElement>(".prep-page-gap,.prep-tslot");
  if (direct) return direct;
  // The slot at the very end (the bottom "new page" entry, or the empty page made from it) also owns
  // all the empty space under it: a drop below the last page reads as "after everything", and
  // snapping it onto the nearest pad of the last page made the entry feel impossible to hit.
  const end = list.querySelector<HTMLElement>(".prep-page-gap.end,.prep-tslot[data-pos='after']");
  if (end) {
    const r = end.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (y >= r.top && x >= l.left && x <= l.right) return end;
  }
  for (const gap of list.querySelectorAll<HTMLElement>(".prep-page-gap:not(.end)")) {
    const r = gap.getBoundingClientRect();
    if (x >= r.left && x <= r.right && Math.abs(y - (r.top + r.height / 2)) <= GAP_CATCH_PX) return gap;
  }
  return null;
}

/** The new-page drop a gap (or an empty page's slot) stands for. `moved` are the pads being dragged. */
function gapPoint(gap: HTMLElement, moved: ReadonlySet<string>): TileDropPoint | null {
  const pos = gap.dataset.pos;
  if (pos !== "before") {
    const allCues = useAppStore.getState().cues;
    let last: Cue | undefined;
    for (let i = allCues.length - 1; i >= 0; i--) {
      if (!moved.has(allCues[i].id)) {
        last = allCues[i];
        break;
      }
    }
    if (!last) return null;
    return { anchorCueId: last.id, before: false, newPage: true, x: 0, top: 0, h: 0 };
  }
  const id = gap.dataset.id;
  if (!id || moved.has(id)) return null;
  return { anchorCueId: id, before: true, newPage: true, x: 0, top: 0, h: 0 };
}

/**
 * Where sound files let go at (x, y) would go: the element that lights up for it (a page gap,
 * an empty page, a page's ＋), or the pad edge to draw the insert line at. Shared by the
 * browser's drag events and the desktop app's native drop, so both land where the screen shows.
 */
function fileDropAt(
  list: HTMLElement,
  x: number,
  y: number,
): { el: HTMLElement | null; line: TileDropPoint | null; target: DropTargetSpec | null } {
  const hit = document.elementFromPoint(x, y);
  if (!hit?.closest(".prep-list")) return { el: null, line: null, target: null };
  const add = hit.closest<HTMLElement>(".prep-phead-add[data-id]");
  if (add) {
    return { el: add, line: null, target: { anchorCueId: add.dataset.id!, before: false, newPage: false } };
  }
  const gap = gapAt(list, hit, x, y);
  if (gap) {
    const p = gapPoint(gap, new Set());
    return { el: gap, line: null, target: p && { anchorCueId: p.anchorCueId, before: p.before, newPage: true } };
  }
  const point = rowTargetAt(list, hit, x, y);
  return {
    el: null,
    line: point,
    target: point && { anchorCueId: point.anchorCueId, before: point.before, newPage: false },
  };
}

/** Put the gap's label on the side away from the pointer, so the dragged pad does not cover it (P09). */
function placeGapLabel(gap: HTMLElement | null, x: number) {
  if (!gap?.classList.contains("prep-page-gap")) return;
  const r = gap.getBoundingClientRect();
  gap.dataset.label = x < r.left + r.width / 2 ? "right" : "left";
}

function tileEdge(row: HTMLElement, before: boolean): TileDropPoint | null {
  const id = row.dataset.id;
  if (!id) return null;
  const b = row.getBoundingClientRect();
  return {
    anchorCueId: id,
    before,
    newPage: false,
    // 板の中のますは隙間なく並ぶので、線はますの境に置く（案 B）
    x: before ? b.left - 4 : b.right + 4,
    top: b.top,
    h: b.height,
  };
}

function nearestRow(rows: HTMLElement[], x: number, y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bd = 1e9;
  for (const r of rows) {
    const b = r.getBoundingClientRect();
    const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
    const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
    const dd = dx * dx + dy * dy * 4;
    if (dd < bd) {
      bd = dd;
      best = r;
    }
  }
  return best;
}

function rowTargetAt(
  listEl: HTMLElement,
  hit: Element | null,
  x: number,
  y: number,
): TileDropPoint | null {
  const row = hit?.closest<HTMLElement>(".prep-row:not(.ghost)");
  if (row) {
    const b = row.getBoundingClientRect();
    return tileEdge(row, x < b.left + b.width / 2);
  }
  const heading = hit?.closest<HTMLElement>(".prep-phead");
  if (heading) {
    const first = heading.nextElementSibling?.querySelector<HTMLElement>(".prep-row:not(.ghost)");
    if (first) return tileEdge(first, true);
  }
  const group = hit?.closest<HTMLElement>(".prep-group");
  const candidates = [
    ...(group ?? listEl).querySelectorAll<HTMLElement>(".prep-row:not(.ghost)"),
  ];
  const r = nearestRow(candidates, x, y);
  if (!r) return null;
  const b = r.getBoundingClientRect();
  return tileEdge(r, x < b.left + b.width / 2);
}

interface CueGridProps {
  revealRequest?: { cueId: string; nonce: number } | null;
}

export function CueGrid({ revealRequest }: CueGridProps) {
  const cues = useAppStore((s) => s.cues);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const selectedCueIds = useAppStore((s) => s.selectedCueIds);
  const selectCue = useAppStore((s) => s.selectCue);
  const togglePageBreak = useAppStore((s) => s.togglePageBreak);
  const missingCueIds = useAppStore((s) => s.missingCueIds);
  const cueLoadErrors = useAppStore((s) => s.cueLoadErrors);
  const setStatusNotice = useAppStore((s) => s.setStatusNotice);
  const locked = useAppStore((s) => s.mode === "show");
  const progress = useAllCueProgress();
  const refEnabled = useAppStore((s) => s.refEnabled);
  const addShortcutCue = useAppStore((s) => s.addShortcutCue);
  const [padMenu, setPadMenu] = useState<{ cueId: string; x: number; y: number } | null>(null);
  const padMenuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = padMenuRef.current;
    if (!padMenu || !menu) return;
    menu.style.left = Math.max(0, Math.min(padMenu.x, window.innerWidth - menu.offsetWidth)) + "px";
    menu.style.top = Math.max(0, Math.min(padMenu.y, window.innerHeight - menu.offsetHeight)) + "px";
    menu.querySelector("button")?.focus({ preventScroll: true });
  }, [padMenu]);

  useEffect(() => {
    if (!padMenu) return;
    function closeOutside(e: PointerEvent) {
      if (!padMenuRef.current?.contains(e.target as Node)) setPadMenu(null);
    }
    function closeOnEscape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setPadMenu(null);
    }
    window.addEventListener("pointerdown", closeOutside, true);
    window.addEventListener("keydown", closeOnEscape, true);
    return () => {
      window.removeEventListener("pointerdown", closeOutside, true);
      window.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [padMenu]);

  const { pages, byCueId } = useMemo(() => getPadPages(cues), [cues]);

  const listRef = useRef<HTMLDivElement>(null);
  const [tempPage, setTempPage] = useState<TempPageState | null>(null);
  const tempPageRef = useRef<TempPageState | null>(null);
  tempPageRef.current = tempPage;

  const [draggingIds, setDraggingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [fileOver, setFileOver] = useState(false);

  const dragRef = useRef<DragSession | null>(null);
  const ignoreClickRef = useRef(false);
  const pressedElRef = useRef<HTMLElement | null>(null);
  const dropFromRef = useRef<{ id: string; rect: DOMRect } | null>(null);

  // Structural fingerprint to trigger FLIP animations only on structure changes.
  const structureKey = useMemo(
    () =>
      cues.map((c) => `${c.id}:${c.pageBreak ? 1 : 0}`).join("|") +
      `#${tempPage ? `${tempPage.anchorCueId}:${tempPage.before ? "b" : "a"}` : ""}`,
    [cues, tempPage],
  );
  const prevStructureKeyRef = useRef(structureKey);
  const prevCuesKeyRef = useRef(cues.map((c) => `${c.id}:${c.pageBreak ? 1 : 0}`).join("|"));
  const rowRectsRef = useRef<Map<string, SnapshotEntry>>(new Map());
  const headRectsRef = useRef<Map<string, DOMRect>>(new Map());

  // Clear temp empty page whenever the cue structure changes.
  const cuesStructureKey = useMemo(
    () => cues.map((c) => `${c.id}:${c.pageBreak ? 1 : 0}`).join("|"),
    [cues],
  );
  useEffect(() => {
    if (prevCuesKeyRef.current !== cuesStructureKey) {
      prevCuesKeyRef.current = cuesStructureKey;
      setTempPage(null);
    }
  }, [cuesStructureKey]);

  // Clear temp empty page if its anchor disappears.
  useEffect(() => {
    if (tempPage && !cues.some((c) => c.id === tempPage.anchorCueId)) {
      setTempPage(null);
    }
  }, [cues, tempPage]);

  // Clear temp empty page when clicking outside `.prep-tpage` or pressing Escape.
  useEffect(() => {
    if (!tempPage) return;
    function onDocClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".prep-tpage") || target?.closest(".prep-page-gap")) return;
      setTempPage(null);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setTempPage(null);
    }
    document.addEventListener("click", onDocClick, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onDocClick, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [tempPage]);

  // 新しいページに置いたら、そのページまで送る（本人 2026-12-03）。パッドは id で、
  // 音のファイルは置く前になかった最初のキューで探す。FLIP の動きが始まってから送る。
  const revealNewPageRef = useRef<{ id: string | null; before: Set<string> } | null>(null);
  useEffect(() => {
    const want = revealNewPageRef.current;
    if (!want) return;
    const id = want.id ?? cues.find((c) => !want.before.has(c.id))?.id;
    if (!id) return;
    revealNewPageRef.current = null;
    requestAnimationFrame(() => {
      const group = listRef.current
        ?.querySelector<HTMLElement>(`.prep-row[data-id="${CSS.escape(id)}"]`)
        ?.closest<HTMLElement>(".prep-group");
      const head = group?.previousElementSibling as HTMLElement | null;
      if (!group) return;
      const list = listRef.current!;
      // FLIP の最中は transform で元の位置に描かれているので、getBoundingClientRect ではなく
      // transform を無視する offsetTop で測る。
      const pageY = (el: HTMLElement) => {
        let y = 0;
        for (let n: HTMLElement | null = el; n; n = n.offsetParent as HTMLElement | null) y += n.offsetTop;
        return y;
      };
      const base = pageY(list) + list.clientTop;
      const top = pageY(head ?? group) - base;
      const bottom = pageY(group) + group.offsetHeight - base;
      const viewTop = list.scrollTop;
      const viewBottom = viewTop + list.clientHeight;
      const behavior = prefersReducedMotion() ? "auto" : "smooth";
      if (bottom > viewBottom) list.scrollTo({ top: Math.min(bottom + 24 - list.clientHeight, top), behavior });
      else if (top < viewTop) list.scrollTo({ top: top - 8, behavior });
    });
  }, [cues]);

  // Scroll to a requested cue (e.g. from top-bar error badge or shelf).
  useEffect(() => {
    if (!revealRequest) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `.prep-row[data-id="${CSS.escape(revealRequest.cueId)}"]`,
    );
    row?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [revealRequest]);

  // Helper to capture current pad & heading positions for FLIP animation.
  function captureRects() {
    const list = listRef.current;
    if (!list) return;
    const rows = new Map<string, SnapshotEntry>();
    for (const el of list.querySelectorAll<HTMLElement>(".prep-row[data-id]:not(.ghost):not(.leaving)")) {
      const id = el.dataset.id;
      if (!id) continue;
      rows.set(id, {
        rect: el.getBoundingClientRect(),
        cloneHtml: el.innerHTML,
        className: el.className,
      });
    }
    const heads = new Map<string, DOMRect>();
    for (const el of list.querySelectorAll<HTMLElement>(".prep-phead[data-head-id]")) {
      const id = el.dataset.headId;
      if (id) heads.set(id, el.getBoundingClientRect());
    }
    rowRectsRef.current = rows;
    headRectsRef.current = heads;
  }

  // FLIP spring animations whenever pads reorder, split/join, add, or delete.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;

    const changed = prevStructureKeyRef.current !== structureKey;
    prevStructureKeyRef.current = structureKey;

    if (changed && !prefersReducedMotion() && rowRectsRef.current.size > 0) {
      const listRect = list.getBoundingClientRect();
      const isVisible = (r: DOMRect) => r.bottom > listRect.top && r.top < listRect.bottom;
      const dropFrom = dropFromRef.current;
      dropFromRef.current = null;

      const oldRows = rowRectsRef.current;
      const seen = new Set<string>();

      for (const el of list.querySelectorAll<HTMLElement>(".prep-row[data-id]:not(.ghost):not(.leaving)")) {
        const id = el.dataset.id;
        if (!id) continue;
        seen.add(id);
        const prev = oldRows.get(id);
        const now = el.getBoundingClientRect();

        if (!prev) {
          if (isVisible(now)) {
            el.animate(
              [
                { opacity: 0, transform: "scale(.82)" },
                { opacity: 1, transform: "none" },
              ],
              { duration: SPRING_BOUNCY.duration, easing: SPRING_BOUNCY.easing },
            );
          }
          continue;
        }

        const from = dropFrom && dropFrom.id === id ? dropFrom.rect : prev.rect;
        const dx = from.left + from.width / 2 - (now.left + now.width / 2);
        const dy = from.top + from.height / 2 - (now.top + now.height / 2);
        const s = now.width > 0 ? from.width / now.width : 1;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(s - 1) < 0.002) continue;
        if (!isVisible(now) && !isVisible(from)) continue;

        const curve =
          dropFrom && dropFrom.id === id
            ? SPRING_BOUNCY
            : Math.abs(s - 1) > 0.002 && Math.abs(dx) + Math.abs(dy) < 1
              ? SPRING_BOUNCY
              : SPRING_SMOOTH;
        el.animate(
          [{ transform: `translate(${dx}px,${dy}px) scale(${s})` }, { transform: "none" }],
          { duration: curve.duration, easing: curve.easing },
        );
      }

      // Leaving animation for deleted pads.
      for (const [id, prev] of oldRows) {
        if (seen.has(id) || !isVisible(prev.rect)) continue;
        const ghost = document.createElement("div");
        ghost.className = `${prev.className} leaving`;
        ghost.classList.remove("pressing", "lifting");
        ghost.innerHTML = prev.cloneHtml;
        Object.assign(ghost.style, {
          left: `${prev.rect.left}px`,
          top: `${prev.rect.top}px`,
          width: `${prev.rect.width}px`,
          height: `${prev.rect.height}px`,
        });
        list.append(ghost);
        ghost
          .animate(
            [
              { opacity: 1, transform: "none" },
              { opacity: 0, transform: "scale(.85)" },
            ],
            { duration: 220, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" },
          )
          .finished.then(() => ghost.remove())
          .catch(() => ghost.remove());
      }

      // Slide page headings smoothly too.
      const oldHeads = headRectsRef.current;
      for (const el of list.querySelectorAll<HTMLElement>(".prep-phead[data-head-id]")) {
        const id = el.dataset.headId;
        if (!id) continue;
        const prevRect = oldHeads.get(id);
        if (!prevRect) continue;
        const now = el.getBoundingClientRect();
        const dy = prevRect.top - now.top;
        if (Math.abs(dy) < 0.5) continue;
        if (!isVisible(now) && !isVisible(prevRect)) continue;
        el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
          duration: SPRING_SMOOTH.duration,
          easing: SPRING_SMOOTH.easing,
        });
      }
    } else {
      dropFromRef.current = null;
    }

    captureRects();
  }, [structureKey]);

  // Keep snapshot up to date after scroll or resize so FLIP always starts from real screen coords.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const sync = () => captureRects();
    list.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync, { passive: true });
    return () => {
      list.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
    };
  }, []);

  // Pointer drag-and-drop + press spring release.
  useEffect(() => {
    function releasePress() {
      const el = pressedElRef.current;
      pressedElRef.current = null;
      if (!el || !el.isConnected) return;
      const from = getComputedStyle(el).transform;
      el.classList.remove("pressing");
      if (!prefersReducedMotion() && from && from !== "none") {
        el.animate([{ transform: from }, { transform: "none" }], {
          duration: SPRING_BOUNCY.duration,
          easing: SPRING_BOUNCY.easing,
        });
      }
    }

    function updateDrop(d: DragSession) {
      const list = listRef.current;
      if (!list) return;
      const rect = list.getBoundingClientRect();
      const { x, y } = d;
      if (d.ghost) {
        d.ghost.style.transform = `translate(${x - d.x0}px,${y - d.y0}px) scale(1.04)`;
      }

      let point: TileDropPoint | null = null;
      let gap: HTMLElement | null = null;
      const movedSet = new Set(d.cueIds);

      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        if (y < rect.top + 28) list.scrollTop -= 9;
        else if (y > rect.bottom - 28) list.scrollTop += 9;

        const hit = document.elementFromPoint(x, y);
        gap = gapAt(list, hit, x, y);
        if (gap) {
          placeGapLabel(gap, x);
          point = gapPoint(gap, movedSet);
        } else {
          const candidate = rowTargetAt(list, hit, x, y);
          if (candidate && !movedSet.has(candidate.anchorCueId)) {
            point = candidate;
          }
        }
      }

      list.querySelectorAll(".prep-page-gap.over,.prep-tslot.over").forEach((el) => {
        if (el !== gap) el.classList.remove("over");
      });
      gap?.classList.toggle("over", !!point);

      if (d.line) {
        d.line.hidden = !point || point.newPage;
        if (point && !point.newPage) {
          d.line.style.left = `${point.x - 1.5}px`;
          d.line.style.top = `${point.top}px`;
          d.line.style.height = `${point.h}px`;
        }
      }
      d.drop = point;
    }

    function onMove(e: PointerEvent) {
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId) return;
      d.x = e.clientX;
      d.y = e.clientY;

      if (!d.active) {
        if (Math.hypot(d.x - d.x0, d.y - d.y0) < 5) return;
        d.active = true;
        releasePress();

        const state = useAppStore.getState();
        const selSet = new Set(
          state.selectedCueIds.length > 0
            ? state.selectedCueIds
            : state.selectedCueId
              ? [state.selectedCueId]
              : [],
        );
        d.cueIds = selSet.has(d.cueId)
          ? state.cues.filter((c) => selSet.has(c.id)).map((c) => c.id)
          : [d.cueId];

        setDraggingIds(new Set(d.cueIds));
        document.body.classList.add("padDrag");

        const line = document.createElement("div");
        line.className = "prep-drop-line";
        line.hidden = true;
        document.body.append(line);
        d.line = line;

        const sb = d.sourceEl.getBoundingClientRect();
        const ghost = d.sourceEl.cloneNode(true) as HTMLElement;
        ghost.classList.add("ghost");
        ghost.classList.remove("sel", "pressing", "lifting");
        ghost.querySelector(".prep-cut")?.remove();
        Object.assign(ghost.style, {
          left: `${sb.left}px`,
          top: `${sb.top}px`,
          width: `${sb.width}px`,
          height: `${sb.height}px`,
        });
        if (d.cueIds.length > 1) {
          const badge = document.createElement("span");
          badge.className = "prep-gcount";
          badge.textContent = String(d.cueIds.length);
          ghost.append(badge);
        }
        listRef.current?.append(ghost);
        d.ghost = ghost;

        if (!prefersReducedMotion()) {
          ghost.animate(
            [
              { scale: "0.962", boxShadow: "0 0 0 .5px #0000001f,0 1px 2px #0000000f" },
              { scale: "1" },
            ],
            { duration: SPRING_SNAPPY.duration, easing: SPRING_SNAPPY.easing },
          );
        }

        const follow = () => {
          if (dragRef.current !== d) return;
          updateDrop(d);
          d.rafId = requestAnimationFrame(follow);
        };
        d.rafId = requestAnimationFrame(follow);
      }

      updateDrop(d);
    }

    function finishDrag(e: PointerEvent) {
      releasePress();
      const d = dragRef.current;
      if (!d || d.pointerId !== e.pointerId) return;
      dragRef.current = null;
      cancelAnimationFrame(d.rafId);

      if (!d.active) return;

      if (e.type === "pointerup") {
        d.x = e.clientX;
        d.y = e.clientY;
        // Look for the drop target before padDrag comes off: the end slot only
        // stays open while padDrag is set.
        updateDrop(d);
      }
      document.body.classList.remove("padDrag");

      if (e.type === "pointerup") {
        if (d.ghost) {
          dropFromRef.current = { id: d.cueId, rect: d.ghost.getBoundingClientRect() };
        }
        if (d.drop) {
          captureRects();
          setTempPage(null);
          if (d.drop.newPage) revealNewPageRef.current = { id: d.cueIds[0], before: new Set() };
          reorderCuesWithPages(d.cueIds, {
            anchorCueId: d.drop.anchorCueId,
            before: d.drop.before,
            newPage: d.drop.newPage,
          });
        }
        ignoreClickRef.current = true;
        window.setTimeout(() => {
          ignoreClickRef.current = false;
        }, 0);
      }

      listRef.current?.querySelectorAll(".over").forEach((el) => el.classList.remove("over"));
      d.line?.remove();
      d.ghost?.remove();
      setDraggingIds(new Set());
    }

    function suppressClick(e: MouseEvent) {
      if (ignoreClickRef.current) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finishDrag, true);
    window.addEventListener("pointercancel", finishDrag, true);
    document.addEventListener("click", suppressClick, true);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finishDrag, true);
      window.removeEventListener("pointercancel", finishDrag, true);
      document.removeEventListener("click", suppressClick, true);
      if (dragRef.current) {
        cancelAnimationFrame(dragRef.current.rafId);
        dragRef.current.line?.remove();
        dragRef.current.ghost?.remove();
        document.body.classList.remove("padDrag");
        dragRef.current = null;
      }
    };
  }, []);

  // Sound files dragged in from outside: light up where they would land, and add them there.
  // The desktop app gets the files (with their position) from Tauri's native drop; the browser
  // dev mode only gets the HTML5 drag events, which it uses for the same visuals.
  useEffect(() => {
    let fileDropLine: HTMLDivElement | null = null;
    let audioDrag = false;

    function clearVisuals() {
      fileDropLine?.remove();
      listRef.current
        ?.querySelectorAll(".file-target")
        .forEach((b) => b.classList.remove("file-target"));
      setFileOver(false);
    }

    function showAt(x: number, y: number) {
      const list = listRef.current;
      if (!list) return;
      const { el, line } = fileDropAt(list, x, y);
      if (!el && !line && !document.elementFromPoint(x, y)?.closest(".prep-list")) {
        clearVisuals();
        return;
      }
      setFileOver(true);
      placeGapLabel(el, x);
      list.querySelectorAll(".file-target").forEach((b) => {
        if (b !== el) b.classList.remove("file-target");
      });
      el?.classList.add("file-target");
      if (line) {
        if (!fileDropLine) {
          fileDropLine = document.createElement("div");
          fileDropLine.className = "prep-drop-line";
        }
        if (!fileDropLine.isConnected) document.body.append(fileDropLine);
        Object.assign(fileDropLine.style, {
          left: `${line.x - 1.5}px`,
          top: `${line.top}px`,
          height: `${line.h}px`,
        });
      } else {
        fileDropLine?.remove();
      }
    }

    // Desktop: native drop with paths and position.
    let dispose: (() => void) | undefined;
    let alive = true;
    const isAudio = (p: string) => AUDIO_EXT.has(p.split(".").pop()?.toLowerCase() ?? "");
    void onFileDrop(
      (paths, at?: DropPoint) => {
        const audio = paths.filter(isAudio);
        const list = listRef.current;
        let target: DropTargetSpec | null = at && list ? fileDropAt(list, at.x, at.y).target : null;
        clearVisuals();
        audioDrag = false;
        if (!audio.length) return;
        const tp = tempPageRef.current;
        if (!target && tp) target = { anchorCueId: tp.anchorCueId, before: tp.before, newPage: true };
        captureRects();
        setTempPage(null);
        if (target?.newPage) {
          revealNewPageRef.current = { id: null, before: new Set(useAppStore.getState().cues.map((c) => c.id)) };
        }
        void addAudioPathsAt(audio, target);
      },
      (over, paths, at) => {
        if (paths) audioDrag = paths.some(isAudio);
        if (!over || !audioDrag) {
          clearVisuals();
          return;
        }
        if (at) showAt(at.x, at.y);
        else setFileOver(true);
      },
    ).then((fn) => {
      if (alive) dispose = fn;
      else fn();
    });

    // Browser dev mode: HTML5 drag events (visuals only; there are no real paths to add).
    function onDragOver(e: DragEvent) {
      if (!e.dataTransfer?.types.includes("Files")) return;
      if (!listRef.current) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      showAt(e.clientX, e.clientY);
    }

    function onDragLeave(e: DragEvent) {
      if (!e.relatedTarget) clearVisuals();
    }

    function onDrop(e: DragEvent) {
      clearVisuals();
      if (isTauri) return; // Tauri native onFileDrop handles actual filesystem paths.
      if (e.dataTransfer?.files?.length) {
        e.preventDefault();
        setStatusNotice("デスクトップ版ではファイルドロップで音源を追加できます");
      }
    }

    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      alive = false;
      dispose?.();
      clearVisuals();
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [setStatusNotice]);

  async function handleAddFiles(target: DropTargetSpec | null) {
    if (locked) return;
    if (!isTauri) {
      setStatusNotice("ブラウザ表示ではファイル選択はできません（デスクトップ版でお試しください）");
      return;
    }
    const paths = await pickAudioFiles(true);
    if (paths.length === 0) return;
    captureRects();
    setTempPage(null);
    if (target?.newPage) {
      revealNewPageRef.current = { id: null, before: new Set(useAppStore.getState().cues.map((c) => c.id)) };
    }
    await addAudioPathsAt(paths, target);
  }

  function openTempPage(anchorCueId: string, before: boolean) {
    if (locked) return;
    captureRects();
    setTempPage({ anchorCueId, before });
    window.requestAnimationFrame(() => {
      listRef.current
        ?.querySelector(".prep-tpage")
        ?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    });
  }

  function isCueSelected(cueId: string): boolean {
    if (selectedCueIds.length > 1) return selectedCueIds.includes(cueId);
    if (selectedCueId !== null) return cueId === selectedCueId;
    return selectedCueIds.includes(cueId);
  }

  function onRowPointerDown(e: React.PointerEvent<HTMLDivElement>, cueId: string) {
    if (locked || e.button !== 0 || !e.isPrimary) return;
    if ((e.target as HTMLElement).closest("button")) return;

    const rowEl = e.currentTarget;
    if (!prefersReducedMotion()) {
      rowEl.classList.add("pressing");
      pressedElRef.current = rowEl;
    }

    if (e.shiftKey || e.ctrlKey || e.metaKey) return;

    dragRef.current = {
      pointerId: e.pointerId,
      cueId,
      sourceEl: rowEl,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      active: false,
      cueIds: [],
      ghost: null,
      line: null,
      drop: null,
      rafId: 0,
    };
  }

  function renderHowLine(sound: Cue, missing: boolean) {
    if (missing) {
      const msg =
        cueLoadErrors[sound.id] === "unreadable"
          ? "音を読み込めません"
          : "ファイルが見つかりません";
      return (
        <span>
          <PrepIcon name="err" />
          {msg}
        </span>
      );
    }

    const parts: ReactNode[] = [];
    if (sound.startAction === "fade") {
      parts.push(
        <span key="s" data-tip="フェードイン">
          <PrepIcon name="fadein" />
          イン
        </span>,
      );
    } else if (sound.startAction === "switch") {
      parts.push(
        <span key="s" data-tip="切り替え">
          <PrepIcon name="switch" />
          切り替え
        </span>,
      );
    }

    if (sound.endAction === "fade") {
      parts.push(
        <span key="e" data-tip="フェードアウト">
          <PrepIcon name="fadeout" />
          アウト
        </span>,
      );
    } else if (sound.endAction === "pause") {
      parts.push(
        <span key="e" data-tip="一時停止">
          <PrepIcon name="pause" />
          一時停止
        </span>,
      );
    }

    return parts;
  }

  function renderTempPage(pageNumber: number, t: TempPageState) {
    const pos = t.before ? "before" : "after";
    return (
      <div className="prep-tpage" key={`temp-${pos}-${t.anchorCueId}`}>
        <div className="prep-phead">
          <span>{pageNumber} ページ</span>
          <button
            type="button"
            className="prep-phead-add tp-cancel"
            data-tip="この空のページをやめる"
            onClick={() => {
              captureRects();
              setTempPage(null);
            }}
          >
            やめる
          </button>
        </div>
        <div className="prep-group">
          <button
            type="button"
            className="prep-tslot"
            data-id={t.anchorCueId}
            data-pos={pos}
            aria-label={`${pageNumber} ページに音を追加`}
            onClick={() =>
              void handleAddFiles({
                anchorCueId: t.anchorCueId,
                before: t.before,
                newPage: true,
              })
            }
          >
            <PlusCircle />
            <span>音を追加</span>
          </button>
        </div>
      </div>
    );
  }

  function renderPageGap(anchorCueId: string, pos: "before" | "after") {
    const end = pos === "after";
    const label = end ? "新しいページを最後に作る" : "ここに新しいページを作る";
    return (
      <button
        type="button"
        className={`prep-page-gap${end ? " end" : ""}`}
        data-id={anchorCueId}
        data-pos={pos}
        aria-label={label}
        onClick={() => openTempPage(anchorCueId, !end)}
      >
        <span className="pg-box">
          <span className="t1">
            <PlusCircle />
            {end ? "新しいページ" : "ここに新しいページ"}
          </span>
          <span className="t2">ここに置くと新しいページ</span>
        </span>
      </button>
    );
  }

  let pageShift = 0;

  return (
    <div className="prep-list-pane">
    <div
      ref={listRef}
      className={`prep-list${draggingIds.size > 0 ? " dragging" : ""}${fileOver ? " file-over" : ""}`}
      aria-label="音源の一覧"
    >
      {pages.map((pg, pi) => {
        const firstCue = pg.pads[0].cue;
        const lastCue = pg.pads[pg.pads.length - 1].cue;
        const firstPos = byCueId.get(firstCue.id);
        const joinable = pi > 0 && firstPos?.start === "manual";

        const insertTempBefore =
          pi > 0 && tempPage !== null && tempPage.before && tempPage.anchorCueId === firstCue.id;
        if (insertTempBefore) pageShift = 1;

        const displayedPageNo = pi + pageShift + 1;

        return (
          <Fragment key={firstCue.id}>
            {pi > 0 &&
              (insertTempBefore
                ? renderTempPage(pi + 1, tempPage!)
                : renderPageGap(firstCue.id, "before"))}

            <div
              className={`prep-phead${joinable ? " joinable" : ""}`}
              data-head-id={firstCue.id}
            >
              <span>{displayedPageNo} ページ</span>
              {!locked && joinable && (
                <button
                  type="button"
                  className="prep-phead-join"
                  data-tip="前のページとつなげる"
                  onClick={() => {
                    captureRects();
                    togglePageBreak(firstCue.id);
                  }}
                >
                  <PrepIcon name="join" />
                  <span className="prep-trim">前のページとつなげる</span>
                </button>
              )}
              <button
                type="button"
                className="prep-phead-add prep-phead-expand"
                aria-label={displayedPageNo + " ページに音を追加"}
                data-id={lastCue.id}
                data-tip={`${displayedPageNo} ページの末尾に音を追加`}
                onClick={() =>
                  void handleAddFiles({
                    anchorCueId: lastCue.id,
                    before: false,
                    newPage: false,
                  })
                }
              >
                <PlusCircle />
                <span className="prep-add-width"><span><span className="prep-add-label">音を追加</span></span></span>
              </button>
            </div>

            <div className="prep-group">
              {pg.pads.map((pad, idx) => {
                const { cue, number } = pad;
                const sound = resolveCue(cues, cue);
                const state = progress[sound.id];
                const status = state?.status ?? "stopped";
                const endSec = sound.trimOutSec > 0 ? sound.trimOutSec : sound.duration;
                const span = Math.max(0.001, endSec - sound.trimInSec);
                const activePlayback = status === "playing" || status === "paused";
                const pct = activePlayback
                  ? Math.max(0, Math.min(100, ((state!.positionSec - sound.trimInSec) / span) * 100))
                  : 0;
                const missing =
                  missingCueIds.includes(sound.id) || sound.id in cueLoadErrors;
                const selected = isCueSelected(cue.id);
                const linkedNumber = cue.shortcutOf ? byCueId.get(cue.shortcutOf)?.number : undefined;
                const lifting = draggingIds.has(cue.id);
                const displayName = cueDisplayName(cue, sound);

                return (
                  <div
                    key={cue.id}
                    data-id={cue.id}
                    data-tip={displayName}
                    className={`prep-row${selected ? " sel" : ""}${missing ? " err" : ""}${
                      lifting ? " lifting" : ""
                    }`}
                    onPointerDown={(e) => onRowPointerDown(e, cue.id)}
                    onContextMenu={refEnabled && !locked ? (e) => {
                      e.preventDefault();
                      setPadMenu({ cueId: cue.id, x: e.clientX, y: e.clientY });
                    } : undefined}
                    onClick={(e) => {
                      if (ignoreClickRef.current) return;
                      selectCue(
                        cue.id,
                        e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "replace",
                      );
                    }}
                    onDoubleClick={(e) => {
                      if ((e.target as HTMLElement).closest("button")) return;
                      selectCue(cue.id, "replace");
                      void fireTrigger(cue.id);
                    }}
                  >
                    {!selected && activePlayback && (
                      <span
                        className={"prep-sweep " + status}
                        style={{ "--sweep-progress": pct + "%" } as CSSProperties}
                        aria-hidden="true"
                      />
                    )}

                    {!locked && idx > 0 && (
                      <button
                        type="button"
                        className="prep-cut"
                        aria-label="ここから次のページにする"
                        data-tip="ここから次のページ（Ctrl+Enter）"
                        onClick={(e) => {
                          e.stopPropagation();
                          captureRects();
                          togglePageBreak(cue.id);
                        }}
                      >
                        <span className="cutline" />
                        <span className="cutbtn">
                          <PrepIcon name="cut" />
                          分ける
                        </span>
                      </button>
                    )}

                    <span className="prep-top">
                      <span className="prep-no num">{number}</span>
                      <span className="prep-marks">
                        {!selected && status === "playing" && (
                          <svg className="prep-ic prep-playing" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="再生中">
                            <path d="M3 9.5h3.5L11 5.5v13l-4.5-4H3zM14.5 9.5a3.8 3.8 0 0 1 0 5M17.5 7a7.5 7.5 0 0 1 0 10" />
                          </svg>
                        )}
                        {!selected && status === "paused" && <span role="img" aria-label="一時停止中">‖</span>}
                        {sound.loop && (
                          <span data-tip="繰り返し">
                            <PrepIcon name="loop" />
                          </span>
                        )}
                        {sound.duckOthers && (
                          <span data-tip="重なる音を下げる">
                            <PrepIcon name="duck" />
                          </span>
                        )}
                      </span>
                    </span>

                    <span className="prep-nm">
                      <span className="prep-cuename">{displayName}</span>
                    </span>

                    <span className="prep-how">
                      {cue.shortcutOf && !missing ? (
                        <span><PrepIcon name="link" />{linkedNumber === undefined ? "連動" : linkedNumber + " と連動"}</span>
                      ) : renderHowLine(sound, missing)}
                    </span>
                  </div>
                );
              })}
            </div>
          </Fragment>
        );
      })}

      {cues.length > 0 &&
        (tempPage && !tempPage.before
          ? renderTempPage(pages.length + 1, tempPage)
          : renderPageGap(cues[cues.length - 1].id, "after"))}

      {cues.length === 0 && (
        <button
          type="button"
          className="prep-addrow"
          onClick={() => void handleAddFiles(null)}
        >
          <PlusCircle />
          <span>音を追加</span>
        </button>
      )}
      {refEnabled && !locked && padMenu && createPortal(
        <div className="prep-menu prep-pad-menu" ref={padMenuRef} role="menu" aria-label="パッドの操作">
          <button type="button" role="menuitem" onClick={() => {
            captureRects();
            addShortcutCue(padMenu.cueId);
            setPadMenu(null);
          }}>
            連動したパッドを作る
          </button>
        </div>,
        document.body,
      )}
    </div>
    </div>
  );
}
