'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT, 10) || 3456;
const HOST = process.env.HOST || '0.0.0.0';
const RESET_PASSWORD = process.env.RESET_PASSWORD || '0515';

const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const BBQ_MENU_FILE = path.join(DATA_DIR, 'menu.json');
const DRINK_MENU_FILE = path.join(DATA_DIR, 'drinks.json');
const ORDERS_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'orders.json');

// Load store menus
const bbqMenuRaw = JSON.parse(fs.readFileSync(BBQ_MENU_FILE, 'utf8'));
const drinkMenuRaw = JSON.parse(fs.readFileSync(DRINK_MENU_FILE, 'utf8'));

const MEMBERS = bbqMenuRaw.members;
const MEMBER_IDS = MEMBERS.map(function (m) { return m.id; });
const STORE_IDS = ['bbq', 'drink'];

// Build normalized multi-store menu payload
const multiStoreMenu = {
  members: MEMBERS,
  stores: {
    bbq: {
      id: 'bbq',
      type: 'bbq',
      store: Object.assign({ id: 'bbq', shortName: '烤串兄弟', icon: '🔥' }, bbqMenuRaw.store),
      categories: bbqMenuRaw.categories
    },
    drink: {
      id: 'drink',
      type: 'drink',
      store: drinkMenuRaw.store,
      sweetnessOptions: drinkMenuRaw.sweetnessOptions,
      iceOptions: drinkMenuRaw.iceOptions,
      toppings: drinkMenuRaw.toppings,
      categories: drinkMenuRaw.categories
    }
  }
};

// Build per-store item indexes and drink topping lookup
const STORE_ITEM_MAPS = { bbq: {}, drink: {} };
const TOPPING_MAP = {};

drinkMenuRaw.toppings.forEach(function (t) {
  TOPPING_MAP[t.id] = t;
});

multiStoreMenu.stores.bbq.categories.forEach(function (cat, catIdx) {
  cat.items.forEach(function (item, itemIdx) {
    STORE_ITEM_MAPS.bbq[String(item.id)] = {
      id: item.id,
      name: item.name,
      price: item.price,
      subtitle: item.subtitle || null,
      imageUrl: item.imageUrl || null,
      modifiers: item.modifiers || [],
      categoryId: cat.id,
      categoryName: cat.name,
      categoryIcon: cat.icon || '',
      sortOrder: catIdx * 1000 + itemIdx
    };
  });
});

multiStoreMenu.stores.drink.categories.forEach(function (cat, catIdx) {
  cat.items.forEach(function (item, itemIdx) {
    const basePrice = item.sizes && item.sizes.length > 0 ? item.sizes[0].price : 0;
    STORE_ITEM_MAPS.drink[String(item.id)] = Object.assign({}, item, {
      price: basePrice,
      categoryId: cat.id,
      categoryName: cat.name,
      categoryIcon: cat.icon || '🧋',
      sortOrder: catIdx * 1000 + itemIdx
    });
  });
});

function createEmptyMembersObj() {
  const membersObj = {};
  MEMBER_IDS.forEach(function (id) {
    membersObj[id] = { done: false, items: [] };
  });
  return membersObj;
}

function createEmptyState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    stores: {
      bbq: { members: createEmptyMembersObj() },
      drink: { members: createEmptyMembersObj() }
    }
  };
}

function normalizeMembersObj(rawMembers) {
  const out = {};
  MEMBER_IDS.forEach(function (id) {
    const m = rawMembers && rawMembers[id];
    if (m && typeof m === 'object') {
      out[id] = {
        done: typeof m.done === 'boolean' ? m.done : false,
        items: Array.isArray(m.items) ? m.items : []
      };
    } else {
      out[id] = { done: false, items: [] };
    }
  });
  return out;
}

