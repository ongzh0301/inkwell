# Inkwell Notes

Handwritten notes for iPad and Apple Pencil. It's a web app that you add to the home screen: free, no App Store, no 7-day expiry, and it works offline.

Your notes are saved **only on your iPad** (inside the app). They are never uploaded anywhere, including GitHub.

## Features

**Library**
- Subjects (colour-coded) in a sidebar, plus All Notes and Unfiled
- Search by title, sort by date edited, date created or name
- **New Note** opens a quick sheet: name (today's date filled in), subject, and paper. It remembers the paper
  you used last, so usually you just tap **Create note** (or double-tap a template)

**Made for the Pencil**
- **Press and hold** the Pencil still for a moment: a tool wheel opens under it. Tap a tool, or slide onto one
  and lift. The centre button switches back to your previous tool. (Right-click does the same with a mouse.)
- **Favourites dock** on the side of the page: your saved pens and highlighters, one tap each.
  Tap **+** to save the current pen; press and hold a favourite to replace, move or remove it.
  Drag or flick the dock anywhere and let go: it glides to the nearest side (left or right) at that height,
  like a dock snapping into place. The arrow tucks it into a small tab. It fades out while you write.
  Note settings has one switch to show or hide it.
- **Finger double-tap** switches back to the previous tool (web apps can't use the Pencil's own double-tap).
- **Scribble to erase**: scratch back and forth over writing to delete it.
- **Hover preview** (iPads with Pencil hover): a dot shows the pen's size and colour before you touch.
- **Pressure sensitivity**: Light, Normal or Firm. Styluses with an eraser end (Surface, Wacom) erase with it.

**Writing and drawing**
- **Hand** tool: drag to scroll without drawing; tap anything to pick it, then drag to move it, drag the corner
  to resize, drag the round handle above it to **rotate** (snaps to 0°/45°/90°), tap a colour to recolour,
  or ⋯ for cut/copy/duplicate/flashcard; tap tape to reveal/hide;
  tap writing while a recording plays to jump the audio there
- Pen types: **Fineliner** (even), **Pen** (pressure), **Brush** (strong pressure, thin tips)
- **Pencil** tool (next to the pen): soft graphite grain, its own colours, sizes, opacity and smoothing
- Tap the selected size again for a panel with a size slider, pen type and **smoothing** (stabiliser)
- Tap the rainbow colour for a 32-colour picker, any custom colour, and pen **opacity**
- Pen with Apple Pencil pressure, highlighter (sits under the ink), typed text, pictures from Photos/Files/camera
- Trace a photo: put a picture under the page (faded, like a photo under paper), drag, resize or rotate it, tap **Done**, then draw over it. The picture button changes its strength, hides it, moves it or removes it. It stays out of the way of the lasso and is left out of PDFs
- Eraser: *Whole stroke* or *Precise* (erases just the part you touch)
- **Draw and hold** to snap a rough line, circle, oval, rectangle, triangle or zig-zag into a clean shape;
  keep the pen down and move it to resize or re-angle the shape, lift to place it
- **Theme** switch (sun = light, moon = dark) at the bottom of the sidebar (and "Match iPad" in Note settings); in dark mode pages
  turn dark and black ink shows white, while PDFs and flashcards stay on white paper
- Lasso: move, resize (corner handle), cut, copy, paste, duplicate, delete, recolour; drag a selection onto
  another page to move it there; tap empty space for **Select all** / **Paste**
- Text boxes: drag the handle on the right edge to change the width
- Paper templates: Lined, **Cornell** (cues / notes / summary), Grid, Dotted, **To-do** (checkboxes), Blank,
  in white, cream, yellow or gray
- Pages sidebar: jump to a page, add, duplicate, reorder, bookmark, delete
- Palm rejection; one finger scrolls, two fingers zoom; **two-finger tap = undo**, **three-finger tap = redo**

**Audio recording synced to your notes**
- Tap the mic to record a lecture while you write
- Play it back: writing appears as it was written, and tapping a line with your finger jumps the audio to that moment
- 1×–2× speed, skip ±15 s

**Review / study**
- **Flashcards**: lasso a question → *Flashcard* → lasso the answer (or type it)
- **Spaced repetition**: rate each card Again / Hard / Good / Easy and it comes back at the right time;
  the **Review** section in the library shows everything due across all subjects
- **Study tape**: cover key words with tape, tap to peek, *Hide all* to test yourself again

**Sharing and safety**
- Save as PDF / print, back up and import notes (including pictures, audio and flashcards)

## Put it on your iPad (one time, about 10 minutes)

1. **Create a GitHub account** at github.com (free).
2. **Create a repository**: click **+** → **New repository**, name it `inkwell`, choose **Public**, then click **Create repository**.
   (GitHub Pages is free for public repositories. Only the app's code is public; your notes are not in it.)
3. **Upload the files**: on the new repository page, click **uploading an existing file**. Drag in everything inside this folder
   (`index.html`, `manifest.webmanifest`, `sw.js`, and the `css`, `js` and `icons` folders), then click **Commit changes**.
   You don't need to upload `tools`, `.claude` or this README.
4. **Turn on GitHub Pages**: open **Settings** → **Pages**. Under *Build and deployment*, set Source to **Deploy from a branch**,
   Branch to **main** and folder to **/ (root)**, then click **Save**.
   After about a minute, the page shows your link: `https://YOUR-USERNAME.github.io/inkwell/`
5. **On the iPad**, open that link in **Safari**, tap the **Share** button, then **Add to Home Screen** → **Add**.
6. Open **Inkwell** from the home screen. It now runs full screen like a normal app and works without internet.

## Updating the app

Upload the changed files to the same repository again (GitHub replaces the old ones). Close Inkwell on the iPad
(swipe it away) and open it again while online. It loads the new version by itself, and your notes stay.

## Back up your notes

Notes live inside the app on the iPad. **Deleting the home-screen app deletes its notes.**
Use **Back up all** on the notebook list now and then, and save the file to iCloud Drive / Files.
To restore, tap **Import** and pick that file.

## Try it on the iPad before hosting (optional)

On the PC, in this folder:

```powershell
python -m http.server 8123 --bind 0.0.0.0
```

Find the PC's IP address with `ipconfig` (e.g. `192.168.1.20`). On the iPad, on the same Wi-Fi, open
`http://192.168.1.20:8123` in Safari. Allow Python through Windows Firewall if asked.
Offline mode only works from the real `https://` link, but drawing works the same way here.

## Tuning how the pen feels

In `js/ink.js`:

- `STREAMLINE` (default `0.4`): higher = smoother lines but a little more lag; lower = rawer and quicker.
- `PRESSURE_SMOOTH`: how fast line width follows pressure.
- `radiusFn`: how pressure maps to thickness.

## Project layout

```
index.html            page structure
css/app.css           styles
js/ink.js             pen engine: smoothing, pressure, stroke shapes
js/shapes.js          draw-and-hold shape snapping
js/theme.js           light / dark / auto appearance
js/popover.js         small panels (colour picker, size, sort menu)
js/pen.js             favourites dock, tool wheel, previous tool, scribble detection
js/items.js           typed text, pictures, study tape
js/core.js            editor state, camera, undo, saving
js/editor.js          canvas, Pencil and finger input, tools, selection, toolbar
js/pages-panel.js     page thumbnails sidebar
js/recorder.js        audio recording and synced playback
js/study.js           flashcards and tape inside a note
js/review.js          flashcard review screen
js/srs.js             spaced-repetition scheduling
js/library.js         subjects, notes grid, Review section
js/db.js              storage on the device (IndexedDB)
js/export.js          backup, import, PDF
sw.js                 offline support
tools/make-icons.mjs  regenerates the icons: node tools/make-icons.mjs
```

Audio recording needs the real `https://` link (GitHub Pages); it won't work from the Wi-Fi test address.
