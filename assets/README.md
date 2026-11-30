# Assets

| Folder | Content |
| --- | --- |
| `brand/logo/` | Official logo sources (SVG, text converted to paths) and PNG exports: `scrollkit-mark`, `scrollkit-horizontal-{dark,light}` (suffix = background), `scrollkit-lockup-{dark,light}` (with tagline), `mark-{gradient,flat,outline,dark}`, `app-icon-{dark,light,outline}`. |
| `brand/icons/` | `icon{16,32,48,64,128,256,512,1024}.png` at exact sizes (16 and 32 are simplified on purpose), `favicon.svg`, `favicon.ico`. |
| `brand/banners/` | README banners 1600×600 and 3200×1200 (`readme-ice`, `readme-monochrome`) with SVG sources. |
| `brand/social/` | GitHub social preview 1280×640 (`github-preview-{ice,monochrome}`) with SVG sources, avatar 512×512. |
| `screenshots/` | Product screenshots rendered by `pnpm screenshots` with demonstration data (`extension/`, `desktop/`, `mobile/`, `screen/`). |

Builds copy what they need from here (extension icons, relay favicons and logos); see
[docs/DESIGN.md](../docs/DESIGN.md). The brand files are used as provided: do not redraw, recolor or re-export them
with different shapes. The ice blue accent belongs to marketing artwork only.
