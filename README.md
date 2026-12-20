# LogStream 50K (Lite) — Zero-Jank Virtualized Terminal

A pure Vanilla HTML, CSS, and JavaScript virtualized log inspector capable of loading 50,000 initial server logs plus streaming 25 new logs per second smoothly—while strictly capping rendered `.log-row` DOM nodes at **60**.

## Features
- **Hard DOM Cap (`<= 60` nodes):** Pre-allocates a fixed pool of 60 `.log-row` DOM elements and recycles them on scroll via `transform: translateY(...)`.
- **50,000 Initial Logs + 25 Logs/sec Live Stream:** Smoothly streams new entries with a Pause/Resume toggle and live stats bar (`Total`, `Filtered`, `DOM Nodes`).
- **Sticky Auto-Scroll:** Stays pinned to the bottom when new logs arrive, pauses immediately when you scroll upward, and reveals a **Jump to Latest** button.
- **Level Filtering:** Filter by `ALL`, `INFO`, `WARN`, `ERROR`, or `DEBUG` across both historical and incoming logs.
- **Live Keyword & Regex Search:** Highlights matches safely using DOM text nodes (zero XSS) with invalid-regex error handling and **Next / Previous Match** viewport jumping.

## Screenshots / Demo
![Dark LogStream 50K terminal interface inside a browser, with filters, live statistics, search controls, and 60 visible log rows. The page header reads LOGSTREAM 50K JS, New/regex, and the stats bar reads Total: 53,480 Filtered: 53,480 DOM Nodes: 60 / 60. Level filter buttons include ALL, INFO, WARN, ERROR, and DEBUG. A Debugging entries fill the terminal](./demo.png)

*(Replace `./demo.png` with your actual screenshot or screen recording filename in the repository.)*

## Required Questions

### Question 01
> *Show me how you update `.log-row` elements on scroll. Are you reusing a fixed pool of nodes or re-rendering the visible slice, and how do you guarantee it never goes above 60 nodes even if I zoom out?*

We **reuse a fixed, pre-allocated pool of 60 `.log-row` DOM nodes** created once in `initRowPool()` (`MAX_DOM_NODES = 60`). On every scroll event, `renderVirtualList()` updates only the visible pool slots in place using `transform: translateY(filteredPos * ROW_HEIGHT)` and hides any unused slots (`display: none`). No `.log-row` elements are ever created or destroyed during scrolling or streaming.

Even if you zoom out in the browser, `getVisibleRange()` explicitly clamps `visibleCount` to `MAX_DOM_NODES`:
```javascript
const rawVisibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
const visibleCount = Math.min(MAX_DOM_NODES, rawVisibleCount);
```
Because the pool size is fixed at 60 and `visibleCount` is clamped to 60, `document.querySelectorAll('.log-row').length` is strictly guaranteed to never exceed 60.

### Question 02
> *While 25 new logs are coming in every second, how does your code know the difference between me scrolling up and your own auto-scroll? Also, how does "Next Match" figure out the exact `scrollTop` when a level filter is turned on?*

1. **Distinguishing auto-scroll from user scroll:** Before programmatic auto-scroll sets `viewport.scrollTop`, `scrollToBottom()` sets a boolean flag `isProgrammaticScroll = true;`. Inside the `viewport`'s `scroll` event listener:
```javascript
if (isProgrammaticScroll) {
  isProgrammaticScroll = false;
  scheduleRender();
  return;
}
```
If the scroll event did **not** come from our code, we measure `distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight`. When it exceeds `24px`, we immediately set `isPinnedToBottom = false` and show the **Jump to Latest** button.

2. **Computing exact `scrollTop` for "Next Match" with a level filter active:** `matchPositions` does **not** store raw indices into `allLogs`—it stores positions inside the currently active `filteredIndices` array. When you click **Next Match**, `scrollToFilteredPosition(filteredPos)` multiplies that filtered position directly by `ROW_HEIGHT` and centers it in the viewport:
```javascript
const targetTop = Math.max(
  0,
  filteredPos * ROW_HEIGHT - viewport.clientHeight / 2 + ROW_HEIGHT / 2
);
```

## Live Demo & Repository
- **Live Site:** `https://neilsharon.github.io/logstream-50k/`
- **GitHub Repo:** `https://github.com/NeilSharon/logstream-50k`
