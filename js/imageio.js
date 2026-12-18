/* Image loading & rasterizing. Exposes window.SC.image */
(function () {
  "use strict";
  const SC = (window.SC = window.SC || {});

  /** SVGs without width/height render at 0×0 or 300×150 in some browsers: give them explicit dimensions. */
  function normalizeSvg(text) {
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
    return new XMLSerializer().serializeToString(svg);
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
    let blob = file;
    if (isSvg) {
      const text = await file.text();
      blob = new Blob([normalizeSvg(text)], { type: "image/svg+xml" });
    } else if (!/^image\//.test(file.type) && !/\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) {
      throw new Error("Unsupported file type. Please use SVG, PNG or JPG.");
    }
    const url = URL.createObjectURL(blob);
    const img = await loadFromUrl(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("This image has no size.");
    return { img, url, name: file.name };
  }

  async function loadSvgString(text, name) {
    const blob = new Blob([normalizeSvg(text)], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const img = await loadFromUrl(url);
    return { img, url, name };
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
