/**
 * ReceiptPulse - Excel export helpers shared by the popup (Walmart) and the
 * background service worker (Tom Thumb / Kroger). No DOM use here.
 */

/**
 * Parse a date string like "Dec 12, 2025 purchase" into MM/DD/YYYY format
 */
function parseOrderDate(dateStr) {
  if (!dateStr) return '';

  // Month name to number mapping
  const months = {
    'jan': '01', 'feb': '02', 'mar': '03', 'apr': '04',
    'may': '05', 'jun': '06', 'jul': '07', 'aug': '08',
    'sep': '09', 'oct': '10', 'nov': '11', 'dec': '12'
  };

  // Try to match patterns like "Dec 12, 2025" or "December 12, 2025"
  const match = dateStr.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s*(\d{4})/i);

  if (match) {
    const monthName = match[1].toLowerCase().substring(0, 3);
    const month = months[monthName];
    const day = match[2].padStart(2, '0');
    const year = match[3];
    return `${month}/${day}/${year}`;
  }

  // No year, like Walmart's recent delivery status "Delivered Thu, Jul 2, 10:58am" (only used when the
  // order page had no order date): the most recent past date with that month and day. Without this the
  // row kept the raw text, and the viewer drops rows whose date it can't read.
  const noYear = dateStr.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})\b(?!,?\s*\d{4})/i);
  if (noYear) {
    const m = +months[noYear[1].toLowerCase().substring(0, 3)], d = +noYear[2], now = new Date();
    let y = now.getFullYear();
    if (new Date(y, m - 1, d) > now) y--;
    return `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y}`;
  }

  // If no match, return original string
  return dateStr;
}

/**
 * Size of a multipack whose name gives the size of one container: "12 fl oz, 12 Pack Cans" is 12 x 12 fl oz.
 * Names like "15 oz, 8 Count" (a total) and "4.5 oz 4 Pack" (each) look the same, so this only answers when
 * the wording settles it, and returns null otherwise.
 */
function extractMultipackSize(productName) {
  const name = productName.replace(/[\u200b\u00a0]|&nbsp;/g, ' ');
  // One size, one count. Two different counts ("30 Count, 2 Pack") don't say which one to multiply by.
  const sizeMatch = name.match(/(?<![\d.]|\d\/)(\d*\.?\d+)\s*(fl\.?\s*oz|fluid\s*ounces?|oz|ounces?)\b\.?/i);
  const counts = new Set([
    ...name.matchAll(/(?<![\d.-])(\d+)[\s-]*(?:pk|packs?|ct|count|bottles|cans|tubes)\b(?!\s*per\b)/gi),
    ...name.matchAll(/\bpack of (\d+)\b/gi),
  ].map(m => parseInt(m[1], 10)));
  if (!sizeMatch || counts.size !== 1) return null;

  const [sizeText, number, unitText] = sizeMatch;
  const each = parseFloat(number), count = [...counts][0];
  const unit = /^fl/i.test(unitText) ? 'fl oz' : 'oz';
  // Above about a liter the size is more likely the whole pack
  if (!(count > 1) || !(each > 0 && each <= 34)) return null;

  const after = name.slice(sizeMatch.index + sizeText.length);
  const perContainer =
    // "4.23oz X 4 Count"
    /^\s*x\s*\d+\s*(?:pk|pack|ct|count)\b/i.test(after) ||
    // "2 ct / 8 oz each", "0.5 Ounces Each Tube, 4 Tubes"
    (/^\s*each\b/i.test(after) && (/\/\s*$/.test(name.slice(0, sizeMatch.index)) || /^\s*each tube, \d+ tubes\b/i.test(after))) ||
    // "5.3 oz Cups, 4 Count", "12 oz Aluminum Can (2 Pack)". Not empty cups, where the size is what they hold.
    (/^\s*(?:[a-z]+\s+)?(?:cans?|bottles|cups|cartons|pouches|bags|packets)\b/i.test(after) && !/\b(?:paper|plastic|foam|disposable)\s+cups\b/i.test(name)) ||
    // "11 oz, 4 pack Cans"
    /\d[\s-]*(?:pk|pack|ct|count)\s+cans\b/i.test(after) ||
    // Drinks: "Cola Bottles, 16.9 fl oz, 6 Pack", "24 bottles / 16.9 fl oz". 16.9 fl oz is one half-liter bottle.
    (unit === 'fl oz' && (/\b(?:cans|bottles)\b/i.test(name) || each === 16.9));
  return perContainer ? { size: `${count} x ${each} ${unit}`, value: count * each, unit } : null;
}

