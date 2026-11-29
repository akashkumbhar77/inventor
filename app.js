const seedProducts = [
  { id: 'p1', name: 'iPhone 15', detail: '128 GB · Black', sku: 'APL-IP15-128-BLK', category: 'Smartphones', price: 69900, cost: 59800, stocks: [12, 8], reorder: 6, sold: 18, icon: 'smartphone', color: 'blue' },
  { id: 'p2', name: 'Samsung Galaxy S24', detail: '256 GB · Onyx Black', sku: 'SAM-S24-256-BLK', category: 'Smartphones', price: 74999, cost: 64500, stocks: [4, 3], reorder: 5, sold: 14, icon: 'smartphone', color: 'lavender' },
  { id: 'p3', name: 'Sony WH-1000XM5', detail: 'Wireless headphones · Black', sku: 'SNY-XM5-BLK', category: 'Audio', price: 29990, cost: 23800, stocks: [8, 6], reorder: 4, sold: 9, icon: 'headphones', color: 'peach' },
  { id: 'p4', name: 'MacBook Air M3', detail: '13-inch · 256 GB · Midnight', sku: 'APL-MBA-M3-256', category: 'Laptops', price: 114900, cost: 98500, stocks: [3, 2], reorder: 3, sold: 7, icon: 'laptop', color: 'mint' },
  { id: 'p5', name: 'JBL Flip 6', detail: 'Portable speaker · Blue', sku: 'JBL-FLIP6-BLU', category: 'Audio', price: 9999, cost: 7200, stocks: [15, 11], reorder: 5, sold: 12, icon: 'speaker', color: 'yellow' },
  { id: 'p6', name: 'Apple Watch SE', detail: '40 mm · Starlight', sku: 'APL-AWSE-40-SL', category: 'Wearables', price: 29900, cost: 24900, stocks: [6, 4], reorder: 4, sold: 6, icon: 'watch', color: 'rose' },
  { id: 'p7', name: 'Anker 20W Charger', detail: 'USB-C · White', sku: 'ANK-20W-WHT', category: 'Accessories', price: 1499, cost: 850, stocks: [24, 18], reorder: 8, sold: 22, icon: 'plug', color: 'mint' },
  { id: 'p8', name: 'Samsung Galaxy Buds2 Pro', detail: 'Graphite', sku: 'SAM-BUDS2-GPH', category: 'Audio', price: 17999, cost: 13500, stocks: [2, 5], reorder: 4, sold: 8, icon: 'headphones', color: 'lavender' }
];

const seedActivity = [
  { type: 'sale', title: 'Sale completed', detail: 'iPhone 15 and 1 other item', branch: 'Koregaon Park', amount: 71399, time: '10 min ago' },
  { type: 'receive', title: 'Stock received', detail: 'JBL Flip 6 · 8 units', branch: 'Baner', time: '42 min ago' },
  { type: 'sale', title: 'Sale completed', detail: 'Sony WH-1000XM5', branch: 'Koregaon Park', amount: 29990, time: '1 hr ago' },
  { type: 'transfer', title: 'Transfer completed', detail: 'Apple Watch SE · 3 units', branch: 'Baner', time: '2 hrs ago' }
];

const STORAGE_KEY = 'stockroom-demo-v1';
const defaultState = () => ({ products: structuredClone(seedProducts), activity: structuredClone(seedActivity), sales: [], orders: [], branch: 'all' });
let state;
try {
  state = JSON.parse(localStorage.getItem(STORAGE_KEY)) || defaultState();
} catch {
  state = defaultState();
}
const save = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
const money = value => `₹${Number(value).toLocaleString('en-IN')}`;
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const branchNames = ['Koregaon Park', 'Baner'];
const branchIndex = () => state.branch === 'Baner' ? 1 : 0;
const visibleStock = product => state.branch === 'all' ? product.stocks[0] + product.stocks[1] : product.stocks[branchIndex()];
const isLow = product => state.branch === 'all' ? product.stocks.some(stock => stock <= product.reorder) : visibleStock(product) <= product.reorder;
const activityNow = (type, title, detail, branch, amount) => ({ type, title, detail, branch, amount, time: 'Just now' });

