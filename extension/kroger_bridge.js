/**
 * ReceiptPulse - passes receipts recorded by kroger_capture.js (page MAIN world, no extension
 * APIs) to the background service worker.
 */
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const msg = e.data;
  if (!msg || msg.__receiptpulse !== 'kroger-detail' || !Array.isArray(msg.keys) || !Array.isArray(msg.details)) return;
  chrome.runtime.sendMessage({ action: 'krogerCaptured', keys: msg.keys, details: msg.details });
});
