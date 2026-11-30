import { useAppStore } from "../store";
import { pickAudioFiles, isTauri } from "../platform";

export function Toolbar() {
  const cues = useAppStore((s) => s.cues);
  const selectedCueId = useAppStore((s) => s.selectedCueId);
  const selectedCueIds = useAppStore((s) => s.selectedCueIds);
  const addCuesFromPaths = useAppStore((s) => s.addCuesFromPaths);
  const removeSelectedCues = useAppStore((s) => s.removeSelectedCues);
  const moveCue = useAppStore((s) => s.moveCue);
  const togglePad = useAppStore((s) => s.togglePad);
  const setBulkActionOpen = useAppStore((s) => s.setBulkActionOpen);
  const keyboardMode = useAppStore((s) => s.keyboardMode);
  const toggleKeyboardVisible = useAppStore((s) => s.toggleKeyboardVisible);

  const count = selectedCueIds.length;
  const selectedIndex = selectedCueId ? cues.findIndex((c) => c.id === selectedCueId) : -1;
  const canMoveUp = count === 1 && selectedIndex > 0;
  const canMoveDown = count === 1 && selectedIndex >= 0 && selectedIndex < cues.length - 1;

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
        className="tool tool-icon"
        disabled={!canMoveUp}
        onClick={() => selectedCueId && moveCue(selectedCueId, -1)}
        title="選択中のキューを1つ前に移動"
      >
        ↑
      </button>
      <button
        className="tool tool-icon"
        disabled={!canMoveDown}
        onClick={() => selectedCueId && moveCue(selectedCueId, 1)}
        title="選択中のキューを1つ後ろに移動"
      >
        ↓
      </button>

      <span className="tool-sep" />

      <button className="tool" onClick={togglePad} title="バーチャルパッドを開く (Ctrl+P)">
        パッド
      </button>
      {keyboardMode && (
        <button className="tool" onClick={toggleKeyboardVisible} title="キーボードモードの画面を開く (Ctrl+K)">
          キーボード
        </button>
      )}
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
