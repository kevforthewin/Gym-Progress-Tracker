// Reine Scan-Logik ohne DOM: Blatt finden, entzerren, aufhellen, PDF schreiben.
// Punkte sind {x, y}; Ecken immer in der Reihenfolge oben-links, oben-rechts, unten-rechts, unten-links.
// Bilder sind {data, width, height} mit RGBA-Daten (wie ImageData).

const A4 = { short: 595.28, long: 841.89 };
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/* ---------- Blatt erkennen ---------- */

const SIDES = [90, 180, 270, 0]; // Richtung nach innen für oben, rechts, unten, links (Grad)
const MAX_TILT = 35;
const PEAKS = 12;
const BORDER_SUPPORT = 0.3; // Bildrand als Blattkante: möglich, aber jede echte Kante ist besser

const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

function intersect(l, m) {
  const det = l.nx * m.ny - l.ny * m.nx;
  if (Math.abs(det) < 1e-6) return null;
  return { x: (l.rho * m.ny - m.rho * l.ny) / det, y: (l.nx * m.rho - m.nx * l.rho) / det };
}

/** Hellster (sign 1) bzw. dunkelster (sign -1) Wert im Umkreis von r Pixeln. */
function spread(src, w, h, r, sign) {
  let from = src;
  for (const [step, len, lines, next] of [[1, w, h, w], [w, h, w, 1]]) {
    const to = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) for (let i = 0; i < len; i++) {
      let v = -Infinity;
      for (let k = Math.max(0, i - r); k <= Math.min(len - 1, i + r); k++) v = Math.max(v, sign * from[l * next + k * step]);
      to[l * next + i * step] = sign * v;
    }
    from = to;
  }
  return from;
}

/** Mittelwert über 3 × 3 Pixel. */
function blur(src, w, h) {
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += src[clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)];
    out[y * w + x] = s / 9;
  }
  return out;
}

/** Kanten mit Helligkeitsrichtung (Grad, zeigt zum Helleren); schwache Pixel fallen weg. */
function findEdges({ data, width: w, height: h }) {
  const raw = new Float32Array(w * h);
  for (let i = 0; i < raw.length; i++) raw[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  // Schrift und Linien auf dem Blatt überdecken, sonst gelten Textzeilen als Blattkanten
  // (erst entrauschen; danach die dabei entstandenen Treppenstufen glätten)
  const gray = blur(blur(spread(spread(blur(raw, w, h), w, h, 3, 1), w, h, 3, -1), w, h), w, h);
  const mag = new Float32Array(w * h);
  const dir = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = (gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1] - gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1]) / 4;
      const gy = (gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1] - gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1]) / 4;
      mag[i] = Math.hypot(gx, gy);
      dir[i] = ((Math.atan2(gy, gx) * 180) / Math.PI + 360) % 360;
    }
  }
  const limit = Math.max(3, Float32Array.from(mag).sort()[Math.floor(mag.length * 0.85)]);
  const edges = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (mag[i] < limit) continue;
      const a = (dir[i] * Math.PI) / 180;
      const step = Math.round(Math.cos(a)) + Math.round(Math.sin(a)) * w;
      if (mag[i] >= mag[i - step] && mag[i] >= mag[i + step]) edges.push({ x, y, dir: dir[i], mag: mag[i] });
    }
  }
  return edges;
}

/** Stärkste Geraden, deren hellere Seite ungefähr in Richtung `facing` liegt. */
function findLines(edges, facing, w, h) {
  const diag = Math.ceil(Math.hypot(w, h));
  const rhos = 2 * diag + 1;
  const angles = 2 * MAX_TILT + 1;
  const normals = Array.from({ length: angles }, (_, t) => {
    const a = ((facing - MAX_TILT + t) * Math.PI) / 180;
    return [Math.cos(a), Math.sin(a)];
  });
  const votes = new Float32Array(angles * rhos);
  for (const e of edges) {
    const t0 = Math.round(((e.dir - facing + 540) % 360) - 180) + MAX_TILT;
    for (let t = Math.max(0, t0 - 8); t <= Math.min(angles - 1, t0 + 8); t++) {
      votes[t * rhos + Math.round(e.x * normals[t][0] + e.y * normals[t][1]) + diag] += Math.min(e.mag, 30);
    }
  }
  const lines = [];
  while (lines.length < PEAKS) {
    let best = 0;
    for (let i = 1; i < votes.length; i++) if (votes[i] > votes[best]) best = i;
    if (votes[best] <= 0) break;
    const t = Math.floor(best / rhos);
    const r = best % rhos;
    lines.push({ nx: normals[t][0], ny: normals[t][1], rho: r - diag });
    for (let tt = Math.max(0, t - 5); tt <= Math.min(angles - 1, t + 5); tt++) {
      votes.fill(0, tt * rhos + Math.max(0, r - 5), tt * rhos + Math.min(rhos, r + 6));
    }
  }
  return lines;
}

