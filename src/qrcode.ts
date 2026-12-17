// ISO/IEC 18004 準拠 QRコード生成モジュール（Version 1〜40・UTF-8 Byteモード・誤り訂正レベルL）

export interface QrMatrix {
    size: number;
    version: number;
    modules: boolean[][];
}

export interface QrRenderOptions {
    sizePx?: number;
    quietZone?: number;
    darkColor?: string;
    lightColor?: string;
}

// GF(256) テーブル（原始多項式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
        GF_EXP[i] = x;
        GF_LOG[x] = i;
        x <<= 1;
        if (x & 0x100) {
            x ^= 0x11d;
        }
    }
    for (let i = 255; i < 512; i++) {
        GF_EXP[i] = GF_EXP[i - 255];
    }
})();

function gfMul(a: number, b: number): number {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

// 誤り訂正レベルLのパラメータ（index = version 1..40）
const EC_CODEWORDS_PER_BLOCK_L = [
    0,
    7, 10, 15, 20, 26, 18, 20, 24, 30, 18,
    20, 24, 26, 30, 22, 24, 28, 30, 28, 28,
    28, 28, 30, 30, 26, 28, 30, 30, 30, 30,
    30, 30, 30, 30, 30, 30, 30, 30, 30, 30
];

const NUM_ERROR_CORRECTION_BLOCKS_L = [
    0,
    1, 1, 1, 1, 1, 2, 2, 2, 2, 4,
    4, 4, 4, 4, 6, 6, 6, 6, 7, 8,
    8, 9, 9, 10, 12, 12, 12, 13, 14, 15,
    16, 17, 18, 19, 19, 20, 21, 22, 24, 25
];

function getAlignmentPatternPositions(version: number): number[] {
    if (version <= 1) return [];
    const numAlign = Math.floor(version / 7) + 2;
    const last = version * 4 + 10;
    const step =
        version === 32
            ? 26
            : Math.ceil((last - 6) / (numAlign - 1) / 2) * 2;
    const result: number[] = [6];
    for (let pos = last; result.length < numAlign; pos -= step) {
        result.splice(1, 0, pos);
    }
    return result;
}

function getTotalRawDataModules(version: number): number {
    const size = version * 4 + 17;
    let total = size * size - 192 - 2 * (size - 16) - 31;
    if (version >= 7) {
        total -= 36;
    }
    const alignCount = getAlignmentPatternPositions(version).length;
    if (alignCount > 0) {
        total -= 25 * (alignCount * alignCount - 3) - 10 * (alignCount - 2);
    }
    return total;
}

function getTotalCodewords(version: number): number {
    return Math.floor(getTotalRawDataModules(version) / 8);
}

function getDataCodewordCapacityL(version: number): number {
    const total = getTotalCodewords(version);
    const ecTotal = EC_CODEWORDS_PER_BLOCK_L[version] * NUM_ERROR_CORRECTION_BLOCKS_L[version];
    return total - ecTotal;
}

function encodeUtf8Bytes(text: string): Uint8Array {
    if (typeof TextEncoder !== "undefined") {
        return new TextEncoder().encode(text);
    }
    const encoded = unescape(encodeURIComponent(text));
    const bytes = new Uint8Array(encoded.length);
    for (let i = 0; i < encoded.length; i++) {
        bytes[i] = encoded.charCodeAt(i);
    }
    return bytes;
}

function selectMinVersion(byteLength: number): number {
    for (let v = 1; v <= 40; v++) {
        const charCountBits = v <= 9 ? 8 : 16;
        const requiredBits = 4 + charCountBits + byteLength * 8;
        const capacityBits = getDataCodewordCapacityL(v) * 8;
        if (requiredBits <= capacityBits) {
            return v;
        }
    }
    return -1;
}

function computeRsGeneratorPoly(degree: number): Uint8Array {
    let poly = new Uint8Array([1]);
    for (let i = 0; i < degree; i++) {
        const next = new Uint8Array(poly.length + 1);
        const root = GF_EXP[i];
        for (let j = 0; j < poly.length; j++) {
            next[j] ^= poly[j];
            next[j + 1] ^= gfMul(poly[j], root);
        }
        poly = next;
    }
    return poly;
}

function computeRsRemainder(data: Uint8Array, ecLen: number, genPoly: Uint8Array): Uint8Array {
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ rem[0];
        for (let j = 0; j < ecLen - 1; j++) {
            rem[j] = rem[j + 1];
        }
        rem[ecLen - 1] = 0;
        if (factor !== 0) {
            for (let j = 0; j < ecLen; j++) {
                rem[j] ^= gfMul(genPoly[j + 1], factor);
            }
        }
    }
    return rem;
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
    const dataCapacity = getDataCodewordCapacityL(version);
    const charCountBits = version <= 9 ? 8 : 16;

    const bits: number[] = [];
    const appendBits = (val: number, len: number): void => {
        for (let i = len - 1; i >= 0; i--) {
            bits.push((val >>> i) & 1);
        }
    };

    // Byte モード指示子 (0100) + 文字数 + データ本体
    appendBits(0b0100, 4);
    appendBits(bytes.length, charCountBits);
    for (let i = 0; i < bytes.length; i++) {
        appendBits(bytes[i], 8);
    }

    // 終端パターン（最大4bit）＋バイト境界パディング
    const maxDataBits = dataCapacity * 8;
    const terminatorLen = Math.min(4, maxDataBits - bits.length);
    appendBits(0, terminatorLen);
    while (bits.length % 8 !== 0) {
        bits.push(0);
    }

    const dataCodewords = new Uint8Array(dataCapacity);
    const filledBytes = bits.length / 8;
    for (let i = 0; i < filledBytes; i++) {
        let b = 0;
        for (let k = 0; k < 8; k++) {
            b = (b << 1) | bits[i * 8 + k];
        }
        dataCodewords[i] = b;
    }

    // 残りの領域をパディングコード語（0xEC, 0x11）で交互に埋める
    let padToggle = true;
    for (let i = filledBytes; i < dataCapacity; i++) {
        dataCodewords[i] = padToggle ? 0xec : 0x11;
        padToggle = !padToggle;
    }

    // ブロック分割とリード・ソロモン誤り訂正コード語生成
    const totalCodewords = getTotalCodewords(version);
    const numBlocks = NUM_ERROR_CORRECTION_BLOCKS_L[version];
    const ecPerBlock = EC_CODEWORDS_PER_BLOCK_L[version];
    const numLongBlocks = totalCodewords % numBlocks;
    const numShortBlocks = numBlocks - numLongBlocks;
    const shortBlockTotal = Math.floor(totalCodewords / numBlocks);
    const shortDataLen = shortBlockTotal - ecPerBlock;

    const genPoly = computeRsGeneratorPoly(ecPerBlock);
    const dataBlocks: Uint8Array[] = [];
    const ecBlocks: Uint8Array[] = [];

    let offset = 0;
    for (let b = 0; b < numBlocks; b++) {
        const blockDataLen = b < numShortBlocks ? shortDataLen : shortDataLen + 1;
        const blockData = dataCodewords.subarray(offset, offset + blockDataLen);
        offset += blockDataLen;
        dataBlocks.push(blockData);
        ecBlocks.push(computeRsRemainder(blockData, ecPerBlock, genPoly));
    }

    // データコード語→誤り訂正コード語の順でインターリーブ
    const result = new Uint8Array(totalCodewords);
    let outIdx = 0;
    const maxBlockDataLen = shortDataLen + (numLongBlocks > 0 ? 1 : 0);
    for (let i = 0; i < maxBlockDataLen; i++) {
        for (let b = 0; b < numBlocks; b++) {
            if (i < dataBlocks[b].length) {
                result[outIdx++] = dataBlocks[b][i];
            }
        }
    }
    for (let i = 0; i < ecPerBlock; i++) {
        for (let b = 0; b < numBlocks; b++) {
            result[outIdx++] = ecBlocks[b][i];
        }
    }

    return result;
}

