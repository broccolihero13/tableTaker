let browser;

if (typeof browser === "undefined") {
  browser = typeof chrome !== "undefined" ? chrome : { runtime: { onMessage: { addListener: () => {} } } };
}

const safeSetHTML = (element, htmlString) => {
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlString, 'text/html');
  element.textContent = '';
  while (doc.body.firstChild) {
    element.appendChild(doc.body.firstChild);
  }
};

const setInputValue = (input, value) => {
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

const setTextareaValue = (textarea, value) => {
  const nativeTextareaValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  if (nativeTextareaValueSetter) {
    nativeTextareaValueSetter.call(textarea, value);
  } else {
    textarea.value = value;
  }
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.dispatchEvent(new Event("change", { bubbles: true }));
};

let lastContextMenuTarget = null;

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener(
    "contextmenu",
    (event) => {
      const rawTarget =
        (typeof event.composedPath === "function" && event.composedPath()[0]) || event.target;
      if (!rawTarget) {
        lastContextMenuTarget = null;
        return;
      }
      lastContextMenuTarget = rawTarget.nodeType === 1 ? rawTarget : rawTarget.parentElement;
    },
    true
  );
}

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "activate") {
    activateTables();
  } else if (message.action === "deactivate") {
    deactivateTables();
  } else if (message.action === "exportContextMenuTable") {
    const exported = exportTableFromContextMenu();
    if (typeof sendResponse === "function") {
      sendResponse({ exported });
    }
  } else if (message.action === "exportContextMenuList") {
    const opened = openListExportFromContextMenu();
    if (typeof sendResponse === "function") {
      sendResponse({ opened });
    }
  }
});

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "checkButtons") {
    const tables = findTables();
    const wrappers = document.querySelectorAll(".ext-table-wrapper");
    const buttons = document.querySelectorAll(".csv-download-button");
    const hasTables = tables.length > 0;
    const ok = hasTables && wrappers.length === tables.length && buttons.length > 0;

    sendResponse({ hasTables, buttonsStillAttached: ok });
  }
});

const IGNORE_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "LINK", "META", "BR", "HR"]);
const LANDMARK_SELECTOR = "table, nav, header, footer, main, aside";

const getComputedStyleSafe = (el) => {
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      return window.getComputedStyle(el);
    } catch (_) {
      return el.style || {};
    }
  }
  return el.style || {};
};

const isElementHidden = (el) => {
  if (!el || el.nodeType !== 1) return true;
  if (IGNORE_TAGS.has(el.tagName)) return true;
  if (
    el.classList.contains("csv-download-button") ||
    el.classList.contains("csv-upload-button") ||
    el.id === "grid-genie-banner" ||
    el.id === "jsonDownloadModal" ||
    el.id === "csvUploadModal" ||
    el.id === "listExportModal" ||
    el.id === "csv-upload-toast"
  ) {
    return true;
  }
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
  const style = getComputedStyleSafe(el);
  if (style.display === "none" || style.visibility === "hidden") return true;
  return false;
};

const getVisibleChildren = (el) => {
  if (!el || !el.children) return [];
  return Array.from(el.children).filter((child) => !isElementHidden(child));
};

/**
 * Splits a CSS Grid track list into top-level tokens while respecting parentheses,
 * and counts the number of columns defined by grid-template-columns.
 */
const parseGridColumnCount = (gridTemplateColumns) => {
  if (!gridTemplateColumns || typeof gridTemplateColumns !== "string") return 0;
  const cleaned = gridTemplateColumns.replace(/\[[^\]]*\]/g, " ").trim();
  if (!cleaned || cleaned === "none" || cleaned === "subgrid" || cleaned === "inherit" || cleaned === "initial") {
    return 0;
  }

  const tokens = [];
  let current = "";
  let depth = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);

  let count = 0;
  for (const token of tokens) {
    const repeatMatch = token.match(/^repeat\(\s*(\d+)\s*,\s*(.+)\)$/i);
    if (repeatMatch) {
      const repeatNum = parseInt(repeatMatch[1], 10);
      const innerCount = parseGridColumnCount(repeatMatch[2]);
      count += repeatNum * (innerCount > 0 ? innerCount : 1);
    } else if (/^repeat\(\s*auto-(fit|fill)\s*,/i.test(token)) {
      return 0;
    } else {
      count += 1;
    }
  }
  return count;
};

const hasWrappingFlexItems = (rowEl, cells) => {
  if (typeof rowEl.getBoundingClientRect !== "function" || cells.length < 2) return false;
  const firstRect = cells[0].getBoundingClientRect();
  const lastRect = cells[cells.length - 1].getBoundingClientRect();
  if (firstRect.height > 0 && lastRect.height > 0 && lastRect.top > firstRect.bottom - 2) {
    return true;
  }
  return false;
};

/**
 * Returns the cell elements of a candidate row element if it lays out children horizontally
 * (via ARIA role="row", CSS Flexbox row, CSS Grid single-row, or CSS display: table-row).
 */
const getRowCells = (rowEl, parentIsGrid = false, parentGridCols = 0) => {
  if (!rowEl || isElementHidden(rowEl) || rowEl.tagName === "TABLE") return null;

  const role = (rowEl.getAttribute("role") || "").toLowerCase();
  const style = getComputedStyleSafe(rowEl);
  const display = (style.display || "").toLowerCase();
  const flexDir = (style.flexDirection || "").toLowerCase();
  const cells = getVisibleChildren(rowEl);

  if (cells.length < 2) return null;

  if (role === "row") {
    return cells;
  }

  if ((display === "flex" || display === "inline-flex") && flexDir !== "column" && flexDir !== "column-reverse") {
    if ((style.flexWrap || "").toLowerCase() === "wrap" && hasWrappingFlexItems(rowEl, cells)) {
      return null;
    }
    return cells;
  }

  if (display === "grid" || display === "inline-grid") {
    const gridAutoFlow = (style.gridAutoFlow || "").toLowerCase();
    const colCount = parseGridColumnCount(style.gridTemplateColumns);
    if (colCount >= 2 && cells.length <= colCount) {
      return cells;
    }
    if (gridAutoFlow === "column" && cells.length >= 2) {
      return cells;
    }
    return null;
  }

  if (display === "table-row") {
    return cells;
  }

  if (display === "contents" && parentIsGrid && parentGridCols >= 2 && cells.length === parentGridCols) {
    return cells;
  }

  return null;
};

const isHeaderFakeRow = (cells) => {
  const hasColumnHeader = cells.some((c) => {
    const role = (c.getAttribute("role") || "").toLowerCase();
    return role === "columnheader" || role === "rowheader";
  });
  const hasDataCell = cells.some((c) => {
    const role = (c.getAttribute("role") || "").toLowerCase();
    return role === "cell" || role === "gridcell";
  });
  return hasColumnHeader && !hasDataCell;
};

const cellHasFormControl = (cell) => Boolean(cell.querySelector("input, textarea, select, [role='checkbox']"));

const extractCellValue = (cell) => {
  const input = cell.querySelector("input");
  const textarea = cell.querySelector("textarea");
  const select = cell.querySelector("select");

  if (input) {
    if (input.type === "checkbox") {
      return input.checked ? "Yes" : "No";
    }
    return input.value;
  }

  if (textarea) {
    return textarea.value;
  }

  if (select) {
    return select.options[select.selectedIndex]?.text || select.value || "";
  }

  const text = (cell.innerText || cell.textContent || "").replace(/\s*\n\s*/g, " ").trim();
  if (text) return text;

  const ariaCheckbox = cell.matches("[role='checkbox']")
    ? cell
    : cell.querySelector("[role='checkbox']");
  if (ariaCheckbox && ariaCheckbox.hasAttribute("aria-checked")) {
    return ariaCheckbox.getAttribute("aria-checked") === "true" ? "Yes" : "No";
  }

  const divEl = cell.querySelector("div");
  const divText = divEl ? (divEl.innerText || divEl.textContent || "").trim() : "";
  return divText || "";
};

const isPureButtonCell = (cell) => {
  if (cell.tagName === "BUTTON") return true;
  const btn = cell.querySelector("button");
  if (!btn) return false;
  const cellText = (cell.innerText || cell.textContent || "").trim();
  const btnText = (btn.innerText || btn.textContent || "").trim();
  return cellText === btnText && !cellHasFormControl(cell);
};

const hasHorizontalRowGeometry = (rows) => {
  const multiCellRow = rows.find((r) => r.cells && r.cells.length >= 2);
  if (!multiCellRow || typeof multiCellRow.cells[0]?.getBoundingClientRect !== "function") {
    return true;
  }
  const r0 = multiCellRow.cells[0].getBoundingClientRect();
  const r1 = multiCellRow.cells[1].getBoundingClientRect();
  if (r0.width === 0 || r1.width === 0 || r0.height === 0 || r1.height === 0) {
    return true; // JSDOM or unlaid-out environment
  }
  // Cells in the first row should be side-by-side rather than stacked vertically
  const sideBySide = r1.left >= r0.left + r0.width * 0.5 || r0.left >= r1.left + r1.width * 0.5;
  return sideBySide;
};

/**
 * Validates that candidate rows form a genuine data table rather than a navbar,
 * sidebar menu, button toolbar, or multi-column page layout.
 */
const validateFakeTable = (rows, container, { isFlatGrid = false, colCount: explicitColCount = 0 } = {}) => {
  if (!rows || rows.length < 2) return false;

  const colCount = explicitColCount || Math.max(...rows.map((r) => r.cells.length));
  if (colCount < 2) return false;

  const containerRole = (container.getAttribute("role") || "").toLowerCase();
  const isExplicitAriaTable =
    containerRole === "table" || containerRole === "grid" || containerRole === "treegrid";

  let nonEmptyCells = 0;
  let buttonOnlyCells = 0;
  let cardLikeCells = 0;
  let totalBlockCount = 0;
  let totalTextLen = 0;
  let totalCells = 0;
  const columnHasContent = new Array(colCount).fill(false);

  for (const row of rows) {
    let colCursor = 0;
    for (let c = 0; c < row.cells.length; c++) {
      const cell = row.cells[c];
      const cellStart =
        Array.isArray(row.colOffsets) && typeof row.colOffsets[c] === "number"
          ? row.colOffsets[c]
          : colCursor;
      const cellSpan =
        Array.isArray(row.colSpans) && typeof row.colSpans[c] === "number" ? row.colSpans[c] : 1;
      colCursor = cellStart + cellSpan;

      totalCells++;

      if (cell.querySelector(LANDMARK_SELECTOR)) {
        return false;
      }

      const val = extractCellValue(cell);
      const hasControl = cellHasFormControl(cell);
      if (val !== "" || hasControl) {
        nonEmptyCells++;
        for (let k = cellStart; k < Math.min(colCount, cellStart + cellSpan); k++) {
          columnHasContent[k] = true;
        }
      }

      totalTextLen += val.length;

      if (isPureButtonCell(cell)) {
        buttonOnlyCells++;
      }

      if (!isExplicitAriaTable) {
        const blockCount = cell.querySelectorAll("p, ul, ol, h1, h2, h3, h4, h5, h6, article, section").length;
        totalBlockCount += blockCount;
        if (isFlatGrid) {
          const hasMediaOrHeading = cell.querySelector("img, picture, video, h1, h2, h3, h4, h5, h6");
          if (hasMediaOrHeading || cell.querySelectorAll("*").length > 6) {
            cardLikeCells++;
          }
        }
      }
    }
  }

  if (nonEmptyCells === 0) return false;

  const activeContentCols = columnHasContent.filter(Boolean).length;
  if (activeContentCols < 2) return false;

  if (!isExplicitAriaTable) {
    if (buttonOnlyCells === totalCells) return false;
    if (totalBlockCount / totalCells > 2) return false;
    if (totalTextLen / totalCells > 500) return false;
    if (isFlatGrid && cardLikeCells / totalCells >= 0.5) return false;
  }

  if (!hasHorizontalRowGeometry(rows)) return false;

  return true;
};

