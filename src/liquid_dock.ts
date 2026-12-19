import { DictionaryData, DictionaryEntry, RecentSearchItem } from "./types.js";
import { onAudioPlaybackChange } from "./audio.js";
import { getBookmarks, isBookmarked, toggleBookmark } from "./bookmark_store.js";

export interface InitLiquidDockOptions {
    getData: () => DictionaryData;
    getRecentSearches: () => RecentSearchItem[];
    onSelectWord: (searchValue: string) => void;
    onOpenBookmarkModal: (
        initialTab: "list" | "card",
        originEl?: HTMLElement | null
    ) => void;
    onSyncPageBookmarkButtons: () => void;
}

let currentDockEntry: DictionaryEntry | null = null;
let currentDockIsNumber = false;
let dockEl: HTMLElement | null = null;
let dockStarBtn: HTMLButtonElement | null = null;
let dockPronBtn: HTMLButtonElement | null = null;
let dockBookmarkBadgeEl: HTMLElement | null = null;
let prevDockBadgeCount = getBookmarks().length;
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

export function getCurrentDockEntry(): DictionaryEntry | null {
    return currentDockEntry;
}

export function getCurrentDockIsNumber(): boolean {
    return currentDockIsNumber;
}

export function updateDockBookmarkBadge(count: number): void {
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

function syncDockVisibilityOpacity(): void {
    if (!dockEl) return;
    if (!isDockVisible) {
        dockEl.style.opacity = "0";
        return;
    }
    dockEl.style.opacity = isDockScrollDimmed ? "0.42" : "1";
}

export function updateDockStarState(): void {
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

export function initLiquidDock({
    getData,
    getRecentSearches,
    onSelectWord,
    onOpenBookmarkModal,
    onSyncPageBookmarkButtons
}: InitLiquidDockOptions): void {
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
            onSyncPageBookmarkButtons();
        } else {
            if (cleanupStarFirework) {
                cleanupStarFirework();
            }
            onSyncPageBookmarkButtons();
        }
    });

    // 3. しおりアイコン + 単語帳（件数バッジ付き）
    const bookmarkDockBtn = createDockButton("fa-solid fa-bookmark", "単語帳");
    dockBookmarkBadgeEl = document.createElement("span");
    dockBookmarkBadgeEl.className = "liquid-dock-badge";
    bookmarkDockBtn.appendChild(dockBookmarkBadgeEl);
    updateDockBookmarkBadge(getBookmarks().length);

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
        onOpenBookmarkModal("list");
    });

    testDockBtn.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (isLiquidSearchOpen && closeLiquidSearchImmediate) {
            closeLiquidSearchImmediate();
        }
        playModalButtonWarpBurst(testDockBtn);
        onOpenBookmarkModal("card", testDockBtn);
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
}