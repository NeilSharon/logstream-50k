const INITIAL_LOGS = 50000;
const STREAM_RATE_PER_SEC = 25;
const ROW_HEIGHT = 28;
const MAX_DOM_NODES = 60; // Hard DOM cap required by spec
const OVERSCAN = 5;

const LEVELS = ["INFO", "INFO", "INFO", "WARN", "ERROR", "DEBUG"];
const SERVICES = ["auth-api", "payments", "gateway", "db-pool", "worker", "cache"];
const MESSAGES = [
  "Request completed in 42ms",
  "Connection pool healthy (active=12/50)",
  "Retrying upstream webhook delivery",
  "JWT token verified for session",
  "Timeout waiting for replica sync",
  "Cache miss for user profile key",
  "Disk usage threshold warning at 82%",
  "Unhandled exception in payment handler",
  "Health check OK — latency 4ms",
  "Batch job processed 240 records",
];

// DOM Elements
const viewport = document.getElementById("viewport");
const spacer = document.getElementById("spacer");
const poolEl = document.getElementById("pool");
const statTotal = document.getElementById("stat-total");
const statFiltered = document.getElementById("stat-filtered");
const statDom = document.getElementById("stat-dom");
const btnStream = document.getElementById("btn-stream");
const btnLatest = document.getElementById("btn-latest");
const searchInput = document.getElementById("search-input");
const regexToggle = document.getElementById("regex-toggle");
const regexErrorEl = document.getElementById("regex-error");
const matchCountEl = document.getElementById("match-count");
const btnPrev = document.getElementById("btn-prev");
const btnNext = document.getElementById("btn-next");
const levelButtons = document.querySelectorAll(".lvl-btn");

// State
const allLogs = [];
let filteredIndices = []; // Indices into allLogs matching current level filter
let matchPositions = [];  // Positions inside filteredIndices matching current search
let activeMatchCursor = -1;

let activeLevel = "ALL";
let searchQuery = "";
let useRegex = false;
let compiledRegex = null;

let isStreaming = true;
let isPinnedToBottom = true;
let isProgrammaticScroll = false; // Flag to distinguish auto-scroll vs user scroll
let rafScheduled = false;
let streamTimer = null;
let nextLogId = 1;

// --- Log Generator ---
function createLogEntry(id) {
  const level = LEVELS[Math.floor(Math.random() * LEVELS.length)];
  const service = SERVICES[Math.floor(Math.random() * SERVICES.length)];
  const msg = MESSAGES[Math.floor(Math.random() * MESSAGES.length)];
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8) + "." + String(now.getMilliseconds()).padStart(3, "0");
  return {
    id,
    ts,
    level,
    service,
    text: `[${service}]${msg}`,
  };
}

// --- Fixed Pool of <= 60 .log-row Nodes ---
const rowPool = [];
function initRowPool() {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < MAX_DOM_NODES; i++) {
    const row = document.createElement("div");
    row.className = "log-row";
    row.style.display = "none";

    const idSpan = document.createElement("span");
    idSpan.className = "log-id";
    const tsSpan = document.createElement("span");
    tsSpan.className = "log-ts";
    const lvlSpan = document.createElement("span");
    lvlSpan.className = "log-lvl";
    const msgSpan = document.createElement("span");
    msgSpan.className = "log-msg";

    row.append(idSpan, tsSpan, lvlSpan, msgSpan);
    frag.appendChild(row);
    rowPool.push({ row, idSpan, tsSpan, lvlSpan, msgSpan });
  }
  poolEl.appendChild(frag);
}

