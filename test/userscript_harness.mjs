// userscript_harness.mjs —— 真执行油猴脚本 userscript/米家极客版-自动登录.user.js（node vm + 假 DOM）。
//
// 由 test/review_fixes_test.dart 通过 Process.run('node', …) 调起，输出 JSON：
//   { ok: true, results: [ {name, pass, detail} … ] }
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(
  path.join(here, '..', 'userscript', '米家极客版-自动登录.user.js'),
  'utf8',
);

/* ── 工具：按小米云 RC4 协议加密 device_list 响应 ── */
function rc4Bytes(keyBytes, dataBytes, skip) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + keyBytes[i % keyBytes.length]) & 255;
    const tmp = S[i]; S[i] = S[j]; S[j] = tmp;
  }
  const out = new Uint8Array(dataBytes.length);
  let ii = 0, jj = 0, k = 0;
  for (let c = 0; c < skip + dataBytes.length; c++) {
    ii = (ii + 1) & 255;
    jj = (jj + S[ii]) & 255;
    const tmp = S[ii]; S[ii] = S[jj]; S[jj] = tmp;
    const kb = S[(S[ii] + S[jj]) & 255];
    if (c >= skip) out[k++] = dataBytes[c - skip] ^ kb;
  }
  return Buffer.from(out);
}

function encryptDeviceList(bodyStr, list) {
  const params = new URLSearchParams(bodyStr);
  const ssec = Buffer.from(params.get('ssecurity'), 'base64');
  const nonce = Buffer.from(params.get('_nonce'), 'base64');
  const key = crypto.createHash('sha256').update(Buffer.concat([ssec, nonce])).digest();
  const plain = Buffer.from(JSON.stringify({ code: 0, result: { list } }), 'utf8');
  return rc4Bytes(key, plain, 1024).toString('base64');
}

/* ── 最小 DOM 模拟器 ── */
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag || 'DIV').toUpperCase();
    this.id = '';
    this.className = '';
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this._text = '';
    this.href = '';
    this.target = '';
    this.rel = '';
    this.title = '';
    this.type = '';
    this.checked = false;
    this.disabled = false;
    this.readOnly = false;
    this.value = '';
    this.focused = false;
    this.onclick = null;
    this.onchange = null;
    this.syntheticClicks = 0;
    this.nativeClickCalls = 0;
  }
  focus() { this.focused = true; }
  get textContent() {
    if (this.children.length) {
      return this.children.map((c) => c.textContent).join('');
    }
    return this._text;
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  appendChild(child) {
    if (child && typeof child === 'object') {
      child.parentNode = this;
      this.children.push(child);
    }
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(ev) {
    for (const fn of this.listeners[ev.type] || []) fn(ev);
    if (ev.type === 'click') this.syntheticClicks += 1;
    return true;
  }
  click() {
    this.nativeClickCalls += 1;
    if (typeof this.onclick === 'function') this.onclick();
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 30, height: 30 }; }
  findAll(pred, acc = []) {
    for (const c of this.children) {
      if (pred(c)) acc.push(c);
      if (c.findAll) c.findAll(pred, acc);
    }
    return acc;
  }
}

