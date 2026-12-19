import { DictionaryData, DictionaryEntry } from "./types.js";
import { FlashcardData } from "./flashcard_data.js";

export interface BookmarkItem {
    searchValue: string;
    word: string;
    numStr: string;
    savedAt: number;
}

export interface WeakWordItem {
    searchValue: string;
    word: string;
    numStr: string;
    markedAt: number;
}

export interface SuspendedFlashcardSession {
    source: "bookmarks" | "recent" | "related" | "weak";
    sourceLabel: string;
    direction: "en-to-ja" | "ja-to-en";
    isRetryRound: boolean;
    deck: FlashcardData[];
    currentCardIndex: number;
    results: [string, "known" | "again"][];
}

const BOOKMARK_STORAGE_KEY = "word_bookmarks_v1";
const WEAK_WORDS_STORAGE_KEY = "word_weak_marks_v1";
const SWIPE_HINT_SHOWN_STORAGE_KEY = "flashcard_swipe_hint_shown_v1";

let swipeHintShownInMemory = false;
let isStorageNoticeDismissed = false;
let bookmarks: BookmarkItem[] = [];
let weakWords: WeakWordItem[] = [];
let suspendedFlashcardSession: SuspendedFlashcardSession | null = null;

type BookmarkChangeListener = (syncPageButtons: boolean) => void;
const bookmarkChangeListeners = new Set<BookmarkChangeListener>();

export function onBookmarksChange(listener: BookmarkChangeListener): () => void {
    bookmarkChangeListeners.add(listener);
    return () => {
        bookmarkChangeListeners.delete(listener);
    };
}

function notifyBookmarksChange(syncPageButtons: boolean): void {
    bookmarkChangeListeners.forEach(listener => listener(syncPageButtons));
}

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

function saveWeakWordsToStorage(): void {
    try {
        localStorage.setItem(WEAK_WORDS_STORAGE_KEY, JSON.stringify(weakWords));
    } catch {
        // ストレージ上限時はメモリ上のみ保持
    }
}

function saveBookmarksToStorage(): void {
    try {
        localStorage.setItem(BOOKMARK_STORAGE_KEY, JSON.stringify(bookmarks));
    } catch {
        // ストレージ上限時はメモリ上のみ保持
    }
}

export function getBookmarks(): readonly BookmarkItem[] {
    return bookmarks;
}

export function getWeakWords(): readonly WeakWordItem[] {
    return weakWords;
}

export function getSuspendedFlashcardSession(): SuspendedFlashcardSession | null {
    return suspendedFlashcardSession;
}

export function setSuspendedFlashcardSession(
    session: SuspendedFlashcardSession | null
): void {
    suspendedFlashcardSession = session;
}

export function getStorageNoticeDismissed(): boolean {
    return isStorageNoticeDismissed;
}

export function setStorageNoticeDismissed(dismissed: boolean): void {
    isStorageNoticeDismissed = dismissed;
}

export function isWeakEntry(searchValue: string, word = ""): boolean {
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

export function setWeakWordState(
    searchValue: string,
    isWeak: boolean,
    word = "",
    numStr = ""
): void {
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

export function clearAllWeakWords(): void {
    if (weakWords.length === 0) return;
    weakWords = [];
    saveWeakWordsToStorage();
}

export function prependWeakWords(items: WeakWordItem[]): void {
    if (items.length === 0) return;
    weakWords = [...items, ...weakWords];
    saveWeakWordsToStorage();
}

// Safari / iOS・iPadOSブラウザなど、7日間未利用でlocalStorageが自動消去される環境かを判定
// （ホーム画面に追加したスタンドアロン／PWA起動時は対象外のため除外）
export function isAutoClearingStorageBrowser(): boolean {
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

export function hasShownSwipeHintEver(): boolean {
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

export function markSwipeHintShown(): void {
    swipeHintShownInMemory = true;
    try {
        localStorage.setItem(SWIPE_HINT_SHOWN_STORAGE_KEY, "1");
    } catch {
        // ストレージ上限・利用不可時はメモリ上のみ保持
    }
}

export function resolveBookmarkItemFromValue(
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

export function isBookmarked(searchValue: string): boolean {
    const target = searchValue.trim().toLowerCase();
    return bookmarks.some(b => b.searchValue.trim().toLowerCase() === target);
}

export function isBookmarkedByEntry(searchValue: string, word = ""): boolean {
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
    notifyBookmarksChange(false);
    return added;
}

export function toggleBookmarkFromListItem(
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
    notifyBookmarksChange(true);
    return added;
}

export function removeBookmarkByValue(searchValue: string): void {
    const target = searchValue.trim().toLowerCase();
    bookmarks = bookmarks.filter(b => b.searchValue.trim().toLowerCase() !== target);
    saveBookmarksToStorage();
    notifyBookmarksChange(true);
}

export function clearAllBookmarks(): void {
    if (bookmarks.length === 0) return;
    bookmarks = [];
    saveBookmarksToStorage();
    notifyBookmarksChange(true);
}

export function prependBookmarks(items: BookmarkItem[]): void {
    if (items.length === 0) return;
    bookmarks = [...items, ...bookmarks];
    saveBookmarksToStorage();
    notifyBookmarksChange(true);
}

export function restoreBookmarkSavedAt(searchValue: string, savedAt: number): void {
    const target = searchValue.trim().toLowerCase();
    const found = bookmarks.find(b => b.searchValue.trim().toLowerCase() === target);
    if (!found) return;
    found.savedAt = savedAt;
    saveBookmarksToStorage();
}