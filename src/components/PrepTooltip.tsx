import { useEffect, useRef } from "react";

/**
 * Custom glass tooltip (`#jc-tip`) matching 準備画面の再現-ガラス.html.
 * Intercepts `[title]` and `[data-tip]` elements so the browser's default
 * white tooltip box never appears. For pad rows (`.prep-row`), the tooltip
 * only appears when the cue title is actually truncated.
 */
export function PrepTooltip() {
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tip = tipRef.current;
    if (!tip) return;

    let cur: HTMLElement | null = null;
    let text = "";
    let timer = 0;
    let mx = 0;

    function hide() {
      window.clearTimeout(timer);
      timer = 0;
      tip?.classList.remove("on");
      if (cur && cur.isConnected && cur.dataset.jcSavedTitle !== undefined) {
        cur.setAttribute("title", cur.dataset.jcSavedTitle);
        delete cur.dataset.jcSavedTitle;
      }
      cur = null;
      text = "";
    }

    function show() {
      if (!tip || !cur || !cur.isConnected || !text) return;
      tip.textContent = text;
      const r = cur.getBoundingClientRect();
      const tw = tip.offsetWidth;
      const th = tip.offsetHeight;
      let x = Math.min(Math.max(mx, r.left), r.right) - tw / 2;
      x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
      let y = r.bottom + 8;
      if (y + th > window.innerHeight - 8) {
        y = Math.max(8, r.top - th - 8);
      }
      tip.style.left = `${x}px`;
      tip.style.top = `${y}px`;
      tip.classList.add("on");
    }

    function onMouseOver(e: MouseEvent) {
      mx = e.clientX;
      const target = e.target as HTMLElement | null;
      const el = target?.closest<HTMLElement>("[data-tip],[title]") ?? null;
      if (el === cur) return;
      hide();
      if (!el) return;

      // Ignore elements inside the show screen (A08 handles its own tooltips).
      if (el.closest(".show-stage")) return;

      let t = el.getAttribute("data-tip") ?? el.getAttribute("title") ?? "";
      if (el.classList.contains("prep-row")) {
        const nm = el.querySelector<HTMLElement>(".prep-nm");
        t = nm && nm.scrollWidth > nm.clientWidth + 1 ? t : "";
      }

      const rawTitle = el.getAttribute("title");
      if (rawTitle !== null) {
        el.dataset.jcSavedTitle = rawTitle;
        el.removeAttribute("title");
      }

      cur = el;
      text = t;
      if (t) {
        timer = window.setTimeout(show, 500);
      }
    }

    function onMouseMove(e: MouseEvent) {
      mx = e.clientX;
    }

    function onMouseOut(e: MouseEvent) {
      if (!e.relatedTarget) hide();
    }

    document.addEventListener("mouseover", onMouseOver);
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseout", onMouseOut);
    const hideEvents = ["mousedown", "pointerdown", "keydown", "dragstart", "wheel"] as const;
    for (const ev of hideEvents) document.addEventListener(ev, hide, true);
    window.addEventListener("scroll", hide, true);

    return () => {
      hide();
      document.removeEventListener("mouseover", onMouseOver);
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseout", onMouseOut);
      for (const ev of hideEvents) document.removeEventListener(ev, hide, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  return <div id="jc-tip" ref={tipRef} role="tooltip" />;
}
