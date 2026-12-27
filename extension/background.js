/**
 * ReceiptPulse - Background Service Worker
 * Coordinates order collection across tabs and manages state
 */

// State management
let collectionState = {
  isCollecting: false,
  currentPage: 1,
  pageLimit: 0,
  orders: [],
  tabId: null,
  retryCount: 0,
  maxRetries: 3
};

// Export progress state
let exportState = {
  isExporting: false,
  current: 0,
  total: 0,
  cancelled: false,
  tabId: null,
  completedOrderDetails: null,  // Store completed results for popup retrieval
  exportMode: 'single'  // Track export mode
};

// Cache configuration
const CACHE_KEY = 'receiptpulse_purchase_history_cache';
const CACHE_EXPIRATION = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Load cached data from storage
 */
async function loadCache() {
  return new Promise((resolve) => {
    chrome.storage.local.get([CACHE_KEY], (result) => {
      if (result[CACHE_KEY]) {
        const cached = result[CACHE_KEY];
        // Check expiration
        if (Date.now() - cached.timestamp > CACHE_EXPIRATION) {
          console.log('Cache expired, clearing...');
          chrome.storage.local.remove(CACHE_KEY);
          resolve({ orders: [], lastPage: 0 });
        } else {
          console.log(`Loaded ${cached.orders.length} orders from cache`);
          resolve(cached);
        }
      } else {
        resolve({ orders: [], lastPage: 0 });
      }
    });
  });
}

/**
 * Save data to cache
 */
async function saveCache(orders, lastPage) {
  const cacheData = {
    orders: orders,
    lastPage: lastPage,
    timestamp: Date.now()
  };

  return new Promise((resolve) => {
    chrome.storage.local.set({ [CACHE_KEY]: cacheData }, () => {
      console.log(`Saved ${orders.length} orders to cache`);
      resolve();
    });
  });
}

/**
 * Clear all cached data
 */
async function clearCache() {
  return new Promise((resolve) => {
    chrome.storage.local.remove(CACHE_KEY, () => {
      console.log('Cache cleared');
      resolve();
    });
  });
}

/**
 * Message handler for communication with popup and content scripts
 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log('Background received message:', request.action);

  switch (request.action) {
    case 'startCollection':
      // Wrap async function to properly handle the response
      (async () => {
        await handleStartCollection(request, sendResponse);
      })();
      return true; // Async response

    case 'stopCollection':
      handleStopCollection(sendResponse);
      return true;

    case 'getProgress':
      // Wrap async function to properly handle the response
      (async () => {
        await handleGetProgress(sendResponse);
      })();
      return true;

    case 'clearCache':
      // Wrap async function to properly handle the response
      (async () => {
        await handleClearCache(sendResponse);
      })();
      return true;

    case 'getOrderDetails':
      // Wrap async function to properly handle the response
      (async () => {
        await handleGetOrderDetails(request.orderIds, request.exportMode, sendResponse);
      })();
      return true;  // Keep message channel open for async response

    case 'getExportProgress':
      sendResponse({
        isExporting: exportState.isExporting,
        current: exportState.current,
        total: exportState.total,
        completedOrderDetails: exportState.completedOrderDetails,
        exportMode: exportState.exportMode
      });
      return true;

    case 'clearExportResults':
      exportState.completedOrderDetails = null;
      // Clear the badge
      chrome.action.setBadgeText({ text: '' });
      sendResponse({ status: 'cleared' });
      return true;

    case 'cancelExport':
      handleCancelExport(sendResponse);
      return true;

    case 'pageCollected':
      handlePageCollected(request, sendResponse);
      return true;

    // Store receipt exports (Tom Thumb / Albertsons, Kroger), see the bottom of this file
    case 'storeList':
      storeList(request.store, request.tabId, request.refresh).then(sendResponse, e => sendResponse({ error: e.message }));
      return true;

    case 'storeExportStart':
      startStoreExport(request.store, request.tabId, request.keys);
      sendResponse({ ok: true });
      return false;

    case 'krogerCaptured':
      saveKrogerCaptures(request.keys, request.details).then(() => sendResponse({ ok: true }));
      return true;

    case 'storeMarkExported':
      markExported(request.store, request.keys).then(() => sendResponse({ ok: true }));
      return true;

    case 'storeExportStatus':
      sendResponse(storeExports[request.store] || null);
      return false;

    case 'storeExportCancel':
      if (storeExports[request.store]) storeExports[request.store].cancelled = true;
      sendResponse({ ok: true });
      return false;

    default:
      sendResponse({ error: 'Unknown action' });
      return false;
  }
});

/**
 * Start collecting orders from the order history page
 */
async function handleStartCollection(request, sendResponse) {
  if (collectionState.isCollecting) {
    sendResponse({ status: 'already_running' });
    return;
  }

  // Load existing cache
  const cached = await loadCache();

  collectionState = {
    isCollecting: true,
    currentPage: 1,
    pageLimit: request.pageLimit || 0,
    orders: cached.orders || [],
    tabId: null,
    retryCount: 0,
    maxRetries: 3
  };

  console.log(`Starting collection with ${collectionState.orders.length} cached orders`);

  // Create a new tab for collection
  chrome.tabs.create({
    url: 'https://www.walmart.com/orders',
    active: false
  }, (tab) => {
    collectionState.tabId = tab.id;

    // Wait for page load
    chrome.tabs.onUpdated.addListener(function listener(tabId, info) {
      if (tabId === collectionState.tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);

        // Inject content script and start collection
        setTimeout(() => {
          collectCurrentPage();
        }, 2000); // Wait for dynamic content
      }
    });
  });

  sendResponse({ status: 'started', cachedOrders: collectionState.orders.length });
}

/**
 * Collect orders from the current page
 */
async function collectCurrentPage() {
  if (!collectionState.isCollecting || !collectionState.tabId) {
    finishCollection();
    return;
  }

  // Check page limit
  if (collectionState.pageLimit > 0 && collectionState.currentPage > collectionState.pageLimit) {
    console.log(`Reached page limit (${collectionState.pageLimit})`);
    finishCollection();
    return;
  }

  console.log(`Collecting page ${collectionState.currentPage}...`);

  try {
    // Send message to content script to collect orders
    chrome.tabs.sendMessage(collectionState.tabId, {
      action: 'collectOrders'
    }, async (response) => {
      // Check if collection was stopped while waiting for response
      if (!collectionState.isCollecting) {
        console.log('Collection was stopped, ignoring response');
        return;
      }

      if (chrome.runtime.lastError) {
        console.error('Error collecting orders:', chrome.runtime.lastError);
        handleRetry();
        return;
      }

      if (response && response.orders) {
        // Merge new orders with existing (avoid duplicates)
        const existingIds = new Set(collectionState.orders.map(o => o.orderId));
        const newOrders = response.orders.filter(o => !existingIds.has(o.orderId));
        collectionState.orders.push(...newOrders);

        console.log(`Found ${response.orders.length} orders on page ${collectionState.currentPage}, ${newOrders.length} new`);

        // Save progress to cache
        await saveCache(collectionState.orders, collectionState.currentPage);

        // Check if there's a next page
        if (response.hasNextPage &&
            (collectionState.pageLimit === 0 || collectionState.currentPage < collectionState.pageLimit)) {
          collectionState.currentPage++;
          collectionState.retryCount = 0;

          // Click next and wait for page load
          chrome.tabs.sendMessage(collectionState.tabId, {
            action: 'goToNextPage'
          }, (navResponse) => {
            // Check if collection was stopped
            if (!collectionState.isCollecting) {
              console.log('Collection was stopped, ignoring navigation response');
              return;
            }

            if (navResponse && navResponse.success) {
              // Wait for page to load
              setTimeout(() => {
                collectCurrentPage();
              }, 3000);
            } else {
              console.log('Failed to navigate to next page');
              finishCollection();
            }
          });
        } else {
          console.log('No more pages to collect');
          finishCollection();
        }
      } else {
        handleRetry();
      }
    });
  } catch (error) {
    console.error('Collection error:', error);
    handleRetry();
  }
}

