// 更新マニフェスト latest.json を組み立てる。
// 使い方: node ci/make-latest-json.mjs <版> <ノートのファイル> <配信先の URL> <成果物のフォルダ>
//
// Mac のキーは darwin-aarch64 と darwin-x86_64 の 2 つ。
// 更新プラグイン（tauri-plugin-updater 2.10）は `{os}-{arch}-{installer}` → `{os}-{arch}` の順に探し、
// `darwin-universal` は見ない。ユニバーサル版 1 つを両方のキーから指す。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [version, notesFile, baseUrl, dir] = process.argv.slice(2);
if (!version || !notesFile || !baseUrl || !dir) {
  console.error("使い方: node ci/make-latest-json.mjs <版> <ノート> <URL> <フォルダ>");
  process.exit(1);
}

const sig = (name) => readFileSync(join(dir, `${name}.sig`), "utf8").trim();
const entry = (name) => ({ signature: sig(name), url: `${baseUrl}/${name}` });

const win = `JariCue_${version}_x64-setup.exe`;
const mac = `JariCue_${version}_universal.app.tar.gz`;

const manifest = {
  version,
  notes: readFileSync(notesFile, "utf8").trim(),
  pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  platforms: {
    "windows-x86_64": entry(win),
    "darwin-aarch64": entry(mac),
    "darwin-x86_64": entry(mac),
  },
};

writeFileSync(join(dir, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