/**
 * Kroger ends names with "8 ct / 1.3 oz", where the size is one bar, or "8 ct / 16 oz", where it is the whole pack.
 * Each entry is a kind of product and the lightest one piece can plausibly be. If sharing the size out over the
 * count gives less than that, the size must be for one piece. Kinds not listed are left as they are: drink mix
 * packets, tea bags, seasoning, gum and candy really are that light.
 */
const LIGHTEST_PIECE = [
  { kind: /\b(?:beer|ale|lager|ipa|stout|cider|seltzer|soda|cola|water|juice|lemonade|iced tea|iced coffee|energy drink|sports drink)\b/i,
    not: /\b(?:creamer|enhancer|concentrate|mix|pops?|bars?)\b/i, min: 4, unit: 'fl oz' },
  { kind: /\bgreek yogurt\b|\byogurt\b.*\bcups?\b|\bgreek\b.*\byogurt\b/i, not: /\b(?:bars?|covered|coated|tubes?|bites)\b/i, min: 2 },
  { kind: /\b(?:frozen dairy dessert|ice cream) (?:bars|sandwiches|cones)\b/i, not: /\bmini/i, min: 0.9 },
  { kind: /\b(?:cereal|granola|protein|treat|wafer|snack|nut) bars\b/i, not: /\b(?:mini|candy)/i, min: 0.5, unit: 'oz' },
  { kind: /\b(?:burgers|patties)\b/i, not: /\b(?:sausage|mini|sliders?)\b/i, min: 1.2, unit: 'oz' },
  { kind: /\bhoagie rolls\b/i, min: 1, unit: 'oz' },
  { kind: /\b(?:biscuits?|(?:crescent|cinnamon|caramel|orange|dinner) rolls)\b/i, not: /\b(?:dog|tea|cookies?)\b/i, min: 0.3, unit: 'oz' },
  { kind: /\bwaffles\b/i, not: /\bmini/i, min: 0.25, unit: 'oz' },
  { kind: /\bpizza rolls\b|\bfrozen snacks\b/i, min: 0.2, unit: 'oz' },
  { kind: /\b(?:tuna|ramen)\b/i, min: 2, unit: 'oz' },
  { kind: /\bstring cheese\b/i, min: 0.5, unit: 'oz' },
  { kind: /\bsandwich crackers\b/i, min: 0.5, unit: 'oz' },
  { kind: /\b(?:creme|oatmeal) pies\b/i, not: /\bmini/i, min: 0.6, unit: 'oz' },
  { kind: /\b(?:popcorn|chips|crisps|pretzels)\b.*\b(?:multipack|variety pack)\b/i, min: 0.3, unit: 'oz' },
  { kind: /\bfruit (?:flavored )?snacks\b/i, min: 0.3, unit: 'oz' },
  { kind: /\bto go\b.*\b(?:spread|peanut butter|hummus)\b/i, min: 0.5, unit: 'oz' },
  { kind: /\bgravy mix\b/i, min: 0.4, unit: 'oz' },
  { kind: /\byeast\b/i, min: 0.15, unit: 'oz' },
];

function extractPieceSize(productName) {
  const m = productName.match(/^(.*?),?\s*\b(\d+)\s*(?:ct|pk)\s+\/\s+(\d*\.?\d+)\s*(fl oz|oz)\.?\s*$/i);
  if (!m) return null;
  const name = m[1], count = parseInt(m[2], 10), each = parseFloat(m[3]), unit = m[4].toLowerCase();
  if (!(count > 1) || !(each > 0 && each <= 34)) return null;
  // A different size earlier in the name ("Biscuits, 16.3 oz, 8 ct / 2.04 oz") is the whole pack; that one is used
  const earlier = name.match(/(\d*\.?\d+)\s*(?:fl\.?\s*)?oz\b/i);
  if (earlier && parseFloat(earlier[1]) !== each) return null;
  const type = LIGHTEST_PIECE.find(t => (!t.unit || t.unit === unit) && t.kind.test(name) && !(t.not && t.not.test(name)));
  return type && each / count < type.min ? { size: `${count} x ${each} ${unit}`, value: count * each, unit } : null;
}

