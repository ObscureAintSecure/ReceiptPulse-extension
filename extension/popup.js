/**
 * ReceiptPulse - Chrome Extension Popup Script
 * Handles UI interactions and coordinates with background script
 */

// DOM Elements
const elements = {
  notOnWalmart: document.getElementById('notOnWalmart'),
  tomThumbPanel: document.getElementById('tomThumbPanel'),
  ttExportBtn: document.getElementById('ttExportBtn'),
  ttStatus: document.getElementById('ttStatus'),
  ttIntro: document.getElementById('ttIntro'),
  ttIdle: document.getElementById('ttIdle'),
  ttRunning: document.getElementById('ttRunning'),
  ttProgressText: document.getElementById('ttProgressText'),
  ttCancelBtn: document.getElementById('ttCancelBtn'),
  ttCount: document.getElementById('ttCount'),
  ttList: document.getElementById('ttList'),
  ttMarkBtn: document.getElementById('ttMarkBtn'),
  collectionPanel: document.getElementById('collectionPanel'),
  orderListPanel: document.getElementById('orderListPanel'),
  exportProgress: document.getElementById('exportProgress'),
  startBtn: document.getElementById('startBtn'),
  stopBtn: document.getElementById('stopBtn'),
  clearCacheBtn: document.getElementById('clearCacheBtn'),
  exportBtn: document.getElementById('exportBtn'),
  cancelExportBtn: document.getElementById('cancelExportBtn'),
  pageLimit: document.getElementById('pageLimit'),
  exportMode: document.getElementById('exportMode'),
  progressArea: document.getElementById('progressArea'),
  progressText: document.getElementById('progressText'),
  cacheInfo: document.getElementById('cacheInfo'),
  cacheInfoText: document.getElementById('cacheInfoText'),
  orderList: document.getElementById('orderList'),
  orderCount: document.getElementById('orderCount'),
  selectAll: document.getElementById('selectAll'),
  exportProgressText: document.getElementById('exportProgressText'),
  // Modal elements
  howItWorksBtn: document.getElementById('howItWorksBtn'),
  howItWorksModal: document.getElementById('howItWorksModal'),
  closeModalBtn: document.getElementById('closeModalBtn'),
  modalBackdrop: document.querySelector('.modal-backdrop')
};

// State
let currentOrders = [];
let isCollecting = false;
let progressInterval = null;
let exportProgressInterval = null;
let exportCancelled = false;
let exportInProgress = false;  // Track if we initiated an export from this popup

/**
 * Wait for ExcelJS library to be loaded
 */
function waitForExcelJS(timeout = 5000) {
  return new Promise((resolve, reject) => {
    if (typeof ExcelJS !== 'undefined') {
      resolve();
      return;
    }

    const startTime = Date.now();
    const checkInterval = setInterval(() => {
      if (typeof ExcelJS !== 'undefined') {
        clearInterval(checkInterval);
        resolve();
      } else if (Date.now() - startTime > timeout) {
        clearInterval(checkInterval);
        reject(new Error('ExcelJS failed to load'));
      }
    }, 100);
  });
}

/**
 * Initialize the popup
 */
