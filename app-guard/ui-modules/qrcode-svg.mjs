// 纯本地零依赖标准 ISO/IEC 18004 QR Code SVG 生成器（Byte 模式 · ECC Level L · Version 1–10）
// 绝不向任何外部 API 发送配对链接或本机 Token，最大支持 271 字节 UTF-8 文本。

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    for (let j = 0; j < ecLen - 1; j++) res[j] = res[j + 1];
    res[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      res[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return res;
}

// Version 1..10, ECC Level L: [totalCodewords, ecPerBlock, [[blockCount, dataCodewords], ...]]
const VERSION_L = [
  null,
  [26, 7, [[1, 19]]],
  [44, 10, [[1, 34]]],
  [70, 15, [[1, 55]]],
  [100, 20, [[1, 80]]],
  [134, 26, [[1, 108]]],
  [172, 18, [[2, 68]]],
  [196, 20, [[2, 78]]],
  [242, 24, [[2, 97]]],
  [292, 30, [[2, 116]]],
  [346, 18, [[2, 68], [2, 69]]],
];

const ALIGN_POS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const [, , groups] = VERSION_L[v];
    const dataCap = groups.reduce((s, [cnt, dc]) => s + cnt * dc, 0);
    const charCountBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + charCountBits + byteLen * 8;
    if (neededBits <= dataCap * 8) return v;
  }
  throw new Error('QR payload too long (max ~271 bytes)');
}

function buildCodewords(bytes, version) {
  const [, ecPerBlock, groups] = VERSION_L[version];
  const totalData = groups.reduce((s, [cnt, dc]) => s + cnt * dc, 0);
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode: Byte (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalData);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    data[idx++] = v;
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (idx < totalData) {
    data[idx++] = padBytes[p & 1];
    p++;
  }

  // 分块 + RS 纠错 + 交织
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [cnt, dc] of groups) {
    for (let i = 0; i < cnt; i++) {
      const blk = data.subarray(offset, offset + dc);
      offset += dc;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecPerBlock));
    }
  }

  const out = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return out;
}

function makeEmptyMatrix(size) {
  return Array.from({ length: size }, () => new Int8Array(size).fill(-1));
}

function setFinder(mat, isFunc, r0, c0) {
  const size = mat.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      mat[r][c] = (inOuter && (onBorder || inCore)) ? 1 : 0;
      isFunc[r][c] = 1;
    }
  }
}

function setAlignment(mat, isFunc, r0, c0) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      mat[r][c] = (dist === 2 || dist === 0) ? 1 : 0;
      isFunc[r][c] = 1;
    }
  }
}

function computeFormatBits(eccLevelBits, maskId) {
  const data = (eccLevelBits << 3) | maskId;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= (0x537 << (i - 10));
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= (0x1f25 << (i - 12));
  }
  return (version << 12) | rem;
}

function drawFormat(mat, isFunc, formatBits) {
  const n = mat.length;
  for (let i = 0; i <= 5; i++) { mat[8][i] = (formatBits >>> (14 - i)) & 1; isFunc[8][i] = 1; }
  mat[8][7] = (formatBits >>> 8) & 1; isFunc[8][7] = 1;
  mat[8][8] = (formatBits >>> 7) & 1; isFunc[8][8] = 1;
  mat[7][8] = (formatBits >>> 6) & 1; isFunc[7][8] = 1;
  for (let i = 9; i < 15; i++) { mat[14 - i][8] = (formatBits >>> (14 - i)) & 1; isFunc[14 - i][8] = 1; }

  for (let i = 0; i < 7; i++) { mat[n - 1 - i][8] = (formatBits >>> (14 - i)) & 1; isFunc[n - 1 - i][8] = 1; }
  for (let i = 7; i < 15; i++) { mat[8][n - 15 + i] = (formatBits >>> (14 - i)) & 1; isFunc[8][n - 15 + i] = 1; }
  mat[n - 8][8] = 1; isFunc[n - 8][8] = 1; // dark module
}

function drawVersion(mat, isFunc, version) {
  if (version < 7) return;
  const n = mat.length;
  const bits = computeVersionBits(version);
  for (let i = 0; i < 18; i++) {
    const bit = (bits >>> i) & 1;
    const a = n - 11 + (i % 3);
    const b = Math.floor(i / 3);
    mat[a][b] = bit; isFunc[a][b] = 1;
    mat[b][a] = bit; isFunc[b][a] = 1;
  }
}

function maskCond(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function penaltyScore(mat) {
  const n = mat.length;
  let score = 0;
  // Run length in rows & cols
  for (let r = 0; r < n; r++) {
    let runColor = mat[r][0], runLen = 1;
    for (let c = 1; c < n; c++) {
      if (mat[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += runLen - 2;
        runColor = mat[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += runLen - 2;
  }
  for (let c = 0; c < n; c++) {
    let runColor = mat[0][c], runLen = 1;
    for (let r = 1; r < n; r++) {
      if (mat[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += runLen - 2;
        runColor = mat[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) score += runLen - 2;
  }
  // 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
    }
  }
  return score;
}

export function encodeQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const version = chooseVersion(bytes.length);
  const size = version * 4 + 17;
  const codewords = buildCodewords(bytes, version);

  const base = makeEmptyMatrix(size);
  const isFunc = makeEmptyMatrix(size);

  // Finder patterns
  setFinder(base, isFunc, 0, 0);
  setFinder(base, isFunc, 0, size - 7);
  setFinder(base, isFunc, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const bit = (i + 1) & 1;
    base[6][i] = bit; isFunc[6][i] = 1;
    base[i][6] = bit; isFunc[i][6] = 1;
  }

  // Alignment patterns
  const pos = ALIGN_POS[version];
  for (const r of pos) {
    for (const c of pos) {
      if (isFunc[r][c] === 1) continue;
      setAlignment(base, isFunc, r, c);
    }
  }

  // Reserve format & version areas
  drawFormat(base, isFunc, 0);
  drawVersion(base, isFunc, version);

  // Place data bits (zigzag upward/downward right-to-left)
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = (((size - 1 - right) >> 1) & 1) === 0;
    for (let i = 0; i < size; i++) {
      const r = upward ? (size - 1 - i) : i;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c] === 1) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        base[r][c] = bit;
      }
    }
  }

  // Evaluate 8 masks (ECC Level L format bits = 0b01)
  let bestMat = null;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const cand = base.map((row) => Int8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (isFunc[r][c] !== 1 && maskCond(m, r, c)) {
          cand[r][c] ^= 1;
        }
      }
    }
    drawFormat(cand, isFunc, computeFormatBits(0b01, m));
    const sc = penaltyScore(cand);
    if (sc < bestScore) {
      bestScore = sc;
      bestMat = cand;
    }
  }

  return { version, size, matrix: bestMat };
}

export function renderQrSvg(text, { pixelSize = 188, fg = '#18181b', bg = '#ffffff', quiet = 4 } = {}) {
  const { size, matrix } = encodeQrMatrix(text);
  const full = size + quiet * 2;
  const paths = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c] === 1) {
        paths.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="配对二维码"><rect width="${full}" height="${full}" fill="${bg}"/><path d="${paths.join('')}" fill="${fg}"/></svg>`;
}
