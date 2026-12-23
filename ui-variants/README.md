# UI variants

Saved versions of the toolbar popup UI (`popup.html`, `popup.css`, `popup.js`).

| Variant | Look |
|---|---|
| `glass-orb` | the current one: polished metal oval, pale glass, metal buttons, Audiowide + Varela Round; no endless animations |
| `dark-orb` | the original: metal oval chassis, black display, green neon text |
| `green-aero` | green Frutiger Aero / Winamp-style glass windows, LCD, spectrum bars, gel buttons (fluid layout, no endless animations) |

```
node tools/use-ui.js                  # list variants, * = the one currently in popup.*
node tools/use-ui.js dark-orb         # switch
node tools/use-ui.js green-aero
node tools/use-ui.js --save my-idea   # save the current popup.* as a new variant first (always do this before experimenting)
node tools/package.js                 # rebuild dist/*.zip after switching
```

`tools/use-ui.js` refuses to overwrite `popup.*` while it matches no saved variant, so unsaved work cannot be lost by a switch.

Each variant sets the popup's size itself in `popup.css` (`html, body { width; height }`, Chrome's limit is 800x600):
`glass-orb` 328x556, `dark-orb` 340x560, `green-aero` 380x600. `e2e/07-popup.js` checks the active one (written for the orbs).
The fonts are shared: `glass-orb` uses `fonts/`, the two older looks use `ShareTechMono-Regular.ttf`, which
`tools/package.js` adds to the zip only when the active popup needs it.
