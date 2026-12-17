import { AudioCacheEntry } from "./types.js";
import { renderInteractiveIpaHtml, bindInteractiveIpaEvents } from "./ipa.js";


// --- 音声キャッシュ管理（localStorage連携・最大500件） ---
const AUDIO_CACHE_STORAGE_KEY = "mw_audio_cache_v1";
let initialAudioCacheEntries: [string, AudioCacheEntry][] = [];
try {
    initialAudioCacheEntries = JSON.parse(localStorage.getItem(AUDIO_CACHE_STORAGE_KEY) || "[]");
} catch {
    initialAudioCacheEntries = [];
}
const audioCache = new Map<string, AudioCacheEntry>(initialAudioCacheEntries);

function saveAudioCache(key: string, value: AudioCacheEntry): void {
    audioCache.set(key, value);
    try {
        if (audioCache.size > 500) {
            const oldestKey = audioCache.keys().next().value;
            if (oldestKey !== undefined) {
                audioCache.delete(oldestKey);
            }
        }
        localStorage.setItem(AUDIO_CACHE_STORAGE_KEY, JSON.stringify([...audioCache]));
    } catch {
        // ストレージ容量上限などの場合はメモリキャッシュのみ継続利用
    }
}

// 音声再生用の共有Audioインスタンス
const sharedAudioPlayer = new Audio();
sharedAudioPlayer.preload = "none";
let activePlayingBtn: HTMLElement | null = null;
let playRequestSeq = 0;

function cancelSpeechFallback(): void {
    try {
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
    } catch {
        // 音声合成非対応環境では何もしない
    }
}

type AudioPlaybackListener = (isPlaying: boolean, btn: HTMLElement | null) => void;
const audioPlaybackListeners = new Set<AudioPlaybackListener>();

function notifyAudioPlaybackChange(isPlaying: boolean, btn: HTMLElement | null): void {
    audioPlaybackListeners.forEach(listener => {
        listener(isPlaying, btn);
    });
}

export function onAudioPlaybackChange(listener: AudioPlaybackListener): () => void {
    audioPlaybackListeners.add(listener);
    return () => {
        audioPlaybackListeners.delete(listener);
    };
}

export function stopSharedAudio(): void {
    playRequestSeq++;
    sharedAudioPlayer.pause();
    cancelSpeechFallback();
    if (activePlayingBtn) {
        const prevBtn = activePlayingBtn;
        activePlayingBtn.dataset.playing = "false";
        activePlayingBtn.classList.remove("is-playing");
        activePlayingBtn.style.opacity = "1";
        activePlayingBtn = null;
        notifyAudioPlaybackChange(false, prevBtn);
    }
}

// --- MWの独自表記を日本人向けの読みやすいIPAに変換 ---
export function safeConvertMwToIpa(mwStr: string): string {
    if (!mwStr) return "";
    const ipa = mwStr
        .replace(/\([ˈˌ]\)/g, "")
        .replace(/\*/g, "ˈ")
        .replace(/\\u02cc/g, "ˌ")
        .replace(/au̇|aù/g, "A_U")
        .replace(/ā/g, "E_I")
        .replace(/ī/g, "A_I")
        .replace(/ä/g, "A_H")
        .replace(/ȧ/g, "A_H")
        .replace(/ȯi/g, "ɔɪ")
        .replace(/yü/g, "J_U_LONG")
        .replace(/yu̇/g, "J_U_SHORT")
        .replace(/t͟h/g, "ð")
        .replace(/th/g, "θ")
        .replace(/sh/g, "ʃ")
        .replace(/zh/g, "ʒ")
        .replace(/ch/g, "tʃ")
        .replace(/j/g, "dʒ")
        .replace(/y/g, "j")
        .replace(/a/g, "æ")
        .replace(/A_U/g, "aʊ")
        .replace(/E_I/g, "eɪ")
        .replace(/A_I/g, "aɪ")
        .replace(/A_H/g, "ɑ")
        .replace(/J_U_LONG/g, "juː")
        .replace(/J_U_SHORT/g, "jʊ")
        .replace(/ē/g, "iː")
        .replace(/ō/g, "oʊ")
        .replace(/ü|ū/g, "uː")
        .replace(/u̇/g, "ʊ")
        .replace(/ȯ/g, "ɔ")
        .replace(/ə̆|ᵊ/g, "ə")
        .replace(/[-_]/g, "")
        .replace(/\s*([ˈˌ])/g, " $1");

    return `/${ipa}/`;
}

