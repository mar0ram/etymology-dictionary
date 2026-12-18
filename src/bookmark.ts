import { DictionaryData, DictionaryEntry, RecentSearchItem } from "./types.js";
import { createFormatter } from "./formatter.js";
import { onAudioPlaybackChange, playWordAudio, stopSharedAudio } from "./audio.js";
import { renderQrCodeToCanvas } from "./qrcode.js";

export interface BookmarkItem {
    searchValue: string;
    word: string;
    numStr: string;
    savedAt: number;
}

interface FlashcardData {
    searchValue: string;
    word: string;
    numStr: string;
    partOfSpeech: string;
    meanings: string[];
    mlHtml: string;
}

interface WeakWordItem {
    searchValue: string;
    word: string;
    numStr: string;
    markedAt: number;
}

const BOOKMARK_STORAGE_KEY = "word_bookmarks_v1";
const WEAK_WORDS_STORAGE_KEY = "word_weak_marks_v1";
const SWIPE_HINT_SHOWN_STORAGE_KEY = "flashcard_swipe_hint_shown_v1";
let swipeHintShownInMemory = false;
let isStorageNoticeDismissed = false;
interface SuspendedFlashcardSession {
    source: "bookmarks" | "recent" | "related" | "weak";
    sourceLabel: string;
    direction: "en-to-ja" | "ja-to-en";
    isRetryRound: boolean;
    deck: FlashcardData[];
    currentCardIndex: number;
    results: [string, "known" | "again"][];
}

let bookmarks: BookmarkItem[] = [];
let weakWords: WeakWordItem[] = [];
let suspendedFlashcardSession: SuspendedFlashcardSession | null = null;

try {
    const rawWeak = JSON.parse(localStorage.getItem(WEAK_WORDS_STORAGE_KEY) || "[]");
    if (Array.isArray(rawWeak)) {
        const seenWeak = new Set<string>();
        const now = Date.now();
        rawWeak.forEach((entry, idx) => {
            let item: WeakWordItem | null = null;
            if (typeof entry === "string" && entry.trim() !== "") {
                const cleaned = entry.trim();
                item = {
                    searchValue: cleaned,
                    word: cleaned,
                    numStr: /^[0-9]+$/.test(cleaned) ? cleaned : "",
                    markedAt: now - idx
                };
            } else if (entry && typeof entry === "object" && typeof entry.searchValue === "string") {
                const sv = entry.searchValue.trim();
                const w = typeof entry.word === "string" && entry.word.trim() ? entry.word.trim() : sv;
                const n = typeof entry.numStr === "string" ? entry.numStr.trim() : "";
                const ts = typeof entry.markedAt === "number" && Number.isFinite(entry.markedAt) ? entry.markedAt : now - idx;
                if (sv) {
                    item = { searchValue: sv, word: w, numStr: n, markedAt: ts };
                }
            }
            if (!item) return;
            const key = item.searchValue.toLowerCase();
            if (seenWeak.has(key)) return;
            seenWeak.add(key);
            weakWords.push(item);
        });
    }
} catch {
    weakWords = [];
}

function saveWeakWordsToStorage(): void {
    try {
        localStorage.setItem(WEAK_WORDS_STORAGE_KEY, JSON.stringify(weakWords));
    } catch {
        // ストレージ上限時はメモリ上のみ保持
    }
}

function isWeakEntry(searchValue: string, word = ""): boolean {
    const valKey = searchValue.trim().toLowerCase();
    const wordKey = word.trim().toLowerCase();
    return weakWords.some(w => {
        const wVal = w.searchValue.trim().toLowerCase();
        const wWord = w.word.trim().toLowerCase();
        return (
            (valKey !== "" && (wVal === valKey || wWord === valKey)) ||
            (wordKey !== "" && (wVal === wordKey || wWord === wordKey))
        );
    });
}

function setWeakWordState(searchValue: string, isWeak: boolean, word = "", numStr = ""): void {
    const cleanVal = searchValue.trim();
    const cleanWord = word.trim() || cleanVal;
    const cleanNum = numStr.trim();
    const valKey = cleanVal.toLowerCase();
    const wordKey = cleanWord.toLowerCase();
    if (!valKey && !wordKey) return;

    weakWords = weakWords.filter(w => {
        const wVal = w.searchValue.trim().toLowerCase();
        const wWord = w.word.trim().toLowerCase();
        const matchVal = valKey !== "" && (wVal === valKey || wWord === valKey);
        const matchWord = wordKey !== "" && (wVal === wordKey || wWord === wordKey);
        return !matchVal && !matchWord;
    });

    if (isWeak) {
        weakWords.unshift({
            searchValue: cleanVal || cleanWord,
            word: cleanWord,
            numStr: cleanNum,
            markedAt: Date.now()
        });
    }
    saveWeakWordsToStorage();
}

function clearAllWeakWords(): void {
    if (weakWords.length === 0) return;
    weakWords = [];
    saveWeakWordsToStorage();
}

// Safari / iOS・iPadOSブラウザなど、7日間未利用でlocalStorageが自動消去される環境かを判定
// （ホーム画面に追加したスタンドアロン／PWA起動時は対象外のため除外）
function isAutoClearingStorageBrowser(): boolean {
    try {
        const isStandalone =
            (typeof window.matchMedia === "function" &&
                window.matchMedia("(display-mode: standalone)").matches) ||
            (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
        if (isStandalone) return false;

        const ua = navigator.userAgent || "";
        const isIOSDevice = /(iPhone|iPod|iPad)/i.test(ua);
        const isIPadOSDesktopUA =
            /Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 1;
        const isMacSafari =
            /Macintosh/i.test(ua) &&
            /Safari/i.test(ua) &&
            !/(Chrome|CriOS|Chromium|Edg|OPR|Firefox|FxiOS)/i.test(ua);

        return isIOSDevice || isIPadOSDesktopUA || isMacSafari;
    } catch {
        return false;
    }
}

function hasShownSwipeHintEver(): boolean {
    if (swipeHintShownInMemory) return true;
    try {
        if (localStorage.getItem(SWIPE_HINT_SHOWN_STORAGE_KEY) === "1") {
            swipeHintShownInMemory = true;
            return true;
        }
    } catch {
        // ストレージ利用不可時はメモリ上の判定のみ使用
    }
    return false;
}

function markSwipeHintShown(): void {
    swipeHintShownInMemory = true;
    try {
        localStorage.setItem(SWIPE_HINT_SHOWN_STORAGE_KEY, "1");
    } catch {
        // ストレージ上限・利用不可時はメモリ上のみ保持
    }
}

const BOOKMARK_HASH_PREFIX = "#bm=";
const WEAK_HASH_PREFIX = "#wk=";

interface BookmarkSharePayload {
    bookmarkValues: string[];
    weakValues: string[];
}

function buildBookmarkShareUrl(): string {
    const baseUrl = window.location.href.split("#")[0];
    const encodedBookmarks = bookmarks
        .map(b => b.searchValue.trim())
        .filter(Boolean)
        .map(v => encodeURIComponent(v))
        .join(",");
    const encodedWeak = weakWords
        .map(w => w.searchValue.trim())
        .filter(Boolean)
        .map(v => encodeURIComponent(v))
        .join(",");

    if (encodedWeak) {
        return `${baseUrl}${BOOKMARK_HASH_PREFIX}${encodedBookmarks}&wk=${encodedWeak}`;
    }
    return `${baseUrl}${BOOKMARK_HASH_PREFIX}${encodedBookmarks}`;
}

function decodeCommaSeparatedValues(rawList: string): string[] {
    if (!rawList) return [];
    const seen = new Set<string>();
    const values: string[] = [];

    rawList.split(",").forEach(part => {
        if (!part) return;
        let decoded = part;
        try {
            decoded = decodeURIComponent(part);
        } catch {
            decoded = part;
        }
        const cleaned = decoded.trim();
        if (!cleaned) return;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        values.push(cleaned);
    });

    return values;
}

function parseBookmarkPayloadFromHash(): BookmarkSharePayload | null {
    const hash = window.location.hash || "";
    if (!hash.startsWith(BOOKMARK_HASH_PREFIX) && !hash.startsWith(WEAK_HASH_PREFIX)) {
        return null;
    }

    const rawBody = hash.slice(1).trim();
    if (!rawBody) {
        return { bookmarkValues: [], weakValues: [] };
    }

    let rawBm = "";
    let rawWk = "";

    rawBody.split("&").forEach(segment => {
        if (segment.startsWith("bm=")) {
            rawBm = segment.slice(3).trim();
        } else if (segment.startsWith("wk=")) {
            rawWk = segment.slice(3).trim();
        }
    });

    return {
        bookmarkValues: decodeCommaSeparatedValues(rawBm),
        weakValues: decodeCommaSeparatedValues(rawWk)
    };
}

function clearBookmarkHashFromUrl(): void {
    const hash = window.location.hash || "";
    if (!hash.startsWith(BOOKMARK_HASH_PREFIX) && !hash.startsWith(WEAK_HASH_PREFIX)) return;
    try {
        const cleanUrl = window.location.href.split("#")[0];
        window.history.replaceState(null, "", cleanUrl);
    } catch {
        // history API 非対応環境では何もしない
    }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // フォールバックへ進む
        }
    }

    try {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "");
        Object.assign(textarea.style, {
            position: "fixed",
            top: "-9999px",
            left: "-9999px",
            opacity: "0"
        });
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, text.length);
        const copied = document.execCommand("copy");
        textarea.remove();
        if (copied) return true;
    } catch {
        // フォールバック失敗
    }

    return false;
}

function showBookmarkToast(message: string): void {
    const existing = document.getElementById("bookmark-share-toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.id = "bookmark-share-toast";
    toast.textContent = message;
    Object.assign(toast.style, {
        position: "fixed",
        top: "max(18px, env(safe-area-inset-top, 18px))",
        left: "50%",
        transform: "translate3d(-50%, -10px, 0)",
        zIndex: "10005",
        padding: "10px 16px",
        borderRadius: "999px",
        backgroundColor: "rgba(15, 23, 42, 0.94)",
        border: "1px solid rgba(56, 189, 248, 0.65)",
        boxShadow: "0 10px 28px rgba(0, 0, 0, 0.55)",
        color: "#e0f2fe",
        fontSize: "13px",
        fontWeight: "700",
        whiteSpace: "nowrap",
        maxWidth: "calc(100vw - 32px)",
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: "none",
        opacity: "0",
        transition: "opacity 0.22s ease, transform 0.22s ease"
    });
    document.body.appendChild(toast);

    requestAnimationFrame(() => {
        toast.style.opacity = "1";
        toast.style.transform = "translate3d(-50%, 0, 0)";
    });

    setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transform = "translate3d(-50%, -10px, 0)";
        setTimeout(() => {
            toast.remove();
        }, 240);
    }, 2600);
}

function openBookmarkQrDialog(): void {
    const existing = document.getElementById("bookmark-qr-overlay");
    if (existing) existing.remove();

    const shareUrl = buildBookmarkShareUrl();

    const overlay = document.createElement("div");
    overlay.id = "bookmark-qr-overlay";
    Object.assign(overlay.style, {
        position: "fixed",
        inset: "0",
        backgroundColor: "rgba(2, 6, 23, 0.78)",
        backdropFilter: "blur(4px)",
        zIndex: "10003",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "16px",
        boxSizing: "border-box"
    });
    overlay.style.setProperty("-webkit-backdrop-filter", "blur(4px)");

    const box = document.createElement("div");
    Object.assign(box.style, {
        width: "100%",
        maxWidth: "350px",
        backgroundColor: "#0f172a",
        border: "1px solid #334155",
        borderRadius: "14px",
        boxShadow: "0 20px 44px rgba(0, 0, 0, 0.72)",
        padding: "clamp(16px, 4.5vw, 22px)",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "12px",
        textAlign: "center",
        color: "#f8fafc"
    });

    const titleRow = document.createElement("div");
    Object.assign(titleRow.style, {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "8px",
        fontSize: "clamp(15px, 4.2vw, 17px)",
        fontWeight: "700",
        color: "#38bdf8"
    });

    const qrIcon = document.createElement("i");
    qrIcon.className = "fa-solid fa-qrcode";
    const titleText = document.createElement("span");
    titleText.textContent = "引き継ぎQRコード";
    titleRow.appendChild(qrIcon);
    titleRow.appendChild(titleText);

    const qrFrame = document.createElement("div");
    Object.assign(qrFrame.style, {
        padding: "12px",
        borderRadius: "12px",
        backgroundColor: "#ffffff",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center"
    });

    const canvas = document.createElement("canvas");
    const qrResult = renderQrCodeToCanvas(canvas, shareUrl, { sizePx: 216 });

    const descText = document.createElement("div");
    Object.assign(descText.style, {
        fontSize: "clamp(11.5px, 3.2vw, 12.5px)",
        lineHeight: "1.6",
        color: "#cbd5e1"
    });

    box.appendChild(titleRow);

    if (qrResult) {
        qrFrame.appendChild(canvas);
        box.appendChild(qrFrame);
        if (bookmarks.length > 0 && weakWords.length > 0) {
            descText.innerHTML = `保存単語 <span style="color: #38bdf8; font-weight: 700;">${bookmarks.length}</span> 件・間違い記録 <span style="color: #fca5a5; font-weight: 700;">${weakWords.length}</span> 件をまとめたQRコードです。<br>スマホやタブレットのカメラで読み取ると、単語帳と間違い記録を復元できます。`;
        } else if (weakWords.length > 0) {
            descText.innerHTML = `間違い記録 <span style="color: #fca5a5; font-weight: 700;">${weakWords.length}</span> 件をまとめたQRコードです。<br>スマホやタブレットのカメラで読み取ると、間違い記録を復元できます。`;
        } else {
            descText.innerHTML = `保存中の <span style="color: #38bdf8; font-weight: 700;">${bookmarks.length}</span> 件をまとめたQRコードです。<br>スマホやタブレットのカメラで読み取ると単語帳を復元できます。`;
        }
    } else {
        descText.innerHTML = `データ件数が多いためQRコードの容量上限を超えました。<br>下のボタンから<span style="color: #38bdf8; font-weight: 700;">引き継ぎURL</span>をコピーしてご利用ください。`;
    }
    box.appendChild(descText);

    const btnRow = document.createElement("div");
    Object.assign(btnRow.style, {
        display: "flex",
        gap: "10px",
        width: "100%",
        marginTop: "2px"
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.textContent = "URLをコピー";
    Object.assign(copyBtn.style, {
        flex: "1 1 0",
        padding: "9px 12px",
        fontSize: "clamp(12px, 3.4vw, 13px)",
        fontWeight: "700",
        backgroundColor: "rgba(0, 180, 204, 0.22)",
        color: "#7dd3fc",
        border: "1px solid rgba(56, 189, 248, 0.55)",
        borderRadius: "8px",
        cursor: "pointer"
    });
    copyBtn.addEventListener("click", async (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        const ok = await copyTextToClipboard(shareUrl);
        if (!ok) {
            window.prompt("下の引き継ぎURLをコピーして保存してください。", shareUrl);
            return;
        }
        copyBtn.textContent = "コピー済";
        showBookmarkToast("引き継ぎURLをコピーしました");
        setTimeout(() => {
            if (copyBtn.isConnected) copyBtn.textContent = "URLをコピー";
        }, 1800);
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "閉じる";
    Object.assign(closeBtn.style, {
        flex: "1 1 0",
        padding: "9px 12px",
        fontSize: "clamp(12px, 3.4vw, 13px)",
        fontWeight: "600",
        backgroundColor: "#1e293b",
        color: "#cbd5e1",
        border: "1px solid #475569",
        borderRadius: "8px",
        cursor: "pointer"
    });

    const closeQr = (): void => {
        overlay.remove();
    };

    closeBtn.addEventListener("click", (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeQr();
    });
    overlay.addEventListener("click", (ev: MouseEvent) => {
        ev.stopPropagation();
        if (ev.target === overlay) closeQr();
    });

    btnRow.appendChild(copyBtn);
    btnRow.appendChild(closeBtn);
    box.appendChild(btnRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
}

function resolveBookmarkItemFromValue(
    rawValue: string,
    data: DictionaryData,
    savedAt: number
): BookmarkItem {
    const cleanVal = rawValue.trim();
    const isNum = /^[0-9]+$/.test(cleanVal);

    let entry: DictionaryEntry | undefined;
    if (isNum) {
        const num = parseInt(cleanVal, 10);
        entry =
            (data.idioms || []).find(item => Number(item.num) === num) ||
            (data.words || []).find(item => Number(item.num) === num);
    } else {
        const lower = cleanVal.toLowerCase();
        entry =
            (data.words || []).find(
                item => item.word && String(item.word).toLowerCase() === lower
            ) ||
            (data.idioms || []).find(
                item => item.word && String(item.word).toLowerCase() === lower
            );
    }

    if (entry && entry.word) {
        const word = String(entry.word).trim();
        const numStr = entry.num !== undefined && entry.num !== "" ? String(entry.num) : "";
        const searchValue = isNum && numStr ? numStr : word;
        return { searchValue, word, numStr, savedAt };
    }

    return {
        searchValue: cleanVal,
        word: cleanVal,
        numStr: isNum ? cleanVal : "",
        savedAt
    };
}

function openBookmarkUrlImportDialog(payload: BookmarkSharePayload, data: DictionaryData): void {
    const existing = document.getElementById("bookmark-url-import-overlay");
    if (existing) existing.remove();

    const now = Date.now();
    const resolvedBookmarks = payload.bookmarkValues.map((val, idx) =>
        resolveBookmarkItemFromValue(val, data, now - idx)
    );
    const resolvedWeakItems: WeakWordItem[] = payload.weakValues.map((val, idx) => {
        const resolved = resolveBookmarkItemFromValue(val, data, now - idx);
        return {
            searchValue: resolved.searchValue,
            word: resolved.word,
            numStr: resolved.numStr,
            markedAt: now - idx
        };
    });

    const newBookmarkItems = resolvedBookmarks.filter(
        item => !isBookmarkedByEntry(item.searchValue, item.word)
    );
    const newWeakItems = resolvedWeakItems.filter(
        item => !isWeakEntry(item.searchValue, item.word)
    );

    const duplicateBookmarkCount = resolvedBookmarks.length - newBookmarkItems.length;
    const duplicateWeakCount = resolvedWeakItems.length - newWeakItems.length;
    const totalDuplicateCount = duplicateBookmarkCount + duplicateWeakCount;
    const hasImportable = newBookmarkItems.length > 0 || newWeakItems.length > 0;
    const hasWeakInPayload = resolvedWeakItems.length > 0;

    const overlay = document.createElement("div");
    overlay.id = "bookmark-url-import-overlay";
    Object.assign(overlay.style, {
        position: "fixed",
        inset: "0",
        backgroundColor: "rgba(2, 6, 23, 0.76)",
        backdropFilter: "blur(4px)",
        webkitBackdropFilter: "blur(4px)",
        zIndex: "10002",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "16px",
        boxSizing: "border-box"
    });

    const box = document.createElement("div");
    Object.assign(box.style, {
        width: "100%",
        maxWidth: "380px",
        backgroundColor: "#0f172a",
        border: "1px solid #334155",
        borderRadius: "12px",
        boxShadow: "0 18px 40px rgba(0, 0, 0, 0.72)",
        padding: "clamp(16px, 4.5vw, 22px)",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        textAlign: "center",
        color: "#f8fafc"
    });

    const titleRow = document.createElement("div");
    Object.assign(titleRow.style, {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: "8px",
        fontSize: "clamp(15px, 4.2vw, 17px)",
        fontWeight: "700",
        color: "#38bdf8"
    });

    const linkIcon = document.createElement("i");
    linkIcon.className = "fa-solid fa-link";
    const titleText = document.createElement("span");
    titleText.textContent = hasWeakInPayload ? "単語帳・間違い記録の復元" : "単語帳の復元";
    titleRow.appendChild(linkIcon);
    titleRow.appendChild(titleText);

    const descText = document.createElement("div");
    Object.assign(descText.style, {
        fontSize: "clamp(12px, 3.4vw, 13.5px)",
        lineHeight: "1.6",
        color: "#cbd5e1"
    });

    if (hasImportable) {
        const summaryParts: string[] = [];
        if (newBookmarkItems.length > 0) {
            summaryParts.push(`保存単語 <span style="color: #38bdf8; font-weight: 700;">${newBookmarkItems.length}</span> 件`);
        }
        if (newWeakItems.length > 0) {
            summaryParts.push(`間違い記録 <span style="color: #fca5a5; font-weight: 700;">${newWeakItems.length}</span> 件`);
        }
        const dupNote =
            totalDuplicateCount > 0
                ? `<div style="margin-top: 4px; font-size: 12px; color: #94a3b8;">※すでに登録済みの ${totalDuplicateCount} 件はスキップされます</div>`
                : "";
        descText.innerHTML = `引き継ぎURLから ${summaryParts.join("・")} を復元しますか？${dupNote}`;
    } else {
        const alreadyParts: string[] = [];
        if (resolvedBookmarks.length > 0) {
            alreadyParts.push(`保存単語 <span style="color: #38bdf8; font-weight: 700;">${resolvedBookmarks.length}</span> 件`);
        }
        if (resolvedWeakItems.length > 0) {
            alreadyParts.push(`間違い記録 <span style="color: #fca5a5; font-weight: 700;">${resolvedWeakItems.length}</span> 件`);
        }
        descText.innerHTML = `引き継ぎURLの ${alreadyParts.join("・")} は、すべてすでに登録済みです。`;
    }

    box.appendChild(titleRow);
    box.appendChild(descText);

    if (hasImportable) {
        const previewWrap = document.createElement("div");
        Object.assign(previewWrap.style, {
            padding: "8px 10px",
            borderRadius: "8px",
            backgroundColor: "#1e293b",
            border: "1px solid #334155",
            fontSize: "12px",
            lineHeight: "1.55",
            color: "#e2e8f0",
            textAlign: "left",
            maxHeight: "110px",
            overflowY: "auto",
            wordBreak: "break-word",
            display: "flex",
            flexDirection: "column",
            gap: "6px"
        });

        const buildPreviewLine = (
            prefixText: string,
            prefixColor: string,
            items: { word: string; numStr: string }[]
        ): HTMLElement => {
            const line = document.createElement("div");
            const badge = document.createElement("span");
            badge.textContent = prefixText;
            Object.assign(badge.style, {
                color: prefixColor,
                fontWeight: "700",
                marginRight: "6px"
            });
            const labels = items
                .slice(0, 6)
                .map(item => (item.numStr ? `${item.numStr}. ${item.word}` : item.word));
            const suffix = items.length > 6 ? ` ほか ${items.length - 6} 件` : "";
            const textNode = document.createTextNode(labels.join(" / ") + suffix);
            line.appendChild(badge);
            line.appendChild(textNode);
            return line;
        };

        if (newBookmarkItems.length > 0) {
            previewWrap.appendChild(buildPreviewLine("★ 保存:", "#38bdf8", newBookmarkItems));
        }
        if (newWeakItems.length > 0) {
            previewWrap.appendChild(buildPreviewLine("× 間違い:", "#fca5a5", newWeakItems));
        }
        box.appendChild(previewWrap);
    }

    const btnRow = document.createElement("div");
    Object.assign(btnRow.style, {
        display: "flex",
        gap: "10px",
        marginTop: "4px"
    });

    const closeDialog = (): void => {
        clearBookmarkHashFromUrl();
        overlay.remove();
    };

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = hasImportable ? "キャンセル" : "閉じる";
    Object.assign(cancelBtn.style, {
        flex: "1 1 0",
        padding: "9px 12px",
        fontSize: "clamp(12px, 3.4vw, 13px)",
        fontWeight: "600",
        backgroundColor: "#1e293b",
        color: "#cbd5e1",
        border: "1px solid #475569",
        borderRadius: "8px",
        cursor: "pointer",
        transition: "background-color 0.15s ease, color 0.15s ease"
    });
    cancelBtn.addEventListener("mouseenter", () => {
        cancelBtn.style.backgroundColor = "#334155";
        cancelBtn.style.color = "#ffffff";
    });
    cancelBtn.addEventListener("mouseleave", () => {
        cancelBtn.style.backgroundColor = "#1e293b";
        cancelBtn.style.color = "#cbd5e1";
    });
    cancelBtn.addEventListener("click", (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeDialog();
    });

    btnRow.appendChild(cancelBtn);

    if (hasImportable) {
        const importBtn = document.createElement("button");
        importBtn.type = "button";
        importBtn.textContent = "復元する";
        Object.assign(importBtn.style, {
            flex: "1 1 0",
            padding: "9px 12px",
            fontSize: "clamp(12px, 3.4vw, 13px)",
            fontWeight: "700",
            backgroundColor: "rgba(0, 180, 204, 0.24)",
            color: "#7dd3fc",
            border: "1px solid rgba(56, 189, 248, 0.65)",
            borderRadius: "8px",
            cursor: "pointer",
            transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
        });
        importBtn.addEventListener("mouseenter", () => {
            importBtn.style.backgroundColor = "rgba(0, 180, 204, 0.40)";
            importBtn.style.borderColor = "#38bdf8";
            importBtn.style.color = "#ffffff";
        });
        importBtn.addEventListener("mouseleave", () => {
            importBtn.style.backgroundColor = "rgba(0, 180, 204, 0.24)";
            importBtn.style.borderColor = "rgba(56, 189, 248, 0.65)";
            importBtn.style.color = "#7dd3fc";
        });
        importBtn.addEventListener("click", (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (newBookmarkItems.length > 0) {
                bookmarks = [...newBookmarkItems, ...bookmarks];
                saveBookmarksToStorage();
            }
            if (newWeakItems.length > 0) {
                weakWords = [...newWeakItems, ...weakWords];
                saveWeakWordsToStorage();
            }
            updateNavBadge();
            syncPageBookmarkButtons();
            const activeModal = document.getElementById("bookmark-review-modal") as
                | (HTMLElement & { __refreshModal?: () => void })
                | null;
            if (activeModal && typeof activeModal.__refreshModal === "function") {
                activeModal.__refreshModal();
            }
            closeDialog();

            const toastParts: string[] = [];
            if (newBookmarkItems.length > 0) toastParts.push(`保存単語 ${newBookmarkItems.length} 件`);
            if (newWeakItems.length > 0) toastParts.push(`間違い記録 ${newWeakItems.length} 件`);
            showBookmarkToast(`${toastParts.join("・")}を復元しました`);
        });
        btnRow.appendChild(importBtn);
    }

    overlay.addEventListener("click", (ev: MouseEvent) => {
        if (ev.target === overlay) {
            closeDialog();
        }
    });

    box.appendChild(btnRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
}

function checkBookmarkUrlImport(getData: () => DictionaryData): void {
    const payload = parseBookmarkPayloadFromHash();
    if (!payload) return;
    if (payload.bookmarkValues.length === 0 && payload.weakValues.length === 0) {
        clearBookmarkHashFromUrl();
        return;
    }

    let attempts = 0;
    const maxAttempts = 25;

    const tryOpen = (): void => {
        const data = getData();
        const hasLoadedData =
            (Array.isArray(data.words) && data.words.length > 0) ||
            (Array.isArray(data.idioms) && data.idioms.length > 0);

        if (hasLoadedData || attempts >= maxAttempts) {
            openBookmarkUrlImportDialog(payload, data);
            return;
        }
        attempts++;
        setTimeout(tryOpen, 200);
    };

    tryOpen();
}

try {
    const raw = JSON.parse(localStorage.getItem(BOOKMARK_STORAGE_KEY) || "[]");
    if (Array.isArray(raw)) {
        bookmarks = raw.filter(
            (b): b is BookmarkItem =>
                Boolean(b && typeof b.searchValue === "string" && typeof b.word === "string")
        );
    }
} catch {
    bookmarks = [];
}

function saveBookmarksToStorage(): void {
    try {
        localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(bookmarks));
    } catch {
        // ストレージ上限時はメモリ上のみ保持
    }
}

export function isBookmarked(searchValue: string): boolean {
    const target = searchValue.trim().toLowerCase();
    return bookmarks.some(b => b.searchValue.trim().toLowerCase() === target);
}

export function toggleBookmark(item: DictionaryEntry, isNumberSearch: boolean): boolean {
    const word = String(item.word || "").trim();
    if (!word) return false;

    const numStr = item.num !== undefined && item.num !== "" ? String(item.num) : "";
    const searchValue = isNumberSearch && numStr ? numStr : word;
    const target = searchValue.toLowerCase();

    const existingIdx = bookmarks.findIndex(b => b.searchValue.toLowerCase() === target);
    let added = false;

    if (existingIdx >= 0) {
        bookmarks.splice(existingIdx, 1);
        added = false;
    } else {
        bookmarks.unshift({
            searchValue,
            word,
            numStr,
            savedAt: Date.now()
        });
        added = true;
    }

    saveBookmarksToStorage();
    updateNavBadge();
    return added;
}

function isBookmarkedByEntry(searchValue: string, word = ""): boolean {
    const valKey = searchValue.trim().toLowerCase();
    const wordKey = word.trim().toLowerCase();
    return bookmarks.some(b => {
        const bVal = b.searchValue.trim().toLowerCase();
        const bWord = b.word.trim().toLowerCase();
        return (
            (valKey !== "" && (bVal === valKey || bWord === valKey)) ||
            (wordKey !== "" && (bVal === wordKey || bWord === wordKey))
        );
    });
}

function toggleBookmarkFromListItem(
    searchValue: string,
    word: string,
    numStr: string,
    data: DictionaryData
): boolean {
    const valKey = searchValue.trim().toLowerCase();
    const wordKey = word.trim().toLowerCase();
    const existingIdx = bookmarks.findIndex(b => {
        const bVal = b.searchValue.trim().toLowerCase();
        const bWord = b.word.trim().toLowerCase();
        return (
            (valKey !== "" && (bVal === valKey || bWord === valKey)) ||
            (wordKey !== "" && (bVal === wordKey || bWord === wordKey))
        );
    });

    let added = false;
    if (existingIdx >= 0) {
        bookmarks.splice(existingIdx, 1);
        added = false;
    } else {
        const resolved = resolveBookmarkItemFromValue(searchValue || word, data, Date.now());
        bookmarks.unshift({
            searchValue: resolved.searchValue || searchValue || word,
            word: resolved.word || word || searchValue,
            numStr: resolved.numStr || numStr,
            savedAt: Date.now()
        });
        added = true;
    }

    saveBookmarksToStorage();
    updateNavBadge();
    syncPageBookmarkButtons();
    return added;
}

function removeBookmarkByValue(searchValue: string): void {
    const target = searchValue.trim().toLowerCase();
    bookmarks = bookmarks.filter(b => b.searchValue.trim().toLowerCase() !== target);
    saveBookmarksToStorage();
    updateNavBadge();
    syncPageBookmarkButtons();
}

let currentDockEntry: DictionaryEntry | null = null;
let currentDockIsNumber = false;
let dockEl: HTMLElement | null = null;
let dockStarBtn: HTMLButtonElement | null = null;
let dockPronBtn: HTMLButtonElement | null = null;
let closeLiquidSearchImmediate: (() => void) | null = null;
let expandLiquidDockImmediate: (() => void) | null = null;
let isStarFireworkAnimating = false;
let cleanupStarFirework: (() => void) | null = null;
let cleanupSearchSpark: (() => void) | null = null;
let cleanupTestWarp: (() => void) | null = null;
let unsubscribeAudioPlayback: (() => void) | null = null;
let isDockVisible = false;
let isDockScrollDimmed = false;
let removeDockScrollListener: (() => void) | null = null;

function syncDockVisibilityOpacity(): void {
    if (!dockEl) return;
    if (!isDockVisible) {
        dockEl.style.opacity = "0";
        return;
    }
    dockEl.style.opacity = isDockScrollDimmed ? "0.42" : "1";
}

function updateDockStarState(): void {
    if (isStarFireworkAnimating) return;
    if (!dockStarBtn || !currentDockEntry || !currentDockEntry.word) return;
    const word = String(currentDockEntry.word).trim();
    const numStr =
        currentDockEntry.num !== undefined && currentDockEntry.num !== ""
            ? String(currentDockEntry.num)
            : "";
    const searchValue = currentDockIsNumber && numStr ? numStr : word;
    const active = isBookmarked(searchValue);

    const iconEl = dockStarBtn.querySelector<HTMLElement>("i");
    const labelEl = dockStarBtn.querySelector<HTMLElement>(".liquid-btn-label");
    if (iconEl) {
        iconEl.className = active ? "fa-solid fa-star" : "fa-regular fa-star";
        iconEl.style.color = active ? "#fbbf24" : "#ffffff";
        iconEl.style.opacity = "";
        iconEl.style.filter = active
            ? "drop-shadow(0 1px 2px rgba(15, 23, 42, 0.95)) drop-shadow(0 0 6px rgba(251, 191, 36, 0.65))"
            : "";
    }
    if (labelEl) {
        labelEl.textContent = "登録";
        labelEl.style.color = active ? "#fde68a" : "#f8fafc";
    }
    dockStarBtn.classList.toggle("is-active-star", active);
}

// 画面上に表示されている見出しの★ボタン状態と下部ドックを同期
function syncPageBookmarkButtons(): void {
    document.querySelectorAll<HTMLButtonElement>(".entry-bookmark-btn").forEach(btn => {
        const val = btn.dataset.searchValue || "";
        const active = isBookmarked(val);
        applyBookmarkBtnStyle(btn, active);
    });
    updateDockStarState();
}

// 単語検索ページでの下部Liquid Glassドックの表示・状態更新
export function setBottomDockContext(
    item: DictionaryEntry | null,
    isNumberSearch: boolean
): void {
    currentDockEntry = item;
    currentDockIsNumber = isNumberSearch;

    if (!dockEl) return;

    if (cleanupStarFirework) {
        cleanupStarFirework();
    }
    if (cleanupSearchSpark) {
        cleanupSearchSpark();
    }
    if (cleanupTestWarp) {
        cleanupTestWarp();
    }
    if (dockPronBtn) {
        dockPronBtn.classList.remove("is-playing-audio");
    }

    if (!item || !item.word) {
        isDockVisible = false;
        isDockScrollDimmed = false;
        if (closeLiquidSearchImmediate) {
            closeLiquidSearchImmediate();
        }
        syncDockVisibilityOpacity();
        dockEl.style.pointerEvents = "none";
        dockEl.style.transform = "translate3d(0, 20px, 0) scale(0.9)";
        return;
    }

    if (closeLiquidSearchImmediate) {
        closeLiquidSearchImmediate();
    }
    if (expandLiquidDockImmediate) {
        expandLiquidDockImmediate();
    }
    isDockVisible = true;
    isDockScrollDimmed = false;
    updateDockStarState();
    syncDockVisibilityOpacity();
    dockEl.style.pointerEvents = "auto";
    dockEl.style.transform = "translate3d(0, 0, 0) scale(1)";
}

function applyBookmarkBtnStyle(btn: HTMLButtonElement, active: boolean): void {
    btn.innerHTML = active
        ? `<i class="fa-solid fa-star" style="color: #fbbf24;"></i><span>保存済</span>`
        : `<i class="fa-regular fa-star" style="color: #94a3b8;"></i><span>単語帳</span>`;
    Object.assign(btn.style, {
        backgroundColor: active ? "rgba(251, 191, 36, 0.14)" : "rgba(30, 41, 59, 0.8)",
        borderColor: active ? "rgba(251, 191, 36, 0.5)" : "#334155",
        color: active ? "#fde68a" : "#cbd5e1"
    });
}

// 各単語エントリの見出し（.head）に★ボタンを追加
export function attachBookmarkButton(
    entryDiv: HTMLElement,
    item: DictionaryEntry,
    isNumberSearch: boolean
): void {
    const headEl = entryDiv.querySelector<HTMLElement>(".head");
    if (!headEl || !item.word) return;

    const word = String(item.word).trim();
    const numStr = item.num !== undefined && item.num !== "" ? String(item.num) : "";
    const searchValue = isNumberSearch && numStr ? numStr : word;

    Object.assign(headEl.style, {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "12px",
        flexWrap: "wrap"
    });

    const titleText = headEl.textContent || "";
    headEl.textContent = "";

    const titleSpan = document.createElement("span");
    titleSpan.textContent = titleText;
    headEl.appendChild(titleSpan);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "entry-bookmark-btn";
    btn.dataset.searchValue = searchValue;
    Object.assign(btn.style, {
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        padding: "6px 12px",
        fontSize: "13px",
        fontWeight: "600",
        borderRadius: "8px",
        border: "1px solid #334155",
        cursor: "pointer",
        flexShrink: "0",
        transition: "all 0.2s ease"
    });

    applyBookmarkBtnStyle(btn, isBookmarked(searchValue));

    btn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const nowActive = toggleBookmark(item, isNumberSearch);
        applyBookmarkBtnStyle(btn, nowActive);
        updateDockStarState();
    });

    headEl.appendChild(btn);
}

// 辞書データからフラッシュカード用の「意味（単語・熟語対応）」と「.ml要素のHTML全文（画像除く）」を抽出
function buildFlashcardData(
    searchValue: string,
    fallbackWord: string,
    data: DictionaryData
): FlashcardData | null {
    const cleanVal = searchValue.trim();
    const isNum = /^[0-9]+$/.test(cleanVal);

    let entry: DictionaryEntry | undefined;
    if (isNum) {
        const num = parseInt(cleanVal, 10);
        entry =
            (data.idioms || []).find(item => Number(item.num) === num) ||
            (data.words || []).find(item => Number(item.num) === num);
    } else {
        entry =
            (data.words || []).find(
                item => item.word && String(item.word).toLowerCase() === cleanVal.toLowerCase()
            ) ||
            (data.idioms || []).find(
                item => item.word && String(item.word).toLowerCase() === cleanVal.toLowerCase()
            );
    }

    if (!entry && fallbackWord) {
        const cleanFallback = fallbackWord.trim().toLowerCase();
        entry =
            (data.words || []).find(
                item => item.word && String(item.word).toLowerCase() === cleanFallback
            ) ||
            (data.idioms || []).find(
                item => item.word && String(item.word).toLowerCase() === cleanFallback
            );
    }

    const word = String(entry?.word || fallbackWord).trim();
    const numStr = entry?.num !== undefined && entry?.num !== "" ? String(entry.num) : "";
    const partOfSpeech = entry?.partOfSpeech ? String(entry.partOfSpeech).trim() : "";

    const meanings: string[] = [];
    const mlHtmlParts: string[] = [];

    if (entry) {
        const nl2br = createFormatter(word.toLowerCase(), data.words || []);
        const allKeys = Object.keys(entry);
        const contentKeys = allKeys.filter(
            k =>
                k !== "num" &&
                k !== "word" &&
                k !== "partOfSpeech" &&
                !/^h\d+/i.test(k) &&
                !k.startsWith("related") &&
                !/^tag\d+/i.test(k) &&
                !/^p\d+/i.test(k) &&
                typeof entry[k] === "string" &&
                String(entry[k]).trim() !== ""
        );

        const pushMeaningString = (rawMeaning: string): void => {
            const cleaned = rawMeaning
                .replace(/<[^>]+>/g, "")
                .replace(/^[\s【]+|[\s】]+$/g, "")
                .trim();
            if (!cleaned) return;
            cleaned
                .split(/\s*[,，、]\s*/)
                .map(s => s.trim())
                .filter(Boolean)
                .forEach(m => {
                    if (!meanings.includes(m)) {
                        meanings.push(m);
                    }
                });
        };

        contentKeys.forEach(k => {
            const rawText = String(entry[k]);
            const fixedText = rawText.replace(
                /<\/span>(\r?\n)?<span class="ml">/g,
                '</b></span>$1<span class="ml">'
            );

            // 1. <span class="w">...</span> から意味を抽出（単語・熟語共通）
            const wMatches = [...fixedText.matchAll(/<span class="w">([\s\S]*?)<\/span>/g)];
            wMatches.forEach(m => {
                const inner = m[1]
                    .replace(/<[^>]+>/g, "")
                    .replace(/^[\s【]+|[\s】]+$/g, "")
                    .trim();
                if (!inner) return;
                const colonIdx = inner.search(/[：:]/);
                if (colonIdx >= 0) {
                    pushMeaningString(inner.slice(colonIdx + 1));
                } else {
                    pushMeaningString(inner.replace(/^\d+\s*\.\s*/, ""));
                }
            });

            // 2. <span class="w"> がない場合の <b>【...】</b> パターンからの意味抽出
            if (wMatches.length === 0) {
                const withoutMl = fixedText.replace(/<span class="ml">[\s\S]*/g, "");
                const bMatches = [
                    ...withoutMl.matchAll(/<b>\s*【([\s\S]*?)】\s*(?:<\/b>)?/g),
                    ...withoutMl.matchAll(/【([^】]+)】/g)
                ];
                bMatches.forEach(m => {
                    const inner = m[1].replace(/<[^>]+>/g, "").trim();
                    if (!inner) return;
                    const colonIdx = inner.search(/[：:]/);
                    if (colonIdx >= 0) {
                        pushMeaningString(inner.slice(colonIdx + 1));
                    } else {
                        pushMeaningString(inner.replace(/^\d+\s*\.\s*/, ""));
                    }
                });
            }

            // 3. 辞書ページの .ml 要素の内容をすべて抽出（画像は省き、CSSが効くようHTML構造を維持）
            const formattedHtml = nl2br(fixedText);
            const tempDiv = document.createElement("div");
            tempDiv.innerHTML = formattedHtml;

            // .ml 内の画像要素（div.sample_image や img）および直後の余分な改行を除去
            tempDiv.querySelectorAll(".sample_image, img").forEach(imgEl => {
                const next = imgEl.nextElementSibling;
                if (next && next.tagName === "BR") {
                    next.remove();
                }
                imgEl.remove();
            });

            const mlEls = Array.from(tempDiv.querySelectorAll<HTMLElement>(".ml")).filter(
                el => !el.parentElement?.closest(".ml")
            );
            mlEls.forEach(el => {
                const inner = el.innerHTML.trim();
                if (inner) {
                    mlHtmlParts.push(inner);
                }
            });
        });
    }

    if (meanings.length === 0 && entry) {
        // 万一特殊フォーマットの熟語等で上記に該当しなかった場合の最終抽出
        const fallbackRaw = String(entry.i2 || entry.i1 || "");
        const beforeMl = fallbackRaw.split(/<span class="ml">/)[0] || "";
        const plain = beforeMl
            .replace(/<[^>]+>/g, "")
            .replace(/^[\s【]+|[\s】]+$/g, "")
            .trim();
        if (plain) {
            const colonIdx = plain.search(/[：:]/);
            const targetPart = colonIdx >= 0 ? plain.slice(colonIdx + 1) : plain.replace(/^\d+\s*\.\s*/, "");
            targetPart
                .split(/\s*[,，、]\s*/)
                .map(s => s.trim())
                .filter(Boolean)
                .forEach(m => meanings.push(m));
        }
    }

    return {
        searchValue: cleanVal,
        word,
        numStr,
        partOfSpeech,
        meanings,
        mlHtml: mlHtmlParts.join("<br><br>")
    };
}

// 現在表示中のエントリが熟語かどうかを判定
function isCurrentDockEntryIdiom(data: DictionaryData): boolean {
    if (!currentDockEntry || !currentDockEntry.word) return false;
    if (currentDockIsNumber) return true;

    const w = String(currentDockEntry.word).trim().toLowerCase();
    const n =
        currentDockEntry.num !== undefined && currentDockEntry.num !== ""
            ? String(currentDockEntry.num).trim()
            : "";

    const matchedWord = (data.words || []).some(
        item =>
            item.word &&
            String(item.word).trim().toLowerCase() === w &&
            (!n || item.num === undefined || item.num === "" || String(item.num).trim() === n)
    );
    if (matchedWord) return false;

    const matchedIdiom = (data.idioms || []).some(
        item =>
            item.word &&
            String(item.word).trim().toLowerCase() === w &&
            (!n || item.num === undefined || item.num === "" || String(item.num).trim() === n)
    );
    return matchedIdiom;
}

// 現在表示中の単語エントリに紐づく関連語（related* フィールド）からフラッシュカード一覧を生成（熟語の場合は空）
function getCurrentRelatedCards(data: DictionaryData): FlashcardData[] {
    if (!currentDockEntry || !currentDockEntry.word || isCurrentDockEntryIdiom(data)) return [];

    const wordByLower = new Map<string, DictionaryEntry>();
    const wordByNum = new Map<string, DictionaryEntry>();
    (data.words || []).forEach(entry => {
        if (entry.word) {
            const lw = String(entry.word).trim().toLowerCase();
            if (lw && !wordByLower.has(lw)) wordByLower.set(lw, entry);
        }
        if (entry.num !== undefined && entry.num !== "") {
            const n = String(entry.num).trim();
            if (n && !wordByNum.has(n)) wordByNum.set(n, entry);
        }
    });

    const idiomByLower = new Map<string, DictionaryEntry>();
    const idiomByNum = new Map<string, DictionaryEntry>();
    (data.idioms || []).forEach(entry => {
        if (entry.word) {
            const lw = String(entry.word).trim().toLowerCase();
            if (lw && !idiomByLower.has(lw)) idiomByLower.set(lw, entry);
        }
        if (entry.num !== undefined && entry.num !== "") {
            const n = String(entry.num).trim();
            if (n && !idiomByNum.has(n)) idiomByNum.set(n, entry);
        }
    });

    const selfWordLower = String(currentDockEntry.word).trim().toLowerCase();
    const selfNumStr =
        currentDockEntry.num !== undefined && currentDockEntry.num !== ""
            ? String(currentDockEntry.num).trim()
            : "";

    const relatedKeys = Object.keys(currentDockEntry)
        .filter(k => {
            const lk = k.toLowerCase();
            return lk.startsWith("related") && !lk.includes("image");
        })
        .sort((a, b) => {
            const na = parseInt(a.replace(/\D+/g, ""), 10);
            const nb = parseInt(b.replace(/\D+/g, ""), 10);
            if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
            return a.localeCompare(b);
        });

    const resolveDictionaryEntry = (
        word: string,
        numStr: string
    ): { entry: DictionaryEntry; isIdiom: boolean } | null => {
        const lowerWord = word.trim().toLowerCase();
        if (!lowerWord) return null;

        if (numStr) {
            const weByNum = wordByNum.get(numStr);
            if (weByNum && weByNum.word && String(weByNum.word).trim().toLowerCase() === lowerWord) {
                return { entry: weByNum, isIdiom: false };
            }
            const ieByNum = idiomByNum.get(numStr);
            if (ieByNum && ieByNum.word && String(ieByNum.word).trim().toLowerCase() === lowerWord) {
                return { entry: ieByNum, isIdiom: true };
            }
        }

        const we = wordByLower.get(lowerWord);
        if (we) return { entry: we, isIdiom: false };
        const ie = idiomByLower.get(lowerWord);
        if (ie) return { entry: ie, isIdiom: true };

        return null;
    };

    const extractMlHtmlFromRaw = (fixedText: string, headWord: string): string => {
        const nl2br = createFormatter(headWord.toLowerCase(), data.words || []);
        const tempDiv = document.createElement("div");
        tempDiv.innerHTML = nl2br(fixedText);

        tempDiv.querySelectorAll(".sample_image, .related_image, img").forEach(imgEl => {
            const next = imgEl.nextElementSibling;
            if (next && next.tagName === "BR") {
                next.remove();
            }
            imgEl.remove();
        });

        const mlEls = Array.from(tempDiv.querySelectorAll<HTMLElement>(".ml")).filter(
            el => !el.parentElement?.closest(".ml")
        );
        return mlEls
            .map(el => el.innerHTML.trim())
            .filter(Boolean)
            .join("<br><br>");
    };

    const seenKeys = new Set<string>();
    const cards: FlashcardData[] = [];

    relatedKeys.forEach(k => {
        const rawVal = currentDockEntry![k];
        if (rawVal === null || rawVal === undefined) return;
        const rawText = String(rawVal).trim();
        if (!rawText) return;

        const fixedText = rawText.replace(
            /<\/span>(\r?\n)?<span class="ml">/g,
            '</b></span>$1<span class="ml">'
        );

        // 1. <span class="w">...</span> または .ml 以前の【...】から「番号.単語：意味」を抽出
        const headerCandidates: string[] = [];
        const wMatches = [...fixedText.matchAll(/<span class="w">([\s\S]*?)<\/span>/g)];
        wMatches.forEach(m => {
            const inner = m[1]
                .replace(/<[^>]+>/g, "")
                .replace(/^[\s【]+|[\s】]+$/g, "")
                .trim();
            if (inner) headerCandidates.push(inner);
        });

        if (headerCandidates.length === 0) {
            const beforeMl = fixedText.replace(/<span class="ml">[\s\S]*/g, "");
            const bracketMatches = [...beforeMl.matchAll(/【([^】]+)】/g)];
            bracketMatches.forEach(m => {
                const inner = m[1].replace(/<[^>]+>/g, "").trim();
                if (inner) headerCandidates.push(inner);
            });
        }

        headerCandidates.forEach(headerText => {
            const colonIdx = headerText.search(/[：:]/);
            if (colonIdx < 0) return;

            const leftPart = headerText.slice(0, colonIdx).trim();
            const rightPart = headerText.slice(colonIdx + 1).trim();

            const numWordMatch = leftPart.match(/^(?:(\d+)\s*\.\s*)?(.+)$/);
            if (!numWordMatch) return;

            const parsedNum = (numWordMatch[1] || "").trim();
            const parsedWord = numWordMatch[2]
                .replace(/[（(][^）)]*[）)]/g, "")
                .trim();

            if (!parsedWord || !/[a-zA-Z]/.test(parsedWord)) return;

            const parsedMeanings = rightPart
                .split(/\s*[,，、]\s*/)
                .map(s => s.trim())
                .filter(Boolean);

            const resolved = resolveDictionaryEntry(parsedWord, parsedNum);

            const finalWord = resolved?.entry.word
                ? String(resolved.entry.word).trim()
                : parsedWord;
            const finalNum =
                resolved?.entry.num !== undefined && resolved.entry.num !== ""
                    ? String(resolved.entry.num).trim()
                    : parsedNum;

            if (
                finalWord.toLowerCase() === selfWordLower &&
                (!selfNumStr || !finalNum || finalNum === selfNumStr)
            ) {
                return;
            }

            const isIdiom = Boolean(resolved?.isIdiom);
            const searchValue = isIdiom && finalNum ? finalNum : finalWord;
            const dedupKey = `${isIdiom ? "i" : "w"}:${searchValue.toLowerCase()}`;
            if (seenKeys.has(dedupKey)) return;
            seenKeys.add(dedupKey);

            if (resolved) {
                const built = buildFlashcardData(searchValue, finalWord, data);
                if (built) {
                    if (built.meanings.length === 0 && parsedMeanings.length > 0) {
                        built.meanings = parsedMeanings;
                    }
                    if (!built.mlHtml) {
                        built.mlHtml = extractMlHtmlFromRaw(fixedText, finalWord);
                    }
                    cards.push(built);
                    return;
                }
            }

            // 辞書本編未収録の関連語は related* 内の意味と .ml 解説から直接カードを生成
            cards.push({
                searchValue,
                word: finalWord,
                numStr: finalNum,
                partOfSpeech: "",
                meanings: parsedMeanings,
                mlHtml: extractMlHtmlFromRaw(fixedText, finalWord)
            });
        });
    });

    return cards;
}

let navBadgeEl: HTMLElement | null = null;
let dockBookmarkBadgeEl: HTMLElement | null = null;
let prevDockBadgeCount = bookmarks.length;

function updateNavBadge(): void {
    const count = bookmarks.length;
    if (navBadgeEl) {
        navBadgeEl.textContent = String(count);
        navBadgeEl.style.display = count > 0 ? "inline-flex" : "none";
    }
    if (dockBookmarkBadgeEl) {
        dockBookmarkBadgeEl.textContent = count > 99 ? "99+" : String(count);
        dockBookmarkBadgeEl.style.display = count > 0 ? "inline-flex" : "none";
        if (count > prevDockBadgeCount) {
            dockBookmarkBadgeEl.classList.remove("is-pop");
            void dockBookmarkBadgeEl.offsetWidth;
            dockBookmarkBadgeEl.classList.add("is-pop");
        }
    }
    prevDockBadgeCount = count;
}

export function initBookmarkSystem(
    getData: () => DictionaryData,
    getRecentSearches: () => RecentSearchItem[],
    onSelectWord: (searchValue: string) => void,
    onReturnHome: () => void
): void {
    const searchContainer = document.querySelector<HTMLElement>(".search-container");
    if (!searchContainer || !searchContainer.parentElement) return;

    const existingHeader = document.getElementById("siteHeader");
    if (existingHeader) existingHeader.remove();

    const existingFloatingBtn = document.getElementById("openBookmarkModalBtn");
    if (existingFloatingBtn) existingFloatingBtn.remove();

    // ヘッダー要素の生成
    const headerEl = document.createElement("header");
    headerEl.id = "siteHeader";
    headerEl.className = "site-header";
    Object.assign(headerEl.style, {
        width: "95%",
        maxWidth: "960px",
        margin: "0 auto",
        padding: "14px 0 6px 0",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "12px",
        boxSizing: "border-box",
        cursor: "pointer",
        userSelect: "none"
    });

    // 左側：タイトル・ロゴ領域（クリックで初期画面へ）
    const brandArea = document.createElement("div");
    brandArea.className = "site-header-brand";
    Object.assign(brandArea.style, {
        display: "inline-flex",
        alignItems: "center",
        gap: "10px",
        minWidth: "0",
        transition: "opacity 0.2s ease"
    });

    const brandIconWrap = document.createElement("span");
    Object.assign(brandIconWrap.style, {
        width: "32px",
        height: "32px",
        borderRadius: "8px",
        background: "linear-gradient(135deg, rgba(0, 180, 204, 0.22) 0%, rgba(0, 143, 161, 0.1) 100%)",
        border: "1px solid rgba(0, 180, 204, 0.4)",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: "0"
    });

    const brandIcon = document.createElement("i");
    brandIcon.className = "fa-solid fa-book-open";
    brandIcon.style.color = "#00b4cc";
    brandIcon.style.fontSize = "14px";
    brandIconWrap.appendChild(brandIcon);

    const titleTextWrap = document.createElement("div");
    Object.assign(titleTextWrap.style, {
        display: "flex",
        flexDirection: "column",
        minWidth: "0"
    });

    const mainTitle = document.createElement("span");
    mainTitle.textContent = "単語学習 サポート";
    Object.assign(mainTitle.style, {
        fontSize: "17px",
        fontWeight: "800",
        color: "#f8fafc",
        letterSpacing: "0.03em",
        lineHeight: "1.2",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis"
    });

    const subTitle = document.createElement("span");
    subTitle.textContent = "語源・コアイメージ";
    Object.assign(subTitle.style, {
        fontSize: "11px",
        color: "#94a3b8",
        lineHeight: "1.2",
        marginTop: "4px"
    });

    titleTextWrap.appendChild(mainTitle);
    titleTextWrap.appendChild(subTitle);
    brandArea.appendChild(brandIconWrap);
    brandArea.appendChild(titleTextWrap);

    // 右端：「★ 単語帳」ボタン（フローティングさせずヘッダー右端に固定配置）
    const openModalBtn = document.createElement("button");
    openModalBtn.type = "button";
    openModalBtn.id = "openBookmarkModalBtn";
    openModalBtn.title = "マイ単語帳・フラッシュカード復習";
    Object.assign(openModalBtn.style, {
        padding: "9px 14px",
        flex: "0 0 auto",
        fontSize: "14px",
        border: "1px solid #334155",
        backgroundColor: "#1e293b",
        color: "#f8fafc",
        borderRadius: "9px",
        cursor: "pointer",
        display: "inline-flex",
        alignItems: "center",
        gap: "7px",
        fontWeight: "700",
        transition: "all 0.2s ease"
    });

    const starIcon = document.createElement("i");
    starIcon.className = "fa-solid fa-star";
    starIcon.style.color = "#fbbf24";

    const btnLabel = document.createElement("span");
    btnLabel.textContent = "単語帳";

    navBadgeEl = document.createElement("span");
    Object.assign(navBadgeEl.style, {
        backgroundColor: "#00b4cc",
        color: "#ffffff",
        fontSize: "11px",
        fontWeight: "700",
        padding: "1px 6px",
        borderRadius: "999px",
        minWidth: "18px",
        height: "18px",
        alignItems: "center",
        justifyContent: "center",
        lineHeight: "1"
    });

    openModalBtn.appendChild(starIcon);
    openModalBtn.appendChild(btnLabel);
    openModalBtn.appendChild(navBadgeEl);
    updateNavBadge();

    openModalBtn.addEventListener("mouseenter", () => {
        openModalBtn.style.borderColor = "#00b4cc";
        openModalBtn.style.backgroundColor = "#0f172a";
    });
    openModalBtn.addEventListener("mouseleave", () => {
        openModalBtn.style.borderColor = "#334155";
        openModalBtn.style.backgroundColor = "#1e293b";
    });

    openModalBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        openBookmarkModal(getData, getRecentSearches, onSelectWord);
    });

    headerEl.addEventListener("mouseenter", (e: MouseEvent) => {
        if (!openModalBtn.contains(e.target as Node)) {
            brandArea.style.opacity = "0.82";
        }
    });
    headerEl.addEventListener("mouseleave", () => {
        brandArea.style.opacity = "1";
    });
    headerEl.addEventListener("click", (e: MouseEvent) => {
        if (openModalBtn.contains(e.target as Node)) return;
        e.preventDefault();
        onReturnHome();
    });

    headerEl.appendChild(brandArea);
    headerEl.appendChild(openModalBtn);

    searchContainer.parentElement.insertBefore(headerEl, searchContainer);

    // 検索窓と検索ボタンがスクロールに追従しないように固定解除
    Object.assign(searchContainer.style, {
        position: "relative",
        top: "auto"
    });

    // ピュア水滴用のSVGレンズ屈折フィルタ定義（物理的な球面・カプセル法線マップで背景の光と色を屈折）
    if (!document.getElementById("liquid-glass-svg-defs")) {
        const svgDefs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svgDefs.id = "liquid-glass-svg-defs";
        Object.assign(svgDefs.style, {
            position: "fixed",
            width: "0",
            height: "0",
            pointerEvents: "none",
            opacity: "0"
        });

        const createDropletNormalMap = (
            width: number,
            height: number,
            edgePower: number,
            domeFactor: number
        ): string => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (!ctx) return "";

            const imgData = ctx.createImageData(width, height);
            const data = imgData.data;
            const halfW = width / 2;
            const halfH = height / 2;
            const radius = Math.min(halfW, halfH);
            const innerHalfSpan = Math.max(0, halfW - radius);

            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const dxCenter = x + 0.5 - halfW;
                    const dyCenter = y + 0.5 - halfH;
                    const clampedX = Math.max(-innerHalfSpan, Math.min(innerHalfSpan, dxCenter));
                    const vx = (dxCenter - clampedX) / radius;
                    const vy = dyCenter / radius;
                    const dist = Math.min(1, Math.hypot(vx, vy));

                    let dispX = 0;
                    let dispY = 0;
                    if (dist > 0.0001) {
                        // 中央は澄んでわずかに拡大し、縁に向かって表面張力による強い屈折を再現
                        const slope = 0.22 * dist + 0.78 * Math.pow(dist, edgePower);
                        dispX = -(vx / dist) * slope;
                        dispY = -(vy / dist) * slope;
                    }
                    dispX -= (dxCenter / halfW) * domeFactor;

                    const idx = (y * width + x) * 4;
                    data[idx] = Math.round(128 + Math.max(-1, Math.min(1, dispX)) * 127);
                    data[idx + 1] = Math.round(128 + Math.max(-1, Math.min(1, dispY)) * 127);
                    data[idx + 2] = 128;
                    data[idx + 3] = 255;
                }
            }

            ctx.putImageData(imgData, 0, 0);
            return canvas.toDataURL("image/png");
        };

        const dockMapUri = createDropletNormalMap(320, 80, 2.8, 0.12);
        const dropMapUri = createDropletNormalMap(160, 160, 2.4, 0.08);

        svgDefs.innerHTML = `
            <defs>
                <filter id="liquid-glass-lens" x="-18%" y="-18%" width="136%" height="136%" color-interpolation-filters="sRGB">
                    <feImage href="${dockMapUri}" result="dockMap" preserveAspectRatio="none" />
                    <feGaussianBlur in="SourceGraphic" stdDeviation="0.55" result="softBg" />
                    <feDisplacementMap in="softBg" in2="dockMap" scale="32" xChannelSelector="R" yChannelSelector="G" result="refracted" />
                    <feColorMatrix in="refracted" type="saturate" values="1.55" />
                </filter>
                <filter id="liquid-glass-lens-drop" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">
                    <feImage href="${dropMapUri}" result="dropMap" preserveAspectRatio="none" />
                    <feGaussianBlur in="SourceGraphic" stdDeviation="0.35" result="softBg" />
                    <feDisplacementMap in="softBg" in2="dropMap" scale="28" xChannelSelector="R" yChannelSelector="G" result="refracted" />
                    <feColorMatrix in="refracted" type="saturate" values="1.65" />
                </filter>
            </defs>
        `;
        document.body.appendChild(svgDefs);
    }

    // Liquid Glass ボトムドックおよび検索ポップアップのスタイル定義
    if (!document.getElementById("liquid-glass-dock-style")) {
        const styleEl = document.createElement("style");
        styleEl.id = "liquid-glass-dock-style";
        styleEl.textContent = `
            .search-container {
                position: relative !important;
                top: auto !important;
                z-index: 600 !important;
            }
            #suggestionList {
                z-index: 601 !important;
            }
            .liquid-glass-dock {
                --dock-edge-x: clamp(10px, 2vw, 20px);
                position: fixed;
                bottom: max(72px, calc(56px + env(safe-area-inset-bottom, 0px)));
                left: max(var(--dock-edge-x), env(safe-area-inset-left, 0px));
                transform: translate3d(0, 20px, 0) scale(0.9);
                transform-origin: left center;
                z-index: 950;
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 0;
                width: clamp(44px, 7.5vw, 52px);
                height: clamp(44px, 7.5vw, 52px);
                padding: 0;
                box-sizing: border-box;
                border-radius: 9999px;
                background:
                    radial-gradient(62% 46% at 32% 18%, rgba(255, 255, 255, 0.56) 0%, rgba(255, 255, 255, 0.14) 45%, rgba(255, 255, 255, 0) 100%),
                    radial-gradient(85% 60% at 54% 92%, rgba(224, 242, 254, 0.34) 0%, rgba(125, 211, 252, 0.10) 46%, rgba(15, 23, 42, 0) 100%),
                    rgba(15, 23, 42, 0.36);
                backdrop-filter: url(#liquid-glass-lens-drop) blur(0.35px) saturate(165%) brightness(0.94) contrast(1.08);
                -webkit-backdrop-filter: blur(1.4px) saturate(175%) brightness(0.94) contrast(1.08);
                border: 1px solid rgba(255, 255, 255, 0.58);
                box-shadow:
                    0 12px 24px rgba(15, 23, 42, 0.38),
                    0 2px 8px rgba(0, 0, 0, 0.24),
                    0 0 0 1px rgba(15, 23, 42, 0.38),
                    inset 0 2px 3px rgba(255, 255, 255, 0.92),
                    inset 0 -3px 6px rgba(186, 230, 253, 0.42),
                    inset 2px 0 4px rgba(255, 255, 255, 0.28),
                    inset -2px 0 4px rgba(255, 255, 255, 0.24),
                    inset 0 0 12px rgba(15, 23, 42, 0.18);
                overflow: hidden;
                opacity: 0;
                pointer-events: none;
                user-select: none;
                touch-action: manipulation;
                will-change: width, height, transform;
                transition: opacity 0.25s ease, transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), background 0.25s ease, border-color 0.25s ease, box-shadow 0.25s ease;
            }
            .liquid-glass-dock.is-dock-right {
                left: auto;
                right: max(var(--dock-edge-x), env(safe-area-inset-right, 0px));
                transform-origin: right center;
            }
            .liquid-glass-dock.is-expanded {
                width: min(520px, calc(100% - max(var(--dock-edge-x), env(safe-area-inset-left, 0px)) - max(var(--dock-edge-x), env(safe-area-inset-right, 0px))));
                height: clamp(50px, 8.2vw, 68px);
                max-width: min(520px, calc(100% - max(var(--dock-edge-x), env(safe-area-inset-left, 0px)) - max(var(--dock-edge-x), env(safe-area-inset-right, 0px))));
                justify-content: flex-start;
                gap: clamp(4px, 1.4vw, 12px);
                padding: clamp(5px, 1vw, 7px) clamp(7px, 1.6vw, 14px) clamp(5px, 1vw, 7px) clamp(6px, 1.3vw, 10px);
                background:
                    radial-gradient(120% 85% at 50% 0%, rgba(255, 255, 255, 0.26) 0%, rgba(255, 255, 255, 0.04) 46%, rgba(15, 23, 42, 0) 100%),
                    radial-gradient(100% 70% at 50% 100%, rgba(224, 242, 254, 0.24) 0%, rgba(125, 211, 252, 0.08) 44%, rgba(15, 23, 42, 0) 100%),
                    rgba(15, 23, 42, 0.30);
                backdrop-filter: url(#liquid-glass-lens) blur(0.5px) saturate(165%) brightness(0.94) contrast(1.08);
                -webkit-backdrop-filter: blur(2px) saturate(180%) brightness(0.94) contrast(1.08);
                border: 1px solid rgba(255, 255, 255, 0.56);
                box-shadow:
                    0 14px 32px rgba(15, 23, 42, 0.40),
                    0 4px 12px rgba(0, 0, 0, 0.24),
                    0 0 0 1px rgba(15, 23, 42, 0.38),
                    inset 0 2px 3px rgba(255, 255, 255, 0.90),
                    inset 0 -3px 6px rgba(186, 230, 253, 0.38),
                    inset 3px 0 6px rgba(255, 255, 255, 0.28),
                    inset -3px 0 6px rgba(224, 242, 254, 0.28),
                    inset 0 0 16px rgba(15, 23, 42, 0.20);
            }
            .liquid-glass-dock.is-dock-right.is-expanded {
                flex-direction: row-reverse;
                padding: clamp(5px, 1vw, 7px) clamp(6px, 1.3vw, 10px) clamp(5px, 1vw, 7px) clamp(7px, 1.6vw, 14px);
            }
            .liquid-glass-dock::before {
                content: "";
                position: absolute;
                z-index: 0;
                inset: 2px 18% auto 18%;
                height: 30%;
                border-radius: 9999px;
                background: linear-gradient(
                    180deg,
                    rgba(255, 255, 255, 0.72) 0%,
                    rgba(255, 255, 255, 0.14) 55%,
                    rgba(255, 255, 255, 0) 100%
                );
                pointer-events: none;
            }
            .liquid-glass-dock::after {
                content: "";
                position: absolute;
                z-index: 0;
                inset: auto 14% 2px 14%;
                height: 24%;
                border-radius: 9999px;
                background: radial-gradient(
                    ellipse at 50% 100%,
                    rgba(224, 242, 254, 0.52) 0%,
                    rgba(125, 211, 252, 0.14) 55%,
                    rgba(255, 255, 255, 0) 100%
                );
                pointer-events: none;
            }
            .liquid-glass-dock.is-expanded::before {
                inset: 1.5px 16px auto 16px;
                height: 28%;
                background: linear-gradient(
                    180deg,
                    rgba(255, 255, 255, 0.54) 0%,
                    rgba(255, 255, 255, 0.08) 55%,
                    rgba(255, 255, 255, 0) 100%
                );
            }
            .liquid-glass-dock.is-expanded::after {
                inset: auto 22px 1.5px 22px;
                height: 22%;
                background: radial-gradient(
                    ellipse at 50% 100%,
                    rgba(224, 242, 254, 0.42) 0%,
                    rgba(125, 211, 252, 0.10) 60%,
                    rgba(255, 255, 255, 0) 100%
                );
            }
            .liquid-glass-dock.is-dragging {
                transition: none !important;
                cursor: grabbing;
            }
            .liquid-dock-toggle-btn {
                position: relative;
                z-index: 2;
                width: 100%;
                height: 100%;
                padding: 0;
                border-radius: 9999px;
                border: none;
                background: transparent;
                color: #ffffff;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: grab;
                flex-shrink: 0;
                overflow: hidden;
                touch-action: none;
                -webkit-tap-highlight-color: transparent;
                transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
            }
            .liquid-glass-dock.is-dragging .liquid-dock-toggle-btn {
                cursor: grabbing;
                transform: scale(1.06);
            }
            .liquid-dock-toggle-btn:active {
                transform: scale(0.92);
            }
            .liquid-dock-toggle-btn i {
                position: relative;
                z-index: 1;
                font-size: clamp(15px, 2.5vw, 18px);
                line-height: 1;
                color: #ffffff;
                filter:
                    drop-shadow(0 0 2px rgba(15, 23, 42, 1))
                    drop-shadow(0 1px 3px rgba(0, 0, 0, 0.95));
                transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), color 0.2s ease;
            }
            .liquid-glass-dock.is-expanded .liquid-dock-toggle-btn {
                width: clamp(32px, 6vw, 48px);
                height: clamp(38px, 6.4vw, 52px);
                cursor: pointer;
                touch-action: manipulation;
                border: 1px solid rgba(255, 255, 255, 0.56);
                background:
                    radial-gradient(80% 55% at 38% 12%, rgba(255, 255, 255, 0.40) 0%, rgba(255, 255, 255, 0.06) 52%, rgba(15, 23, 42, 0) 100%),
                    radial-gradient(90% 55% at 50% 96%, rgba(224, 242, 254, 0.28) 0%, rgba(15, 23, 42, 0) 68%),
                    rgba(15, 23, 42, 0.36);
                backdrop-filter: url(#liquid-glass-lens-drop) blur(0.35px) saturate(165%) brightness(0.95) contrast(1.08);
                -webkit-backdrop-filter: blur(1.4px) saturate(175%) brightness(0.95) contrast(1.08);
                box-shadow:
                    0 5px 12px rgba(15, 23, 42, 0.28),
                    0 0 0 1px rgba(15, 23, 42, 0.32),
                    inset 0 1.5px 2px rgba(255, 255, 255, 0.90),
                    inset 0 -2px 4px rgba(186, 230, 253, 0.36),
                    inset 1.5px 0 3px rgba(255, 255, 255, 0.22),
                    inset -1.5px 0 3px rgba(255, 255, 255, 0.20);
            }
            .liquid-glass-dock.is-expanded .liquid-dock-toggle-btn::before {
                content: "";
                position: absolute;
                z-index: 0;
                inset: 1.5px 6px auto 6px;
                height: 32%;
                border-radius: 9999px;
                background: linear-gradient(
                    180deg,
                    rgba(255, 255, 255, 0.62) 0%,
                    rgba(255, 255, 255, 0.08) 65%,
                    rgba(255, 255, 255, 0) 100%
                );
                pointer-events: none;
            }
            .liquid-glass-dock.is-expanded .liquid-dock-toggle-btn i {
                font-size: clamp(13.5px, 2.2vw, 18px);
                color: #ffffff;
                filter:
                    drop-shadow(0 0 2px rgba(15, 23, 42, 1))
                    drop-shadow(0 1px 3px rgba(0, 0, 0, 0.95));
            }
            .liquid-dock-actions {
                position: relative;
                z-index: 1;
                display: none;
                align-items: center;
                justify-content: space-between;
                gap: clamp(4px, 1.4vw, 12px);
                flex: 1 1 auto;
                min-width: 0;
            }
            .liquid-glass-dock.is-expanded .liquid-dock-actions {
                display: flex;
            }
            .liquid-glass-btn {
                position: relative;
                flex: 1 1 0;
                min-width: 0;
                height: clamp(38px, 6.4vw, 52px);
                padding: clamp(3px, 0.7vw, 6px) clamp(4px, 1.2vw, 14px);
                border-radius: 9999px;
                touch-action: manipulation;
                border: 1px solid rgba(255, 255, 255, 0.58);
                background:
                    radial-gradient(76% 52% at 36% 12%, rgba(255, 255, 255, 0.42) 0%, rgba(255, 255, 255, 0.08) 48%, rgba(15, 23, 42, 0) 100%),
                    radial-gradient(92% 55% at 50% 98%, rgba(224, 242, 254, 0.30) 0%, rgba(125, 211, 252, 0.10) 48%, rgba(15, 23, 42, 0) 100%),
                    rgba(15, 23, 42, 0.36);
                box-shadow:
                    0 6px 14px rgba(15, 23, 42, 0.30),
                    0 1px 3px rgba(0, 0, 0, 0.22),
                    0 0 0 1px rgba(15, 23, 42, 0.32),
                    inset 0 2px 2.5px rgba(255, 255, 255, 0.92),
                    inset 0 -2.5px 5px rgba(186, 230, 253, 0.40),
                    inset 2px 0 4px rgba(255, 255, 255, 0.26),
                    inset -2px 0 4px rgba(255, 255, 255, 0.22);
                backdrop-filter: url(#liquid-glass-lens-drop) blur(0.35px) saturate(170%) brightness(0.95) contrast(1.08);
                -webkit-backdrop-filter: blur(1.6px) saturate(180%) brightness(0.95) contrast(1.08);
                color: #ffffff;
                display: inline-flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: clamp(2px, 0.5vw, 4px);
                cursor: pointer;
                overflow: hidden;
                transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
                -webkit-tap-highlight-color: transparent;
            }
            .liquid-glass-btn::before {
                content: "";
                position: absolute;
                z-index: 0;
                inset: 1.5px 10% auto 10%;
                height: 34%;
                border-radius: 9999px;
                background: linear-gradient(
                    180deg,
                    rgba(255, 255, 255, 0.62) 0%,
                    rgba(255, 255, 255, 0.08) 62%,
                    rgba(255, 255, 255, 0) 100%
                );
                pointer-events: none;
            }
            .liquid-glass-btn::after {
                content: "";
                position: absolute;
                z-index: 0;
                inset: auto 16% 1.5px 16%;
                height: 24%;
                border-radius: 9999px;
                background: radial-gradient(
                    ellipse at 50% 100%,
                    rgba(224, 242, 254, 0.52) 0%,
                    rgba(125, 211, 252, 0.14) 58%,
                    rgba(255, 255, 255, 0) 100%
                );
                pointer-events: none;
            }
            @media (hover: hover) and (pointer: fine) {
                .liquid-glass-btn:hover {
                    transform: translateY(-2px) scale(1.03);
                    border-color: rgba(255, 255, 255, 0.82);
                    background:
                        radial-gradient(76% 52% at 36% 12%, rgba(255, 255, 255, 0.50) 0%, rgba(255, 255, 255, 0.12) 48%, rgba(15, 23, 42, 0) 100%),
                        radial-gradient(92% 58% at 50% 98%, rgba(186, 230, 253, 0.44) 0%, rgba(56, 189, 248, 0.16) 50%, rgba(15, 23, 42, 0) 100%),
                        rgba(15, 23, 42, 0.44);
                    box-shadow:
                        0 10px 20px rgba(15, 23, 42, 0.34),
                        0 0 0 1px rgba(15, 23, 42, 0.36),
                        inset 0 2px 3px rgba(255, 255, 255, 0.96),
                        inset 0 -3px 6px rgba(125, 211, 252, 0.52),
                        inset 2px 0 4px rgba(255, 255, 255, 0.32),
                        inset -2px 0 4px rgba(255, 255, 255, 0.28);
                }
            }
            .liquid-glass-btn:active {
                transform: scale(0.93);
            }
            .liquid-glass-btn.is-active-star {
                border-color: rgba(253, 224, 71, 0.85);
                background:
                    radial-gradient(76% 52% at 36% 12%, rgba(255, 255, 255, 0.42) 0%, rgba(251, 191, 36, 0.16) 52%, rgba(15, 23, 42, 0) 100%),
                    radial-gradient(92% 58% at 50% 98%, rgba(253, 230, 138, 0.42) 0%, rgba(251, 191, 36, 0.18) 54%, rgba(15, 23, 42, 0) 100%),
                    rgba(15, 23, 42, 0.46);
                box-shadow:
                    0 6px 16px rgba(15, 23, 42, 0.32),
                    0 0 0 1px rgba(180, 83, 9, 0.45),
                    inset 0 2px 2.5px rgba(255, 255, 255, 0.94),
                    inset 0 -2.5px 5px rgba(253, 224, 71, 0.50);
            }
            .liquid-glass-btn.is-active-search {
                border-color: rgba(125, 211, 252, 0.90);
                background:
                    radial-gradient(76% 52% at 36% 12%, rgba(255, 255, 255, 0.44) 0%, rgba(56, 189, 248, 0.18) 52%, rgba(15, 23, 42, 0) 100%),
                    radial-gradient(92% 58% at 50% 98%, rgba(186, 230, 253, 0.46) 0%, rgba(0, 180, 204, 0.22) 54%, rgba(15, 23, 42, 0) 100%),
                    rgba(15, 23, 42, 0.46);
                box-shadow:
                    0 6px 16px rgba(14, 165, 233, 0.34),
                    0 0 0 1px rgba(3, 105, 161, 0.45),
                    inset 0 2px 2.5px rgba(255, 255, 255, 0.95),
                    inset 0 -2.5px 5px rgba(125, 211, 252, 0.54);
            }
            .liquid-glass-btn i {
                position: relative;
                z-index: 1;
                font-size: clamp(13px, 2.2vw, 18px);
                line-height: 1;
                color: #ffffff;
                filter:
                    drop-shadow(0 0 2px rgba(15, 23, 42, 1))
                    drop-shadow(0 1px 3px rgba(0, 0, 0, 0.96));
                transition: transform 0.2s ease, color 0.2s ease;
            }
            .liquid-glass-btn .liquid-btn-label {
                position: relative;
                z-index: 1;
                font-size: clamp(9px, 1.55vw, 12px);
                font-weight: 700;
                letter-spacing: 0.03em;
                line-height: 1;
                color: #ffffff;
                text-shadow:
                    0 0 2px rgba(15, 23, 42, 1),
                    0 1px 3px rgba(0, 0, 0, 0.96),
                    0 0 6px rgba(15, 23, 42, 0.90);
                white-space: nowrap;
            }
            /* 登録ボタンの☆点灯ポップ・上昇回転＆花火パーティクル */
            .liquid-glass-btn.is-star-lit i {
                animation: liquidStarLitPop 0.38s cubic-bezier(0.22, 1, 0.36, 1);
            }
            @keyframes liquidStarLitPop {
                0% {
                    transform: scale(0.6);
                    filter: drop-shadow(0 0 12px rgba(251, 191, 36, 0.95));
                }
                55% {
                    transform: scale(1.28);
                    filter: drop-shadow(0 0 14px rgba(253, 230, 138, 1));
                }
                100% {
                    transform: scale(1);
                }
            }
            .liquid-star-flight {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 980;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                pointer-events: none;
                transform-style: preserve-3d;
                will-change: transform, opacity, filter;
            }
            .liquid-star-flight i {
                color: #fbbf24;
                line-height: 1;
                filter:
                    drop-shadow(0 1px 2px rgba(15, 23, 42, 0.9))
                    drop-shadow(0 0 8px rgba(251, 191, 36, 0.85));
            }
            .liquid-star-spark {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 980;
                border-radius: 9999px;
                pointer-events: none;
                will-change: transform, opacity;
            }
            .liquid-star-flash {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 979;
                width: 14px;
                height: 14px;
                border-radius: 9999px;
                pointer-events: none;
                background: radial-gradient(circle, rgba(255, 255, 255, 0.95) 0%, rgba(251, 191, 36, 0.72) 45%, rgba(251, 191, 36, 0) 75%);
                will-change: transform, opacity;
            }
            /* 検索ボタン（レンズ・ズーム＆サーチライト投影＋マイクロスパーク） */
            .liquid-glass-btn.is-active-search i {
                color: #7dd3fc;
                filter:
                    drop-shadow(0 0 2px rgba(15, 23, 42, 0.95))
                    drop-shadow(0 0 9px rgba(56, 189, 248, 0.95));
            }
            .liquid-glass-btn.is-active-search .liquid-btn-label {
                color: #bae6fd;
                text-shadow:
                    0 0 2px rgba(15, 23, 42, 0.98),
                    0 0 8px rgba(56, 189, 248, 0.82);
            }
            .liquid-glass-btn.is-search-bouncing {
                animation: liquidSearchBtnZoom 0.95s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .liquid-glass-btn.is-search-bouncing i {
                animation: liquidSearchLensZoom 0.95s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .liquid-glass-btn.is-search-sucking {
                animation: liquidSearchBtnSuck 0.32s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .liquid-glass-btn.is-search-sucking i {
                animation: liquidSearchIconSuck 0.32s cubic-bezier(0.22, 1, 0.36, 1);
            }
            @keyframes liquidSearchBtnZoom {
                0% {
                    transform: scale(0.92, 1.06);
                }
                26% {
                    transform: scale(1.06, 0.95);
                }
                56% {
                    transform: scale(0.99, 1.01);
                }
                100% {
                    transform: scale(1, 1);
                }
            }
            @keyframes liquidSearchLensZoom {
                0% {
                    transform: scale(0.76) rotate(-14deg);
                    filter:
                        drop-shadow(0 0 2px rgba(15, 23, 42, 0.95))
                        drop-shadow(0 0 10px rgba(125, 211, 252, 0.95));
                }
                32% {
                    transform: scale(1.34) rotate(12deg);
                    filter:
                        drop-shadow(0 0 3px rgba(255, 255, 255, 0.95))
                        drop-shadow(0 0 18px rgba(56, 189, 248, 1));
                }
                68% {
                    transform: scale(1.08) rotate(2deg);
                    filter:
                        drop-shadow(0 0 2px rgba(15, 23, 42, 0.95))
                        drop-shadow(0 0 12px rgba(56, 189, 248, 0.92));
                }
                100% {
                    transform: scale(1) rotate(0deg);
                    filter:
                        drop-shadow(0 0 2px rgba(15, 23, 42, 0.95))
                        drop-shadow(0 0 9px rgba(56, 189, 248, 0.95));
                }
            }
            @keyframes liquidSearchBtnSuck {
                0% {
                    transform: scale(1.05, 0.94);
                }
                45% {
                    transform: scale(0.92, 1.06);
                }
                100% {
                    transform: scale(1, 1);
                }
            }
            @keyframes liquidSearchIconSuck {
                0% {
                    transform: scale(1.16) rotate(8deg);
                }
                48% {
                    transform: scale(0.84) rotate(-8deg);
                }
                100% {
                    transform: scale(1) rotate(0deg);
                }
            }
                        .liquid-search-beam-layer {
                position: fixed;
                inset: 0;
                width: 100%;
                height: 100%;
                z-index: 952;
                pointer-events: none;
                overflow: visible;
                opacity: 0;
            }
            .liquid-search-spark {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 980;
                border-radius: 9999px;
                pointer-events: none;
                will-change: transform, opacity;
            }
            .liquid-search-ring {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 979;
                width: 18px;
                height: 18px;
                border-radius: 9999px;
                border: 1.5px solid rgba(125, 211, 252, 0.95);
                box-shadow: 0 0 12px rgba(56, 189, 248, 0.85);
                pointer-events: none;
                will-change: transform, opacity;
            }
            /* ドック内「単語帳」ボタンの件数バッジ */
            .liquid-dock-badge {
                position: absolute;
                top: clamp(2px, 0.5vw, 4px);
                right: clamp(3px, 1vw, 10px);
                z-index: 2;
                min-width: clamp(14px, 2.2vw, 18px);
                height: clamp(14px, 2.2vw, 18px);
                padding: 0 clamp(3px, 0.5vw, 5px);
                border-radius: 9999px;
                background: linear-gradient(135deg, #38bdf8 0%, #00a4b7 100%);
                border: 1px solid rgba(255, 255, 255, 0.72);
                box-shadow: 0 1px 4px rgba(0, 0, 0, 0.55);
                color: #ffffff;
                font-size: clamp(8.5px, 1.3vw, 10px);
                font-weight: 800;
                line-height: 1;
                align-items: center;
                justify-content: center;
                box-sizing: border-box;
                pointer-events: none;
            }
            .liquid-dock-badge.is-pop {
                animation: liquidDockBadgePop 0.36s cubic-bezier(0.22, 1, 0.36, 1);
            }
            @keyframes liquidDockBadgePop {
                0% { transform: scale(0.65); }
                55% { transform: scale(1.28); }
                100% { transform: scale(1); }
            }
            /* テスト・単語帳ボタン（3Dカード・ワープ展開） */
            .liquid-glass-btn.is-test-warping {
                border-color: rgba(56, 189, 248, 0.9);
                background:
                    radial-gradient(100% 120% at 50% 0%, rgba(56, 189, 248, 0.44) 0%, rgba(15, 23, 42, 0.22) 65%, rgba(0, 180, 204, 0.34) 100%),
                    rgba(15, 23, 42, 0.30);
                box-shadow:
                    0 6px 18px rgba(0, 180, 204, 0.38),
                    0 0 0 1px rgba(125, 211, 252, 0.45),
                    inset 0 1.5px 2px rgba(255, 255, 255, 0.95),
                    inset 0 -1.5px 3px rgba(56, 189, 248, 0.55);
                animation: liquidTestBtnWarp 0.46s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .liquid-glass-btn.is-test-warping i {
                color: #e0f2fe;
                animation: liquidTestIconWarp 0.48s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .liquid-glass-btn.is-test-warping .liquid-btn-label {
                color: #bae6fd;
                text-shadow:
                    0 0 2px rgba(15, 23, 42, 0.98),
                    0 0 8px rgba(56, 189, 248, 0.85);
            }
            @keyframes liquidTestBtnWarp {
                0% {
                    transform: scale(0.90, 1.07);
                }
                40% {
                    transform: scale(1.07, 0.94);
                }
                72% {
                    transform: scale(0.98, 1.02);
                }
                100% {
                    transform: scale(1, 1);
                }
            }
            @keyframes liquidTestIconWarp {
                0% {
                    transform: scale(0.76) translateY(1px);
                    filter: drop-shadow(0 0 12px rgba(125, 211, 252, 1));
                }
                42% {
                    transform: scale(1.26) translateY(-3px);
                    filter: drop-shadow(0 0 16px rgba(56, 189, 248, 1));
                }
                100% {
                    transform: scale(1) translateY(0);
                    filter: drop-shadow(0 0 8px rgba(56, 189, 248, 0.85));
                }
            }
            .liquid-test-ring {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 10000;
                width: 22px;
                height: 22px;
                border-radius: 9999px;
                border: 1.5px solid rgba(125, 211, 252, 0.95);
                box-shadow: 0 0 12px rgba(56, 189, 248, 0.85);
                pointer-events: none;
                will-change: transform, opacity;
            }
            .liquid-test-spark {
                position: fixed;
                left: 0;
                top: 0;
                z-index: 10000;
                border-radius: 9999px;
                pointer-events: none;
                will-change: transform, opacity;
            }
            /* 発音ボタン（案2：ライブ・イコライザー変形） */
            .liquid-pron-icon-wrap {
                position: relative;
                z-index: 1;
                width: clamp(18px, 3.2vw, 26px);
                height: clamp(13px, 2.2vw, 18px);
                display: inline-flex;
                align-items: center;
                justify-content: center;
            }
            .liquid-glass-btn.is-pron-btn .liquid-pron-icon-wrap i {
                transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, color 0.2s ease;
            }
            .liquid-eq-bars {
                position: absolute;
                inset: 0;
                display: inline-flex;
                align-items: flex-end;
                justify-content: center;
                gap: clamp(2px, 0.35vw, 3px);
                opacity: 0;
                transform: scale(0.45);
                pointer-events: none;
                transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
            }
            .liquid-eq-bar {
                width: clamp(2px, 0.35vw, 3px);
                height: 100%;
                border-radius: 9999px;
                transform-origin: bottom center;
                transform: scaleY(0.25);
                background: linear-gradient(180deg, #ffffff 0%, #7dd3fc 48%, #00b4cc 100%);
                box-shadow: 0 0 6px rgba(56, 189, 248, 0.85);
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio {
                border-color: rgba(56, 189, 248, 0.85);
                background:
                    radial-gradient(100% 120% at 50% 0%, rgba(56, 189, 248, 0.36) 0%, rgba(15, 23, 42, 0.22) 65%, rgba(0, 180, 204, 0.28) 100%),
                    rgba(15, 23, 42, 0.28);
                box-shadow:
                    0 6px 16px rgba(0, 180, 204, 0.32),
                    0 0 0 1px rgba(56, 189, 248, 0.35),
                    inset 0 1.5px 2px rgba(255, 255, 255, 0.9),
                    inset 0 -1.5px 3px rgba(56, 189, 248, 0.45);
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-pron-icon-wrap i {
                opacity: 0;
                transform: scale(0.35);
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-eq-bars {
                opacity: 1;
                transform: scale(1);
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-btn-label {
                color: #bae6fd;
                text-shadow:
                    0 0 2px rgba(15, 23, 42, 0.98),
                    0 0 8px rgba(56, 189, 248, 0.78);
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-eq-bar:nth-child(1) {
                animation: liquidEqBar1 0.56s ease-in-out infinite alternate;
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-eq-bar:nth-child(2) {
                animation: liquidEqBar2 0.44s ease-in-out 0.08s infinite alternate;
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-eq-bar:nth-child(3) {
                animation: liquidEqBar3 0.52s ease-in-out 0.16s infinite alternate;
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-eq-bar:nth-child(4) {
                animation: liquidEqBar4 0.46s ease-in-out 0.04s infinite alternate;
            }
            .liquid-glass-btn.is-pron-btn.is-playing-audio .liquid-eq-bar:nth-child(5) {
                animation: liquidEqBar5 0.58s ease-in-out 0.12s infinite alternate;
            }
            @keyframes liquidEqBar1 {
                0% { transform: scaleY(0.24); }
                45% { transform: scaleY(0.82); }
                100% { transform: scaleY(0.42); }
            }
            @keyframes liquidEqBar2 {
                0% { transform: scaleY(0.48); }
                50% { transform: scaleY(1); }
                100% { transform: scaleY(0.32); }
            }
            @keyframes liquidEqBar3 {
                0% { transform: scaleY(0.3); }
                40% { transform: scaleY(0.95); }
                100% { transform: scaleY(0.55); }
            }
            @keyframes liquidEqBar4 {
                0% { transform: scaleY(0.55); }
                55% { transform: scaleY(0.92); }
                100% { transform: scaleY(0.26); }
            }
            @keyframes liquidEqBar5 {
                0% { transform: scaleY(0.22); }
                50% { transform: scaleY(0.76); }
                100% { transform: scaleY(0.38); }
            }
            /* 虫眼鏡から飛び出す・吸い込まれる Liquid Glass 検索パネル */
            .liquid-search-popup {
                position: fixed;
                bottom: calc(max(72px, calc(56px + env(safe-area-inset-bottom, 0px))) + 78px);
                left: 50%;
                width: min(92vw, 440px);
                z-index: 955;
                display: flex;
                flex-direction: column;
                gap: 8px;
                padding: 12px;
                border-radius: 26px;
                background:
                    radial-gradient(120% 140% at 50% 0%, rgba(255, 255, 255, 0.24) 0%, rgba(15, 23, 42, 0.22) 55%, rgba(15, 23, 42, 0.36) 100%),
                    rgba(15, 23, 42, 0.28);
                backdrop-filter: url(#liquid-glass-lens) blur(5px) saturate(195%) brightness(0.92) contrast(1.08);
                -webkit-backdrop-filter: blur(8px) saturate(200%) brightness(0.92) contrast(1.08);
                border: 1px solid rgba(255, 255, 255, 0.44);
                box-shadow:
                    0 18px 42px rgba(0, 0, 0, 0.45),
                    0 2px 10px rgba(0, 0, 0, 0.28),
                    0 0 0 1px rgba(15, 23, 42, 0.28),
                    inset 0 2px 2px rgba(255, 255, 255, 0.82),
                    inset 0 -2px 3px rgba(255, 255, 255, 0.30),
                    inset 3px 0 6px rgba(56, 189, 248, 0.22),
                    inset -3px 0 6px rgba(255, 255, 255, 0.24);
                box-sizing: border-box;
                opacity: 0;
                visibility: hidden;
                pointer-events: none;
                filter: blur(0px);
                transform: translate3d(-50%, 0, 0) scale(0.06);
                will-change: transform, opacity, filter;
            }
            .liquid-search-popup.is-open {
                opacity: 1;
                visibility: visible;
                pointer-events: auto;
                filter: blur(0px);
                transform: translate3d(-50%, 0, 0) scale(1);
            }
            .liquid-search-popup.is-closing {
                visibility: visible;
                pointer-events: none;
            }
            .liquid-search-bar-row {
                display: flex;
                align-items: center;
                gap: 8px;
                width: 100%;
            }
            .liquid-search-input-wrap {
                position: relative;
                flex: 1 1 auto;
                min-width: 0;
                display: flex;
                align-items: center;
            }
            .liquid-search-input {
                width: 100%;
                height: 44px;
                padding: 0 16px;
                border-radius: 9999px;
                border: 1px solid rgba(255, 255, 255, 0.42);
                background:
                    radial-gradient(100% 120% at 50% 0%, rgba(255, 255, 255, 0.22) 0%, rgba(15, 23, 42, 0.24) 100%),
                    rgba(15, 23, 42, 0.28);
                box-shadow:
                    inset 0 1.5px 2px rgba(0, 0, 0, 0.35),
                    inset 0 -1px 1.5px rgba(255, 255, 255, 0.45);
                color: #ffffff;
                font-size: 16px;
                font-weight: 600;
                outline: none;
                box-sizing: border-box;
                text-shadow: 0 1px 2px rgba(15, 23, 42, 0.9);
            }
            .liquid-search-input::placeholder {
                color: rgba(241, 245, 249, 0.78);
                text-shadow: 0 1px 2px rgba(15, 23, 42, 0.85);
            }
            .liquid-search-input:focus {
                border-color: rgba(56, 189, 248, 0.9);
                box-shadow:
                    0 0 0 2px rgba(56, 189, 248, 0.28),
                    inset 0 1.5px 2px rgba(0, 0, 0, 0.35),
                    inset 0 -1px 1.5px rgba(255, 255, 255, 0.6);
            }
            .liquid-search-submit-btn {
                height: 44px;
                padding: 0 18px;
                border-radius: 9999px;
                border: 1px solid rgba(255, 255, 255, 0.46);
                background:
                    radial-gradient(100% 120% at 50% 0%, rgba(56, 189, 248, 0.45) 0%, rgba(0, 180, 204, 0.28) 65%, rgba(15, 23, 42, 0.35) 100%),
                    rgba(0, 180, 204, 0.25);
                box-shadow:
                    0 4px 12px rgba(0, 0, 0, 0.25),
                    inset 0 1.5px 1.5px rgba(255, 255, 255, 0.85),
                    inset 0 -1.5px 2px rgba(255, 255, 255, 0.30);
                color: #ffffff;
                font-size: 14px;
                font-weight: 800;
                letter-spacing: 0.03em;
                white-space: nowrap;
                cursor: pointer;
                flex-shrink: 0;
                text-shadow:
                    0 0 2px rgba(15, 23, 42, 0.98),
                    0 1px 3px rgba(0, 0, 0, 0.90);
                transition: transform 0.15s ease, border-color 0.2s ease;
            }
            .liquid-search-submit-btn:hover {
                transform: translateY(-1px);
                border-color: rgba(255, 255, 255, 0.78);
            }
            .liquid-search-submit-btn:active {
                transform: scale(0.94);
            }
            .liquid-search-history-list {
                list-style: none;
                margin: 0;
                padding: 4px;
                max-height: min(34vh, 220px);
                overflow-y: auto;
                overscroll-behavior: contain;
                border-radius: 18px;
                background: rgba(15, 23, 42, 0.32);
                border: 1px solid rgba(255, 255, 255, 0.24);
                box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.3);
                scrollbar-width: thin;
                scrollbar-color: rgba(56, 189, 248, 0.55) transparent;
            }
            .liquid-search-history-list:empty {
                display: none;
            }
            .liquid-search-history-header {
                padding: 5px 12px 4px 12px;
                font-size: 11px;
                font-weight: 700;
                color: #bae6fd;
                text-shadow: 0 1px 2px rgba(15, 23, 42, 0.95);
                letter-spacing: 0.03em;
            }
            .liquid-search-history-item {
                padding: 9px 12px;
                border-radius: 12px;
                color: #ffffff;
                font-size: 14.5px;
                font-weight: 600;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                text-shadow:
                    0 0 2px rgba(15, 23, 42, 0.98),
                    0 1px 3px rgba(0, 0, 0, 0.88);
                transition: background 0.15s ease;
            }
            .liquid-search-history-item:hover,
            .liquid-search-history-item:active {
                background: rgba(56, 189, 248, 0.25);
            }
            @media (max-width: 480px) {
                .liquid-search-popup {
                    bottom: calc(max(72px, calc(56px + env(safe-area-inset-bottom, 0px))) + 66px);
                    padding: 10px;
                    border-radius: 22px;
                }
            }
        `;
        document.head.appendChild(styleEl);
    }

    const existingDock = document.getElementById("liquidGlassBottomDock");
    if (existingDock) existingDock.remove();

    const existingSearchPopup = document.getElementById("liquidGlassSearchPopup");
    if (existingSearchPopup) existingSearchPopup.remove();

    const existingSearchBeam = document.getElementById("liquidGlassSearchBeam");
    if (existingSearchBeam) existingSearchBeam.remove();

    dockEl = document.createElement("nav");
    dockEl.id = "liquidGlassBottomDock";
    dockEl.className = "liquid-glass-dock is-expanded";
    dockEl.setAttribute("aria-label", "クイックアクション");

    // ドック上のタップ・クリックが背後要素に貫通しないように遮断
    ["pointerdown", "mousedown", "touchstart", "touchend", "click"].forEach(evtName => {
        dockEl!.addEventListener(evtName, (e: Event) => {
            e.stopPropagation();
        });
    });

    const createDockButton = (iconClass: string, labelText: string): HTMLButtonElement => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "liquid-glass-btn";

        const icon = document.createElement("i");
        icon.className = iconClass;

        const label = document.createElement("span");
        label.className = "liquid-btn-label";
        label.textContent = labelText;

        btn.appendChild(icon);
        btn.appendChild(label);
        return btn;
    };

    // --- Liquid Glass 検索ポップアップ（検索窓・検索ボタン・検索履歴）の構築 ---
    const searchPopupEl = document.createElement("div");
    searchPopupEl.id = "liquidGlassSearchPopup";
    searchPopupEl.className = "liquid-search-popup";

    // 背景要素へのクリック・タップ貫通を防止
    ["pointerdown", "mousedown", "touchstart", "click"].forEach(evtName => {
        searchPopupEl.addEventListener(evtName, (e: Event) => {
            e.stopPropagation();
        });
    });

    const searchBarRow = document.createElement("div");
    searchBarRow.className = "liquid-search-bar-row";

    const searchInputWrap = document.createElement("div");
    searchInputWrap.className = "liquid-search-input-wrap";

    const liquidInput = document.createElement("input");
    liquidInput.type = "text";
    liquidInput.className = "liquid-search-input";
    liquidInput.placeholder = "単語・熟語番号を入力...";
    liquidInput.autocomplete = "off";
    liquidInput.autocapitalize = "off";
    liquidInput.spellcheck = false;

    const liquidSubmitBtn = document.createElement("button");
    liquidSubmitBtn.type = "button";
    liquidSubmitBtn.className = "liquid-search-submit-btn";
    liquidSubmitBtn.textContent = "検索";

    const liquidHistoryList = document.createElement("ul");
    liquidHistoryList.className = "liquid-search-history-list";

    searchInputWrap.appendChild(liquidInput);
    searchBarRow.appendChild(searchInputWrap);
    searchBarRow.appendChild(liquidSubmitBtn);
    searchPopupEl.appendChild(searchBarRow);
    searchPopupEl.appendChild(liquidHistoryList);
    document.body.appendChild(searchPopupEl);

    // サーチライト投影用のSVGレイヤー（ドックの上・検索ポップアップの背後に配置）
    const svgNs = "http://www.w3.org/2000/svg";
    const searchBeamSvg = document.createElementNS(svgNs, "svg");
    searchBeamSvg.id = "liquidGlassSearchBeam";
    searchBeamSvg.setAttribute("class", "liquid-search-beam-layer");
    searchBeamSvg.setAttribute("aria-hidden", "true");
    searchBeamSvg.setAttribute("preserveAspectRatio", "none");
    searchBeamSvg.innerHTML = `
        <defs>
            <linearGradient id="liquid-beam-outer-grad" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="rgba(2, 132, 199, 0.88)" />
                <stop offset="35%" stop-color="rgba(14, 165, 233, 0.68)" />
                <stop offset="78%" stop-color="rgba(0, 164, 183, 0.48)" />
                <stop offset="100%" stop-color="rgba(2, 132, 199, 0.34)" />
            </linearGradient>
            <linearGradient id="liquid-beam-core-grad" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="rgba(224, 242, 254, 0.90)" />
                <stop offset="35%" stop-color="rgba(56, 189, 248, 0.62)" />
                <stop offset="78%" stop-color="rgba(14, 165, 233, 0.36)" />
                <stop offset="100%" stop-color="rgba(56, 189, 248, 0.22)" />
            </linearGradient>
            <radialGradient id="liquid-beam-source-grad" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="rgba(255, 255, 255, 0.95)" />
                <stop offset="42%" stop-color="rgba(56, 189, 248, 0.72)" />
                <stop offset="100%" stop-color="rgba(2, 132, 199, 0)" />
            </radialGradient>
            <radialGradient id="liquid-beam-halo-grad" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="rgba(14, 165, 233, 0.50)" />
                <stop offset="55%" stop-color="rgba(0, 180, 204, 0.28)" />
                <stop offset="100%" stop-color="rgba(2, 132, 199, 0)" />
            </radialGradient>
            <filter id="liquid-beam-soft-blur" filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
                <feGaussianBlur stdDeviation="9" />
            </filter>
            <filter id="liquid-beam-core-blur" filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
                <feGaussianBlur stdDeviation="4" />
            </filter>
        </defs>
        <g id="liquidBeamGroup">
            <ellipse id="liquidBeamHalo" fill="url(#liquid-beam-halo-grad)" filter="url(#liquid-beam-soft-blur)" />
            <polygon id="liquidBeamOuter" fill="url(#liquid-beam-outer-grad)" filter="url(#liquid-beam-soft-blur)" />
            <polygon id="liquidBeamCore" fill="url(#liquid-beam-core-grad)" filter="url(#liquid-beam-core-blur)" />
            <circle id="liquidBeamSource" r="18" fill="url(#liquid-beam-source-grad)" />
        </g>
    `;
    document.body.appendChild(searchBeamSvg);

    const beamGroupEl = searchBeamSvg.querySelector<SVGGElement>("#liquidBeamGroup");
    const beamOuterGrad = searchBeamSvg.querySelector<SVGLinearGradientElement>("#liquid-beam-outer-grad");
    const beamCoreGrad = searchBeamSvg.querySelector<SVGLinearGradientElement>("#liquid-beam-core-grad");
    const beamSoftFilter = searchBeamSvg.querySelector<SVGFilterElement>("#liquid-beam-soft-blur");
    const beamCoreFilter = searchBeamSvg.querySelector<SVGFilterElement>("#liquid-beam-core-blur");
    const beamHaloEl = searchBeamSvg.querySelector<SVGEllipseElement>("#liquidBeamHalo");
    const beamOuterEl = searchBeamSvg.querySelector<SVGPolygonElement>("#liquidBeamOuter");
    const beamCoreEl = searchBeamSvg.querySelector<SVGPolygonElement>("#liquidBeamCore");
    const beamSourceEl = searchBeamSvg.querySelector<SVGCircleElement>("#liquidBeamSource");

    // タップ・クリック後のゴーストクリック貫通を防ぐ一時シールド関数
    const blockGhostClickThrough = (): void => {
        const shield = document.createElement("div");
        Object.assign(shield.style, {
            position: "fixed",
            inset: "0",
            zIndex: "9998",
            background: "transparent",
            pointerEvents: "auto"
        });
        const swallow = (ev: Event): void => {
            ev.preventDefault();
            ev.stopPropagation();
        };
        ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click"].forEach(
            type => shield.addEventListener(type, swallow, { passive: false })
        );
        document.body.appendChild(shield);
        setTimeout(() => {
            shield.remove();
        }, 360);
    };

    // 1. 虫眼鏡アイコン + 検索
    const searchDockBtn = createDockButton("fa-solid fa-magnifying-glass", "検索");
    let isLiquidSearchOpen = false;
    let closeAnimTimer: ReturnType<typeof setTimeout> | null = null;

    interface SearchPopupLayout {
        sourceX: number;
        sourceY: number;
        popLeft: number;
        popTop: number;
        popWidth: number;
        popHeight: number;
        isAbove: boolean;
    }

    // 虫眼鏡ボタンの中心座標と可視領域（キーボード表示含む）を基準にポップアップ配置・transform-origin を計算
    const updatePopupOriginToSearchBtn = (): SearchPopupLayout => {
        const btnRect = searchDockBtn.getBoundingClientRect();
        const iconEl = searchDockBtn.querySelector<HTMLElement>("i");
        const iconRect = (iconEl || searchDockBtn).getBoundingClientRect();
        const dockRect = dockEl ? dockEl.getBoundingClientRect() : btnRect;

        const vv = window.visualViewport;
        const visibleTop = vv ? vv.offsetTop : 0;
        const visibleLeft = vv ? vv.offsetLeft : 0;
        const visibleWidth = vv ? vv.width : window.innerWidth;
        const visibleHeight = vv ? vv.height : window.innerHeight;
        const visibleBottom = visibleTop + visibleHeight;
        const margin = 12;

        const dockHiddenByKeyboard = dockRect.top >= visibleBottom - 20;
        const spaceAbove = Math.max(0, Math.min(dockRect.top, visibleBottom) - visibleTop);
        const spaceBelow = Math.max(0, visibleBottom - dockRect.bottom);
        const isAbove = dockHiddenByKeyboard || spaceAbove >= 220 || spaceAbove >= spaceBelow;

        // 可視領域（キーボードの上の空き領域）に合わせて履歴リストの高さ上限を自動調整
        const maxPopupHeight = Math.max(
            72,
            isAbove
                ? Math.min(dockRect.top - margin, visibleBottom - margin) - (visibleTop + margin)
                : visibleBottom - margin - Math.max(visibleTop + margin, dockRect.bottom + margin)
        );
        const barRowHeight = searchBarRow.offsetHeight || 44;
        const availableListHeight = Math.floor(maxPopupHeight - barRowHeight - 36);
        if (availableListHeight < 48) {
            liquidHistoryList.style.maxHeight = "0px";
            liquidHistoryList.style.display = "none";
        } else {
            liquidHistoryList.style.display = "";
            liquidHistoryList.style.maxHeight = `${Math.min(220, availableListHeight)}px`;
        }

        const popWidth = searchPopupEl.offsetWidth || Math.min(visibleWidth * 0.92, 440);
        const popHeight = searchPopupEl.offsetHeight || 68;
        const popCenterX = visibleLeft + visibleWidth / 2;
        const popLeft = popCenterX - popWidth / 2;
        const sourceX = iconRect.left + iconRect.width / 2;
        const sourceY = iconRect.top + iconRect.height / 2;

        let popTop: number;
        if (isAbove) {
            const desiredBottom = Math.min(dockRect.top - margin, visibleBottom - margin);
            popTop = Math.max(visibleTop + margin, desiredBottom - popHeight);
        } else {
            const desiredTop = Math.max(visibleTop + margin, dockRect.bottom + margin);
            popTop = Math.max(visibleTop + margin, Math.min(desiredTop, visibleBottom - margin - popHeight));
        }

        searchPopupEl.style.left = `${Math.round(popCenterX)}px`;
        searchPopupEl.style.top = `${Math.round(popTop)}px`;
        searchPopupEl.style.bottom = "auto";

        const originX = sourceX - popLeft;
        const originY = sourceY - popTop;
        searchPopupEl.style.transformOrigin = `${Math.round(originX)}px ${Math.round(originY)}px`;

        return {
            sourceX,
            sourceY,
            popLeft,
            popTop,
            popWidth,
            popHeight,
            isAbove
        };
    };

    // 検索履歴・入力候補リストの描画
    const renderLiquidSuggestions = (): void => {
        liquidHistoryList.innerHTML = "";
        const rawQuery = liquidInput.value.trim();

        if (!rawQuery) {
            const recent = getRecentSearches();
            if (recent.length === 0) return;

            const headerLi = document.createElement("li");
            headerLi.className = "liquid-search-history-header";
            headerLi.textContent = "最近の検索履歴";
            liquidHistoryList.appendChild(headerLi);

            recent.forEach(item => {
                const li = document.createElement("li");
                li.className = "liquid-search-history-item";
                li.innerHTML = `
                    <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${item.label}</span>
                    <i class="fa-solid fa-clock-rotate-left" style="font-size: 12px; opacity: 0.75; flex-shrink: 0;"></i>
                `;
                const triggerSelect = (ev: Event): void => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    executeLiquidSearch(item.searchValue);
                };
                li.addEventListener("click", triggerSelect);
                liquidHistoryList.appendChild(li);
            });
            return;
        }

        const dict = getData();
        const isNum = /^[0-9]+$/.test(rawQuery);
        const matches: { label: string; searchValue: string }[] = [];

        if (isNum) {
            (dict.idioms || []).forEach(item => {
                if (item.num !== undefined && String(item.num).startsWith(rawQuery)) {
                    matches.push({
                        label: `${item.num}. ${item.word}`,
                        searchValue: String(item.num)
                    });
                }
            });
        } else {
            const lowerQ = rawQuery.toLowerCase();
            const words = dict.words || [];
            words.forEach(item => {
                if (item.word && String(item.word).toLowerCase().startsWith(lowerQ)) {
                    matches.push({
                        label: String(item.word),
                        searchValue: String(item.word)
                    });
                }
            });
            if (matches.length < 15) {
                words.forEach(item => {
                    const w = String(item.word || "");
                    if (w && !w.toLowerCase().startsWith(lowerQ) && w.toLowerCase().includes(lowerQ)) {
                        matches.push({
                            label: w,
                            searchValue: w
                        });
                    }
                });
            }
        }

        matches.slice(0, 15).forEach(m => {
            const li = document.createElement("li");
            li.className = "liquid-search-history-item";
            li.innerHTML = `
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.label}</span>
                <i class="fa-solid fa-magnifying-glass" style="font-size: 11px; opacity: 0.7; flex-shrink: 0;"></i>
            `;
            const triggerSelect = (ev: Event): void => {
                ev.preventDefault();
                ev.stopPropagation();
                executeLiquidSearch(m.searchValue);
            };
            li.addEventListener("click", triggerSelect);
            liquidHistoryList.appendChild(li);
        });
    };

    // 背景部分をタップ・クリックした際に、背後への貫通を防ぎつつ虫眼鏡へ吸い込んで閉じる
    const onOutsideSearchPointerDown = (e: PointerEvent): void => {
        if (!isLiquidSearchOpen) return;
        const target = e.target as Node | null;
        if (target && (searchPopupEl.contains(target) || (dockEl && dockEl.contains(target)))) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        blockGhostClickThrough();
        suckIntoMagnifierAndClose();
    };

    const SEARCH_OPEN_DURATION = 950;
    const SEARCH_OPEN_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
    const SEARCH_CLOSE_DURATION = 260;
    const SEARCH_CLOSE_EASING = "cubic-bezier(0.36, 0, 0.66, -0.2)";

    let searchSparkNodes: HTMLElement[] = [];
    let searchSparkTimers: ReturnType<typeof setTimeout>[] = [];
    let searchSparkAnims: Animation[] = [];
    let searchBeamAnim: Animation | null = null;
    let searchPopupAnim: Animation | null = null;
    let searchBeamCloseTimer: ReturnType<typeof setTimeout> | null = null;

    const updateSearchBeamGeometry = (layout: SearchPopupLayout): void => {
        const svgRect = searchBeamSvg.getBoundingClientRect();
        const svgW = Math.max(1, svgRect.width || window.innerWidth);
        const svgH = Math.max(1, svgRect.height || window.innerHeight);
        const offsetX = svgRect.left;
        const offsetY = svgRect.top;

        searchBeamSvg.setAttribute("viewBox", `0 0 ${svgW} ${svgH}`);
        if (beamSoftFilter) {
            beamSoftFilter.setAttribute("x", "-40");
            beamSoftFilter.setAttribute("y", "-40");
            beamSoftFilter.setAttribute("width", String(svgW + 80));
            beamSoftFilter.setAttribute("height", String(svgH + 80));
        }
        if (beamCoreFilter) {
            beamCoreFilter.setAttribute("x", "-40");
            beamCoreFilter.setAttribute("y", "-40");
            beamCoreFilter.setAttribute("width", String(svgW + 80));
            beamCoreFilter.setAttribute("height", String(svgH + 80));
        }

        const sx = layout.sourceX - offsetX;
        const sy = layout.sourceY - offsetY;
        const popLeft = layout.popLeft - offsetX;
        const popTop = layout.popTop - offsetY;
        const popWidth = layout.popWidth;
        const popHeight = layout.popHeight;
        const isAbove = layout.isAbove;
        const popRight = popLeft + popWidth;
        const popBottom = popTop + popHeight;
        const popCenterX = popLeft + popWidth / 2;
        const popCenterY = popTop + popHeight / 2;
        const sideThreshold = 24;

        let outerPoints: string;
        let corePoints: string;
        let gradEndX: number;
        let gradEndY: number;
        let haloCx: number;
        let haloCy: number;
        let haloRx: number;
        let haloRy: number;

        if (sx < popLeft - sideThreshold) {
            // ② 検索ボックスが検索ボタンの右上側（または右下側）：ボックスの左辺全体を照らす
            const edgeX = popLeft + 10;
            outerPoints = `${sx},${sy} ${edgeX},${popTop} ${edgeX},${popBottom}`;
            corePoints = `${sx},${sy} ${edgeX},${popTop + popHeight * 0.14} ${edgeX},${popBottom - popHeight * 0.14}`;
            gradEndX = edgeX + 4;
            gradEndY = popCenterY;
            haloCx = popLeft + 4;
            haloCy = popCenterY;
            haloRx = 22;
            haloRy = Math.max(24, Math.round(popHeight * 0.5));
        } else if (sx > popRight + sideThreshold) {
            // ドック右端配置時（左上側／左下側）：ボックスの右辺全体を照らす
            const edgeX = popRight - 10;
            outerPoints = `${sx},${sy} ${edgeX},${popTop} ${edgeX},${popBottom}`;
            corePoints = `${sx},${sy} ${edgeX},${popTop + popHeight * 0.14} ${edgeX},${popBottom - popHeight * 0.14}`;
            gradEndX = edgeX - 4;
            gradEndY = popCenterY;
            haloCx = popRight - 4;
            haloCy = popCenterY;
            haloRx = 22;
            haloRy = Math.max(24, Math.round(popHeight * 0.5));
        } else {
            // ① 検索ボックスが検索ボタンの真上（または真下）：ボックスの底辺（または上辺）全体を照らす
            const edgeY = isAbove ? popBottom - 10 : popTop + 10;
            outerPoints = `${sx},${sy} ${popLeft},${edgeY} ${popRight},${edgeY}`;
            corePoints = `${sx},${sy} ${popLeft + popWidth * 0.14},${edgeY} ${popRight - popWidth * 0.14},${edgeY}`;
            gradEndX = popCenterX;
            gradEndY = isAbove ? edgeY - 4 : edgeY + 4;
            haloCx = popCenterX;
            haloCy = isAbove ? popBottom - 4 : popTop + 4;
            haloRx = Math.round(popWidth * 0.5);
            haloRy = 22;
        }

        if (beamOuterGrad) {
            beamOuterGrad.setAttribute("x1", String(sx));
            beamOuterGrad.setAttribute("y1", String(sy));
            beamOuterGrad.setAttribute("x2", String(gradEndX));
            beamOuterGrad.setAttribute("y2", String(gradEndY));
        }
        if (beamCoreGrad) {
            beamCoreGrad.setAttribute("x1", String(sx));
            beamCoreGrad.setAttribute("y1", String(sy));
            beamCoreGrad.setAttribute("x2", String(gradEndX));
            beamCoreGrad.setAttribute("y2", String(gradEndY));
        }
        if (beamOuterEl) {
            beamOuterEl.setAttribute("points", outerPoints);
        }
        if (beamCoreEl) {
            beamCoreEl.setAttribute("points", corePoints);
        }
        if (beamSourceEl) {
            beamSourceEl.setAttribute("cx", String(sx));
            beamSourceEl.setAttribute("cy", String(sy));
        }
        if (beamHaloEl) {
            beamHaloEl.setAttribute("cx", String(haloCx));
            beamHaloEl.setAttribute("cy", String(haloCy));
            beamHaloEl.setAttribute("rx", String(haloRx));
            beamHaloEl.setAttribute("ry", String(haloRy));
        }
        if (beamGroupEl) {
            beamGroupEl.style.transformOrigin = `${sx}px ${sy}px`;
        }
    };

    const hideSearchBeamImmediate = (): void => {
        if (searchBeamCloseTimer) {
            clearTimeout(searchBeamCloseTimer);
            searchBeamCloseTimer = null;
        }
        if (searchBeamAnim) {
            searchBeamAnim.cancel();
            searchBeamAnim = null;
        }
        if (searchPopupAnim) {
            searchPopupAnim.cancel();
            searchPopupAnim = null;
        }
        if (beamGroupEl) {
            beamGroupEl.style.transform = "";
            beamGroupEl.style.opacity = "";
        }
        searchBeamSvg.style.opacity = "0";
    };

    cleanupSearchSpark = (): void => {
        searchSparkTimers.forEach(t => clearTimeout(t));
        searchSparkTimers = [];
        searchSparkAnims.forEach(a => a.cancel());
        searchSparkAnims = [];
        searchSparkNodes.forEach(n => n.remove());
        searchSparkNodes = [];
        hideSearchBeamImmediate();
        searchDockBtn.classList.remove("is-search-bouncing", "is-search-sucking");
    };

    const playSearchBounceAndSpark = (layout: SearchPopupLayout): void => {
        if (cleanupSearchSpark) {
            cleanupSearchSpark();
        }

        // 1. レンズ・ズーム（0.95s）
        void searchDockBtn.offsetWidth;
        searchDockBtn.classList.add("is-search-bouncing");
        const bounceTimer = setTimeout(() => {
            searchDockBtn.classList.remove("is-search-bouncing");
        }, SEARCH_OPEN_DURATION + 30);
        searchSparkTimers.push(bounceTimer);

        // 2. サーチライト投影＆検索ボックス出現を同一時間・同一イージング・同一スケール曲線で完全同期
        updateSearchBeamGeometry(layout);
        searchBeamSvg.style.opacity = "1";

        if (beamGroupEl && typeof beamGroupEl.animate === "function") {
            const openBeamAnim = beamGroupEl.animate(
                [
                    { transform: "scale(0.06)", opacity: 0 },
                    { transform: "scale(0.859)", opacity: 1, offset: 0.85 },
                    { transform: "scale(1)", opacity: 0.72 }
                ],
                {
                    duration: SEARCH_OPEN_DURATION,
                    easing: SEARCH_OPEN_EASING,
                    fill: "forwards"
                }
            );
            searchBeamAnim = openBeamAnim;
            openBeamAnim.onfinish = () => {
                if (searchBeamAnim !== openBeamAnim) return;
                beamGroupEl.style.transform = "scale(1)";
                beamGroupEl.style.opacity = "0.72";
                openBeamAnim.cancel();
                searchBeamAnim = null;
            };
        }

        if (typeof searchPopupEl.animate === "function") {
            const openPopupAnim = searchPopupEl.animate(
                [
                    { transform: "translate3d(-50%, 0, 0) scale(0.06)", opacity: 0, filter: "blur(6px)" },
                    { transform: "translate3d(-50%, 0, 0) scale(0.859)", opacity: 1, filter: "blur(0.5px)", offset: 0.85 },
                    { transform: "translate3d(-50%, 0, 0) scale(1)", opacity: 1, filter: "blur(0px)" }
                ],
                {
                    duration: SEARCH_OPEN_DURATION,
                    easing: SEARCH_OPEN_EASING,
                    fill: "forwards"
                }
            );
            searchPopupAnim = openPopupAnim;
            openPopupAnim.onfinish = () => {
                if (searchPopupAnim !== openPopupAnim) return;
                openPopupAnim.cancel();
                searchPopupAnim = null;
            };
        }

        if (typeof searchDockBtn.animate !== "function") return;

        // 3. マイクロスパークを重ねる
        const centerX = layout.sourceX;
        const centerY = layout.sourceY;
        const dirY = layout.isAbove ? -1 : 1;

        const ringEl = document.createElement("span");
        ringEl.className = "liquid-search-ring";
        ringEl.style.left = `${centerX}px`;
        ringEl.style.top = `${centerY}px`;
        document.body.appendChild(ringEl);
        searchSparkNodes.push(ringEl);

        const ringAnim = ringEl.animate(
            [
                { transform: "translate3d(-50%, -50%, 0) scale(0.45)", opacity: 0.95 },
                { transform: "translate3d(-50%, -50%, 0) scale(2.65)", opacity: 0 }
            ],
            {
                duration: 560,
                easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                fill: "forwards"
            }
        );
        searchSparkAnims.push(ringAnim);

        const sparkColors = ["#ffffff", "#e0f2fe", "#7dd3fc", "#38bdf8", "#00b4cc"];
        const sparkCount = 12;

        for (let i = 0; i < sparkCount; i++) {
            const angle = (Math.PI * 2 * i) / sparkCount + (i % 2 === 0 ? 0.14 : -0.1);
            const dist = (i % 2 === 0 ? 32 : 21) + (i % 3) * 4;
            const dx = Math.cos(angle) * dist;
            const dy = Math.sin(angle) * dist + 7 * dirY;
            const size = i % 3 === 0 ? 4.5 : i % 2 === 0 ? 3.5 : 2.5;
            const color = sparkColors[i % sparkColors.length];

            const spark = document.createElement("span");
            spark.className = "liquid-search-spark";
            spark.style.left = `${centerX}px`;
            spark.style.top = `${centerY}px`;
            spark.style.width = `${size}px`;
            spark.style.height = `${size}px`;
            spark.style.backgroundColor = color;
            spark.style.boxShadow = `0 0 8px ${color}`;
            document.body.appendChild(spark);
            searchSparkNodes.push(spark);

            const sparkAnim = spark.animate(
                [
                    {
                        transform: "translate3d(-50%, -50%, 0) scale(0.4)",
                        opacity: 1
                    },
                    {
                        transform: `translate3d(calc(-50% + ${dx * 0.72}px), calc(-50% + ${dy * 0.72}px), 0) scale(1.1)`,
                        opacity: 0.95,
                        offset: 0.45
                    },
                    {
                        transform: `translate3d(calc(-50% + ${dx}px), calc(-50% + ${dy}px), 0) scale(0.15)`,
                        opacity: 0
                    }
                ],
                {
                    duration: 520 + (i % 3) * 75,
                    easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                    fill: "forwards"
                }
            );
            searchSparkAnims.push(sparkAnim);
        }

        const cleanupTimer = setTimeout(() => {
            searchSparkAnims.forEach(a => a.cancel());
            searchSparkAnims = [];
            searchSparkNodes.forEach(n => n.remove());
            searchSparkNodes = [];
        }, 720);
        searchSparkTimers.push(cleanupTimer);
    };

    const playSearchSuckBounce = (): void => {
        searchDockBtn.classList.remove("is-search-bouncing", "is-search-sucking");
        void searchDockBtn.offsetWidth;
        searchDockBtn.classList.add("is-search-sucking");
        const suckTimer = setTimeout(() => {
            searchDockBtn.classList.remove("is-search-sucking");
        }, 340);
        searchSparkTimers.push(suckTimer);
    };

    // 虫眼鏡ボタンへ吸い込まれるアニメーションで閉じる（入力文字もリセット・サーチライトと完全同期）
    const suckIntoMagnifierAndClose = (): void => {
        if (!isLiquidSearchOpen) return;
        isLiquidSearchOpen = false;
        document.removeEventListener("pointerdown", onOutsideSearchPointerDown, true);
        searchDockBtn.classList.remove("is-active-search");

        // 出現途中で閉じた場合も現在スケールからシームレスに吸い込む
        let openProgress = 1;
        if (searchBeamAnim && searchBeamAnim.playState === "running") {
            const p = searchBeamAnim.effect?.getComputedTiming().progress;
            if (typeof p === "number" && Number.isFinite(p)) {
                openProgress = Math.max(0.02, Math.min(1, p));
            }
        }
        const startScale = 0.06 + 0.94 * openProgress;
        const startBeamOpacity =
            openProgress < 0.85
                ? openProgress / 0.85
                : 1 - ((openProgress - 0.85) / 0.15) * 0.28;
        const startPopupOpacity = Math.min(1, openProgress / 0.85);
        const startPopupBlur =
            openProgress < 0.85
                ? 6 - (openProgress / 0.85) * 5.5
                : 0.5 * (1 - (openProgress - 0.85) / 0.15);

        if (closeAnimTimer) {
            clearTimeout(closeAnimTimer);
            closeAnimTimer = null;
        }
        if (searchBeamCloseTimer) {
            clearTimeout(searchBeamCloseTimer);
            searchBeamCloseTimer = null;
        }
        if (searchBeamAnim) {
            searchBeamAnim.cancel();
            searchBeamAnim = null;
        }
        if (searchPopupAnim) {
            searchPopupAnim.cancel();
            searchPopupAnim = null;
        }

        const layout = updatePopupOriginToSearchBtn();
        updateSearchBeamGeometry(layout);
        playSearchSuckBounce();
        liquidInput.value = "";
        liquidInput.blur();

        searchPopupEl.classList.remove("is-open");
        searchPopupEl.classList.add("is-closing");

        const finishClose = (): void => {
            hideSearchBeamImmediate();
            searchPopupEl.classList.remove("is-closing");
            liquidHistoryList.innerHTML = "";
            liquidHistoryList.style.maxHeight = "";
            liquidHistoryList.style.display = "";
        };

        if (
            beamGroupEl &&
            typeof beamGroupEl.animate === "function" &&
            typeof searchPopupEl.animate === "function"
        ) {
            searchBeamSvg.style.opacity = "1";
            const closeBeamAnim = beamGroupEl.animate(
                [
                    { transform: `scale(${startScale})`, opacity: startBeamOpacity },
                    { transform: "scale(0.06)", opacity: 0 }
                ],
                {
                    duration: SEARCH_CLOSE_DURATION,
                    easing: SEARCH_CLOSE_EASING,
                    fill: "forwards"
                }
            );
            const closePopupAnim = searchPopupEl.animate(
                [
                    {
                        transform: `translate3d(-50%, 0, 0) scale(${startScale})`,
                        opacity: startPopupOpacity,
                        filter: `blur(${startPopupBlur.toFixed(2)}px)`
                    },
                    {
                        transform: "translate3d(-50%, 0, 0) scale(0.06)",
                        opacity: 0,
                        filter: "blur(4px)"
                    }
                ],
                {
                    duration: SEARCH_CLOSE_DURATION,
                    easing: SEARCH_CLOSE_EASING,
                    fill: "forwards"
                }
            );
            searchBeamAnim = closeBeamAnim;
            searchPopupAnim = closePopupAnim;

            closePopupAnim.onfinish = () => {
                if (searchPopupAnim !== closePopupAnim) return;
                finishClose();
            };
        } else {
            finishClose();
        }
    };

    // 検索実行時などに即座に非表示にして入力文字をクリア
    closeLiquidSearchImmediate = (): void => {
        isLiquidSearchOpen = false;
        document.removeEventListener("pointerdown", onOutsideSearchPointerDown, true);
        searchDockBtn.classList.remove("is-active-search");
        if (cleanupSearchSpark) {
            cleanupSearchSpark();
        }
        if (closeAnimTimer) {
            clearTimeout(closeAnimTimer);
            closeAnimTimer = null;
        }
        liquidInput.value = "";
        liquidInput.blur();
        liquidHistoryList.innerHTML = "";
        liquidHistoryList.style.maxHeight = "";
        liquidHistoryList.style.display = "";
        searchPopupEl.classList.remove("is-open", "is-closing");
    };

    const executeLiquidSearch = (rawTarget: string): void => {
        const target = rawTarget.trim();
        if (!target) return;
        blockGhostClickThrough();
        if (closeLiquidSearchImmediate) {
            closeLiquidSearchImmediate();
        }
        onSelectWord(target);
    };

    liquidInput.addEventListener("input", () => {
        renderLiquidSuggestions();
        if (isLiquidSearchOpen) {
            const layout = updatePopupOriginToSearchBtn();
            updateSearchBeamGeometry(layout);
        }
    });

    liquidInput.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            executeLiquidSearch(liquidInput.value);
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            suckIntoMagnifierAndClose();
        }
    });

    liquidSubmitBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        executeLiquidSearch(liquidInput.value);
    });

    searchDockBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();

        if (isLiquidSearchOpen) {
            // 入力途中でもう一度虫眼鏡ボタンを押したら、虫眼鏡ボタンに吸い込まれて消える（文字も消去）
            suckIntoMagnifierAndClose();
            return;
        }

        // 開くときは常に空の状態から開始し、虫眼鏡ボタンからひょいっと飛び出して即座にフォーカス
        if (closeAnimTimer) {
            clearTimeout(closeAnimTimer);
            closeAnimTimer = null;
        }
        liquidInput.value = "";
        renderLiquidSuggestions();
        const layout = updatePopupOriginToSearchBtn();

        isLiquidSearchOpen = true;
        searchDockBtn.classList.add("is-active-search");
        searchPopupEl.classList.remove("is-closing");
        searchPopupEl.classList.add("is-open");
        playSearchBounceAndSpark(layout);
        document.addEventListener("pointerdown", onOutsideSearchPointerDown, true);

        // モバイルでも即座にキーボードが立ち上がるよう同期フォーカス
        liquidInput.focus({ preventScroll: true });
    });

    // 2. 星アイコン + 登録
    dockStarBtn = createDockButton("fa-regular fa-star", "登録");
    let starFireworkNodes: HTMLElement[] = [];
    let starFireworkTimers: ReturnType<typeof setTimeout>[] = [];
    let starFireworkAnims: Animation[] = [];

    cleanupStarFirework = (): void => {
        starFireworkTimers.forEach(t => clearTimeout(t));
        starFireworkTimers = [];
        starFireworkAnims.forEach(a => a.cancel());
        starFireworkAnims = [];
        starFireworkNodes.forEach(n => n.remove());
        starFireworkNodes = [];
        isStarFireworkAnimating = false;
        if (dockStarBtn) {
            dockStarBtn.classList.remove("is-star-lit");
            const iconEl = dockStarBtn.querySelector<HTMLElement>("i");
            if (iconEl) {
                iconEl.style.opacity = "";
            }
        }
    };

    const playDockStarFirework = (onComplete: () => void): void => {
        if (!dockStarBtn || !dockEl || typeof dockStarBtn.animate !== "function") {
            onComplete();
            return;
        }
        if (cleanupStarFirework) {
            cleanupStarFirework();
        }

        const iconEl = dockStarBtn.querySelector<HTMLElement>("i");
        if (!iconEl) {
            onComplete();
            return;
        }

        isStarFireworkAnimating = true;

        const iconRect = iconEl.getBoundingClientRect();
        const dockRect = dockEl.getBoundingClientRect();
        const startX = iconRect.left + iconRect.width / 2;
        const startY = iconRect.top + iconRect.height / 2;
        const iconHeight = iconRect.height || (window.innerWidth <= 480 ? 14 : 16);
        const starFontSize = Math.round(iconHeight * 1.15);
        const targetY = Math.max(starFontSize, dockRect.top - starFontSize * 0.75);
        const liftDy = targetY - startY;

        iconEl.style.opacity = "0";

        const flightEl = document.createElement("div");
        flightEl.className = "liquid-star-flight";
        flightEl.style.left = `${startX}px`;
        flightEl.style.top = `${startY}px`;

        const flightIcon = document.createElement("i");
        flightIcon.className = "fa-solid fa-star";
        flightIcon.style.fontSize = `${starFontSize}px`;
        flightEl.appendChild(flightIcon);
        document.body.appendChild(flightEl);
        starFireworkNodes.push(flightEl);

        const riseAnim = flightEl.animate(
            [
                {
                    transform: "translate3d(-50%, -50%, 0) scale(1)",
                    opacity: 1
                },
                {
                    transform: `translate3d(-50%, calc(-50% + ${liftDy}px), 0) scale(1.25)`,
                    opacity: 1
                }
            ],
            {
                duration: 320,
                easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                fill: "forwards"
            }
        );
        starFireworkAnims.push(riseAnim);

        riseAnim.onfinish = () => {
            if (!isStarFireworkAnimating) return;

            const spinAnim = flightEl.animate(
                [
                    {
                        transform: `perspective(360px) translate3d(-50%, calc(-50% + ${liftDy}px), 0) rotateY(0deg) scale(1.25)`,
                        filter: "brightness(1)"
                    },
                    {
                        transform: `perspective(360px) translate3d(-50%, calc(-50% + ${liftDy}px), 0) rotateY(180deg) scale(1.32)`,
                        filter: "brightness(1.38)",
                        offset: 0.5
                    },
                    {
                        transform: `perspective(360px) translate3d(-50%, calc(-50% + ${liftDy}px), 0) rotateY(360deg) scale(1.28)`,
                        filter: "brightness(1.15)"
                    }
                ],
                {
                    duration: 420,
                    easing: "cubic-bezier(0.42, 0, 0.25, 1)",
                    fill: "forwards"
                }
            );
            starFireworkAnims.push(spinAnim);

            spinAnim.onfinish = () => {
                if (!isStarFireworkAnimating) return;

                const burstAnim = flightEl.animate(
                    [
                        {
                            transform: `translate3d(-50%, calc(-50% + ${liftDy}px), 0) scale(1.28)`,
                            opacity: 1
                        },
                        {
                            transform: `translate3d(-50%, calc(-50% + ${liftDy}px), 0) scale(1.55)`,
                            opacity: 0
                        }
                    ],
                    {
                        duration: 140,
                        easing: "ease-out",
                        fill: "forwards"
                    }
                );
                starFireworkAnims.push(burstAnim);

                const flashEl = document.createElement("div");
                flashEl.className = "liquid-star-flash";
                flashEl.style.left = `${startX}px`;
                flashEl.style.top = `${targetY}px`;
                document.body.appendChild(flashEl);
                starFireworkNodes.push(flashEl);

                const flashAnim = flashEl.animate(
                    [
                        { transform: "translate3d(-50%, -50%, 0) scale(0.4)", opacity: 0.95 },
                        { transform: "translate3d(-50%, -50%, 0) scale(2.8)", opacity: 0 }
                    ],
                    {
                        duration: 240,
                        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                        fill: "forwards"
                    }
                );
                starFireworkAnims.push(flashAnim);

                const sparkColors = ["#fbbf24", "#fde68a", "#f59e0b", "#ffffff"];
                const sparkCount = 16;

                for (let i = 0; i < sparkCount; i++) {
                    const angle = (Math.PI * 2 * i) / sparkCount + (i % 2 === 0 ? 0.08 : -0.08);
                    const dist = (i % 2 === 0 ? 28 : 19) + (i % 3) * 4;
                    const dx = Math.cos(angle) * dist;
                    const dy = Math.sin(angle) * dist;
                    const size = i % 2 === 0 ? 4.5 : 3;
                    const color = sparkColors[i % sparkColors.length];

                    const spark = document.createElement("span");
                    spark.className = "liquid-star-spark";
                    spark.style.left = `${startX}px`;
                    spark.style.top = `${targetY}px`;
                    spark.style.width = `${size}px`;
                    spark.style.height = `${size}px`;
                    spark.style.backgroundColor = color;
                    spark.style.boxShadow = `0 0 6px ${color}`;
                    document.body.appendChild(spark);
                    starFireworkNodes.push(spark);

                    const sparkAnim = spark.animate(
                        [
                            {
                                transform: "translate3d(-50%, -50%, 0) scale(1)",
                                opacity: 1
                            },
                            {
                                transform: `translate3d(calc(-50% + ${dx * 0.78}px), calc(-50% + ${dy * 0.78}px), 0) scale(0.95)`,
                                opacity: 0.95,
                                offset: 0.55
                            },
                            {
                                transform: `translate3d(calc(-50% + ${dx}px), calc(-50% + ${dy + 8}px), 0) scale(0.15)`,
                                opacity: 0
                            }
                        ],
                        {
                            duration: 380 + (i % 3) * 55,
                            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                            fill: "forwards"
                        }
                    );
                    starFireworkAnims.push(sparkAnim);
                }

                const litTimer = setTimeout(() => {
                    isStarFireworkAnimating = false;
                    onComplete();
                    if (dockStarBtn) {
                        dockStarBtn.classList.remove("is-star-lit");
                        void dockStarBtn.offsetWidth;
                        dockStarBtn.classList.add("is-star-lit");
                        const removeLitTimer = setTimeout(() => {
                            if (dockStarBtn) {
                                dockStarBtn.classList.remove("is-star-lit");
                            }
                        }, 400);
                        starFireworkTimers.push(removeLitTimer);
                    }
                }, 140);
                starFireworkTimers.push(litTimer);

                const cleanupTimer = setTimeout(() => {
                    starFireworkAnims.forEach(a => a.cancel());
                    starFireworkAnims = [];
                    starFireworkNodes.forEach(n => n.remove());
                    starFireworkNodes = [];
                }, 520);
                starFireworkTimers.push(cleanupTimer);
            };
        };
    };

    dockStarBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!currentDockEntry) return;
        const nowActive = toggleBookmark(currentDockEntry, currentDockIsNumber);
        if (nowActive) {
            playDockStarFirework(() => {
                updateDockStarState();
            });
            syncPageBookmarkButtons();
        } else {
            if (cleanupStarFirework) {
                cleanupStarFirework();
            }
            syncPageBookmarkButtons();
        }
    });

    // 3. しおりアイコン + 単語帳（件数バッジ付き）
    const bookmarkDockBtn = createDockButton("fa-solid fa-bookmark", "単語帳");
    dockBookmarkBadgeEl = document.createElement("span");
    dockBookmarkBadgeEl.className = "liquid-dock-badge";
    bookmarkDockBtn.appendChild(dockBookmarkBadgeEl);
    updateNavBadge();

    // 4. カードアイコン + テスト
    const testDockBtn = createDockButton("fa-solid fa-clone", "テスト");
    let testWarpNodes: HTMLElement[] = [];
    let testWarpTimers: ReturnType<typeof setTimeout>[] = [];
    let testWarpAnims: Animation[] = [];

    cleanupTestWarp = (): void => {
        testWarpTimers.forEach(t => clearTimeout(t));
        testWarpTimers = [];
        testWarpAnims.forEach(a => a.cancel());
        testWarpAnims = [];
        testWarpNodes.forEach(n => n.remove());
        testWarpNodes = [];
        bookmarkDockBtn.classList.remove("is-test-warping");
        testDockBtn.classList.remove("is-test-warping");
    };

    const playModalButtonWarpBurst = (targetBtn: HTMLButtonElement): void => {
        if (cleanupTestWarp) {
            cleanupTestWarp();
        }

        void targetBtn.offsetWidth;
        targetBtn.classList.add("is-test-warping");
        const removeClassTimer = setTimeout(() => {
            targetBtn.classList.remove("is-test-warping");
        }, 560);
        testWarpTimers.push(removeClassTimer);

        if (typeof targetBtn.animate !== "function") return;

        const iconEl = targetBtn.querySelector<HTMLElement>("i");
        const originRect = (iconEl || targetBtn).getBoundingClientRect();
        const centerX = originRect.left + originRect.width / 2;
        const centerY = originRect.top + originRect.height / 2;

        const ringEl = document.createElement("span");
        ringEl.className = "liquid-test-ring";
        ringEl.style.left = `${centerX}px`;
        ringEl.style.top = `${centerY}px`;
        document.body.appendChild(ringEl);
        testWarpNodes.push(ringEl);

        const ringAnim = ringEl.animate(
            [
                { transform: "translate3d(-50%, -50%, 0) scale(0.45)", opacity: 0.95 },
                { transform: "translate3d(-50%, -50%, 0) scale(2.8)", opacity: 0 }
            ],
            {
                duration: 460,
                easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                fill: "forwards"
            }
        );
        testWarpAnims.push(ringAnim);

        const sparkColors = ["#ffffff", "#e0f2fe", "#7dd3fc", "#38bdf8", "#00b4cc"];
        const sparkCount = 10;
        const toCenterX = window.innerWidth / 2 - centerX;
        const toCenterY = window.innerHeight / 2 - centerY;
        const baseAngle = Math.atan2(toCenterY, toCenterX);

        for (let i = 0; i < sparkCount; i++) {
            const spread = ((i / (sparkCount - 1)) - 0.5) * 1.45;
            const angle = baseAngle + spread;
            const dist = 34 + (i % 3) * 18;
            const dx = Math.cos(angle) * dist;
            const dy = Math.sin(angle) * dist;
            const size = i % 3 === 0 ? 4.5 : i % 2 === 0 ? 3.5 : 2.5;
            const color = sparkColors[i % sparkColors.length];

            const spark = document.createElement("span");
            spark.className = "liquid-test-spark";
            spark.style.left = `${centerX}px`;
            spark.style.top = `${centerY}px`;
            spark.style.width = `${size}px`;
            spark.style.height = `${size}px`;
            spark.style.backgroundColor = color;
            spark.style.boxShadow = `0 0 8px ${color}`;
            document.body.appendChild(spark);
            testWarpNodes.push(spark);

            const sparkAnim = spark.animate(
                [
                    {
                        transform: "translate3d(-50%, -50%, 0) scale(0.4)",
                        opacity: 1
                    },
                    {
                        transform: `translate3d(calc(-50% + ${dx * 0.72}px), calc(-50% + ${dy * 0.72}px), 0) scale(1.1)`,
                        opacity: 0.92,
                        offset: 0.45
                    },
                    {
                        transform: `translate3d(calc(-50% + ${dx}px), calc(-50% + ${dy}px), 0) scale(0.15)`,
                        opacity: 0
                    }
                ],
                {
                    duration: 420 + (i % 3) * 65,
                    easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                    fill: "forwards"
                }
            );
            testWarpAnims.push(sparkAnim);
        }

        const cleanupTimer = setTimeout(() => {
            testWarpAnims.forEach(a => a.cancel());
            testWarpAnims = [];
            testWarpNodes.forEach(n => n.remove());
            testWarpNodes = [];
        }, 640);
        testWarpTimers.push(cleanupTimer);
    };

    bookmarkDockBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (isLiquidSearchOpen && closeLiquidSearchImmediate) {
            closeLiquidSearchImmediate();
        }
        openBookmarkModal(getData, getRecentSearches, onSelectWord, "list");
    });

    testDockBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (isLiquidSearchOpen && closeLiquidSearchImmediate) {
            closeLiquidSearchImmediate();
        }
        playModalButtonWarpBurst(testDockBtn);
        openBookmarkModal(getData, getRecentSearches, onSelectWord, "card", testDockBtn);
    });

    // 4. メガホンアイコン + 発音
    const pronDockBtn = createDockButton("fa-solid fa-bullhorn", "発音");
    pronDockBtn.classList.add("is-pron-btn");
    dockPronBtn = pronDockBtn;

    const pronIcon = pronDockBtn.querySelector<HTMLElement>("i");
    if (pronIcon && pronIcon.parentElement) {
        const iconWrap = document.createElement("span");
        iconWrap.className = "liquid-pron-icon-wrap";
        pronIcon.parentElement.insertBefore(iconWrap, pronIcon);
        iconWrap.appendChild(pronIcon);

        const eqBars = document.createElement("span");
        eqBars.className = "liquid-eq-bars";
        eqBars.setAttribute("aria-hidden", "true");
        for (let i = 0; i < 5; i++) {
            const bar = document.createElement("span");
            bar.className = "liquid-eq-bar";
            eqBars.appendChild(bar);
        }
        iconWrap.appendChild(eqBars);
    }

    if (unsubscribeAudioPlayback) {
        unsubscribeAudioPlayback();
        unsubscribeAudioPlayback = null;
    }
    unsubscribeAudioPlayback = onAudioPlaybackChange(isPlaying => {
        if (!dockPronBtn) return;
        dockPronBtn.classList.toggle("is-playing-audio", isPlaying);
    });

    pronDockBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const mainAudioBtn =
            document.querySelector<HTMLElement>("#results .entry .w-p4-header .audio_button") ||
            document.querySelector<HTMLElement>("#results .entry .audio_button");
        if (mainAudioBtn) {
            mainAudioBtn.click();
        }
    });

    // 左下の円形トグルボタン（押すと右へゴムのように伸びて少し縮み下部ドックを展開／再押下で円に戻る）
    const toggleDockBtn = document.createElement("button");
    toggleDockBtn.type = "button";
    toggleDockBtn.className = "liquid-dock-toggle-btn";
    toggleDockBtn.setAttribute("aria-label", "クイックアクションを閉じる");
    toggleDockBtn.setAttribute("aria-expanded", "true");

    const toggleDockIcon = document.createElement("i");
    toggleDockIcon.className = "fa-solid fa-xmark";
    toggleDockBtn.appendChild(toggleDockIcon);

    const dockActionsWrap = document.createElement("div");
    dockActionsWrap.className = "liquid-dock-actions";
    dockActionsWrap.appendChild(searchDockBtn);
    dockActionsWrap.appendChild(dockStarBtn);
    dockActionsWrap.appendChild(bookmarkDockBtn);
    dockActionsWrap.appendChild(testDockBtn);
    dockActionsWrap.appendChild(pronDockBtn);

    dockEl.appendChild(toggleDockBtn);
    dockEl.appendChild(dockActionsWrap);

    let isDockExpanded = true;
    let dockSide: "left" | "right" = "left";
    let currentDockAnim: Animation | null = null;
    let currentActionsAnim: Animation | null = null;
    let currentToggleBtnAnim: Animation | null = null;
    let currentSnapAnim: Animation | null = null;

    const getCollapsedCircleWidth = (): number => {
        const vw = document.documentElement.clientWidth || window.innerWidth;
        return Math.round(Math.min(52, Math.max(44, vw * 0.075)));
    };

    const cancelDockAnimations = (): void => {
        if (currentDockAnim) {
            currentDockAnim.cancel();
            currentDockAnim = null;
        }
        if (currentActionsAnim) {
            currentActionsAnim.cancel();
            currentActionsAnim = null;
        }
        if (currentToggleBtnAnim) {
            currentToggleBtnAnim.cancel();
            currentToggleBtnAnim = null;
        }
        if (currentSnapAnim) {
            currentSnapAnim.cancel();
            currentSnapAnim = null;
        }
    };

    const applyDockSide = (side: "left" | "right"): void => {
        dockSide = side;
        if (!dockEl) return;
        dockEl.classList.toggle("is-dock-right", side === "right");
        dockEl.style.left = "";
        dockEl.style.right = "";
    };

    const setToggleVisualState = (expanded: boolean): void => {
        toggleDockIcon.className = expanded ? "fa-solid fa-xmark" : "fa-solid fa-bars";
        toggleDockBtn.setAttribute("aria-label", expanded ? "クイックアクションを閉じる" : "クイックアクションを開く");
        toggleDockBtn.setAttribute("aria-expanded", String(expanded));
    };

    const expandDock = (immediate = false): void => {
        if (!dockEl) return;
        if (isDockExpanded) {
            if (immediate) {
                cancelDockAnimations();
                dockEl.classList.add("is-expanded");
                dockEl.style.width = "";
                setToggleVisualState(true);
            }
            return;
        }
        cancelDockAnimations();
        isDockExpanded = true;
        setToggleVisualState(true);

        if (immediate || typeof dockEl.animate !== "function") {
            dockEl.classList.add("is-expanded");
            dockEl.style.width = "";
            return;
        }

        const isRight = dockSide === "right";
        const dirSign = isRight ? -1 : 1;
        const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
        const initialRect = dockEl.getBoundingClientRect();
        const collapsedWidth = initialRect.width || getCollapsedCircleWidth();
        const collapsedHeight = initialRect.height || collapsedWidth;
        const edgeOffset = isRight ? Math.max(0, viewportWidth - initialRect.right) : Math.max(0, initialRect.left);

        // 展開時の横幅・高さ（画面幅に応じたCSS定義値）を計測
        dockEl.classList.add("is-expanded");
        dockEl.style.width = "";
        const expandedRect = dockEl.getBoundingClientRect();
        const measuredWidth = expandedRect.width;
        const targetHeight = expandedRect.height || Math.round(Math.min(68, Math.max(50, viewportWidth * 0.082)));
        const maxAllowedWidth = Math.max(collapsedWidth, viewportWidth - edgeOffset * 2);
        const targetWidth = Math.min(measuredWidth, maxAllowedWidth);
        const stretchWidth = Math.min(targetWidth * 1.03, viewportWidth - edgeOffset - 2);
        const reboundWidth = Math.max(collapsedWidth, targetWidth * 0.96);

        dockEl.style.width = `${targetWidth}px`;

        if (typeof dockEl.animate === "function") {
            const anim = dockEl.animate(
                [
                    {
                        width: `${collapsedWidth}px`,
                        height: `${collapsedHeight}px`,
                        transform: "translate3d(0, 0, 0) scaleY(1)"
                    },
                    {
                        width: `${stretchWidth}px`,
                        height: `${targetHeight}px`,
                        transform: "translate3d(0, 0, 0) scaleY(0.91)",
                        offset: 0.48
                    },
                    {
                        width: `${reboundWidth}px`,
                        height: `${targetHeight}px`,
                        transform: "translate3d(0, 0, 0) scaleY(1.04)",
                        offset: 0.78
                    },
                    {
                        width: `${targetWidth}px`,
                        height: `${targetHeight}px`,
                        transform: "translate3d(0, 0, 0) scaleY(1)"
                    }
                ],
                {
                    duration: 540,
                    easing: "cubic-bezier(0.22, 1, 0.36, 1)"
                }
            );
            currentDockAnim = anim;

            const actionsAnim = dockActionsWrap.animate(
                [
                    { opacity: 0, transform: `translate3d(${-14 * dirSign}px, 0, 0) scaleX(0.86)` },
                    { opacity: 0, transform: `translate3d(${-10 * dirSign}px, 0, 0) scaleX(0.92)`, offset: 0.22 },
                    { opacity: 1, transform: `translate3d(${4 * dirSign}px, 0, 0) scaleX(1.03)`, offset: 0.55 },
                    { opacity: 1, transform: "translate3d(0, 0, 0) scaleX(1)" }
                ],
                {
                    duration: 540,
                    easing: "cubic-bezier(0.22, 1, 0.36, 1)"
                }
            );
            currentActionsAnim = actionsAnim;

            anim.onfinish = () => {
                if (currentDockAnim === anim) {
                    currentDockAnim = null;
                }
                if (dockEl && isDockExpanded) {
                    dockEl.style.width = "";
                }
            };
            actionsAnim.onfinish = () => {
                if (currentActionsAnim === actionsAnim) {
                    currentActionsAnim = null;
                }
            };
        } else {
            dockEl.style.width = "";
        }
    };

    const collapseDock = (immediate = false): void => {
        if (!dockEl) return;
        if (closeLiquidSearchImmediate) {
            closeLiquidSearchImmediate();
        }
        if (cleanupStarFirework) {
            cleanupStarFirework();
            updateDockStarState();
        }
        if (cleanupSearchSpark) {
            cleanupSearchSpark();
        }
        if (cleanupTestWarp) {
            cleanupTestWarp();
        }
        cancelDockAnimations();

        if (!isDockExpanded && immediate) {
            dockEl.classList.remove("is-expanded");
            dockEl.style.width = "";
            setToggleVisualState(false);
            return;
        }
        if (!isDockExpanded) return;

        isDockExpanded = false;
        setToggleVisualState(false);

        if (immediate || typeof dockEl.animate !== "function") {
            dockEl.classList.remove("is-expanded");
            dockEl.style.width = "";
            return;
        }

        const isRight = dockSide === "right";
        const dirSign = isRight ? -1 : 1;
        const startRect = dockEl.getBoundingClientRect();
        const startWidth = startRect.width;
        const startHeight = startRect.height;
        const dockStyle = window.getComputedStyle(dockEl);
        const btnStartRect = toggleDockBtn.getBoundingClientRect();
        const btnStyle = window.getComputedStyle(toggleDockBtn);
        const collapsedWidth = getCollapsedCircleWidth();
        const borderX = (parseFloat(dockStyle.borderLeftWidth) || 0) + (parseFloat(dockStyle.borderRightWidth) || 0);
        const borderY = (parseFloat(dockStyle.borderTopWidth) || 0) + (parseFloat(dockStyle.borderBottomWidth) || 0);
        const collapsedInnerWidth = Math.max(0, collapsedWidth - borderX);
        const collapsedInnerHeight = Math.max(0, collapsedWidth - borderY);
        const duration = 280;
        const easing = "cubic-bezier(0.22, 1, 0.36, 1)";

        const actionsAnim = dockActionsWrap.animate(
            [
                { opacity: 1, transform: "translate3d(0, 0, 0)" },
                { opacity: 0, transform: `translate3d(${-12 * dirSign}px, 0, 0)` }
            ],
            {
                duration: 120,
                easing: "ease-in",
                fill: "forwards"
            }
        );
        currentActionsAnim = actionsAnim;

        const toggleBtnAnim = toggleDockBtn.animate(
            [
                {
                    width: `${btnStartRect.width}px`,
                    height: `${btnStartRect.height}px`,
                    background: "transparent",
                    borderColor: btnStyle.borderColor,
                    boxShadow: btnStyle.boxShadow
                },
                {
                    width: `${collapsedInnerWidth}px`,
                    height: `${collapsedInnerHeight}px`,
                    background: "transparent",
                    borderColor: "transparent",
                    boxShadow: "none"
                }
            ],
            {
                duration,
                easing,
                fill: "forwards"
            }
        );
        currentToggleBtnAnim = toggleBtnAnim;

        const anim = dockEl.animate(
            [
                {
                    width: `${startWidth}px`,
                    height: `${startHeight}px`,
                    paddingTop: dockStyle.paddingTop,
                    paddingRight: dockStyle.paddingRight,
                    paddingBottom: dockStyle.paddingBottom,
                    paddingLeft: dockStyle.paddingLeft,
                    gap: dockStyle.gap,
                    transform: "translate3d(0, 0, 0)"
                },
                {
                    width: `${collapsedWidth}px`,
                    height: `${collapsedWidth}px`,
                    paddingTop: "0px",
                    paddingRight: "0px",
                    paddingBottom: "0px",
                    paddingLeft: "0px",
                    gap: "0px",
                    transform: "translate3d(0, 0, 0)"
                }
            ],
            {
                duration,
                easing,
                fill: "forwards"
            }
        );
        currentDockAnim = anim;

        anim.onfinish = () => {
            if (dockEl && !isDockExpanded) {
                dockEl.classList.remove("is-expanded");
                dockEl.style.width = "";
            }
            if (currentDockAnim === anim) {
                anim.cancel();
                currentDockAnim = null;
            }
            if (currentToggleBtnAnim === toggleBtnAnim) {
                toggleBtnAnim.cancel();
                currentToggleBtnAnim = null;
            }
            if (currentActionsAnim === actionsAnim) {
                actionsAnim.cancel();
                currentActionsAnim = null;
            }
        };
    };

    expandLiquidDockImmediate = (): void => {
        expandDock(true);
    };

    // 円形ボタンの上下左右ドラッグ移動および左右端への吸着（スナップ）制御・localStorage保存対応
    const DOCK_BOTTOM_STORAGE_KEY = "liquid_dock_bottom_v2";
    const DOCK_SIDE_STORAGE_KEY = "liquid_dock_side_v1";
    let customDockBottom: number | null = null;

    const clampDockBottom = (bottomPx: number): number => {
        const dockHeight = dockEl?.offsetHeight || getCollapsedCircleWidth();
        const minBottom = 16;
        const maxBottom = Math.max(minBottom, window.innerHeight - dockHeight - 16);
        return Math.min(maxBottom, Math.max(minBottom, Math.round(bottomPx)));
    };

    const clampDockLeft = (leftPx: number): number => {
        const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
        const dockWidth = dockEl?.offsetWidth || getCollapsedCircleWidth();
        const minMargin = Math.round(Math.min(20, Math.max(10, viewportWidth * 0.02)));
        const maxLeft = Math.max(minMargin, viewportWidth - dockWidth - minMargin);
        return Math.min(maxLeft, Math.max(minMargin, Math.round(leftPx)));
    };

    const applyDockBottom = (bottomPx: number): void => {
        if (!dockEl) return;
        const clamped = clampDockBottom(bottomPx);
        customDockBottom = clamped;
        dockEl.style.bottom = `${clamped}px`;
    };

    try {
        const savedSide = localStorage.getItem(DOCK_SIDE_STORAGE_KEY);
        if (savedSide === "right" || savedSide === "left") {
            applyDockSide(savedSide);
        }
        const savedBottom = Number(localStorage.getItem(DOCK_BOTTOM_STORAGE_KEY));
        if (Number.isFinite(savedBottom) && savedBottom >= 16) {
            customDockBottom = savedBottom;
            dockEl.style.bottom = `${clampDockBottom(savedBottom)}px`;
        }
    } catch { }

    const syncOpenSearchLayout = (): void => {
        if (!isLiquidSearchOpen) return;
        const layout = updatePopupOriginToSearchBtn();
        updateSearchBeamGeometry(layout);
    };

    liquidInput.addEventListener("focus", () => {
        setTimeout(syncOpenSearchLayout, 180);
        setTimeout(syncOpenSearchLayout, 360);
    });

    const syncDockOnResize = (): void => {
        if (dockEl) {
            if (currentDockAnim || currentActionsAnim || currentToggleBtnAnim || currentSnapAnim) {
                cancelDockAnimations();
            }
            if (isDockExpanded) {
                dockEl.style.width = "";
                dockEl.style.left = "";
                dockEl.style.right = "";
            }
        }
        if (customDockBottom !== null) {
            applyDockBottom(customDockBottom);
        }
        syncOpenSearchLayout();
    };

    window.addEventListener("resize", syncDockOnResize);

    if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", syncDockOnResize);
        window.visualViewport.addEventListener("scroll", syncOpenSearchLayout);
    }

    let isDockDragging = false;
    let hasDockDragged = false;
    let activeDragPointerId: number | null = null;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragStartLeft = 16;
    let dragStartBottom = 16;
    let suppressNextToggleClick = false;
    let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;

    toggleDockBtn.addEventListener("pointerdown", (e: PointerEvent) => {
        if (isDockExpanded || !dockEl) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;

        cancelDockAnimations();
        isDockDragging = true;
        hasDockDragged = false;
        activeDragPointerId = e.pointerId;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        const rect = dockEl.getBoundingClientRect();
        dragStartLeft = rect.left;
        dragStartBottom = window.innerHeight - rect.bottom;
    });

    toggleDockBtn.addEventListener("pointermove", (e: PointerEvent) => {
        if (!isDockDragging || e.pointerId !== activeDragPointerId || isDockExpanded || !dockEl) return;

        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        if (!hasDockDragged) {
            if (Math.hypot(dx, dy) < 6) return;
            hasDockDragged = true;
            dockEl.classList.add("is-dragging");
            dockEl.style.right = "auto";
            try {
                toggleDockBtn.setPointerCapture(e.pointerId);
            } catch { }
        }

        e.preventDefault();
        dockEl.style.left = `${clampDockLeft(dragStartLeft + dx)}px`;
        applyDockBottom(dragStartBottom - dy);
    });

    const finishDockDrag = (e: PointerEvent): void => {
        if (!isDockDragging || e.pointerId !== activeDragPointerId) return;

        const didDrag = hasDockDragged;
        isDockDragging = false;
        hasDockDragged = false;
        activeDragPointerId = null;

        try {
            if (toggleDockBtn.hasPointerCapture(e.pointerId)) {
                toggleDockBtn.releasePointerCapture(e.pointerId);
            }
        } catch { }

        if (dockEl) {
            const currentRect = dockEl.getBoundingClientRect();
            dockEl.classList.remove("is-dragging");

            if (didDrag) {
                const centerX = currentRect.left + currentRect.width / 2;
                const nextSide: "left" | "right" = centerX >= window.innerWidth / 2 ? "right" : "left";

                applyDockSide(nextSide);
                const finalRect = dockEl.getBoundingClientRect();
                const deltaX = currentRect.left - finalRect.left;

                if (Math.abs(deltaX) > 1 && typeof dockEl.animate === "function") {
                    const snapAnim = dockEl.animate(
                        [
                            { transform: `translate3d(${deltaX}px, 0, 0) scale(1.06)` },
                            { transform: "translate3d(0, 0, 0) scale(1)" }
                        ],
                        {
                            duration: 280,
                            easing: "cubic-bezier(0.22, 1, 0.36, 1)"
                        }
                    );
                    currentSnapAnim = snapAnim;
                    snapAnim.onfinish = () => {
                        if (currentSnapAnim === snapAnim) {
                            currentSnapAnim = null;
                        }
                    };
                }

                try {
                    localStorage.setItem(DOCK_SIDE_STORAGE_KEY, nextSide);
                } catch { }
            }
        }

        if (didDrag) {
            suppressNextToggleClick = true;
            if (suppressClickTimer) clearTimeout(suppressClickTimer);
            suppressClickTimer = setTimeout(() => {
                suppressNextToggleClick = false;
                suppressClickTimer = null;
            }, 350);

            if (customDockBottom !== null) {
                try {
                    localStorage.setItem(DOCK_BOTTOM_STORAGE_KEY, String(customDockBottom));
                } catch { }
            }
        }
    };

    toggleDockBtn.addEventListener("pointerup", finishDockDrag);
    toggleDockBtn.addEventListener("pointercancel", finishDockDrag);

    toggleDockBtn.addEventListener(
        "touchmove",
        (e: TouchEvent) => {
            if (isDockDragging && !isDockExpanded) {
                e.preventDefault();
            }
        },
        { passive: false }
    );

    toggleDockBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (suppressNextToggleClick) {
            suppressNextToggleClick = false;
            return;
        }
        if (isDockExpanded) {
            collapseDock(false);
        } else {
            expandDock();
        }
    });

    document.body.appendChild(dockEl);

    // 下方向へ大きくスクロールしたときだけドックを少し透過させ、上スクロールや操作時に元の視認性へ戻す
    if (removeDockScrollListener) {
        removeDockScrollListener();
        removeDockScrollListener = null;
    }
    let lastScrollY = window.scrollY || window.pageYOffset || 0;
    let downScrollAccum = 0;
    let upScrollAccum = 0;

    const restoreDockFullOpacity = (): void => {
        downScrollAccum = 0;
        if (isDockScrollDimmed) {
            isDockScrollDimmed = false;
            syncDockVisibilityOpacity();
        }
    };

    const handleWindowScrollForDock = (): void => {
        if (!isDockVisible || !dockEl) return;
        if (isLiquidSearchOpen || isDockDragging || document.getElementById("bookmark-review-modal")) {
            restoreDockFullOpacity();
            return;
        }
        const currentY = Math.max(0, window.scrollY || window.pageYOffset || 0);
        const delta = currentY - lastScrollY;
        lastScrollY = currentY;

        if (currentY <= 40) {
            restoreDockFullOpacity();
            return;
        }

        if (delta > 0) {
            downScrollAccum += delta;
            upScrollAccum = 0;
            if (!isDockScrollDimmed && downScrollAccum >= 110 && currentY > 80) {
                isDockScrollDimmed = true;
                syncDockVisibilityOpacity();
            }
        } else if (delta < 0) {
            upScrollAccum += -delta;
            downScrollAccum = 0;
            if (isDockScrollDimmed && upScrollAccum >= 32) {
                isDockScrollDimmed = false;
                syncDockVisibilityOpacity();
            }
        }
    };

    window.addEventListener("scroll", handleWindowScrollForDock, { passive: true });
    dockEl.addEventListener("pointerenter", restoreDockFullOpacity);
    dockEl.addEventListener("pointerdown", restoreDockFullOpacity);
    dockEl.addEventListener("touchstart", restoreDockFullOpacity, { passive: true });
    removeDockScrollListener = () => {
        window.removeEventListener("scroll", handleWindowScrollForDock);
    };

    // 引き継ぎURL（#bm=...）でアクセスされた場合に復元ダイアログを表示
    checkBookmarkUrlImport(getData);
    window.addEventListener("hashchange", () => {
        checkBookmarkUrlImport(getData);
    });
}

function openBookmarkModal(
    getData: () => DictionaryData,
    getRecentSearches: () => RecentSearchItem[],
    onSelectWord: (searchValue: string) => void,
    initialTab: "list" | "card" = "list",
    originEl: HTMLElement | null = null
): void {
    const existing = document.getElementById("bookmark-review-modal") as
        | (HTMLElement & { __closeModal?: () => void })
        | null;
    if (existing) {
        if (typeof existing.__closeModal === "function") {
            existing.__closeModal();
        } else {
            existing.remove();
        }
    }

    // iPhoneの上下バー領域（セーフエリア外）まで描画を広げるため viewport-fit=cover を確実に付与
    const vpMeta = document.querySelector<HTMLMetaElement>("meta[name=viewport]");
    if (vpMeta) {
        const content = vpMeta.getAttribute("content") || "";
        if (!content.includes("viewport-fit=cover")) {
            vpMeta.setAttribute(
                "content",
                content ? `${content}, viewport-fit=cover` : "width=device-width, initial-scale=1.0, viewport-fit=cover"
            );
        }
    }

    // 画面外（上下URLバー・ツールバー裏）まで完全に覆うマスクおよびモーダル内スクロールバーのスタイル定義
    if (!document.getElementById("bookmark-modal-fullscreen-style")) {
        const modalStyle = document.createElement("style");
        modalStyle.id = "bookmark-modal-fullscreen-style";
        modalStyle.textContent = `
            #bookmark-review-modal,
            #bookmark-review-modal * {
                touch-action: manipulation;
            }
            #bookmark-review-modal::before {
                content: "";
                position: fixed;
                top: -100vh;
                left: -100vw;
                width: 300vw;
                height: 300vh;
                background-color: rgba(0, 0, 0, 0.78);
                backdrop-filter: blur(6px);
                -webkit-backdrop-filter: blur(6px);
                pointer-events: none;
                z-index: -1;
            }
            #bookmark-review-modal.is-warp-entering::before {
                animation: bookmarkModalBackdropFadeIn 0.56s cubic-bezier(0.22, 1, 0.36, 1) forwards;
            }
            #bookmark-review-modal.is-cascade-entering::before {
                animation: bookmarkModalBackdropFadeIn 0.92s cubic-bezier(0.16, 1, 0.3, 1) forwards;
            }
            #bookmark-review-modal.is-closing::before {
                animation: bookmarkModalBackdropFadeOut 0.22s cubic-bezier(0.4, 0, 1, 1) forwards;
            }
            @keyframes bookmarkModalBackdropFadeIn {
                0% {
                    opacity: 0;
                }
                100% {
                    opacity: 1;
                }
            }
            @keyframes bookmarkModalBackdropFadeOut {
                0% {
                    opacity: 1;
                }
                100% {
                    opacity: 0;
                }
            }
            .bookmark-warp-card-face {
                position: absolute;
                inset: 0;
                border-radius: 14px;
                background:
                    radial-gradient(120% 90% at 50% 0%, rgba(56, 189, 248, 0.34) 0%, rgba(15, 23, 42, 0.94) 68%),
                    linear-gradient(145deg, #1e293b 0%, #0f172a 100%);
                border: 2px solid rgba(56, 189, 248, 0.92);
                box-shadow:
                    0 0 28px rgba(56, 189, 248, 0.45),
                    0 20px 44px rgba(0, 0, 0, 0.62),
                    inset 0 1.5px 2px rgba(255, 255, 255, 0.55);
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 14px;
                pointer-events: none;
                box-sizing: border-box;
                overflow: hidden;
            }
            .bookmark-warp-card-face::before {
                content: "";
                position: absolute;
                inset: 14px;
                border-radius: 10px;
                border: 1px solid rgba(125, 211, 252, 0.36);
                pointer-events: none;
            }
            .bookmark-warp-card-face::after {
                content: "";
                position: absolute;
                inset: 0;
                background: linear-gradient(
                    125deg,
                    rgba(255, 255, 255, 0.24) 0%,
                    rgba(255, 255, 255, 0.04) 36%,
                    rgba(255, 255, 255, 0) 62%
                );
                pointer-events: none;
            }
            .bookmark-warp-card-face i {
                font-size: clamp(54px, 14vw, 82px);
                color: #7dd3fc;
                filter: drop-shadow(0 0 18px rgba(56, 189, 248, 0.85));
            }
            .bookmark-warp-trail {
                position: absolute;
                border-radius: 14px;
                background: linear-gradient(145deg, rgba(56, 189, 248, 0.26) 0%, rgba(15, 23, 42, 0.48) 100%);
                border: 1.5px solid rgba(125, 211, 252, 0.65);
                box-shadow: 0 0 22px rgba(56, 189, 248, 0.32);
                pointer-events: none;
                box-sizing: border-box;
                will-change: transform, opacity;
            }
            .bookmark-modal-body-scroll {
                scrollbar-width: thin;
                scrollbar-color: rgba(0, 180, 204, 0.5) rgba(15, 23, 42, 0.6);
            }
            .bookmark-modal-body-scroll::-webkit-scrollbar {
                width: 6px;
            }
            .bookmark-modal-body-scroll::-webkit-scrollbar-track {
                background: rgba(15, 23, 42, 0.6);
                border-radius: 999px;
                margin: 6px 0;
            }
            .bookmark-modal-body-scroll::-webkit-scrollbar-thumb {
                background: linear-gradient(180deg, rgba(0, 180, 204, 0.65) 0%, rgba(56, 189, 248, 0.45) 100%);
                border-radius: 999px;
                border: 1px solid rgba(15, 23, 42, 0.4);
            }
            .bookmark-modal-body-scroll::-webkit-scrollbar-thumb:hover {
                background: linear-gradient(180deg, #00b4cc 0%, #38bdf8 100%);
            }
            .bookmark-modal-body-scroll::-webkit-scrollbar-corner {
                background: transparent;
            }
            .bookmark-list-tools-row {
                display: flex;
                align-items: center;
                flex-wrap: nowrap;
                gap: 8px;
                margin-bottom: clamp(8px, 2.2vw, 10px);
                width: 100%;
                box-sizing: border-box;
            }
            .bookmark-expand-search {
                position: relative;
                display: inline-flex;
                align-items: center;
                width: 36px;
                height: 36px;
                border-radius: 9999px;
                border: 1px solid #475569;
                background-color: #1e293b;
                box-sizing: border-box;
                overflow: hidden;
                flex-shrink: 0;
                transition:
                    width 0.38s cubic-bezier(0.22, 1, 0.36, 1),
                    border-color 0.2s ease,
                    background-color 0.2s ease,
                    box-shadow 0.2s ease;
            }
            @media (hover: hover) and (pointer: fine) {
                .bookmark-expand-search:hover {
                    border-color: #38bdf8;
                }
            }
            .bookmark-expand-search.is-open {
                width: calc(100% - 44px);
                border-color: #00b4cc;
                background-color: #0f172a;
                box-shadow: 0 0 0 2px rgba(0, 180, 204, 0.22);
            }
            .bookmark-expand-search.is-filtered {
                border-color: rgba(56, 189, 248, 0.85);
                background-color: rgba(0, 180, 204, 0.24);
                box-shadow: 0 0 10px rgba(56, 189, 248, 0.26);
            }
            .bookmark-expand-search-trigger {
                width: 34px;
                height: 34px;
                padding: 0;
                border: none;
                border-radius: 9999px;
                background: transparent;
                color: #38bdf8;
                font-size: 14px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                flex-shrink: 0;
                cursor: pointer;
                transition: color 0.18s ease, transform 0.18s ease;
            }
            .bookmark-expand-search.is-filtered .bookmark-expand-search-trigger {
                color: #e0f2fe;
                font-size: 15px;
            }
            .bookmark-expand-search-trigger:active {
                transform: scale(0.9);
            }
            .bookmark-quick-search-input {
                flex: 1 1 auto;
                min-width: 0;
                width: 0;
                height: 100%;
                padding: 0;
                border: none;
                background: transparent;
                color: #f8fafc;
                font-size: 13.5px;
                font-weight: 500;
                outline: none;
                opacity: 0;
                pointer-events: none;
                box-sizing: border-box;
                transition: opacity 0.22s ease;
            }
            .bookmark-expand-search.is-open .bookmark-quick-search-input {
                width: auto;
                padding: 0 6px 0 2px;
                opacity: 1;
                pointer-events: auto;
            }
            .bookmark-quick-search-input::placeholder {
                color: #64748b;
            }
            .bookmark-expand-search-submit {
                height: 26px;
                max-width: 0;
                padding: 0;
                margin-right: 0;
                border: none;
                border-radius: 9999px;
                background-color: rgba(0, 180, 204, 0.28);
                color: #bae6fd;
                font-size: 11.5px;
                font-weight: 700;
                white-space: nowrap;
                overflow: hidden;
                opacity: 0;
                pointer-events: none;
                flex-shrink: 0;
                cursor: pointer;
                transition:
                    max-width 0.26s cubic-bezier(0.22, 1, 0.36, 1),
                    padding 0.26s cubic-bezier(0.22, 1, 0.36, 1),
                    margin-right 0.26s cubic-bezier(0.22, 1, 0.36, 1),
                    opacity 0.2s ease,
                    background-color 0.15s ease;
            }
            .bookmark-expand-search.is-open .bookmark-expand-search-submit {
                max-width: 56px;
                padding: 0 10px;
                margin-right: 4px;
                opacity: 1;
                pointer-events: auto;
            }
            @media (hover: hover) and (pointer: fine) {
                .bookmark-expand-search-submit:hover {
                    background-color: rgba(0, 180, 204, 0.45);
                    color: #ffffff;
                }
            }
            .bookmark-red-sheet-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 5px;
                width: 98px;
                height: 36px;
                padding: 0 12px;
                border-radius: 9999px;
                border: 1px solid #475569;
                background-color: #1e293b;
                color: #cbd5e1;
                font-size: 12px;
                font-weight: 700;
                white-space: nowrap;
                flex-shrink: 0;
                overflow: hidden;
                box-sizing: border-box;
                cursor: pointer;
                transition:
                    width 0.38s cubic-bezier(0.22, 1, 0.36, 1),
                    padding 0.38s cubic-bezier(0.22, 1, 0.36, 1),
                    gap 0.38s cubic-bezier(0.22, 1, 0.36, 1),
                    background-color 0.18s ease,
                    border-color 0.18s ease,
                    color 0.18s ease,
                    box-shadow 0.18s ease;
            }
            .bookmark-red-sheet-btn.is-compact {
                width: 36px;
                padding: 0;
                gap: 0;
            }
            .bookmark-red-sheet-label {
                display: inline-block;
                max-width: 64px;
                overflow: hidden;
                white-space: nowrap;
                opacity: 1;
                transition:
                    max-width 0.34s cubic-bezier(0.22, 1, 0.36, 1),
                    opacity 0.2s ease;
            }
            .bookmark-red-sheet-btn.is-compact .bookmark-red-sheet-label {
                max-width: 0;
                opacity: 0;
            }
            @media (hover: hover) and (pointer: fine) {
                .bookmark-red-sheet-btn:hover {
                    border-color: rgba(248, 113, 113, 0.65);
                    color: #fecaca;
                }
            }
            .bookmark-red-sheet-btn.is-active {
                background: linear-gradient(135deg, rgba(220, 38, 38, 0.36) 0%, rgba(185, 28, 28, 0.48) 100%);
                border-color: #f87171;
                color: #fee2e2;
                box-shadow: 0 0 12px rgba(239, 68, 68, 0.28);
            }
                        .bookmark-row-star-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 30px;
                height: 30px;
                padding: 0;
                border-radius: 8px;
                border: 1px solid #334155;
                background-color: rgba(15, 23, 42, 0.55);
                color: #64748b;
                font-size: 14px;
                flex-shrink: 0;
                cursor: pointer;
                touch-action: manipulation;
                user-select: none;
                -webkit-tap-highlight-color: transparent;
                transition: transform 0.15s ease, color 0.18s ease, border-color 0.18s ease, background-color 0.18s ease;
            }
            .bookmark-row-star-btn i {
                pointer-events: none;
            }
            @media (hover: hover) and (pointer: fine) {
                .bookmark-row-star-btn:hover {
                    border-color: rgba(251, 191, 36, 0.55);
                    color: #fde68a;
                }
            }
            .bookmark-row-star-btn:active {
                transform: scale(0.88);
            }
            .bookmark-row-star-btn.is-lit {
                border-color: rgba(251, 191, 36, 0.55);
                background-color: rgba(251, 191, 36, 0.14);
                color: #fbbf24;
            }
            .bookmark-row-star-btn.is-lit i {
                filter: drop-shadow(0 0 6px rgba(251, 191, 36, 0.65));
            }
            .bookmark-list-row-soft-removed {
                opacity: 0.46;
                border-style: dashed !important;
                background-color: rgba(30, 41, 59, 0.52) !important;
            }
            .bookmark-weak-badge {
                display: inline-flex;
                align-items: center;
                padding: 1px 6px;
                border-radius: 999px;
                background-color: rgba(239, 68, 68, 0.20);
                border: 1px solid rgba(248, 113, 113, 0.55);
                color: #fca5a5;
                font-size: 10px;
                font-weight: 700;
                line-height: 1.4;
                flex-shrink: 0;
            }
            .bookmark-meaning-red-masked {
                position: relative;
                display: inline-block;
                min-width: min(124px, 100%);
                max-width: 100%;
                padding: 2px 8px;
                border-radius: 6px;
                background: linear-gradient(135deg, rgba(220, 38, 38, 0.62) 0%, rgba(185, 28, 28, 0.78) 100%);
                border: 1px solid rgba(248, 113, 113, 0.72);
                color: transparent !important;
                line-height: 1.35 !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                user-select: none;
                cursor: pointer;
                box-sizing: border-box;
                transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
            }
            .bookmark-meaning-red-masked::after {
                content: "タップで意味を表示";
                position: absolute;
                inset: 0;
                display: flex;
                align-items: center;
                padding: 0 8px;
                font-size: 10.5px;
                font-weight: 700;
                color: rgba(254, 226, 226, 0.90);
                letter-spacing: 0.03em;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                pointer-events: none;
            }
            .bookmark-meaning-red-revealed {
                display: inline-block;
                max-width: 100%;
                padding: 3px 9px;
                border-radius: 6px;
                background-color: rgba(239, 68, 68, 0.12);
                border: 1px dashed rgba(248, 113, 113, 0.52);
                color: #f1f5f9 !important;
                line-height: 1.5 !important;
                white-space: normal !important;
                overflow: visible !important;
                text-overflow: clip !important;
                word-break: break-word !important;
                overflow-wrap: anywhere !important;
                cursor: pointer;
                box-sizing: border-box;
                transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
            }
            .bookmark-meaning-red-revealed.is-just-revealed {
                animation: bookmarkRedSheetReveal 0.28s cubic-bezier(0.22, 1, 0.36, 1);
            }
            @keyframes bookmarkRedSheetReveal {
                0% {
                    opacity: 0.65;
                    transform: translateY(-2px) scale(0.985);
                    background-color: rgba(239, 68, 68, 0.28);
                    border-color: rgba(252, 165, 165, 0.88);
                    box-shadow: 0 0 14px rgba(239, 68, 68, 0.34);
                }
                100% {
                    opacity: 1;
                    transform: translateY(0) scale(1);
                    background-color: rgba(239, 68, 68, 0.12);
                    border-color: rgba(248, 113, 113, 0.52);
                    box-shadow: none;
                }
            }
        `;
        document.head.appendChild(modalStyle);
    }

    // iOS Safariの上下バー着色（ティント）をマスク合成色に同期し、背景スクロールをロック
    const computeMaskedBgColor = (): string => {
        const bodyBg = window.getComputedStyle(document.body).backgroundColor || "";
        const htmlBg = window.getComputedStyle(document.documentElement).backgroundColor || "";
        const rawBg = bodyBg && bodyBg !== "rgba(0, 0, 0, 0)" && bodyBg !== "transparent" ? bodyBg : htmlBg;
        const match = rawBg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (match) {
            const r = Math.round(Number(match[1]) * 0.22);
            const g = Math.round(Number(match[2]) * 0.22);
            const b = Math.round(Number(match[3]) * 0.22);
            return `rgb(${r}, ${g}, ${b})`;
        }
        return "#04060b";
    };

    const maskedBarColor = computeMaskedBgColor();
    let themeMeta = document.querySelector<HTMLMetaElement>("meta[name='theme-color']");
    const hadThemeMeta = Boolean(themeMeta);
    const prevThemeContent = themeMeta ? themeMeta.getAttribute("content") : null;
    if (!themeMeta) {
        themeMeta = document.createElement("meta");
        themeMeta.name = "theme-color";
        document.head.appendChild(themeMeta);
    }
    themeMeta.setAttribute("content", maskedBarColor);

    const prevHtmlBg = document.documentElement.style.backgroundColor;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.backgroundColor = maskedBarColor;
    document.body.style.overflow = "hidden";

    const overlay = document.createElement("div") as HTMLElement & {
        __closeModal?: () => void;
        __refreshModal?: () => void;
    };
    overlay.id = "bookmark-review-modal";
    Object.assign(overlay.style, {
        position: "fixed",
        top: "0",
        left: "0",
        width: "100%",
        height: "100dvh",
        zIndex: "9999",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        padding: "max(clamp(16px, 5vh, 48px), calc(env(safe-area-inset-top, 0px) + 12px)) 16px max(16px, env(safe-area-inset-bottom, 16px)) 16px",
        boxSizing: "border-box",
        touchAction: "manipulation"
    });

    // iOS Safari等でカードを素早く連続タップした際のダブルタップ拡大（スマートズーム）を防止
    overlay.addEventListener(
        "dblclick",
        (e: MouseEvent) => {
            e.preventDefault();
        },
        { passive: false }
    );

    const panelWrap = document.createElement("div");
    Object.assign(panelWrap.style, {
        position: "relative",
        width: "100%",
        maxWidth: "680px",
        maxHeight: "100%",
        margin: "0 auto",
        display: "flex",
        flexDirection: "column"
    });

    const panel = document.createElement("div");
    Object.assign(panel.style, {
        width: "100%",
        maxHeight: "100%",
        minHeight: "0",
        flex: "0 1 auto",
        backgroundColor: "#0f172a",
        border: "1px solid #334155",
        borderRadius: "14px",
        boxShadow: "0 20px 40px rgba(0, 0, 0, 0.6)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        color: "#f8fafc"
    });

    let syncTabSlidersOnResize: (() => void) | null = null;

    // 現在ユーザーに見えている画面領域（Visual Viewport）の中央に常時合わせる
    const syncOverlayToViewport = (): void => {
        const vv = window.visualViewport;
        if (vv) {
            overlay.style.top = `${vv.offsetTop}px`;
            overlay.style.left = `${vv.offsetLeft}px`;
            overlay.style.width = `${vv.width}px`;
            overlay.style.height = `${vv.height}px`;
        } else {
            overlay.style.top = "0";
            overlay.style.left = "0";
            overlay.style.width = `${window.innerWidth}px`;
            overlay.style.height = `${window.innerHeight}px`;
        }
        if (syncTabSlidersOnResize) {
            syncTabSlidersOnResize();
        }
    };
    syncOverlayToViewport();
    window.addEventListener("resize", syncOverlayToViewport);
    if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", syncOverlayToViewport);
        window.visualViewport.addEventListener("scroll", syncOverlayToViewport);
    }

    // ヘッダーとモード切替タブ
    const header = document.createElement("div");
    Object.assign(header.style, {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "8px",
        flexWrap: "nowrap",
        flexShrink: "0",
        padding: "clamp(10px, 2.8vw, 14px) clamp(12px, 3.5vw, 18px)",
        borderBottom: "1px solid #1e293b",
        backgroundColor: "#1e293b"
    });

    const tabGroup = document.createElement("div");
    Object.assign(tabGroup.style, {
        position: "relative",
        display: "flex",
        alignItems: "center",
        flexWrap: "nowrap",
        minWidth: "0",
        gap: "clamp(6px, 1.8vw, 8px)"
    });

    const mainTabSlider = document.createElement("div");
    mainTabSlider.setAttribute("aria-hidden", "true");
    Object.assign(mainTabSlider.style, {
        position: "absolute",
        top: "0",
        left: "0",
        borderRadius: "8px",
        border: "1px solid #00b4cc",
        backgroundColor: "rgba(0, 180, 204, 0.18)",
        boxSizing: "border-box",
        pointerEvents: "none",
        zIndex: "0",
        opacity: "0",
        willChange: "transform, width, height",
        transition:
            "transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), width 0.28s cubic-bezier(0.22, 1, 0.36, 1), height 0.28s cubic-bezier(0.22, 1, 0.36, 1)"
    });

    const listTabBtn = document.createElement("button");
    listTabBtn.type = "button";
    listTabBtn.textContent = "★ 保存一覧";

    const cardTabBtn = document.createElement("button");
    cardTabBtn.type = "button";
    cardTabBtn.textContent = "フラッシュカード復習";

    const styleTab = (btn: HTMLButtonElement, active: boolean): void => {
        Object.assign(btn.style, {
            position: "relative",
            zIndex: "1",
            padding: "clamp(6px, 1.8vw, 8px) clamp(10px, 2.8vw, 14px)",
            fontSize: "clamp(12px, 3.3vw, 14px)",
            fontWeight: "700",
            lineHeight: "1.2",
            whiteSpace: "nowrap",
            borderRadius: "8px",
            border: "1px solid transparent",
            backgroundColor: "transparent",
            color: active ? "#38bdf8" : "#94a3b8",
            cursor: "pointer",
            transition: "color 0.2s ease"
        });
    };

    tabGroup.appendChild(mainTabSlider);
    tabGroup.appendChild(listTabBtn);
    tabGroup.appendChild(cardTabBtn);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    Object.assign(closeBtn.style, {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: "clamp(28px, 7.5vw, 32px)",
        height: "clamp(28px, 7.5vw, 32px)",
        flexShrink: "0",
        background: "transparent",
        border: "none",
        borderRadius: "6px",
        color: "#94a3b8",
        fontSize: "clamp(20px, 5.5vw, 24px)",
        lineHeight: "1",
        cursor: "pointer",
        padding: "0"
    });

    header.appendChild(tabGroup);
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const bodyArea = document.createElement("div");
    bodyArea.className = "bookmark-modal-body-scroll";
    Object.assign(bodyArea.style, {
        padding: "clamp(12px, 3.5vw, 18px)",
        overflowY: "auto",
        overscrollBehavior: "contain",
        flex: "1 1 auto"
    });
    panel.appendChild(bodyArea);
    panelWrap.appendChild(panel);
    overlay.appendChild(panelWrap);
    document.body.appendChild(overlay);

    // 単語帳一覧・フラッシュカード用の状態
    let activeTab: "list" | "card" = initialTab;
    let listSortOrder: "newest" | "oldest" | "alpha" = "newest";
    let listFilterType: "all" | "word" | "idiom" | "weak" =
        bookmarks.length === 0 && weakWords.length > 0 ? "weak" : "all";
    let listSearchQuery = "";
    let isSearchExpanded = false;
    let isRedSheetMode = true;
    const revealedRedSheetKeys = new Set<string>();
    const initialDictData = getData();
    const canShowRelatedInitially =
        Boolean(currentDockEntry?.word) && !isCurrentDockEntryIdiom(initialDictData);
    let cardSource: "bookmarks" | "recent" | "related" | "weak" =
        bookmarks.length > 0
            ? "bookmarks"
            : weakWords.length > 0
                ? "weak"
                : getRecentSearches().length > 0
                    ? "recent"
                    : canShowRelatedInitially && getCurrentRelatedCards(initialDictData).length > 0
                        ? "related"
                        : "recent";
    let cardDirection: "en-to-ja" | "ja-to-en" = "en-to-ja";
    let deck: FlashcardData[] = [];
    let currentCardIndex = 0;
    let isCardFlipped = false;
    let cardResults = new Map<string, "known" | "again">();
    let isShowingResult = false;
    let hasAnimatedCurrentResult = false;
    let isResultListExpanded = false;
    let isShowingResumePrompt = false;
    let isRetryRound = false;
    let activeSessionSourceLabel = "";
    let hasShownSwipeHint = hasShownSwipeHintEver();
    let swipeHintInitialDelay = originEl ? 920 : 420;
    let toggleCardFlip: (() => void) | null = null;
    let cancelModalWarp: (() => void) | null = null;
    let cancelSwipeHint: ((markAsShown?: boolean) => void) | null = null;
    let cancelResultParticles: (() => void) | null = null;
    let syncListPillSliders: (() => void) | null = null;
    let isClosingModal = false;

    const syncMainTabSlider = (animate: boolean): void => {
        const targetBtn = activeTab === "list" ? listTabBtn : cardTabBtn;
        const left = targetBtn.offsetLeft;
        const top = targetBtn.offsetTop;
        const width = targetBtn.offsetWidth;
        const height = targetBtn.offsetHeight;
        if (width <= 0 || height <= 0) return;

        if (!animate) {
            mainTabSlider.style.transition = "none";
        }
        mainTabSlider.style.width = `${width}px`;
        mainTabSlider.style.height = `${height}px`;
        mainTabSlider.style.transform = `translate3d(${left}px, ${top}px, 0)`;
        mainTabSlider.style.opacity = "1";
        if (!animate) {
            void mainTabSlider.offsetWidth;
            mainTabSlider.style.transition =
                "transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), width 0.28s cubic-bezier(0.22, 1, 0.36, 1), height 0.28s cubic-bezier(0.22, 1, 0.36, 1)";
        }
    };

    syncTabSlidersOnResize = () => {
        syncMainTabSlider(false);
        if (syncListPillSliders) {
            syncListPillSliders();
        }
    };

    const finalizeCloseModal = (): void => {
        window.removeEventListener("keydown", handleModalKeydown);
        window.removeEventListener("resize", syncOverlayToViewport);
        if (window.visualViewport) {
            window.visualViewport.removeEventListener("resize", syncOverlayToViewport);
            window.visualViewport.removeEventListener("scroll", syncOverlayToViewport);
        }
        document.documentElement.style.backgroundColor = prevHtmlBg;
        document.body.style.overflow = prevBodyOverflow;
        if (themeMeta) {
            if (hadThemeMeta) {
                if (prevThemeContent !== null) {
                    themeMeta.setAttribute("content", prevThemeContent);
                } else {
                    themeMeta.removeAttribute("content");
                }
            } else {
                themeMeta.remove();
            }
        }
        overlay.remove();
    };

    const closeModal = (immediate = false): void => {
        if (isClosingModal) {
            if (immediate) finalizeCloseModal();
            return;
        }
        isClosingModal = true;
        stopSharedAudio();

        if (cancelResultParticles) {
            cancelResultParticles();
            cancelResultParticles = null;
        }
        if (cancelSwipeHint) {
            cancelSwipeHint(false);
            cancelSwipeHint = null;
        }
        if (cancelModalWarp) {
            cancelModalWarp();
            cancelModalWarp = null;
        }

        window.removeEventListener("keydown", handleModalKeydown);
        overlay.style.pointerEvents = "none";

        if (immediate || typeof panelWrap.animate !== "function") {
            finalizeCloseModal();
            return;
        }

        overlay.classList.add("is-closing");
        const closeAnim = panelWrap.animate(
            [
                {
                    transform: "translate3d(0, 0, 0) scale(1)",
                    opacity: 1,
                    filter: "blur(0px)"
                },
                {
                    transform: "translate3d(0, 18px, 0) scale(0.94)",
                    opacity: 0,
                    filter: "blur(2px)"
                }
            ],
            {
                duration: 220,
                easing: "cubic-bezier(0.4, 0, 1, 1)",
                fill: "forwards"
            }
        );

        let finalized = false;
        const done = (): void => {
            if (finalized) return;
            finalized = true;
            closeAnim.cancel();
            finalizeCloseModal();
        };
        closeAnim.onfinish = done;
        setTimeout(done, 260);
    };
    overlay.__closeModal = () => closeModal(true);

    const isFlashcardTestInProgress = (): boolean =>
        activeTab === "card" &&
        deck.length > 0 &&
        !isShowingResult &&
        !isShowingResumePrompt &&
        (cardResults.size > 0 || currentCardIndex > 0);

    const getCurrentSourceDisplayLabel = (): string => {
        if (cardSource === "bookmarks") return "★ 保存した単語";
        if (cardSource === "weak") return "間違えたもの";
        if (cardSource === "recent") return "最近の検索履歴";
        if (activeSessionSourceLabel) return activeSessionSourceLabel;
        const wordName = currentDockEntry?.word ? String(currentDockEntry.word).trim() : "";
        return wordName ? `${wordName}の関連語` : "関連語";
    };

    const saveSuspendedFlashcardSession = (): void => {
        if (!isFlashcardTestInProgress()) return;
        const sourceLabel = getCurrentSourceDisplayLabel();
        suspendedFlashcardSession = {
            source: cardSource,
            sourceLabel,
            direction: cardDirection,
            isRetryRound,
            deck: [...deck],
            currentCardIndex,
            results: [...cardResults.entries()]
        };
    };

    const openTestExitConfirmDialog = (
        targetAction: "close" | "list" | "dict",
        onConfirm: () => void
    ): void => {
        const existingConfirm = document.getElementById("bookmark-test-exit-confirm-overlay");
        if (existingConfirm) existingConfirm.remove();

        const confirmOverlay = document.createElement("div");
        confirmOverlay.id = "bookmark-test-exit-confirm-overlay";
        Object.assign(confirmOverlay.style, {
            position: "fixed",
            inset: "0",
            backgroundColor: "rgba(2, 6, 23, 0.72)",
            backdropFilter: "blur(3px)",
            zIndex: "10001",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            padding: "16px",
            boxSizing: "border-box"
        });
        confirmOverlay.style.setProperty("-webkit-backdrop-filter", "blur(3px)");

        const confirmBox = document.createElement("div");
        Object.assign(confirmBox.style, {
            width: "100%",
            maxWidth: "350px",
            backgroundColor: "#0f172a",
            border: "1px solid #334155",
            borderRadius: "12px",
            boxShadow: "0 16px 36px rgba(0, 0, 0, 0.7)",
            padding: "clamp(16px, 4.5vw, 22px)",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            textAlign: "center",
            color: "#f8fafc"
        });

        const titleRow = document.createElement("div");
        Object.assign(titleRow.style, {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            fontSize: "clamp(15px, 4.2vw, 17px)",
            fontWeight: "700",
            color: "#fbbf24"
        });

        const warnIcon = document.createElement("i");
        warnIcon.className = "fa-solid fa-circle-exclamation";
        const titleText = document.createElement("span");
        titleText.textContent = "テスト中断の確認";
        titleRow.appendChild(warnIcon);
        titleRow.appendChild(titleText);

        const descText = document.createElement("div");
        Object.assign(descText.style, {
            fontSize: "clamp(12px, 3.4vw, 13.5px)",
            lineHeight: "1.6",
            color: "#cbd5e1"
        });
        const actionLead =
            targetAction === "list"
                ? "テストを中断して保存一覧へ移動しますか？"
                : targetAction === "dict"
                    ? "テストを中断して辞書ページを開きますか？"
                    : "テストを中断して閉じますか？";
        descText.innerHTML = `${actionLead}<br>現在の進捗（<span style="color: #38bdf8; font-weight: 700;">${currentCardIndex + 1} / ${deck.length}</span> 問目）は一時保存され、次回テスト時に「途中から」または「最初から」を選べます。`;

        const noteText = document.createElement("div");
        Object.assign(noteText.style, {
            fontSize: "clamp(10.5px, 2.8vw, 11.5px)",
            lineHeight: "1.5",
            color: "#94a3b8",
            marginTop: "-4px"
        });
        noteText.textContent = "※これまでの間違い記録は保存されています";

        const btnRow = document.createElement("div");
        Object.assign(btnRow.style, {
            display: "flex",
            gap: "10px",
            marginTop: "4px"
        });

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.textContent = "テストを続ける";
        Object.assign(cancelBtn.style, {
            flex: "1 1 0",
            padding: "9px 10px",
            fontSize: "clamp(12px, 3.3vw, 13px)",
            fontWeight: "600",
            whiteSpace: "nowrap",
            backgroundColor: "#1e293b",
            color: "#cbd5e1",
            border: "1px solid #475569",
            borderRadius: "8px",
            cursor: "pointer",
            transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
        });
        cancelBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            cancelBtn.style.backgroundColor = "#334155";
            cancelBtn.style.color = "#ffffff";
        });
        cancelBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            cancelBtn.style.backgroundColor = "#1e293b";
            cancelBtn.style.color = "#cbd5e1";
        });

        const confirmExitBtn = document.createElement("button");
        confirmExitBtn.type = "button";
        confirmExitBtn.textContent =
            targetAction === "list"
                ? "中断して一覧へ"
                : targetAction === "dict"
                    ? "中断して開く"
                    : "中断して閉じる";
        Object.assign(confirmExitBtn.style, {
            flex: "1 1 0",
            padding: "9px 10px",
            fontSize: "clamp(12px, 3.3vw, 13px)",
            fontWeight: "700",
            whiteSpace: "nowrap",
            backgroundColor: "rgba(0, 180, 204, 0.22)",
            color: "#7dd3fc",
            border: "1px solid rgba(56, 189, 248, 0.60)",
            borderRadius: "8px",
            cursor: "pointer",
            transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
        });
        confirmExitBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            confirmExitBtn.style.backgroundColor = "rgba(0, 180, 204, 0.36)";
            confirmExitBtn.style.borderColor = "#38bdf8";
            confirmExitBtn.style.color = "#ffffff";
        });
        confirmExitBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            confirmExitBtn.style.backgroundColor = "rgba(0, 180, 204, 0.22)";
            confirmExitBtn.style.borderColor = "rgba(56, 189, 248, 0.60)";
            confirmExitBtn.style.color = "#7dd3fc";
        });

        cancelBtn.addEventListener("click", (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            confirmOverlay.remove();
        });

        confirmOverlay.addEventListener("click", (ev: MouseEvent) => {
            ev.stopPropagation();
            if (ev.target === confirmOverlay) {
                confirmOverlay.remove();
            }
        });

        confirmExitBtn.addEventListener("click", (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            saveSuspendedFlashcardSession();
            confirmOverlay.remove();
            onConfirm();
        });

        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(confirmExitBtn);
        confirmBox.appendChild(titleRow);
        confirmBox.appendChild(descText);
        confirmBox.appendChild(noteText);
        confirmBox.appendChild(btnRow);
        confirmOverlay.appendChild(confirmBox);
        overlay.appendChild(confirmOverlay);
    };

    const requestCloseModal = (): void => {
        if (isFlashcardTestInProgress()) {
            openTestExitConfirmDialog("close", () => closeModal(false));
            return;
        }
        closeModal(false);
    };

    closeBtn.addEventListener("click", () => requestCloseModal());

    // 一覧タブの描画
    const renderListView = (): void => {
        syncListPillSliders = null;
        if (cancelResultParticles) {
            cancelResultParticles();
            cancelResultParticles = null;
        }
        styleTab(listTabBtn, true);
        styleTab(cardTabBtn, false);
        bodyArea.innerHTML = "";

        if (bookmarks.length === 0 && weakWords.length === 0) {
            const emptyMsg = document.createElement("div");
            Object.assign(emptyMsg.style, {
                textAlign: "center",
                padding: "clamp(28px, 7vw, 40px) clamp(12px, 3.5vw, 16px)",
                color: "#94a3b8"
            });
            const restoreGuideHtml = isAutoClearingStorageBrowser()
                ? `<div style="margin-top: 14px; padding: 9px 12px; border-radius: 8px; background: rgba(56, 189, 248, 0.10); border: 1px solid rgba(56, 189, 248, 0.28); font-size: clamp(11.5px, 3vw, 12.5px); line-height: 1.55; color: #bae6fd;">保存した<span style="font-weight: 700; color: #e0f2fe;">引き継ぎURL</span>を開くと、単語帳と間違い記録を復元できます。</div>`
                : "";
            emptyMsg.innerHTML = `
                <div style="font-size: clamp(14px, 3.8vw, 16px); margin-bottom: 8px; color: #cbd5e1;">まだ単語が保存されていません</div>
                <div style="font-size: clamp(12px, 3.2vw, 13px); line-height: 1.5;">各単語の見出し右上にある「☆ 単語帳」ボタンを押すと、ここに保存されます。</div>
                ${restoreGuideHtml}
            `;
            bodyArea.appendChild(emptyMsg);
            return;
        }

        // 1段目：表示件数の右側に ？・URL・QR ボタンを必ず一列で配置
        const listHeader = document.createElement("div");
        Object.assign(listHeader.style, {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "nowrap",
            gap: "6px",
            marginBottom: "clamp(8px, 2.2vw, 10px)",
            padding: "0 2px"
        });

        const countLabel = document.createElement("div");
        Object.assign(countLabel.style, {
            fontSize: "clamp(11.5px, 3vw, 13px)",
            fontWeight: "600",
            color: "#94a3b8",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            minWidth: "0"
        });
        countLabel.innerHTML = `保存件数: <span style="color: #38bdf8; font-weight: 700;">${bookmarks.length}</span> 件`;

        const copyUrlBtn = document.createElement("button");
        copyUrlBtn.type = "button";
        copyUrlBtn.title = "現在の単語帳と間違い記録を復元できる引き継ぎURLをコピー";
        Object.assign(copyUrlBtn.style, {
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            padding: "clamp(4px, 1vw, 6px) clamp(7px, 2vw, 10px)",
            fontSize: "clamp(10.5px, 2.8vw, 12px)",
            fontWeight: "600",
            lineHeight: "1.2",
            whiteSpace: "nowrap",
            backgroundColor: "rgba(0, 180, 204, 0.16)",
            color: "#38bdf8",
            border: "1px solid rgba(56, 189, 248, 0.42)",
            borderRadius: "6px",
            cursor: "pointer",
            flexShrink: "0",
            transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
        });

        const copyUrlIcon = document.createElement("i");
        copyUrlIcon.className = "fa-solid fa-link";
        copyUrlIcon.style.fontSize = "clamp(10px, 2.6vw, 11px)";

        const copyUrlText = document.createElement("span");
        copyUrlText.textContent = "引き継ぎURL";

        copyUrlBtn.appendChild(copyUrlIcon);
        copyUrlBtn.appendChild(copyUrlText);

        let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

        copyUrlBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            copyUrlBtn.style.backgroundColor = "rgba(0, 180, 204, 0.28)";
            copyUrlBtn.style.borderColor = "rgba(56, 189, 248, 0.75)";
            copyUrlBtn.style.color = "#bae6fd";
        });
        copyUrlBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            copyUrlBtn.style.backgroundColor = "rgba(0, 180, 204, 0.16)";
            copyUrlBtn.style.borderColor = "rgba(56, 189, 248, 0.42)";
            copyUrlBtn.style.color = "#38bdf8";
        });

        copyUrlBtn.addEventListener("click", async (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();

            if (bookmarks.length === 0 && weakWords.length === 0) {
                showBookmarkToast("引き継ぎURLを発行できる単語や間違い記録がありません");
                return;
            }

            const shareUrl = buildBookmarkShareUrl();
            const ok = await copyTextToClipboard(shareUrl);
            if (!ok) {
                window.prompt("下の引き継ぎURLをコピーして保存してください。", shareUrl);
                return;
            }

            copyUrlIcon.className = "fa-solid fa-check";
            copyUrlText.textContent = "コピー済";
            showBookmarkToast("引き継ぎURLをコピーしました（メモやブックマークに保存）");

            if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
            copyFeedbackTimer = setTimeout(() => {
                copyFeedbackTimer = null;
                copyUrlIcon.className = "fa-solid fa-link";
                copyUrlText.textContent = "引き継ぎURL";
            }, 2000);
        });

        const isAutoClearBrowser = isAutoClearingStorageBrowser();

        const headerActions = document.createElement("div");
        Object.assign(headerActions.style, {
            display: "inline-flex",
            alignItems: "center",
            flexWrap: "nowrap",
            gap: "5px",
            flexShrink: "0"
        });

        let noticeHelpBtn: HTMLButtonElement | null = null;
        if (isAutoClearBrowser) {
            noticeHelpBtn = document.createElement("button");
            noticeHelpBtn.type = "button";
            noticeHelpBtn.title = "単語帳・間違い記録の自動消去と復元方法の説明を表示";
            noticeHelpBtn.setAttribute("aria-label", "単語帳・間違い記録の自動消去と復元方法の説明を表示");
            noticeHelpBtn.textContent = "?";
            Object.assign(noticeHelpBtn.style, {
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "clamp(22px, 5.8vw, 25px)",
                height: "clamp(22px, 5.8vw, 25px)",
                padding: "0",
                fontSize: "clamp(11px, 2.8vw, 12px)",
                fontWeight: "800",
                lineHeight: "1",
                borderRadius: "999px",
                cursor: "pointer",
                flexShrink: "0",
                transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
            });
            headerActions.appendChild(noticeHelpBtn);
        }

        const qrBtn = document.createElement("button");
        qrBtn.type = "button";
        qrBtn.title = "現在の単語帳と間違い記録を別端末へ移行できるQRコードを表示";
        Object.assign(qrBtn.style, {
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            padding: "clamp(4px, 1vw, 6px) clamp(7px, 2vw, 10px)",
            fontSize: "clamp(10.5px, 2.8vw, 12px)",
            fontWeight: "600",
            lineHeight: "1.2",
            whiteSpace: "nowrap",
            backgroundColor: "rgba(0, 180, 204, 0.16)",
            color: "#38bdf8",
            border: "1px solid rgba(56, 189, 248, 0.42)",
            borderRadius: "6px",
            cursor: "pointer",
            flexShrink: "0",
            transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
        });

        const qrIcon = document.createElement("i");
        qrIcon.className = "fa-solid fa-qrcode";
        qrIcon.style.fontSize = "clamp(10px, 2.6vw, 11.5px)";

        const qrText = document.createElement("span");
        qrText.textContent = "QR";

        qrBtn.appendChild(qrIcon);
        qrBtn.appendChild(qrText);

        qrBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            qrBtn.style.backgroundColor = "rgba(0, 180, 204, 0.28)";
            qrBtn.style.borderColor = "rgba(56, 189, 248, 0.75)";
            qrBtn.style.color = "#bae6fd";
        });
        qrBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            qrBtn.style.backgroundColor = "rgba(0, 180, 204, 0.16)";
            qrBtn.style.borderColor = "rgba(56, 189, 248, 0.42)";
            qrBtn.style.color = "#38bdf8";
        });
        qrBtn.addEventListener("click", (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (bookmarks.length === 0 && weakWords.length === 0) {
                showBookmarkToast("QRコードを作成できる単語や間違い記録がありません");
                return;
            }
            openBookmarkQrDialog();
        });

        headerActions.appendChild(copyUrlBtn);
        headerActions.appendChild(qrBtn);

        listHeader.appendChild(countLabel);
        listHeader.appendChild(headerActions);
        bodyArea.appendChild(listHeader);

        // 自動消去対象ブラウザのみ、一覧トップに保護案内を配置（「？」ボタンで再表示可能）
        if (isAutoClearBrowser) {
            const noticeBox = document.createElement("div");
            Object.assign(noticeBox.style, {
                marginBottom: "clamp(8px, 2.2vw, 10px)",
                padding: "clamp(8px, 2.2vw, 10px) clamp(10px, 2.8vw, 12px)",
                borderRadius: "10px",
                background:
                    "linear-gradient(135deg, rgba(245, 158, 11, 0.13) 0%, rgba(15, 23, 42, 0.78) 100%)",
                border: "1px solid rgba(251, 191, 36, 0.34)",
                borderLeft: "3px solid #f59e0b",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                gap: "5px"
            });

            const noticeTopRow = document.createElement("div");
            Object.assign(noticeTopRow.style, {
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px"
            });

            const noticeTitleWrap = document.createElement("div");
            Object.assign(noticeTitleWrap.style, {
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                minWidth: "0",
                fontSize: "clamp(11.5px, 3vw, 12.5px)",
                fontWeight: "700",
                color: "#fde68a",
                lineHeight: "1.35"
            });

            const noticeIcon = document.createElement("i");
            noticeIcon.className = "fa-solid fa-triangle-exclamation";
            Object.assign(noticeIcon.style, {
                color: "#fbbf24",
                fontSize: "clamp(11px, 3vw, 12px)",
                flexShrink: "0"
            });

const noticeTitleText = document.createElement("span");
            noticeTitleText.textContent = "7日間サイトを開かないと保存データ・間違い記録が自動消去されます";

            noticeTitleWrap.appendChild(noticeIcon);
            noticeTitleWrap.appendChild(noticeTitleText);

            const dismissBtn = document.createElement("button");
            dismissBtn.type = "button";
            dismissBtn.setAttribute("aria-label", "案内を閉じる");
            dismissBtn.textContent = "×";
            Object.assign(dismissBtn.style, {
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "20px",
                height: "20px",
                padding: "0",
                border: "none",
                borderRadius: "4px",
                backgroundColor: "transparent",
                color: "#94a3b8",
                fontSize: "15px",
                lineHeight: "1",
                cursor: "pointer",
                flexShrink: "0"
            });

            noticeTopRow.appendChild(noticeTitleWrap);
            noticeTopRow.appendChild(dismissBtn);

            const noticeSummary = document.createElement("div");
            Object.assign(noticeSummary.style, {
                fontSize: "clamp(11px, 2.9vw, 12px)",
                lineHeight: "1.55",
                color: "#e2e8f0"
            });
            noticeSummary.innerHTML =
                `ブラウザの仕様により、7日間以上サイトを利用しないと保存単語やテストの間違い記録が自動削除される場合があります。上の<span style="color: #7dd3fc; font-weight: 700;">「引き継ぎURL」</span>や<span style="color: #7dd3fc; font-weight: 700;">「QR」</span>で控えておくと、保存単語と間違い記録をまとめて復元できます。`;

            const syncNoticeVisibility = (): void => {
                const visible = !isStorageNoticeDismissed;
                noticeBox.style.display = visible ? "flex" : "none";
                if (noticeHelpBtn) {
                    noticeHelpBtn.setAttribute("aria-expanded", String(visible));
                    noticeHelpBtn.style.backgroundColor = visible
                        ? "rgba(245, 158, 11, 0.22)"
                        : "rgba(30, 41, 59, 0.9)";
                    noticeHelpBtn.style.border = visible
                        ? "1px solid rgba(251, 191, 36, 0.65)"
                        : "1px solid #475569";
                    noticeHelpBtn.style.color = visible ? "#fde68a" : "#cbd5e1";
                }
            };

            if (noticeHelpBtn) {
                noticeHelpBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse" || !noticeHelpBtn) return;
                    noticeHelpBtn.style.backgroundColor = "rgba(245, 158, 11, 0.30)";
                    noticeHelpBtn.style.border = "1px solid rgba(251, 191, 36, 0.85)";
                    noticeHelpBtn.style.color = "#fef3c7";
                });
                noticeHelpBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    syncNoticeVisibility();
                });
                noticeHelpBtn.addEventListener("click", (ev: MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    isStorageNoticeDismissed = !isStorageNoticeDismissed;
                    syncNoticeVisibility();
                    noticeHelpBtn?.blur();
                });
            }

            dismissBtn.addEventListener("click", (ev: MouseEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                isStorageNoticeDismissed = true;
                syncNoticeVisibility();
            });

            noticeBox.appendChild(noticeTopRow);
            noticeBox.appendChild(noticeSummary);
            bodyArea.appendChild(noticeBox);
            syncNoticeVisibility();
        }

        const data = getData();
        const wordSet = new Set(
            (data.words || [])
                .map(w => (w.word ? String(w.word).trim().toLowerCase() : ""))
                .filter(Boolean)
        );
        const idiomNumSet = new Set(
            (data.idioms || [])
                .map(i => (i.num !== undefined && i.num !== "" ? String(i.num).trim() : ""))
                .filter(Boolean)
        );
        const idiomWordSet = new Set(
            (data.idioms || [])
                .map(i => (i.word ? String(i.word).trim().toLowerCase() : ""))
                .filter(Boolean)
        );

        const classifyEntry = (searchValue: string, word: string): "word" | "idiom" => {
            const val = searchValue.trim();
            if (/^[0-9]+$/.test(val) && idiomNumSet.has(val)) return "idiom";
            const lowerWord = word.trim().toLowerCase();
            if (wordSet.has(lowerWord)) return "word";
            if (idiomWordSet.has(lowerWord)) return "idiom";
            return word.trim().includes(" ") ? "idiom" : "word";
        };

        interface ListRenderEntry {
            searchValue: string;
            word: string;
            numStr: string;
            sortTime: number;
            category: "word" | "idiom";
            meaningText: string;
            weak: boolean;
        }

        const softRemovedBookmarks = new Map<string, BookmarkItem>();

        const buildBookmarkEntries = (): ListRenderEntry[] => {
            const combined: BookmarkItem[] = [...bookmarks];
            const existingKeys = new Set(
                bookmarks.map(b => b.searchValue.trim().toLowerCase())
            );
            softRemovedBookmarks.forEach((removedItem, key) => {
                if (!existingKeys.has(key)) {
                    combined.push(removedItem);
                }
            });
            return combined.map(item => {
                const cardInfo = buildFlashcardData(item.searchValue, item.word, data);
                return {
                    searchValue: item.searchValue,
                    word: item.word,
                    numStr: item.numStr,
                    sortTime: item.savedAt || 0,
                    category: classifyEntry(item.searchValue, item.word),
                    meaningText: cardInfo ? cardInfo.meanings.join(" / ") : "",
                    weak: isWeakEntry(item.searchValue, item.word)
                };
            });
        };

        const buildWeakEntries = (): ListRenderEntry[] =>
            weakWords.map(w => {
                const matchedBm = bookmarks.find(b => {
                    const bv = b.searchValue.trim().toLowerCase();
                    const bw = b.word.trim().toLowerCase();
                    const wv = w.searchValue.trim().toLowerCase();
                    const ww = w.word.trim().toLowerCase();
                    return bv === wv || bw === ww || bv === ww || bw === wv;
                });
                const resolved = matchedBm || resolveBookmarkItemFromValue(w.searchValue || w.word, data, w.markedAt);
                const sv = matchedBm ? matchedBm.searchValue : (resolved.searchValue || w.searchValue);
                const wd = matchedBm ? matchedBm.word : (resolved.word || w.word);
                const nm = matchedBm ? matchedBm.numStr : (resolved.numStr || w.numStr);
                const cardInfo = buildFlashcardData(sv, wd, data);
                return {
                    searchValue: sv,
                    word: wd,
                    numStr: nm,
                    sortTime: w.markedAt || 0,
                    category: classifyEntry(sv, wd),
                    meaningText: cardInfo ? cardInfo.meanings.join(" / ") : "",
                    weak: true
                };
            });

        // 2段目：虫眼鏡丸ボタン（展開→楕円検索窓→検索実行で丸いバツボタン）＋赤シートボタン（連動して右移動＆丸目アイコン化）
        const toolsRow = document.createElement("div");
        toolsRow.className = "bookmark-list-tools-row";

        const expandSearchBox = document.createElement("div");
        expandSearchBox.className = "bookmark-expand-search";

        const searchTriggerBtn = document.createElement("button");
        searchTriggerBtn.type = "button";
        searchTriggerBtn.className = "bookmark-expand-search-trigger";

        const searchTriggerIcon = document.createElement("i");
        searchTriggerBtn.appendChild(searchTriggerIcon);

        const quickSearchInput = document.createElement("input");
        quickSearchInput.type = "text";
        quickSearchInput.className = "bookmark-quick-search-input";
        quickSearchInput.placeholder = "単語・意味を検索...";
        quickSearchInput.autocomplete = "off";
        quickSearchInput.autocapitalize = "off";
        quickSearchInput.spellcheck = false;
        quickSearchInput.enterKeyHint = "search";
        quickSearchInput.value = listSearchQuery;

        const searchSubmitBtn = document.createElement("button");
        searchSubmitBtn.type = "button";
        searchSubmitBtn.className = "bookmark-expand-search-submit";
        searchSubmitBtn.textContent = "検索";

        expandSearchBox.appendChild(searchTriggerBtn);
        expandSearchBox.appendChild(quickSearchInput);
        expandSearchBox.appendChild(searchSubmitBtn);

        const redSheetBtn = document.createElement("button");
        redSheetBtn.type = "button";
        redSheetBtn.className = `bookmark-red-sheet-btn${isRedSheetMode ? " is-active" : ""}`;
        redSheetBtn.title = "日本語訳を赤シートで隠し、タップした行だけ確認できます";

        const redSheetIcon = document.createElement("i");
        const redSheetLabel = document.createElement("span");
        redSheetLabel.className = "bookmark-red-sheet-label";
        redSheetLabel.textContent = "赤シート";
        redSheetBtn.appendChild(redSheetIcon);
        redSheetBtn.appendChild(redSheetLabel);

        const syncRedSheetBtn = (): void => {
            redSheetBtn.classList.toggle("is-active", isRedSheetMode);
            redSheetBtn.setAttribute("aria-pressed", String(isRedSheetMode));
            redSheetIcon.className = isRedSheetMode ? "fa-solid fa-eye-slash" : "fa-solid fa-eye";
        };
        syncRedSheetBtn();

        const syncSearchBarUi = (): void => {
            const hasQuery = listSearchQuery.trim() !== "";
            const isFilteredClosed = !isSearchExpanded && hasQuery;

            expandSearchBox.classList.toggle("is-open", isSearchExpanded);
            expandSearchBox.classList.toggle("is-filtered", isFilteredClosed);
            redSheetBtn.classList.toggle("is-compact", isSearchExpanded);

            if (isFilteredClosed) {
                searchTriggerIcon.className = "fa-solid fa-xmark";
                searchTriggerBtn.title = `検索「${listSearchQuery.trim()}」を解除`;
                searchTriggerBtn.setAttribute("aria-label", "検索を解除");
            } else {
                searchTriggerIcon.className = "fa-solid fa-magnifying-glass";
                searchTriggerBtn.title = isSearchExpanded ? "検索を実行" : "単語・意味を検索";
                searchTriggerBtn.setAttribute("aria-label", isSearchExpanded ? "検索を実行" : "単語・意味を検索");
            }
        };
        syncSearchBarUi();

        toolsRow.appendChild(expandSearchBox);
        toolsRow.appendChild(redSheetBtn);
        bodyArea.appendChild(toolsRow);

        // 3段目：☆｜all／word／idiom ・ テスト｜間違い ・ ソート｜新／古／A→Z を横一列で配置
        const filterSortBar = document.createElement("div");
        Object.assign(filterSortBar.style, {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "nowrap",
            gap: "clamp(4px, 1.2vw, 8px)",
            marginBottom: "clamp(8px, 2.2vw, 10px)",
            width: "100%",
            boxSizing: "border-box",
            overflowX: "auto",
            scrollbarWidth: "none"
        });

        interface PillGroupOption<T extends string> {
            value: T;
            label?: string;
            iconClass?: string;
            title?: string;
        }

        interface PillGroupTheme {
            sliderBg: string;
            sliderBorder: string;
            activeText: string;
            prefixActiveColor: string;
            prefixInactiveColor: string;
        }

        const createPillGroup = <T extends string>(
            prefixIconClass: string,
            prefixIconTitle: string,
            items: PillGroupOption<T>[],
            initialValue: T | null,
            onSelect: (val: T) => void,
            theme: PillGroupTheme = {
                sliderBg: "rgba(0, 180, 204, 0.24)",
                sliderBorder: "rgba(56, 189, 248, 0.45)",
                activeText: "#38bdf8",
                prefixActiveColor: "#94a3b8",
                prefixInactiveColor: "#64748b"
            },
            enterSlideDir: -1 | 0 | 1 = 0
        ): {
            element: HTMLElement;
            syncSlider: (animate: boolean, slideDir?: -1 | 0 | 1) => void;
            setValue: (val: T | null, animate: boolean, slideDir?: -1 | 0 | 1) => void;
            setButtonTitle: (val: T, titleText: string) => void;
        } => {
            let currentVal: T | null = initialValue;
            let sliderVisible = false;
            let lastLeft = 0;
            let lastTop = 0;
            let lastWidth = 0;
            const SLIDER_TRANSITION =
                "transform 0.26s cubic-bezier(0.22, 1, 0.36, 1), width 0.26s cubic-bezier(0.22, 1, 0.36, 1), height 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease";

            const group = document.createElement("div");
            Object.assign(group.style, {
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                flexWrap: "nowrap",
                flexShrink: "0",
                gap: "clamp(1px, 0.4vw, 2px)",
                padding: "2px",
                borderRadius: "8px",
                backgroundColor: "#1e293b",
                border: "1px solid #334155",
                overflow: "hidden",
                isolation: "isolate"
            });

            const slider = document.createElement("div");
            slider.setAttribute("aria-hidden", "true");
            Object.assign(slider.style, {
                position: "absolute",
                top: "0",
                left: "0",
                borderRadius: "6px",
                backgroundColor: theme.sliderBg,
                border: `1px solid ${theme.sliderBorder}`,
                boxSizing: "border-box",
                pointerEvents: "none",
                zIndex: "0",
                opacity: "0",
                transition: SLIDER_TRANSITION
            });
            group.appendChild(slider);

            const prefixWrap = document.createElement("span");
            prefixWrap.title = prefixIconTitle;
            prefixWrap.setAttribute("aria-hidden", "true");
            Object.assign(prefixWrap.style, {
                position: "relative",
                zIndex: "1",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0 clamp(3px, 1vw, 5px)",
                fontSize: "clamp(9.5px, 2.5vw, 11.5px)",
                lineHeight: "1",
                color: currentVal !== null ? theme.prefixActiveColor : theme.prefixInactiveColor,
                flexShrink: "0",
                transition: "color 0.2s ease"
            });
            const prefixIcon = document.createElement("i");
            prefixIcon.className = prefixIconClass;
            prefixWrap.appendChild(prefixIcon);
            group.appendChild(prefixWrap);

            const divider = document.createElement("span");
            divider.setAttribute("aria-hidden", "true");
            Object.assign(divider.style, {
                position: "relative",
                zIndex: "1",
                width: "1px",
                height: "12px",
                backgroundColor: "rgba(148, 163, 184, 0.38)",
                margin: "0 clamp(1px, 0.4vw, 2px)",
                flexShrink: "0"
            });
            group.appendChild(divider);

            const btnMap = new Map<T, HTMLButtonElement>();

            const updateButtonStyles = (): void => {
                prefixWrap.style.color =
                    currentVal !== null ? theme.prefixActiveColor : theme.prefixInactiveColor;
                btnMap.forEach((btn, val) => {
                    const active = val === currentVal;
                    btn.style.fontWeight = active ? "700" : "600";
                    btn.style.color = active ? theme.activeText : "#94a3b8";
                });
            };

            const syncSlider = (animate: boolean, slideDir: -1 | 0 | 1 = 0): void => {
                if (currentVal === null) {
                    const wasVisible = sliderVisible;
                    sliderVisible = false;
                    if (animate && wasVisible && slideDir !== 0) {
                        const exitOffset = Math.max(12, Math.min(22, Math.round(lastWidth * 0.45)));
                        slider.style.transition = SLIDER_TRANSITION;
                        slider.style.transform = `translate3d(${lastLeft + slideDir * exitOffset}px, ${lastTop}px, 0)`;
                    } else if (!animate) {
                        slider.style.transition = "none";
                    }
                    slider.style.opacity = "0";
                    return;
                }
                const activeBtn = btnMap.get(currentVal);
                if (!activeBtn) return;
                const left = activeBtn.offsetLeft;
                const top = activeBtn.offsetTop;
                const width = activeBtn.offsetWidth;
                const height = activeBtn.offsetHeight;
                if (width <= 0 || height <= 0) {
                    if (group.isConnected) {
                        requestAnimationFrame(() => syncSlider(false));
                    }
                    return;
                }

                lastLeft = left;
                lastTop = top;
                lastWidth = width;

                if (animate && !sliderVisible && slideDir !== 0) {
                    const enterOffset = Math.max(12, Math.min(22, Math.round(width * 0.45)));
                    slider.style.transition = "none";
                    slider.style.width = `${width}px`;
                    slider.style.height = `${height}px`;
                    slider.style.transform = `translate3d(${left - slideDir * enterOffset}px, ${top}px, 0)`;
                    slider.style.opacity = "0";
                    void slider.offsetWidth;
                    slider.style.transition = SLIDER_TRANSITION;
                    slider.style.transform = `translate3d(${left}px, ${top}px, 0)`;
                    slider.style.opacity = "1";
                    sliderVisible = true;
                    return;
                }

                const shouldSlide = animate && sliderVisible;
                if (!shouldSlide) {
                    slider.style.transition = "none";
                }
                slider.style.width = `${width}px`;
                slider.style.height = `${height}px`;
                slider.style.transform = `translate3d(${left}px, ${top}px, 0)`;
                if (!shouldSlide) {
                    void slider.offsetWidth;
                    slider.style.transition = SLIDER_TRANSITION;
                }
                slider.style.opacity = "1";
                sliderVisible = true;
            };

            const setValue = (
                val: T | null,
                animate: boolean,
                slideDir: -1 | 0 | 1 = 0
            ): void => {
                currentVal = val;
                updateButtonStyles();
                syncSlider(animate, slideDir);
            };

            items.forEach(opt => {
                const active = opt.value === currentVal;
                const btn = document.createElement("button");
                btn.type = "button";
                if (opt.title) {
                    btn.title = opt.title;
                    btn.setAttribute("aria-label", opt.title);
                }
                if (opt.iconClass) {
                    const iconEl = document.createElement("i");
                    iconEl.className = opt.iconClass;
                    iconEl.style.pointerEvents = "none";
                    btn.appendChild(iconEl);
                } else {
                    btn.textContent = opt.label || "";
                }
                Object.assign(btn.style, {
                    position: "relative",
                    zIndex: "1",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: opt.iconClass
                        ? "4px clamp(6px, 1.8vw, 9px)"
                        : "4px clamp(4px, 1.3vw, 8px)",
                    fontSize: opt.iconClass
                        ? "clamp(10.5px, 2.7vw, 12px)"
                        : "clamp(9.5px, 2.55vw, 11.5px)",
                    fontWeight: active ? "700" : "600",
                    lineHeight: "1.2",
                    whiteSpace: "nowrap",
                    borderRadius: "6px",
                    border: "none",
                    backgroundColor: "transparent",
                    color: active ? theme.activeText : "#94a3b8",
                    cursor: "pointer",
                    transition: "color 0.2s ease"
                });
                btn.addEventListener("click", (ev: MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    btn.blur();
                    if (opt.value === currentVal) return;
                    const wasInactive = currentVal === null;
                    currentVal = opt.value;
                    updateButtonStyles();
                    syncSlider(true, wasInactive ? enterSlideDir : 0);
                    onSelect(opt.value);
                });
                btnMap.set(opt.value, btn);
                group.appendChild(btn);
            });

            const setButtonTitle = (val: T, titleText: string): void => {
                const btn = btnMap.get(val);
                if (!btn) return;
                btn.title = titleText;
                btn.setAttribute("aria-label", titleText);
            };

            return { element: group, syncSlider, setValue, setButtonTitle };
        };

        const bookmarkFilterGroupObj = createPillGroup<"all" | "word" | "idiom">(
            "fa-solid fa-star",
            "保存単語",
            [
                { value: "all", label: "all", title: "全て" },
                { value: "word", label: "word", title: "単語" },
                { value: "idiom", label: "idiom", title: "熟語" }
            ],
            listFilterType === "weak" ? null : listFilterType,
            val => {
                softRemovedBookmarks.clear();
                listFilterType = val;
                weakFilterGroupObj.setValue(null, true, -1);
                renderListRows();
            },
            {
                sliderBg: "rgba(0, 180, 204, 0.24)",
                sliderBorder: "rgba(56, 189, 248, 0.45)",
                activeText: "#38bdf8",
                prefixActiveColor: "#fbbf24",
                prefixInactiveColor: "#64748b"
            },
            -1
        );

        const weakFilterGroupObj = createPillGroup<"weak">(
            "fa-solid fa-clone",
            "フラッシュカードテスト",
            [
                {
                    value: "weak",
                    iconClass: "fa-solid fa-circle-xmark",
                    title: weakWords.length > 0 ? `間違い (${weakWords.length}件)` : "間違い"
                }
            ],
            listFilterType === "weak" ? "weak" : null,
            () => {
                softRemovedBookmarks.clear();
                listFilterType = "weak";
                bookmarkFilterGroupObj.setValue(null, true, 1);
                renderListRows();
            },
            {
                sliderBg: "rgba(239, 68, 68, 0.24)",
                sliderBorder: "rgba(248, 113, 113, 0.55)",
                activeText: "#fca5a5",
                prefixActiveColor: "#fca5a5",
                prefixInactiveColor: "#64748b"
            },
            1
        );

        const sortGroupObj = createPillGroup<"newest" | "oldest" | "alpha">(
            "fa-solid fa-sort",
            "並び替え",
            [
                { value: "newest", label: "新", title: "新しい順" },
                { value: "oldest", label: "古", title: "古い順" },
                { value: "alpha", label: "A→Z", title: "アルファベット順" }
            ],
            listSortOrder,
            val => {
                listSortOrder = val;
                renderListRows();
            },
            {
                sliderBg: "rgba(0, 180, 204, 0.24)",
                sliderBorder: "rgba(56, 189, 248, 0.45)",
                activeText: "#38bdf8",
                prefixActiveColor: "#94a3b8",
                prefixInactiveColor: "#94a3b8"
            }
        );

        const leftFilterGroupsWrap = document.createElement("div");
        Object.assign(leftFilterGroupsWrap.style, {
            display: "inline-flex",
            alignItems: "center",
            flexWrap: "nowrap",
            gap: "clamp(4px, 1.2vw, 6px)",
            flexShrink: "0"
        });
        leftFilterGroupsWrap.appendChild(bookmarkFilterGroupObj.element);
        leftFilterGroupsWrap.appendChild(weakFilterGroupObj.element);

        filterSortBar.appendChild(leftFilterGroupsWrap);
        filterSortBar.appendChild(sortGroupObj.element);
        bodyArea.appendChild(filterSortBar);

        // 4段目：右端にゴミ箱アイコンの「一括削除」ボタンを配置
        const bulkActionRow = document.createElement("div");
        Object.assign(bulkActionRow.style, {
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "center",
            marginBottom: "clamp(8px, 2.2vw, 10px)"
        });

        const clearAllBtn = document.createElement("button");
        clearAllBtn.type = "button";
        Object.assign(clearAllBtn.style, {
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            padding: "clamp(4px, 1.2vw, 6px) clamp(9px, 2.5vw, 12px)",
            fontSize: "clamp(11px, 3vw, 12px)",
            fontWeight: "600",
            lineHeight: "1.2",
            whiteSpace: "nowrap",
            backgroundColor: "rgba(239, 68, 68, 0.15)",
            color: "#f87171",
            border: "1px solid rgba(239, 68, 68, 0.35)",
            borderRadius: "6px",
            cursor: "pointer",
            flexShrink: "0",
            transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease"
        });

        const trashIcon = document.createElement("i");
        trashIcon.className = "fa-regular fa-trash-can";
        trashIcon.style.fontSize = "clamp(10px, 2.8vw, 11px)";

        const clearAllText = document.createElement("span");
        clearAllText.textContent = "一括削除";

        clearAllBtn.appendChild(trashIcon);
        clearAllBtn.appendChild(clearAllText);

        clearAllBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse" || clearAllBtn.disabled) return;
            clearAllBtn.style.backgroundColor = "rgba(239, 68, 68, 0.28)";
            clearAllBtn.style.borderColor = "rgba(248, 113, 113, 0.65)";
            clearAllBtn.style.color = "#fecaca";
        });
        clearAllBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            clearAllBtn.style.backgroundColor = "rgba(239, 68, 68, 0.15)";
            clearAllBtn.style.borderColor = "rgba(239, 68, 68, 0.35)";
            clearAllBtn.style.color = "#f87171";
        });

        const syncClearAllBtnState = (): void => {
            const targetCount = listFilterType === "weak" ? weakWords.length : bookmarks.length;
            const disabled = targetCount === 0;
            clearAllBtn.disabled = disabled;
            clearAllBtn.style.opacity = disabled ? "0.42" : "1";
            clearAllBtn.style.cursor = disabled ? "not-allowed" : "pointer";
        };

        clearAllBtn.addEventListener("click", (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();

            const isWeakMode = listFilterType === "weak";
            const targetCount = isWeakMode ? weakWords.length : bookmarks.length;
            if (targetCount === 0) return;

            const existingConfirm = document.getElementById("bookmark-clear-confirm-overlay");
            if (existingConfirm) existingConfirm.remove();

            const confirmOverlay = document.createElement("div");
            confirmOverlay.id = "bookmark-clear-confirm-overlay";
            Object.assign(confirmOverlay.style, {
                position: "fixed",
                inset: "0",
                backgroundColor: "rgba(2, 6, 23, 0.72)",
                backdropFilter: "blur(3px)",
                zIndex: "10001",
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                padding: "16px",
                boxSizing: "border-box"
            });

            const confirmBox = document.createElement("div");
            Object.assign(confirmBox.style, {
                width: "100%",
                maxWidth: "340px",
                backgroundColor: "#0f172a",
                border: "1px solid #334155",
                borderRadius: "12px",
                boxShadow: "0 16px 36px rgba(0, 0, 0, 0.7)",
                padding: "clamp(16px, 4.5vw, 22px)",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                textAlign: "center",
                color: "#f8fafc"
            });

            const titleRow = document.createElement("div");
            Object.assign(titleRow.style, {
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                fontSize: "clamp(15px, 4.2vw, 17px)",
                fontWeight: "700",
                color: "#f87171"
            });

            const warnIcon = document.createElement("i");
            warnIcon.className = "fa-solid fa-triangle-exclamation";
            const titleText = document.createElement("span");
            titleText.textContent = "一括削除の確認";
            titleRow.appendChild(warnIcon);
            titleRow.appendChild(titleText);

            const descText = document.createElement("div");
            Object.assign(descText.style, {
                fontSize: "clamp(12px, 3.4vw, 13.5px)",
                lineHeight: "1.6",
                color: "#cbd5e1"
            });
            descText.innerHTML = isWeakMode
                ? `間違い <span style="color: #fca5a5; font-weight: 700;">${weakWords.length}</span> 件の記録をすべて削除しますか？`
                : `保存されている <span style="color: #38bdf8; font-weight: 700;">${bookmarks.length}</span> 件の単語をすべて削除しますか？`;

            const btnRow = document.createElement("div");
            Object.assign(btnRow.style, {
                display: "flex",
                gap: "10px",
                marginTop: "6px"
            });

            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.textContent = "キャンセル";
            Object.assign(cancelBtn.style, {
                flex: "1 1 0",
                padding: "9px 12px",
                fontSize: "clamp(12px, 3.4vw, 13px)",
                fontWeight: "600",
                backgroundColor: "#1e293b",
                color: "#cbd5e1",
                border: "1px solid #475569",
                borderRadius: "8px",
                cursor: "pointer",
                transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
            });
            cancelBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                if (ev.pointerType !== "mouse") return;
                cancelBtn.style.backgroundColor = "#334155";
                cancelBtn.style.color = "#ffffff";
            });
            cancelBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                if (ev.pointerType !== "mouse") return;
                cancelBtn.style.backgroundColor = "#1e293b";
                cancelBtn.style.color = "#cbd5e1";
            });

            const confirmDelBtn = document.createElement("button");
            confirmDelBtn.type = "button";
            confirmDelBtn.textContent = "すべて削除";
            Object.assign(confirmDelBtn.style, {
                flex: "1 1 0",
                padding: "9px 12px",
                fontSize: "clamp(12px, 3.4vw, 13px)",
                fontWeight: "700",
                backgroundColor: "rgba(239, 68, 68, 0.22)",
                color: "#fca5a5",
                border: "1px solid rgba(248, 113, 113, 0.55)",
                borderRadius: "8px",
                cursor: "pointer",
                transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
            });
            confirmDelBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                if (ev.pointerType !== "mouse") return;
                confirmDelBtn.style.backgroundColor = "rgba(239, 68, 68, 0.38)";
                confirmDelBtn.style.borderColor = "#f87171";
                confirmDelBtn.style.color = "#ffffff";
            });
            confirmDelBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                if (ev.pointerType !== "mouse") return;
                confirmDelBtn.style.backgroundColor = "rgba(239, 68, 68, 0.22)";
                confirmDelBtn.style.borderColor = "rgba(248, 113, 113, 0.55)";
                confirmDelBtn.style.color = "#fca5a5";
            });

            cancelBtn.addEventListener("click", (ev: MouseEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                confirmOverlay.remove();
            });

            confirmOverlay.addEventListener("click", (ev: MouseEvent) => {
                ev.stopPropagation();
                if (ev.target === confirmOverlay) {
                    confirmOverlay.remove();
                }
            });

            confirmDelBtn.addEventListener("click", (ev: MouseEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                confirmOverlay.remove();
                if (isWeakMode) {
                    clearAllWeakWords();
                } else {
                    bookmarks = [];
                    saveBookmarksToStorage();
                    updateNavBadge();
                    syncPageBookmarkButtons();
                }
                renderListView();
            });

            btnRow.appendChild(cancelBtn);
            btnRow.appendChild(confirmDelBtn);
            confirmBox.appendChild(titleRow);
            confirmBox.appendChild(descText);
            confirmBox.appendChild(btnRow);
            confirmOverlay.appendChild(confirmBox);
            overlay.appendChild(confirmOverlay);
        });

        bulkActionRow.appendChild(clearAllBtn);
        bodyArea.appendChild(bulkActionRow);

        const syncAllPillSliders = (): void => {
            bookmarkFilterGroupObj.syncSlider(false);
            weakFilterGroupObj.syncSlider(false);
            sortGroupObj.syncSlider(false);
        };
        syncAllPillSliders();
        requestAnimationFrame(() => {
            syncAllPillSliders();
            requestAnimationFrame(syncAllPillSliders);
        });
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(() => {
                if (filterSortBar.isConnected) {
                    syncAllPillSliders();
                }
            });
        }
        syncListPillSliders = syncAllPillSliders;

        const listEl = document.createElement("div");
        Object.assign(listEl.style, {
            display: "flex",
            flexDirection: "column",
            gap: "clamp(6px, 1.8vw, 8px)"
        });
        bodyArea.appendChild(listEl);

        const renderListRows = (): void => {
            listEl.innerHTML = "";
            const trimmedQuery = listSearchQuery.trim();
            const lowerQuery = trimmedQuery.toLowerCase();

            const sourceEntries =
                listFilterType === "weak" ? buildWeakEntries() : buildBookmarkEntries();

            const displayedEntries = sourceEntries
                .filter(entry => {
                    if (listFilterType === "word" || listFilterType === "idiom") {
                        if (entry.category !== listFilterType) return false;
                    }

                    if (lowerQuery) {
                        const hitWord = entry.word.toLowerCase().includes(lowerQuery);
                        const hitNum = entry.numStr.toLowerCase().includes(lowerQuery);
                        const hitVal = entry.searchValue.toLowerCase().includes(lowerQuery);
                        const hitMeaning = entry.meaningText.toLowerCase().includes(lowerQuery);
                        if (!hitWord && !hitNum && !hitVal && !hitMeaning) {
                            return false;
                        }
                    }
                    return true;
                })
                .slice()
                .sort((a, b) => {
                    if (listSortOrder === "oldest") {
                        return (a.sortTime || 0) - (b.sortTime || 0);
                    }
                    if (listSortOrder === "alpha") {
                        return a.word.localeCompare(b.word, "en", { sensitivity: "base" });
                    }
                    return (b.sortTime || 0) - (a.sortTime || 0);
                });

            const updateCountLabel = (): void => {
                if (listFilterType === "weak") {
                    countLabel.innerHTML =
                        trimmedQuery !== ""
                            ? `間違い: <span style="color: #fca5a5; font-weight: 700;">${displayedEntries.length}</span> / ${weakWords.length} 件`
                            : `間違い件数: <span style="color: #fca5a5; font-weight: 700;">${weakWords.length}</span> 件`;
                } else if (listFilterType !== "all" || trimmedQuery !== "") {
                    const activeDisplayedCount = displayedEntries.filter(e =>
                        isBookmarkedByEntry(e.searchValue, e.word)
                    ).length;
                    countLabel.innerHTML = `表示: <span style="color: #38bdf8; font-weight: 700;">${activeDisplayedCount}</span> / ${bookmarks.length} 件`;
                } else {
                    countLabel.innerHTML = `保存件数: <span style="color: #38bdf8; font-weight: 700;">${bookmarks.length}</span> 件`;
                }
            };
            updateCountLabel();

            weakFilterGroupObj.setButtonTitle(
                "weak",
                weakWords.length > 0 ? `間違い (${weakWords.length}件)` : "間違い"
            );
            syncClearAllBtnState();

            if (displayedEntries.length === 0) {
                const noMatch = document.createElement("div");
                Object.assign(noMatch.style, {
                    textAlign: "center",
                    padding: "28px 12px",
                    fontSize: "clamp(12px, 3.2vw, 13px)",
                    lineHeight: "1.6",
                    color: "#94a3b8",
                    backgroundColor: "rgba(30, 41, 59, 0.55)",
                    border: "1px dashed #334155",
                    borderRadius: "10px"
                });
                if (trimmedQuery !== "") {
                    noMatch.textContent = `「${trimmedQuery}」に一致する単語が見つかりません。`;
                } else if (listFilterType === "weak") {
                    noMatch.textContent =
                        "間違いはまだありません。フラッシュカードで「間違えた」を押した単語がここに表示されます。";
                } else if (listFilterType === "idiom") {
                    noMatch.textContent = "保存された熟語がありません。";
                } else {
                    noMatch.textContent = "保存された単語がありません。";
                }
                listEl.appendChild(noMatch);
                return;
            }

            displayedEntries.forEach(entry => {
                const { searchValue, word, numStr, meaningText, weak } = entry;
                const itemKey = searchValue.trim().toLowerCase();

                const row = document.createElement("div");
                Object.assign(row.style, {
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "clamp(10px, 2.6vw, 12px) clamp(10px, 3vw, 14px)",
                    backgroundColor: "#1e293b",
                    border: "1px solid #334155",
                    borderRadius: "10px",
                    cursor: "pointer",
                    gap: "clamp(8px, 2.2vw, 10px)",
                    boxSizing: "border-box",
                    transition: "border-color 0.15s ease, background-color 0.15s ease, opacity 0.2s ease"
                });

                row.addEventListener("pointerenter", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    row.style.borderColor = "#00b4cc";
                });
                row.addEventListener("pointerleave", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    row.style.borderColor = "#334155";
                });

                // お気に入り登録状態を示す☆マーク（点灯＝お気に入り済／消灯＝未登録、クリックで登録・解除）
                const rowStarBtn = document.createElement("button");
                rowStarBtn.type = "button";
                rowStarBtn.className = "bookmark-row-star-btn";

                const syncRowStar = (): void => {
                    const fav = isBookmarkedByEntry(searchValue, word);
                    rowStarBtn.classList.toggle("is-lit", fav);
                    row.classList.toggle("bookmark-list-row-soft-removed", listFilterType !== "weak" && !fav);
                    rowStarBtn.title = fav ? "お気に入り登録済み（クリックで解除）" : "お気に入りに登録";
                    rowStarBtn.setAttribute("aria-label", fav ? "お気に入りから解除" : "お気に入りに登録");
                    rowStarBtn.innerHTML = fav
                        ? `<i class="fa-solid fa-star"></i>`
                        : `<i class="fa-regular fa-star"></i>`;
                };
                syncRowStar();

                rowStarBtn.addEventListener("click", (ev: MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();

                    const wasFav = isBookmarkedByEntry(searchValue, word);
                    if (listFilterType !== "weak" && wasFav) {
                        const origBm = bookmarks.find(b => {
                            const bv = b.searchValue.trim().toLowerCase();
                            const bw = b.word.trim().toLowerCase();
                            const wl = word.trim().toLowerCase();
                            return bv === itemKey || bw === itemKey || bv === wl || bw === wl;
                        });
                        softRemovedBookmarks.set(itemKey, {
                            searchValue: origBm ? origBm.searchValue : searchValue,
                            word: origBm ? origBm.word : word,
                            numStr: origBm ? origBm.numStr : numStr,
                            savedAt: origBm ? origBm.savedAt : entry.sortTime
                        });
                    }

                    const added = toggleBookmarkFromListItem(searchValue, word, numStr, data);

                    if (listFilterType !== "weak" && added) {
                        const prevRemoved = softRemovedBookmarks.get(itemKey);
                        if (prevRemoved) {
                            const restoredBm = bookmarks.find(
                                b => b.searchValue.trim().toLowerCase() === itemKey
                            );
                            if (restoredBm) {
                                restoredBm.savedAt = prevRemoved.savedAt;
                                saveBookmarksToStorage();
                            }
                            softRemovedBookmarks.delete(itemKey);
                        }
                    }

                    syncRowStar();
                    rowStarBtn.blur();
                    updateCountLabel();
                    syncClearAllBtnState();
                });

                const leftCol = document.createElement("div");
                Object.assign(leftCol.style, {
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    flex: "1 1 auto",
                    minWidth: "0",
                    gap: "clamp(3px, 0.9vw, 5px)",
                    overflow: "visible"
                });

                const wordLine = document.createElement("div");
                Object.assign(wordLine.style, {
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    maxWidth: "100%",
                    minWidth: "0"
                });

                const wordTextSpan = document.createElement("span");
                Object.assign(wordTextSpan.style, {
                    fontSize: "clamp(15px, 4.2vw, 17px)",
                    fontWeight: "700",
                    lineHeight: "1.3",
                    color: "#f8fafc",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis"
                });
                wordTextSpan.textContent = numStr ? `${numStr}. ${word}` : word;
                wordLine.appendChild(wordTextSpan);

                if (weak) {
                    const weakBadge = document.createElement("span");
                    weakBadge.className = "bookmark-weak-badge";
                    weakBadge.textContent = "間違い";
                    wordLine.appendChild(weakBadge);
                }

                const meaningLine = document.createElement("div");
                Object.assign(meaningLine.style, {
                    fontSize: "clamp(12px, 3.2vw, 13px)",
                    lineHeight: "1.45",
                    color: "#94a3b8",
                    whiteSpace: "normal",
                    wordBreak: "break-word",
                    overflowWrap: "anywhere",
                    maxWidth: "100%"
                });
                meaningLine.textContent = meaningText;

                if (isRedSheetMode && meaningText) {
                    const syncMeaningMask = (animateReveal = false): void => {
                        const revealed = revealedRedSheetKeys.has(itemKey);
                        meaningLine.classList.toggle("bookmark-meaning-red-masked", !revealed);
                        meaningLine.classList.toggle("bookmark-meaning-red-revealed", revealed);
                        if (revealed && animateReveal) {
                            meaningLine.classList.remove("is-just-revealed");
                            void meaningLine.offsetWidth;
                            meaningLine.classList.add("is-just-revealed");
                        } else if (!revealed) {
                            meaningLine.classList.remove("is-just-revealed");
                        }
                    };
                    syncMeaningMask(false);

                    meaningLine.addEventListener("click", (ev: MouseEvent) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        const willReveal = !revealedRedSheetKeys.has(itemKey);
                        if (willReveal) {
                            revealedRedSheetKeys.add(itemKey);
                        } else {
                            revealedRedSheetKeys.delete(itemKey);
                        }
                        syncMeaningMask(willReveal);
                    });
                }

                leftCol.appendChild(wordLine);
                leftCol.appendChild(meaningLine);

                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.textContent = "削除";
                Object.assign(delBtn.style, {
                    padding: "clamp(4px, 1.2vw, 6px) clamp(8px, 2.4vw, 11px)",
                    fontSize: "clamp(11px, 3vw, 12px)",
                    fontWeight: "600",
                    lineHeight: "1.2",
                    whiteSpace: "nowrap",
                    backgroundColor: "rgba(239, 68, 68, 0.15)",
                    color: "#f87171",
                    border: "1px solid rgba(239, 68, 68, 0.35)",
                    borderRadius: "6px",
                    cursor: "pointer",
                    flexShrink: "0",
                    transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
                });

                delBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    delBtn.style.backgroundColor = "rgba(239, 68, 68, 0.28)";
                    delBtn.style.borderColor = "rgba(248, 113, 113, 0.65)";
                    delBtn.style.color = "#fecaca";
                });
                delBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    delBtn.style.backgroundColor = "rgba(239, 68, 68, 0.15)";
                    delBtn.style.borderColor = "rgba(239, 68, 68, 0.35)";
                    delBtn.style.color = "#f87171";
                });

                delBtn.addEventListener("click", (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    delBtn.blur();

                    const existingConfirm = document.getElementById("bookmark-item-delete-confirm-overlay");
                    if (existingConfirm) existingConfirm.remove();

                    const confirmOverlay = document.createElement("div");
                    confirmOverlay.id = "bookmark-item-delete-confirm-overlay";
                    Object.assign(confirmOverlay.style, {
                        position: "fixed",
                        inset: "0",
                        backgroundColor: "rgba(2, 6, 23, 0.72)",
                        backdropFilter: "blur(3px)",
                        zIndex: "10001",
                        display: "flex",
                        justifyContent: "center",
                        alignItems: "center",
                        padding: "16px",
                        boxSizing: "border-box"
                    });
                    confirmOverlay.style.setProperty("-webkit-backdrop-filter", "blur(3px)");

                    const confirmBox = document.createElement("div");
                    Object.assign(confirmBox.style, {
                        width: "100%",
                        maxWidth: "340px",
                        backgroundColor: "#0f172a",
                        border: "1px solid #334155",
                        borderRadius: "12px",
                        boxShadow: "0 16px 36px rgba(0, 0, 0, 0.7)",
                        padding: "clamp(16px, 4.5vw, 22px)",
                        boxSizing: "border-box",
                        display: "flex",
                        flexDirection: "column",
                        gap: "12px",
                        textAlign: "center",
                        color: "#f8fafc"
                    });

                    const titleRow = document.createElement("div");
                    Object.assign(titleRow.style, {
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "8px",
                        fontSize: "clamp(15px, 4.2vw, 17px)",
                        fontWeight: "700",
                        color: "#f87171"
                    });

                    const warnIcon = document.createElement("i");
                    warnIcon.className = "fa-solid fa-triangle-exclamation";
                    const titleText = document.createElement("span");
                    titleText.textContent = "削除の確認";
                    titleRow.appendChild(warnIcon);
                    titleRow.appendChild(titleText);

                    const descText = document.createElement("div");
                    Object.assign(descText.style, {
                        fontSize: "clamp(12px, 3.4vw, 13.5px)",
                        lineHeight: "1.6",
                        color: "#cbd5e1",
                        wordBreak: "break-word"
                    });

                    const targetWordSpan = document.createElement("span");
                    targetWordSpan.textContent = word;
                    Object.assign(targetWordSpan.style, {
                        color: listFilterType === "weak" ? "#fca5a5" : "#38bdf8",
                        fontWeight: "700"
                    });
                    descText.appendChild(targetWordSpan);
                    descText.appendChild(document.createTextNode(" を削除しますか？"));

                    const btnRow = document.createElement("div");
                    Object.assign(btnRow.style, {
                        display: "flex",
                        gap: "10px",
                        marginTop: "6px"
                    });

                    const cancelBtn = document.createElement("button");
                    cancelBtn.type = "button";
                    cancelBtn.textContent = "キャンセル";
                    Object.assign(cancelBtn.style, {
                        flex: "1 1 0",
                        padding: "9px 12px",
                        fontSize: "clamp(12px, 3.4vw, 13px)",
                        fontWeight: "600",
                        backgroundColor: "#1e293b",
                        color: "#cbd5e1",
                        border: "1px solid #475569",
                        borderRadius: "8px",
                        cursor: "pointer",
                        transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
                    });
                    cancelBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                        if (ev.pointerType !== "mouse") return;
                        cancelBtn.style.backgroundColor = "#334155";
                        cancelBtn.style.color = "#ffffff";
                    });
                    cancelBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                        if (ev.pointerType !== "mouse") return;
                        cancelBtn.style.backgroundColor = "#1e293b";
                        cancelBtn.style.color = "#cbd5e1";
                    });

                    const confirmDelBtn = document.createElement("button");
                    confirmDelBtn.type = "button";
                    confirmDelBtn.textContent = "削除する";
                    Object.assign(confirmDelBtn.style, {
                        flex: "1 1 0",
                        padding: "9px 12px",
                        fontSize: "clamp(12px, 3.4vw, 13px)",
                        fontWeight: "700",
                        backgroundColor: "rgba(239, 68, 68, 0.22)",
                        color: "#fca5a5",
                        border: "1px solid rgba(248, 113, 113, 0.55)",
                        borderRadius: "8px",
                        cursor: "pointer",
                        transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
                    });
                    confirmDelBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                        if (ev.pointerType !== "mouse") return;
                        confirmDelBtn.style.backgroundColor = "rgba(239, 68, 68, 0.38)";
                        confirmDelBtn.style.borderColor = "#f87171";
                        confirmDelBtn.style.color = "#ffffff";
                    });
                    confirmDelBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                        if (ev.pointerType !== "mouse") return;
                        confirmDelBtn.style.backgroundColor = "rgba(239, 68, 68, 0.22)";
                        confirmDelBtn.style.borderColor = "rgba(248, 113, 113, 0.55)";
                        confirmDelBtn.style.color = "#fca5a5";
                    });

                    cancelBtn.addEventListener("click", (ev: MouseEvent) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        confirmOverlay.remove();
                    });

                    confirmOverlay.addEventListener("click", (ev: MouseEvent) => {
                        ev.stopPropagation();
                        if (ev.target === confirmOverlay) {
                            confirmOverlay.remove();
                        }
                    });

                    confirmDelBtn.addEventListener("click", (ev: MouseEvent) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        confirmOverlay.remove();
                        if (listFilterType === "weak") {
                            setWeakWordState(searchValue, false, word, numStr);
                        } else {
                            softRemovedBookmarks.delete(itemKey);
                            removeBookmarkByValue(searchValue);
                        }
                        if (
                            bookmarks.length === 0 &&
                            weakWords.length === 0 &&
                            softRemovedBookmarks.size === 0
                        ) {
                            renderListView();
                        } else {
                            renderListRows();
                        }
                    });

                    btnRow.appendChild(cancelBtn);
                    btnRow.appendChild(confirmDelBtn);
                    confirmBox.appendChild(titleRow);
                    confirmBox.appendChild(descText);
                    confirmBox.appendChild(btnRow);
                    confirmOverlay.appendChild(confirmBox);
                    overlay.appendChild(confirmOverlay);
                });

                row.addEventListener("click", () => {
                    closeModal();
                    onSelectWord(searchValue);
                });

                row.appendChild(rowStarBtn);
                row.appendChild(leftCol);
                row.appendChild(delBtn);
                listEl.appendChild(row);
            });
        };

        let cancelPendingSearchFocus: (() => void) | null = null;

        const focusSearchAfterExpand = (): void => {
            if (cancelPendingSearchFocus) {
                cancelPendingSearchFocus();
                cancelPendingSearchFocus = null;
            }

            let done = false;
            const finish = (): void => {
                if (done) return;
                done = true;
                expandSearchBox.removeEventListener("transitionend", onWidthTransitionEnd);
                clearTimeout(fallbackTimer);
                cancelPendingSearchFocus = null;
                if (isSearchExpanded && quickSearchInput.isConnected) {
                    quickSearchInput.focus({ preventScroll: true });
                }
            };

            const onWidthTransitionEnd = (ev: TransitionEvent): void => {
                if (ev.target === expandSearchBox && ev.propertyName === "width") {
                    finish();
                }
            };

            const fallbackTimer = setTimeout(finish, 420);
            expandSearchBox.addEventListener("transitionend", onWidthTransitionEnd);

            cancelPendingSearchFocus = () => {
                if (done) return;
                done = true;
                expandSearchBox.removeEventListener("transitionend", onWidthTransitionEnd);
                clearTimeout(fallbackTimer);
                cancelPendingSearchFocus = null;
            };
        };

        const commitAndCollapseSearch = (): void => {
            if (cancelPendingSearchFocus) {
                cancelPendingSearchFocus();
            }
            listSearchQuery = quickSearchInput.value.trim();
            quickSearchInput.value = listSearchQuery;
            isSearchExpanded = false;
            quickSearchInput.blur();
            syncSearchBarUi();
            renderListRows();
        };

        searchTriggerBtn.addEventListener("click", (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (isSearchExpanded) {
                commitAndCollapseSearch();
                return;
            }
            if (listSearchQuery.trim() !== "") {
                // 丸いバツボタン押下：検索解除して虫眼鏡丸ボタンへ戻す
                listSearchQuery = "";
                quickSearchInput.value = "";
                syncSearchBarUi();
                renderListRows();
                return;
            }
            // 丸い虫眼鏡ボタン押下：右へグイーンと完全に伸ばし切ってから検索窓をフォーカス
            isSearchExpanded = true;
            syncSearchBarUi();
            focusSearchAfterExpand();
        });

        searchSubmitBtn.addEventListener("click", (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            commitAndCollapseSearch();
        });

        quickSearchInput.addEventListener("input", () => {
            listSearchQuery = quickSearchInput.value;
            renderListRows();
        });

        quickSearchInput.addEventListener("keydown", (ev: KeyboardEvent) => {
            if (ev.key === "Enter") {
                ev.preventDefault();
                ev.stopPropagation();
                commitAndCollapseSearch();
            } else if (ev.key === "Escape") {
                ev.preventDefault();
                ev.stopPropagation();
                if (cancelPendingSearchFocus) {
                    cancelPendingSearchFocus();
                }
                isSearchExpanded = false;
                quickSearchInput.blur();
                syncSearchBarUi();
            }
        });

        redSheetBtn.addEventListener("click", (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            isRedSheetMode = !isRedSheetMode;
            revealedRedSheetKeys.clear();
            syncRedSheetBtn();
            redSheetBtn.blur();
            renderListRows();
        });

        renderListRows();
    };

    // デッキ構築
    const rebuildDeck = (customDeck?: FlashcardData[], retryMode = false): void => {
        const data = getData();
        const recent = getRecentSearches();

        const canShowRelated =
            Boolean(currentDockEntry?.word) && !isCurrentDockEntryIdiom(data);
        if (!customDeck && cardSource === "related" && !canShowRelated) {
            cardSource =
                bookmarks.length > 0
                    ? "bookmarks"
                    : weakWords.length > 0
                        ? "weak"
                        : "recent";
        }

        if (customDeck) {
            deck = [...customDeck];
        } else {
            deck = [];
            if (cardSource === "bookmarks") {
                bookmarks.forEach(b => {
                    const c = buildFlashcardData(b.searchValue, b.word, data);
                    if (c) deck.push(c);
                });
            } else if (cardSource === "weak") {
                weakWords.forEach(w => {
                    const c = buildFlashcardData(w.searchValue, w.word, data);
                    if (c) deck.push(c);
                });
            } else if (cardSource === "related") {
                deck = getCurrentRelatedCards(data);
            } else {
                recent.forEach(r => {
                    const cleanLabel = r.label.replace(/^\d+\.\s*/, "");
                    const c = buildFlashcardData(r.searchValue, cleanLabel, data);
                    if (c) deck.push(c);
                });
            }
        }

        currentCardIndex = 0;
        isCardFlipped = false;
        cardResults.clear();
        isShowingResult = false;
        hasAnimatedCurrentResult = false;
        isResultListExpanded = false;
        isShowingResumePrompt = false;
        isRetryRound = retryMode;
        activeSessionSourceLabel = "";
    };

    // フラッシュカード演習タブの描画
    const renderCardView = (): void => {
        syncListPillSliders = null;
        stopSharedAudio();
        if (cancelResultParticles) {
            cancelResultParticles();
            cancelResultParticles = null;
        }
        if (cancelSwipeHint) {
            cancelSwipeHint(false);
            cancelSwipeHint = null;
        }
        styleTab(listTabBtn, false);
        styleTab(cardTabBtn, true);
        bodyArea.innerHTML = "";

        // 上部コントロールバー（出題元・出題方向・シャッフル）
        const controls = document.createElement("div");
        Object.assign(controls.style, {
            display: "flex",
            flexWrap: "nowrap",
            gap: "clamp(5px, 1.5vw, 8px)",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: "14px",
            width: "100%",
            boxSizing: "border-box"
        });

        const dropdownClosers: (() => void)[] = [];
        const closeAllDropdowns = (): void => {
            dropdownClosers.forEach(closeFn => closeFn());
        };

        const createCustomDropdown = <T extends string>(
            options: { value: T; label: string }[],
            currentValue: T,
            onChange: (newValue: T) => void,
            allowShrink = false
        ): HTMLElement => {
            const wrapper = document.createElement("div");
            Object.assign(wrapper.style, {
                position: "relative",
                display: "inline-flex",
                flex: allowShrink ? "0 1 auto" : "0 0 auto",
                minWidth: "0",
                userSelect: "none"
            });

            const currentOpt = options.find(o => o.value === currentValue) || options[0];

            const triggerBtn = document.createElement("button");
            triggerBtn.type = "button";
            Object.assign(triggerBtn.style, {
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "clamp(4px, 1.2vw, 8px)",
                height: "clamp(32px, 8vw, 36px)",
                padding: "0 clamp(7px, 2.2vw, 11px)",
                width: "100%",
                minWidth: "0",
                boxSizing: "border-box",
                backgroundColor: "#1e293b",
                color: "#f8fafc",
                border: "1px solid #475569",
                borderRadius: "8px",
                fontSize: "clamp(11px, 3vw, 13px)",
                fontWeight: "600",
                cursor: "pointer",
                whiteSpace: "nowrap",
                transition: "border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease"
            });

            const labelSpan = document.createElement("span");
            labelSpan.textContent = currentOpt.label;
            Object.assign(labelSpan.style, {
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
            });

            const arrowIcon = document.createElement("i");
            arrowIcon.className = "fa-solid fa-chevron-down";
            Object.assign(arrowIcon.style, {
                fontSize: "clamp(10px, 2.6vw, 11px)",
                color: "#38bdf8",
                flexShrink: "0",
                transition: "transform 0.2s ease"
            });

            triggerBtn.appendChild(labelSpan);
            triggerBtn.appendChild(arrowIcon);

            const menuList = document.createElement("div");
            Object.assign(menuList.style, {
                position: "absolute",
                top: "calc(100% + 6px)",
                left: "0",
                minWidth: "100%",
                width: "max-content",
                backgroundColor: "#0f172a",
                border: "1px solid #00b4cc",
                borderRadius: "10px",
                boxShadow: "0 12px 28px rgba(0, 0, 0, 0.65)",
                padding: "5px",
                boxSizing: "border-box",
                zIndex: "100",
                display: "none",
                flexDirection: "column",
                gap: "3px"
            });

            let isOpen = false;

            const handleOutsidePointerDown = (e: PointerEvent): void => {
                if (!wrapper.isConnected) {
                    document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
                    return;
                }
                if (!wrapper.contains(e.target as Node)) {
                    closeDropdown();
                }
            };

            const closeDropdown = (): void => {
                if (!isOpen) return;
                isOpen = false;
                menuList.style.display = "none";
                arrowIcon.style.transform = "rotate(0deg)";
                triggerBtn.style.borderColor = "#475569";
                triggerBtn.style.backgroundColor = "#1e293b";
                triggerBtn.style.boxShadow = "none";
                document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
            };

            const openDropdown = (): void => {
                closeAllDropdowns();
                isOpen = true;
                menuList.style.display = "flex";
                arrowIcon.style.transform = "rotate(180deg)";
                triggerBtn.style.borderColor = "#00b4cc";
                triggerBtn.style.backgroundColor = "#0f172a";
                triggerBtn.style.boxShadow = "0 0 0 2px rgba(0, 180, 204, 0.22)";
                document.addEventListener("pointerdown", handleOutsidePointerDown, true);
            };

            dropdownClosers.push(closeDropdown);

            triggerBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                if (ev.pointerType !== "mouse") return;
                if (!isOpen) {
                    triggerBtn.style.borderColor = "#00b4cc";
                    triggerBtn.style.backgroundColor = "#0f172a";
                }
            });
            triggerBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                if (ev.pointerType !== "mouse") return;
                if (!isOpen) {
                    triggerBtn.style.borderColor = "#475569";
                    triggerBtn.style.backgroundColor = "#1e293b";
                }
            });

            triggerBtn.addEventListener("click", (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                if (isOpen) {
                    closeDropdown();
                } else {
                    openDropdown();
                }
            });

            options.forEach(opt => {
                const isSelected = opt.value === currentValue;
                const itemBtn = document.createElement("button");
                itemBtn.type = "button";
                Object.assign(itemBtn.style, {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    width: "100%",
                    padding: "8px 10px",
                    border: "none",
                    borderRadius: "6px",
                    backgroundColor: isSelected ? "rgba(0, 180, 204, 0.18)" : "transparent",
                    color: isSelected ? "#38bdf8" : "#e2e8f0",
                    fontSize: "clamp(12px, 3.2vw, 13px)",
                    fontWeight: isSelected ? "700" : "500",
                    textAlign: "left",
                    whiteSpace: "nowrap",
                    cursor: "pointer",
                    transition: "background-color 0.15s ease, color 0.15s ease"
                });

                const itemText = document.createElement("span");
                itemText.textContent = opt.label;

                const checkIcon = document.createElement("i");
                checkIcon.className = "fa-solid fa-check";
                Object.assign(checkIcon.style, {
                    fontSize: "11px",
                    color: "#38bdf8",
                    opacity: isSelected ? "1" : "0"
                });

                itemBtn.appendChild(itemText);
                itemBtn.appendChild(checkIcon);

                itemBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    if (!isSelected) {
                        itemBtn.style.backgroundColor = "#1e293b";
                        itemBtn.style.color = "#ffffff";
                    }
                });
                itemBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
                    if (ev.pointerType !== "mouse") return;
                    if (!isSelected) {
                        itemBtn.style.backgroundColor = "transparent";
                        itemBtn.style.color = "#e2e8f0";
                    }
                });

                itemBtn.addEventListener("click", (e: MouseEvent) => {
                    e.preventDefault();
                    e.stopPropagation();
                    closeDropdown();
                    if (opt.value !== currentValue) {
                        onChange(opt.value);
                    }
                });

                menuList.appendChild(itemBtn);
            });

            wrapper.appendChild(triggerBtn);
            wrapper.appendChild(menuList);
            return wrapper;
        };

        const currentDictData = getData();
        const currentWordName = currentDockEntry?.word ? String(currentDockEntry.word).trim() : "";
        const canShowRelatedSource =
            Boolean(currentWordName) && !isCurrentDockEntryIdiom(currentDictData);
        if (cardSource === "related" && !canShowRelatedSource) {
            cardSource =
                bookmarks.length > 0
                    ? "bookmarks"
                    : weakWords.length > 0
                        ? "weak"
                        : "recent";
        }

        const sourceOptions: { value: "bookmarks" | "recent" | "related" | "weak"; label: string }[] = [
            { value: "bookmarks", label: `★ 保存した単語 (${bookmarks.length})` },
            { value: "weak", label: `間違えたもの (${weakWords.length})` },
            { value: "recent", label: `最近の検索履歴 (${getRecentSearches().length})` }
        ];
        if (canShowRelatedSource) {
            const relatedCardsCount = getCurrentRelatedCards(currentDictData).length;
            sourceOptions.push({
                value: "related",
                label: `${currentWordName}の関連語 (${relatedCardsCount})`
            });
        }

        const sourceDropdown = createCustomDropdown<"bookmarks" | "recent" | "related" | "weak">(
            sourceOptions,
            cardSource,
            newVal => {
                suspendedFlashcardSession = null;
                isShowingResumePrompt = false;
                cardSource = newVal;
                rebuildDeck();
                renderCardView();
            },
            true
        );

        const dirDropdown = createCustomDropdown<"en-to-ja" | "ja-to-en">(
            [
                { value: "en-to-ja", label: "英→日" },
                { value: "ja-to-en", label: "日→英" }
            ],
            cardDirection,
            newVal => {
                cardDirection = newVal;
                isCardFlipped = false;
                renderCardView();
            },
            false
        );

        const shuffleBtn = document.createElement("button");
        shuffleBtn.type = "button";
        Object.assign(shuffleBtn.style, {
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "clamp(4px, 1.2vw, 6px)",
            height: "clamp(32px, 8vw, 36px)",
            padding: "0 clamp(7px, 2.2vw, 11px)",
            flex: "0 0 auto",
            boxSizing: "border-box",
            backgroundColor: "#1e293b",
            color: "#f8fafc",
            border: "1px solid #475569",
            borderRadius: "8px",
            fontSize: "clamp(11px, 3vw, 13px)",
            fontWeight: "600",
            cursor: "pointer",
            whiteSpace: "nowrap",
            transition: "border-color 0.15s ease, background-color 0.15s ease"
        });

        const shuffleIcon = document.createElement("i");
        shuffleIcon.className = "fa-solid fa-shuffle";
        Object.assign(shuffleIcon.style, {
            fontSize: "clamp(10px, 2.8vw, 12px)",
            color: "#38bdf8",
            flexShrink: "0"
        });

        const shuffleLabel = document.createElement("span");
        shuffleLabel.textContent = "シャッフル";

        shuffleBtn.appendChild(shuffleIcon);
        shuffleBtn.appendChild(shuffleLabel);

        shuffleBtn.addEventListener("pointerenter", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            shuffleBtn.style.borderColor = "#00b4cc";
            shuffleBtn.style.backgroundColor = "#0f172a";
        });
        shuffleBtn.addEventListener("pointerleave", (ev: PointerEvent) => {
            if (ev.pointerType !== "mouse") return;
            shuffleBtn.style.borderColor = "#475569";
            shuffleBtn.style.backgroundColor = "#1e293b";
        });

        let triggerShuffleAnimation: (() => void) | null = null;

        shuffleBtn.addEventListener("click", () => {
            const wasShowingResume = isShowingResumePrompt;
            if (isShowingResumePrompt) {
                suspendedFlashcardSession = null;
                isShowingResumePrompt = false;
                rebuildDeck();
            }
            if (deck.length === 0) return;
            const prevTopSearchValue = deck[currentCardIndex]?.searchValue;
            for (let i = deck.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [deck[i], deck[j]] = [deck[j], deck[i]];
            }
            // 2枚以上ある場合はシャッフル前後で同じ単語が連続しないように調整
            if (deck.length > 1 && prevTopSearchValue && deck[0].searchValue === prevTopSearchValue) {
                [deck[0], deck[1]] = [deck[1], deck[0]];
            }
            currentCardIndex = 0;
            isCardFlipped = false;
            cardResults.clear();
            const wasShowingResult = isShowingResult;
            isShowingResult = false;
            hasAnimatedCurrentResult = false;
            isResultListExpanded = false;

            // シャッフルアイコンの360度回転フィードバック
            shuffleIcon.style.transition = "transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)";
            shuffleIcon.style.transform = "rotate(360deg)";
            setTimeout(() => {
                shuffleIcon.style.transition = "none";
                shuffleIcon.style.transform = "rotate(0deg)";
            }, 430);

            if (!wasShowingResult && !wasShowingResume && triggerShuffleAnimation) {
                triggerShuffleAnimation();
            } else {
                renderCardView();
            }
        });

        controls.appendChild(sourceDropdown);
        controls.appendChild(dirDropdown);
        controls.appendChild(shuffleBtn);
        bodyArea.appendChild(controls);

        // 中断したテストがある場合の再開選択画面（途中から始める / 最初から始める）
        if (isShowingResumePrompt && suspendedFlashcardSession) {
            toggleCardFlip = null;
            const saved = suspendedFlashcardSession;
            const savedTotal = saved.deck.length;
            const savedNextNum = Math.min(saved.currentCardIndex + 1, savedTotal);
            const savedKnown = saved.results.filter(([, st]) => st === "known").length;
            const savedAgain = saved.results.filter(([, st]) => st === "again").length;

            const resumeCard = document.createElement("div");
            Object.assign(resumeCard.style, {
                background:
                    "radial-gradient(120% 80% at 50% 0%, rgba(56, 189, 248, 0.16) 0%, rgba(15, 23, 42, 0.96) 65%), #1e293b",
                border: "1px solid rgba(56, 189, 248, 0.42)",
                borderRadius: "14px",
                padding: "clamp(20px, 5vw, 28px) clamp(14px, 4vw, 22px)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "14px",
                textAlign: "center",
                boxSizing: "border-box"
            });

            const resumeHeading = document.createElement("div");
            Object.assign(resumeHeading.style, {
                fontSize: "clamp(16px, 4.4vw, 19px)",
                fontWeight: "800",
                color: "#e0f2fe",
                display: "inline-flex",
                alignItems: "center",
                gap: "8px"
            });
            resumeHeading.innerHTML = `<i class="fa-solid fa-clock-rotate-left" style="color: #38bdf8;"></i><span>前回のテストの続きがあります</span>`;

            const resumeInfoBox = document.createElement("div");
            Object.assign(resumeInfoBox.style, {
                width: "100%",
                maxWidth: "360px",
                padding: "12px 14px",
                borderRadius: "10px",
                backgroundColor: "rgba(15, 23, 42, 0.72)",
                border: "1px solid #334155",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                fontSize: "clamp(12px, 3.3vw, 13.5px)",
                color: "#cbd5e1",
                boxSizing: "border-box"
            });
            const modeBadge = saved.isRetryRound
                ? `<span style="margin-left: 6px; padding: 1px 6px; border-radius: 999px; background: rgba(245, 158, 11, 0.18); border: 1px solid rgba(251, 191, 36, 0.45); color: #fde68a; font-size: 10.5px; font-weight: 700;">間違い復習</span>`
                : "";
            resumeInfoBox.innerHTML = `
                <div style="font-weight: 700; color: #f8fafc;">${saved.sourceLabel}${modeBadge}</div>
                <div style="display: flex; align-items: center; justify-content: center; gap: 12px; flex-wrap: wrap;">
                    <span>進捗: <span style="color: #38bdf8; font-weight: 800;">${savedNextNum} / ${savedTotal}</span> 問目から</span>
                    <span style="color: #6ee7b7; font-weight: 700;">○ ${savedKnown}</span>
                    <span style="color: #fca5a5; font-weight: 700;">× ${savedAgain}</span>
                </div>
            `;

            const resumeBtnRow = document.createElement("div");
            Object.assign(resumeBtnRow.style, {
                display: "flex",
                flexWrap: "nowrap",
                gap: "10px",
                width: "100%",
                maxWidth: "360px",
                marginTop: "2px"
            });

            const resumeContinueBtn = document.createElement("button");
            resumeContinueBtn.type = "button";
            resumeContinueBtn.innerHTML = `<i class="fa-solid fa-play" style="margin-right: 6px;"></i>途中から始める`;
            Object.assign(resumeContinueBtn.style, {
                flex: "1.15 1 0",
                minWidth: "0",
                padding: "11px 12px",
                borderRadius: "10px",
                border: "1px solid rgba(56, 189, 248, 0.72)",
                backgroundColor: "rgba(0, 180, 204, 0.26)",
                color: "#e0f2fe",
                fontSize: "clamp(12.5px, 3.4vw, 14px)",
                fontWeight: "700",
                whiteSpace: "nowrap",
                cursor: "pointer"
            });
            resumeContinueBtn.addEventListener("click", () => {
                if (suspendedFlashcardSession) {
                    cardSource = suspendedFlashcardSession.source;
                    activeSessionSourceLabel = suspendedFlashcardSession.sourceLabel;
                    cardDirection = suspendedFlashcardSession.direction;
                    isRetryRound = suspendedFlashcardSession.isRetryRound;
                    deck = [...suspendedFlashcardSession.deck];
                    currentCardIndex = Math.min(
                        Math.max(0, suspendedFlashcardSession.currentCardIndex),
                        Math.max(0, deck.length - 1)
                    );
                    cardResults = new Map(suspendedFlashcardSession.results);
                    isCardFlipped = false;
                    isShowingResult = false;
                    hasAnimatedCurrentResult = false;
                    suspendedFlashcardSession = null;
                }
                isShowingResumePrompt = false;
                renderCardView();
            });

            const resumeRestartBtn = document.createElement("button");
            resumeRestartBtn.type = "button";
            resumeRestartBtn.textContent = "最初から始める";
            Object.assign(resumeRestartBtn.style, {
                flex: "1 1 0",
                minWidth: "0",
                padding: "11px 12px",
                borderRadius: "10px",
                border: "1px solid #475569",
                backgroundColor: "#1e293b",
                color: "#f8fafc",
                fontSize: "clamp(12.5px, 3.4vw, 14px)",
                fontWeight: "600",
                whiteSpace: "nowrap",
                cursor: "pointer"
            });
            resumeRestartBtn.addEventListener("click", () => {
                suspendedFlashcardSession = null;
                isShowingResumePrompt = false;
                rebuildDeck();
                renderCardView();
            });

            resumeBtnRow.appendChild(resumeContinueBtn);
            resumeBtnRow.appendChild(resumeRestartBtn);

            resumeCard.appendChild(resumeHeading);
            resumeCard.appendChild(resumeInfoBox);
            resumeCard.appendChild(resumeBtnRow);
            bodyArea.appendChild(resumeCard);
            return;
        }

        if (deck.length === 0) {
            toggleCardFlip = null;
            const emptyBox = document.createElement("div");
            Object.assign(emptyBox.style, {
                textAlign: "center",
                padding: "44px 16px",
                color: "#94a3b8"
            });
            emptyBox.textContent =
                cardSource === "bookmarks"
                    ? "保存された単語がありません。単語をブックマークするか、別の出題元に切り替えてください。"
                    : cardSource === "weak"
                        ? "間違えた単語はまだありません。フラッシュカードで「間違えた」を押すとここに追加されます。"
                        : cardSource === "related"
                            ? currentDockEntry?.word
                                ? `「${currentDockEntry.word}」には出題できる関連語がありません。`
                                : "現在表示中の単語がありません。単語ページを開いた状態で選択すると関連語が出題されます。"
                            : "最近の検索履歴がありません。";
            bodyArea.appendChild(emptyBox);
            return;
        }

        if (!document.getElementById("flashcard-scroll-style")) {
            const styleEl = document.createElement("style");
            styleEl.id = "flashcard-scroll-style";
            styleEl.textContent = `
                .flashcard-ml-scroll {
                    scrollbar-width: thin;
                    scrollbar-color: #cbd5e1 #f1f5f9;
                }
                .flashcard-ml-scroll::-webkit-scrollbar {
                    width: 6px;
                }
                .flashcard-ml-scroll::-webkit-scrollbar-track {
                    background: #f1f5f9;
                    border-radius: 999px;
                    margin: 6px 0;
                }
                .flashcard-ml-scroll::-webkit-scrollbar-thumb {
                    background: #cbd5e1;
                    border-radius: 999px;
                    border: 1px solid #f8fafc;
                }
                .flashcard-ml-scroll::-webkit-scrollbar-thumb:hover {
                    background: #94a3b8;
                }
                .flashcard-ml-scroll::-webkit-scrollbar-corner {
                    background: transparent;
                }
                .flashcard-ml-scroll.ml {
                    display: block !important;
                    width: 100% !important;
                    max-width: 100% !important;
                    margin: 0 !important;
                    padding: clamp(10px, 2.6vw, 14px) clamp(12px, 3.2vw, 16px) !important;
                    box-sizing: border-box !important;
                    background-color: #ffffff !important;
                    color: #000000 !important;
                }
                .flashcard-3d-scene {
                    perspective: 1200px;
                    -webkit-perspective: 1200px;
                }
                .flashcard-3d-inner {
                    position: relative;
                    width: 100%;
                    height: 100%;
                    transform-style: preserve-3d;
                    -webkit-transform-style: preserve-3d;
                    transition: transform 0.52s cubic-bezier(0.22, 1, 0.36, 1);
                    transform: rotateY(0deg);
                }
                .flashcard-3d-inner.is-flipped {
                    transform: rotateY(180deg);
                }
                .flashcard-3d-face {
                    position: absolute;
                    inset: 0;
                    width: 100%;
                    height: 100%;
                    box-sizing: border-box;
                    border-radius: 12px;
                    padding: 32px clamp(10px, 3vw, 20px) clamp(10px, 2.8vw, 18px) clamp(10px, 3vw, 20px);
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                    align-items: center;
                    text-align: center;
                    overflow: hidden;
                    backface-visibility: hidden;
                    -webkit-backface-visibility: hidden;
                }
                .flashcard-3d-face-front {
                    background-color: #1e293b;
                    border: 2px solid #334155;
                    transform: rotateY(0deg) translateZ(1px);
                    -webkit-transform: rotateY(0deg) translateZ(1px);
                }
                .flashcard-3d-face-back {
                    background-color: #152238;
                    border: 2px solid #00b4cc;
                    transform: rotateY(180deg) translateZ(1px);
                    -webkit-transform: rotateY(180deg) translateZ(1px);
                }
                /* ① 初回カード限定：スワイプ軌跡＆ハンド */
                .flashcard-swipe-hint-layer {
                    position: absolute;
                    inset: 0;
                    z-index: 20;
                    pointer-events: none;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: flex-end;
                    padding-bottom: clamp(14px, 4.5vw, 24px);
                    box-sizing: border-box;
                }
                .flashcard-swipe-stage {
                    position: relative;
                    width: min(220px, 76%);
                    height: 54px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                }
                .flashcard-swipe-hand {
                    position: absolute;
                    left: 50%;
                    top: 2px;
                    width: 48px;
                    height: 48px;
                    margin-left: -24px;
                    margin-top: 0;
                    border-radius: 9999px;
                    background: radial-gradient(circle, rgba(56, 189, 248, 0.34) 0%, rgba(15, 23, 42, 0.72) 72%);
                    border: 1.5px solid rgba(125, 211, 252, 0.85);
                    box-shadow:
                        0 4px 14px rgba(0, 0, 0, 0.55),
                        0 0 14px rgba(56, 189, 248, 0.65);
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    color: #f0f9ff;
                    font-size: 24px;
                    opacity: 0;
                    will-change: transform, opacity;
                }
                .flashcard-swipe-hand i {
                    filter: drop-shadow(0 1px 3px rgba(15, 23, 42, 0.95));
                }
                .flashcard-swipe-hint-pill {
                    margin-top: 2px;
                    padding: 4px 12px;
                    border-radius: 9999px;
                    background-color: rgba(15, 23, 42, 0.84);
                    border: 1px solid rgba(56, 189, 248, 0.55);
                    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
                    color: #bae6fd;
                    font-size: 11px;
                    font-weight: 700;
                    letter-spacing: 0.04em;
                    white-space: nowrap;
                    opacity: 0;
                    will-change: transform, opacity;
                }
                /* ② シャッフル：ファン・スプレッド＆回収用カード */
                .flashcard-fan-dummy {
                    position: absolute;
                    left: 50%;
                    top: 50%;
                    border-radius: 12px;
                    background:
                        radial-gradient(120% 90% at 50% 0%, rgba(56, 189, 248, 0.24) 0%, rgba(15, 23, 42, 0.95) 70%),
                        linear-gradient(145deg, #1e293b 0%, #0f172a 100%);
                    border: 1.5px solid rgba(56, 189, 248, 0.72);
                    box-shadow:
                        0 10px 24px rgba(0, 0, 0, 0.48),
                        inset 0 1px 1.5px rgba(255, 255, 255, 0.28);
                    box-sizing: border-box;
                    pointer-events: none;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    gap: 8px;
                    overflow: hidden;
                    will-change: transform, opacity;
                }
                .flashcard-fan-dummy::before {
                    content: "";
                    position: absolute;
                    inset: 10px;
                    border-radius: 8px;
                    border: 1px solid rgba(125, 211, 252, 0.26);
                    pointer-events: none;
                }
                .flashcard-fan-dummy-line {
                    width: 48%;
                    height: 6px;
                    border-radius: 9999px;
                    background-color: rgba(148, 163, 184, 0.32);
                }
                .flashcard-fan-dummy-line.is-accent {
                    width: 34%;
                    height: 7px;
                    background-color: rgba(56, 189, 248, 0.55);
                }
                /* プログレスバー＆ステータス行 */
                .flashcard-status-row {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    margin-bottom: 6px;
                }
                .flashcard-status-summary {
                    display: inline-flex;
                    align-items: center;
                    gap: 8px;
                    flex-wrap: wrap;
                    font-size: clamp(11px, 2.9vw, 12px);
                    font-weight: 600;
                    color: #94a3b8;
                    min-width: 0;
                }
                .flashcard-retry-badge {
                    padding: 2px 7px;
                    border-radius: 999px;
                    background-color: rgba(245, 158, 11, 0.18);
                    border: 1px solid rgba(251, 191, 36, 0.45);
                    color: #fde68a;
                    font-size: 10.5px;
                    font-weight: 700;
                    white-space: nowrap;
                }
                .flashcard-progress-track {
                    width: 100%;
                    height: 4px;
                    border-radius: 999px;
                    background-color: rgba(51, 65, 85, 0.85);
                    overflow: hidden;
                    margin-bottom: 10px;
                }
                .flashcard-progress-fill {
                    height: 100%;
                    width: 0%;
                    border-radius: 999px;
                    background: linear-gradient(90deg, #00b4cc 0%, #38bdf8 65%, #7dd3fc 100%);
                    box-shadow: 0 0 8px rgba(56, 189, 248, 0.65);
                    transition: width 0.32s cubic-bezier(0.22, 1, 0.36, 1);
                }
                /* カード内発音ボタン */
                .flashcard-audio-btn {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    border-radius: 999px;
                    border: 1px solid rgba(56, 189, 248, 0.45);
                    background-color: rgba(15, 23, 42, 0.68);
                    color: #7dd3fc;
                    cursor: pointer;
                    flex-shrink: 0;
                    transition: transform 0.15s ease, background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
                }
                @media (hover: hover) and (pointer: fine) {
                    .flashcard-audio-btn:hover {
                        background-color: rgba(0, 180, 204, 0.24);
                        border-color: #38bdf8;
                        color: #e0f2fe;
                    }
                }
                .flashcard-audio-btn:active {
                    transform: scale(0.92);
                }
                .flashcard-audio-btn.is-playing {
                    background-color: rgba(0, 180, 204, 0.34);
                    border-color: #7dd3fc;
                    color: #ffffff;
                    box-shadow: 0 0 12px rgba(56, 189, 248, 0.6);
                    animation: flashcardAudioPulse 0.9s ease-in-out infinite;
                }
                @keyframes flashcardAudioPulse {
                    0%, 100% { box-shadow: 0 0 8px rgba(56, 189, 248, 0.45); }
                    50% { box-shadow: 0 0 16px rgba(125, 211, 252, 0.85); }
                }
                /* カード上の判定済みタグ */
                .flashcard-card-status-tag {
                    display: inline-flex;
                    align-items: center;
                    gap: 3px;
                    padding: 1px 7px;
                    border-radius: 999px;
                    font-size: 10.5px;
                    font-weight: 700;
                    line-height: 1.4;
                }
                .flashcard-card-status-tag.is-known {
                    background-color: rgba(16, 185, 129, 0.20);
                    border: 1px solid rgba(52, 211, 153, 0.50);
                    color: #6ee7b7;
                }
                .flashcard-card-status-tag.is-again {
                    background-color: rgba(239, 68, 68, 0.20);
                    border: 1px solid rgba(248, 113, 113, 0.52);
                    color: #fca5a5;
                }
                /* 仕分けボタン（× 間違えた / ○ 覚えた） */
                .flashcard-judge-bar {
                    display: flex;
                    align-items: center;
                    gap: 10px;
                    margin-top: 10px;
                }
                .flashcard-judge-btn {
                    flex: 1 1 0;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 7px;
                    padding: 9px 12px;
                    border-radius: 10px;
                    font-size: clamp(12.5px, 3.4vw, 14px);
                    font-weight: 700;
                    cursor: pointer;
                    white-space: nowrap;
                    transition: transform 0.14s ease, background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
                }
                .flashcard-judge-btn:active {
                    transform: scale(0.96);
                }
                .flashcard-judge-btn.is-again {
                    background-color: rgba(239, 68, 68, 0.14);
                    border: 1px solid rgba(248, 113, 113, 0.44);
                    color: #fca5a5;
                }
                .flashcard-judge-btn.is-again.is-selected {
                    background-color: rgba(239, 68, 68, 0.28);
                    border-color: #f87171;
                    color: #fee2e2;
                    box-shadow: 0 0 12px rgba(239, 68, 68, 0.28);
                }
                .flashcard-judge-btn.is-known {
                    background-color: rgba(16, 185, 129, 0.16);
                    border: 1px solid rgba(52, 211, 153, 0.45);
                    color: #6ee7b7;
                }
                .flashcard-judge-btn.is-known.is-selected {
                    background-color: rgba(16, 185, 129, 0.30);
                    border-color: #34d399;
                    color: #d1fae5;
                    box-shadow: 0 0 12px rgba(16, 185, 129, 0.28);
                }
                @media (hover: hover) and (pointer: fine) {
                    .flashcard-judge-btn.is-again:hover {
                        background-color: rgba(239, 68, 68, 0.28);
                        border-color: #f87171;
                        color: #fee2e2;
                        box-shadow: 0 0 12px rgba(239, 68, 68, 0.28);
                    }
                    .flashcard-judge-btn.is-known:hover {
                        background-color: rgba(16, 185, 129, 0.30);
                        border-color: #34d399;
                        color: #d1fae5;
                        box-shadow: 0 0 12px rgba(16, 185, 129, 0.28);
                    }
                }
                /* 1周完了リザルト画面 */
                .flashcard-result-card {
                    position: relative;
                    overflow: hidden;
                    background:
                        radial-gradient(120% 80% at 50% 0%, rgba(56, 189, 248, 0.16) 0%, rgba(15, 23, 42, 0.96) 65%),
                        #1e293b;
                    border: 1px solid rgba(56, 189, 248, 0.42);
                    border-radius: 14px;
                    padding: clamp(18px, 4.8vw, 26px) clamp(14px, 4vw, 22px);
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 14px;
                    text-align: center;
                    box-sizing: border-box;
                }
                .flashcard-result-ring-wrap {
                    position: relative;
                    width: 112px;
                    height: 112px;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                }
                .flashcard-result-stats {
                    display: grid;
                    grid-template-columns: repeat(3, minmax(0, 1fr));
                    gap: 8px;
                    width: 100%;
                    max-width: 360px;
                }
                .flashcard-result-stat-item {
                    padding: 8px 6px;
                    border-radius: 10px;
                    background-color: rgba(15, 23, 42, 0.72);
                    border: 1px solid #334155;
                    display: flex;
                    flex-direction: column;
                    gap: 2px;
                }
                .flashcard-result-spark {
                    position: absolute;
                    border-radius: 9999px;
                    pointer-events: none;
                    will-change: transform, opacity;
                }
                /* リザルト画面内：折りたたみ式単語リスト（内部スクロール） */
                .flashcard-result-review-wrap {
                    width: 100%;
                    max-width: 420px;
                    margin-top: 2px;
                    border-radius: 10px;
                    border: 1px solid #334155;
                    background-color: rgba(15, 23, 42, 0.72);
                    box-sizing: border-box;
                    overflow: hidden;
                    text-align: left;
                }
                .flashcard-result-review-toggle {
                    width: 100%;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    padding: 10px 12px;
                    border: none;
                    background: transparent;
                    color: #e2e8f0;
                    font-size: clamp(12px, 3.2vw, 13px);
                    font-weight: 700;
                    cursor: pointer;
                    box-sizing: border-box;
                    transition: background-color 0.15s ease, color 0.15s ease;
                }
                @media (hover: hover) and (pointer: fine) {
                    .flashcard-result-review-toggle:hover {
                        background-color: rgba(56, 189, 248, 0.08);
                        color: #ffffff;
                    }
                }
                .flashcard-result-review-chevron {
                    font-size: 11px;
                    color: #38bdf8;
                    transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
                    flex-shrink: 0;
                }
                .flashcard-result-review-wrap.is-open .flashcard-result-review-chevron {
                    transform: rotate(180deg);
                }
                .flashcard-result-review-collapse {
                    display: grid;
                    grid-template-rows: 0fr;
                    opacity: 0;
                    transition:
                        grid-template-rows 0.28s cubic-bezier(0.22, 1, 0.36, 1),
                        opacity 0.22s ease;
                }
                .flashcard-result-review-wrap.is-open .flashcard-result-review-collapse {
                    grid-template-rows: 1fr;
                    opacity: 1;
                }
                .flashcard-result-review-collapse-inner {
                    overflow: hidden;
                    min-height: 0;
                }
                .flashcard-result-review-list {
                    max-height: clamp(160px, 28dvh, 220px);
                    overflow-y: auto;
                    overscroll-behavior: contain;
                    padding: 6px 8px 8px 8px;
                    border-top: 1px solid rgba(51, 65, 85, 0.85);
                    display: flex;
                    flex-direction: column;
                    gap: 6px;
                    box-sizing: border-box;
                    scrollbar-width: thin;
                    scrollbar-color: rgba(0, 180, 204, 0.5) rgba(15, 23, 42, 0.6);
                }
                .flashcard-result-review-list::-webkit-scrollbar {
                    width: 6px;
                }
                .flashcard-result-review-list::-webkit-scrollbar-track {
                    background: rgba(15, 23, 42, 0.6);
                    border-radius: 999px;
                    margin: 4px 0;
                }
                .flashcard-result-review-list::-webkit-scrollbar-thumb {
                    background: linear-gradient(180deg, rgba(0, 180, 204, 0.65) 0%, rgba(56, 189, 248, 0.45) 100%);
                    border-radius: 999px;
                }
                .flashcard-result-review-row {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    padding: 7px 9px;
                    border-radius: 8px;
                    background-color: rgba(30, 41, 59, 0.85);
                    border: 1px solid #334155;
                    box-sizing: border-box;
                }
                .flashcard-result-review-mark {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 22px;
                    height: 22px;
                    border-radius: 999px;
                    font-size: 11px;
                    font-weight: 800;
                    flex-shrink: 0;
                }
                .flashcard-result-review-mark.is-known {
                    background-color: rgba(16, 185, 129, 0.18);
                    border: 1px solid rgba(52, 211, 153, 0.48);
                    color: #6ee7b7;
                }
                .flashcard-result-review-mark.is-again {
                    background-color: rgba(239, 68, 68, 0.18);
                    border: 1px solid rgba(248, 113, 113, 0.50);
                    color: #fca5a5;
                }
                .flashcard-result-review-mark.is-unjudged {
                    background-color: rgba(148, 163, 184, 0.14);
                    border: 1px solid rgba(148, 163, 184, 0.35);
                    color: #94a3b8;
                }
            `;
            document.head.appendChild(styleEl);
        }

        // 1周完了時のリザルト画面
        if (isShowingResult) {
            toggleCardFlip = null;
            const shouldAnimateResult = !hasAnimatedCurrentResult;
            hasAnimatedCurrentResult = true;

            const totalCount = deck.length;
            const knownCount = deck.filter(
                c => cardResults.get(c.searchValue.toLowerCase()) === "known"
            ).length;
            const againCards = deck.filter(
                c => cardResults.get(c.searchValue.toLowerCase()) === "again"
            );
            const againCount = againCards.length;
            const accuracy = totalCount > 0 ? Math.round((knownCount / totalCount) * 100) : 0;

            const resultCard = document.createElement("div");
            resultCard.className = "flashcard-result-card";

            const heading = document.createElement("div");
            Object.assign(heading.style, {
                fontSize: "clamp(17px, 4.5vw, 20px)",
                fontWeight: "800",
                color: accuracy === 100 ? "#fde68a" : "#e0f2fe",
                display: "inline-flex",
                alignItems: "center",
                gap: "8px"
            });
            heading.innerHTML =
                accuracy === 100
                    ? `<i class="fa-solid fa-crown" style="color: #fbbf24;"></i><span>パーフェクト！全問習得</span>`
                    : `<i class="fa-solid fa-flag-checkered" style="color: #38bdf8;"></i><span>${isRetryRound ? "間違い復習" : "1周"}完了！</span>`;

            const ringWrap = document.createElement("div");
            ringWrap.className = "flashcard-result-ring-wrap";
            const radius = 44;
            const circumference = 2 * Math.PI * radius;
            const targetOffset = circumference * (1 - accuracy / 100);
            const ringColor = accuracy === 100 ? "#34d399" : accuracy >= 70 ? "#38bdf8" : "#fbbf24";

            ringWrap.innerHTML = `
                <svg width="112" height="112" viewBox="0 0 112 112" style="transform: rotate(-90deg);">
                    <circle cx="56" cy="56" r="${radius}" fill="none" stroke="rgba(51, 65, 85, 0.85)" stroke-width="8" />
                    <circle class="fc-res-ring-fg" cx="56" cy="56" r="${radius}" fill="none" stroke="${ringColor}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${circumference.toFixed(2)}" />
                </svg>
                <div style="position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;">
                    <span style="font-size: 24px; font-weight: 800; color: #ffffff; line-height: 1.1;">${accuracy}%</span>
                    <span style="font-size: 10.5px; font-weight: 700; color: #94a3b8; margin-top: 2px;">習得率</span>
                </div>
            `;

            const statsGrid = document.createElement("div");
            statsGrid.className = "flashcard-result-stats";
            statsGrid.innerHTML = `
                <div class="flashcard-result-stat-item">
                    <span style="font-size: 11px; color: #6ee7b7; font-weight: 700;">○ 覚えた</span>
                    <span style="font-size: 18px; color: #ffffff; font-weight: 800;">${knownCount}</span>
                </div>
                <div class="flashcard-result-stat-item">
                    <span style="font-size: 11px; color: #fca5a5; font-weight: 700;">× 間違えた</span>
                    <span style="font-size: 18px; color: #ffffff; font-weight: 800;">${againCount}</span>
                </div>
                <div class="flashcard-result-stat-item">
                    <span style="font-size: 11px; color: #7dd3fc; font-weight: 700;">出題数</span>
                    <span style="font-size: 18px; color: #ffffff; font-weight: 800;">${totalCount}</span>
                </div>
            `;

            const actionsWrap = document.createElement("div");
            Object.assign(actionsWrap.style, {
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                width: "100%",
                maxWidth: "420px",
                marginTop: "2px"
            });

            if (againCards.length > 0) {
                const retryBtn = document.createElement("button");
                retryBtn.type = "button";
                retryBtn.innerHTML = `<i class="fa-solid fa-rotate-right" style="margin-right: 6px;"></i>間違えた ${againCards.length} 問だけ再テスト`;
                Object.assign(retryBtn.style, {
                    width: "100%",
                    padding: "10px 14px",
                    borderRadius: "10px",
                    border: "1px solid rgba(251, 191, 36, 0.72)",
                    backgroundColor: "rgba(245, 158, 11, 0.24)",
                    color: "#fef3c7",
                    fontSize: "clamp(13px, 3.5vw, 14.5px)",
                    fontWeight: "700",
                    cursor: "pointer"
                });
                retryBtn.addEventListener("click", () => {
                    rebuildDeck(againCards, true);
                    renderCardView();
                });
                actionsWrap.appendChild(retryBtn);
            }

            const subBtnRow = document.createElement("div");
            Object.assign(subBtnRow.style, {
                display: "flex",
                flexWrap: "nowrap",
                gap: "6px",
                width: "100%"
            });

            const restartAllBtn = document.createElement("button");
            restartAllBtn.type = "button";
            restartAllBtn.textContent = "最初から";
            Object.assign(restartAllBtn.style, {
                flex: "1 1 0",
                minWidth: "0",
                padding: "9px clamp(6px, 1.8vw, 10px)",
                borderRadius: "10px",
                border: "1px solid #475569",
                backgroundColor: "#1e293b",
                color: "#f8fafc",
                fontSize: "clamp(11px, 3vw, 13px)",
                fontWeight: "600",
                whiteSpace: "nowrap",
                cursor: "pointer"
            });
            restartAllBtn.addEventListener("click", () => {
                rebuildDeck();
                renderCardView();
            });

            const shuffleRestartBtn = document.createElement("button");
            shuffleRestartBtn.type = "button";
            shuffleRestartBtn.textContent = "シャッフル再挑戦";
            Object.assign(shuffleRestartBtn.style, {
                flex: "1.35 1 0",
                minWidth: "0",
                padding: "9px clamp(6px, 1.8vw, 10px)",
                borderRadius: "10px",
                border: "1px solid rgba(56, 189, 248, 0.55)",
                backgroundColor: "rgba(0, 180, 204, 0.20)",
                color: "#7dd3fc",
                fontSize: "clamp(11px, 3vw, 13px)",
                fontWeight: "700",
                whiteSpace: "nowrap",
                cursor: "pointer"
            });
            shuffleRestartBtn.addEventListener("click", () => {
                rebuildDeck();
                for (let i = deck.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [deck[i], deck[j]] = [deck[j], deck[i]];
                }
                renderCardView();
            });

            const finishBtn = document.createElement("button");
            finishBtn.type = "button";
            finishBtn.textContent = "終了";
            Object.assign(finishBtn.style, {
                flex: "1 1 0",
                minWidth: "0",
                padding: "9px clamp(6px, 1.8vw, 10px)",
                borderRadius: "10px",
                border: "1px solid #475569",
                backgroundColor: "rgba(30, 41, 59, 0.75)",
                color: "#cbd5e1",
                fontSize: "clamp(11px, 3vw, 13px)",
                fontWeight: "600",
                whiteSpace: "nowrap",
                cursor: "pointer"
            });
            finishBtn.addEventListener("click", () => {
                closeModal(false);
            });

            subBtnRow.appendChild(restartAllBtn);
            subBtnRow.appendChild(shuffleRestartBtn);
            subBtnRow.appendChild(finishBtn);
            actionsWrap.appendChild(subBtnRow);

            // 折りたたみ式：今回の出題単語ミニリスト（☆ボタンで個別にお気に入り登録・解除）
            const reviewWrap = document.createElement("div");
            reviewWrap.className = `flashcard-result-review-wrap${isResultListExpanded ? " is-open" : ""}`;

            const reviewToggleBtn = document.createElement("button");
            reviewToggleBtn.type = "button";
            reviewToggleBtn.className = "flashcard-result-review-toggle";
            reviewToggleBtn.setAttribute("aria-expanded", String(isResultListExpanded));

            const toggleLeft = document.createElement("span");
            Object.assign(toggleLeft.style, {
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                minWidth: "0"
            });
            toggleLeft.innerHTML = `<i class="fa-solid fa-star" style="color: #fbbf24; font-size: 12px;"></i><span>今回の単語・☆お気に入り</span>`;

            const toggleRight = document.createElement("span");
            Object.assign(toggleRight.style, {
                display: "inline-flex",
                alignItems: "center",
                gap: "7px",
                flexShrink: "0"
            });

            const favCountSpan = document.createElement("span");
            Object.assign(favCountSpan.style, {
                fontSize: "11px",
                fontWeight: "700",
                color: "#fde68a",
                padding: "1px 7px",
                borderRadius: "999px",
                backgroundColor: "rgba(251, 191, 36, 0.14)",
                border: "1px solid rgba(251, 191, 36, 0.38)"
            });

            const syncFavCountBadge = (): void => {
                const favInDeckCount = deck.filter(c => isBookmarkedByEntry(c.searchValue, c.word)).length;
                favCountSpan.textContent = `★ ${favInDeckCount} / ${deck.length}`;
            };
            syncFavCountBadge();

            const chevronIcon = document.createElement("i");
            chevronIcon.className = "fa-solid fa-chevron-down flashcard-result-review-chevron";

            toggleRight.appendChild(favCountSpan);
            toggleRight.appendChild(chevronIcon);
            reviewToggleBtn.appendChild(toggleLeft);
            reviewToggleBtn.appendChild(toggleRight);

            const reviewCollapse = document.createElement("div");
            reviewCollapse.className = "flashcard-result-review-collapse";

            const reviewCollapseInner = document.createElement("div");
            reviewCollapseInner.className = "flashcard-result-review-collapse-inner";

            const reviewList = document.createElement("div");
            reviewList.className = "flashcard-result-review-list";

            deck.forEach(card => {
                const status = cardResults.get(card.searchValue.toLowerCase());
                const row = document.createElement("div");
                row.className = "flashcard-result-review-row";

                const mark = document.createElement("span");
                mark.className = `flashcard-result-review-mark ${
                    status === "known" ? "is-known" : status === "again" ? "is-again" : "is-unjudged"
                }`;
                mark.textContent = status === "known" ? "○" : status === "again" ? "×" : "−";

                const textCol = document.createElement("div");
                Object.assign(textCol.style, {
                    display: "flex",
                    flexDirection: "column",
                    flex: "1 1 auto",
                    minWidth: "0",
                    gap: "1px"
                });

                const wordEl = document.createElement("div");
                Object.assign(wordEl.style, {
                    fontSize: "clamp(13px, 3.5vw, 14px)",
                    fontWeight: "700",
                    color: "#f8fafc",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis"
                });
                wordEl.textContent = card.numStr ? `${card.numStr}. ${card.word}` : card.word;

                const meaningEl = document.createElement("div");
                Object.assign(meaningEl.style, {
                    fontSize: "clamp(11px, 2.9vw, 12px)",
                    color: "#94a3b8",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis"
                });
                meaningEl.textContent = card.meanings.join(" / ");

                textCol.appendChild(wordEl);
                textCol.appendChild(meaningEl);

                const starBtn = document.createElement("button");
                starBtn.type = "button";
                starBtn.className = "bookmark-row-star-btn";

                const syncRowStar = (): void => {
                    const fav = isBookmarkedByEntry(card.searchValue, card.word);
                    starBtn.classList.toggle("is-lit", fav);
                    starBtn.title = fav ? "お気に入り登録済み（クリックで解除）" : "お気に入りに登録";
                    starBtn.setAttribute("aria-label", fav ? "お気に入りから解除" : "お気に入りに登録");
                    starBtn.innerHTML = fav
                        ? `<i class="fa-solid fa-star"></i>`
                        : `<i class="fa-regular fa-star"></i>`;
                };
                syncRowStar();

                starBtn.addEventListener("click", (ev: MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    toggleBookmarkFromListItem(card.searchValue, card.word, card.numStr, currentDictData);
                    syncRowStar();
                    syncFavCountBadge();
                    starBtn.blur();
                });

                row.appendChild(mark);
                row.appendChild(textCol);
                row.appendChild(starBtn);
                reviewList.appendChild(row);
            });

            reviewCollapseInner.appendChild(reviewList);
            reviewCollapse.appendChild(reviewCollapseInner);

            reviewToggleBtn.addEventListener("click", (ev: MouseEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                isResultListExpanded = !isResultListExpanded;
                reviewWrap.classList.toggle("is-open", isResultListExpanded);
                reviewToggleBtn.setAttribute("aria-expanded", String(isResultListExpanded));
            });

            reviewWrap.appendChild(reviewToggleBtn);
            reviewWrap.appendChild(reviewCollapse);

            resultCard.appendChild(heading);
            resultCard.appendChild(ringWrap);
            resultCard.appendChild(statsGrid);
            resultCard.appendChild(actionsWrap);
            resultCard.appendChild(reviewWrap);
            bodyArea.appendChild(resultCard);

            // スコアリングの滑らかな伸長＆控えめな祝福パーティクル（同一リザルト表示中の再描画では再発火しない）
            const ringFg = ringWrap.querySelector<SVGCircleElement>(".fc-res-ring-fg");
            const particleNodes: HTMLElement[] = [];
            const particleAnims: Animation[] = [];
            let particleTimer: ReturnType<typeof setTimeout> | null = null;

            if (shouldAnimateResult && ringFg && typeof ringFg.animate === "function") {
                const ringAnim = ringFg.animate(
                    [
                        { strokeDashoffset: circumference },
                        { strokeDashoffset: targetOffset }
                    ],
                    {
                        duration: 720,
                        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                        fill: "forwards"
                    }
                );
                particleAnims.push(ringAnim);
            } else if (ringFg) {
                ringFg.setAttribute("stroke-dashoffset", targetOffset.toFixed(2));
            }

            if (shouldAnimateResult && typeof resultCard.animate === "function") {
                const sparkColors =
                    accuracy === 100
                        ? ["#fbbf24", "#fde68a", "#34d399", "#38bdf8", "#ffffff"]
                        : ["#38bdf8", "#7dd3fc", "#34d399", "#fde68a", "#ffffff"];
                const sparkCount = accuracy === 100 ? 22 : 16;

                for (let i = 0; i < sparkCount; i++) {
                    const angle = (Math.PI * 2 * i) / sparkCount + (i % 2 === 0 ? 0.1 : -0.1);
                    const dist = 58 + (i % 4) * 18;
                    const dx = Math.cos(angle) * dist;
                    const dy = Math.sin(angle) * dist;
                    const size = i % 3 === 0 ? 5 : 3.5;
                    const color = sparkColors[i % sparkColors.length];

                    const spark = document.createElement("span");
                    spark.className = "flashcard-result-spark";
                    spark.style.left = "50%";
                    spark.style.top = "106px";
                    spark.style.width = `${size}px`;
                    spark.style.height = `${size}px`;
                    spark.style.backgroundColor = color;
                    spark.style.boxShadow = `0 0 8px ${color}`;
                    resultCard.appendChild(spark);
                    particleNodes.push(spark);

                    const anim = spark.animate(
                        [
                            { transform: "translate3d(-50%, -50%, 0) scale(0.4)", opacity: 0.95 },
                            {
                                transform: `translate3d(calc(-50% + ${(dx * 0.78).toFixed(1)}px), calc(-50% + ${(dy * 0.78).toFixed(1)}px), 0) scale(1.05)`,
                                opacity: 0.9,
                                offset: 0.55
                            },
                            {
                                transform: `translate3d(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${(dy + 12).toFixed(1)}px), 0) scale(0.15)`,
                                opacity: 0
                            }
                        ],
                        {
                            duration: 720 + (i % 3) * 90,
                            delay: 60 + (i % 4) * 25,
                            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                            fill: "forwards"
                        }
                    );
                    particleAnims.push(anim);
                }

                particleTimer = setTimeout(() => {
                    particleTimer = null;
                    particleNodes.forEach(n => n.remove());
                    particleNodes.length = 0;
                }, 1150);
            }

            cancelResultParticles = () => {
                if (particleTimer) {
                    clearTimeout(particleTimer);
                    particleTimer = null;
                }
                particleAnims.forEach(a => a.cancel());
                particleNodes.forEach(n => n.remove());
            };

            return;
        }

        // ステータス行（習得・間違いカウント）＋極細プログレスバー
        const statusRow = document.createElement("div");
        statusRow.className = "flashcard-status-row";

        const statusSummaryEl = document.createElement("div");
        statusSummaryEl.className = "flashcard-status-summary";

        statusRow.appendChild(statusSummaryEl);
        bodyArea.appendChild(statusRow);

        const progressTrack = document.createElement("div");
        progressTrack.className = "flashcard-progress-track";
        const progressFill = document.createElement("div");
        progressFill.className = "flashcard-progress-fill";
        progressTrack.appendChild(progressFill);
        bodyArea.appendChild(progressTrack);

        const updateProgressUi = (): void => {
            const knownCount = deck.filter(
                c => cardResults.get(c.searchValue.toLowerCase()) === "known"
            ).length;
            const againCount = deck.filter(
                c => cardResults.get(c.searchValue.toLowerCase()) === "again"
            ).length;
            const pct = deck.length > 0 ? Math.min(100, Math.round(((currentCardIndex + 1) / deck.length) * 100)) : 0;
            progressFill.style.width = `${pct}%`;

            const retryTag = isRetryRound ? `<span class="flashcard-retry-badge">間違い復習</span>` : "";
            statusSummaryEl.innerHTML = `${retryTag}<span>${currentCardIndex + 1} / ${deck.length}</span><span style="color: #6ee7b7;">○ ${knownCount}</span><span style="color: #fca5a5;">× ${againCount}</span>`;
        };
        updateProgressUi();

        // カードが左右にスライドして出入りするステージ枠（要素外へはみ出たカードを隠す）
        const cardViewport = document.createElement("div");
        Object.assign(cardViewport.style, {
            width: "100%",
            height: "clamp(250px, 42dvh, 380px)",
            position: "relative",
            overflow: "hidden",
            borderRadius: "12px"
        });

        let lastSwipeEndTime = 0;

        // 指定したインデックスのカード要素一式を生成するヘルパー
        const buildCardElement = (
            cardIndex: number,
            initialFlipped: boolean
        ): {
            element: HTMLElement;
            flip: () => void;
        } => {
            const cardData = deck[cardIndex];
            const cardStatus = cardResults.get(cardData.searchValue.toLowerCase());

            const cardBox = document.createElement("div");
            cardBox.className = "flashcard-3d-scene";
            Object.assign(cardBox.style, {
                position: "absolute",
                inset: "0",
                width: "100%",
                height: "100%",
                boxSizing: "border-box",
                cursor: "pointer",
                userSelect: "none",
                willChange: "transform, opacity"
            });

            const cardFlipInner = document.createElement("div");
            cardFlipInner.className = `flashcard-3d-inner${initialFlipped ? " is-flipped" : ""}`;

            const createCardAudioBtn = (withLabel: boolean): HTMLButtonElement => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "flashcard-audio-btn";
                btn.title = "発音を再生";
                btn.setAttribute("aria-label", `${cardData.word} の発音を再生`);
                if (withLabel) {
                    Object.assign(btn.style, {
                        marginTop: "14px",
                        padding: "6px 14px",
                        fontSize: "12.5px",
                        fontWeight: "700"
                    });
                    btn.innerHTML = `<i class="fa-solid fa-volume-high"></i><span>発音</span>`;
                } else {
                    Object.assign(btn.style, {
                        width: "30px",
                        height: "30px",
                        padding: "0",
                        fontSize: "13px"
                    });
                    btn.innerHTML = `<i class="fa-solid fa-volume-high"></i>`;
                }
                btn.addEventListener("pointerdown", (ev: PointerEvent) => {
                    ev.stopPropagation();
                });
                btn.addEventListener("touchstart", (ev: TouchEvent) => {
                    ev.stopPropagation();
                }, { passive: true });
                btn.addEventListener("click", (ev: MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    void playWordAudio(cardData.word, cardData.partOfSpeech, btn);
                });
                return btn;
            };

            const createCardDictBtn = (isFront: boolean): HTMLButtonElement => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.textContent = "辞書ページへ";
                Object.assign(btn.style, {
                    marginTop: isFront ? "16px" : "8px",
                    padding: isFront ? "7px 16px" : "6px 14px",
                    fontSize: isFront ? "clamp(12px, 3.2vw, 13.5px)" : "clamp(11.5px, 3vw, 12.5px)",
                    fontWeight: "600",
                    lineHeight: "1.2",
                    whiteSpace: "nowrap",
                    flexShrink: "0",
                    backgroundColor: "rgba(0, 180, 204, 0.18)",
                    color: "#38bdf8",
                    border: "1px solid #00b4cc",
                    borderRadius: "8px",
                    cursor: "pointer",
                    transition: "background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease"
                });
                btn.addEventListener("pointerdown", (ev: PointerEvent) => {
                    ev.stopPropagation();
                });
                btn.addEventListener(
                    "touchstart",
                    (ev: TouchEvent) => {
                        ev.stopPropagation();
                    },
                    { passive: true }
                );
                btn.addEventListener("click", (ev: MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const openTargetDict = (): void => {
                        closeModal(false);
                        onSelectWord(cardData.searchValue);
                    };
                    if (isFlashcardTestInProgress()) {
                        openTestExitConfirmDialog("dict", openTargetDict);
                        return;
                    }
                    openTargetDict();
                });
                return btn;
            };

            const appendFaceBadges = (faceEl: HTMLElement, isBackFace: boolean): void => {
                const badge = document.createElement("div");
                Object.assign(badge.style, {
                    position: "absolute",
                    top: "10px",
                    left: "clamp(10px, 3vw, 16px)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    fontSize: "12px",
                    color: "#94a3b8"
                });

                const idxSpan = document.createElement("span");
                idxSpan.textContent = `${cardIndex + 1} / ${deck.length}`;
                badge.appendChild(idxSpan);

                if (cardStatus) {
                    const tag = document.createElement("span");
                    tag.className = `flashcard-card-status-tag ${cardStatus === "known" ? "is-known" : "is-again"}`;
                    tag.textContent = cardStatus === "known" ? "○ 覚えた" : "× 間違えた";
                    badge.appendChild(tag);
                }

                const flipGuide = document.createElement("div");
                Object.assign(flipGuide.style, {
                    position: "absolute",
                    top: "10px",
                    right: "clamp(10px, 3vw, 16px)",
                    fontSize: "12px",
                    color: isBackFace ? "#38bdf8" : "#64748b"
                });
                flipGuide.textContent = isBackFace ? "裏面（解答）" : "タップ / Spaceでめくる";

                faceEl.appendChild(badge);
                faceEl.appendChild(flipGuide);
            };

            // --- 1. 表面（Front Face）の構築 ---
            const frontFace = document.createElement("div");
            frontFace.className = "flashcard-3d-face flashcard-3d-face-front";
            frontFace.style.pointerEvents = initialFlipped ? "none" : "auto";
            appendFaceBadges(frontFace, false);

            const frontContentWrap = document.createElement("div");
            Object.assign(frontContentWrap.style, {
                width: "100%",
                height: "100%",
                minHeight: "0",
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                alignItems: "center",
                overflow: "auto"
            });

            let frontAudioBtn: HTMLButtonElement | null = null;
            if (cardDirection === "en-to-ja") {
                const wordTitle = document.createElement("div");
                Object.assign(wordTitle.style, {
                    fontSize: "clamp(26px, 6.5vw, 32px)",
                    fontWeight: "700",
                    color: "#ffffff",
                    letterSpacing: "0.03em"
                });
                wordTitle.textContent = cardData.word;
                frontContentWrap.appendChild(wordTitle);

                frontAudioBtn = createCardAudioBtn(true);
                frontContentWrap.appendChild(frontAudioBtn);
                frontContentWrap.appendChild(createCardDictBtn(true));
            } else {
                // ⑤ 日本語→英語のとき、カード表面は単語の意味のみを表示（下のヒント部分は削除）
                const meaningTitle = document.createElement("div");
                Object.assign(meaningTitle.style, {
                    fontSize: "clamp(20px, 5.2vw, 24px)",
                    fontWeight: "700",
                    color: "#38bdf8",
                    lineHeight: "1.5"
                });
                meaningTitle.textContent = cardData.meanings.join(" ・ ");
                frontContentWrap.appendChild(meaningTitle);
            }
            frontFace.appendChild(frontContentWrap);

            // --- 2. 裏面（Back Face）の構築 ---
            const backFace = document.createElement("div");
            backFace.className = "flashcard-3d-face flashcard-3d-face-back";
            backFace.style.pointerEvents = initialFlipped ? "auto" : "none";
            appendFaceBadges(backFace, true);

            const backContentWrap = document.createElement("div");
            Object.assign(backContentWrap.style, {
                width: "100%",
                height: "100%",
                minHeight: "0",
                display: "flex",
                flexDirection: "column",
                justifyContent: cardData.mlHtml ? "flex-start" : "center",
                alignItems: "center",
                overflow: "hidden"
            });

            const ansWordRow = document.createElement("div");
            Object.assign(ansWordRow.style, {
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                marginBottom: "4px",
                flexShrink: "0",
                maxWidth: "100%"
            });

            const ansWord = document.createElement("div");
            Object.assign(ansWord.style, {
                fontSize: "clamp(20px, 5.2vw, 24px)",
                fontWeight: "700",
                color: "#ffffff"
            });
            ansWord.textContent = cardData.numStr
                ? `${cardData.numStr}. ${cardData.word}`
                : cardData.word;

            const backAudioBtn = createCardAudioBtn(false);
            ansWordRow.appendChild(ansWord);
            ansWordRow.appendChild(backAudioBtn);

            const ansMeaning = document.createElement("div");
            Object.assign(ansMeaning.style, {
                fontSize: "clamp(15px, 4vw, 17px)",
                fontWeight: "700",
                color: "#fbbf24",
                marginBottom: cardData.mlHtml ? "8px" : "0",
                flexShrink: "0"
            });
            ansMeaning.textContent = cardData.meanings.join(" ・ ");

            backContentWrap.appendChild(ansWordRow);
            backContentWrap.appendChild(ansMeaning);

            let mlScrollBox: HTMLElement | null = null;

            // ④ 辞書ページの .ml 要素の内容（画像除く）をすべて表示し、固定カード内の残り領域でスクロール可能にする
            if (cardData.mlHtml) {
                mlScrollBox = document.createElement("div");
                mlScrollBox.className = "ml flashcard-ml-scroll";
                Object.assign(mlScrollBox.style, {
                    backgroundColor: "#ffffff",
                    color: "#000000",
                    padding: "clamp(10px, 2.6vw, 14px) clamp(12px, 3.2vw, 16px)",
                    borderRadius: "8px",
                    textAlign: "left",
                    flex: "1 1 auto",
                    minHeight: "0",
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                    touchAction: "pan-y",
                    boxSizing: "border-box",
                    width: "100%"
                });
                mlScrollBox.innerHTML = cardData.mlHtml;
                backContentWrap.appendChild(mlScrollBox);
            }
            backContentWrap.appendChild(createCardDictBtn(false));
            backFace.appendChild(backContentWrap);

            cardFlipInner.appendChild(frontFace);
            cardFlipInner.appendChild(backFace);
            cardBox.appendChild(cardFlipInner);

            let localFlipped = initialFlipped;
            const performFlip = (): void => {
                if (cancelSwipeHint) {
                    cancelSwipeHint(true);
                    cancelSwipeHint = null;
                }
                localFlipped = !localFlipped;
                isCardFlipped = localFlipped;
                cardFlipInner.classList.toggle("is-flipped", localFlipped);
                frontFace.style.pointerEvents = localFlipped ? "none" : "auto";
                backFace.style.pointerEvents = localFlipped ? "auto" : "none";
                if (!localFlipped) {
                    stopSharedAudio();
                }
            };

            let downX = 0;
            let downY = 0;
            let downScrollTop = 0;
            let isScrollbarClick = false;

            cardBox.addEventListener(
                "pointerdown",
                (e: PointerEvent) => {
                    downX = e.clientX;
                    downY = e.clientY;
                    downScrollTop = mlScrollBox ? mlScrollBox.scrollTop : 0;
                    isScrollbarClick = false;
                    if (localFlipped && mlScrollBox && mlScrollBox.contains(e.target as Node)) {
                        const rect = mlScrollBox.getBoundingClientRect();
                        if (e.clientX - rect.left > mlScrollBox.clientWidth) {
                            isScrollbarClick = true;
                        }
                    }
                },
                { passive: true }
            );

            cardBox.addEventListener("click", (e: MouseEvent) => {
                if (Date.now() - lastSwipeEndTime < 350) {
                    return;
                }
                const moveDist = Math.hypot(e.clientX - downX, e.clientY - downY);
                const scrolled =
                    localFlipped && mlScrollBox ? Math.abs(mlScrollBox.scrollTop - downScrollTop) > 2 : false;
                if (moveDist > 8 || scrolled || isScrollbarClick) {
                    return;
                }
                performFlip();
            });

            return { element: cardBox, flip: performFlip };
        };

        let activeCardObj = buildCardElement(currentCardIndex, isCardFlipped);
        toggleCardFlip = activeCardObj.flip;
        cardViewport.appendChild(activeCardObj.element);
        bodyArea.appendChild(cardViewport);

        let slideTimer: ReturnType<typeof setTimeout> | null = null;
        let outgoingCardEls: HTMLElement[] = [];
        let activeCardAnims: Animation[] = [];
        let syncJudgeButtonsUi: (() => void) | null = null;

        const clearPendingCardAnimations = (): void => {
            stopSharedAudio();
            if (cancelSwipeHint) {
                cancelSwipeHint(true);
                cancelSwipeHint = null;
            }
            if (slideTimer) {
                clearTimeout(slideTimer);
                slideTimer = null;
            }
            if (activeCardAnims.length > 0) {
                activeCardAnims.forEach(a => a.cancel());
                activeCardAnims = [];
            }
            if (outgoingCardEls.length > 0) {
                outgoingCardEls.forEach(el => el.remove());
                outgoingCardEls = [];
            }
            activeCardObj.element.style.transition = "";
            activeCardObj.element.style.transform = "";
            activeCardObj.element.style.opacity = "";
            activeCardObj.element.style.zIndex = "";
        };

        // prev / next 押下時およびスワイプ時に現在のカードを左右へスライドアウトさせ、新しいカードを反対側からスライドインさせる
        const slideToCard = (dir: "prev" | "next", startOffsetX = 0): void => {
            if (deck.length === 0) return;

            clearPendingCardAnimations();

            const nextIndex =
                dir === "next"
                    ? (currentCardIndex + 1) % deck.length
                    : (currentCardIndex - 1 + deck.length) % deck.length;

            currentCardIndex = nextIndex;
            isCardFlipped = false;

            const oldCardEl = activeCardObj.element;
            oldCardEl.style.pointerEvents = "none";
            outgoingCardEls = [oldCardEl];

            const newCardObj = buildCardElement(currentCardIndex, false);
            const newCardEl = newCardObj.element;
            activeCardObj = newCardObj;
            toggleCardFlip = newCardObj.flip;

            updateProgressUi();
            if (syncJudgeButtonsUi) syncJudgeButtonsUi();

            // next: 新カードは右(+108%)から登場し、旧カードは左(-108%)へ消える
            // prev: 新カードは左(-108%)から登場し、旧カードは右(+108%)へ消える
            const enterFromX = dir === "next" ? "108%" : "-108%";
            const exitToX = dir === "next" ? "-108%" : "108%";

            if (startOffsetX !== 0) {
                oldCardEl.style.transition = "none";
                oldCardEl.style.transform = `translate3d(${startOffsetX}px, 0, 0)`;
            }

            newCardEl.style.transition = "none";
            newCardEl.style.transform = `translate3d(${enterFromX}, 0, 0)`;
            cardViewport.appendChild(newCardEl);

            // 初期位置を確定させてからトランジションを開始
            void newCardEl.offsetWidth;

            const slideTransition = "transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)";
            oldCardEl.style.transition = slideTransition;
            newCardEl.style.transition = slideTransition;

            oldCardEl.style.transform = `translate3d(${exitToX}, 0, 0)`;
            newCardEl.style.transform = "translate3d(0, 0, 0)";

            slideTimer = setTimeout(() => {
                slideTimer = null;
                oldCardEl.remove();
                outgoingCardEls = [];
                newCardEl.style.transition = "";
                newCardEl.style.transform = "";
            }, 390);
        };

        // モバイルでの左右スワイプ操作（縦スクロールと競合しないよう方向をロック判定）
        let swipeStartX = 0;
        let swipeStartY = 0;
        let swipeStartTime = 0;
        let swipeCurrentDx = 0;
        let swipeAxis: "none" | "horizontal" | "vertical" = "none";
        let isTouchTracking = false;

        const resetSwipedCard = (): void => {
            const el = activeCardObj.element;
            el.style.transition = "transform 0.25s cubic-bezier(0.22, 1, 0.36, 1)";
            el.style.transform = "translate3d(0, 0, 0)";
            setTimeout(() => {
                if (activeCardObj.element === el && swipeAxis !== "horizontal") {
                    el.style.transition = "";
                    el.style.transform = "";
                }
            }, 260);
        };

        cardViewport.addEventListener(
            "touchstart",
            (e: TouchEvent) => {
                if (cancelSwipeHint) {
                    cancelSwipeHint(true);
                    cancelSwipeHint = null;
                }
                if (deck.length === 0 || e.touches.length !== 1) {
                    isTouchTracking = false;
                    return;
                }
                const touch = e.touches[0];
                swipeStartX = touch.clientX;
                swipeStartY = touch.clientY;
                swipeStartTime = Date.now();
                swipeCurrentDx = 0;
                swipeAxis = "none";
                isTouchTracking = true;
            },
            { passive: true }
        );

        cardViewport.addEventListener(
            "touchmove",
            (e: TouchEvent) => {
                if (!isTouchTracking || e.touches.length !== 1) return;
                const touch = e.touches[0];
                const dx = touch.clientX - swipeStartX;
                const dy = touch.clientY - swipeStartY;

                if (swipeAxis === "none") {
                    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
                        return;
                    }
                    if (Math.abs(dx) > Math.abs(dy) * 1.2) {
                        swipeAxis = "horizontal";
                        if (slideTimer) {
                            clearPendingCardAnimations();
                        }
                    } else {
                        swipeAxis = "vertical";
                        return;
                    }
                }

                if (swipeAxis === "horizontal") {
                    e.preventDefault();
                    swipeCurrentDx = dx;
                    activeCardObj.element.style.transition = "none";
                    activeCardObj.element.style.transform = `translate3d(${dx}px, 0, 0)`;
                }
            },
            { passive: false }
        );

        const finishSwipe = (cancelled: boolean): void => {
            if (!isTouchTracking) return;
            isTouchTracking = false;

            if (swipeAxis !== "horizontal") {
                swipeAxis = "none";
                return;
            }

            const dx = swipeCurrentDx;
            const elapsed = Date.now() - swipeStartTime;
            const viewportWidth = cardViewport.clientWidth || 320;
            const distanceThreshold = Math.min(80, Math.max(48, viewportWidth * 0.2));
            const isQuickFlick = elapsed < 280 && Math.abs(dx) >= 30;

            swipeAxis = "none";
            swipeCurrentDx = 0;
            lastSwipeEndTime = Date.now();

            if (!cancelled && (Math.abs(dx) >= distanceThreshold || isQuickFlick)) {
                if (dx < 0) {
                    slideToCard("next", dx);
                } else {
                    slideToCard("prev", dx);
                }
            } else {
                resetSwipedCard();
            }
        };

        cardViewport.addEventListener("touchend", () => {
            finishSwipe(false);
        });
        cardViewport.addEventListener("touchcancel", () => {
            finishSwipe(true);
        });

        // ② シャッフル押下時：カード束が扇状に展開・交差シャッフルされて回収され、新しい先頭カードが着地する演出
        triggerShuffleAnimation = (): void => {
            if (deck.length === 0) return;

            clearPendingCardAnimations();

            const oldCardEl = activeCardObj.element;
            oldCardEl.style.pointerEvents = "none";
            oldCardEl.style.zIndex = "2";

            const newCardObj = buildCardElement(currentCardIndex, false);
            const newCardEl = newCardObj.element;
            activeCardObj = newCardObj;
            toggleCardFlip = newCardObj.flip;

            updateProgressUi();
            if (syncJudgeButtonsUi) syncJudgeButtonsUi();

            if (typeof newCardEl.animate !== "function") {
                oldCardEl.remove();
                cardViewport.appendChild(newCardEl);
                return;
            }

            const vw = cardViewport.clientWidth || 320;
            const vh = cardViewport.clientHeight || 340;
            const fanCount = 7;
            const fanMid = (fanCount - 1) / 2;
            const fanCardWidth = Math.round(Math.min(vw * 0.54, 210));
            const fanCardHeight = Math.round(Math.min(vh * 0.70, 248));
            const fanSpreadX = Math.min(vw * 0.078, 32);
            const fanMaxAngle = 32;
            const TOTAL_DURATION = 780;

            outgoingCardEls = [oldCardEl];

            // 旧カードを中央のカード束サイズへ素早く畳んで退場させる
            const oldAnim = oldCardEl.animate(
                [
                    { transform: "translate3d(0, 0, 0) scale(1) rotateZ(0deg)", opacity: 1 },
                    { transform: "translate3d(0, 6px, 0) scale(0.66) rotateZ(-3deg)", opacity: 0 }
                ],
                {
                    duration: 180,
                    easing: "cubic-bezier(0.32, 0, 0.67, 0)",
                    fill: "forwards"
                }
            );
            activeCardAnims.push(oldAnim);

            // 7枚のカード束を扇状に広げて交差シャッフルし、中央へ一斉回収
            for (let i = 0; i < fanCount; i++) {
                const rel = i - fanMid;
                const absRel = Math.abs(rel);
                const openAngle = (rel / fanMid) * fanMaxAngle;
                const openX = rel * fanSpreadX;
                const openY = absRel * 5 - 8;

                // 展開後に左右のカード同士を交差させてリアルに混ぜる
                const swapRel = -rel * 0.82;
                const swapAngle = (swapRel / fanMid) * (fanMaxAngle * 0.88);
                const swapX = swapRel * fanSpreadX * 0.92;
                const swapY = (i % 2 === 0 ? -12 : 8) + absRel * 2;

                const dummy = document.createElement("div");
                dummy.className = "flashcard-fan-dummy";
                Object.assign(dummy.style, {
                    width: `${fanCardWidth}px`,
                    height: `${fanCardHeight}px`,
                    marginLeft: `${-Math.round(fanCardWidth / 2)}px`,
                    marginTop: `${-Math.round(fanCardHeight / 2)}px`,
                    transformOrigin: "50% 114%",
                    zIndex: String(10 + i),
                    opacity: "0"
                });

                const line1 = document.createElement("div");
                line1.className = "flashcard-fan-dummy-line is-accent";
                const line2 = document.createElement("div");
                line2.className = "flashcard-fan-dummy-line";
                dummy.appendChild(line1);
                dummy.appendChild(line2);

                cardViewport.appendChild(dummy);
                outgoingCardEls.push(dummy);

                const fanAnim = dummy.animate(
                    [
                        {
                            transform: "translate3d(0, 8px, 0) rotateZ(0deg) scale(0.92)",
                            opacity: 0
                        },
                        {
                            transform: "translate3d(0, 4px, 0) rotateZ(0deg) scale(0.96)",
                            opacity: 0.95,
                            offset: 0.12
                        },
                        {
                            transform: `translate3d(${openX.toFixed(1)}px, ${openY.toFixed(1)}px, 0) rotateZ(${openAngle.toFixed(1)}deg) scale(1)`,
                            opacity: 1,
                            offset: 0.36
                        },
                        {
                            transform: `translate3d(${swapX.toFixed(1)}px, ${swapY.toFixed(1)}px, 0) rotateZ(${swapAngle.toFixed(1)}deg) scale(0.98)`,
                            opacity: 1,
                            offset: 0.62
                        },
                        {
                            transform: "translate3d(0, 2px, 0) rotateZ(0deg) scale(0.94)",
                            opacity: 0.95,
                            offset: 0.80
                        },
                        {
                            transform: "translate3d(0, 0, 0) rotateZ(0deg) scale(1.04)",
                            opacity: 0
                        }
                    ],
                    {
                        duration: 620,
                        delay: 45 + absRel * 14,
                        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                        fill: "forwards"
                    }
                );
                activeCardAnims.push(fanAnim);
            }

            // 回収の終盤に新しい先頭カードが束からフルサイズへ立ち上がって着地
            newCardEl.style.zIndex = "30";
            newCardEl.style.opacity = "0";
            cardViewport.appendChild(newCardEl);

            const newAnim = newCardEl.animate(
                [
                    {
                        transform: "translate3d(0, 6px, 0) scale(0.74) rotateZ(-2.5deg)",
                        opacity: 0
                    },
                    {
                        transform: "translate3d(0, -3px, 0) scale(1.02) rotateZ(0.6deg)",
                        opacity: 1,
                        offset: 0.68
                    },
                    {
                        transform: "translate3d(0, 0, 0) scale(1) rotateZ(0deg)",
                        opacity: 1
                    }
                ],
                {
                    duration: 280,
                    delay: 500,
                    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
                    fill: "forwards"
                }
            );
            activeCardAnims.push(newAnim);

            slideTimer = setTimeout(() => {
                slideTimer = null;
                activeCardAnims.forEach(a => a.cancel());
                activeCardAnims = [];
                outgoingCardEls.forEach(el => el.remove());
                outgoingCardEls = [];
                newCardEl.style.transition = "";
                newCardEl.style.transform = "";
                newCardEl.style.opacity = "";
                newCardEl.style.zIndex = "";
            }, TOTAL_DURATION + 30);
        };

        // ① 最初のカードにのみ、少し間をあけて「スワイプ軌跡＆ハンド」のスライドヒントを1回表示
        if (currentCardIndex === 0 && !hasShownSwipeHint && !isCardFlipped && deck.length > 0) {
            const delayMs = swipeHintInitialDelay;
            swipeHintInitialDelay = 420;

            let hintStartTimer: ReturnType<typeof setTimeout> | null = null;
            let hintLayerEl: HTMLElement | null = null;
            let hintAnims: Animation[] = [];

            const stopSwipeHint = (markAsShown = true): void => {
                if (hintStartTimer) {
                    clearTimeout(hintStartTimer);
                    hintStartTimer = null;
                }
                if (hintAnims.length > 0) {
                    hintAnims.forEach(a => a.cancel());
                    hintAnims = [];
                }
                if (hintLayerEl) {
                    hintLayerEl.remove();
                    hintLayerEl = null;
                }
                if (markAsShown) {
                    hasShownSwipeHint = true;
                    markSwipeHintShown();
                }
            };

            cancelSwipeHint = stopSwipeHint;

            hintStartTimer = setTimeout(() => {
                hintStartTimer = null;
                if (
                    hasShownSwipeHint ||
                    currentCardIndex !== 0 ||
                    isCardFlipped ||
                    !cardViewport.isConnected ||
                    !activeCardObj.element.isConnected ||
                    typeof activeCardObj.element.animate !== "function"
                ) {
                    return;
                }

                hasShownSwipeHint = true;
                markSwipeHintShown();

                const layer = document.createElement("div");
                layer.className = "flashcard-swipe-hint-layer";
                layer.setAttribute("aria-hidden", "true");

                const stage = document.createElement("div");
                stage.className = "flashcard-swipe-stage";

                const handBadge = document.createElement("div");
                handBadge.className = "flashcard-swipe-hand";
                const handIcon = document.createElement("i");
                handIcon.className = "fa-regular fa-hand-pointer";
                handBadge.appendChild(handIcon);

                const hintPill = document.createElement("div");
                hintPill.className = "flashcard-swipe-hint-pill";
                hintPill.textContent = "← 左右にスワイプで切替 →";

                stage.appendChild(handBadge);
                layer.appendChild(stage);
                layer.appendChild(hintPill);
                cardViewport.appendChild(layer);
                hintLayerEl = layer;

                const SWIPE_MOTION_DURATION = 3800;
                const HINT_TOTAL_DURATION = 4600;

                const handAnim = handBadge.animate(
                    [
                        { transform: "translate3d(66px, 0, 0) scale(0.8)", opacity: 0 },
                        { transform: "translate3d(66px, 0, 0) scale(1)", opacity: 1, offset: 0.10 },
                        { transform: "translate3d(-66px, 0, 0) scale(1)", opacity: 1, offset: 0.44 },
                        { transform: "translate3d(-66px, 0, 0) scale(1)", opacity: 1, offset: 0.54 },
                        { transform: "translate3d(66px, 0, 0) scale(1)", opacity: 1, offset: 0.88 },
                        { transform: "translate3d(66px, 0, 0) scale(0.88)", opacity: 0 }
                    ],
                    {
                        duration: SWIPE_MOTION_DURATION,
                        easing: "ease-in-out",
                        fill: "forwards"
                    }
                );
                hintAnims.push(handAnim);

                const pillAnim = hintPill.animate(
                    [
                        { transform: "translate3d(0, 6px, 0)", opacity: 0 },
                        { transform: "translate3d(0, 0, 0)", opacity: 1, offset: 0.08 },
                        { transform: "translate3d(0, 0, 0)", opacity: 1, offset: 0.86 },
                        { transform: "translate3d(0, -4px, 0)", opacity: 0 }
                    ],
                    { duration: HINT_TOTAL_DURATION, easing: "ease-out", fill: "forwards" }
                );
                hintAnims.push(pillAnim);

                pillAnim.onfinish = () => {
                    if (cancelSwipeHint === stopSwipeHint) {
                        cancelSwipeHint = null;
                    }
                    stopSwipeHint(true);
                };
            }, delayMs);
        }

        // 仕分けボタン（× 間違えた / ○ 覚えた）
        const judgeBar = document.createElement("div");
        judgeBar.className = "flashcard-judge-bar";

        const againBtn = document.createElement("button");
        againBtn.type = "button";
        againBtn.className = "flashcard-judge-btn is-again";
        againBtn.innerHTML = `<i class="fa-solid fa-circle-xmark"></i><span>間違えた</span>`;

        const knownBtn = document.createElement("button");
        knownBtn.type = "button";
        knownBtn.className = "flashcard-judge-btn is-known";
        knownBtn.innerHTML = `<i class="fa-solid fa-circle-check"></i><span>覚えた</span>`;

        syncJudgeButtonsUi = (): void => {
            const cur = deck[currentCardIndex];
            const status = cur ? cardResults.get(cur.searchValue.toLowerCase()) : undefined;
            againBtn.classList.toggle("is-selected", status === "again");
            knownBtn.classList.toggle("is-selected", status === "known");
        };
        syncJudgeButtonsUi();

        const judgeCurrentCard = (status: "known" | "again"): void => {
            const cur = deck[currentCardIndex];
            if (!cur) return;
            cardResults.set(cur.searchValue.toLowerCase(), status);
            setWeakWordState(cur.searchValue, status === "again", cur.word, cur.numStr);
            updateProgressUi();
            if (syncJudgeButtonsUi) syncJudgeButtonsUi();

            if (currentCardIndex >= deck.length - 1) {
                clearPendingCardAnimations();
                suspendedFlashcardSession = null;
                isShowingResult = true;
                hasAnimatedCurrentResult = false;
                isResultListExpanded = false;
                renderCardView();
            } else {
                slideToCard("next");
            }
        };

        againBtn.addEventListener("click", () => {
            againBtn.blur();
            judgeCurrentCard("again");
        });
        knownBtn.addEventListener("click", () => {
            knownBtn.blur();
            judgeCurrentCard("known");
        });

        judgeBar.appendChild(againBtn);
        judgeBar.appendChild(knownBtn);
        bodyArea.appendChild(judgeBar);
    };

    const handleModalKeydown = (e: KeyboardEvent): void => {
        const testExitConfirmEl = document.getElementById("bookmark-test-exit-confirm-overlay");
        if (e.key === "Escape") {
            e.preventDefault();
            if (testExitConfirmEl) {
                testExitConfirmEl.remove();
                return;
            }
            requestCloseModal();
            return;
        }
        if (testExitConfirmEl) return;
        if (activeTab !== "card" || deck.length === 0 || isShowingResult || isShowingResumePrompt) return;

        if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            if (toggleCardFlip) {
                toggleCardFlip();
            } else {
                isCardFlipped = !isCardFlipped;
                renderCardView();
            }
        }
    };

    window.addEventListener("keydown", handleModalKeydown);

    const switchToListTab = (): void => {
        stopSharedAudio();
        if (cancelModalWarp) {
            cancelModalWarp();
            cancelModalWarp = null;
        }
        if (cancelSwipeHint) {
            cancelSwipeHint(false);
            cancelSwipeHint = null;
        }
        activeTab = "list";
        syncMainTabSlider(true);
        renderListView();
    };

    listTabBtn.addEventListener("click", () => {
        if (activeTab === "list") return;
        if (isFlashcardTestInProgress()) {
            openTestExitConfirmDialog("list", switchToListTab);
            return;
        }
        switchToListTab();
    });
    cardTabBtn.addEventListener("click", () => {
        if (activeTab === "card") return;
        stopSharedAudio();
        if (cancelModalWarp) {
            cancelModalWarp();
            cancelModalWarp = null;
        }
        if (cancelSwipeHint) {
            cancelSwipeHint(false);
            cancelSwipeHint = null;
        }
        swipeHintInitialDelay = 420;
        activeTab = "card";
        syncMainTabSlider(true);
        if (suspendedFlashcardSession) {
            isShowingResumePrompt = true;
            isShowingResult = false;
            renderCardView();
        } else {
            isShowingResumePrompt = false;
            rebuildDeck();
            renderCardView();
        }
    });

    overlay.__refreshModal = () => {
        if (isClosingModal) return;
        if (activeTab === "list") {
            if (bookmarks.length === 0 && weakWords.length > 0) {
                listFilterType = "weak";
            }
            renderListView();
        } else if (
            activeTab === "card" &&
            !isFlashcardTestInProgress() &&
            !isShowingResult &&
            !isShowingResumePrompt
        ) {
            rebuildDeck();
            renderCardView();
        }
    };

    if (initialTab === "card") {
        if (suspendedFlashcardSession) {
            isShowingResumePrompt = true;
            isShowingResult = false;
            renderCardView();
        } else {
            isShowingResumePrompt = false;
            rebuildDeck();
            renderCardView();
        }
    } else {
        renderListView();
    }
    syncMainTabSlider(false);
    requestAnimationFrame(() => syncMainTabSlider(false));

    // 単語帳（「★ 保存一覧」）を開いた場合：スローのエレガント・カスケード（シート浮上＆カード連鎖表示）
    if (initialTab === "list" && typeof panelWrap.animate === "function") {
        overlay.classList.add("is-cascade-entering");

        const cascadeAnims: Animation[] = [];
        let glowTimer: ReturnType<typeof setTimeout> | null = null;

        const panelAnim = panelWrap.animate(
            [
                {
                    transform: "translate3d(0, 48px, 0) scale(0.955)",
                    opacity: 0,
                    filter: "blur(4px)"
                },
                {
                    transform: "translate3d(0, -2px, 0) scale(1.004)",
                    opacity: 1,
                    filter: "blur(0px)",
                    offset: 0.72
                },
                {
                    transform: "translate3d(0, 0, 0) scale(1)",
                    opacity: 1,
                    filter: "blur(0px)"
                }
            ],
            {
                duration: 920,
                easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                fill: "backwards"
            }
        );
        cascadeAnims.push(panelAnim);

        const cascadeTargets: HTMLElement[] = [];
        const bodyChildren = Array.from(bodyArea.children) as HTMLElement[];

        if (bookmarks.length === 0 && weakWords.length === 0) {
            bodyChildren.forEach(el => cascadeTargets.push(el));
        } else if (bodyChildren.length > 0) {
            const listContainer = bodyChildren[bodyChildren.length - 1];
            bodyChildren.slice(0, -1).forEach(el => {
                if (el.style.display !== "none") {
                    cascadeTargets.push(el);
                }
            });
            const rowEls = (Array.from(listContainer.children) as HTMLElement[]).slice(0, 12);
            rowEls.forEach(row => cascadeTargets.push(row));
        }

        let lastCascadeAnim: Animation = panelAnim;
        cascadeTargets.forEach((el, idx) => {
            const itemAnim = el.animate(
                [
                    {
                        transform: "translate3d(0, 22px, 0) scale(0.975)",
                        opacity: 0
                    },
                    {
                        transform: "translate3d(0, 0, 0) scale(1)",
                        opacity: 1
                    }
                ],
                {
                    duration: 680,
                    delay: 160 + idx * 85,
                    easing: "cubic-bezier(0.16, 1, 0.3, 1)",
                    fill: "backwards"
                }
            );
            cascadeAnims.push(itemAnim);
            lastCascadeAnim = itemAnim;
        });

        const cleanupCascadeStyles = (): void => {
            if (glowTimer) {
                clearTimeout(glowTimer);
                glowTimer = null;
            }
            cascadeAnims.forEach(a => a.cancel());
            overlay.classList.remove("is-cascade-entering");
            if (panel.isConnected) {
                panel.style.transition = "";
                panel.style.borderColor = "#334155";
                panel.style.boxShadow = "0 20px 40px rgba(0, 0, 0, 0.6)";
            }
        };

        cancelModalWarp = cleanupCascadeStyles;

        panelAnim.onfinish = () => {
            overlay.classList.remove("is-cascade-entering");
            if (!panel.isConnected) return;
            panel.style.transition = "box-shadow 0.52s ease, border-color 0.52s ease";
            panel.style.borderColor = "rgba(56, 189, 248, 0.72)";
            panel.style.boxShadow =
                "0 0 0 1px rgba(56, 189, 248, 0.32), 0 0 24px rgba(56, 189, 248, 0.22), 0 20px 40px rgba(0, 0, 0, 0.6)";
            void panel.offsetWidth;
            glowTimer = setTimeout(() => {
                glowTimer = null;
                if (!panel.isConnected) return;
                panel.style.borderColor = "#334155";
                panel.style.boxShadow = "0 20px 40px rgba(0, 0, 0, 0.6)";
                glowTimer = setTimeout(() => {
                    glowTimer = null;
                    if (panel.isConnected) {
                        panel.style.transition = "";
                    }
                }, 540);
            }, 60);
        };

        lastCascadeAnim.onfinish = () => {
            if (cancelModalWarp === cleanupCascadeStyles) {
                cancelModalWarp = null;
            }
        };
    }

    // テストボタン等から開いた場合：ボタンから飛び出した3Dカードがそのまま裏返ってテストブロックへ広がる
    if (initialTab === "card" && originEl && typeof panelWrap.animate === "function") {
        const originRect = originEl.getBoundingClientRect();
        const wrapRect = panelWrap.getBoundingClientRect();

        if (wrapRect.width > 0 && wrapRect.height > 0 && originRect.width > 0 && originRect.height > 0) {
            const startCx = originRect.left + originRect.width / 2;
            const startCy = originRect.top + originRect.height / 2;
            const endCx = wrapRect.left + wrapRect.width / 2;
            const endCy = wrapRect.top + wrapRect.height / 2;
            const dx = startCx - endCx;
            const dy = startCy - endCy;
            const minDim = Math.max(1, Math.min(wrapRect.width, wrapRect.height));
            const startScale = Math.max(0.07, Math.min(0.12, 44 / minDim));
            const dirSign = startCx > endCx ? 1 : -1;

            overlay.classList.add("is-warp-entering");
            overlay.style.perspective = "1400px";
            overlay.style.setProperty("-webkit-perspective", "1400px");

            panelWrap.style.transformStyle = "preserve-3d";
            panelWrap.style.setProperty("-webkit-transform-style", "preserve-3d");
            panelWrap.style.willChange = "transform, opacity";

            panel.style.transform = "rotateY(0deg) translateZ(1px)";
            panel.style.setProperty("-webkit-transform", "rotateY(0deg) translateZ(1px)");
            panel.style.backfaceVisibility = "hidden";
            panel.style.setProperty("-webkit-backface-visibility", "hidden");

            const warpCardFace = document.createElement("div");
            warpCardFace.className = "bookmark-warp-card-face";
            warpCardFace.style.transform = "rotateY(180deg) translateZ(1px)";
            warpCardFace.style.setProperty("-webkit-transform", "rotateY(180deg) translateZ(1px)");
            warpCardFace.style.backfaceVisibility = "hidden";
            warpCardFace.style.setProperty("-webkit-backface-visibility", "hidden");

            const warpIcon = document.createElement("i");
            warpIcon.className = initialTab === "card" ? "fa-solid fa-clone" : "fa-solid fa-bookmark";
            warpCardFace.appendChild(warpIcon);
            panelWrap.appendChild(warpCardFace);

            // 飛行軌跡にうっすら残るカード残像
            const trailEl = document.createElement("div");
            trailEl.className = "bookmark-warp-trail";
            Object.assign(trailEl.style, {
                left: `${wrapRect.left - overlay.getBoundingClientRect().left}px`,
                top: `${wrapRect.top - overlay.getBoundingClientRect().top}px`,
                width: `${wrapRect.width}px`,
                height: `${wrapRect.height}px`
            });
            overlay.insertBefore(trailEl, panelWrap);

            const WARP_DURATION = 620;
            const steps = 24;
            const warpKeyframes: Keyframe[] = [];
            const trailKeyframes: Keyframe[] = [];

            for (let i = 0; i <= steps; i++) {
                const t = i / steps;
                const pPos = 1 - Math.pow(1 - t, 3.2);
                const pRot = 0.5 * (1 - Math.cos(Math.PI * Math.pow(t, 0.82)));
                const arcLift = Math.sin(Math.PI * t) * 26;
                const zPop = Math.sin(Math.PI * t) * 70;
                const overshoot = t > 0.65 ? Math.sin(((t - 0.65) / 0.35) * Math.PI) * 0.018 : 0;

                const curX = dx * (1 - pPos);
                const curY = dy * (1 - pPos) - arcLift;
                const curScale = startScale + (1 - startScale) * pPos + overshoot;
                const rotY = 180 * (1 - pRot);
                const rotX = 16 * Math.sin(Math.PI * t);
                const rotZ = 14 * dirSign * (1 - pRot);
                const opacity = t < 0.08 ? 0.35 + (t / 0.08) * 0.65 : 1;

                warpKeyframes.push({
                    transform: `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, ${zPop.toFixed(2)}px) rotateY(${rotY.toFixed(2)}deg) rotateX(${rotX.toFixed(2)}deg) rotateZ(${rotZ.toFixed(2)}deg) scale(${curScale.toFixed(4)})`,
                    opacity
                });

                const trailOpacity = t < 0.15 ? (t / 0.15) * 0.5 : Math.max(0, 0.5 * (1 - (t - 0.15) / 0.55));
                trailKeyframes.push({
                    transform: `translate3d(${curX.toFixed(2)}px, ${curY.toFixed(2)}px, ${(zPop - 24).toFixed(2)}px) rotateY(${rotY.toFixed(2)}deg) rotateX(${rotX.toFixed(2)}deg) rotateZ(${rotZ.toFixed(2)}deg) scale(${(curScale * 0.94).toFixed(4)})`,
                    opacity: trailOpacity
                });
            }

            const warpAnim = panelWrap.animate(warpKeyframes, {
                duration: WARP_DURATION,
                easing: "linear",
                fill: "forwards"
            });

            const trailAnim = trailEl.animate(trailKeyframes, {
                duration: WARP_DURATION * 0.72,
                delay: 35,
                easing: "linear",
                fill: "forwards"
            });

            let glowTimer: ReturnType<typeof setTimeout> | null = null;

            const cleanupWarpStyles = (withGlow: boolean): void => {
                if (glowTimer) {
                    clearTimeout(glowTimer);
                    glowTimer = null;
                }
                warpAnim.cancel();
                trailAnim.cancel();
                warpCardFace.remove();
                trailEl.remove();

                overlay.classList.remove("is-warp-entering");
                overlay.style.perspective = "";
                overlay.style.removeProperty("-webkit-perspective");

                panelWrap.style.transformStyle = "";
                panelWrap.style.removeProperty("-webkit-transform-style");
                panelWrap.style.willChange = "";

                panel.style.transform = "";
                panel.style.removeProperty("-webkit-transform");
                panel.style.backfaceVisibility = "";
                panel.style.removeProperty("-webkit-backface-visibility");

                if (withGlow && panel.isConnected) {
                    panel.style.transition = "box-shadow 0.36s ease, border-color 0.36s ease";
                    panel.style.borderColor = "#38bdf8";
                    panel.style.boxShadow =
                        "0 0 0 1px rgba(56, 189, 248, 0.55), 0 0 28px rgba(56, 189, 248, 0.32), 0 20px 40px rgba(0, 0, 0, 0.6)";
                    void panel.offsetWidth;
                    glowTimer = setTimeout(() => {
                        glowTimer = null;
                        if (!panel.isConnected) return;
                        panel.style.borderColor = "#334155";
                        panel.style.boxShadow = "0 20px 40px rgba(0, 0, 0, 0.6)";
                        glowTimer = setTimeout(() => {
                            glowTimer = null;
                            if (panel.isConnected) {
                                panel.style.transition = "";
                            }
                        }, 380);
                    }, 40);
                }
            };

            cancelModalWarp = () => {
                cleanupWarpStyles(false);
            };

            warpAnim.onfinish = () => {
                cancelModalWarp = null;
                cleanupWarpStyles(true);
            };
        }
    }
}