const isEligibleFakeTableContainer = (container) => {
  if (!container || container === document.body || container === document.documentElement) return false;
  if (container.classList.contains("ext-table-wrapper")) return false;
  if (isElementHidden(container)) return false;
  if (container.closest("table, nav")) return false;
  if (container.querySelector("table")) return false;
  return true;
};

const collectMatchingRowList = (elements, parentIsGrid, parentGridCols) => {
  const candidates = [];
  const countFreq = new Map();

  for (const el of elements) {
    const cells = getRowCells(el, parentIsGrid, parentGridCols);
    if (cells) {
      candidates.push({ element: el, cells, isHeader: isHeaderFakeRow(cells) });
      countFreq.set(cells.length, (countFreq.get(cells.length) || 0) + 1);
    } else {
      candidates.push({ element: el, cells: null, isHeader: false });
    }
  }

  let dominantCols = 0;
  let maxFreq = 0;
  for (const [cols, freq] of countFreq.entries()) {
    if (freq > maxFreq) {
      maxFreq = freq;
      dominantCols = cols;
    }
  }

  if (dominantCols < 2 || maxFreq === 0) {
    return { rows: [], totalChildren: elements.length, dominantCols: 0 };
  }

  const matchingRows = candidates.filter((c) => c.cells && c.cells.length === dominantCols);
  return { rows: matchingRows, totalChildren: elements.length, dominantCols };
};

const isTolerableRowGroupRemainder = (elements, matchingRows) => {
  const diff = elements.length - matchingRows.length;
  if (diff === 0) return true;
  if (matchingRows.length / elements.length >= 0.75) return true;
  if (diff === 1 && matchingRows.length >= 2) {
    const matchingSet = new Set(matchingRows.map((r) => r.element));
    const nonMatching = elements.find((el) => !matchingSet.has(el));
    if (nonMatching && getVisibleChildren(nonMatching).length <= 1) {
      return true;
    }
  }
  return false;
};

const extractRowBasedStructure = (container) => {
  if (!isEligibleFakeTableContainer(container)) return null;

  const directChildren = getVisibleChildren(container);
  if (directChildren.length < 2) return null;

  const containerStyle = getComputedStyleSafe(container);
  const cDisplay = (containerStyle.display || "").toLowerCase();
  const parentIsGrid = cDisplay === "grid" || cDisplay === "inline-grid";
  const parentGridCols = parentIsGrid ? parseGridColumnCount(containerStyle.gridTemplateColumns) : 0;

  // 1. Check direct children as rows
  const directResult = collectMatchingRowList(directChildren, parentIsGrid, parentGridCols);
  if (directResult.rows.length >= 2 && isTolerableRowGroupRemainder(directChildren, directResult.rows)) {
    if (validateFakeTable(directResult.rows, container)) {
      return {
        type: "row-based",
        colCount: directResult.dominantCols,
        rows: directResult.rows,
        rowgroupChildren: new Set(),
      };
    }
  }

  // 2. Check 1-level rowgroup containers (e.g. header wrapper + body wrapper, or role="rowgroup")
  if (directChildren.length >= 2 && directChildren.length <= 4) {
    const allGroupsRows = [];
    const groupSet = new Set();
    let sharedCols = null;
    let validGroups = true;

    for (const child of directChildren) {
      const childChildren = getVisibleChildren(child);
      if (childChildren.length === 0) continue;

      const childStyle = getComputedStyleSafe(child);
      const childDisplay = (childStyle.display || "").toLowerCase();
      const childIsGrid = childDisplay === "grid" || childDisplay === "inline-grid";
      const childGridCols = childIsGrid ? parseGridColumnCount(childStyle.gridTemplateColumns) : 0;

      const groupRes = collectMatchingRowList(childChildren, childIsGrid, childGridCols);
      if (groupRes.rows.length === 0) {
        validGroups = false;
        break;
      }
      if (sharedCols === null) {
        sharedCols = groupRes.dominantCols;
      } else if (groupRes.dominantCols !== sharedCols) {
        validGroups = false;
        break;
      }

      const nonMatchDiff = childChildren.length - groupRes.rows.length;
      if (nonMatchDiff > 1 && groupRes.rows.length / childChildren.length < 0.75) {
        validGroups = false;
        break;
      }

      groupSet.add(child);
      allGroupsRows.push(...groupRes.rows);
    }

    if (validGroups && groupSet.size >= 2 && allGroupsRows.length >= 2) {
      if (validateFakeTable(allGroupsRows, container)) {
        return {
          type: "row-based",
          colCount: sharedCols,
          rows: allGroupsRows,
          rowgroupChildren: groupSet,
        };
      }
    }
  }

  return null;
};

const parseGridLineToken = (token, colCount) => {
  if (!token) return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.toLowerCase() === "auto") return null;
  const match = trimmed.match(/^(-?\d+)$/);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  if (num > 0) return num;
  if (num < 0) return Math.max(1, colCount + 2 + num);
  return null;
};

const parseGridSpanToken = (token) => {
  if (!token) return null;
  const match = token.trim().match(/^span\s+(\d+)$/i);
  return match ? parseInt(match[1], 10) : null;
};

/**
 * Resolves a CSS Grid child's 1-based column start (if explicit) and column span.
 */
const parseGridItemColPlacement = (cell, colCount) => {
  const style = getComputedStyleSafe(cell);
  let startToken = (style.gridColumnStart || "").trim();
  let endToken = (style.gridColumnEnd || "").trim();

  if (
    (!startToken || startToken === "auto") &&
    (!endToken || endToken === "auto") &&
    style.gridColumn
  ) {
    const parts = String(style.gridColumn).split("/");
    startToken = (parts[0] || "").trim();
    endToken = (parts[1] || "").trim();
  }

  const startSpan = parseGridSpanToken(startToken);
  const endSpan = parseGridSpanToken(endToken);
  const startLine = parseGridLineToken(startToken, colCount);
  const endLine = parseGridLineToken(endToken, colCount);

  let colSpan = 1;
  if (startLine !== null && endLine !== null) {
    colSpan = Math.max(1, Math.abs(endLine - startLine));
  } else if (startSpan !== null) {
    colSpan = startSpan;
  } else if (endSpan !== null) {
    colSpan = endSpan;
  }
  colSpan = Math.min(colCount, Math.max(1, colSpan));

  let colStart = null;
  if (startLine !== null && endLine !== null) {
    colStart = Math.min(startLine, endLine);
  } else if (startLine !== null) {
    colStart = startLine;
  } else if (endLine !== null) {
    colStart = Math.max(1, endLine - colSpan);
  }

  return { colStart, colSpan };
};

const extractFlatGridStructure = (container) => {
  if (!isEligibleFakeTableContainer(container)) return null;

  const style = getComputedStyleSafe(container);
  const display = (style.display || "").toLowerCase();
  if (display !== "grid" && display !== "inline-grid") return null;

  const colCount = parseGridColumnCount(style.gridTemplateColumns);
  if (colCount < 2) return null;

  const children = getVisibleChildren(container);
  if (children.length < 2) return null;

  const rows = [];
  let currentCells = [];
  let currentOffsets = [];
  let currentSpans = [];
  let currentCol = 0;

  const commitRow = () => {
    rows.push({
      element: null,
      cells: currentCells,
      colOffsets: currentOffsets,
      colSpans: currentSpans,
      isHeader: isHeaderFakeRow(currentCells),
    });
    currentCells = [];
    currentOffsets = [];
    currentSpans = [];
    currentCol = 0;
  };

  for (const child of children) {
    const { colStart, colSpan } = parseGridItemColPlacement(child, colCount);
    const targetCol = colStart !== null ? Math.min(colCount - 1, Math.max(0, colStart - 1)) : null;

    if (targetCol !== null) {
      if (currentCells.length > 0 && (targetCol < currentCol || targetCol + colSpan > colCount)) {
        if (currentCol !== colCount) return null;
        commitRow();
      }
      currentCells.push(child);
      currentOffsets.push(targetCol);
      currentSpans.push(colSpan);
      currentCol = Math.min(colCount, targetCol + colSpan);
    } else {
      if (currentCells.length > 0 && currentCol + colSpan > colCount) {
        if (currentCol !== colCount) return null;
        commitRow();
      }
      currentCells.push(child);
      currentOffsets.push(currentCol);
      currentSpans.push(colSpan);
      currentCol += colSpan;
    }

    if (currentCol >= colCount) {
      commitRow();
    }
  }

  if (currentCells.length > 0 || rows.length < 2) return null;

  if (!validateFakeTable(rows, container, { isFlatGrid: true, colCount })) return null;

  return {
    type: "flat-grid",
    colCount,
    rows,
    rowgroupChildren: new Set(),
  };
};

const getFakeTableStructure = (container) => {
  return extractRowBasedStructure(container) || extractFlatGridStructure(container);
};

/**
 * Scans the DOM (or provided root) for CSS Grid / Flexbox div-based fake tables.
 * Deduplicates nested matches so rowgroup parents supersede body-only children,
 * while inner tables supersede outer layout grids.
 */
const detectFakeTables = (root = document) => {
  if (!root || typeof root.querySelectorAll !== "function") return [];

  const candidates = Array.from(root.querySelectorAll('div, [role="table"], [role="grid"], [role="treegrid"]'));
  const detected = [];

  for (const el of candidates) {
    const structure = getFakeTableStructure(el);
    if (structure) {
      detected.push({ element: el, structure });
    }
  }

  const kept = detected.filter((item) => {
    for (const other of detected) {
      if (other === item) continue;
      // If `other` is an ancestor of `item`: discard `item` ONLY if `item` is a rowgroup child of `other`
      if (other.element.contains(item.element)) {
        if (other.structure.rowgroupChildren && other.structure.rowgroupChildren.has(item.element)) {
          return false;
        }
      }
      // If `item` is an ancestor of `other` and `other` is NOT a rowgroup child of `item`:
      // `item` is a layout wrapper containing a nested table `other`, so discard `item`
      if (item.element.contains(other.element)) {
        if (!item.structure.rowgroupChildren || !item.structure.rowgroupChildren.has(other.element)) {
          return false;
        }
      }
    }
    return true;
  });

  return kept.map((item) => item.element);
};

