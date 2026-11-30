# 音楽生成AIの導入評価（決定メモ）

2026-11-30 作成。**調査と判断材料のみ**。モデルのダウンロード・課金・契約・アプリ本体の変更はしていない。
対象は `modern/`（React Router v7 SSR + Cloudflare Workers + ブラウザ）の BGM / 効果音。
実装の現状は [audio-plan.md](./audio-plan.md) §11（手続き生成で試作済み）。

表記ルール（`audio-plan.md` と同じ）

- **実測**: この環境でコマンドを実行して得た値
- **一次資料**: 提供元の公式ページ・規約・料金ページを 2026-11-30 に取得して読んだ
- **二次資料**: 第三者の集計・解説（公式で裏が取れていない）
- **未確認**: 取得できていない

---

## この文書の結論（先に読む）

| 問い | 結論 |
|---|---|
| **1. ランタイムに組み込む**（ゲーム中にAIで曲を生成） | **不採用（確定）** |
| **2. 制作工程に使う**（オフラインで素材を作り、MP3を同梱） | **Phase 1 は不採用。条件付きの「差し替え候補」として保留** |
| 今すぐやること | **A（手続き生成）のまま**。AI は「A の音が好みに合わなかった場合」の比較にだけ使う |
| 最初に試すなら | **Stable Audio（$0.08/生成、無料25クレジット＝3回）** か **Suno Pro（$10/月、20ダウンロード、Loop モードあり）** |

理由の要約:

- ゲームが求めるのは **30〜90 秒のシームレスループ**で、しかも **再生成できること**。この2軸で A は実測済み（継ぎ目 0.16×、固定シードで md5 一致、再生成 4.91 秒）で、AI はどちらも未達または未検証。重みをどう振っても A が最上位になる（§2 の感度分析）。
- 費用は **どの選択肢も $0〜$20 で、判断軸にならない**。差が付くのは品質・ループ・ライセンス・再現性。
- ライセンスは「商用可」だけでは足りず、**ゲームへの同梱・再配布・解約後も維持**が要る。ここを明文で満たすのは Stability AI（Stable Audio）が最も明快。Suno は満たすがダウンロード上限と規約変更リスクがある。
- ランタイム利用は、コスト以前に **Suno に公開APIが無い**（2026-11-30 時点でパートナー限定ベータ）。公開APIのある ElevenLabs / Stability / Google でも、ネットワーク・障害・規約変更をゲームの動作条件に持ち込むことになる。

---

## 1. 2つの「入れる」は別物として扱う

| | 1. ランタイム組込み | 2. 制作工程 |
|---|---|---|
| 何を入れるか | ゲーム実行中にAPI/モデルを呼ぶ | 手元で作って MP3 を `public/` に置く |
| 生成タイミング | 対戦開始時・曲切れ時 | 開発時（1回だけ） |
| 生成回数 | プレイヤー数 × セッション数（無限） | 作り直すときだけ |
| 失敗時 | 無音・遅延・課金事故 | 作り直せばよい |
| 成果物への影響 | ゲームが外部サービスに依存する | 依存しない（同梱したMP3だけ） |
| 必要なもの | APIキー、レート制限対策、課金上限、フォールバック | 生成ツール（1回） |
| この評価 | **§6.1 で不採用** | **§6.2 で条件付き保留** |

ユーザーの意図は後者に近いという前提で書いているが、**前者の結論も独立に出した**（§6.1）。

---

## 2. 評価軸と重み

| 軸 | 重み | なぜこの重みか |
|---|---|---|
| チルい曲が作れるか | 20% | 目的そのもの。ただし「チル」の最終判定は人の耳（数値では決められない） |
| **ループ適性** | **25%** | 30秒ループを数分〜数十分鳴らす。継ぎ目が目立つとゲームとして成立しない。最大の重み |
| ライセンスの明確さ | 20% | 商用・同梱・再配布が明文で無いと、後で公開範囲を変えた時に破綻する（`audio-plan.md` §4.3 の方針） |
| 費用 | 10% | 8本しか作らないので、$0〜$20 の差は判断軸にならない |
| 再現性 | 10% | 作り直し・微調整が効くか。AI は基本できない |
| 運用負荷 | 10% | 契約・鍵・レート制限・障害時の代替 |
| プライバシー / 依存 | 5% | 音の生成を外部に依存する是非。ゲーム自体は既に Cloudflare 依存なので相対的に小さい |

