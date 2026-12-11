/**
 * dsh-quick-config - browser half.
 *
 * This file is pure ASCII on purpose: the shell concatenates every plugin
 * client into one script, where a stray non-UTF-8 byte breaks the bundle.
 * Every UI string is therefore \u-escaped.
 *
 * Surfaces:
 *   sidebar.panellist  order 16, label "quick config"
 *   main               key "dsh-quick-config"
 *   settings.section   order 16
 */
window.__ModuleLoader__.load({ id: "dsh-quick-config", factory: function (require) {
  var React = require("react");
  var h = React.createElement;
  var useState = React.useState;
  var useEffect = React.useEffect;
  var API = "/dsh-quick-config/api";

  var T = {
    appTitle: "\u5feb\u901f\u914d\u7f6e",
    sidebarLabel: "\u5feb\u901f\u914d\u7f6e",
    settingsLabel: "\u5feb\u901f\u914d\u7f6e",
    subtitle: "\u8bfb\u53d6 quick-model-preset.txt\uff0c\u62c9\u53d6\u7f51\u5173\u6a21\u578b\u5e76\u5199\u5165 DSH \u5b98\u65b9\u914d\u7f6e",
    statusTitle: "\u5f53\u524d\u72b6\u6001",
    presetLabel: "\u9884\u8bbe\u6e90",
    presetMissing: "\u672a\u627e\u5230 quick-model-preset.txt",
    keyConfigured: "\u5df2\u914d\u7f6e",
    keyMissing: "\u672a\u914d\u7f6e",
    defaultModelLabel: "\u9ed8\u8ba4\u6a21\u578b",
    providersLabel: "\u5df2\u914d\u7f6e Provider",
    noProviders: "\u5c1a\u672a\u914d\u7f6e\u4efb\u4f55 Provider",
    formTitle: "\u586b\u5199\u5bc6\u94a5",
    apiKeyLabel: "API Key",
    apiKeyPlaceholder: "\u7c98\u8d34\u7f51\u5173 API Key",
    claudeKeyLabel: "Claude API Key\uff08\u53ef\u9009\uff09",
    claudeKeyHint: "\u7559\u7a7a\u5219\u8df3\u8fc7 Anthropic \u534f\u8bae\u6a21\u578b",
    dryRunLabel: "\u4ec5\u68c0\u9a8c\u4e0d\u5199\u5165",
    applyButton: "\u62c9\u53d6\u5e76\u4fdd\u5b58",
    applyRestartButton: "\u4fdd\u5b58\u5e76\u91cd\u542f\u751f\u6548",
    restartHint: "\u4fdd\u5b58\u540e\u9700\u91cd\u542f DSH \u624d\u4f1a\u751f\u6548",
    loading: "\u5904\u7406\u4e2d\u2026",
    refresh: "\u5237\u65b0",
    resultTitle: "\u62c9\u53d6\u7ed3\u679c",
    modelCount: "\u6a21\u578b",
    contextLabel: "\u4e0a\u4e0b\u6587",
    savedNotice: "\u5df2\u5199\u5165\u914d\u7f6e",
    previewNotice: "\u4ec5\u68c0\u9a8c\uff0c\u672a\u5199\u5165\u4efb\u4f55\u6587\u4ef6",
    restarting: "\u5df2\u63d0\u4ea4\u91cd\u542f\uff0c\u9875\u9762\u7a0d\u540e\u81ea\u52a8\u5237\u65b0\u2026",
    needKey: "\u8bf7\u5148\u586b\u5199 API Key",
    noModels: "\u6682\u65e0\u6a21\u578b",
    unknown: "\u672a\u77e5",
    errorPrefix: "\u5931\u8d25\uff1a"
  };

  var S = {
    page: { padding: "18px 22px 40px", color: "var(--sp-text,#e8e8e8)", fontFamily: "inherit", flex: "1 1 auto", minHeight: 0, height: "100%", overflowY: "auto", overflowX: "hidden", boxSizing: "border-box" },
    card: { border: "1px solid var(--sp-border,#333)", borderRadius: "10px", padding: "14px 16px", background: "var(--sp-panel,#1b1b1b)" },
    title: { fontSize: "17px", fontWeight: 600, margin: "0 0 6px" },
    h3: { fontSize: "14px", fontWeight: 600, margin: "0 0 10px" },
    muted: { color: "var(--sp-muted,#9a9a9a)", fontSize: "12px", lineHeight: 1.6 },
    row: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" },
    col: { display: "flex", flexDirection: "column", gap: "10px" },
    grid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" },
    label: { display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px", color: "var(--sp-muted,#9a9a9a)" },
    input: { padding: "7px 9px", borderRadius: "7px", border: "1px solid var(--sp-border,#3a3a3a)", background: "var(--sp-input,#141414)", color: "inherit", fontSize: "13px", outline: "none" },
    button: { padding: "7px 13px", borderRadius: "7px", border: "1px solid var(--sp-border,#3a3a3a)", background: "var(--sp-panel,#242424)", color: "inherit", fontSize: "13px", cursor: "pointer" },
    primary: { background: "#2f6feb", borderColor: "#2f6feb", color: "#fff" },
    ok: { background: "#1f7a44", borderColor: "#1f7a44", color: "#fff" },
    dot: { width: "8px", height: "8px", borderRadius: "50%", display: "inline-block" },
    mono: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "12px" },
    table: { width: "100%", borderCollapse: "collapse", fontSize: "12px" },
    th: { textAlign: "left", padding: "5px 6px", color: "var(--sp-muted,#9a9a9a)", fontWeight: 500, borderBottom: "1px solid var(--sp-border,#333)" },
    td: { padding: "5px 6px", borderBottom: "1px solid var(--sp-border,#2a2a2a)" },
  };

  function merge() {
    var out = {};
    for (var i = 0; i < arguments.length; i += 1) {
      var src = arguments[i];
      if (!src) continue;
      for (var key in src) if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = src[key];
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
          var message = (data.error && data.error.message) || ("HTTP " + response.status);
          var error = new Error(message);
          error.data = data;
          throw error;
        }
        return data;
      });
    });
  }

  function formatCapacity(value) {
    if (typeof value !== "number" || !isFinite(value) || value <= 0) return "-";
    if (value >= 1000000) return (value / 1000000).toFixed(value % 1000000 === 0 ? 0 : 1) + "M";
    if (value >= 1000) return Math.round(value / 1000) + "K";
    return String(value);
  }

  function Field(props) {
    var inputProps = {
      value: props.value === undefined || props.value === null ? "" : props.value,
      placeholder: props.placeholder || "",
      disabled: props.disabled,
      onChange: function (event) { props.onChange(event.target.value); },
      style: merge(S.input, { width: "100%", boxSizing: "border-box" })
    };
    var control = h("input", merge(inputProps, { type: props.type || "text", autoComplete: "off", spellCheck: false }));
    return h("label", { style: merge(S.label, props.style || {}) }, h("span", null, props.label), control);
  }

  function Button(props) {
    var style = merge(S.button, props.kind === "primary" ? S.primary : {}, props.kind === "ok" ? S.ok : {}, { opacity: props.disabled ? 0.6 : 1 });
    return h("button", { type: "button", disabled: props.disabled, style: style, onClick: props.onClick }, props.children);
  }

  function Notice(props) {
    if (!props.text) return null;
    var color = props.error ? "#e25d5d" : "#42d477";
    return h("div", { style: { marginTop: "10px", fontSize: "12px", color: color } }, props.text);
  }

  function StatusBlock(props) {
    var status = props.status;
    if (!status) return h("div", { style: S.muted }, T.loading);
    var providers = status.providers || [];
    var defaultModel = status.defaultModel;
    return h("div", { style: S.col },
      h("div", { style: S.row },
        h("span", { style: merge(S.dot, { background: status.keyConfigured ? "#42d477" : "#e25d5d" }) }),
        h("span", { style: S.muted }, T.apiKeyLabel + ": " + (status.keyConfigured ? T.keyConfigured : T.keyMissing)),
        status.claudeKeyConfigured ? h("span", { style: merge(S.dot, { background: "#42d477" }) }) : null,
        status.claudeKeyConfigured ? h("span", { style: S.muted }, "Claude: " + T.keyConfigured) : null
      ),
      h("div", { style: S.row },
        h("span", { style: S.muted }, T.presetLabel + ": "),
        h("span", { style: S.mono }, status.presetExists ? status.presetSource : T.presetMissing)
      ),
      h("div", { style: S.row },
        h("span", { style: S.muted }, T.defaultModelLabel + ": "),
        h("span", { style: S.mono }, defaultModel && defaultModel.model ? defaultModel.provider + " / " + defaultModel.model : T.unknown)
      ),
      providers.length === 0
        ? h("div", { style: S.muted }, T.noProviders)
        : h("div", { style: S.col },
            h("span", { style: S.muted }, T.providersLabel),
            h("table", { style: S.table },
              h("thead", null, h("tr", null,
                h("th", { style: S.th }, "Provider"),
                h("th", { style: S.th }, "api"),
                h("th", { style: S.th }, T.modelCount)
              )),
              h("tbody", null, providers.map(function (provider) {
                return h("tr", { key: provider.id },
                  h("td", { style: S.td }, provider.displayName || provider.id),
                  h("td", { style: merge(S.td, S.mono) }, provider.api || "-"),
                  h("td", { style: S.td }, String(provider.modelCount || 0))
                );
              }))
            )
          )
    );
  }

  function ModelPreview(props) {
    var result = props.result;
    if (!result) return null;
    return h("div", { style: merge(S.card, { marginTop: "12px" }) },
      h("div", { style: S.h3 }, T.resultTitle),
      h("div", { style: S.muted }, result.dryRun ? T.previewNotice : T.savedNotice),
      (result.providers || []).map(function (provider) {
        return h("div", { key: provider.id, style: { marginTop: "10px" } },
          h("div", { style: merge(S.mono, { marginBottom: "4px" }) }, provider.id + "  [" + provider.api + "]"),
          provider.models && provider.models.length
            ? h("table", { style: S.table },
                h("thead", null, h("tr", null,
                  h("th", { style: S.th }, "Model"),
                  h("th", { style: S.th }, T.contextLabel)
                )),
                h("tbody", null, provider.models.map(function (model) {
                  return h("tr", { key: model.id },
                    h("td", { style: S.td }, model.name || model.id),
                    h("td", { style: merge(S.td, S.mono) }, formatCapacity(model.contextWindow))
                  );
                }))
              )
            : h("div", { style: S.muted }, T.noModels)
        );
      })
    );
  }

  function QuickConfigPanel(props) {
    var compact = props && props.compact;
    var statusState = useState(null);
    var status = statusState[0];
    var setStatus = statusState[1];
    var formState = useState({ apiKey: "", claudeApiKey: "", dryRun: false });
    var form = formState[0];
    var setForm = formState[1];
    var busyState = useState(false);
    var busy = busyState[0];
    var setBusy = busyState[1];
    var errorState = useState("");
    var error = errorState[0];
    var setError = errorState[1];
    var noticeState = useState("");
    var notice = noticeState[0];
    var setNotice = noticeState[1];
    var resultState = useState(null);
    var result = resultState[0];
    var setResult = resultState[1];

    function load() {
      return api("/status").then(function (data) {
        setStatus(data);
        return data;
      }).catch(function (err) {
        setError(err.message);
      });
    }

    useEffect(function () { load(); }, []);

    function submit(restart) {
      setError("");
      setNotice("");
      if (!form.apiKey) {
        setError(T.needKey);
        return;
      }
      setBusy(true);
      api("/apply", {
        method: "POST",
        body: {
          apiKey: form.apiKey,
          claudeApiKey: form.claudeApiKey || undefined,
          dryRun: !!form.dryRun,
          restart: !!restart
        }
      }).then(function (data) {
        setResult(data);
        setForm(function (old) { return merge(old, { apiKey: "", claudeApiKey: "" }); });
        setNotice(data.dryRun ? T.previewNotice : (data.restarting ? T.restarting : T.savedNotice));
        load();
        if (data.restarting) {
          var attempts = 0;
          var timer = setInterval(function () {
            attempts += 1;
            api("/status").then(function (next) {
              setStatus(next);
              setNotice("");
              clearInterval(timer);
            }).catch(function () {
              if (attempts > 40) clearInterval(timer);
            });
          }, 1500);
        }
      }).catch(function (err) {
        setError((err.data && err.data.error && err.data.error.code ? err.data.error.code + " " : "") + err.message);
      }).then(function () {
        setBusy(false);
      });
    }

    return h("div", { style: compact ? { padding: "12px 0" } : S.page },
      h("div", { style: { maxWidth: "980px" } },
      h("div", { style: S.row, justifyContent: "space-between" },
        h("div", null,
          h("div", { style: S.title }, T.appTitle),
          h("div", { style: S.muted }, T.subtitle)
        ),
        h(Button, { onClick: function () { load(); }, disabled: busy }, T.refresh)
      ),
      h("div", { style: merge(S.card, { marginTop: "12px" }) },
        h("div", { style: S.h3 }, T.statusTitle),
        h(StatusBlock, { status: status })
      ),
      h("div", { style: merge(S.card, { marginTop: "12px" }) },
        h("div", { style: S.h3 }, T.formTitle),
        h("div", { style: S.grid },
          h(Field, {
            label: T.apiKeyLabel + (status && status.keyConfigured ? " (" + T.keyConfigured + ")" : ""),
            type: "password",
            placeholder: T.apiKeyPlaceholder,
            value: form.apiKey,
            onChange: function (value) { setForm(merge(form, { apiKey: value })); }
          }),
          h(Field, {
            label: T.claudeKeyLabel,
            type: "password",
            placeholder: T.claudeKeyHint,
            value: form.claudeApiKey,
            onChange: function (value) { setForm(merge(form, { claudeApiKey: value })); }
          })
        ),
        h("label", { style: merge(S.row, { marginTop: "10px", fontSize: "12px", color: "var(--sp-muted,#9a9a9a)", cursor: "pointer" }) },
          h("input", { type: "checkbox", checked: !!form.dryRun, onChange: function (event) { setForm(merge(form, { dryRun: event.target.checked })); } }),
          h("span", null, T.dryRunLabel)
        ),
        h("div", { style: merge(S.row, { marginTop: "12px", justifyContent: "flex-end" }) },
          h(Button, { onClick: function () { submit(false); }, disabled: busy }, busy ? T.loading : T.applyButton),
          h(Button, { kind: "ok", onClick: function () { submit(true); }, disabled: busy }, busy ? T.loading : T.applyRestartButton)
        ),
        h("div", { style: merge(S.muted, { marginTop: "6px", textAlign: "right" }) }, T.restartHint),
        h(Notice, { text: error, error: true }),
        h(Notice, { text: notice })
      ),
      h(ModelPreview, { result: result })
      )
    );
  }

  function SidebarEntry(props) {
    var size = (props && props.size) || 16;
    return h("span", {
      title: T.sidebarLabel,
      style: { display: "inline-flex", width: size, height: size, alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: size * 0.72, color: "currentColor" }
    }, "Q");
  }

  var inject = ["slots"];

  function apply(ctx) {
    ctx.slots.inject("sidebar.panellist", function () {
      return ctx.slots.register(
        { name: "sidebar.panellist", id: "dsh-quick-config", order: 16, label: T.sidebarLabel },
        function (slotProps) { return h(SidebarEntry, slotProps); }
      );
    }, "quick-config-sidebar");

    ctx.slots.inject("main", function () {
      return ctx.slots.register(
        { name: "main", key: "dsh-quick-config", order: 16 },
        function () { return h(QuickConfigPanel, null); }
      );
    }, "quick-config-main");

    ctx.slots.inject("settings.section", function () {
      return ctx.slots.register(
        { name: "settings.section", id: "dsh-quick-config", order: 16, label: T.settingsLabel },
        function () { return h(QuickConfigPanel, { compact: true }); }
      );
    }, "quick-config-settings");
  }

  return { name: "dsh-quick-config", inject: inject, apply: apply };
}});