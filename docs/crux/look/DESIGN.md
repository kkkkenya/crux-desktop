# Crux Harness: the Crux Web look

Approved by the owner on 2026-12-23 from a clickable preview (`preview.html` beside this file; open it in a browser).
Branch: `crux-look`. Not released until the owner says so.

## Why
Harness was dark only, with yellow on map lines, icons, links and borders. The owner wants Crux Web's look on every
screen, settings included, and an app that is easy to use. All existing animations stay.

## What it must do
- Use Crux Web's palettes, wallpapers and fonts as they are. Invent no new palette.
- Light by default. System, Light and Dark are choices, applied before the first paint (no flash).
- Yellow (`--primary`) only on the one main action. Selection, progress and the map use the wallpaper's own colour (`--a2`).
- Rail: Home, Map, Files, Schemes, Rooms, More, then Settings and account. Icon and label on each.
- Home is chat first: "What do you want to learn?", with cards for the last session and the map. The map has its own page.
- Files, Schemes, Rooms, More and Settings are pages, not pop-ups. Keyboard shortcuts and the search palette keep working.
- Settings is one page plus Advanced.

## What must not happen
- No animation removed: every keyframe and hover motion that exists today still exists and still plays.
- No saved setting lost. A removed control keeps its stored value untouched, but it no longer changes the look.
- No feature removed: anything that leaves the rail is under More, the palette, or Advanced.

## Settings
Keep: light/dark, wallpaper, moving wallpaper, reading size, tutor model, thinking, own AI accounts, build my map,
dictation language, updates, shortcuts, plan and sign out, credit.
Advanced: helper models, prompt caching, file access, search engine and keys, tutor instructions, quizzing, map tools,
context limits, custom AI servers, dictation provider and key, Antigravity, extract files, reasoning chains.
Remove: background colour, bold colour, italic colour, heading weight, reading font, serif session names, map chunk
size, map on the home screen, the map's display sliders.

## Approaches considered
1. Recolour only. Least work, but keeps the clutter.
2. Paper and terracotta. A new look; the owner chose Web's instead.
3. **Crux Web's look plus a simpler layout (chosen).**

## Build order
1. Look: tokens, light mode, boot script, window title bar, no hardcoded dark or yellow.
2. Layout: rail, home, map page, and the Hub, Schemes, Rooms and More pages.
3. Settings: one page plus Advanced.
Each part: failing tests, then the code, then review, then a look in the running app.

## Calls made while planning
- Two keyframes share the name `crux-twinkle` (rail icon, Dusk stars), so one overrides the other. The rail's becomes
  `crux-icon-twinkle`; both then play.
- Status colours become tokens (`good`, `warn`, `bad`, `link`), since the raw 400/500 shades are hard to read on light.
- The title bar colour needs a new shell, so this ships as a full installer release, not a patch.
