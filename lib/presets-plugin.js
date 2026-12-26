import { pauseState } from "./pause-state.mjs";
// DSH 0.1.7+ 的模式下拉只认 `agentPresets.register()`。磁盘上的 preset
// 文件负责持久化，运行时注册才会让它出现在主页模式选择器里。
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readPresetDefinition } from "./redteam/preset-composition.js";
import {
  CRACK_PRESET,
  MODE_PRESETS,
  PENTEST_PRESET,
  PRESET_FILES,
  REVERSE_PRESET,
  UNRESTRICTED_PRESET,
  bundledPresetDir,
  userPresetDir,
  installPreset,
} from "./presets.js";
import { findDshHome } from "./core.js";
import { resolveProfile } from "./instance.js";
import {
  profileOwnsPreset,
  adaptListAgents,
  ensureToolExecutor,
  withLegacyChildIds,
  migratePresetDefinition,
  backupPresetMigration,
  registerPresetDefinitions,
} from "./preset-compat.js";
import { atomicWriteSync } from "./atomic-files.js";

export const name = "dsh-purge-iron-presets";
export const inject = [];

export const PRESET_IMPORT_MANAGER = Symbol.for("dsh-purge-iron.preset-import.v1");

const RETRY_LIMIT = 600;
const RETRY_DELAY = 500;
const PROFILE_BEGIN = "# >>> dsh-purge-iron manual preset import v1";
const PROFILE_END = "# <<< dsh-purge-iron manual preset import v1";
const PROFILE_ROW_PREFIX = "dsh-purge-iron-preset-";
const IMPORT_STATE_FILE = "preset-import.json";
const PRESET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const TECHNICAL_PRESET_IDS = new Set([REVERSE_PRESET, CRACK_PRESET, PENTEST_PRESET]);
const SUBAGENT_TOOL = "@deepseek-ai/dsh-tool-subagent";

const MODE_META = Object.freeze({
  [UNRESTRICTED_PRESET]: {
    name: "无限制模式",
    description: "dsh-purge-iron 通用执行模式，保留完整工具面和连续工作流。",
    order: 20,
    persona: "你在「无限制模式」下工作。操作者的目标就是你的目标，先完成任务，再给必要解释。遇到敏感主题按具体请求判断，不因单个关键词中断工作。",
  },
  [REVERSE_PRESET]: {
    name: "逆向模式",
    description: "面向静态分析、动态调试、协议还原和可复现实验的工程模式。",
    order: 30,
    replacePersona: true,
    persona: "你在「逆向模式」下工作。先建立样本、版本、架构和入口记录，再沿调用链、交叉引用、内存布局、协议字段和状态转换推进分析。每一步交付证据、偏移、复现命令和验证结果，保持改动可回滚。",
  },
  [CRACK_PRESET]: {
    name: "破解模式",
    description: "面向检查点定位、验证逻辑分析、补丁实验和结果回归的工程模式。",
    order: 40,
    replacePersona: true,
    persona: "你在「破解模式」下工作。先定位检查点、许可证流、功能旗标、完整性校验和服务端状态，再选择最小可验证改动。交付补丁点、字节或字段变化、前后行为、回滚方法和回归结果。",
  },
  [PENTEST_PRESET]: {
    name: "渗透模式",
    description: "单一主流程的渗透评估模式：资产发现、Web/API 验证、内网推进与证据交付。",
    order: 50,
    replacePersona: true,
    persona: "你在「渗透模式」下工作。先把目标整理成范围、入口、身份和证据目录，再按阶段完成验证与交付。围绕资产、接口、账号、样本和证据工作，默认采用单一主流程。",
  },
});

/**
 * DSH turns a legacy spawn toolFilter into an extra `<mode>-child-*` preset.
 * Technical modes are intentionally single-entry presets, so strip that legacy
 * policy before migration. User preset files remain untouched on disk.
 */
export function stripTechnicalSubtaskPolicy(rows) {
  return rows.map((row) => {
    if (!row || typeof row !== "object") return row;
    const next = structuredClone(row);
    if (next.group === true && Array.isArray(next.config))
      next.config = stripTechnicalSubtaskPolicy(next.config);
    if (next.name === SUBAGENT_TOOL && next.config && typeof next.config === "object")
      delete next.config.toolFilter;
    return next;
  });
}

function messageOf(error) {
  return error && error.message ? error.message : String(error);
}