function loadState() {
  try {
    if (fs.existsSync(ORDERS_FILE)) {
      const raw = fs.readFileSync(ORDERS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const migrated = {
          version: typeof parsed.version === 'number' ? parsed.version : 1,
          updatedAt: parsed.updatedAt || new Date().toISOString(),
          stores: {
            bbq: { members: createEmptyMembersObj() },
            drink: { members: createEmptyMembersObj() }
          }
        };

        if (parsed.stores && typeof parsed.stores === 'object') {
          STORE_IDS.forEach(function (sid) {
            const rawStore = parsed.stores[sid];
            migrated.stores[sid] = {
              members: normalizeMembersObj(rawStore && rawStore.members)
            };
          });
        } else if (parsed.members && typeof parsed.members === 'object') {
          // Seamless migration from single-store orders.json
          migrated.stores.bbq = { members: normalizeMembersObj(parsed.members) };
        }

        saveState(migrated);
        return migrated;
      }
    }
  } catch (err) {
    console.error('[orders] Failed to load existing orders.json, initializing fresh state:', err.message);
  }
  const initial = createEmptyState();
  saveState(initial);
  return initial;
}

function saveState(nextState) {
  const dir = path.dirname(ORDERS_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpFile = ORDERS_FILE + '.tmp.' + process.pid;
  fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2), 'utf8');
  fs.renameSync(tmpFile, ORDERS_FILE);
}

let state = loadState();
const sseClients = new Set();

function broadcastState() {
  const payload = 'event: state\ndata: ' + JSON.stringify(state) + '\n\n';
  sseClients.forEach(function (res) {
    try {
      res.write(payload);
    } catch (e) {
      sseClients.delete(res);
    }
  });
}

function commitState() {
  state.version += 1;
  state.updatedAt = new Date().toISOString();
  saveState(state);
  broadcastState();
}

function generateId() {
  return crypto.randomBytes(6).toString('hex');
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, maxLen || 60);
}

function isValidMember(member) {
  return typeof member === 'string' && MEMBER_IDS.indexOf(member) !== -1;
}

function resolveStoreId(rawStore) {
  if (!rawStore) return 'bbq';
  return STORE_IDS.indexOf(rawStore) !== -1 ? rawStore : null;
}

