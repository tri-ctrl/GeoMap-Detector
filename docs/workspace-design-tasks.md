# GMD-042 — Minimal map workspace

## Direction

Use a Swiss grid with restrained typography, neutral surfaces, a floating icon
rail and small bento groups. The map stays the primary canvas. Files is the first
navigation item. Each upload is a compact selectable row with details, outputs
and actions available on demand. Explanations and advanced controls are disclosed
when needed; errors, progress and meaningful status remain accessible.

## Work

- [x] Consolidate styles and build the desktop/mobile workspace, rail and map dock.
- [x] Put Files first; implement selectable upload details and a direct map action.
- [x] Simplify copy and group secondary controls across all feature panels.
- [x] Add restrained hover/focus/selection motion and reduced-motion support.
- [x] Verify file processing/map actions, keyboard access, mobile/dark layouts and
  existing startup/map/data regressions.
- [x] Record visual/functional evidence and stage the implementation.

Preserve saved catalogs, storage/processing modes, GIS output and existing feature
controls. No changes to reference services or public hosting are required.

Implemented and locally verified with 377 JavaScript and 25 Python checks,
native local/SeaweedFS Files workflows, file-inspector keyboard/quick-map/focus
checks, desktop/dark/390 px/short-landscape layout checks, and saved editing,
search, scene, timeline and startup regressions. Screenshots were inspected and
are available in ignored `outputs/workspace-design/`. The new workspace native
check is part of Pages CI. Test data/imagery are synthetic; screenshots are not
live-site or positional-accuracy evidence. Public Pages publication remains pending.