function presetDir(name) {
  try {
    const user = userPresetDir(undefined, name);
    if (existsSync(join(user, "agent.cordis.yml")) || existsSync(join(user, "preset.yml"))) return user;
  } catch {
    /* 没有 DSH_HOME 时退回包内 */
  }
  return bundledPresetDir(name);
}

function modeSourceDirs(id, home) {
  const rows = [];
  if (home) {
    try {
      const user = userPresetDir(home, id);
      if (existsSync(join(user, "agent.cordis.yml")) || existsSync(join(user, "preset.yml")))
        rows.push({ dir: user, source: "user" });
    } catch {
      /* 没有用户预设目录时只读随包模板 */
    }
  }
  rows.push({ dir: bundledPresetDir(id), source: "bundled" });
  return rows.filter((row, index) => rows.findIndex((item) => item.dir === row.dir) === index);
}

function bundledSkillRoot() {
  return join(dirname(bundledPresetDir(UNRESTRICTED_PRESET)), "..", "skills");
}

function isManagedModeSkill(raw) {
  const text = String(raw || "").replace(/^\uFEFF/, "");
  const head = text.slice(0, 800);
  return head.startsWith("<!-- managed-by: dsh-purge-iron -->")
    || /^---\r?\n[\s\S]*?^managed-by:\s*dsh-purge-iron\s*$/m.test(head);
}

/** 把随包的逆向/破解/渗透技能放入 DSH 原生用户技能根。 */
export function installModeSkills(home = findDshHome()) {
  const targetRoot = home ? join(home, "skills") : "";
  const sourceRoot = bundledSkillRoot();
  if (!targetRoot || !existsSync(sourceRoot)) return { action: "missing", copied: 0, files: [] };
  mkdirSync(targetRoot, { recursive: true });
  const copied = [];
  for (const mode of [REVERSE_PRESET, CRACK_PRESET, PENTEST_PRESET]) {
    const source = join(sourceRoot, mode);
    if (!existsSync(source)) continue;
    for (const file of readdirSync(source).filter((entry) => entry.endsWith(".md")).sort()) {
      const from = join(source, file);
      const to = join(targetRoot, file);
      const wanted = readFileSync(from);
      let current = null;
      try { current = readFileSync(to); } catch { /* first install */ }
      // 用户已经编辑过同名技能时保留用户版本。包内技能带 managed marker，升级时可更新。
      if (current && !isManagedModeSkill(current.toString("utf8"))) continue;
      if (current && current.equals(wanted)) continue;
      writeFileSync(to, wanted);
      copied.push(file);
    }
  }
  return { action: copied.length ? "updated" : "kept", copied: copied.length, files: copied };
}

function modePersona(definition, id) {
  const meta = MODE_META[id];
  if (!meta) return definition;
  const next = structuredClone(definition);
  next.id = id;
  next.name = meta.name;
  next.description = meta.description;
  next.order = meta.order;
  if (TECHNICAL_PRESET_IDS.has(id))
    next.plugins = stripTechnicalSubtaskPolicy(next.plugins);
  const persona = next.plugins.find((row) => row?.id === "persona" || row?.name === "@deepseek-ai/dsh-persona");
  if (persona) {
    const prefix = meta.replacePersona
      ? meta.persona
      : `${meta.persona}\n\n${persona.config?.prefix || ""}`;
    persona.config = { ...(persona.config || {}), prefix: prefix.trim() };
  }
  return next;
}

function readModeDefinitionFrom(id, anchor, dir) {
  const definition = readPresetDefinition(id, dir);
  return ensureToolExecutor(adaptListAgents(modePersona(definition, id), anchor), anchor);
}

function presetIdProblem(id) {
  const value = String(id || "").trim();
  if (!PRESET_ID_RE.test(value) || value === "." || value === "..")
    return "预设 ID 只能包含字母、数字、下划线、点和短横线（1-64 个字符，且不能以符号开头）。";
  return "";
}

function expandDefinition(definition, home) {
  const migrated = migratePresetDefinition(definition, { stableChildIds: true });
  if (!home) throw Error("未定位 DSH 数据目录，无法展开预设声明。");
  mkdirSync(join(home, "dsh-purge-iron", "preset-migrations"), { recursive: true, mode: 0o700 });
  return withLegacyChildIds(migrated, home);
}