async function init() {
  // Set up modal event listeners (always available)
  setupModalEventListeners();

  // Check if we're on a Walmart orders page
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Tom Thumb / Albertsons (same account and orders list) and Kroger: one button, data comes from
  // each site's JSON API. The background service worker runs the export, downloads the file and
  // shows a notification, so the popup only starts it and shows progress.
  const store = !tab.url ? null
    : /^https:\/\/www\.walmart\.com\//.test(tab.url) ? 'walmart'
    : /^https:\/\/www\.(tomthumb|albertsons)\.com\//.test(tab.url) ? 'tomthumb'
    : /^https:\/\/www\.kroger\.com\//.test(tab.url) ? 'kroger'
    : /^https:\/\/www\.cvs\.com\//.test(tab.url) ? 'cvs'
    : /^https:\/\/www\.walgreens\.com\//.test(tab.url) ? 'walgreens'
    : /^https:\/\/www\.target\.com\//.test(tab.url) ? 'target' : null;
  if (store) {
    showPanel('tomThumbPanel');
    setStoreTitle({ walmart: 'Walmart', kroger: 'Kroger', cvs: 'CVS', walgreens: 'Walgreens', target: 'Target' }[store] || 'Tom Thumb & Albertsons');
    if (store === 'cvs') {
      elements.ttIntro.textContent = 'Export your CVS in-store receipts (about the last 18 months) to Excel. Pharmacy items are left out. Keep this tab open. Each receipt takes a couple of seconds.';
    }
    if (store === 'walgreens') {
      elements.ttIntro.textContent = 'Export your Walgreens in-store receipts (about the last two years, myWalgreens members) to Excel. Pharmacy items are left out. Keep this tab open. Each receipt takes a couple of seconds.';
    }
    if (store === 'target') {
      elements.ttIntro.textContent = 'Export your Target in-store and online receipts (about the last two years) to Excel. Gift cards and pharmacy items are left out. Keep this tab open. Each receipt takes a couple of seconds.';
    }
    if (store === 'walmart') {
      elements.ttIntro.textContent = 'Export your Walmart in-store and online receipts to Excel. ReceiptPulse reads your purchase history in a background tab to find all the receipts. The first read-through can take a few minutes. After that only new receipts are read. Then you can export any selected receipt.';
    }
    if (store === 'kroger') {
      elements.ttIntro.textContent = 'Export your Kroger in-store and fuel receipts (about the last two years) to Excel. The extension opens each selected receipt in this tab, a few seconds each, and saves it. Receipts you open yourself are saved too.';
    }
    setupStoreList(store, tab.id);
    elements.ttExportBtn.addEventListener('click', () =>
      chrome.runtime.sendMessage({ action: 'storeExportStart', store, tabId: tab.id, keys: selectedStoreKeys() }, () => pollStoreExport(store)));
    elements.ttCancelBtn.addEventListener('click', () => {
      elements.ttProgressText.textContent = 'Cancelling...';
      chrome.runtime.sendMessage({ action: 'storeExportCancel', store });
    });
    pollStoreExport(store);
    return;
  }

  const isWalmartOrders = tab.url && tab.url.includes('walmart.com/orders');

  if (!isWalmartOrders) {
    showPanel('notOnWalmart');
    return;
  }
  setStoreTitle('Walmart');

  // Set up main event listeners
  setupEventListeners();

  // Check if an export is already in progress or completed
  const exportProgress = await new Promise(resolve => {
    chrome.runtime.sendMessage({ action: 'getExportProgress' }, resolve);
  });

  if (exportProgress && exportProgress.isExporting) {
    // Resume showing export progress
    elements.collectionPanel.classList.add('hidden');
    elements.orderListPanel.classList.add('hidden');
    elements.exportProgress.classList.remove('hidden');
    startExportProgressPolling();
    return;
  }

  // Check if there are completed results waiting to be downloaded
  if (exportProgress && exportProgress.completedOrderDetails && exportProgress.completedOrderDetails.length > 0) {
    // Show export progress panel and generate the file
    elements.collectionPanel.classList.add('hidden');
    elements.orderListPanel.classList.add('hidden');
    elements.exportProgress.classList.remove('hidden');
    elements.exportProgressText.textContent = 'Generating Excel file...';

    try {
      // Wait for ExcelJS to be available (it loads async from script tag)
      await waitForExcelJS();

      if (exportProgress.exportMode === 'multiple') {
        await generateMultipleExcel(exportProgress.completedOrderDetails);
      } else {
        await generateCombinedExcel(exportProgress.completedOrderDetails);
      }

      // Clear the stored results
      chrome.runtime.sendMessage({ action: 'clearExportResults' });

      elements.exportProgressText.textContent = 'Export complete!';
      setTimeout(() => {
        resetExportUI();
        loadCachedOrders();
      }, 1500);
    } catch (error) {
      console.error('Error generating Excel:', error);
      elements.exportProgressText.textContent = 'Error generating file: ' + error.message;
      chrome.runtime.sendMessage({ action: 'clearExportResults' });
      setTimeout(() => {
        resetExportUI();
        loadCachedOrders();
      }, 2000);
    }
    return;
  }

  // Show collection panel
  showPanel('collectionPanel');

  // Load cached orders
  await loadCachedOrders();
}

