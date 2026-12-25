# extensions/dev

Dev builds only (`__DEV__`). `dev.dumpState` (budgeted state tree → console + read-only tab),
`dev.liveDisposables`, `dev.reload`, `dev.inspectDom`
(computed style and HTML of matching elements), `dev.elementsAt` (the elements under a point,
topmost first, and the last mouse events: tests of real mouse input), `dev.notify` (shows a
notification: UI tests of the toasts), `dev.click` (press an element, or with `hover` only point at it,
at fraction `x` of its width: UI tests of engine widgets), `dev.drag` (press an element, move by `dx` / `dy`, let go, or `hold` and `release` later: pointer drags, D513), `dev.setWindowSize` (small-window tests), `dev.type` (type into an input, press or release keys with `code` and modifiers, so
keybindings resolve: UI tests of pickers), `dev.setValue` (set a field's value and fire input and
change), `dev.scroll` (set an element's scrollTop); state `ide://dev/keyboard`
(last key presses, how they resolved, all context keys).

Checks: `dev.openIframeTest` (`iframeTest.ts`: a tab hosting an iframe through the iframe layer;
`ide://dev/iframes` counts how often each loaded), `dev.checkLayoutOverflow` (`layoutCheck.ts`:
many tabs in one group at 640×480; the document must stay inside the window) and
`dev.checkAccessibility` (`a11yCheck.ts`: the visible controls a screen reader can't name and,
with `focus`, the ones that show nothing when focused by keyboard).

Startup timings are in every build: `workbench.startupTimings`, `ide://perf` (D40).
