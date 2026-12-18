/* Color reduction & region cleanup. Exposes window.SC.quantize (works in Node too, for tests). */
(function (root) {
  "use strict";
  const SC = (root.SC = root.SC || {});

  // Small deterministic PRNG so the same image always gives the same colors.
  function rng(seed) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  // Weighted RGB distance (cheap approximation of perceived difference).
  function dist2(r1, g1, b1, r2, g2, b2) {
    const rm = (r1 + r2) / 2;
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
  }

  /** Flood-fill the background in from the image border and mark it as empty. */
  function removeBackground(data, w, h, opaque) {
    const border = [];
    for (let x = 0; x < w; x++) { border.push(x, (h - 1) * w + x); }
    for (let y = 1; y < h - 1; y++) { border.push(y * w, y * w + w - 1); }
    const opaqueBorder = border.filter((i) => opaque[i]);
    if (opaqueBorder.length < border.length * 0.4) return; // already mostly transparent

    // Most common (coarsely bucketed) border color.
    const buckets = new Map();
    for (const i of opaqueBorder) {
      const k = ((data[i * 4] >> 4) << 8) | ((data[i * 4 + 1] >> 4) << 4) | (data[i * 4 + 2] >> 4);
      buckets.set(k, (buckets.get(k) || 0) + 1);
    }
    let bestK = -1, bestN = 0;
    buckets.forEach((n, k) => { if (n > bestN) { bestN = n; bestK = k; } });
    if (bestN < opaqueBorder.length * 0.3) return; // no clear background color
    let r = 0, g = 0, b = 0, n = 0;
    for (const i of opaqueBorder) {
      const k = ((data[i * 4] >> 4) << 8) | ((data[i * 4 + 1] >> 4) << 4) | (data[i * 4 + 2] >> 4);
      if (k === bestK) { r += data[i * 4]; g += data[i * 4 + 1]; b += data[i * 4 + 2]; n++; }
    }
    r /= n; g /= n; b /= n;
    const tol = 9 * 40 * 40; // matches dist2 scale (~40 per channel)
    const near = (i) => dist2(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], r, g, b) < tol;

    const seen = new Uint8Array(w * h);
    const stack = [];
    for (const i of opaqueBorder) if (near(i)) { seen[i] = 1; stack.push(i); }
    while (stack.length) {
      const i = stack.pop();
      opaque[i] = 0;
      const x = i % w, y = (i / w) | 0;
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    function visit(j) {
      if (!seen[j] && opaque[j] && near(j)) { seen[j] = 1; stack.push(j); }
    }
  }

  function kmeans(samples, k, rand) {
    const n = samples.length / 3;
    k = Math.min(k, n);
    const cents = [];
    // k-means++ initialisation
    let idx = Math.floor(rand() * n);
    cents.push([samples[idx * 3], samples[idx * 3 + 1], samples[idx * 3 + 2]]);
    const d = new Float64Array(n).fill(Infinity);
    while (cents.length < k) {
      const c = cents[cents.length - 1];
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const dd = dist2(samples[i * 3], samples[i * 3 + 1], samples[i * 3 + 2], c[0], c[1], c[2]);
        if (dd < d[i]) d[i] = dd;
        sum += d[i];
      }
      if (sum === 0) break; // fewer distinct colors than k
      let t = rand() * sum;
      idx = 0;
      for (; idx < n - 1; idx++) { t -= d[idx]; if (t <= 0) break; }
      cents.push([samples[idx * 3], samples[idx * 3 + 1], samples[idx * 3 + 2]]);
    }
    const assign = new Int32Array(n);
    for (let iter = 0; iter < 16; iter++) {
      let changed = 0;
      for (let i = 0; i < n; i++) {
        let best = 0, bd = Infinity;
        for (let c = 0; c < cents.length; c++) {
          const dd = dist2(samples[i * 3], samples[i * 3 + 1], samples[i * 3 + 2], cents[c][0], cents[c][1], cents[c][2]);
          if (dd < bd) { bd = dd; best = c; }
        }
        if (assign[i] !== best) { assign[i] = best; changed++; }
      }
      const acc = cents.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) {
        const a = acc[assign[i]];
        a[0] += samples[i * 3]; a[1] += samples[i * 3 + 1]; a[2] += samples[i * 3 + 2]; a[3]++;
      }
      acc.forEach((a, c) => { if (a[3]) cents[c] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
      if (iter > 0 && changed < n * 0.001) break;
    }
    return cents;
  }

  /** Label connected regions (4-connectivity). Returns { comp: Int32Array, comps: [...] }. */
  function components(labels, w, h) {
    const comp = new Int32Array(w * h).fill(-1);
    const comps = [];
    const stack = [];
    for (let s = 0; s < w * h; s++) {
      if (comp[s] !== -1 || labels[s] < 0) continue;
      const lab = labels[s], id = comps.length;
      let area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
      comp[s] = id; stack.push(s);
      while (stack.length) {
        const i = stack.pop();
        area++;
        const x = i % w, y = (i / w) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && comp[i - 1] === -1 && labels[i - 1] === lab) { comp[i - 1] = id; stack.push(i - 1); }
        if (x < w - 1 && comp[i + 1] === -1 && labels[i + 1] === lab) { comp[i + 1] = id; stack.push(i + 1); }
        if (y > 0 && comp[i - w] === -1 && labels[i - w] === lab) { comp[i - w] = id; stack.push(i - w); }
        if (y < h - 1 && comp[i + w] === -1 && labels[i + w] === lab) { comp[i + w] = id; stack.push(i + w); }
      }
      comps.push({ id, label: lab, area, start: s, bbox: [x0, y0, x1 + 1, y1 + 1] });
    }
    return { comp, comps };
  }

  /** Mode filter: replace pixels whose 3×3 neighbourhood is dominated by another label. */
  function smoothLabels(labels, w, h, passes) {
    let src = labels;
    for (let p = 0; p < passes; p++) {
      const dst = new Int16Array(src);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          const counts = new Map();
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const l = src[i + dy * w + dx];
            counts.set(l, (counts.get(l) || 0) + 1);
          }
          let best = src[i], bn = counts.get(src[i]);
          counts.forEach((n, l) => { if (n > bn) { bn = n; best = l; } });
          if (bn >= 5) dst[i] = best;
        }
      }
      src = dst;
    }
    return src;
  }

  /** Merge regions smaller than minArea pixels into their most common neighbour. */
  function removeSpecks(labels, w, h, minArea) {
    if (minArea < 1) return labels;
    // Treat empty space as a label too, so specks in empty space disappear.
    const { comp, comps } = components(labels.map((l) => (l < 0 ? 999 : l)), w, h);
    const out = new Int16Array(labels);
    for (const c of comps) {
      if (c.area >= minArea) continue;
      const counts = new Map();
      const [x0, y0, x1, y1] = c.bbox;
      for (let y = Math.max(0, y0 - 1); y < Math.min(h, y1 + 1); y++) {
        for (let x = Math.max(0, x0 - 1); x < Math.min(w, x1 + 1); x++) {
          const i = y * w + x;
          if (comp[i] === c.id) continue;
          // only count true neighbours
          const touches =
            (x > 0 && comp[i - 1] === c.id) || (x < w - 1 && comp[i + 1] === c.id) ||
            (y > 0 && comp[i - w] === c.id) || (y < h - 1 && comp[i + w] === c.id);
          if (touches) counts.set(out[i], (counts.get(out[i]) || 0) + 1);
        }
      }
      let best = null, bn = 0;
      counts.forEach((n, l) => { if (n > bn) { bn = n; best = l; } });
      if (best === null) continue;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        if (comp[i] === c.id) out[i] = best;
      }
    }
    return out;
  }

  /**
   * Reduce a raster to at most `maxColors` thread colors.
   * opts: { maxColors, removeBg, smooth, minAreaPx }
   * Returns { w, h, labels: Int16Array (-1 = no stitching), palette: [{r,g,b,count}] }
   */
  function quantize(raster, opts) {
    const { w, h, data } = raster;
    const n = w * h;
    const opaque = new Uint8Array(n);
    for (let i = 0; i < n; i++) opaque[i] = data[i * 4 + 3] > 127 ? 1 : 0;
    if (opts.removeBg) removeBackground(data, w, h, opaque);

    const rand = rng(12345);
    const idxs = [];
    for (let i = 0; i < n; i++) if (opaque[i]) idxs.push(i);
    if (!idxs.length) return { w, h, labels: new Int16Array(n).fill(-1), palette: [] };

    const maxSamples = 40000;
    const step = Math.max(1, idxs.length / maxSamples);
    const samples = [];
    for (let f = 0; f < idxs.length; f += step) {
      const i = idxs[Math.floor(f)];
      samples.push(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    }
    let cents = kmeans(samples, opts.maxColors, rand);

    // Merge near-identical centroids (gives "auto" color count when image has fewer colors).
    const merged = [];
    for (const c of cents) {
      if (!merged.some((m) => dist2(m[0], m[1], m[2], c[0], c[1], c[2]) < 9 * 14 * 14)) merged.push(c);
    }
    cents = merged;

    let labels = new Int16Array(n).fill(-1);
    for (const i of idxs) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < cents.length; c++) {
        const dd = dist2(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], cents[c][0], cents[c][1], cents[c][2]);
        if (dd < bd) { bd = dd; best = c; }
      }
      labels[i] = best;
    }

    if (opts.smooth > 0) labels = smoothLabels(labels, w, h, opts.smooth);
    labels = removeSpecks(labels, w, h, opts.minAreaPx || 0);

    // Final colors from actual pixels; drop empty clusters; sort by area (largest first).
    const acc = cents.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      const l = labels[i];
      if (l < 0) continue;
      const a = acc[l];
      a[0] += data[i * 4]; a[1] += data[i * 4 + 1]; a[2] += data[i * 4 + 2]; a[3]++;
    }
    const order = acc.map((a, i) => ({ i, a })).filter((o) => o.a[3] > 0).sort((p, q) => q.a[3] - p.a[3]);
    const remap = new Int16Array(cents.length).fill(-1);
    const palette = order.map((o, newIdx) => {
      remap[o.i] = newIdx;
      return {
        r: Math.round(o.a[0] / o.a[3]),
        g: Math.round(o.a[1] / o.a[3]),
        b: Math.round(o.a[2] / o.a[3]),
        count: o.a[3],
      };
    });
    for (let i = 0; i < n; i++) if (labels[i] >= 0) labels[i] = remap[labels[i]];
    return { w, h, labels, palette };
  }

  SC.quantize = { quantize, components, dist2 };
})(typeof window !== "undefined" ? window : globalThis);
