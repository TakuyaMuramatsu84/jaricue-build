import type { Cue } from "../types";
import { getPadPages } from "../types";
import { useAppStore } from "../store";

/* ---------- SVG icons (matching 準備画面の再現-ガラス.html) ---------- */

const SOLID_ICONS = {
  play: '<path d="M4.5 3v10l8-5z"/>',
  pause: '<rect x="3.5" y="3" width="3" height="10" rx=".6"/><rect x="9.5" y="3" width="3" height="10" rx=".6"/>',
  fadein: '<path d="M2.5 12.5h11v-9z"/>',
  fadeout: '<path d="M2.5 3.5v9h11z"/>',
  stop: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.2"/>',
} as const;

const LINE_ICONS = {
  err: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.6M8 11.1v.1"/>',
  chev: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  down2: '<path d="M3.5 6L8 10.5 12.5 6"/>',
  undo: '<path d="M5.5 3L2.5 6l3 3M2.8 6H10a3.5 3.5 0 010 7H7"/>',
  redo: '<path d="M10.5 3l3 3-3 3M13.2 6H6a3.5 3.5 0 000 7h3"/>',
  doc: '<path d="M3.5 2h6l3 3v9h-9zM9.3 2.2V5.2h3M5.8 8h4.6M5.8 10.8h4.6"/>',
  reload: '<path d="M13 8a5 5 0 11-1.5-3.55M12.7 1.9v2.9H9.8"/>',
  shelf: '<path d="M2 5h5.2M11.2 5H14M2 11h2.8M8.8 11H14"/><circle cx="9.2" cy="5" r="1.9"/><circle cx="6.8" cy="11" r="1.9"/>',
  spk: '<path d="M2.5 6h2.3L8 3.2v9.6L4.8 10H2.5zM10.5 5.8a3 3 0 010 4.4M12.2 4a5.5 5.5 0 010 8"/>',
  check: '<path d="M3.2 8.4l3.2 3.2 6.4-7"/>',
  loop: '<path d="M3 8a3 3 0 013-3h5.5M11.5 5L9.8 3.3M11.5 5L9.8 6.7M13 8a3 3 0 01-3 3H4.5M4.5 11l1.7-1.7M4.5 11l1.7 1.7"/>',
  link: '<path d="M6.8 9.2a2.6 2.6 0 003.7 0l2-2a2.6 2.6 0 00-3.7-3.7l-.7.7M9.2 6.8a2.6 2.6 0 00-3.7 0l-2 2a2.6 2.6 0 003.7 3.7l.7-.7"/>',
  duck: '<path d="M2.5 6.5h2L7.5 4v8L4.5 9.5h-2zM10.5 7v2M12.5 5.5v5"/>',
  switch: '<path d="M3 5.5h9M9.5 3l2.5 2.5-2.5 2.5M13 10.5H4M6.5 8l-2.5 2.5L6.5 13"/>',
  cut: '<path d="M8 2.5v11M5.2 5.5L3.5 8l1.7 2.5M10.8 5.5L12.5 8l-1.7 2.5"/>',
  join: '<path d="M8 2.5v11M3.5 5.5L5.2 8 3.5 10.5M12.5 5.5L10.8 8l1.7 2.5"/>',
  minus: '<path d="M3.5 8h9"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  help: '<circle cx="8" cy="8" r="6"/><path d="M6.2 6.2a1.8 1.8 0 113 1.3c-.8.6-1.2.9-1.2 1.8M8 11.4v.1"/>',
} as const;

export type PrepIconName = keyof typeof SOLID_ICONS | keyof typeof LINE_ICONS;

export function PrepIcon({ name, className }: { name: PrepIconName; className?: string }) {
  if (name in SOLID_ICONS) {
    return (
      <svg
        className={className ? `prep-ic ${className}` : "prep-ic"}
        viewBox="0 0 16 16"
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: SOLID_ICONS[name as keyof typeof SOLID_ICONS] }}
      />
    );
  }
  return (
    <svg
      className={className ? `prep-ic ln ${className}` : "prep-ic ln"}
      viewBox="0 0 16 16"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: LINE_ICONS[name as keyof typeof LINE_ICONS] }}
    />
  );
}

export function PlusCircle() {
  return (
    <span className="prep-plus" aria-hidden="true">
      <svg viewBox="0 0 16 16">
        <path d="M8 3.5v9M3.5 8h9" />
      </svg>
    </span>
  );
}

/** − ＋ の字の代わり。字は字体ごとに上下の位置がずれるので、線で描いて箱のまん中に置く。 */
export function PmIcon({ name }: { name: "minus" | "plus" }) {
  return <PrepIcon name={name} className="pm" />;
}

/* ---------- Apple-style spring curves (WAAPI linear()) ---------- */

export interface SpringCurve {
  easing: string;
  duration: number;
}

