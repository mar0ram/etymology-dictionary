import { DictionaryData, RecentSearchItem } from "./types.js";
import { playWordAudio, stopSharedAudio } from "./audio.js";
import {
    FlashcardData,
    buildFlashcardData,
    getRelatedCardsForEntry,
    isEntryIdiom
} from "./flashcard_data.js";
import {
    getBookmarks,
    getSuspendedFlashcardSession,
    getWeakWords,
    hasShownSwipeHintEver,
    isBookmarkedByEntry,
    markSwipeHintShown,
    setSuspendedFlashcardSession,
    setWeakWordState,
    toggleBookmarkFromListItem
} from "./bookmark_store.js";
import {
    getCurrentDockEntry,
    getCurrentDockIsNumber
} from "./liquid_dock.js";

export interface FlashcardViewOptions {
    overlay: HTMLElement;
    bodyArea: HTMLElement;
    getData: () => DictionaryData;
    getRecentSearches: () => RecentSearchItem[];
    onSelectWord: (searchValue: string) => void;
    onCloseModal: (immediate?: boolean) => void;
    onBeforeRender?: () => void;
    initialSwipeHintDelay?: number;
}

export interface FlashcardViewController {
    openTab: (options?: { swipeHintDelay?: number }) => void;
    refreshIfIdle: () => void;
    isTestInProgress: () => boolean;
    openExitConfirmDialog: (
        targetAction: "close" | "list" | "dict",
        onConfirm: () => void
    ) => void;
    handleFlipKey: () => boolean;
    cancelResultParticles: () => void;
    cancelSwipeHint: (markAsShown?: boolean) => void;
}

function isCurrentDockEntryIdiom(data: DictionaryData): boolean {
    return isEntryIdiom(getCurrentDockEntry(), getCurrentDockIsNumber(), data);
}

function getCurrentRelatedCards(data: DictionaryData): FlashcardData[] {
    return getRelatedCardsForEntry(getCurrentDockEntry(), getCurrentDockIsNumber(), data);
}

