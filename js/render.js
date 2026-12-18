/* Realistic stitch preview rendering. Exposes window.SC.render */
(function () {
  "use strict";
  const SC = (window.SC = window.SC || {});

  const hex = (c) => "#" + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("");
  const mix = (c, t, k) => ({
    r: Math.round(c.r + (t.r - c.r) * k), g: Math.round(c.g + (t.g - c.g) * k), b: Math.round(c.b + (t.b - c.b) * k),
  });
  const luminance = (c) => (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;

  function countStitches(design) {
    let n = 0;
    for (const b of design.blocks) for (let i = 1; i < b.points.length; i++) if (!b.points[i].j) n++;
    return n;
  }

  /**
   * Draw stitches. view = { scale (px per mm), ox, oy }.
   * opts = { upTo (number of stitches to draw), showJumps }
   * Returns the needle position {x, y, block} of the last stitch drawn.
   */
  function drawStitches(ctx, design, view, opts = {}) {
    const { scale: s, ox, oy } = view;
    const limit = opts.upTo == null ? Infinity : opts.upTo;
    const lw = Math.max(0.7, 0.42 * s); // thread is ~0.4 mm thick
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    let count = 0, needle = null;

    const CHUNK = 120; // paint in sewing order so later stitches cover earlier ones
    for (let bi = 0; bi < design.blocks.length && count < limit; bi++) {
      const block = design.blocks[bi];
      const c = block.color;
      const bodyColor = hex(mix(c, { r: 0, g: 0, b: 0 }, 0.12));
      const shineColor = hex(mix(c, { r: 255, g: 255, b: 255 }, luminance(c) > 0.8 ? 0.6 : 0.35));
      let body = new Path2D(), shine = new Path2D(), n = 0;
      const jumps = new Path2D();
      const flush = () => {
        if (!n) return;
        ctx.strokeStyle = "rgba(0,0,0,0.25)";
        ctx.lineWidth = lw * 1.3;
        ctx.stroke(body);
        ctx.strokeStyle = bodyColor;
        ctx.lineWidth = lw;
        ctx.stroke(body);
        ctx.strokeStyle = shineColor;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = lw * 0.3;
        ctx.stroke(shine);
        ctx.globalAlpha = 1;
        body = new Path2D(); shine = new Path2D(); n = 0;
      };
      let px = null, py = null;
      for (let i = 0; i < block.points.length && count < limit; i++) {
        const p = block.points[i];
        const X = ox + p.x * s, Y = oy + p.y * s;
        if (p.j || px === null) {
          if (px !== null && opts.showJumps) { jumps.moveTo(px, py); jumps.lineTo(X, Y); }
        } else {
          body.moveTo(px, py); body.lineTo(X, Y);
          // highlight on the middle of each stitch gives a thread sheen
          const dx = X - px, dy = Y - py;
          shine.moveTo(px + dx * 0.22, py + dy * 0.22 - lw * 0.12);
          shine.lineTo(px + dx * 0.78, py + dy * 0.78 - lw * 0.12);
          count++;
          if (++n >= CHUNK) flush();
        }
        px = X; py = Y;
      }
      flush();
      if (px !== null) needle = { x: px, y: py, block: bi };
      if (opts.showJumps) {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = "rgba(220, 38, 38, .85)";
        ctx.lineWidth = 1;
        ctx.stroke(jumps);
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
    return needle;
  }

  function drawNeedle(ctx, needle, color) {
    const { x, y } = needle;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,.85)";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = hex(color);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 14, y); ctx.lineTo(x + 14, y);
    ctx.moveTo(x, y - 14); ctx.lineTo(x, y + 14);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(31,29,43,.8)";
    ctx.stroke();
    ctx.restore();
  }

  /** Small repeating canvas that looks like woven fabric. */
  function fabricPattern(ctx, color) {
    const c = document.createElement("canvas");
    c.width = c.height = 8;
    const g = c.getContext("2d");
    g.fillStyle = color;
    g.fillRect(0, 0, 8, 8);
    const dark = luminance(hexToRgb(color)) < 0.4;
    g.fillStyle = dark ? "rgba(255,255,255,.05)" : "rgba(0,0,0,.045)";
    g.fillRect(0, 0, 8, 1); g.fillRect(0, 4, 8, 1);
    g.fillRect(0, 0, 1, 8); g.fillRect(4, 0, 1, 8);
    return ctx.createPattern(c, "repeat");
  }

  function hexToRgb(h) {
    const v = parseInt(h.slice(1), 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
  }

  SC.render = { drawStitches, drawNeedle, fabricPattern, countStitches, hex, hexToRgb, luminance };
})();
