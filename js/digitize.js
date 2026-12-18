/* Stitch generation. Exposes window.SC.digitize (works in Node too, for tests).
 *
 * Coordinates are worked out in raster pixels, then converted to millimetres.
 * Output blocks contain points {x, y, j, t}: j = 1 means "jump here (no stitch)",
 * t = 1 means "trim the thread before this jump".
 */
(function (root) {
  "use strict";
  const SC = (root.SC = root.SC || {});

  /** Collects needle points and enforces min/max stitch lengths. */
  class Path {
    constructor(minLen, maxLen, trimDist) {
      this.pts = [];
      this.minLen = minLen;
      this.maxLen = maxLen;
      this.trimDist = trimDist;
    }
    get last() { return this.pts.length ? this.pts[this.pts.length - 1] : null; }
    jumpTo(x, y) {
      const l = this.last;
      const t = !l || Math.hypot(x - l.x, y - l.y) > this.trimDist ? 1 : 0;
      if (l && l.j && !t) { l.x = x; l.y = y; return; } // merge consecutive short jumps
      this.pts.push({ x, y, j: 1, t });
    }
    stitchTo(x, y, maxLen) {
      const l = this.last;
      if (!l) { this.pts.push({ x, y, j: 1, t: 1 }); return; }
      const d = Math.hypot(x - l.x, y - l.y);
      if (d < this.minLen) return;
      const n = Math.ceil(d / (maxLen || this.maxLen));
      const x0 = l.x, y0 = l.y;
      for (let i = 1; i <= n; i++) {
        this.pts.push({ x: x0 + ((x - x0) * i) / n, y: y0 + ((y - y0) * i) / n, j: 0, t: 0 });
      }
    }
  }

  /** Scanline fill: returns runs of points (each run is one row segment) in sewing order. */
  function fillRuns(inside, bbox, angle, spacing, stitchLen, opts) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const [bx0, by0, bx1, by1] = bbox;
    let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
    for (const [x, y] of [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]]) {
      const u = x * cos + y * sin, v = -x * sin + y * cos;
      umin = Math.min(umin, u); umax = Math.max(umax, u);
      vmin = Math.min(vmin, v); vmax = Math.max(vmax, v);
    }
    const step = 0.5;
    const minSeg = opts.minSeg;
    const rows = [];
    let ri = 0;
    for (let v = vmin + spacing / 2; v < vmax; v += spacing, ri++) {
      const segs = [];
      let start = null, lastIn = 0;
      for (let u = umin; u <= umax; u += step) {
        if (inside(u * cos - v * sin, u * sin + v * cos)) {
          if (start === null) start = u;
          lastIn = u;
        } else if (start !== null) {
          if (lastIn - start >= minSeg) segs.push({ a: start, b: lastIn, ri, v, used: false });
          start = null;
        }
      }
      if (start !== null && lastIn - start >= minSeg) segs.push({ a: start, b: lastIn, ri, v, used: false });
      rows.push(segs);
    }
    const all = rows.flat();
    if (!all.length) return [];
    // Pull compensation: thread tension pulls fills inward, so stretch each row slightly.
    if (opts.pullComp) for (const sg of all) { sg.a -= opts.pullComp; sg.b += opts.pullComp; }

    const toXY = (u, v) => ({ x: u * cos - v * sin, y: u * sin + v * cos });
    const L = stitchLen;
    function segPoints(seg, forward) {
      const off = opts.stagger ? ((seg.ri % 3) * L) / 3 : 0;
      const us = [seg.a];
      for (let g = Math.ceil((seg.a + off) / L) * L - off; g < seg.b; g += L) {
        if (g - seg.a > L * 0.3 && seg.b - g > L * 0.3) us.push(g);
      }
      us.push(seg.b);
      if (!forward) us.reverse();
      return us.map((u) => toXY(u, seg.v));
    }

    // Pick the starting segment nearest to the pen.
    let seg = all[0], forward = true;
    if (opts.from) {
      const pu = opts.from.x * cos + opts.from.y * sin, pv = -opts.from.x * sin + opts.from.y * cos;
      let bd = Infinity;
      for (const c of all) {
        const da = Math.hypot(c.a - pu, c.v - pv), db = Math.hypot(c.b - pu, c.v - pv);
        if (da < bd) { bd = da; seg = c; forward = true; }
        if (db < bd) { bd = db; seg = c; forward = false; }
      }
    }

    const runs = [];
    let remaining = all.length;
    for (;;) {
      seg.used = true;
      remaining--;
      runs.push(segPoints(seg, forward));
      if (!remaining) break;
      const endU = forward ? seg.b : seg.a;
      let best = null, bd = Infinity, bf = true;
      // Prefer an overlapping segment on the next row (serpentine fill).
      for (const dir of [1, -1]) {
        const next = rows[seg.ri + dir];
        if (!next) continue;
        for (const c of next) {
          if (c.used || c.b < seg.a - spacing || c.a > seg.b + spacing) continue;
          const da = Math.abs(c.a - endU), db = Math.abs(c.b - endU);
          const d = Math.min(da, db);
          if (d < bd) { bd = d; best = c; bf = da <= db; }
        }
        if (best) break;
      }
      if (!best) {
        for (const c of all) {
          if (c.used) continue;
          const dv = c.v - seg.v;
          const da = Math.hypot(c.a - endU, dv), db = Math.hypot(c.b - endU, dv);
          if (da < bd) { bd = da; best = c; bf = true; }
          if (db < bd) { bd = db; best = c; bf = false; }
        }
      }
      seg = best;
      forward = bf;
    }
    return runs;
  }

  /** Moore-neighbour boundary trace of a region, starting at its first pixel in scan order. */
  function traceBoundary(isIn, sx, sy, limit) {
    const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    const pts = [[sx + 0.5, sy + 0.5]];
    let cx = sx, cy = sy, back = 4; // we "entered" from the west
    for (let iter = 0; iter < limit; iter++) {
      let moved = false;
      for (let i = 1; i <= 8; i++) {
        const d = (back + i) % 8;
        const nx = cx + dirs[d][0], ny = cy + dirs[d][1];
        if (isIn(nx, ny)) {
          const pd = (back + i - 1) % 8;
          const px = cx + dirs[pd][0], py = cy + dirs[pd][1];
          cx = nx; cy = ny;
          back = dirs.findIndex(([dx, dy]) => dx === px - cx && dy === py - cy);
          moved = true;
          break;
        }
      }
      if (!moved || (cx === sx && cy === sy)) break;
      pts.push([cx + 0.5, cy + 0.5]);
    }
    return pts;
  }

  /** Douglas–Peucker polyline simplification. */
  function simplify(pts, eps) {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const len = Math.hypot(bx - ax, by - ay) || 1e-9;
      let md = 0, mi = -1;
      for (let i = a + 1; i < b; i++) {
        const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len;
        if (d > md) { md = d; mi = i; }
      }
      if (md > eps && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  /**
   * Generate stitches for a quantized image.
   * settings: { angleDeg, densityMm, stitchLenMm, pullCompMm, underlay, outline }
   * Returns { widthMm, heightMm, blocks: [{ label, points }] } — one block per palette color.
   */
  function digitize(quant, pxMm, settings) {
    const { w, h, labels, palette } = quant;
    const { comp, comps } = SC.quantize.components(labels, w, h);
    const mm = (v) => v / pxMm; // millimetres -> pixels

    const angle = (settings.angleDeg * Math.PI) / 180;
    const spacing = mm(settings.densityMm);
    const stitchLen = mm(settings.stitchLenMm);
    const runLen = mm(Math.min(2.5, settings.stitchLenMm));

    const blocks = palette.map((_, label) => {
      const path = new Path(mm(0.3), mm(8), mm(2));
      const todo = comps.filter((c) => c.label === label);

      while (todo.length) {
        // Visit the nearest remaining region next.
        let k = 0;
        const pen = path.last;
        if (pen) {
          let bd = Infinity;
          todo.forEach((c, i) => {
            const d = Math.hypot((c.start % w) - pen.x, ((c.start / w) | 0) - pen.y);
            if (d < bd) { bd = d; k = i; }
          });
        }
        const c = todo.splice(k, 1)[0];
        stitchRegion(c, path);
      }
      return {
        label,
        points: path.pts.map((p) => ({ x: p.x * pxMm, y: p.y * pxMm, j: p.j, t: p.t })),
      };
    });

    function stitchRegion(c, path) {
      const id = c.id;
      const isIn = (xi, yi) => xi >= 0 && yi >= 0 && xi < w && yi < h && comp[yi * w + xi] === id;
      const inside = (x, y) => isIn(Math.floor(x), Math.floor(y));
      const areaMm2 = c.area * pxMm * pxMm;
      const edgeTol = mm(settings.pullCompMm || 0) / 2 + 1.2;

      function lineInside(p, q) {
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        const n = Math.ceil(d / 0.5);
        // Row ends sit on (or, with pull compensation, slightly past) the edge: ignore the tips.
        const tip = edgeTol / Math.max(d, 1e-9);
        let out = 0;
        for (let i = 1; i < n; i++) {
          const f = i / n;
          if (f < tip || f > 1 - tip) continue;
          if (!inside(p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f)) out++;
        }
        return out <= Math.max(1, n * 0.04);
      }
      function travel(q) {
        const p = path.last;
        if (!p || p.j) { path.jumpTo(q.x, q.y); return; }
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d <= mm(6) && lineInside(p, q)) path.stitchTo(q.x, q.y, runLen);
        else path.jumpTo(q.x, q.y);
      }
      function emitRuns(runs) {
        for (const run of runs) {
          travel(run[0]);
          for (let i = 1; i < run.length; i++) path.stitchTo(run[i].x, run[i].y);
        }
      }

      let filled = false;
      if (settings.underlay && areaMm2 > 8) {
        const r = mm(0.4);
        const insideInset = (x, y) =>
          inside(x, y) && inside(x - r, y) && inside(x + r, y) && inside(x, y - r) && inside(x, y + r);
        const runs = fillRuns(insideInset, c.bbox, angle + Math.PI / 2, mm(2), mm(3), {
          minSeg: mm(1), stagger: false, from: path.last,
        });
        emitRuns(runs);
      }
      const runs = fillRuns(inside, c.bbox, angle, spacing, stitchLen, {
        minSeg: mm(0.35), stagger: true, from: path.last, pullComp: mm(settings.pullCompMm || 0) / 2,
      });
      if (runs.length) { emitRuns(runs); filled = true; }

      if (settings.outline || !filled) {
        const sx = c.start % w, sy = (c.start / w) | 0;
        let loop = traceBoundary(isIn, sx, sy, c.area * 4 + 16);
        loop = simplify(loop, 0.6);
        if (loop.length >= 2) {
          // Start the loop at the vertex nearest the pen.
          const pen = path.last;
          let k = 0;
          if (pen) {
            let bd = Infinity;
            loop.forEach(([x, y], i) => { const d = Math.hypot(x - pen.x, y - pen.y); if (d < bd) { bd = d; k = i; } });
          }
          loop = loop.slice(k).concat(loop.slice(0, k));
          loop.push(loop[0]);
          travel({ x: loop[0][0], y: loop[0][1] });
          for (let i = 1; i < loop.length; i++) path.stitchTo(loop[i][0], loop[i][1], runLen);
        }
      }
    }

    return { widthMm: w * pxMm, heightMm: h * pxMm, blocks };
  }

  /**
   * Sew vector lines (already in millimetres) as running stitches, visiting the nearest line next and
   * sewing each one from whichever end is closer. Returns points in the same form as digitize() blocks.
   */
  function runLines(lines, settings) {
    const runLen = Math.min(2.5, settings.stitchLenMm || 2.5);
    const path = new Path(0.3, 8, 2);
    if (settings.from) path.pts.push({ ...settings.from, j: 0, t: 0 }); // pen position only; removed below
    const todo = lines.map((l) => simplify(l, 0.05)).filter((l) => l.length > 1);
    while (todo.length) {
      let k = 0, rev = false;
      const pen = path.last;
      if (pen) {
        let bd = Infinity;
        todo.forEach((l, i) => {
          const a = l[0], b = l[l.length - 1];
          const da = Math.hypot(a[0] - pen.x, a[1] - pen.y), db = Math.hypot(b[0] - pen.x, b[1] - pen.y);
          if (da < bd) { bd = da; k = i; rev = false; }
          if (db < bd) { bd = db; k = i; rev = true; }
        });
      }
      const line = todo.splice(k, 1)[0];
      if (rev) line.reverse();
      const l = path.last;
      if (!l || Math.hypot(line[0][0] - l.x, line[0][1] - l.y) > 0.3) path.jumpTo(line[0][0], line[0][1]);
      for (let i = 1; i < line.length; i++) path.stitchTo(line[i][0], line[i][1], runLen);
    }
    if (settings.from) path.pts.shift();
    return path.pts;
  }

  SC.digitize = { digitize, runLines, fillRuns, traceBoundary, simplify };
})(typeof window !== "undefined" ? window : globalThis);
