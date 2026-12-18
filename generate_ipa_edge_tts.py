import asyncio
from pathlib import Path
import edge_tts

# ==========================================
# 設定
# ==========================================
# 音声の出力先フォルダ
OUTPUT_DIR = Path("docs/audio/ipa")

# 話者（アメリカ英語の例）
# 女性: "en-US-AriaNeural" / "en-US-JennyNeural" / "en-US-AvaNeural"
# 男性: "en-US-GuyNeural" / "en-US-AndrewNeural"
VOICE = "en-US-AriaNeural"

# 読み上げ速度（"-10%" は標準より少しゆっくりで単音の確認に聴き取りやすい）
RATE = "-10%"

# 特定のファイルだけ再生成したい場合はここにファイル名を指定（空なら全46件を生成）
# 例: ONLY_FILES = ["law.mp3", "er.mp3"]
ONLY_FILES: list[str] = []

# (出力ファイル名, 表示用IPA, 代表英単語)
IPA_TARGETS: list[tuple[str, str, str]] = [
    # 二重母音・半母音 + 母音
    ("ju_long.mp3", "juː", "you"),
    ("ju_short.mp3", "jʊ", "pure"),
    ("au.mp3", "aʊ", "house"),
    ("ei.mp3", "eɪ", "day"),
    ("ai.mp3", "aɪ", "time"),
    ("oi.mp3", "ɔɪ", "boy"),
    ("ou.mp3", "oʊ", "go"),
    # 母音
    ("i_long.mp3", "iː", "see"),
    ("u_long.mp3", "uː", "food"),
    ("ar.mp3", "ɑr", "car"),
    ("or.mp3", "ɔr", "door"),
    ("er.mp3", "ər", "teacher"),
    ("ae.mp3", "æ", "cat"),
    ("aa.mp3", "ɑ", "hot"),
    ("aw.mp3", "ɔ", "law"),
    ("uh.mp3", "ʊ", "book"),
    ("schwa.mp3", "ə", "about"),
    ("e.mp3", "e", "ten"),
    ("eh.mp3", "ɛ", "bed"),
    ("i.mp3", "i", "happy"),
    ("ih.mp3", "ɪ", "sit"),
    ("ah.mp3", "ʌ", "cup"),
    # 子音
    ("ch.mp3", "tʃ", "check"),
    ("jh.mp3", "dʒ", "jump"),
    ("th_voiceless.mp3", "θ", "think"),
    ("th_voiced.mp3", "ð", "this"),
    ("sh.mp3", "ʃ", "ship"),
    ("zh.mp3", "ʒ", "vision"),
    ("ng.mp3", "ŋ", "sing"),
    ("p.mp3", "p", "pen"),
    ("b.mp3", "b", "big"),
    ("t.mp3", "t", "top"),
    ("d.mp3", "d", "dog"),
    ("k.mp3", "k", "key"),
    ("g.mp3", "g", "game"),
    ("s.mp3", "s", "sun"),
    ("z.mp3", "z", "zoo"),
    ("h.mp3", "h", "hat"),
    ("m.mp3", "m", "map"),
    ("n.mp3", "n", "nice"),
    ("r.mp3", "r", "red"),
    ("l.mp3", "l", "light"),
    ("v.mp3", "v", "voice"),
    ("f.mp3", "f", "fish"),
    ("w.mp3", "w", "win"),
    ("j.mp3", "j", "yes"),
]


async def generate_one(word: str, out_path: Path, retries: int = 3) -> None:
    last_error: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            communicate = edge_tts.Communicate(text=word, voice=VOICE, rate=RATE)
            await communicate.save(str(out_path))
            return
        except Exception as e:
            last_error = e
            if attempt < retries:
                await asyncio.sleep(1.0 * attempt)
    if last_error:
        raise last_error


def build_preview_html(output_dir: Path) -> None:
    buttons = []
    for filename, symbol, word in IPA_TARGETS:
        buttons.append(
            f"<button onclick=\"new Audio('{filename}?v=' + Date.now()).play()\" "
            f'style="padding:8px 12px;margin:4px;cursor:pointer;font-size:15px;'
            f'background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:8px;">'
            f'/{symbol}/ <b>{word}</b> <small style="color:#94a3b8;">({filename})</small></button>'
        )

    html = (
        "<!DOCTYPE html><html lang='ja'><head><meta charset='utf-8'>"
        "<title>Edge-TTS IPA Audio Preview</title></head>"
        "<body style='font-family:sans-serif;padding:24px;background:#0f172a;color:#f8fafc;'>"
        f"<h2>IPA 46音素 代表単語 試聴チェック（{VOICE} / {RATE}）</h2>"
        "<p style='color:#94a3b8;font-size:13px;'>クリックで再生（再生成後もキャッシュを無視して最新を読み込みます）</p>"
        f"<div style='display:flex;flex-wrap:wrap;'>{''.join(buttons)}</div>"
        "</body></html>"
    )
    (output_dir / "preview.html").write_text(html, encoding="utf-8")


async def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    targets = [item for item in IPA_TARGETS if not ONLY_FILES or item[0] in ONLY_FILES]

    for idx, (filename, symbol, word) in enumerate(targets, start=1):
        out_path = OUTPUT_DIR / filename
        try:
            await generate_one(word, out_path)
            size_kb = out_path.stat().st_size / 1024
            print(
                f"[{idx:02d}/{len(targets):02d}] OK: {filename:<18} (/{symbol}/ -> {word}, {size_kb:.1f}KB)"
            )
        except Exception as e:
            print(f"[{idx:02d}/{len(targets):02d}] ERROR: {filename} ({word}) -> {e}")
        await asyncio.sleep(0.2)

    build_preview_html(OUTPUT_DIR)
    print(f"\n完了: {OUTPUT_DIR.resolve()}")
    print("preview.html をブラウザで開いて音質を確認してください。")


if __name__ == "__main__":
    asyncio.run(main())