function buildSpring(response = 0.42, damping = 1): SpringCurve {
  const w = (2 * Math.PI) / response;
  const z = damping;
  const wd = w * Math.sqrt(Math.max(1e-6, 1 - z * z));
  const x = (t: number) =>
    z >= 1
      ? 1 - Math.exp(-w * t) * (1 + w * t)
      : 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
  let T = 0.05;
  while (T < 3 && !(Math.abs(1 - x(T)) < 0.002 && Math.abs(1 - x(T + 0.05)) < 0.002)) {
    T += 0.02;
  }
  const N = 48;
  const pts: number[] = [];
  for (let i = 0; i <= N; i++) pts.push(+x((T * i) / N).toFixed(4));
  pts[N] = 1;
  // linear() の緩急は Safari 17.2 から。それより古い WebKit（macOS 13.0 など）では animate() が
  // TypeError を投げて画面ごと消えるので、使えないときは近い cubic-bezier に替える。
  const easing = supportsLinearEasing() ? `linear(${pts.join(",")})` : "cubic-bezier(.2, .9, .3, 1)";
  return { easing, duration: Math.round(T * 1000) };
}

function supportsLinearEasing(): boolean {
  try {
    return typeof CSS !== "undefined" && CSS.supports("animation-timing-function", "linear(0, 1)");
  } catch {
    return false;
  }
}

export const SPRING_SMOOTH = buildSpring(0.42, 1);
export const SPRING_SNAPPY = buildSpring(0.36, 0.82);
export const SPRING_BOUNCY = buildSpring(0.5, 0.7);

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* ---------- Future store extension adapters + working fallbacks ---------- */

/**
 * Optional store actions assumed for atomic multi-cue / page-aware drag and
 * positioned file insertion. When not yet present on `useAppStore`, the
 * helpers below emulate them using the existing `moveCueToIndex`,
 * `togglePageBreak`, `updateCue`, and `addCuesFromPaths` actions.
 */
interface ExtendedPrepStore {
  moveCuesToIndex?: (cueIds: string[], dropIndex: number, options?: { newPage?: boolean; after?: boolean }) => void;
  addCuesFromPathsAt?: (paths: string[], insertIndex: number, options?: { newPage?: boolean; after?: boolean }) => Promise<void>;
}

export interface DropTargetSpec {
  anchorCueId: string;
  before: boolean;
  newPage: boolean;
}

export function reorderCuesWithPages(cueIds: string[], target: DropTargetSpec): void {
  const store = useAppStore.getState();
  const extended = store as typeof store & ExtendedPrepStore;
  const { cues } = store;
  const movedSet = new Set(cueIds);
  if (movedSet.size === 0 || movedSet.has(target.anchorCueId)) return;

  const anchorIndex = cues.findIndex((c) => c.id === target.anchorCueId);
  if (anchorIndex < 0) return;

  const dropIndex = target.before ? anchorIndex : anchorIndex + 1;
  if (extended.moveCuesToIndex) {
    extended.moveCuesToIndex(cueIds, dropIndex, { newPage: target.newPage, after: !target.before });
    return;
  }

  // Fallback using existing store actions (keeps src/store.ts untouched).
  const orderedIds = cues.filter((c) => movedSet.has(c.id)).map((c) => c.id);
  const { pages } = getPadPages(cues);
  const destPage = pages.find((p) => p.pads.some((pad) => pad.cue.id === target.anchorCueId));
  const destPageStart = destPage?.pads.find((pad) => !movedSet.has(pad.cue.id))?.cue;
  const anchorCue = cues[anchorIndex];
  const anchorHadBreak = anchorCue.pageBreak === true;

  // Track any page whose first cue is being moved out so the next surviving cue keeps its break.
  const pageBreakTransfers: string[] = [];
  for (let pi = 1; pi < pages.length; pi++) {
    const first = pages[pi].pads[0]?.cue;
    if (first?.pageBreak && movedSet.has(first.id)) {
      const nextSurvivor = pages[pi].pads.find((pad) => !movedSet.has(pad.cue.id))?.cue;
      if (nextSurvivor) pageBreakTransfers.push(nextSurvivor.id);
    }
  }

  // Special case: single cue staying in place but dropped onto a new-page slot
  // (e.g., dragging the last cue onto the bottom "＋ 新しいページ" button).
  if (orderedIds.length === 1 && target.newPage) {
    const from = cues.findIndex((c) => c.id === orderedIds[0]);
    const effectiveTo = dropIndex > from ? dropIndex - 1 : dropIndex;
    if (effectiveTo === from) {
      if (!cues[from].pageBreak) store.togglePageBreak(orderedIds[0]);
      return;
    }
  }

  // Move cues one by one relative to the anchor cue.
  for (let i = 0; i < orderedIds.length; i++) {
    const id = orderedIds[i];
    const current = useAppStore.getState().cues;
    const anchorNow = current.findIndex((c) => c.id === target.anchorCueId);
    if (anchorNow < 0) break;
    const targetIdx = target.before ? anchorNow : anchorNow + 1 + i;
    useAppStore.getState().moveCueToIndex(id, targetIdx);
  }

  // Reconcile pageBreak flags on the moved cues and affected page starts.
  const after = useAppStore.getState();
  for (const survivorId of pageBreakTransfers) {
    const idx = after.cues.findIndex((c) => c.id === survivorId);
    if (idx > 0 && !after.cues[idx].pageBreak) {
      after.updateCue(survivorId, { pageBreak: true });
    }
  }

  // Preserve automatic page start if cues were pulled out before the destination page.
  if (destPage && destPage !== pages[0] && destPageStart) {
    const afterPages = getPadPages(useAppStore.getState().cues).pages;
    const stillStarts = afterPages.some((p) => p.pads[0]?.cue.id === destPageStart.id);
    if (!stillStarts) {
      useAppStore.getState().updateCue(destPageStart.id, { pageBreak: true });
    }
  }

  // Clear pageBreak on all moved cues first, then apply target break rules.
  for (const id of orderedIds) {
    const c = useAppStore.getState().cues.find((x) => x.id === id);
    if (c?.pageBreak) useAppStore.getState().updateCue(id, { pageBreak: false });
  }

  const firstMovedId = orderedIds[0];
  const firstMovedIndex = useAppStore.getState().cues.findIndex((c) => c.id === firstMovedId);

  if (target.newPage) {
    if (firstMovedIndex > 0) {
      useAppStore.getState().updateCue(firstMovedId, { pageBreak: true });
    }
    if (target.before && anchorCue) {
      useAppStore.getState().updateCue(anchorCue.id, { pageBreak: true });
    }
  } else if (target.before && anchorHadBreak) {
    if (firstMovedIndex > 0) {
      useAppStore.getState().updateCue(firstMovedId, { pageBreak: true });
    }
    useAppStore.getState().updateCue(anchorCue.id, { pageBreak: false });
  }

  // Ensure the very first cue never carries pageBreak.
  const finalCues = useAppStore.getState().cues;
  if (finalCues.length > 0 && finalCues[0].pageBreak) {
    useAppStore.getState().updateCue(finalCues[0].id, { pageBreak: false });
  }

  useAppStore.setState({
    selectedCueIds: orderedIds,
    selectedCueId: orderedIds[orderedIds.length - 1] ?? null,
  });
}

