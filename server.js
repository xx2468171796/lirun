const express = require('express');
const Database = require('better-sqlite3');
const cors = require('cors');
const path = require('path');
const https = require('https');

const app = express();
const PORT = 19001;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ==================== SQLite 初始化 ====================
const db = new Database(path.join(__dirname, 'profit.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS expense_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    remark TEXT DEFAULT '',
    type TEXT NOT NULL CHECK(type IN ('fixed', 'percent')),
    value REAL NOT NULL DEFAULT 0,
    quantity INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime'))
  )
`);

// 检查是否有默认数据，没有则插入
const count = db.prepare('SELECT COUNT(*) as c FROM expense_items').get();
if (count.c === 0) {
  const insertStmt = db.prepare(`
    INSERT INTO expense_items (name, description, remark, type, value, quantity, sort_order, is_default)
    VALUES (@name, @description, @remark, @type, @value, @quantity, @sort_order, @is_default)
  `);

  const defaults = [
    { name: '运营（获客）', description: '底薪 5000 元', remark: '人员', type: 'fixed', value: 5000, quantity: 1, sort_order: 1, is_default: 1 },
    { name: '销售（转化）', description: '底薪 2500 元 + 10% 项目提成', remark: '人员', type: 'fixed', value: 2500, quantity: 3, sort_order: 2, is_default: 1 },
    { name: '技术（落地）', description: '底薪 3500 元', remark: '人员', type: 'fixed', value: 3500, quantity: 1, sort_order: 3, is_default: 1 },
    { name: '场地租金', description: '场地租金', remark: '占营业额2%', type: 'percent', value: 2, quantity: 1, sort_order: 4, is_default: 1 },
    { name: '水电费', description: '日常水电费用', remark: '占营业额1%', type: 'percent', value: 1, quantity: 1, sort_order: 5, is_default: 1 },
    { name: '电商投放', description: '电商平台广告', remark: '占营业额7%', type: 'percent', value: 7, quantity: 1, sort_order: 6, is_default: 1 },
    { name: '安装落地费', description: '安装费用', remark: '占营业额6%', type: 'percent', value: 6, quantity: 1, sort_order: 7, is_default: 1 },
    { name: '总提成+激励', description: '销售提成及奖励', remark: '占营业额10%', type: 'percent', value: 10, quantity: 1, sort_order: 8, is_default: 1 },
    { name: '货物成本', description: '商品采购成本', remark: '占营业额38%', type: 'percent', value: 38, quantity: 1, sort_order: 9, is_default: 1 },
  ];

  const insertMany = db.transaction((items) => {
    for (const item of items) insertStmt.run(item);
  });
  insertMany(defaults);
  console.log('已插入默认支出项');
}

// ==================== 货币与汇率初始化 ====================
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS exchange_rates (
    from_currency TEXT NOT NULL,
    to_currency TEXT NOT NULL,
    rate REAL NOT NULL,
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (from_currency, to_currency)
  )
`);

// 默认设置: 输入货币=CNY, 输出货币=CNY
const defaultNotes = [
  '运营：底薪 5000 元，0-20万为1人，20-50万为2人',
  '销售：底薪 2500 元 + 10% 项目提成，0-20万为3人，20-50万为5人，>50万为10人',
  '技术：底薪 3500 元，营业额 0-10 万为 1 人，每增加 10 万新增 1 人',
  '百分比支出：根据营业额 × 对应百分比自动计算',
  '固定支出：单价 × 数量',
];
const settingsDefaults = [
  { key: 'input_currency', value: 'CNY' },
  { key: 'output_currency', value: 'CNY' },
  { key: 'auth_user', value: 'ankotti' },
  { key: 'auth_pass', value: 'ankotti' },
  { key: 'notes', value: JSON.stringify(defaultNotes) },
  { key: 'language', value: 'zh-CN' },
  { key: 'boss_salary', value: '6000' },
];
const upsertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
settingsDefaults.forEach(s => upsertSetting.run(s.key, s.value));