/**
 * Handle retry logic for failed collections
 */
function handleRetry() {
  // Don't retry if collection was stopped
  if (!collectionState.isCollecting) {
    console.log('Collection stopped, not retrying');
    return;
  }

  if (collectionState.retryCount < collectionState.maxRetries) {
    collectionState.retryCount++;
    console.log(`Retrying collection (attempt ${collectionState.retryCount}/${collectionState.maxRetries})...`);
    setTimeout(() => collectCurrentPage(), 2000);
  } else {
    console.log('Max retries reached, finishing collection');
    finishCollection();
  }
}

/**
 * Finish the collection process
 */
async function finishCollection() {
  collectionState.isCollecting = false;

  // Save final cache
  await saveCache(collectionState.orders, collectionState.currentPage);

  // Close the collection tab
  if (collectionState.tabId) {
    try {
      chrome.tabs.remove(collectionState.tabId);
    } catch (e) {
      console.log('Tab already closed');
    }
    collectionState.tabId = null;
  }

  console.log(`Collection finished. Total orders: ${collectionState.orders.length}`);
}

/**
 * Stop collection process
 */
function handleStopCollection(sendResponse) {
  collectionState.isCollecting = false;

  if (collectionState.tabId) {
    try {
      chrome.tabs.remove(collectionState.tabId);
    } catch (e) {
      // Tab may already be closed
    }
    collectionState.tabId = null;
  }

  saveCache(collectionState.orders, collectionState.currentPage).then(() => {
    sendResponse({
      status: 'stopped',
      ordersCollected: collectionState.orders.length
    });
  });
}

/**
 * Get current progress and cached orders
 */
async function handleGetProgress(sendResponse) {
  const cached = await loadCache();

  sendResponse({
    isCollecting: collectionState.isCollecting,
    currentPage: collectionState.currentPage,
    pageLimit: collectionState.pageLimit,
    orders: cached.orders || collectionState.orders,
    cacheTimestamp: cached.timestamp || null
  });
}

/**
 * Clear all cached data
 */
async function handleClearCache(sendResponse) {
  await clearCache();
  collectionState.orders = [];
  sendResponse({ status: 'cleared' });
}

/**
 * Cancel the current export operation
 */
function handleCancelExport(sendResponse) {
  console.log('Cancelling export...');
  exportState.cancelled = true;

  // Close the export tab if it exists
  if (exportState.tabId) {
    try {
      chrome.tabs.remove(exportState.tabId);
    } catch (e) {
      // Tab may already be closed
    }
    exportState.tabId = null;
  }

  exportState.isExporting = false;
  sendResponse({ status: 'cancelled' });
}

/**
 * Get detailed order information for selected orders
 * Opens each order page and scrapes full details
 */
async function handleGetOrderDetails(orderIds, exportMode, sendResponse) {
  console.log(`Getting details for ${orderIds.length} orders...`);

  // Initialize export state
  exportState = {
    isExporting: true,
    current: 0,
    total: orderIds.length,
    cancelled: false,
    tabId: null,
    completedOrderDetails: null,
    exportMode: exportMode || 'single'
  };

  const orderDetails = [];
  let detailTab = null;

  for (let i = 0; i < orderIds.length; i++) {
    // Check if cancelled
    if (exportState.cancelled) {
      console.log('Export cancelled by user');
      break;
    }

    const orderId = orderIds[i];

    // Update progress
    exportState.current = i + 1;

    try {
      // Determine URL based on order ID format (long IDs are in-store)
      const isInStore = orderId.length >= 20;
      const url = `https://www.walmart.com/orders/${orderId}${isInStore ? '?storePurchase=true' : ''}`;

      // Create or reuse tab
      if (!detailTab) {
        detailTab = await new Promise((resolve) => {
          chrome.tabs.create({ url, active: false }, resolve);
        });
        exportState.tabId = detailTab.id;
      } else {
        await new Promise((resolve) => {
          chrome.tabs.update(detailTab.id, { url }, resolve);
        });
      }

      // Check if cancelled during tab creation
      if (exportState.cancelled) break;

      // Wait for page load
      await new Promise((resolve) => {
        const listener = (tabId, info) => {
          if (tabId === detailTab.id && info.status === 'complete') {
            chrome.tabs.onUpdated.removeListener(listener);
            setTimeout(resolve, 2000); // Extra wait for dynamic content
          }
        };
        chrome.tabs.onUpdated.addListener(listener);
      });

      // Check if cancelled during page load
      if (exportState.cancelled) break;

      // Get order details from content script
      const details = await new Promise((resolve) => {
        chrome.tabs.sendMessage(detailTab.id, {
          action: 'getOrderDetails'
        }, (response) => {
          if (chrome.runtime.lastError) {
            console.error(`Error getting details for ${orderId}:`, chrome.runtime.lastError);
            resolve(null);
          } else {
            resolve(response);
          }
        });
      });

      if (details) {
        orderDetails.push(details);
      }

      // Brief delay between orders
      await new Promise(r => setTimeout(r, 500));

    } catch (error) {
      console.error(`Error processing order ${orderId}:`, error);
    }
  }

  // Close the detail tab
  if (detailTab) {
    try {
      chrome.tabs.remove(detailTab.id);
    } catch (e) {
      // Tab may already be closed
    }
  }

  // Store completed results for popup retrieval (in case popup was closed)
  exportState.completedOrderDetails = orderDetails;
  exportState.isExporting = false;
  exportState.tabId = null;

  // Show badge to indicate export is ready for download
  if (orderDetails.length > 0 && !exportState.cancelled) {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#2e7d32' });
  }

  sendResponse({ orderDetails, cancelled: exportState.cancelled });
}

/**
 * Handle page collection results from content script
 */
function handlePageCollected(request, sendResponse) {
  // This is called when content script auto-detects it's on the orders page
  // Currently not used but available for future enhancements
  sendResponse({ received: true });
}

/* ---------- Store receipt exports (Tom Thumb / Albertsons, Kroger) ----------
 * Each site has a JSON API that works with the signed-in tab's cookies, so requests run inside
 * that tab via chrome.scripting. This worker drives the export, builds the Excel file, downloads
 * it, and shows a notification, so the user can switch tabs or close the popup while it runs.
 * How each site works: docs/stores/albertsons.md and docs/stores/kroger.md.
 */
// Firefox has no extension service workers: its manifest loads these files before this one (scripts/build.py)
if (typeof importScripts === 'function') importScripts('exceljs.bare.min.js', 'excel_export.js');

