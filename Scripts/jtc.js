/*
------------------------------------------
@Date: 2026.12.25
@Description: 捷停车（每日签到 / 浏览找优惠 / 浏览车位优选）—— Loon 版
------------------------------------------
移植自 Surge 模块 Tag36/Surge/main/jtc.sgmodule 的 jtc.js（v1.0.0），只做 Loon 适配：
- $persistentStore.read/write、$notification.post、$done 与 Surge 一致，无需改写
- $httpClient 的 timeout 单位是毫秒（Surge 是秒），这里固定 20000（=20s）
- 抓包只读 get_openid_by_code 这一次响应的 body，不发二次请求、不改响应，原样 $done({})
- 登录态没变化（token/userId 都没变）时静默，不重复通知

[Script]
http-response ^https?:\/\/www\.jslife\.com\.cn\/wxhttp\/weixin\/xcx\/get_openid_by_code(\?.*)?$ script-path=jtc.js, requires-body=true, timeout=20, tag=捷停车登录态抓取
cron "32 8 * * *" script-path=jtc.js, tag=捷停车签到, enabled=true, timeout=300

[MITM]
hostname = www.jslife.com.cn
*/

const CONFIG = {
  // ===== 行为开关 =====
  capture: true,           // 抓包开关（插件参数 capture=false 可关闭）
  doBrowse: true,          // 浏览找优惠 + 浏览车位优选
  videoMax: 0,             // 看视频次数，0=关闭（有封号风险，按需开启）
  enableReport: true,      // 埋点上报
  notify: true,            // 结束时通知
  debugTasks: false,       // 打印任务明细
};

(function applyArgs() {
  if (typeof $argument === "undefined" || $argument === null) return;
  const parseBool = function (v, def) {
    const s = String(v).trim().toLowerCase();
    if (s === "true" || s === "1" || s === "yes") return true;
    if (s === "false" || s === "0" || s === "no") return false;
    return def;
  };
  const applyKV = function (k, v) {
    if (v === undefined || v === null) return;
    const sv = String(v).trim();
    if (!sv || sv.indexOf("{{{") >= 0) return;
    if (k === "capture") CONFIG.capture = parseBool(sv, CONFIG.capture);
    else if (k === "doBrowse") CONFIG.doBrowse = parseBool(sv, CONFIG.doBrowse);
    else if (k === "videoMax") {
      const n = parseInt(sv, 10);
      if (!isNaN(n) && n >= 0) CONFIG.videoMax = n;
    } else if (k === "notify") CONFIG.notify = parseBool(sv, CONFIG.notify);
    else if (k === "debugTasks") CONFIG.debugTasks = parseBool(sv, CONFIG.debugTasks);
  };
  try {
    if (typeof $argument === "object") {
      Object.keys($argument).forEach(function (k) { applyKV(k, $argument[k]); });
      return;
    }
    const raw = String($argument).trim();
    if (!raw) return;
    if (raw.charAt(0) === "{") {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object") {
        Object.keys(obj).forEach(function (k) { applyKV(k, obj[k]); });
        return;
      }
    }
    raw.split("&").forEach(function (pair) {
      const eq = pair.indexOf("=");
      if (eq <= 0) return;
      const k = pair.slice(0, eq).trim();
      let v = pair.slice(eq + 1).trim();
      try { v = decodeURIComponent(v); } catch (e) {}
      applyKV(k, v);
    });
  } catch (e) {}
})();

const SCRIPT_NAME = "捷停车";
const WX_APPID = "wx24b70f0ad2a9a89a";
const APP_VERSION = "347";
const PLATFORM = "WX_XCX_JTC";
const REQ_SOURCE = "WX_XCX_JTC";
const OS_TYPE = "IOS";
const BASE = "https://mbr.jparking.cn/member-core-gateway";
const SHOW_QUERY_URL = BASE + "/integral/v2/show/query";
const TASK_REG_CHECK_URL = BASE + "/integral/v2/task-register/check-receive";
const TASK_REG_RECEIVE_URL = BASE + "/integral/v2/task-register/receive";
const TASK_QUERY_URL = BASE + "/integral/v2/task/query-new";
const RECEIVE_URL = BASE + "/integral/v2/task/receive";
const COMPLETE_URL = BASE + "/integral/v2/task/complete";
const AD_TOKEN_URL = BASE + "/integral/v2/task/token";
const REPORT_URL = "https://etgw.jparking.cn/data-report-gateway/syt-data-report/receive";
const REPORT_SECRET = "GaT92Kf6cbDc1Pea9S720GJnL56A14x3R";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.80(0x18005035) NetType/WIFI Language/zh_CN";
const REFERER = "https://servicewechat.com/" + WX_APPID + "/" + APP_VERSION + "/page-frame.html";

const ACCOUNT_DELAY = 10000;
const REQUEST_DELAY_MIN = 1200;
const REQUEST_DELAY_MAX = 2500;
const BROWSE_WAIT_DEFAULT = 10;
const VIDEO_WAIT_MIN = 12;
const VIDEO_WAIT_MAX = 22;
const STORE_TOKEN = "jtc_data";

// ───────────────────────── 基础工具 ─────────────────────────

