import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPdf, detectPage, enhance, outputSize, trueAspect, warp } from '../public/scanner/scan.js';

/** Fotografiert ein Blatt (Breite × Höhe in m) mit einer Lochkamera, gekippt um tilt/roll. */
function shoot({ w, h, pw = 0.21, ph = 0.297, tilt = 0, roll = 0, z = 0.42 }) {
  const f = 0.62 * Math.hypot(w, h);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const x0 = (sx * pw) / 2, y0 = (sy * ph) / 2;
    const x = x0 * Math.cos(roll) - y0 * Math.sin(roll), y1 = x0 * Math.sin(roll) + y0 * Math.cos(roll);
    const d = z + y1 * Math.sin(tilt);
    return { x: w / 2 + (f * x) / d, y: h / 2 + (f * y1 * Math.cos(tilt)) / d };
  });
}

function photo({ w, h, quad, paper, table, noise = 6 }) {
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * noise;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = quad.every((p, i) => {
      const n = quad[(i + 1) % 4];
      return (n.x - p.x) * (y + 0.5 - p.y) - (n.y - p.y) * (x + 0.5 - p.x) > 0;
    });
    const text = inside && Math.abs(x - w / 2) < w * 0.2 && Math.abs(y - h / 2) < h * 0.22 && y % 7 < 3;
    const v = (text ? 60 : inside ? paper : table) * (1 - (0.3 * x) / w) + rnd();
    data.set([v, v, v, 255], (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}

describe('detectPage', () => {
  const w = 192, h = 256;
  it.each([
    ['gerade', { roll: 0, tilt: 0 }, 225, 90],
    ['schräg und gekippt', { roll: 0.2, tilt: 0.45 }, 225, 90],
    ['nach links gedreht', { roll: -0.35, tilt: -0.3 }, 225, 120],
    ['auf hellem Tisch', { roll: 0.1, tilt: 0.2 }, 235, 205],
    ['dunkel auf hell', { roll: 0.1, tilt: 0.2 }, 90, 220],
  ])('findet das Blatt: %s', (_, pose, paper, table) => {
    const quad = shoot({ w, h, z: 0.44, ...pose });
    const found = detectPage(photo({ w, h, quad, paper, table }));
    expect(found).not.toBeNull();
    found.forEach((p, i) => expect(Math.hypot(p.x * w - quad[i].x, p.y * h - quad[i].y)).toBeLessThan(3));
  });

  it('erfindet kein Blatt in einem leeren Bild', () => {
    const data = new Uint8ClampedArray(w * h * 4).fill(128);
    expect(detectPage({ data, width: w, height: h })).toBeNull();
  });
});

describe('Seitenverhältnis', () => {
  it('stimmt auch bei schrägem Foto', () => {
    const quad = shoot({ w: 1950, h: 2600, tilt: 0.6, roll: 0.15 });
    expect(trueAspect(quad, 1950, 2600)).toBeCloseTo(210 / 297, 2);
    const size = outputSize(quad, 1950, 2600);
    expect(size.width / size.height).toBeCloseTo(595.28 / 841.89, 2);
  });
  it('lässt Kassenzettel schmal', () => {
    const size = outputSize(shoot({ w: 1950, h: 2600, pw: 0.08, ph: 0.25 }), 1950, 2600);
    expect(size.width / size.height).toBeCloseTo(0.32, 2);
  });
});

it('warp setzt die Ecken richtig herum', () => {
  const src = { width: 100, height: 100, data: new Uint8ClampedArray(40000) };
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) src.data.set([x * 2, y * 2, 0, 255], (y * 100 + x) * 4);
  const out = { width: 50, height: 80, data: new Uint8ClampedArray(16000) };
  warp(src, [{ x: 20, y: 10 }, { x: 80, y: 20 }, { x: 90, y: 90 }, { x: 10, y: 80 }], out);
  const at = (x, y) => [...out.data.slice((y * 50 + x) * 4, (y * 50 + x) * 4 + 2)].map((v) => v / 2);
  [[at(0, 0), 20, 10], [at(49, 0), 80, 20], [at(49, 79), 90, 90], [at(0, 79), 10, 80]].forEach(([p, x, y]) => {
    expect(Math.abs(p[0] - x)).toBeLessThan(2);
    expect(Math.abs(p[1] - y)).toBeLessThan(2);
  });
});

it('enhance: Schatten werden weiß, Schrift bleibt dunkel', () => {
  const w = 400, h = 400;
  const img = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = (y % 20 < 3 ? 60 : 220) * (1 - (0.5 * x) / w);
    img.data.set([v, v * 0.95, v * 0.85, 255], (y * w + x) * 4);
  }
  enhance(img);
  for (const x of [5, 200, 395]) {
    const paper = (210 * w + x) * 4, ink = (201 * w + x) * 4;
    for (let c = 0; c < 3; c++) {
      expect(img.data[paper + c]).toBeGreaterThan(245);
      expect(img.data[ink + c]).toBeLessThan(80);
    }
  }
});

it('buildPdf: Verweise zeigen auf die richtigen Objekte', () => {
  const jpeg = new Uint8Array(readFileSync(new URL('../public/icon-192.png', import.meta.url)));
  const text = Buffer.from(buildPdf([{ jpeg, width: 1556, height: 2200 }, { jpeg, width: 400, height: 1250 }])).toString('latin1');
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  expect(text.slice(xref, xref + 4)).toBe('xref');
  const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  expect(offsets).toHaveLength(8);
  offsets.forEach((o, i) => expect(text.slice(o).startsWith(`${i + 1} 0 obj`)).toBe(true));
  expect(text).toContain('/Count 2');
});
