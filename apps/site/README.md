# The site

The landing page for Wingman, with a simulator of the glasses in it. You say who is in front of you and what you want, the brief arrives on a pair of G2 glasses on the page, and the cues and the debrief follow.

## What runs in the simulator

The simulator runs the project's own code in your browser, and nothing leaves the page.

- The glasses side is the plugin's real reducer and screens from `apps/glasses`.
- The relay is the scripted stand-in in `apps/glasses/src/relay/fixture-link.ts`, the same one the plugin's tests and its built-in sample use, so the briefs, cues and debriefs it shows are sample data.
- The lens is drawn on a canvas by `src/lens`. [`src/lens/README.md`](src/lens/README.md) has the measurements.
- The simulator's microphone is a text box.

`src/sim` wires the plugin and the stand-in relay together in the page.

## Run it

Run these from `apps/site`, after `pnpm install` at the repository's root.

```
pnpm dev        # the site on http://127.0.0.1:5400
pnpm build      # writes dist/
pnpm preview    # serves dist/
pnpm test       # the site's tests
```

`node scripts/shot.mjs <url> <out.png> --width 1440 --height 900` screenshots a page in headless Chromium. The first time, run `pnpm exec playwright install chromium-headless-shell`.

[DESIGN.md](DESIGN.md) has the rules the page was designed to.

## Images and the lens typeface

> [!NOTE]
> The repository's license doesn't cover the files in this section. They belong to Even Realities.

The pictures of the G2 glasses and the R1 ring under `public/media/even/` are Even Realities' own product images, from evenrealities.com. They're used here to present an entry in Even Realities' hackathon for the G2.

| File | Source |
| --- | --- |
| `g2-front.webp`, and the crops of it in `hero/` | `https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-g2-a-smart-glasses-front-view-closed-grey.png` |
| `r1-ring.webp` | `https://cdn.shopify.com/s/files/1/0600/4513/1891/files/even-r1-smart-ring-side-angle-view.png` |
| `g2-display-module.webp` | `https://cdn.sanity.io/images/wfyhg2qw/production/895e890729aa8d708c4de3f172d0ab9f8e56337d-5600x4000.jpg` |

The lens's typeface is in `src/lens/font-data.ts`. Its glyphs were read out of the Even Hub simulator, `@evenrealities/evenhub-simulator` 0.9.5, with `src/lens/extract-font.py`. The typeface is Even Realities'.