---

## 3. 比較表（軸 × 選択肢）

○=3 / △=2 / ×=1 で素点を置き、重みを掛けた値も出す（計算は `python3` で実行）。

| 軸（重み） | A 手続き生成（現状） | B CC0素材 | C ローカルAI（CPU） | D レンタルGPU | E クラウドAPI |
|---|---|---|---|---|---|
| チル品質 20% | △ 帯域はCC0チル曲と±2.0dB一致（実測）。**楽曲としての良さは人の耳で未評価** | ○ 本物の曲。OGA に実在確認済み（`audio-plan.md` §11.8） | △ ACE-Step は「商用モデル超え」と主張（一次資料）だが**この環境で聴けない** | △ 同左（C と同じモデル） | ○ Suno / ElevenLabs は商業品質。Stable Audio はチル寄りか未確認 |
| **ループ適性 25%** | ○ **継ぎ目 0.16×（WAV）/ 0.23×（MP3）＝曲中の通常のサンプル差より小さい**（実測）。30.000 秒ちょうど | △ 97秒の曲を30秒で切ると継ぎ目 **0.81×**（実測）。テンポ・長さを設計できない | × 生成曲は基本イントロ→アウトロ構造。継ぎ目処理は repaint か DAW の手作業 | × 同左 | △ **Suno Sounds に Loop モード（BPM/キー指定）あり**（一次資料）。ただし長さ上限と継ぎ目は未確認 |
| ライセンス 20% | ○ **自作。素材由来の権利が無い** | △ CC0 だが**素材ごとに個別確認**、再配布条件はバラバラ | ○ ACE-Step 1.5 は MIT、HeartMuLa は Apache-2.0（HF API で確認）。**MusicGen は CC-BY-NC-4.0 で商用不可** | ○ モデル次第（C と同じ） | △ 明文はあるが条件付き。**規約は変わる**（Suno は 2026-09-03 に改定） |
| 費用 10% | ○ **$0**（実測 4.91 秒/4本） | ○ $0 | ○ $0（現金）。ただし 4〜8 時間のマシン時間 | △ $0.20〜$0.77 / 8本（実測レートで計算） | △ $0.60〜$19.99 / 8本 |
| 再現性 10% | ○ **固定シード。同じ入力から同じバイト列**（md5 一致） | ○ ファイルを固定すれば同じ曲 | △ シード固定で再現可（ACE-Step は ODE 決定論的）。環境差は残る | △ 同左 | × **基本的に再生成不可**。同じ曲は二度と出ない |
| 運用負荷 10% | ○ python3 + ffmpeg のみ。既に動作 | △ 出所台帳・DL・ライセンス確認の手間 | × 10〜16GB のモデル、PyTorch、CPU で 30〜60 分/曲 | × 鍵・インスタンス起動・ストレージ課金・CUDA 環境 | △ APIキー・レート制限・規約変更の追跡 |
| プライバシー/依存 5% | ○ 完全ローカル | ○ 完全ローカル | ○ 完全ローカル | ○ 自前インスタンス | × 音の生成を外部サービスに依存 |
| **加重合計（/3.00）** | **2.80** | 2.45 | 2.00 | 1.90 | 2.05 |

### 感度分析（重みを変えても結論が変わらないか）

