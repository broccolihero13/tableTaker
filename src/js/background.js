const CONTEXT_MENU_ROOT_ID = "grid-genie-menu";
const CONTEXT_MENU_EXPORT_CSV_ID = "grid-genie-export-table-csv";
const CONTEXT_MENU_EXPORT_LIST_ID = "grid-genie-export-list-options";

/**
 * Returns the active WebExtension API object.
 * Prefers `chrome` when present because both Chrome and Firefox expose
 * callback-compatible APIs on `chrome`, falling back to Promise-based `browser`.
 */
function getExtensionApi() {
  if (typeof chrome !== "undefined") return chrome;
  if (typeof browser !== "undefined") return browser;
  return null;
}

/**
 * Registers the "Grid Genie > Export this table as CSV" context menu items.
 */
function createContextMenus() {
  const api = getExtensionApi();
  if (!api || !api.contextMenus) return;

  const isCallbackApi = typeof chrome !== "undefined" && api === chrome;

  const swallowRuntimeError = () => {
    if (api.runtime && api.runtime.lastError) {
      // Ignore duplicate/teardown errors during install or reload
    }
  };

  let created = false;
  const addMenuItems = () => {
    if (created) return;
    created = true;

    const rootProps = {
      id: CONTEXT_MENU_ROOT_ID,
      title: "Grid Genie",
      contexts: ["all"],
    };
    const childProps = {
      id: CONTEXT_MENU_EXPORT_CSV_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: "Export this table as CSV",
      contexts: ["all"],
    };
    const listChildProps = {
      id: CONTEXT_MENU_EXPORT_LIST_ID,
      parentId: CONTEXT_MENU_ROOT_ID,
      title: "Export list / options...",
      contexts: ["all"],
    };

    if (isCallbackApi) {
      api.contextMenus.create(rootProps, swallowRuntimeError);
      api.contextMenus.create(childProps, swallowRuntimeError);
      api.contextMenus.create(listChildProps, swallowRuntimeError);
    } else {
      Promise.resolve(api.contextMenus.create(rootProps)).catch(() => {});
      Promise.resolve(api.contextMenus.create(childProps)).catch(() => {});
      Promise.resolve(api.contextMenus.create(listChildProps)).catch(() => {});
    }
  };

  if (typeof api.contextMenus.removeAll === "function") {
    if (isCallbackApi) {
      const result = api.contextMenus.removeAll(() => {
        swallowRuntimeError();
        addMenuItems();
      });
      if (result && typeof result.then === "function") {
        result.then(addMenuItems).catch(() => {});
      }
    } else {
      Promise.resolve(api.contextMenus.removeAll())
        .then(addMenuItems)
        .catch(addMenuItems);
    }
  } else {
    addMenuItems();
  }
}

/**
 * Routes a context menu click to the content script in the clicked tab/frame.
 */
function handleContextMenuClick(info, tab) {
  const api = getExtensionApi();
  if (!api || !api.tabs || !info) {
    return;
  }

  let action = null;
  if (info.menuItemId === CONTEXT_MENU_EXPORT_CSV_ID) {
    action = "exportContextMenuTable";
  } else if (info.menuItemId === CONTEXT_MENU_EXPORT_LIST_ID) {
    action = "exportContextMenuList";
  } else {
    return;
  }

  if (!tab || tab.id === undefined || tab.id === null) {
    return;
  }

  const isCallbackApi = typeof chrome !== "undefined" && api === chrome;
  const message = { action };
  const options = typeof info.frameId === "number" ? { frameId: info.frameId } : undefined;

  if (isCallbackApi) {
    const swallowError = () => {
      if (api.runtime && api.runtime.lastError) {
        // Content script may not be injected on restricted pages (chrome://, about:, etc.)
      }
    };
    const res = options
      ? api.tabs.sendMessage(tab.id, message, options, swallowError)
      : api.tabs.sendMessage(tab.id, message, swallowError);
    if (res && typeof res.catch === "function") {
      res.catch(() => {});
    }
  } else {
    const res = options
      ? api.tabs.sendMessage(tab.id, message, options)
      : api.tabs.sendMessage(tab.id, message);
    if (res && typeof res.catch === "function") {
      res.catch(() => {});
    }
  }
}

function registerBackgroundListeners() {
  const api = getExtensionApi();
  if (!api || !api.runtime) return;

  if (api.runtime.onInstalled && typeof api.runtime.onInstalled.addListener === "function") {
    api.runtime.onInstalled.addListener(() => {
      console.log("Table CSV Downloader Extension installed.");
      createContextMenus();
    });
  }

  if (api.runtime.onStartup && typeof api.runtime.onStartup.addListener === "function") {
    api.runtime.onStartup.addListener(() => {
      createContextMenus();
    });
  }

  if (
    api.contextMenus &&
    api.contextMenus.onClicked &&
    typeof api.contextMenus.onClicked.addListener === "function"
  ) {
    api.contextMenus.onClicked.addListener(handleContextMenuClick);
  }
}

registerBackgroundListeners();

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    CONTEXT_MENU_ROOT_ID,
    CONTEXT_MENU_EXPORT_CSV_ID,
    CONTEXT_MENU_EXPORT_LIST_ID,
    createContextMenus,
    handleContextMenuClick,
    registerBackgroundListeners,
  };
}