async function resolveWordAudioData(
    word: string,
    partOfSpeech = "",
    signal?: AbortSignal
): Promise<AudioCacheEntry | null> {
    if (signal?.aborted) return null;

    const lowerWord = String(word).trim().toLowerCase();
    const cleanPos = String(partOfSpeech).trim().toLowerCase();
    const cacheKey = `${lowerWord}__${cleanPos}`;

    if (audioCache.has(cacheKey)) {
        return audioCache.get(cacheKey)!;
    }

    // 品詞未指定時は同一単語の既存キャッシュ（音声URLあり）を優先再利用
    if (!cleanPos) {
        const prefix = `${lowerWord}__`;
        for (const [key, entry] of audioCache.entries()) {
            if (key.startsWith(prefix) && entry.audioUrl) {
                return entry;
            }
        }
    }

    const k = "74a8b9a7-6973-4b74-b19d-1425e02f3912";
    const apiUrl = `https://www.dictionaryapi.com/api/v3/references/collegiate/json/${encodeURIComponent(word)}?key=${k}`;

    const response = await fetch(apiUrl, { signal });
    if (!response.ok || signal?.aborted) return null;

    const apiData = await response.json();
    if (signal?.aborted) return null;

    let audioFileName = "";
    let rawMwPron = "";

    if (Array.isArray(apiData) && apiData.length > 0 && typeof apiData[0] === "object") {
        let targetEntry = apiData[0];

        if (partOfSpeech) {
            const searchPos = cleanPos;
            const matchedEntry = apiData.find((entry: any) => {
                if (!entry.fl) return false;
                const fl = String(entry.fl).toLowerCase();
                return fl === searchPos || fl.includes(searchPos);
            });

            if (matchedEntry) {
                targetEntry = matchedEntry;
            }
        }

        if (targetEntry.hwi && targetEntry.hwi.prs && targetEntry.hwi.prs.length > 0) {
            const prsObj = targetEntry.hwi.prs[0];
            if (prsObj.sound) {
                audioFileName = prsObj.sound.audio;
            }
            if (prsObj.mw) {
                rawMwPron = prsObj.mw;
            }
        }

        if ((!audioFileName || !rawMwPron) && apiData[0].hwi && apiData[0].hwi.prs && apiData[0].hwi.prs.length > 0) {
            const firstPrsObj = apiData[0].hwi.prs[0];
            if (!audioFileName && firstPrsObj.sound) {
                audioFileName = firstPrsObj.sound.audio;
            }
            if (!rawMwPron && firstPrsObj.mw) {
                rawMwPron = firstPrsObj.mw;
            }
        }
    }

    let audioUrl = "";
    if (audioFileName) {
        let subdir = audioFileName.charAt(0);
        if (audioFileName.startsWith("bix")) subdir = "bix";
        else if (audioFileName.startsWith("gg")) subdir = "gg";
        else if (/^[^a-zA-Z]/.test(subdir)) subdir = "number";

        audioUrl = `https://media.merriam-webster.com/audio/prons/en/us/mp3/${subdir}/${audioFileName}.mp3`;
    }

    const ipaText = safeConvertMwToIpa(rawMwPron);
    const result: AudioCacheEntry = { audioUrl, ipaText };
    saveAudioCache(cacheKey, result);
    return result;
}