| 重みの変え方 | A | B | C | D | E |
|---|---|---|---|---|---|
| 基本（上表） | **2.80** | 2.45 | 2.00 | 1.90 | 2.05 |
| ループ 25% → 10%（品質とライセンスを厚く） | **2.75** | 2.55 | 2.25 | 2.15 | 2.05 |
| ライセンス 40%（法務重視） | **2.85** | 2.30 | 2.20 | 2.15 | 2.05 |

**どの振り方でも A が最上位。** 素点は主観だが、差が付いているのは「ループ」「再現性」「運用」の3軸で、いずれも**実測できる軸**。この3軸の実測値が A の優位を決めている。

---

## 4. この環境の実測（2026-11-30）

| 項目 | 実測値 | コマンド / 出所 |
|---|---|---|
| GPU | **なし**（`nvidia-smi` が command not found） | `nvidia-smi` |
| CPU | AMD Ryzen 5 7640HS w/ Radeon 760M、12 スレッド | `lscpu` |
| RAM | 合計 24GB / 空き 14GB | `free -g` |
| ffmpeg | 8.0.1-3ubuntu2（`sine` / `anoisesrc` / `aecho` / `chorus` / `tremolo` あり） | `ffmpeg -version` |
| sox / numpy / scipy | **なし** | `which sox` / `import numpy` |
| **A の再生成** | **4.91 秒で 4 本**（BGM 1 + SFX 3）、**maxrss 200,640KB** | `/usr/bin/time -f ... python3 modern/tools/audio/make_audio.py` |
| A の出力サイズ | BGM **360,803 B** / se.play 3,134 B / se.draw 6,269 B / se.win 23,510 B（`audio-plan.md` §11.4 と完全一致） | `ls -l modern/cache/audio-proto/` |
| A の md5 | `bgm_chill_30s.mp3` = `dfa3adc7d4a4fd533b7d4278d98f1669` | `md5sum` |

**A は今日この環境で再現した。** 数値は 2026-11-30 04:06 の試作時と 1 バイトも変わらない（同じ入力→同じ出力）。

### 4.1 モデルの実サイズ（Hugging Face API で取得）

ダウンロードはしていない。`https://huggingface.co/api/models/<repo>?blobs=true` の `siblings[].size` の合計。

| モデル | ライセンス | リポジトリ合計 | 最大ファイル | 商用可否 |
|---|---|---|---|---|
| `facebook/musicgen-small` | **cc-by-nc-4.0** | **5.81 GB** | 2.36 GB | **不可（非商用）** |
| `facebook/musicgen-medium` | **cc-by-nc-4.0** | **11.96 GB** | 8.04 GB | **不可（非商用）** |
| `HeartMuLa/HeartMuLa-oss-3B-happy-new-year` | apache-2.0 | **15.75 GB** | 4.94 GB | 可 |
| `ACE-Step/Ace-Step1.5` | **mit** | **10.09 GB** | 4.79 GB | 可 |
| `ACE-Step/acestep-v15-xl-turbo-diffusers` | mit | **11.11 GB** | 4.99 GB | 可 |

**すべて 2GB を超えるため、指示なしにはダウンロードしていない**（今回の制約）。CPU 推論の実測はこの理由で行っていない。

### 4.2 公式要件との突き合わせ（重要な訂正）

| 主張 | 出所 | 判定 |
|---|---|---|
| HeartMuLa は **NVIDIA GPU 必須**、最小 16GB VRAM（FP16量子化）/ 推奨 24GB、**RAM 32GB 以上**、重み約12GB | <https://heart-mula.com/install>（2026-11-30 取得） | **一次資料**。本機は NVIDIA 無し・RAM 24GB で**要件を満たさない** |
| HeartMuLa は `--lazy_load` で **8GB VRAM**、3B のピーク 6.2GB | GitHub README / Hermes skill | 一次資料だが上記と矛盾。**最良ケースの数字**として扱う |
| HeartMuLa を CPU 実行すると **1曲 30〜60分**、RAM 12GB+ 必要 | Hermes skill `heartmula` | 二次資料。**公式は CPU を「非対応」と明記**（macOS 非対応＝CUDA 前提） |
| ACE-Step 1.5 は **CPU もサポート**、DiT-only なら VRAM 4GB、ディスク約10GB | <https://ace-step.github.io/ACE-Step-1.5/en/INSTALL> | 一次資料。**CPU は「大幅に遅い」とのみ記載で数値なし（未確認）** |
| ACE-Step は A100 で 1曲 2秒未満、RTX 3090 で 10秒未満 | <https://github.com/ace-step/ACE-Step-1.5/> | 一次資料（GPU 前提）。**CPU の数値は無い** |
| HeartMuLa の RTF ≈ 1.0、出力 48kHz stereo MP3 | GitHub README / skill | 一次資料。RTF 1.0 は**GPU 前提** |

