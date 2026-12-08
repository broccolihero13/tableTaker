/**
 * @jest-environment jsdom
 */

const {
  extractListOrOptionsFromElement,
  formatListExport,
  makeListExportFilename,
  openListExportFromContextMenu,
} = require('../src/js/content.js');

describe('List, Dropdown, Radio & Checkbox Detection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('detects native <select> dropdown options, values, selected state, and associated label', () => {
    document.body.innerHTML = `
      <label for="country-select">Country:</label>
      <select id="country-select" name="country">
        <option value="US">United States</option>
        <option value="CA" selected>Canada</option>
        <option value="UK">United Kingdom</option>
      </select>
    `;

    const select = document.getElementById('country-select');
    const result = extractListOrOptionsFromElement(select);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('select');
    expect(result.kindLabel).toBe('Dropdown');
    expect(result.defaultHeader).toBe('Country');
    expect(result.hasDistinctValues).toBe(true);
    expect(result.hasSelectionState).toBe(true);
    expect(result.items).toEqual([
      { label: 'United States', value: 'US', selected: false },
      { label: 'Canada', value: 'CA', selected: true },
      { label: 'United Kingdom', value: 'UK', selected: false },
    ]);

    // Also works when right-clicking the associated <label>
    const labelEl = document.querySelector('label[for="country-select"]');
    const fromLabel = extractListOrOptionsFromElement(labelEl);
    expect(fromLabel.kind).toBe('select');
    expect(fromLabel.items).toHaveLength(3);
  });

  test('detects <input list="..."> with <datalist> options', () => {
    document.body.innerHTML = `
      <label for="browser-input">Browser</label>
      <input id="browser-input" list="browsers" value="Firefox" />
      <datalist id="browsers">
        <option value="Chrome"></option>
        <option value="Firefox"></option>
        <option value="Safari"></option>
      </datalist>
    `;

    const input = document.getElementById('browser-input');
    const result = extractListOrOptionsFromElement(input);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('datalist');
    expect(result.defaultHeader).toBe('Browser');
    expect(result.items.map((i) => i.label)).toEqual(['Chrome', 'Firefox', 'Safari']);
  });

  test('detects native radio button group by name and infers header from fieldset legend', () => {
    document.body.innerHTML = `
      <form>
        <fieldset>
          <legend>Shipping Speed</legend>
          <label><input type="radio" name="shipping" value="std" checked /> Standard</label>
          <label><input type="radio" name="shipping" value="exp" /> Express</label>
          <label><input type="radio" name="shipping" value="ovn" /> Overnight</label>
        </fieldset>
      </form>
    `;

    const radio = document.querySelector('input[value="exp"]');
    const result = extractListOrOptionsFromElement(radio);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('radio');
    expect(result.kindLabel).toBe('Radio Group');
    expect(result.defaultHeader).toBe('Shipping Speed');
    expect(result.hasDistinctValues).toBe(true);
    expect(result.hasSelectionState).toBe(true);
    expect(result.items).toEqual([
      { label: 'Standard', value: 'std', selected: true },
      { label: 'Express', value: 'exp', selected: false },
      { label: 'Overnight', value: 'ovn', selected: false },
    ]);
  });

  test('detects native checkbox group and does not treat missing value attr as distinct value', () => {
    document.body.innerHTML = `
      <fieldset>
        <legend>Toppings</legend>
        <label><input type="checkbox" checked /> Pepperoni</label>
        <label><input type="checkbox" /> Mushrooms</label>
        <label><input type="checkbox" checked /> Olives</label>
      </fieldset>
    `;

    const cb = document.querySelectorAll('input[type="checkbox"]')[1];
    const result = extractListOrOptionsFromElement(cb);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('checkbox');
    expect(result.kindLabel).toBe('Checkbox Group');
    expect(result.defaultHeader).toBe('Toppings');
    expect(result.hasDistinctValues).toBe(false);
    expect(result.hasSelectionState).toBe(true);
    expect(result.items).toEqual([
      { label: 'Pepperoni', value: '', selected: true },
      { label: 'Mushrooms', value: '', selected: false },
      { label: 'Olives', value: '', selected: true },
    ]);
  });

  test('detects <ul> / <ol> lists and excludes nested sub-list text from parent items', () => {
    document.body.innerHTML = `
      <h3>Fruits</h3>
      <ul id="fruit-list">
        <li>Apple</li>
        <li>Banana
          <ul>
            <li>Cavendish</li>
          </ul>
        </li>
        <li>Cherry</li>
      </ul>
    `;

    const firstLi = document.querySelector('#fruit-list > li');
    const result = extractListOrOptionsFromElement(firstLi);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('list');
    expect(result.defaultHeader).toBe('Fruits');
    expect(result.items.map((i) => i.label)).toEqual(['Apple', 'Banana', 'Cherry']);
  });

  test('detects <ul> containing checkboxes as a Checkbox Group', () => {
    document.body.innerHTML = `
      <ul aria-label="Permissions">
        <li><label><input type="checkbox" value="read" checked /> Read</label></li>
        <li><label><input type="checkbox" value="write" /> Write</label></li>
      </ul>
    `;

    const ul = document.querySelector('ul');
    const result = extractListOrOptionsFromElement(ul);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('checkbox');
    expect(result.defaultHeader).toBe('Permissions');
    expect(result.items).toEqual([
      { label: 'Read', value: 'read', selected: true },
      { label: 'Write', value: 'write', selected: false },
    ]);
  });

  test('detects definition list <dl> with <dt> and <dd> pairs', () => {
    document.body.innerHTML = `
      <dl aria-label="Glossary">
        <dt>CSV</dt>
        <dd>Comma-Separated Values</dd>
        <dt>JSON</dt>
        <dd>JavaScript Object Notation</dd>
      </dl>
    `;

    const dt = document.querySelector('dt');
    const result = extractListOrOptionsFromElement(dt);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('dl');
    expect(result.defaultHeader).toBe('Glossary');
    expect(result.valueHeader).toBe('Definition');
    expect(result.hasDistinctValues).toBe(true);
    expect(result.items).toEqual([
      { label: 'CSV', value: 'Comma-Separated Values', selected: false },
      { label: 'JSON', value: 'JavaScript Object Notation', selected: false },
    ]);
  });

  test('detects ARIA combobox linked to a hidden listbox via aria-controls', () => {
    document.body.innerHTML = `
      <button role="combobox" aria-label="Priority" aria-controls="priority-listbox">High</button>
      <div id="priority-listbox" role="listbox" style="display: none;">
        <div role="option" data-value="p1" aria-selected="true">High</div>
        <div role="option" data-value="p2" aria-selected="false">Medium</div>
        <div role="option" data-value="p3" aria-selected="false">Low</div>
      </div>
    `;

    const combo = document.querySelector('[role="combobox"]');
    const result = extractListOrOptionsFromElement(combo);

    expect(result).not.toBeNull();
    expect(result.kind).toBe('listbox');
    expect(result.defaultHeader).toBe('Priority');
    expect(result.hasDistinctValues).toBe(true);
    expect(result.hasSelectionState).toBe(true);
    expect(result.items).toEqual([
      { label: 'High', value: 'p1', selected: true },
      { label: 'Medium', value: 'p2', selected: false },
      { label: 'Low', value: 'p3', selected: false },
    ]);
  });

  test('detects ARIA radiogroup and menu items', () => {
    document.body.innerHTML = `
      <div role="radiogroup" aria-label="Theme">
        <div role="radio" aria-checked="true">Light</div>
        <div role="radio" aria-checked="false">Dark</div>
      </div>
      <div role="menu" aria-label="Actions">
        <div role="menuitem">Edit</div>
        <div role="menuitem">Delete</div>
      </div>
    `;

    const radioResult = extractListOrOptionsFromElement(document.querySelector('[role="radio"]'));
    expect(radioResult.kind).toBe('radio');
    expect(radioResult.defaultHeader).toBe('Theme');
    expect(radioResult.items).toEqual([
      { label: 'Light', value: '', selected: true },
      { label: 'Dark', value: '', selected: false },
    ]);

    const menuResult = extractListOrOptionsFromElement(document.querySelector('[role="menuitem"]'));
    expect(menuResult.kind).toBe('menu');
    expect(menuResult.defaultHeader).toBe('Actions');
    expect(menuResult.items.map((i) => i.label)).toEqual(['Edit', 'Delete']);
  });

  test('returns null for plain paragraphs outside any list or option group', () => {
    document.body.innerHTML = `<p id="plain">Just some text</p>`;
    expect(extractListOrOptionsFromElement(document.getElementById('plain'))).toBeNull();
  });
});

