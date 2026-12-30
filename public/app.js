(function () {
  'use strict';

  const STORAGE_MEMBER_KEY = 'bbq_selected_member_v1';

  const app = {
    data: null, // { members, stores: { bbq, drink } }
    storeItemIndex: { bbq: {}, drink: {} },
    toppingIndex: {},
    memberIndex: {},
    state: null, // { version, updatedAt, stores: { bbq: { members }, drink: { members } } }
    currentMember: null,
    pendingMember: null,
    activeTab: 'bbq', // 'bbq' | 'drink' | 'people' | 'summary'
    activeCategoryByStore: { bbq: 'all', drink: 'all' },
    searchByStore: { bbq: '', drink: '' },
    peopleFilter: 'all',
    modalStore: 'bbq',
    modalItem: null,
    modalModifier: '',
    modalQty: 1,
    drinkSel: {
      sizeKey: '',
      teaBase: '',
      ice: '',
      sweetness: '',
      toppings: []
    },
    confirmCallback: null,
    toastTimer: null,
    eventSource: null
  };

  const $ = function (id) { return document.getElementById(id); };

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatPrice(amount) {
    return '$' + Number(amount || 0).toLocaleString('zh-TW');
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (app.toastTimer) clearTimeout(app.toastTimer);
    app.toastTimer = setTimeout(function () {
      el.classList.add('hidden');
    }, 2200);
  }

  function getStoreMenu(storeId) {
    return app.data && app.data.stores ? app.data.stores[storeId] : null;
  }

  function getStoreState(storeId) {
    return app.state && app.state.stores ? app.state.stores[storeId] : null;
  }

  function apiGet(path) {
    return fetch(path, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function apiPost(path, payload) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || '請求失敗');
        return data;
      });
    });
  }

  // Data computations
  function getMemberStoreStats(memberId, storeId) {
    const storeState = getStoreState(storeId);
    if (!storeState || !storeState.members || !storeState.members[memberId]) {
      return { count: 0, total: 0, done: false, items: [] };
    }
    const m = storeState.members[memberId];
    let count = 0;
    let total = 0;
    m.items.forEach(function (entry) {
      count += entry.qty;
      total += (entry.price || 0) * entry.qty;
    });
    return {
      count: count,
      total: total,
      done: Boolean(m.done),
      items: m.items
    };
  }

  function getMemberCombinedStats(memberId) {
    const bbq = getMemberStoreStats(memberId, 'bbq');
    const drink = getMemberStoreStats(memberId, 'drink');
    return {
      bbqCount: bbq.count,
      bbqTotal: bbq.total,
      bbqItems: bbq.items,
      drinkCount: drink.count,
      drinkTotal: drink.total,
      drinkItems: drink.items,
      totalCount: bbq.count + drink.count,
      totalPrice: bbq.total + drink.total,
      done: Boolean(bbq.done || drink.done)
    };
  }

  function getStoreTotals(storeId) {
    let totalPrice = 0;
    let totalQty = 0;
    if (app.data && app.state) {
      app.data.members.forEach(function (m) {
        const s = getMemberStoreStats(m.id, storeId);
        totalPrice += s.total;
        totalQty += s.count;
      });
    }
    return { totalPrice: totalPrice, totalQty: totalQty };
  }

  function getCombinedTotals() {
    const bbq = getStoreTotals('bbq');
    const drink = getStoreTotals('drink');
    let orderedMembers = 0;
    let doneMembers = 0;
    if (app.data && app.state) {
      app.data.members.forEach(function (m) {
        const c = getMemberCombinedStats(m.id);
        if (c.totalCount > 0) orderedMembers += 1;
        if (c.done) doneMembers += 1;
      });
    }
    return {
      bbqQty: bbq.totalQty,
      bbqPrice: bbq.totalPrice,
      drinkQty: drink.totalQty,
      drinkPrice: drink.totalPrice,
      totalQty: bbq.totalQty + drink.totalQty,
      totalPrice: bbq.totalPrice + drink.totalPrice,
      orderedMembers: orderedMembers,
      doneMembers: doneMembers,
      totalMembers: app.data ? app.data.members.length : 5
    };
  }

  function getItemBreakdownAcrossMembers(storeId, itemId) {
    const result = [];
    const storeState = getStoreState(storeId);
    if (!app.data || !storeState) return result;
    app.data.members.forEach(function (m) {
      const entries = storeState.members[m.id] ? storeState.members[m.id].items : [];
      let qty = 0;
      entries.forEach(function (e) {
        if (String(e.itemId) === String(itemId)) qty += e.qty;
      });
      if (qty > 0) {
        result.push({ member: m.id, color: m.color, qty: qty });
      }
    });
    return result;
  }

  function getMySimpleEntry(storeId, itemId) {
    const storeState = getStoreState(storeId);
    if (!app.currentMember || !storeState) return null;
    const entries = storeState.members[app.currentMember].items || [];
    for (let i = 0; i < entries.length; i++) {
      if (String(entries[i].itemId) === String(itemId) && !entries[i].modifier && !entries[i].note) {
        return entries[i];
      }
    }
    return null;
  }

  function getMyTotalQtyForItem(storeId, itemId) {
    const storeState = getStoreState(storeId);
    if (!app.currentMember || !storeState) return 0;
    const entries = storeState.members[app.currentMember].items || [];
    let qty = 0;
    entries.forEach(function (e) {
      if (String(e.itemId) === String(itemId)) qty += e.qty;
    });
    return qty;
  }

  function buildMergedSummaryForStore(storeId) {
    const map = {};
    const list = [];
    const storeState = getStoreState(storeId);
    const itemIdx = app.storeItemIndex[storeId] || {};
    if (!app.data || !storeState) return list;

    app.data.members.forEach(function (m) {
      const entries = storeState.members[m.id] ? storeState.members[m.id].items : [];
      entries.forEach(function (e) {
        const key = String(e.itemId) + '||' + (e.modifier || '') + '||' + (e.note || '');
        if (!map[key]) {
          const meta = itemIdx[String(e.itemId)] || {};
          map[key] = {
            key: key,
            itemId: e.itemId,
            name: e.name,
            price: e.price || 0,
            categoryId: meta.categoryId || e.categoryId,
            categoryName: meta.categoryName || e.categoryName || '其他',
            categoryIcon: meta.categoryIcon || (storeId === 'drink' ? '🧋' : '🍢'),
            sortOrder: typeof meta.sortOrder === 'number' ? meta.sortOrder : 99999,
            modifier: e.modifier || '',
            note: e.note || '',
            totalQty: 0,
            totalPrice: 0
          };
          list.push(map[key]);
        }
        map[key].totalQty += e.qty;
        map[key].totalPrice += e.qty * (e.price || 0);
      });
    });

    list.sort(function (a, b) {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.key.localeCompare(b.key);
    });

    return list;
  }

  // Rendering
  function renderAll() {
    if (!app.data || !app.state) return;
    renderHeader();
    renderBbqPromo();
    renderCategoryChips('bbq');
    renderCategoryChips('drink');
    renderMenuList('bbq');
    renderMenuList('drink');
    renderPeopleView();
    renderSummaryView();
    renderBottomCartBar();
    renderIdentityModalGrid();
  }

  function renderHeader() {
    const totals = getCombinedTotals();
    $('tab-people-badge').textContent = totals.orderedMembers + '/' + totals.totalMembers;
    $('tab-summary-bbq').textContent = '🔥 ' + formatPrice(totals.bbqPrice);
    $('tab-summary-drink').textContent = '🧋 ' + formatPrice(totals.drinkPrice);

    const avatarEl = $('current-member-avatar');
    const nameEl = $('current-member-name');
    const doneBtn = $('btn-done-toggle');

    if (app.currentMember && app.memberIndex[app.currentMember]) {
      const m = app.memberIndex[app.currentMember];
      const stats = getMemberCombinedStats(m.id);
      avatarEl.textContent = m.short;
      avatarEl.style.background = m.color;
      nameEl.textContent = m.name;

      doneBtn.classList.remove('hidden');
      if (stats.done) {
        doneBtn.classList.add('is-done');
        $('done-icon').textContent = '✓';
        $('done-label').textContent = '已點好';
      } else {
        doneBtn.classList.remove('is-done');
        $('done-icon').textContent = '○';
        $('done-label').textContent = '我點好了！';
      }
    } else {
      avatarEl.textContent = '?';
      avatarEl.style.background = '#706257';
      nameEl.textContent = '選擇你是誰';
      doneBtn.classList.add('hidden');
    }
  }

  function renderBbqPromo() {
    const bbqTotals = getStoreTotals('bbq');
    const total = bbqTotals.totalPrice;
    const pct = Math.min(100, Math.round((total / 500) * 100));

    $('promo-group-total').textContent = '烤串全體 ' + formatPrice(total);
    const bar = $('promo-bar-fill');
    bar.style.width = pct + '%';

    let text = '';
    if (total >= 500) {
      bar.classList.add('achieved');
      text = '🎉 已達滿 $500 門檻！贈送「雙倍蒜香椒鹽炸豆干」';
    } else if (total >= 300) {
      bar.classList.add('achieved');
      text = '🎉 已滿 $300 送炸豆干一份！再點 ' + formatPrice(500 - total) + ' 升級雙倍';
    } else {
      bar.classList.remove('achieved');
      text = '再點 ' + formatPrice(300 - total) + ' 就滿 $300 送蒜香椒鹽炸豆干一份！';
    }
    $('promo-status-text').textContent = text;
  }

  function renderCategoryChips(storeId) {
    const storeMenu = getStoreMenu(storeId);
    const container = $(storeId + '-category-chips');
    const activeCat = app.activeCategoryByStore[storeId] || 'all';
    let totalItems = 0;
    storeMenu.categories.forEach(function (c) { totalItems += c.items.length; });

    let html = '<button class="cat-chip' + (activeCat === 'all' ? ' active' : '') +
      '" data-store="' + storeId + '" data-cat="all" type="button">全部 (' + totalItems + ')</button>';

    storeMenu.categories.forEach(function (cat) {
      const active = String(activeCat) === String(cat.id) ? ' active' : '';
      html += '<button class="cat-chip' + active + '" data-store="' + storeId + '" data-cat="' + cat.id + '" type="button">' +
        escapeHtml(cat.icon || '') + ' ' + escapeHtml(cat.name) + '</button>';
    });
    container.innerHTML = html;
  }

  function formatDrinkCardPrice(item) {
    const sizes = item.sizes || [];
    if (sizes.length === 0) return '$0';
    if (sizes.length === 1) {
      const s = sizes[0];
      if (item.isRetail) return formatPrice(s.price);
      return formatPrice(s.price) + ' (' + s.key + ')';
    }
    return sizes.map(function (s) {
      const shortKey = s.key === 'L_LATTE' ? '鮮奶茶L' : (s.key === 'S' ? '小' : (s.key === 'BIG' ? '大' : s.key));
      return shortKey + ' ' + formatPrice(s.price);
    }).join(' / ');
  }

  function renderMenuList(storeId) {
    const storeMenu = getStoreMenu(storeId);
    const isDrink = storeId === 'drink';
    const container = $(storeId + '-menu-list');
    const activeCat = app.activeCategoryByStore[storeId] || 'all';
    const q = (app.searchByStore[storeId] || '').trim().toLowerCase();
    let html = '';
    let renderedCount = 0;

    storeMenu.categories.forEach(function (cat) {
      if (activeCat !== 'all' && String(activeCat) !== String(cat.id)) {
        return;
      }

      const matchedItems = cat.items.filter(function (item) {
        if (!q) return true;
        const nameMatch = item.name.toLowerCase().indexOf(q) !== -1;
        const subMatch = item.subtitle && item.subtitle.toLowerCase().indexOf(q) !== -1;
        const catMatch = cat.name.toLowerCase().indexOf(q) !== -1;
        return nameMatch || subMatch || catMatch;
      });

      if (matchedItems.length === 0) return;
      renderedCount += matchedItems.length;

      html += '<div class="menu-category-section">';
      html += '<div class="menu-category-title"><h2>' + escapeHtml(cat.icon || '') + ' ' +
        escapeHtml(cat.name) + '</h2><span class="cat-count">' + matchedItems.length + ' 項</span></div>';
      html += '<div class="menu-grid">';

      matchedItems.forEach(function (item) {
        const myTotalQty = getMyTotalQtyForItem(storeId, item.id);
        const mySimple = getMySimpleEntry(storeId, item.id);
        const peers = getItemBreakdownAcrossMembers(storeId, item.id);

        const needsModal = isDrink
          ? (!item.isRetail || (item.sizes && item.sizes.length > 1))
          : (item.modifiers && item.modifiers.length > 0);

        html += '<article class="menu-item-card' + (myTotalQty > 0 ? ' has-my-order' : '') + '">';

        if (isDrink) {
          html += '<div class="item-thumb-wrap drink-icon-box">';
          html += '<span class="item-thumb-fallback" aria-hidden="true">' + escapeHtml(cat.icon || '🧋') + '</span>';
          if (myTotalQty > 0) {
            html += '<span class="item-my-badge">已點 ' + myTotalQty + '</span>';
          }
          html += '</div>';
        } else {
          html += '<div class="item-thumb-wrap">';
          html += '<span class="item-thumb-fallback" aria-hidden="true">' + escapeHtml(cat.icon || '🍢') + '</span>';
          if (item.imageUrl) {
            html += '<img class="item-thumb" src="' + escapeHtml(item.imageUrl) + '" alt="' +
              escapeHtml(item.name) + '" loading="lazy" onload="this.classList.add(\'loaded\')" onerror="this.remove()" />';
          }
          if (myTotalQty > 0) {
            html += '<span class="item-my-badge">已點 ' + myTotalQty + '</span>';
          }
          html += '</div>';
        }

        html += '<div class="item-body">';
        html += '<div>';
        html += '<div class="item-name">' + escapeHtml(item.name) + '</div>';
        if (item.subtitle) {
          html += '<div class="item-subtitle">' + escapeHtml(item.subtitle) + '</div>';
        }
        html += '</div>';

        if (peers.length > 0) {
          html += '<div class="item-peers">';
          peers.forEach(function (p) {
            html += '<span class="peer-tag" style="background:' + p.color + '">' +
              escapeHtml(p.member) + ' ×' + p.qty + '</span>';
          });
          html += '</div>';
        }

        html += '<div class="item-footer">';
        if (isDrink) {
          html += '<span class="item-price">' + escapeHtml(formatDrinkCardPrice(item)) + '</span>';
        } else {
          html += '<span class="item-price' + (item.price === 0 ? ' free' : '') + '">' +
            (item.price === 0 ? '免費 $0' : formatPrice(item.price)) + '</span>';
        }

        html += '<div class="item-actions">';
        if (needsModal) {
          const btnText = isDrink ? (item.isRetail ? '選規格 ＋' : '選甜冰 ＋') : '選調味 ＋';
          const btnClass = isDrink ? 'btn-add-item drink-modifier-btn' : 'btn-add-item modifier-btn';
          html += '<button class="' + btnClass + '" data-store="' + storeId + '" data-action="open-modal" data-item-id="' +
            item.id + '" type="button">' + btnText + '</button>';
        } else if (mySimple) {
          html += '<button class="btn-note-mini" data-store="' + storeId + '" data-action="open-modal" data-item-id="' +
            item.id + '" type="button" title="加備註再點一份">備註</button>';
          html += '<div class="stepper">' +
            '<button class="stepper-btn" data-store="' + storeId + '" data-action="quick-dec" data-entry-id="' + escapeHtml(mySimple.entryId) + '" data-qty="' + (mySimple.qty - 1) + '" type="button">−</button>' +
            '<span class="stepper-val">' + mySimple.qty + '</span>' +
            '<button class="stepper-btn" data-store="' + storeId + '" data-action="quick-inc" data-entry-id="' + escapeHtml(mySimple.entryId) + '" data-qty="' + (mySimple.qty + 1) + '" type="button">＋</button>' +
            '</div>';
        } else {
          html += '<button class="btn-note-mini" data-store="' + storeId + '" data-action="open-modal" data-item-id="' +
            item.id + '" type="button" title="填寫備註">備註</button>';
          html += '<button class="btn-add-item" data-store="' + storeId + '" data-action="quick-add" data-item-id="' +
            item.id + '" type="button">＋ 加入</button>';
        }
        html += '</div>';

        html += '</div>';
        html += '</div>';
        html += '</article>';
      });

      html += '</div></div>';
    });

    if (renderedCount === 0) {
      html = '<div class="empty-box"><span class="empty-emoji">🔍</span><p>找不到符合「' +
        escapeHtml(q) + '」的品項，換個關鍵字試試看！</p></div>';
    }

    container.innerHTML = html;
  }

  function renderPersonOrderLines(memberId, storeId, items, isMe) {
    const isDrink = storeId === 'drink';
    let html = '';
    items.forEach(function (entry) {
      html += '<div class="order-line">';
      html += '<div class="order-line-info">';
      html += '<div class="order-line-name">' + escapeHtml(entry.name) + '</div>';
      if (entry.modifier || entry.note) {
        html += '<div class="order-line-tags">';
        if (entry.modifier) {
          const modPrefix = isDrink ? '' : '調味：';
          html += '<span class="tag-mod">' + modPrefix + escapeHtml(entry.modifier) + '</span>';
        }
        if (entry.note) {
          html += '<span class="tag-note">備註：' + escapeHtml(entry.note) + '</span>';
        }
        html += '</div>';
      }
      html += '</div>';

      html += '<div class="order-line-right">';
      if (isMe) {
        html += '<div class="stepper">' +
          '<button class="stepper-btn" data-store="' + storeId + '" data-action="member-qty" data-member="' + escapeHtml(memberId) +
          '" data-entry-id="' + escapeHtml(entry.entryId) + '" data-qty="' + (entry.qty - 1) + '" type="button">−</button>' +
          '<span class="stepper-val">' + entry.qty + '</span>' +
          '<button class="stepper-btn" data-store="' + storeId + '" data-action="member-qty" data-member="' + escapeHtml(memberId) +
          '" data-entry-id="' + escapeHtml(entry.entryId) + '" data-qty="' + (entry.qty + 1) + '" type="button">＋</button>' +
          '</div>';
        html += '<button class="btn-delete-line" data-store="' + storeId + '" data-action="member-remove" data-member="' + escapeHtml(memberId) +
          '" data-entry-id="' + escapeHtml(entry.entryId) + '" type="button" title="刪除">🗑</button>';
      } else {
        html += '<span class="readonly-qty-pill">× ' + entry.qty + '</span>';
      }
      html += '</div>';
      html += '</div>';
    });
    return html;
  }

  function renderPeopleView() {
    let pillHtml = '<button class="filter-pill' + (app.peopleFilter === 'all' ? ' active' : '') +
      '" data-person-filter="all" type="button">全部 5 人</button>';
    app.data.members.forEach(function (m) {
      const stats = getMemberCombinedStats(m.id);
      const active = app.peopleFilter === m.id ? ' active' : '';
      pillHtml += '<button class="filter-pill' + active + '" data-person-filter="' + escapeHtml(m.id) +
        '" type="button">' + escapeHtml(m.name) + ' (' + stats.totalCount + ')</button>';
    });
    $('people-filter-pills').innerHTML = pillHtml;

    let gridHtml = '';
    app.data.members.forEach(function (m) {
      if (app.peopleFilter !== 'all' && app.peopleFilter !== m.id) return;
      const stats = getMemberCombinedStats(m.id);
      const isMe = app.currentMember === m.id;

      let statusHtml = '';
      if (stats.done) {
        statusHtml = '<span class="status-badge done">✓ 已點好</span>';
      } else if (stats.totalCount > 0) {
        statusHtml = '<span class="status-badge ordering">點餐中</span>';
      }

      const countParts = [];
      if (stats.bbqCount > 0) countParts.push('餐點 ' + stats.bbqCount + ' 份');
      if (stats.drinkCount > 0) countParts.push('飲料 ' + stats.drinkCount + ' 杯');
      const countSummary = countParts.length > 0 ? countParts.join('・') : '0 份';

      gridHtml += '<section class="person-card' + (isMe ? ' is-me' : '') + '">';
      gridHtml += '<div class="person-card-header">';
      gridHtml += '<div class="person-identity">';
      gridHtml += '<div class="person-avatar" style="background:' + m.color + '">' + escapeHtml(m.short) + '</div>';
      gridHtml += '<div><div class="person-name-row"><span class="person-name">' + escapeHtml(m.name) + '</span>' +
        (isMe ? '<span class="promo-store-tag">目前身份</span>' : '') +
        statusHtml + '</div></div>';
      gridHtml += '</div>';
      gridHtml += '<div class="person-subtotal"><strong>' + escapeHtml(countSummary) + '</strong></div>';
      gridHtml += '</div>';

      gridHtml += '<div class="person-items">';
      if (stats.totalCount === 0) {
        gridHtml += '<div class="person-empty-state">還沒點任何餐點或飲料喔～</div>';
      } else {
        if (stats.bbqItems.length > 0) {
          gridHtml += '<div class="person-sub-group">';
          gridHtml += '<div class="person-sub-label bbq">🔥 烤串兄弟</div>';
          gridHtml += renderPersonOrderLines(m.id, 'bbq', stats.bbqItems, isMe);
          gridHtml += '</div>';
        }
        if (stats.drinkItems.length > 0) {
          gridHtml += '<div class="person-sub-group">';
          gridHtml += '<div class="person-sub-label drink">🧋 有飲 Youin</div>';
          gridHtml += renderPersonOrderLines(m.id, 'drink', stats.drinkItems, isMe);
          gridHtml += '</div>';
        }
      }
      gridHtml += '</div>';

      if (isMe) {
        gridHtml += '<div class="person-card-footer">';
        gridHtml += '<div style="display:flex;gap:7px;align-items:center;flex-wrap:wrap;">';
        gridHtml += '<button class="btn btn-primary-sm" data-action="continue-bbq" data-member="' + escapeHtml(m.id) + '" type="button">＋ 點烤串</button>';
        gridHtml += '<button class="btn btn-drink-sm" data-action="continue-drink" data-member="' + escapeHtml(m.id) + '" type="button">＋ 點飲料</button>';
        gridHtml += '<button class="btn btn-soft-sm" data-action="toggle-member-done" data-member="' + escapeHtml(m.id) + '" data-done="' + (!stats.done) + '" type="button">' + (stats.done ? '取消已點好' : '我點好了！') + '</button>';
        gridHtml += '</div>';
        gridHtml += '</div>';
      }
      gridHtml += '</section>';
    });

    $('people-grid').innerHTML = gridHtml;
  }

  function renderMergedListHtml(storeId, merged) {
    const isDrink = storeId === 'drink';
    if (merged.length === 0) {
      return '<div class="empty-box"><span class="empty-emoji">' + (isDrink ? '🧋' : '🍢') +
        '</span><p>目前還沒有人點' + (isDrink ? '飲料' : '烤串') + '喔！</p></div>';
    }

    const groups = [];
    const groupMap = {};
    merged.forEach(function (row) {
      if (!groupMap[row.categoryName]) {
        groupMap[row.categoryName] = { name: row.categoryName, icon: row.categoryIcon, rows: [] };
        groups.push(groupMap[row.categoryName]);
      }
      groupMap[row.categoryName].rows.push(row);
    });

    let html = '';
    groups.forEach(function (g) {
      html += '<div class="summary-cat-group">';
      html += '<div class="summary-cat-label">' + escapeHtml(g.icon) + ' ' + escapeHtml(g.name) + '</div>';
      g.rows.forEach(function (row) {
        html += '<div class="summary-row">';
        html += '<div class="summary-row-main">';
        html += '<div class="summary-item-name">' + escapeHtml(row.name) + '</div>';
        if (row.modifier || row.note) {
          html += '<div class="order-line-tags">';
          if (row.modifier) {
            const modPrefix = isDrink ? '' : '調味：';
            html += '<span class="tag-mod">' + modPrefix + escapeHtml(row.modifier) + '</span>';
          }
          if (row.note) html += '<span class="tag-note">備註：' + escapeHtml(row.note) + '</span>';
          html += '</div>';
        }
        html += '</div>';
        html += '<div class="summary-row-right">';
        html += '<span class="summary-qty-pill">× ' + row.totalQty + '</span>';
        html += '</div>';
        html += '</div>';
      });
      html += '</div>';
    });
    return html;
  }

  function renderSummaryView() {
    const totals = getCombinedTotals();
    $('sum-member-progress').textContent = totals.orderedMembers + ' / ' + totals.totalMembers + ' 人';

    // 1. Horizontal 5-member progress strip (unified across food + drinks)
    let memberHtml = '';
    app.data.members.forEach(function (m) {
      const stats = getMemberCombinedStats(m.id);
      let chipClass = '';
      let stateHtml = '';
      if (stats.done) {
        chipClass = ' is-done';
        stateHtml = '<span class="chip-state done">✓ 已點好</span>';
      } else if (stats.totalCount > 0) {
        chipClass = ' is-ordering';
        stateHtml = '<span class="chip-state ordering">點餐中</span>';
      }

      memberHtml += '<div class="member-progress-chip' + chipClass + '">';
      memberHtml += '<div class="chip-avatar" style="background:' + m.color + '">' + escapeHtml(m.short) + '</div>';
      memberHtml += '<div class="chip-name">' + escapeHtml(m.name) + '</div>';
      memberHtml += stateHtml;
      memberHtml += '</div>';
    });
    $('summary-members-container').innerHTML = memberHtml;

    // 2. BBQ Merged Section
    const bbqMerged = buildMergedSummaryForStore('bbq');
    $('summary-bbq-items').innerHTML = renderMergedListHtml('bbq', bbqMerged);
    $('sum-bbq-qty').textContent = totals.bbqQty + ' 份';
    $('sum-bbq-price').textContent = formatPrice(totals.bbqPrice);

    const promoBanner = $('sum-promo-banner');
    if (totals.bbqPrice >= 500) {
      promoBanner.className = 'sum-promo-pill achieved';
      promoBanner.textContent = '🎉 已滿 $500 送雙倍炸豆干';
    } else if (totals.bbqPrice >= 300) {
      promoBanner.className = 'sum-promo-pill achieved';
      promoBanner.textContent = '🎉 已滿 $300 送炸豆干（再 ' + formatPrice(500 - totals.bbqPrice) + ' 升雙倍）';
    } else {
      promoBanner.className = 'sum-promo-pill';
      promoBanner.textContent = '💡 再 ' + formatPrice(300 - totals.bbqPrice) + ' 滿 $300 送炸豆干';
    }

    // 3. Drink Merged Section
    const drinkMerged = buildMergedSummaryForStore('drink');
    $('summary-drink-items').innerHTML = renderMergedListHtml('drink', drinkMerged);
    $('sum-drink-qty').textContent = totals.drinkQty + ' 杯';
    $('sum-drink-price').textContent = formatPrice(totals.drinkPrice);
  }

  function renderBottomCartBar() {
    const bar = $('bottom-cart-bar');
    if ((app.activeTab !== 'bbq' && app.activeTab !== 'drink') || !app.currentMember) {
      bar.classList.add('hidden');
      return;
    }
    const m = app.memberIndex[app.currentMember];
    const stats = getMemberCombinedStats(app.currentMember);
    $('cart-member-badge').textContent = m.name;
    $('cart-member-badge').style.background = m.color;
    $('cart-my-count').textContent = '餐點 ' + stats.bbqCount + ' 份・飲料 ' + stats.drinkCount + ' 杯';
    bar.classList.remove('hidden');
  }

  function renderIdentityModalGrid() {
    if (!app.data || !app.state) return;
    let html = '';
    app.data.members.forEach(function (m) {
      const stats = getMemberCombinedStats(m.id);
      const selected = app.currentMember === m.id ? ' selected' : '';
      let meta = '餐點 ' + stats.bbqCount + ' 份・飲料 ' + stats.drinkCount + ' 杯';
      if (stats.done) meta += ' ✓';

      html += '<button class="identity-btn' + selected + '" data-pick-member="' + escapeHtml(m.id) + '" type="button">';
      html += '<div class="identity-avatar" style="background:' + m.color + '">' + escapeHtml(m.short) + '</div>';
      html += '<div class="identity-name">' + escapeHtml(m.name) + '</div>';
      html += '<div class="identity-meta">' + escapeHtml(meta) + '</div>';
      html += '</button>';
    });
    $('identity-grid').innerHTML = html;

    if (app.currentMember) {
      $('btn-close-identity').classList.remove('hidden');
    } else {
      $('btn-close-identity').classList.add('hidden');
    }
  }

  // Tabs & Modals
  function switchTab(tabName) {
    app.activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tab-view').forEach(function (sec) {
      sec.classList.toggle('active', sec.id === 'view-' + tabName);
    });
    renderBottomCartBar();
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }

  function showIdentityPickStep() {
    app.pendingMember = null;
    $('identity-step-verify').classList.add('hidden');
    $('identity-step-pick').classList.remove('hidden');
  }

  function showIdentityVerifyStep(memberId) {
    const m = app.memberIndex[memberId];
    if (!m) return;
    app.pendingMember = memberId;

    const expected = '我是' + m.name;
    const avatarEl = $('verify-avatar');
    avatarEl.textContent = m.short;
    avatarEl.style.background = m.color;
    $('verify-title').textContent = '確認你是「' + m.name + '」';
    $('verify-prompt').innerHTML = '為避免誤選別人的菜單，請輸入 <span class="verify-phrase">' + escapeHtml(expected) + '</span>';
    $('verify-label').textContent = '請輸入：' + expected;

    const inputEl = $('identity-verify-input');
    const errEl = $('identity-verify-error');
    inputEl.value = '';
    inputEl.placeholder = expected;
    errEl.textContent = '';
    errEl.classList.add('hidden');

    $('identity-step-pick').classList.add('hidden');
    $('identity-step-verify').classList.remove('hidden');
    setTimeout(function () { inputEl.focus(); }, 30);
  }

  function submitIdentityVerify() {
    if (!app.pendingMember) return;
    const expected = '我是' + app.pendingMember;
    const inputEl = $('identity-verify-input');
    const errEl = $('identity-verify-error');
    const normalizedInput = inputEl.value.replace(/\s+/g, '').toLowerCase();
    const normalizedExpected = expected.replace(/\s+/g, '').toLowerCase();

    if (normalizedInput !== normalizedExpected) {
      errEl.textContent = '輸入內容不符，請輸入「' + expected + '」才能進入喔！';
      errEl.classList.remove('hidden');
      inputEl.focus();
      inputEl.select();
      return;
    }

    selectMember(app.pendingMember);
  }

  function openIdentityModal() {
    renderIdentityModalGrid();
    showIdentityPickStep();
    $('identity-modal').classList.remove('hidden');
  }

  function closeIdentityModal() {
    app.pendingMember = null;
    $('identity-modal').classList.add('hidden');
  }

  function selectMember(memberId) {
    app.currentMember = memberId;
    app.pendingMember = null;
    try {
      localStorage.setItem(STORAGE_MEMBER_KEY, memberId);
    } catch (e) {}
    closeIdentityModal();
    renderAll();
    showToast('歡迎「' + memberId + '」，可以開始點餐與點飲料囉！');
  }

  function ensureMemberSelected() {
    if (!app.currentMember) {
      openIdentityModal();
      showToast('請先點選你是哪一位朋友喔！');
      return false;
    }
    return true;
  }

  // Drink Modal Helpers
  function getSelectedDrinkSizeObj() {
    const item = app.modalItem;
    if (!item || !item.sizes) return { key: 'ONE', label: '', price: 0 };
    for (let i = 0; i < item.sizes.length; i++) {
      if (item.sizes[i].key === app.drinkSel.sizeKey) return item.sizes[i];
    }
    return item.sizes[0];
  }

  function computeDrinkUnitPrice() {
    const item = app.modalItem;
    if (!item) return 0;
    let unit = getSelectedDrinkSizeObj().price;
    if (!item.isRetail && item.allowToppings && app.drinkSel.toppings.length > 0) {
      app.drinkSel.toppings.forEach(function (tid) {
        if (app.toppingIndex[tid]) unit += app.toppingIndex[tid].price;
      });
    }
    return unit;
  }

  function buildDrinkPreviewText() {
    const item = app.modalItem;
    if (!item) return '';
    const sizeObj = getSelectedDrinkSizeObj();
    if (item.isRetail) return sizeObj.label || item.name;
    const parts = [];
    if (sizeObj.label) parts.push(sizeObj.label);
    if (app.drinkSel.teaBase) parts.push('茶底:' + app.drinkSel.teaBase);
    if (app.drinkSel.ice) parts.push(app.drinkSel.ice);
    if (app.drinkSel.sweetness) parts.push(app.drinkSel.sweetness);
    if (app.drinkSel.toppings.length > 0) {
      const names = app.drinkSel.toppings
        .map(function (tid) { return app.toppingIndex[tid] ? app.toppingIndex[tid].name : ''; })
        .filter(Boolean);
      if (names.length > 0) parts.push('+' + names.join('、'));
    }
    return parts.join(' / ');
  }

  function renderDrinkModalSections() {
    const item = app.modalItem;
    const drinkMenu = getStoreMenu('drink');
    const sizeGroup = $('drink-size-group');
    const teaGroup = $('drink-teabase-group');
    const iceGroup = $('drink-ice-group');
    const sweetGroup = $('drink-sweetness-group');
    const topGroup = $('drink-toppings-group');
    const preview = $('drink-preview-strip');

    const sizes = item.sizes || [];
    const isWarmOrHot = !item.isRetail && (app.drinkSel.ice.indexOf('溫飲') !== -1 || app.drinkSel.ice.indexOf('熱飲') !== -1);
    const hasMSize = sizes.some(function (s) { return s.key === 'M'; });

    let sizeHtml = '<div class="modifier-group-title">' + (item.isRetail ? '規格' : '容量') +
      (isWarmOrHot && hasMSize ? '<span class="modifier-hint">溫熱飲僅做中杯(M)</span>' : '') + '</div>';
    sizeHtml += '<div class="modifier-options">';
    sizes.forEach(function (s) {
      const disabledByHot = isWarmOrHot && hasMSize && s.key !== 'M';
      const selected = app.drinkSel.sizeKey === s.key ? ' selected' : '';
      const locked = disabledByHot ? ' locked' : '';
      sizeHtml += '<button class="mod-option-btn' + selected + locked + '" data-drink-size="' + escapeHtml(s.key) +
        '"' + (disabledByHot ? ' disabled' : '') + ' type="button">' +
        escapeHtml(s.label) + ' ' + formatPrice(s.price) + '</button>';
    });
    sizeHtml += '</div>';
    sizeGroup.innerHTML = sizeHtml;

    if (item.isRetail) {
      teaGroup.classList.add('hidden');
      iceGroup.classList.add('hidden');
      sweetGroup.classList.add('hidden');
      topGroup.classList.add('hidden');
      preview.classList.add('hidden');
      return;
    }

    if (Array.isArray(item.teaBases) && item.teaBases.length > 0) {
      let teaHtml = '<div class="modifier-group-title">茶底選擇</div><div class="modifier-options">';
      item.teaBases.forEach(function (tb) {
        const selected = app.drinkSel.teaBase === tb ? ' selected' : '';
        teaHtml += '<button class="mod-option-btn' + selected + '" data-drink-tea="' + escapeHtml(tb) + '" type="button">' + escapeHtml(tb) + '</button>';
      });
      teaHtml += '</div>';
      teaGroup.innerHTML = teaHtml;
      teaGroup.classList.remove('hidden');
    } else {
      teaGroup.classList.add('hidden');
    }

    const iceOpts = drinkMenu.iceOptions[item.iceMode || 'both'] || drinkMenu.iceOptions.both;
    let iceHint = '';
    if (item.iceMode === 'iceOnly') iceHint = '限冰飲';
    else if (item.iceMode === 'latteMinMicro') iceHint = '鮮奶茶最低微冰';
    else if (item.iceMode === 'fixed') iceHint = '此品項冰量固定';
    else if (item.iceMode === 'fixedWithHot') iceHint = '冰飲固定冰量，可改溫／熱飲(中杯)';

    let iceHtml = '<div class="modifier-group-title">冰量／溫度' +
      (iceHint ? '<span class="modifier-hint">' + escapeHtml(iceHint) + '</span>' : '') + '</div>';
    iceHtml += '<div class="modifier-options' + (iceOpts.length > 2 ? ' cols-3' : '') + '">';
    iceOpts.forEach(function (opt) {
      const selected = app.drinkSel.ice === opt ? ' selected' : '';
      const locked = iceOpts.length === 1 ? ' locked' : '';
      iceHtml += '<button class="mod-option-btn' + selected + locked + '" data-drink-ice="' + escapeHtml(opt) + '" type="button">' + escapeHtml(opt) + '</button>';
    });
    iceHtml += '</div>';
    iceGroup.innerHTML = iceHtml;
    iceGroup.classList.remove('hidden');

    let sweetHtml = '<div class="modifier-group-title">甜度' +
      (item.sweetnessFixed ? '<span class="modifier-hint">此品項糖量固定</span>' : '') + '</div>';
    if (item.sweetnessFixed) {
      sweetHtml += '<div class="modifier-options"><button class="mod-option-btn selected locked" type="button">糖量固定</button></div>';
    } else {
      sweetHtml += '<div class="modifier-options cols-3">';
      drinkMenu.sweetnessOptions.forEach(function (opt) {
        const selected = app.drinkSel.sweetness === opt ? ' selected' : '';
        sweetHtml += '<button class="mod-option-btn' + selected + '" data-drink-sweet="' + escapeHtml(opt) + '" type="button">' + escapeHtml(opt) + '</button>';
      });
      sweetHtml += '</div>';
    }
    sweetGroup.innerHTML = sweetHtml;
    sweetGroup.classList.remove('hidden');

    if (item.allowToppings) {
      let topHtml = '<div class="modifier-group-title">加料<span class="modifier-hint">可複選、可不選</span></div><div class="modifier-options">';
      drinkMenu.toppings.forEach(function (t) {
        const selected = app.drinkSel.toppings.indexOf(t.id) !== -1 ? ' selected' : '';
        topHtml += '<button class="mod-option-btn' + selected + '" data-drink-topping="' + escapeHtml(t.id) + '" type="button">' +
          escapeHtml(t.name) + ' +' + formatPrice(t.price) + '</button>';
      });
      topHtml += '</div>';
      topGroup.innerHTML = topHtml;
      topGroup.classList.remove('hidden');
    } else {
      topGroup.classList.add('hidden');
    }

    preview.textContent = '已選：' + buildDrinkPreviewText();
    preview.classList.remove('hidden');
  }

  function openItemModal(storeId, itemId) {
    if (!ensureMemberSelected()) return;
    const item = (app.storeItemIndex[storeId] || {})[String(itemId)];
    if (!item) return;

    const isDrink = storeId === 'drink';
    app.modalStore = storeId;
    app.modalItem = item;
    app.modalQty = 1;
    app.modalModifier = '';

    $('item-modal-title').textContent = item.name;
    $('item-modal-note').value = '';
    $('item-modal-note').placeholder = isDrink
      ? '例如：少冰塊碎、不要吸管（沒有可留空）'
      : '例如：小辣、不要蔥、幫我切（沒有可留空）';

    const modSection = $('item-modal-modifiers');
    const drinkSections = $('drink-modal-sections');

    if (isDrink) {
      modSection.classList.add('hidden');
      drinkSections.classList.remove('hidden');
      $('item-modal-subtitle').textContent = item.subtitle || '';

      const drinkMenu = getStoreMenu('drink');
      const sizes = item.sizes || [];
      let defaultSizeKey = sizes[0] ? sizes[0].key : 'ONE';
      for (let i = 0; i < sizes.length; i++) {
        if (sizes[i].key === 'L') {
          defaultSizeKey = 'L';
          break;
        }
      }
      const iceOpts = drinkMenu.iceOptions[item.iceMode || 'both'] || drinkMenu.iceOptions.both;
      const defaultIce = iceOpts.indexOf('微冰') !== -1 ? '微冰' : iceOpts[0];

      app.drinkSel = {
        sizeKey: defaultSizeKey,
        teaBase: (Array.isArray(item.teaBases) && item.teaBases.length > 0) ? item.teaBases[0] : '',
        ice: item.isRetail ? '' : defaultIce,
        sweetness: item.isRetail ? '' : (item.sweetnessFixed ? '糖量固定' : '三分糖'),
        toppings: []
      };

      renderDrinkModalSections();
    } else {
      drinkSections.classList.add('hidden');
      $('item-modal-subtitle').textContent = (item.price === 0 ? '免費 $0' : formatPrice(item.price)) +
        (item.subtitle ? '・' + item.subtitle : '');

      if (item.modifiers && item.modifiers.length > 0) {
        const group = item.modifiers[0];
        if (group.options && group.options.length > 0) {
          app.modalModifier = group.options[0].name;
          let html = '<div class="modifier-group-title">' + escapeHtml(group.groupName || '調味作法') + '</div>';
          html += '<div class="modifier-options">';
          group.options.forEach(function (opt, idx) {
            html += '<button class="mod-option-btn' + (idx === 0 ? ' selected' : '') +
              '" data-mod-opt="' + escapeHtml(opt.name) + '" type="button">' + escapeHtml(opt.name) + '</button>';
          });
          html += '</div>';
          modSection.innerHTML = html;
          modSection.classList.remove('hidden');
        } else {
          modSection.classList.add('hidden');
        }
      } else {
        modSection.classList.add('hidden');
      }
    }

    updateItemModalPrice();
    $('item-modal').classList.remove('hidden');
  }

  function updateItemModalPrice() {
    if (!app.modalItem) return;
    $('item-qty-value').textContent = String(app.modalQty);
    $('confirm-member-name').textContent = app.currentMember || '';

    const unitPrice = app.modalStore === 'drink'
      ? computeDrinkUnitPrice()
      : (app.modalItem.price || 0);
    const sum = unitPrice * app.modalQty;
    $('confirm-item-price').textContent = sum === 0 ? '免費' : formatPrice(sum);
  }

  function closeItemModal() {
    $('item-modal').classList.add('hidden');
    app.modalItem = null;
  }

  function openConfirmModal(title, message, onConfirm) {
    $('confirm-title').textContent = title;
    $('confirm-message').textContent = message;
    const pwInput = $('reset-password-input');
    const pwErr = $('reset-password-error');
    pwInput.value = '';
    pwErr.textContent = '';
    pwErr.classList.add('hidden');
    app.confirmCallback = onConfirm;
    $('confirm-modal').classList.remove('hidden');
    setTimeout(function () { pwInput.focus(); }, 30);
  }

  function closeConfirmModal() {
    $('confirm-modal').classList.add('hidden');
    app.confirmCallback = null;
  }

  // Server state mutations
  function applyState(nextState) {
    if (!nextState) return;
    if (app.state && typeof nextState.version === 'number' && nextState.version < app.state.version) {
      return;
    }
    app.state = nextState;
    renderAll();
  }

  function addItemToServer(storeId, payload) {
    const fullPayload = Object.assign({ store: storeId }, payload);
    return apiPost('/api/orders/add', fullPayload).then(function (res) {
      applyState(res.state);
      const item = (app.storeItemIndex[storeId] || {})[String(payload.itemId)];
      showToast('已加入：' + (item ? item.name : '品項') + ' ×' + (payload.qty || 1));
    }).catch(function (err) {
      showToast('加入失敗：' + err.message);
    });
  }

  function updateEntryQty(storeId, member, entryId, qty) {
    return apiPost('/api/orders/update', {
      store: storeId,
      member: member,
      entryId: entryId,
      qty: qty
    }).then(function (res) {
      applyState(res.state);
    }).catch(function (err) {
      showToast('更新失敗：' + err.message);
    });
  }

  function removeEntry(storeId, member, entryId) {
    return apiPost('/api/orders/remove', {
      store: storeId,
      member: member,
      entryId: entryId
    }).then(function (res) {
      applyState(res.state);
      showToast('已移除該品項');
    }).catch(function (err) {
      showToast('刪除失敗：' + err.message);
    });
  }

  function setMemberDone(member, done) {
    return apiPost('/api/member/done', {
      member: member,
      done: done
    }).then(function (res) {
      applyState(res.state);
      showToast(done ? (member + '：我點好了！✓') : (member + ' 改回繼續點餐'));
    }).catch(function (err) {
      showToast('更新狀態失敗：' + err.message);
    });
  }

  function resetAllOrders(password) {
    return apiPost('/api/session/reset', { store: 'all', password: password }).then(function (res) {
      closeConfirmModal();
      applyState(res.state);
      showToast('已清空全部紀錄，可以開始新的一團囉！');
    }).catch(function (err) {
      const pwErr = $('reset-password-error');
      pwErr.textContent = err.message || '密碼錯誤，請重新輸入';
      pwErr.classList.remove('hidden');
      const pwInput = $('reset-password-input');
      pwInput.select();
      pwInput.focus();
    });
  }

  // Real-time Sync
  function setSyncStatus(online) {
    const dot = $('sync-dot');
    const txt = $('sync-text');
    if (online) {
      dot.classList.remove('offline');
      txt.textContent = '5人即時同步中';
    } else {
      dot.classList.add('offline');
      txt.textContent = '重新連線中…';
    }
  }

  function connectSSE() {
    if (typeof EventSource === 'undefined') {
      setSyncStatus(true);
      return;
    }
    if (app.eventSource) {
      app.eventSource.close();
    }
    const es = new EventSource('/api/events');
    app.eventSource = es;

    es.addEventListener('state', function (evt) {
      setSyncStatus(true);
      try {
        applyState(JSON.parse(evt.data));
      } catch (e) {}
    });

    es.onopen = function () { setSyncStatus(true); };
    es.onerror = function () { setSyncStatus(false); };
  }

  function startPollingFallback() {
    setInterval(function () {
      apiGet('/api/state').then(function (nextState) {
        setSyncStatus(true);
        if (!app.state || nextState.version !== app.state.version) {
          applyState(nextState);
        }
      }).catch(function () {
        setSyncStatus(false);
      });
    }, 5000);

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        apiGet('/api/state').then(function (nextState) {
          setSyncStatus(true);
          applyState(nextState);
        }).catch(function () {});
      }
    });
  }

  // Bind Menu Events for a Store
  function bindStoreMenuEvents(storeId) {
    const searchEl = $(storeId + '-search');
    const clearBtn = $('btn-clear-' + storeId + '-search');
    const chipsEl = $(storeId + '-category-chips');
    const listEl = $(storeId + '-menu-list');

    searchEl.addEventListener('input', function (e) {
      app.searchByStore[storeId] = e.target.value;
      clearBtn.classList.toggle('hidden', !e.target.value);
      renderMenuList(storeId);
    });

    clearBtn.addEventListener('click', function () {
      app.searchByStore[storeId] = '';
      searchEl.value = '';
      clearBtn.classList.add('hidden');
      renderMenuList(storeId);
    });

    chipsEl.addEventListener('click', function (e) {
      const chip = e.target.closest('[data-cat]');
      if (!chip) return;
      app.activeCategoryByStore[storeId] = chip.getAttribute('data-cat');
      renderCategoryChips(storeId);
      renderMenuList(storeId);
    });

    listEl.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const sid = btn.getAttribute('data-store') || storeId;

      if (action === 'quick-add') {
        if (!ensureMemberSelected()) return;
        addItemToServer(sid, {
          member: app.currentMember,
          itemId: btn.getAttribute('data-item-id'),
          qty: 1,
          modifier: '',
          note: ''
        });
      } else if (action === 'open-modal') {
        openItemModal(sid, btn.getAttribute('data-item-id'));
      } else if (action === 'quick-inc' || action === 'quick-dec') {
        if (!ensureMemberSelected()) return;
        const entryId = btn.getAttribute('data-entry-id');
        const qty = parseInt(btn.getAttribute('data-qty'), 10);
        updateEntryQty(sid, app.currentMember, entryId, qty);
      }
    });
  }

  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab'));
      });
    });

    // Header actions
    $('btn-switch-member').addEventListener('click', openIdentityModal);
    $('btn-done-toggle').addEventListener('click', function () {
      if (!app.currentMember) return;
      const stats = getMemberCombinedStats(app.currentMember);
      setMemberDone(app.currentMember, !stats.done);
    });

    // Identity modal (pick -> verify "我是XX")
    $('identity-grid').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-pick-member]');
      if (!btn) return;
      const picked = btn.getAttribute('data-pick-member');
      if (app.currentMember === picked) {
        closeIdentityModal();
        return;
      }
      showIdentityVerifyStep(picked);
    });

    $('btn-verify-back').addEventListener('click', showIdentityPickStep);
    $('btn-verify-confirm').addEventListener('click', submitIdentityVerify);
    $('identity-verify-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitIdentityVerify();
      } else {
        $('identity-verify-error').classList.add('hidden');
      }
    });

    $('btn-peek-summary').addEventListener('click', function () {
      closeIdentityModal();
      switchTab('summary');
    });

    $('btn-close-identity').addEventListener('click', closeIdentityModal);

    // Menu events for both tabs
    bindStoreMenuEvents('bbq');
    bindStoreMenuEvents('drink');

    // Bottom cart bar
    $('btn-goto-my-orders').addEventListener('click', function () {
      if (app.currentMember) app.peopleFilter = app.currentMember;
      renderPeopleView();
      switchTab('people');
    });

    $('btn-goto-summary').addEventListener('click', function () {
      switchTab('summary');
    });

    // People view events (only current member can edit)
    $('people-filter-pills').addEventListener('click', function (e) {
      const pill = e.target.closest('[data-person-filter]');
      if (!pill) return;
      app.peopleFilter = pill.getAttribute('data-person-filter');
      renderPeopleView();
    });

    $('people-grid').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const member = btn.getAttribute('data-member');
      const sid = btn.getAttribute('data-store');

      if (!app.currentMember || member !== app.currentMember) return;

      if (action === 'member-qty') {
        const entryId = btn.getAttribute('data-entry-id');
        const qty = parseInt(btn.getAttribute('data-qty'), 10);
        updateEntryQty(sid, member, entryId, qty);
      } else if (action === 'member-remove') {
        removeEntry(sid, member, btn.getAttribute('data-entry-id'));
      } else if (action === 'continue-bbq') {
        switchTab('bbq');
      } else if (action === 'continue-drink') {
        switchTab('drink');
      } else if (action === 'toggle-member-done') {
        setMemberDone(member, btn.getAttribute('data-done') === 'true');
      }
    });

    // Summary actions
    $('btn-reset-session').addEventListener('click', function () {
      openConfirmModal(
        '清空全部 5 人的烤串與飲料紀錄？',
        '這會把 Pete、莊妹、阿龍、大吉、宸恩目前的點菜與飲料紀錄全部歸零，確定要清空重新開團嗎？',
        resetAllOrders
      );
    });

    // BBQ Modifier Modal clicks
    $('item-modal-modifiers').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-mod-opt]');
      if (!btn) return;
      app.modalModifier = btn.getAttribute('data-mod-opt');
      $('item-modal-modifiers').querySelectorAll('.mod-option-btn').forEach(function (b) {
        b.classList.toggle('selected', b === btn);
      });
    });

    // Drink Modal clicks
    $('drink-modal-sections').addEventListener('click', function (e) {
      const sizeBtn = e.target.closest('[data-drink-size]');
      if (sizeBtn && !sizeBtn.disabled) {
        app.drinkSel.sizeKey = sizeBtn.getAttribute('data-drink-size');
        renderDrinkModalSections();
        updateItemModalPrice();
        return;
      }

      const teaBtn = e.target.closest('[data-drink-tea]');
      if (teaBtn) {
        app.drinkSel.teaBase = teaBtn.getAttribute('data-drink-tea');
        renderDrinkModalSections();
        return;
      }

      const iceBtn = e.target.closest('[data-drink-ice]');
      if (iceBtn) {
        const nextIce = iceBtn.getAttribute('data-drink-ice');
        app.drinkSel.ice = nextIce;
        if (nextIce.indexOf('溫飲') !== -1 || nextIce.indexOf('熱飲') !== -1) {
          const sizes = (app.modalItem && app.modalItem.sizes) || [];
          for (let i = 0; i < sizes.length; i++) {
            if (sizes[i].key === 'M') {
              app.drinkSel.sizeKey = 'M';
              break;
            }
          }
        }
        renderDrinkModalSections();
        updateItemModalPrice();
        return;
      }

      const sweetBtn = e.target.closest('[data-drink-sweet]');
      if (sweetBtn) {
        app.drinkSel.sweetness = sweetBtn.getAttribute('data-drink-sweet');
        renderDrinkModalSections();
        return;
      }

      const topBtn = e.target.closest('[data-drink-topping]');
      if (topBtn) {
        const tid = topBtn.getAttribute('data-drink-topping');
        const idx = app.drinkSel.toppings.indexOf(tid);
        if (idx === -1) app.drinkSel.toppings.push(tid);
        else app.drinkSel.toppings.splice(idx, 1);
        renderDrinkModalSections();
        updateItemModalPrice();
      }
    });

    // Item Modal qty & confirm
    $('item-qty-minus').addEventListener('click', function () {
      if (app.modalQty > 1) {
        app.modalQty -= 1;
        updateItemModalPrice();
      }
    });

    $('item-qty-plus').addEventListener('click', function () {
      if (app.modalQty < 99) {
        app.modalQty += 1;
        updateItemModalPrice();
      }
    });

    $('btn-confirm-add-item').addEventListener('click', function () {
      if (!app.modalItem || !app.currentMember) return;
      const note = $('item-modal-note').value.trim();
      const storeId = app.modalStore;
      const itemId = app.modalItem.id;
      const qty = app.modalQty;

      if (storeId === 'drink') {
        const payload = {
          member: app.currentMember,
          itemId: itemId,
          qty: qty,
          sizeKey: app.drinkSel.sizeKey,
          teaBase: app.drinkSel.teaBase,
          ice: app.drinkSel.ice,
          sweetness: app.drinkSel.sweetness,
          toppings: app.drinkSel.toppings.slice(),
          note: note
        };
        closeItemModal();
        addItemToServer('drink', payload);
      } else {
        const modifier = app.modalModifier;
        closeItemModal();
        addItemToServer('bbq', {
          member: app.currentMember,
          itemId: itemId,
          qty: qty,
          modifier: modifier,
          note: note
        });
      }
    });

    $('btn-close-item-modal').addEventListener('click', closeItemModal);
    $('item-modal').addEventListener('click', function (e) {
      if (e.target === $('item-modal')) closeItemModal();
    });

    // Confirm Modal (Password-Protected Reset)
    function submitResetConfirm() {
      const pwInput = $('reset-password-input');
      const pwErr = $('reset-password-error');
      const pw = pwInput.value.trim();
      if (!pw) {
        pwErr.textContent = '請輸入管理密碼';
        pwErr.classList.remove('hidden');
        pwInput.focus();
        return;
      }
      if (typeof app.confirmCallback === 'function') {
        app.confirmCallback(pw);
      }
    }

    $('btn-confirm-cancel').addEventListener('click', closeConfirmModal);
    $('btn-confirm-ok').addEventListener('click', submitResetConfirm);
    $('reset-password-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitResetConfirm();
      } else {
        $('reset-password-error').classList.add('hidden');
      }
    });
  }

  // Bootstrap
  function init() {
    bindEvents();

    Promise.all([apiGet('/api/menu'), apiGet('/api/state')]).then(function (results) {
      app.data = results[0];
      app.state = results[1];

      app.data.members.forEach(function (m) {
        app.memberIndex[m.id] = m;
      });

      if (app.data.stores.drink && Array.isArray(app.data.stores.drink.toppings)) {
        app.data.stores.drink.toppings.forEach(function (t) {
          app.toppingIndex[t.id] = t;
        });
      }

      ['bbq', 'drink'].forEach(function (sid) {
        const storeMenu = app.data.stores[sid];
        if (!storeMenu) return;
        storeMenu.categories.forEach(function (cat, catIdx) {
          cat.items.forEach(function (item, itemIdx) {
            app.storeItemIndex[sid][String(item.id)] = Object.assign({}, item, {
              categoryId: cat.id,
              categoryName: cat.name,
              categoryIcon: cat.icon || (sid === 'drink' ? '🧋' : '🍢'),
              sortOrder: catIdx * 1000 + itemIdx
            });
          });
        });
      });

      // Store links & hours
      const bbqStore = app.data.stores.bbq.store;
      const drinkStore = app.data.stores.drink.store;
      $('bbq-store-hours').textContent = bbqStore.businessHours || '';
      $('bbq-link-inline').href = bbqStore.url;
      $('btn-open-bbq').href = bbqStore.url;
      $('drink-store-hours').textContent = drinkStore.businessHours || '';
      $('drink-link-inline').href = drinkStore.url;
      $('btn-open-drink').href = drinkStore.url;

      try {
        const savedMember = localStorage.getItem(STORAGE_MEMBER_KEY);
        if (savedMember && app.memberIndex[savedMember]) {
          app.currentMember = savedMember;
        }
      } catch (e) {}

      renderAll();

      if (!app.currentMember) {
        openIdentityModal();
      }

      connectSSE();
      startPollingFallback();
    }).catch(function (err) {
      showToast('載入資料失敗，請重新整理頁面');
      console.error(err);
    });
  }

  init();
})();