function log(msg) { console.log(msg); }
function logScript(tag, msg) { log("[" + tag + "] " + msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function randInt(lo, hi) { return Math.floor(Math.random() * (hi - lo + 1)) + lo; }
function randFloat(lo, hi) { return Math.random() * (hi - lo) + lo; }
function maskMobile(m) {
  m = String(m || "");
  return (m.length === 11 && /^\d+$/.test(m)) ? m.slice(0, 3) + "****" + m.slice(7) : (m || "?");
}
function maskMobileOrName(m, fallback) {
  const s = String(m || "");
  if (s.length === 11 && /^\d+$/.test(s)) return maskMobile(s);
  return s || fallback || "?";
}
function isBizOk(data) {
  if (!data || typeof data !== "object") return false;
  const code = String(data.code === undefined || data.code === null ? "" : data.code);
  if (code && code !== "0") return false;
  return data.success === true || code === "0";
}
function isAlreadyMsg(msg) {
  const s = String(msg || "");
  return ["已领取", "已领过", "已完成", "已签到", "已结束", "已过期", "今日已",
    "重复", "领取过", "已达上限", "最大次数", "上限", "无需领取"]
    .some(function (x) { return s.indexOf(x) >= 0; });
}
function isRiskMsg(msg) {
  const s = String(msg || "");
  return ["人机校验", "账户异常", "风控", "风险"].some(function (x) { return s.indexOf(x) >= 0; });
}

// JSON 序列化格式（", " 与 ": " 分隔，中文原样），用于埋点 eventProperty
function pyJson(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") {
    return JSON.stringify(v).replace(/[\u007f-\uffff]/g, function (c) {
      return c; // 保留中文原样（ensure_ascii=False）
    });
  }
  if (typeof v === "number") return isFinite(v) ? String(v) : "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return "[" + v.map(pyJson).join(", ") + "]";
  if (typeof v === "object") {
    const ks = Object.keys(v).filter(function (k) { return v[k] !== undefined; });
    return "{" + ks.map(function (k) { return JSON.stringify(k) + ": " + pyJson(v[k]); }).join(", ") + "}";
  }
  return "null";
}

// ───────────────────────── MD5（纯 JS，UTF-8） ─────────────────────────

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function md5(str) {
  const bytes = utf8Bytes(String(str));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const lo = bitLen >>> 0;
  const hi = Math.floor(bitLen / 0x100000000) >>> 0;
  bytes.push(lo & 0xff, (lo >>> 8) & 0xff, (lo >>> 16) & 0xff, (lo >>> 24) & 0xff);
  bytes.push(hi & 0xff, (hi >>> 8) & 0xff, (hi >>> 16) & 0xff, (hi >>> 24) & 0xff);

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = [];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < bytes.length; off += 64) {
    const M = [];
    for (let j = 0; j < 16; j++) {
      const p = off + j * 4;
      M[j] = (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)) >>> 0;
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = ((B & C) | ((~B) & D)) >>> 0; g = i; }
      else if (i < 32) { F = ((D & B) | ((~D) & C)) >>> 0; g = (5 * i + 1) % 16; }
      else if (i < 48) { F = (B ^ C ^ D) >>> 0; g = (3 * i + 5) % 16; }
      else { F = (C ^ (B | (~D))) >>> 0; g = (7 * i) % 16; }
      const tmp = D;
      D = C; C = B;
      const sum = (A + F + K[i] + M[g]) >>> 0;
      const rot = ((sum << S[i]) | (sum >>> (32 - S[i]))) >>> 0;
      B = (B + rot) >>> 0;
      A = tmp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map(function (n) {
    let s = "";
    for (let i = 0; i < 4; i++) s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
    return s;
  }).join("");
}

// ───────────────────────── 平台适配（Loon） ─────────────────────────

function storeRead(key) {
  try { return $persistentStore.read(key) || ""; }
  catch (e) { return ""; }
}
function storeWrite(val, key) {
  try { return $persistentStore.write(val, key); }
  catch (e) { return false; }
}

// ───────────────────────── 网络 ─────────────────────────

async function httpRequest(method, url, headers, bodyObj) {
  const req = { url: url, headers: headers || {} };
  if (bodyObj !== undefined && bodyObj !== null) {
    req.body = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  }
  const m = String(method || "GET").toUpperCase();
  return new Promise(function (resolve, reject) {
    req.timeout = 20000; // Loon 单位毫秒
    const cb = function (error, response, data) {
      if (error) return reject(new Error(String(error)));
      const status = (response && (response.status || response.statusCode)) || 0;
      let body = data;
      if (body === undefined || body === null) body = "";
      if (typeof body !== "string") {
        try { body = String(body); } catch (e) { body = ""; }
      }
      resolve({ status: status, headers: (response && response.headers) || {}, body: body });
    };
    if (m === "POST") $httpClient.post(req, cb);
    else $httpClient.get(req, cb);
  });
}

async function requestJson(method, url, headers, bodyObj) {
  try {
    const res = await httpRequest(method, url, headers, bodyObj);
    let data = null;
    try { data = JSON.parse(res.body); } catch (e) { data = null; }
    return { ok: true, status: res.status, data: data, raw: res.body };
  } catch (e) {
    return { ok: false, status: 0, data: null, raw: "", error: String((e && e.message) || e) };
  }
}

function sleepRand(lo, hi) {
  const t = randFloat(lo, hi);
  if (t > 0) return sleep(t * 1000);
  return Promise.resolve();
}
function reqPause() { return sleepRand(REQUEST_DELAY_MIN / 1000, REQUEST_DELAY_MAX / 1000); }
function reportPause(loMs, hiMs) { return sleep(randInt(loMs === undefined ? 200 : loMs, hiMs === undefined ? 400 : hiMs)); }

// ───────────────────────── 捷停车接口 ─────────────────────────

function apiHeaders(token, openId) {
  const h = {
    "Host": "mbr.jparking.cn",
    "content-type": "application/json;charset=UTF-8",
    "User-Agent": UA,
    "Referer": REFERER,
    "Accept": "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "applicationVersion": "1.5.3",
  };
  if (token) h.token = token;
  if (openId) { h.UC_ID = openId; h.uc_id = openId; }
  return h;
}

async function jtcShowQuery(userId, token, openId, name, silent) {
  const body = { userId: userId, openId: openId, h5Source: REQ_SOURCE, reqVersion: "V2.0" };
  const r = await requestJson("POST", SHOW_QUERY_URL, apiHeaders(token, openId), body);
  if (!r.ok || !isBizOk(r.data)) {
    if (!silent) logScript("捷停车", "积分首页查询失败 (" + name + "): " + ((r.data && (r.data.message || r.data.msg)) || r.error || "未知"));
    return null;
  }
  return (r.data.data && typeof r.data.data === "object") ? r.data.data : null;
}

function showSignStatus(showInfo) {
  const sa = (showInfo && showInfo.signArea) || {};
  return isTruthy(sa.signStatus) === true;
}

async function jtcRegisterReward(userId, token, openId, name) {
  const chk = await requestJson("POST", TASK_REG_CHECK_URL, apiHeaders(token, openId),
    { userId: userId, openId: openId, platformType: REQ_SOURCE });
  if (!chk.ok || !isBizOk(chk.data)) return 0;
  const d = (chk.data.data && typeof chk.data.data === "object") ? chk.data.data : {};
  if (!d.checkTag || !d.taskNo) return 0;
  const body = {
    userId: userId,
    taskNo: d.taskNo,
    reqSource: REQ_SOURCE,
    platformType: PLATFORM,
    osType: OS_TYPE,
    token: token,
    openId: openId,
  };
  const r = await requestJson("POST", TASK_REG_RECEIVE_URL, apiHeaders(token, openId), body);
  if (r.ok && isBizOk(r.data)) {
    const pts = parseInt(d.integralValue || 0, 10) || 0;
    logScript("捷停车", name + " 报名奖励: +" + pts + " 停车币 ✅");
    return pts;
  }
  const msg = (r.data && (r.data.message || r.data.msg)) || r.error || "未知";
  logScript("捷停车", name + " 报名奖励领取失败: " + msg);
  return 0;
}

