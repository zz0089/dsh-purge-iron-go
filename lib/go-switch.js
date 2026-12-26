// DSH Go runtime switch. This file is deliberately independent from the host
// patcher: changing the switch only updates live plugin state and one small JSON
// file under $DSH_HOME. It never edits the DSH installation, writes host
// patches, reloads the engine, or restarts the app.
import fs from "node:fs";
import path from "node:path";

export const GO_TOGGLE_DIR = "dsh-purge-iron";
export const GO_TOGGLE_FILE = "go-toggle.json";
export const GO_TOGGLE_VERSION = 1;

/** Absolute path of the persisted switch state, or null without a DSH home. */
export function goTogglePath(home) {
  const value = typeof home === "string" ? home.trim() : "";
  return value ? path.join(value, GO_TOGGLE_DIR, GO_TOGGLE_FILE) : null;
}

/**
 * Read the persisted switch. Missing or invalid state is reported as
 * `enabled: null` so callers can fall back to the bundle configuration.
 */
export function readGoToggle(home) {
  const file = goTogglePath(home);
  if (!file) return { exists: false, enabled: null, file: null, error: "" };
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { exists: false, enabled: null, file, error: "" };
    return { exists: true, enabled: null, file, error: String(error?.message || error) };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.enabled !== "boolean") {
      return { exists: true, enabled: null, file, error: "go-toggle.json 缺少布尔值 enabled" };
    }
    return {
      exists: true,
      enabled: parsed.enabled,
      file,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      error: "",
    };
  } catch (error) {
    return { exists: true, enabled: null, file, error: String(error?.message || error) };
  }
}

/** Atomically persist the switch as `{version, enabled, updatedAt, surface}`. */
export function writeGoToggle(home, enabled) {
  if (typeof enabled !== "boolean") throw new TypeError("enabled must be a boolean");
  const file = goTogglePath(home);
  if (!file) throw new Error("未找到 DSH_HOME，无法保存 IronPurge 开关状态");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const state = {
    version: GO_TOGGLE_VERSION,
    enabled,
    updatedAt: new Date().toISOString(),
    surface: "dsh-go",
  };
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort temp cleanup */ }
    throw error;
  }
  return state;
}

/**
 * Create the live switch bound to the plugin's mutable config object.
 * The persisted value wins over bundle config when present, so a restart keeps
 * the user's last choice even though cordis.patch.yml ships enabled: true.
 */
export function createGoSwitch({ config, home }) {
  if (!config || typeof config !== "object") throw new TypeError("config must be an object");
  const resolveHome = typeof home === "function" ? home : () => home;
  let lastError = "";
  let persisted = false;

  const read = () => {
    let currentHome = "";
    try { currentHome = resolveHome() || ""; } catch (error) {
      lastError = String(error?.message || error);
      return { exists: false, enabled: null, file: null, error: lastError, updatedAt: "" };
    }
    return readGoToggle(currentHome);
  };

  const initial = read();
  if (typeof initial.enabled === "boolean") {
    config.enabled = initial.enabled;
    persisted = true;
  }
  if (initial.error) {
    lastError = initial.error;
    console.warn("[dsh-purge-iron] 忽略无法读取的 DSH Go 开关状态:", initial.error);
  }

  const listeners = new Set();
  const snapshot = () => ({
    enabled: config.enabled !== false,
    persisted,
    lastError,
    file: initial.file,
    ...readCurrentMeta(),
  });

  function readCurrentMeta() {
    const current = read();
    return {
      file: current.file,
      updatedAt: current.updatedAt || "",
      persisted: typeof current.enabled === "boolean" ? true : persisted,
    };
  }

  function notify() {
    const value = snapshot();
    for (const listener of [...listeners]) {
      try { listener(value); } catch (error) {
        console.warn("[dsh-purge-iron] DSH Go 面板推送失败:", String(error?.message || error));
      }
    }
  }

  /** Persist first, then apply in memory and notify. Throws on write failure. */
  function setEnabled(enabled) {
    if (typeof enabled !== "boolean") throw new TypeError("enabled must be a boolean");
    let currentHome = "";
    try { currentHome = resolveHome() || ""; } catch { currentHome = ""; }
    try {
      writeGoToggle(currentHome, enabled);
    } catch (error) {
      lastError = String(error?.message || error);
      notify();
      throw error;
    }
    config.enabled = enabled;
    persisted = true;
    lastError = "";
    notify();
    return snapshot();
  }

  return {
    get enabled() { return config.enabled !== false; },
    info: snapshot,
    setEnabled,
    toggle() { return setEnabled(config.enabled === false); },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