export function createFlashcardView({
    overlay,
    bodyArea,
    getData,
    getRecentSearches,
    onSelectWord,
    onCloseModal,
    onBeforeRender,
    initialSwipeHintDelay = 420
}: FlashcardViewOptions): FlashcardViewController {
    const initialDictData = getData();
    const canShowRelatedInitially =
        Boolean(getCurrentDockEntry()?.word) && !isCurrentDockEntryIdiom(initialDictData);
    let cardSource: "bookmarks" | "recent" | "related" | "weak" =
        getBookmarks().length > 0
            ? "bookmarks"
            : getWeakWords().length > 0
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
    let swipeHintInitialDelay = initialSwipeHintDelay;
    let toggleCardFlip: (() => void) | null = null;
    let cancelSwipeHintFn: ((markAsShown?: boolean) => void) | null = null;
    let cancelResultParticlesFn: (() => void) | null = null;

    const cancelResultParticles = (): void => {
        if (cancelResultParticlesFn) {
            cancelResultParticlesFn();
            cancelResultParticlesFn = null;
        }
    };

    const cancelSwipeHint = (markAsShown = false): void => {
        if (cancelSwipeHintFn) {
            cancelSwipeHintFn(markAsShown);
            cancelSwipeHintFn = null;
        }
    };

    const isTestInProgress = (): boolean =>
        deck.length > 0 &&
        !isShowingResult &&
        !isShowingResumePrompt &&
        (cardResults.size > 0 || currentCardIndex > 0);

    const getCurrentSourceDisplayLabel = (): string => {
        if (cardSource === "bookmarks") return "★ 保存した単語";
        if (cardSource === "weak") return "間違えたもの";
        if (cardSource === "recent") return "最近の検索履歴";
        if (activeSessionSourceLabel) return activeSessionSourceLabel;
        const dockEntry = getCurrentDockEntry();
        const wordName = dockEntry?.word ? String(dockEntry.word).trim() : "";
        return wordName ? `${wordName}の関連語` : "関連語";
    };

    const saveSuspendedFlashcardSession = (): void => {
        if (!isTestInProgress()) return;
        const sourceLabel = getCurrentSourceDisplayLabel();
        setSuspendedFlashcardSession({
            source: cardSource,
            sourceLabel,
            direction: cardDirection,
            isRetryRound,
            deck: [...deck],
            currentCardIndex,
            results: [...cardResults.entries()]
        });
    };

    const openExitConfirmDialog = (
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

    // デッキ構築
    const rebuildDeck = (customDeck?: FlashcardData[], retryMode = false): void => {
        const data = getData();
        const recent = getRecentSearches();

        const currentBookmarks = getBookmarks();
        const currentWeakWords = getWeakWords();
        const canShowRelated =
            Boolean(getCurrentDockEntry()?.word) && !isCurrentDockEntryIdiom(data);
        if (!customDeck && cardSource === "related" && !canShowRelated) {
            cardSource =
                currentBookmarks.length > 0
                    ? "bookmarks"
                    : currentWeakWords.length > 0
                        ? "weak"
                        : "recent";
        }

        if (customDeck) {
            deck = [...customDeck];
        } else {
            deck = [];
            if (cardSource === "bookmarks") {
                currentBookmarks.forEach(b => {
                    const c = buildFlashcardData(b.searchValue, b.word, data);
                    if (c) deck.push(c);
                });
            } else if (cardSource === "weak") {
                currentWeakWords.forEach(w => {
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
        stopSharedAudio();
        cancelResultParticles();
        cancelSwipeHint(false);
        if (onBeforeRender) {
            onBeforeRender();
        }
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
        const dockEntry = getCurrentDockEntry();
        const currentWordName = dockEntry?.word ? String(dockEntry.word).trim() : "";
        const canShowRelatedSource =
            Boolean(currentWordName) && !isCurrentDockEntryIdiom(currentDictData);
        if (cardSource === "related" && !canShowRelatedSource) {
            cardSource =
                getBookmarks().length > 0
                    ? "bookmarks"
                    : getWeakWords().length > 0
                        ? "weak"
                        : "recent";
        }

        const sourceOptions: { value: "bookmarks" | "recent" | "related" | "weak"; label: string }[] = [
            { value: "bookmarks", label: `★ 保存した単語 (${getBookmarks().length})` },
            { value: "weak", label: `間違えたもの (${getWeakWords().length})` },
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
                setSuspendedFlashcardSession(null);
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
                setSuspendedFlashcardSession(null);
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
        const suspendedSession = getSuspendedFlashcardSession();
        if (isShowingResumePrompt && suspendedSession) {
            toggleCardFlip = null;
            const saved = suspendedSession;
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
                const latestSuspended = getSuspendedFlashcardSession();
                if (latestSuspended) {
                    cardSource = latestSuspended.source;
                    activeSessionSourceLabel = latestSuspended.sourceLabel;
                    cardDirection = latestSuspended.direction;
                    isRetryRound = latestSuspended.isRetryRound;
                    deck = [...latestSuspended.deck];
                    currentCardIndex = Math.min(
                        Math.max(0, latestSuspended.currentCardIndex),
                        Math.max(0, deck.length - 1)
                    );
                    cardResults = new Map(latestSuspended.results);
                    isCardFlipped = false;
                    isShowingResult = false;
                    hasAnimatedCurrentResult = false;
                    setSuspendedFlashcardSession(null);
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
                setSuspendedFlashcardSession(null);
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
                            ? currentWordName
                                ? `「${currentWordName}」には出題できる関連語がありません。`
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
                onCloseModal(false);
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

            cancelResultParticlesFn = () => {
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
                        onCloseModal(false);
                        onSelectWord(cardData.searchValue);
                    };
                    if (isTestInProgress()) {
                        openExitConfirmDialog("dict", openTargetDict);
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
                cancelSwipeHint(true);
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
            cancelSwipeHint(true);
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
                cancelSwipeHint(true);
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

            cancelSwipeHintFn = stopSwipeHint;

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
                    if (cancelSwipeHintFn === stopSwipeHint) {
                        cancelSwipeHintFn = null;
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
                setSuspendedFlashcardSession(null);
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

    const openTab = (options?: { swipeHintDelay?: number }): void => {
        if (options && typeof options.swipeHintDelay === "number") {
            swipeHintInitialDelay = options.swipeHintDelay;
        }
        if (getSuspendedFlashcardSession()) {
            isShowingResumePrompt = true;
            isShowingResult = false;
            renderCardView();
        } else {
            isShowingResumePrompt = false;
            rebuildDeck();
            renderCardView();
        }
    };

    const refreshIfIdle = (): void => {
        if (!isTestInProgress() && !isShowingResult && !isShowingResumePrompt) {
            rebuildDeck();
            renderCardView();
        }
    };

    const handleFlipKey = (): boolean => {
        if (deck.length === 0 || isShowingResult || isShowingResumePrompt) return false;
        if (toggleCardFlip) {
            toggleCardFlip();
        } else {
            isCardFlipped = !isCardFlipped;
            renderCardView();
        }
        return true;
    };

    return {
        openTab,
        refreshIfIdle,
        isTestInProgress,
        openExitConfirmDialog,
        handleFlipKey,
        cancelResultParticles,
        cancelSwipeHint
    };
}