/**
 * Write fractions in front of a unit as decimals: "9 3/8 oz" is 9.375 oz and "1/2 gal" is 0.5 gal. The size
 * patterns below only know decimals, so they read those as 8 oz and 2 gal. Only halves, thirds, quarters,
 * eighths and sixteenths in lowest terms count: "4/30 fl oz" is a pack of four, and "93/7" is lean and fat.
 */
function fractionsToDecimals(productName) {
  const chars = { '\u00bd': '1/2', '\u2153': '1/3', '\u2154': '2/3', '\u00bc': '1/4', '\u00be': '3/4',
    '\u215b': '1/8', '\u215c': '3/8', '\u215d': '5/8', '\u215e': '7/8' };
  return productName
    .replace(/[\u00bd\u2153\u2154\u00bc\u00be\u215b-\u215e]/g, c => ` ${chars[c]}`)
    .replace(/(?<![\d.\/])(?:(\d+)(?:\s+|\s?-\s?))?(\d{1,2})\s?[\/\u2044]\s?(2|3|4|8|16)(?=[\s-]*(?:gal|fl\.?\s*oz|fluid|oz|ounce|lb|pound)[a-z]*\b)/gi,
      (text, whole, top, bottom) => {
        const lowest = +top < +bottom && (bottom === '3' || top % 2 === 1);
        return lowest ? String(Math.round((+(whole || 0) + top / bottom) * 10000) / 10000) : text;
      });
}

/**
 * Extract size/quantity information from product name
 * Returns an object with { size: string, value: number, unit: string } or null if not found
 */
function extractSizeFromProductName(productName) {
  if (!productName) return null;
  productName = fractionsToDecimals(productName);

  // Patterns to match various size formats in product names
  // Order matters - more specific patterns first

  // Eggs pattern - look for egg count (e.g., "12 Large Eggs", "18 ct Eggs", "Eggs, 12 Count")
  const eggMatch = productName.match(/\b(\d+)\s*(?:ct|count|pack|pk)?\s*(?:large|medium|small|extra large|xl|jumbo)?\s*eggs?\b/i) ||
                   productName.match(/eggs?[,\s]+(\d+)\s*(?:ct|count)?\b/i) ||
                   productName.match(/(\d+)\s*(?:ct|count)\s*eggs?\b/i);
  if (eggMatch && productName.toLowerCase().includes('egg')) {
    const count = parseInt(eggMatch[1], 10);
    if (count > 0) {
      return { size: `${count} ct`, value: count, unit: 'egg' };
    }
  }

  // Multipacks where the name says the size is per bottle, can or cup
  const multipack = extractMultipackSize(productName);
  if (multipack) return multipack;

  // Multipacks where the size can only be one piece, going by the kind of product
  const pieces = extractPieceSize(productName);
  if (pieces) return pieces;

  // Packs and a total count: "4pk/496ct" is 496 in all, not 4
  const packCountMatch = productName.match(/\b\d+\s*(?:pk|pack)\s*\/\s*(\d+)\s*(?:ct|count)\b/i);
  if (packCountMatch) {
    const value = parseInt(packCountMatch[1], 10);
    if (value > 0) {
      return { size: `${value} ct`, value: value, unit: 'ct' };
    }
  }

  // Pounds and ounces together: "20oz (1lb 4oz)" is 1.25 lb, not 1 lb
  const lbOzMatch = productName.match(/\b(\d+)\s*(?:lbs?|pounds?)\.?\s*(\d*\.?\d+)\s*(?:oz|ounces?)\b/i);
  if (lbOzMatch) {
    const oz = parseFloat(lbOzMatch[2]);
    const value = parseInt(lbOzMatch[1], 10) + oz / 16;
    if (value > 0 && oz < 16) {
      return { size: `${Math.round(value * 1000) / 1000} lb`, value: value, unit: 'lb' };
    }
  }

  // Numbers may start with a dot (".7 oz"); "\d+\.?\d*" read those as 7 oz, so unit prices came out 10x low.
  // Gallon pattern (e.g., "1 gallon", "0.5 gallon")
  const gallonMatch = productName.match(/(\d*\.?\d+)\s*gal(?:lon)?s?\b/i);
  if (gallonMatch) {
    const value = parseFloat(gallonMatch[1]);
    if (value > 0) {
      return { size: `${value} gal`, value: value, unit: 'gal' };
    }
  }

  // Fluid ounce pattern (e.g., "96 fl oz", "64 fluid ounce")
  const flOzMatch = productName.match(/(\d*\.?\d+)\s*(?:fl\.?\s*oz|fluid\s*(?:oz|ounces?))\b/i);
  if (flOzMatch) {
    const value = parseFloat(flOzMatch[1]);
    if (value > 0) {
      return { size: `${value} fl oz`, value: value, unit: 'fl oz' };
    }
  }

  // Pound pattern (e.g., "13.5 lb", "2.25 lbs", "5 pound")
  const lbMatch = productName.match(/(\d*\.?\d+)\s*(?:lb|lbs|pound)s?\b/i);
  if (lbMatch) {
    const value = parseFloat(lbMatch[1]);
    if (value > 0) {
      return { size: `${value} lb`, value: value, unit: 'lb' };
    }
  }

  // Ounce/weight pattern (e.g., "12 oz", "7.75 ounce", "28oz")
  const ozMatch = productName.match(/(\d*\.?\d+)\s*(?:oz|ounces?)\b/i);
  if (ozMatch) {
    const value = parseFloat(ozMatch[1]);
    if (value > 0) {
      return { size: `${value} oz`, value: value, unit: 'oz' };
    }
  }

  // Pack/count pattern (e.g., "12pk", "12 pack", "100 count", "24ct")
  const packMatch = productName.match(/(\d+)\s*(?:pk|pack|ct|count)\b/i);
  if (packMatch) {
    const value = parseInt(packMatch[1], 10);
    if (value > 0) {
      return { size: `${value} ct`, value: value, unit: 'ct' };
    }
  }

  // Sheets pattern (e.g., "8 sheets", "100 sheet")
  const sheetsMatch = productName.match(/(\d+)\s*sheets?\b/i);
  if (sheetsMatch) {
    const value = parseInt(sheetsMatch[1], 10);
    if (value > 0) {
      return { size: `${value} sheets`, value: value, unit: 'sheet' };
    }
  }

  // "Half Gallon" with no number anywhere ("Apple Cider, Half Gallon")
  if (/\bhalf[\s-]gal(?:lon)?\b/i.test(productName)) {
    return { size: '0.5 gal', value: 0.5, unit: 'gal' };
  }

  return null;
}