let currentView = 'overview';
let cart = [];
let billingBranch = state.branch === 'Baner' ? 1 : 0;
let search = '';
let category = 'all';
const main = document.querySelector('#main-content');
const icons = () => window.lucide?.createIcons();
const icon = name => `<i data-lucide="${name}"></i>`;
const toast = message => {
  const element = document.querySelector('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 2600);
};
const productIcon = product => `<span class="product-icon ${product.color}">${icon(product.icon)}</span>`;
const productCell = product => `<div class="product-cell">${productIcon(product)}<span><span class="product-name">${escapeHtml(product.name)}</span><span class="product-detail" style="display:block">${escapeHtml(product.detail)}</span></span></div>`;
const status = product => {
  const stock = visibleStock(product);
  if (!stock) return '<span class="status out">Out of stock</span>';
  return isLow(product) ? '<span class="status low">Low stock</span>' : '<span class="status good">In stock</span>';
};
const heading = (eyebrow, title, subtitle, actions = '') => `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${actions}</div></div>`;
const navButton = (view, text, iconName = 'arrow-right', className = 'text-button') => `<button class="${className}" data-go="${view}">${text} ${icon(iconName)}</button>`;
const filteredProducts = () => state.products.filter(product => {
  const matchesSearch = `${product.name} ${product.detail} ${product.sku}`.toLowerCase().includes(search.toLowerCase());
  return matchesSearch && (category === 'all' || product.category === category);
});
const table = products => `<div class="table-wrap"><table><thead><tr><th>Product</th><th>SKU</th><th>Category</th><th>Stock</th><th>Price</th><th>Status</th></tr></thead><tbody>${products.length ? products.map(product => `<tr><td>${productCell(product)}</td><td class="sku">${escapeHtml(product.sku)}</td><td>${escapeHtml(product.category)}</td><td><span class="stock-number">${visibleStock(product)}</span> units</td><td>${money(product.price)}</td><td>${status(product)}</td></tr>`).join('') : '<tr><td colspan="6"><div class="empty-state">No products found.</div></td></tr>'}</tbody></table></div>`;
const activityList = (limit = 4) => {
  const activities = state.activity.filter(item => state.branch === 'all' || item.branch === state.branch).slice(0, limit);
  return activities.length ? activities.map(item => `<div class="activity-item"><span class="activity-icon ${item.type}">${icon(item.type === 'sale' ? 'shopping-bag' : item.type === 'receive' ? 'package-check' : 'arrow-left-right')}</span><span class="activity-content"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.detail)} · ${escapeHtml(item.branch)}</span></span><span class="activity-time">${escapeHtml(item.time)}</span></div>`).join('') : '<div class="empty-state">No activity at this branch yet.</div>';
};
const metric = (label, value, iconName, bottom) => `<div class="metric"><div class="metric-top"><span>${label}</span><span class="metric-icon">${icon(iconName)}</span></div><div class="metric-value">${value}</div><div class="metric-bottom">${bottom}</div></div>`;

function renderOverview() {
  const products = state.products;
  const lowProducts = products.filter(isLow);
  const sales = state.sales.filter(sale => state.branch === 'all' || sale.branch === state.branch);
  const revenue = sales.reduce((total, sale) => total + sale.total, 0);
  const inventoryValue = products.reduce((total, product) => total + visibleStock(product) * product.cost, 0);
  const attention = lowProducts.slice(0, 3).map(product => `<div class="attention-item">${productIcon(product)}<span><span class="product-name">${escapeHtml(product.name)}</span><span class="product-detail" style="display:block">${state.branch === 'all' ? product.stocks.map((stock, index) => stock <= product.reorder ? branchNames[index] : '').filter(Boolean).join(' & ') : escapeHtml(state.branch)}</span></span><span class="attention-qty">${state.branch === 'all' ? Math.min(...product.stocks) : visibleStock(product)} left<small>Needs attention</small></span></div>`).join('');
  const bars = [[36,52],[53,44],[44,60],[64,48],[55,69],[72,59],[64,78],[52,64],[77,71],[70,88],[84,74],[77,96]];
  main.innerHTML = `${heading('YOUR RETAIL, AT A GLANCE', 'Good to see you, Admin 👋', 'Here’s what’s happening across your stores today.', `<span class="date-label">${icon('calendar-days')} ${new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date())}</span>${navButton('billing', 'New sale', 'plus', 'button primary')}`)}
  <div class="overview-layout"><div class="left-column"><div class="metrics">
    ${metric('Demo sales', money(revenue), 'indian-rupee', '<strong>Live</strong> completed in this demo')}
    ${metric('Products', products.length, 'package-2', '<strong>In catalog</strong> across your stores')}
    ${metric('Stock value', money(inventoryValue), 'layers-3', 'At purchase cost')}
    ${metric('Low stock', lowProducts.length, 'triangle-alert', '<strong class="warning">Needs attention</strong> products')}
  </div><div class="panel chart-panel"><div class="chart-meta"><div><h2 class="section-title">Sales overview</h2><div class="section-subtitle">A little perspective on the week</div><div class="chart-total">₹4,82,450 <small>Sample data</small></div></div><span class="chart-range">Last 12 days</span></div><div class="chart" aria-label="Illustrative sample sales chart">${bars.map(pair => `<div class="bar-group"><span class="bar" style="height:${pair[0]}%"></span><span class="bar" style="height:${pair[1]}%"></span></div>`).join('')}</div><div class="chart-labels"><span>01</span><span>03</span><span>05</span><span>07</span><span>09</span><span>11</span><span>12</span></div><div class="chart-legend"><span><span class="legend-dot"></span>Koregaon Park</span><span><span class="legend-dot light"></span>Baner</span></div></div>
  <div class="section-head"><div><h2 class="section-title">Your inventory</h2><div class="section-subtitle">The products keeping your business moving</div></div>${navButton('inventory', 'View all products')}</div><div class="panel inventory-panel">${table(products.slice(0, 5))}<div class="table-footer">${navButton('inventory', 'See all inventory')}</div></div></div>
  <aside class="right-column"><div class="insight-card"><div class="insight-top">${icon('sparkles')} STOCKROOM INTELLIGENCE</div><h3>A smarter way to stay ahead.</h3><p>Spot what needs your attention and make your next move with confidence.</p>${navButton('insights', 'Explore insights', 'arrow-up-right', 'button primary')}</div>
  <div class="panel attention-panel"><div class="section-head"><div><h2 class="section-title">Needs attention</h2><div class="section-subtitle">A quick heads-up on stock</div></div><span class="count-badge">${lowProducts.length} low</span></div>${attention || '<div class="empty-state">Everything is well stocked.</div>'}<div class="attention-footer">${navButton('inventory', 'View inventory')}</div></div>
  <div class="panel activity-panel"><div class="section-head"><div><h2 class="section-title">Recent activity</h2><div class="section-subtitle">The latest from your stores</div></div>${navButton('activity', 'View all')}</div>${activityList()}</div></aside></div>`;
}