function drawFormatBits(modules: boolean[][], isFunction: boolean[][], maskPattern: number): void {
    const size = modules.length;
    // EC Level L = 01
    const data = (0b01 << 3) | (maskPattern & 0b111);
    let rem = data;
    for (let i = 0; i < 10; i++) {
        rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    const bits = ((data << 10) | rem) ^ 0x5412;

    const setFn = (x: number, y: number, dark: boolean): void => {
        modules[y][x] = dark;
        isFunction[y][x] = true;
    };

    // 左上ファインダー周囲
    for (let i = 0; i <= 5; i++) {
        setFn(8, i, ((bits >>> i) & 1) !== 0);
    }
    setFn(8, 7, ((bits >>> 6) & 1) !== 0);
    setFn(8, 8, ((bits >>> 7) & 1) !== 0);
    setFn(7, 8, ((bits >>> 8) & 1) !== 0);
    for (let i = 9; i < 15; i++) {
        setFn(14 - i, 8, ((bits >>> i) & 1) !== 0);
    }

    // 右上・左下ファインダー周囲
    for (let i = 0; i < 8; i++) {
        setFn(size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
    }
    for (let i = 8; i < 15; i++) {
        setFn(8, size - 15 + i, ((bits >>> i) & 1) !== 0);
    }

    // 固定ダークモジュール
    setFn(8, size - 8, true);
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
    if (version < 7) return;
    const size = modules.length;
    let rem = version;
    for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    const bits = (version << 12) | rem;

    for (let i = 0; i < 18; i++) {
        const dark = ((bits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        modules[b][a] = dark;
        isFunction[b][a] = true;
        modules[a][b] = dark;
        isFunction[a][b] = true;
    }
}

function applyMask(modules: boolean[][], isFunction: boolean[][], maskPattern: number): void {
    const size = modules.length;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            if (isFunction[y][x]) continue;
            let invert = false;
            switch (maskPattern) {
                case 0:
                    invert = (x + y) % 2 === 0;
                    break;
                case 1:
                    invert = y % 2 === 0;
                    break;
                case 2:
                    invert = x % 3 === 0;
                    break;
                case 3:
                    invert = (x + y) % 3 === 0;
                    break;
                case 4:
                    invert = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
                    break;
                case 5:
                    invert = ((x * y) % 2) + ((x * y) % 3) === 0;
                    break;
                case 6:
                    invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
                    break;
                case 7:
                    invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
                    break;
            }
            if (invert) {
                modules[y][x] = !modules[y][x];
            }
        }
    }
}

function computePenaltyScore(modules: boolean[][]): number {
    const size = modules.length;
    let penalty = 0;

    // 1. 同一色の5モジュール以上の連続（行・列）
    for (let y = 0; y < size; y++) {
        let runColor = modules[y][0];
        let runLen = 1;
        for (let x = 1; x < size; x++) {
            if (modules[y][x] === runColor) {
                runLen++;
                if (runLen === 5) penalty += 3;
                else if (runLen > 5) penalty += 1;
            } else {
                runColor = modules[y][x];
                runLen = 1;
            }
        }
    }
    for (let x = 0; x < size; x++) {
        let runColor = modules[0][x];
        let runLen = 1;
        for (let y = 1; y < size; y++) {
            if (modules[y][x] === runColor) {
                runLen++;
                if (runLen === 5) penalty += 3;
                else if (runLen > 5) penalty += 1;
            } else {
                runColor = modules[y][x];
                runLen = 1;
            }
        }
    }

    // 2. 2×2 の同色ブロック
    for (let y = 0; y < size - 1; y++) {
        for (let x = 0; x < size - 1; x++) {
            const c = modules[y][x];
            if (
                c === modules[y][x + 1] &&
                c === modules[y + 1][x] &&
                c === modules[y + 1][x + 1]
            ) {
                penalty += 3;
            }
        }
    }

    // 3. ファインダー類似パターン (1:1:3:1:1 + 4白)
    const isFinderLike = (seq: boolean[]): boolean => {
        const p1 =
            seq[0] && !seq[1] && seq[2] && seq[3] && seq[4] && !seq[5] && seq[6] &&
            !seq[7] && !seq[8] && !seq[9] && !seq[10];
        const p2 =
            !seq[0] && !seq[1] && !seq[2] && !seq[3] &&
            seq[4] && !seq[5] && seq[6] && seq[7] && seq[8] && !seq[9] && seq[10];
        return p1 || p2;
    };

    const window11 = new Array<boolean>(11);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x <= size - 11; x++) {
            for (let k = 0; k < 11; k++) window11[k] = modules[y][x + k];
            if (isFinderLike(window11)) penalty += 40;
        }
    }
    for (let x = 0; x < size; x++) {
        for (let y = 0; y <= size - 11; y++) {
            for (let k = 0; k < 11; k++) window11[k] = modules[y + k][x];
            if (isFinderLike(window11)) penalty += 40;
        }
    }

    // 4. 全体の明暗バランス（50%からの乖離）
    let darkCount = 0;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            if (modules[y][x]) darkCount++;
        }
    }
    const total = size * size;
    const deviation = Math.floor((Math.abs(darkCount * 20 - total * 10) + total - 1) / total) - 1;
    if (deviation > 0) {
        penalty += deviation * 10;
    }

    return penalty;
}

