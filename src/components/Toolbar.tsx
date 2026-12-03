import { useAppStore } from "../store";
import { pickAudioFiles, isTauri } from "../platform";

export function Toolbar() {
  const cues = useAppStore((s) => s.cues);
  const selectedCueIds = useAppStore((s) => s.selectedCueIds);
  const addCuesFromPaths = useAppStore((s) => s.addCuesFromPaths);
  const removeSelectedCues = useAppStore((s) => s.removeSelectedCues);
  const setBulkActionOpen = useAppStore((s) => s.setBulkActionOpen);

  const count = selectedCueIds.length;

  async function onAdd() {
    const paths = await pickAudioFiles(true);
    if (paths.length) addCuesFromPaths(paths);
  }

  return (
    <div className="toolbar">
      <button className="tool" onClick={onAdd} disabled={!isTauri} title="音源ファイルを追加（複数選択できます）">
        音源を追加
      </button>
      <button
        className="tool"
        disabled={count === 0}
        onClick={removeSelectedCues}
        title="選択中のキューを削除（Ctrl+クリック / Shift+クリックで複数選択、Delete キーでも削除できます）"
      >
        {count > 1 ? `削除 (${count})` : "削除"}
      </button>

      <span className="tool-sep" />

      <button
        className="tool"
        disabled={cues.length === 0}
        onClick={() => setBulkActionOpen(true)}
        title="始まり方・終わり方を、複数のキューにまとめて設定します"
      >
        まとめて動作を変更
      </button>
    </div>
  );
}