function statusCn(st) {
  const s = String(st || "").toUpperCase();
  return ({ GOTO: "可做", RECEIVE: "可领", DOWN: "已完成", FINISH: "已完成", DONE: "已完成" })[s] || s || "-";
}
function formatTaskBrief(tasks) {
  if (!tasks || !tasks.length) return "无";
  const byNo = {};
  tasks.forEach(function (t) { if (t && t.taskNo) byNo[t.taskNo] = t; });
  const parts = [];
  ["T01", "T47", "T02"].forEach(function (no) {
    const t = byNo[no];
    if (!t) return;
    parts.push((t.showTitle || no) + "(" + statusCn(t.taskStatus) + ")");
  });
  const todo = tasks.filter(function (t) {
    return t && ["GOTO", "RECEIVE", ""].indexOf(String(t.taskStatus || "").toUpperCase()) >= 0;
  }).length;
  const done = tasks.filter(function (t) {
    return t && ["DOWN", "FINISH", "DONE"].indexOf(String(t.taskStatus || "").toUpperCase()) >= 0;
  }).length;
  return (parts.length ? parts.join("、") : "关键任务无") + " | 可做" + todo + " 服务端完成" + done + " 共" + tasks.length;
}

async function jtcTaskList(userId, token, openId, name) {
  const body = { userId: userId, platformType: PLATFORM, osType: OS_TYPE, reqVersion: "V2.0" };
  const r = await requestJson("POST", TASK_QUERY_URL, apiHeaders(token, openId), body);
  if (!r.ok) { logScript("捷停车", "任务列表失败 (" + name + "): " + r.error); return []; }
  const data = r.data;
  if (!isBizOk(data)) {
    logScript("捷停车", "任务列表业务失败: " + String(r.raw || "").slice(0, 200));
    return [];
  }
  const tasks = Array.isArray(data.data) ? data.data : [];
  if (CONFIG.debugTasks) {
    logScript("捷停车", name + " 任务: " + formatTaskBrief(tasks));
    tasks.forEach(function (t, i) {
      logScript("任务明细", "[" + (i + 1) + "/" + tasks.length + "] " + t.taskNo + " " + t.showTitle +
        " status=" + t.taskStatus + " 分值=" + t.integralValue + " 次数=" + t.receiveTimes +
        " 周期=" + t.frequencyLimit + " 浏览=" + t.browseSeconds + "s 类型=" + t.operateType);
    });
  }
  return tasks;
}

function isTruthy(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (["1", "true", "yes", "y", "已签到", "signed", "done"].indexOf(s) >= 0) return true;
    if (["0", "false", "no", "n", "未签到", "", "none", "null"].indexOf(s) >= 0) return false;
    return null;
  }
  return !!v;
}
const TASK_CN = { T00: "签到", T01: "浏览找优惠", T47: "浏览车位优选", T02: "看视频" };
function taskCn(no) { return TASK_CN[no] || no; }

async function jtcReceive(userId, token, openId, taskNo, name) {
  const body = {
    userId: userId,
    openId: openId,
    taskNo: taskNo,
    reqSource: REQ_SOURCE,
    platformType: PLATFORM,
    osType: OS_TYPE,
    token: token,
  };
  const r = await requestJson("POST", RECEIVE_URL, apiHeaders(token, openId), body);
  if (!r.ok) {
    logScript("捷停车", "receive " + taskNo + " 失败 (" + name + "): " + r.error);
    return { ok: false, pts: 0, msg: r.error };
  }
  const data = r.data || {};
  const ok = isBizOk(data);
  let pts = 0;
  if (ok) {
    const d = data.data;
    if (typeof d === "number") pts = parseInt(d, 10) || 0;
    else if (d && typeof d === "object") pts = parseInt(d.integralValue || d.data || 0, 10) || 0;
    return { ok: true, pts: pts, msg: "ok" };
  }
  const msg = data.message || data.msg || JSON.stringify(data).slice(0, 120);
  if (String(data.code) === "SYT0999") logScript("捷停车", name + " 登录态失效（SYT0999），请打开小程序重新抓包");
  else logScript("捷停车", "领取【" + taskCn(taskNo) + "】(" + name + "): " + msg);
  return { ok: false, pts: 0, msg: String(msg) };
}

async function jtcComplete(userId, token, openId, taskNo, name, opts) {
  opts = opts || {};
  const body = {
    userId: userId,
    taskNo: taskNo,
    receiveTag: !!opts.receiveTag,
    reqSource: opts.reqSource || REQ_SOURCE,
    platformType: PLATFORM,
    osType: OS_TYPE,
    token: token,
  };
  if (opts.adToken) body.adToken = opts.adToken;
  if (opts.adTime !== undefined && opts.adTime !== null) body.adTime = opts.adTime;
  const r = await requestJson("POST", COMPLETE_URL, apiHeaders(token, openId), body);
  if (!r.ok) {
    logScript("捷停车", "complete " + taskNo + " 失败 (" + name + "): " + r.error);
    return { ok: false, pts: 0, msg: r.error };
  }
  const data = r.data || {};
  const ok = isBizOk(data);
  let pts = 0;
  if (ok) {
    const d = data.data;
    if (d && typeof d === "object") pts = parseInt(d.integralValue || 0, 10) || 0;
    else if (typeof d === "number") pts = parseInt(d, 10) || 0;
    return { ok: true, pts: pts, msg: "ok" };
  }
  const msg = data.message || data.msg || JSON.stringify(data).slice(0, 120);
  if (String(data.code) === "SYT0999") logScript("捷停车", name + " 登录态失效（SYT0999），请打开小程序重新抓包");
  else logScript("捷停车", "完成【" + taskCn(taskNo) + "】(" + name + "): " + msg);
  return { ok: false, pts: 0, msg: String(msg) };
}

async function jtcAdToken(userId, token, name, adTime) {
  const body = { userId: userId, taskNo: "T02", platformType: PLATFORM, adTime: adTime };
  const r = await requestJson("POST", AD_TOKEN_URL, apiHeaders(token), body);
  if (!r.ok) { logScript("捷停车", "adToken 失败 (" + name + "): " + r.error); return null; }
  const data = r.data;
  if (isBizOk(data)) {
    const d = (data.data && typeof data.data === "object") ? data.data : {};
    const t = d.token || null;
    if (t) logScript("捷停车", "adToken 成功 next=" + d.nextIntegralValue);
    return t;
  }
  logScript("捷停车", "adToken 失败: " + String(r.raw || "").slice(0, 200));
  return null;
}

function findTask(tasks, taskNo) {
  return tasks.find(function (t) { return t && t.taskNo === taskNo; }) || null;
}
function taskInfoOrDefault(task, taskNo, title) {
  return task || { taskNo: taskNo, showTitle: title, taskStatus: "GOTO" };
}
function browseSecondsOf(task, def) {
  def = def === undefined ? BROWSE_WAIT_DEFAULT : def;
  let raw = def;
  if (task && task.browseSeconds !== undefined && task.browseSeconds !== null && task.browseSeconds !== "") {
    const n = parseInt(task.browseSeconds, 10);
    raw = isNaN(n) ? def : n;
  }
  return Math.max(raw + randInt(3, 5), 15);
}
function getLocation() {
  // 默认北京坐标 + 抖动（不依赖 ipinfo 外网请求）
  return {
    lon: 116.413384 + randFloat(-0.02, 0.02),
    lat: 39.910925 + randFloat(-0.02, 0.02),
  };
}

