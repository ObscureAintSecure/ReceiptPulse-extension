/**
 * ReceiptPulse - Content Script
 * Runs on walmart.com/orders pages to extract order data
 */

// DOM Selectors - organized by stability
const SELECTORS = {
  // Order List Page - Stable selectors (using data attributes)
  ORDER_CARD: '[data-testid^="order-"]',
  VIEW_DETAILS_BUTTON: 'button[data-automation-id^="view-order-details-link-"]',
  NEXT_PAGE_BUTTON: 'button[data-automation-id="next-pages-button"]',

  // Order List Page - Less stable (CSS classes, may need updates)
  ORDER_DATE_HEADING: 'h2.w_kV33.w_Sl3f.w_mvVb.f3',
  ORDER_TYPE_CAPTION: '[id^="caption-"]',

  // Order Detail Page - Stable selectors
  ORDER_INFO_CARD: '[data-testid="orderInfoCard"]',
  ITEM_STACK: '[data-testid="itemtile-stack"]',
  PRODUCT_NAME: '[data-testid="productName"]',
  PRODUCT_IMAGE: '[data-testid="productTileImage"]',
  LINE_PRICE: '[data-testid="line-price"]',
  DIGITAL_INVOICE: '[data-testid="digital-invoice"]',
  PAYMENT_METHODS: '[data-testid="payment-methods"]',

  // Order Detail Page - Less stable
  ITEM_QUANTITY: '.bill-item-quantity',
  ORDER_TOTAL: '.bill-order-total-payment h2:last-child',
  PRODUCT_LINK: 'a[link-identifier]'
};

/**
 * Wait for an element to appear in the DOM
 */
async function waitForElement(selector, timeout = 10000) {
  const startTime = Date.now();

  while (Date.now() - startTime < timeout) {
    const element = document.querySelector(selector);
    if (element) return element;
    await new Promise(r => setTimeout(r, 500));
  }

  return null;
}

/**
 * Wait for multiple elements to appear
 */
async function waitForElements(selector, timeout = 10000) {
  const startTime = Date.now();

  while (Date.now() - startTime < timeout) {
    const elements = document.querySelectorAll(selector);
    if (elements.length > 0) return elements;
    await new Promise(r => setTimeout(r, 500));
  }

  return [];
}

/**
 * Extract order summaries from the order list page
 */
function extractOrdersFromList() {
  const orders = [];
  const seenOrderIds = new Set(); // Track order IDs to prevent duplicates

  // Find all View Details buttons directly - this is the most reliable selector
  // Each order has exactly one "View details" button with the order ID
  const viewButtons = document.querySelectorAll(SELECTORS.VIEW_DETAILS_BUTTON);

  viewButtons.forEach((viewButton, index) => {
    try {
      // Extract order ID from data-automation-id="view-order-details-link-ORDERID"
      const automationId = viewButton.getAttribute('data-automation-id');
      const orderId = automationId.replace('view-order-details-link-', '');

      if (!orderId) {
        console.warn(`No order ID found for button ${index}`);
        return;
      }

      // Skip if we've already seen this order ID (prevents duplicates)
      if (seenOrderIds.has(orderId)) {
        return;
      }
      seenOrderIds.add(orderId);

      // Find the parent order card by traversing up the DOM
      // First try to find the main order container with data-testid="order-X"
      let card = viewButton.closest('[data-testid^="order-"]');

      // If not found, try to find a reasonable parent container
      if (!card) {
        card = viewButton.closest('.w_al6g') || viewButton.closest('section') || viewButton.parentElement;
      }

      // Get the order date/status heading
      // Search more broadly - go up to the order card and find any h2 with the date pattern
      let orderDate = '';

      if (card) {
        // First try the specific class selector
        const dateHeading = card.querySelector(SELECTORS.ORDER_DATE_HEADING);
        if (dateHeading) {
          orderDate = dateHeading.textContent.trim();
        }
      }

      // If not found, search for any h2 containing "purchase" or a date pattern
      if (!orderDate && card) {
        const allH2s = card.querySelectorAll('h2');
        for (const h2 of allH2s) {
          const text = h2.textContent.trim();
          // Look for date patterns like "Dec 12, 2025 purchase" or similar
          if (text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}/i) ||
              text.toLowerCase().includes('purchase')) {
            orderDate = text;
            break;
          }
        }
      }

      // If still not found, try searching in the orderGroup container
      if (!orderDate) {
        const orderGroup = viewButton.closest('[data-testid^="orderGroup-"]');
        if (orderGroup) {
          const dateHeading = orderGroup.querySelector(SELECTORS.ORDER_DATE_HEADING);
          if (dateHeading) {
            orderDate = dateHeading.textContent.trim();
          } else {
            // Try any h2 with date pattern
            const allH2s = orderGroup.querySelectorAll('h2');
            for (const h2 of allH2s) {
              const text = h2.textContent.trim();
              if (text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}/i) ||
                  text.toLowerCase().includes('purchase')) {
                orderDate = text;
                break;
              }
            }
          }
        }
      }

      // Get the order type (Store purchase, Delivery, etc.)
      let orderType = '';
      if (card) {
        const typeCaption = card.querySelector(SELECTORS.ORDER_TYPE_CAPTION);
        orderType = typeCaption ? typeCaption.textContent.trim() : '';
      }

      // Also try orderGroup for type
      if (!orderType) {
        const orderGroup = viewButton.closest('[data-testid^="orderGroup-"]');
        if (orderGroup) {
          const typeCaption = orderGroup.querySelector(SELECTORS.ORDER_TYPE_CAPTION);
          orderType = typeCaption ? typeCaption.textContent.trim() : '';
        }
      }

      // Get thumbnail images for preview
      const thumbnails = [];
      const searchContainer = card || viewButton.closest('[data-testid^="orderGroup-"]');
      if (searchContainer) {
        searchContainer.querySelectorAll('img').forEach(img => {
          const src = img.src;
          if (src && !src.includes('icon') && !src.includes('svg')) {
            thumbnails.push(src);
          }
        });
      }

      orders.push({
        orderId,
        orderDate: orderDate || 'Order',
        orderType,
        thumbnails: thumbnails.slice(0, 3), // Max 3 thumbnails
        isInStore: orderId.length >= 20 || orderType.toLowerCase().includes('store')
      });


    } catch (error) {
      console.error(`Error extracting order ${index}:`, error);
    }
  });

  return orders;
}