---

## 5. コスト表

### 5.1 1曲あたり

| 選択肢 | 1曲（30秒）あたり | 根拠 |
|---|---|---|
| A 手続き生成 | **$0**（0.6 秒/曲相当。実測 4.91 秒/4本） | 実測 |
| B CC0素材 | **$0**（加工 1 回） | — |
| C ローカルAI | **$0**（現金）。時間は GPU で数分、CPU で 30〜60 分/曲 | 二次資料 |
| D レンタルGPU（RunPod RTX 4090 $0.89/hr） | **$0.0074**（RTF 1.0 で 30 秒生成） / **$0.059**（4分曲） | 料金は一次資料、RTF から計算 |
| D レンタルGPU（RunPod RTX 3090 $0.50/hr） | $0.0042 / $0.033 | 同上 |
| D レンタルGPU（Vast.ai 4090 中央値 $0.49/hr） | $0.0041 / $0.033 | 二次資料（2026-11-29/30 の集計） |
| D Colab Pro | 月 $9.99（100 CU、T4 で約 80〜90 時間）→ 実質 $0.01/曲以下 | 二次資料（2026 年の実測記事） |
| E ElevenLabs Music | **$0.075**（$0.15/分 × 0.5分） | 一次資料 |
| E Stable Audio | **$0.08**（8 クレジット、長さ無関係の定額） | 一次資料 |
| E Google Lyria 3.5 | **$0.08** | 一次資料 |
| E Suno Pro | 枠内 $0（$10/月に 20 ダウンロード込み） | 一次資料 |
| E HeartMuLa Web Pro | 枠内 $0（$19.99/月に約41曲） | 一次資料 |
| E Mubert Ultra | 枠内 $0（$89/月、年払 $43.75/月） | 一次資料 |

### 5.2 Phase 1 の 8 本を作る場合の総額

「8本」= BGM 1 + SFX 7（`audio-plan.md` §1.9）。実際には AI は BGM 向きで、SFX は A の方が早くて揃う。**BGM 1本だけ AI** の列も併記する。

| 選択肢 | 8本すべて | BGM 1本だけ | 補足 |
|---|---|---|---|
| A | **$0** | **$0** | 実測 4.91 秒 |
| B | **$0** | **$0** | DL とライセンス確認の手間のみ |
| C（CPU） | **$0** / 4〜8 時間 | $0 / 30〜60 分 | RAM 32GB 要件で本機は HeartMuLa 不可 |
| D（RunPod 4090） | **$0.36**（30秒生成×8 + セットアップ20分）<br>**$0.77**（4分曲×8 + 同） | $0.30（セットアップ込み） | 1時間未満は切り上げで $0.89 になる |
| D（Vast.ai 4090） | **$0.20** / $0.42 | $0.16 | ストレージ・通信は別途 |
| D（Colab Pro） | **$9.99**（1ヶ月、枠内） | $9.99 | 無料枠は T4 が空いていれば $0 |
| E（ElevenLabs） | **$0.60** + プラン $6/月 | $0.075 + $6 | Starter 以上で商用可 |
| E（Stable Audio） | **$0.64** | $0.08 | 無料 25 クレジット = $0.25（3 回分） |
| E（Lyria 3.5） | **$0.64** | $0.08 | Gemini API 有料枠が必要 |
| E（Suno） | **$10**（Pro 1ヶ月、20DL 枠） | $10 | 年間 $96 |
| E（HeartMuLa Web） | **$19.99**（Pro 1ヶ月、約41曲） | $19.99 | 年間 $9.99/月 |
| E（Mubert） | **$43.75〜$89** | 同左 | アプリ/ゲーム利用は Ultra のみ |