// ───────────────────────── 埋点上报 ─────────────────────────

function generateReportSign(data) {
  const parts = [];
  Object.keys(data).sort().forEach(function (key) {
    const value = data[key];
    if (value !== null && value !== undefined) parts.push(key + "=" + String(value));
  });
  return md5(parts.join("&") + "&" + REPORT_SECRET).toUpperCase();
}

function createReportData(userId, openId, eventName, pageEventName, taskInfo, extraProps, longitude, latitude, ua) {
  const timestamp = Date.now();
  const nonce = String(randInt(1000000, 9999999)) + String(timestamp);

  const eventProperty = { pageEventName: pageEventName || "RentalPage" };
  if (extraProps && typeof extraProps === "object") {
    Object.keys(extraProps).forEach(function (k) { eventProperty[k] = extraProps[k]; });
  }
  if (eventName === "GoToFinishClick" && taskInfo) {
    Object.assign(eventProperty, {
      TaskName: taskInfo.showTitle || "",
      TaskNo: taskInfo.taskNo || "",
      pageEventName: "PointsTaskPage",
      referrer: "pages/my/my",
      curPgUrl: "subPkg/tcb/index",
    });
  } else if (["TaskStart", "TaskAction", "TaskProgress", "TaskFinish", "TaskReceive"].indexOf(eventName) >= 0 && taskInfo) {
    Object.assign(eventProperty, {
      TaskName: taskInfo.showTitle || "",
      TaskNo: taskInfo.taskNo || "",
      stage: eventName,
      pageEventName: "PointsTaskPage",
    });
  }

  const data = {
    opSystem: "iOS",
    opSystemVersion: "iOS 16.6.1",
    phoneModel: "iPhone",
    brand: "Apple",
    language: "zh_CN",
    userAgent: ua || UA,
    deviceId: "",
    screenResolution: "390*844",
    longitude: longitude,
    latitude: latitude,
    serviceProviders: "",
    netType: "wifi",
    productName: "捷停车微信小程序",
    productVersion: "4.0.6.26",
    dataSourceType: "JTC_WX_MINI",
    userId: userId,
    openId: openId,
    eventStartTime: timestamp,
    MaterialId: "",
    SourceId: "",
    eventType: "activity",
    eventName: eventName,
    eventProperty: pyJson(eventProperty),
    signType: "MD5",
    timestamp: timestamp,
    nonce: nonce,
  };
  data.sign = generateReportSign(data);
  return data;
}

async function sendDataReport(userId, openId, eventName, taskInfo, extraProps, lon, lat, name) {
  if (!CONFIG.enableReport) return false;
  if (!userId) return false;
  try {
    const body = createReportData(userId, openId || "", eventName || "ShowGoToClaim", "RentalPage",
      taskInfo || null, extraProps || null, lon, lat, UA);
    const headers = {
      "Host": "etgw.jparking.cn",
      "applicationVersion": "1.5.3",
      "User-Agent": UA,
      "xweb_xhr": "1",
      "Content-Type": "application/json",
      "uc_id": openId || "",
      "Accept": "*/*",
      "Referer": REFERER,
      "Accept-Language": "zh-CN,zh;q=0.9",
    };
    const r = await httpRequest("POST", REPORT_URL, headers, body);
    if (r.status >= 400) {
      logScript("埋点", eventName + " 异常 (" + (name || "-") + "): HTTP " + r.status);
    }
    return true;
  } catch (e) {
    logScript("埋点", eventName + " 失败 (" + (name || "-") + "): " + e);
    return false;
  }
}

// ───────────────────────── 业务动作 ─────────────────────────

async function simulateBrowseTask(userId, openId, taskNo, taskInfo, name, lon, lat) {
  const title = taskInfo.showTitle || taskNo;
  const label = taskNo === "T01" ? "浏览找优惠" : (taskNo === "T47" ? "浏览车位优选" : title);
  const stay = browseSecondsOf(taskInfo);
  logScript("捷停车", name + " " + label + ": 等待停留 " + stay + "s ...");
  await sendDataReport(userId, openId, "TaskStart", taskInfo, { step: "start" }, lon, lat, name);
  await reportPause(150, 300);
  await sendDataReport(userId, openId, "PageView", taskInfo, null, lon, lat, name);
  await sleepRand(0.8, 1.4);
  if (taskNo === "T01") {
    await sendDataReport(userId, openId, "FindDiscountClick", taskInfo, null, lon, lat, name);
    await sleepRand(0.8, 1.5);
    await sleep(stay * 1000);
    await sendDataReport(userId, openId, "TaskAction", taskInfo, { action: "find_discount" }, lon, lat, name);
  } else if (taskNo === "T47") {
    await sendDataReport(userId, openId, "ParkingSpaceClick", taskInfo, null, lon, lat, name);
    await sleepRand(0.8, 1.5);
    await sleep(stay * 1000);
    await sendDataReport(userId, openId, "TaskAction", taskInfo, { action: "view_parking" }, lon, lat, name);
  } else {
    await sleep(stay * 1000);
    await sendDataReport(userId, openId, "TaskAction", taskInfo, { action: "browse" }, lon, lat, name);
  }
  await reportPause(300, 600);
  await sendDataReport(userId, openId, "TaskProgress", taskInfo, { progress: "100%" }, lon, lat, name);
  await reportPause(150, 350);
  return stay;
}

async function doReceiveWithReport(userId, token, openId, taskNo, taskInfo, name, lon, lat) {
  const tinfo = taskInfoOrDefault(taskInfo, taskNo, taskNo);
  await sendDataReport(userId, openId, "GoToClaimClick", tinfo, null, lon, lat, name);
  await reportPause(150, 280);
  await sendDataReport(userId, openId, "TaskReceive", tinfo, { step: "receive_start" }, lon, lat, name);
  await reportPause(150, 280);
  await sendDataReport(userId, openId, "ClaimClick", tinfo, null, lon, lat, name);
  await reportPause(200, 400);
  return jtcReceive(userId, token, openId, taskNo, name);
}