/**
 * Check if there's a next page button available
 */
function hasNextPage() {
  const nextButton = document.querySelector(SELECTORS.NEXT_PAGE_BUTTON);
  return nextButton && !nextButton.disabled;
}

/**
 * Click the next page button
 */
async function goToNextPage() {
  const nextButton = document.querySelector(SELECTORS.NEXT_PAGE_BUTTON);

  if (!nextButton || nextButton.disabled) {
    return false;
  }

  nextButton.click();

  // Wait for new content to load
  await new Promise(r => setTimeout(r, 2000));

  // Wait for order cards to refresh
  await waitForElement(SELECTORS.ORDER_CARD);

  return true;
}

/**
 * Extract store location from order detail page
 * Returns null if this is an online order (no store location)
 */
function extractStoreLocation() {
  // Look for "Store location" heading - this distinguishes in-store from online orders
  const allText = document.body.innerText;

  // Check if "Store location" exists - if not, this is an online order
  if (!allText.includes('Store location')) {
    return null;
  }


  // Helper function to parse address
  function parseAddress(storeAddress) {
    // Parse address: "123 MAIN ST, SPRINGFIELD, TX 75000"
    const addressMatch = storeAddress.match(/^(.+),\s*([A-Za-z\s]+),\s*([A-Z]{2})\s*(\d{5}(?:-\d{4})?)$/i);
    if (addressMatch) {
      return {
        streetAddress: addressMatch[1].trim(),
        city: addressMatch[2].trim(),
        state: addressMatch[3].trim().toUpperCase(),
        zipCode: addressMatch[4].trim()
      };
    }
    return null;
  }

  // Method 1: Look for h2 with "Store location" and find sibling p with spans
  const allH2s = document.querySelectorAll('h2');
  for (const h2 of allH2s) {
    if (h2.textContent.trim() === 'Store location') {

      // Look for the next sibling p element
      let sibling = h2.nextElementSibling;
      while (sibling) {
        if (sibling.tagName === 'P') {
          const spans = sibling.querySelectorAll('span');

          if (spans.length >= 2) {
            const storeName = spans[0].textContent.trim();
            const storeAddress = spans[1].textContent.trim();

            const parsed = parseAddress(storeAddress);
            if (parsed) {
              return {
                storeName: storeName,
                ...parsed,
                fullAddress: storeAddress
              };
            } else {
              // Return what we have even if address parsing failed
              return {
                storeName: storeName,
                fullAddress: storeAddress,
                streetAddress: '',
                city: '',
                state: '',
                zipCode: ''
              };
            }
          }
          break;
        }
        sibling = sibling.nextElementSibling;
      }

      // Also check parent container for spans
      const parent = h2.closest('div');
      if (parent) {
        const spans = parent.querySelectorAll('span.f5.db.mid-gray');
        if (spans.length >= 2) {
          const storeName = spans[0].textContent.trim();
          const storeAddress = spans[1].textContent.trim();

          const parsed = parseAddress(storeAddress);
          if (parsed) {
            return {
              storeName: storeName,
              ...parsed,
              fullAddress: storeAddress
            };
          }
        }
      }
    }
  }

  // Method 2: Look for any span pairs with store-like content near "Store location"
  const allSpans = document.querySelectorAll('span.f5.db.mid-gray, span.db.mid-gray');
  for (let i = 0; i < allSpans.length - 1; i++) {
    const span1 = allSpans[i];
    const span2 = allSpans[i + 1];

    // Check if span2 looks like an address (contains state abbreviation and zip)
    const text2 = span2.textContent.trim();
    if (/[A-Z]{2}\s*\d{5}/.test(text2)) {
      const storeName = span1.textContent.trim();
      const storeAddress = text2;

      const parsed = parseAddress(storeAddress);
      if (parsed) {
        return {
          storeName: storeName,
          ...parsed,
          fullAddress: storeAddress
        };
      }
    }
  }

  return null;
}

