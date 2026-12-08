/**
 * ReceiptPulse - Kroger receipt recorder (runs in the page's MAIN world at document_start).
 *
 * Kroger's bot protection cuts off receipt requests that its own page code didn't make, so the
 * extension never requests receipt details itself. Instead this script watches the page's own
 * XMLHttpRequests and, when Kroger's page loads a receipt (because the user or the extension
 * opened it), passes a copy of the response to kroger_bridge.js. It changes nothing the page sends.
 */
(() => {
  if (window.__receiptPulseKroger) return;
  window.__receiptPulseKroger = true;

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__rpUrl = String(url);
    return open.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    if (/\/atlas\/v1\/purchase-history\/v2\/details/.test(this.__rpUrl || '')) {
      this.addEventListener('load', () => {
        if (this.status !== 200) return;
        try {
          const keys = JSON.parse(body);   // ["2026-01-15_000_00123_1_000001"]
          const details = JSON.parse(this.responseText).data.purchaseHistoryDetails;
          window.postMessage({ __receiptpulse: 'kroger-detail', keys, details }, location.origin);
        } catch (e) { /* not a receipt response we understand; ignore */ }
      });
    }
    return send.apply(this, arguments);
  };
})();