// Compute authoritative unit price and modifier text for drink orders
function resolveDrinkSelection(menuItem, body) {
  const sizes = menuItem.sizes || [];
  let selectedSize = sizes[0] || { key: 'ONE', label: '', price: 0 };

  if (body.sizeKey) {
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i].key === body.sizeKey) {
        selectedSize = sizes[i];
        break;
      }
    }
  }

  let unitPrice = selectedSize.price;
  const parts = [];

  if (menuItem.isRetail) {
    if (sizes.length > 1 && selectedSize.label) {
      parts.push(selectedSize.label);
    }
    return {
      unitPrice: unitPrice,
      modifier: parts.join(' / ')
    };
  }

  // Hot / warm drinks are M cup only; if M size exists, enforce M price
  const iceOptions = drinkMenuRaw.iceOptions[menuItem.iceMode || 'both'] || drinkMenuRaw.iceOptions.both;
  let ice = cleanText(body.ice || '', 20);
  if (iceOptions.indexOf(ice) === -1) {
    ice = iceOptions[0];
  }
  const isWarmOrHot = ice.indexOf('溫飲') !== -1 || ice.indexOf('熱飲') !== -1;
  if (isWarmOrHot) {
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i].key === 'M') {
        selectedSize = sizes[i];
        unitPrice = selectedSize.price;
        break;
      }
    }
  }

  if (selectedSize.label) {
    parts.push(selectedSize.label);
  }

  // Tea base if applicable
  if (Array.isArray(menuItem.teaBases) && menuItem.teaBases.length > 0) {
    let teaBase = cleanText(body.teaBase || '', 20);
    if (menuItem.teaBases.indexOf(teaBase) === -1) {
      teaBase = menuItem.teaBases[0];
    }
    parts.push('茶底:' + teaBase);
  }

  // Ice / Temp
  parts.push(ice);

  // Sweetness
  if (menuItem.sweetnessFixed) {
    parts.push('糖量固定');
  } else {
    let sweetness = cleanText(body.sweetness || '', 20);
    if (drinkMenuRaw.sweetnessOptions.indexOf(sweetness) === -1) {
      sweetness = '三分糖';
    }
    parts.push(sweetness);
  }

  // Toppings (optional multi-select, sorted deterministically for clean merging)
  if (menuItem.allowToppings && Array.isArray(body.toppings) && body.toppings.length > 0) {
    const validToppings = [];
    const seen = {};
    drinkMenuRaw.toppings.forEach(function (t) {
      if (body.toppings.indexOf(t.id) !== -1 && !seen[t.id]) {
        seen[t.id] = true;
        validToppings.push(t);
        unitPrice += t.price;
      }
    });
    if (validToppings.length > 0) {
      parts.push('+' + validToppings.map(function (t) { return t.name; }).join('、'));
    }
  }

  return {
    unitPrice: unitPrice,
    modifier: parts.join(' / ')
  };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, callback) {
  let body = '';
  let aborted = false;
  req.on('data', function (chunk) {
    if (aborted) return;
    body += chunk.toString('utf8');
    if (body.length > 65536) {
      aborted = true;
      callback(new Error('Payload too large'));
    }
  });
  req.on('end', function () {
    if (aborted) return;
    if (!body) return callback(null, {});
    try {
      const parsed = JSON.parse(body);
      callback(null, parsed);
    } catch (err) {
      callback(new Error('Invalid JSON'));
    }
  });
  req.on('error', function (err) {
    if (!aborted) {
      aborted = true;
      callback(err);
    }
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function serveStatic(reqPath, res) {
  let safePath = reqPath === '/' ? '/index.html' : reqPath;
  safePath = path.normalize(safePath).replace(/^(\.\.[\/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (fullPath.indexOf(PUBLIC_DIR) !== 0) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, function (err, stats) {
    if (err || !stats.isFile()) {
      const fallback = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(fallback, function (readErr, data) {
        if (readErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache'
        });
        res.end(data);
      });
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    fs.readFile(fullPath, function (readErr, data) {
      if (readErr) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache'
      });
      res.end(data);
    });
  });
}

// Keep SSE connections alive through proxies
setInterval(function () {
  if (sseClients.size === 0) return;
  sseClients.forEach(function (res) {
    try {
      res.write(': heartbeat\n\n');
    } catch (e) {
      sseClients.delete(res);
    }
  });
}, 25000);

const server = http.createServer(function (req, res) {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;
  const method = req.method;

  if (method === 'GET' && pathname === '/healthz') {
    return sendJson(res, 200, { ok: true, stores: STORE_IDS, version: state.version });
  }

  if (method === 'GET' && pathname === '/api/menu') {
    return sendJson(res, 200, multiStoreMenu);
  }

  if (method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, state);
  }

  if (method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('event: state\ndata: ' + JSON.stringify(state) + '\n\n');
    sseClients.add(res);
    req.on('close', function () {
      sseClients.delete(res);
    });
    return;
  }

  // Add item to member's order for a store
  if (method === 'POST' && pathname === '/api/orders/add') {
    return readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });

      const storeId = resolveStoreId(body.store);
      const member = body.member;
      const itemId = String(body.itemId);
      const qty = parseInt(body.qty, 10) || 1;
      const note = cleanText(body.note || '', 50);

      if (!storeId) {
        return sendJson(res, 400, { error: '無效的店家代碼' });
      }
      if (!isValidMember(member)) {
        return sendJson(res, 400, { error: '無效的成員名稱' });
      }
      const menuItem = STORE_ITEM_MAPS[storeId][itemId];
      if (!menuItem) {
        return sendJson(res, 404, { error: '找不到此品項' });
      }
      if (qty < 1 || qty > 99) {
        return sendJson(res, 400, { error: '數量需介於 1 到 99 之間' });
      }

      let unitPrice = menuItem.price;
      let modifier = '';
      if (storeId === 'drink') {
        const resolved = resolveDrinkSelection(menuItem, body);
        unitPrice = resolved.unitPrice;
        modifier = resolved.modifier;
      } else {
        modifier = cleanText(body.modifier || '', 60);
      }

      const memberOrder = state.stores[storeId].members[member];
      let existing = null;
      for (let i = 0; i < memberOrder.items.length; i++) {
        const entry = memberOrder.items[i];
        if (
          String(entry.itemId) === itemId &&
          (entry.modifier || '') === modifier &&
          (entry.note || '') === note &&
          entry.price === unitPrice
        ) {
          existing = entry;
          break;
        }
      }

      if (existing) {
        existing.qty = Math.min(99, existing.qty + qty);
        existing.updatedAt = new Date().toISOString();
      } else {
        memberOrder.items.push({
          entryId: generateId(),
          itemId: menuItem.id,
          name: menuItem.name,
          price: unitPrice,
          categoryId: menuItem.categoryId,
          categoryName: menuItem.categoryName,
          modifier: modifier,
          note: note,
          qty: qty,
          updatedAt: new Date().toISOString()
        });
      }

      commitState();
      return sendJson(res, 200, { ok: true, state: state });
    });
  }

  // Update quantity of an order entry
  if (method === 'POST' && pathname === '/api/orders/update') {
    return readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });

      const storeId = resolveStoreId(body.store);
      const member = body.member;
      const entryId = body.entryId;
      const qty = parseInt(body.qty, 10);

      if (!storeId) return sendJson(res, 400, { error: '無效的店家代碼' });
      if (!isValidMember(member)) return sendJson(res, 400, { error: '無效的成員名稱' });
      if (typeof entryId !== 'string' || !entryId) return sendJson(res, 400, { error: '缺少 entryId' });
      if (isNaN(qty) || qty > 99) return sendJson(res, 400, { error: '無效的數量' });

      const items = state.stores[storeId].members[member].items;
      let idx = -1;
      for (let i = 0; i < items.length; i++) {
        if (items[i].entryId === entryId) {
          idx = i;
          break;
        }
      }
      if (idx === -1) return sendJson(res, 404, { error: '找不到該筆點餐紀錄' });

      if (qty <= 0) {
        items.splice(idx, 1);
      } else {
        items[idx].qty = qty;
        items[idx].updatedAt = new Date().toISOString();
      }

      commitState();
      return sendJson(res, 200, { ok: true, state: state });
    });
  }

  // Remove a specific entry
  if (method === 'POST' && pathname === '/api/orders/remove') {
    return readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });

      const storeId = resolveStoreId(body.store);
      const member = body.member;
      const entryId = body.entryId;
      if (!storeId) return sendJson(res, 400, { error: '無效的店家代碼' });
      if (!isValidMember(member)) return sendJson(res, 400, { error: '無效的成員名稱' });

      const items = state.stores[storeId].members[member].items;
      state.stores[storeId].members[member].items = items.filter(function (entry) {
        return entry.entryId !== entryId;
      });

      commitState();
      return sendJson(res, 200, { ok: true, state: state });
    });
  }

  // Toggle member's unified "done ordering" status across food & drinks
  if (method === 'POST' && pathname === '/api/member/done') {
    return readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });
      const member = body.member;
      if (!isValidMember(member)) return sendJson(res, 400, { error: '無效的成員名稱' });
      const doneVal = Boolean(body.done);
      STORE_IDS.forEach(function (sid) {
        state.stores[sid].members[member].done = doneVal;
      });
      commitState();
      return sendJson(res, 200, { ok: true, state: state });
    });
  }

  // Reset orders (requires password; supports single store or 'all' / omitted)
  if (method === 'POST' && pathname === '/api/session/reset') {
    return readJsonBody(req, function (err, body) {
      if (err) return sendJson(res, 400, { error: err.message });
      const provided = String((body && body.password) || '').trim();
      if (provided !== RESET_PASSWORD) {
        return sendJson(res, 403, { error: '密碼錯誤，無法清空點餐紀錄' });
      }
      const target = body && body.store;
      if (!target || target === 'all') {
        STORE_IDS.forEach(function (sid) {
          state.stores[sid].members = createEmptyMembersObj();
        });
      } else {
        const storeId = resolveStoreId(target);
        if (!storeId) return sendJson(res, 400, { error: '無效的店家代碼' });
        state.stores[storeId].members = createEmptyMembersObj();
      }
      commitState();
      return sendJson(res, 200, { ok: true, state: state });
    });
  }

  if (method === 'GET' || method === 'HEAD') {
    return serveStatic(pathname, res);
  }

  sendJson(res, 405, { error: 'Method Not Allowed' });
});

server.listen(PORT, HOST, function () {
  console.log('==============================================');
  console.log('  烤串兄弟 × 有飲 Youin｜5人點餐紀錄系統已啟動！');
  console.log('  本機網址: http://localhost:' + PORT);
  console.log('  成員名單: ' + MEMBER_IDS.join('、'));
  console.log('  烤串兄弟: ' + Object.keys(STORE_ITEM_MAPS.bbq).length + ' 項');
  console.log('  有飲 Youin: ' + Object.keys(STORE_ITEM_MAPS.drink).length + ' 項');
  console.log('==============================================');
});