/**
 * Unit price from the weight on the receipt, or else the size in the product name
 * Returns an object with { value: number, unit: string, size: string }
 */
function unitPriceFromSize(price, quantity, weight, productName) {
  // Parse the price value
  const priceValue = parseFloat((price || '').replace(/[^0-9.]/g, '')) || 0;

  if (priceValue === 0) {
    return { value: 0, unit: '', size: '' };
  }

  // First, check if weight was captured from the receipt (e.g., "Wt 2.57 lb" for produce)
  if (weight) {
    const lbMatch = weight.match(/([\d.]+)\s*lb/i);
    const ozMatch = weight.match(/([\d.]+)\s*oz/i);
    const galMatch = weight.match(/([\d.]+)\s*gal/i);  // fuel receipts (Tom Thumb, Kroger)

    if (galMatch && parseFloat(galMatch[1]) > 0) {
      return { value: priceValue / parseFloat(galMatch[1]), unit: 'gal', size: weight };
    } else if (lbMatch) {
      const weightValue = parseFloat(lbMatch[1]);
      if (weightValue > 0) {
        const unitPrice = priceValue / weightValue;
        return { value: unitPrice, unit: 'lb', size: weight };
      }
    } else if (ozMatch) {
      const weightValue = parseFloat(ozMatch[1]);
      if (weightValue > 0) {
        const unitPrice = priceValue / weightValue;
        return { value: unitPrice, unit: 'oz', size: weight };
      }
    }
  }

  // Next, try to extract size info from product name
  const sizeInfo = extractSizeFromProductName(productName);
  if (sizeInfo && sizeInfo.value > 0) {
    // The price is the line total, so 2 x "Milk, 1 Gallon" covers 2 gallons. Only whole-number
    // quantities count as package counts (a fractional quantity is a weight, handled above).
    const q = Number(quantity);
    const packs = Number.isInteger(q) && q > 1 ? q : 1;
    const unitPrice = priceValue / (sizeInfo.value * packs);
    return { value: unitPrice, unit: sizeInfo.unit, size: sizeInfo.size };
  }

  // For items with quantity > 1 (bought multiple of same item)
  if (quantity && quantity > 1) {
    const unitPrice = priceValue / quantity;
    return { value: unitPrice, unit: 'ea', size: '' };
  }

  // Single item or quantity = 1, unit price is same as price
  return { value: priceValue, unit: 'ea', size: '' };
}