export function generateQrMatrix(text: string): QrMatrix | null {
    if (!text) return null;
    const bytes = encodeUtf8Bytes(text);
    const version = selectMinVersion(bytes.length);
    if (version < 1) return null;

    const size = version * 4 + 17;
    const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

    const setFn = (x: number, y: number, dark: boolean): void => {
        if (x < 0 || y < 0 || x >= size || y >= size) return;
        modules[y][x] = dark;
        isFunction[y][x] = true;
    };

    // 1. タイミングパターン
    for (let i = 0; i < size; i++) {
        const dark = i % 2 === 0;
        setFn(6, i, dark);
        setFn(i, 6, dark);
    }

    // 2. ファインダーパターン（3隅）＋周囲1マス白セパレーター
    const drawFinder = (originX: number, originY: number): void => {
        for (let dy = -1; dy <= 7; dy++) {
            for (let dx = -1; dx <= 7; dx++) {
                const dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
                const dark = dist !== 2 && dist !== 4;
                setFn(originX + dx, originY + dy, dark);
            }
        }
    };
    drawFinder(0, 0);
    drawFinder(size - 7, 0);
    drawFinder(0, size - 7);

    // 3. アライメントパターン（Version 2以上）
    const alignPositions = getAlignmentPatternPositions(version);
    for (let i = 0; i < alignPositions.length; i++) {
        for (let j = 0; j < alignPositions.length; j++) {
            const cx = alignPositions[i];
            const cy = alignPositions[j];
            if (
                (i === 0 && j === 0) ||
                (i === 0 && j === alignPositions.length - 1) ||
                (i === alignPositions.length - 1 && j === 0)
            ) {
                continue;
            }
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    const dist = Math.max(Math.abs(dx), Math.abs(dy));
                    setFn(cx + dx, cy + dy, dist !== 1);
                }
            }
        }
    }

    // 4. フォーマット情報・バージョン情報の領域を事前予約
    drawFormatBits(modules, isFunction, 0);
    drawVersionBits(modules, isFunction, version);

    // 5. データ＋誤り訂正ビット列をジグザグに配置
    const allCodewords = buildCodewords(bytes, version);
    const totalBits = allCodewords.length * 8;
    let bitIdx = 0;

    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let vert = 0; vert < size; vert++) {
            for (let j = 0; j < 2; j++) {
                const x = right - j;
                const upward = ((right + 1) & 2) === 0;
                const y = upward ? size - 1 - vert : vert;
                if (!isFunction[y][x] && bitIdx < totalBits) {
                    const bit = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
                    modules[y][x] = bit;
                    bitIdx++;
                }
            }
        }
    }

    // 6. 8種類のマスクからペナルティ最小のものを選択
    let bestMask = 0;
    let bestPenalty = Number.MAX_SAFE_INTEGER;
    for (let mask = 0; mask < 8; mask++) {
        applyMask(modules, isFunction, mask);
        drawFormatBits(modules, isFunction, mask);
        const penalty = computePenaltyScore(modules);
        if (penalty < bestPenalty) {
            bestPenalty = penalty;
            bestMask = mask;
        }
        applyMask(modules, isFunction, mask);
    }

    applyMask(modules, isFunction, bestMask);
    drawFormatBits(modules, isFunction, bestMask);

    return { size, version, modules };
}