async function doCompleteBrowse(userId, token, openId, taskNo, taskInfo, name, lon, lat) {
  const tinfo = taskInfoOrDefault(taskInfo, taskNo,
    taskNo === "T01" ? "浏览找优惠" : (taskNo === "T47" ? "浏览车位优选" : taskNo));
  const status = String(tinfo.taskStatus || "").toUpperCase();
  if (status === "DOWN" || String(tinfo.taskStatus || "").indexOf("已") >= 0) {
    return [true, 0, "already", "已完成"];
  }
  if (status === "RECEIVE") {
    const r = await doReceiveWithReport(userId, token, openId, taskNo, tinfo, name, lon, lat);
    return [r.ok, r.pts, r.msg, "已可领"];
  }

  await simulateBrowseTask(userId, openId, taskNo, tinfo, name, lon, lat);
  const postWait = randFloat(3.0, 5.0);
  logScript("捷停车", name + " " + (tinfo.showTitle || taskNo) + ": 等待 " + postWait.toFixed(1) + "s（提交完成）...");
  await sleep(postWait * 1000);

  await sendDataReport(userId, openId, "GoToFinishClick", tinfo, null, lon, lat, name);
  await reportPause(400, 700);
  await sendDataReport(userId, openId, "TaskProgress", tinfo, { progress: "near_finish" }, lon, lat, name);
  await reportPause(200, 400);

  var c1 = await jtcComplete(userId, token, openId, taskNo, name, { receiveTag: false });
  if (!c1.ok) {
    const c2 = await jtcComplete(userId, token, openId, taskNo, name, { receiveTag: true });
    if (c2.ok) {
      await sendDataReport(userId, openId, "TaskFinish", tinfo, { stage: "finish" }, lon, lat, name);
      await reportPause(150, 300);
      await sendDataReport(userId, openId, "ShowGoToClaim", tinfo, null, lon, lat, name);
      return [true, c2.pts, c2.msg, "complete"];
    }
    if (isAlreadyMsg(c1.msg) || isAlreadyMsg(c2.msg)) {
      await sleepRand(1.0, 2.0);
      const r = await doReceiveWithReport(userId, token, openId, taskNo, tinfo, name, lon, lat);
      if (r.ok) return [true, r.pts, r.msg, "ok"];
      if (isAlreadyMsg(r.msg) || isAlreadyMsg(c1.msg) || isAlreadyMsg(c2.msg)) {
        return [true, 0, r.msg || c1.msg || c2.msg, "already"];
      }
      return [true, 0, c1.msg || c2.msg, "already"];
    }
    if (isRiskMsg(c1.msg) || isRiskMsg(c2.msg)) return [false, 0, c1.msg || c2.msg, "risk"];
    return [false, 0, c1.msg, "complete_fail"];
  }

  await reportPause(400, 700);
  await sendDataReport(userId, openId, "TaskFinish", tinfo, { stage: "finish" }, lon, lat, name);
  await reportPause(150, 300);
  await sendDataReport(userId, openId, "ShowGoToClaim", tinfo, null, lon, lat, name);

  await sleepRand(2.5, 4.5);
  const rr = await doReceiveWithReport(userId, token, openId, taskNo, tinfo, name, lon, lat);
  if (rr.ok) return [true, rr.pts || c1.pts, rr.msg, "ok"];
  if (isRiskMsg(rr.msg)) return [false, 0, rr.msg, "risk"];
  if (isAlreadyMsg(rr.msg)) return [true, 0, rr.msg, "already"];
  return [false, 0, rr.msg, "receive_fail"];
}

async function doVideoOnce(userId, token, openId, adTime, taskInfo, name, lon, lat, idx, total) {
  const tinfo = taskInfoOrDefault(taskInfo, "T02", "看视频");
  const wait = randInt(VIDEO_WAIT_MIN, VIDEO_WAIT_MAX);
  logScript("捷停车", name + " 看视频 " + idx + "/" + total + " 等待 " + wait + "s");
  await sendDataReport(userId, openId, "TaskStart", tinfo, { step: "start", videoIndex: idx }, lon, lat, name);
  await reportPause(200, 400);
  await sendDataReport(userId, openId, "PageView", tinfo, { page: "video_ad" }, lon, lat, name);
  const mid = Math.max(3, Math.floor(wait / 2));
  await sleep(mid * 1000);
  await sendDataReport(userId, openId, "TaskProgress", tinfo, { progress: "50%", videoIndex: idx }, lon, lat, name);
  await sleep((wait - mid) * 1000);
  await sendDataReport(userId, openId, "TaskAction", tinfo, { action: "watch_video", videoIndex: idx }, lon, lat, name);
  await reportPause(200, 400);
  await sendDataReport(userId, openId, "TaskProgress", tinfo, { progress: "100%", videoIndex: idx }, lon, lat, name);
  await reportPause(200, 400);
  await sendDataReport(userId, openId, "GoToFinishClick", tinfo, null, lon, lat, name);
  await reportPause(300, 600);

  const adToken = await jtcAdToken(userId, token, name, adTime);
  if (!adToken) return [false, 0, "adToken失败"];

  const c1 = await jtcComplete(userId, token, openId, "T02", name, { receiveTag: false, adToken: adToken, adTime: adTime });
  if (!c1.ok) {
    const c2 = await jtcComplete(userId, token, openId, "T02", name, { receiveTag: true, adToken: adToken, adTime: adTime });
    if (c2.ok) {
      await sendDataReport(userId, openId, "TaskFinish", tinfo, { stage: "finish", videoIndex: idx }, lon, lat, name);
      return [true, c2.pts, c2.msg];
    }
    if (isAlreadyMsg(c1.msg) || isAlreadyMsg(c2.msg)) return [true, 0, c1.msg || c2.msg];
    return [false, 0, c1.msg || c2.msg];
  }
  await sendDataReport(userId, openId, "TaskFinish", tinfo, { stage: "finish", videoIndex: idx }, lon, lat, name);
  await reportPause(150, 300);
  await sendDataReport(userId, openId, "ShowGoToClaim", tinfo, null, lon, lat, name);
  await sleepRand(1.5, 3.0);
  const r = await doReceiveWithReport(userId, token, openId, "T02", tinfo, name, lon, lat);
  if (r.ok) return [true, r.pts || c1.pts, r.msg];
  if (c1.pts) return [true, c1.pts, c1.msg];
  if (isAlreadyMsg(r.msg) || isAlreadyMsg(c1.msg)) return [true, 0, r.msg || c1.msg];
  return [false, 0, r.msg];
}

// ───────────────────────── 结果格式化 ─────────────────────────

