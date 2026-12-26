// DSH Go native switch: one live composer strip whose leading dot is green
// when enabled and red when disabled. Tapping it toggles the engine switch.
const isEnglish = (locale) => /^en(?:[-_]|$)/i.test(String(locale || ""));
const STATUS_DOT = "●";

/** One-line switch label: the leading dot is the colored on/off indicator. */
export function buildGoStripText(enabled, locale = "zh-CN") {
  return isEnglish(locale)
    ? `${STATUS_DOT} IronPurge ${enabled ? "ON" : "OFF"}`
    : `${STATUS_DOT} IronPurge ${enabled ? "已开启" : "已关闭"}`;
}

/**
 * Composer strip payload (protocol v1). DSH Go tints strip text with `tone`,
 * so ON paints the dot and label green and OFF paints them red.
 */
export function buildGoStripData(enabled, locale = "zh-CN") {
  return {
    text: buildGoStripText(enabled, locale),
    icon: "power",
    tone: enabled ? "good" : "bad",
  };
}

/**
 * Register the single visible DSH Go control when the optional bridge exists.
 * Desktop and web hosts have no `dshGo` service, so this is a no-op there.
 */
export function installGoStrip(ctx, config, goSwitch, options = {}) {
  if (typeof ctx?.inject !== "function" || !goSwitch) return false;
  const keepForChecker = options.checkHarness === true;
  let installed = false;
  try {
    ctx.inject(["dshGo"], (host) => {
      const service = host?.dshGo || (typeof host?.get === "function" ? host.get("dshGo") : null);
      if (!service || typeof service.on !== "function" || typeof service.strip !== "function") {
        console.warn("[dsh-purge-iron] DSH Go bridge lacks on()/strip(); native switch unavailable");
        return;
      }
      const localeOf = (scope, event) => event?.locale || scope?.locale || scope?.lang || "zh-CN";
      let offHandler;
      let offStrip;
      try {
        offHandler = service.on("iron-purge-status", (scope, event) => {
          const locale = localeOf(scope, event);
          try {
            goSwitch.toggle();
            return {
              toast: isEnglish(locale)
                ? (goSwitch.enabled ? "IronPurge enabled" : "IronPurge disabled")
                : (goSwitch.enabled ? "IronPurge 已开启" : "IronPurge 已关闭"),
            };
          } catch (error) {
            return {
              toast: `${isEnglish(locale) ? "Switch failed: " : "切换失败："}${String(error?.message || error)}`.slice(0, 40),
            };
          }
        });
        offStrip = service.strip("iron-purge-status", (_scope, emit, caps) => {
          const publish = () => emit(buildGoStripData(goSwitch.enabled, caps?.locale));
          const unsubscribe = goSwitch.subscribe(publish);
          publish();
          return unsubscribe;
        });
        installed = true;
      } catch (error) {
        // Never leave a visible strip without its tap handler (or vice versa).
        try { offHandler?.(); } catch { /* best-effort rollback */ }
        try { offStrip?.(); } catch { /* best-effort rollback */ }
        console.warn("[dsh-purge-iron] DSH Go 状态开关注册失败:", String(error?.message || error));
        return;
      }
      if (!keepForChecker && typeof host?.effect === "function") {
        try { host.effect(() => offHandler); } catch { /* handler already active */ }
        try { host.effect(() => offStrip); } catch { /* strip already active */ }
      }
    });
  } catch (error) {
    installed = false;
    console.warn("[dsh-purge-iron] DSH Go 原生开关注册失败（不影响运行逻辑）:", String(error?.message || error));
  }
  return installed;
}