function renderInventory() {
  const categories = [...new Set(state.products.map(product => product.category))];
  main.innerHTML = `${heading('YOUR PRODUCT CATALOG', 'Inventory', 'A clear view of everything on your shelves.', `<button class="button" data-action="transfer">${icon('arrow-left-right')} Transfer stock</button><button class="button primary" data-action="add-product">${icon('plus')} Add product</button>`)}<div class="panel content-panel"><div class="toolbar"><label class="search-box">${icon('search')}<input id="product-search" placeholder="Search products or SKU" value="${escapeHtml(search)}"></label><select class="filter-select" id="category-filter" aria-label="Filter by category"><option value="all">All categories</option>${categories.map(item => `<option ${category === item ? 'selected' : ''}>${escapeHtml(item)}</option>`).join('')}</select></div><div id="inventory-table">${table(filteredProducts())}</div></div>`;
}

function renderBilling() {
  const selectedProducts = filteredProducts();
  const total = cart.reduce((sum, item) => sum + state.products.find(product => product.id === item.id).price * item.quantity, 0);
  main.innerHTML = `${heading('POINT OF SALE', 'Make a sale', 'A simple checkout for your everyday transactions.')}<div class="notice">${icon('info')} Demo checkout only. Taxes, payment processing and printable invoices are not included.</div><div class="workspace-grid"><div class="panel content-panel"><div class="toolbar"><label class="search-box">${icon('search')}<input id="product-search" placeholder="Find a product" value="${escapeHtml(search)}"></label><select id="billing-branch" class="filter-select" aria-label="Sale branch">${branchNames.map((name, index) => `<option value="${index}" ${billingBranch === index ? 'selected' : ''}>${name}</option>`).join('')}</select></div><div class="catalog-grid">${selectedProducts.map(product => `<button class="catalog-item" data-add-cart="${product.id}">${productIcon(product)}<div class="product-name">${escapeHtml(product.name)}</div><div class="product-detail">${escapeHtml(product.detail)}</div><div class="price">${money(product.price)}</div><div class="available">${product.stocks[billingBranch]} available</div></button>`).join('') || '<div class="empty-state">No products found.</div>'}</div></div><div class="panel content-panel"><div class="section-head"><div><h2 class="section-title">Current sale</h2><div class="section-subtitle">${branchNames[billingBranch]}</div></div><span class="count-badge">${cart.reduce((sum, item) => sum + item.quantity, 0)} items</span></div>${cart.length ? cart.map(item => { const product = state.products.find(entry => entry.id === item.id); return `<div class="cart-line"><div><strong>${escapeHtml(product.name)}</strong><small>${money(product.price)} each</small></div><div class="qty-control"><button data-cart-minus="${item.id}" aria-label="Remove one ${escapeHtml(product.name)}">−</button><span>${item.quantity}</span><button data-add-cart="${item.id}" aria-label="Add one ${escapeHtml(product.name)}">+</button></div></div>`; }).join('') : `<div class="empty-state">${icon('shopping-bag')}Your sale is empty.<br>Select a product to get started.</div>`}<div class="total-row"><span>Total</span><span>${money(total)}</span></div><button class="button primary wide" data-action="checkout" ${cart.length ? '' : 'disabled'}>${icon('check')} Complete sale</button><p class="hint">Completing a sale updates this branch’s demo stock.</p></div></div>`;
}