/** Karte: 1, wo (±1 Pixel) eine Kante mit passender Richtung liegt. */
function supportMap(edges, facing, w, h) {
  const map = new Uint8Array(w * h);
  for (const e of edges) {
    if (angleDiff(e.dir, facing) > MAX_TILT + 10) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) map[(e.y + dy) * w + e.x + dx] = 1;
  }
  return map;
}

function support(map, a, b, w, h) {
  const n = 48;
  let hits = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = Math.round(a.x + (b.x - a.x) * t);
    const y = Math.round(a.y + (b.y - a.y) * t);
    if (x >= 0 && y >= 0 && x < w && y < h) hits += map[y * w + x];
  }
  return hits / n;
}

/** Gerade genau auf die Kantenpixel zwischen a und b legen (Ausgleichsgerade). */
function refine(line, edges, facing, a, b) {
  if (line.border) return line;
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  const len = dist(a, b);
  for (const e of edges) {
    if (angleDiff(e.dir, facing) > MAX_TILT + 10 || Math.abs(e.x * line.nx + e.y * line.ny - line.rho) > 2.5) continue;
    const along = ((e.x - a.x) * (b.x - a.x) + (e.y - a.y) * (b.y - a.y)) / len;
    if (along < 0 || along > len) continue;
    n++; sx += e.x; sy += e.y; sxx += e.x * e.x; sxy += e.x * e.y; syy += e.y * e.y;
  }
  if (n < 10) return line;
  const mx = sx / n, my = sy / n;
  const phi = 0.5 * Math.atan2(2 * (sxy / n - mx * my), sxx / n - mx * mx - (syy / n - my * my));
  const nx = -Math.sin(phi), ny = Math.cos(phi);
  return { nx, ny, rho: mx * nx + my * ny };
}

const quadOf = ([top, right, bottom, left]) => [
  intersect(top, left), intersect(top, right), intersect(bottom, right), intersect(bottom, left),
];

/** Konvex, keine zu spitzen Winkel. */
export function isUsableQuad(q) {
  for (let i = 0; i < 4; i++) {
    const p = q[i], a = q[(i + 3) % 4], b = q[(i + 1) % 4];
    const ax = a.x - p.x, ay = a.y - p.y, bx = b.x - p.x, by = b.y - p.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6 || (bx * ay - by * ax) / (la * lb) < 0.35) return false;
  }
  return true;
}

function area(q) {
  let s = 0;
  for (let i = 0; i < 4; i++) s += q[i].x * q[(i + 1) % 4].y - q[(i + 1) % 4].x * q[i].y;
  return s / 2;
}

/**
 * Sucht das Blatt in einem kleinen Bild (längste Seite ca. 256 px).
 * Liefert vier Ecken in Anteilen von Breite/Höhe (0–1) oder null.
 */