const STORES = {
  walmart: { label: 'Walmart', file: 'ReceiptPulse_Walmart_Receipts.xlsx' },
  tomthumb: { label: 'Tom Thumb & Albertsons', file: 'ReceiptPulse_TomThumb_Receipts.xlsx' },
  kroger: { label: 'Kroger', file: 'ReceiptPulse_Kroger_Receipts.xlsx' },
  cvs: { label: 'CVS', file: 'ReceiptPulse_CVS_Receipts.xlsx' },
  walgreens: { label: 'Walgreens', file: 'ReceiptPulse_Walgreens_Receipts.xlsx' },
  target: { label: 'Target', file: 'ReceiptPulse_Target_Receipts.xlsx' },
};
// One job per store, so different stores can export at the same time (each in its own tab)
const storeExports = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));
// The browser stops an idle background script after ~30 s, even while it waits on a slow store request, and
// the job is lost. An extension API call every 10 s keeps it running; clearInterval when the job ends.
const stayAwake = () => setInterval(() => chrome.runtime.getPlatformInfo(), 10000);

/* Receipt list for the popup's checkboxes. Listing is cheap (Kroger: 2 requests, Albertsons: 1)
 * and Kroger's blocks hit the per-receipt endpoint, not the list. Cached 10 minutes so reopening
 * the popup doesn't re-fetch. Each entry: {key, date, total, kind, exported}. */
// Listing runs as a background job per store, so a slow list (Walmart's first read) survives the
// popup closing. The popup polls: {loading, progress} until {receipts} or {error}.
const listJobs = {};
async function storeList(store, tabId, refresh) {
  const j = listJobs[store];
  if (j && j.running) return { loading: true, progress: j.progress, detail: j.detail };
  if (j && j.error) { delete listJobs[store]; return { error: j.error }; }
  if (j && !refresh && Date.now() - j.at < 10 * 60 * 1000) return { receipts: await withExported(store, j.receipts) };
  const job = listJobs[store] = { running: true, progress: 'Loading receipts...' };
  (async () => {
    const awake = stayAwake();
    try { job.receipts = await fetchStoreList(store, tabId, job); } catch (e) { job.error = e.message; }
    clearInterval(awake);
    job.at = Date.now();
    job.running = false;
  })();
  return { loading: true, progress: job.progress };
}

async function fetchStoreList(store, tabId, job) {
  if (store === 'walmart') return listWalmart(job);
  if (store === 'cvs') return listCvs(tabId);
  if (store === 'walgreens') return listWalgreens(tabId);
  if (store === 'target') return listTarget(tabId);
  if (store === 'kroger') {
    const receipts = [];
    for (let page = 1; page < 50; page++) {
      const r = await runInTab(tabId, krogerFetch, ['list', page], 'MAIN');
      if (r.status === 401 || r.status === 403) throw new Error('Not signed in. Sign in to Kroger, then try again.');
      if (r.status !== 200) throw new Error(`purchase list request failed (${r.status || 'network error'})`);
      receipts.push(...r.data.data.map(x => ({ key: x.receiptKey, at: x.createdDateTime?.value,
        total: parseFloat(String(x.total).replace(/[^0-9.-]/g, '')), kind: x.purchaseType === 'FUEL' ? 'Fuel' : 'In-store' })));
      if (r.data.isLastPage || !r.data.data.length) break;
      await sleep(1200);
    }
    receipts.forEach(x => { x.date = new Date(x.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); });
    return receipts;
  }
  const r = await runInTab(tabId, fetchAlbertsonsReceipts, [null]);
  if (!r || r.error) throw new Error(r ? r.error : 'no response from the page');
  return r.list;
}

// Receipts already exported, per store, so later visits only pre-select new ones
async function getExported(store) {
  const k = `rp_exported_${store}`;
  return new Set((await chrome.storage.local.get(k))[k] || []);
}
async function markExported(store, keys) {
  const set = await getExported(store);
  keys.forEach(k => set.add(k));
  await chrome.storage.local.set({ [`rp_exported_${store}`]: [...set] });
}
async function withExported(store, receipts) {
  const set = await getExported(store);
  return receipts.map(x => ({ ...x, exported: set.has(x.key) }));
}

async function startStoreExport(store, tabId, keys) {
  const cfg = STORES[store];
  if (!cfg || !keys?.length || storeExports[store]?.running) return;
  const job = storeExports[store] = { running: true, progress: 'Starting export...', result: '', cancelled: false, loadedKeys: [] };
  const awake = stayAwake();
  try {
    const { receipts, listed } = store === 'kroger' ? await collectKroger(tabId, job, keys)
      : store === 'walmart' ? await collectWalmart(job, keys)
      : store === 'cvs' || store === 'walgreens' || store === 'target' ? await collectPaced(store, tabId, job, keys)
      : await collectAlbertsons(tabId, job, keys);
    if (job.cancelled) throw new Error('cancelled');
    job.progress = `Building Excel file (${receipts.length} receipts)...`;
    const orders = (store === 'tomthumb' ? receipts.map(tomThumbToOrder) : receipts)   // the other stores come back as orders already
      .sort((a, b) => new Date(b.orderDate) - new Date(a.orderDate));
    const buffer = await buildCombinedWorkbook(orders);
    await chrome.downloads.download({ url: xlsxUrl(buffer), filename: cfg.file });
    await markExported(store, job.loadedKeys);
    const items = orders.reduce((n, o) => n + o.items.length, 0);
    job.result = `Done: ${orders.length} receipts, ${items} items. Saved ${cfg.file} to Downloads.` +
      (listed > orders.length ? ` ${listed - orders.length} could not be loaded.` : '') +
      (job.note ? ' ' + job.note : '');
    notify(job.note ? `${cfg.label} export incomplete` : `${cfg.label} receipts exported`, job.result);
  } catch (e) {
    job.result = job.cancelled ? 'Export cancelled.' : 'Export failed: ' + e.message;
    if (!job.cancelled) notify(`${cfg.label} export failed`, e.message);
  }
  clearInterval(awake);
  job.running = false;
}

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'images/icon128.png', title, message });
}

// Chrome's service worker has no URL.createObjectURL, so it downloads from a data: URL. Firefox refuses
// data: URLs in downloads, but its background page can make a blob: URL.
function xlsxUrl(buffer) {
  if (typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return url;
  }
  const u8 = new Uint8Array(buffer);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + btoa(s);
}

// Run func in the store tab. A closed tab or a tab that left the site surfaces as a clear error.
async function runInTab(tabId, func, args = [], world = 'ISOLATED') {
  let res;
  try {
    [{ result: res }] = await chrome.scripting.executeScript({ target: { tabId }, world, func, args });
  } catch (e) {
    throw new Error('The store tab was closed or left the site. Keep it open until the export finishes.');
  }
  if (res && res.status === -1) throw new Error('The store tab left the site. Keep it open until the export finishes.');
  return res;
}

/* Tom Thumb / Albertsons: one call in the page fetches the selected receipts (about 10 s for 70).
 * The session token is used only for these requests, never stored. */
async function collectAlbertsons(tabId, job, keys) {
  job.progress = `Fetching ${keys.length} receipts...`;
  const result = await runInTab(tabId, fetchAlbertsonsReceipts, [keys]);
  if (!result || result.error) throw new Error(result ? result.error : 'no response from the page');
  job.loadedKeys = result.loadedIds;
  return result;
}