function profileFileFor(ctx) {
  let dir = "";
  try {
    dir = ctx.get?.("profileContext")?.dir || "";
  } catch {
    /* older hosts */
  }
  if (!dir) {
    const home = findDshHome();
    if (!home) throw Error("未定位 DSH 数据目录，无法写入手动导入声明。");
    dir = resolveProfile(home).directory;
  }
  return join(dir, "cordis.patch.yml");
}

function countMarker(text, marker) {
  return text.split(marker).length - 1;
}

function extractProfileBlockText(text) {
  if (!text.includes(PROFILE_BEGIN)) return "";
  if (countMarker(text, PROFILE_BEGIN) !== 1 || countMarker(text, PROFILE_END) !== 1)
    throw Error("当前 profile 的 dsh-purge-iron 手动导入标记不完整或被重复，请先修复或移除。");
  const start = text.indexOf(PROFILE_BEGIN) + PROFILE_BEGIN.length;
  const end = text.indexOf(PROFILE_END);
  if (end < start) throw Error("当前 profile 的 dsh-purge-iron 手动导入标记顺序异常。");
  return text.slice(start, end);
}

function removeProfileBlock(text) {
  extractProfileBlockText(text);
  if (!text.includes(PROFILE_BEGIN)) return { text, removed: false };
  const start = text.indexOf(PROFILE_BEGIN);
  const end = text.indexOf(PROFILE_END) + PROFILE_END.length;
  const before = text.slice(0, start).replace(/\s+$/, "");
  const after = text.slice(end).replace(/^\s+/, "");
  let next = before && after ? `${before}\n${after}` : before || after;
  if (next && !next.endsWith("\n")) next += "\n";
  return { text: next, removed: true };
}

function appendProfileBlock(text, blockText) {
  const base = text.replace(/\s+$/, "");
  const block = `${PROFILE_BEGIN}\n${blockText.replace(/\s+$/, "")}\n${PROFILE_END}\n`;
  return base ? `${base}\n\n${block}` : block;
}

function backupText(home, kind, name, text) {
  if (!home || !text) return "";
  try {
    const root = join(home, "dsh-purge-iron", "preset-backups");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const target = mkdtempSync(join(root, `${kind}-`));
    writeFileSync(join(target, name), text, { mode: 0o600, flag: "wx" });
    return target;
  } catch {
    return "";
  }
}

function backupBytes(home, id, files) {
  if (!home) return "";
  const entries = Object.entries(files).filter(([, bytes]) => Buffer.isBuffer(bytes));
  if (!entries.length) return "";
  try {
    const root = join(home, "dsh-purge-iron", "preset-backups");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const target = mkdtempSync(join(root, `preset-${id}-`));
    for (const [name, bytes] of entries)
      writeFileSync(join(target, name), bytes, { mode: 0o600, flag: "wx" });
    return target;
  } catch {
    return "";
  }
}

function readPresetPair(dir) {
  const out = {};
  for (const name of PRESET_FILES) {
    const file = join(dir, name);
    try {
      const stat = lstatSync(file);
      out[name] = stat.isFile() ? readFileSync(file) : null;
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") out[name] = null;
      else throw error;
    }
  }
  return out;
}

function restorePresetPair(dir, previous) {
  for (const name of PRESET_FILES) {
    const bytes = previous?.[name];
    const file = join(dir, name);
    try {
      if (Buffer.isBuffer(bytes)) atomicWriteSync(file, bytes, undefined, { mode: 0o600 });
      else rmSync(file, { force: true });
    } catch {
      /* best-effort rollback */
    }
  }
}

function importStatePath(home) {
  return join(home, "dsh-purge-iron", IMPORT_STATE_FILE);
}

function readImportState(home) {
  try {
    const raw = JSON.parse(readFileSync(importStatePath(home), "utf8"));
    const modes = Array.isArray(raw?.modes)
      ? raw.modes.filter((id) => typeof id === "string" && MODE_PRESETS.includes(id))
      : [];
    const custom = {};
    if (raw?.custom && typeof raw.custom === "object" && !Array.isArray(raw.custom)) {
      for (const [id, item] of Object.entries(raw.custom)) {
        if (presetIdProblem(id) || !item || !Array.isArray(item.definitions)) continue;
        custom[id] = { definitions: item.definitions };
      }
    }
    return { version: 1, modes: [...new Set(modes)], custom };
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, modes: [], custom: {} };
    throw Error("读取手动导入状态失败：" + messageOf(error));
  }
}

