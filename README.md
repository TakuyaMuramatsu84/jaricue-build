# JariCue（ビルド用）

演劇のポン出しアプリ JariCue を、Windows と Mac 向けにビルドして配信するためのリポジトリです。
開発は別の非公開リポジトリで行っていて、ここにはビルドに要るソースだけを写しています。
ここへの変更は受け付けていません。

`v*` のタグを push すると `.github/workflows/release.yml` が動き、
Windows 版と Mac 版を作って署名し、自動更新の配信先に置きます。