// Runs in the page. ids null: return the receipt list. ids given: fetch those receipts.
async function fetchAlbertsonsReceipts(ids) {
  const banner = location.hostname.replace(/^www\./, '').split('.')[0];
  try {
    const user = await (await fetch(`/bin/safeway/unified/userinfo?banner=${banner}&rand=${Math.random()}`)).json();
    const cookies = Object.fromEntries(document.cookie.split('; ').map(c => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
    const clubcard = cookies.SWY_SHARED_SESSION_INFO && JSON.parse(decodeURIComponent(cookies.SWY_SHARED_SESSION_INFO)).info.COMMON.clubCard;
    if (!user.SWY_SHOP_TOKEN || !clubcard) return { error: `Not signed in. Sign in to ${banner === 'albertsons' ? 'Albertsons' : 'Tom Thumb'}, then try again.` };
    // The site sometimes answers 400 once and then succeeds (seen 2026-12-06), so retry each request
    const post = async params => {
      let status;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise(r => setTimeout(r, 1500));
        const r = await fetch('/order-account/api/instore', { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' },
          body: JSON.stringify({ params: { clubcard, ...params }, token: user.SWY_SHOP_TOKEN, banner }) });
        if (r.ok) return r.json();
        status = r.status;
      }
      throw new Error(`receipts request failed (${status})`);
    };
    if (!ids) {
      const list = (await post({ 'client-section': 'purchase' })).receipts || [];
      return { list: list.map(r => ({ key: r._id, date: r.dateString, total: parseFloat(r.finalTotal),
        kind: r.source === 'FUEL' ? 'Fuel' : 'In-store', store: r.storeName })) };
    }
    const receipts = [], loadedIds = []; let next = 0;
    // A receipt that still fails after retries is skipped; the result reports it as "could not be loaded"
    const worker = async () => { while (next < ids.length) { const id = ids[next++]; try { const d = (await post({ id })).receipts?.[0]; if (d) { receipts.push(d); loadedIds.push(id); } } catch (e) { /* skipped */ } } };
    await Promise.all([worker(), worker(), worker()]);
    return { receipts, loadedIds, listed: ids.length };
  } catch (e) {
    return { error: e.message };
  }
}

function tomThumbToOrder(d) {
  return {
    orderId: d.transactionId || d.barCode,
    orderDate: d.dateString,             // "Dec 6, 2026"
    orderTotal: d.finalTotal,            // what was charged; matches the bank transaction
    storeLocation: { storeName: `${d.storeName} #${d.storeId}`, city: d.address?.city || '', state: d.address?.state || '' },
    partOfDay: partOfDay(d.posDateTime, d.address?.state, false),   // posDateTime's zone isn't known; see partOfDay
    storeNo: d.storeId || '',
    items: d.items.map(x => {
      const q = Number(x.quantity);
      // Weighed items sometimes carry the weight in quantity; fuel carries gallons
      const weight = x.isFuel ? `${q} gal` : (x.weightItem && !Number.isInteger(q) ? `${q} lb` : '');
      const name = x.name && x.name !== 'Item name not found' ? x.name : `Item name not found (UPC ${x.id})`;
      // Basket-level "Member/4u" coupons aren't in discountTotal, so Discount can be lower than what was saved
      return { productName: name, quantity: q, price: `$${x.reducedPriceTotal}`, weight,
        regularPrice: x.regularPriceTotal, discount: x.discountTotal == null ? '' : Math.abs(x.discountTotal), upc: x.id || '' };
    }),
  };
}

/* Kroger: the extension never requests receipt details itself. It opens each selected receipt
 * page in the Kroger tab and records the response Kroger's own page loads (kroger_capture.js),
 * pausing between receipts. See docs/stores/kroger.md. */
async function collectKroger(tabId, job, list) {   // list: selected receiptKeys
  // Kroger's bot protection cuts off receipt requests its own page code didn't make, so the
  // extension never requests details itself. It opens each receipt page in the Kroger tab, Kroger's
  // page loads the receipt, and kroger_capture.js records the response (see saveKrogerCaptures).
  // Receipts already recorded (opened earlier by the user or a previous export) are not reopened.
  const saved = await getKrogerCaptures();
  const todo = list.filter(k => !saved[k]);
  let failedInARow = 0;
  for (let i = 0; i < todo.length; i++) {
    if (job.cancelled) throw new Error('cancelled');
    job.progress = `Opening receipt ${i + 1} of ${todo.length} in the Kroger tab...`;
    const [div, store, date, term, txn] = todo[i].split('~');
    const captured = waitForCapture(todo[i], 25000, job);
    try {
      await chrome.tabs.update(tabId, { url: `https://www.kroger.com/mypurchases/detail/${date}_${div}_${store}_${term}_${txn}` });
    } catch (e) {
      throw new Error('The Kroger tab was closed. Keep it open until the export finishes.');
    }
    const ok = await captured;
    failedInARow = ok ? 0 : failedInARow + 1;
    if (failedInARow >= 2) {
      job.note = 'Kroger stopped loading receipts, so this file is partial. Open one receipt on kroger.com to check it still loads, then export the rest.';
      break;
    }
    await sleep(2500);   // about the pace of opening receipts by hand
  }
  if (todo.length) chrome.tabs.update(tabId, { url: 'https://www.kroger.com/mypurchases' }).catch(() => {});
  const all = await getKrogerCaptures();
  const receipts = [];
  for (const k of list) if (all[k]) { receipts.push(all[k]); job.loadedKeys.push(k); }
  return { receipts, listed: list.length };
}

// Receipts recorded from Kroger's page, saved as orders (no payment details) keyed by receiptKey
async function getKrogerCaptures() {
  return (await chrome.storage.local.get('rp_captured_kroger')).rp_captured_kroger || {};
}

const captureWaiters = {};
async function saveKrogerCaptures(purchaseKeys, details) {
  if (purchaseKeys.length !== details.length) return;   // can't tell which receipt is which
  const saved = await getKrogerCaptures();
  const keys = [];
  purchaseKeys.forEach((pk, i) => {
    // purchaseKey "2026-01-15_000_00123_1_000001" -> receiptKey "000~00123~2026-01-15~1~000001"
    const [date, div, store, term, txn] = String(pk).split('_');
    const key = `${div}~${store}~${date}~${term}~${txn}`;
    try { saved[key] = krogerToOrder(details[i], store); keys.push(key); } catch (e) { /* unexpected shape; skip */ }
  });
  await chrome.storage.local.set({ rp_captured_kroger: saved });
  keys.forEach(k => { if (captureWaiters[k]) captureWaiters[k](true); });
}

// Resolves true when the receipt is recorded, false after timeoutMs. Keeps the worker alive meanwhile.
function waitForCapture(key, timeoutMs, job) {
  return new Promise(resolve => {
    const done = ok => { delete captureWaiters[key]; clearInterval(alive); clearTimeout(timer); resolve(ok); };
    captureWaiters[key] = done;
    const timer = setTimeout(() => done(false), timeoutMs);
    const alive = setInterval(() => { if (job.cancelled) done(false); chrome.runtime.getPlatformInfo(); }, 5000);
  });
}

// Chrome stops an idle service worker after ~30 s; an extension API call every 20 s keeps it alive.
async function keepAliveSleep(ms, job) {
  for (let left = ms; left > 0 && !job.cancelled; left -= 20000) {
    await sleep(Math.min(left, 20000));
    await chrome.runtime.getPlatformInfo();
  }
}

// Runs in the Kroger tab (MAIN world). Fetches one page of the receipt list (dates and totals only;
// Kroger allows this request, unlike receipt details). Returns {status, data}; -1 = not on kroger.com.
async function krogerFetch(kind, arg) {
  if (location.hostname !== 'www.kroger.com') return { status: -1 };
  try {
    const r = await fetch(`/atlas/v1/post-order/v1/purchase-history-search?pageNo=${arg}&pageSize=50`,
      { headers: { accept: 'application/json', 'X-Kroger-Channel': 'WEB' } });
    if (!r.ok) return { status: r.status };
    const j = await r.json();
    return { status: 200, data: j.data.postOrderSearch };
  } catch (e) {
    return { status: 0 };
  }
}

// store: the store part of the receipt key ("00123")
function krogerToOrder(d, store) {
  const usd = s => (s == null ? null : parseFloat(String(s).replace(/[^0-9.-]/g, '')));
  const when = new Date(d.receiptCreateDateTime.value);   // UTC; show the local date like the receipt
  const state = d.storeInfo?.address?.stateProvince || '';
  return {
    orderId: d.purchaseId.receiptId,
    orderDate: when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    orderTotal: usd(d.costSummary.total),   // what was charged; matches the bank transaction
    storeLocation: { storeName: `Kroger ${d.storeInfo?.vanityName || ''}`.trim(),
                     city: d.storeInfo?.address?.cityTown || '', state },
    partOfDay: partOfDay(d.receiptCreateDateTime.value, state, true),
    storeNo: /^\d+$/.test(store || '') ? String(Number(store)) : '',
    items: (d.items || []).map(i => {
      const p = i.purchasedData, q = Number(p.quantityInfo.received);
      const size = p.displayInfo?.customerFacingSize || '';
      const m = size.match(/^([\d.]+)\s*(lb|oz)\b/i);
      // Weighed items: received is the weight in lb. Fuel: received is gallons. Packaged: size x count.
      const weight = p.itemType === 'FUEL' ? `${q} gal` : p.isWeighted ? `${q} lb`
        : m ? `${+(parseFloat(m[1]) * q).toFixed(3)} ${m[2].toLowerCase()}` : '';
      const name = p.displayInfo?.description ? `${p.displayInfo.description}${size && !p.isWeighted && p.itemType !== 'FUEL' ? ', ' + size : ''}`
        : `Item name not found (UPC ${p.upc})`;
      // originalUnitPrice is the shelf price per unit (per lb for weighed items, per gallon for fuel)
      const paid = usd(p.pricingInfo.totalPricePaid), orig = usd(p.pricingInfo.originalUnitPrice);
      const regular = orig > 0 && q > 0 ? Math.round(orig * q * 100) / 100 : '';
      return { productName: name, quantity: q, price: `$${paid.toFixed(2)}`, weight,
        regularPrice: regular, discount: regular === '' ? '' : Math.max(0, regular - paid), upc: p.upc || '' };
    }),
  };
}

/* ---------- CVS and Walgreens ----------
 * Both sites run bot protection, so every request runs in the signed-in tab's MAIN world (like
 * Kroger's list) and the worker paces receipts 2 s apart. The page functions return only what the
 * export uses: no payment, loyalty-card or profile fields, and no prescription lines.
 * See docs/stores/cvs.md and docs/stores/walgreens.md.
 */
const fmtDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

async function listCvs(tabId) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await runInTab(tabId, cvsFetch, ['list', page], 'MAIN');
    if (r.status === -2) throw new Error('Open your CVS Purchases page (Account, then Purchases) and reload it, then open ReceiptPulse again.');
    if (r.status === 401 || r.status === 403) throw new Error('Not signed in. Sign in to CVS, then try again.');
    if (r.status !== 200) throw new Error(`purchase list request failed (${r.message || r.status || 'network error'})`);
    // Orders with no front-store items are prescription-only; they're left out entirely
    out.push(...r.orders.filter(o => o.fs).map(o => ({ key: `${o.number}~${o.type}`, date: fmtDate(new Date(o.date)),
      total: parseFloat(o.total), kind: o.type === 'STORE' ? 'In-store' : 'Online' })));
    if (r.page?.isLastPage !== false || !r.orders.length) break;
    await sleep(1500);
  }
  return out;
}