export async function addAudioPathsAt(
  paths: string[],
  target: DropTargetSpec | null,
): Promise<void> {
  if (paths.length === 0) return;
  const store = useAppStore.getState();
  const extended = store as typeof store & ExtendedPrepStore;

  const anchorIndex = target ? store.cues.findIndex((c) => c.id === target.anchorCueId) : -1;
  const insertIndex = target && anchorIndex >= 0 ? (target.before ? anchorIndex : anchorIndex + 1) : store.cues.length;

  if (extended.addCuesFromPathsAt) {
    await extended.addCuesFromPathsAt(paths, insertIndex, { newPage: target?.newPage === true, after: target ? !target.before : false });
    return;
  }

  const prevIds = new Set(store.cues.map((c) => c.id));
  const anchorCue = target && anchorIndex >= 0 ? store.cues[anchorIndex] : null;
  const anchorHadBreak = anchorCue?.pageBreak === true;

  // addCuesFromPaths updates `cues` synchronously before its first await.
  const loadPromise = store.addCuesFromPaths(paths);
  const currentCues = useAppStore.getState().cues;
  const added = currentCues.filter((c) => !prevIds.has(c.id));

  if (added.length > 0 && target && anchorCue) {
    const needsMove = insertIndex < currentCues.length - added.length;
    if (needsMove) {
      for (let i = 0; i < added.length; i++) {
        const now = useAppStore.getState().cues;
        const aIdx = now.findIndex((c) => c.id === anchorCue.id);
        if (aIdx < 0) break;
        const dest = target.before ? aIdx : aIdx + 1 + i;
        useAppStore.getState().moveCueToIndex(added[i].id, dest);
      }
    }

    const firstAdded = added[0];
    const firstIdx = useAppStore.getState().cues.findIndex((c) => c.id === firstAdded.id);
    if (target.newPage) {
      if (firstIdx > 0) useAppStore.getState().updateCue(firstAdded.id, { pageBreak: true });
      if (target.before) useAppStore.getState().updateCue(anchorCue.id, { pageBreak: true });
    } else if (target.before && anchorHadBreak) {
      if (firstIdx > 0) useAppStore.getState().updateCue(firstAdded.id, { pageBreak: true });
      useAppStore.getState().updateCue(anchorCue.id, { pageBreak: false });
    }

    const finalCues = useAppStore.getState().cues;
    if (finalCues.length > 0 && finalCues[0].pageBreak) {
      useAppStore.getState().updateCue(finalCues[0].id, { pageBreak: false });
    }
  }

  if (added.length > 0) {
    useAppStore.setState({
      selectedCueIds: added.map((c) => c.id),
      selectedCueId: added[added.length - 1].id,
    });
  }

  await loadPromise;
}

export function cueDisplayName(cue: Cue, sound: Cue): string {
  return cue.title || sound.title || sound.fileName || "(音源未設定)";
}