export function detectPage(img) {
  const { width: w, height: h } = img;
  const edges = findEdges(img);
  const borders = [
    { nx: 0, ny: 1, rho: 0, border: true },
    { nx: -1, ny: 0, rho: -(w - 1), border: true },
    { nx: 0, ny: -1, rho: -(h - 1), border: true },
    { nx: 1, ny: 0, rho: 0, border: true },
  ];
  const margin = 0.03 * Math.max(w, h);
  const inside = (p) => p && p.x > -margin && p.y > -margin && p.x < w + margin && p.y < h + margin;
  let best = null;

  for (const flip of [0, 180]) { // helles Blatt auf dunklem Grund, dann umgekehrt
    const facing = SIDES.map((s) => (s + flip) % 360);
    const maps = facing.map((f) => supportMap(edges, f, w, h));
    const [tops, rights, bottoms, lefts] = facing.map((f, i) => [...findLines(edges, f, w, h), borders[i]]);
    for (const top of tops) for (const left of lefts) {
      const tl = intersect(top, left);
      if (!inside(tl)) continue;
      for (const right of rights) {
        const tr = intersect(top, right);
        if (!inside(tr) || tr.x <= tl.x) continue;
        const sTop = top.border ? BORDER_SUPPORT : support(maps[0], tl, tr, w, h);
        if (sTop < 0.25) continue;
        for (const bottom of bottoms) {
          const br = intersect(bottom, right), bl = intersect(bottom, left);
          if (!inside(br) || !inside(bl)) continue;
          const q = [tl, tr, br, bl];
          const share = area(q) / (w * h);
          if (share < 0.12 || !isUsableQuad(q)) continue;
          const s = [
            sTop,
            right.border ? BORDER_SUPPORT : support(maps[1], tr, br, w, h),
            bottom.border ? BORDER_SUPPORT : support(maps[2], br, bl, w, h),
            left.border ? BORDER_SUPPORT : support(maps[3], bl, tl, w, h),
          ];
          const mean = (s[0] + s[1] + s[2] + s[3]) / 4;
          const score = (0.7 * mean + 0.3 * Math.min(...s)) * (0.7 + 0.3 * Math.sqrt(Math.min(1, share)));
          if (!best || score > best.score) best = { score, q, lines: [top, right, bottom, left], facing };
        }
      }
    }
  }
  if (!best || best.score < 0.45) return null;

  const { q, lines, facing } = best;
  const fine = quadOf(lines.map((l, i) => refine(l, edges, facing[i], q[i], q[(i + 1) % 4])));
  const result = fine.every(inside) && isUsableQuad(fine) ? fine : q;
  // +0.5: Pixelmitte statt Pixelecke
  return result.map((p) => ({ x: clamp((p.x + 0.5) / w, 0, 1), y: clamp((p.y + 0.5) / h, 0, 1) }));
}

/* ---------- Entzerren ---------- */

/**
 * Echtes Seitenverhältnis (Breite/Höhe) des schräg fotografierten Rechtecks.
 * Annahme: normale Handy-Hauptkamera, Bild nicht beschnitten.
 */
export function trueAspect(quad, w, h) {
  const f = 0.62 * Math.hypot(w, h);
  const [tl, tr, br, bl] = quad.map((p) => [(p.x - w / 2) / f, (p.y - h / 2) / f, 1]);
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const diag = cross(tl, br);
  const k2 = dot(diag, bl) / dot(cross(tr, br), bl);
  const k3 = dot(diag, tr) / dot(cross(bl, br), tr);
  const len = (k, m) => Math.hypot(k * m[0] - tl[0], k * m[1] - tl[1], k * m[2] - tl[2]);
  return len(k2, tr) / len(k3, bl);
}

/** Zielgröße in Pixeln; fast-A4 wird genau A4. */
export function outputSize(quad, w, h, maxSide = 2200) {
  let aspect = trueAspect(quad, w, h);
  const a4 = aspect < 1 ? A4.short / A4.long : A4.long / A4.short;
  if (Math.abs(aspect / a4 - 1) < 0.08) aspect = a4;
  const longest = Math.max(dist(quad[0], quad[1]), dist(quad[1], quad[2]), dist(quad[2], quad[3]), dist(quad[3], quad[0]));
  const long = Math.min(maxSide, longest);
  return {
    width: Math.max(1, Math.round(aspect < 1 ? long * aspect : long)),
    height: Math.max(1, Math.round(aspect < 1 ? long : long / aspect)),
  };
}

/** Viereck `quad` (Pixel) aus `src` auf das Rechteck `out` ziehen. */
export function warp(src, quad, out) {
  const [p0, p1, p2, p3] = quad;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det, hh = (dx1 * sy - sx * dy1) / det;
  const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + hh * p3.x;
  const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + hh * p3.y;
  const { width: W, height: H, data: dst } = out;
  const { width: w, height: h, data } = src;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++, o += 4) {
      const u = (x + 0.5) / W;
      const z = g * u + hh * v + 1;
      const fx = clamp((a * u + b * v + p0.x) / z - 0.5, 0, w - 1.001);
      const fy = clamp((d * u + e * v + p0.y) / z - 0.5, 0, h - 1.001);
      const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
      const i = (iy * w + ix) * 4, j = i + w * 4;
      const wa = (1 - tx) * (1 - ty), wb = tx * (1 - ty), wc = (1 - tx) * ty, wd = tx * ty;
      for (let c = 0; c < 3; c++) dst[o + c] = data[i + c] * wa + data[i + 4 + c] * wb + data[j + c] * wc + data[j + 4 + c] * wd;
      dst[o + 3] = 255;
    }
  }
}

