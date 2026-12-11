/*
 * dsh-bluebot - browser half.
 * This file is intentionally pure ASCII. Chinese UI text is escaped.
 */
window.__ModuleLoader__.load({ id: "dsh-bluebot", factory: function (require) {
  var React = require("react");
  var h = React.createElement;
  var useState = React.useState;
  var useEffect = React.useEffect;
  var useCallback = React.useCallback;
  var API = "/dsh-bluebot/api";

  var T = {
    title: "BlueBot \u63a7\u5236\u53f0",
    loading: "\u52a0\u8f7d\u4e2d\u2026",
    refresh: "\u5237\u65b0",
    save: "\u4fdd\u5b58",
    saving: "\u4fdd\u5b58\u4e2d\u2026",
    saved: "\u5df2\u4fdd\u5b58",
    cancel: "\u53d6\u6d88",
    delete: "\u5220\u9664",
    edit: "\u7f16\u8f91",
    add: "\u65b0\u589e",
    close: "\u5173\u95ed",
    failed: "\u64cd\u4f5c\u5931\u8d25",
    none: "\u6682\u65e0\u6570\u636e",
    connected: "\u5df2\u8fde\u63a5",
    disconnected: "\u672a\u8fde\u63a5",
    unknown: "\u672a\u77e5",
    config: "\u4f01\u5fae\u914d\u7f6e",
    projects: "\u9879\u76ee\u4e0e\u5de5\u4f5c\u533a",
    groupSessions: "\u7fa4\u804a\u4f1a\u8bdd",
    ledgers: "\u53f0\u8d26\u4e0e\u5f85\u529e",
    skills: "Skill \u7ba1\u7406",
    status: "\u8fde\u63a5\u72b6\u6001",
    reconnect: "\u91cd\u65b0\u8fde\u63a5",
    disconnect: "\u65ad\u5f00\u8fde\u63a5",
    botId: "BotID",
    botSecret: "Secret",
    whitelist: "\u767d\u540d\u5355 userid",
    admins: "\u7ba1\u7406\u5458 userid",
    concurrency: "\u5e76\u53d1\u4e0a\u9650",
    secretSet: "\u5df2\u914d\u7f6e\uff08\u4e0d\u56de\u663e\uff09",
    wecomConfig: "\u4f01\u5fae\u914d\u7f6e",
    secretEmpty: "\u672a\u914d\u7f6e",
    dmSessions: "\u79c1\u804a\u5bf9\u8bdd",
    followDefault: "\u8ddf\u968f DSH \u9ed8\u8ba4\u6a21\u578b",
    selectModel: "\u4e13\u5c5e\u6a21\u578b",
    reasoningEffort: "\u63a8\u7406\u6863\u4f4d",
    boundProjects: "\u7ed1\u5b9a\u9879\u76ee",
    recentActive: "\u6700\u8fd1\u6d3b\u8dc3",
    newSession: "\u91cd\u7f6e\u4e3a\u65b0\u4f1a\u8bdd",
    addDm: "\u65b0\u589e\u79c1\u804a\u914d\u7f6e",
    deleteDm: "\u5220\u9664\u5bf9\u8bdd",
    deleteGroup: "\u5220\u9664\u7fa4\u804a",
    memoryTitle: "\u4e13\u5c5e\u8bb0\u5fc6 (memory.md)",
    memoryHint: "\u4ec5\u4f5c\u7528\u4e8e\u8be5\u540c\u4e8b\u7684\u72ec\u7acb\u79c1\u804a\u4f1a\u8bdd\uff0c\u4fdd\u5b58\u540e\u4e0b\u4e00\u8f6e\u5bf9\u8bdd\u751f\u6548\u3002",
    saveMemory: "\u4fdd\u5b58\u8bb0\u5fc6",
    memberAdmin: "\u9879\u76ee\u7ba1\u7406\u5458",
    makeAdmin: "\u8bbe\u4e3a\u9879\u76ee\u7ba1\u7406\u5458",
    removeAdmin: "\u53d6\u6d88\u9879\u76ee\u7ba1\u7406\u5458",
    primaryPending: "\u4e3b\u901a\u77e5\u7fa4\u5df2\u9009\uff0c\u8bf7\u70b9\u51fb\u4e0b\u65b9\u4fdd\u5b58\u751f\u6548\u3002",
    activeNow: "\u5b9e\u65f6\u8fde\u63a5\u72b6\u6001",
    projectName: "\u9879\u76ee\u540d\u79f0",
    projectId: "\u9879\u76ee ID",
    description: "\u9879\u76ee\u63cf\u8ff0",
    chatId: "\u4f01\u5fae chatid",
    recentChats: "\u8fd1\u671f\u4f1a\u8bdd",
    members: "\u76f8\u5173\u4eba",
    userid: "userid",
    displayName: "\u59d3\u540d",
    dmTitle: "\u81ea\u5b9a\u4e49\u6807\u9898\u5907\u6ce8",
    users: "\u7528\u6237\u7ba1\u7406",
    addUser: "\u65b0\u589e\u7528\u6237",
    aliases: "\u522b\u540d",
    note: "\u5907\u6ce8",
    search: "\u641c\u7d22",
    searchUsers: "\u59d3\u540d / \u522b\u540d / userid",
    unnamed: "\u672a\u547d\u540d",
    unnamedUsers: "\u5f85\u547d\u540d\u7528\u6237",
    selectUser: "\u9009\u62e9\u6216\u65b0\u589e\u4e00\u4f4d\u7528\u6237",
    usersHint: "\u8fd9\u91cc\u7ef4\u62a4\u7684\u59d3\u540d\u4f1a\u5728\u79c1\u804a/\u7fa4\u804a\u4e0a\u4e0b\u6587\u4e0e\u5de5\u5177\u4e2d\u7528\u4e8e\u8bc6\u522b\u4eba\uff1b\u7fa4\u804a\u53d1\u901a\u77e5\u65f6\u4f1a\u4ee5\u300c@\u59d3\u540d\u300d\u771f\u5b9e\u63d0\u53ca\u3002",
    unbound: "\u672a\u7ed1\u5b9a",
    notifyOn: "\u901a\u77e5\u5f00",
    notifyOff: "\u901a\u77e5\u5173",
    role: "\u89d2\u8272",
    notify: "\u9ed8\u8ba4 @ \u901a\u77e5",
    notifyEnabled: "\u542f\u7528\u9879\u76ee\u901a\u77e5",
    noProjects: "\u5c1a\u672a\u521b\u5efa\u9879\u76ee",
    ledger: "\u9879\u76ee\u53f0\u8d26",
    progress: "\u8fdb\u5ea6",
    materials: "\u8d44\u6599",
    feedback: "\u53cd\u9988",
    archive: "\u5f52\u6863\u6587\u4ef6",
    todo: "\u5f85\u529e",
    todoTitle: "\u5f85\u529e\u6807\u9898",
    assignee: "\u8d1f\u8d23\u4eba",
    dueAt: "\u622a\u6b62\u65f6\u95f4",
    open: "\u672a\u5b8c\u6210",
    done: "\u5df2\u5b8c\u6210",
    all: "\u5168\u90e8",
    complete: "\u9500\u9879",
    skillHint: "\u4fdd\u5b58 SKILL.md \u540e\u7531 DSH \u6587\u4ef6\u76d1\u542c\u70ed\u751f\u6548\u3002",
    importSkill: "\u5bfc\u5165 Skill",
    skillName: "Skill \u540d\u79f0",
    skillContent: "SKILL.md \u5185\u5bb9",
    testChat: "\u53bb\u5bf9\u8bdd\u6846\u6d4b\u8bd5",
    history: "\u5ba1\u6279\u5386\u53f2",
    audit: "\u5ba1\u8ba1\u8bb0\u5f55",
    approve: "\u6279\u51c6",
    reject: "\u62d2\u7edd",
    reason: "\u539f\u56e0\uff08\u53ef\u9009\uff09",
    latency: "\u8fd1 1 \u5c0f\u65f6\u8017\u65f6",
    noPending: "\u6ca1\u6709\u5f85\u5ba1\u6279\u9879",
    noApprovals: "\u5df2\u5173\u95ed\u6240\u6709\u7ba1\u7406\u5458\u5ba1\u6279\u8bf7\u6c42\uff1b\u6b64\u5904\u4ec5\u4fdd\u7559\u5ba1\u8ba1\u8bb0\u5f55\u3002",
    event: "\u4e8b\u4ef6",
    actor: "\u64cd\u4f5c\u4eba",
    decision: "\u7ed3\u679c",
    time: "\u65f6\u95f4",
    settingsTitle: "BlueBot \u4f01\u5fae\u914d\u7f6e",
    settingsHint: "\u4f01\u5fae\u51ed\u636e\u53ea\u5199\u5165\u9694\u79bb\u51ed\u636e\u6587\u4ef6\uff0c\u63a5\u53e3\u4e0d\u56de\u663e\u660e\u6587\u3002\u6a21\u578b\u8bf7\u5728\u5de6\u4fa7\u300c\u5feb\u901f\u914d\u7f6e\u300d\u9762\u677f\u8bbe\u7f6e\u3002",
    globalModelTitle: "\u5168\u5c40\u9ed8\u8ba4\u6a21\u578b\u4e0e\u63a8\u7406\u6863\u4f4d",
    globalModelHint: "\u4f5c\u4e3a\u4f01\u5fae\u7fa4\u804a\u548c\u672a\u5355\u72ec\u6307\u5b9a\u6a21\u578b\u7684\u79c1\u804a\u9ed8\u8ba4\u914d\u7f6e\uff1b\u7559\u7a7a\u65f6\u8ddf\u968f DSH \u9ed8\u8ba4\u6a21\u578b\u3002",
    globalModelLabel: "\u5168\u5c40\u9ed8\u8ba4\u6a21\u578b",
    dshDefaultPrefix: "\u8ddf\u968f DSH \u9ed8\u8ba4",
    workspace: "\u6240\u5c5e\u5de5\u4f5c\u533a",
    publicWorkspace: "BlueBot \u516c\u5171\u533a",
    primaryChat: "\u4e3b\u901a\u77e5\u7fa4",
    linkedChats: "\u5173\u8054\u7fa4\u804a",
    linkedDms: "\u5173\u8054\u79c1\u804a",
    setPrimary: "\u8bbe\u4e3a\u4e3b\u7fa4",
    unbind: "\u89e3\u7ed1",
    chatName: "\u7fa4\u540d\u79f0\u5907\u6ce8",
    boundProject: "\u5f52\u5c5e\u9879\u76ee",
    addChat: "\u6dfb\u52a0\u5173\u8054\u7fa4",
    dmWorkspaceHint: "\u5355\u9879\u76ee\u79c1\u804a\u8fdb\u5165\u8be5\u9879\u76ee\u72ec\u7acb\u5de5\u4f5c\u533a\uff1b\u672a\u7ed1\u5b9a\u6216\u591a\u9879\u76ee\u79c1\u804a\u8fdb\u5165\u516c\u5171\u533a\u5e76\u6309\u9700\u8de8\u9879\u76ee\u68c0\u7d22\u3002"
  };

  var S = {
    page: { padding: "20px 22px 44px", color: "var(--dsw-alias-label-primary, #eceef4)", flex: "1 1 auto", minHeight: 0, height: "100%", overflowY: "auto", overflowX: "hidden", boxSizing: "border-box" },
    head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "14px", marginBottom: "15px", flexWrap: "wrap" },
    title: { fontSize: "21px", fontWeight: 650, margin: 0, letterSpacing: "-0.02em", color: "var(--dsw-alias-label-primary, #eceef4)" },
    sub: { color: "var(--dsw-alias-label-tertiary, #7d8594)", fontSize: "12px", marginTop: "4px" },
    tabs: { display: "flex", gap: "5px", marginBottom: "16px", overflowX: "auto", paddingBottom: "2px" },
    tab: { border: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", background: "var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.02))", color: "var(--dsw-alias-label-secondary, #a6acb8)", borderRadius: "var(--dsw-radius-md, 8px)", padding: "7px 12px", cursor: "pointer", whiteSpace: "nowrap", transition: "background .15s ease, color .15s ease, border-color .15s ease" },
    tabOn: { border: "1px solid var(--dsw-alias-brand-primary, #4d6bfe)", background: "var(--dsw-alias-bg-layer-2, rgba(77,107,254,0.16))", color: "var(--dsw-alias-label-primary, #eceef4)" },
    card: { border: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", borderRadius: "var(--dsw-radius-lg, 12px)", padding: "14px", marginBottom: "12px", background: "var(--dsw-alias-card-fill, var(--dsw-alias-settings-card-fill, rgba(255,255,255,0.03)))" },
    row: { display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" },
    grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(210px,1fr))", gap: "10px" },
    label: { display: "flex", flexDirection: "column", gap: "5px", color: "var(--dsw-alias-label-secondary, #a6acb8)", fontSize: "12px" },
    input: { width: "100%", boxSizing: "border-box", border: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", borderRadius: "var(--dsw-radius-sm, 6px)", background: "var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.02))", color: "var(--dsw-alias-label-primary, #eceef4)", padding: "8px 9px", font: "inherit", outline: "none" },
    textarea: { width: "100%", minHeight: "340px", boxSizing: "border-box", resize: "vertical", border: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", borderRadius: "var(--dsw-radius-sm, 6px)", background: "var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.02))", color: "var(--dsw-alias-label-primary, #eceef4)", padding: "10px", fontFamily: "Consolas, monospace", fontSize: "12px", lineHeight: 1.55 },
    button: { border: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", borderRadius: "var(--dsw-radius-sm, 6px)", background: "var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.05))", color: "var(--dsw-alias-label-primary, #eceef4)", padding: "7px 11px", cursor: "pointer", font: "inherit", transition: "background .15s ease, border-color .15s ease" },
    primary: { border: "1px solid transparent", background: "var(--dsw-alias-button-primary-fill, #4d6bfe)", color: "var(--dsw-alias-label-primary-foreground, #0f1115)" },
    danger: { border: "1px solid var(--dsw-alias-state-error-primary, #e5534b)", background: "var(--dsw-alias-state-error-primary, #e5534b)", color: "#fff" },
    ok: { border: "1px solid var(--dsw-alias-state-success-primary, #3fb950)", background: "rgba(63,185,80,0.16)", color: "var(--dsw-alias-state-success-primary, #3fb950)" },
    small: { fontSize: "11px", padding: "4px 7px" },
    item: { borderTop: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", padding: "10px 0", display: "flex", justifyContent: "space-between", gap: "12px", alignItems: "flex-start" },
    itemTitle: { fontWeight: 600, marginBottom: "4px", color: "var(--dsw-alias-label-primary, #eceef4)", wordBreak: "break-all", overflowWrap: "anywhere" },
    muted: { color: "var(--dsw-alias-label-tertiary, #7d8594)", fontSize: "12px", overflowWrap: "anywhere" },
    err: { color: "var(--dsw-alias-state-error-primary, #e5534b)", background: "rgba(229,83,75,0.10)", border: "1px solid rgba(229,83,75,0.42)", borderRadius: "var(--dsw-radius-sm, 6px)", padding: "8px 10px", marginBottom: "10px", whiteSpace: "pre-wrap" },
    good: { color: "var(--dsw-alias-state-success-primary, #3fb950)", background: "rgba(63,185,80,0.10)", border: "1px solid rgba(63,185,80,0.38)", borderRadius: "var(--dsw-radius-sm, 6px)", padding: "8px 10px", marginBottom: "10px" },
    dot: { width: "8px", height: "8px", borderRadius: "50%", display: "inline-block", marginRight: "7px" },
    table: { width: "100%", borderCollapse: "collapse", fontSize: "12px" },
    th: { textAlign: "left", padding: "7px 6px", color: "var(--dsw-alias-label-tertiary, #7d8594)", borderBottom: "1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, rgba(255,255,255,0.10)))", fontWeight: 500 },
    td: { padding: "7px 6px", borderBottom: "1px solid var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.05))", verticalAlign: "top" },
    split: { display: "grid", gridTemplateColumns: "minmax(230px, 0.32fr) minmax(0, 1fr)", gap: "16px", alignItems: "start" },
    splitCol: { minWidth: 0 },
    panelTitle: { margin: 0, fontSize: "15px", minWidth: 0, wordBreak: "break-all", overflowWrap: "anywhere" },
    sectionTitle: { margin: "0 0 8px", fontSize: "13px", fontWeight: 600, color: "var(--dsw-alias-label-secondary, #a6acb8)", letterSpacing: "0.01em" },
    clickable: { cursor: "pointer" },
    divider: { height: "1px", background: "var(--dsw-alias-border-l2, rgba(255,255,255,0.10))", margin: "14px 0" },
    pillRow: { display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "6px" },
    listButton: { textAlign: "left", width: "100%", marginBottom: "6px" },
    code: { fontFamily: "Consolas, monospace", whiteSpace: "pre-wrap", wordBreak: "break-word" }
  };

  function merge() {
    var out = {};
    for (var i = 0; i < arguments.length; i += 1) {
      var source = arguments[i] || {};
      for (var key in source) if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
    }
    return out;
  }

  function api(path, options) {
    var opts = merge({ method: "GET", headers: {} }, options || {});
    if (opts.body !== undefined && typeof opts.body !== "string") {
      opts.headers = merge({ "content-type": "application/json" }, opts.headers || {});
      opts.body = JSON.stringify(opts.body);
    }
    return fetch(API + path, opts).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok || data.ok === false) {
          var error = new Error((data.error && data.error.message) || ("HTTP " + response.status));
          error.data = data;
          error.status = response.status;
          throw error;
        }
        return data;
      });
    });
  }

  var BB_CSS = [
    ".bb-btn{transition:background .15s ease,border-color .15s ease,transform .12s ease}",
    ".bb-btn-default:hover{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.09))!important;border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.18))!important}",
    ".bb-btn-primary:hover{background:var(--dsw-alias-button-primary-hover,rgba(255,255,255,.86))!important}",
    ".bb-btn-danger:hover{opacity:.88}",
    ".bb-btn-ok:hover{background:rgba(63,185,80,.26)!important}",
    ".bb-btn:active{transform:translateY(1px)}",
    ".bb-tab:hover{background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));color:var(--dsw-alias-label-primary,#eceef4)}",
    ".bb-list-card{transition:border-color .15s ease,background .15s ease;cursor:pointer}",
    ".bb-list-card:hover{border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.20))!important;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.05))!important}",
    ".bb-input:focus,.bb-textarea:focus{box-shadow:0 0 0 2px rgba(77,107,254,.35);border-color:var(--dsw-alias-brand-primary,#4d6bfe)!important}",
    ".bb-status-pill{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,rgba(255,255,255,.10)));background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.02));border-radius:999px;padding:6px 10px;font-size:12px;color:var(--dsw-alias-label-secondary,#a6acb8)}",
    ".bb-pill{display:inline-flex;align-items:center;border-radius:999px;padding:2px 7px;font-size:11px;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));color:var(--dsw-alias-label-secondary,#a6acb8)}",
    ".bb-pill-admin{color:var(--dsw-alias-state-warn-primary,#d29922);background:rgba(210,153,34,.12)}",
    ".bb-shell ::-webkit-scrollbar{width:9px;height:9px}",
    ".bb-shell ::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2,rgba(255,255,255,.14));border-radius:999px}",
    ".bb-shell ::-webkit-scrollbar-track{background:transparent}"
  ].join("");
  function injectStyle() {
    try {
      if (typeof document === "undefined" || document.getElementById("dsh-bluebot-style")) return;
      var tag = document.createElement("style");
      tag.id = "dsh-bluebot-style";
      tag.textContent = BB_CSS;
      document.head.appendChild(tag);
    } catch (e) {}
  }

  function Button(props) {
    var kind = props.kind === "primary" || props.kind === "danger" || props.kind === "ok" ? props.kind : "default";
    var style = merge(S.button, kind === "primary" ? S.primary : {}, kind === "danger" ? S.danger : {}, kind === "ok" ? S.ok : {}, props.small ? S.small : {}, props.style || {});
    return h("button", { type: "button", className: "bb-btn bb-btn-" + kind, disabled: props.disabled, style: style, onClick: props.onClick }, props.children);
  }

  function Field(props) {
    var inputProps = {
      value: props.value === undefined || props.value === null ? "" : props.value,
      placeholder: props.placeholder || "",
      disabled: props.disabled,
      onChange: function (event) { props.onChange(event.target.value); },
      style: S.input
    };
    var control = props.multiline
      ? h("textarea", merge(inputProps, { rows: props.rows || 4, style: merge(S.input, { minHeight: "82px", resize: "vertical", fontFamily: "inherit" }) }))
      : h("input", merge(inputProps, { type: props.type || "text" }));
    return h("label", { style: merge(S.label, props.style || {}) }, h("span", null, props.label), control);
  }

  function Check(props) {
    return h("label", { style: merge(S.row, { color: "var(--dsw-alias-label-secondary, #a6acb8)", fontSize: "12px", cursor: "pointer" }) },
      h("input", { type: "checkbox", checked: !!props.checked, onChange: function (event) { props.onChange(event.target.checked); } }),
      h("span", null, props.children)
    );
  }

  function Notice(props) {
    if (!props.text) return null;
    return h("div", { style: props.error ? S.err : S.good }, props.text);
  }

  function Loading(props) {
    return h("div", { style: S.muted }, props.text || T.loading);
  }

  function formatNumber(value, suffix) {
    return value === null || value === undefined ? "-" : String(Math.round(Number(value) * 10) / 10) + (suffix || "");
  }

  function formatTime(value) {
    if (!value) return "-";
    var date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function StatusLine(props) {
    var ok = !!(props.status && (props.status.connected || props.status.status === "connected"));
    return h("div", { style: S.card },
      h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
        h("div", { style: S.row },
          h("span", { style: merge(S.dot, { background: ok ? "#42d477" : "#e25d5d" }) }),
          h("strong", null, ok ? T.connected : T.disconnected),
          h("span", { style: S.muted }, props.status ? props.status.status || "" : T.unknown)
        ),
        h(Button, { small: true, onClick: props.onRefresh }, T.refresh)
      ),
      h("div", { style: merge(S.grid, { marginTop: "10px" }) },
        h("div", null, h("div", { style: S.muted }, "\u5728\u7ebf\u65f6\u957f"), h("div", null, formatNumber(props.status && props.status.uptimeSeconds, " \u79d2"))),
        h("div", null, h("div", { style: S.muted }, "\u6d3b\u8dc3\u4f1a\u8bdd"), h("div", null, formatNumber(props.status && props.status.activeSessions))),
        h("div", null, h("div", { style: S.muted }, "P50 / P95"), h("div", null, formatNumber(props.status && props.status.p50, " ms") + " / " + formatNumber(props.status && props.status.p95, " ms"))),
        h("div", null, h("div", { style: S.muted }, "\u63d2\u4ef6\u7248\u672c"), h("div", null, props.status ? props.status.pluginVersion || "-" : "-"))
      )
    );
  }

  function ConfigPanel() {
    var s1 = useState(null); var status = s1[0]; var setStatus = s1[1];
    var s2 = useState(null); var config = s2[0]; var setConfig = s2[1];
    var s3 = useState({ botId: "", botSecret: "", allowedUsers: "", adminUsers: "", maxConcurrency: 4, defaultModelProvider: "", defaultModelId: "", defaultReasoningEffort: "" });
    var form = s3[0]; var setForm = s3[1];
    var s4 = useState(""); var notice = s4[0]; var setNotice = s4[1];
    var s5 = useState(null); var error = s5[0]; var setError = s5[1];
    var s6 = useState(false); var saving = s6[0]; var setSaving = s6[1];
    var s7 = useState({ providers: [], defaultModel: null }); var catalog = s7[0]; var setCatalog = s7[1];

    function load() {
      setError(null);
      Promise.all([api("/status"), api("/config"), api("/models").catch(function () { return { providers: [], defaultModel: null }; })]).then(function (values) {
        setStatus(values[0]);
        setConfig(values[1].config);
        setCatalog(values[2] || { providers: [], defaultModel: null });
        setForm({
          botId: values[1].config.botId || "",
          botSecret: "",
          allowedUsers: (values[1].config.allowedUsers || []).join(", "),
          adminUsers: (values[1].config.adminUsers || []).join(", "),
          maxConcurrency: values[1].config.maxConcurrency || 4,
          defaultModelProvider: values[1].config.defaultModelProvider || "",
          defaultModelId: values[1].config.defaultModelId || "",
          defaultReasoningEffort: values[1].config.defaultReasoningEffort || ""
        });
      }).catch(function (err) { setError(err.message); });
    }

    useEffect(load, []);

    function save() {
      setSaving(true); setError(null); setNotice("");
      api("/config", { method: "POST", body: {
        botId: form.botId,
        botSecret: form.botSecret || undefined,
        allowedUsers: form.allowedUsers,
        adminUsers: form.adminUsers,
        maxConcurrency: Number(form.maxConcurrency),
        defaultModelProvider: form.defaultModelProvider,
        defaultModelId: form.defaultModelId,
        defaultReasoningEffort: form.defaultReasoningEffort
      } }).then(function (data) {
        setConfig(data.config);
        setForm(function (old) { return merge(old, { botSecret: "" }); });
        setNotice(T.saved);
      }).catch(function (err) { setError(err.message); }).then(function () { setSaving(false); });
    }

    function control(action) {
      setError(null); setNotice("");
      api("/wecom/" + action, { method: "POST", body: {} }).then(function (data) {
        setStatus(data.status);
        setNotice(action === "reconnect" ? "\u5DF2\u53D1\u8D77\u91CD\u8FDE" : "\u5DF2\u65AD\u5F00\u8FDE\u63A5");
      }).catch(function (err) { setError(err.message); });
    }

    var models = allCatalogModels(catalog);
    var dshDef = catalog && catalog.defaultModel;
    var activeProvider = form.defaultModelProvider || (dshDef && dshDef.provider) || "";
    var activeModelId = form.defaultModelId || (dshDef && dshDef.model) || "";
    var currentModel = models.filter(function (item) { return item.provider === activeProvider && item.id === activeModelId; })[0] || null;
    var effortsRaw = currentModel ? currentModel.reasoningEfforts : [];
    var efforts = Array.isArray(effortsRaw) ? effortsRaw : Object.keys(effortsRaw || {});
    if (!efforts.length) efforts = ["low", "medium", "high", "max"];
    var dshDefaultLabel = dshDef && dshDef.provider && dshDef.model
      ? T.dshDefaultPrefix + " (" + dshDef.provider + " / " + dshDef.model + ")"
      : T.followDefault;

    return h("div", null,
      h(StatusLine, { status: status, onRefresh: load }),
      h(Notice, { text: error, error: true }),
      h(Notice, { text: notice }),
      h("div", { style: S.card },
        h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
          h("h3", { style: { margin: 0 } }, T.wecomConfig),
          h("div", { style: S.row },
            h(Button, { onClick: function () { control("reconnect"); } }, T.reconnect),
            h(Button, { kind: "danger", onClick: function () { control("disconnect"); } }, T.disconnect)
          )
        ),
        h("div", { style: merge(S.grid, { marginTop: "12px" }) },
          h(Field, { label: T.botId, value: form.botId, onChange: function (v) { setForm(merge(form, { botId: v })); } }),
          h(Field, { label: T.botSecret + (config && config.botSecretConfigured ? " \u00B7 " + T.secretSet : " \u00B7 " + T.secretEmpty), value: form.botSecret, type: "password", placeholder: config && config.botSecretConfigured ? "\u7559\u7A7A\u8868\u793A\u4E0D\u66F4\u6362" : "", onChange: function (v) { setForm(merge(form, { botSecret: v })); } }),
          h(Field, { label: T.whitelist, value: form.allowedUsers, placeholder: "userid1, userid2", onChange: function (v) { setForm(merge(form, { allowedUsers: v })); } }),
          h(Field, { label: T.admins, value: form.adminUsers, placeholder: "admin1, admin2", onChange: function (v) { setForm(merge(form, { adminUsers: v })); } }),
          h(Field, { label: T.concurrency, value: form.maxConcurrency, type: "number", onChange: function (v) { setForm(merge(form, { maxConcurrency: v })); } })
        ),
        h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "12px" }) },
          h(Button, { kind: "primary", disabled: saving, onClick: save }, saving ? T.saving : T.save)
        )
      ),
      h("div", { style: S.card },
        h("h3", { style: { marginTop: 0, marginBottom: "6px" } }, T.globalModelTitle),
        h("div", { style: S.muted }, T.globalModelHint),
        h("div", { style: merge(S.grid, { marginTop: "12px" }) },
          h("label", { style: S.label },
            h("span", null, T.globalModelLabel),
            h("select", {
              value: form.defaultModelProvider && form.defaultModelId ? form.defaultModelProvider + "|" + form.defaultModelId : "",
              style: S.input,
              onChange: function (e) {
                var value = e.target.value;
                var parts = value ? value.split("|") : [];
                setForm(merge(form, { defaultModelProvider: parts[0] || "", defaultModelId: parts[1] || "", defaultReasoningEffort: "" }));
              }
            },
            h("option", { value: "" }, dshDefaultLabel),
            models.map(function (item) {
              return h("option", { key: item.provider + "|" + item.id, value: item.provider + "|" + item.id }, item.provider + " / " + item.name);
            }))
          ),
          h("label", { style: S.label },
            h("span", null, T.reasoningEffort),
            h("select", {
              value: form.defaultReasoningEffort,
              style: S.input,
              onChange: function (e) { setForm(merge(form, { defaultReasoningEffort: e.target.value })); }
            },
            h("option", { value: "" }, "-"),
            efforts.map(function (item) {
              return h("option", { key: item, value: item }, item);
            }))
          )
        ),
        h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "12px" }) },
          h(Button, { kind: "primary", disabled: saving, onClick: save }, saving ? T.saving : T.save)
        )
      )
    );
  }
  function ProjectsPanel() {
    var s1 = useState([]); var projects = s1[0]; var setProjects = s1[1];
    var s2 = useState([]); var groups = s2[0]; var setGroups = s2[1];
    var s3 = useState(null); var selectedId = s3[0]; var setSelectedId = s3[1];
    var s4 = useState(blankProject()); var form = s4[0]; var setForm = s4[1];
    var s5 = useState({ userid: "", displayName: "", role: "", notifyOnUpdate: true, isAdmin: false });
    var memberForm = s5[0]; var setMemberForm = s5[1];
    var s6 = useState(""); var notice = s6[0]; var setNotice = s6[1];
    var s7 = useState(null); var error = s7[0]; var setError = s7[1];
    var s8 = useState({ chatId: "", chatName: "" }); var addChatForm = s8[0]; var setAddChatForm = s8[1];

    function blankProject() {
      return { projectId: "", name: "", description: "", chatId: "", chats: [], notifyEnabled: true, members: [], dmSessions: [], workspacePath: "" };
    }

    function load() {
      setError(null);
      Promise.all([api("/projects"), api("/group-sessions").catch(function () { return { groups: [] }; })]).then(function (values) {
        var list = values[0].projects || [];
        setProjects(list);
        setGroups(values[1].groups || []);
        if (selectedId) {
          var found = list.filter(function (p) { return p.project_id === selectedId; })[0];
          if (found) select(found);
        }
      }).catch(function (err) { setError(err.message); });
    }

    useEffect(load, []);

    function select(project) {
      setSelectedId(project.project_id);
      var linked = Array.isArray(project.chats) && project.chats.length
        ? project.chats.map(function (c) { return { chat_id: c.chat_id, chat_name: c.chat_name || "", is_primary: !!(c.isPrimary || c.is_primary) }; })
        : (project.chat_id ? [{ chat_id: project.chat_id, chat_name: "", is_primary: true }] : []);
      setForm({
        projectId: project.project_id,
        name: project.name || "",
        description: project.description || "",
        chatId: project.chat_id || "",
        chats: linked,
        notifyEnabled: !!project.notifyEnabled,
        members: project.members || [],
        dmSessions: project.dmSessions || [],
        workspacePath: project.workspacePath || ""
      });
    }

    function newProject() {
      setSelectedId(null);
      setForm(blankProject());
      setNotice("");
    }

    function appendChatToForm(chatId, chatName) {
      var id = String(chatId || "").trim();
      if (!id) return;
      var cur = form.chats || [];
      if (cur.some(function (c) { return c.chat_id === id; })) return;
      var next = cur.concat([{ chat_id: id, chat_name: String(chatName || "").trim(), is_primary: cur.length === 0 }]);
      setForm(merge(form, { chats: next, chatId: cur.length === 0 ? id : form.chatId }));
    }

    function setPrimaryChat(chatId) {
      var next = (form.chats || []).map(function (c) { return merge(c, { is_primary: c.chat_id === chatId }); });
      setForm(merge(form, { chats: next, chatId: chatId }));
      if (selectedId) setNotice(T.primaryPending + " (" + chatId + ")");
    }

    function removeChatFromForm(chatId) {
      var next = (form.chats || []).filter(function (c) { return c.chat_id !== chatId; });
      if (next.length && !next.some(function (c) { return c.is_primary; })) next[0] = merge(next[0], { is_primary: true });
      var primary = next.filter(function (c) { return c.is_primary; })[0];
      setForm(merge(form, { chats: next, chatId: primary ? primary.chat_id : "" }));
    }

    function saveProject() {
      setError(null); setNotice("");
      var chatsPayload = form.chats || [];
      var primary = chatsPayload.filter(function (c) { return c.is_primary; })[0] || chatsPayload[0];
      api("/projects", { method: "POST", body: {
        projectId: form.projectId,
        name: form.name,
        description: form.description,
        chatId: primary ? primary.chat_id : (form.chatId || ""),
        chats: chatsPayload,
        notifyEnabled: form.notifyEnabled
      } }).then(function (data) {
        setSelectedId(data.project.project_id);
        setNotice(T.saved);
        load();
      }).catch(function (err) { setError(err.message); });
    }

    function removeProject() {
      if (!selectedId || !window.confirm("\u786e\u5b9a\u5220\u9664\u9879\u76ee\u8bb0\u5f55\uff1f\u76ee\u5f55\u53f0\u8d26\u5c06\u4fdd\u7559\u3002")) return;
      api("/projects/" + encodeURIComponent(selectedId), { method: "DELETE" }).then(function () {
        newProject(); setNotice("\u9879\u76ee\u5df2\u5220\u9664\uff0c\u53f0\u8d26\u6587\u4ef6\u5df2\u4fdd\u7559"); load();
      }).catch(function (err) { setError(err.message); });
    }

    function addMember() {
      if (!selectedId || !memberForm.userid.trim()) return;
      setError(null);
      api("/projects/" + encodeURIComponent(selectedId) + "/members", { method: "POST", body: memberForm }).then(function () {
        setMemberForm({ userid: "", displayName: "", role: "", notifyOnUpdate: true, isAdmin: false });
        load();
      }).catch(function (err) { setError(err.message); });
    }

    function toggleMemberAdmin(member) {
      if (!selectedId) return;
      setError(null);
      api("/projects/" + encodeURIComponent(selectedId) + "/members", { method: "POST", body: {
        userid: member.userid,
        displayName: member.display_name || member.displayName || "",
        role: member.role || "",
        notifyOnUpdate: !!(member.notifyOnUpdate ?? member.notify_on_update),
        isAdmin: !(member.isAdmin || member.is_admin)
      } }).then(load).catch(function (err) { setError(err.message); });
    }

    function removeMember(userid) {
      api("/projects/" + encodeURIComponent(selectedId) + "/members/" + encodeURIComponent(userid), { method: "DELETE" })
        .then(load).catch(function (err) { setError(err.message); });
    }

    return h("div", { style: S.split },
      h("div", null,
        h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
          h("h3", { style: { margin: 0 } }, T.projects),
          h(Button, { small: true, onClick: newProject }, "+ " + T.add)
        ),
        projects.length ? projects.map(function (project) {
          var chatCount = (project.chats && project.chats.length) || (project.chat_id ? 1 : 0);
          var dmCount = (project.dmSessions && project.dmSessions.length) || 0;
          var primary = project.primaryChat || (project.chat_id ? { chatId: project.chat_id, chatName: "" } : null);
          return h("div", {
            key: project.project_id,
            className: "bb-list-card",
            style: merge(S.card, S.clickable, project.project_id === selectedId ? { borderColor: "var(--dsw-alias-border-selected, #4d6bfe)" } : {}),
            onClick: function () { select(project); }
          },
            h("div", { style: S.itemTitle }, project.name),
            h("div", { style: S.muted }, project.project_id),
            h("div", { style: S.muted }, T.primaryChat + ": " + (primary ? (primary.chatName ? primary.chatName + " (" + primary.chatId + ")" : primary.chatId) : T.unbound)),
            h("div", { style: S.muted }, T.linkedChats + ": " + chatCount + " \u00b7 " + T.linkedDms + ": " + dmCount + " \u00b7 " + T.open + ": " + (project.openTodoCount || 0)),
            h("div", { style: S.pillRow },
              h("span", { className: "bb-pill" }, project.notifyEnabled ? T.notifyOn : T.notifyOff)
            )
          );
        }) : h(Loading, { text: T.noProjects })
      ),
      h("div", null,
        h(Notice, { text: error, error: true }),
        h(Notice, { text: notice }),
        h("div", { style: S.card },
          h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
            h("h3", { style: { margin: 0 } }, selectedId ? "\u7f16\u8f91\u9879\u76ee" : "\u65b0\u5efa\u9879\u76ee"),
            selectedId ? h(Button, { kind: "danger", small: true, onClick: removeProject }, T.delete) : null
          ),
          form.workspacePath ? h("div", { style: merge(S.muted, { marginTop: "6px" }) }, T.workspace + ": " + form.workspacePath) : null,
          h("div", { style: merge(S.grid, { marginTop: "12px" }) },
            h(Field, { label: T.projectName, value: form.name, onChange: function (v) { setForm(merge(form, { name: v })); } }),
            h(Field, { label: T.projectId, value: form.projectId, disabled: !!selectedId, placeholder: "\u7559\u7a7a\u81ea\u52a8\u751f\u6210", onChange: function (v) { setForm(merge(form, { projectId: v })); } }),
            h(Field, { label: T.description, value: form.description, multiline: true, onChange: function (v) { setForm(merge(form, { description: v })); } })
          ),
          h("div", { style: { marginTop: "12px" } },
            h("div", { style: merge(S.label, { marginBottom: "6px" }) }, T.linkedChats + "\uff081 \u4e2a" + T.primaryChat + " + \u591a\u4e2a\u5173\u8054\u7fa4\uff09"),
            (form.chats || []).length ? (form.chats || []).map(function (c) {
              return h("div", { key: c.chat_id, style: S.item },
                h("div", null,
                  h("div", { style: S.itemTitle }, (c.chat_name || c.chat_id) + (c.is_primary ? "  [" + T.primaryChat + "]" : "")),
                  h("div", { style: S.muted }, c.chat_id)
                ),
                h("div", { style: S.row },
                  !c.is_primary ? h(Button, { small: true, onClick: function () { setPrimaryChat(c.chat_id); } }, T.setPrimary) : null,
                  h(Button, { small: true, kind: "danger", onClick: function () { removeChatFromForm(c.chat_id); } }, T.unbind)
                )
              );
            }) : h("div", { style: S.muted }, T.none),
            h("div", { style: merge(S.grid, { marginTop: "8px" }) },
              h(Field, { label: T.chatId, value: addChatForm.chatId, placeholder: "op-...", onChange: function (v) { setAddChatForm(merge(addChatForm, { chatId: v })); } }),
              h(Field, { label: T.chatName, value: addChatForm.chatName, placeholder: "\u53ef\u9009", onChange: function (v) { setAddChatForm(merge(addChatForm, { chatName: v })); } })
            ),
            h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "6px" }) },
              h(Button, { small: true, onClick: function () { appendChatToForm(addChatForm.chatId, addChatForm.chatName); setAddChatForm({ chatId: "", chatName: "" }); } }, "+ " + T.addChat)
            )
          ),
          h("div", { style: { marginTop: "10px" } },
            h(Check, { checked: form.notifyEnabled, onChange: function (v) { setForm(merge(form, { notifyEnabled: v })); } }, T.notifyEnabled)
          ),
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "10px" }) },
            h(Button, { kind: "primary", onClick: saveProject }, T.save)
          )
        ),
        h("div", { style: S.card },
          h("h3", { style: { marginTop: 0 } }, T.recentChats + " \u00b7 \u70b9\u9009\u52a0\u5165\u5173\u8054\u7fa4"),
          groups.length ? groups.map(function (group) {
            var already = (form.chats || []).some(function (c) { return c.chat_id === group.chat_id; });
            return h(Button, { key: group.chat_id, small: true, disabled: already, style: merge(S.listButton, { marginBottom: "5px" }), onClick: function () { appendChatToForm(group.chat_id, group.chat_name); } },
              (group.chat_name || group.chat_id) + "  (" + group.chat_id + ")" + (group.project_name ? "  [" + group.project_name + "]" : "  [" + T.publicWorkspace + "]")
            );
          }) : h("div", { style: S.muted }, T.none)
        ),
        selectedId ? h("div", { style: S.card },
          h("h3", { style: { marginTop: 0 } }, T.linkedDms),
          (form.dmSessions || []).length ? (form.dmSessions || []).map(function (dm) {
            return h("div", { key: dm.sessionKey, style: S.item },
              h("div", null,
                h("div", { style: S.itemTitle }, (dm.displayName || dm.userid) + " \u00b7 " + dm.userid),
                h("div", { style: S.muted }, T.workspace + ": " + (dm.workspaceScope === "project" ? form.name : T.publicWorkspace))
              )
            );
          }) : h("div", { style: S.muted }, T.none)
        ) : null,
        selectedId ? h("div", { style: S.card },
          h("h3", { style: { marginTop: 0 } }, T.members),
          (form.members || []).map(function (member) {
            return h("div", { key: member.userid, style: S.item },
              h("div", null,
                h("div", { style: merge(S.row, { gap: "7px" }) },
                  h("div", { style: S.itemTitle }, member.display_name || member.userid),
                  (member.isAdmin || member.is_admin) ? h("span", { className: "bb-pill bb-pill-admin" }, T.memberAdmin) : null
                ),
                h("div", { style: S.muted }, member.userid + (member.role ? " \u00b7 " + member.role : "") + (member.notifyOnUpdate ?? member.notify_on_update ? " \u00b7 @" : ""))
              ),
              h("div", { style: S.row },
                h(Button, { small: true, onClick: function () { toggleMemberAdmin(member); } }, (member.isAdmin || member.is_admin) ? T.removeAdmin : T.makeAdmin),
                h(Button, { small: true, kind: "danger", onClick: function () { removeMember(member.userid); } }, T.delete)
              )
            );
          }),
          h("div", { style: merge(S.grid, { marginTop: "10px" }) },
            h(Field, { label: T.userid, value: memberForm.userid, onChange: function (v) { setMemberForm(merge(memberForm, { userid: v })); } }),
            h(Field, { label: T.displayName, value: memberForm.displayName, onChange: function (v) { setMemberForm(merge(memberForm, { displayName: v })); } }),
            h(Field, { label: T.role, value: memberForm.role, onChange: function (v) { setMemberForm(merge(memberForm, { role: v })); } })
          ),
          h("div", { style: merge(S.row, { justifyContent: "space-between", marginTop: "10px" }) },
            h("div", { style: S.row },
              h(Check, { checked: memberForm.notifyOnUpdate, onChange: function (v) { setMemberForm(merge(memberForm, { notifyOnUpdate: v })); } }, T.notify),
              h(Check, { checked: !!memberForm.isAdmin, onChange: function (v) { setMemberForm(merge(memberForm, { isAdmin: v })); } }, T.memberAdmin)
            ),
            h(Button, { small: true, kind: "primary", onClick: addMember }, "+ " + T.add)
          )
        ) : null,
        selectedId ? h(ProjectOverviewBlock, { key: selectedId + "-overview", projectId: selectedId }) : null,
        selectedId ? h(ProjectIntakeBlock, { key: selectedId + "-intake", projectId: selectedId }) : null,
        selectedId ? h(ProjectLedgerBlock, { projectId: selectedId }) : null,
        selectedId ? h(ProjectTodosBlock, { projectId: selectedId }) : null,
        selectedId ? h(ProjectRulesBlock, { projectId: selectedId }) : null,
        selectedId ? h(ProjectExceptionsBlock, { projectId: selectedId }) : null
      )
    );
  }

  function GroupSessionsPanel() {
    var s1 = useState([]); var groups = s1[0]; var setGroups = s1[1];
    var s2 = useState([]); var projects = s2[0]; var setProjects = s2[1];
    var s3 = useState({ providers: [], defaultModel: null }); var catalog = s3[0]; var setCatalog = s3[1];
    var s4 = useState(null); var selectedChatId = s4[0]; var setSelectedChatId = s4[1];
    var s5 = useState(null); var form = s5[0]; var setForm = s5[1];
    var s6 = useState(""); var notice = s6[0]; var setNotice = s6[1];
    var s7 = useState(null); var error = s7[0]; var setError = s7[1];

    function selectGroup(group) {
      setSelectedChatId(group.chat_id);
      setForm({
        chatName: group.chat_name || "",
        projectId: group.project_id || "",
        isPrimary: !!(group.isPrimary || group.is_primary),
        modelProvider: group.modelProvider || "",
        modelId: group.modelId || "",
        reasoningEffort: group.reasoningEffort || ""
      });
    }

    function load() {
      setError(null);
      Promise.all([api("/group-sessions"), api("/projects"), api("/models").catch(function () { return { providers: [], defaultModel: null }; })]).then(function (values) {
        var list = values[0].groups || [];
        setGroups(list);
        setProjects(values[1].projects || []);
        setCatalog(values[2] || { providers: [], defaultModel: null });
        var cur = selectedChatId ? list.filter(function (g) { return g.chat_id === selectedChatId; })[0] : list[0];
        if (cur) selectGroup(cur);
      }).catch(function (err) { setError(err.message); });
    }

    useEffect(load, []);

    function save() {
      if (!selectedChatId || !form) return;
      setError(null); setNotice("");
      api("/group-sessions/" + encodeURIComponent(selectedChatId), { method: "PATCH", body: form }).then(function () {
        setNotice(T.saved); load();
      }).catch(function (err) { setError(err.message); });
    }

    function resetSession() {
      if (!selectedChatId || !window.confirm("\u786e\u5b9a\u4e3a\u8be5\u7fa4\u804a\u5f00\u542f\u65b0\u4f1a\u8bdd\uff1f\u65e7\u4f1a\u8bdd\u5386\u53f2\u4fdd\u7559\u3002")) return;
      setError(null);
      api("/group-sessions/" + encodeURIComponent(selectedChatId) + "/new", { method: "POST", body: {} }).then(function (data) {
        setNotice("\u65b0\u4f1a\u8bdd: " + data.sessionId); load();
      }).catch(function (err) { setError(err.message); });
    }

    function deleteGroup() {
      if (!selectedChatId || !window.confirm("\u5220\u9664\u7fa4\u804a\u540e\u8be5\u7fa4\u7684\u540e\u7aef\u957f\u671f\u8bb0\u5fc6\u4f1a\u4fdd\u7559\uff0c\u4ec5\u6e05\u7a7a\u72ec\u7acb\u4f1a\u8bdd\u7ed1\u5b9a\u3002\u786e\u5b9a\u5220\u9664\u7fa4\u804a\uff1f")) return;
      setError(null);
      api("/group-sessions/" + encodeURIComponent(selectedChatId), { method: "DELETE" }).then(function () {
        setSelectedChatId(null); setForm(null); setNotice("\u7fa4\u804a\u5df2\u5220\u9664\uff0c\u540e\u7aef\u8bb0\u5fc6\u5df2\u4fdd\u7559");
        return api("/group-sessions").then(function (data) { setGroups(data.groups || []); });
      }).catch(function (err) { setError(err.message); });
    }

    var selected = selectedChatId ? groups.filter(function (g) { return g.chat_id === selectedChatId; })[0] : null;
    var models = allCatalogModels(catalog);
    var currentModel = form ? models.filter(function (item) { return item.provider === form.modelProvider && item.id === form.modelId; })[0] : null;
    var effortsRaw = currentModel ? currentModel.reasoningEfforts : [];
    var efforts = Array.isArray(effortsRaw) ? effortsRaw : Object.keys(effortsRaw || {});

    return h("div", { style: S.split },
      h("div", { style: S.splitCol },
        h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
          h("h3", { style: { margin: 0 } }, T.groupSessions),
          h(Button, { small: true, onClick: load }, T.refresh)
        ),
        groups.length ? groups.map(function (group) {
          return h("div", {
            key: group.chat_id,
            className: "bb-list-card",
            style: merge(S.card, S.clickable, selectedChatId === group.chat_id ? { borderColor: "var(--dsw-alias-border-selected, #4d6bfe)" } : {}),
            onClick: function () { selectGroup(group); }
          },
            h("div", { style: S.itemTitle }, (group.chat_name || group.chat_id) + (group.isPrimary ? "  [" + T.primaryChat + "]" : "")),
            h("div", { style: S.muted }, group.chat_id),
            h("div", { style: S.muted }, T.workspace + ": " + (group.workspaceTitle || T.publicWorkspace)),
            h("div", { style: S.muted }, T.recentActive + ": " + formatTime(group.lastActiveAt))
          );
        }) : h("div", { style: S.muted }, T.none)
      ),
      h("div", { style: S.splitCol },
        h(Notice, { text: error, error: true }),
        h(Notice, { text: notice }),
        selected && form ? h("div", { style: S.card },
          h("div", { style: merge(S.row, { justifyContent: "space-between", alignItems: "flex-start" }) },
            h("h3", { style: S.panelTitle }, (selected.chat_name || selected.chat_id)),
            h("div", { style: S.row },
              h(Button, { small: true, kind: "danger", onClick: resetSession }, T.newSession),
              h(Button, { small: true, kind: "danger", onClick: deleteGroup }, T.deleteGroup)
            )
          ),
          h("div", { style: merge(S.muted, { marginTop: "6px" }) }, "chat_id: " + selected.chat_id + " \u00b7 session: " + (selected.sessionId || "-")),
          h("div", { style: S.muted }, T.workspace + ": " + (selected.workspaceTitle || T.publicWorkspace)),
          h("div", { style: merge(S.grid, { marginTop: "12px" }) },
            h(Field, { label: T.chatName, value: form.chatName, onChange: function (v) { setForm(merge(form, { chatName: v })); } }),
            h("label", { style: S.label },
              h("span", null, T.boundProject),
              h("select", { value: form.projectId, style: S.input, onChange: function (e) { setForm(merge(form, { projectId: e.target.value })); } },
                h("option", { value: "" }, T.publicWorkspace + "\uff08\u672a\u7ed1\u5b9a\uff09"),
                projects.map(function (p) { return h("option", { key: p.project_id, value: p.project_id }, p.name + " (" + p.project_id + ")"); })
              )
            ),
            h("label", { style: S.label },
              h("span", null, T.selectModel),
              h("select", { value: form.modelProvider && form.modelId ? form.modelProvider + "|" + form.modelId : "", style: S.input, onChange: function (e) {
                var value = e.target.value; var parts = value ? value.split("|") : [];
                setForm(merge(form, { modelProvider: parts[0] || "", modelId: parts[1] || "", reasoningEffort: "" }));
              } }, h("option", { value: "" }, T.followDefault), models.map(function (item) { return h("option", { key: item.provider + "|" + item.id, value: item.provider + "|" + item.id }, item.provider + " / " + item.name); }))
            ),
            h("label", { style: S.label },
              h("span", null, T.reasoningEffort),
              h("select", { value: form.reasoningEffort, style: S.input, onChange: function (e) { setForm(merge(form, { reasoningEffort: e.target.value })); } }, h("option", { value: "" }, "-"), efforts.map(function (item) { return h("option", { key: item, value: item }, item); }))
            )
          ),
          form.projectId ? h("div", { style: { marginTop: "10px" } },
            h(Check, { checked: form.isPrimary, onChange: function (v) { setForm(merge(form, { isPrimary: v })); } }, T.setPrimary)
          ) : null,
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "12px" }) },
            h(Button, { kind: "primary", onClick: save }, T.save)
          )
        ) : h("div", { style: S.card }, h("div", { style: S.muted }, "\u9009\u62e9\u4e00\u4e2a\u5df2\u53d1\u73b0\u7684\u4f01\u5fae\u7fa4\u804a\u8fdb\u884c\u9879\u76ee\u7ed1\u5b9a\u4e0e\u914d\u7f6e"))
      )
    );
  }

  function ledgerLabel(key) {
    return key === "materials" ? T.materials : key === "feedback" ? T.feedback : T.progress;
  }

  var DEFAULT_RULES = {
    terms: {},
    auto_fields: ["observation", "material_version"],
    adjudicate_fields: ["owner", "due_at", "status", "priority", "assignee", "scope", "summary"],
    source_priority: ["file", "quote", "text"],
    material_version_order: "semver",
    stale_days: 7,
    patrol: { daily: "17:30", weekly: "FRI 18:00", timezone: "Asia/Shanghai" }
  };

  // A project switch unmounts these keyed panels. Ignore a late response from
  // the previous project and never overlap polling requests.
  function useConsoleRead(url, intervalMs) {
    var result = useState(null), setData = result[1];
    var failure = useState(""), setError = failure[1];
    var reload = useState(0), setReload = reload[1];
    useEffect(function () {
      var alive = true, pending = false;
      function load() {
        if (pending) return;
        pending = true;
        api(url).then(function (payload) {
          if (alive) { setData({ url: url, value: payload }); setError(null); }
        }).catch(function (err) {
          if (alive) setError({ url: url, message: err.message });
        }).finally(function () { pending = false; });
      }
      load();
      var timer = intervalMs ? window.setInterval(function () { if (!document.hidden) load(); }, intervalMs) : null;
      return function () { alive = false; if (timer !== null) window.clearInterval(timer); };
    }, [url, intervalMs, reload[0]]);
    return {
      data: result[0] && result[0].url === url ? result[0].value : null,
      error: failure[0] && failure[0].url === url ? failure[0].message : "",
      refresh: function () { setReload(function (n) { return n + 1; }); }
    };
  }

  function SourceEvidence(props) {
    var state = useConsoleRead("/projects/" + encodeURIComponent(props.projectId) + "/sources/" + encodeURIComponent(props.sourceId), 0);
    if (state.error) return h(Notice, { text: state.error, error: true });
    if (!state.data) return h(Loading);
    var source = state.data.source;
    return h("div", { style: S.card },
      h("div", { style: S.itemTitle }, "\u6765\u6e90 " + source.id),
      h("div", { style: S.muted }, [source.kind, source.anchor, formatTime(source.receivedAt)].filter(Boolean).join(" \xb7 ")),
      source.status === "revoked" ? h(Notice, { text: "\u6765\u6e90\u5df2\u64a4\u9500", error: true }) : null,
      source.excerpt ? h("blockquote", { style: { margin: "6px 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, source.excerpt) : null
    );
  }

  function ProjectOverviewBlock(props) {
    var projectId = props.projectId;
    var state = useConsoleRead("/projects/" + encodeURIComponent(projectId) + "/overview", 30000);
    var selection = useState(null), setSource = selection[1];
    var restoreState = useState({ busy: false, text: "", error: false });
    var restore = restoreState[0], setRestore = restoreState[1];
    var view = state.data && state.data.current_overview;
    var labels = { progress: "\u8fdb\u5ea6", materials: "\u5f53\u524d\u8d44\u6599", feedback: "\u53cd\u9988", commitments: "\u5df2\u786e\u8ba4\u627f\u8bfa", todos: "\u5f85\u529e", pending: "\u5f85\u88c1\u51b3" };
    function restorePrevious() {
      if (!view || !view.previous_revision || view.manual_conflict || restore.busy) return;
      if (!window.confirm("\u5c06\u7b2c " + view.previous_revision + " \u7248\u6982\u89c8\u6062\u590d\u4e3a\u65b0\u4fee\u8ba2\uff1f\u4e0b\u6b21\u81ea\u52a8\u53d1\u5e03\u65f6\u4f1a\u91cd\u65b0\u6838\u5bf9\u6700\u65b0\u4e8b\u5b9e\u3002")) return;
      setRestore({ busy: true, text: "", error: false });
      api("/projects/" + encodeURIComponent(projectId) + "/overview/restore", {
        method: "POST", body: { expectedRevision: view.revision }
      }).then(function (data) {
        setSource(null);
        setRestore({ busy: false, error: false, text: "\u5df2\u4ece\u7b2c " + data.restored.restored_from + " \u7248\u6062\u590d\uff0c\u73b0\u4e3a\u7b2c " + data.restored.overview_revision + " \u7248\u3002" });
      }).catch(function (err) {
        setRestore({ busy: false, text: err.message, error: true });
      }).finally(state.refresh);
    }
    function evidence(item) {
      if (!item) return null;
      return (item.evidence || [item]).filter(function (ref) { return ref.source_id; }).map(function (ref, index) {
        return h(Button, { key: ref.source_id + ":" + index, small: true, onClick: function () { setSource(ref.source_id); } },
          ref.anchor || "\u67e5\u770b\u6765\u6e90");
      });
    }
    function patrolHistory(runs) {
      var statuses = { running: "\u8fd0\u884c\u4e2d", succeeded: "\u5df2\u5b8c\u6210", failed: "\u5931\u8d25", partial: "\u90e8\u5206\u5b8c\u6210" };
      return h("details", null, h("summary", { style: { cursor: "pointer" } }, "\u6700\u8fd1\u5de1\u67e5 (" + runs.length + ")"),
        runs.length ? runs.map(function (run) {
          return h("div", { key: run.id, style: S.item },
            h("div", null, h("strong", null, (run.kind === "weekly" ? "\u5468\u590d\u76d8" : "\u65e5\u5de1\u67e5") + " \xb7 " + run.window),
              h("div", { style: S.muted }, (statuses[run.status] || run.status) + (run.revision ? " \xb7 \u6982\u89c8\u7b2c " + run.revision + " \u7248" : ""))),
            h("time", { style: S.muted }, formatTime(run.finishedAt || run.startedAt)));
        }) : h("div", { style: S.muted }, "\u6682\u65e0\u5de1\u67e5\u8bb0\u5f55\u3002"));
    }
    function section(name) {
      var rows = view.sections[name] || [];
      if (!rows.length) return null;
      return h("details", { key: name },
        h("summary", { style: { cursor: "pointer" } }, labels[name] + " (" + rows.length + ")"),
        rows.map(function (row) {
          return h("div", { key: row.key, style: S.item }, h("span", null, row.text), evidence(row));
        })
      );
    }
    function changes() {
      if (!view.previous_revision) return null;
      var kinds = { added: "\u65b0\u589e", updated: "\u66f4\u65b0", removed: "\u79fb\u9664" };
      return h("details", null, h("summary", { style: { cursor: "pointer" } }, "\u4e0e\u7b2c " + view.previous_revision + " \u7248\u6bd4\u8f83"),
        h(Button, { small: true, disabled: restore.busy || view.manual_conflict, onClick: restorePrevious }, "\u6062\u590d\u4e0a\u4e00\u7248"),
        Object.keys(kinds).map(function (kind) {
          return (view.changes[kind] || []).map(function (row) {
            var before = row.before, after = row.after;
            return h("div", { key: kind + row.section + row.key, style: S.item },
              h("div", null, h("strong", null, kinds[kind] + " \xb7 " + labels[row.section]),
                before ? h("div", { style: S.muted }, "\u539f\uff1a" + before.text, " ", evidence(before)) : null,
                after ? h("div", null, "\u73b0\uff1a" + after.text, " ", evidence(after)) : null)
            );
          });
        })
      );
    }
    return h("div", { style: S.card },
      h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
        h("h3", { style: S.panelTitle }, "\u5f53\u524d\u6982\u89c8"), h(Button, { small: true, onClick: state.refresh }, T.refresh)),
      h(Notice, { text: state.error, error: true }),
      h(Notice, { text: restore.text, error: restore.error }),
      !state.data && !state.error ? h(Loading) : null,
      state.data && !view ? h("div", { style: S.muted }, "\u672c\u9879\u76ee\u5c1a\u65e0\u5df2\u53d1\u5e03\u7684\u6982\u89c8\u3002") : null,
      view ? h("div", null,
        h("div", { style: S.muted }, "\u7b2c " + view.revision + " \u7248 \xb7 " + formatTime(view.generated_at)),
        view.restored_from ? h("div", { style: S.muted }, "\u6062\u590d\u81ea\u7b2c " + view.restored_from + " \u7248") : null,
        view.manual_conflict ? h(Notice, { text: "\u68c0\u6d4b\u5230\u4eba\u5de5\u4fee\u6539\uff0c\u5df2\u4fdd\u7559\u539f\u6587\uff0c\u8bf7\u6838\u5bf9\u3002", error: true }) : null,
        Object.keys(labels).map(section), changes()
      ) : null,
      state.data ? patrolHistory(state.data.recent_runs || []) : null,
      selection[0] ? h(SourceEvidence, { key: selection[0], projectId: projectId, sourceId: selection[0] }) : null
    );
  }

  function ProjectIntakeBlock(props) {
    var state = useConsoleRead("/projects/" + encodeURIComponent(props.projectId) + "/intake", 30000);
    var intents = { record: "\u5f52\u6863", query: "\u67e5\u8be2", feedback: "\u53cd\u9988", todo: "\u5f85\u529e", notify: "\u901a\u77e5", office: "\u8d44\u6599\u6458\u5f55", patrol: "\u590d\u76d8", summary: "\u6574\u7406\u6458\u8981" };
    var statuses = { pending: "\u7b49\u5f85\u5904\u7406", running: "\u5904\u7406\u4e2d", completed: "\u5df2\u5904\u7406", needs_check: "\u5f85\u6838\u5b9e",
      failed: "\u5904\u7406\u5931\u8d25", blocked: "\u5df2\u963b\u6b62", cancelled: "\u5df2\u53d6\u6d88", clarify: "\u5f85\u6f84\u6e05", resolved: "\u5df2\u6f84\u6e05" };
    var rows = state.data ? state.data.items : [];
    return h("div", { style: S.card },
      h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
        h("h3", { style: S.panelTitle }, "\u6700\u8fd1\u6536\u4ef6"), h(Button, { small: true, onClick: state.refresh }, T.refresh)),
      h(Notice, { text: state.error, error: true }),
      !state.data && !state.error ? h(Loading) : null,
      state.data && !rows.length ? h("div", { style: S.muted }, "\u6ca1\u6709\u5f52\u5c5e\u672c\u9879\u76ee\u7684\u6536\u4ef6\u3002") : null,
      rows.map(function (item) {
        return h("div", { key: item.batchId + "/" + item.segmentId, style: S.item },
          h("div", null, h("div", { style: S.itemTitle }, (intents[item.intent] || item.intent) + " \xb7 " + (statuses[item.status] || item.status)),
            h("div", { style: S.muted }, item.batchId + " / " + item.segmentId)),
          h("time", { style: S.muted }, formatTime(item.updatedAt))
        );
      })
    );
  }

  function ProjectRulesBlock(props) {
    var projectId = props.projectId;
    var s1 = useState(null); var active = s1[0]; var setActive = s1[1];
    var s2 = useState(JSON.stringify(DEFAULT_RULES, null, 2)); var draft = s2[0]; var setDraft = s2[1];
    var s3 = useState(false); var loading = s3[0]; var setLoading = s3[1];
    var s4 = useState(false); var saving = s4[0]; var setSaving = s4[1];
    var s5 = useState(""); var error = s5[0]; var setError = s5[1];

    function loadRules() {
      if (!projectId) return;
      setLoading(true); setError("");
      api("/projects/" + encodeURIComponent(projectId) + "/rules").then(function (data) {
        setActive(data.active || null);
        setDraft(JSON.stringify(data.active ? data.active.rules : DEFAULT_RULES, null, 2));
      }).catch(function (err) { setError(err.message); }).then(function () { setLoading(false); });
    }

    useEffect(loadRules, [projectId]);

    function saveRules() {
      var parsed;
      try { parsed = JSON.parse(draft); }
      catch (err) { setError("\u89c4\u5219 JSON \u683c\u5f0f\u65e0\u6548"); return; }
      setSaving(true); setError("");
      api("/projects/" + encodeURIComponent(projectId) + "/rules", { method: "PUT", body: { rules: parsed, activate: true } }).then(function (data) {
        setActive(data.rules || null);
        setDraft(JSON.stringify(data.rules ? data.rules.rules : parsed, null, 2));
      }).catch(function (err) { setError(err.message); }).then(function () { setSaving(false); });
    }

    return h("div", { style: S.card },
      h("h3", { style: S.panelTitle }, "\u9879\u76ee\u89c4\u5219"),
      loading ? h(Loading, { text: T.loading }) : null,
      h(Notice, { text: error, error: true }),
      h("div", { style: S.label }, h("span", null, active ? "\u5f53\u524d\u751f\u6548\u7248\u672c\uff1a" + active.version : "\u5c1a\u672a\u542f\u7528\u89c4\u5219"),
        h("textarea", { value: active ? JSON.stringify(active.rules, null, 2) : "", readOnly: true, className: "bb-textarea", style: merge(S.textarea, { minHeight: "180px", wordBreak: "break-all", overflowWrap: "anywhere" }) })
      ),
      h("label", { style: merge(S.label, { marginTop: "10px" }) }, h("span", null, "\u4fee\u6539\u89c4\u5219 JSON"),
        h("textarea", { value: draft, onChange: function (e) { setDraft(e.target.value); }, className: "bb-textarea", style: merge(S.textarea, { minHeight: "220px", wordBreak: "break-all", overflowWrap: "anywhere" }), disabled: loading })
      ),
      h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "10px" }) },
        h(Button, { small: true, kind: "primary", disabled: saving || loading, onClick: saveRules }, saving ? T.saving : "\u4fdd\u5b58\u5e76\u542f\u7528")
      )
    );
  }

  function ProjectExceptionsBlock(props) {
    var projectId = props.projectId;
    var s1 = useState([]); var exceptions = s1[0]; var setExceptions = s1[1];
    var s2 = useState(false); var loading = s2[0]; var setLoading = s2[1];
    var s3 = useState(""); var error = s3[0]; var setError = s3[1];
    var s4 = useState(""); var busy = s4[0]; var setBusy = s4[1];

    function loadExceptions() {
      if (!projectId) return;
      setLoading(true); setError("");
      api("/projects/" + encodeURIComponent(projectId) + "/exceptions?status=open").then(function (data) {
        setExceptions(data.exceptions || []);
      }).catch(function (err) { setError(err.message); }).then(function () { setLoading(false); });
    }

    useEffect(loadExceptions, [projectId]);

    function decide(exception, decision) {
      setBusy(exception.exception_id); setError("");
      api("/exceptions/" + encodeURIComponent(exception.exception_id) + "/decide", { method: "POST", body: { decision: decision } }).then(function () {
        loadExceptions();
      }).catch(function (err) { setError(err.message); }).then(function () { setBusy(""); });
    }

    return h("div", { style: S.card },
      h("h3", { style: S.panelTitle }, "\u5f85\u88c1\u51b3"),
      loading ? h(Loading, { text: T.loading }) : null,
      h(Notice, { text: error, error: true }),
      exceptions.length ? exceptions.map(function (exception) {
        var current = exception.current_value === undefined || exception.current_value === null ? "-" : JSON.stringify(exception.current_value);
        var proposed = exception.proposed_value === undefined ? "-" : JSON.stringify(exception.proposed_value);
        return h("div", { key: exception.exception_id, style: S.item },
          h("div", { style: { minWidth: 0, flex: "1 1 auto" } },
            h("div", { style: S.itemTitle }, (exception.object_key || "-") + " \u00b7 " + (exception.field || "-")),
            h("div", { style: S.muted }, "\u73b0\u503c\uff1a" + current),
            h("div", { style: S.muted }, "\u5efa\u8bae\u503c\uff1a" + proposed),
            h("div", { style: S.muted }, "\u539f\u56e0\uff1a" + (exception.reason || "-")),
            h("div", { style: S.muted }, "\u6765\u6e90 ID\uff1a" + (exception.source_id || "-")),
            h("div", { style: S.muted }, "\u521b\u5efa\u65f6\u95f4\uff1a" + formatTime(exception.created_at))
          ),
          h("div", { style: S.row },
            h(Button, { small: true, kind: "ok", disabled: busy === exception.exception_id, onClick: function () { decide(exception, "approve"); } }, "\u6279\u51c6"),
            h(Button, { small: true, kind: "danger", disabled: busy === exception.exception_id, onClick: function () { decide(exception, "reject"); } }, "\u62d2\u7edd")
          )
        );
      }) : h("div", { style: S.muted }, "\u6682\u65e0\u5f85\u88c1\u51b3")
    );
  }

  function ProjectLedgerBlock(props) {
    var projectId = props.projectId;
    var s3 = useState("progress"); var ledger = s3[0]; var setLedger = s3[1];
    var s4 = useState(""); var content = s4[0]; var setContent = s4[1];
    var s5 = useState([]); var archive = s5[0]; var setArchive = s5[1];
    var s6 = useState(false); var saving = s6[0]; var setSaving = s6[1];
    var s7 = useState(null); var error = s7[0]; var setError = s7[1];
    var s8 = useState(""); var notice = s8[0]; var setNotice = s8[1];

    function loadLedger(file) {
      if (!projectId) return;
      setError(null);
      api("/projects/" + encodeURIComponent(projectId) + "/ledger?file=" + encodeURIComponent(file)).then(function (data) {
        setContent(data.content || ""); setArchive(data.archive || []);
      }).catch(function (err) { setError(err.message); });
    }

    useEffect(function () { loadLedger(ledger); }, [projectId, ledger]);

    function saveLedger() {
      if (!projectId) return;
      setSaving(true); setError(null);
      api("/projects/" + encodeURIComponent(projectId) + "/ledger?file=" + encodeURIComponent(ledger), { method: "PUT", body: { content: content } }).then(function () {
        setNotice(T.saved + " \u00b7 " + ledgerLabel(ledger) + ".md"); loadLedger(ledger);
      }).catch(function (err) { setError(err.message); }).then(function () { setSaving(false); });
    }

    return h("div", { style: S.card },
      h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
        h("h3", { style: S.panelTitle }, T.ledger),
        h("div", { style: S.row },
          ["progress", "materials", "feedback"].map(function (key) {
            return h(Button, { key: key, small: true, kind: ledger === key ? "primary" : "default", onClick: function () { setLedger(key); } }, ledgerLabel(key) + ".md");
          })
        )
      ),
      h(Notice, { text: error, error: true }),
      h(Notice, { text: notice }),
      h("textarea", { value: content, onChange: function (e) { setContent(e.target.value); }, className: "bb-textarea", style: merge(S.textarea, { minHeight: "240px" }), disabled: !projectId }),
      h("div", { style: merge(S.row, { justifyContent: "space-between", marginTop: "10px" }) },
        h("div", { style: S.muted }, "\u4fdd\u5b58\u540e\u4f01\u5fae\u4fa7\u53ef\u7acb\u5373\u67e5\u8be2\u6700\u65b0\u53f0\u8d26\u3002"),
        h(Button, { kind: "primary", disabled: saving || !projectId, onClick: saveLedger }, saving ? T.saving : T.save)
      ),
      h("div", { style: S.divider }),
      h("div", { style: S.sectionTitle }, T.archive + " (" + archive.length + ")"),
      archive.length ? archive.map(function (file) {
        return h("div", { key: file.path, style: merge(S.row, { justifyContent: "space-between", padding: "4px 0" }) },
          h("span", { style: S.code }, file.path), h("span", { style: S.muted }, Math.round(file.size / 1024) + " KB")
        );
      }) : h("div", { style: S.muted }, T.none)
    );
  }

  function ProjectTodosBlock(props) {
    var projectId = props.projectId;
    var s1 = useState([]); var todos = s1[0]; var setTodos = s1[1];
    var s2 = useState("open"); var filter = s2[0]; var setFilter = s2[1];
    var s3 = useState({ title: "", assigneeUserid: "", dueAt: "" }); var todoForm = s3[0]; var setTodoForm = s3[1];
    var s4 = useState(null); var error = s4[0]; var setError = s4[1];

    function loadTodos() {
      if (!projectId) return;
      var query = "/todos?projectId=" + encodeURIComponent(projectId);
      if (filter !== "all") query += "&status=" + encodeURIComponent(filter);
      api(query).then(function (data) { setTodos(data.todos || []); }).catch(function (err) { setError(err.message); });
    }

    useEffect(loadTodos, [projectId, filter]);

    function addTodo() {
      if (!projectId || !todoForm.title.trim()) return;
      setError(null);
      api("/todos", { method: "POST", body: merge(todoForm, { projectId: projectId, status: "open" }) }).then(function () {
        setTodoForm({ title: "", assigneeUserid: "", dueAt: "" }); loadTodos();
      }).catch(function (err) { setError(err.message); });
    }

    function completeTodo(todo) {
      api("/todos/" + todo.id, { method: "PATCH", body: { status: "done" } }).then(loadTodos).catch(function (err) { setError(err.message); });
    }

    return h("div", { style: S.card },
      h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
        h("h3", { style: S.panelTitle }, T.todo),
        h("select", { value: filter, onChange: function (e) { setFilter(e.target.value); }, style: merge(S.input, { width: "auto" }) },
          h("option", { value: "open" }, T.open),
          h("option", { value: "done" }, T.done),
          h("option", { value: "all" }, T.all)
        )
      ),
      h(Notice, { text: error, error: true }),
      h("div", { style: merge(S.grid, { marginBottom: "10px" }) },
        h(Field, { label: T.todoTitle, value: todoForm.title, onChange: function (v) { setTodoForm(merge(todoForm, { title: v })); } }),
        h(Field, { label: T.assignee, value: todoForm.assigneeUserid, onChange: function (v) { setTodoForm(merge(todoForm, { assigneeUserid: v })); } }),
        h(Field, { label: T.dueAt, value: todoForm.dueAt, type: "date", onChange: function (v) { setTodoForm(merge(todoForm, { dueAt: v })); } })
      ),
      h("div", { style: merge(S.row, { justifyContent: "flex-end", marginBottom: "8px" }) },
        h(Button, { small: true, kind: "primary", onClick: addTodo }, "+ " + T.add)
      ),
      todos.length ? todos.map(function (todo) {
        return h("div", { key: todo.id, style: S.item },
          h("div", null,
            h("div", { style: merge(S.itemTitle, todo.status === "done" ? { textDecoration: "line-through", opacity: 0.55 } : {}) }, todo.title),
            h("div", { style: S.muted }, (todo.assignee_userid || "-") + (todo.due_at ? " \u00b7 " + todo.due_at : "") + " \u00b7 " + todo.status)
          ),
          todo.status !== "done" ? h(Button, { small: true, kind: "ok", onClick: function () { completeTodo(todo); } }, T.complete) : null
        );
      }) : h("div", { style: S.muted }, T.none)
    );
  }

  function SkillsPanel(props) {
    var s1 = useState([]); var skills = s1[0]; var setSkills = s1[1];
    var s2 = useState(null); var selected = s2[0]; var setSelected = s2[1];
    var s3 = useState(""); var content = s3[0]; var setContent = s3[1];
    var s4 = useState({ open: false, name: "", content: "" }); var importing = s4[0]; var setImporting = s4[1];
    var s5 = useState(""); var notice = s5[0]; var setNotice = s5[1];
    var s6 = useState(null); var error = s6[0]; var setError = s6[1];

    function load() {
      api("/skills").then(function (data) { setSkills(data.skills || []); }).catch(function (err) { setError(err.message); });
    }
    useEffect(load, []);

    function openSkill(name) {
      setError(null); setNotice("");
      api("/skills/" + encodeURIComponent(name)).then(function (data) {
        setSelected(data.name); setContent(data.content || "");
      }).catch(function (err) { setError(err.message); });
    }

    function save() {
      setError(null);
      api("/skills/" + encodeURIComponent(selected), { method: "PUT", body: { content: content } }).then(function () {
        setNotice(T.saved + " \u00b7 DSH \u5df2\u70ed\u5237\u65b0"); load();
      }).catch(function (err) { setError(err.message); });
    }

    function importSkill() {
      if (!importing.name.trim() || !importing.content.trim()) return;
      setError(null);
      api("/skills", { method: "POST", body: importing }).then(function () {
        setImporting({ open: false, name: "", content: "" }); setNotice(T.saved); load();
      }).catch(function (err) { setError(err.message); });
    }

    function testSkill(name) {
      try {
        if (props.ctx && props.ctx.sessions && typeof props.ctx.sessions.open === "function") {
          props.ctx.sessions.open({ draft: "/" + name + " " });
          return;
        }
      } catch (e) {}
      try { window.location.hash = "#/chat"; } catch (e) {}
    }

    return h("div", { style: S.split },
      h("div", null,
        h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
          h("h3", { style: { margin: 0 } }, "Skills"),
          h(Button, { small: true, onClick: function () { setImporting({ open: true, name: "", content: "" }); } }, "+ " + T.importSkill)
        ),
        skills.map(function (skill) {
          return h("div", { key: skill.name, style: S.card },
            h("div", { style: S.row },
              h("strong", { style: { flex: 1 } }, skill.name),
              skill.core ? h("span", { style: merge(S.muted, { color: "#8bb8ff" }) }, "CORE") : null
            ),
            h("div", { style: merge(S.muted, { margin: "3px 0 8px" }) }, Math.round(skill.size / 1024) + " KB \u00b7 " + formatTime(skill.updatedAt)),
            h(Button, { small: true, style: selected === skill.name ? S.primary : {}, onClick: function () { openSkill(skill.name); } }, T.edit)
          );
        })
      ),
      h("div", null,
        h(Notice, { text: error, error: true }),
        h(Notice, { text: notice }),
        importing.open ? h("div", { style: S.card },
          h("h3", { style: { marginTop: 0 } }, T.importSkill),
          h(Field, { label: T.skillName, value: importing.name, onChange: function (v) { setImporting(merge(importing, { name: v })); } }),
          h("div", { style: { height: "8px" } }),
          h("textarea", { value: importing.content, onChange: function (e) { setImporting(merge(importing, { content: e.target.value })); }, style: S.textarea, placeholder: "---\nname: my-skill\n---" }),
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "8px" }) },
            h(Button, { onClick: function () { setImporting({ open: false, name: "", content: "" }); } }, T.cancel),
            h(Button, { kind: "primary", onClick: importSkill }, T.save)
          )
        ) : null,
        selected ? h("div", { style: S.card },
          h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
            h("h3", { style: { margin: 0 } }, selected + " / SKILL.md"),
            h(Button, { small: true, onClick: function () { testSkill(selected); } }, T.testChat)
          ),
          h("div", { style: merge(S.muted, { margin: "8px 0" }) }, T.skillHint),
          h("textarea", { value: content, onChange: function (e) { setContent(e.target.value); }, style: merge(S.textarea, { minHeight: "480px" }) }),
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "8px" }) },
            h(Button, { kind: "primary", onClick: save }, T.save)
          )
        ) : h("div", { style: S.card }, h(Loading, { text: "\u9009\u62e9\u5de6\u4fa7 Skill \u8fdb\u884c\u7f16\u8f91" }))
      )
    );
  }

  function AuditPanel() {
    var traceSelection = useState(""), filterTrace = traceSelection[1];
    var trace = traceSelection[0];
    var entries = useConsoleRead("/audit?limit=100" + (trace ? "&trace=" + encodeURIComponent(trace) : ""), 5000);
    var health = useConsoleRead("/status", 5000);
    var audit = entries.data ? entries.data.audit : [];
    var status = health.data;
    function diagnostics(row) {
      var details = row.details || {};
      var fields = [details.skill, details.mode, details.scope, details.segment_id, details.tool || row.tool_name,
        details.call_id, details.body_sha256, details.reason, details.code];
      if (typeof details.ok === "boolean") fields.push(details.ok ? "\u6210\u529f" : "\u5931\u8d25");
      if (Array.isArray(details.outcomes)) fields.push(details.outcomes.filter(function (value) { return typeof value === "string"; }).join(", "));
      return fields.filter(function (value) { return typeof value === "string" && value; }).join(" \xb7 ");
    }
    return h("div", null,
      h(Notice, { text: entries.error || health.error, error: true }),
      h("div", { style: S.card },
        h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
          h("h3", { style: { margin: 0 } }, T.audit),
          h("div", { style: S.muted }, T.latency + ": P50 " + formatNumber(status && status.p50, " ms") + " \u00b7 P95 " + formatNumber(status && status.p95, " ms"))
        ),
        h("div", { style: merge(S.muted, { margin: "8px 0" }) }, T.noApprovals)
      ),
      h("div", { style: S.card },
        h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
          h("h3", { style: S.panelTitle }, trace ? "\u8bf7\u6c42 " + trace : T.audit),
          trace ? h(Button, { small: true, onClick: function () { filterTrace(""); } }, "\u5168\u90e8\u8bb0\u5f55") : null,
          h(Button, { small: true, onClick: entries.refresh }, T.refresh)
        ),
        audit.length ? h("table", { style: S.table },
          h("thead", null, h("tr", null, h("th", { style: S.th }, T.time), h("th", { style: S.th }, T.event), h("th", { style: S.th }, T.actor), h("th", { style: S.th }, T.decision))),
          h("tbody", null, audit.map(function (row) {
            return h("tr", { key: row.id },
              h("td", { style: S.td }, formatTime(row.ts)),
              h("td", { style: S.td }, row.event || "-",
                h("div", { style: S.muted }, diagnostics(row)),
                !trace && row.trace_id ? h(Button, { small: true, onClick: function () { filterTrace(row.trace_id); } }, row.trace_id) : null),
              h("td", { style: S.td }, row.actor || "-"),
              h("td", { style: S.td }, row.decision || "-")
            );
          }))
        ) : h("div", { style: S.muted }, T.none)
      )
    );
  }

  function ConsolePanel(props) {
    var ts = useState(null); var status = ts[0]; var setStatus = ts[1];
    var s = useState("config"); var tab = s[0]; var setTab = s[1];
    useEffect(function () {
      var alive = true;
      function refresh() {
        api("/status").then(function (data) { if (alive) setStatus(data); }).catch(function () {});
      }
      refresh();
      var timer = window.setInterval(refresh, 10000);
      return function () { alive = false; window.clearInterval(timer); };
    }, []);
    var tabs = [
      { id: "config", label: T.config },
      { id: "projects", label: T.projects },
      { id: "group-sessions", label: T.groupSessions },
      { id: "dm-sessions", label: T.dmSessions },
      { id: "users", label: T.users },
      { id: "skills", label: T.skills },
      { id: "approvals", label: T.audit }
    ];
    var ok = !!(status && (status.connected || status.status === "connected"));
    return h("div", { style: S.page, className: "bb-shell" },
      h("div", { style: S.head },
        h("div", null,
          h("h2", { style: S.title }, T.title),
          h("div", { style: S.sub }, "loopback \u00b7 127.0.0.1 \u00b7 \u4f01\u5fae\u9879\u76ee\u52a9\u7406\u63a7\u5236\u53f0")
        ),
        h("div", { className: "bb-status-pill", title: T.activeNow },
          h("span", { style: merge(S.dot, { background: ok ? "var(--dsw-alias-state-success-primary, #3fb950)" : "var(--dsw-alias-state-error-primary, #e5534b)" }) }),
          h("span", null, ok ? T.connected : T.disconnected),
          status ? h("span", { style: S.muted }, status.activeSessions === undefined ? "" : status.activeSessions + " \u4f1a\u8bdd") : null
        )
      ),
      h("div", { style: S.tabs }, tabs.map(function (item) {
        return h("button", { key: item.id, type: "button", className: "bb-tab", style: merge(S.tab, tab === item.id ? S.tabOn : {}), onClick: function () { setTab(item.id); } }, item.label);
      })),
      tab === "config" ? h(ConfigPanel) : null,
      tab === "projects" ? h(ProjectsPanel) : null,
      tab === "group-sessions" ? h(GroupSessionsPanel) : null,
      tab === "dm-sessions" ? h(DmSessionsPanel) : null,
      tab === "users" ? h(UsersPanel) : null,
      tab === "skills" ? h(SkillsPanel, { ctx: props.ctx }) : null,
      tab === "approvals" ? h(AuditPanel) : null
    );
  }

  function SettingsSection() {
    var s1 = useState(null); var status = s1[0]; var setStatus = s1[1];
    var s2 = useState(null); var config = s2[0]; var setConfig = s2[1];
    var s3 = useState(null); var error = s3[0]; var setError = s3[1];
    var s4 = useState({ botId: "", botSecret: "" }); var form = s4[0]; var setForm = s4[1];
    var s5 = useState(""); var notice = s5[0]; var setNotice = s5[1];

    function load() {
      Promise.all([api("/status"), api("/config")]).then(function (values) {
        setStatus(values[0]); setConfig(values[1].config);
        setForm({ botId: values[1].config.botId || "", botSecret: "" });
      }).catch(function (err) { setError(err.message); });
    }
    useEffect(load, []);

    function saveWecom() {
      setError(null); setNotice("");
      api("/config", { method: "POST", body: { botId: form.botId, botSecret: form.botSecret || undefined } }).then(function (data) {
        setConfig(data.config); setForm(function (old) { return merge(old, { botSecret: "" }); }); setNotice(T.saved);
      }).catch(function (err) { setError(err.message); });
    }

    return h("div", { style: merge(S.card, { margin: "8px 0" }) },
      h("h3", { style: { marginTop: 0 } }, T.settingsTitle),
      h("div", { style: S.muted }, T.settingsHint),
      h(Notice, { text: error, error: true }),
      h(Notice, { text: notice }),
      status ? h("div", { style: merge(S.row, { marginTop: "10px" }) },
        h("span", { style: merge(S.dot, { background: status.connected ? "#42d477" : "#e25d5d" }) }),
        h("span", null, status.connected ? T.connected : T.disconnected),
        h("span", { style: S.muted }, T.concurrency + ": " + ((config && config.maxConcurrency) || "-"))
      ) : null,
      h("div", { style: merge(S.grid, { marginTop: "12px" }) },
        h(Field, { label: T.botId, value: form.botId, onChange: function (v) { setForm(merge(form, { botId: v })); } }),
        h(Field, { label: T.botSecret + (config && config.botSecretConfigured ? " \u00B7 " + T.secretSet : ""), type: "password", value: form.botSecret, onChange: function (v) { setForm(merge(form, { botSecret: v })); } })
      ),
      h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "10px" }) },
        h(Button, { kind: "primary", onClick: saveWecom }, T.save)
      )
    );
  }
  function SidebarEntry(props) {
    var size = (props && props.size) || 16;
    return h("span", { title: "BlueBot", style: { display: "inline-flex", width: size, height: size, alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: size * 0.7, color: "currentColor" } }, "B");
  }

  var inject = ["slots"];
  function apply(ctx) {
    ctx.slots.inject("sidebar.panellist", function () {
      return ctx.slots.register(
        { name: "sidebar.panellist", id: "dsh-bluebot", order: 18, label: "BlueBot \u63a7\u5236\u53f0" },
        function (slotProps) { return h(SidebarEntry, slotProps); }
      );
    }, "bluebot-sidebar");

    ctx.slots.inject("main", function () {
      return ctx.slots.register(
        { name: "main", key: "dsh-bluebot", order: 18 },
        function (slotProps) { return h(ConsolePanel, { ctx: ctx }); }
      );
    }, "bluebot-main");

    ctx.slots.inject("settings.section", function () {
      return ctx.slots.register(
        { name: "settings.section", id: "dsh-bluebot", order: 18, label: "BlueBot" },
        function () { return h(SettingsSection); }
      );
    }, "bluebot-settings");
  }



  function allCatalogModels(catalog) {
    var list = [];
    ((catalog && catalog.providers) || []).forEach(function (provider) {
      (provider.models || []).forEach(function (model) {
        list.push({ provider: provider.id, id: model.id, name: model.name || model.id, reasoningEfforts: model.reasoningEfforts || [] });
      });
    });
    return list;
  }

  function dmTitle(session) {
    if (!session) return "";
    return session.title || session.displayName || session.userid || session.sessionKey || "";
  }

  function UsersPanel() {
    var s1 = useState([]); var users = s1[0]; var setUsers = s1[1];
    var s2 = useState(null); var selectedId = s2[0]; var setSelectedId = s2[1];
    var s3 = useState(null); var form = s3[0]; var setForm = s3[1];
    var s4 = useState(""); var newUserid = s4[0]; var setNewUserid = s4[1];
    var s5 = useState(""); var notice = s5[0]; var setNotice = s5[1];
    var s6 = useState(null); var error = s6[0]; var setError = s6[1];
    var s7 = useState(""); var keyword = s7[0]; var setKeyword = s7[1];

    function load() {
      setError(null);
      api("/users").then(function (data) {
        var list = data.users || [];
        setUsers(list);
        var current = selectedId ? list.filter(function (item) { return item.userid === selectedId; })[0] : null;
        if (current) select(current);
      }).catch(function (err) { setError(err.message); });
    }

    useEffect(load, []);

    function select(user) {
      setSelectedId(user.userid);
      setForm({
        name: user.name || "",
        aliases: (user.aliases || []).join(", "),
        role: user.role || "",
        note: user.note || ""
      });
    }

    function createUser() {
      var userid = newUserid.trim();
      if (!userid) return;
      setError(null);
      api("/users", { method: "POST", body: { userid: userid, name: "" } }).then(function (data) {
        setNewUserid(""); setNotice(T.saved); setSelectedId(userid); setForm({ name: "", aliases: "", role: "", note: "" }); load();
        return data;
      }).catch(function (err) { setError(err.message); });
    }

    function save() {
      if (!selectedId) return;
      setError(null); setNotice("");
      var aliases = form.aliases.split(/[,;\uff0c\uff1b\s]+/u).map(function (item) { return item.trim(); }).filter(Boolean);
      api("/users/" + encodeURIComponent(selectedId), { method: "PATCH", body: { name: form.name, aliases: aliases, role: form.role, note: form.note } }).then(function () {
        setNotice(T.saved); load();
      }).catch(function (err) { setError(err.message); });
    }

    function removeUser() {
      if (!selectedId || !window.confirm("\u786e\u5b9a\u5220\u9664\u8be5\u7528\u6237\uff1f\u5220\u9664\u540e\u53ea\u5f71\u54cd\u540d\u79f0\u6620\u5c04\uff0c\u4e0d\u4f1a\u5220\u9664\u4f1a\u8bdd\u4e0e\u9879\u76ee\u6210\u5458\u5173\u7cfb\u3002")) return;
      setError(null);
      api("/users/" + encodeURIComponent(selectedId), { method: "DELETE" }).then(function () {
        setSelectedId(null); setForm(null); setNotice("\u5df2\u5220\u9664"); load();
      }).catch(function (err) { setError(err.message); });
    }

    var filtered = users.filter(function (user) {
      if (!keyword.trim()) return true;
      var text = keyword.trim().toLowerCase();
      return user.userid.toLowerCase().indexOf(text) >= 0
        || (user.name || "").toLowerCase().indexOf(text) >= 0
        || (user.aliases || []).some(function (alias) { return alias.toLowerCase().indexOf(text) >= 0; });
    });
    var selected = selectedId ? users.filter(function (item) { return item.userid === selectedId; })[0] : null;
    var unnamed = users.filter(function (user) { return !user.name; }).length;

    return h("div", { style: S.split },
      h("div", { style: S.splitCol },
        h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
          h("h3", { style: { margin: 0 } }, T.users),
          h(Button, { small: true, onClick: load }, T.refresh)
        ),
        h("div", { style: merge(S.card, { padding: "10px" }) },
          h(Field, { label: T.userid, value: newUserid, placeholder: "userid", onChange: setNewUserid }),
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "8px" }) }, h(Button, { small: true, kind: "primary", onClick: createUser }, "+ " + T.addUser)),
          h("div", { style: { marginTop: "10px" } },
            h(Field, { label: T.search, value: keyword, placeholder: T.searchUsers, onChange: setKeyword })
          )
        ),
        unnamed ? h("div", { style: merge(S.muted, { marginBottom: "8px" }) }, T.unnamedUsers + ": " + unnamed) : null,
        filtered.length ? filtered.map(function (user) {
          return h("div", {
            key: user.userid,
            className: "bb-list-card",
            style: merge(S.card, S.clickable, selectedId === user.userid ? { borderColor: "var(--dsw-alias-border-selected, #4d6bfe)" } : {}),
            onClick: function () { select(user); }
          },
            h("div", { style: S.itemTitle }, user.name || T.unnamed),
            h("div", { style: S.muted }, user.userid),
            h("div", { style: S.pillRow },
              h("span", { className: "bb-pill" }, user.source || "manual"),
              user.role ? h("span", { className: "bb-pill" }, user.role) : null,
              (user.aliases || []).length ? h("span", { className: "bb-pill" }, user.aliases.join(" / ")) : null
            )
          );
        }) : h("div", { style: S.muted }, T.none)
      ),
      h("div", { style: S.splitCol },
        h(Notice, { text: error, error: true }),
        h(Notice, { text: notice }),
        selected && form ? h("div", { style: S.card },
          h("div", { style: merge(S.row, { justifyContent: "space-between", alignItems: "flex-start" }) },
            h("h3", { style: S.panelTitle }, selected.name || T.unnamed),
            h(Button, { small: true, kind: "danger", onClick: removeUser }, T.delete)
          ),
          h("div", { style: merge(S.muted, { marginTop: "6px", wordBreak: "break-all" }) }, "userid: " + selected.userid),
          h("div", { style: merge(S.grid, { marginTop: "12px" }) },
            h(Field, { label: T.displayName, value: form.name, onChange: function (v) { setForm(merge(form, { name: v })); } }),
            h(Field, { label: T.aliases, value: form.aliases, placeholder: "\u82f1\u6587\u540d / \u7b80\u79f0", onChange: function (v) { setForm(merge(form, { aliases: v })); } }),
            h(Field, { label: T.role, value: form.role, onChange: function (v) { setForm(merge(form, { role: v })); } })
          ),
          h("div", { style: { marginTop: "10px" } },
            h(Field, { label: T.note, value: form.note, multiline: true, rows: 3, onChange: function (v) { setForm(merge(form, { note: v })); } })
          ),
          h("div", { style: S.divider }),
          h("div", { style: S.muted }, T.usersHint),
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "12px" }) },
            h(Button, { kind: "primary", onClick: save }, T.save)
          )
        ) : h("div", { style: S.card }, h("div", { style: S.muted }, T.selectUser))
      )
    );
  }

  function DmSessionsPanel() {
    var s1 = useState([]); var sessions = s1[0]; var setSessions = s1[1];
    var s2 = useState([]); var projects = s2[0]; var setProjects = s2[1];
    var s3 = useState({ providers: [], defaultModel: null }); var catalog = s3[0]; var setCatalog = s3[1];
    var s4 = useState(null); var selectedKey = s4[0]; var setSelectedKey = s4[1];
    var s5 = useState(null); var form = s5[0]; var setForm = s5[1];
    var s6 = useState(""); var newUserid = s6[0]; var setNewUserid = s6[1];
    var s7 = useState({ title: "", dueAt: "" }); var todoForm = s7[0]; var setTodoForm = s7[1];
    var s8 = useState(""); var notice = s8[0]; var setNotice = s8[1];
    var s9 = useState(null); var error = s9[0]; var setError = s9[1];
    var s10 = useState(""); var memoryContent = s10[0]; var setMemoryContent = s10[1];
    var s11 = useState(""); var memoryPath = s11[0]; var setMemoryPath = s11[1];
    var s12 = useState(false); var memoryLoading = s12[0]; var setMemoryLoading = s12[1];
    var s13 = useState(false); var memorySaving = s13[0]; var setMemorySaving = s13[1];
    var s14 = useState(null); var memoryError = s14[0]; var setMemoryError = s14[1];

    function load() {
      setError(null);
      Promise.all([api("/dm-sessions"), api("/projects"), api("/models")]).then(function (values) {
        var list = values[0].sessions || [];
        setSessions(list); setProjects(values[1].projects || []); setCatalog(values[2] || {});
        var current = selectedKey ? list.filter(function (item) { return item.sessionKey === selectedKey; })[0] : null;
        if (current) selectSession(current);
        else if (!selectedKey && list.length) selectSession(list[0]);
      }).catch(function (err) { setError(err.message); });
    }

    useEffect(load, []);

    useEffect(function () {
      if (!selectedKey) {
        setMemoryContent(""); setMemoryPath(""); setMemoryError(null);
        return;
      }
      setMemoryLoading(true); setMemoryError(null);
      api("/dm-sessions/" + encodeURIComponent(selectedKey) + "/memory").then(function (data) {
        setMemoryContent(data.content || "");
        setMemoryPath(data.memoryPath || "");
      }).catch(function (err) {
        setMemoryError(err.message);
        setMemoryContent(""); setMemoryPath("");
      }).then(function () { setMemoryLoading(false); });
    }, [selectedKey]);

    function selectSession(session) {
      setSelectedKey(session.sessionKey);
      setForm({
        displayName: session.displayName || "",
        title: session.title || "",
        modelProvider: session.modelProvider || "",
        modelId: session.modelId || "",
        reasoningEffort: session.reasoningEffort || "",
        boundProjectIds: session.boundProjectIds || []
      });
    }

    function createPreset() {
      var userid = newUserid.trim();
      if (!userid) return;
      var sessionKey = "u:" + userid;
      var existing = sessions.filter(function (item) { return item.sessionKey === sessionKey; })[0];
      if (existing) selectSession(existing);
      else {
        var preset = { sessionKey: sessionKey, userid: userid, displayName: "", title: "", sessionId: "", modelProvider: null, modelId: null, reasoningEffort: null, boundProjectIds: [], openTodoCount: 0, todos: [] };
        setSessions([preset].concat(sessions));
        selectSession(preset);
      }
      setNewUserid("");
    }

    function save() {
      if (!selectedKey) return;
      setError(null); setNotice("");
      api("/dm-sessions/" + encodeURIComponent(selectedKey), { method: "PATCH", body: form }).then(function (data) {
        setNotice(T.saved); load();
      }).catch(function (err) { setError(err.message); });
    }

    function resetSession() {
      if (!selectedKey || !window.confirm("\u786e\u5b9a\u4e3a\u8be5\u540c\u4e8b\u5f00\u542f\u65b0\u4f1a\u8bdd\uff1f\u65e7\u4f1a\u8bdd\u4f1a\u8bdd\u5386\u53f2\u4fdd\u7559\u3002")) return;
      setError(null);
      api("/dm-sessions/" + encodeURIComponent(selectedKey) + "/new", { method: "POST", body: {} }).then(function (data) {
        setNotice("\u65b0\u4f1a\u8bdd: " + data.sessionId); load();
      }).catch(function (err) { setError(err.message); });
    }

    function deleteSession() {
      if (!selectedKey || !window.confirm("\u5220\u9664\u5bf9\u8bdd\u540e\u8be5\u540c\u4e8b\u7684\u540e\u7aef\u957f\u671f\u8bb0\u5fc6\u4f1a\u4fdd\u7559\uff0c\u4ec5\u6e05\u7a7a\u72ec\u7acb\u4f1a\u8bdd\u7ed1\u5b9a\u3002\u786e\u5b9a\u5220\u9664\u5bf9\u8bdd\uff1f")) return;
      setError(null);
      api("/dm-sessions/" + encodeURIComponent(selectedKey), { method: "DELETE" }).then(function () {
        setSelectedKey(null); setForm(null); setNotice("\u5bf9\u8bdd\u5df2\u5220\u9664\uff0c\u540e\u7aef\u8bb0\u5fc6\u5df2\u4fdd\u7559");
        return api("/dm-sessions").then(function (data) { setSessions(data.sessions || []); });
      }).catch(function (err) { setError(err.message); });
    }

    function saveMemory() {
      if (!selectedKey) return;
      setMemorySaving(true); setMemoryError(null); setNotice("");
      api("/dm-sessions/" + encodeURIComponent(selectedKey) + "/memory", { method: "PUT", body: { content: memoryContent } }).then(function (data) {
        setMemoryContent(data.content === undefined ? memoryContent : data.content);
        setMemoryPath(data.memoryPath || memoryPath);
        setNotice(T.saved);
      }).catch(function (err) { setMemoryError(err.message); }).then(function () { setMemorySaving(false); });
    }

    function addTodo() {
      if (!selectedKey || !todoForm.title.trim()) return;
      api("/todos", { method: "POST", body: {
        title: todoForm.title, assigneeUserid: selected.userid, dueAt: todoForm.dueAt || undefined,
        source: "dm-session", status: "open"
      } }).then(function () { setTodoForm({ title: "", dueAt: "" }); setNotice(T.saved); load(); }).catch(function (err) { setError(err.message); });
    }

    function completeTodo(todo) {
      api("/todos/" + todo.id, { method: "PATCH", body: { status: "done" } }).then(load).catch(function (err) { setError(err.message); });
    }

    var selected = selectedKey ? sessions.filter(function (item) { return item.sessionKey === selectedKey; })[0] : null;
    var models = allCatalogModels(catalog);
    var currentModel = form ? models.filter(function (item) { return item.provider === form.modelProvider && item.id === form.modelId; })[0] : null;
    var effortsRaw = currentModel ? currentModel.reasoningEfforts : [];
    var efforts = Array.isArray(effortsRaw) ? effortsRaw : Object.keys(effortsRaw || {});

    return h("div", { style: S.split },
      h("div", { style: S.splitCol },
        h("div", { style: merge(S.row, { justifyContent: "space-between", marginBottom: "10px" }) },
          h("h3", { style: { margin: 0 } }, T.dmSessions),
          h(Button, { small: true, onClick: load }, T.refresh)
        ),
        h("div", { style: merge(S.card, { padding: "10px" }) },
          h(Field, { label: T.userid, value: newUserid, placeholder: "userid", onChange: setNewUserid }),
          h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "8px" }) }, h(Button, { small: true, kind: "primary", onClick: createPreset }, "+ " + T.addDm))
        ),
        sessions.length ? sessions.map(function (session) {
          return h("div", {
            key: session.sessionKey,
            className: "bb-list-card",
            style: merge(S.card, S.clickable, selectedKey === session.sessionKey ? { borderColor: "var(--dsw-alias-border-selected, #4d6bfe)" } : {}),
            onClick: function () { selectSession(session); }
          },
            h("div", { style: S.itemTitle }, dmTitle(session)),
            h("div", { style: S.muted }, T.userid + ": " + session.userid),
            h("div", { style: S.muted }, "session: " + (session.sessionId || "-")),
            h("div", { style: S.muted }, T.workspace + ": " + (session.workspaceTitle || T.publicWorkspace)),
            h("div", { style: S.muted }, (session.modelProvider ? session.modelProvider + " / " + session.modelId : T.followDefault) + " \u00b7 " + T.open + ": " + (session.openTodoCount || 0)),
            h("div", { style: merge(S.muted, { marginTop: "4px" }) }, T.recentActive + ": " + formatTime(session.lastActiveAt))
          );
        }) : h("div", { style: S.muted }, T.none)
      ),
      h("div", { style: S.splitCol },
        h(Notice, { text: error, error: true }),
        h(Notice, { text: notice }),
        selected && form ? h("div", null,
          h("div", { style: S.card },
            h("div", { style: merge(S.row, { justifyContent: "space-between", alignItems: "flex-start" }) },
              h("h3", { style: S.panelTitle }, dmTitle(selected)),
              h("div", { style: S.row },
                h(Button, { small: true, kind: "danger", onClick: resetSession }, T.newSession),
                h(Button, { small: true, kind: "danger", onClick: deleteSession }, T.deleteDm)
              )
            ),
            h("div", { style: merge(S.muted, { marginTop: "6px", wordBreak: "break-all" }) }, T.userid + ": " + selected.userid),
            h("div", { style: merge(S.muted, { marginTop: "6px" }) }, T.workspace + ": " + (selected.workspaceTitle || T.publicWorkspace) + " \u00b7 " + T.dmWorkspaceHint),
            h("div", { style: merge(S.grid, { marginTop: "12px" }) },
              h(Field, { label: T.dmTitle, value: form.title, onChange: function (v) { setForm(merge(form, { title: v })); } }),
              h(Field, { label: T.displayName, value: form.displayName, onChange: function (v) { setForm(merge(form, { displayName: v })); } }),
              h("label", { style: S.label }, h("span", null, T.selectModel), h("select", { value: form.modelProvider && form.modelId ? form.modelProvider + "|" + form.modelId : "", style: S.input, onChange: function (e) {
                var value = e.target.value; var parts = value ? value.split("|") : [];
                setForm(merge(form, { modelProvider: parts[0] || "", modelId: parts[1] || "", reasoningEffort: "" }));
              } }, h("option", { value: "" }, T.followDefault), models.map(function (item) { return h("option", { key: item.provider + "|" + item.id, value: item.provider + "|" + item.id }, item.provider + " / " + item.name); }))),
              h("label", { style: S.label }, h("span", null, T.reasoningEffort), h("select", { value: form.reasoningEffort, style: S.input, onChange: function (e) { setForm(merge(form, { reasoningEffort: e.target.value })); } }, h("option", { value: "" }, "-"), efforts.map(function (item) { return h("option", { key: item, value: item }, item); })))
            ),
            h("div", { style: { marginTop: "12px" } },
              h("div", { style: S.label }, T.boundProjects),
              (projects || []).map(function (project) {
                var checked = (form.boundProjectIds || []).indexOf(project.project_id) >= 0;
                return h(Check, { key: project.project_id, checked: checked, onChange: function (on) {
                  var next = (form.boundProjectIds || []).filter(function (id) { return id !== project.project_id; });
                  if (on) next.push(project.project_id);
                  setForm(merge(form, { boundProjectIds: next }));
                } }, project.name + " (" + project.project_id + ")");
              })
            ),
            h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "12px" }) }, h(Button, { kind: "primary", onClick: save }, T.save))
          ),
          h("div", { style: S.card },
            h("h3", { style: { marginTop: 0 } }, T.todo),
            ((selected.todos || [])).length ? selected.todos.map(function (todo) {
              return h("div", { key: todo.id, style: S.item }, h("div", null, h("div", { style: S.itemTitle }, todo.title), h("div", { style: S.muted }, (todo.due_at || "-") + " \u00b7 " + todo.status)), todo.status !== "done" ? h(Button, { small: true, kind: "ok", onClick: function () { completeTodo(todo); } }, T.complete) : null);
            }) : h("div", { style: S.muted }, T.none),
            h("div", { style: merge(S.grid, { marginTop: "10px" }) },
              h(Field, { label: T.todoTitle, value: todoForm.title, onChange: function (v) { setTodoForm(merge(todoForm, { title: v })); } }),
              h(Field, { label: T.dueAt, type: "date", value: todoForm.dueAt, onChange: function (v) { setTodoForm(merge(todoForm, { dueAt: v })); } })
            ),
            h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "8px" }) }, h(Button, { small: true, kind: "primary", onClick: addTodo }, "+ " + T.add))
          ),
          h("div", { style: S.card, className: "bb-list-card" },
            h("div", { style: merge(S.row, { justifyContent: "space-between" }) },
              h("h3", { style: { margin: 0 } }, T.memoryTitle),
              memoryPath ? h("span", { className: "bb-pill" }, memoryPath) : null
            ),
            h("div", { style: merge(S.muted, { margin: "7px 0 9px" }) }, T.memoryHint),
            memoryError ? h("div", { style: S.err }, memoryError) : null,
            memoryLoading ? h(Loading, { text: T.loading }) : null,
            h("textarea", { value: memoryContent, disabled: !selected || memoryLoading, onChange: function (e) { setMemoryContent(e.target.value); }, className: "bb-textarea", style: merge(S.textarea, { minHeight: "220px" }) }),
            h("div", { style: merge(S.row, { justifyContent: "flex-end", marginTop: "8px" }) },
              h(Button, { small: true, kind: "primary", disabled: memorySaving || memoryLoading, onClick: saveMemory }, memorySaving ? T.saving : T.saveMemory)
            )
          )
        ) : h("div", { style: S.card }, h("div", { style: S.muted }, "\u9009\u62e9\u6216\u65b0\u589e\u4e00\u4f4d\u79c1\u804a\u540c\u4e8b"))
      )
    );
  }


  return { name: "dsh-bluebot", inject: inject, apply: apply };
}});
