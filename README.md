# StitchCraft — Embroidery Digitizer

A browser-based embroidery digitizer. Upload an **SVG, PNG or JPG**, tune the settings, watch a stitch-by-stitch simulation, and export a machine file. Built for the **Janome MB-4S** (JEF), and it also writes DST and EXP.

Everything runs in the browser, so images are never uploaded anywhere. The site has no build step, no dependencies and no server code.

## Features

- **Inputs:** SVG, PNG, JPG (also WebP/GIF). Drag and drop, paste from the clipboard, or use the file picker.
- **Automatic color reduction** to 1–12 thread colors, with background removal, edge smoothing and speck cleanup.
- **Stitch generation:** tatami fill with staggered stitches, adjustable angle, density and stitch length, plus pull compensation, underlay and an optional edge run.
- **Smart pathing:** serpentine rows, travel stitches inside shapes, jumps and trims between separate areas, and tie-in/tie-off lock stitches.
- **Preview:** a realistic thread render on your choice of fabric, a hoop outline, an original/color-map/stitches view, zoom and pan, and a **stitch simulator** with play, scrub and speed controls.
- **Threads:** each color is matched to the nearest **Janome thread** (name and number). You can recolor, reorder or skip colors.
- **Exports:**
  - **JEF** (Janome MB-4S, Memory Craft, Skyline), with Janome thread colors and hoop code
  - **DST** (Tajima)
  - **EXP** (Melco/Bernina)
  - **PNG** preview
  - **TXT** thread sheet
- **Hoops:** 50×50, 126×110, 140×200, 200×200 and 240×200 mm (MB-4S max), with warnings when a design doesn't fit.

## Run it locally

Open `index.html` in a browser, or serve the folder (recommended):

```bash
python -m http.server 8000
# then open http://localhost:8000
```

Add `#sample` to the URL (`http://localhost:8000/#sample`) to load the demo design automatically.

## Host it free on GitHub Pages

1. Push this repo to GitHub. The repo must be **public** for free Pages hosting.
2. On GitHub, open **Settings → Pages**.
3. Under **Build and deployment**, set **Source: Deploy from a branch**, **Branch: `main`**, **Folder: `/ (root)`**, then click **Save**.
4. After a minute or two the site is live at `https://<your-username>.github.io/<repo-name>/`.

The `.nojekyll` file tells GitHub Pages to serve the files exactly as they are.

## Getting a design onto the Janome MB-4S

1. Export **JEF**, and choose the hoop you'll use before exporting.
2. Copy the `.jef` file to a USB stick (FAT32).
3. On the machine, open the USB/external memory screen and load the design.
4. Use the TXT thread sheet to set up your needles in sewing order.

Always test-stitch on scrap fabric with the same stabilizer first.

## Project layout

```
index.html          Page markup (landing page + studio)
css/styles.css      Styles
js/imageio.js       File loading (SVG normalization) and rasterizing
js/quantize.js      Color reduction (k-means), background removal, region cleanup
js/digitize.js      Stitch generation: fill, underlay, edge run, pathing
js/formats.js       JEF / DST / EXP writers and Janome thread chart
js/render.js        Thread-realistic preview rendering
js/app.js           UI controller, simulator, exports
assets/favicon.svg  Logo
```

The JEF layout and Janome thread chart follow the open-source [pyembroidery](https://github.com/EmbroidePy/pyembroidery) project (MIT).

## Ideas for next steps

- Satin stitches for narrow shapes and borders
- Text-to-embroidery with fonts
- More output formats (PES for Brother, VP3, XXX)