// --- フラッシュカード等から任意単語・熟語を発音再生（MW音声優先・未収録時はWeb Speechへフォールバック） ---
export async function playWordAudio(
    word: string,
    partOfSpeech = "",
    triggerBtn: HTMLElement | null = null
): Promise<boolean> {
    const cleanWord = String(word || "").trim();
    if (!cleanWord) return false;

    stopSharedAudio();
    const reqId = ++playRequestSeq;

    if (triggerBtn) {
        activePlayingBtn = triggerBtn;
        triggerBtn.dataset.playing = "true";
        triggerBtn.classList.add("is-playing");
        notifyAudioPlaybackChange(true, triggerBtn);
    }

    const resetBtn = (): void => {
        if (triggerBtn) {
            triggerBtn.dataset.playing = "false";
            triggerBtn.classList.remove("is-playing");
            triggerBtn.style.opacity = "1";
            if (activePlayingBtn === triggerBtn) {
                activePlayingBtn = null;
                notifyAudioPlaybackChange(false, triggerBtn);
            }
        }
    };

    try {
        let audioUrl = "";
        try {
            const resolved = await resolveWordAudioData(cleanWord, partOfSpeech);
            audioUrl = resolved?.audioUrl || "";
        } catch {
            audioUrl = "";
        }

        if (reqId !== playRequestSeq) return false;

        if (audioUrl) {
            sharedAudioPlayer.pause();
            sharedAudioPlayer.src = audioUrl;
            sharedAudioPlayer.currentTime = 0;

            sharedAudioPlayer.onended = () => {
                if (reqId === playRequestSeq) resetBtn();
            };
            sharedAudioPlayer.onerror = () => {
                if (reqId === playRequestSeq) resetBtn();
            };

            try {
                await sharedAudioPlayer.play();
                return true;
            } catch {
                if (reqId === playRequestSeq) resetBtn();
                return false;
            }
        }

        // 熟語やAPI未収録語は Web Speech API（英語音声）へフォールバック
        if (typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined") {
            const spokenText = cleanWord.replace(/[〜～~]+/g, " ").replace(/\s+/g, " ").trim();
            if (spokenText) {
                const utter = new SpeechSynthesisUtterance(spokenText);
                utter.lang = "en-US";
                utter.rate = 0.96;
                utter.onend = () => {
                    if (reqId === playRequestSeq) resetBtn();
                };
                utter.onerror = () => {
                    if (reqId === playRequestSeq) resetBtn();
                };
                window.speechSynthesis.speak(utter);
                return true;
            }
        }

        if (reqId === playRequestSeq) resetBtn();
        return false;
    } catch {
        if (reqId === playRequestSeq) resetBtn();
        return false;
    }
}

// --- Merriam-Webster API 音声取得（AbortSignal対応・ポーリング廃止） ---
export async function fetchAndSetAudio(
    word: string,
    num: string,
    partOfSpeech = "",
    signal?: AbortSignal
): Promise<void> {
    try {
        const resolved = await resolveWordAudioData(word, partOfSpeech, signal);
        if (!resolved || signal?.aborted) return;

        const { audioUrl, ipaText } = resolved;

        const audioBox = document.getElementById(`audio-box-${num}`);
        if (!audioBox) return;

        audioBox.innerHTML = `
            <div style="display: inline-flex; align-items: center; gap: 6px; margin-bottom: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
                ${audioUrl ? `<span class="audio_button" style="cursor:pointer; display: inline-flex; align-items: center;"><i class="fa-solid fa-volume-high fa-rotate-by fa-sm" style="color: #ffffff; --fa-rotate-angle: 340deg;"></i></span>` : ""}
                ${ipaText ? `<span class="ipa-text">${renderInteractiveIpaHtml(ipaText)}</span>` : ""}
            </div>
        `;

       if (ipaText) {
            bindInteractiveIpaEvents(audioBox, ipaText, word);
        }

        if (audioUrl) {
            const btn = audioBox.querySelector<HTMLElement>(".audio_button");
            if (btn) {
                btn.addEventListener("click", (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (btn.dataset.playing === "true") return;

                    playRequestSeq++;
                    cancelSpeechFallback();

                    if (activePlayingBtn && activePlayingBtn !== btn) {
                        activePlayingBtn.dataset.playing = "false";
                        activePlayingBtn.classList.remove("is-playing");
                        activePlayingBtn.style.opacity = "1";
                    }

                    activePlayingBtn = btn;
                    btn.dataset.playing = "true";
                    btn.style.opacity = "0.5";
                    notifyAudioPlaybackChange(true, btn);

                    sharedAudioPlayer.pause();
                    sharedAudioPlayer.src = audioUrl;
                    sharedAudioPlayer.currentTime = 0;

                    const resetBtn = (): void => {
                        btn.dataset.playing = "false";
                        btn.style.opacity = "1";
                        if (activePlayingBtn === btn) {
                            activePlayingBtn = null;
                            notifyAudioPlaybackChange(false, btn);
                        }
                    };

                    sharedAudioPlayer.onended = resetBtn;
                    sharedAudioPlayer.onerror = resetBtn;

                    sharedAudioPlayer.play().catch(resetBtn);
                });
            }
        }
    } catch (error: any) {
        if (error && error.name === "AbortError") return;
    }
}