describe('formatListExport & makeListExportFilename', () => {
  const sampleItems = [
    { label: 'United States', value: 'US', selected: true },
    { label: 'Canada', value: 'CA', selected: false },
  ];

  test('formats CSV with custom header, without header, and with optional value/selected columns', () => {
    expect(
      formatListExport(sampleItems, { format: 'csv', header: 'Country' })
    ).toBe('"Country"\n"United States"\n"Canada"');

    expect(
      formatListExport(sampleItems, { format: 'csv', header: '' })
    ).toBe('"United States"\n"Canada"');

    expect(
      formatListExport(sampleItems, {
        format: 'csv',
        header: 'Country',
        includeValue: true,
        includeSelected: true,
      })
    ).toBe('"Country","value","selected"\n"United States","US","true"\n"Canada","CA","false"');
  });

  test('formats JSON in arrayOfObjects, keyedArray, and simpleArray styles', () => {
    const arrObj = JSON.parse(
      formatListExport(sampleItems, {
        format: 'json',
        header: 'country',
        jsonStyle: 'arrayOfObjects',
      })
    );
    expect(arrObj).toEqual([{ country: 'United States' }, { country: 'Canada' }]);

    const keyed = JSON.parse(
      formatListExport(sampleItems, {
        format: 'json',
        header: 'countries',
        jsonStyle: 'keyedArray',
      })
    );
    expect(keyed).toEqual({ countries: ['United States', 'Canada'] });

    const simple = JSON.parse(
      formatListExport(sampleItems, {
        format: 'json',
        header: 'country',
        jsonStyle: 'simpleArray',
      })
    );
    expect(simple).toEqual(['United States', 'Canada']);

    const keyedWithExtras = JSON.parse(
      formatListExport(sampleItems, {
        format: 'json',
        header: 'country',
        jsonStyle: 'keyedArray',
        includeValue: true,
        includeSelected: true,
      })
    );
    expect(keyedWithExtras).toEqual({
      country: [
        { country: 'United States', value: 'US', selected: true },
        { country: 'Canada', value: 'CA', selected: false },
      ],
    });
  });

  test('slugifies filenames safely', () => {
    expect(makeListExportFilename('Shipping Speed!', 'csv')).toBe('shipping-speed.csv');
    expect(makeListExportFilename('   ', 'json')).toBe('list-export.json');
  });
});