/**
 * Show which store the popup detected, e.g. "Export your Kroger purchase history"
 */
function setStoreTitle(storeName) {
  const el = document.getElementById('storeTitle');
  el.textContent = `Export your ${storeName} purchase history`;
  el.classList.remove('hidden');
}

/**
 * Show a specific panel and hide others
 */
function showPanel(panelId) {
  const panels = ['notOnWalmart', 'tomThumbPanel', 'collectionPanel', 'orderListPanel', 'exportProgress'];
  panels.forEach(id => {
    const panel = elements[id];
    if (panel) {
      panel.classList.toggle('hidden', id !== panelId);
    }
  });
}

/**
 * Load cached orders from background script
 */
async function loadCachedOrders() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'getProgress' }, (response) => {
      if (response && response.orders && response.orders.length > 0) {
        currentOrders = response.orders;
        displayOrders();

        // Show cache info
        if (response.cacheTimestamp) {
          const cacheDate = new Date(response.cacheTimestamp);
          elements.cacheInfoText.textContent =
            `Using ${currentOrders.length} cached orders from ${cacheDate.toLocaleDateString()} ${cacheDate.toLocaleTimeString()}`;
          elements.cacheInfo.classList.remove('hidden');
        }
      }

      // Check if collection is in progress
      if (response && response.isCollecting) {
        isCollecting = true;
        showCollectionUI(true);
        startProgressUpdates();
      }

      resolve();
    });
  });
}

/**
 * Set up modal event listeners (available on all pages)
 */
function setupModalEventListeners() {
  elements.howItWorksBtn.addEventListener('click', openHowItWorksModal);
  elements.closeModalBtn.addEventListener('click', closeHowItWorksModal);
  elements.modalBackdrop.addEventListener('click', closeHowItWorksModal);
}

/**
 * Set up event listeners for UI controls
 */
function setupEventListeners() {
  // Start collection
  elements.startBtn.addEventListener('click', startCollection);

  // Stop collection
  elements.stopBtn.addEventListener('click', stopCollection);

  // Clear cache
  elements.clearCacheBtn.addEventListener('click', clearCache);

  // Export selected orders
  elements.exportBtn.addEventListener('click', exportSelectedOrders);

  // Select all checkbox
  elements.selectAll.addEventListener('change', (e) => {
    const checkboxes = elements.orderList.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach(cb => cb.checked = e.target.checked);
    updateSelectedCount();
  });

  // Cancel export button
  elements.cancelExportBtn.addEventListener('click', cancelExport);
}

/**
 * Open the How It Works modal
 */
function openHowItWorksModal() {
  elements.howItWorksModal.classList.remove('hidden');
}

/**
 * Close the How It Works modal
 */
function closeHowItWorksModal() {
  elements.howItWorksModal.classList.add('hidden');
}

/**
 * Cancel the current export operation
 */
function cancelExport() {
  exportCancelled = true;
  exportInProgress = false;
  stopExportProgressPolling();
  chrome.runtime.sendMessage({ action: 'cancelExport' });
  elements.exportProgressText.textContent = 'Cancelling...';
  setTimeout(resetExportUI, 1000);
}

/**
 * Start polling for export progress (used when popup reopens during export)
 */
function startExportProgressPolling() {
  // Update immediately
  updateExportProgress();

  // Then poll every 500ms
  exportProgressInterval = setInterval(updateExportProgress, 500);
}

/**
 * Stop export progress polling
 */
function stopExportProgressPolling() {
  if (exportProgressInterval) {
    clearInterval(exportProgressInterval);
    exportProgressInterval = null;
  }
}

/**
 * Update export progress display
 */