// 默认汇率 (基于 CNY 为基准)
const defaultRates = [
  // CNY -> X
  { from: 'CNY', to: 'CNY', rate: 1 },
  { from: 'CNY', to: 'USD', rate: 0.137 },
  { from: 'CNY', to: 'SGD', rate: 0.185 },
  { from: 'CNY', to: 'HKD', rate: 1.073 },
  { from: 'CNY', to: 'THB', rate: 4.72 },
  { from: 'CNY', to: 'EUR', rate: 0.126 },
  { from: 'CNY', to: 'VND', rate: 3450 },
  // USD -> X
  { from: 'USD', to: 'CNY', rate: 7.30 },
  { from: 'USD', to: 'USD', rate: 1 },
  { from: 'USD', to: 'SGD', rate: 1.35 },
  { from: 'USD', to: 'HKD', rate: 7.83 },
  { from: 'USD', to: 'THB', rate: 34.5 },
  { from: 'USD', to: 'EUR', rate: 0.92 },
  { from: 'USD', to: 'VND', rate: 25200 },
  // SGD -> X
  { from: 'SGD', to: 'CNY', rate: 5.41 },
  { from: 'SGD', to: 'USD', rate: 0.741 },
  { from: 'SGD', to: 'SGD', rate: 1 },
  { from: 'SGD', to: 'HKD', rate: 5.80 },
  { from: 'SGD', to: 'THB', rate: 25.6 },
  { from: 'SGD', to: 'EUR', rate: 0.682 },
  { from: 'SGD', to: 'VND', rate: 18700 },
  // HKD -> X
  { from: 'HKD', to: 'CNY', rate: 0.932 },
  { from: 'HKD', to: 'USD', rate: 0.128 },
  { from: 'HKD', to: 'SGD', rate: 0.172 },
  { from: 'HKD', to: 'HKD', rate: 1 },
  { from: 'HKD', to: 'THB', rate: 4.41 },
  { from: 'HKD', to: 'EUR', rate: 0.118 },
  { from: 'HKD', to: 'VND', rate: 3220 },
  // THB -> X
  { from: 'THB', to: 'CNY', rate: 0.212 },
  { from: 'THB', to: 'USD', rate: 0.029 },
  { from: 'THB', to: 'SGD', rate: 0.039 },
  { from: 'THB', to: 'HKD', rate: 0.227 },
  { from: 'THB', to: 'THB', rate: 1 },
  { from: 'THB', to: 'EUR', rate: 0.0267 },
  { from: 'THB', to: 'VND', rate: 730 },
  // EUR -> X
  { from: 'EUR', to: 'CNY', rate: 7.93 },
  { from: 'EUR', to: 'USD', rate: 1.087 },
  { from: 'EUR', to: 'SGD', rate: 1.466 },
  { from: 'EUR', to: 'HKD', rate: 8.50 },
  { from: 'EUR', to: 'THB', rate: 37.5 },
  { from: 'EUR', to: 'EUR', rate: 1 },
  { from: 'EUR', to: 'VND', rate: 27400 },
  // VND -> X
  { from: 'VND', to: 'CNY', rate: 0.00029 },
  { from: 'VND', to: 'USD', rate: 0.0000397 },
  { from: 'VND', to: 'SGD', rate: 0.0000535 },
  { from: 'VND', to: 'HKD', rate: 0.000311 },
  { from: 'VND', to: 'THB', rate: 0.00137 },
  { from: 'VND', to: 'EUR', rate: 0.0000365 },
  { from: 'VND', to: 'VND', rate: 1 },
  { from: 'VND', to: 'TWD', rate: 0.00127 },
  // TWD -> X
  { from: 'TWD', to: 'CNY', rate: 0.224 },
  { from: 'TWD', to: 'USD', rate: 0.0307 },
  { from: 'TWD', to: 'SGD', rate: 0.0414 },
  { from: 'TWD', to: 'HKD', rate: 0.240 },
  { from: 'TWD', to: 'THB', rate: 1.06 },
  { from: 'TWD', to: 'EUR', rate: 0.0283 },
  { from: 'TWD', to: 'VND', rate: 787 },
  { from: 'TWD', to: 'TWD', rate: 1 },
  // X -> TWD (add missing pairs)
  { from: 'CNY', to: 'TWD', rate: 4.46 },
  { from: 'USD', to: 'TWD', rate: 32.6 },
  { from: 'SGD', to: 'TWD', rate: 24.1 },
  { from: 'HKD', to: 'TWD', rate: 4.16 },
  { from: 'THB', to: 'TWD', rate: 0.945 },
  { from: 'EUR', to: 'TWD', rate: 35.4 },
];
const upsertRate = db.prepare('INSERT OR IGNORE INTO exchange_rates (from_currency, to_currency, rate) VALUES (?, ?, ?)');
defaultRates.forEach(r => upsertRate.run(r.from, r.to, r.rate));
console.log('汇率数据已初始化');