async function listWalgreens(tabId) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const r = await runInTab(tabId, walgreensFetch, ['list', page], 'MAIN');
    if (r.status === -2) throw new Error('Open Walgreens Order Status & History (Account, then Order Status & History), then open ReceiptPulse again.');
    if (r.status !== 200) throw new Error('Walgreens did not return your purchases. Sign in again on walgreens.com (a "Hi, name" greeting alone is not enough), open Order Status & History, then try again.');
    out.push(...r.orders.map(o => ({ key: `${o.id}~${o.y}-${o.m}-${o.d}`, date: fmtDate(new Date(+o.y, +o.m - 1, +o.d)),
      total: Number(o.total), kind: 'In-store', store: o.store })));
    if (!r.orders.length || out.length >= (r.count || 0)) break;
    await sleep(1500);
  }
  return out;
}

async function collectPaced(store, tabId, job, keys) {
  const [fetcher, toOrder] = store === 'cvs' ? [cvsFetch, cvsToOrder] : store === 'target' ? [targetFetch, targetToOrder]
    : [walgreensFetch, walgreensToOrder];
  const receipts = [];
  let failedInARow = 0, rxOnly = 0;
  for (let i = 0; i < keys.length; i++) {
    if (job.cancelled) throw new Error('cancelled');
    job.progress = `Fetching receipt ${i + 1} of ${keys.length}...`;
    const r = await runInTab(tabId, fetcher, ['detail', keys[i]], 'MAIN');
    if (r.status === -2) throw new Error(`Reload your ${STORES[store].label} purchases page, then start the export again.`);
    let order = null;
    try { if (r.status === 200 && r.order) order = toOrder(r.order); } catch (e) { /* unexpected shape; counted as not loaded */ }
    if (order) {
      failedInARow = 0;
      job.loadedKeys.push(keys[i]);
      if (order.items.length) receipts.push(order); else rxOnly++;
    } else if (++failedInARow >= 2) {
      job.note = `${STORES[store].label} stopped returning receipts, so this file is partial. Reload the page, then export the rest.`;
      break;
    }
    if (i < keys.length - 1) await sleep(2000);
  }
  if (rxOnly) job.note = `${job.note ? job.note + ' ' : ''}${rxOnly} receipt${rxOnly > 1 ? 's' : ''} had only ${store === 'target' ? 'gift cards or pharmacy items' : 'pharmacy items'}, which ReceiptPulse leaves out.`;
  // CVS receipts carry only a store number. Look up each new store's city (public store info) and
  // remember it in rp_cvs_store_cities. CVS's bot protection allows about 3 lookups per page load,
  // then answers 403 until the page is reloaded, so on a 403 the CVS tab is reloaded once and the
  // lookups go on. A second 403 in a row stops them; those cities stay blank until a later export.
  if (store === 'cvs') {
    const cities = (await chrome.storage.local.get('rp_cvs_store_cities')).rp_cvs_store_cities || {};
    const todo = [...new Set(receipts.map(o => o.storeNumber).filter(id => id && !cities[id]))];
    let reloaded = false;
    for (let i = 0; i < todo.length; i++) {
      if (job.cancelled) throw new Error('cancelled');
      job.progress = `Looking up store city ${i + 1} of ${todo.length}...`;
      const r = await runInTab(tabId, cvsStoreCity, [todo[i]], 'MAIN').catch(() => null);
      if (r && r.status === 403) {
        if (reloaded) break;
        job.progress = 'Reloading the CVS page to look up more store cities...';
        await chrome.tabs.reload(tabId).catch(() => {});
        await sleep(1000);   // so the tab is loading before waitForTabComplete checks it
        await waitForTabComplete(tabId, 30000);
        await sleep(4000);
        reloaded = true;
        i--;   // try this store again
        continue;
      }
      reloaded = false;
      if (r && r.city) cities[todo[i]] = { city: r.city, state: r.state };
      if (i < todo.length - 1) await sleep(3000);
    }
    if (todo.length) await chrome.storage.local.set({ rp_cvs_store_cities: cities });
    receipts.forEach(o => { const c = cities[o.storeNumber]; if (c) { o.storeLocation.city = c.city; o.storeLocation.state = c.state || o.storeLocation.state; } delete o.storeNumber; });
  }
  return { receipts, listed: keys.length - rxOnly };
}

