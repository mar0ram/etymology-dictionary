import { DictionaryData } from "./types.js";
import { buildFlashcardData } from "./flashcard_data.js";
import {
    BookmarkItem,
    clearAllBookmarks,
    clearAllWeakWords,
    getBookmarks,
    getStorageNoticeDismissed,
    getWeakWords,
    isAutoClearingStorageBrowser,
    isBookmarkedByEntry,
    isWeakEntry,
    removeBookmarkByValue,
    resolveBookmarkItemFromValue,
    restoreBookmarkSavedAt,
    setStorageNoticeDismissed,
    setWeakWordState,
    toggleBookmarkFromListItem
} from "./bookmark_store.js";
import {
    buildBookmarkShareUrl,
    copyTextToClipboard,
    openBookmarkQrDialog,
    showBookmarkToast
} from "./bookmark_share.js";

export interface BookmarkListViewOptions {
    overlay: HTMLElement;
    bodyArea: HTMLElement;
    getData: () => DictionaryData;
    onSelectWord: (searchValue: string) => void;
    onCloseModal: () => void;
    onBeforeRender?: () => void;
}

export interface BookmarkListViewController {
    render: () => void;
    refresh: () => void;
    syncSliders: () => void;
    clearSliderSync: () => void;
}

interface ListRenderEntry {
    searchValue: string;
    word: string;
    numStr: string;
    sortTime: number;
    category: "word" | "idiom";
    meaningText: string;
    weak: boolean;
}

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

export function createBookmarkListView({
    overlay,
    bodyArea,
    getData,
    onSelectWord,
    onCloseModal,
    onBeforeRender
}: BookmarkListViewOptions): BookmarkListViewController {
    let listSortOrder: "newest" | "oldest" | "alpha" = "newest";
    let listFilterType: "all" | "word" | "idiom" | "weak" =
        getBookmarks().length === 0 && getWeakWords().length > 0 ? "weak" : "all";
    let listSearchQuery = "";
    let isSearchExpanded = false;
    let isRedSheetMode = true;
    const revealedRedSheetKeys = new Set<string>();
    let syncListPillSliders: (() => void) | null = null;

    const renderListView = (): void => {
        syncListPillSliders = null;
        if (onBeforeRender) {
            onBeforeRender();
        }
        bodyArea.innerHTML = "";

        if (getBookmarks().length === 0 && getWeakWords().length === 0) {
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
        countLabel.innerHTML = `保存件数: <span style="color: #38bdf8; font-weight: 700;">${getBookmarks().length}</span> 件`;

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

            if (getBookmarks().length === 0 && getWeakWords().length === 0) {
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
            if (getBookmarks().length === 0 && getWeakWords().length === 0) {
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
                const visible = !getStorageNoticeDismissed();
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
                    setStorageNoticeDismissed(!getStorageNoticeDismissed());
                    syncNoticeVisibility();
                    noticeHelpBtn?.blur();
                });
            }

            dismissBtn.addEventListener("click", (ev: MouseEvent) => {
                ev.preventDefault();
                ev.stopPropagation();
                setStorageNoticeDismissed(true);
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

        const softRemovedBookmarks = new Map<string, BookmarkItem>();

        const buildBookmarkEntries = (): ListRenderEntry[] => {
            const currentBookmarks = getBookmarks();
            const combined: BookmarkItem[] = [...currentBookmarks];
            const existingKeys = new Set(
                currentBookmarks.map(b => b.searchValue.trim().toLowerCase())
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

        const buildWeakEntries = (): ListRenderEntry[] => {
            const currentBookmarks = getBookmarks();
            return getWeakWords().map(w => {
                const matchedBm = currentBookmarks.find(b => {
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
        };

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
                    title: getWeakWords().length > 0 ? `間違い (${getWeakWords().length}件)` : "間違い"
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
            const targetCount =
                listFilterType === "weak" ? getWeakWords().length : getBookmarks().length;
            const disabled = targetCount === 0;
            clearAllBtn.disabled = disabled;
            clearAllBtn.style.opacity = disabled ? "0.42" : "1";
            clearAllBtn.style.cursor = disabled ? "not-allowed" : "pointer";
        };

        clearAllBtn.addEventListener("click", (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();

            const isWeakMode = listFilterType === "weak";
            const targetCount = isWeakMode ? getWeakWords().length : getBookmarks().length;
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
                ? `間違い <span style="color: #fca5a5; font-weight: 700;">${getWeakWords().length}</span> 件の記録をすべて削除しますか？`
                : `保存されている <span style="color: #38bdf8; font-weight: 700;">${getBookmarks().length}</span> 件の単語をすべて削除しますか？`;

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
                    clearAllBookmarks();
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
                const bmLen = getBookmarks().length;
                const wkLen = getWeakWords().length;
                if (listFilterType === "weak") {
                    countLabel.innerHTML =
                        trimmedQuery !== ""
                            ? `間違い: <span style="color: #fca5a5; font-weight: 700;">${displayedEntries.length}</span> / ${wkLen} 件`
                            : `間違い件数: <span style="color: #fca5a5; font-weight: 700;">${wkLen}</span> 件`;
                } else if (listFilterType !== "all" || trimmedQuery !== "") {
                    const activeDisplayedCount = displayedEntries.filter(e =>
                        isBookmarkedByEntry(e.searchValue, e.word)
                    ).length;
                    countLabel.innerHTML = `表示: <span style="color: #38bdf8; font-weight: 700;">${activeDisplayedCount}</span> / ${bmLen} 件`;
                } else {
                    countLabel.innerHTML = `保存件数: <span style="color: #38bdf8; font-weight: 700;">${bmLen}</span> 件`;
                }
            };
            updateCountLabel();

            weakFilterGroupObj.setButtonTitle(
                "weak",
                getWeakWords().length > 0 ? `間違い (${getWeakWords().length}件)` : "間違い"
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
                        const origBm = getBookmarks().find(b => {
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
                            restoreBookmarkSavedAt(itemKey, prevRemoved.savedAt);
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
                            getBookmarks().length === 0 &&
                            getWeakWords().length === 0 &&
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
                    onCloseModal();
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

    const refresh = (): void => {
        if (getBookmarks().length === 0 && getWeakWords().length > 0) {
            listFilterType = "weak";
        }
        renderListView();
    };

    return {
        render: renderListView,
        refresh,
        syncSliders: () => {
            if (syncListPillSliders) {
                syncListPillSliders();
            }
        },
        clearSliderSync: () => {
            syncListPillSliders = null;
        }
    };
}