/* Image loading & rasterizing. Exposes window.SC.image */
(function () {
  "use strict";
  const SC = (window.SC = window.SC || {});

  /** SVGs without width/height render at 0×0 or 300×150 in some browsers: give them explicit dimensions. */
  function normalizeSvgDoc(text) {
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = doc.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== "svg" || doc.getElementsByTagName("parsererror").length) {
      throw new Error("This SVG file could not be read.");
    }
    let w = parseFloat(svg.getAttribute("width"));
    let h = parseFloat(svg.getAttribute("height"));
    const isPct = (a) => /%$/.test(svg.getAttribute(a) || "");
    const vb = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    const hasVb = vb.length === 4 && vb.every(isFinite) && vb[2] > 0 && vb[3] > 0;
    if (!w || !h || isPct("width") || isPct("height")) {
      if (hasVb) { w = vb[2]; h = vb[3]; } else { w = w || 512; h = h || 512; }
    }
    // Render big enough that rasterizing later stays crisp.
    const scale = Math.max(1, 1600 / Math.max(w, h));
    if (!hasVb) svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.setAttribute("width", String(Math.round(w * scale)));
    svg.setAttribute("height", String(Math.round(h * scale)));
    svg.setAttribute("preserveAspectRatio", "none");
    return svg;
  }

  const GEOMETRY = "path, line, polyline, polygon, rect, circle, ellipse";
  const NOT_DRAWN = "defs, clipPath, mask, marker, pattern, symbol";

  function parseColor(v) {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/.exec(v || "");
    if (!m) return null;
    let a = m[4] == null ? 1 : parseFloat(m[4]) / (/%$/.test(m[4]) ? 100 : 1);
    return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a };
  }

  /** Sample a geometry element into polylines (splitting at sub-path jumps) in root user units. */
  function samplePolylines(el, M) {
    let total = 0;
    try { total = el.getTotalLength(); } catch (e) { return []; }
    if (!(total > 0)) return [];
    // ~0.1% of the artwork per sample is plenty; cap the work for huge paths.
    const step = Math.max(total / 20000, 0.5 * (M.unit || 1));
    const at = (l) => {
      const p = el.getPointAtLength(Math.min(total, l));
      return [M.a * p.x + M.c * p.y + M.e, M.b * p.x + M.d * p.y + M.f];
    };
    const near = (p, q, len) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= len * M.k * 1.02 + 1e-6;
    const lines = [];
    let cur = [at(0)], prevL = 0, prev = cur[0];
    const n = Math.ceil(total / step);
    for (let i = 1; i <= n; i++) {
      const l = Math.min(total, i * step);
      const p = at(l);
      if (!near(prev, p, l - prevL)) {
        // A sub-path "move to" lies between prevL and l: find it.
        let lo = prevL, hi = l;
        for (let k = 0; k < 24; k++) {
          const mid = (lo + hi) / 2;
          if (near(prev, at(mid), mid - prevL)) lo = mid; else hi = mid;
        }
        cur.push(at(lo));
        if (cur.length > 1) lines.push(cur);
        cur = [at(hi)];
      }
      cur.push(p);
      prev = p; prevL = l;
    }
    if (cur.length > 1) lines.push(cur);
    return lines;
  }

  /**
   * Prepare an SVG: outline-only shapes (stroke, no fill) are pulled out as vector lines to sew as
   * running stitches, because thin lines do not survive rasterizing and region filling.
   * Returns { text: SVG for rasterizing (without those strokes), strokes: [{ color, lines }] }
   * with line points normalised to 0..1 across the artwork.
   */
  function prepareSvg(text) {
    const svg = normalizeSvgDoc(text);
    // Never run anything from the file while it is attached for measuring.
    svg.querySelectorAll("script, foreignObject").forEach((n) => n.remove());
    for (const n of [svg, ...svg.querySelectorAll("*")]) {
      for (const a of Array.from(n.attributes)) if (/^on/i.test(a.name)) n.removeAttribute(a.name);
    }
    const strokes = [];
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:-100000px;top:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none";
    const live = document.importNode(svg, true);
    host.appendChild(live);
    document.body.appendChild(host);
    try {
      const vb = live.viewBox.baseVal;
      const root = live.getScreenCTM();
      if (vb && vb.width > 0 && vb.height > 0 && root) {
        const rootInv = root.inverse();
        const byColor = new Map();
        for (const el of live.querySelectorAll(GEOMETRY)) {
          if (el.closest(NOT_DRAWN)) continue;
          const cs = getComputedStyle(el);
          if (cs.display === "none" || cs.visibility === "hidden") continue;
          const fill = cs.fill === "none" ? null : parseColor(cs.fill);
          const fillShows = cs.fill !== "none" && (!fill || (fill.a > 0 && parseFloat(cs.fillOpacity) > 0));
          const stroke = parseColor(cs.stroke);
          if (fillShows || !stroke || stroke.a === 0 || !(parseFloat(cs.strokeOpacity) > 0) || !(parseFloat(cs.strokeWidth) > 0)) continue;
          const ctm = el.getScreenCTM();
          if (!ctm) continue;
          const m = rootInv.multiply(ctm);
          const k = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
          // Only hairlines: a bold stroke (≥ 1% of the artwork) still rasterizes and gets a proper fill.
          if ((parseFloat(cs.strokeWidth) * k) / Math.max(vb.width, vb.height) >= 0.01) continue;
          // Matrix into 0..1 artwork coordinates, plus its scale factor for jump detection.
          const sx = 1 / vb.width, sy = 1 / vb.height;
          const M = {
            a: m.a * sx, b: m.b * sy, c: m.c * sx, d: m.d * sy,
            e: (m.e - vb.x) * sx, f: (m.f - vb.y) * sy,
            k: Math.max(Math.hypot(m.a * sx, m.b * sy), Math.hypot(m.c * sx, m.d * sy)),
            unit: Math.max(vb.width, vb.height) / 1000 / k,
          };
          const lines = samplePolylines(el, M);
          if (!lines.length) continue;
          const key = `${stroke.r},${stroke.g},${stroke.b}`;
          if (!byColor.has(key)) byColor.set(key, { color: { r: stroke.r, g: stroke.g, b: stroke.b }, lines: [] });
          byColor.get(key).lines.push(...lines);
          el.style.setProperty("stroke", "none", "important"); // keep it out of the raster
        }
        strokes.push(...byColor.values());
      }
    } finally {
      host.remove();
    }
    return { text: new XMLSerializer().serializeToString(live), strokes };
  }

  function loadFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("This image could not be opened. Is it a valid SVG, PNG or JPG?"));
      img.src = url;
    });
  }

  async function loadFile(file) {
    const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
    let blob = file, strokes = [];
    if (isSvg) {
      const prep = prepareSvg(await file.text());
      strokes = prep.strokes;
      blob = new Blob([prep.text], { type: "image/svg+xml" });
    } else if (!/^image\//.test(file.type) && !/\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) {
      throw new Error("Unsupported file type. Please use SVG, PNG or JPG.");
    }
    const url = URL.createObjectURL(blob);
    const img = await loadFromUrl(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("This image has no size.");
    return { img, url, name: file.name, strokes };
  }

  async function loadSvgString(text, name) {
    const prep = prepareSvg(text);
    const blob = new Blob([prep.text], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const img = await loadFromUrl(url);
    return { img, url, name, strokes: prep.strokes };
  }

  /**
   * Rasterize an image at the working resolution for a design of widthMm × heightMm.
   * Returns { w, h, pxMm, data } where pxMm is the size of one pixel in millimetres.
   */
  function rasterize(img, widthMm, heightMm) {
    const maxDim = Math.max(widthMm, heightMm);
    // 0.2 mm per pixel gives plenty of detail; cap the working size for speed.
    const pxMm = Math.max(0.2, maxDim / 900);
    const w = Math.max(8, Math.round(widthMm / pxMm));
    const h = Math.max(8, Math.round(heightMm / pxMm));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return { w, h, pxMm, data };
  }

  const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <defs><clipPath id="c"><circle cx="100" cy="100" r="82"/></clipPath></defs>
  <circle cx="100" cy="100" r="96" fill="#1d3557"/>
  <circle cx="100" cy="100" r="84" fill="#f1faee"/>
  <g clip-path="url(#c)">
    <circle cx="130" cy="76" r="24" fill="#f4a261"/>
    <path d="M10 160 L74 66 L104 108 L126 82 L196 160 Z" fill="#2a9d8f"/>
    <path d="M74 66 L60 86 L70 82 L76 92 L84 80 L90 86 Z" fill="#f1faee"/>
    <rect x="0" y="150" width="200" height="60" fill="#1d3557"/>
    <path d="M30 168 Q 100 150 170 168" stroke="#f1faee" stroke-width="5" fill="none" stroke-linecap="round"/>
  </g>
</svg>`;

  SC.image = { loadFile, loadSvgString, rasterize, SAMPLE_SVG };
})();