function joinParts(parts, sep) {
  return parts.map(function (p) { return String(p || "").trim(); }).filter(Boolean).join(sep || ", ");
}
function normalizePart(p) {
  let s = String(p || "").trim();
  if (!s) return "";
  if (s.indexOf("签到+") === 0 || s === "签到成功") {
    if (s.indexOf("·") >= 0) s = s.split("·")[0];
    return s.indexOf("签到+") === 0 ? s : "签到成功";
  }
  if (s.indexOf("已签到") === 0) return "已签到";
  if (s === "签到失败") return "签到失败";
  if (s.indexOf("找优惠+") === 0 || s.indexOf("优惠+") === 0 || s.indexOf("浏览+") === 0) {
    return "优惠+" + s.split("+").pop();
  }
  if (/找优惠已完成|优惠已完成|浏览已完成/.test(s)) return "优惠完成";
  if (/找优惠已领|优惠已领|浏览已领/.test(s)) return "优惠已领";
  if (/找优惠失败|优惠失败/.test(s) || s === "浏览失败") return "优惠失败";
  if (["找优惠成功", "优惠成功", "浏览成功"].indexOf(s) >= 0) return "优惠完成";
  if (s.indexOf("车位优选+") === 0 || s.indexOf("车位+") === 0) {
    return "车位+" + s.split("+").pop();
  }
  if (/车位优选已完成|车位已完成/.test(s)) return "车位完成";
  if (/车位优选已领|车位已领/.test(s)) return "车位已领";
  if (/车位优选失败/.test(s) || s === "车位失败") return "车位失败";
  if (["车位优选成功", "车位成功"].indexOf(s) >= 0) return "车位完成";
  if (s.indexOf("视频") === 0 && s.indexOf("+") >= 0) return s;
  if (/视频已完成|视频完成/.test(s)) return "视频完成";
  if (s.indexOf("视频已领") >= 0) return "视频已领";
  if (s === "视频失败") return "视频失败";
  if (s === "视频成功") return "视频完成";
  return s;
}
function formatDetailParts(parts) {
  const out = [];
  parts.forEach(function (p) {
    const n = normalizePart(p);
    if (n && out.indexOf(n) < 0) out.push(n);
  });
  return out;
}
function formatResultLine(name, ptsBefore, gained, parts) {
  let detail = joinParts(formatDetailParts(parts), ", ");
  if (detail && detail.split(", ").every(function (x) {
    return ["签到失败", "优惠失败", "车位失败", "视频失败"].indexOf(x) >= 0;
  })) {
    detail = detail.indexOf("签到失败") >= 0 ? "签到失败" : detail.split(", ")[0];
  }
  let line = "[" + name + "] 停车币: " + ptsBefore + (gained > 0 ? "+" + gained : "");
  if (detail) line += " (" + detail + ")";
  return line;
}
function formatNotifyLine(name, ptsBefore, gained, parts) {
  const detail = joinParts(formatDetailParts(parts), ", ");
  if (detail && detail.indexOf("签到失败") >= 0) {
    return "[" + name + "] 停车币: " + ptsBefore + (gained === 0 ? "" : "+" + gained) + " (签到失败)";
  }
  if (detail && detail.indexOf("已签到") >= 0) return "[" + name + "] 停车币: " + ptsBefore + (gained > 0 ? "+" + gained : "") + " (已签到)";
  if (gained === 0) return "[" + name + "] 停车币: " + ptsBefore;
  return "[" + name + "] 停车币: " + ptsBefore + "+" + gained;
}

// ───────────────────────── 多账号登录态 ─────────────────────────

// jtc_data 固定格式：单行 JSON 数组
// [{"token":"...","userId":"...","openId":"...","mobile":"...","name":"...","capturedAt":0}]
function parseStoredAccounts() {
  let raw = "";
  raw = storeRead(STORE_TOKEN);
  if (!raw) return [];
  let data = null;
  try { data = JSON.parse(raw); } catch (e) { data = null; }
  if (!Array.isArray(data)) return [];
  const out = [];
  data.forEach(function (it, i) {
    if (!it || typeof it !== "object" || !it.token) return;
    const mobile = String(it.mobile || "");
    const userId = String(it.userId || "");
    const name = "账号 " + (out.length + 1);
    out.push({
      token: String(it.token),
      userId: userId,
      openId: String(it.openId || ""),
      mobile: mobile,
      name: name,
      capturedAt: it.capturedAt || 0,
    });
  });
  return out;
}

