import fs from 'node:fs';

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const STATE_FILE = 'state.json';

if (!WEBHOOK_URL) {
  console.error('Missing DISCORD_WEBHOOK_URL secret.');
  process.exit(1);
}

let state = { vmInStock: [], mflInStock: [] };
try {
  if (fs.existsSync(STATE_FILE)) {
    state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  }
} catch {}

const prevVmSet = new Set(state.vmInStock || []);
const prevMflSet = new Set(state.mflInStock || []);
const currVmSet = new Set();
const currMflSet = new Set();

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9'
};

async function fetchText(url, label = url) {
  try {
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) {
      console.log(`[HTTP ${res.status}] ${label}`);
      return null;
    }
    return await res.text();
  } catch (err) {
    console.log(`[FETCH ERROR] ${label}: ${err.message}`);
    return null;
  }
}

async function sendDiscord(store, category, title, id, price, url, note, color) {
  const payload = {
    username: 'Qatar TCG & PS5 Cloud Bot',
    content: `@everyone 🚨 **[${store}] ${title}** (${price})`,
    embeds: [{
      title,
      url,
      color,
      fields: [
        { name: 'Store', value: store, inline: true },
        { name: 'Category', value: category, inline: true },
        { name: 'Price', value: price, inline: true },
        { name: 'ID / SKU', value: id, inline: true },
        { name: 'Status', value: note, inline: true },
        { name: 'Direct Link', value: url, inline: false }
      ],
      timestamp: new Date().toISOString()
    }]
  };

  await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

// ================= 1. VIRGIN MEGASTORE QA =================
const VM_ENDPOINTS = [
  {
    category: 'POKEMON',
    label: 'VM Pokemon Category',
    url: 'https://www.virginmegastore.qa/en/selection/general-merchandise/pokemon-merchandise/pokemon-tcg/c/n9992162?q=%3Acreationtime-desc&pageSize=60'
  },
  {
    category: 'POKEMON',
    label: 'VM Pokemon Search',
    url: 'https://www.virginmegastore.qa/en/search?q=Pokemon+TCG%3Acreationtime-desc&pageSize=60'
  },
  {
    category: 'PS_CONSOLE',
    label: 'VM PS Consoles',
    url: 'https://www.virginmegastore.qa/en/gaming/playstation-hardware-accessories/playstation-consoles/c/n050102?q=%3Acreationtime-desc&pageSize=40'
  }
];

const NON_TCG_REGEX = /\b(plush|mug|bottle|backpack|bag|t-shirt|shirt|hoodie|cap|hat|keychain|keyring|notebook|pencil|lamp|light|figurine|funko|puzzle|monopoly|uno|wall\s*art|poster\s*frame|socks|slippers|towel|lunch\s*box)\b/i;
const NON_CONSOLE_REGEX = /\b(controller|dualsense|cover|faceplate|headset|earbuds|pulse|charging\s*station|stand|remote|camera|top[\s-]*up|wallet|digital\s*code|psn|pegi|standard\s*edition|deluxe\s*edition|lenticular|game|vr2|portal)\b/i;

function isValidVmItem(category, title) {
  if (category === 'PS_CONSOLE') {
    return /(playstation|ps5|ps4)/i.test(title) && /console/i.test(title) && !NON_CONSOLE_REGEX.test(title);
  }
  if (!/(pokemon|pokémon)/i.test(title) || NON_TCG_REGEX.test(title)) return false;
  return /(tcg|booster|elite\s*trainer|etb|bundle|tin|blister|box|collection|upc|spc|deck|portfolio|binder|sticker|mini\s*tin|pok[eé]\s*ball|chest|calendar)/i.test(title);
}

function isVmHtmlInStock(html) {
  if (html.includes('schema.org/OutOfStock') || html.includes('outOfStock--red')) return false;
  return html.includes('schema.org/InStock') || /addToCart__button(?![^"]*outOfStock)/i.test(html);
}

async function checkVirginMegastore() {
  const candidates = new Map();

  for (const ep of VM_ENDPOINTS) {
    const html = await fetchText(ep.url, ep.label);
    if (!html) continue;

    // Match all /p/SKU links, capturing attributes (title/alt) as well as inner text
    const linkRegex = /<a([^>]+href=["']([^"']*\/p\/(\d{5,8})[^"']*)["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRegex.exec(html)) !== null) {
      const attrs = m[1];
      const sku = m[3];
      const titleAttr = (attrs.match(/\btitle=["']([^"']+)["']/i) || [])[1] || '';
      const altAttr = (m[4].match(/\balt=["']([^"']+)["']/i) || [])[1] || '';
      const innerText = m[4].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const rawTitle = (titleAttr || innerText || altAttr).trim();

      if (rawTitle.length < 6 || !isValidVmItem(ep.category, rawTitle)) continue;

      const snippet = html.slice(Math.max(0, m.index - 300), Math.min(html.length, m.index + 1200));
      if (/out\s*of\s*stock/i.test(snippet) || snippet.includes('outOfStock--red')) continue;

      const priceMatch = snippet.match(/QAR\s*[\d,.]+/i);
      const price = priceMatch ? priceMatch[0].replace(/\s+/g, ' ') : 'Check Page';
      candidates.set(sku, { category: ep.category, sku, title: rawTitle, price });
    }
  }

  console.log(`VM candidate SKUs matched: ${candidates.size}`);

  for (const item of candidates.values()) {
    const fullUrl = `https://www.virginmegastore.qa/en/p/${item.sku}`;
    const pageHtml = await fetchText(fullUrl, `VM SKU ${item.sku}`);
    if (!pageHtml) continue;

    const onlineStock = isVmHtmlInStock(pageHtml);
    const storeStock = /available\s*in\s*store/i.test(pageHtml);
    console.log(` -> [${item.sku}] ${item.title} | online=${onlineStock}, store=${storeStock}`);

    if (!onlineStock) continue;

    currVmSet.add(item.sku);
    if (!prevVmSet.has(item.sku)) {
      const exactPrice = pageHtml.match(/"price"\s*:\s*"?([\d.]+)"?/);
      const finalPrice = exactPrice ? `QAR ${exactPrice[1]}` : item.price;
      const isPs = item.category === 'PS_CONSOLE';
      await sendDiscord(
        'Virgin Megastore QA',
        isPs ? 'PlayStation Console' : 'Pokémon TCG',
        item.title,
        item.sku,
        finalPrice,
        fullUrl,
        'IN STOCK ONLINE!',
        isPs ? 3447003 : 15158332
      );
    }
  }
}

// ================= 2. MAD FOR LIFE =================
const MFL_ENDPOINTS = [
  {
    game: 'POKEMON',
    label: 'MFL Pokemon',
    url: 'https://madforlife.co/shop?cat=tcg&game=pokemon&sort=newest'
  },
  {
    game: 'ONE_PIECE',
    label: 'MFL One Piece',
    url: 'https://madforlife.co/shop?cat=tcg&game=one-piece&sort=newest'
  }
];

async function checkMadForLife() {
  const firstRun = prevMflSet.size === 0;

  for (const ep of MFL_ENDPOINTS) {
    const html = await fetchText(ep.url, ep.label);
    if (!html) continue;

    const linkRegex = /<a[^>]+href=["'](\/p\/[^"']+-(\d+))["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRegex.exec(html)) !== null) {
      const href = m[1];
      const productId = m[2];
      const block = html
        .slice(Math.max(0, m.index - 200), Math.min(html.length, m.index + 1400))
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (/\b(psa\s*\d+|bgs|cgc|vault)\b/i.test(block)) continue;
      if (/sold\s*out/i.test(block)) continue;

      const stockMatch = block.match(/(\d+\s*in\s*stock|only\s*\d+\s*left)/i);
      if (!stockMatch && !/add\s*to\s*cart/i.test(block)) continue;

      const rawTitle = m[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const cleanTitle = rawTitle.replace(/^(NEW|SOLD OUT|TCG|Pokémon|One Piece|·|\s)+/i, '').trim();
      if (cleanTitle.length < 4) continue;

      let price = 'Check Page';
      const priceMatch = block.match(/QAR\s*([\d,]+)(\d{2})\b/i);
      if (priceMatch) {
        price = priceMatch[2] === '00' ? `QAR ${priceMatch[1]}` : `QAR ${priceMatch[1]}.${priceMatch[2]}`;
      }

      currMflSet.add(productId);

      if (!firstRun && !prevMflSet.has(productId)) {
        const isOp = ep.game === 'ONE_PIECE';
        await sendDiscord(
          'MAD for LIFE',
          isOp ? 'One Piece TCG' : 'Pokémon TCG',
          cleanTitle,
          productId,
          price,
          `https://madforlife.co${href}`,
          stockMatch ? stockMatch[0] : 'In stock',
          isOp ? 15105570 : 15844367
        );
      }
    }
  }
}

await checkVirginMegastore();
await checkMadForLife();

fs.writeFileSync(
  STATE_FILE,
  JSON.stringify({ vmInStock: [...currVmSet], mflInStock: [...currMflSet] }, null, 2)
);
console.log(`Done. VM in-stock: ${currVmSet.size}, MFL in-stock: ${currMflSet.size}`);