function makeSandbox({
  host = '192.168.31.1',
  initialPrefs = null,
  hasPinPad = true,
  pinInputs = [],
  hasGmCookie = true,
  cookieMap = {},
  windowOpenResult = {},
  onRequest,
}) {
  const gmStore = new Map();
  if (initialPrefs) gmStore.set('mijia_geek_prefs_v1', JSON.stringify(initialPrefs));
  const localStore = new Map();
  const docListeners = {};
  const moCallbacks = [];
  const body = new FakeElement('body');
  const origAppend = body.appendChild.bind(body);
  body.appendChild = (child) => {
    const res = origAppend(child);
    for (const cb of moCallbacks) {
      cb([{ target: body, addedNodes: [child], removedNodes: [] }]);
    }
    return res;
  };
  const docEl = new FakeElement('html');
  docEl.appendChild(body);

  let padActive = hasPinPad;
  const typedDigits = [];
  const pinNumbers = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((d) => {
    const el = new FakeElement('div');
    el.className = 'pin-number';
    el.textContent = d;
    el.addEventListener('click', () => {
      typedDigits.push(d);
      if (typedDigits.length >= 6) padActive = false;
    });
    return el;
  });

  const doc = {
    readyState: 'complete',
    title: '米家自动化极客版',
    hidden: false,
    body,
    documentElement: docEl,
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? '') }),
    getElementById: (id) => body.findAll((el) => el.id === id)[0] || null,
    querySelector: (sel) => {
      if (sel === 'input.pin-code-input') return pinInputs[0] || null;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '.pin-number') return padActive ? pinNumbers : [];
      if (sel === 'input.pin-code-input') return pinInputs;
      if (sel.includes('mgg-')) return body.findAll((el) => el.id && el.id.startsWith('mgg-'));
      return [];
    },
    addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
  };

  const requests = [];
  const cookieQueries = [];
  const openCalls = [];

  const timers = new Set();
  let timeOffset = 0;
  const FakeDate = class extends Date {
    constructor(...args) {
      if (args.length === 0) super(Date.now() + timeOffset);
      else super(...args);
    }
    static now() { return Date.now() + timeOffset; }
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    JSON, Date: FakeDate, Math, Promise, String, Number, Boolean, RegExp, Object, Array,
    Error, TypeError, URL, Uint8Array, Int32Array, DataView,
    encodeURIComponent,
    crypto: {
      getRandomValues(arr) {
        for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 3) & 255;
        return arr;
      },
    },
    setTimeout: (fn, delay) => {
      const id = setTimeout(fn, delay >= 4000 ? 25 : 1);
      timers.add(id);
      return id;
    },
    clearTimeout: (id) => { clearTimeout(id); timers.delete(id); },
    setInterval: (fn) => {
      const id = setInterval(fn, 2);
      timers.add(id);
      return id;
    },
    clearInterval: (id) => { clearInterval(id); timers.delete(id); },
    location: { hostname: host, href: `http://${host}:8086/` },
    document: doc,
    getComputedStyle: (el) => ({
      display: (el && el.style && el.style.display) || 'block',
      visibility: (el && el.style && el.style.visibility) || 'visible',
      opacity: (el && el.style && el.style.opacity) || '1',
    }),
    localStorage: {
      getItem: (k) => (localStore.has(k) ? localStore.get(k) : null),
      setItem: (k, v) => localStore.set(k, String(v)),
      removeItem: (k) => localStore.delete(k),
    },
    Event: class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } },
    InputEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init || {}); } },
    MouseEvent: class { constructor(type) { this.type = type; } },
    PointerEvent: class { constructor(type) { this.type = type; } },
    MutationObserver: class {
      constructor(cb) { this._cb = cb; }
      observe() { moCallbacks.push(this._cb); }
      disconnect() {}
    },
    HTMLInputElement: { prototype: {} },
    window: null,
    open(url, target) {
      openCalls.push({ url, target });
      return windowOpenResult;
    },
    GM_getValue: (k, d) => (gmStore.has(k) ? gmStore.get(k) : d),
    GM_setValue: (k, v) => gmStore.set(k, v),
    GM_deleteValue: (k) => gmStore.delete(k),
    GM_xmlhttpRequest: (opts) => {
      requests.push({ method: opts.method, url: opts.url, data: opts.data || '' });
      Promise.resolve().then(() => onRequest(opts)).then(
        (res) => opts.onload && opts.onload(res),
        (err) => opts.onerror && opts.onerror(err),
      );
    },
  };
  if (hasGmCookie) {
    sandbox.GM_cookie = {
      list(q, cb) {
        cookieQueries.push(q);
        const key = q.url || q.domain || '';
        const val = cookieMap[key] || '';
        cb(val ? [{ name: q.name, value: val }] : [], null);
      },
    };
  }
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: '米家极客版-自动登录.user.js' });

  return {
    ctx,
    doc,
    body,
    requests,
    cookieQueries,
    openCalls,
    typedDigits,
    pinNumbers,
    gmStore,
    setPadActive: (v) => { padActive = v; },
    setBodyText: (t) => { body._text = t; },
    advanceNow: (ms) => { timeOffset += ms; },
    emitMutation: (records) => { for (const cb of moCallbacks) cb(records); },
    emitVisibility: (hidden) => {
      doc.hidden = hidden;
      for (const fn of docListeners.visibilitychange || []) fn({ type: 'visibilitychange' });
    },
    cleanup: () => {
      for (const id of timers) { clearTimeout(id); clearInterval(id); }
      timers.clear();
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred, timeoutMs = 800) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await sleep(10);
  }
  return !!pred();
}
const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail: String(detail || '') });
}