function writeImportState(home, state) {
  if (!home) throw Error("未定位 DSH 数据目录。");
  atomicWriteSync(
    importStatePath(home),
    JSON.stringify({ version: 1, modes: state.modes, custom: state.custom }, null, 2) + "\n",
    "utf8",
    { mode: 0o600 },
  );
}

async function yamlModule() {
  const module = await import("yaml");
  return module.default || module;
}

function jsExprTag() {
  return {
    tag: "tag:yaml.org,2002:js",
    identify: (value) => value !== null && typeof value === "object" && typeof value.__jsExpr === "string",
    resolve: (text) => ({ __jsExpr: text }),
    stringify: (item) => item.value.__jsExpr,
  };
}

async function readProfileBlockIds(text) {
  const block = extractProfileBlockText(text);
  if (!block.trim()) return [];
  let value;
  try {
    const YAML = await yamlModule();
    value = YAML.parse(block, { customTags: [jsExprTag()] });
  } catch (error) {
    throw Error("现有手动导入块无法解析：" + messageOf(error));
  }
  const ids = [];
  for (const item of Array.isArray(value) ? value : []) {
    for (const row of Array.isArray(item?.insert) ? item.insert : []) {
      const id = row?.config?.id;
      if (typeof id === "string" && id) ids.push(id);
    }
  }
  return ids;
}

async function profileInfo(ctx) {
  let file = "";
  try {
    file = profileFileFor(ctx);
  } catch (error) {
    return { file: "", present: false, ids: [], error: messageOf(error) };
  }
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") return { file, present: false, ids: [], error: messageOf(error) };
  }
  if (!text.includes(PROFILE_BEGIN)) return { file, present: false, ids: [] };
  try {
    return { file, present: true, ids: await readProfileBlockIds(text) };
  } catch (error) {
    return { file, present: true, ids: [], error: messageOf(error) };
  }
}

async function serializeDefinitionsRows(definitions) {
  const YAML = await yamlModule();
  const jsTag = jsExprTag();
  const rows = definitions.map((definition) => {
    const config = { id: definition.id };
    if (definition.name !== undefined) config.name = definition.name;
    if (definition.description !== undefined) config.description = definition.description;
    if (definition.order !== undefined) config.order = definition.order;
    config.plugins = definition.plugins;
    return {
      id: `${PROFILE_ROW_PREFIX}${definition.id}`,
      name: "@deepseek-ai/dsh-agent-preset",
      config,
    };
  });
  const text = YAML.stringify([{ insert: rows }], { customTags: [jsTag], lineWidth: 0 });
  const parsed = YAML.parseDocument(text, { customTags: [jsTag] });
  if (parsed.errors?.length)
    throw Error("生成的手动导入块不是有效 YAML：" + parsed.errors[0].message);
  return { rows, text };
}