**結論: 8本の総額は $0〜$20。** 差額は最大 $20 で、判断軸にならない。**コストで選ぶ問題ではない。**

---

## 6. 推奨

### 6.1 ランタイムに組み込む → 不採用（確定）

やらない理由を、コスト以外から挙げる。

1. **Suno に公開APIが無い。** `platform.suno.com` はサインイン画面のみで、公開ドキュメント・セルフサーブのキー・料金表が無い（2026-11-27 時点の第三者調査、および 2026-10 の報道）。**Suno を使うランタイム設計は今日作れない。**
2. **生成は「待てる処理」ではない。** 対戦開始時に 30 秒の曲を作るには数秒〜数十秒かかり、失敗もする。同梱した MP3 なら 0 秒・100% 成功。
3. **課金がセッション数に比例する。** 制作工程なら 8 本で終わり。ランタイムだと試合ごと・プレイヤーごとに $0.08〜$0.15 が発生し、上限設計とレート制限が要る。
4. **ゲームがネットワークと規約に依存する。** API 障害・価格改定・規約変更・サービス終了が、そのままゲームの不具合になる。
5. **再現性がゼロ。** 同じ対局でも毎回違う曲になる（それは演出としては魅力だが、テストできない）。

「ランタイムでしか得られない価値」（例えばプレイヤーの操作に曲が反応する）が要件になったら再評価する。今の要件（短いループBGMと短い効果音）には無い。

### 6.2 制作工程に使う → Phase 1 は不採用、条件付きで保留

**今の Phase 1 は A のまま**にする。ただし「A で作った曲が好みに合わない」可能性は残るので、**BGM 1 本の比較用に E を 1 回だけ試す**のは合理的。試すなら次の順。

1. **Stable Audio**（$0.08/回、無料 25 クレジット = 3 回）
   - ライセンスが最も明快（ゲームへの埋め込みを Free プランでも明示的に許可）
   - 定額 8 クレジットで長さ自由（最大 3 分 / 3.0 は 6 分 20 秒）
   - 透かしは「無い」と明言、ただし C2PA の来歴メタデータは付く（消してはいけない）
2. **Suno Pro**（$10/月、20 ダウンロード）
   - **Loop モード（BPM・キー指定）がある**唯一の確認できた選択肢
   - ただしダウンロード枠（20/月）と、2026-09-03 の規約改定のような変更リスクがある
   - 出力は「ダウンロードしたものだけ」商用可。**ダウンロードしないと権利が無い**
3. ElevenLabs（$0.15/分、API あり）は、**ランタイムではなく制作工程でも使える**が、セルフサーブ枠の Media Rights は「映画・TV・ラジオ・Studio Game を除く」。インディーゲーム（年間売上 $50万未満）は対象内なので、**規模が大きくなったら 60 日以内にプラン変更が必要**という条件付き。

**採用しない理由（今の時点）**

- ループ適性の実測が無い。AI 曲の継ぎ目を測るには生成が必要で、無料枠 3 回では足りない（候補ごとに複数回試す必要がある）。
- 再現性が無いので、聴いて気に入っても「少しだけ直す」ができない。A は 4.91 秒で何度でも作り直せる。
- A が既に「CC0 のチル曲と帯域 ±2.0dB」まで来ている（実測）。AI に期待する差分は「音色の説得力」だけで、それは**聴いて決めるしかない**。だから「今すぐ採用」ではなく「比較してから」。

### 6.3 B と C の扱い