/* ── 场景 1：冷启动 + 首次无 routerDid → 先换票再认设备再填码（不发空 did 请求）── */
{
  const ssec = Buffer.from('0123456789abcdef').toString('base64');
  const env = makeSandbox({
    hasPinPad: true,
    cookieMap: {
      'https://sts.api.mijia.tech/': 'tok_mijia_1',
      'https://sts.api.io.mi.com/': 'tok_xio_1',
    },
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=mijia')) {
        return { responseText: '&&&START&&&' + JSON.stringify({ result: 'ok', location: 'https://sts.api.mijia.tech/sts?t=1', ssecurity: ssec, userId: '1001', cUserId: 'cu1' }) };
      }
      if (opts.url.includes('serviceLogin?sid=xiaomiio')) {
        return { responseText: '&&&START&&&' + JSON.stringify({ result: 'ok', location: 'https://sts.api.io.mi.com/sts?t=2', ssecurity: ssec, userId: '1001', cUserId: 'cu1' }) };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: '', finalUrl: opts.url };
      }
      if (opts.url.includes('/app/home/device_list')) {
        return { responseText: encryptDeviceList(opts.data, [{ did: '998877', localip: '192.168.31.1', isOnline: true, model: 'xiaomi.router.ax' }]) };
      }
      if (opts.url.endsWith('/app/home/rpc/998877')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '123456' } }) };
      }
      return { responseText: 'not-found' };
    },
  });
  await waitUntil(() => env.typedDigits.length >= 6 && env.doc.getElementById('mgg-auto-login') === null);
  const emptyDidCalls = env.requests.filter((r) => r.url.endsWith('/app/home/rpc/'));
  const nativeClicks = env.pinNumbers.reduce((s, el) => s + el.nativeClickCalls, 0);
  const prefs = vm.runInContext('window.MGG.prefs()', env.ctx);
  check(
    '冷启动+首次无routerDid → 先换票再认设备并自动填码',
    emptyDidCalls.length === 0 &&
      env.typedDigits.join('') === '123456' &&
      prefs.routerDid === '998877' &&
      nativeClicks === 0 &&
      env.doc.getElementById('mgg-auto-login') === null,
    `emptyDid=${emptyDidCalls.length}, digits=${env.typedDigits.join('')}, did=${prefs.routerDid}, nativeClicks=${nativeClicks}`,
  );
  env.cleanup();
}

/* ── 场景 2 & 3：无 result 字段的未登录 JSON → 正确标红过期 → 去小米登录切回自动恢复并填码 ── */
{
  let loggedIn = false;
  const ssec = Buffer.from('abcdef0123456789').toString('base64');
  const env = makeSandbox({
    hasPinPad: true,
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        if (!loggedIn) {
          // 真实小米未登录响应：无 result 字段，仅带 qs/_sign/callback 与 code:0
          return { responseText: '&&&START&&&' + JSON.stringify({ qs: '%3Fsid%3Dmijia', _sign: 'abc', callback: 'https://sts.api.mijia.tech/sts', code: 0 }) };
        }
        const isXio = opts.url.includes('sid=xiaomiio');
        return {
          responseText: '&&&START&&&' + JSON.stringify({
            result: 'ok',
            location: isXio ? 'https://sts.api.io.mi.com/sts?ok=1' : 'https://sts.api.mijia.tech/sts?ok=1',
            ssecurity: ssec,
            userId: '2002',
            cUserId: 'cu2',
          }),
        };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: 'Set-Cookie: serviceToken=tok_hdr_2; Path=/\r\n' };
      }
      if (opts.url.includes('/app/home/device_list')) {
        return { responseText: encryptDeviceList(opts.data, [{ did: '556677', localip: '192.168.31.1', isOnline: true, model: 'xiaomi.gateway.hub1' }]) };
      }
      if (opts.url.endsWith('/app/home/rpc/556677')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '654321' } }) };
      }
      return { responseText: '{}' };
    },
  });
  await waitUntil(() => env.doc.getElementById('mgg-auto-login') !== null);
  const box1 = env.doc.getElementById('mgg-auto-login');
  const dot1 = env.doc.getElementById('mgg-auto-login-dot');
  const expired1 = vm.runInContext('window.MGG.isExpired()', env.ctx);
  const note1 = vm.runInContext('window.MGG.mintNote()', env.ctx);
  const boxText1 = box1 ? box1.textContent : '';
  check(
    '无result字段的小米未登录JSON → 正确标红过期且文案准确',
    expired1 === true &&
      note1 === 'not-logged-in' &&
      dot1 && dot1.style.background === '#d93025' &&
      boxText1.includes('去小米登录') &&
      !boxText1.includes('脚本内置的凭据也失效了'),
    `expired=${expired1}, note=${note1}, dot=${dot1?.style?.background}, text=${boxText1}`,
  );

  // 点击「去小米登录」→ 切离标签页 → 登录完成 → 切回标签页自动恢复并填码
  const glBtn = box1.findAll((el) => el.tagName === 'BUTTON' && el.textContent === '去小米登录')[0];
  glBtn.onclick();
  env.emitVisibility(true);
  loggedIn = true;
  env.emitVisibility(false);
  await waitUntil(() => env.typedDigits.length >= 6 && env.doc.getElementById('mgg-auto-login') === null);
  const reqCountAfterReturn = env.requests.length;
  // 再次切离并切回不应再重复请求
  env.emitVisibility(true);
  env.emitVisibility(false);
  await sleep(40);
  const expired2 = vm.runInContext('window.MGG.isExpired()', env.ctx);
  check(
    '点去小米登录切回标签页 → 自动刷新+自动认设备+自动填码且仅触发一次',
    env.openCalls.length === 1 &&
      env.typedDigits.join('') === '654321' &&
      expired2 === false &&
      env.doc.getElementById('mgg-auto-login') === null &&
      env.requests.length === reqCountAfterReturn,
    `digits=${env.typedDigits.join('')}, expired=${expired2}, panel=${!!env.doc.getElementById('mgg-auto-login')}, reqDelta=${env.requests.length - reqCountAfterReturn}`,
  );
  env.cleanup();
}