// "2 Gallon Blue Pail" is an empty pail. "Ice Cream Pail, 1 gal" is a gallon of ice cream.
const EMPTY_PAIL = /gal(?:lons?)?\s+(?:(?:black|white|red|blue|green|yellow|orange|pink|purple|gray|grey|clear|plastic|metal|steel|galvanized|empty|utility|cleaning|mop)\s+)*(?:pail|bucket)s?\b/;
const PAIL_CONTENTS = /\b(?:ice cream|sherbet|pickles?|icing|frosting|syrup|honey|sauce|oil|paint|stain|sealer|cleaner|detergent|soap|chlorine)\b/;

/**
 * Unit price for sizes that aren't the amount bought. The first size in a name can be what a bag or tumbler holds, what
 * a hook carries, or the most a tray of meat may weigh. Returns { value, unit, size } to use instead: per bag, bowl, cup or
 * sheet when the name has the count, otherwise the price of one package. Returns null when the unit is fine.
 * receiptpulse.com applies the same rules to shared prices (betterUnit), so change both together.
 */
function unitWhenSizeIsNotAmount(price, quantity, productName, read) {
  const n = String(productName || '').toLowerCase().replace(/\u2019/g, "'");
  const q = quantity == null || quantity === '' ? 1 : Number(quantity);
  // A fractional quantity was weighed at the store, and that weight is what was bought
  if (!(price > 0) || !(read.value > 0) || !Number.isInteger(q)) return null;
  const packs = q > 1 ? q : 1;

  const per = (unit, amount) => ({
    value: price / packs / amount,
    unit,
    size: unit === 'ea' ? '' : `${amount} ${unit}${/^(?:sheet|bag|bowl|cup)$/.test(unit) && amount > 1 ? 's' : ''}`,
  });
  const each = () => per('ea', 1);
  // Whether the unit price was made with this size
  const wasRead = size => [price, price / packs].some(p => Math.abs(p / read.value - size) < size * 0.01);
  const num = re => { const m = n.match(re); return m ? +m[1] : null; };
  const count = num(/(\d+)\s*-?\s*(?:ct|count|pk|pack|bags|bowls|cups)\b/);

  // Rolls: the sheets of all rolls, not of one
  if (read.unit === 'sheet') {
    if (/stapler/.test(n)) return each();
    const rolls = num(/(\d+)\s+(?:\w+\s+){0,2}rolls\b/), perRoll = num(/(\d+)\s*sheets per roll/);
    return rolls > 1 && perRoll ? per('sheet', rolls * perRoll) : null;
  }

  // Toy and candy eggs
  if (read.unit === 'egg') {
    if (/plastic/.test(n)) return count ? per('ct', count) : each();
    const oz = num(/(\d*\.?\d+)\s*oz\b/);
    return oz && /cand|chocolate/.test(n) ? per('oz', oz) : null;
  }

  if (!['gal', 'fl oz', 'oz', 'lb'].includes(read.unit)) return null;

  // "Assembled weight .3 lbs" is the item with its packaging. "Net weight 12 oz" is what's inside.
  if (/\bassembled weight \.?\d/.test(n)) {
    const flOz = num(/(\d*\.?\d+)\s*fl/);
    return flOz ? per('fl oz', flOz) : each();
  }

  // Under one ounce with a count: "Bars .5 oz, 12 Count" is 12 bars, and "5-.67 fl oz" is 5 refills
  const small = n.match(/(?:^|[^\d.])(?:(\d+)-)?(\.\d+)\s*(?:fl\.?\s*oz|oz)\b/);
  if (small && wasRead(+small[2])) {
    const pieces = +small[1] || count || 1;
    return pieces > 1 ? per(read.unit, +(pieces * small[2]).toFixed(4)) : null;
  }

  if (read.unit === 'gal' && /\bbags?\b/.test(n)) return count ? per('bag', count) : each();

  // Paper: 20 lb is its weight class
  if (/\breams?\b|\b(?:copy|color|printer|bright) paper\b/.test(n)) {
    const sheets = num(/(\d+)\s*sheets/);
    return sheets ? per('sheet', sheets) : each();
  }

  // Empty bowls and cups, not cups of food
  if (/\b(?:disposable|paper|plastic|foam|ultra strong)\b/.test(n) && /\b(?:bowls|cups)\b/.test(n) && count
      && !/applesauce|yogurt|pudding|gelatin|fruit|soup|noodle/.test(n)) {
    return per(/\bbowls\b/.test(n) ? 'bowl' : 'cup', count);
  }

  // "1.0 - 1.8 lb" is what the package may weigh. The receipt doesn't say what it did weigh.
  const most = read.unit === 'lb' ? num(/\d\s*-\s*(\d*\.?\d+)\s*lbs?\b/) : null;
  if (most && wasRead(most)) return each();

  // "Holds 5 lb" and "up to 220 lb" aren't its weight
  if (/\b(?:holds?|supports?|up to)\s(?:[\d&. ]|to )*\d+\s*(?:lbs?|pounds?|oz|gal)/.test(n) || /\bcapacity\b/.test(n)) return each();

  // Things that hold something, and things with a weight that aren't sold by it
  if (/\b(?:tumblers?|sippy cups?|sip bottle|trash cans?|(?:stacking|storage) bins?|urinals?|travel (?:tubes?|jars?)|(?:storage|snack|bento) containers?|blenders?|dumbbells?|kettlebells?|scooters?|life jackets?|food scale|(?:flood|projection) light)\b/.test(n)
      || (/\bwater bottle\b/.test(n) && /\b(?:stainless|straw|lid|insulated|reusable)\b/.test(n))
      || (read.unit === 'gal' && EMPTY_PAIL.test(n) && !PAIL_CONTENTS.test(n))
      || /\b(?:plastic|empty|wide mouth)\b.*\bspray bottle\b/.test(n)) {
    return count > 1 ? per('ct', count) : each();
  }
  return null;
}

