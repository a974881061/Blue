/**
 * 茉莉奶白 - Token 自动抓取（半自动槽位）
 *
 * 功能：拦截 webapi.qmai.cn 请求，提取 Qm-User-Token 并写入槽位。
 *       Qm-User-Token 是非 JWT 的不透明 token，无法真正识别账号；
 *       因此按 token 完全相同 -> 第一个空槽 -> 覆盖最旧 兜底。
 *       通过 appid/store-id 过滤，避免误抓同后端的林里等小程序。
 *
 * BoxJS 槽位：MLNB_CAPTURE_SLOT = auto/1/2/3，默认 auto。
 *
 * Loon [Script] 配置：
 * http-request ^https://webapi\.qmai\.cn/web/ script-path=mlnb_gettoken.js, tag=茉莉奶白Token抓取, requires-body=true, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = webapi.qmai.cn
 */
var SLOT_KEY = "MLNB_CAPTURE_SLOT";
var TOKEN_PREFIX = "MLNB_Token_";
var SEEN_PREFIX = "MLNB_SLOT_SEEN_";
var MAX_SLOTS = 3;

var MLNB_APPID = "wx17102e91e70c9b9b"; // 茉莉奶白小程序 appid
var MLNB_STORE_ID = "217777"; // 茉莉奶白门店 store-id（header: store-id）

function getManualSlot() {
  var s = $persistentStore.read(SLOT_KEY);
  return s && /^[1-3]$/.test(s) ? parseInt(s, 10) : 0;
}
function getToken(slot) { return $persistentStore.read(TOKEN_PREFIX + slot) || ""; }

function resolveSlot(token) {
  var manual = getManualSlot();
  if (manual) return manual;

  var i;
  for (i = 1; i <= MAX_SLOTS; i++) {
    if (getToken(i) === token) return i;
  }
  for (i = 1; i <= MAX_SLOTS; i++) {
    if (!getToken(i)) return i;
  }

  var oldest = 1;
  var oldestTs = Infinity;
  for (i = 1; i <= MAX_SLOTS; i++) {
    var ts = Number($persistentStore.read(SEEN_PREFIX + i)) || 0;
    if (ts < oldestTs) {
      oldestTs = ts;
      oldest = i;
    }
  }
  return oldest;
}

function mask(t) {
  if (!t) return "(空)";
  return t.length <= 12 ? t : t.substring(0, 8) + "****" + t.substring(t.length - 4);
}

(function () {
  var headers = $request.headers || {};
  var token = null;
  for (var key in headers) {
    if (key.toLowerCase() === "qm-user-token") {
      token = headers[key];
      break;
    }
  }
  if (!token) {
    $done({});
    return;
  }

  // 通过 appid + store-id 过滤：只保留茉莉奶白自身的请求，
  // 避免把林里等同后端小程序的 Token 误存进来。
  var appid = null;
  var storeId = null;
  for (var hk in headers) {
    if (hk.toLowerCase() === "store-id") {
      storeId = String(headers[hk]);
      break;
    }
  }
  var body = $request.body || "";
  if (body) {
    try {
      var parsed = JSON.parse(body);
      if (parsed) {
        if (parsed.appid) appid = String(parsed.appid);
        if (!storeId && parsed.storeId) storeId = String(parsed.storeId);
      }
    } catch (e) {}
  }
  if (!appid && $request.url) {
    var qIndex = $request.url.indexOf("?");
    if (qIndex >= 0) {
      var query = $request.url.substring(qIndex + 1);
      var pairs = query.split("&");
      for (var i = 0; i < pairs.length; i++) {
        var kv = pairs[i].split("=");
        if (kv[0] === "appid" && kv[1]) {
          appid = decodeURIComponent(kv[1]);
          break;
        }
      }
    }
  }
  var isMlnb = false;
  if (appid) {
    isMlnb = (appid === MLNB_APPID);
  } else if (storeId) {
    isMlnb = (storeId === MLNB_STORE_ID);
  }
  if (!isMlnb) {
    $done({});
    return;
  }

  var slot = resolveSlot(token);
  var oldToken = getToken(slot);

  $persistentStore.write(token, TOKEN_PREFIX + slot);
  $persistentStore.write(String(Date.now()), SEEN_PREFIX + slot);

  if (oldToken === token) {
    console.log("[茉莉奶白] 账号" + slot + " token 未变化（" + mask(token) + "）");
  } else {
    console.log("[茉莉奶白] 账号" + slot + " token 已更新（" + mask(token) + "）");
    $notification.post("茉莉奶白 账号" + slot, "Token 已更新",
      mask(token) + "，已写入槽位 " + slot + "；不透明 token 无法真正区分账号");
  }

  $done({});
})();
