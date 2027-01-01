# 音声素材のクレジット

## 結論

**すべて自作（手続き生成）。外部素材は一切使っていない。CC0 の候補も未使用。**

| 用途 | ファイル | 生成方法 |
|---|---|---|
| BGM | `public/bgm/p3-upbeat-30s.mp3` | `modern/tools/audio/make_audio.py --variants P3 --only bgm`（104BPM・30.000 秒ループ） |
| 効果音 7 種 | `public/sfx/se.{deal,draw,play,ability,win,lose,error}.mp3` | `modern/tools/audio/make_sfx.py` |

- 生成スクリプトは Python 標準ライブラリと ffmpeg のみを使用（numpy / scipy / sox 不使用）
- 乱数を使わないため、同じスクリプトからは同じ音が再生成される（md5 一致を実測）
- 外部サービス（Kenney・Freesound 等）の素材は購入・取得していないため、**表示義務は無い**
- 将来 CC0 / CC BY の素材を入れる場合はこの表に追記し、CC BY は作者名と出典 URL を載せる

## 変更履歴

| 日付 | 内容 |
|---|---|
| 2026-11-30 | BGM を P3 upbeat に採用、効果音 7 種を生成。すべて自作であることを明記 |
