/**
 * 一点万象（万象星）- 签到参数自动抓取
 *
 * 由 QX 脚本 ZenmoFeiShi/Qx/mixc_signin.js 的抓取段移植：
 *   接口  POST https://app.mixcapp.com/mixc/gateway
 *   请求体 application/x-www-form-urlencoded，签到所需字段全在请求体里：
 *     token / deviceParams / mallNo / imei / appVersion / osVersion / appId / X-Mixc-Swimlane
 *   这些字段不在请求头，所以必须 requires-body=true，无法退化成 requires-body=false 读请求头。
 *
 * 过滤：platform === "h5" 且 token / deviceParams / mallNo 三者为非空，
 *       网关是通用入口，靠这一步把登录、埋点等其它 action 全部排除掉。
 *
 * 设计：只在 request 阶段读请求体 → 写 $persistentStore → 立即 $done({}) 原样放行；
 *       不在脚本内发任何校验请求或二次请求，原请求零等待。
 *       签到脚本自身发出的网关请求带 X-Mixc-Internal: 1，这里直接跳过，避免自我覆盖。
 *
 * Loon [Script] 配置：
 * http-request ^https:\/\/app\.mixcapp\.com\/mixc\/gateway(\?.*)?$ script-path=mixc_gettoken.js, tag=一点万象参数抓取, requires-body=true, timeout=10, enabled=true
 *
 * Loon [MITM]：
 * hostname = app.mixcapp.com
 */

var TOKEN_KEY = "MIXC_TOKEN";
var MALL_KEY = "MIXC_MALL_NO";
var DEVICE_KEY = "MIXC_DEVICE_PARAMS";
var IMEI_KEY = "MIXC_IMEI";
var APPID_KEY = "MIXC_APP_ID";
var APPV_KEY = "MIXC_APP_VERSION";
var OSV_KEY = "MIXC_OS_VERSION";
var SWIM_KEY = "MIXC_SWIMLANE";

var GATEWAY_PATH = "/mixc/gateway";
var DEFAULT_APPID = "68a91a5bac6a4f3e91bf4b42856785c6";

function getHeader(headers, name) {
  var target = name.toLowerCase();
  for (var k in headers) {
    if (k.toLowerCase() === target) {
      var v = headers[k];
      if (Object.prototype.toString.call(v) === "[object Array]") v = v[0];
      return v == null ? "" : String(v);
    }
  }
  return "";
}

function parseForm(str) {
  var out = {};
  if (!str) return out;
  var pairs = String(str).split("&");
  for (var i = 0; i < pairs.length; i++) {
    var kv = pairs[i];
    var idx = kv.indexOf("=");
    if (idx < 0) continue;
    var k = kv.substring(0, idx);
    var v = kv.substring(idx + 1);
    try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
  }
  return out;
}

function mask(t) {
  if (!t) return "(空)";
  return t.length <= 12 ? t : t.substring(0, 8) + "****" + t.substring(t.length - 4);
}

(function () {
  var headers = $request.headers || {};

  // 签到脚本自己发的 gateway 请求，跳过，避免覆盖已抓到的参数
  if (getHeader(headers, "X-Mixc-Internal")) { $done({}); return; }

  var url = String($request.url || "");
  if (url.indexOf(GATEWAY_PATH) < 0) { $done({}); return; }

  var form = parseForm($request.body || "");
  // 只有 h5 平台、且带齐 token / deviceParams / mallNo 的网关请求才是签到所需上下文
  if (form.platform !== "h5" || !form.token || !form.deviceParams || !form.mallNo) {
    $done({});
    return;
  }

  var oldToken = $persistentStore.read(TOKEN_KEY) || "";
  var oldMall = $persistentStore.read(MALL_KEY) || "";

  $persistentStore.write(form.token, TOKEN_KEY);
  $persistentStore.write(form.mallNo, MALL_KEY);
  $persistentStore.write(form.deviceParams, DEVICE_KEY);
  $persistentStore.write(form.imei || "", IMEI_KEY);
  $persistentStore.write(form.appId || DEFAULT_APPID, APPID_KEY);
  $persistentStore.write(form.appVersion || "4.2.0", APPV_KEY);
  $persistentStore.write(form.osVersion || "26.5", OSV_KEY);
  $persistentStore.write(form["X-Mixc-Swimlane"] || "s1", SWIM_KEY);

  if (oldToken === form.token && oldMall === form.mallNo) {
    console.log("[一点万象] 参数未变化（商场 " + form.mallNo + "，token " + mask(form.token) + "）");
  } else {
    console.log("[一点万象] 参数已更新（商场 " + form.mallNo + "，token " + mask(form.token) + "）");
    $notification.post("一点万象 参数已抓取", "商场 " + form.mallNo,
      "token " + mask(form.token) + "，已保存，可定时签到");
  }

  $done({});
})();
