import type { ReactNode } from "react";
import { END_ACTIONS, START_ACTIONS } from "../padLayouts";
import type { Cue, EndAction, StartAction } from "../types";
import { PmIcon } from "./prepIcons";

type ActionPatch = { startAction?: StartAction; endAction?: EndAction };
type FadeKey = "fadeInMs" | "fadeOutMs";

function common<T>(values: T[]): T | undefined {
  return values.every((value) => value === values[0]) ? values[0] : undefined;
}

function Segments<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: { value: T; label: string }[];
  value: T | undefined;
  onChange: (value: T) => void;
}) {
  return (
    <div className="ed-segments" role="group" aria-label={label}>
      {value === undefined && <span className="ed-mixed" aria-label="値が混在">—</span>}
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}>
          {option.value === "switch" ? "切り替え" : option.label}
        </button>
      ))}
    </div>
  );
}

function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  return <div className="ed-reveal" data-open={open} inert={!open}><div>{children}</div></div>;
}

function FadeRow({ label, ms, onChange }: {
  label: string;
  ms: number | undefined;
  onChange?: (ms: number) => void;
}) {
  const seconds = ms === undefined ? "—" : `${ms / 1000} 秒`;
  return (
    <div className="ed-fade-row">
      <span>{label}</span>
      <div className="ed-step" data-active={!!onChange}>
        <button type="button" aria-label={label + "を減らす"} disabled={!onChange || !ms}
          onClick={() => onChange?.(Math.max(0, ms! - 500))}><PmIcon name="minus" /></button>
        <span>{seconds}</span>
        <button type="button" aria-label={label + "を増やす"} disabled={!onChange || ms === undefined}
          onClick={() => onChange?.(ms! + 500)}><PmIcon name="plus" /></button>
      </div>
    </div>
  );
}

export function EdActions({ cues, previousSwitch, onActions, onSettings }: {
  cues: Cue[];
  previousSwitch?: Cue;
  onActions: (patch: ActionPatch) => void;
  onSettings?: (patch: Partial<Cue>) => void;
}) {
  const start = common(cues.map((cue) => cue.startAction));
  const end = common(cues.map((cue) => cue.endAction));
  const pause = common(cues.map((cue) => cue.pauseWithFade));
  const inMs = common(cues.map((cue) => cue.fadeInMs));
  const outMs = common(cues.map((cue) => cue.fadeOutMs));
  const setFade = (key: FadeKey) => onSettings && ((ms: number) => onSettings({ [key]: ms }));
  const pauseMs = (ms: number | undefined) => pause === false ? 0 : pause === true ? ms : undefined;
  const setPauseFade = (key: FadeKey, otherKey: FadeKey) => {
    if (pause !== false || !onSettings) return setFade(key);
    return (ms: number) => onSettings({ pauseWithFade: true, [key]: ms, [otherKey]: 0 });
  };
  const title = cues[0].title || cues[0].fileName || "この音";
  const previousTitle = previousSwitch && (previousSwitch.title || previousSwitch.fileName || "前の切り替えの音");

  return (
    <div className="ed-card">
      <section className="ed-action-field">
        <div className="ed-action-line">
          <span>鳴らし方</span>
          <Segments label="鳴らし方" options={START_ACTIONS} value={start}
            onChange={(value) => value !== start && onActions({ startAction: value })} />
        </div>
        <Reveal open={start === "fade"}>
          <FadeRow label="フェード" ms={inMs} onChange={start === "fade" ? setFade("fadeInMs") : undefined} />
        </Reveal>
        {onSettings && (
          <Reveal open={start === "switch"}>
            <div className="ed-switch-picture" role="img"
              aria-label={`${previousTitle ? previousTitle + "から" : ""}${title}へ切り替え`}>
              {previousTitle && <span title={previousTitle}>{previousTitle}</span>}
              <span title={title}>{title}</span>
            </div>
          </Reveal>
        )}
      </section>
      <section className="ed-action-field">
        <div className="ed-action-line">
          <span>止め方</span>
          <Segments label="止め方" options={END_ACTIONS} value={end}
            onChange={(value) => value !== end && onActions({ endAction: value })} />
        </div>
        <Reveal open={end === "fade"}>
          <FadeRow label="フェード" ms={outMs} onChange={end === "fade" ? setFade("fadeOutMs") : undefined} />
        </Reveal>
        <Reveal open={end === "pause"}>
          <FadeRow label="一時停止のフェード" ms={pauseMs(outMs)}
            onChange={setPauseFade("fadeOutMs", "fadeInMs")} />
          <FadeRow label="再開のフェード" ms={pauseMs(inMs)}
            onChange={setPauseFade("fadeInMs", "fadeOutMs")} />
        </Reveal>
      </section>
    </div>
  );
}
