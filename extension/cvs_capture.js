/**
 * ReceiptPulse - CVS account ids (runs in the page's MAIN world at document_start on the
 * Purchases page).
 *
 * CVS's receipt requests need the shopper's ExtraCare card number and encrypted member id, which
 * the page gets from its profile service. Instead of calling that service, this script reads them
 * from the page's own receipt-list request and keeps them in page memory, where background.js
 * reads them for its own receipt requests. Nothing is stored or sent anywhere else, and nothing
 * the page sends is changed.
 */
(() => {
  if (window.__receiptPulseCvs) return;
  window.__receiptPulseCvs = true;

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const setHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__rpUrl = String(url);
    return open.apply(this, arguments);
  };

  // The API key is the same for every visitor (it's in CVS's page code); read it so a new key still works
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (/^x-api-key$/i.test(name)) this.__rpKey = value;
    return setHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    if (/\/api\/retail\/orders\/v1\/list/.test(this.__rpUrl || '')) {
      try {
        const o = JSON.parse(body).orders;
        if (o && o.ecCardNo && Array.isArray(o.memberId)) window.__rpCvsIds = { ecCardNo: o.ecCardNo, memberId: o.memberId, apiKey: this.__rpKey };
      } catch (e) { /* not a body we understand; ignore */ }
    }
    return send.apply(this, arguments);
  };
})();