async function processAccount(acc, index, total) {
  const name0 = acc.name || ("账号 " + index);
  const out = { account: name0, ok: false, status: "skipped", line: "[" + name0 + "] 跳过", gained: 0 };
  logScript(SCRIPT_NAME, "[" + index + "/" + total + "] 处理账号: " + name0);

  let token = acc.token || "";
  let userId = acc.userId || "";
  let openId = acc.openId || "";

  if (!token) {
    logScript("捷停车", name0 + " 无可用登录态，请开启抓包开关后用微信打开捷停车小程序刷新");
    out.status = "login_expired";
    out.line = "[" + name0 + "] 登录态失效，请打开小程序";
    return out;
  }
  const showInfo = (await jtcShowQuery(userId, token, openId, name0)) || {};
  if (!showInfo.infoArea) {
    logScript("捷停车", name0 + " 登录态已失效，请开启抓包开关后用微信打开捷停车小程序刷新");
    out.status = "login_expired";
    out.line = "[" + name0 + "] 登录态失效，请打开小程序";
    return out;
  }

  const name = name0;
  out.account = name;

  const loc = getLocation();
  const lon = loc.lon, lat = loc.lat;
  if (CONFIG.debugTasks) logScript("捷停车", name + " 坐标 lon=" + lon.toFixed(6) + " lat=" + lat.toFixed(6));

  await sendDataReport(userId, openId, "PageView", null, null, lon, lat, name);
  await reportPause(200, 500);

  await jtcRegisterReward(userId, token, openId, name);
  await reqPause();
  const showArea = showInfo.infoArea || {};
  let ptsBefore = parseInt(showArea.userIntegral || 0, 10) || 0;
  logScript("捷停车", name + " 当前停车币: " + ptsBefore);
  await reqPause();

  const parts = [];
  let gainedTotal = 0;

  const already = showSignStatus(showInfo);
  const t00 = { taskNo: "T00", showTitle: "每日签到" };
  const signPtsBefore = ptsBefore;
  let taskFailed = false;

  if (already) {
    parts.push("已签到");
    logScript("捷停车", name + " 签到: 今日已签到 ✅");
  } else {
    await sendDataReport(userId, openId, "TaskStart", t00, { step: "sign" }, lon, lat, name);
    await reportPause(200, 400);
    const r = await doReceiveWithReport(userId, token, openId, "T00", t00, name, lon, lat);
    if (r.ok) {
      if (r.pts) {
        let tag = "签到+" + r.pts;
        parts.push(tag);
      } else {
        parts.push("签到成功");
      }
      gainedTotal += r.pts;
      logScript("捷停车", name + " 签到: 签到成功 ✅");
      await sendDataReport(userId, openId, "TaskFinish", t00, { stage: "finish" }, lon, lat, name);
    } else {
      await reqPause();
      const showChk = await jtcShowQuery(userId, token, openId, name, true);
      const ptsNow = parseInt((showChk && showChk.infoArea && showChk.infoArea.userIntegral) || signPtsBefore, 10) || signPtsBefore;
      const deltaSign = ptsNow - signPtsBefore;
      if (deltaSign > 0) {
        parts.push("签到+" + deltaSign);
        gainedTotal += deltaSign;
        ptsBefore = ptsNow;
        logScript("捷停车", name + " 签到: 签到成功 ✅");
      } else if (isAlreadyMsg(r.msg)) {
        parts.push("已签到");
        logScript("捷停车", name + " 签到: 今日已签到 ✅");
      } else {
        parts.push("签到失败");
        logScript("捷停车", name + " 签到: 签到失败（" + r.msg + "）");
      }
    }
    await reqPause();
  }

  const tasks = await jtcTaskList(userId, token, openId, name);
  const featureTask = showInfo.functionArea;
  if (featureTask && featureTask.relationType === "TASK" && featureTask.relationId) {
    featureTask.taskNo = featureTask.relationId;
  }
  if (featureTask && featureTask.taskNo && !findTask(tasks, featureTask.taskNo)) {
    tasks.push(featureTask);
  }
  await sleepRand(0.8, 1.5);

  const browsePlan = {};
  if (CONFIG.doBrowse) {
    [["T01", "浏览找优惠", "优惠"], ["T47", "浏览车位优选", "车位"]].forEach(function (x) {
      const taskNo = x[0], titleKey = x[1], short = x[2];
      const t = findTask(tasks, taskNo);
      const tinfo = taskInfoOrDefault(t, taskNo, titleKey);
      const status = String(tinfo.taskStatus || "").toUpperCase();
      const state = status === "DOWN" ? "done" : (status === "RECEIVE" ? "receive" : "todo");
      browsePlan[taskNo] = { state: state, tinfo: tinfo, short: short, title: titleKey };
    });
    if (CONFIG.debugTasks) {
      const stateCn = { done: "已完成✅", receive: "可领", todo: "可做" };
      const brief = Object.keys(browsePlan).map(function (k) {
        const p = browsePlan[k];
        return p.title + "=" + (stateCn[p.state] || p.state);
      }).join("、");
      logScript("捷停车", name + " 浏览任务实况: " + brief);
    }
  }

  let riskStop = false;
  if (CONFIG.doBrowse) {
    for (const taskNo of ["T01", "T47"]) {
      const plan = browsePlan[taskNo] || {};
      const tinfo = plan.tinfo || taskInfoOrDefault(findTask(tasks, taskNo), taskNo, taskNo);
      const short = plan.short || taskNo;
      const titleKey = plan.title || taskNo;
      if (plan.state === "done") {
        parts.push(short + "已完成");
        logScript("捷停车", name + " " + titleKey + ": 已完成 ✅");
        continue;
      }
      if (riskStop) {
        parts.push(short + "跳过(风控)");
        logScript("捷停车", name + " " + titleKey + ": 跳过（风控）");
        continue;
      }
      const res = await doCompleteBrowse(userId, token, openId, taskNo, tinfo, name, lon, lat);
      const ok = res[0], pts = res[1], msg = res[2], stage = res[3];
      if (ok) {
        if (pts) {
          parts.push(short + "+" + pts);
          gainedTotal += pts;
          logScript("捷停车", name + " " + titleKey + ": +" + pts + " ✅");
        } else if (stage === "already") {
          parts.push(short + "已领");
          logScript("捷停车", name + " " + titleKey + ": 今日已领");
        } else {
          parts.push(short + "成功");
          logScript("捷停车", name + " " + titleKey + ": 已完成 ✅");
        }
      } else {
        parts.push(short + "失败");
        logScript("捷停车", name + " " + titleKey + ": 失败（" + msg + "）");
        taskFailed = true;
        if (isRiskMsg(msg)) {
          riskStop = true;
          logScript("捷停车", name + " 触发风控提示，剩余任务跳过（请先在小程序过人机校验）");
        }
      }
      await reqPause();
    }
  }

  if (CONFIG.videoMax > 0 && !riskStop) {
    const t02 = findTask(tasks, "T02");
    const st02 = String((t02 && t02.taskStatus) || "").toUpperCase();
    if (st02 === "DOWN") {
      parts.push("视频已完成");
      logScript("捷停车", name + " 看视频已完成");
    } else {
      const adTime = 300;
      logScript("捷停车", name + " 开始看视频（上限" + CONFIG.videoMax + "次）");
      let videoGain = 0, videoOk = 0, lastMsg = "";
      for (let i = 0; i < Math.max(1, CONFIG.videoMax); i++) {
        const v = await doVideoOnce(userId, token, openId, adTime, t02, name, lon, lat, i + 1, CONFIG.videoMax);
        const okV = v[0], ptsV = v[1], msgV = v[2];
        lastMsg = msgV || lastMsg;
        if (okV && ptsV > 0) {
          videoGain += ptsV; videoOk += 1;
          logScript("捷停车", name + " 视频 " + (i + 1) + "/" + CONFIG.videoMax + " 成功 +" + ptsV);
          await sleepRand(2.0, 4.5);
          continue;
        }
        if (okV && (ptsV <= 0 || isAlreadyMsg(msgV))) {
          logScript("捷停车", name + " 视频到顶/已领，停止 (" + (i + 1) + "/" + CONFIG.videoMax + "): " + (msgV || "0分"));
          break;
        }
        logScript("捷停车", name + " 视频中断: " + msgV);
        break;
      }
      if (videoOk) {
        parts.push("视频" + videoOk + "次+" + videoGain);
        gainedTotal += videoGain;
      } else if (isAlreadyMsg(lastMsg)) {
        parts.push("视频已领");
      } else {
        parts.push("视频失败");
        taskFailed = true;
        if (lastMsg) logScript("捷停车", name + " 看视频失败: " + lastMsg);
      }
    }
  }

  await reqPause();
  const showAfter = await jtcShowQuery(userId, token, openId, name, true);
  const ptsAfter = parseInt((showAfter && showAfter.infoArea && showAfter.infoArea.userIntegral) || ptsBefore, 10) || ptsBefore;
  const delta = ptsAfter - ptsBefore;
  if (delta !== 0) gainedTotal = delta;

  out.points_before = ptsBefore;
  out.points_after = ptsAfter;
  out.gained = gainedTotal;

  const hasSignSuccess = parts.some(function (p) { return p.indexOf("签到+") >= 0 || p.indexOf("已签到") >= 0; });
  const hasAnyGain = gainedTotal > 0;
  const hasTaskSuccess = parts.some(function (p) { return /优惠\+|车位\+|视频\+/.test(p); });
  if (hasSignSuccess || hasAnyGain || hasTaskSuccess) {
    out.ok = true; out.status = "success";
  } else {
    out.ok = false; out.status = "failed";
  }
  out.line = formatResultLine(name, ptsBefore, gainedTotal, parts);
  out.notify_line = formatNotifyLine(name, ptsBefore, gainedTotal, parts);
  logScript("捷停车", out.line);
  return out;
}