function updateExportProgress() {
  chrome.runtime.sendMessage({ action: 'getExportProgress' }, async (progress) => {
    if (progress && progress.isExporting) {
      // Export is actively running
      exportInProgress = true;
      elements.exportProgressText.textContent =
        `Fetching order details (${progress.current}/${progress.total})...`;
    } else if (progress && progress.completedOrderDetails && progress.completedOrderDetails.length > 0) {
      // Export finished - generate and download the file
      exportInProgress = false;
      stopExportProgressPolling();
      elements.exportProgressText.textContent = 'Generating Excel file...';

      try {
        if (progress.exportMode === 'multiple') {
          await generateMultipleExcel(progress.completedOrderDetails);
        } else {
          await generateCombinedExcel(progress.completedOrderDetails);
        }

        // Clear the stored results
        chrome.runtime.sendMessage({ action: 'clearExportResults' });

        elements.exportProgressText.textContent = 'Export complete!';
        setTimeout(() => {
          resetExportUI();
          loadCachedOrders();
        }, 1500);
      } catch (error) {
        console.error('Error generating Excel:', error);
        elements.exportProgressText.textContent = 'Error generating file';
        setTimeout(resetExportUI, 2000);
      }
    } else if (exportInProgress) {
      // We initiated an export but background hasn't started yet - keep waiting
      elements.exportProgressText.textContent = 'Starting export...';
    } else {
      // Export finished but no results (cancelled or error), or not exporting
      stopExportProgressPolling();
      elements.exportProgressText.textContent = 'Export complete!';
      setTimeout(() => {
        resetExportUI();
        loadCachedOrders();
      }, 1500);
    }
  });
}

/**
 * Start order collection
 */
function startCollection() {
  const pageLimit = parseInt(elements.pageLimit.value, 10) || 0;

  chrome.runtime.sendMessage({
    action: 'startCollection',
    pageLimit
  }, (response) => {
    if (response && response.status === 'started') {
      isCollecting = true;
      showCollectionUI(true);
      startProgressUpdates();
    }
  });
}

/**
 * Stop order collection
 */
function stopCollection() {
  chrome.runtime.sendMessage({ action: 'stopCollection' }, (response) => {
    isCollecting = false;
    showCollectionUI(false);
    stopProgressUpdates();

    if (response && response.ordersCollected > 0) {
      loadCachedOrders();
    }
  });
}

/**
 * Clear cached orders
 */
function clearCache() {
  chrome.runtime.sendMessage({ action: 'clearCache' }, () => {
    currentOrders = [];
    elements.orderList.innerHTML = '';
    elements.orderListPanel.classList.add('hidden');
    elements.cacheInfo.classList.add('hidden');
    elements.orderCount.textContent = 'Orders (0)';
  });
}

/**
 * Show/hide collection UI elements
 */
function showCollectionUI(collecting) {
  elements.startBtn.classList.toggle('hidden', collecting);
  elements.stopBtn.classList.toggle('hidden', !collecting);
  elements.progressArea.classList.toggle('hidden', !collecting);
  elements.clearCacheBtn.disabled = collecting;
}

/**
 * Start polling for progress updates
 */
function startProgressUpdates() {
  progressInterval = setInterval(() => {
    chrome.runtime.sendMessage({ action: 'getProgress' }, (response) => {
      if (response) {
        // Update progress text - show completed pages (currentPage - 1) since currentPage is being processed
        const completedPages = Math.max(0, response.currentPage - 1);
        const pageText = response.pageLimit > 0
          ? `Page ${completedPages}/${response.pageLimit}`
          : `Page ${completedPages}`;
        elements.progressText.textContent =
          `Collecting orders... ${pageText} (${response.orders.length} found)`;

        // Update orders if changed
        if (response.orders.length !== currentOrders.length) {
          currentOrders = response.orders;
          displayOrders();
        }

        // Check if collection finished
        if (!response.isCollecting && isCollecting) {
          isCollecting = false;
          showCollectionUI(false);
          stopProgressUpdates();
        }
      }
    });
  }, 1000);
}

/**
 * Stop progress polling
 */
function stopProgressUpdates() {
  if (progressInterval) {
    clearInterval(progressInterval);
    progressInterval = null;
  }
}

/**
 * Display orders in the list
 */