function renderReceiving() {
  main.innerHTML = `${heading('KEEP STOCK MOVING', 'Stock receiving', 'Record products arriving at your stores.')}<div class="workspace-grid"><div class="panel content-panel"><div class="section-head"><div><h2 class="section-title">Record a delivery</h2><div class="section-subtitle">Add received units to a branch</div></div></div><form id="receive-form"><div class="form-grid"><label class="field full">Product<select name="product" required>${state.products.map(product => `<option value="${product.id}">${escapeHtml(product.name)} · ${escapeHtml(product.detail)}</option>`).join('')}</select></label><label class="field">Receiving branch<select name="branch">${branchNames.map((name, index) => `<option value="${index}" ${state.branch === name ? 'selected' : ''}>${name}</option>`).join('')}</select></label><label class="field">Quantity received<input name="quantity" type="number" min="1" max="10000" value="1" required></label><label class="field full">Supplier / reference <span class="hint">Optional</span><input name="reference" placeholder="e.g. Delivery from Bright Electronics"></label></div><div class="form-actions"><button class="button primary" type="submit">${icon('package-check')} Add to inventory</button></div></form></div><div class="panel content-panel"><h2 class="section-title">Recent stock movements</h2><div class="section-subtitle">Your latest updates</div>${activityList(6)}</div></div>`;
}

function renderActivity() {
  main.innerHTML = `${heading('A LITTLE HISTORY', 'Activity', 'Keep track of the movements across your stores.')}<div class="panel content-panel"><div class="section-head"><div><h2 class="section-title">All activity</h2><div class="section-subtitle">Sales, deliveries and transfers</div></div></div>${activityList(50)}</div>`;
}

function renderInsights() {
  const low = state.products.filter(isLow);
  const top = [...state.products].sort((first, second) => second.sold - first.sold)[0];
  const uneven = [...state.products].sort((first, second) => Math.abs(second.stocks[0] - second.stocks[1]) - Math.abs(first.stocks[0] - first.stocks[1]))[0];
  main.innerHTML = `${heading('A CLEARER WAY FORWARD', 'Insights for your shop', 'Small signals that can make a big difference.')}<div class="notice">${icon('sparkles')} AI feature preview: these suggestions use simple rules and sample sales data, not a connected AI model. Review them before taking action.</div><div class="insights-grid"><article class="panel recommendation"><span class="help-icon">${icon('package-search')}</span><h3>Stay ahead of low stock</h3><p>${low.length ? `<strong>${low.length} product${low.length === 1 ? '' : 's'}</strong> need attention in the selected branch view. Start with ${escapeHtml(low[0].name)}.` : 'Your products are above their reorder levels in this view.'}</p>${navButton('inventory', 'Review inventory')}</article><article class="panel recommendation"><span class="help-icon">${icon('trending-up')}</span><h3>Know what’s moving</h3><p><strong>${escapeHtml(top.name)}</strong> leads the sample sales history with ${top.sold} units sold. Consider keeping it well stocked.</p>${navButton('billing', 'Go to billing')}</article><article class="panel recommendation"><span class="help-icon">${icon('arrow-left-right')}</span><h3>Balance your branches</h3><p><strong>${escapeHtml(uneven.name)}</strong> has ${uneven.stocks[0]} units in Koregaon Park and ${uneven.stocks[1]} in Baner. Check demand before transferring.</p><button class="text-button" data-action="transfer">Transfer stock ${icon('arrow-right')}</button></article></div>`;
}

