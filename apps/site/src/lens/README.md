# The lens renderer

`LensView` draws a page the way the Even Hub simulator 0.9.5 draws the G2's lens. The renderer
came from the OnCall HUD site, where it was checked pixel for pixel against the simulator's
screenshots. It hasn't been checked that way against Wingman's screens.

- `page.ts`: the `Page` the renderer takes, and `toPage(spec, screen)`, which turns the
  `PageSpec` that the plugin's `render` returns into one.
- `draw.ts`: `rasterize(page)` composites the containers into a 576 x 288 grey framebuffer as
  LVGL does; `drawPage(ctx, page, { glow })` paints it as green light on a transparent canvas of
  any size. No React.
- `font.ts`, `font-data.ts`: the lens font and LVGL's text layout (advances, kerning, wrapping).
- `samples.ts`: real pages from the plugin's reducer and screens, at a fixed clock.

## What the simulator does, as measured

- **Ink.** Every lit pixel is pure green (`#00ff00`); brightness is alpha. The framebuffer is 4
  bits a pixel, and level L shows at alpha `0 96 131 157 179 197 214 230 244 255 ...` (level 9
  and above are full).
- **Text brightness** 0-4 draws in grey level 2, 4, 5, 7 or 9. Antialiased glyph edges mix as
  LVGL does, `(grey x opacity) >> 8`.
- **Borders**: the border's colour is a 4-bit level.
- **Text**: line height 27, baseline 22 px below the line's top, no inset unless the container
  has a border (then border width plus padding). Glyphs are clipped to the container box.

## The font

The simulator has no font file. Its fonts are LVGL bitmap fonts compiled into the binary.
`extract-font.py` read the glyphs for printable ASCII, with their advances and class kerning, out
of the simulator binary into `font-data.ts`; nothing else is taken from it. The plugin reduces
every line to ASCII before it draws it (`lensAscii` in `packages/shared/src/lens.ts`), so ASCII
is all the lens needs. The simulator's npm package (`@evenrealities/evenhub-simulator` and the
platform binaries) is published under the MIT license. The typeface is Even Realities'.

## Not modelled

The scrollbar the simulator draws when a container's text overflows, list containers, and the
system overlay.
