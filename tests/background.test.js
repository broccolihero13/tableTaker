describe('Background Context Menu Integration', () => {
  beforeEach(() => {
    jest.resetModules();
    delete global.chrome;
    delete global.browser;
  });

  afterEach(() => {
    delete global.chrome;
    delete global.browser;
  });

  test('registers "Grid Genie > Export this table as CSV" on install and startup (Chrome API)', () => {
    let installedCb;
    let startupCb;
    let clickedCb;

    global.chrome = {
      runtime: {
        lastError: null,
        onInstalled: { addListener: jest.fn((cb) => { installedCb = cb; }) },
        onStartup: { addListener: jest.fn((cb) => { startupCb = cb; }) },
      },
      contextMenus: {
        removeAll: jest.fn((cb) => cb()),
        create: jest.fn((props, cb) => {
          if (cb) cb();
        }),
        onClicked: { addListener: jest.fn((cb) => { clickedCb = cb; }) },
      },
      tabs: {
        sendMessage: jest.fn(),
      },
    };

    const bg = require('../src/js/background.js');

    expect(global.chrome.runtime.onInstalled.addListener).toHaveBeenCalledTimes(1);
    expect(global.chrome.runtime.onStartup.addListener).toHaveBeenCalledTimes(1);
    expect(global.chrome.contextMenus.onClicked.addListener).toHaveBeenCalledTimes(1);

    installedCb();
    expect(global.chrome.contextMenus.removeAll).toHaveBeenCalledTimes(1);
    expect(global.chrome.contextMenus.create).toHaveBeenNthCalledWith(
      1,
      {
        id: bg.CONTEXT_MENU_ROOT_ID,
        title: 'Grid Genie',
        contexts: ['all'],
      },
      expect.any(Function)
    );
    expect(global.chrome.contextMenus.create).toHaveBeenNthCalledWith(
      2,
      {
        id: bg.CONTEXT_MENU_EXPORT_CSV_ID,
        parentId: bg.CONTEXT_MENU_ROOT_ID,
        title: 'Export this table as CSV',
        contexts: ['all'],
      },
      expect.any(Function)
    );
    expect(global.chrome.contextMenus.create).toHaveBeenNthCalledWith(
      3,
      {
        id: bg.CONTEXT_MENU_EXPORT_LIST_ID,
        parentId: bg.CONTEXT_MENU_ROOT_ID,
        title: 'Export list / options...',
        contexts: ['all'],
      },
      expect.any(Function)
    );

    startupCb();
    expect(global.chrome.contextMenus.removeAll).toHaveBeenCalledTimes(2);
    expect(clickedCb).toBe(bg.handleContextMenuClick);
  });

  test('sends exportContextMenuTable message to the clicked tab and frameId', () => {
    global.chrome = {
      runtime: {
        lastError: null,
        onInstalled: { addListener: jest.fn() },
        onStartup: { addListener: jest.fn() },
      },
      contextMenus: {
        removeAll: jest.fn((cb) => cb()),
        create: jest.fn(),
        onClicked: { addListener: jest.fn() },
      },
      tabs: {
        sendMessage: jest.fn(),
      },
    };

    const bg = require('../src/js/background.js');

    bg.handleContextMenuClick(
      { menuItemId: bg.CONTEXT_MENU_EXPORT_CSV_ID, frameId: 3 },
      { id: 42 }
    );

    expect(global.chrome.tabs.sendMessage).toHaveBeenCalledWith(
      42,
      { action: 'exportContextMenuTable' },
      { frameId: 3 },
      expect.any(Function)
    );

    bg.handleContextMenuClick(
      { menuItemId: bg.CONTEXT_MENU_EXPORT_LIST_ID, frameId: 5 },
      { id: 42 }
    );

    expect(global.chrome.tabs.sendMessage).toHaveBeenCalledWith(
      42,
      { action: 'exportContextMenuList' },
      { frameId: 5 },
      expect.any(Function)
    );
  });

  test('ignores unrelated menu items or clicks without a valid tab id', () => {
    global.chrome = {
      runtime: {
        lastError: null,
        onInstalled: { addListener: jest.fn() },
        onStartup: { addListener: jest.fn() },
      },
      contextMenus: {
        removeAll: jest.fn((cb) => cb()),
        create: jest.fn(),
        onClicked: { addListener: jest.fn() },
      },
      tabs: {
        sendMessage: jest.fn(),
      },
    };

    const bg = require('../src/js/background.js');

    bg.handleContextMenuClick({ menuItemId: 'other-id' }, { id: 10 });
    bg.handleContextMenuClick({ menuItemId: bg.CONTEXT_MENU_EXPORT_CSV_ID }, null);
    bg.handleContextMenuClick({ menuItemId: bg.CONTEXT_MENU_EXPORT_CSV_ID }, {});

    expect(global.chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });

  test('supports Promise-based browser API fallback', async () => {
    global.browser = {
      runtime: {
        onInstalled: { addListener: jest.fn() },
        onStartup: { addListener: jest.fn() },
      },
      contextMenus: {
        removeAll: jest.fn(() => Promise.resolve()),
        create: jest.fn(() => Promise.resolve()),
        onClicked: { addListener: jest.fn() },
      },
      tabs: {
        sendMessage: jest.fn(() => Promise.reject(new Error('Restricted page'))),
      },
    };

    const bg = require('../src/js/background.js');
    bg.createContextMenus();
    await Promise.resolve();

    expect(global.browser.contextMenus.create).toHaveBeenCalledTimes(3);

    bg.handleContextMenuClick(
      { menuItemId: bg.CONTEXT_MENU_EXPORT_CSV_ID },
      { id: 99 }
    );
    expect(global.browser.tabs.sendMessage).toHaveBeenCalledWith(99, {
      action: 'exportContextMenuTable',
    });
  });
});