/**
 * Returns visible standard HTML <table> elements if present; otherwise falls back
 * to CSS Grid / Flexbox fake table detection.
 */
const findTables = (root = document) => {
  const nativeTables = Array.from(root.querySelectorAll("table")).filter((t) => !isElementHidden(t));
  if (nativeTables.length > 0) {
    return nativeTables;
  }
  return detectFakeTables(root);
};

const onElementRendered = (selector, cb, _attempts, contains = false) => {
  const el = contains
    ? [...document.querySelectorAll(selector)]?.find((e) =>
        e.innerText.includes(contains)
      )
    : document.querySelector(selector);
  if (el) return cb(el);
  if (_attempts == 1) {
    showBanner(
      `Searching for ${selector} on this page.`,
      "message"
    );
  }
  if (_attempts == 15) {
    showBanner(
      `No ${selector} found on this page.`,
      "error"
    );
    return;
  }
  _attempts = ++_attempts || 1;
  setTimeout(() => onElementRendered(selector, cb, _attempts, contains), 250);
};

const attachCSVDownloadButtons = (tablesArg) => {
  const tables = tablesArg ? Array.from(tablesArg) : findTables();
  if (!tables.length) {
    return;
  }

  tables.forEach((table) => {
    // Avoid duplicates
    if (table.dataset.csvButtonAttached) return;

    const btn = document.createElement("button");
    safeSetHTML(btn, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style="color: #ffffff; width: 16px; height: 16px; vertical-align: middle; margin-right: 4px;"><path fill="#ffffff" d="M288 32c0-17.7-14.3-32-32-32s-32 14.3-32 32l0 242.7-73.4-73.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3l128 128c12.5 12.5 32.8 12.5 45.3 0l128-128c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L288 274.7 288 32zM64 352c-35.3 0-64 28.7-64 64l0 32c0 35.3 28.7 64 64 64l384 0c35.3 0 64-28.7 64-64l0-32c0-35.3-28.7-64-64-64l-101.5 0-45.3 45.3c-25 25-65.5 25-90.5 0L165.5 352 64 352zm368 56a24 24 0 1 1 0 48 24 24 0 1 1 0-48z"/></svg> CSV');
    btn.className = "csv-download-button";
    btn.style.left = "calc(50% - 85px)";

    const btnJson = document.createElement("button");
    safeSetHTML(btnJson, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style="color: #ffffff; width: 16px; height: 16px; vertical-align: middle; margin-right: 4px;"><path fill="#ffffff" d="M288 32c0-17.7-14.3-32-32-32s-32 14.3-32 32l0 242.7-73.4-73.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3l128 128c12.5 12.5 32.8 12.5 45.3 0l128-128c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L288 274.7 288 32zM64 352c-35.3 0-64 28.7-64 64l0 32c0 35.3 28.7 64 64 64l384 0c35.3 0 64-28.7 64-64l0-32c0-35.3-28.7-64-64-64l-101.5 0-45.3 45.3c-25 25-65.5 25-90.5 0L165.5 352 64 352zm368 56a24 24 0 1 1 0 48 24 24 0 1 1 0-48z"/></svg> JSON');
    btnJson.className = "csv-download-button";
    btnJson.style.left = "50%";

    const btnCopy = document.createElement("button");
    safeSetHTML(btnCopy, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" style="color: #ffffff; width: 16px; height: 16px; vertical-align: middle; margin-right: 4px;"><path fill="#ffffff" d="M384 336H192c-8.8 0-16-7.2-16-16V64c0-8.8 7.2-16 16-16l140.1 0L400 115.9 400 320c0 8.8-7.2 16-16 16zM192 384H384c26.5 0 48-21.5 48-48V112c0-12.7-5.1-24.9-14.1-33.9L342.1 14.1C333.1 5.1 320.9 0 308.1 0H192C165.5 0 144 21.5 144 48V320c0 26.5 21.5 48 48 48zM64 128c-35.3 0-64 28.7-64 64V448c0 35.3 28.7 64 64 64H256c35.3 0 64-28.7 64-64V416H272v32c0 8.8-7.2 16-16 16H64c-8.8 0-16-7.2-16-16V192c0-8.8 7.2-16 16-16H96V128H64z"/></svg> Copy');
    btnCopy.className = "csv-download-button";
    btnCopy.style.left = "calc(50% + 85px)";

    const btn2 = document.createElement("button");
    safeSetHTML(btn2, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style="color: #ffffff; width: 16px; height: 16px; vertical-align: middle; margin-right: 4px;"><!--!Font Awesome Free 6.7.2 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license/free Copyright 2025 Fonticons, Inc.--><path fill="#ffffff" d="M288 109.3L288 352c0 17.7-14.3 32-32 32s-32-14.3-32-32l0-242.7-73.4 73.4c-12.5 12.5-32.8 12.5-45.3 0s-12.5-32.8 0-45.3l128-128c12.5-12.5 32.8-12.5 45.3 0l128 128c12.5-12.5 12.5 32.8 0 45.3s-32.8 12.5-45.3 0L288 109.3zM64 352l128 0c0 35.3 28.7 64 64 64s64-28.7 64-64l128 0c35.3 0 64 28.7 64 64l0 32c0 35.3-28.7 64-64 64L64 512c-35.3 0-64-28.7-64-64l0-32c0-35.3 28.7-64 64-64zM432 456a24 24 0 1 0 0-48 24 24 0 1 0 0 48z"/></svg> Upload');
    btn2.className = "csv-upload-button";

    // Wrap the table in a div to position the button
    const wrapper = document.createElement("div");
    wrapper.classList.add("ext-table-wrapper");

    table.parentNode.insertBefore(wrapper, table);
    wrapper.appendChild(table);
    wrapper.appendChild(btn);
    wrapper.appendChild(btnJson);
    wrapper.appendChild(btnCopy);
    wrapper.appendChild(btn2);

    table.dataset.csvButtonAttached = "true";
    if (table.tagName !== "TABLE") {
      table.dataset.gridGenieFakeTable = "true";
    }

    btn.addEventListener("click", () => {
      extractTableAndDownload(table, 'csv');
    });
    btnJson.addEventListener("click", () => {
      createJsonDownloadModal(table);
    });
    btnCopy.addEventListener("click", () => {
      extractTableAndDownload(table, 'tsv');
    });
  });
};

function getTableData(table) {
    let data = [];
    let foundHeader = false;

    if (table && table.tagName === "TABLE" && table.rows) {
      for (let row of table.rows) {
        const isHeaderOnly = row.querySelectorAll("td").length === 0 && row.querySelectorAll("th").length > 0;

        if (isHeaderOnly) {
          if (foundHeader) {
            continue; // Skip intermediate header rows
          } else {
            foundHeader = true; // Keep the first header row
          }
        }

        let cells = [...row.cells].map((cell) => extractCellValue(cell));
        data.push(cells);
      }
      return data;
    }

    const structure = getFakeTableStructure(table);
    if (!structure) return data;

    for (const row of structure.rows) {
      if (row.isHeader) {
        if (foundHeader) {
          continue; // Skip intermediate header rows
        } else {
          foundHeader = true;
        }
      }
      data.push(row.cells.map((cell) => extractCellValue(cell)));
    }
    return data;
  }

  function downloadBlob(content, mime, filename) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    if (document.body) {
      document.body.appendChild(link);
      link.click();
      link.remove();
    } else {
      link.click();
    }
    setTimeout(() => {
      if (typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    }, 1000);
  }



  function formatAsCSV(data) {
    let csvLines = [];
    for (let i = 0; i < data.length; i++) {
      let row = data[i];
      if (!Array.isArray(row)) continue;
      let rowCols = [];
      for (let j = 0; j < row.length; j++) {
        let cell = row[j];
        let str = "";
        try { str = String(cell || ""); } catch(e) {}
        rowCols.push('"' + str.replace(/"/g, '""') + '"');
      }
      csvLines.push(rowCols.join(","));
    }
    return csvLines.join("\n");
  }

  function formatAsJSON(data, formatOption = 'arrayOfObjects') {
    if (formatOption === 'arrayOfArrays') {
      return JSON.stringify(data, null, 2);
    }
    
    if (formatOption === 'keyValuePairs') {
      let obj = {};
      data.forEach(row => {
        if (row && row.length >= 2) {
          let keyStr = "";
          try { keyStr = String(row[0] || "").trim(); } catch(e) {}
          let valStr = "";
          try { valStr = String(row[1] || ""); } catch(e) {}
          if (keyStr) obj[keyStr] = valStr;
        } else if (row && row.length === 1) {
          let keyStr = "";
          try { keyStr = String(row[0] || "").trim(); } catch(e) {}
          if (keyStr) obj[keyStr] = null;
        }
      });
      return JSON.stringify(obj, null, 2);
    }

    if (data.length > 1) {
      const headers = (data[0] || []).map(h => {
        try { return String(h || "").trim(); } catch(e) { return ""; }
      });
      const rows = data.slice(1);

      if (formatOption === 'objectOfObjects') {
        const result = {};
        rows.forEach(row => {
          let rowObj = {};
          let rowKey = "";
          if (Array.isArray(row)) {
            row.forEach((cell, i) => {
              let cellStr = "";
              try { cellStr = String(cell || ""); } catch(e) {}
              if (i === 0) {
                rowKey = cellStr.trim();
              } else {
                rowObj[headers[i] || `Column${i}`] = cellStr;
              }
            });
          }
          if (rowKey) {
            result[rowKey] = rowObj;
          }
        });
        return JSON.stringify(result, null, 2);
      } else {
        const objects = rows.map(row => {
          let obj = {};
          if (Array.isArray(row)) {
            row.forEach((cell, i) => {
              let cellStr = "";
              try { cellStr = String(cell || ""); } catch(e) {}
              obj[headers[i] || `Column${i}`] = cellStr;
            });
          }
          return obj;
        });
        return JSON.stringify(objects, null, 2);
      }
    } else {
      return JSON.stringify(data, null, 2);
    }
  }

  function formatAsTSV(data) {
    let tsvLines = [];
    for (let i = 0; i < data.length; i++) {
      let row = data[i];
      if (!Array.isArray(row)) continue;
      let rowCols = [];
      for (let j = 0; j < row.length; j++) {
        let cell = row[j];
        let str = "";
        try { str = String(cell || ""); } catch(e) {}
        rowCols.push(str);
      }
      tsvLines.push(rowCols.join("\t"));
    }
    return tsvLines.join("\n");
  }

  function extractTableAndDownload(table, format, jsonFormat = 'arrayOfObjects') {
    try {
      const data = getTableData(table) || [];

      if (format === 'csv') {
        const csvContent = formatAsCSV(data);
        downloadBlob(csvContent, "text/csv;charset=utf-8;", "table-export.csv");
      } else if (format === 'json') {
        const jsonContent = formatAsJSON(data, jsonFormat);
        downloadBlob(jsonContent, "application/json;charset=utf-8;", "table-export.json");
      } else if (format === 'tsv') {
        const tsvContent = formatAsTSV(data);
        navigator.clipboard.writeText(tsvContent).then(() => {
          showBanner("Table copied to clipboard as TSV!", "success");
        }).catch(err => {
          showBanner("Failed to copy to clipboard", "error");
        });
      }
    } catch (error) {
      console.error("Grid Genie Download Error:", error);
      showBanner("Failed to export table. Check console for details.", "error");
    }
  }

const showUploadSuccessToast = (message = "Upload Successful") => {
  const toast = document.createElement("div");
  toast.textContent = message;
  toast.id = "csv-upload-toast";

  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(-50%) translateY(-30px)";
  }, 1000);

  setTimeout(() => {
    toast.remove();
  }, 1300);
};


const parseCSVLine = (line) => {
  const values = [];
  let current = '';
  let insideQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    const next = line[i + 1];

    if (char === '"' && insideQuotes && next === '"') {
      current += '"';
      i++;
    } else if (char === '"') {
      insideQuotes = !insideQuotes;
    } else if (char === ',' && !insideQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }

  values.push(current.trim());
  return values;
}

const populateCell = (cell, rawValue) => {
  const cellValue = String(rawValue || "").trim().replace(/^"|"$/g, "");
  const input = cell.querySelector("input");
  const textarea = cell.querySelector("textarea");
  const select = cell.querySelector("select");

  if (input) {
    if (input.type === "checkbox") {
      const shouldBeChecked =
        cellValue.toLowerCase() === "true" ||
        cellValue === "1" ||
        cellValue.toLowerCase() === "yes";

      if (input.checked !== shouldBeChecked) {
        input.click();
      }
    } else if (input.type === "number") {
      if (!isNaN(cellValue) && cellValue !== "") {
        setInputValue(input, cellValue);
      }
    } else {
      setInputValue(input, cellValue);
    }
    return;
  }

  if (textarea) {
    setTextareaValue(textarea, cellValue);
    return;
  }

  if (select) {
    const options = Array.from(select.options);
    const matchingOption = options.find((opt) => opt.text.trim() === cellValue || opt.value === cellValue);
    if (matchingOption) {
      select.value = matchingOption.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return;
  }

  const editable = cell.matches('[contenteditable="true"]')
    ? cell
    : cell.querySelector('[contenteditable="true"]');
  if (editable) {
    editable.textContent = cellValue;
    editable.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    const div = cell.querySelector("div");
    const targetCell = div && div.classList.contains("drplt-text") ? div : cell;
    targetCell.textContent = cellValue;
  }

  // Visual feedback
  cell.style.transition = "background-color 0.4s ease";
  cell.style.backgroundColor = "rgba(76, 175, 80, 0.3)";
  setTimeout(() => {
    cell.style.backgroundColor = "";
  }, 800);
};

const populateTableWithData = (table, rawRows, useHeaders = true) => {
  const dataRows = [...rawRows];

  if (table && table.tagName === "TABLE") {
    const tbody = table.querySelector("tbody") || table;

    if (useHeaders) {
      const headers = dataRows.shift() || [];
      const headerRow = table.querySelector("thead") || table.querySelector("tr:has(th)");
      const headerCells = headerRow ? headerRow.querySelectorAll("th") : [];

      if (headerCells.length > 0) {
        headerCells.forEach((cell, index) => {
          if (headers[index]) {
            cell.textContent = headers[index];
          }
        });
      }
    }

    const tableRows = [...tbody.querySelectorAll("tr")].filter((row) => {
      return (
        row.querySelectorAll("td").length > 0 &&
        row.querySelectorAll(".drplt-no-border").length < 1
      );
    });

    for (let i = 0; i < dataRows.length && i < tableRows.length; i++) {
      const rowData = dataRows[i];
      const cells = tableRows[i].querySelectorAll("td");
      for (let j = 0; j < rowData.length && j < cells.length; j++) {
        populateCell(cells[j], rowData[j]);
      }
    }
    return;
  }

  const structure = getFakeTableStructure(table);
  if (!structure || structure.rows.length === 0) return;

  const hasExplicitHeader = structure.rows[0].isHeader;
  let bodyRows = structure.rows;

  if (useHeaders) {
    const headers = dataRows.shift() || [];
    if (hasExplicitHeader || structure.rows.length > 1) {
      structure.rows[0].cells.forEach((cell, index) => {
        if (headers[index]) {
          cell.textContent = headers[index];
        }
      });
      bodyRows = structure.rows.slice(1);
    }
  } else if (hasExplicitHeader) {
    bodyRows = structure.rows.slice(1);
  }

  for (let i = 0; i < dataRows.length && i < bodyRows.length; i++) {
    const rowData = dataRows[i];
    const cells = bodyRows[i].cells;
    for (let j = 0; j < rowData.length && j < cells.length; j++) {
      populateCell(cells[j], rowData[j]);
    }
  }
};

const enableCSVDropOnTable = (table) => {
  if (!table || table.dataset.csvDropEnabled) return;
  const wrapper = table.closest(".ext-table-wrapper");
  if (!wrapper) return;
  table.dataset.csvDropEnabled = "true";

  const uploadBtn = wrapper.querySelector(".csv-upload-button");
  const downloadBtn = wrapper.querySelector(".csv-download-button");

  table.addEventListener("dragover", (e) => {
    e.preventDefault();
    table.style.outline = "2px dashed #4CAF50";
    wrapper.classList.add("dragging-file");

    if (uploadBtn) uploadBtn.classList.add("showing");
    if (downloadBtn) downloadBtn.classList.add("hidden");
  });

  table.addEventListener("dragleave", () => {
    table.style.outline = "";
    wrapper.classList.remove("dragging-file");

    if (uploadBtn) uploadBtn.classList.remove("showing");
    if (downloadBtn) downloadBtn.classList.remove("hidden");
  });

  table.addEventListener("drop", (e) => {
    e.preventDefault();
    table.style.outline = "";
    wrapper.classList.remove("dragging-file");
    if (uploadBtn) uploadBtn.classList.remove("showing");
    if (downloadBtn) downloadBtn.classList.remove("hidden");

    const file = e.dataTransfer.files && e.dataTransfer.files.length > 0 ? e.dataTransfer.files[0] : null;
    if (!file) {
      console.log("No file was dropped or the file list is empty.");
      return;
    }

    const isCsv = file.name.endsWith(".csv");
    const isJson = file.name.endsWith(".json");
    if (!isCsv && !isJson) {
      showBanner("Unsupported file format. Please drop a CSV or JSON.", "error");
      return;
    }

    if (file) {
      const reader = new FileReader();
      reader.onload = function (event) {
        const fileText = event.target.result;
        let allRows = [];

        if (isCsv) {
          allRows = fileText.trim().split("\n").map(parseCSVLine);
        } else if (isJson) {
          try {
            const parsed = JSON.parse(fileText);
            if (Array.isArray(parsed) && parsed.length > 0) {
              if (typeof parsed[0] === 'object' && !Array.isArray(parsed[0])) {
                const headerSet = new Set();
                parsed.forEach(obj => {
                  if (typeof obj === 'object' && obj !== null) {
                    Object.keys(obj).forEach(k => headerSet.add(k));
                  }
                });
                const headers = Array.from(headerSet);
                allRows.push(headers);
                parsed.forEach(obj => {
                  allRows.push(headers.map(h => obj[h] !== null && obj[h] !== undefined ? String(obj[h]) : ""));
                });
              } else if (Array.isArray(parsed[0])) {
                allRows = parsed.map(row => row.map(String));
              }
            }
          } catch (err) {
            showBanner("Invalid JSON format", "error");
            return;
          }
        }

        const modal = createCsvModal(isJson);

        document.getElementById("csv-confirm").onclick = () => {
          const useHeaders = document.getElementById("csv-use-headers").checked;
          const cols = parseNumberInput(
            document.getElementById("csv-cols").value
          );
          const rows = parseNumberInput(
            document.getElementById("csv-rows").value
          );
          modal.remove();

          let dataRows = [...allRows];

          // Filter rows
          if (rows) {
            dataRows = dataRows.filter((_, i) => rows.includes(i + 1));
          }

          // Filter columns
          if (cols) {
            dataRows = dataRows.map((row) => cols.map((c) => row[c - 1] || ""));
          }

          populateTableWithData(table, dataRows, useHeaders);
          showUploadSuccessToast();
        };
      };

      reader.readAsText(file);
    }

    table.style.outline = "2px solid #4CAF50";
    setTimeout(() => {
      table.style.outline = "";
    }, 1000);
  });
}

const createJsonDownloadModal = (table) => {
  const existingModal = document.getElementById("jsonDownloadModal");
  if (existingModal) existingModal.remove();

  const modal = document.createElement("div");
  modal.id = "jsonDownloadModal";

  safeSetHTML(modal, `
    <div class="modal-content" style="min-width: 300px;">
      <h2>JSON Download Options</h2>
      <div style="margin-bottom: 12px; text-align: left;">
        <label class="json-format-option" style="display:block; margin-bottom: 8px; cursor: pointer; padding: 12px; border-radius: 8px; border: 2px solid #374151; background: #1f2937; transition: all 0.2s ease;">
          <input type="radio" name="json-format" value="arrayOfObjects" checked /> <strong style="font-size: 16px;">Array of Objects</strong><br/>
          <small style="color: #9ca3af; margin-left: 24px;">[{"col1":"val"}, ...]</small>
        </label>
        <label class="json-format-option" style="display:block; margin-bottom: 8px; cursor: pointer; padding: 12px; border-radius: 8px; border: 2px solid #374151; background: #1f2937; transition: all 0.2s ease;">
          <input type="radio" name="json-format" value="arrayOfArrays" /> <strong style="font-size: 16px;">2D Array</strong><br/>
          <small style="color: #9ca3af; margin-left: 24px;">[["col1","col2"], ["val1","val2"]]</small>
        </label>
        <label class="json-format-option" style="display:block; margin-bottom: 8px; cursor: pointer; padding: 12px; border-radius: 8px; border: 2px solid #374151; background: #1f2937; transition: all 0.2s ease;">
          <input type="radio" name="json-format" value="objectOfObjects" /> <strong style="font-size: 16px;">Object of Objects</strong><br/>
          <small style="color: #9ca3af; margin-left: 24px;">Uses 1st Column as Key (e.g. {"row1": {"col2":"val"}})</small>
        </label>
        <label class="json-format-option" style="display:block; margin-bottom: 8px; cursor: pointer; padding: 12px; border-radius: 8px; border: 2px solid #374151; background: #1f2937; transition: all 0.2s ease;">
          <input type="radio" name="json-format" value="keyValuePairs" /> <strong style="font-size: 16px;">Key-Value Pairs</strong><br/>
          <small style="color: #9ca3af; margin-left: 24px;">1st Col = Key, 2nd Col = Value (e.g. {"key1":"val1"})</small>
        </label>
      </div>
      <div style="margin-top: 16px; text-align: right;">
        <button id="json-cancel" style="margin-right: 8px;">Cancel</button>
        <button id="json-confirm">Download</button>
      </div>
    </div>
  `);

  document.body.appendChild(modal);

  const labels = modal.querySelectorAll('.json-format-option');
  const updateStyles = () => {
    labels.forEach(label => {
      if (label.querySelector('input').checked) {
        label.style.borderColor = '#00ffcc';
        label.style.background = 'rgba(0, 255, 204, 0.1)';
      } else {
        label.style.borderColor = '#374151';
        label.style.background = '#1f2937';
      }
    });
  };
  
  modal.querySelectorAll('input[name="json-format"]').forEach(input => {
    input.addEventListener('change', updateStyles);
  });
  updateStyles();

  document.getElementById("json-cancel").onclick = () => {
    modal.remove();
  };

  document.getElementById("json-confirm").onclick = () => {
    const format = document.querySelector('input[name="json-format"]:checked').value;
    extractTableAndDownload(table, 'json', format);
    modal.remove();
  };

  return modal;
};

const createCsvModal = (isJson = false) => {
  const existingModal = document.getElementById("csvUploadModal");
  if (existingModal) existingModal.remove();

  const modal = document.createElement("div");
  modal.id = "csvUploadModal";

  safeSetHTML(modal, `
    <div class="modal-content">
      <h2>${isJson ? 'JSON' : 'CSV'} Upload Options</h2>
      <label><input type="checkbox" id="csv-use-headers" checked /> Use ${isJson ? 'JSON keys / first row' : 'first row'} as headers</label>
      <label>Columns to include (e.g. 1,2,4):
        <input type="text" id="csv-cols" placeholder="All" />
      </label>
      <label>Rows to include (e.g. 2-5,8):
        <input type="text" id="csv-rows" placeholder="All" />
      </label>
      <div style="margin-top: 16px; text-align: right;">
        <button id="csv-cancel">Cancel</button>
        <button id="csv-confirm">Upload</button>
      </div>
    </div>
  `);

  document.body.appendChild(modal);

  document.getElementById("csv-cancel").onclick = () => {
    modal.remove();
  };

  return modal;
};


const parseNumberInput = (input) => {
  if (!input) return null;
  const parts = input.split(",").flatMap((part) => {
    if (part.includes("-")) {
      const [start, end] = part.split("-").map(Number);
      return Array.from({ length: end - start + 1 }, (_, i) => start + i);
    } else {
      return [parseInt(part)];
    }
  });
  return [...new Set(parts)].filter((n) => !isNaN(n));
}

function showBanner(message, type = "success") {
  const existingBanner = document.getElementById("grid-genie-banner");
  if (existingBanner) existingBanner.remove();

  const banner = document.createElement("div");
  banner.id = "grid-genie-banner";
  banner.innerText = message;
  banner.style.backgroundColor = type === "success" ? "#4CAF50" : type === "error" ? "#F44336" : "#2196F3";

  document.body.appendChild(banner);

  requestAnimationFrame(() => {
    banner.style.top = "0";
  });

  setTimeout(() => {
    banner.style.top = "-60px";
    setTimeout(() => banner.remove(), 400);
  }, 3000);
}



const parseCSVComplete = (csvText) => {
  const rows = [];
  let current = [];
  let value = '';
  let insideQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const char = csvText[i];
    const next = csvText[i + 1];

    if (char === '"' && insideQuotes && next === '"') {
      value += '"';
      i++;
    } else if (char === '"') {
      insideQuotes = !insideQuotes;
    } else if (char === ',' && !insideQuotes) {
      current.push(value);
      value = '';
    } else if ((char === '\n' || (char === '\r' && next === '\n')) && !insideQuotes) {
      if (char === '\r') i++;
      current.push(value);
      rows.push(current);
      current = [];
      value = '';
    } else {
      value += char;
    }
  }
  current.push(value);
  if (current.length > 1 || current[0] !== '') {
    rows.push(current);
  }
  return rows;
};

const isGoogleSheetsPage = () =>
  typeof window !== "undefined" &&
  window.location &&
  window.location.hostname === "docs.google.com" &&
  /\/spreadsheets\/d\//.test(window.location.pathname || "");

const fetchGoogleSheetCSV = async () => {
  const match = window.location.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!match) throw new Error("Could not find Sheet ID");
  const sheetId = match[1];

  const urlParams = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace("#", "?"));
  const gid = hashParams.get("gid") || urlParams.get("gid") || "0";

  const exportUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;

  showBanner("Fetching sheet data...", "message");
  const response = await fetch(exportUrl);
  if (!response.ok) throw new Error("Failed to fetch sheet data");

  return response.text();
};

const handleGoogleSheetsExport = async (targetFormat = "json") => {
  try {
    const csvText = await fetchGoogleSheetCSV();

    if (targetFormat === "csv") {
      downloadBlob(csvText, "text/csv;charset=utf-8;", "sheets-export.csv");
      showBanner("Exported Google Sheet as CSV!", "success");
      return;
    }

    const data = parseCSVComplete(csvText);

    const modal = createJsonDownloadModal(null);
    document.getElementById("json-confirm").onclick = () => {
      const format = document.querySelector('input[name="json-format"]:checked').value;
      const jsonContent = formatAsJSON(data, format);
      downloadBlob(jsonContent, "application/json;charset=utf-8;", "sheets-export.json");
      modal.remove();
    };
  } catch (e) {
    console.error(e);
    showBanner("Failed to export Google Sheet: " + e.message, "error");
  }
};

/**
 * Resolves the specific native <table> or Grid/Flexbox/ARIA fake table
 * containing `target` (typically the element from a `contextmenu` event).
 */
const findTableFromElement = (target) => {
  if (!target) return null;
  const el = target.nodeType === 1 ? target : target.parentElement;
  if (!el || typeof el.closest !== "function") return null;

  // If the user right-clicked one of Grid Genie's overlay buttons, resolve its wrapped table
  if (el.closest(".csv-download-button, .csv-upload-button")) {
    const btnWrapper = el.closest(".ext-table-wrapper");
    if (btnWrapper) {
      const wrapped = btnWrapper.querySelector("table, [data-grid-genie-fake-table='true']");
      if (wrapped && !isElementHidden(wrapped)) {
        return wrapped;
      }
    }
    return null;
  }

  let nativeCandidate = el.closest("table");
  while (nativeCandidate) {
    if (!isElementHidden(nativeCandidate)) {
      return nativeCandidate;
    }
    nativeCandidate = nativeCandidate.parentElement
      ? nativeCandidate.parentElement.closest("table")
      : null;
  }

  const wrapper = el.closest(".ext-table-wrapper");
  if (wrapper) {
    const wrapped = wrapper.querySelector("table, [data-grid-genie-fake-table='true']");
    if (wrapped && !isElementHidden(wrapped)) {
      return wrapped;
    }
  }

  const fakeMatches = [];
  let cursor = el;
  while (cursor && cursor !== document.body && cursor !== document.documentElement) {
    if (
      typeof cursor.matches === "function" &&
      cursor.matches('div, [role="table"], [role="grid"], [role="treegrid"]')
    ) {
      const structure = getFakeTableStructure(cursor);
      if (structure) {
        fakeMatches.push({ element: cursor, structure });
      }
    }
    cursor = cursor.parentElement;
  }

  if (fakeMatches.length > 0) {
    let best = fakeMatches[0];
    for (let i = 1; i < fakeMatches.length; i++) {
      const outer = fakeMatches[i];
      if (outer.structure.rowgroupChildren && outer.structure.rowgroupChildren.has(best.element)) {
        best = outer;
      }
    }
    return best.element;
  }

  return null;
};

/**
 * Exports the table targeted by the most recent right-click context menu event as CSV.
 */
const exportTableFromContextMenu = (targetArg = lastContextMenuTarget) => {
  if (isGoogleSheetsPage()) {
    handleGoogleSheetsExport("csv");
    return true;
  }

  if (!targetArg || (typeof document !== "undefined" && !document.contains(targetArg))) {
    showBanner("No table found at the clicked location. Right-click directly on a table.", "error");
    return false;
  }

  const table = findTableFromElement(targetArg);
  if (!table) {
    showBanner("No table found at the clicked location. Right-click directly on a table.", "error");
    return false;
  }

  try {
    const data = getTableData(table) || [];
    if (data.length === 0) {
      showBanner("The selected table has no data to export.", "error");
      return false;
    }

    const csvContent = formatAsCSV(data);
    downloadBlob(csvContent, "text/csv;charset=utf-8;", "table-export.csv");
    showBanner("Exported table as CSV!", "success");
    return true;
  } catch (error) {
    console.error("Grid Genie Context Menu Export Error:", error);
    showBanner("Failed to export table. Check console for details.", "error");
    return false;
  }
};

/* ==========================================================================
   List, Dropdown, Radio & Checkbox Detection + Export Modal
   ========================================================================== */

const normalizeOptionText = (text) =>
  String(text || "")
    .replace(/\s+/g, " ")
    .trim();

const getCleanElementText = (el, { excludeSelectors = null } = {}) => {
  if (!el) return "";
  const parts = [];
  const walk = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      parts.push(node.nodeValue || "");
      return;
    }
    if (node.nodeType !== 1) return;
    if (IGNORE_TAGS.has(node.tagName)) return;
    if (node !== el && excludeSelectors && typeof node.matches === "function" && node.matches(excludeSelectors)) {
      return;
    }
    if (node !== el && isElementHidden(node)) return;
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  walk(el);
  return normalizeOptionText(parts.join(" "));
};

const getAriaLabelledByText = (el) => {
  if (!el || typeof el.getAttribute !== "function" || typeof document === "undefined") return "";
  const ids = (el.getAttribute("aria-labelledby") || "").trim();
  if (!ids) return "";
  const texts = ids
    .split(/\s+/)
    .map((id) => document.getElementById(id))
    .filter(Boolean)
    .map((ref) => getCleanElementText(ref))
    .filter(Boolean);
  return normalizeOptionText(texts.join(" "));
};

const findLabelForControl = (control) => {
  if (!control || typeof document === "undefined") return null;
  if (control.id) {
    const labels = document.querySelectorAll("label[for]");
    for (const lbl of labels) {
      if (lbl.getAttribute("for") === control.id) {
        return lbl;
      }
    }
  }
  return typeof control.closest === "function" ? control.closest("label") : null;
};

const getControlLabelText = (control) => {
  if (!control) return "";
  const ariaLabel = normalizeOptionText(control.getAttribute && control.getAttribute("aria-label"));
  if (ariaLabel) return ariaLabel;

  const labelledBy = getAriaLabelledByText(control);
  if (labelledBy) return labelledBy;

  const labelEl = findLabelForControl(control);
  if (labelEl) {
    const text = getCleanElementText(labelEl, {
      excludeSelectors: "select, input, textarea, button, ul, ol",
    });
    if (text) return text;
  }

  // Fallback to adjacent non-empty text node (common for bare radio/checkbox inputs)
  if (control.nextSibling && control.nextSibling.nodeType === 3) {
    const siblingText = normalizeOptionText(control.nextSibling.nodeValue);
    if (siblingText) return siblingText;
  }
  if (
    control.nextElementSibling &&
    !["INPUT", "SELECT", "TEXTAREA", "UL", "OL"].includes(control.nextElementSibling.tagName)
  ) {
    const nextElText = getCleanElementText(control.nextElementSibling, {
      excludeSelectors: "input, select, textarea",
    });
    if (nextElText) return nextElText;
  }

  return "";
};

const cleanHeaderCandidate = (text) =>
  normalizeOptionText(text).replace(/[:*\u2022]+$/g, "").trim();

const inferContainerHeader = (container, fallback = "Item", controlEl = null) => {
  const candidates = [];

  if (controlEl) {
    candidates.push(getControlLabelText(controlEl));
  }

  if (container && container.nodeType === 1) {
    candidates.push(container.getAttribute("aria-label"));
    candidates.push(getAriaLabelledByText(container));

    const fieldset =
      container.tagName === "FIELDSET"
        ? container
        : typeof container.closest === "function"
        ? container.closest("fieldset")
        : null;
    if (fieldset) {
      const legend = fieldset.querySelector(":scope > legend") || fieldset.querySelector("legend");
      if (legend) candidates.push(getCleanElementText(legend));
    }

    // Check immediately preceding heading or label sibling
    let prev = container.previousElementSibling;
    if (prev && /^H[1-6]$|^LABEL$|^LEGEND$/.test(prev.tagName)) {
      candidates.push(getCleanElementText(prev, { excludeSelectors: "input, select, textarea" }));
    }

    if (controlEl) {
      candidates.push(controlEl.getAttribute("name"));
      candidates.push(controlEl.getAttribute("id"));
    }
    candidates.push(container.getAttribute("name"));
    candidates.push(container.getAttribute("id"));
  }

  for (const raw of candidates) {
    const cleaned = cleanHeaderCandidate(raw);
    if (cleaned) return cleaned;
  }
  return fallback;
};

const extractSelectOptions = (selectEl) => {
  const optionNodes = Array.from(selectEl.options || selectEl.querySelectorAll("option"));
  const items = [];
  for (const opt of optionNodes) {
    const label = normalizeOptionText(opt.textContent || opt.label || "");
    const value = opt.value !== undefined && opt.value !== null ? String(opt.value) : "";
    if (!label && !value) continue;
    items.push({
      label: label || value,
      value,
      selected: Boolean(opt.selected),
    });
  }
  const hasDistinctValues = items.some((it) => it.value !== "" && it.value !== it.label);
  return {
    kind: "select",
    kindLabel: "Dropdown",
    defaultHeader: inferContainerHeader(selectEl, "Option", selectEl),
    valueHeader: "value",
    hasDistinctValues,
    hasSelectionState: true,
    items,
    element: selectEl,
  };
};

const extractDatalistOptions = (inputEl, datalistEl) => {
  const optionNodes = Array.from(datalistEl.querySelectorAll("option"));
  const items = [];
  for (const opt of optionNodes) {
    const rawValue = opt.getAttribute("value") !== null ? String(opt.getAttribute("value")) : "";
    const rawLabel = normalizeOptionText(opt.textContent || opt.getAttribute("label") || "");
    const label = rawLabel || rawValue;
    const value = rawValue || rawLabel;
    if (!label && !value) continue;
    items.push({
      label,
      value,
      selected: Boolean(inputEl && inputEl.value && (inputEl.value === value || inputEl.value === label)),
    });
  }
  const hasDistinctValues = items.some((it) => it.value !== "" && it.value !== it.label);
  return {
    kind: "datalist",
    kindLabel: "Datalist",
    defaultHeader: inferContainerHeader(inputEl || datalistEl, "Option", inputEl),
    valueHeader: "value",
    hasDistinctValues,
    hasSelectionState: false,
    items,
    element: datalistEl,
  };
};

const findGroupContainerForInputs = (inputEl, selector, maxDepth = 4) => {
  const semantic =
    typeof inputEl.closest === "function"
      ? inputEl.closest('fieldset, [role="radiogroup"], [role="group"], ul, ol')
      : null;
  if (semantic && semantic.querySelectorAll(selector).length >= 1) {
    return semantic;
  }

  let cursor = inputEl.parentElement;
  let depth = 0;
  while (cursor && cursor !== document.body && cursor !== document.documentElement && depth < maxDepth) {
    if (cursor.querySelectorAll(selector).length >= 2) {
      return cursor;
    }
    if (cursor.tagName === "FORM" || cursor.tagName === "MAIN") break;
    cursor = cursor.parentElement;
    depth++;
  }
  return inputEl.parentElement || inputEl;
};

const extractNativeChoiceGroup = (inputs, kind, containerEl, fallbackName = null) => {
  const isRadio = kind === "radio";
  const items = [];
  for (const input of inputs) {
    if (isElementHidden(input)) continue;
    const hasExplicitValue = input.hasAttribute("value");
    const rawValue = hasExplicitValue ? String(input.getAttribute("value") || "") : "";
    const label = getControlLabelText(input) || rawValue || (isRadio ? "Radio" : "Checkbox");
    items.push({
      label,
      value: rawValue,
      selected: Boolean(input.checked),
    });
  }

  const hasDistinctValues = items.some((it) => it.value !== "" && it.value !== it.label);
  let defaultHeader = inferContainerHeader(containerEl, isRadio ? "Option" : "Options");
  if (defaultHeader === (isRadio ? "Option" : "Options") && fallbackName) {
    defaultHeader = cleanHeaderCandidate(fallbackName) || defaultHeader;
  }

  return {
    kind,
    kindLabel: isRadio ? "Radio Group" : "Checkbox Group",
    defaultHeader,
    valueHeader: "value",
    hasDistinctValues,
    hasSelectionState: true,
    items,
    element: containerEl,
  };
};

const extractNativeRadioGroup = (radioEl) => {
  let radios = [];
  let containerEl = null;

  if (radioEl.name) {
    const scope = radioEl.form || document;
    radios = Array.from(scope.querySelectorAll('input[type="radio"]')).filter(
      (el) => el.name === radioEl.name
    );
    containerEl =
      (typeof radioEl.closest === "function" &&
        radioEl.closest('fieldset, [role="radiogroup"], [role="group"], ul, ol')) ||
      radioEl.parentElement ||
      radioEl;
  } else {
    containerEl = findGroupContainerForInputs(radioEl, 'input[type="radio"]');
    radios = Array.from(containerEl.querySelectorAll('input[type="radio"]'));
  }

  if (radios.length === 0) radios = [radioEl];
  return extractNativeChoiceGroup(radios, "radio", containerEl, radioEl.name);
};

const extractNativeCheckboxGroup = (checkboxEl) => {
  let checkboxes = [];
  let containerEl = null;

  if (checkboxEl.name) {
    const scope = checkboxEl.form || document;
    const byName = Array.from(scope.querySelectorAll('input[type="checkbox"]')).filter(
      (el) => el.name === checkboxEl.name
    );
    if (byName.length >= 2) {
      checkboxes = byName;
      containerEl =
        (typeof checkboxEl.closest === "function" &&
          checkboxEl.closest('fieldset, [role="group"], ul, ol')) ||
        checkboxEl.parentElement ||
        checkboxEl;
    }
  }

  if (checkboxes.length === 0) {
    containerEl = findGroupContainerForInputs(checkboxEl, 'input[type="checkbox"]');
    checkboxes = Array.from(containerEl.querySelectorAll('input[type="checkbox"]'));
  }

  if (checkboxes.length === 0) checkboxes = [checkboxEl];
  return extractNativeChoiceGroup(checkboxes, "checkbox", containerEl, checkboxEl.name);
};

const extractAriaChoiceGroup = (containerEl, roleSelector, kind, kindLabel) => {
  const nodes = Array.from(containerEl.querySelectorAll(roleSelector)).filter((el) => !isElementHidden(el));
  const items = [];
  for (const node of nodes) {
    const label =
      getCleanElementText(node) || normalizeOptionText(node.getAttribute("aria-label") || "");
    const rawValue =
      node.getAttribute("data-value") ??
      (node.hasAttribute("value") ? node.getAttribute("value") : "") ??
      "";
    if (!label && !rawValue) continue;
    items.push({
      label: label || rawValue,
      value: String(rawValue),
      selected: node.getAttribute("aria-checked") === "true",
    });
  }
  const hasDistinctValues = items.some((it) => it.value !== "" && it.value !== it.label);
  return {
    kind,
    kindLabel,
    defaultHeader: inferContainerHeader(containerEl, "Option"),
    valueHeader: "value",
    hasDistinctValues,
    hasSelectionState: true,
    items,
    element: containerEl,
  };
};

const extractAriaOptionsContainer = (containerEl, kind, { includeHidden = false, controlEl = null } = {}) => {
  const selector =
    kind === "listbox"
      ? '[role="option"]'
      : '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';
  let nodes = Array.from(containerEl.querySelectorAll(selector));
  if (!includeHidden) {
    nodes = nodes.filter((el) => !isElementHidden(el));
  }

  const items = [];
  let sawSelectionAttr = false;
  for (const node of nodes) {
    const label =
      normalizeOptionText(node.getAttribute("aria-label") || "") ||
      (includeHidden ? normalizeOptionText(node.textContent || "") : getCleanElementText(node));
    const rawValue =
      node.getAttribute("data-value") ??
      (node.hasAttribute("value") ? node.getAttribute("value") : "") ??
      "";
    if (!label && !rawValue) continue;

    const ariaSelected = node.getAttribute("aria-selected");
    const ariaChecked = node.getAttribute("aria-checked");
    if (ariaSelected !== null || ariaChecked !== null) {
      sawSelectionAttr = true;
    }

    items.push({
      label: label || rawValue,
      value: String(rawValue),
      selected: ariaSelected === "true" || ariaChecked === "true",
    });
  }

  const hasDistinctValues = items.some((it) => it.value !== "" && it.value !== it.label);
  return {
    kind,
    kindLabel: kind === "listbox" ? "Dropdown" : "Menu",
    defaultHeader: inferContainerHeader(controlEl || containerEl, "Option", controlEl),
    valueHeader: "value",
    hasDistinctValues,
    hasSelectionState: sawSelectionAttr,
    items,
    element: containerEl,
  };
};

const extractDefinitionList = (dlEl) => {
  const items = [];
  const children = [];
  for (const child of Array.from(dlEl.children)) {
    if (isElementHidden(child)) continue;
    if (child.tagName === "DIV") {
      for (const grand of Array.from(child.children)) {
        if (!isElementHidden(grand)) children.push(grand);
      }
    } else {
      children.push(child);
    }
  }

  let currentItem = null;
  for (const child of children) {
    if (child.tagName === "DT") {
      const term = getCleanElementText(child);
      currentItem = { label: term, value: "", selected: false };
      if (term) items.push(currentItem);
    } else if (child.tagName === "DD") {
      const def = getCleanElementText(child);
      if (currentItem) {
        currentItem.value = currentItem.value ? `${currentItem.value}; ${def}` : def;
      } else if (def) {
        items.push({ label: def, value: "", selected: false });
      }
    }
  }

  const hasDistinctValues = items.some((it) => it.value !== "");
  return {
    kind: "dl",
    kindLabel: "Definition List",
    defaultHeader: inferContainerHeader(dlEl, "Term"),
    valueHeader: "Definition",
    hasDistinctValues,
    hasSelectionState: false,
    items,
    element: dlEl,
  };
};

const extractHtmlList = (listEl, { includeHidden = false } = {}) => {
  const isAriaList = (listEl.getAttribute("role") || "").toLowerCase() === "list";
  let itemEls = [];
  if (isAriaList) {
    itemEls = Array.from(listEl.querySelectorAll('[role="listitem"]')).filter(
      (el) => el.closest('[role="list"]') === listEl && (includeHidden || !isElementHidden(el))
    );
  } else {
    itemEls = Array.from(listEl.children).filter(
      (child) => child.tagName === "LI" && (includeHidden || !isElementHidden(child))
    );
  }

  // If the list is primarily a list of radio buttons or checkboxes, treat it as a choice group
  const radios = itemEls
    .map((li) => li.querySelector('input[type="radio"]'))
    .filter(Boolean);
  if (itemEls.length > 0 && radios.length >= Math.ceil(itemEls.length / 2)) {
    return extractNativeChoiceGroup(radios, "radio", listEl, radios[0].name);
  }

  const checkboxes = itemEls
    .map((li) => li.querySelector('input[type="checkbox"]'))
    .filter(Boolean);
  if (itemEls.length > 0 && checkboxes.length >= Math.ceil(itemEls.length / 2)) {
    return extractNativeChoiceGroup(checkboxes, "checkbox", listEl, checkboxes[0].name);
  }

  const items = [];
  for (const li of itemEls) {
    const text = includeHidden
      ? normalizeOptionText(li.textContent || "")
      : getCleanElementText(li, { excludeSelectors: "ul, ol" });
    if (!text) continue;
    items.push({ label: text, value: "", selected: false });
  }

  return {
    kind: "list",
    kindLabel: "List",
    defaultHeader: inferContainerHeader(listEl, "Item"),
    valueHeader: "value",
    hasDistinctValues: false,
    hasSelectionState: false,
    items,
    element: listEl,
  };
};

/**
 * Resolves a list, dropdown, datalist, radio group, or checkbox group from a DOM target
 * (typically `lastContextMenuTarget` from a right-click event).
 */
const extractListOrOptionsFromElement = (target) => {
  if (!target) return null;
  let el = target.nodeType === 1 ? target : target.parentElement;
  if (!el || typeof el.closest !== "function") return null;

  // Ignore Grid Genie's own UI elements
  if (
    el.closest(
      "#listExportModal, #jsonDownloadModal, #csvUploadModal, #grid-genie-banner, .csv-download-button, .csv-upload-button"
    )
  ) {
    return null;
  }

  // If user right-clicked a <label>, resolve its associated form control if present
  const labelEl = el.closest("label");
  if (labelEl) {
    let associated = labelEl.control || null;
    if (!associated && labelEl.htmlFor && typeof document !== "undefined") {
      associated = document.getElementById(labelEl.htmlFor);
    }
    if (!associated) {
      associated = labelEl.querySelector(
        'select, input[type="radio"], input[type="checkbox"], input[list]'
      );
    }
    if (associated) {
      el = associated;
    }
  }

  // 1. Native <select>
  const selectEl = el.closest("select");
  if (selectEl && !isElementHidden(selectEl)) {
    return extractSelectOptions(selectEl);
  }

  // 2. Native <input list="..."> with <datalist>
  const inputWithList = el.closest("input[list]");
  if (inputWithList && typeof document !== "undefined") {
    const datalistId = inputWithList.getAttribute("list");
    const datalistEl = datalistId ? document.getElementById(datalistId) : null;
    if (datalistEl && datalistEl.tagName === "DATALIST") {
      return extractDatalistOptions(inputWithList, datalistEl);
    }
  }

  // 3. Native radio or ARIA radiogroup/radio
  const nativeRadio = el.closest('input[type="radio"]');
  if (nativeRadio) {
    return extractNativeRadioGroup(nativeRadio);
  }
  const ariaRadioGroup = el.closest('[role="radiogroup"]');
  if (ariaRadioGroup && !isElementHidden(ariaRadioGroup)) {
    return extractAriaChoiceGroup(ariaRadioGroup, '[role="radio"]', "radio", "Radio Group");
  }
  const ariaRadio = el.closest('[role="radio"]');
  if (ariaRadio) {
    const groupContainer = findGroupContainerForInputs(ariaRadio, '[role="radio"]');
    return extractAriaChoiceGroup(groupContainer, '[role="radio"]', "radio", "Radio Group");
  }

  // 4. Native checkbox or ARIA checkbox
  const nativeCheckbox = el.closest('input[type="checkbox"]');
  if (nativeCheckbox) {
    return extractNativeCheckboxGroup(nativeCheckbox);
  }
  const ariaCheckbox = el.closest('[role="checkbox"]');
  if (ariaCheckbox) {
    const groupContainer = findGroupContainerForInputs(ariaCheckbox, '[role="checkbox"]');
    return extractAriaChoiceGroup(groupContainer, '[role="checkbox"]', "checkbox", "Checkbox Group");
  }

  // 5. ARIA combobox (supports collapsed/hidden popup listbox via aria-controls / aria-owns)
  const combobox = el.closest('[role="combobox"]');
  if (combobox && typeof document !== "undefined") {
    const innerSelect = combobox.querySelector("select");
    if (innerSelect) {
      return extractSelectOptions(innerSelect);
    }
    const controlledIds = (
      combobox.getAttribute("aria-controls") ||
      combobox.getAttribute("aria-owns") ||
      ""
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    for (const id of controlledIds) {
      const popup = document.getElementById(id);
      if (!popup) continue;
      if (popup.querySelector('[role="option"]')) {
        return extractAriaOptionsContainer(popup, "listbox", {
          includeHidden: true,
          controlEl: combobox,
        });
      }
      if (popup.tagName === "UL" || popup.tagName === "OL") {
        const res = extractHtmlList(popup, { includeHidden: true });
        res.kindLabel = "Dropdown";
        res.defaultHeader = inferContainerHeader(combobox, "Option", combobox);
        return res;
      }
    }
  }

  // 6. ARIA listbox / menu
  const listbox = el.closest('[role="listbox"]');
  if (listbox && !isElementHidden(listbox)) {
    return extractAriaOptionsContainer(listbox, "listbox");
  }
  const menu = el.closest('[role="menu"], [role="menubar"]');
  if (menu && !isElementHidden(menu)) {
    return extractAriaOptionsContainer(menu, "menu");
  }

  // 7. Definition list <dl>
  const dlEl = el.closest("dl");
  if (dlEl && !isElementHidden(dlEl)) {
    return extractDefinitionList(dlEl);
  }

  // 8. Native <ul> / <ol> or ARIA [role="list"]
  const htmlList = el.closest('ul, ol, [role="list"]');
  if (htmlList && !isElementHidden(htmlList)) {
    return extractHtmlList(htmlList);
  }

  // 9. Fieldset or role="group" containing radios/checkboxes (if user clicked whitespace inside the group)
  const groupBox = el.closest('fieldset, [role="group"]');
  if (groupBox && !isElementHidden(groupBox)) {
    const radios = Array.from(groupBox.querySelectorAll('input[type="radio"]'));
    if (radios.length > 0) {
      return extractNativeChoiceGroup(radios, "radio", groupBox, radios[0].name);
    }
    const checkboxes = Array.from(groupBox.querySelectorAll('input[type="checkbox"]'));
    if (checkboxes.length > 0) {
      return extractNativeChoiceGroup(checkboxes, "checkbox", groupBox, checkboxes[0].name);
    }
  }

  return null;
};

const formatListExport = (items, options = {}) => {
  const {
    format = "csv",
    header = "Item",
    includeValue = false,
    includeSelected = false,
    jsonStyle = "arrayOfObjects",
    valueHeader = "value",
  } = options;

  const cleanHeader = String(header || "").trim();
  const cleanValueHeader = String(valueHeader || "value").trim() || "value";
  const safeItems = Array.isArray(items) ? items : [];

  if (format === "csv") {
    const rows = [];
    if (cleanHeader) {
      const headerRow = [cleanHeader];
      if (includeValue) headerRow.push(cleanValueHeader);
      if (includeSelected) headerRow.push("selected");
      rows.push(headerRow);
    }
    for (const item of safeItems) {
      const row = [item.label ?? ""];
      if (includeValue) row.push(item.value ?? "");
      if (includeSelected) row.push(item.selected ? "true" : "false");
      rows.push(row);
    }
    return formatAsCSV(rows);
  }

  // JSON formatting
  const hasExtraFields = Boolean(includeValue || includeSelected);
  const keyName = cleanHeader || "item";
  const buildObj = (item) => {
    const obj = { [keyName]: item.label ?? "" };
    if (includeValue) obj[cleanValueHeader] = item.value ?? "";
    if (includeSelected) obj.selected = Boolean(item.selected);
    return obj;
  };

  if (jsonStyle === "simpleArray") {
    const payload = hasExtraFields
      ? safeItems.map(buildObj)
      : safeItems.map((it) => it.label ?? "");
    return JSON.stringify(payload, null, 2);
  }

  if (jsonStyle === "keyedArray") {
    const wrapperKey = cleanHeader || "items";
    const listVal = hasExtraFields
      ? safeItems.map(buildObj)
      : safeItems.map((it) => it.label ?? "");
    return JSON.stringify({ [wrapperKey]: listVal }, null, 2);
  }

  // Default: arrayOfObjects
  return JSON.stringify(safeItems.map(buildObj), null, 2);
};

const makeListExportFilename = (header, ext) => {
  const slug = String(header || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "list-export"}.${ext}`;
};

const createListExportModal = (detected) => {
  const existingModal = document.getElementById("listExportModal");
  if (existingModal) existingModal.remove();

  const modal = document.createElement("div");
  modal.id = "listExportModal";

  safeSetHTML(
    modal,
    `
    <div class="modal-content" role="dialog" aria-modal="true" aria-labelledby="list-export-title">
      <div class="gg-list-modal-header">
        <h2 id="list-export-title"></h2>
        <span id="list-export-count" class="gg-list-count-badge"></span>
      </div>

      <div class="gg-list-field">
        <span class="gg-list-label">Format</span>
        <div class="gg-list-format-toggle">
          <label class="gg-list-radio-pill">
            <input type="radio" name="list-export-format" value="csv" checked />
            <span>CSV</span>
          </label>
          <label class="gg-list-radio-pill">
            <input type="radio" name="list-export-format" value="json" />
            <span>JSON</span>
          </label>
        </div>
      </div>

      <div class="gg-list-field">
        <label for="list-export-header" class="gg-list-label" id="list-export-header-label">
          Column Header
        </label>
        <input type="text" id="list-export-header" placeholder="Leave blank for no header" />
      </div>

      <div class="gg-list-field" id="list-export-json-style-wrap" style="display: none;">
        <label for="list-export-json-style" class="gg-list-label">JSON Structure</label>
        <select id="list-export-json-style">
          <option value="arrayOfObjects">Array of Objects — [{"key": "val"}, ...]</option>
          <option value="keyedArray">Keyed Array — {"key": ["val1", "val2"]}</option>
          <option value="simpleArray">Simple Array — ["val1", "val2"]</option>
        </select>
      </div>

      <div class="gg-list-extras" id="list-export-extras" style="display: none;">
        <label class="gg-list-check" id="list-export-include-value-wrap" style="display: none;">
          <input type="checkbox" id="list-export-include-value" />
          <span id="list-export-include-value-label">Include option values</span>
        </label>
        <label class="gg-list-check" id="list-export-include-selected-wrap" style="display: none;">
          <input type="checkbox" id="list-export-include-selected" />
          <span>Include selected state</span>
        </label>
      </div>

      <div class="gg-list-field">
        <span class="gg-list-label">Preview</span>
        <pre id="list-export-preview" class="gg-list-preview"></pre>
      </div>

      <div class="gg-list-actions">
        <button type="button" id="list-export-cancel">Cancel</button>
        <button type="button" id="list-export-copy">Copy</button>
        <button type="button" id="list-export-download">Download</button>
      </div>
    </div>
  `
  );

  document.body.appendChild(modal);

  const titleEl = modal.querySelector("#list-export-title");
  const countEl = modal.querySelector("#list-export-count");
  const headerLabelEl = modal.querySelector("#list-export-header-label");
  const headerInput = modal.querySelector("#list-export-header");
  const jsonStyleWrap = modal.querySelector("#list-export-json-style-wrap");
  const jsonStyleSelect = modal.querySelector("#list-export-json-style");
  const extrasWrap = modal.querySelector("#list-export-extras");
  const includeValWrap = modal.querySelector("#list-export-include-value-wrap");
  const includeValLabel = modal.querySelector("#list-export-include-value-label");
  const includeValCheckbox = modal.querySelector("#list-export-include-value");
  const includeSelWrap = modal.querySelector("#list-export-include-selected-wrap");
  const includeSelCheckbox = modal.querySelector("#list-export-include-selected");
  const previewEl = modal.querySelector("#list-export-preview");
  const formatRadios = modal.querySelectorAll('input[name="list-export-format"]');

  titleEl.textContent = `Export ${detected.kindLabel}`;
  countEl.textContent = `${detected.items.length} item${detected.items.length === 1 ? "" : "s"}`;
  headerInput.value = detected.defaultHeader || "Item";

  if (detected.hasDistinctValues || detected.hasSelectionState) {
    extrasWrap.style.display = "block";
  }
  if (detected.hasDistinctValues) {
    includeValWrap.style.display = "flex";
    if (detected.kind === "dl") {
      includeValLabel.textContent = "Include definitions";
      includeValCheckbox.checked = true;
    }
  }
  if (detected.hasSelectionState) {
    includeSelWrap.style.display = "flex";
  }

  const getCurrentOptions = () => {
    const checkedRadio = modal.querySelector('input[name="list-export-format"]:checked');
    const format = checkedRadio ? checkedRadio.value : "csv";
    return {
      format,
      header: headerInput.value,
      includeValue: Boolean(detected.hasDistinctValues && includeValCheckbox.checked),
      includeSelected: Boolean(detected.hasSelectionState && includeSelCheckbox.checked),
      jsonStyle: jsonStyleSelect.value,
      valueHeader: detected.valueHeader || "value",
    };
  };

  const updateUI = () => {
    const opts = getCurrentOptions();
    const isJson = opts.format === "json";
    jsonStyleWrap.style.display = isJson ? "block" : "none";
    headerLabelEl.textContent = isJson ? "JSON Key" : "Column Header";

    formatRadios.forEach((radio) => {
      const pill = radio.closest(".gg-list-radio-pill");
      if (pill) pill.classList.toggle("active", radio.checked);
    });

    const previewItems = detected.items.slice(0, 5);
    let previewText = formatListExport(previewItems, opts);
    if (detected.items.length > 5) {
      previewText += `\n... (+${detected.items.length - 5} more)`;
    }
    previewEl.textContent = previewText;
  };

  formatRadios.forEach((r) => r.addEventListener("change", updateUI));
  headerInput.addEventListener("input", updateUI);
  jsonStyleSelect.addEventListener("change", updateUI);
  includeValCheckbox.addEventListener("change", updateUI);
  includeSelCheckbox.addEventListener("change", updateUI);

  const closeModal = () => {
    document.removeEventListener("keydown", onKeyDown);
    if (typeof modal.close === "function" && modal.open) {
      try {
        modal.close();
      } catch (_) {
        // Ignore if not open as top-layer dialog
      }
    }
    modal.remove();
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  // Prevent host-page keyboard shortcuts, dropdown handlers, and focus traps
  // from intercepting typing or stealing focus inside the export modal.
  const stopHostBubble = (e) => {
    if (e.type === "keydown" && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
      return;
    }
    e.stopPropagation();
  };
  ["keydown", "keypress", "keyup", "beforeinput", "input", "focusin", "mousedown", "pointerdown"].forEach(
    (evtName) => {
      modal.addEventListener(evtName, stopHostBubble);
    }
  );

  modal.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.target === modal) {
      closeModal();
    }
  });

  modal.querySelector("#list-export-cancel").addEventListener("click", closeModal);

  modal.querySelector("#list-export-copy").addEventListener("click", () => {
    const opts = getCurrentOptions();
    const output = formatListExport(detected.items, opts);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard
        .writeText(output)
        .then(() => {
          showBanner(`Copied ${detected.items.length} item(s) as ${opts.format.toUpperCase()}!`, "success");
          closeModal();
        })
        .catch(() => {
          showBanner("Failed to copy to clipboard.", "error");
        });
    } else {
      showBanner("Clipboard API unavailable on this page.", "error");
    }
  });

  modal.querySelector("#list-export-download").addEventListener("click", () => {
    const opts = getCurrentOptions();
    const output = formatListExport(detected.items, opts);
    const isJson = opts.format === "json";
    const mime = isJson ? "application/json;charset=utf-8;" : "text/csv;charset=utf-8;";
    const filename = makeListExportFilename(opts.header, isJson ? "json" : "csv");
    downloadBlob(output, mime, filename);
    showBanner(
      `Exported ${detected.items.length} item(s) as ${isJson ? "JSON" : "CSV"}!`,
      "success"
    );
    closeModal();
  });

  headerInput.readOnly = false;
  headerInput.disabled = false;

  updateUI();
  const focusHeaderInput = () => {
    if (!document.contains(headerInput)) return;
    headerInput.focus();
    if (typeof headerInput.select === "function") {
      headerInput.select();
    }
  };
  focusHeaderInput();
  // Re-focus after the browser finishes dismissing the native context menu
  setTimeout(focusHeaderInput, 50);

  return modal;
};

/**
 * Opens the List / Options export modal for the element targeted by the most recent right-click.
 */
const openListExportFromContextMenu = (targetArg = lastContextMenuTarget) => {
  if (!targetArg || (typeof document !== "undefined" && !document.contains(targetArg))) {
    showBanner("No list, dropdown, or option group found at the clicked location.", "error");
    return false;
  }

  const detected = extractListOrOptionsFromElement(targetArg);
  if (!detected || !detected.items || detected.items.length === 0) {
    showBanner("No list, dropdown, or option group found at the clicked location.", "error");
    return false;
  }

  createListExportModal(detected);
  return true;
};

const onTablesRendered = (cb, _attempts = 0) => {
  const tables = findTables();
  if (tables.length > 0) return cb(tables);
  if (_attempts === 1) {
    showBanner("Searching for tables on this page.", "message");
  }
  if (_attempts >= 15) {
    showBanner("No tables found on this page.", "error");
    return;
  }
  setTimeout(() => onTablesRendered(cb, _attempts + 1), 250);
};

const activateTables = () => {
  if (window.location.hostname === 'docs.google.com') {
    handleGoogleSheetsExport();
    return;
  }

  setTimeout(() => {
    onTablesRendered((tables) => {
      attachCSVDownloadButtons(tables);
      tables.forEach((table) => {
        enableCSVDropOnTable(table);
      });
      showBanner(`Activated ${tables.length} table(s)`, "success");
    });
  }, 500);
};

const deactivateTables = () => {
  const tables = document.querySelectorAll("table, [data-grid-genie-fake-table='true']");
  tables.forEach((table) => {
    const wrapper = table.closest(".ext-table-wrapper");
    if (wrapper) {
      wrapper.replaceWith(table);
    }
    table.removeAttribute("data-csv-button-attached");
    table.removeAttribute("data-csv-drop-enabled");
    table.removeAttribute("data-grid-genie-fake-table");
  });

  const toasts = document.querySelectorAll("#csv-upload-toast");
  toasts.forEach((toast) => toast.remove());
  showBanner(`Deactivated ${tables.length} table(s)`, "error");
};

if (typeof module !== 'undefined' && module.exports) {
  const compareExports = require('./csvCompare.js');
  const jsonCompareExports = require('./jsonCompare.js');
  module.exports = {
    parseCSVLine,
    parseCSVComplete,
    getTableData,
    formatAsCSV,
    formatAsJSON,
    formatAsTSV,
    setInputValue,
    setTextareaValue,
    parseGridColumnCount,
    getFakeTableStructure,
    detectFakeTables,
    findTables,
    findTableFromElement,
    exportTableFromContextMenu,
    extractListOrOptionsFromElement,
    formatListExport,
    makeListExportFilename,
    createListExportModal,
    openListExportFromContextMenu,
    attachCSVDownloadButtons,
    enableCSVDropOnTable,
    populateTableWithData,
    deactivateTables,
    ...compareExports,
    ...jsonCompareExports
  };
}