/**
 * Extract detailed information from an order detail page
 */
function extractOrderDetails() {
  const details = {
    orderId: null,
    orderDate: '',
    orderType: '',
    orderTotal: '',
    paymentMethod: '',
    transactionCode: '',
    storeLocation: null,
    items: []
  };

  try {
    // Get order info from the card
    const infoCard = document.querySelector(SELECTORS.ORDER_INFO_CARD);

    if (infoCard) {
      // Order date
      const dateHeading = infoCard.querySelector(SELECTORS.ORDER_DATE_HEADING);
      details.orderDate = dateHeading ? dateHeading.textContent.trim() : '';

      // Order type
      const typeCaption = infoCard.querySelector(SELECTORS.ORDER_TYPE_CAPTION);
      details.orderType = typeCaption ? typeCaption.textContent.trim() : '';
    }

    // The order date heading: "Dec 08, 2026 purchase" (in store) or "Aug 19, 2026 order" (delivery,
    // pickup). Its class print-bill-date has held while Walmart renamed the others (seen 2026-12-08).
    // Delivery orders also carry a status heading ("Delivered Mon, Aug 24, 1:28pm", or with a year once
    // it's older), which is the delivery date, not the order date, so headings ending in "order" or
    // "purchase" win over any other heading with a date.
    const fullDate = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b/i;
    const billDate = document.querySelector('.print-bill-date');
    if (billDate && fullDate.test(billDate.textContent)) details.orderDate = billDate.textContent.trim();
    if (!fullDate.test(details.orderDate)) {
      const headings = [...document.querySelectorAll('h1, h2, h3')].map(h => h.textContent.trim()).filter(t => fullDate.test(t));
      details.orderDate = headings.find(t => /\b(order|purchase)$/i.test(t)) || headings.find(t => !/^delivered\b/i.test(t)) || details.orderDate;
    }

    // Get transaction code (TC#)
    const digitalInvoice = document.querySelector(SELECTORS.DIGITAL_INVOICE);
    if (digitalInvoice) {
      const tcMatch = digitalInvoice.textContent.match(/TC#\s*([\d-]+)/);
      if (tcMatch) {
        details.transactionCode = tcMatch[1];
        // TC# can be used as order ID for in-store purchases
        details.orderId = tcMatch[1].replace(/-/g, '');
      }
    }

    // Try to get order ID from URL if not found
    if (!details.orderId) {
      const urlMatch = window.location.pathname.match(/\/orders\/(\d+)/);
      if (urlMatch) {
        details.orderId = urlMatch[1];
      }
    }

    // Get order total
    const totalElement = document.querySelector(SELECTORS.ORDER_TOTAL);
    if (totalElement) {
      details.orderTotal = totalElement.textContent.trim();
    } else {
      // Alternative: look for "Total" text and nearby price
      const allText = document.body.innerText;
      const totalMatch = allText.match(/Total\s*\$?([\d.,]+)/);
      if (totalMatch) {
        details.orderTotal = '$' + totalMatch[1];
      }
    }

    // Get payment method
    const paymentSection = document.querySelector(SELECTORS.PAYMENT_METHODS);
    if (paymentSection) {
      const paymentText = paymentSection.querySelector('[data-sensitivity="severe"]');
      details.paymentMethod = paymentText ? paymentText.textContent.trim() : '';
    }

    // Get store location (returns null for online orders)
    details.storeLocation = extractStoreLocation();

    // Get all items
    const itemStacks = document.querySelectorAll(SELECTORS.ITEM_STACK);

    itemStacks.forEach((stack, index) => {
      try {
        const item = {
          productName: '',
          productLink: '',
          quantity: 1,
          weight: '',
          price: '',
          imageUrl: ''
        };

        // Product name
        const nameElement = stack.querySelector(SELECTORS.PRODUCT_NAME);
        if (nameElement) {
          item.productName = nameElement.textContent.trim();
        }

        // Product link
        const linkElement = stack.querySelector(SELECTORS.PRODUCT_LINK);
        if (linkElement) {
          item.productLink = linkElement.href;
        }

        // Find the parent row/container that contains both the item stack and quantity/weight/price info
        // The item info is often in a parent flex container
        const itemRow = stack.closest('.flex-m') || stack.closest('[class*="flex"]') || stack.parentElement?.parentElement;
        const searchContainer = itemRow || stack.parentElement || stack;
        const containerText = searchContainer?.textContent || stack.textContent || '';

        // Quantity - look for "Qty X" pattern anywhere in the container
        const qtyMatch = containerText.match(/Qty\s*(\d+)/i);
        if (qtyMatch) {
          item.quantity = parseInt(qtyMatch[1], 10);
        }

        // Weight - look for "Wt X.XX lb" pattern anywhere in the container
        const weightMatch = containerText.match(/Wt\s*([\d.]+)\s*lb/i);
        if (weightMatch) {
          const weightValue = parseFloat(weightMatch[1]);
          item.weight = `${weightValue} lb`;
        }

        // Price - search in multiple locations
        let priceElement = searchContainer?.querySelector(SELECTORS.LINE_PRICE) ||
                          stack.closest('.flex-m')?.querySelector(SELECTORS.LINE_PRICE) ||
                          stack.parentElement?.querySelector(SELECTORS.LINE_PRICE);

        // Also try looking for price in siblings
        if (!priceElement && stack.parentElement) {
          const siblings = stack.parentElement.parentElement?.querySelectorAll(SELECTORS.LINE_PRICE);
          if (siblings && siblings.length > 0) {
            priceElement = siblings[0];
          }
        }

        if (priceElement) {
          item.price = priceElement.textContent.trim();
        }

        // Filter out all $0.00 items - these are duplicates/placeholders Walmart adds
        const priceValue = parseFloat((item.price || '').replace(/[^0-9.]/g, '')) || 0;
        if (priceValue === 0) {
          return; // Skip this item
        }

        // Image URL
        const imgElement = stack.querySelector(SELECTORS.PRODUCT_IMAGE);
        if (imgElement) {
          item.imageUrl = imgElement.src;
        }

        // Only add if we have at least a product name
        if (item.productName) {
          details.items.push(item);
        }

      } catch (error) {
        console.error(`Error extracting item ${index}:`, error);
      }
    });

    // If no items found with itemtile-stack, try alternative approach
    if (details.items.length === 0) {
      const productNames = document.querySelectorAll(SELECTORS.PRODUCT_NAME);
      productNames.forEach(nameEl => {
        const name = nameEl.textContent.trim();
        if (name) {
          details.items.push({
            productName: name,
            productLink: '',
            quantity: 1,
            price: '',
            imageUrl: ''
          });
        }
      });
    }

  } catch (error) {
    console.error('Error extracting order details:', error);
  }

  return details;
}

/**
 * Message handler for communication with background script
 */
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

  switch (request.action) {
    case 'collectOrders':
      handleCollectOrders(sendResponse);
      return true;

    case 'goToNextPage':
      handleGoToNextPage(sendResponse);
      return true;

    case 'getOrderDetails':
      handleGetOrderDetails(sendResponse);
      return true;

    default:
      sendResponse({ error: 'Unknown action' });
      return false;
  }
});