- **B（CC0）は残す。** A が好みに合わない時の現実的な逃げ道。OGA の実在候補は `audio-plan.md` §11.8 に URL 付きで残してある。欠点は継ぎ目（30秒で切ると 0.81×、実測）と、テンポ・長さを設計できないこと。
- **C（ローカルAI）は今の環境では不成立。**
  - HeartMuLa: 公式が **NVIDIA CUDA 必須・VRAM 16GB 以上・RAM 32GB 以上**。本機は該当しない。
  - MusicGen: 重みが **CC-BY-NC-4.0 で商用不可**。ゲームに同梱する用途では選択肢にならない。
  - ACE-Step 1.5: **MIT で商用可、CPU もサポート**。将来 GPU を積むなら第一候補。ただし CPU の速度は**未公表で未測定**（モデル 10GB で 2GB ゲートを超えるため今回は取得していない）。
- **D（レンタルGPU）は C の実行手段であって独立の選択肢ではない。** 8 本作るだけなら $0.20〜$0.77 で、金額は問題ない。問題は「10GB のモデルを落として CUDA 環境を作る手間」が、A の 4.91 秒に対して割に合うか。**GPU を借りるなら ACE-Step を 30 秒ループで試す**のが唯一意味のある使い方。

---

## 7. どうなったら採用するか（品質バー）

AI 生成曲を BGM に採用する条件。**すべて満たした場合のみ**採用する。

| # | 条件 | 合格ライン | 現状 |
|---|---|---|---|
| 1 | 継ぎ目の段差 | `\|x[0]-x[N-1]\|` が曲中の隣接差 p99.9 の **0.3 倍以下** | A は 0.16×（WAV）/ 0.23×（MP3）。**AI は未測定** |
| 2 | 長さが小節グリッドに乗る | 例: 64BPM × 8小節 = 30.000 秒ちょうど（サンプル数で端数なし） | A は 1,323,000 サンプルで一致。**AI は秒指定のみで小節保証なし** |
| 3 | 帯域バランス | CC0 チル曲との差が各帯域 **±3dB 以内** | A は ±2.0dB（実測） |
| 4 | サイズ | 96kbps モノラルで **30 秒 ≤ 400KB** | A は 353KB。AI は 48kHz ステレオ（HeartMuLa）で 1MB 超になりやすい |
| 5 | 聴感 | **5 回連続再生で、聴いた人が継ぎ目を指摘できない**（3人中2人） | 未実施。**これが最終判定** |
| 6 | ライセンス | 商用利用・**ゲームへの同梱**・再配布が文書で明記され、**解約後も維持**される | Suno/ElevenLabs/Stable は条件付きで可。Mubert は Ultra のみ |
| 7 | 再現性 | シードとパラメータで同一出力、または素材をリポジトリ外に固定保存して再取得不可でも困らない | A は md5 一致。AI は素材保存が必須 |

**撤退条件**: 規約変更でゲーム同梱が不許可になったら、**即座に A に戻す**。そのために A の生成スクリプト（`modern/tools/audio/make_audio.py`）は消さない。

---

## 8. ライセンスの要点（条文ベース）

