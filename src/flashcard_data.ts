import { DictionaryData, DictionaryEntry } from "./types.js";
import { createFormatter } from "./formatter.js";

export interface FlashcardData {
    searchValue: string;
    word: string;
    numStr: string;
    partOfSpeech: string;
    meanings: string[];
    mlHtml: string;
}

// 辞書データからフラッシュカード用の「意味（単語・熟語対応）」と「.ml要素のHTML全文（画像除く）」を抽出
export function buildFlashcardData(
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

// 対象エントリが熟語かどうかを判定
export function isEntryIdiom(
    entry: DictionaryEntry | null,
    isNumberSearch: boolean,
    data: DictionaryData
): boolean {
    if (!entry || !entry.word) return false;
    if (isNumberSearch) return true;

    const w = String(entry.word).trim().toLowerCase();
    const n =
        entry.num !== undefined && entry.num !== ""
            ? String(entry.num).trim()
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

// 対象単語エントリに紐づく関連語（related* フィールド）からフラッシュカード一覧を生成（熟語の場合は空）
export function getRelatedCardsForEntry(
    entry: DictionaryEntry | null,
    isNumberSearch: boolean,
    data: DictionaryData
): FlashcardData[] {
    if (!entry || !entry.word || isEntryIdiom(entry, isNumberSearch, data)) return [];
    const targetEntry = entry;

    const wordByLower = new Map<string, DictionaryEntry>();
    const wordByNum = new Map<string, DictionaryEntry>();
    (data.words || []).forEach(wordEntry => {
        if (wordEntry.word) {
            const lw = String(wordEntry.word).trim().toLowerCase();
            if (lw && !wordByLower.has(lw)) wordByLower.set(lw, wordEntry);
        }
        if (wordEntry.num !== undefined && wordEntry.num !== "") {
            const n = String(wordEntry.num).trim();
            if (n && !wordByNum.has(n)) wordByNum.set(n, wordEntry);
        }
    });

    const idiomByLower = new Map<string, DictionaryEntry>();
    const idiomByNum = new Map<string, DictionaryEntry>();
    (data.idioms || []).forEach(idiomEntry => {
        if (idiomEntry.word) {
            const lw = String(idiomEntry.word).trim().toLowerCase();
            if (lw && !idiomByLower.has(lw)) idiomByLower.set(lw, idiomEntry);
        }
        if (idiomEntry.num !== undefined && idiomEntry.num !== "") {
            const n = String(idiomEntry.num).trim();
            if (n && !idiomByNum.has(n)) idiomByNum.set(n, idiomEntry);
        }
    });

    const selfWordLower = String(targetEntry.word).trim().toLowerCase();
    const selfNumStr =
        targetEntry.num !== undefined && targetEntry.num !== ""
            ? String(targetEntry.num).trim()
            : "";

    const relatedKeys = Object.keys(targetEntry)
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
        const rawVal = targetEntry[k];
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