/**
 * Handle order collection request
 */
async function handleCollectOrders(sendResponse) {
  try {
    // Wait for order cards to be present
    await waitForElement(SELECTORS.ORDER_CARD, 15000);

    // Small delay for dynamic content
    await new Promise(r => setTimeout(r, 1000));

    const orders = extractOrdersFromList();
    const hasMore = hasNextPage();

    sendResponse({
      orders,
      hasNextPage: hasMore,
      pageUrl: window.location.href
    });
  } catch (error) {
    console.error('Error in handleCollectOrders:', error);
    sendResponse({ orders: [], hasNextPage: false, error: error.message });
  }
}

/**
 * Handle next page navigation request
 */
async function handleGoToNextPage(sendResponse) {
  try {
    const success = await goToNextPage();
    sendResponse({ success });
  } catch (error) {
    console.error('Error in handleGoToNextPage:', error);
    sendResponse({ success: false, error: error.message });
  }
}

/**
 * Handle order details extraction request
 */
async function handleGetOrderDetails(sendResponse) {
  try {
    // Wait for the order info card to load
    await waitForElement(SELECTORS.ORDER_INFO_CARD, 15000);

    // Additional wait for dynamic content
    await new Promise(r => setTimeout(r, 2000));

    const details = extractOrderDetails();
    sendResponse(details);
  } catch (error) {
    console.error('Error in handleGetOrderDetails:', error);
    sendResponse({ error: error.message });
  }
}