| 提供元 | 商用 | ゲーム同梱 | 帰属表示 | 注意 |
|---|---|---|---|---|
| **Suno** | Pro 以上で可（Free は不可） | 可（「film, tv, or video games に使える」と明記） | 不要 | **ダウンロードした出力だけ**商用可。Free は生涯 7 回の trial DL で商用不可。透かし・指紋の除去禁止。著作権を保証しない |
| **ElevenLabs** | Starter 以上で可 | 可（Indie Game = 年間売上 $50万未満）。**Studio Game は Enterprise** | Free のみ必要 | 出力を集めて「Music Library」を作る行為は禁止。売上基準を超えたら 60 日以内に移行 |
| **Stability AI** | 可（Free プランでも可） | **可（明示的に許可）** | 不要 | 可視・不可視の透かしは付けないと説明（二次資料）。ただし **C2PA の来歴メタデータは付く**（除去禁止）。権利は "(if any)" の譲渡で著作権を保証しない |
| **Google Lyria 3.5** | 可（有料枠） | 明記は未確認 | 不要 | **SynthID 透かしが全出力に付き、改変後も残る** |
| **Mubert** | Pro 以上で可（Creator は非商用） | **Ultra のみ**（$89/月） | Free のみ | Free は可聴透かしが入る |
| **HeartMuLa（Web）** | Starter は**個人利用のみ**。Pro $19.99 で商用（ゲーム含む） | Pro で可 | 不要 | OSS 版（Apache-2.0）は自前実行なら制限なし |
| **MusicGen（重み）** | **不可**（CC-BY-NC-4.0） | 不可 | — | 非商用限定。ゲーム同梱は不可 |
| **ACE-Step 1.5** | 可（MIT） | 可 | 不要 | 出力そのものの権利はモデル側で保証されない |

---

## 9. 未確認事項（次に確認すること）

1. **AI 生成曲の 30 秒ループ継ぎ目の実測値**。今回はモデルを取得していないため測れていない。§7 の条件 1 は未達のまま。
2. **ACE-Step 1.5 の CPU 推論速度（RTF）**。モデルが 10.09GB で 2GB ゲートを超えるため未取得。測るなら承認後に 5〜10 秒生成で 1 回だけ。
3. **Stable Audio に「ループ生成」モードがあるか**。continuation / inpainting は文書にあるが、シームレスループ専用の指定は確認できていない。
4. **Suno Sounds の Loop の最大長と、そのループが本当にシームレスか**。リリースノートには「Loop（seamless repeating clip）」とあるが、長さの上限と実測は未確認。
5. **ElevenLabs Music の生成レイテンシ**（ランタイム検討時に効く）。
6. **各社の料金・規約は変わる**。本評価の数値はすべて **2026-11-30 時点**。特にSuno は 2026-09-03 に規約を改定し、ダウンロードに月次上限を入れている。半年後に再利用する場合は再取得が必要。
7. 為替。本評価は USD 建て（円換算はしていない）。

---

## 10. 決定事項（まとめ）

- **D-AI-1**: ランタイムでのAI生成は**採用しない**。理由は公開APIの不在、レイテンシ、課金の無限性、外部依存。
- **D-AI-2**: 制作工程でも **Phase 1 は A（手続き生成）を維持**する。AI は差し替え候補として保留。
- **D-AI-3**: 比較するなら **Stable Audio（$0.08/回、無料25クレジット）→ Suno Pro（$10/月、Loop モード）** の順。どちらも**事前承認を得てから**契約する。
- **D-AI-4**: ローカル実行は **ACE-Step 1.5（MIT）を将来の第一候補**とする。HeartMuLa は本機の要件（NVIDIA・VRAM16GB・RAM32GB）を満たさない。MusicGen は**ライセンスで不可**。
- **D-AI-5**: 採用条件は §7 の 7 項目。1 つでも欠けたら A に戻す。

---

## 付録: 出典（参照日 2026-11-30）

**一次資料（提供元のページを直接取得）**

