import { DictionaryData, DictionaryEntry, RecentSearchItem } from "./types.js";
import { stopSharedAudio } from "./audio.js";
import {
    getBookmarks,
    getWeakWords,
    isBookmarked,
    onBookmarksChange,
    toggleBookmark
} from "./bookmark_store.js";
import { checkBookmarkUrlImport } from "./bookmark_share.js";
import {
    initLiquidDock,
    updateDockBookmarkBadge,
    updateDockStarState
} from "./liquid_dock.js";
import { createBookmarkListView } from "./bookmark_list_view.js";
import { createFlashcardView } from "./flashcard_view.js";

export type { BookmarkItem } from "./bookmark_store.js";
export { isBookmarked, toggleBookmark } from "./bookmark_store.js";
export { setBottomDockContext } from "./liquid_dock.js";

onBookmarksChange(syncPageButtons => {
    updateNavBadge();
    if (syncPageButtons) {
        syncPageBookmarkButtons();
    }
});

// 画面上に表示されている見出しの★ボタン状態と下部ドックを同期
function syncPageBookmarkButtons(): void {
    document.querySelectorAll<HTMLButtonElement>(".entry-bookmark-btn").forEach(btn => {
        const val = btn.dataset.searchValue || "";
        const active = isBookmarked(val);
        applyBookmarkBtnStyle(btn, active);
    });
    updateDockStarState();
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

let navBadgeEl: HTMLElement | null = null;

function updateNavBadge(): void {
    const count = getBookmarks().length;
    if (navBadgeEl) {
        navBadgeEl.textContent = String(count);
        navBadgeEl.style.display = count > 0 ? "inline-flex" : "none";
    }
    updateDockBookmarkBadge(count);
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

    initLiquidDock({
        getData,
        getRecentSearches,
        onSelectWord,
        onOpenBookmarkModal: (initialTab, originEl = null) => {
            openBookmarkModal(getData, getRecentSearches, onSelectWord, initialTab, originEl);
        },
        onSyncPageBookmarkButtons: syncPageBookmarkButtons
    });

    // 引き継ぎURL（#bm=...）でアクセスされた場合に復元ダイアログを表示
    const onUrlImported = (): void => {
        updateNavBadge();
        syncPageBookmarkButtons();
    };
    checkBookmarkUrlImport(getData, onUrlImported);
    window.addEventListener("hashchange", () => {
        checkBookmarkUrlImport(getData, onUrlImported);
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

    // 単語帳モーダルの状態
    let activeTab: "list" | "card" = initialTab;
    let cancelModalWarp: (() => void) | null = null;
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
        listView.syncSliders();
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

        flashcardView.cancelResultParticles();
        flashcardView.cancelSwipeHint(false);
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

const requestCloseModal = (): void => {
        if (activeTab === "card" && flashcardView.isTestInProgress()) {
            flashcardView.openExitConfirmDialog("close", () => closeModal(false));
            return;
        }
        closeModal(false);
    };

    closeBtn.addEventListener("click", () => requestCloseModal());

    // 一覧タブのコントローラー生成
    const listView = createBookmarkListView({
        overlay,
        bodyArea,
        getData,
        onSelectWord,
        onCloseModal: () => closeModal(),
        onBeforeRender: () => {
            flashcardView.cancelResultParticles();
            styleTab(listTabBtn, true);
            styleTab(cardTabBtn, false);
        }
    });

// フラッシュカード演習タブのコントローラー生成
    const flashcardView = createFlashcardView({
        overlay,
        bodyArea,
        getData,
        getRecentSearches,
        onSelectWord,
        onCloseModal: (immediate = false) => closeModal(immediate),
        onBeforeRender: () => {
            listView.clearSliderSync();
            styleTab(listTabBtn, false);
            styleTab(cardTabBtn, true);
        },
        initialSwipeHintDelay: originEl ? 920 : 420
    });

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
        if (activeTab !== "card") return;

        if (e.key === " " || e.key === "Enter") {
            if (flashcardView.handleFlipKey()) {
                e.preventDefault();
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
        flashcardView.cancelSwipeHint(false);
        activeTab = "list";
        syncMainTabSlider(true);
        listView.render();
    };

    listTabBtn.addEventListener("click", () => {
        if (activeTab === "list") return;
        if (flashcardView.isTestInProgress()) {
            flashcardView.openExitConfirmDialog("list", switchToListTab);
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
        flashcardView.cancelSwipeHint(false);
        activeTab = "card";
        syncMainTabSlider(true);
        flashcardView.openTab({ swipeHintDelay: 420 });
    });

    overlay.__refreshModal = () => {
        if (isClosingModal) return;
        if (activeTab === "list") {
            listView.refresh();
        } else if (activeTab === "card") {
            flashcardView.refreshIfIdle();
        }
    };

    if (initialTab === "card") {
        flashcardView.openTab();
    } else {
        listView.render();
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

        const cascadeTargets: HTMLElement[]= [];
        const bodyChildren = Array.from(bodyArea.children) as HTMLElement[];

        if (getBookmarks().length === 0 && getWeakWords().length === 0) {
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