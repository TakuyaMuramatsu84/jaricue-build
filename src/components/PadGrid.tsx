import { useEffect, useState } from "react";
import { useAppStore } from "../store";
import { setAlwaysOnTop } from "../platform";
import { ShowStage } from "./ShowStage";

/** The show screen driven by pointer: pads only (A08). */
export function PadGrid() {
  const togglePad = useAppStore((s) => s.togglePad);
  const [onTop, setOnTop] = useState(true);

  useEffect(() => {
    setAlwaysOnTop(onTop).catch(console.error);
    return () => {
      setAlwaysOnTop(false).catch(console.error);
    };
  }, [onTop]);

  return (
    <ShowStage
      onClose={togglePad}
      previewControls={
        <label className="show-ontop">
          <input type="checkbox" checked={onTop} onChange={(e) => setOnTop(e.target.checked)} />
          常に最前面
        </label>
      }
    />
  );
}
