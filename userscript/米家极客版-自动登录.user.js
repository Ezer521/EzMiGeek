// ==UserScript==
// @name         米家极客版 · 自动登录
// @namespace    https://github.com/Ezer521/EzMiGeek
// @version      3.1.1
// @description  米家自动化极客版自动取码填码登录，换中枢硬件自动识别，断连自动补码，登录过期常驻可重登。
// @author       |Ezer|
// @license      MIT
// @homepageURL  https://github.com/Ezer521/EzMiGeek
// @supportURL   https://github.com/Ezer521/EzMiGeek/issues
// @downloadURL  https://github.com/Ezer521/EzMiGeek/releases/latest/download/EzMiGeek-script.user.js
// @updateURL    https://github.com/Ezer521/EzMiGeek/releases/latest/download/EzMiGeek-script.user.js
// @include      /^https?:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d{1,5})?\//
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_cookie
// @connect      account.xiaomi.com
// @connect      sts.api.mijia.tech
// @connect      sts.api.io.mi.com
// @connect      core.api.mijia.tech
// @connect      api.io.mi.com
// @run-at       document-idle
// ==/UserScript==

/* ============================================================================
   米家极客版 · 自动登录
   原理（全程实测过）：
     1) 借用当前浏览器已登录的小米账号态换一张 sid=mijia 的 serviceToken；
     2) 带签名调用 core.api.mijia.tech 的 miIO.get_central_link_passcode，
        目标设备是【路由器】而不是中枢网关（码由路由器签发）；
     3) 拿到 6 位码后自动点页面上的虚拟键盘。
     ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------ 配置 */
  var DEFAULTS = {
    userId: '',
    cUserId: '',
    deviceId: '',
    passToken: '',
    serviceToken: '',
    ssecurity: '',
    routerDid: '',
    auto: true
  };
  var CFG_KEY = 'mijia_geek_cfg_v2';
  var UA_APP = 'Android-7.1.1-1.0.0-ONEPLUS A3010-136-ABCDEFABCDEF0 APP/xiaomi.smarthome APPV/62830';
  var ACCESS_KEY = 'IOS00026747c5acafc2';
  var HOST = 'https://core.api.mijia.tech';

  function storeGet(k, d) {
    try { if (typeof GM_getValue === 'function') { var v = GM_getValue(k, null); if (v !== null && v !== undefined) return v; } } catch (e) {}
    try { var s = localStorage.getItem(k); if (s) return s; } catch (e) {}
    return d;
  }
  function storeSet(k, v) {
    try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (e) {}
    try { localStorage.setItem(k, v); } catch (e) {}
  }
  var PREFS_KEY = 'mijia_geek_prefs_v1';

  function loadCfg() {
    var c = {};
    for (var k in DEFAULTS) c[k] = DEFAULTS[k];
    var raw = storeGet(PREFS_KEY, null);
    if (raw) {
      try {
        var o = JSON.parse(raw);
        if (o.auto !== undefined) c.auto = !!o.auto;
        if (o.routerDid) c.routerDid = o.routerDid;
      } catch (e) {}
    }
    return c;
  }
  function saveCfg(c) {
    var o = { auto: !!c.auto, routerDid: c.routerDid || '' };
    storeSet(PREFS_KEY, JSON.stringify(o));
  }
  /* 清理旧版遗留：CFG_KEY 里存过 serviceToken/ssecurity 等凭据，启动即删
     （localStorage 与 GM 存储都清）；新结构 PREFS_KEY 不含任何凭据。 */
  function purgeLegacyCfg() {
    try { localStorage.removeItem(CFG_KEY); } catch (e) {}
    try { if (typeof GM_deleteValue === 'function') GM_deleteValue(CFG_KEY); } catch (e) {}
  }

  var CFG = loadCfg();

  /* ------------------------------------------------- 纯 JS SHA-256 / HMAC */
  var K256 = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  function sha256Bytes(msg) {
    var ml = msg.length;
    var hi = Math.floor(ml / 536870912);
    var lo = (ml << 3) >>> 0;
    var total = ((ml + 9 + 63) >> 6) << 6;
    var m = new Uint8Array(total);
    m.set(msg);
    m[ml] = 0x80;
    var dv = new DataView(m.buffer);
    dv.setUint32(total - 8, hi);
    dv.setUint32(total - 4, lo);

    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Int32Array(64);
    for (var i = 0; i < total; i += 64) {
      for (var t = 0; t < 16; t++) w[t] = dv.getInt32(i + t * 4);
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ ((~e) & g);
        var t1 = (h + S1 + ch + K256[t] + w[t]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var out = new Uint8Array(32);
    var odv = new DataView(out.buffer);
    for (i = 0; i < 8; i++) odv.setInt32(i * 4, H[i]);
    return out;
  }

  function hmacSha256(keyBytes, msgBytes) {
    var block = 64;
    var k = keyBytes;
    if (k.length > block) k = sha256Bytes(k);
    var kp = new Uint8Array(block);
    kp.set(k);
    var ipad = new Uint8Array(block + msgBytes.length);
    var opad = new Uint8Array(block + 32);
    for (var i = 0; i < block; i++) { ipad[i] = kp[i] ^ 0x36; opad[i] = kp[i] ^ 0x5c; }
    ipad.set(msgBytes, block);
    var inner = sha256Bytes(ipad);
    opad.set(inner, block);
    return sha256Bytes(opad);
  }

  var B64C = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function b64encode(bytes) {
    var s = '', i;
    for (i = 0; i + 2 < bytes.length; i += 3) {
      var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      s += B64C[(n >> 18) & 63] + B64C[(n >> 12) & 63] + B64C[(n >> 6) & 63] + B64C[n & 63];
    }
    var rest = bytes.length - i;
    if (rest === 1) {
      var n1 = bytes[i] << 16;
      s += B64C[(n1 >> 18) & 63] + B64C[(n1 >> 12) & 63] + '==';
    } else if (rest === 2) {
      var n2 = (bytes[i] << 16) | (bytes[i + 1] << 8);
      s += B64C[(n2 >> 18) & 63] + B64C[(n2 >> 12) & 63] + B64C[(n2 >> 6) & 63] + '=';
    }
    return s;
  }
  function b64decode(str) {
    var clean = String(str).replace(/[^A-Za-z0-9+/]/g, '');
    var len = clean.length;
    var bytes = new Uint8Array(Math.floor(len * 3 / 4));
    var p = 0, buf = 0, bits = 0;
    for (var i = 0; i < len; i++) {
      buf = (buf << 6) | B64C.indexOf(clean.charAt(i));
      bits += 6;
      if (bits >= 8) { bits -= 8; bytes[p++] = (buf >> bits) & 255; }
    }
    return bytes.subarray(0, p);
  }
  function strToBytes(s) {
    var b = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255;
    return b;
  }
  /* 与 Python urllib.parse.quote(safe='') 对齐的编码 */
  function urlEnc(s) {
    return encodeURIComponent(String(s)).replace(/[!'()*]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });
  }

  /* --------------------------------------------------------------- 网络层 */
  function gm(opts) {
    return new Promise(function (resolve, reject) {
      GM_xmlhttpRequest({
        method: opts.method || 'GET',
        url: opts.url,
        headers: opts.headers || {},
        data: opts.data,
        anonymous: opts.anonymous !== false,
        timeout: opts.timeout || 25000,
        onload: function (r) { resolve(r); },
        onerror: function (e) { reject(new Error('网络错误')); },
        ontimeout: function () { reject(new Error('请求超时')); }
      });
    });
  }

  function readCookieToken(name, domain, fallbackUrl) {
    return new Promise(function (resolve) {
      if (typeof GM_cookie === 'undefined' || !GM_cookie || !GM_cookie.list) {
        return resolve({ value: '', supported: false });
      }
      var queries = [];
      if (fallbackUrl && isTrustedXiaomiUrl(fallbackUrl)) {
        queries.push({ name: name, url: fallbackUrl });
      }
      queries.push({ name: name, url: 'https://' + domain + '/' });
      queries.push({ name: name, domain: domain });
      var idx = 0;
      function tryNext() {
        if (idx >= queries.length) return resolve({ value: '', supported: true });
        try {
          GM_cookie.list(queries[idx++], function (cookies, err) {
            if (!err && cookies && cookies.length) {
              for (var k = cookies.length - 1; k >= 0; k--) {
                if (cookies[k] && cookies[k].value) {
                  return resolve({ value: cookies[k].value, supported: true });
                }
              }
            }
            tryNext();
          });
        } catch (e) { tryNext(); }
      }
      tryNext();
    });
  }

  function parseSetCookie(headers, name) {
    if (!headers) return '';
    var h = String(headers).replace(/\r/g, '\n');
    var re = new RegExp('(?:^|\\n)set-cookie:\\s*' + name + '=([^;\\s]+)', 'gi');
    var m, val = '';
    while ((m = re.exec(h)) !== null) {
      if (m[1]) val = m[1];
    }
    return val;
  }

  function isTrustedXiaomiUrl(u) {
    try {
      var parsed = new URL(String(u || ''));
      if (parsed.protocol !== 'https:') return false;
      return /(^|\.)(xiaomi\.com|mi\.com|mijia\.tech)$/i.test(parsed.hostname);
    } catch (e) { return false; }
  }

  var LOGIN_PAGE_URL = 'https://account.xiaomi.com/pass/serviceLogin?sid=mijia';
  var EXPIRED_HINT = '小米登录态未登录或已过期。点「去小米登录」完成登录，切回本页会自动恢复（或点「刷新登录态」）';
  var COOKIE_HINT = '已检测到小米登录，但脚本未能读取 serviceToken Cookie。请确认使用新版 Tampermonkey、允许小米域名权限且未处于无痕模式';

  var lastMintNote = '';

  /* 续期：换一张新的 serviceToken。
     优先「借浏览器里已经登录的小米账号」——不在本地持久化明文凭据。
     sid 默认 mijia（打极客版接口用），拉设备列表时要换成 xiaomiio。 */
  function mintToken(cfg, sid, stsDomain) {
    // 每次调用清零诊断状态：区分「小米明确返回未登录/拒绝」「读取 Cookie 失败」「纯网络/502 异常」
    lastMintNote = '';
    var sawApiReject = false;
    var sawCookieMissing = false;
    var untrustedErr = null;
    sid = sid || 'mijia';
    stsDomain = stsDomain || 'sts.api.mijia.tech';
    var loginUrl = 'https://account.xiaomi.com/pass/serviceLogin?sid=' + sid +
      '&_json=true&_locale=zh_CN';
    var ways = [{
      label: '浏览器登录态',
      anonymous: false,
      headers: { 'User-Agent': UA_APP }
    }];
    if (cfg.passToken) {
      ways.push({
        label: '脚本内置登录态',
        anonymous: false,
        headers: {
          'User-Agent': UA_APP,
          'Cookie': 'userId=' + cfg.userId + '; passToken=' + cfg.passToken +
            '; cUserId=' + cfg.cUserId + '; deviceId=' + cfg.deviceId
        }
      });
    }
    var i = 0;
    function next() {
      if (i >= ways.length) {
        if (untrustedErr) return Promise.reject(untrustedErr);
        if (sawCookieMissing && !sawApiReject) {
          var ce = new Error(COOKIE_HINT);
          ce.cookieMissing = true;
          return Promise.reject(ce);
        }
        // 纯网络失败（非 JSON 502 网关页或请求超时）不再误报过期，交回给失败重试流程。
        if (!sawApiReject) {
          return Promise.reject(new Error('网络异常，暂时拿不到小米登录态（' + (lastMintNote || 'network') + '）'));
        }
        var e = new Error(cfg.passToken
          ? EXPIRED_HINT + '（脚本内置凭据也已失效）'
          : EXPIRED_HINT);
        e.expired = true;
        return Promise.reject(e);
      }
      var w = ways[i++];
      return gm({ method: 'GET', url: loginUrl, headers: w.headers, anonymous: w.anonymous, timeout: 20000 })
        .then(function (r) {
          var txt = String(r.responseText || '').replace('&&&START&&&', '').trim();
          var j = null;
          try { j = JSON.parse(txt); } catch (e) {}
          if (!j || typeof j !== 'object' || j.result !== 'ok' || !j.location) {
            // 合法 JSON 且携带小米认证拒绝/未登录表单参数/二次验证信号才算过期，
            // 非 JSON（如 502 HTML 网关页）不误判为登录过期。
            var hasAuthSignal = !!(j && typeof j === 'object' && (
              (j.result !== undefined && j.result !== 'ok') ||
              j.notificationUrl ||
              j._sign !== undefined ||
              j.qs !== undefined ||
              j.callback !== undefined ||
              (j.code !== undefined && j.code !== 0)
            ));
            if (hasAuthSignal) {
              sawApiReject = true;
              lastMintNote = j.notificationUrl ? 'need-verify' :
                (j.result && j.result !== 'ok' ? String(j.result) :
                  (j.message || (j.code !== undefined && j.code !== 0 ? 'code=' + j.code : 'not-logged-in')));
            } else {
              lastMintNote = (j && (j.result || j.message)) || 'no-json';
            }
            return null;
          }
          if (!isTrustedXiaomiUrl(j.location)) {
            lastMintNote = 'untrusted-redirect';
            untrustedErr = new Error('拒绝非预期的换票重定向目标');
            return null;
          }
          return gm({ method: 'GET', url: j.location, headers: w.headers, anonymous: w.anonymous, timeout: 25000 })
            .then(function (r2) {
              var headerTok = parseSetCookie(r2.responseHeaders, 'serviceToken');
              if (headerTok) {
                return {
                  serviceToken: headerTok, ssecurity: j.ssecurity,
                  userId: String(j.userId || cfg.userId), cUserId: j.cUserId || cfg.cUserId,
                  via: w.label
                };
              }
              return readCookieToken('serviceToken', stsDomain, r2.finalUrl).then(function (ck) {
                if (!ck.value) {
                  sawCookieMissing = true;
                  lastMintNote = ck.supported ? 'no-serviceToken-cookie' : 'no-gm-cookie-api';
                  return null;
                }
                return {
                  serviceToken: ck.value, ssecurity: j.ssecurity,
                  userId: String(j.userId || cfg.userId), cUserId: j.cUserId || cfg.cUserId,
                  via: w.label
                };
              });
            }, function (ev) {
              lastMintNote = (ev && ev.message) || 'request-failed';
              return null;
            });
        }, function (ev) {
          lastMintNote = (ev && ev.message) || 'request-failed';
          return null;
        })
        .then(function (cred) {
          return cred || next();
        });
    }
    return next();
  }

  /* 主动续期（「刷新登录态」按钮及从小米登录页切回本页时的自动恢复入口）。
     首次使用/换中枢时自动补齐 routerDid；若当前正停在输码界面，刷新后直接顺手填码。 */
  function refreshCred(opts) {
    opts = opts || {};
    if (busy) {
      if (!opts.fromReturn) {
        if (!document.getElementById(BOX_ID)) showUI();
        setStatus('正在处理中，请稍候…', 'work');
      }
      return Promise.resolve('');
    }
    clearRetryTimer();
    busy = true;
    if (!document.getElementById(BOX_ID)) showUI();
    setStatus(opts.fromReturn ? '检测到切回页面，正在验证小米登录态…' : '正在刷新登录态…', 'work');
    var viaLabel = '浏览器登录态';
    return mintToken(CFG).then(function (cred) {
      viaLabel = cred.via || viaLabel;
      applyCred(cred);
      return fetchWithDeviceAutoDiscover();
    }).then(function (code) {
      paused = false;
      failStreak = 0;
      needVerifyDid = false;
      coolUntil = 0;
      awaitingRelogin = false;
      leftForRelogin = false;
      setExpired(false);
      if (readyPad()) {
        setStatus('登录态已刷新（' + viaLabel + '），正在自动填码…', 'ok');
        return submitCodeToPad(code).then(function () {
          waitForLoginDone();
          return code;
        });
      }
      busy = false;
      setStatus('登录态已刷新（' + viaLabel + '），取码校验通过 ✓', 'ok');
      return code;
    }).catch(function (e) {
      busy = false;
      if (e && e.cookieMissing) {
        setExpired(false);
        setStatus(e.message + (lastMintNote ? '（' + lastMintNote + '）' : ''), 'err');
        throw e;
      }
      var isAuth = !!(e && (e.expired || e.authFailed));
      if (isAuth) {
        paused = true;
        setExpired(true);
      }
      if (opts.fromReturn && isAuth) {
        setStatus('尚未检测到新的小米登录态。完成小米登录后，再点「刷新登录态」', 'warn');
        throw e;
      }
      var note = (lastMintNote && String(e.message || '').indexOf(lastMintNote) < 0)
        ? '（' + lastMintNote + '）' : '';
      setStatus((isAuth ? '' : '刷新失败：') + e.message + note, 'err');
      throw e;
    });
  }

  /* 打取码接口 */
  function fetchPasscode(cfg, cred, did) {
    var path = '/app/home/rpc/' + (did || cfg.routerDid);
    var data = JSON.stringify({ id: 2, method: 'miIO.get_central_link_passcode', accessKey: ACCESS_KEY, params: {} });
    var rnd = new Uint8Array(12);
    crypto.getRandomValues(rnd.subarray(0, 8));
    var p2 = Math.floor(Date.now() / 60000);
    rnd[8] = (p2 >>> 24) & 255; rnd[9] = (p2 >>> 16) & 255; rnd[10] = (p2 >>> 8) & 255; rnd[11] = p2 & 255;
    var nonce = b64encode(rnd);
    var sn = b64encode(sha256Bytes(concatBytes(b64decode(cred.ssecurity), b64decode(nonce))));
    var signStr = [path.replace('/app/', '/'), sn, nonce, 'data=' + data].join('&');
    var sig = b64encode(hmacSha256(b64decode(sn), strToBytes(signStr)));
    var body = '_nonce=' + urlEnc(nonce) + '&data=' + urlEnc(data) + '&signature=' + urlEnc(sig);
    return gm({
      method: 'POST', anonymous: true, timeout: 30000,
      url: HOST + path, data: body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA_APP,
        'Accept': '*/*',
        'X-XIAOMI-PROTOCAL-FLAG-CLI': 'PROTOCAL-HTTP2',
        'domain-refer': 'core.api.mijia.tech',
        'miot-request-model': 'xiaomi.gateway.hub1',
        'Cookie': 'serviceToken=' + cred.serviceToken + '; userId=' + cred.userId + '; cUserId=' + cred.cUserId
      }
    }).then(function (r) {
      var txt = String(r.responseText || '');
      var j;
      try { j = JSON.parse(txt); } catch (e) { throw new Error('取码返回不是 JSON：' + txt.slice(0, 160)); }
      var code = j && j.result && j.result.passcode;
      if (code) return code;
      var msg = (j && (j.message || (j.error && j.error.message))) || txt.slice(0, 160);
      var e2 = new Error('取码失败：' + msg);
      e2.authFailed = (String(msg).indexOf('auth') >= 0 || String(msg).indexOf('signature') >= 0);
      e2.detail = txt.slice(0, 300);
      throw e2;
    });
  }

  function concatBytes(a, b) {
    var o = new Uint8Array(a.length + b.length);
    o.set(a); o.set(b, a.length);
    return o;
  }

  /* ============================ 自动认设备（换硬件也不用改脚本） ============
     取码接口必须打给「当前主中枢」那台设备，而**页面本身就是它提供的**，
     所以它的 localip 就等于浏览器地址栏里的主机名。
     于是：拉一次云端设备列表 → 找 localip 等于当前主机名的那台 → 用它的 did。
     这样路由器换成中枢网关、或者加了新中枢，脚本都能自己找对，不用改代码。
     （设备列表接口在 api.io.mi.com，需要 SHA-1 + RC4，下面是自己实现的。） */
  var MI_IO = 'https://api.io.mi.com';
  var DEVICE_LIST_URL_PATH = '/app/home/device_list';
  var DEVICE_LIST_SIGN_PATH = '/home/device_list';   // 签名串里要去掉 /app
  var DEVICE_LIST_DATA = '{"getVirtualModel":true,"getHuamiDevices":1,' +
    '"get_split_device":false,"support_smart_home":true}';

  function sha1Bytes(msg) {
    var ml = msg.length;
    //   长度多垫一个空块 → 摘要错误。标准填充 = 64 * (floor((ml+8)/64) + 1)。
    var total = (((ml + 8) >> 6) + 1) << 6;
    var buf = new Uint8Array(total);
    buf.set(msg);
    buf[ml] = 0x80;
    var bitLen = ml * 8;
    buf[total - 4] = (bitLen >>> 24) & 255; buf[total - 3] = (bitLen >>> 16) & 255;
    buf[total - 2] = (bitLen >>> 8) & 255; buf[total - 1] = bitLen & 255;
    var h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    var w = new Array(80);
    for (var off = 0; off < total; off += 64) {
      var i;
      for (i = 0; i < 16; i++) {
        w[i] = (buf[off + i * 4] << 24) | (buf[off + i * 4 + 1] << 16) |
               (buf[off + i * 4 + 2] << 8) | buf[off + i * 4 + 3];
      }
      for (i = 16; i < 80; i++) {
        var x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
        w[i] = (x << 1) | (x >>> 31);
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4;
      for (var j = 0; j < 80; j++) {
        var f, k;
        if (j < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999; }
        else if (j < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
        else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
        else { f = b ^ c ^ d; k = 0xCA62C1D6; }
        var t = ((((a << 5) | (a >>> 27)) + f + e + k + w[j]) | 0);
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    var out = new Uint8Array(20);
    [h0, h1, h2, h3, h4].forEach(function (h, idx) {
      out[idx * 4] = (h >>> 24) & 255; out[idx * 4 + 1] = (h >>> 16) & 255;
      out[idx * 4 + 2] = (h >>> 8) & 255; out[idx * 4 + 3] = h & 255;
    });
    return out;
  }

  /* 小米云要求：RC4 先空转 1024 字节再开始用 */
  function rc4Bytes(keyBytes, dataBytes, skip) {
    var S = new Uint8Array(256), i, tmp, j = 0;
    for (i = 0; i < 256; i++) S[i] = i;
    for (i = 0; i < 256; i++) {
      j = (j + S[i] + keyBytes[i % keyBytes.length]) & 255;
      tmp = S[i]; S[i] = S[j]; S[j] = tmp;
    }
    var out = new Uint8Array(dataBytes.length);
    var ii = 0, jj = 0, n = skip + dataBytes.length, k = 0;
    for (var c = 0; c < n; c++) {
      ii = (ii + 1) & 255; jj = (jj + S[ii]) & 255;
      tmp = S[ii]; S[ii] = S[jj]; S[jj] = tmp;
      var kb = S[(S[ii] + S[jj]) & 255];
      if (c >= skip) out[k++] = dataBytes[c - skip] ^ kb;
    }
    return out;
  }

  function u8ToStr(b) {
    var s = '', i = 0, c, cp;
    while (i < b.length) {
      c = b[i++];
      if (c < 0x80) s += String.fromCharCode(c);
      else if (c < 0xE0) s += String.fromCharCode(((c & 0x1F) << 6) | (b[i++] & 0x3F));
      else if (c < 0xF0) s += String.fromCharCode(((c & 0x0F) << 12) | ((b[i++] & 0x3F) << 6) | (b[i++] & 0x3F));
      else {
        cp = ((c & 0x07) << 18) | ((b[i++] & 0x3F) << 12) |
             ((b[i++] & 0x3F) << 6) | (b[i++] & 0x3F);
        cp -= 0x10000;
        s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      }
    }
    return s;
  }

  function newNonce() {
    var rnd = new Uint8Array(12);
    crypto.getRandomValues(rnd.subarray(0, 8));
    var p2 = Math.floor(Date.now() / 60000);
    rnd[8] = (p2 >>> 24) & 255; rnd[9] = (p2 >>> 16) & 255;
    rnd[10] = (p2 >>> 8) & 255; rnd[11] = p2 & 255;
    return b64encode(rnd);
  }

  /* 拉设备列表，返回 array（走 api.io.mi.com，需要 sid=xiaomiio 的票） */
  function listDevices() {
    return mintToken(CFG, 'xiaomiio', 'sts.api.io.mi.com').then(function (xio) {
      var nonce = newNonce();
      var sn = b64encode(sha256Bytes(concatBytes(b64decode(xio.ssecurity), b64decode(nonce))));
      var key = b64decode(sn);
      var h1 = b64encode(sha1Bytes(strToBytes(
        ['POST', DEVICE_LIST_SIGN_PATH, 'data=' + DEVICE_LIST_DATA, sn].join('&'))));
      var encData = b64encode(rc4Bytes(key, strToBytes(DEVICE_LIST_DATA), 1024));
      var encHash = b64encode(rc4Bytes(key, strToBytes(h1), 1024));
      var sig = b64encode(sha1Bytes(strToBytes(
        ['POST', DEVICE_LIST_SIGN_PATH, 'data=' + encData, 'rc4_hash__=' + encHash, sn].join('&'))));
      var body = 'data=' + urlEnc(encData) + '&rc4_hash__=' + urlEnc(encHash) +
        '&signature=' + urlEnc(sig) + '&ssecurity=' + urlEnc(xio.ssecurity) +
        '&_nonce=' + urlEnc(nonce);
      var ck = 'userId=' + xio.userId + '; yetAnotherServiceToken=' + xio.serviceToken +
        '; serviceToken=' + xio.serviceToken +
        '; locale=zh_CN; timezone=GMT+8:00; is_daylight=0; dst_offset=0; channel=MI_APP_STORE';
      return gm({
        method: 'POST', anonymous: true, timeout: 25000,
        url: MI_IO + DEVICE_LIST_URL_PATH, data: body,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept-Encoding': 'identity',
          'x-xiaomi-protocal-flag-cli': 'PROTOCAL-HTTP2',
          'MIOT-ENCRYPT-ALGORITHM': 'ENCRYPT-RC4',
          'User-Agent': UA_APP,
          'Cookie': ck
        }
      }).then(function (r) {
        var raw = String(r.responseText || '').trim();
        var plain;
        try {
          plain = u8ToStr(rc4Bytes(key, b64decode(raw), 1024));
        } catch (e) { throw new Error('设备列表解密失败'); }
        var j;
        try { j = JSON.parse(plain); } catch (e) {
          throw new Error('设备列表返回异常：' + plain.slice(0, 120));
        }
        if (j.code !== 0) throw new Error('设备列表失败：' + (j.message || j.code));
        return ((j.result || {}).list) || [];
      });
    });
  }

  /* 找出「当前页面所在的那台设备」——它的 localip 就是主机名 */
  function resolveDid() {
    var host = location.hostname;
    return listDevices().then(function (list) {
      var hit = null, online = [];
      for (var i = 0; i < list.length; i++) {
        var d = list[i];
        if (!d) continue;
        if (d.localip === host) { hit = d; if (d.isOnline) break; }
        if (d.isOnline && /gateway|hub|router|central/.test(String(d.model || ''))) online.push(d);
      }
      if (hit && hit.isOnline) return String(hit.did);
      if (online.length) {
        // 主机名对不上（比如经了反代/域名），退一步：挑一个在线的中枢类设备
        return String(online[0].did);
      }
      throw new Error('设备列表里找不到本机（' + host + '）对应的设备');
    });
  }

  /* 总入口：先试现成的票；票不行就续期，设备不行就重新认设备 */
  function grant() {
    return { serviceToken: CFG.serviceToken, ssecurity: CFG.ssecurity,
             userId: CFG.userId, cUserId: CFG.cUserId };
  }
  function applyCred(c) {
    CFG.serviceToken = c.serviceToken; CFG.ssecurity = c.ssecurity;
    CFG.userId = c.userId; CFG.cUserId = c.cUserId;
    saveCfg(CFG);
  }

  /* 设备侧没响应（换过路由器 / 加过中枢 / 主备切换）→ 重新认一次设备。
     注意：若 resolveDid / 重试取码本身抛出明确的登录过期或 Cookie 缺失错误，
     必须原样上抛，不能吞成旧的设备错误 e0。 */
  function retryByDevice(e0) {
    return resolveDid().then(function (did) {
      if (!did || String(did) === String(CFG.routerDid)) throw e0;
      CFG.routerDid = String(did); saveCfg(CFG);
      return fetchPasscode(CFG, grant()).catch(function (e2) {
        if (e2 && (e2.expired || e2.authFailed || e2.cookieMissing)) throw e2;
        throw e0;
      });
    }).catch(function (err) {
      if (err && (err.expired || err.authFailed || err.cookieMissing)) throw err;
      throw e0;
    });
  }

  /* 已有内存票据时取码：缺 routerDid 先自动识别；上次填码未过时自动复核一次当前 IP 对应中枢；
     旧设备接口报错（非认证错）自动重认一次。 */
  function fetchWithDeviceAutoDiscover() {
    var step;
    if (!CFG.routerDid) {
      step = resolveDid().then(function (did) {
        CFG.routerDid = String(did); saveCfg(CFG);
        needVerifyDid = false;
        return CFG.routerDid;
      });
    } else if (needVerifyDid) {
      // 上一轮取码成功但填进页面 9 秒没进去：可能本地 routerDid 绑到了另一台在线设备，复核一次
      needVerifyDid = false;
      step = resolveDid().then(function (did) {
        if (did && String(did) !== String(CFG.routerDid)) {
          CFG.routerDid = String(did); saveCfg(CFG);
        }
        return CFG.routerDid;
      }, function (err) {
        if (err && (err.expired || err.authFailed || err.cookieMissing)) throw err;
        return CFG.routerDid;
      });
    } else {
      step = Promise.resolve(CFG.routerDid);
    }
    return step.then(function () {
      return fetchPasscode(CFG, grant()).catch(function (e1) {
        if (e1 && e1.authFailed) throw e1;
        return retryByDevice(e1);
      });
    });
  }

  function getPasscode() {
    var hadCachedCred = !!(CFG.serviceToken && CFG.ssecurity);
    var credStep = hadCachedCred
      ? Promise.resolve()
      : mintToken(CFG).then(function (c) { applyCred(c); });
    return credStep.then(function () {
      return fetchWithDeviceAutoDiscover();
    }).catch(function (e1) {
      // 仅复用旧内存票据撞上 authFailed 时重换一次票并重试；冷启动已刚换过票不再重复撞
      if (!hadCachedCred || !e1 || !e1.authFailed) throw e1;
      return mintToken(CFG).then(function (c) {
        applyCred(c);
        return fetchWithDeviceAutoDiscover();
      });
    });
  }

  function getPasscodeWithHint() {
    return getPasscode().catch(function (e) {
      if (e && e.cookieMissing) throw e;
      if (e && (e.expired || e.authFailed)) {
        var ne = new Error(EXPIRED_HINT);
        ne.expired = true;
        ne.detail = e.detail || '';
        throw ne;
      }
      throw e;
    });
  }

  /* --------------------------------------------------------------- 页面层 */
  var busy = false;
  var paused = false;     // 连续失败后的暂停闸门：只有手动点「重试」、刷新成功或手动进入后才解除
  var coolUntil = 0;      // 冷却：刚补完码或刚超时后先等一会儿，别疯狂重入
  var awaitingRelogin = false;   // 点过「去小米登录」后等待切回标签页自动恢复一次
  var leftForRelogin = false;
  var needVerifyDid = false;     // 填码 9 秒未放行时，下次重试前自动核对一次当前中枢 routerDid
  var retryTimer = null;

  function clearRetryTimer() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }
  function scheduleRetry(delayMs) {
    clearRetryTimer();
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (!busy && !paused && CFG.auto && readyPad()) {
        // 已到退避重试点，清掉自身设置的冷却，避免定时器提前 1ms 唤醒时被 coolUntil 误拦
        coolUntil = 0;
        autoLogin('退避重试');
      }
    }, delayMs);
  }

  /* 界面 A：首次登录的虚拟键盘（10 个 .pin-number） */
  function pinPad() {
    var ns = document.querySelectorAll('.pin-number');
    return ns && ns.length >= 6 ? ns : null;
  }

  /* 界面 B：连接断开后的输码框 —— 真实的 <input class="pin-code-input" maxlength=6>。
     支持多节点遍历，过滤 disabled/readOnly/display:none/visibility:hidden/零尺寸节点，
     但保留 opacity:0（部分 6 格验证码组件会用透明 input 覆盖在视觉格子上接收输入）。 */
  function inputPad() {
    var list = document.querySelectorAll('input.pin-code-input');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!el || el.disabled || el.readOnly) continue;
      try {
        if (typeof window.getComputedStyle === 'function') {
          var cs = window.getComputedStyle(el);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue;
        }
      } catch (e) {}
      if (typeof el.getBoundingClientRect === 'function') {
        var r = el.getBoundingClientRect();
        if (r && r.width === 0 && r.height === 0) continue;
      }
      return el;
    }
    return null;
  }

  /* 页面上当前有输码界面吗（两种都算） */
  function readyPad() { return !!(pinPad() || inputPad()); }

  function writeNativeInputValue(el, val) {
    try {
      var d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      if (d && d.set) d.set.call(el, val); else el.value = val;
    } catch (e) { el.value = val; }
  }

  function dispatchInputEvent(el, data) {
    try {
      if (typeof window.InputEvent === 'function') {
        el.dispatchEvent(new window.InputEvent('input', {
          bubbles: true,
          data: data,
          inputType: data ? 'insertText' : 'deleteContentBackward'
        }));
        return;
      }
    } catch (e) {}
    try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
  }

  /* React 受控 input：重试时小米 5 分钟内会返回同一个 6 位码，如果框里已留着旧值或
     React 内部 _valueTracker 记录着相同值，直接写入会被吞掉 onChange。
     因此先 focus、有旧值先清空、并重置 _valueTracker，再以 InputEvent 写入。 */
  function setInputValue(el, code) {
    try { if (typeof el.focus === 'function') el.focus(); } catch (e) {}
    var prev = String(el.value || '');
    if (prev) {
      try {
        if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
          el._valueTracker.setValue(prev);
        }
      } catch (e) {}
      writeNativeInputValue(el, '');
      dispatchInputEvent(el, '');
    }
    try {
      if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
        el._valueTracker.setValue('');
      }
    } catch (e) {}
    writeNativeInputValue(el, code);
    dispatchInputEvent(el, code);
    try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
  }

  function clickKey(ch) {
    var ns = document.querySelectorAll('.pin-number');
    for (var i = 0; i < ns.length; i++) {
      if ((ns[i].innerText || '').replace(/\s/g, '') === ch) {
        var el = ns[i];
        /* 与桌面端 agent.js 一致：事件序列已含 click，不再补 el.click() 防止单数字双击。 */
        ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (t) {
          var Ev = t.indexOf('pointer') === 0 ? (window.PointerEvent || MouseEvent) : MouseEvent;
          try {
            el.dispatchEvent(new Ev(t, { bubbles: true, cancelable: true, view: window, button: 0 }));
          } catch (e) {}
        });
        return true;
      }
    }
    return false;
  }

  function fillCode(code) {
    return new Promise(function (resolve) {
      var i = 0;
      (function step() {
        if (i >= code.length) return resolve(true);
        if (!clickKey(code.charAt(i))) return resolve(false);
        i++;
        setTimeout(step, 220);
      })();
    });
  }

  function submitCodeToPad(code) {
    var inp = inputPad();
    if (inp) {
      // 断连界面：一次填满 6 位，满 6 位页面自己提交
      setInputValue(inp, code);
      return Promise.resolve();
    }
    if (!pinPad()) return Promise.reject(new Error('输码界面已消失'));
    return fillCode(code).then(function (ok) {
      if (!ok) throw new Error('自动点击失败，请手动输入');
    });
  }

  function waitForLoginDone() {
    return new Promise(function (resolve) {
      // 界面一消失就说明进去了：立刻把气泡藏掉（不等固定延时）
      var waited = 0;
      var t = setInterval(function () {
        waited += 300;
        if (!readyPad()) {
          clearInterval(t);
          clearRetryTimer();
          busy = false;
          failStreak = 0;
          needVerifyDid = false;
          coolUntil = Date.now() + 15000;   // 给页面 15 秒稳定期
          hideUI();
          resolve(true);
          return;
        }
        if (waited >= 9000) {
          clearInterval(t);
          busy = false;
          failStreak++;
          // 取码成功但 9 秒未放行：下次重试前先复核当前中枢 did（防旧设备在线导致取错码）
          needVerifyDid = true;
          // 断连补码可能反复出现：连续失败 3 次就别再刷云端了，交回给人
          if (failStreak >= 3) {
            clearRetryTimer();
            paused = true;   // ★ 真暂停：入口全部封住，只有手动重试或手动进入能解除
            alertUI('自动补码连续失败，已暂停。点这里重试（若页面长时间断连，刷新网页后再试）', 'err',
              function () { failStreak = 0; paused = false; coolUntil = 0; autoLogin('手动重试', true); });
          } else {
            coolUntil = Date.now() + 4500;
            alertUI('若没进去，点这里重试（稍后将自动重试）', 'warn',
              function () { clearRetryTimer(); coolUntil = 0; autoLogin('手动重试', true); });
            if (CFG.auto) scheduleRetry(4500);
          }
          resolve(false);
        }
      }, 300);
    });
  }

  var failStreak = 0;
  function autoLogin(reason, force) {
    var manual = !!force || reason === '手动' || reason === '手动重试';
    if (busy || (paused && !manual)) return;   // ★ 暂停中：DOM 变化/自动入口都不再触发
    if (!manual && !CFG.auto) return;
    if (!readyPad()) {
      if (manual) alertUI('当前页面未检测到输码界面', 'warn');
      return;
    }
    if (!manual && Date.now() < coolUntil) return;   // 刚补过码或退避中，先别重入
    clearRetryTimer();
    busy = true;
    // 静默期间不汇报进度：主面板默认不出现，成功就是成功，不需要人知道。
    getPasscodeWithHint().then(function (code) {
      setExpired(false);
      return submitCodeToPad(code);
    }).then(function () {
      waitForLoginDone();
    }).catch(function (e) {
      busy = false;
      failStreak++;
      // 判据只认确定信号：e.cookieMissing（脚本管理器未读到 Cookie）、
      // e.expired（mintToken 确认未登录/拒绝）、e.authFailed（取码接口 auth/signature 错误）。
      // 刻意不把网络抖动算作过期，避免误导用户重复登录。
      if (e && e.cookieMissing) {
        paused = true;
        setExpired(false);
        alertUI(e.message, 'err', function () {
          failStreak = 0; paused = false; autoLogin('手动重试', true);
        });
      } else if (e && (e.expired || e.authFailed)) {
        // 过期即锁定自动入口，「刷新登录态」成功或手动重试才解除。
        paused = true;
        setExpired(true);
        alertUI(EXPIRED_HINT, 'err', function () {
          setExpired(false); failStreak = 0; paused = false; autoLogin('手动重试', true);
        });
      } else if (failStreak >= 3) {
        paused = true;     // ★ 真暂停：入口全部封住
        alertUI('自动登录连续失败：' + e.message + '（已暂停）', 'err',
          function () { failStreak = 0; paused = false; autoLogin('手动重试', true); });
      } else {
        alertUI('失败：' + e.message, 'err',
          function () { autoLogin('手动重试', true); });
      }
      console.warn('[极客版自动登录]', e, e.detail || '', 'mintNote=' + lastMintNote);
    });
  }

  var box, statusEl, btnEl, dotEl, dotTimer, panelUp = false;

  var DOT_ID = 'mgg-auto-login-dot';
  var BOX_ID = 'mgg-auto-login';

  /* ---------- 常驻小圆点 ---------- */
  function buildDot() {
    if (document.getElementById(DOT_ID)) return;
    dotEl = document.createElement('div');
    dotEl.id = DOT_ID;
    dotEl.title = '米家极客版 · 自动登录（登录态过期时可在这里重登）';
    dotEl.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:2147483647;' +
      'width:14px;height:14px;border-radius:50%;background:#c9d2dd;opacity:.45;' +
      'cursor:pointer;transition:opacity .18s ease,background .18s ease';
    dotEl.addEventListener('mouseenter', function () {
      clearTimeout(dotTimer);
      dotEl.style.opacity = '.95';
      dotEl.style.background = '#2f7cff';
      // 悬停 260ms 再展开 —— 纯粹路过不弹面板
      dotTimer = setTimeout(function () { showUI(); }, 260);
    });
    dotEl.addEventListener('mouseleave', function () {
      clearTimeout(dotTimer);
      if (panelUp) return;                 // 面板已经出来了就别收，交给它自己管
      dotEl.style.opacity = '.45';
      dotEl.style.background = dotColor;
    });
    dotEl.addEventListener('click', function () { showUI(); });
    document.body.appendChild(dotEl);
    paintDot();
  }

  /* 圆点颜色 = 当前登录态：灰蓝待命 / 红过期 */
  var dotColor = '#c9d2dd';
  function paintDot() {
    if (!dotEl) return;
    dotColor = expired ? '#d93025' : '#c9d2dd';
    if (!panelUp) {
      dotEl.style.background = dotColor;
      dotEl.style.opacity = expired ? '.95' : '.45';
    }
  }

  /* ---------- 过期标记（唯一真身） ----------
     凡是"确认登录态不可用"的地方都收敛到这里，避免面板上出现好几种说法。 */
  var expired = false;
  function setExpired(v) {
    var nv = !!v;
    if (nv === expired) return;
    expired = nv;
    paintDot();
    // 过期是"必须让人知道"的事 —— 主动把面板叫出来（这是 alertUI 的唯一例外）
    if (nv) showUI();
  }

  function buildUI() {
    if (document.getElementById(BOX_ID)) return;
    box = document.createElement('div');
    box.id = BOX_ID;
    box.style.cssText = 'position:fixed;right:16px;bottom:38px;z-index:2147483647;' +
      'font:13px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;' +
      'background:#fff;color:#1a1a1a;border:1px solid #e3e6eb;border-radius:12px;' +
      'box-shadow:0 8px 26px rgba(15,30,60,.16);padding:10px 12px;max-width:320px';
    var head = document.createElement('div');
    head.style.cssText = 'font-weight:600;margin-bottom:2px';
    head.textContent = '极客版自动登录';
    var authorEl = document.createElement('div');
    authorEl.style.cssText = 'color:#8a93a0;font-size:11.5px;margin-bottom:4px';
    authorEl.textContent = '作者：|Ezer|';
    var closeEl = document.createElement('div');
    closeEl.textContent = '✕';
    closeEl.title = '收起（小圆点可再叫出）';
    closeEl.style.cssText = 'position:absolute;top:6px;right:10px;color:#8a93a0;cursor:pointer;font-size:12px';
    closeEl.onclick = function () { hideUI(); };
    statusEl = document.createElement('div');
    statusEl.style.cssText = 'color:#5a6472;word-break:break-all';
    statusEl.textContent = '准备中…';
    var bar = document.createElement('div');
    bar.style.cssText = 'margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap';
    btnEl = document.createElement('button');
    btnEl.textContent = '立即登录';
    btnEl.style.cssText = 'padding:5px 12px;border:1px solid #2f7cff;background:#2f7cff;color:#fff;' +
      'border-radius:8px;cursor:pointer;font-size:12.5px';
    btnEl.onclick = function () {
      paused = false; coolUntil = 0; failStreak = 0;
      autoLogin('手动', true);
    };
    var tgl = document.createElement('label');
    tgl.style.cssText = 'display:flex;align-items:center;gap:4px;color:#5a6472;cursor:pointer';
    var cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = !!CFG.auto;
    cb.onchange = function () { CFG.auto = cb.checked; saveCfg(CFG); };
    tgl.appendChild(cb); tgl.appendChild(document.createTextNode('自动'));
    var rf = document.createElement('button');
    rf.textContent = '刷新登录态';
    rf.title = '借用浏览器里已登录的小米账号刷新登录态；处于输码页时会自动填码';
    rf.style.cssText = 'padding:5px 10px;border:1px solid #d8dde5;background:#f7f8fa;color:#1a1a1a;' +
      'border-radius:8px;cursor:pointer;font-size:12.5px';
    rf.onclick = function () { refreshCred().catch(function () {}); };
    var gl = document.createElement('button');
    gl.textContent = '去小米登录';
    gl.title = '在新标签打开小米登录页；登录完成后切回本页会自动恢复';
    gl.style.cssText = 'padding:5px 10px;border:1px solid #d8dde5;background:#f7f8fa;color:#1a1a1a;' +
      'border-radius:8px;cursor:pointer;font-size:12.5px';
    gl.onclick = function () {
      awaitingRelogin = true;
      leftForRelogin = false;
      var win = null;
      try { win = window.open(LOGIN_PAGE_URL, '_blank'); } catch (e) {}
      if (win) {
        setStatus('已打开小米登录页。完成登录后切回本页会自动恢复，也可手动点「刷新登录态」', 'work');
      } else {
        setStatusWithLink('如未自动弹出登录页，请点此 ', '打开小米登录页', LOGIN_PAGE_URL,
          '；登录完成后切回本页会自动恢复，或点「刷新登录态」');
      }
    };
    bar.appendChild(btnEl); bar.appendChild(tgl); bar.appendChild(rf); bar.appendChild(gl);

    var helpBox = document.createElement('div');
    helpBox.style.cssText = 'display:none;margin-top:8px;padding:6px 8px;background:#f6f8fb;' +
      'border-radius:8px;color:#3a4450;white-space:pre-line;font-size:12px';
    helpBox.textContent = [
      '登录态过期：点「去小米登录」完成登录，切回本页会自动恢复，或手动点「刷新登录态」。',
      '若仍提示失败：确认使用新版 Tampermonkey、允许小米域名权限，并避免无痕模式。',
      '快捷键：Ctrl+Alt+L 可随时展开/收起本面板。',
      '交流反馈进群 添加：ezerrrr (ezer小小ai助手真人版）'
    ].join('\n');
    var legalBox = document.createElement('div');
    legalBox.style.cssText = 'display:none;margin-top:8px;padding:6px 8px;background:#f6f8fb;' +
      'border-radius:8px;color:#3a4450;white-space:pre-line;font-size:12px';
    legalBox.textContent = [
      '非小米官方产品，与小米公司及其关联公司无关，未经其授权或背书。',
      '只用你自己的小米账号在本机浏览器运行，数据只发小米官方接口，',
      '不经过第三方、不采集上传。',
      '自动化可能失效，不承诺可用性，风险自负。',
      '安装或继续使用即表示已阅读并接受以上内容。'
    ].join('\n');
    var foot = document.createElement('div');
    foot.style.cssText = 'margin-top:8px;display:flex;gap:12px;align-items:center';
    function footToggle(label, target) {
      var b = document.createElement('span');
      b.textContent = label;
      b.style.cssText = 'color:#2f7cff;cursor:pointer;font-size:12px;user-select:none';
      b.onclick = function () {
        var show = target.style.display === 'none';
        helpBox.style.display = 'none';
        legalBox.style.display = 'none';
        target.style.display = show ? 'block' : 'none';
      };
      return b;
    }
    foot.appendChild(footToggle('使用说明', helpBox));
    foot.appendChild(footToggle('免责协议', legalBox));

    box.appendChild(head); box.appendChild(authorEl); box.appendChild(statusEl);
    box.appendChild(bar); box.appendChild(foot);
    box.appendChild(helpBox); box.appendChild(legalBox);
    document.body.appendChild(box);
    panelUp = true;
  }

  /* 收起面板（⚠ 不要删掉小圆点 —— 它是常驻入口） */
  function hideUI() {
    var el = document.getElementById(BOX_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    box = null; statusEl = null; btnEl = null;
    alerted = false;
    panelUp = false;
    if (dotEl) { dotEl.style.opacity = expired ? '.95' : '.45'; dotEl.style.background = dotColor; }
  }
  /* 手动叫出（Ctrl+Alt+L / 悬停小圆点）：给人看的状态，不是自动流程的状态 */
  function showUI() {
    if (document.getElementById(BOX_ID)) return;
    buildUI();
    if (expired) setStatus(EXPIRED_HINT, 'err');
    else if (pinPad()) setStatus('检测到登录界面，可点下方按钮手动取码', 'work');
    else if (inputPad()) setStatus('中枢连接断开，会自动补一个登录码重连', 'work');
    else if (looksLoggedIn()) setStatus('已登录。登录态过期时点「刷新登录态」', 'ok');
    else setStatus('待命中。会在出现登录界面时自动取码。', 'work');
  }

  /* 页面看起来已经是登录后的界面（没有键盘，但有自动化的内容） */
  function looksLoggedIn() {
    if (pinPad()) return false;
    var b = document.body;
    if (!b) return false;
    var t = b.innerText || '';
    return /自动化|中枢网关|设备列表/.test(t);
  }

  function setStatus(text, kind, onClick) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = kind === 'err' ? '#d93025' : (kind === 'ok' ? '#2fa84f' :
      (kind === 'warn' ? '#c46a00' : '#5a6472'));
    if (onClick) { statusEl.style.cursor = 'pointer'; statusEl.onclick = onClick; }
    else { statusEl.style.cursor = 'default'; statusEl.onclick = null; }
  }

  function setStatusWithLink(prefix, linkText, href, suffix) {
    if (!statusEl) return;
    statusEl.textContent = '';
    statusEl.style.color = '#5a6472';
    statusEl.style.cursor = 'default';
    statusEl.onclick = null;
    statusEl.appendChild(document.createTextNode(prefix));
    var a = document.createElement('a');
    a.textContent = linkText;
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.cssText = 'color:#2f7cff;text-decoration:underline';
    statusEl.appendChild(a);
    statusEl.appendChild(document.createTextNode(suffix));
  }

  /* 默认静默：主面板不建出来，只有右下角一个小圆点。
     只有「确实卡住了」才需要人看一眼 —— 见 alertUI 的调用点。
     注意：setStatus 在 statusEl 为空时是空操作，所以静默期间的状态更新不会出错。 */
  var alerted = false;
  function alertUI(text, kind, onClick) {
    //   否则 panelUp 一直是 false，小圆点的"悬停展开"就会和面板打架。
    if (!document.getElementById(BOX_ID)) showUI();
    alerted = true;
    setStatus(text, kind, onClick);
  }

  /* -------------------------------------------------------------- 手动兜底 */
  function manualBind() {
    document.addEventListener('keydown', function (e) {
      if (!pinPad()) return;
      if (e.key >= '0' && e.key <= '9') { clickKey(e.key); }
      else if (e.key === 'Backspace') {
        var d = document.querySelector('.pin-delete');
        if (d) d.click();
      }
    }, true);
    document.addEventListener('paste', function (e) {
      if (!pinPad()) return;
      var t = (e.clipboardData || window.clipboardData).getData('text') || '';
      var code = (t.match(/\d/g) || []).join('').slice(0, 6);
      if (code.length === 6) { e.preventDefault(); fillCode(code); }
    }, true);
  }

  /* ---------------------------------------------------------------- 启动 */
  /* 清掉旧版（v1.x）留下的界面。
     旧版和新版【同名不同源】，篡改猴会把两个都注入到页面上，
     于是右下角会同时冒出抓包窗口。旧版用 mgg-root / mgg-bubble /
     mgg-mask 这些 id，和我们完全不冲突，所以不会互相覆盖，得主动删。
     这一步只是让旧版"看不见" —— 真正的卸载要在篡改猴管理页里做。 */
  function removeOldVersionUI() {
    var ids = ['mgg-root', 'mgg-bubble', 'mgg-card', 'mgg-mask', 'mgg-modal'];
    //   的一律删掉"—— 而新加的小圆点 id 叫 `mgg-auto-login-dot`，正好踩中，
    //   会被它自己删掉（旧版清理每 500ms 跑一次，盯 12 秒）。
    //   所以这里必须把**我们自己的**两个 id 一起排除。
    var MINE = { 'mgg-auto-login': 1, 'mgg-auto-login-dot': 1 };
    function sweep() {
      var hit = false;
      for (var i = 0; i < ids.length; i++) {
        var el = document.getElementById(ids[i]);
        if (el && el.parentNode) { el.parentNode.removeChild(el); hit = true; }
      }
      var racks = document.querySelectorAll('[class*="mgg-"], [id^="mgg-"]');
      for (var j = 0; j < racks.length; j++) {
        var e = racks[j];
        if (MINE[e.id]) continue;              // ← 自己人，别动
        if (e.parentNode) { e.parentNode.removeChild(e); hit = true; }
      }
      return hit;
    }
    sweep();
    // 旧版可能会晚一点才建界面，所以盯一小会儿
    var n = 0;
    var t = setInterval(function () {
      sweep();
      if (++n >= 24) clearInterval(t);   // 盯约 12 秒
    }, 500);
  }

  function isGeekPage() {
    try {
      //   杜绝「局域网其它页面恰好有同名输入框」的误触发。
      if (/米家自动化极客版/.test(document.title || '')) return true;
      if ((pinPad() || inputPad()) &&
          (/米家自动化极客版/.test(document.title || '') ||
           (document.body && /米家自动化极客版/.test(document.body.innerText || '')))) return true;
      if (document.body && /米家自动化极客版/.test(document.body.innerText || '')) return true;
    } catch (e) {}
    return false;
  }

  function boot() {
    if (!document.body) return setTimeout(boot, 200);
    // 先确认是极客版页面再执行清理与挂载，避免对局域网内其他网页（NAS/路由器等）
    // 产生额外 DOM 轮询或误删页面元素。
    if (isGeekPage()) {
      startCore();
      return;
    }
    var waited = 0;
    var identify = setInterval(function () {
      waited += 500;
      if (isGeekPage()) { clearInterval(identify); startCore(); return; }
      if (waited >= 10000) { clearInterval(identify); return; }
    }, 500);
  }

  function startCore() {
    purgeLegacyCfg();          // ★ 确认是极客版后再清旧版遗留存储与界面
    removeOldVersionUI();
    try {                      // SHA-1 自检（标准向量 abc）
      var t = sha1Bytes(strToBytes('abc')), hx = '';
      for (var i = 0; i < 20; i++) hx += ('0' + t[i].toString(16)).slice(-2);
      if (hx !== 'a9993e364706816aba3e25717850c26c9cd0d89d')
        console.warn('[极客版自动登录] SHA-1 自检失败：', hx);
    } catch (e) {}
    // 常驻小圆点（默认静默不遮挡画面；悬停/点击圆点或 Ctrl+Alt+L 可呼出面板，
    // 失败或登录过期时自动弹出面板提示）。
    buildDot();
    manualBind();
    document.addEventListener('visibilitychange', function () {
      if (!awaitingRelogin) return;
      if (document.hidden) {
        leftForRelogin = true;
        return;
      }
      if (!leftForRelogin) return;
      awaitingRelogin = false;
      leftForRelogin = false;
      setTimeout(function () {
        if (busy) return;
        if (expired || readyPad()) {
          refreshCred({ fromReturn: true }).catch(function () {});
        }
      }, 400);
    });
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      // 两种输码界面都算：首次登录的虚拟键盘、断连后的输入框
      if (readyPad()) { clearInterval(timer); autoLogin('就绪'); return; }
      // 打开时就已经是登录后的界面：直接收手，什么都不用做
      if (tries >= 10 && looksLoggedIn()) { clearInterval(timer); return; }
      if (tries > 40) clearInterval(timer);
    }, 300);
    function isOwnNode(node) {
      var cur = node;
      while (cur) {
        if (cur.id === BOX_ID || cur.id === DOT_ID) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    function isOwnMutation(records) {
      if (!records || !records.length) return false;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (!r) continue;
        if (isOwnNode(r.target)) continue;
        // 挂载/卸载脚本自身面板（document.body 直接子节点变化）也算自身改动，绝不自激触发重试
        var added = r.addedNodes || [], removed = r.removedNodes || [];
        var touched = added.length + removed.length;
        if (touched > 0) {
          var allOwn = true;
          for (var a = 0; a < added.length; a++) { if (!isOwnNode(added[a])) { allOwn = false; break; } }
          for (var b = 0; allOwn && b < removed.length; b++) { if (!isOwnNode(removed[b])) { allOwn = false; break; } }
          if (allOwn) continue;
        }
        return false;
      }
      return true;
    }
    var mo = new MutationObserver(function (records) {
      if (isOwnMutation(records)) return;
      // 用户手动输码进入已登录页后，自动解除非过期类暂停/退避重试并收起旧提示卡片
      if (!busy && !expired && !readyPad() && looksLoggedIn() && (paused || alerted || failStreak > 0)) {
        clearRetryTimer();
        paused = false;
        failStreak = 0;
        needVerifyDid = false;
        coolUntil = Date.now() + 15000;
        hideUI();
        return;
      }
      if (readyPad() && !busy && !paused) autoLogin('DOM变化');
    });
    try { mo.observe(document.documentElement, { childList: true, subtree: true }); } catch (e) {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // 仅向页面暴露脱敏后的调试接口，绝不把内存中的 serviceToken / ssecurity 挂到全局 window。
  window.MGG = {
    prefs: function () { return { auto: !!CFG.auto, routerDid: CFG.routerDid || '' }; },
    autoLogin: autoLogin,
    pinPad: pinPad, inputPad: inputPad, readyPad: readyPad,
    refresh: refreshCred,
    findDevice: resolveDid,
    show: showUI, hide: hideUI,
    isExpired: function () { return expired; },
    setExpired: setExpired,
    mintNote: function () { return lastMintNote; }
  };

  // Ctrl+Alt+L 手动叫出/收起面板（平时主面板是藏着的，不会挡操作；
  // 小圆点则一直常驻，作为"永远有地方可点"的兜底入口）
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.altKey && (e.key === 'l' || e.key === 'L')) {
      if (document.getElementById('mgg-auto-login')) hideUI(); else showUI();
    }
  }, true);
})();