/**
 * 中庚漫游城 - 每日签到（多账号）
 *
 * 依据 HAR 抓包实证（均已本地实测通过）：
 *   鉴权  请求头 token: <JWT>
 *   查询  POST /api/user/memberSign/findMemberSign
 *         body {"currentMemberId":41,"projectId":41,"memberId":141326164}
 *         → {"resCode":0,"resMsg":"成功","data":{"total":3,"continuous":1,"record":[{signDate:"2026-12-08"}]}}
 *   签到  POST /api/user/memberSign/sign
 *         同 body → {"resCode":0,"resMsg":"签到成功","data":{...}}
 *         已签过 → {"resCode":-1,"resMsg":"今日已签到","data":null}
 *   明文 JSON 请求体（HAR 中 base64 仅为抓包工具存储格式）
 *
 * 注意：Loon 的 $httpClient timeout 单位是毫秒，这里统一 15000（15 秒）。
 */

var TOKEN_PREFIX = "ZG_TOKEN_";
var MEMBER_PREFIX = "ZG_MEMBER_ID_";
var PROJECT_PREFIX = "ZG_PROJECT_ID_";
var CURMEMBER_PREFIX = "ZG_CURRENT_MEMBER_ID_";
var RESULT_PREFIX = "ZG_LAST_RESULT_";
var API = "https://shmyc.cjtzn.com";

var UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.81(0x18005125) NetType/WIFI Language/zh_CN";
var REFERER = "https://servicewechat.com/wxbe4c21ee6341319f/24/page-frame.html";

function pad2(n) { return n < 10 ? "0" + n : "" + n; }
function todayStr() {
  var d = new Date();
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function postJson(path, token, obj, retry) {
  return new Promise(function (resolve) {
    $httpClient.post(
      {
        url: API + path,
        headers: {
          "X-Zg-Internal": "1",
          token: token,
          "Content-Type": "application/json",
          "User-Agent": UA,
          Referer: REFERER,
          Accept: "*/*",
        },
        body: JSON.stringify(obj),
        timeout: 15000,
      },
      function (err, resp, data) {
        if (err) {
          if (retry > 0) {
            setTimeout(function () { postJson(path, token, obj, retry - 1).then(resolve); }, 2500);
            return;
          }
          resolve({ ok: false, msg: String(err) });
          return;
        }
        var json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ ok: true, status: (resp && resp.status) || 0, json: json, raw: String(data) });
      }
    );
  });
}

function signOne(slot) {
  var token = $persistentStore.read(TOKEN_PREFIX + slot) || "";
  var memberId = $persistentStore.read(MEMBER_PREFIX + slot) || "";
  var projectId = $persistentStore.read(PROJECT_PREFIX + slot) || "41";
  var curMemberId = $persistentStore.read(CURMEMBER_PREFIX + slot) || "41";

  var out = { slot: slot, ok: false, summary: "" };
  if (!token || !memberId) {
    out.summary = "未配置 token，请先打开小程序抓取";
    return Promise.resolve(out);
  }

  var body = {
    currentMemberId: Number(curMemberId),
    projectId: Number(projectId),
    memberId: Number(memberId),
  };

  // 1) 查询签到状态
  return postJson("/api/user/memberSign/findMemberSign", token, body, 1).then(function (r) {
    if (!r.ok) { out.summary = "查询失败: " + r.msg; return out; }
    var j = r.json;
    if (!j) { out.summary = "查询响应解析失败"; return out; }
    if (j.resCode !== 0) {
      out.summary = "token 已失效(" + j.resCode + ": " + (j.resMsg || "") + ")，请重新打开小程序抓取";
      return out;
    }

    var d = j.data || {};
    var records = d.record || [];
    var today = todayStr();
    var signedToday = false;
    for (var i = 0; i < records.length; i++) {
      if (records[i].signDate === today) { signedToday = true; break; }
    }

    out.total = d.total;
    out.continuous = d.continuous;

    if (signedToday) {
      out.ok = true;
      out.summary = "今日已签到";
      return out;
    }

    // 2) 执行签到
    return postJson("/api/user/memberSign/sign", token, body, 1).then(function (r2) {
      if (!r2.ok) { out.summary = "签到请求失败: " + r2.msg; return out; }
      var j2 = r2.json;
      if (!j2) { out.summary = "签到响应解析失败"; return out; }

      if (j2.resCode === 0) {
        out.ok = true;
        out.drawn = true;
        var dd = j2.data || {};
        out.total = dd.total;
        out.continuous = dd.continuous;
        out.summary = "签到成功";
        return out;
      }
      if (String(j2.resMsg || "").indexOf("已签到") >= 0) {
        out.ok = true;
        out.summary = "今日已签到";
        return out;
      }
      out.summary = "签到失败(" + j2.resCode + ": " + (j2.resMsg || "未知") + ")";
      return out;
    });
  }).catch(function (e) {
    out.summary = "异常: " + e;
    return out;
  });
}

function run() {
  var slots = [];
  for (var s = 1; s <= 3; s++) {
    if ($persistentStore.read(TOKEN_PREFIX + s)) slots.push(s);
  }
  if (!slots.length) {
    $notification.post("中庚漫游城签到", "未配置 token", "请先打开中庚漫游城小程序抓取 token");
    $done();
    return;
  }

  var lines = [];
  var allOk = true;
  var idx = 0;

  function next() {
    if (idx >= slots.length) {
      $notification.post("中庚漫游城签到", allOk ? "完成" : "需关注", lines.join("\n"));
      $done();
      return;
    }
    var slot = slots[idx++];
    signOne(slot).then(function (r) {
      var line = "账号" + r.slot + " " + r.summary;
      if (r.summary === "签到成功" || r.summary === "今日已签到") {
        if (r.total != null) line += "，累计" + r.total + "天";
        if (r.continuous != null) line += "，连续" + r.continuous + "天";
      }
      lines.push(line);
      $persistentStore.write(line, RESULT_PREFIX + r.slot);
      if (!r.ok) allOk = false;
      setTimeout(next, 1500);
    });
  }
  next();
}

run();