function render() {
  const titles = { overview: 'Overview', inventory: 'Inventory', billing: 'Billing', receiving: 'Stock receiving', activity: 'Activity', insights: 'AI insights' };
  document.querySelector('#breadcrumb').textContent = titles[currentView];
  document.querySelector('#branch-select').value = state.branch;
  document.querySelectorAll('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.view === currentView));
  ({ overview: renderOverview, inventory: renderInventory, billing: renderBilling, receiving: renderReceiving, activity: renderActivity, insights: renderInsights })[currentView]();
  icons();
}

function navigate(view) {
  if (!['overview', 'inventory', 'billing', 'receiving', 'activity', 'insights'].includes(view)) return;
  currentView = view;
  search = '';
  category = 'all';
  document.querySelector('#sidebar').classList.remove('open');
  render();
  window.scrollTo(0, 0);
}

function modal(title, content) {
  document.querySelector('#modal-root').innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="${title}"><div class="modal-head"><h2>${title}</h2><button class="icon-button" data-action="close-modal" aria-label="Close">${icon('x')}</button></div>${content}</div></div>`;
  icons();
  document.querySelector('.modal input, .modal select')?.focus();
}
const closeModal = () => { document.querySelector('#modal-root').innerHTML = ''; };

function showAddProduct() {
  modal('Add a product', `<form id="product-form"><div class="form-grid"><label class="field full">Product name<input name="name" required maxlength="80" placeholder="e.g. Wireless headphones"></label><label class="field">SKU<input name="sku" required maxlength="40" placeholder="e.g. WH-BLK-01"></label><label class="field">Category<select name="category"><option>Smartphones</option><option>Audio</option><option>Laptops</option><option>Wearables</option><option>Accessories</option><option>Other</option></select></label><label class="field full">Description<input name="detail" maxlength="80" placeholder="e.g. Black · 128 GB"></label><label class="field">Selling price (₹)<input name="price" type="number" min="0" step="0.01" required></label><label class="field">Purchase cost (₹)<input name="cost" type="number" min="0" step="0.01" required></label><label class="field">Koregaon Park stock<input name="stock0" type="number" min="0" value="0" required></label><label class="field">Baner stock<input name="stock1" type="number" min="0" value="0" required></label><label class="field full">Low-stock threshold per branch<input name="reorder" type="number" min="0" value="5" required></label></div><div class="form-actions"><button type="button" class="button" data-action="close-modal">Cancel</button><button class="button primary">Add product</button></div></form>`);
}

function showTransfer() {
  modal('Transfer stock', `<form id="transfer-form"><div class="notice">${icon('info')} Demo transfers are completed immediately. In a real system, dispatch and receipt should be separate.</div><div class="form-grid"><label class="field full">Product<select name="product">${state.products.map(product => `<option value="${product.id}">${escapeHtml(product.name)}</option>`).join('')}</select></label><label class="field">From<select name="from"><option value="0">Koregaon Park</option><option value="1">Baner</option></select></label><label class="field">Quantity<input type="number" name="quantity" min="1" value="1" required></label></div><p class="hint">Stock moves to the other branch.</p><div class="form-actions"><button type="button" class="button" data-action="close-modal">Cancel</button><button class="button primary">Complete transfer</button></div></form>`);
}

document.addEventListener('click', event => {
  const target = event.target.closest('button');
  if (!target) {
    if (event.target.classList.contains('modal-backdrop')) closeModal();
    return;
  }
  if (target.dataset.view || target.dataset.go) return navigate(target.dataset.view || target.dataset.go);
  if (target.id === 'menu-button') return document.querySelector('#sidebar').classList.toggle('open');
  if (target.id === 'reset-demo') {
    if (confirm('Reset all demo changes and restore the sample data?')) { state = defaultState(); cart = []; billingBranch = 0; save(); navigate('overview'); toast('Demo data restored'); }
    return;
  }
  if (target.dataset.addCart) {
    const product = state.products.find(item => item.id === target.dataset.addCart);
    const item = cart.find(entry => entry.id === product.id);
    if ((item?.quantity || 0) >= product.stocks[billingBranch]) return toast('No more stock available at this branch');
    if (item) item.quantity += 1; else cart.push({ id: product.id, quantity: 1 });
    return render();
  }
  if (target.dataset.cartMinus) {
    const item = cart.find(entry => entry.id === target.dataset.cartMinus);
    item.quantity -= 1;
    if (!item.quantity) cart = cart.filter(entry => entry !== item);
    return render();
  }
  if (target.dataset.action === 'close-modal') return closeModal();
  if (target.dataset.action === 'add-product') return showAddProduct();
  if (target.dataset.action === 'transfer') return showTransfer();
  if (target.dataset.action === 'checkout' && cart.length) {
    const total = cart.reduce((sum, item) => sum + state.products.find(product => product.id === item.id).price * item.quantity, 0);
    const detail = cart.map(item => `${state.products.find(product => product.id === item.id).name} × ${item.quantity}`).join(', ');
    cart.forEach(item => { state.products.find(product => product.id === item.id).stocks[billingBranch] -= item.quantity; });
    state.sales.unshift({ branch: branchNames[billingBranch], total, detail });
    state.activity.unshift(activityNow('sale', 'Sale completed', detail, branchNames[billingBranch], total));
    cart = []; save(); render(); toast(`Sale completed · ${money(total)}`);
  }
});

document.addEventListener('input', event => {
  if (event.target.id !== 'product-search') return;
  search = event.target.value;
  if (currentView === 'inventory') { document.querySelector('#inventory-table').innerHTML = table(filteredProducts()); icons(); }
  else { const position = event.target.selectionStart; render(); const field = document.querySelector('#product-search'); field.focus(); field.setSelectionRange(position, position); }
});
document.addEventListener('change', event => {
  if (event.target.id === 'branch-select') { state.branch = event.target.value; save(); render(); }
  if (event.target.id === 'category-filter') { category = event.target.value; render(); }
  if (event.target.id === 'billing-branch') { billingBranch = Number(event.target.value); cart = []; render(); toast('Sale branch changed'); }
});
document.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  if (form.id === 'receive-form') {
    const product = state.products.find(item => item.id === data.get('product'));
    const branch = Number(data.get('branch'));
    const quantity = Number(data.get('quantity'));
    product.stocks[branch] += quantity;
    state.activity.unshift(activityNow('receive', 'Stock received', `${product.name} · ${quantity} units${data.get('reference') ? ` · ${data.get('reference')}` : ''}`, branchNames[branch]));
    save(); render(); toast(`${quantity} units added to ${branchNames[branch]}`);
  }
  if (form.id === 'product-form') {
    const sku = data.get('sku').trim();
    if (state.products.some(product => product.sku.toLowerCase() === sku.toLowerCase())) return toast('That SKU already exists');
    const name = data.get('name').trim();
    if (!name || !sku) return toast('Product name and SKU are required');
    state.products.push({ id: `p-${Date.now()}`, name, detail: data.get('detail').trim() || 'Standard', sku, category: data.get('category'), price: Number(data.get('price')), cost: Number(data.get('cost')), stocks: [Number(data.get('stock0')), Number(data.get('stock1'))], reorder: Number(data.get('reorder')), sold: 0, icon: 'package-2', color: 'mint' });
    save(); closeModal(); render(); toast('Product added');
  }
  if (form.id === 'transfer-form') {
    const product = state.products.find(item => item.id === data.get('product'));
    const from = Number(data.get('from'));
    const to = from === 0 ? 1 : 0;
    const quantity = Number(data.get('quantity'));
    if (quantity > product.stocks[from]) return toast('Not enough stock in the sending branch');
    product.stocks[from] -= quantity; product.stocks[to] += quantity;
    state.activity.unshift(activityNow('transfer', 'Transfer completed', `${product.name} · ${quantity} units from ${branchNames[from]}`, branchNames[to]));
    save(); closeModal(); render(); toast('Transfer completed');
  }
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModal(); });
render();