- Suno 料金: <https://suno.com/pricing>（Pro $10/月・2,500クレジット・20DL、Premier $30/月・60DL、Platinum $120/月・120DL。年払は $8/$24/$100）
- Suno 権利（商用・ゲーム）: <https://help.suno.com/en/articles/9601665>
- Suno 所有権: <https://help.suno.com/en/articles/2416769>
- Suno ダウンロード上限の告知: <https://help.suno.com/en/articles/13614785>
- Suno 規約（2026-09-03 発効）: <https://suno.com/terms>
- Suno Sounds（Loop モード）: <https://suno.com/release-notes/make-loops-and-samples-from-scratch-with-sounds> / <https://help.suno.com/en/articles/10625537>
- ElevenLabs 料金（Music $0.15/分、5分上限、44.1kHz）: <https://elevenlabs.io/pricing/api>
- ElevenLabs Music 規約（Commercial Rights Table、Indie Game 定義）: <https://elevenlabs.io/music-terms>
- ElevenLabs プラン料金（Starter $6 ほか）: <https://elevenlabs.io/pricing>
- Stability API 料金（8 credits = $0.08、SA2.5 は 3 分 / SA3.0 は 6 分）: <https://docs.stability.ai/pricing>
- Stability 音声のライセンス（ゲーム同梱可）: <https://kb.stability.ai/knowledge-base/stable-audio-commerical-and-usage-licensing>
- Stability 規約（C2PA・透かし）: <https://stability.ai/terms-of-service>
- Google Gemini API 料金（Lyria 3.5 = $0.08/song、有料枠のみ）: <https://ai.google.dev/gemini-api/docs/pricing>
- Mubert 料金（Ultra のみ apps/games）: <https://mubert.com/pricing>
- HeartMuLa 要件（NVIDIA 必須・VRAM16GB/推奨24GB・RAM32GB）: <https://heart-mula.com/install>
- HeartMuLa Web 料金（Pro $19.99、ゲーム含む商用）: <https://heart-mula.com/pricing>
- HeartMuLa リポジトリ（RTF≈1.0、`--lazy_load`）: <https://github.com/HeartMuLa/heartlib>
- ACE-Step 1.5 インストール（CPU 対応・ディスク10GB・VRAM4GB〜）: <https://ace-step.github.io/ACE-Step-1.5/en/INSTALL>
- ACE-Step 1.5 推論 API（repaint、seed、10秒〜10分）: <https://ace-step.github.io/ACE-Step-1.5/en/INFERENCE>
- ACE-Step 1.5 README（A100 2秒 / 3090 10秒）: <https://github.com/ace-step/ACE-Step-1.5/>
- Hugging Face API（モデルサイズ・ライセンス）: `https://huggingface.co/api/models/<repo>?blobs=true`（musicgen-small / musicgen-medium / HeartMuLa-oss-3B / Ace-Step1.5）
- RunPod 料金（4090 $0.89/hr、3090 $0.50/hr、L4 $0.69/hr）: <https://www.runpod.io/pricing>
- Colab FAQ（無料枠 T4、12時間上限、GPU は保証なし）: <https://research.google.com/colaboratory/faq.html>
- Cloudflare Workers の制限: <https://developers.cloudflare.com/workers/platform/limits/>

**二次資料（集計・解説。公式で未確認の数字を含む）**

- Suno の API 状況（2026-11-27 時点で公開APIなし、パートナー限定ベータ）: <https://mozartai.com/developers/compare/does-suno-have-an-api>、<https://www.musicbusinessworldwide.com/suno-explores-developer-api-seeking-apps-that-unlock-experiences-generative-music-makes-possible-for-the-first-time/>
- Udio のダウンロード停止（UMG 和解後）: <https://help.udio.com/en/articles/12683565-changes-associated-with-the-universal-music-group-umg-partnership>
- AI 曲のループ加工手順（継ぎ目・テール重ね）: <https://hardeststories.com/ai-music-seamless-loops/>
- Colab Pro の単価（$9.99/100CU、T4 で 80〜90時間）: <https://fastero.com/blog/google-colab-pro>
- Vast.ai の 4090 中央値（$0.47〜$0.58/hr）: <https://operationrange.com/gpu/rtx-4090/>、<https://codelace.com/gpu-prices/rtx-4090>
- HeartMuLa の CPU 実行時間（30〜60分/曲）: Hermes skill `heartmula`（2026-02 時点の知見）
- Stability の透かし有無（可視・不可視の透かし無し、C2PA のみ）: <https://wiki.licenseware.io/wiki/stability-ai-brand-studio-and-stable-audio-licensing/>
- AI 曲をゲームBGMに使う実務とループ仕様: <https://suno.ing/blog/suno-indie-game-soundtrack-guide/>
