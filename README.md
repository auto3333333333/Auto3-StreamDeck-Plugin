# StreamDeck Plugins

Auto3が作ったStream Deck用プラグインとアイコンパックをまとめています（回線モニター以外はWindows用）。

| 名前 | 内容 | 対応Stream Deck |
|---|---|---|
| [Bluetooth Battery](./battery-monitor) | Bluetooth機器やLogicool・Razer・SteelSeries製品のバッテリー残量をキーに表示 | 6.4以降 |
| [Auto3 Mouse DPI](./mouse-dpi) | Logitech・RazerマウスのDPI変更と表示、Windowsのマウス感度変更 | 7.1以降 |
| [回線モニター](./net-monitor) | 回線の応答時間・ロス率・通信速度をキーに表示（Windows・macOS） | 7.1以降 |
| [Colors & Shapes](./color-icons) | 色と基本図形のアイコンパック（144×144） | - |

## インストール方法

[Releases](../../releases)からファイルをダウンロードして、ダブルクリックしてください。

## ソースから使う場合

`battery-monitor` と `mouse-dpi` は、各 `.sdPlugin` フォルダーで `npm install --omit=dev` を実行してください。`net-monitor` は追加のインストールが不要です。

## 第三者ライブラリ

[THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) を参照してください。

## ライセンス

Copyright (c) 2026 Auto3. All rights reserved.
**改変および再配布(2次配布)は禁止します。** 詳しくは [LICENSE](./LICENSE) を参照してください。