/* ── 场景 4：已登录页手动点「刷新登录态」且换了中枢设备 → 自动重认新设备并校验通过 ── */
{
  const ssec = Buffer.from('fedcba9876543210').toString('base64');
  const env = makeSandbox({
    hasPinPad: false,
    initialPrefs: { auto: true, routerDid: '111111' },
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        const isXio = opts.url.includes('sid=xiaomiio');
        return {
          responseText: '&&&START&&&' + JSON.stringify({
            result: 'ok',
            location: isXio ? 'https://sts.api.io.mi.com/sts' : 'https://sts.api.mijia.tech/sts',
            ssecurity: ssec,
            userId: '3003',
            cUserId: 'cu3',
          }),
        };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: 'Set-Cookie: serviceToken=tok_hdr_3; Path=/\r\n' };
      }
      if (opts.url.endsWith('/app/home/rpc/111111')) {
        return { responseText: JSON.stringify({ code: -2, message: 'device offline' }) };
      }
      if (opts.url.includes('/app/home/device_list')) {
        return { responseText: encryptDeviceList(opts.data, [{ did: '222222', localip: '192.168.31.1', isOnline: true, model: 'xiaomi.gateway.hub1' }]) };
      }
      if (opts.url.endsWith('/app/home/rpc/222222')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '246810' } }) };
      }
      return { responseText: '{}' };
    },
  });
  env.setBodyText('米家自动化极客版 自动化 中枢网关');
  await sleep(30);
  const code = await vm.runInContext('window.MGG.refresh()', env.ctx);
  const prefs = vm.runInContext('window.MGG.prefs()', env.ctx);
  const box = env.doc.getElementById('mgg-auto-login');
  const txt = box ? box.textContent : '';
  check(
    '已登录页刷新登录态+换中枢硬件 → 自动换新did且面板不暴露6位码明文',
    code === '246810' &&
      prefs.routerDid === '222222' &&
      txt.includes('取码校验通过') &&
      !txt.includes('246810'),
    `code=${code}, did=${prefs.routerDid}, text=${txt}`,
  );
  env.cleanup();
}