export function renderQrCodeToCanvas(
    canvas: HTMLCanvasElement,
    text: string,
    options: QrRenderOptions = {}
): QrMatrix | null {
    const qr = generateQrMatrix(text);
    if (!qr) return null;

    const sizePx = options.sizePx ?? 220;
    const quietZone = options.quietZone ?? 4;
    const darkColor = options.darkColor ?? "#0f172a";
    const lightColor = options.lightColor ?? "#ffffff";

    const totalModules = qr.size + quietZone * 2;
    const dpr = Math.max(1, Math.min(3, Math.ceil(window.devicePixelRatio || 1)));
    const targetPixels = Math.round(sizePx * dpr);
    const cellPx = Math.max(1, Math.floor(targetPixels / totalModules));
    const pixelSize = cellPx * totalModules;

    canvas.width = pixelSize;
    canvas.height = pixelSize;
    canvas.style.width = `${sizePx}px`;
    canvas.style.height = `${sizePx}px`;
    canvas.style.imageRendering = "pixelated";

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.fillStyle = lightColor;
    ctx.fillRect(0, 0, pixelSize, pixelSize);

    ctx.fillStyle = darkColor;
    for (let y = 0; y < qr.size; y++) {
        for (let x = 0; x < qr.size; x++) {
            if (qr.modules[y][x]) {
                ctx.fillRect(
                    (x + quietZone) * cellPx,
                    (y + quietZone) * cellPx,
                    cellPx,
                    cellPx
                );
            }
        }
    }

    return qr;
}