/* StitchCraft UI controller */
(function () {
  "use strict";
  const SC = window.SC;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const DEFAULTS = {
    hoop: "126x110", colors: 6, removeBg: true, smooth: 1, minArea: 2,
    angle: 45, density: 0.4, stitchLen: 3, pullComp: 0.2, underlay: true, outline: false,
  };
  const SPM = 650; // average stitches per minute used for sew-time estimates

  const state = {
    src: null,          // { img, url, name }
    srcId: 0,
    aspect: 1,          // width / height of artwork
    raster: null,
    quant: null,
    quantKey: "",
    gen: null,          // digitize() result: one block per palette label
    threads: [],        // per label: { color, on }
    order: [],          // sewing order of labels
    design: null,       // ordered, visible blocks ready for preview/export
    total: 0,
    colorMap: null,     // canvas
    view: { scale: 1, ox: 0, oy: 0 },
    userView: false,
    tab: "stitches",
    sim: { pos: Infinity, playing: false, last: 0 },
    fabric: null,
  };

  const els = {
    canvas: $("#canvas"), wrap: $("#canvasWrap"), busy: $("#busy"), fileInput: $("#fileInput"),
    width: $("#widthMm"), height: $("#heightMm"), hoop: $("#hoop"), sizeHint: $("#sizeHint"),
    threadList: $("#threadList"), slider: $("#simSlider"), simCount: $("#simCount"),
    playBtn: $("#playBtn"), playIcon: $("#playIcon"), speed: $("#simSpeed"), notice: $("#notice"),
    fabric: $("#fabric"), showJumps: $("#showJumps"), fileName: $("#fileName"), exportName: $("#exportName"),
  };
  const ctx = els.canvas.getContext("2d");

  /* ------------------------------------------------------------------ *
   * Settings
   * ------------------------------------------------------------------ */
  const sliders = {
    colors: (v) => v,
    smooth: (v) => v,
    minArea: (v) => `${v} mm²`,
    angle: (v) => `${v}°`,
    density: (v) => `${Number(v).toFixed(2)} mm`,
    stitchLen: (v) => `${Number(v).toFixed(1)} mm`,
    pullComp: (v) => `${Number(v).toFixed(2)} mm`,
  };

  function readSettings() {
    return {
      widthMm: clamp(parseFloat(els.width.value) || 100, 10, 400),
      heightMm: clamp(parseFloat(els.height.value) || 100, 10, 400),
      hoop: els.hoop.value,
      colors: +$("#colors").value,
      removeBg: $("#removeBg").checked,
      smooth: +$("#smooth").value,
      minArea: +$("#minArea").value,
      angle: +$("#angle").value,
      density: +$("#density").value,
      stitchLen: +$("#stitchLen").value,
      pullComp: +$("#pullComp").value,
      underlay: $("#underlay").checked,
      outline: $("#outline").checked,
    };
  }

  function updateOutputs() {
    for (const [id, fmt] of Object.entries(sliders)) {
      $(`#${id}Out`).textContent = fmt($(`#${id}`).value);
    }
    const w = parseFloat(els.width.value) || 0, h = parseFloat(els.height.value) || 0;
    els.sizeHint.textContent = `${(w / 25.4).toFixed(2)} × ${(h / 25.4).toFixed(2)} in`;
  }

  function hoopSize() {
    const [w, h] = els.hoop.value.split("x").map(Number);
    return { w, h };
  }

  function fitToHoop() {
    const { w, h } = hoopSize();
    const maxW = w * 0.9, maxH = h * 0.9;
    let dw = maxW, dh = maxW / state.aspect;
    if (dh > maxH) { dh = maxH; dw = maxH * state.aspect; }
    els.width.value = Math.round(dw);
    els.height.value = Math.round(dh);
  }

  /* ------------------------------------------------------------------ *
   * Loading
   * ------------------------------------------------------------------ */
  async function handleFile(file) {
    if (!file) return;
    try {
      const src = await SC.image.loadFile(file);
      setSource(src);
    } catch (e) {
      toast(e.message || "Could not open that file.", true);
    }
  }

  async function loadSample() {
    const src = await SC.image.loadSvgString(SC.image.SAMPLE_SVG, "mountain-badge.svg");
    setSource(src);
  }

  function setSource(src) {
    if (state.src && state.src.url) URL.revokeObjectURL(state.src.url);
    state.src = src;
    state.srcId++;
    state.aspect = src.img.naturalWidth / src.img.naturalHeight;
    state.quantKey = "";
    state.userView = false;
    els.fileName.textContent = src.name;
    els.exportName.value = src.name.replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "").trim() || "my-design";
    fitToHoop();
    updateOutputs();
    els.wrap.classList.add("has-design");
    document.getElementById("studio").scrollIntoView({ behavior: "smooth" });
    runNow();
  }

  /* ------------------------------------------------------------------ *
   * Processing pipeline
   * ------------------------------------------------------------------ */
  let timer = null;
  function schedule(delay = 300) {
    if (!state.src) return;
    els.busy.classList.add("show");
    clearTimeout(timer);
    timer = setTimeout(runNow, delay);
  }

  function runNow() {
    clearTimeout(timer);
    if (!state.src) return;
    els.busy.classList.add("show");
    // Give the browser a frame to paint the busy indicator.
    setTimeout(() => {
      try {
        compute();
      } catch (e) {
        console.error(e);
        toast("Something went wrong while digitizing. Try different settings.", true);
      }
      els.busy.classList.remove("show");
    }, 30);
  }

  function compute() {
    const s = readSettings();
    const key = JSON.stringify([state.srcId, s.widthMm, s.heightMm, s.colors, s.removeBg, s.smooth, s.minArea]);
    if (key !== state.quantKey) {
      state.raster = SC.image.rasterize(state.src.img, s.widthMm, s.heightMm);
      const px2 = state.raster.pxMm * state.raster.pxMm;
      state.quant = SC.quantize.quantize(state.raster, {
        maxColors: s.colors, removeBg: s.removeBg, smooth: s.smooth, minAreaPx: s.minArea / px2,
      });
      state.threads = state.quant.palette.map((p) => ({ color: { r: p.r, g: p.g, b: p.b }, on: true }));
      // SVG outlines are sewn as running stitches: share a thread with a fill of the same color, else add one.
      state.strokeLabels = (state.src.strokes || []).map(({ color: c }) => {
        let l = state.threads.findIndex(({ color: t }) => SC.quantize.dist2(t.r, t.g, t.b, c.r, c.g, c.b) < 9 * 14 * 14);
        if (l < 0) { l = state.threads.length; state.threads.push({ color: { ...c }, on: true }); }
        return l;
      });
      state.order = state.threads.map((_, i) => i);
      state.quantKey = key;
      if (!state.threads.length) toast("No stitchable areas found. Try turning off background removal.", true);
    }
    state.gen = SC.digitize.digitize(state.quant, state.raster.pxMm, {
      angleDeg: s.angle, densityMm: s.density, stitchLenMm: s.stitchLen,
      pullCompMm: s.pullComp, underlay: s.underlay, outline: s.outline,
    });
    const W = state.gen.widthMm, H = state.gen.heightMm;
    (state.src.strokes || []).forEach((st, i) => {
      const label = state.strokeLabels[i];
      const block = state.gen.blocks[label] || (state.gen.blocks[label] = { label, points: [] });
      const lines = st.lines.map((ln) => ln.map(([x, y]) => [x * W, y * H]));
      block.points.push(...SC.digitize.runLines(lines, { stitchLenMm: s.stitchLen, from: block.points[block.points.length - 1] }));
    });
    assemble();
  }

  /** Apply thread order / visibility / colors to the generated blocks. Cheap. */
  function assemble(keepSim) {
    if (!state.gen) return;
    const blocks = state.order
      .filter((l) => state.threads[l].on)
      .map((l) => ({ label: l, color: state.threads[l].color, points: state.gen.blocks[l].points }))
      .filter((b) => b.points.length > 1);
    state.design = { widthMm: state.gen.widthMm, heightMm: state.gen.heightMm, blocks };
    state.total = SC.render.countStitches(state.design);
    buildColorMap();
    if (!keepSim) { state.sim.pos = state.total; stopSim(); }
    els.slider.max = state.total;
    els.slider.value = Math.min(state.sim.pos, state.total);
    if (!state.userView) fitView();
    renderThreads();
    renderStats();
    updateSimLabel();
    $$("[data-export]").forEach((b) => (b.disabled = !state.total));
    draw();
  }

  function buildColorMap() {
    const { w, h, labels } = state.quant;
    const c = state.colorMap || document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    const img = g.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const l = labels[i];
      if (l < 0 || !state.threads[l].on) continue;
      const col = state.threads[l].color;
      img.data[i * 4] = col.r; img.data[i * 4 + 1] = col.g; img.data[i * 4 + 2] = col.b; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    // Outlines sewn as running stitches, drawn about one thread (0.4 mm) wide.
    g.lineWidth = Math.max(1, 0.4 / state.raster.pxMm);
    g.lineCap = g.lineJoin = "round";
    (state.src.strokes || []).forEach((st, i) => {
      const t = state.threads[state.strokeLabels[i]];
      if (!t.on) return;
      g.strokeStyle = SC.render.hex(t.color);
      g.beginPath();
      for (const ln of st.lines) ln.forEach(([x, y], k) => (k ? g.lineTo(x * w, y * h) : g.moveTo(x * w, y * h)));
      g.stroke();
    });
    state.colorMap = c;
  }

  /* ------------------------------------------------------------------ *
   * Canvas view
   * ------------------------------------------------------------------ */
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const r = els.wrap.getBoundingClientRect();
    els.canvas.width = Math.round(r.width * dpr);
    els.canvas.height = Math.round(r.height * dpr);
    if (!state.userView) fitView();
    draw();
  }

  function viewSize() {
    const dpr = window.devicePixelRatio || 1;
    return { w: els.canvas.width / dpr, h: els.canvas.height / dpr };
  }

  function sceneBounds() {
    const s = readSettings();
    const W = state.design ? state.design.widthMm : s.widthMm;
    const H = state.design ? state.design.heightMm : s.heightMm;
    const hoop = hoopSize();
    const bw = Math.max(W, hoop.w), bh = Math.max(H, hoop.h);
    return { W, H, x0: (W - bw) / 2, y0: (H - bh) / 2, bw, bh, hoop };
  }

  function fitView() {
    const { w, h } = viewSize();
    if (!w || !h) return;
    const b = sceneBounds();
    const m = 12; // hoop frame margin in mm
    const scale = Math.min((w - 24) / (b.bw + m * 2), (h - 24) / (b.bh + m * 2));
    state.view = { scale, ox: (w - b.bw * scale) / 2 - b.x0 * scale, oy: (h - b.bh * scale) / 2 - b.y0 * scale };
  }

  function zoomAt(factor, cx, cy) {
    const v = state.view;
    const ns = clamp(v.scale * factor, 0.3, 200);
    const k = ns / v.scale;
    state.view = { scale: ns, ox: cx - (cx - v.ox) * k, oy: cy - (cy - v.oy) * k };
    state.userView = true;
    draw();
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, els.canvas.width, els.canvas.height);
    if (!state.src || !state.design) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { scale: s, ox, oy } = state.view;
    const b = sceneBounds();
    const hx = ox + ((b.W - b.hoop.w) / 2) * s, hy = oy + ((b.H - b.hoop.h) / 2) * s;
    const hw = b.hoop.w * s, hh = b.hoop.h * s;
    const pad = 10 * s, radius = 16 * s;

    // Hoop frame & fabric
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.18)";
    ctx.shadowBlur = 18;
    roundRect(ctx, hx - pad, hy - pad, hw + pad * 2, hh + pad * 2, radius + pad);
    ctx.fillStyle = "#cfae80";
    ctx.fill();
    ctx.restore();
    roundRect(ctx, hx - pad * 0.45, hy - pad * 0.45, hw + pad * 0.9, hh + pad * 0.9, radius + pad * 0.45);
    if (!state.fabric) state.fabric = SC.render.fabricPattern(ctx, els.fabric.value);
    ctx.fillStyle = state.fabric;
    ctx.fill();

    // Sewing-field guide
    ctx.save();
    roundRect(ctx, hx, hy, hw, hh, radius * 0.5);
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1;
    const fits = b.W <= b.hoop.w + 0.5 && b.H <= b.hoop.h + 0.5;
    ctx.strokeStyle = fits ? "rgba(120,110,95,.45)" : "rgba(200,40,40,.8)";
    ctx.stroke();
    ctx.restore();

    if (state.tab === "original") {
      ctx.drawImage(state.src.img, ox, oy, b.W * s, b.H * s);
    } else if (state.tab === "colors") {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(state.colorMap, ox, oy, b.W * s, b.H * s);
      ctx.imageSmoothingEnabled = true;
    } else {
      const simulating = state.sim.pos < state.total;
      const needle = SC.render.drawStitches(ctx, state.design, state.view, {
        upTo: simulating ? state.sim.pos : null, showJumps: els.showJumps.checked,
      });
      if (simulating && needle) SC.render.drawNeedle(ctx, needle, state.design.blocks[needle.block].color);
    }
  }

  /* ------------------------------------------------------------------ *
   * Simulation
   * ------------------------------------------------------------------ */
  function playSim() {
    if (!state.total) return;
    if (state.tab !== "stitches") setTab("stitches");
    if (state.sim.pos >= state.total) state.sim.pos = 0;
    state.sim.playing = true;
    state.sim.last = performance.now();
    els.playIcon.innerHTML = '<path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor"/>';
    els.playBtn.setAttribute("aria-label", "Pause stitch simulation");
    requestAnimationFrame(tick);
  }
  function stopSim() {
    state.sim.playing = false;
    els.playIcon.innerHTML = '<path d="M7 4l13 8-13 8z" fill="currentColor"/>';
    els.playBtn.setAttribute("aria-label", "Play stitch simulation");
  }
  function tick(now) {
    if (!state.sim.playing) return;
    const dt = Math.min(0.1, (now - state.sim.last) / 1000);
    state.sim.last = now;
    state.sim.pos = Math.min(state.total, state.sim.pos + dt * 30 * +els.speed.value);
    els.slider.value = Math.floor(state.sim.pos);
    updateSimLabel();
    draw();
    if (state.sim.pos >= state.total) { stopSim(); draw(); return; }
    requestAnimationFrame(tick);
  }
  function updateSimLabel() {
    const pos = Math.min(Math.floor(state.sim.pos), state.total);
    let colorInfo = "";
    if (state.design && state.design.blocks.length) {
      let n = 0, bi = 0;
      for (; bi < state.design.blocks.length; bi++) {
        const bl = state.design.blocks[bi];
        let c = 0;
        for (let i = 1; i < bl.points.length; i++) if (!bl.points[i].j) c++;
        if (pos <= n + c) break;
        n += c;
      }
      bi = Math.min(bi, state.design.blocks.length - 1);
      colorInfo = `Color ${bi + 1}/${state.design.blocks.length} · `;
    }
    els.simCount.textContent = `${colorInfo}${fmt(pos)} / ${fmt(state.total)}`;
  }

  /* ------------------------------------------------------------------ *
   * Side panel
   * ------------------------------------------------------------------ */
  function renderThreads() {
    const list = els.threadList;
    list.innerHTML = "";
    if (!state.order.length) {
      list.innerHTML = '<li class="thread-empty">Load an image to see its colors.</li>';
      return;
    }
    state.order.forEach((label, idx) => {
      const t = state.threads[label];
      const hex = SC.render.hex(t.color);
      const jan = SC.formats.janomeInfo(t.color);
      const blk = state.gen.blocks[label];
      let stitches = 0;
      for (let i = 1; i < blk.points.length; i++) if (!blk.points[i].j) stitches++;
      const li = document.createElement("li");
      li.className = "thread" + (t.on ? "" : " off");
      li.innerHTML = `
        <span class="thread-num">${idx + 1}</span>
        <label class="swatch" title="Change thread color">
          <span style="background:${hex}"></span>
          <input type="color" value="${hex}" aria-label="Thread color ${idx + 1}">
        </label>
        <div class="thread-info">
          <strong title="Closest Janome thread: ${jan.code} ${jan.name}">${jan.name}</strong>
          <small>Janome ${jan.code} · ${fmt(stitches)} st</small>
        </div>
        <div class="thread-actions">
          <button class="mini-btn" data-act="up" aria-label="Sew earlier" ${idx === 0 ? "disabled" : ""}>▲</button>
          <button class="mini-btn" data-act="down" aria-label="Sew later" ${idx === state.order.length - 1 ? "disabled" : ""}>▼</button>
          <button class="mini-btn" data-act="toggle" aria-label="${t.on ? "Skip this color" : "Include this color"}" title="${t.on ? "Skip this color" : "Include this color"}">${t.on ? "◉" : "○"}</button>
        </div>`;
      const input = li.querySelector("input");
      input.addEventListener("input", () => {
        t.color = SC.render.hexToRgb(input.value);
        li.querySelector(".swatch span").style.background = input.value;
        assemble(true);
      });
      li.querySelector('[data-act="up"]').addEventListener("click", () => move(idx, -1));
      li.querySelector('[data-act="down"]').addEventListener("click", () => move(idx, 1));
      li.querySelector('[data-act="toggle"]').addEventListener("click", () => { t.on = !t.on; assemble(); });
      list.appendChild(li);
    });
  }

  function move(idx, d) {
    const j = idx + d;
    if (j < 0 || j >= state.order.length) return;
    [state.order[idx], state.order[j]] = [state.order[j], state.order[idx]];
    assemble();
  }

  function renderStats() {
    const d = state.design;
    const W = d.widthMm, H = d.heightMm;
    let trims = 0;
    d.blocks.forEach((b) => b.points.forEach((p, i) => { if (p.t && i > 0) trims++; }));
    const minutes = state.total / SPM + Math.max(0, d.blocks.length - 1) * 0.3 + trims * 0.05;
    $("#statSize").textContent = `${W.toFixed(0)} × ${H.toFixed(0)} mm`;
    $("#statStitches").textContent = fmt(state.total);
    $("#statColors").textContent = `${d.blocks.length}` + (d.blocks.length > 1 ? ` (${d.blocks.length - 1} changes)` : "");
    $("#statTrims").textContent = fmt(trims);
    $("#statTime").textContent = minutes < 1 ? "< 1 min" : `≈ ${Math.round(minutes)} min`;

    const notes = [];
    const hoop = hoopSize();
    if (W > hoop.w + 0.5 || H > hoop.h + 0.5) notes.push(`The design is larger than the ${hoop.w} × ${hoop.h} mm hoop. Pick a bigger hoop or reduce the size.`);
    if (W > 240 || H > 240) notes.push("The Janome MB-4S sews up to 240 × 200 mm.");
    if (Math.min(W, H) < 25) notes.push("Very small designs lose detail. Simple, bold artwork works best.");
    if (state.total > 80000) notes.push("High stitch count. Consider lowering the density or the size.");
    if (+$("#density").value < 0.33) notes.push("Very dense fills can make fabric stiff or cause thread breaks.");
    els.notice.hidden = !notes.length;
    els.notice.innerHTML = notes.map((n) => `<p>${n}</p>`).join("");
  }

  /* ------------------------------------------------------------------ *
   * Export
   * ------------------------------------------------------------------ */
  function download(data, filename, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function exportAs(kind) {
    if (!state.design || !state.total) return;
    const base = (els.exportName.value.trim() || "my-design").replace(/[\\/:*?"<>|]+/g, "-");
    const d = state.design;
    try {
      if (kind === "jef") {
        download(SC.formats.writeJEF(d, { hoop: els.hoop.value }), `${base}.jef`, "application/octet-stream");
      } else if (kind === "dst") {
        download(SC.formats.writeDST(d, { name: base }), `${base}.dst`, "application/octet-stream");
      } else if (kind === "exp") {
        download(SC.formats.writeEXP(d), `${base}.exp`, "application/octet-stream");
      } else if (kind === "png") {
        exportPng(base);
        return;
      } else if (kind === "txt") {
        download(threadSheet(base), `${base}-threads.txt`, "text/plain");
      }
      toast(`Saved ${base}.${kind === "txt" ? "txt" : kind}`);
    } catch (e) {
      console.error(e);
      toast("Export failed: " + e.message, true);
    }
  }

  function exportPng(base) {
    const d = state.design;
    const pxPerMm = Math.min(12, 3000 / Math.max(d.widthMm, d.heightMm));
    const margin = 8 * pxPerMm;
    const c = document.createElement("canvas");
    c.width = Math.round(d.widthMm * pxPerMm + margin * 2);
    c.height = Math.round(d.heightMm * pxPerMm + margin * 2);
    const g = c.getContext("2d");
    g.fillStyle = SC.render.fabricPattern(g, els.fabric.value);
    g.fillRect(0, 0, c.width, c.height);
    SC.render.drawStitches(g, d, { scale: pxPerMm, ox: margin, oy: margin });
    c.toBlob((blob) => { download(blob, `${base}-preview.png`); toast(`Saved ${base}-preview.png`); }, "image/png");
  }

  function threadSheet(base) {
    const d = state.design;
    const lines = [
      `StitchCraft thread sheet: ${base}`,
      `Size: ${d.widthMm.toFixed(1)} x ${d.heightMm.toFixed(1)} mm (${(d.widthMm / 25.4).toFixed(2)} x ${(d.heightMm / 25.4).toFixed(2)} in)`,
      `Hoop: ${els.hoop.value.replace("x", " x ")} mm`,
      `Stitches: ${state.total}`,
      `Colors: ${d.blocks.length}`,
      "",
      "Sewing order:",
    ];
    d.blocks.forEach((b, i) => {
      const jan = SC.formats.janomeInfo(b.color);
      let st = 0;
      for (let k = 1; k < b.points.length; k++) if (!b.points[k].j) st++;
      lines.push(`  ${i + 1}. ${SC.render.hex(b.color).toUpperCase()}  ->  Janome ${jan.code} ${jan.name}  (${st} stitches)`);
    });
    lines.push("", "Tip: always test-stitch on scrap fabric with the same stabilizer first.");
    return lines.join("\r\n");
  }

  /* ------------------------------------------------------------------ *
   * Helpers
   * ------------------------------------------------------------------ */
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function fmt(n) { return Math.round(n).toLocaleString(); }
  let toastTimer;
  function toast(msg, isError) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("error", !!isError);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), isError ? 5000 : 2600);
  }
  function setTab(view) {
    state.tab = view;
    $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === view));
    draw();
  }

  /* ------------------------------------------------------------------ *
   * Event wiring
   * ------------------------------------------------------------------ */
  $$('[data-action="upload"]').forEach((b) => b.addEventListener("click", () => els.fileInput.click()));
  $$('[data-action="sample"]').forEach((b) => b.addEventListener("click", loadSample));
  els.fileInput.addEventListener("change", () => { handleFile(els.fileInput.files[0]); els.fileInput.value = ""; });

  // Drag & drop anywhere on the page
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types?.includes("Files")) { dragDepth++; els.wrap.classList.add("dragging"); } });
  window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) els.wrap.classList.remove("dragging"); });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.wrap.classList.remove("dragging");
    const f = e.dataTransfer?.files?.[0];
    if (f) handleFile(f);
  });
  // Paste an image from the clipboard
  window.addEventListener("paste", (e) => {
    const item = Array.from(e.clipboardData?.items || []).find((i) => i.type.startsWith("image/"));
    if (item) handleFile(new File([item.getAsFile()], "pasted-image.png", { type: item.type }));
  });

  // Settings
  for (const id of Object.keys(sliders)) $(`#${id}`).addEventListener("input", () => { updateOutputs(); schedule(); });
  for (const id of ["removeBg", "underlay", "outline"]) $(`#${id}`).addEventListener("change", () => schedule(50));
  els.width.addEventListener("input", () => {
    const w = parseFloat(els.width.value);
    if (w > 0) els.height.value = Math.round(w / state.aspect);
    updateOutputs(); schedule(600);
  });
  els.height.addEventListener("input", () => {
    const h = parseFloat(els.height.value);
    if (h > 0) els.width.value = Math.round(h * state.aspect);
    updateOutputs(); schedule(600);
  });
  $$(".chip[data-width]").forEach((c) => c.addEventListener("click", () => {
    els.width.value = c.dataset.width;
    els.height.value = Math.round(+c.dataset.width / state.aspect);
    updateOutputs(); schedule(50);
  }));
  els.hoop.addEventListener("change", () => {
    if (state.src) fitToHoop();
    updateOutputs();
    state.userView = false;
    schedule(50);
  });
  $("#resetBtn").addEventListener("click", () => {
    els.hoop.value = DEFAULTS.hoop;
    for (const [k, v] of Object.entries(DEFAULTS)) {
      const el = $(`#${k}`);
      if (el.type === "checkbox") el.checked = v; else el.value = v;
    }
    if (state.src) fitToHoop();
    updateOutputs();
    schedule(50);
  });

  // Toolbar
  $$(".tab").forEach((t) => t.addEventListener("click", () => setTab(t.dataset.view)));
  els.fabric.addEventListener("change", () => { state.fabric = null; draw(); });
  els.showJumps.addEventListener("change", draw);
  $("#zoomIn").addEventListener("click", () => { const v = viewSize(); zoomAt(1.25, v.w / 2, v.h / 2); });
  $("#zoomOut").addEventListener("click", () => { const v = viewSize(); zoomAt(0.8, v.w / 2, v.h / 2); });
  $("#zoomFit").addEventListener("click", () => { state.userView = false; fitView(); draw(); });

  // Pan & zoom on the canvas
  els.wrap.addEventListener("wheel", (e) => {
    if (!state.design) return;
    e.preventDefault();
    const r = els.wrap.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  let pan = null;
  els.wrap.addEventListener("pointerdown", (e) => {
    if (!state.design || e.target.closest(".dropzone")) return;
    pan = { x: e.clientX, y: e.clientY, ox: state.view.ox, oy: state.view.oy };
    els.wrap.setPointerCapture(e.pointerId);
    els.wrap.classList.add("panning");
  });
  els.wrap.addEventListener("pointermove", (e) => {
    if (!pan) return;
    state.view.ox = pan.ox + (e.clientX - pan.x);
    state.view.oy = pan.oy + (e.clientY - pan.y);
    state.userView = true;
    draw();
  });
  const endPan = () => { pan = null; els.wrap.classList.remove("panning"); };
  els.wrap.addEventListener("pointerup", endPan);
  els.wrap.addEventListener("pointercancel", endPan);
  els.wrap.addEventListener("dblclick", () => { state.userView = false; fitView(); draw(); });

  // Simulation
  els.playBtn.addEventListener("click", () => (state.sim.playing ? stopSim() : playSim()));
  els.slider.addEventListener("input", () => {
    stopSim();
    state.sim.pos = +els.slider.value;
    if (state.tab !== "stitches") setTab("stitches");
    updateSimLabel();
    draw();
  });
  window.addEventListener("keydown", (e) => {
    if (e.code === "Space" && state.design && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) {
      const r = els.wrap.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight) { e.preventDefault(); state.sim.playing ? stopSim() : playSim(); }
    }
  });

  // Export
  $$("[data-export]").forEach((b) => b.addEventListener("click", () => exportAs(b.dataset.export)));

  new ResizeObserver(resizeCanvas).observe(els.wrap);
  updateOutputs();
  if (location.hash === "#sample") loadSample();
})();