describe('openListExportFromContextMenu Modal Flow', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    global.URL.createObjectURL = jest.fn(() => 'blob:mock-url');
    global.URL.revokeObjectURL = jest.fn();
  });

  test('opens modal, updates preview on header/format edits, downloads, and closes', () => {
    document.body.innerHTML = `
      <select id="size-select" aria-label="Shirt Size">
        <option value="S">Small</option>
        <option value="M" selected>Medium</option>
        <option value="L">Large</option>
      </select>
    `;

    const opened = openListExportFromContextMenu(document.getElementById('size-select'));
    expect(opened).toBe(true);

    const modal = document.getElementById('listExportModal');
    expect(modal).not.toBeNull();
    expect(modal.querySelector('#list-export-title').textContent).toBe('Export Dropdown');
    expect(modal.querySelector('#list-export-count').textContent).toBe('3 items');

    const headerInput = modal.querySelector('#list-export-header');
    expect(headerInput.value).toBe('Shirt Size');
    expect(modal.querySelector('#list-export-preview').textContent).toContain('"Shirt Size"');

    // Switch to JSON + Keyed Array + custom key
    headerInput.value = 'sizes';
    headerInput.dispatchEvent(new Event('input'));

    const jsonRadio = modal.querySelector('input[name="list-export-format"][value="json"]');
    jsonRadio.checked = true;
    jsonRadio.dispatchEvent(new Event('change'));

    const styleSelect = modal.querySelector('#list-export-json-style');
    styleSelect.value = 'keyedArray';
    styleSelect.dispatchEvent(new Event('change'));

    expect(modal.querySelector('#list-export-preview').textContent).toContain('"sizes"');
    expect(modal.querySelector('#list-export-preview').textContent).toContain('"Medium"');

    // Download closes modal and triggers blob download
    modal.querySelector('#list-export-download').click();
    expect(document.getElementById('listExportModal')).toBeNull();
    expect(global.URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  test('stops keyboard and focus events from bubbling to host-page listeners while still closing on Escape', () => {
    document.body.innerHTML = `
      <ul>
        <li>Alpha</li>
        <li>Beta</li>
      </ul>
    `;

    const docKeydown = jest.fn();
    const docFocusin = jest.fn();
    document.addEventListener('keydown', docKeydown);
    document.addEventListener('focusin', docFocusin);

    openListExportFromContextMenu(document.querySelector('li'));
    const modal = document.getElementById('listExportModal');
    const headerInput = modal.querySelector('#list-export-header');

    headerInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    headerInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

    expect(docKeydown).not.toHaveBeenCalled();
    expect(docFocusin).not.toHaveBeenCalled();

    headerInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('listExportModal')).toBeNull();

    document.removeEventListener('keydown', docKeydown);
    document.removeEventListener('focusin', docFocusin);
  });

  test('returns false and shows error banner when right-clicked element has no list or options', () => {
    document.body.innerHTML = `<div id="empty">Nothing here</div>`;
    const opened = openListExportFromContextMenu(document.getElementById('empty'));
    expect(opened).toBe(false);
    expect(document.getElementById('listExportModal')).toBeNull();
    expect(document.getElementById('grid-genie-banner').innerText).toContain('No list, dropdown, or option group');
  });
});