// Runs in the CVS tab (MAIN world): the store lookup CVS's own Purchases page code uses. The apiKey is
// the public store-service key from CVS's page code (NZ.storeServiceAPI), the same for every visitor.
async function cvsStoreCity(storeNumber) {
  if (location.hostname !== 'www.cvs.com') return { status: -1 };
  const header = { apiKey: 'a2ff75c6-2da7-4299-929d-d670d827ab4a', appName: 'CVS_WEB', channelName: 'WEB', deviceToken: 'd9708df38d23192e',
    deviceType: 'DESKTOP', responseFormat: 'JSON', securityType: 'apiKey', source: 'CVS_WEB', lineOfBusiness: 'RETAIL', type: 'retlegget' };
  try {
    const r = await fetch(`/RETAGPV3/storedetails/V3/getstoredetails?storeNumber=${encodeURIComponent(storeNumber)}`, { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ request: { header } }) });
    if (!r.ok) return { status: r.status };
    const loc = (await r.json()).response?.details?.locations?.[0];
    const city = String(loc?.addressCityDescriptionText || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
    return { status: 200, city, state: loc?.addressState || '' };
  } catch (e) {
    return { status: 0 };
  }
}

// Runs in the CVS tab (MAIN world). cvs_capture.js keeps the ids from the page's own list request.
// -1 = not on cvs.com, -2 = ids not seen yet (page opened before the extension, or not the Purchases page).
async function cvsFetch(kind, arg) {
  if (location.hostname !== 'www.cvs.com') return { status: -1 };
  const ids = window.__rpCvsIds;
  if (!ids) return { status: -2 };
  const headers = { accept: 'application/json', 'content-type': 'application/json', 'x-new-encrypt': 'Y' };
  if (ids.apiKey) headers['x-api-key'] = ids.apiKey;
  const [number, type] = kind === 'list' ? [] : String(arg).split('~');
  const body = kind === 'list'
    ? { orders: { ecCardNo: ids.ecCardNo, memberId: ids.memberId, numberOfMonths: 18, category: [], status: [], type: [] }, page: { number: arg, totalResults: 50 } }
    : { orderNumber: number, memberId: ids.memberId, ecCardNo: ids.ecCardNo, orderType: type || '' };
  try {
    const r = await fetch(`/api/retail/orders/v1/${kind === 'list' ? 'list' : 'details'}`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!r.ok) return { status: r.status };
    const j = await r.json();
    if (j.statusCode !== '0000') return { status: 0, message: j.statusDesc };
    if (kind === 'list') {
      return { status: 200, page: j.page, orders: (j.orders || []).map(o => ({ number: o.number, type: (o.type || [])[0] || '',
        date: o.date, total: o.totalCost, fs: !!(o.items && o.items.fs && o.items.fs.total) })) };
    }
    const d = j.order;
    const groups = [...(d.inStore || []), ...(d.pickup || []), ...(d.shipped || [])];
    return { status: 200, order: { number: d.number, type, date: d.date, total: d.cost && d.cost.total, state: (d.cost && d.cost.state) || '',
      storeId: groups.map(g => g.pickupStoreId).find(Boolean) || String(d.number).split('-')[0],
      items: groups.flatMap(g => (g.fsItems || []).map(i => ({ name: i.name, qty: i.qty, size: i.itemSize, uom: i.itemSizeUOM, price: i.priceFinal,
        regular: i.priceTotal, savings: i.savings }))) } };
  } catch (e) {
    return { status: 0 };
  }
}

function cvsToOrder(d) {
  return {
    orderId: d.number,
    orderDate: fmtDate(new Date(d.date)),   // UTC; show the local date like the receipt
    orderTotal: parseFloat(d.total),         // what was charged
    storeLocation: { storeName: d.type === 'STORE' ? `CVS #${d.storeId}` : 'CVS online', city: '', state: d.state },
    storeNumber: d.type === 'STORE' ? d.storeId : '',   // for the city lookup in collectPaced; removed before export
    storeNo: d.type === 'STORE' ? d.storeId : '',
    partOfDay: d.type === 'STORE' ? partOfDay(d.date, d.state, true) : '',
    items: d.items.map(i => {
      const q = Number(i.qty) || 1, size = parseFloat(i.size), uom = String(i.uom || '').toUpperCase();
      const sized = size > 0 && uom && uom !== 'EACH';
      // CVS names often carry the size already ("..., 1.89 OZ"); add it when they don't
      const name = sized && !String(i.name).includes(String(size)) ? `${i.name}, ${size} ${uom.toLowerCase()}` : i.name;
      // Liquids come as "OZ" too ("... 4 Fl Oz Bottle"); leave those to the name, which says fl oz
      const weight = sized && (uom === 'OZ' || uom === 'LB') && !/\bfl\.?\s*oz\b/i.test(i.name) ?`${+(size * q).toFixed(3)} ${uom.toLowerCase()}` : '';
      // priceTotal before savings, priceFinal after (only zero-savings lines seen so far); CVS gives no UPC
      const reg = parseFloat(i.regular), sav = Math.abs(parseFloat(i.savings));
      return { productName: name, quantity: q, price: `$${parseFloat(i.price).toFixed(2)}`, weight,
        regularPrice: reg >= 0 ? reg : '', discount: sav >= 0 ? sav : '' };
    }),
  };
}