function displayOrders() {
  if (currentOrders.length === 0) {
    elements.orderListPanel.classList.add('hidden');
    return;
  }

  elements.orderListPanel.classList.remove('hidden');
  elements.orderCount.textContent = `Orders (${currentOrders.length})`;

  // Clear existing items
  elements.orderList.innerHTML = '';

  // Add order items
  currentOrders.forEach((order, index) => {
    const item = document.createElement('div');
    item.className = 'order-item';

    const isInStore = order.isInStore || order.orderId.length >= 20;

    item.innerHTML = `
      <input type="checkbox">
      <div class="order-item-info">
        <div class="order-item-date"></div>
        <div class="order-item-type"></div>
      </div>
      <span class="order-item-badge"></span>
    `;
    // Text read from the store's page goes in as text, never as HTML
    const box = item.querySelector('input');
    box.id = `order-${index}`;
    box.value = order.orderId;
    item.querySelector('.order-item-date').textContent = order.orderDate || 'Order';
    item.querySelector('.order-item-type').textContent = order.orderType || (isInStore ? 'In-store' : 'Online');
    const badge = item.querySelector('.order-item-badge');
    badge.classList.toggle('in-store', isInStore);
    badge.textContent = isInStore ? 'Store' : 'Online';

    // Click on item toggles checkbox
    item.addEventListener('click', (e) => {
      if (e.target.type !== 'checkbox') {
        const checkbox = item.querySelector('input[type="checkbox"]');
        checkbox.checked = !checkbox.checked;
        updateSelectedCount();
      }
    });

    // Update count on checkbox change
    item.querySelector('input').addEventListener('change', updateSelectedCount);

    elements.orderList.appendChild(item);
  });

  updateSelectedCount();
}

/**
 * Update the selected count in header
 */
function updateSelectedCount() {
  const selected = getSelectedOrderIds().length;
  const total = currentOrders.length;
  elements.orderCount.textContent = `Orders (${total}) - ${selected} selected`;
  elements.exportBtn.disabled = selected === 0;
}

/**
 * Get array of selected order IDs
 */
function getSelectedOrderIds() {
  const checkboxes = elements.orderList.querySelectorAll('input[type="checkbox"]:checked');
  return Array.from(checkboxes).map(cb => cb.value);
}

/**
 * Export selected orders to Excel
 */
async function exportSelectedOrders() {
  const selectedIds = getSelectedOrderIds();

  if (selectedIds.length === 0) {
    alert('Please select at least one order to export.');
    return;
  }

  const exportMode = elements.exportMode.value;

  // Set flag before showing UI to prevent race condition
  exportInProgress = true;

  // Show export progress
  elements.collectionPanel.classList.add('hidden');
  elements.orderListPanel.classList.add('hidden');
  elements.exportProgress.classList.remove('hidden');
  elements.exportProgressText.textContent = `Fetching order details (0/${selectedIds.length})...`;

  try {
    // Get detailed information for selected orders (pass export mode for background storage)
    const orderDetails = await fetchOrderDetails(selectedIds, exportMode);

    // If the detail page gave no date, use the one from the order list
    orderDetails.forEach(d => {
      if (!d.orderDate) {
        const listed = currentOrders.find(o => o.orderId === d.orderId);
        if (listed && listed.orderDate !== 'Order') d.orderDate = listed.orderDate;
      }
    });

    // Reset flag since fetch completed
    exportInProgress = false;

    if (orderDetails.length === 0) {
      alert('Failed to fetch order details. Please try again.');
      resetExportUI();
      return;
    }

    elements.exportProgressText.textContent = 'Generating Excel file...';

    // Generate Excel based on export mode
    if (exportMode === 'single') {
      await generateCombinedExcel(orderDetails);
    } else {
      await generateMultipleExcel(orderDetails);
    }

    // Clear stored results since we've generated the file
    chrome.runtime.sendMessage({ action: 'clearExportResults' });

    elements.exportProgressText.textContent = 'Export complete!';
    setTimeout(resetExportUI, 2000);

  } catch (error) {
    console.error('Export error:', error);
    alert('An error occurred during export. Please try again.');
    resetExportUI();
  }
}

/**
 * Fetch detailed order information from background script
 */
async function fetchOrderDetails(orderIds, exportMode) {
  return new Promise((resolve) => {
    // Start polling for export progress
    startExportProgressPolling();

    // Request order details from background
    chrome.runtime.sendMessage({
      action: 'getOrderDetails',
      orderIds,
      exportMode
    }, (response) => {
      stopExportProgressPolling();

      if (response && response.orderDetails) {
        resolve(response.orderDetails);
      } else {
        resolve([]);
      }
    });
  });
}