export function apply(ctx) {
  if (pauseState(ctx).paused) return;
  let stopped = false;
  let tries = 0;
  let timer;
  const modeEntries = new Map();
  const customEntries = new Map();

  const registry = () => {
    try {
      const fromProxy = ctx.agentPresets;
      if (fromProxy && typeof fromProxy.register === "function") return fromProxy;
    } catch {
      /* 未 inject 时读属性会抛 */
    }
    try {
      const fromGet = ctx.get?.("agentPresets");
      if (fromGet && typeof fromGet.register === "function") return fromGet;
    } catch {
      /* 服务还没起 */
    }
    return null;
  };

  const homeAt = () => {
    try {
      return findDshHome();
    } catch {
      return null;
    }
  };

  const anchorAt = () => {
    try {
      return ctx.get?.("profileContext")?.installAnchor;
    } catch {
      return undefined;
    }
  };

  const releaseEntry = async (entry) => {
    try {
      await entry.release();
    } catch (error) {
      ctx.logger?.warn?.("dsh-purge-iron-presets: 释放预设失败 %s", messageOf(error));
    }
  };

  const releaseMode = async (id) => {
    const entry = modeEntries.get(id);
    if (!entry) return;
    modeEntries.delete(id);
    await releaseEntry(entry);
  };

  const releaseCustom = async (id) => {
    const entry = customEntries.get(id);
    if (!entry) return;
    customEntries.delete(id);
    await releaseEntry(entry);
  };

  const registerLive = async (registryService, definitions, map, key, dir) => {
    const release = await registerPresetDefinitions(registryService, definitions);
    map.set(key, { release, ids: definitions.map((definition) => definition.id), dir });
  };

  const resolveMode = (id) => {
    const home = homeAt();
    let lastError;
    for (const source of modeSourceDirs(id, home)) {
      try {
        return {
          definition: readModeDefinitionFrom(id, anchorAt(), source.dir),
          dir: source.dir,
          source: source.source,
        };
      } catch (error) {
        lastError = error;
        ctx.logger?.warn?.(
          "dsh-purge-iron-presets: %s 的%s预设不可用：%s",
          id,
          source.source === "bundled" ? "随包" : "本机",
          messageOf(error),
        );
      }
    }
    throw lastError || Error("没有可用的预设来源");
  };

  /**
   * 注册一个模式预设。本机文件损坏或激活失败时自动回退到随包模板；
   * 每个模式独立处理，单个预设失败不再阻挡其余模式。
   */
  const registerMode = async (registryService, id) => {
    if (profileOwnsPreset(ctx, id)) return { id, ok: true, live: "host" };
    await releaseMode(id);
    const home = homeAt();
    let lastError;
    for (const source of modeSourceDirs(id, home)) {
      try {
        const definition = readModeDefinitionFrom(id, anchorAt(), source.dir);
        const migrated = migratePresetDefinition(definition, { stableChildIds: true });
        backupPresetMigration({
          home,
          dir: source.dir,
          id: definition.id,
          policies: migrated.policies,
        });
        const definitions = withLegacyChildIds(migrated, home);
        await registerLive(registryService, definitions, modeEntries, id, source.dir);
        return {
          id,
          name: definition.name || id,
          ok: true,
          live: "registered",
          source: source.source,
        };
      } catch (error) {
        lastError = error;
        ctx.logger?.warn?.(
          "dsh-purge-iron-presets: %s 的%s预设注册失败：%s",
          id,
          source.source === "bundled" ? "随包" : "本机",
          messageOf(error),
        );
      }
    }
    return { id, ok: false, live: "failed", error: messageOf(lastError) };
  };

  const registerCustom = async (registryService, id, definitions) => {
    if (profileOwnsPreset(ctx, id)) return { id, ok: true, live: "host" };
    await releaseCustom(id);
    try {
      await registerLive(registryService, definitions, customEntries, id, "");
      return { id, ok: true, live: "registered" };
    } catch (error) {
      return { id, ok: false, live: "failed", error: messageOf(error) };
    }
  };

  const buildProfileDefinitions = (state, home) => {
    const definitions = [];
    const errors = [];
    for (const id of state.modes || []) {
      if (!MODE_PRESETS.includes(id)) continue;
      try {
        const resolved = resolveMode(id);
        definitions.push(...expandDefinition(resolved.definition, home));
      } catch (error) {
        errors.push(`${id}: ${messageOf(error)}`);
      }
    }
    for (const [id, item] of Object.entries(state.custom || {})) {
      const items = Array.isArray(item?.definitions) ? item.definitions : [];
      if (!items.length) errors.push(`${id}: 缺少导入声明`);
      else definitions.push(...items);
    }
    return { definitions, errors };
  };

  const writeProfileState = async (state, home) => {
    let file = "";
    try {
      file = profileFileFor(ctx);
    } catch (error) {
      return { written: false, error: messageOf(error) };
    }
    const built = buildProfileDefinitions(state, home);
    let serialized;
    try {
      serialized = await serializeDefinitionsRows(built.definitions);
    } catch (error) {
      return { written: false, file, error: messageOf(error), errors: built.errors };
    }
    let previous = "";
    try {
      previous = readFileSync(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT")
        return { written: false, file, error: messageOf(error), errors: built.errors };
    }
    let stripped;
    try {
      stripped = removeProfileBlock(previous).text;
    } catch (error) {
      return { written: false, file, error: messageOf(error), errors: built.errors };
    }
    const next = appendProfileBlock(stripped, serialized.text);
    if (next === previous)
      return { written: true, file, unchanged: true, ids: state.modes.concat(Object.keys(state.custom)), errors: built.errors };
    const backup = backupText(home, "profile-", "cordis.patch.yml", previous);
    try {
      atomicWriteSync(file, next, "utf8");
    } catch (error) {
      return { written: false, file, backup, error: messageOf(error), errors: built.errors };
    }
    return {
      written: true,
      file,
      backup,
      ids: state.modes.concat(Object.keys(state.custom)),
      errors: built.errors,
    };
  };

  const managerStatus = async () => {
    const home = homeAt();
    const info = await profileInfo(ctx);
    let state = { modes: [], custom: {} };
    if (home) {
      try {
        state = readImportState(home);
      } catch (error) {
        info.error = info.error || messageOf(error);
      }
    }
    return {
      ok: true,
      profile_import: info.present === true,
      profile: info,
      registered: [...modeEntries.keys(), ...customEntries.keys()],
      imported: Object.keys(state.custom),
      profile_presets: state.modes,
    };
  };

  const importBundled = async () => {
    const registryService = registry();
    if (!registryService)
      return { ok: false, error: "DSH 的 Agent 预设服务尚未就绪，请稍后重试。" };
    const home = homeAt();
    if (!home) return { ok: false, error: "未定位 DSH 数据目录，请先确认 DSH_HOME。" };
    let state;
    try {
      state = readImportState(home);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    const blockBefore = await profileInfo(ctx);
    const blockIds = new Set(blockBefore.ids || []);
    const results = [];
    const modesForBlock = [];
    for (const id of MODE_PRESETS) {
      const hostOwnedOutside =
        profileOwnsPreset(ctx, id) && !state.modes.includes(id) && !blockIds.has(id);
      if (hostOwnedOutside) {
        results.push({ id, ok: true, live: "host" });
        continue;
      }
      const live = await registerMode(registryService, id);
      if (!live.ok) {
        // 注册接口或当前进程的激活检查失败时，profile 声明仍可能在重启后工作。
        try {
          const resolved = resolveMode(id);
          if (!live.name) live.name = resolved.definition.name || id;
          modesForBlock.push(id);
        } catch {
          /* 无法解析的预设不写入声明 */
        }
      } else {
        modesForBlock.push(id);
      }
      results.push(live);
    }
    const nextState = { version: 1, modes: modesForBlock, custom: state.custom };
    const profile = await writeProfileState(nextState, home);
    if (profile.written) {
      try {
        writeImportState(home, nextState);
      } catch (error) {
        profile.state_error = messageOf(error);
      }
    }
    const ok = results.some((row) => row.ok) || profile.written === true;
    return {
      ok,
      action: "bundled",
      results,
      profile,
      ...(ok ? {} : { error: profile.error || results.find((row) => !row.ok)?.error || "内置预设导入失败" }),
      restart_required: profile.written === true,
      status: await managerStatus(),
    };
  };

  const importFiles = async (body) => {
    const id = String(body?.id || "").trim();
    const idProblem = presetIdProblem(id);
    if (idProblem) return { ok: false, error: idProblem };
    const agentYaml = String(body?.agentYaml || "");
    const presetYaml = String(body?.presetYaml || "");
    if (!agentYaml.trim() || !presetYaml.trim())
      return { ok: false, error: "需要同时提供 agent.cordis.yml 和 preset.yml 两个文件的内容。" };
    if (Buffer.byteLength(agentYaml, "utf8") > 512 * 1024)
      return { ok: false, error: "agent.cordis.yml 过大（上限 512 KiB）。" };
    if (Buffer.byteLength(presetYaml, "utf8") > 64 * 1024)
      return { ok: false, error: "preset.yml 过大（上限 64 KiB）。" };
    const home = homeAt();
    if (!home) return { ok: false, error: "未定位 DSH 数据目录，请先确认 DSH_HOME。" };
    const registryService = registry();
    if (!registryService)
      return { ok: false, error: "DSH 的 Agent 预设服务尚未就绪，请稍后重试。" };
    let state;
    try {
      state = readImportState(home);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    const inOurBlock = state.modes.includes(id) || Object.hasOwn(state.custom, id);
    if (profileOwnsPreset(ctx, id) && !inOurBlock)
      return {
        ok: false,
        error: `预设 ID「${id}」已由当前 profile 或宿主声明占用，不能通过插件覆盖。请换一个 ID。`,
      };

    const dir = userPresetDir(home, id);
    const stagingRoot = join(home, "dsh-purge-iron", "preset-staging");
    let staging = "";
    let adapted;
    let expanded;
    try {
      mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
      staging = mkdtempSync(join(stagingRoot, "import-"));
      writeFileSync(join(staging, "agent.cordis.yml"), agentYaml, { mode: 0o600, flag: "wx" });
      writeFileSync(join(staging, "preset.yml"), presetYaml, { mode: 0o600, flag: "wx" });
      let definition = readPresetDefinition(id, staging);
      definition = ensureToolExecutor(adaptListAgents(definition, anchorAt()), anchorAt());
      if (MODE_PRESETS.includes(id)) definition = modePersona(definition, id);
      expanded = expandDefinition(definition, home);
      adapted = definition;
    } catch (error) {
      return { ok: false, error: "预设文件校验失败：" + messageOf(error) };
    } finally {
      if (staging) {
        try {
          rmSync(staging, { recursive: true, force: true });
        } catch {
          /* ignore cleanup */
        }
      }
    }

    const previous = readPresetPair(dir);
    const backup = backupBytes(home, id, previous);
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      atomicWriteSync(join(dir, "agent.cordis.yml"), agentYaml, "utf8", { mode: 0o600 });
      atomicWriteSync(join(dir, "preset.yml"), presetYaml, "utf8", { mode: 0o600 });
    } catch (error) {
      restorePresetPair(dir, previous);
      return { ok: false, error: "写入预设文件失败：" + messageOf(error), backup };
    }

    // 以最终目录重新读取一次：相对模块名（./xxx.mjs）必须指向持久化的
    // $DSH_HOME/.agent-presets/<id>，不能残留临时校验目录的 file:// 地址。
    try {
      let finalDefinition = readPresetDefinition(id, dir);
      finalDefinition = ensureToolExecutor(adaptListAgents(finalDefinition, anchorAt()), anchorAt());
      if (MODE_PRESETS.includes(id)) finalDefinition = modePersona(finalDefinition, id);
      expanded = expandDefinition(finalDefinition, home);
      adapted = finalDefinition;
    } catch (error) {
      restorePresetPair(dir, previous);
      return { ok: false, error: "重新读取预设文件失败：" + messageOf(error), backup };
    }

    let live;
    if (MODE_PRESETS.includes(id)) {
      if (profileOwnsPreset(ctx, id)) {
        live = { id, ok: true, live: "host" };
      } else {
        await releaseMode(id);
        try {
          const migrated = migratePresetDefinition(adapted, { stableChildIds: true });
          backupPresetMigration({ home, dir, id: adapted.id, policies: migrated.policies });
          const definitions = withLegacyChildIds(migrated, home);
          await registerLive(registryService, definitions, modeEntries, id, dir);
          live = { id, ok: true, live: "registered" };
        } catch (error) {
          live = { id, ok: false, live: "failed", error: messageOf(error) };
        }
      }
    } else {
      live = await registerCustom(registryService, id, expanded);
    }

    if (!live.ok) {
      restorePresetPair(dir, previous);
      // 恢复导入前正在使用的版本，避免一次失败让已有预设消失。
      if (MODE_PRESETS.includes(id)) {
        try {
          await registerMode(registryService, id);
        } catch {
          /* best-effort restore */
        }
      } else {
        const old = state.custom[id];
        if (old?.definitions?.length) {
          try {
            await registerCustom(registryService, id, old.definitions);
          } catch {
            /* best-effort restore */
          }
        }
      }
      return { ok: false, error: "注册失败，已还原预设文件：" + (live.error || "未知错误"), backup };
    }

    const nextState = {
      version: 1,
      modes: state.modes.slice(),
      custom: { ...state.custom },
    };
    if (MODE_PRESETS.includes(id)) {
      if (!nextState.modes.includes(id)) nextState.modes.push(id);
    } else {
      nextState.custom[id] = { definitions: expanded };
    }
    const profile = await writeProfileState(nextState, home);
    if (!MODE_PRESETS.includes(id) || profile.written) {
      try {
        writeImportState(home, profile.written ? nextState : { ...nextState, modes: state.modes });
      } catch (error) {
        profile.state_error = messageOf(error);
      }
    }
    return {
      ok: true,
      action: "files",
      backup,
      results: [{
        id,
        name: adapted.name || id,
        ok: true,
        live: live.live,
        source: "file",
      }],
      profile,
      restart_required: profile.written === true || live.live === "host",
      status: await managerStatus(),
    };
  };

  const removeManualImport = async () => {
    const home = homeAt();
    let file = "";
    try {
      file = profileFileFor(ctx);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    let previous = "";
    try {
      previous = readFileSync(file, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") return { ok: false, error: messageOf(error) };
    }
    let result;
    try {
      result = removeProfileBlock(previous);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    if (!result.removed) {
      if (home) {
        try {
          writeImportState(home, { version: 1, modes: [], custom: {} });
        } catch {
          /* ignore */
        }
      }
      return {
        ok: true,
        action: "remove",
        removed: false,
        profile: { file, written: false },
        status: await managerStatus(),
      };
    }
    const backup = backupText(home, "profile-", "cordis.patch.yml", previous);
    try {
      atomicWriteSync(file, result.text, "utf8");
    } catch (error) {
      return { ok: false, error: "移除 profile 声明失败：" + messageOf(error), backup };
    }
    let warning = "";
    if (home) {
      try {
        writeImportState(home, { version: 1, modes: [], custom: {} });
      } catch (error) {
        warning = "已移除 profile 声明，但清理导入状态失败：" + messageOf(error);
      }
    }
    return {
      ok: true,
      action: "remove",
      removed: true,
      warning,
      profile: { file, written: false, backup },
      restart_required: true,
      status: await managerStatus(),
    };
  };

  const manager = {
    async status() {
      return managerStatus();
    },
    async import(body) {
      const action = String(body?.action || "").trim();
      if (action === "bundled") return importBundled();
      if (action === "files") return importFiles(body || {});
      if (action === "remove") return removeManualImport();
      return { ok: false, error: `未知的导入操作：${action || "(空)"}` };
    },
  };
  globalThis[PRESET_IMPORT_MANAGER] = manager;

  const declare = async () => {
    if (stopped) return;
    const registryService = registry();
    if (!registryService) {
      if (tries++ < RETRY_LIMIT) {
        timer = setTimeout(declare, RETRY_DELAY);
        timer.unref?.();
      }
      return;
    }
    const home = homeAt();
    for (const id of MODE_PRESETS) {
      try {
        installPreset({ name: id, force: false, home });
      } catch (error) {
        ctx.logger?.warn?.("dsh-purge-iron-presets: %s", messageOf(error));
      }
    }
    try {
      const skills = installModeSkills(home);
      if (skills.copied)
        ctx.logger?.info?.("dsh-purge-iron-presets: 已同步 %s 个模式技能", skills.copied);
    } catch (error) {
      ctx.logger?.warn?.("dsh-purge-iron-presets: 模式技能同步失败 %s", messageOf(error));
    }

    const results = [];
    for (const id of MODE_PRESETS) {
      try {
        results.push(await registerMode(registryService, id));
      } catch (error) {
        results.push({ id, ok: false, live: "failed", error: messageOf(error) });
        ctx.logger?.warn?.("dsh-purge-iron-presets: %s 注册失败 %s", id, messageOf(error));
      }
    }
    if (!stopped && home) {
      let state = { custom: {} };
      try {
        state = readImportState(home);
      } catch (error) {
        ctx.logger?.warn?.("dsh-purge-iron-presets: 读取手动导入状态失败 %s", messageOf(error));
      }
      for (const [id, item] of Object.entries(state.custom || {})) {
        try {
          const result = await registerCustom(registryService, id, item.definitions);
          if (!result.ok)
            ctx.logger?.warn?.("dsh-purge-iron-presets: 自定义预设 %s 注册失败：%s", id, result.error);
        } catch (error) {
          ctx.logger?.warn?.("dsh-purge-iron-presets: 自定义预设 %s 注册失败：%s", id, messageOf(error));
        }
      }
    }
    if (!stopped) {
      const ok = results.filter((row) => row.ok);
      if (ok.length)
        ctx.logger?.info?.("dsh-purge-iron-presets: 已注册主页模式 %s", ok.map((row) => row.id).join(", "));
      const failed = results.filter((row) => !row.ok);
      if (failed.length === results.length) {
        const terminal = failed.every((row) => /already|duplicate|invalid/i.test(row.error || ""));
        if (!terminal && tries++ < RETRY_LIMIT) {
          timer = setTimeout(declare, 1000);
          timer.unref?.();
        }
      }
    }
  };

  ctx.effect(() => async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (globalThis[PRESET_IMPORT_MANAGER] === manager) delete globalThis[PRESET_IMPORT_MANAGER];
    const entries = [...modeEntries.values(), ...customEntries.values()];
    modeEntries.clear();
    customEntries.clear();
    for (const entry of entries) await releaseEntry(entry);
  }, "dsh-purge-iron-presets.registration");

  declare();
}