// ==================== 自动汇率更新 ====================
const SUPPORTED_CURRENCIES = ['CNY', 'USD', 'SGD', 'HKD', 'THB', 'EUR', 'VND', 'TWD'];
let lastRateUpdate = null;

function httpGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function fetchAndUpdateRates() {
  try {
    const data = await httpGet('https://open.er-api.com/v6/latest/USD');
    if (data.result !== 'success' || !data.rates) {
      console.error('汇率API返回异常:', data);
      return;
    }
    const usdRates = data.rates;
    const updateStmt = db.prepare(
      "INSERT OR REPLACE INTO exchange_rates (from_currency, to_currency, rate, updated_at) VALUES (?, ?, ?, datetime('now','localtime'))"
    );
    const updateAll = db.transaction(() => {
      for (const from of SUPPORTED_CURRENCIES) {
        for (const to of SUPPORTED_CURRENCIES) {
          if (!usdRates[from] || !usdRates[to]) continue;
          const rate = usdRates[to] / usdRates[from];
          updateStmt.run(from, to, Math.round(rate * 1000000) / 1000000);
        }
      }
    });
    updateAll();
    lastRateUpdate = new Date().toISOString();
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (\'last_rate_update\', ?)').run(lastRateUpdate);
    console.log(`汇率已更新: ${lastRateUpdate}`);
  } catch (e) {
    console.error('获取汇率失败:', e.message);
  }
}

// 启动时获取一次，之后每5分钟更新
fetchAndUpdateRates();
setInterval(fetchAndUpdateRates, 5 * 60 * 1000);

// 从数据库恢复上次更新时间
const savedUpdate = db.prepare("SELECT value FROM settings WHERE key='last_rate_update'").get();
if (savedUpdate) lastRateUpdate = savedUpdate.value;

// ==================== API 路由 ====================

// ---------- 认证 ----------
app.post('/api/auth', (req, res) => {
  const { username, password } = req.body;
  const storedUser = db.prepare("SELECT value FROM settings WHERE key='auth_user'").get();
  const storedPass = db.prepare("SELECT value FROM settings WHERE key='auth_pass'").get();
  if (username === storedUser?.value && password === storedPass?.value) {
    return res.json({ success: true });
  }
  res.status(401).json({ error: '用户名或密码错误' });
});

// ---------- 设置 ----------
app.get('/api/settings', (req, res) => {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('input_currency','output_currency','language','boss_salary')").all();
  const result = {};
  rows.forEach(r => { result[r.key] = r.value; });
  res.json(result);
});