/* ── 场景 5：无 GM_cookie 且响应头无 Set-Cookie → 明确提示 Cookie 权限问题，不误标红 ── */
{
  const ssec = Buffer.from('1111222233334444').toString('base64');
  const env = makeSandbox({
    hasPinPad: true,
    hasGmCookie: false,
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        return { responseText: '&&&START&&&' + JSON.stringify({ result: 'ok', location: 'https://sts.api.mijia.tech/sts', ssecurity: ssec, userId: '4004', cUserId: 'cu4' }) };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: '' };
      }
      return { responseText: '{}' };
    },
  });
  await waitUntil(() => env.doc.getElementById('mgg-auto-login') !== null);
  const expired = vm.runInContext('window.MGG.isExpired()', env.ctx);
  const note = vm.runInContext('window.MGG.mintNote()', env.ctx);
  const box = env.doc.getElementById('mgg-auto-login');
  const txt = box ? box.textContent : '';
  check(
    '缺GM_cookie且无Set-Cookie → 提示Cookie权限而非误报登录过期',
    expired === false && note === 'no-gm-cookie-api' && txt.includes('Tampermonkey'),
    `expired=${expired}, note=${note}, text=${txt}`,
  );
  env.cleanup();
}

/* ── 场景 6：502 HTML 网关页 → 网络异常，不误报登录过期 ── */
{
  const env = makeSandbox({
    hasPinPad: true,
    onRequest() {
      return { responseText: '<html><body>502 Bad Gateway</body></html>' };
    },
  });
  await waitUntil(() => env.doc.getElementById('mgg-auto-login') !== null);
  const expired = vm.runInContext('window.MGG.isExpired()', env.ctx);
  const box = env.doc.getElementById('mgg-auto-login');
  const txt = box ? box.textContent : '';
  check(
    '502 HTML网关页 → 提示网络异常不误报登录过期',
    expired === false && txt.includes('网络异常') && !txt.includes('网络异常，暂时拿不到小米登录态（网络异常'),
    `expired=${expired}, text=${txt}`,
  );
  env.cleanup();
}

/* ── 场景 7：安全与交互边界（拒非小米重定向、弹窗拦截兜底链接、auto=false 手动立即登录）── */
{
  const ssec = Buffer.from('5555666677778888').toString('base64');
  let evilRedirect = true;
  const env = makeSandbox({
    hasPinPad: true,
    initialPrefs: { auto: false, routerDid: '777777' },
    windowOpenResult: null, // 模拟弹窗拦截
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        return {
          responseText: '&&&START&&&' + JSON.stringify({
            result: 'ok',
            location: evilRedirect ? 'https://evil-xiaomi.com/steal' : 'https://sts.api.mijia.tech/sts',
            ssecurity: ssec,
            userId: '5005',
            cUserId: 'cu5',
          }),
        };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: 'Set-Cookie: serviceToken=tok_ok_7; Path=/\r\n' };
      }
      if (opts.url.endsWith('/app/home/rpc/777777')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '789012' } }) };
      }
      return { responseText: '{}' };
    },
  });
  await sleep(30);
  // auto=false 时不会自动请求
  const autoReqCount = env.requests.length;

  // 1) 拒非小米域重定向
  let rejectedEvil = false;
  try { await vm.runInContext('window.MGG.refresh()', env.ctx); } catch (e) { rejectedEvil = true; }
  const hitEvil = env.requests.some((r) => r.url.includes('evil-xiaomi.com'));
  const noteEvil = vm.runInContext('window.MGG.mintNote()', env.ctx);

  // 2) 弹窗被拦截时「去小米登录」给出可点击直达链接
  const box = env.doc.getElementById('mgg-auto-login');
  const glBtn = box.findAll((el) => el.tagName === 'BUTTON' && el.textContent === '去小米登录')[0];
  glBtn.onclick();
  const link = box.findAll((el) => el.tagName === 'A')[0];

  // 3) auto=false 时手动点「立即登录」仍可触发填码
  evilRedirect = false;
  const loginBtn = box.findAll((el) => el.tagName === 'BUTTON' && el.textContent === '立即登录')[0];
  loginBtn.onclick();
  await waitUntil(() => env.typedDigits.length >= 6);

  check(
    '安全与交互边界（拒非小米域、弹窗拦截链接、关自动仍可手动登录）',
    autoReqCount === 0 &&
      rejectedEvil && !hitEvil && noteEvil === 'untrusted-redirect' &&
      link && link.href === 'https://account.xiaomi.com/pass/serviceLogin?sid=mijia' &&
      env.typedDigits.join('') === '789012',
    `autoReq=${autoReqCount}, evil=${hitEvil}, note=${noteEvil}, link=${link?.href}, digits=${env.typedDigits.join('')}`,
  );
  env.cleanup();
}