/**
 * Generate a single Excel file with all orders
 */
async function generateCombinedExcel(orders, filename = 'ReceiptPulse_Purchase_History.xlsx') {
  downloadFile(await buildCombinedWorkbook(orders), filename);
}

/**
 * Generate multiple Excel files (one per order)
 */
async function generateMultipleExcel(orders) {
  for (let i = 0; i < orders.length; i++) {
    const order = orders[i];

    elements.exportProgressText.textContent =
      `Generating file ${i + 1}/${orders.length}...`;

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Order Details');

    // Parse the date
    const formattedDate = parseOrderDate(order.orderDate);

    // Get store location info
    const storeLocation = order.storeLocation;
    const storeName = storeLocation ? storeLocation.storeName : '';
    const city = storeLocation ? storeLocation.city : '';
    const state = storeLocation ? storeLocation.state : '';

    // Add order info (removed Type, Total, Payment)
    worksheet.addRow(['Order Information']);
    worksheet.getRow(1).font = { bold: true, size: 14 };

    worksheet.addRow(['Order Date:', formattedDate]);
    worksheet.addRow(['Order ID:', order.orderId]);
    if (storeName) {
      worksheet.addRow(['Store:', storeName]);
      worksheet.addRow(['Location:', `${city}, ${state}`]);
    }
    worksheet.addRow([]);

    // Add items header
    const headerRow = worksheet.addRow(['Product Name', 'Quantity', 'Size', 'Price', 'Unit Price', 'Unit Measure', 'Link']);
    headerRow.font = { bold: true };

    // Add items
    if (order.items) {
      order.items.forEach(item => {
        const unitPriceInfo = calculateUnitPrice(item.price, item.quantity, item.weight, item.productName);
        worksheet.addRow([
          item.productName,
          item.quantity,
          unitPriceInfo.size || item.weight || '',
          item.price,
          unitPriceInfo.value > 0 ? unitPriceInfo.value : '',
          unitPriceInfo.unit || '',
          item.productLink ? { text: 'View', hyperlink: item.productLink } : ''
        ]);
      });
    }

    // Adjust column widths
    worksheet.columns = [
      { width: 50 },
      { width: 10 },
      { width: 12 },
      { width: 12 },
      { width: 12 },
      { width: 12 },
      { width: 40 }
    ];

    // Download
    const buffer = await workbook.xlsx.writeBuffer();
    const filename = `ReceiptPulse_Order_${order.orderId || formattedDate.replace(/\//g, '-')}.xlsx`;
    downloadFile(buffer, filename);

    // Small delay between downloads
    await new Promise(r => setTimeout(r, 300));
  }
}

/**
 * Download a file from buffer
 */
function downloadFile(buffer, filename) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  URL.revokeObjectURL(url);
}

/**
 * Reset export UI to normal state
 */
