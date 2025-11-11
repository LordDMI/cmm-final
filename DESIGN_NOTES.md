Design notes — snapshot
=======================

Date: 2025-11-10
Status: Logic complete; design work starts now

Summary
-------
This file captures the current project structure and conventions so design iterations can proceed without re-auditing code.

Key files
---------
- `app.py` — Flask server. Handles upload, transcode (background thread using ffmpeg/ffprobe), serves `meta.json`, `poster.jpg`, `index.json` (or synthesizes one), and segments under `/job/<id>/<res>/<file>`.
- `templates/upload.html` — Upload form (file, title, seglen). Polls `/job/<id>/index.json` and redirects to `/watch?id=<job>` when ready.
- `templates/watch.html` — Watch page with `<video id="v">`, quality selector (`#qual`), segment info (`#info`), and playlist (`#list`). `JOB_ID` injected into JS via template.
- `static/js/player.js` — Client playback logic. Uses sequential src-swapping (no MSE). Key functions: `loadPlaylist()`, `loadVideo(id)`, `initSequentialPlayer()`, `loadSegment(targetSeg, playAfter, offset)`. Uses `_pendingLoadId` monotonic id to avoid race conditions on rapid quality changes.
- `static/css/watch.css` and `static/css/upload.css` — Current styling and layout. Simple, dark theme for watch page, light for upload page.

Design constraints and invariants
-------------------------------
- No external JS/CSS libraries. Keep pure HTML/CSS/vanilla JS.
- Backend logic is complete and stable: do not change endpoints or JSON schema unless necessary. `meta.json` includes `seglen` which client uses for time calculations.
- Segment files are plain `.mp4` fragments produced by ffmpeg with audio and reset timestamps for browser compatibility.

UI elements to consider for design
---------------------------------
- Header/nav: 2 buttons (Upload, Watch) present on both pages.
- Upload page: file input, numeric `seglen`, title field, Upload button, textual log area.
- Watch page: large centered video, native controls allowed, a `select#qual` for quality, `#info` for current segment index, and a right-side playlist panel with poster thumbnails.

Design goals / suggestions
--------------------------
- Create a cohesive theme (colors, fonts, spacing) across upload/watch pages.
- Improve visual hierarchy: larger player, clearer playlist cards, active state for current video.
- Make watch page responsive: video scales, playlist collapses under small widths.
- Style form controls and nav buttons to feel modern and consistent.
- Subtle micro-interactions: hover states, focus outlines for accessibility, fade transitions for playlist selection and quality change.
- Consider CSS variables (in a new `static/css/theme.css`) so theme switches are easy.

Where to implement changes
-------------------------
- Prefer edits to `static/css/*.css`. If adding new shared variables, create `static/css/theme.css` and import it in templates before the page-specific CSS.
- Keep HTML templates minimal; most visual changes should be CSS-only. Small structural tweaks to templates are OK if needed (e.g., adding wrappers or utility classes).
- JavaScript should remain unchanged unless the design requires new UI hooks (IDs/classes). Avoid changing player logic.

Next steps (pick one to start)
-----------------------------
- Option A: Visual theme (colors, fonts, CSS variables) — a single-file change plus minor template includes.
- Option B: Watch page layout refresh — redesign playlist cards, spacing, responsive breakpoints.
- Option C: Player chrome and control styling — customize the surrounding UI (not native controls) and polish transitions.

If you'd like, I can start with Option A (theme) and implement a `theme.css` with CSS variables, fonts (system + optional Google fallback), and update `upload.html` and `watch.html` to include it.

Notes
-----
- FFmpeg/ffprobe are required at runtime; design edits don't affect backend needs.
- Tests: visual changes will be manual browser checks. I can add a small list of visual test steps if desired.

End of snapshot.