/* ── 场景 8：断连补码框多节点过滤隐藏 input + 重填同一个 6 位码时重置 React _valueTracker ── */
{
  const ssec = Buffer.from('6666777788889999').toString('base64');
  const hiddenInput = new FakeElement('input');
  hiddenInput.className = 'pin-code-input';
  hiddenInput.style.visibility = 'hidden';

  const activeInput = new FakeElement('input');
  activeInput.className = 'pin-code-input';
  activeInput.style.opacity = '0'; // 透明覆盖格子的受控 input 必须保留识别
  activeInput.value = '666888'; // 模拟上次已填过同一个 5 分钟有效码
  let trackerVal = '666888';
  activeInput._valueTracker = {
    getValue: () => trackerVal,
    setValue: (v) => { trackerVal = String(v); },
  };
  const reactAccepted = [];
  activeInput.addEventListener('input', () => {
    // 严格模拟 React：只有当前 value 与 _valueTracker 不同才触发 onChange
    if (activeInput.value !== trackerVal) {
      trackerVal = activeInput.value;
      reactAccepted.push(activeInput.value);
      if (activeInput.value === '666888') activeInput.style.display = 'none';
    }
  });

  const env = makeSandbox({
    hasPinPad: false,
    pinInputs: [hiddenInput, activeInput],
    initialPrefs: { auto: true, routerDid: '888888' },
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        return {
          responseText: '&&&START&&&' + JSON.stringify({
            result: 'ok',
            location: 'https://sts.api.mijia.tech/sts',
            ssecurity: ssec,
            userId: '8008',
            cUserId: 'cu8',
          }),
        };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: 'Set-Cookie: serviceToken=tok_ok_8; Path=/\r\n' };
      }
      if (opts.url.endsWith('/app/home/rpc/888888')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '666888' } }) };
      }
      return { responseText: '{}' };
    },
  });
  await waitUntil(() => activeInput.style.display === 'none' && env.doc.getElementById('mgg-auto-login') === null);
  check(
    '断连补码框跳过隐藏节点+重填同一6位码触发React onChange',
    hiddenInput.value === '' &&
      activeInput.focused === true &&
      reactAccepted.includes('') &&
      reactAccepted.includes('666888') &&
      activeInput.style.display === 'none',
    `hiddenVal=${hiddenInput.value}, focused=${activeInput.focused}, accepted=${JSON.stringify(reactAccepted)}`,
  );
  env.cleanup();
}

/* ── 场景 9：旧 routerDid 错绑另一台在线设备 → 9 秒超时不自激，退避重试前自动复核换对中枢并补码成功 ── */
{
  const ssec = Buffer.from('9999000011112222').toString('base64');
  const activeInput = new FakeElement('input');
  activeInput.className = 'pin-code-input';
  const submittedCodes = [];
  activeInput.addEventListener('input', () => {
    if (activeInput.value.length === 6) {
      submittedCodes.push(activeInput.value);
      // 只有正确中枢 222222 签发的码 999888 才放行，旧在线设备 111111 的 000000 不放行
      if (activeInput.value === '999888') {
        activeInput.style.display = 'none';
      }
    }
  });

  const env = makeSandbox({
    hasPinPad: false,
    pinInputs: [activeInput],
    initialPrefs: { auto: true, routerDid: '111111' },
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        const isXio = opts.url.includes('sid=xiaomiio');
        return {
          responseText: '&&&START&&&' + JSON.stringify({
            result: 'ok',
            location: isXio ? 'https://sts.api.io.mi.com/sts' : 'https://sts.api.mijia.tech/sts',
            ssecurity: ssec,
            userId: '9009',
            cUserId: 'cu9',
          }),
        };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: 'Set-Cookie: serviceToken=tok_ok_9; Path=/\r\n' };
      }
      if (opts.url.endsWith('/app/home/rpc/111111')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '000000' } }) };
      }
      if (opts.url.includes('/app/home/device_list')) {
        return {
          responseText: encryptDeviceList(opts.data, [
            { did: '111111', localip: '192.168.31.2', isOnline: true, model: 'xiaomi.router.old' },
            { did: '222222', localip: '192.168.31.1', isOnline: true, model: 'xiaomi.gateway.hub1' },
          ]),
        };
      }
      if (opts.url.endsWith('/app/home/rpc/222222')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '999888' } }) };
      }
      return { responseText: '{}' };
    },
  });
  await waitUntil(() => activeInput.style.display === 'none' && env.doc.getElementById('mgg-auto-login') === null, 2500);
  const prefs = vm.runInContext('window.MGG.prefs()', env.ctx);
  check(
    '旧routerDid在线取错码 → 9秒超时后自动复核换对中枢并补码进入',
    submittedCodes[0] === '000000' &&
      submittedCodes.includes('999888') &&
      prefs.routerDid === '222222' &&
      activeInput.style.display === 'none' &&
      env.doc.getElementById('mgg-auto-login') === null,
    `codes=${JSON.stringify(submittedCodes)}, did=${prefs.routerDid}, panel=${!!env.doc.getElementById('mgg-auto-login')}`,
  );
  env.cleanup();
}

