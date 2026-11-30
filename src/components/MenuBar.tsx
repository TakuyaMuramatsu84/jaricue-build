import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { isTauri, pickAudioFiles, revealAudioLog } from "../platform";

interface MenuItem {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  separator?: false;
  toggle?: false;
  action: () => void;
}
/** A feature's on/off switch, with its own settings one tap away. */
interface ToggleItem {
  toggle: true;
  label: string;
  enabled: boolean;
  onToggle: () => void;
  onSettings: () => void;
}
type Entry = MenuItem | ToggleItem | { separator: true };

/** Plain "sliders" glyph rather than a literal gear — easier to render crisply
    at 13px and matches the app's other hand-drawn monochrome icons. */
function SettingsIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" stroke="currentColor" fill="none" aria-hidden="true">
      <line x1="2" y1="4" x2="14" y2="4" strokeWidth="1.3" />
      <circle cx="10" cy="4" r="1.6" fill="currentColor" stroke="none" />
      <line x1="2" y1="8" x2="14" y2="8" strokeWidth="1.3" />
      <circle cx="6" cy="8" r="1.6" fill="currentColor" stroke="none" />
      <line x1="2" y1="12" x2="14" y2="12" strokeWidth="1.3" />
      <circle cx="11" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const store = useAppStore();

  useEffect(() => {
    if (!open) return;
    function onDocDown(e: PointerEvent) {
      if (!barRef.current?.contains(e.target as Node)) setOpen(null);
    }
    document.addEventListener("pointerdown", onDocDown);
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, [open]);

  // Show mode is a safety lock: nothing that could alter the sheet mid-performance.
  const locked = store.mode === "show";

  const menus: Array<{ id: string; label: string; items: Entry[] }> = [
    {
      id: "file",
      label: "ファイル",
      items: [
        { label: "新規作成", shortcut: "Ctrl+N", disabled: locked, action: store.newSheet },
        { label: "開く...", shortcut: "Ctrl+O", disabled: locked, action: store.openSheet },
        { separator: true },
        { label: "上書き保存", shortcut: "Ctrl+S", action: () => store.saveSheet(false) },
        { label: "名前を付けて保存...", shortcut: "Ctrl+Shift+S", action: () => store.saveSheet(true) },
        { separator: true },
        {
          label: "音源ごと書き出す...",
          disabled: !isTauri || locked || store.cues.length === 0,
          action: store.exportSheetWithAudio,
        },
        { separator: true },
        {
          // The log is only useful if it can be found and sent, so there has to
          // be a way in from the app itself.
          label: "読み込みの記録を開く",
          disabled: !isTauri,
          action: () => {
            void revealAudioLog().then(({ opened, dir }) => {
              if (!opened) {
                store.setStatusNotice(dir ? `読み込みの記録: ${dir}` : "読み込みの記録はまだありません");
              }
            });
          },
        },
      ],
    },
    {
      id: "edit",
      label: "編集",
      items: [
        {
          label: "音源を追加...",
          disabled: !isTauri || locked,
          action: async () => {
            const paths = await pickAudioFiles(true);
            if (paths.length) store.addCuesFromPaths(paths);
          },
        },
        { separator: true },
        {
          label: "元に戻す",
          shortcut: "Ctrl+Z",
          disabled: locked || store.undoStack.length === 0,
          action: store.undo,
        },
        {
          label: "やり直す",
          shortcut: "Ctrl+Shift+Z",
          disabled: locked || store.redoStack.length === 0,
          action: store.redo,
        },
        { separator: true },
        {
          label: "複製",
          shortcut: "Ctrl+D",
          disabled: locked || !store.selectedCueId,
          action: () => store.selectedCueId && store.duplicateCue(store.selectedCueId),
        },
        {
          label: store.selectedCueIds.length > 1 ? `削除 (${store.selectedCueIds.length})` : "削除",
          shortcut: "Delete",
          disabled: locked || store.selectedCueIds.length === 0,
          action: store.removeSelectedCues,
        },
        {
          label: "すべて選択",
          shortcut: "Ctrl+A",
          disabled: locked || store.cues.length === 0,
          action: () => {
            const all = store.cues.map((c) => c.id);
            useAppStore.setState({
              selectedCueIds: all,
              selectedCueId: all.length > 0 ? all[all.length - 1] : null,
            });
          },
        },
      ],
    },
    {
      id: "view",
      label: "表示",
      items: [
        { label: "準備モード", action: () => store.setMode("edit") },
        { label: "本番モード", action: () => store.setMode("show") },
        { separator: true },
        { label: "バーチャルパッド", shortcut: "Ctrl+P", action: store.togglePad },
      ],
    },
    {
      id: "custom",
      label: "カスタム設定",
      items: [
        {
          toggle: true,
          label: "押している間だけ音量を下げる",
          enabled: store.duckHoldEnabled,
          onToggle: () => store.setDuckHoldEnabled(!store.duckHoldEnabled),
          onSettings: () => store.setSettingsOpen(true),
        },
        {
          toggle: true,
          label: "キーボードモードで操作する",
          enabled: store.keyboardMode,
          onToggle: () => store.setKeyboardMode(!store.keyboardMode),
          onSettings: () => store.setSettingsOpen(true),
        },
        {
          toggle: true,
          label: "曲の途中で音量を変える",
          enabled: store.volumeEnvelopeEnabled,
          onToggle: () => store.setVolumeEnvelopeEnabled(!store.volumeEnvelopeEnabled),
          onSettings: () => store.setSettingsOpen(true),
        },
      ],
    },
  ];

  return (
    <div className="menubar" ref={barRef}>
      {menus.map((menu) => (
        <div className="menu" key={menu.id}>
          <button
            className={`menu-title${open === menu.id ? " open" : ""}`}
            onClick={() => setOpen(open === menu.id ? null : menu.id)}
            onPointerEnter={() => open && setOpen(menu.id)}
          >
            {menu.label}
          </button>

          {open === menu.id && (
            <div className="menu-popup">
              {menu.items.map((item, i) => {
                if ("separator" in item && item.separator) return <div className="menu-sep" key={i} />;

                if ("toggle" in item && item.toggle) {
                  return (
                    <div className="menu-item menu-item-toggle" key={i}>
                      <button
                        className="menu-item-toggle-btn"
                        onClick={() => item.onToggle()}
                      >
                        <span>{item.label}</span>
                        <span className={`menu-toggle-state${item.enabled ? " on" : ""}`}>
                          {item.enabled ? "オン" : "オフ"}
                        </span>
                      </button>
                      <button
                        className="menu-gear"
                        title="詳細設定"
                        onClick={() => {
                          setOpen(null);
                          item.onSettings();
                        }}
                      >
                        <SettingsIcon />
                      </button>
                    </div>
                  );
                }

                const menuItem = item as MenuItem;
                return (
                  <button
                    className="menu-item"
                    key={i}
                    disabled={menuItem.disabled}
                    onClick={() => {
                      setOpen(null);
                      menuItem.action();
                    }}
                  >
                    <span>{menuItem.label}</span>
                    {menuItem.shortcut && <span className="menu-shortcut">{menuItem.shortcut}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ))}

      <div className="menubar-title">
        {store.sheetName}
        {store.dirty && " *"}
      </div>

      <div className="menubar-modes">
        <button
          className={`mode-tab${store.mode === "edit" ? " active" : ""}`}
          onClick={() => store.setMode("edit")}
        >
          準備
        </button>
        <button
          className={`mode-tab${store.mode === "show" ? " active" : ""}`}
          onClick={() => store.setMode("show")}
        >
          本番
        </button>
      </div>
    </div>
  );
}