// Runs in the Walgreens tab (MAIN world). List: JSON API with the page's CSRF token. Detail: the
// receipt page's HTML carries the receipt as window.__APP_INITIAL_STATE__ (there's no JSON API).
// -1 = not on walgreens.com, -2 = no CSRF token on this page.
async function walgreensFetch(kind, arg) {
  if (location.hostname !== 'www.walgreens.com') return { status: -1 };
  try {
    if (kind === 'list') {
      const token = document.querySelector('meta[name="_csrf"]')?.content;
      const header = document.querySelector('meta[name="_csrfHeader"]')?.content || 'X-XSRF-TOKEN';
      if (!token) return { status: -2 };
      const ago = years => { const t = new Date(); t.setFullYear(t.getFullYear() - years);
        return { day: String(t.getDate()).padStart(2, '0'), month: String(t.getMonth() + 1).padStart(2, '0'), year: t.getFullYear() }; };
      const body = { filter: { type: ['ALL'], fromDate: ago(2), toDate: ago(0), filterType: 'INSTORE', tab: 'ONLINE', p: arg, s: 100,
        sortColumn: 'purchaseDate', sortType: 'DESC' } };
      const r = await fetch('/orderhistory/v1/orders/search', { method: 'POST', body: JSON.stringify(body),
        headers: { accept: 'application/json, text/plain, */*', 'content-type': 'application/json; charset=utf-8', [header]: token } });
      if (!r.ok) return { status: r.status };
      const j = await r.json();
      if (j.callStatus !== 'SUCCESS') return { status: 0 };
      return { status: 200, count: j.ordersCount, orders: (j.orders || []).filter(o => o.orderType === 'store').map(o => ({
        id: o.purchaseTranID, y: o.purchaseDate.year, m: o.purchaseDate.month, d: o.purchaseDate.day, total: o.priceInfo && o.priceInfo.total, store: o.storeDescription })) };
    }
    const [id, date] = String(arg).split('~');
    const [y, m, d] = date.split('-');
    const r = await fetch(`/orderhistory/order/details-ui?PurchaseTransID=${encodeURIComponent(id)}&ordertype=store&purchaseYear=${y}&purchaseMonth=${m}&purchaseDay=${d}`);
    if (!r.ok) return { status: r.status };
    const found = (await r.text()).match(/window\.__APP_INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});\s*\n/);
    const o = found && JSON.parse(found[1]).purchaseDetails?.order;
    if (!o) return { status: 0 };
    return { status: 200, order: { id: o.orderId || id, y, m, d, store: o.storeDescription || '', storeNumber: o.storeNumber,
      at: o.purchaseDateObj || '',   // store's own clock, no zone
      total: o.priceInfo && o.priceInfo.orderTotal,
      items: (o.items || []).map(i => ({ name: i.productInfo?.baseInfo?.displayName, qty: i.fulfillmentInfo?.quantityOrdered,
        price: i.priceInfo?.rawTotalSalePrice, upc: i.upc })) } };
  } catch (e) {
    return { status: 0 };
  }
}