/* ── 场景 10：连续3次失败暂停提示刷新网页 + 手动进入后自动解除暂停并收起面板 ── */
{
  const ssec = Buffer.from('aaaa1111bbbb2222').toString('base64');
  const activeInput = new FakeElement('input');
  activeInput.className = 'pin-code-input';
  let acceptAny = false;
  activeInput.addEventListener('input', () => {
    if (acceptAny && activeInput.value.length === 6) activeInput.style.display = 'none';
  });
  const env = makeSandbox({
    hasPinPad: false,
    pinInputs: [activeInput],
    initialPrefs: { auto: true, routerDid: '333333' },
    onRequest(opts) {
      if (opts.url.includes('serviceLogin?sid=')) {
        const isXio = opts.url.includes('sid=xiaomiio');
        return {
          responseText: '&&&START&&&' + JSON.stringify({
            result: 'ok',
            location: isXio ? 'https://sts.api.io.mi.com/sts' : 'https://sts.api.mijia.tech/sts',
            ssecurity: ssec,
            userId: '1010',
            cUserId: 'cu10',
          }),
        };
      }
      if (opts.url.startsWith('https://sts.api.')) {
        return { responseText: 'ok', responseHeaders: 'Set-Cookie: serviceToken=tok_ok_10; Path=/\r\n' };
      }
      if (opts.url.includes('/app/home/device_list')) {
        return { responseText: encryptDeviceList(opts.data, [{ did: '333333', localip: '192.168.31.1', isOnline: true, model: 'xiaomi.gateway.hub1' }]) };
      }
      if (opts.url.endsWith('/app/home/rpc/333333')) {
        return { responseText: JSON.stringify({ code: 0, result: { passcode: '112233' } }) };
      }
      return { responseText: '{}' };
    },
  });
  // 等待 3 次失败进入暂停态（setInterval 2ms × 30 轮 ≈ 60ms × 3）
  await waitUntil(() => {
    const b = env.doc.getElementById('mgg-auto-login');
    return b && b.textContent.includes('自动补码连续失败，已暂停');
  }, 3000);
  const pausedText = env.doc.getElementById('mgg-auto-login')?.textContent || '';

  // 模拟用户手动输码成功进入已登录页面，页面产生一次非自身 DOM 变更
  activeInput.style.display = 'none';
  env.setBodyText('米家自动化极客版 自动化 中枢网关 变量看板');
  const dummyPageNode = new FakeElement('div');
  env.emitMutation([{ target: env.body, addedNodes: [dummyPageNode], removedNodes: [] }]);
  await sleep(20);
  const hiddenAfterManual = env.doc.getElementById('mgg-auto-login') === null;

  // 过 15 秒稳定期后再次断连时，应已解除暂停、恢复自动补码
  env.advanceNow(16000);
  acceptAny = true;
  activeInput.style.display = 'block';
  activeInput.value = '';
  env.emitMutation([{ target: env.body, addedNodes: [activeInput], removedNodes: [] }]);
  await waitUntil(() => activeInput.style.display === 'none', 1500);

  check(
    '连败暂停提示刷新网页 + 手动进入自动收起面板并恢复后续自动补码',
    pausedText.includes('刷新网页后再试') && hiddenAfterManual && activeInput.style.display === 'none',
    `pausedText=${pausedText.slice(0, 60)}, hiddenAfterManual=${hiddenAfterManual}, resumed=${activeInput.style.display === 'none'}`,
  );
  env.cleanup();
}

const ok = results.every((r) => r.pass);
console.log(JSON.stringify({ ok, results }, null, 2));
process.exit(ok ? 0 : 1);