function resetExportUI() {
  elements.exportProgress.classList.add('hidden');
  elements.collectionPanel.classList.remove('hidden');
  elements.orderListPanel.classList.remove('hidden');
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', init);

/**
 * Store receipt exports (Tom Thumb / Albertsons, Kroger) run in background.js, one job per
 * store, so stores can export at the same time. Show this store's progress card while its
 * export is running, and its last result when it's done.
 */
let storeExportPoll = null;
function pollStoreExport(store) {
  const tick = () => chrome.runtime.sendMessage({ action: 'storeExportStatus', store }, st => {
    const running = !!(st && st.running);
    elements.ttIdle.classList.toggle('hidden', running);
    elements.ttRunning.classList.toggle('hidden', !running);
    if (running) {
      if (elements.ttProgressText.textContent !== 'Cancelling...') elements.ttProgressText.textContent = st.progress;
      return;
    }
    const wasPolling = !!storeExportPoll;
    clearInterval(storeExportPoll);
    storeExportPoll = null;
    if (st && st.result) elements.ttStatus.textContent = st.result;
    if (wasPolling) loadStoreList();   // refresh the "Exported" tags
  });
  tick();
  if (!storeExportPoll) storeExportPoll = setInterval(tick, 500);
}

/**
 * Store receipt list: every receipt the site lists, with the ones not exported before pre-selected,
 * so later visits only fetch what's new (fewer requests, which matters for Kroger's limits).
 */
let storeCtx = null;
let storeReceipts = [];

function setupStoreList(store, tabId) {
  storeCtx = { store, tabId };
  const select = pick => e => {
    e.preventDefault();
    elements.ttList.querySelectorAll('input').forEach((c, i) => { c.checked = pick(storeReceipts[i]); });
    updateStoreSelection();
  };
  document.getElementById('ttSelectNew').addEventListener('click', select(r => !r.exported));
  document.getElementById('ttSelectAll').addEventListener('click', select(() => true));
  document.getElementById('ttSelectNone').addEventListener('click', select(() => false));
  elements.ttMarkBtn.addEventListener('click', () => {
    const keys = selectedStoreKeys();
    chrome.runtime.sendMessage({ action: 'storeMarkExported', store, keys }, () => {
      elements.ttStatus.textContent = `Marked ${keys.length} receipts as exported.`;
      loadStoreList();
    });
  });
  loadStoreList();
}

// Built once, then only its text changes: rebuilding it on every check made the popup flicker
function showListLoading(text, detail = '') {
  let box = elements.ttList.querySelector('.list-loading');
  if (!box) {
    elements.ttList.innerHTML = '<div class="list-note list-loading"><strong></strong><div class="loading-bar"></div><span></span></div>';
    box = elements.ttList.firstChild;
  } else if (text === 'Loading receipts...') return;   // a repeat check; keep the current page and counts
  box.querySelector('strong').textContent = text;
  box.querySelector('span').textContent = detail;
}

function loadStoreList() {
  if (!elements.ttList.querySelector('.order-item')) showListLoading('Loading receipts...');
  chrome.runtime.sendMessage({ action: 'storeList', store: storeCtx.store, tabId: storeCtx.tabId }, res => {
    if (res && res.loading) {   // the list is still being read in the background; check again shortly
      if (!elements.ttList.querySelector('.order-item')) showListLoading(res.progress, res.detail);
      setTimeout(loadStoreList, 1000);
      return;
    }
    if (!res || res.error) {
      elements.ttList.innerHTML = '';
      const note = document.createElement('div');
      note.className = 'list-note';
      note.textContent = 'Could not load receipts: ' + (res ? res.error : 'no response');
      elements.ttList.appendChild(note);
      return;
    }
    storeReceipts = res.receipts;
    renderStoreList();
  });
}

function renderStoreList() {
  elements.ttList.innerHTML = '';
  storeReceipts.forEach(r => {
    const item = document.createElement('div');
    item.className = 'order-item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = r.key;
    box.checked = !r.exported;
    const info = document.createElement('div');
    info.className = 'order-item-info';
    const date = document.createElement('div');
    date.className = 'order-item-date';
    date.textContent = r.date;
    const type = document.createElement('div');
    type.className = 'order-item-type';
    type.textContent = [r.kind, r.store, isFinite(r.total) ? `$${r.total.toFixed(2)}` : ''].filter(Boolean).join(' · ');
    info.append(date, type);
    item.append(box, info);
    if (r.exported) {
      const badge = document.createElement('span');
      badge.className = 'order-item-badge exported';
      badge.textContent = 'Exported';
      item.appendChild(badge);
    }
    item.addEventListener('click', e => { if (e.target !== box) box.checked = !box.checked; updateStoreSelection(); });
    elements.ttList.appendChild(item);
  });
  updateStoreSelection();
}

function selectedStoreKeys() {
  return [...elements.ttList.querySelectorAll('input:checked')].map(c => c.value);
}

function updateStoreSelection() {
  const n = selectedStoreKeys().length;
  const fresh = storeReceipts.filter(r => !r.exported).length;
  elements.ttCount.textContent = `Receipts (${storeReceipts.length}, ${fresh} new)`;
  elements.ttExportBtn.textContent = `Export selected (${n})`;
  elements.ttExportBtn.disabled = n === 0;
  elements.ttMarkBtn.disabled = n === 0;
}
