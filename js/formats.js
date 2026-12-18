/* Embroidery file writers: JEF (Janome), DST (Tajima), EXP (Melco/Bernina).
 * Exposes window.SC.formats (works in Node too, for tests).
 *
 * Input "design": { widthMm, heightMm, blocks: [{ color: {r,g,b}, points: [{x,y,j,t}] }] }
 * Points are in mm, origin top-left, y pointing down.
 * JEF layout follows the open-source pyembroidery JefWriter (MIT).
 */
(function (root) {
  "use strict";
  const SC = (root.SC = root.SC || {});

  // Janome thread chart used by JEF files: [hex, name, catalog #]. Index 0 is a placeholder.
  const JANOME_THREADS = [
    null,
    [0x000000, "Black", "002"], [0xffffff, "White", "001"], [0xffff17, "Yellow", "204"],
    [0xff6600, "Orange", "203"], [0x2f5933, "Olive Green", "219"], [0x237336, "Green", "226"],
    [0x65c2c8, "Sky", "217"], [0xab5a96, "Purple", "208"], [0xf669a0, "Pink", "201"],
    [0xff0000, "Red", "225"], [0xb1704e, "Brown", "214"], [0x0b2f84, "Blue", "207"],
    [0xe4c35d, "Gold", "003"], [0x481a05, "Dark Brown", "205"], [0xac9cc7, "Pale Violet", "209"],
    [0xfcf294, "Pale Yellow", "210"], [0xf999b7, "Pale Pink", "211"], [0xfab381, "Peach", "212"],
    [0xc9a480, "Beige", "213"], [0x970533, "Wine Red", "215"], [0xa0b8cc, "Pale Sky", "216"],
    [0x7fc21c, "Yellow Green", "218"], [0xe5e5e5, "Silver Gray", "220"], [0x889b9b, "Gray", "221"],
    [0x98d6bd, "Pale Aqua", "227"], [0xb2e1e3, "Baby Blue", "228"], [0x368ba0, "Powder Blue", "229"],
    [0x4f83ab, "Bright Blue", "230"], [0x386a91, "Slate Blue", "231"], [0x071650, "Navy Blue", "232"],
    [0xf999a2, "Salmon Pink", "233"], [0xf9676b, "Coral", "234"], [0xe3311f, "Burnt Orange", "235"],
    [0xe2a188, "Cinnamon", "236"], [0xb59474, "Umber", "237"], [0xe4cf99, "Blond", "238"],
    [0xffcb00, "Sunflower", "239"], [0xe1add4, "Orchid Pink", "240"], [0xc3007e, "Peony Purple", "241"],
    [0x80004b, "Burgundy", "242"], [0x540571, "Royal Purple", "243"], [0xb10525, "Cardinal Red", "244"],
    [0xcae0c0, "Opal Green", "245"], [0x899856, "Moss Green", "246"], [0x5c941a, "Meadow Green", "247"],
    [0x003114, "Dark Green", "248"], [0x5dae94, "Aquamarine", "249"], [0x4cbf8f, "Emerald Green", "250"],
    [0x007772, "Peacock Green", "251"], [0x595b61, "Dark Gray", "252"], [0xfffff2, "Ivory White", "253"],
    [0xb15818, "Hazel", "254"], [0xcb8a07, "Toast", "255"], [0x986c80, "Salmon", "256"],
    [0x98692d, "Cocoa Brown", "257"], [0x4d3419, "Sienna", "258"], [0x4c330b, "Sepia", "259"],
    [0x33200a, "Dark Sepia", "260"], [0x523a97, "Violet Blue", "261"], [0x0d217e, "Blue Ink", "262"],
    [0x1e77ac, "Sola Blue", "263"], [0xb2dd53, "Green Dust", "264"], [0xf33689, "Crimson", "265"],
    [0xde649e, "Floral Pink", "266"], [0x984161, "Wine", "267"], [0x4c5612, "Olive Drab", "268"],
    [0x4c881f, "Meadow", "269"], [0xe4de79, "Mustard", "270"], [0xcb8a1a, "Yellow Ocher", "271"],
    [0xcba21c, "Old Gold", "272"], [0xff9805, "Honey Dew", "273"], [0xfcb257, "Tangerine", "274"],
    [0xffe505, "Canary Yellow", "275"], [0xf0331f, "Vermilion", "202"], [0x1a842d, "Bright Green", "206"],
    [0x386cae, "Ocean Blue", "222"], [0xe3c4b4, "Beige Gray", "223"], [0xe3ac81, "Bamboo", "224"],
  ];

  function colorDist(c, hex) {
    const r = (hex >> 16) & 255, g = (hex >> 8) & 255, b = hex & 255;
    const rm = (c.r + r) / 2, dr = c.r - r, dg = c.g - g, db = c.b - b;
    return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
  }

  /** Index into JANOME_THREADS of the closest thread (optionally excluding one index). */
  function nearestJanome(color, exclude) {
    let best = 1, bd = Infinity;
    for (let i = 1; i < JANOME_THREADS.length; i++) {
      if (i === exclude) continue;
      const d = colorDist(color, JANOME_THREADS[i][0]);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  function janomeInfo(color) {
    const i = nearestJanome(color);
    const [hex, name, code] = JANOME_THREADS[i];
    return { index: i, name, code, hex: "#" + hex.toString(16).padStart(6, "0") };
  }

  /**
   * Convert a design to absolute machine commands in 0.1 mm units, centred on the design.
   * Adds tie-in / tie-off lock stitches around trims. Types: stitch, jump, trim, color, end.
   */
  function toCommands(design) {
    const cx = design.widthMm / 2, cy = design.heightMm / 2;
    const cmds = [];
    const U = (v) => Math.round(v * 10);
    let cur = { x: 0, y: 0 };
    let lastStitches = []; // recent stitch positions (for tie-off)

    function tieOff() {
      if (lastStitches.length < 2) return;
      const e = lastStitches[lastStitches.length - 1], d = lastStitches[lastStitches.length - 2];
      const len = Math.hypot(e.x - d.x, e.y - d.y);
      if (len < 1) return;
      const k = Math.min(1, 6 / len); // ~0.6 mm back along the last stitch
      const b = { x: Math.round(e.x + (d.x - e.x) * k), y: Math.round(e.y + (d.y - e.y) * k) };
      cmds.push({ type: "stitch", ...b }, { type: "stitch", ...e }, { type: "stitch", ...b }, { type: "stitch", ...e });
    }
    function tieIn(p, next) {
      if (!next) return;
      const len = Math.hypot(next.x - p.x, next.y - p.y);
      if (len < 1) return;
      const k = Math.min(1, 6 / len);
      const f = { x: Math.round(p.x + (next.x - p.x) * k), y: Math.round(p.y + (next.y - p.y) * k) };
      cmds.push({ type: "stitch", ...f }, { type: "stitch", ...p }, { type: "stitch", ...f }, { type: "stitch", ...p });
    }

    design.blocks.forEach((block, bi) => {
      if (bi > 0) {
        tieOff();
        cmds.push({ type: "trim" }, { type: "color" });
        lastStitches = [];
      }
      const pts = block.points;
      let needTieIn = true;
      for (let i = 0; i < pts.length; i++) {
        const p = { x: U(pts[i].x - cx), y: U(pts[i].y - cy) };
        if (pts[i].j) {
          if (pts[i].t && lastStitches.length) { tieOff(); cmds.push({ type: "trim" }); lastStitches = []; needTieIn = true; }
          if (p.x !== cur.x || p.y !== cur.y) cmds.push({ type: "jump", ...p });
          cur = p;
          continue;
        }
        if (needTieIn) {
          // Lock the thread at the start of each run.
          tieIn(cur, p);
          needTieIn = false;
        }
        cmds.push({ type: "stitch", ...p });
        lastStitches.push(p);
        if (lastStitches.length > 2) lastStitches.shift();
        cur = p;
      }
    });
    tieOff();
    cmds.push({ type: "end" });
    return cmds;
  }

  /** Turn absolute commands into relative moves no longer than maxStep (in each axis). */
  function relativeMoves(cmds, maxStep) {
    const out = [];
    let x = 0, y = 0;
    for (const c of cmds) {
      if (c.type !== "stitch" && c.type !== "jump") { out.push({ type: c.type, dx: 0, dy: 0 }); continue; }
      const dx = c.x - x, dy = c.y - y;
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / maxStep));
      let px = 0, py = 0;
      for (let i = 1; i <= n; i++) {
        const tx = Math.round((dx * i) / n), ty = Math.round((dy * i) / n);
        out.push({ type: c.type, dx: tx - px, dy: ty - py });
        px = tx; py = ty;
      }
      x = c.x; y = c.y;
    }
    return out;
  }

  function extents(cmds) {
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    for (const c of cmds) {
      if (c.type !== "stitch" && c.type !== "jump") continue;
      if (c.x < minX) minX = c.x; if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y; if (c.y > maxY) maxY = c.y;
    }
    return { minX, maxX, minY, maxY };
  }

  class ByteWriter {
    constructor() { this.bytes = []; }
    u8(v) { this.bytes.push(v & 255); }
    i8(v) { this.bytes.push((v < 0 ? v + 256 : v) & 255); }
    i32(v) { for (let i = 0; i < 4; i++) this.bytes.push((v >> (8 * i)) & 255); }
    ascii(s) { for (const ch of s) this.bytes.push(ch.charCodeAt(0) & 255); }
    toUint8() { return Uint8Array.from(this.bytes); }
  }

  /* ----------------------------- JEF ----------------------------- */
  const JEF_HOOPS = { "110x110": 0, "50x50": 1, "140x200": 2, "126x110": 3, "200x200": 4 };

  function jefHoopCode(widthU, heightU, preferred) {
    // Use the chosen hoop if the design fits, otherwise the smallest standard hoop that does.
    const fits = (w, h) => widthU <= w * 10 && heightU <= h * 10;
    if (preferred && JEF_HOOPS[preferred] !== undefined) {
      const [pw, ph] = preferred.split("x").map(Number);
      if (fits(pw, ph)) return JEF_HOOPS[preferred];
    }
    if (widthU < 500 && heightU < 500) return 1;
    if (widthU < 1260 && heightU < 1100) return 3;
    if (widthU < 1400 && heightU < 2000) return 2;
    return 4;
  }

  function writeJEF(design, opts = {}) {
    const cmds = toCommands(design);
    const moves = relativeMoves(cmds, 127);
    const TRIM_JUMPS = 3;

    // Thread palette (avoid two consecutive blocks mapping to the same Janome color).
    const palette = [];
    let lastIdx = null, lastColor = null;
    design.blocks.forEach((b) => {
      let idx = nearestJanome(b.color);
      const same = lastColor && lastColor.r === b.color.r && lastColor.g === b.color.g && lastColor.b === b.color.b;
      if (idx === lastIdx && !same) idx = nearestJanome(b.color, idx);
      palette.push(idx);
      lastIdx = idx; lastColor = b.color;
    });
    const colorCount = Math.max(1, palette.length);
    if (!palette.length) palette.push(1);

    let pointCount = 1; // END
    for (const m of moves) {
      if (m.type === "stitch") pointCount += 1;
      else if (m.type === "jump" || m.type === "color") pointCount += 2;
      else if (m.type === "trim") pointCount += 2 * TRIM_JUMPS;
    }

    const ext = extents(cmds);
    const designW = ext.maxX - ext.minX, designH = ext.maxY - ext.minY;
    const halfW = Math.round(designW / 2), halfH = Math.round(designH / 2);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

    const w = new ByteWriter();
    w.i32(0x74 + colorCount * 8); // offset to stitch data
    w.i32(0x14);                  // flags
    w.ascii(date);                // 14 bytes
    w.u8(0); w.u8(0);
    w.i32(colorCount);
    w.i32(pointCount);
    w.i32(jefHoopCode(designW, designH, opts.hoop));
    w.i32(halfW); w.i32(halfH); w.i32(halfW); w.i32(halfH); // extents from centre
    const edge = (hw, hh) => {
      const x = hw - halfW, y = hh - halfH;
      if (Math.min(x, y) >= 0) { w.i32(x); w.i32(y); w.i32(x); w.i32(y); }
      else { w.i32(-1); w.i32(-1); w.i32(-1); w.i32(-1); }
    };
    edge(550, 550);   // 110 × 110 hoop
    edge(250, 250);   // 50 × 50 hoop
    edge(700, 1000);  // 140 × 200 hoop
    edge(700, 1000);  // custom hoop
    for (const t of palette) w.i32(t);
    for (let i = 0; i < colorCount; i++) w.i32(0x0d);

    for (const m of moves) {
      if (m.type === "stitch") { w.i8(m.dx); w.i8(-m.dy); }
      else if (m.type === "jump") { w.u8(0x80); w.u8(0x02); w.i8(m.dx); w.i8(-m.dy); }
      else if (m.type === "color") { w.u8(0x80); w.u8(0x01); w.i8(0); w.i8(0); }
      else if (m.type === "trim") { for (let i = 0; i < TRIM_JUMPS; i++) { w.u8(0x80); w.u8(0x02); w.u8(0); w.u8(0); } }
      else if (m.type === "end") break;
    }
    w.u8(0x80); w.u8(0x10);
    return w.toUint8();
  }

  /* ----------------------------- DST ----------------------------- */
  function dstRecord(dx, dy, kind) {
    let b0 = 0, b1 = 0, b2 = 0;
    if (kind === "color") return [0, 0, 0xc3];
    if (kind === "end") return [0, 0, 0xf3];
    let x = dx, y = -dy; // DST y axis points up
    b2 |= 0x03;
    if (kind === "jump") b2 |= 0x80;
    if (x > 40) { b2 |= 0x04; x -= 81; }
    if (x < -40) { b2 |= 0x08; x += 81; }
    if (x > 13) { b1 |= 0x04; x -= 27; }
    if (x < -13) { b1 |= 0x08; x += 27; }
    if (x > 4) { b0 |= 0x04; x -= 9; }
    if (x < -4) { b0 |= 0x08; x += 9; }
    if (x > 1) { b1 |= 0x01; x -= 3; }
    if (x < -1) { b1 |= 0x02; x += 3; }
    if (x > 0) { b0 |= 0x01; x -= 1; }
    if (x < 0) { b0 |= 0x02; x += 1; }
    if (y > 40) { b2 |= 0x20; y -= 81; }
    if (y < -40) { b2 |= 0x10; y += 81; }
    if (y > 13) { b1 |= 0x20; y -= 27; }
    if (y < -13) { b1 |= 0x10; y += 27; }
    if (y > 4) { b0 |= 0x20; y -= 9; }
    if (y < -4) { b0 |= 0x10; y += 9; }
    if (y > 1) { b1 |= 0x80; y -= 3; }
    if (y < -1) { b1 |= 0x40; y += 3; }
    if (y > 0) { b0 |= 0x80; y -= 1; }
    if (y < 0) { b0 |= 0x40; y += 1; }
    return [b0, b1, b2];
  }

  function writeDST(design, opts = {}) {
    const cmds = toCommands(design);
    const moves = relativeMoves(cmds, 121);
    const records = [];
    for (const m of moves) {
      if (m.type === "stitch" || m.type === "jump") records.push(dstRecord(m.dx, m.dy, m.type));
      else if (m.type === "trim") records.push(dstRecord(2, 2, "jump"), dstRecord(-4, -4, "jump"), dstRecord(2, 2, "jump"));
      else if (m.type === "color") records.push(dstRecord(0, 0, "color"));
    }
    records.push(dstRecord(0, 0, "end"));
    const ext = extents(cmds);
    const label = (opts.name || "design").replace(/[^\x20-\x7e]/g, "").slice(0, 16).padEnd(16, " ");
    const n5 = (v) => String(v).padStart(5, " ");
    const header =
      `LA:${label}\r` +
      `ST:${String(records.length).padStart(7, " ")}\r` +
      `CO:${String(Math.max(0, design.blocks.length - 1)).padStart(3, " ")}\r` +
      `+X:${n5(ext.maxX)}\r-X:${n5(-ext.minX)}\r` +
      `+Y:${n5(-ext.minY)}\r-Y:${n5(ext.maxY)}\r` + // y flipped: up is positive
      `AX:+${n5(0)}\rAY:+${n5(0)}\rMX:+${n5(0)}\rMY:+${n5(0)}\rPD:******\r\x1a`;
    const w = new ByteWriter();
    w.ascii(header);
    while (w.bytes.length < 512) w.u8(0x20);
    for (const r of records) r.forEach((b) => w.u8(b));
    return w.toUint8();
  }

  /* ----------------------------- EXP ----------------------------- */
  function writeEXP(design) {
    const moves = relativeMoves(toCommands(design), 127);
    const w = new ByteWriter();
    for (const m of moves) {
      if (m.type === "stitch") { w.i8(m.dx); w.i8(-m.dy); }
      else if (m.type === "jump") { w.u8(0x80); w.u8(0x04); w.i8(m.dx); w.i8(-m.dy); }
      else if (m.type === "color") { w.u8(0x80); w.u8(0x01); w.u8(0); w.u8(0); }
    }
    return w.toUint8();
  }

  SC.formats = { writeJEF, writeDST, writeEXP, toCommands, janomeInfo, nearestJanome, JANOME_THREADS };
})(typeof window !== "undefined" ? window : globalThis);
