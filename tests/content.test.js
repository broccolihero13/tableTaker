const {
  parseCSVLine,
  getTableData,
  formatAsJSON,
  formatAsTSV,
  parseGridColumnCount,
  detectFakeTables,
  findTables,
  findTableFromElement,
  exportTableFromContextMenu,
  attachCSVDownloadButtons,
  enableCSVDropOnTable,
  populateTableWithData,
  deactivateTables
} = require('../src/js/content.js');

describe('parseCSVLine', () => {
  test('parses simple csv line', () => {
    expect(parseCSVLine('A,B,C')).toEqual(['A', 'B', 'C']);
  });
  
  test('parses quotes containing commas', () => {
    expect(parseCSVLine('A,"B,C",D')).toEqual(['A', 'B,C', 'D']);
  });
  
  test('parses escaped quotes', () => {
    expect(parseCSVLine('A,"B""C",D')).toEqual(['A', 'B"C', 'D']);
  });
});

describe('getTableData', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('extracts basic table data', () => {
    document.body.innerHTML = `
      <table>
        <tr><th>Col1</th><th>Col2</th></tr>
        <tr><td>Val1</td><td>Val2</td></tr>
      </table>
    `;
    const table = document.querySelector('table');
    const data = getTableData(table);
    expect(data).toEqual([
      ['Col1', 'Col2'],
      ['Val1', 'Val2']
    ]);
  });

  test('extracts values from inputs, textareas, and selects', () => {
    document.body.innerHTML = `
      <table>
        <tr><th>Col1</th><th>Col2</th><th>Col3</th></tr>
        <tr>
          <td><input type="text" value="InputVal"></td>
          <td><textarea>TextareaVal</textarea></td>
          <td>
            <select>
              <option value="1">Opt1</option>
              <option value="2" selected>Opt2</option>
            </select>
          </td>
        </tr>
      </table>
    `;
    const table = document.querySelector('table');
    const data = getTableData(table);
    expect(data).toEqual([
      ['Col1', 'Col2', 'Col3'],
      ['InputVal', 'TextareaVal', 'Opt2']
    ]);
  });

  test('extracts checkboxes correctly', () => {
    document.body.innerHTML = `
      <table>
        <tr>
          <td><input type="checkbox" checked></td>
          <td><input type="checkbox"></td>
        </tr>
      </table>
    `;
    const table = document.querySelector('table');
    const data = getTableData(table);
    expect(data).toEqual([
      ['Yes', 'No']
    ]);
  });

  test('skips intermediate header rows but keeps the first one', () => {
    document.body.innerHTML = `
      <table>
        <tr><th>First</th><th>Header</th></tr>
        <tr><td>Data</td><td>1</td></tr>
        <tr><th>Intermediate</th><th>Header</th></tr>
        <tr><td>Data</td><td>2</td></tr>
      </table>
    `;
    const table = document.querySelector('table');
    const data = getTableData(table);
    expect(data).toEqual([
      ['First', 'Header'],
      ['Data', '1'],
      ['Data', '2']
    ]);
  });
});

describe('Format Generators', () => {
  const sampleData = [
    ['Name', 'Age'],
    ['Alice', '30'],
    ['Bob', '25']
  ];

  test('formatAsJSON generates correct JSON', () => {
    const jsonStr = formatAsJSON(sampleData);
    const parsed = JSON.parse(jsonStr);
    expect(parsed).toEqual([
      { Name: 'Alice', Age: '30' },
      { Name: 'Bob', Age: '25' }
    ]);
  });

  test('formatAsTSV generates correct TSV', () => {
    const tsvStr = formatAsTSV(sampleData);
    expect(tsvStr).toBe('Name\tAge\nAlice\t30\nBob\t25');
  });

  test('formatAsJSON handles missing columns gracefully', () => {
    const unevenData = [
      ['Name', 'Age'],
      ['Alice'], // Missing Age
      ['Bob', '25', 'Extra'] // Extra column
    ];
    const jsonStr = formatAsJSON(unevenData);
    const parsed = JSON.parse(jsonStr);
    expect(parsed).toEqual([
      { Name: 'Alice' },
      { Name: 'Bob', Age: '25', Column2: 'Extra' }
    ]);
  });
});

