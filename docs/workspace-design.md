# Compact map workspace

Files is the first item in the navigation rail. GMD-043 restores the earlier
slate/amber palette, contrast, typography, 64 px rail, 380 px desktop panel and
full-bleed map. Compact disclosure and aligned file facts remain. The map is the
main working surface.

## Files

- Expand **Add file**, choose/drop a file, then add/upload it. The upload section
  folds away after completion so the library remains visible.
- Select a filename to inspect its format, size, layer count and upload date.
  Only one file inspector stays open. Long filenames are available in full.
- Use the globe icon to view the first spatial output directly, or **Zoom to
  layer** inside the inspector. Multi-layer files retain independent controls.
- Download the original or an output, change its folder, retry a failure, or
  delete its saved copy from the inspector. Format notes and extents are disclosed
  separately. Shared storage deletion affects the shared file.
- Expand **Map layers** for visibility, opacity, zoom and removal controls.
- Click **ⓘ** on a layer for the right-side [details, histogram rendering and
  raster detection panel](layer-inspector.md).

## Other tools

Classes, processing limits/output formats, logs, export contents and explanatory
text are expandable rather than permanent paragraphs. Short labels, status and
errors remain visible. Invalid processing limits expand the settings that need
attention. The existing feature controls and saved-data formats are retained.

Hover/focus the rail for names. Arrow keys, Home and End navigate its tabs. The
header collapse button gives the map more space; choosing a rail item reopens
the panel. The map center and zoom are preserved. Phone layouts use a bottom
dock and scrollable sheet; short landscape layouts remain usable.

Hover, focus, disclosure and progress use short transitions. Reduced-motion
preferences disable interface animation. Toasts do not intercept navigation or
other controls. Map-height-aware popovers stay inside the available map area.

The stylesheet is maintained in `frontend/workspace.css` and included in the
deployment fingerprint guard. No UI framework or additional startup JavaScript
module was introduced. Storage, GIS processing and inference output are unchanged.

[Task/verification](workspace-design-tasks.md) ·
[Machine-readable checks](gmd-042-verification.json).