// --- Safe XSS-Free Highlight Helper ---
function renderHighlightedMessage(container, text) {
  container.textContent = "";
  if (!searchQuery || !compiledRegex) {
    container.textContent = text;
    return;
  }

  let lastIndex = 0;
  compiledRegex.lastIndex = 0;
  let match;
  let safety = 0;

  while ((match = compiledRegex.exec(text)) !== null && safety++ < 20) {
    if (match[0].length === 0) break;
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const mark = document.createElement("mark");
    mark.textContent = match[0];
    container.appendChild(mark);
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

// --- Visible Window Math ---
function getVisibleRange(scrollTop, viewportHeight, rowHeight, totalCount, overscan = OVERSCAN) {
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const rawVisibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  // Clamp to MAX_DOM_NODES so zooming out never exceeds 60 nodes
  const visibleCount = Math.min(MAX_DOM_NODES, rawVisibleCount);
  const end = Math.min(totalCount, start + visibleCount);
  return { start, end, offsetY: start * rowHeight };
}

// --- Render Virtualized Slice (Reusing Pool Nodes) ---
function renderVirtualList() {
  const totalCount = filteredIndices.length;
  spacer.style.height = `${totalCount * ROW_HEIGHT}px`;  const { start, end } = getVisibleRange( viewport.scrollTop, viewport.clientHeight, ROW_HEIGHT, totalCount );  const activeMatchFilteredPos = activeMatchCursor >= 0 && activeMatchCursor < matchPositions.length ? matchPositions[activeMatchCursor] : -1;  const sliceLen = end - start; for (let i = 0; i < MAX_DOM_NODES; i++) { const slot = rowPool[i]; if (i < sliceLen) { const filteredPos = start + i; const log = allLogs[filteredIndices[filteredPos]]; slot.row.style.display = "flex"; slot.row.style.transform = `translateY(${filteredPos * ROW_HEIGHT}px)`;
      slot.row.classList.toggle("match-active", filteredPos === activeMatchFilteredPos);

      slot.idSpan.textContent = `#${log.id}`; slot.tsSpan.textContent = log.ts; slot.lvlSpan.textContent = log.level; slot.lvlSpan.className = `log-lvl ${log.level}`;
      renderHighlightedMessage(slot.msgSpan, log.text);
    } else {
      slot.row.style.display = "none";
    }
  }

  statTotal.textContent = allLogs.length.toLocaleString();
  statFiltered.textContent = totalCount.toLocaleString();
  statDom.textContent = rowPool.length; // Always exactly 60 nodes in DOM
}

function scheduleRender() {
  if (rafScheduled) return;
  rafScheduled = true;
  requestAnimationFrame(() => {
    rafScheduled = false;
    renderVirtualList();
  });
}

// --- Filtering & Search ---
function compileSearchRegex() {
  regexErrorEl.classList.add("hidden");
  regexErrorEl.textContent = "";
  compiledRegex = null;

  if (!searchQuery) return true;

  try {
    const pattern = useRegex
      ? searchQuery
      : searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    compiledRegex = new RegExp(pattern, "gi");
    return true;
  } catch (err) {
    regexErrorEl.textContent = `Invalid Regex: ${err.message}`;
    regexErrorEl.classList.remove("hidden");
    return false;
  }
}

function rebuildFilteredAndMatches() {
  filteredIndices = [];
  for (let i = 0; i < allLogs.length; i++) {
    if (activeLevel === "ALL" || allLogs[i].level === activeLevel) {
      filteredIndices.push(i);
    }
  }

  matchPositions = [];
  activeMatchCursor = -1;

  if (compileSearchRegex() && compiledRegex) {
    for (let pos = 0; pos < filteredIndices.length; pos++) {
      const log = allLogs[filteredIndices[pos]];
      compiledRegex.lastIndex = 0;
      if (compiledRegex.test(log.text)) {
        matchPositions.push(pos);
      }
    }
  }

  updateMatchUI();
  scheduleRender();
}

function updateMatchUI() {
  const count = matchPositions.length;
  if (count === 0) {
    matchCountEl.textContent = "0 matches";
  } else {
    const shownIdx = activeMatchCursor >= 0 ? activeMatchCursor + 1 : 0;
    matchCountEl.textContent = `${shownIdx}/${count.toLocaleString()} matches`;
  }
  btnPrev.disabled = count === 0;
  btnNext.disabled = count === 0;
}

function scrollToFilteredPosition(filteredPos) {
  isPinnedToBottom = false;
  btnLatest.classList.remove("hidden");

  const targetTop = Math.max(
    0,
    filteredPos * ROW_HEIGHT - viewport.clientHeight / 2 + ROW_HEIGHT / 2
  );
  isProgrammaticScroll = true;
  viewport.scrollTop = targetTop;
  scheduleRender();
}

function jumpMatch(delta) {
  if (matchPositions.length === 0) return;
  if (activeMatchCursor === -1) {
    activeMatchCursor = delta > 0 ? 0 : matchPositions.length - 1;
  } else {
    activeMatchCursor =
      (activeMatchCursor + delta + matchPositions.length) % matchPositions.length;
  }
  updateMatchUI();
  scrollToFilteredPosition(matchPositions[activeMatchCursor]);
}

function scrollToBottom() {
  isProgrammaticScroll = true;
  viewport.scrollTop = Math.max(0, filteredIndices.length * ROW_HEIGHT - viewport.clientHeight);
}

// --- Live Streaming (25 logs/sec) ---
function startStreaming() {
  if (streamTimer) return;
  const intervalMs = 1000 / STREAM_RATE_PER_SEC; // 40ms per log = 25 logs/sec
  streamTimer = setInterval(() => {
    const log = createLogEntry(nextLogId++);
    const idx = allLogs.length;
    allLogs.push(log);

    if (activeLevel === "ALL" || log.level === activeLevel) {
      const pos = filteredIndices.length;
      filteredIndices.push(idx);
      if (compiledRegex) {
        compiledRegex.lastIndex = 0;
        if (compiledRegex.test(log.text)) {
          matchPositions.push(pos);
          updateMatchUI();
        }
      }
    }

    if (isPinnedToBottom) {
      scrollToBottom();
    }
    scheduleRender();
  }, intervalMs);
}

function stopStreaming() {
  if (streamTimer) {
    clearInterval(streamTimer);
    streamTimer = null;
  }
}

// --- Event Listeners ---
viewport.addEventListener("scroll", () => {
  if (isProgrammaticScroll) {
    isProgrammaticScroll = false;
    scheduleRender();
    return;
  }

  // User manually scrolled: check if still within 24px of bottom
  const distanceFromBottom =
    viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
  if (distanceFromBottom > 24) {
    isPinnedToBottom = false;
    btnLatest.classList.remove("hidden");
  } else {
    isPinnedToBottom = true;
    btnLatest.classList.add("hidden");
  }
  scheduleRender();
});

btnLatest.addEventListener("click", () => {
  isPinnedToBottom = true;
  btnLatest.classList.add("hidden");
  scrollToBottom();
  scheduleRender();
});

btnStream.addEventListener("click", () => {
  isStreaming = !isStreaming;
  if (isStreaming) {
    startStreaming();
    btnStream.textContent = "Pause Stream";
  } else {
    stopStreaming();
    btnStream.textContent = "Resume Stream";
  }
});

levelButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    levelButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeLevel = btn.dataset.level;
    rebuildFilteredAndMatches();
    if (isPinnedToBottom) scrollToBottom();
  });
});

let searchDebounce = null;
searchInput.addEventListener("input", () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    searchQuery = searchInput.value;
    rebuildFilteredAndMatches();
  }, 150);
});

regexToggle.addEventListener("change", () => {
  useRegex = regexToggle.checked;
  rebuildFilteredAndMatches();
});

btnNext.addEventListener("click", () => jumpMatch(1));
btnPrev.addEventListener("click", () => jumpMatch(-1));

window.addEventListener("resize", scheduleRender);
window.addEventListener("beforeunload", stopStreaming);

// --- Initialize 50,000 Logs ---
initRowPool();
for (let i = 0; i < INITIAL_LOGS; i++) {
  allLogs.push(createLogEntry(nextLogId++));
}
rebuildFilteredAndMatches();
scrollToBottom();
startStreaming();