// ───────────────────────── 主流程 ─────────────────────────

function buildNotify(results) {
  const success = results.filter(function (r) { return r.ok; }).length;
  const fail = results.filter(function (r) { return !r.ok && r.status !== "dry_run"; }).length;
  const summary = "共" + results.length + "个账号, 成功" + success + "个, 失败" + fail + "个";
  const lines = results.map(function (r) {
    return String(r.notify_line || r.line || ("[" + r.account + "] " + r.status)).trim();
  }).filter(Boolean);
  return { title: SCRIPT_NAME, content: [summary].concat(lines).join("\n").trim() };
}

function pushNotify(title, content, subtitle) {
  if (!CONFIG.notify) return;
  try {
    const sub = subtitle || "";
    $notification.post(title || SCRIPT_NAME, sub, content || "无结果");
    logScript("通知", "已推送: " + (title || SCRIPT_NAME));
  } catch (e) {
    logScript("通知", "推送失败: " + e);
  }
}

async function main() {
  log("捷停车 appid=" + WX_APPID);

  const accounts = parseStoredAccounts();
  log("共 " + accounts.length + " 个账号");

  if (!accounts.length) {
    log("未找到登录态（jtc_data 为空或不是单行 JSON 数组）：请用微信打开一次捷停车小程序抓包，或粘贴多账号 token 数组");
    const content = "共0个账号, 成功0个, 失败1个\n[系统] 无可用登录态";
    pushNotify(SCRIPT_NAME, content);
    return;
  }

  log("");
  const results = [];
  for (let i = 0; i < accounts.length; i++) {
    try {
      results.push(await processAccount(accounts[i], i + 1, accounts.length));
    } catch (e) {
      const name = accounts[i].name || "?";
      log("异常: " + name + " - " + ((e && e.message) || e));
      results.push({
        account: name,
        ok: false,
        status: "exception",
        line: "[" + name + "] 执行异常",
        notify_line: "[" + name + "] 执行异常",
        gained: 0,
      });
    }
    if (i < accounts.length - 1) {
      log("");
      log("等待下一账号 " + (ACCOUNT_DELAY / 1000) + "s ...");
      await sleep(ACCOUNT_DELAY);
      log("");
    }
  }

  const built = buildNotify(results);
  log("");
  log("执行结果汇总");
  built.content.split("\n").forEach(function (line) { log(line); });
  pushNotify(built.title, built.content);
}

// ───────────────────────── 抓包：保存登录态 ─────────────────────────
// 触发：http-response 只匹配登录接口 https://www.jslife.com.cn/wxhttp/weixin/xcx/get_openid_by_code
// 登录态在响应体里（请求头只有 openid），所以必须 requires-body=true；只读这一次响应，不发二次请求

function captureParseBody(body) {
  if (!body) return null;
  if (typeof body === "string") {
    try { return JSON.parse(body); } catch (e) { return null; }
  }
  try {
    let s = "";
    for (let i = 0; i < body.length; i++) s += String.fromCharCode(body[i]);
    return JSON.parse(decodeURIComponent(escape(s)));
  } catch (e) {
    return null;
  }
}

// 兼容 {obj:{token}} / {data:{token}} / {result:{token}} / 顶层 {token}
function capturePickToken(data) {
  if (!data || typeof data !== "object") return null;
  const cands = [data.obj, data.data, data.result, data];
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    if (c && typeof c === "object" && typeof c.token === "string" && c.token) {
      return {
        token: c.token,
        userId: String(c.userId || c.user_id || ""),
        openId: String(c.serviceId || c.openId || c.openid || ""),
        mobile: String(c.telephone || c.mobile || ""),
      };
    }
  }
  return null;
}

async function getCookie() {
  if (!CONFIG.capture) return;
  let url = "";
  try { url = String((typeof $request !== "undefined" && $request && $request.url) || ""); } catch (e) {}
  try {
    const data = captureParseBody($response && $response.body);
    const hit = capturePickToken(data);
    if (!hit) {
      if (/get_openid_by_code|openid|login|token/i.test(url)) {
        log("[捷停车抓包] 响应无 token: " + url.slice(0, 120) + " body=" + String(($response && $response.body) || "").slice(0, 200));
      }
      return;
    }
    const info = {
      token: hit.token,
      userId: hit.userId,
      openId: hit.openId,
      mobile: hit.mobile,
      capturedAt: Date.now(),
    };
    let list = [];
    try {
      const oldRaw = storeRead(STORE_TOKEN);
      const old = oldRaw ? JSON.parse(oldRaw) : [];
      if (Array.isArray(old)) {
        list = old.filter(function (x) { return x && typeof x === "object" && x.token; });
      }
    } catch (e) { list = []; }
    let idx = -1;
    if (hit.userId) {
      for (let i = 0; i < list.length; i++) {
        if (String(list[i].userId || "") === hit.userId) { idx = i; break; }
      }
    }
    if (idx < 0) {
      for (let i = 0; i < list.length; i++) {
        if (String(list[i].token || "") === hit.token) { idx = i; break; }
      }
    }
    const oldToken = idx >= 0 ? String(list[idx].token || "") : "";
    const oldUserId = idx >= 0 ? String(list[idx].userId || "") : "";
    const changed = oldToken !== info.token || oldUserId !== info.userId;
    const item = Object.assign({}, idx >= 0 ? list[idx] : {}, info);
    let slot = idx;
    if (idx >= 0) {
      list[idx] = item;
    } else {
      slot = list.length;
      list.push(item);
    }
    storeWrite(JSON.stringify(list), STORE_TOKEN);
    const display = "账号 " + (slot + 1);
    log("[捷停车抓包] 已保存登录态: " + display + " userId=" + info.userId + " openId=" + info.openId.slice(0, 10) +
      "（共 " + list.length + " 个账号）");
    if (changed) {
      try {
        pushNotify("捷停车", "有效期约30天，过期后重新打开小程序即可刷新（当前共 " + list.length + " 个账号）",
          "登录态已保存 ✅ " + display);
      } catch (e) {}
    } else {
      log("[捷停车抓包] " + display + " 登录态无变化，静默不重复通知");
    }
  } catch (e) {
    log("[捷停车抓包] 解析异常: " + e);
  }
}

//主程序执行入口
!(async () => {
  if (typeof $request !== "undefined") {
    // 抓包触发：保存登录态
    await getCookie();
  } else {
    // 定时任务触发
    await main();
  }
})()
  .catch((e) => {
    console.log("[捷停车] 脚本异常: " + ((e && e.stack) || e));
  })
  .finally(() => {
    if (typeof $done === "function") $done(typeof $request !== "undefined" ? {} : undefined);
  });