/**
 * Calculate unit price based on price, quantity, weight, and product name
 * Returns an object with { value: number, unit: string, size: string }
 */
function calculateUnitPrice(price, quantity, weight, productName) {
  const read = unitPriceFromSize(price, quantity, weight, productName);
  const priceValue = parseFloat((price || '').replace(/[^0-9.]/g, '')) || 0;
  return unitWhenSizeIsNotAmount(priceValue, quantity, productName, read) || read;
}

// Store time zone by state, for receipts that give the time in UTC. States split across two zones
// use the zone most of their people live in, so a store in the other part can land an hour off.
const STATE_TZ = Object.fromEntries([
  ['America/New_York', 'CT DE DC FL GA IN KY ME MD MA MI NH NJ NY NC OH PA RI SC VT VA WV'],
  ['America/Chicago', 'AL AR IL IA KS LA MN MS MO NE ND OK SD TN TX WI'],
  ['America/Denver', 'CO ID MT NM UT WY'], ['America/Phoenix', 'AZ'],
  ['America/Los_Angeles', 'CA NV OR WA'], ['America/Anchorage', 'AK'], ['Pacific/Honolulu', 'HI'],
].flatMap(([tz, states]) => states.split(' ').map(s => [s, tz])));

/**
 * Morning (before 12:00), Afternoon (12:00-16:59) or Evening, in the store's local time. Exact times
 * never go into the file. when: an ISO time. utc: true when a time without a zone is UTC (Kroger, CVS);
 * otherwise a time without a zone is read as the store's own clock. Returns '' when it can't tell.
 */
function partOfDay(when, state, utc) {
  let s = String(when || '').trim();
  if (!/T\d{2}:\d{2}/.test(s)) return '';
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(s);
  let hour;
  if (zoned || utc) {
    const tz = STATE_TZ[String(state || '').toUpperCase()];
    const d = new Date(zoned ? s : s + 'Z');
    if (!tz || isNaN(d)) return '';
    hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(d));
  } else {
    hour = Number(s.match(/T(\d{2}):/)[1]);
  }
  return hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
}

// Money rounded to cents, or '' when the store doesn't give it
const cents = v => (v === '' || v == null || !Number.isFinite(Number(v)) ? '' : Math.round(Number(v) * 100) / 100);