function walgreensToOrder(d) {
  // "Store #1234 - SPRINGFIELD, IL"
  const loc = String(d.store).match(/-\s*([^,]+),\s*([A-Z]{2})\s*$/);
  const city = loc ? loc[1].trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : '';
  return {
    orderId: d.id,
    orderDate: fmtDate(new Date(+d.y, +d.m - 1, +d.d)),
    orderTotal: parseFloat(d.total),
    storeLocation: { storeName: `Walgreens #${d.storeNumber || ''}`.replace(/ #$/, ''), city, state: loc ? loc[2] : '' },
    partOfDay: partOfDay(d.at, loc ? loc[2] : '', false),
    storeNo: d.storeNumber || '',
    // Only items with a UPC, to keep prescription lines out of the file (not seen on a receipt yet;
    // a prescription has no product UPC, so this is the safe side). No regular price per line.
    items: d.items.filter(i => i.upc && i.name).map(i => ({ productName: i.name, quantity: Number(i.qty) || 1,
      price: `$${parseFloat(i.price).toFixed(2)}`, weight: '', upc: i.upc })),
  };
}

/* ---------- Target ----------
 * Store receipts and online orders come from api.target.com with the tab's cookies and the public
 * API key Target's own pages send (window.__CONFIG__, the same for every visitor). Target runs bot
 * protection, so requests run in the tab's MAIN world and are paced like CVS and Walgreens.
 * Keys: "S~<store receipt id>" for in-store, "O~<order number>" for online. See docs/stores/target.md.
 */
async function listTarget(tabId) {
  const out = [];
  for (const type of ['STORE', 'ONLINE']) {
    for (let page = 1; page <= 30; page++) {
      const r = await runInTab(tabId, targetFetch, ['list', `${type}~${page}`], 'MAIN');
      if (r.status === -2) throw new Error('Open your Target purchase history (Account, then Orders) and reload it, then open ReceiptPulse again.');
      if (r.status === 401 || r.status === 403) throw new Error('Not signed in. Sign in to Target, then try again.');
      if (r.status !== 200) throw new Error(`purchase list request failed (${r.status || 'network error'})`);
      // Exchanges and canceled orders have no charge and no prices worth keeping
      out.push(...r.orders.filter(o => o.total > 0 && o.kind !== 'EXCHANGE').map(o => ({ key: `${type === 'STORE' ? 'S' : 'O'}~${o.id}`,
        date: fmtDate(new Date(o.date)), total: o.total, kind: type === 'STORE' ? 'In-store' : 'Online', store: o.city || undefined })));
      if (page >= (r.pages || 0) || !r.orders.length) break;
      await sleep(1500);
    }
  }
  return out;
}

// Runs in the Target tab (MAIN world). Returns only the fields the export uses: no payment, address,
// profile or gift-card fields, and never the download codes on digital items.
// -1 = not on target.com, -2 = no API key on this page.
async function targetFetch(kind, arg) {
  if (!/(^|\.)target\.com$/.test(location.hostname)) return { status: -1 };
  const key = (JSON.stringify(window.__CONFIG__ || {}).match(/"defaultServicesApiKey":"([0-9a-f]+)"/) || [])[1];
  if (!key) return { status: -2 };
  const get = url => fetch('https://api.target.com' + url, { credentials: 'include', headers: { accept: 'application/json', 'x-api-key': key } });
  try {
    if (kind === 'list') {
      const [type, page] = String(arg).split('~');
      const r = await get(type === 'STORE'
        ? `/guest_order_aggregations/v1/order_history?page_number=${page}&page_size=10&order_purchase_type=STORE&pending_order=true&shipt_status=true`
        : `/post_orders/v1/orders/history?page_number=${page}&page_size=10&order_purchase_type=ONLINE`);
      if (!r.ok) return { status: r.status };
      const j = await r.json();
      return { status: 200, pages: j.total_pages, orders: (j.orders || []).map(o => ({ id: o.store_receipt_id || o.order_number,
        kind: o.order_type, date: o.placed_date || o.order_date, total: Number(o.summary?.grand_total) || 0,
        city: (o.address || []).find(a => a.type === 'STORE')?.city || '' })) };
    }
    const [type, id] = String(arg).split('~');
    const r = await get(type === 'S' ? `/post_orders/v1/orders/${encodeURIComponent(id)}/store` : `/post_orders/v1/${encodeURIComponent(id)}`);
    if (!r.ok) return { status: r.status };
    const j = await r.json();
    const store = (j.addresses || []).find(a => a.type === 'STORE' || (a.types || []).includes('STORE')) || {};
    const packages = (j.packages || []).filter(p => !/CANCEL/i.test(p.grouping_metadata?.status || ''));
    const lines = packages.flatMap(p => p.order_lines || []).map(l => ({ name: l.item?.description || '', qty: Number(l.quantity) || 0,
      unit: Number(l.item?.unit_price), list: Number(l.item?.list_price), upc: l.item?.upc || '',
      // Gift cards (their own line type, or regular lines under "Pre-Paid Cards") and pharmacy lines are left out
      skip: /gift_?card|(^|_)rx(_|$)|pharm/i.test(l.line_type || '') || /PHARMACY/i.test(l.item?.product_classification?.product_type_name || '')
        || /pre-?paid card/i.test(l.item?.product_classification?.merchandise_type_name || '') }));
    // Weighed produce comes as quantity 1 at the per-lb price; the difference to the product total is the extra weight
    const gap = Number(j.summary?.total_product_price) - lines.reduce((s, l) => s + l.qty * (l.unit || 0), 0);
    return { status: 200, order: { type, id, date: j.order_date, total: j.summary?.grand_total, gap: Math.round(gap * 100) / 100,
      city: store.city || '', state: store.state || '', storeId: type === 'S' ? String(j.store_id || '') : '',
      pickup: type === 'O' && !!store.city, lines: lines.filter(l => !l.skip && l.qty > 0) } };
  } catch (e) {
    return { status: 0 };
  }
}

function targetToOrder(d) {
  const text = s => String(s).replace(/&#(\d+);/g, (m, n) => String.fromCharCode(n))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const perLb = d.lines.filter(l => /price per lb/i.test(l.name) && l.qty === 1);
  return {
    orderId: d.id,
    orderDate: fmtDate(new Date(d.date)),   // UTC; show the local date like the receipt
    orderTotal: parseFloat(d.total),         // what was charged
    storeLocation: { storeName: d.type === 'S' ? `Target #${d.storeId}` : d.pickup ? 'Target pickup' : 'Target online',
      city: d.city, state: d.state },
    storeNo: d.storeId,
    partOfDay: d.type === 'S' ? partOfDay(d.date, d.state, true) : '',
    items: d.lines.map(l => {
      let q = l.qty, paid = l.unit * q, regular = l.list * q, weight = '';
      // One weighed line: its weight is (gap + per-lb price) / per-lb price. With two or more the gap
      // can't be split, so those keep the per-lb price and no weight.
      if (perLb.length === 1 && perLb[0] === l && d.gap > 0.005 && l.unit > 0) {
        q = Math.round((d.gap + l.unit) / l.unit * 100) / 100;
        paid = l.unit + d.gap;
        regular = l.list === l.unit ? paid : l.list * q;   // q is rounded, so don't let it make up a discount
        weight = `${q} lb`;
      }
      return { productName: text(l.name), quantity: q, price: `$${paid.toFixed(2)}`, weight,
        regularPrice: regular > 0 ? Math.round(regular * 100) / 100 : '', discount: regular > 0 ? Math.max(0, Math.round((regular - paid) * 100) / 100) : '',
        upc: l.upc };
    }),
  };
}

/* ---------- Walmart ----------
 * No list API is used: content.js reads walmart.com/orders pages (extractOrdersFromList) and each
 * order's page (extractOrderDetails), in a background tab so the user's tab is left alone.
 * The order list is remembered (rp_walmart_orders). After the first full read, listing stops at
 * the first page that has an order already known, so a routine visit reads one page.
 */
async function listWalmart(job) {
  const saved = await chrome.storage.local.get(['rp_walmart_orders', 'rp_walmart_list_complete']);
  const known = saved.rp_walmart_orders || [];
  const complete = !!saved.rp_walmart_list_complete;
  const knownIds = new Set(known.map(o => o.key));
  const tab = await chrome.tabs.create({ url: 'https://www.walmart.com/orders', active: false });
  const fresh = [];
  let reachedEnd = false;
  try {
    await waitForTabComplete(tab.id, 30000);
    await sleep(2000);
    for (let page = 1; page < 200; page++) {
      const reached = [...fresh].reverse().map(o => o.date.match(/^([A-Z][a-z]{2})[a-z]*\.? \d+,? (\d{4})$/)).find(Boolean);
      job.progress = `Reading page ${page}` + (fresh.length ? `: ${fresh.length} receipt${fresh.length === 1 ? '' : 's'} found` +
        (reached ? `, back to ${reached[1]} ${reached[2]}` : '') : '');
      job.detail = complete ? 'Checking for new receipts.' : 'The first read-through can take a few minutes. It keeps going if you close this popup.';
      let res = null;
      for (let attempt = 0; attempt < 3 && !(res && res.orders); attempt++) {
        if (attempt) await sleep(2000);
        res = await chrome.tabs.sendMessage(tab.id, { action: 'collectOrders' }).catch(() => null);
      }
      if (!res || !res.orders) {
        if (page === 1) throw new Error('Could not read walmart.com/orders. Sign in to Walmart, then try again.');
        break;
      }
      const newOnes = res.orders.filter(o => !knownIds.has(o.orderId));
      newOnes.forEach(o => knownIds.add(o.orderId));
      fresh.push(...newOnes.map(walmartListEntry));
      if (complete && newOnes.length < res.orders.length) break;   // reached orders we already have
      if (!res.hasNextPage) { reachedEnd = true; break; }
      const nav = await chrome.tabs.sendMessage(tab.id, { action: 'goToNextPage' }).catch(() => null);
      if (!nav || !nav.success) break;
      await sleep(3000);
    }
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
  const all = [...fresh, ...known];
  await chrome.storage.local.set({ rp_walmart_orders: all, rp_walmart_list_complete: complete || reachedEnd });
  return all;
}

function walmartListEntry(o) {
  const m = (o.orderDate || '').match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}/i);
  return { key: o.orderId, date: m ? m[0] : (o.orderDate || 'Order'), kind: o.isInStore ? 'In-store' : (o.orderType || 'Online') };
}

async function collectWalmart(job, keys) {
  const listed = Object.fromEntries(((await chrome.storage.local.get('rp_walmart_orders')).rp_walmart_orders || []).map(o => [o.key, o]));
  const receipts = [];
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  try {
    for (let i = 0; i < keys.length; i++) {
      if (job.cancelled) throw new Error('cancelled');
      job.progress = `Reading receipt ${i + 1} of ${keys.length} in a background tab...`;
      const id = keys[i];
      try {
        await chrome.tabs.update(tab.id, { url: `https://www.walmart.com/orders/${id}${id.length >= 20 ? '?storePurchase=true' : ''}` });
      } catch (e) {
        throw new Error('The Walmart background tab was closed. Start the export again.');
      }
      await waitForTabComplete(tab.id, 30000);
      await sleep(2000);   // order details render after load
      const details = await chrome.tabs.sendMessage(tab.id, { action: 'getOrderDetails' }).catch(() => null);
      if (details && details.items && details.items.length) {
        if (!details.orderDate && listed[id]) details.orderDate = listed[id].date;   // detail page sometimes has no date
        receipts.push(details);
        job.loadedKeys.push(id);
      }
      await sleep(500);
    }
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
  return { receipts, listed: keys.length };
}

// Resolves when the tab finishes loading (or after timeoutMs).
function waitForTabComplete(tabId, timeoutMs) {
  return new Promise(resolve => {
    const done = () => { chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then(t => { if (t.status === 'complete' && t.url !== 'about:blank') done(); }).catch(done);
  });
}