app.put('/api/settings', (req, res) => {
  const { input_currency, output_currency, language, boss_salary } = req.body;
  if (input_currency) db.prepare("UPDATE settings SET value=? WHERE key='input_currency'").run(input_currency);
  if (output_currency) db.prepare("UPDATE settings SET value=? WHERE key='output_currency'").run(output_currency);
  if (language) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('language', ?)").run(language);
  if (boss_salary !== undefined) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('boss_salary', ?)").run(String(boss_salary));
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('input_currency','output_currency','language','boss_salary')").all();
  const result = {};
  rows.forEach(r => { result[r.key] = r.value; });
  res.json(result);
});

// ---------- 汇率 ----------
app.get('/api/rates', (req, res) => {
  const rates = db.prepare('SELECT * FROM exchange_rates').all();
  res.json(rates);
});

app.get('/api/rates/status', (req, res) => {
  res.json({ lastUpdate: lastRateUpdate, interval: '5min' });
});

app.put('/api/rates', (req, res) => {
  const { from_currency, to_currency, rate } = req.body;
  db.prepare('INSERT OR REPLACE INTO exchange_rates (from_currency, to_currency, rate, updated_at) VALUES (?, ?, ?, datetime("now","localtime"))').run(from_currency, to_currency, rate);
  res.json({ success: true });
});

// ---------- 货币列表 ----------
app.get('/api/currencies', (req, res) => {
  res.json([
    { code: 'CNY', name: '人民币', symbol: '¥' },
    { code: 'USD', name: '美元', symbol: '$' },
    { code: 'SGD', name: '新加坡元', symbol: 'S$' },
    { code: 'HKD', name: '港元', symbol: 'HK$' },
    { code: 'THB', name: '泰铢', symbol: '฿' },
    { code: 'EUR', name: '欧元', symbol: '€' },
    { code: 'VND', name: '越南盾', symbol: '₫' },
    { code: 'TWD', name: '新台币', symbol: 'NT$' },
  ]);
});

// ---------- 备注 ----------
app.get('/api/notes', (req, res) => {
  const row = db.prepare("SELECT value FROM settings WHERE key='notes'").get();
  res.json(row ? JSON.parse(row.value) : []);
});

app.put('/api/notes', (req, res) => {
  const { notes } = req.body;
  if (!Array.isArray(notes)) return res.status(400).json({ error: 'notes must be array' });
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('notes', ?)").run(JSON.stringify(notes));
  res.json(notes);
});

// 获取所有支出项
app.get('/api/expenses', (req, res) => {
  const items = db.prepare('SELECT * FROM expense_items ORDER BY sort_order ASC').all();
  res.json(items);
});

// 新增支出项
app.post('/api/expenses', (req, res) => {
  const { name, description, remark, type, value, quantity } = req.body;
  if (!name || !type) return res.status(400).json({ error: '名称和类型必填' });

  const maxOrder = db.prepare('SELECT MAX(sort_order) as m FROM expense_items').get();
  const sort_order = (maxOrder.m || 0) + 1;

  const result = db.prepare(`
    INSERT INTO expense_items (name, description, remark, type, value, quantity, sort_order, is_default)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
  `).run(name, description || '', remark || '', type, value || 0, quantity || 1, sort_order);

  const item = db.prepare('SELECT * FROM expense_items WHERE id = ?').get(result.lastInsertRowid);
  res.json(item);
});

// 更新支出项
app.put('/api/expenses/:id', (req, res) => {
  const { name, description, remark, type, value, quantity } = req.body;
  db.prepare(`
    UPDATE expense_items SET name=?, description=?, remark=?, type=?, value=?, quantity=?
    WHERE id=?
  `).run(name, description || '', remark || '', type, value || 0, quantity || 1, req.params.id);

  const item = db.prepare('SELECT * FROM expense_items WHERE id = ?').get(req.params.id);
  res.json(item);
});

// 删除支出项
app.delete('/api/expenses/:id', (req, res) => {
  db.prepare('DELETE FROM expense_items WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ==================== 启动服务 ====================
app.listen(PORT, () => {
  console.log(`服务已启动: http://localhost:${PORT}`);
});