/**
 * Build the single-sheet purchase history workbook. Returns the .xlsx bytes.
 * Optional per order: partOfDay, storeNo. Optional per item: regularPrice, discount (line totals), upc.
 */
async function buildCombinedWorkbook(orders) {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Purchase History');

  // Define columns
  worksheet.columns = [
    { header: 'Order Date', key: 'orderDate', width: 12 },
    { header: 'Order ID', key: 'orderId', width: 25 },
    { header: 'Product Name', key: 'productName', width: 50 },
    { header: 'Quantity', key: 'quantity', width: 10 },
    { header: 'Size', key: 'size', width: 12 },
    { header: 'Price', key: 'price', width: 12 },
    { header: 'Unit Price', key: 'unitPrice', width: 12 },
    { header: 'Unit Measure', key: 'unitMeasure', width: 12 },
    { header: 'Product Link', key: 'productLink', width: 40 },
    { header: 'Store Location', key: 'storeLocation', width: 25 },
    { header: 'City', key: 'city', width: 15 },
    { header: 'State', key: 'state', width: 8 },
    { header: 'Order Total', key: 'orderTotal', width: 12 },
    // Blank when a store doesn't provide them. Price stays the paid price.
    { header: 'Part of Day', key: 'partOfDay', width: 11 },
    { header: 'Store Number', key: 'storeNo', width: 12 },
    { header: 'Regular Price', key: 'regularPrice', width: 12 },
    { header: 'Discount', key: 'discount', width: 10 },
    { header: 'UPC', key: 'upc', width: 15 }
  ];

  // Style header row with ReceiptPulse purple
  worksheet.getRow(1).font = { bold: true };
  worksheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF667EEA' }
  };
  worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

  // Add data rows
  orders.forEach(order => {
    // Parse the date once for this order
    const formattedDate = parseOrderDate(order.orderDate);

    // Get store location info
    const storeLocation = order.storeLocation;
    const storeName = storeLocation ? storeLocation.storeName : '';
    const city = storeLocation ? storeLocation.city : '';
    const state = storeLocation ? storeLocation.state : '';
    // Order total as charged (e.g. "$132.75"), used to match the order to a bank transaction
    const orderTotal = order.orderTotal ? parseFloat(String(order.orderTotal).replace(/[^0-9.]/g, '')) || '' : '';

    if (order.items && order.items.length > 0) {
      order.items.forEach((item) => {
        // Calculate unit price (pass product name for size extraction)
        const unitPriceInfo = calculateUnitPrice(item.price, item.quantity, item.weight, item.productName);

        // Repeat order info for every item row
        worksheet.addRow({
          orderDate: formattedDate,
          orderId: order.orderId,
          storeLocation: storeName,
          city: city,
          state: state,
          orderTotal: orderTotal,
          productName: item.productName,
          quantity: item.quantity,
          size: unitPriceInfo.size || item.weight || '',
          price: item.price,
          unitPrice: unitPriceInfo.value > 0 ? unitPriceInfo.value : '',
          unitMeasure: unitPriceInfo.unit || '',
          productLink: item.productLink ? {
            text: 'View Product',
            hyperlink: item.productLink
          } : '',
          partOfDay: order.partOfDay || '',
          storeNo: order.storeNo || '',
          regularPrice: cents(item.regularPrice),
          discount: cents(item.discount),
          upc: item.upc ? String(item.upc) : ''
        });
      });
    } else {
      // Order with no items (shouldn't happen but handle gracefully)
      worksheet.addRow({
        orderDate: formattedDate,
        orderId: order.orderId,
        storeLocation: storeName,
        city: city,
        state: state,
        orderTotal: orderTotal,
        productName: 'No items found',
        quantity: '',
        size: '',
        price: '',
        unitPrice: '',
        unitMeasure: '',
        productLink: ''
      });
    }
  });

  // Apply number format to price columns
  worksheet.getColumn('price').numFmt = '$#,##0.00';
  worksheet.getColumn('unitPrice').numFmt = '$#,##0.00';
  worksheet.getColumn('orderTotal').numFmt = '$#,##0.00';
  worksheet.getColumn('regularPrice').numFmt = '$#,##0.00';
  worksheet.getColumn('discount').numFmt = '$#,##0.00';

  return workbook.xlsx.writeBuffer();
}