/* ---------- Aufhellen ---------- */

/** Macht das Papier gleichmäßig weiß (Schatten, Farbstich) und die Schrift kräftiger. Ändert `img` direkt. */
export function enhance(img) {
  const { data, width: w, height: h } = img;
  const tile = Math.max(8, Math.round(Math.max(w, h) / 36));
  const cols = Math.ceil(w / tile), rows = Math.ceil(h / tile);
  const lut = new Uint8ClampedArray(512);
  for (let i = 0; i < 512; i++) lut[i] = ((i / 256 - 0.12) / (0.92 - 0.12)) * 255;

  for (let c = 0; c < 3; c++) {
    // Papierhelligkeit je Kachel: 85-%-Wert, Schrift zählt so nicht mit
    const paper = new Float32Array(cols * rows);
    const hist = new Uint32Array(256);
    for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
      hist.fill(0);
      let n = 0;
      for (let y = r * tile; y < Math.min(h, (r + 1) * tile); y += 2) {
        for (let x = q * tile; x < Math.min(w, (q + 1) * tile); x += 2) { hist[data[(y * w + x) * 4 + c]]++; n++; }
      }
      let v = 255;
      for (let left = n * 0.15; v > 0 && (left -= hist[v]) > 0; v--);
      paper[r * cols + q] = v;
    }
    // Große dunkle Flächen (Bilder, Balken) nicht zu Weiß aufblasen
    const floor = 0.5 * Float32Array.from(paper).sort()[Math.floor(paper.length * 0.8)];
    const smooth = paper.map((_, i) => {
      const r = Math.floor(i / cols), q = i % cols;
      let s = 0, n = 0;
      for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) {
        for (let x = Math.max(0, q - 1); x <= Math.min(cols - 1, q + 1); x++) { s += Math.max(floor, paper[y * cols + x]); n++; }
      }
      return Math.max(8, s / n);
    });
    for (let y = 0; y < h; y++) {
      const fy = clamp((y + 0.5) / tile - 0.5, 0, rows - 1), r0 = fy | 0, r1 = Math.min(rows - 1, r0 + 1), ty = fy - r0;
      for (let x = 0; x < w; x++) {
        const fx = clamp((x + 0.5) / tile - 0.5, 0, cols - 1), q0 = fx | 0, q1 = Math.min(cols - 1, q0 + 1), tx = fx - q0;
        const bg = (smooth[r0 * cols + q0] * (1 - tx) + smooth[r0 * cols + q1] * tx) * (1 - ty)
          + (smooth[r1 * cols + q0] * (1 - tx) + smooth[r1 * cols + q1] * tx) * ty;
        const i = (y * w + x) * 4 + c;
        data[i] = lut[Math.min(511, (data[i] / bg) * 256) | 0];
      }
    }
  }
}

/* ---------- PDF ---------- */

/** pages: [{jpeg: Uint8Array, width, height}] → fertige PDF-Datei als Uint8Array. Eine Seite je Bild. */
export function buildPdf(pages) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let pos = 0;
  const put = (p) => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); pos += b.length; };
  const obj = (id, ...body) => { offsets[id] = pos; put(`${id} 0 obj\n`); body.forEach(put); put('\nendobj\n'); };

  put('%PDF-1.4\n');
  put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // kennzeichnet Binärdaten
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
  pages.forEach(({ jpeg, width, height }, i) => {
    const id = 3 + i * 3;
    const scale = Math.min(A4.long / Math.max(width, height), A4.short / Math.min(width, height));
    const w = (width * scale).toFixed(2), h = (height * scale).toFixed(2);
    const draw = `q ${w} 0 0 ${h} 0 0 cm /I Do Q`;
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /I ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    obj(id + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(id + 2, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream');
  });
  const xref = pos;
  put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) put(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const file = new Uint8Array(pos);
  let at = 0;
  for (const p of parts) { file.set(p, at); at += p.length; }
  return file;
}