describe('CSS Grid / Flexbox Fake Table Detection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    global.requestAnimationFrame = (cb) => cb();
  });

  test('parseGridColumnCount handles track lists, repeat(), minmax(), and line names', () => {
    expect(parseGridColumnCount('100px 200px 1fr')).toBe(3);
    expect(parseGridColumnCount('repeat(4, 1fr)')).toBe(4);
    expect(parseGridColumnCount('repeat(3, minmax(0, 1fr))')).toBe(3);
    expect(parseGridColumnCount('40px repeat(3, 1fr)')).toBe(4);
    expect(parseGridColumnCount('[col1] 1fr [col2] 2fr')).toBe(2);
    expect(parseGridColumnCount('repeat(2, 100px 200px)')).toBe(4);
    expect(parseGridColumnCount('none')).toBe(0);
    expect(parseGridColumnCount('1fr')).toBe(1);
    expect(parseGridColumnCount('repeat(auto-fit, minmax(120px, 1fr))')).toBe(0);
  });

  test('detects and extracts Flexbox row-based fake table', () => {
    document.body.innerHTML = `
      <div id="flex-table" style="display: flex; flex-direction: column;">
        <div style="display: flex;">
          <div>Name</div><div>Email</div><div>Role</div>
        </div>
        <div style="display: flex;">
          <div>Alice</div><div>alice@example.com</div><div>Admin</div>
        </div>
        <div style="display: flex;">
          <div>Bob</div><div>bob@example.com</div><div>Editor</div>
        </div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(tables[0].id).toBe('flex-table');
    expect(getTableData(tables[0])).toEqual([
      ['Name', 'Email', 'Role'],
      ['Alice', 'alice@example.com', 'Admin'],
      ['Bob', 'bob@example.com', 'Editor']
    ]);
  });

  test('detects and extracts separated header + body rowgroup flex table without duplicating inner body', () => {
    document.body.innerHTML = `
      <div id="dashboard-table">
        <div class="table-header">
          <div style="display: flex;">
            <div>User</div><div>Plan</div><div>MRR</div>
          </div>
        </div>
        <div id="body-only" class="table-body">
          <div style="display: flex;">
            <div>Alice</div><div>Pro</div><div>$49</div>
          </div>
          <div style="display: flex;">
            <div>Bob</div><div>Team</div><div>$199</div>
          </div>
        </div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(tables[0].id).toBe('dashboard-table');
    expect(getTableData(tables[0])).toEqual([
      ['User', 'Plan', 'MRR'],
      ['Alice', 'Pro', '$49'],
      ['Bob', 'Team', '$199']
    ]);
  });

  test('detects and extracts per-row CSS Grid table (Tailwind style)', () => {
    document.body.innerHTML = `
      <style>
        .grid-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
      </style>
      <div id="tw-table">
        <div class="grid-row"><div>Task</div><div>Owner</div><div>Status</div></div>
        <div class="grid-row"><div>Auth</div><div>Alice</div><div>Done</div></div>
        <div class="grid-row"><div>Billing</div><div>Bob</div><div>In Progress</div></div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(tables[0].id).toBe('tw-table');
    expect(getTableData(tables[0])).toEqual([
      ['Task', 'Owner', 'Status'],
      ['Auth', 'Alice', 'Done'],
      ['Billing', 'Bob', 'In Progress']
    ]);
  });

  test('detects and extracts flat CSS Grid fake table without row wrappers', () => {
    document.body.innerHTML = `
      <div id="flat-grid" style="display: grid; grid-template-columns: 1fr 1fr 1fr;">
        <div>Name</div><div>Age</div><div>City</div>
        <div>Alice</div><div>30</div><div>NYC</div>
        <div>Bob</div><div>25</div><div>LA</div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(tables[0].id).toBe('flat-grid');
    expect(getTableData(tables[0])).toEqual([
      ['Name', 'Age', 'City'],
      ['Alice', '30', 'NYC'],
      ['Bob', '25', 'LA']
    ]);
  });

  test('detects ARIA role="grid" with rowgroups and skips intermediate columnheader rows', () => {
    document.body.innerHTML = `
      <div id="aria-grid" role="grid">
        <div role="rowgroup">
          <div role="row">
            <div role="columnheader">Item</div>
            <div role="columnheader">Qty</div>
          </div>
        </div>
        <div role="rowgroup">
          <div role="row">
            <div role="gridcell">Apples</div>
            <div role="gridcell">10</div>
          </div>
          <div role="row">
            <div role="columnheader">Item</div>
            <div role="columnheader">Qty</div>
          </div>
          <div role="row">
            <div role="gridcell">Oranges</div>
            <div role="gridcell">5</div>
          </div>
        </div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(tables[0].id).toBe('aria-grid');
    expect(getTableData(tables[0])).toEqual([
      ['Item', 'Qty'],
      ['Apples', '10'],
      ['Oranges', '5']
    ]);
  });

  test('detects Notion/Airtable-style flex table with trailing "+ New" row and form/aria controls', () => {
    document.body.innerHTML = `
      <div id="notion-table">
        <div style="display: flex;">
          <div>Task</div><div>Done</div><div>Priority</div><div>Notes</div>
        </div>
        <div style="display: flex;">
          <div><input type="text" value="Ship feature"></div>
          <div><input type="checkbox" checked></div>
          <div><select><option>Low</option><option selected>High</option></select></div>
          <div><div role="checkbox" aria-checked="false"></div></div>
        </div>
        <div style="display: flex;">
          <div><input type="text" value="Write docs"></div>
          <div><input type="checkbox"></div>
          <div><select><option selected>Low</option><option>High</option></select></div>
          <div><div role="checkbox" aria-checked="true"></div></div>
        </div>
        <div style="display: flex;"><button>+ New</button></div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(getTableData(tables[0])).toEqual([
      ['Task', 'Done', 'Priority', 'Notes'],
      ['Ship feature', 'Yes', 'High', 'No'],
      ['Write docs', 'No', 'Low', 'Yes']
    ]);
  });

  test('detects CSS display: table / table-row / table-cell on divs', () => {
    document.body.innerHTML = `
      <div id="css-table" style="display: table;">
        <div style="display: table-row;">
          <div style="display: table-cell;">Key</div>
          <div style="display: table-cell;">Value</div>
        </div>
        <div style="display: table-row;">
          <div style="display: table-cell;">Env</div>
          <div style="display: table-cell;">Prod</div>
        </div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(getTableData(tables[0])).toEqual([
      ['Key', 'Value'],
      ['Env', 'Prod']
    ]);
  });

  test('rejects false positives: navbars, icon+label sidebars, button toolbars, card galleries, hidden divs', () => {
    document.body.innerHTML = `
      <!-- Single-row navbar -->
      <div id="navbar" style="display: flex;">
        <div>Home</div><div>Pricing</div><div>Docs</div>
      </div>

      <!-- Icon + Label sidebar menu (only 1 content column) -->
      <div id="sidebar">
        <div style="display: flex;"><svg></svg><span>Dashboard</span></div>
        <div style="display: flex;"><svg></svg><span>Settings</span></div>
        <div style="display: flex;"><svg></svg><span>Billing</span></div>
      </div>

      <!-- Multi-row button toolbar -->
      <div id="toolbar">
        <div style="display: flex;"><button>Bold</button><button>Italic</button></div>
        <div style="display: flex;"><button>Left</button><button>Right</button></div>
      </div>

      <!-- Flat CSS Grid product card gallery -->
      <div id="card-grid" style="display: grid; grid-template-columns: repeat(2, 1fr);">
        <div><img src="a.png"><h3>Card 1</h3><p>Description 1</p></div>
        <div><img src="b.png"><h3>Card 2</h3><p>Description 2</p></div>
        <div><img src="c.png"><h3>Card 3</h3><p>Description 3</p></div>
        <div><img src="d.png"><h3>Card 4</h3><p>Description 4</p></div>
      </div>

      <!-- Hidden fake table -->
      <div id="hidden-table" style="display: none;">
        <div style="display: flex;"><div>A</div><div>B</div></div>
        <div style="display: flex;"><div>1</div><div>2</div></div>
      </div>

      <!-- Inside nav landmark -->
      <nav>
        <div id="nav-flex">
          <div style="display: flex;"><div>Link1</div><div>Desc1</div></div>
          <div style="display: flex;"><div>Link2</div><div>Desc2</div></div>
        </div>
      </nav>
    `;
    expect(detectFakeTables()).toEqual([]);
  });

  test('findTables prefers visible native <table> elements and falls back to fake tables when none exist', () => {
    document.body.innerHTML = `
      <table id="real-table">
        <tr><th>A</th><th>B</th></tr>
        <tr><td>1</td><td>2</td></tr>
      </table>
      <div id="fake-table">
        <div style="display: flex;"><div>X</div><div>Y</div></div>
        <div style="display: flex;"><div>3</div><div>4</div></div>
      </div>
    `;
    const withReal = findTables();
    expect(withReal).toHaveLength(1);
    expect(withReal[0].id).toBe('real-table');

    // Hidden native <table> should not block fake table fallback
    document.getElementById('real-table').style.display = 'none';
    const fallback = findTables();
    expect(fallback).toHaveLength(1);
    expect(fallback[0].id).toBe('fake-table');
  });

  test('keeps inner fake table and discards outer layout wrapper', () => {
    document.body.innerHTML = `
      <div id="outer-layout">
        <div style="display: flex;">
          <div>
            <div id="inner-table">
              <div style="display: flex;"><div>H1</div><div>H2</div></div>
              <div style="display: flex;"><div>V1</div><div>V2</div></div>
            </div>
          </div>
          <div>Sidebar Note</div>
        </div>
        <div style="display: flex;">
          <div>Footer Left</div>
          <div>Footer Right</div>
        </div>
      </div>
    `;
    const tables = detectFakeTables();
    expect(tables).toHaveLength(1);
    expect(tables[0].id).toBe('inner-table');
  });

  test('attachCSVDownloadButtons, enableCSVDropOnTable, and deactivateTables work on fake tables', () => {
    document.body.innerHTML = `
      <div id="flex-table">
        <div style="display: flex;"><div>Name</div><div>Score</div></div>
        <div style="display: flex;"><div>Alice</div><div>10</div></div>
        <div style="display: flex;"><div>Bob</div><div>20</div></div>
      </div>
    `;

    const tables = findTables();
    attachCSVDownloadButtons(tables);
    tables.forEach((t) => enableCSVDropOnTable(t));

    const flexTable = document.getElementById('flex-table');
    expect(flexTable.dataset.csvButtonAttached).toBe('true');
    expect(flexTable.dataset.gridGenieFakeTable).toBe('true');
    expect(flexTable.closest('.ext-table-wrapper')).not.toBeNull();
    expect(document.querySelectorAll('.csv-download-button')).toHaveLength(3);

    // Calling attach again should not duplicate wrappers or buttons
    attachCSVDownloadButtons(findTables());
    expect(document.querySelectorAll('.ext-table-wrapper')).toHaveLength(1);

    // Deactivate unwraps cleanly
    deactivateTables();
    expect(document.querySelectorAll('.ext-table-wrapper')).toHaveLength(0);
    expect(flexTable.hasAttribute('data-csv-button-attached')).toBe(false);
    expect(flexTable.hasAttribute('data-grid-genie-fake-table')).toBe(false);
  });

  test('populateTableWithData populates fake tables (text, inputs, contenteditable)', () => {
    document.body.innerHTML = `
      <div id="flex-table">
        <div style="display: flex;"><div>OldH1</div><div>OldH2</div><div>OldH3</div></div>
        <div style="display: flex;">
          <div><input type="text" value=""></div>
          <div contenteditable="true"></div>
          <div>OldText</div>
        </div>
      </div>
    `;
    const flexTable = document.getElementById('flex-table');
    populateTableWithData(
      flexTable,
      [
        ['Name', 'Role', 'Status'],
        ['Alice', 'Engineer', 'Active']
      ],
      true
    );

    expect(getTableData(flexTable)).toEqual([
      ['Name', 'Role', 'Status'],
      ['Alice', 'Engineer', 'Active']
    ]);
  });
});

describe('Context Menu Table Resolution & Export', () => {
  let originalCreateObjectURL;
  let originalRevokeObjectURL;
  let createdBlobs;
  let clickedLinks;

  beforeEach(() => {
    document.body.innerHTML = '';
    global.requestAnimationFrame = (cb) => cb();
    createdBlobs = [];
    clickedLinks = [];

    originalCreateObjectURL = URL.createObjectURL;
    originalRevokeObjectURL = URL.revokeObjectURL;

    URL.createObjectURL = jest.fn((blob) => {
      createdBlobs.push(blob);
      return 'blob:mock-url';
    });
    URL.revokeObjectURL = jest.fn();

    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      clickedLinks.push({ download: this.download, href: this.href });
    });
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    jest.restoreAllMocks();
  });

  test('findTableFromElement resolves specific native table among multiple tables', () => {
    document.body.innerHTML = `
      <table id="t1"><tr><th>A</th></tr><tr><td>1</td></tr></table>
      <table id="t2"><tr><th>B</th></tr><tr><td><span id="target-span">2</span></td></tr></table>
    `;
    const span = document.getElementById('target-span');
    const found = findTableFromElement(span);
    expect(found).toBe(document.getElementById('t2'));
  });

  test('findTableFromElement resolves innermost nested native table', () => {
    document.body.innerHTML = `
      <table id="outer">
        <tr>
          <td>
            <table id="inner">
              <tr><td><strong id="inner-cell">Deep</strong></td></tr>
            </table>
          </td>
        </tr>
      </table>
    `;
    const found = findTableFromElement(document.getElementById('inner-cell'));
    expect(found).toBe(document.getElementById('inner'));
  });

  test('findTableFromElement resolves wrapped table when clicking overlay download button', () => {
    document.body.innerHTML = `
      <table id="wrapped-table">
        <tr><th>Col</th></tr>
        <tr><td>Val</td></tr>
      </table>
    `;
    attachCSVDownloadButtons();
    const btn = document.querySelector('.csv-download-button');
    const found = findTableFromElement(btn);
    expect(found).toBe(document.getElementById('wrapped-table'));
  });

  test('findTableFromElement resolves Flexbox/Grid fake table even when a native table exists elsewhere', () => {
    document.body.innerHTML = `
      <table id="other-native">
        <tr><th>X</th><th>Y</th></tr>
        <tr><td>1</td><td>2</td></tr>
      </table>
      <div id="dashboard-table">
        <div class="table-header">
          <div style="display: flex;"><div>User</div><div>Plan</div></div>
        </div>
        <div id="body-only" class="table-body">
          <div style="display: flex;"><div id="fake-cell">Alice</div><div>Pro</div></div>
          <div style="display: flex;"><div>Bob</div><div>Team</div></div>
        </div>
      </div>
    `;
    const found = findTableFromElement(document.getElementById('fake-cell'));
    expect(found).toBe(document.getElementById('dashboard-table'));
  });

  test('findTableFromElement returns null for non-table elements', () => {
    document.body.innerHTML = `<div id="plain"><p id="para">Just text</p></div>`;
    expect(findTableFromElement(document.getElementById('para'))).toBeNull();
  });

  test('exportTableFromContextMenu exports only the right-clicked table on contextmenu event', async () => {
    document.body.innerHTML = `
      <table id="first">
        <tr><th>Wrong</th><th>Table</th></tr>
        <tr><td>No</td><td>1</td></tr>
      </table>
      <table id="second">
        <tr><th>Name</th><th>Score</th></tr>
        <tr><td id="clicked-td">Alice</td><td>42</td></tr>
      </table>
    `;

    const td = document.getElementById('clicked-td');
    td.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));

    const result = exportTableFromContextMenu();
    expect(result).toBe(true);
    expect(clickedLinks).toEqual([{ download: 'table-export.csv', href: 'blob:mock-url' }]);
    expect(createdBlobs).toHaveLength(1);
    const csvText = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(createdBlobs[0]);
    });
    expect(csvText).toBe('"Name","Score"\n"Alice","42"');

    const banner = document.getElementById('grid-genie-banner');
    expect(banner).not.toBeNull();
    expect(banner.innerText).toContain('Exported table as CSV');
  });

  test('exportTableFromContextMenu shows error banner when right-clicked outside any table', () => {
    document.body.innerHTML = `<div id="outside">Hello world</div>`;
    const outside = document.getElementById('outside');
    outside.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));

    const result = exportTableFromContextMenu();
    expect(result).toBe(false);
    expect(clickedLinks).toHaveLength(0);

    const banner = document.getElementById('grid-genie-banner');
    expect(banner).not.toBeNull();
    expect(banner.innerText).toContain('No table found');
  });

  test('exportTableFromContextMenu handles text node targets and empty tables gracefully', () => {
    document.body.innerHTML = `<table id="empty"></table><div id="text-host"><table id="with-text"><tr><td id="cell">CellVal</td></tr></table></div>`;
    const textNode = document.getElementById('cell').firstChild;
    expect(findTableFromElement(textNode)).toBe(document.getElementById('with-text'));

    const emptyTable = document.getElementById('empty');
    expect(exportTableFromContextMenu(emptyTable)).toBe(false);
    const banner = document.getElementById('grid-genie-banner');
    expect(banner.innerText).toContain('no data');
  });

  test('detects and exports all 3 fake table patterns including Grid with Column Span', async () => {
    const html = `<!DOCTYPE html>
<html>
<head>
  <style>
    .flat-grid { display: grid; grid-template-columns: repeat(3, 1fr); }
    .aria-row { display: flex; }
    .span-grid { display: grid; grid-template-columns: repeat(3, 1fr); }
    .span-2 { grid-column: span 2; }
  </style>
</head>
<body>
  <div class="flat-grid">
    <div class="header">Name</div><div class="header">Role</div><div class="header">Status</div>
    <div>Alice</div><div>Engineer</div><div>Active</div>
    <div>Bob</div><div>Designer</div><div>Away</div>
  </div>
  <div role="grid">
    <div role="row" class="aria-row">
      <div role="columnheader" class="aria-cell">Item</div>
      <div role="columnheader" class="aria-cell">Qty</div>
      <div role="columnheader" class="aria-cell">Price</div>
    </div>
    <div role="row" class="aria-row">
      <div role="gridcell" class="aria-cell">Widget A</div>
      <div role="gridcell" class="aria-cell">10</div>
      <div role="gridcell" class="aria-cell">$25.00</div>
    </div>
  </div>
  <div class="span-grid">
    <div class="header">ID</div><div class="header">Notes</div><div class="header">Total</div>
    <div>#101</div><div class="span-2">Merged description & total</div>
  </div>
</body>
</html>`;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    document.head.innerHTML = doc.head.innerHTML;
    document.body.innerHTML = doc.body.innerHTML;

    const tables = findTables();
    expect(tables).toHaveLength(3);

    // 1. Flat CSS Grid
    const flatCell = Array.from(document.querySelectorAll('.flat-grid > div')).find(
      (el) => el.textContent === 'Alice'
    );
    expect(findTableFromElement(flatCell)).toBe(document.querySelector('.flat-grid'));
    expect(getTableData(document.querySelector('.flat-grid'))).toEqual([
      ['Name', 'Role', 'Status'],
      ['Alice', 'Engineer', 'Active'],
      ['Bob', 'Designer', 'Away'],
    ]);

    // 2. ARIA Grid (Row-Wrapped Flex)
    const ariaCell = Array.from(document.querySelectorAll('[role="gridcell"]')).find(
      (el) => el.textContent === 'Widget A'
    );
    expect(findTableFromElement(ariaCell)).toBe(document.querySelector('[role="grid"]'));
    expect(getTableData(document.querySelector('[role="grid"]'))).toEqual([
      ['Item', 'Qty', 'Price'],
      ['Widget A', '10', '$25.00'],
    ]);

    // 3. Grid with Column Span
    const spanCell = document.querySelector('.span-grid .span-2');
    const spanGrid = document.querySelector('.span-grid');
    expect(findTableFromElement(spanCell)).toBe(spanGrid);
    expect(getTableData(spanGrid)).toEqual([
      ['ID', 'Notes', 'Total'],
      ['#101', 'Merged description & total'],
    ]);

    spanCell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(exportTableFromContextMenu()).toBe(true);
    const csvText = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(createdBlobs[0]);
    });
    expect(csvText).toBe('"ID","Notes","Total"\n"#101","Merged description & total"');
  });

  test('supports Chrome computed gridColumnStart/gridColumnEnd and 1 / -1 spanning while rejecting incomplete grids', () => {
    document.body.innerHTML = `
      <div id="chrome-span-grid" style="display: grid; grid-template-columns: 100px 100px 100px;">
        <div style="grid-column-start: 1; grid-column-end: -1;">Full Header</div>
        <div>A</div><div>B</div><div>C</div>
        <div style="grid-column-start: span 2; grid-column-end: auto;">Merged AB</div><div>C2</div>
      </div>
      <div id="incomplete-grid" style="display: grid; grid-template-columns: 1fr 1fr 1fr;">
        <div>1</div><div>2</div><div>3</div>
        <div>4</div>
      </div>
    `;

    const chromeGrid = document.getElementById('chrome-span-grid');
    const incompleteGrid = document.getElementById('incomplete-grid');

    expect(findTableFromElement(chromeGrid.children[4])).toBe(chromeGrid);
    expect(getTableData(chromeGrid)).toEqual([
      ['Full Header'],
      ['A', 'B', 'C'],
      ['Merged AB', 'C2'],
    ]);
    expect(findTableFromElement(incompleteGrid.children[0])).toBeNull();
  });
});
