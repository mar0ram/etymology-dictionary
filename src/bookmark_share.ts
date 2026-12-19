import { DictionaryData } from "./types.js";
import { renderQrCodeToCanvas } from "./qrcode.js";
import {
    WeakWordItem,
    getBookmarks,
    getWeakWords,
    isBookmarkedByEntry,
    isWeakEntry,
    prependBookmarks,
    prependWeakWords,
    resolveBookmarkItemFromValue
} from "./bookmark_store.js";

const BOOKMARK_HASH_PREFIX = "#bm=";
const WEAK_HASH_PREFIX = "#wk=";

interface BookmarkSharePayload {
    bookmarkValues: string[];
    weakValues: string[];
}

export function buildBookmarkShareUrl(): string {
    const baseUrl = window.location.href.split("#")[0];
    const encodedBookmarks = getBookmarks()
        .map(b => b.searchValue.trim())
        .filter(Boolean)
        .map(v => encodeURIComponent(v))
        .join(",");
    const encodedWeak = getWeakWords()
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

export async function copyTextToClipboard(text: string): Promise<boolean> {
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

export function showBookmarkToast(message: string): void {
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

export function openBookmarkQrDialog(): void {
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
        const currentBookmarks = getBookmarks();
        const currentWeakWords = getWeakWords();
        qrFrame.appendChild(canvas);
        box.appendChild(qrFrame);
        if (currentBookmarks.length > 0 && currentWeakWords.length > 0) {
            descText.innerHTML = `保存単語 <span style="color: #38bdf8; font-weight: 700;">${currentBookmarks.length}</span> 件・間違い記録 <span style="color: #fca5a5; font-weight: 700;">${currentWeakWords.length}</span> 件をまとめたQRコードです。<br>スマホやタブレットのカメラで読み取ると、単語帳と間違い記録を復元できます。`;
        } else if (currentWeakWords.length > 0) {
            descText.innerHTML = `間違い記録 <span style="color: #fca5a5; font-weight: 700;">${currentWeakWords.length}</span> 件をまとめたQRコードです。<br>スマホやタブレットのカメラで読み取ると、間違い記録を復元できます。`;
        } else {
            descText.innerHTML = `保存中の <span style="color: #38bdf8; font-weight: 700;">${currentBookmarks.length}</span> 件をまとめたQRコードです。<br>スマホやタブレットのカメラで読み取ると単語帳を復元できます。`;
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

function openBookmarkUrlImportDialog(
    payload: BookmarkSharePayload,
    data: DictionaryData,
    onImported?: () => void
): void {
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
                prependBookmarks(newBookmarkItems);
            }
            if (newWeakItems.length > 0) {
                prependWeakWords(newWeakItems);
            }
            if (onImported) {
                onImported();
            }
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

export function checkBookmarkUrlImport(
    getData: () => DictionaryData,
    onImported?: () => void
): void {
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
            openBookmarkUrlImportDialog(payload, data, onImported);
            return;
        }
        attempts++;
        setTimeout(tryOpen, 200);
    };

    tryOpen();
}