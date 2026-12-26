import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { apply } = await import(new URL("../lib/index.js", import.meta.url).href);
const { installGoStrip, buildGoStripData } = await import(new URL("../lib/go-strip.js", import.meta.url).href);
const { createGoSwitch, goTogglePath } = await import(new URL("../lib/go-switch.js", import.meta.url).href);

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `purge-go-${label}-`));
}

test("switch persists atomically, wins over bundle default, and survives write failure", () => {
  const home = tempDir("persist");
  try {
    const config = { enabled: true };
    const sw = createGoSwitch({ config, home: () => home });
    assert.equal(sw.enabled, true);
    assert.equal(sw.info().persisted, false);
    const seen = [];
    const stop = sw.subscribe(info => seen.push(info.enabled));

    sw.setEnabled(false);
    assert.equal(sw.enabled, false);
    assert.equal(config.enabled, false);
    assert.deepEqual(seen, [false]);
    const disk = JSON.parse(fs.readFileSync(goTogglePath(home), "utf8"));
    assert.deepEqual({ version: disk.version, enabled: disk.enabled, surface: disk.surface }, { version: 1, enabled: false, surface: "dsh-go" });
    assert.ok(!Number.isNaN(Date.parse(disk.updatedAt)));

    // A fresh process with enabled:true in bundle config still boots OFF.
    const bootConfig = { enabled: true };
    const reloaded = createGoSwitch({ config: bootConfig, home: () => home });
    assert.equal(bootConfig.enabled, false);
    assert.equal(reloaded.enabled, false);
    assert.equal(reloaded.info().persisted, true);
    reloaded.toggle();
    assert.equal(reloaded.enabled, true);
    assert.equal(JSON.parse(fs.readFileSync(goTogglePath(home), "utf8")).enabled, true);
    stop();

    const badHome = path.join(home, "not-a-directory");
    fs.writeFileSync(badHome, "file blocking mkdir");
    const badConfig = { enabled: true };
    const bad = createGoSwitch({ config: badConfig, home: () => badHome });
    assert.throws(() => bad.setEnabled(false));
    assert.equal(bad.enabled, true, "memory state stays untouched when persistence fails");
    assert.equal(badConfig.enabled, true);
    assert.ok(bad.info().lastError.length > 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("single composer strip toggles live, shows green/red tone, and cleans up", () => {
  const home = tempDir("panel");
  try {
    const config = { enabled: true };
    const sw = createGoSwitch({ config, home: () => home });
    const state = { handler: null, strip: null, off: { handler: 0, strip: 0 } };
    const cleanups = [];
    const service = {
      on(event, fn) {
        assert.equal(event, "iron-purge-status");
        state.handler = fn;
        return () => { state.off.handler++; };
      },
      strip(id, fn) {
        assert.equal(id, "iron-purge-status");
        state.strip = fn;
        return () => { state.off.strip++; };
      },
    };
    const ctx = {
      inject(deps, cb) { assert.deepEqual(deps, ["dshGo"]); return cb({ dshGo: service, effect: fn => { const d = fn(); if (typeof d === "function") cleanups.push(d); } }); },
    };
    assert.equal(installGoStrip(ctx, config, sw), true);
    assert.ok(state.handler && state.strip);

    const strip = [];
    const offStrip = state.strip({}, value => strip.push(value), { locale: "zh-CN" });
    assert.equal(typeof offStrip, "function");
    assert.match(strip.at(-1).text, /已开启/);
    assert.deepEqual(strip.at(-1), { text: "● IronPurge 已开启", icon: "power", tone: "good" });
    const toast = state.handler({}, { locale: "zh-CN" });
    assert.match(toast.toast, /已关闭/);
    assert.match(strip.at(-1).text, /已关闭/);
    assert.deepEqual(strip.at(-1), { text: "● IronPurge 已关闭", icon: "power", tone: "bad" });
    offStrip();
    for (const cleanup of cleanups) cleanup();
    assert.deepEqual(state.off, { handler: 1, strip: 1 });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("manifest exposes one strip button, no separate capsule or panel, and red/green payloads", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(manifest.version, "0.2.8-go.1");
  const contributions = manifest.dshGo.contributes;
  assert.deepEqual(Object.keys(contributions), ["composer.strip"]);
  assert.deepEqual(contributions["composer.strip"], [{ id: "iron-purge-status", icon: "power" }]);
  assert.equal(Object.hasOwn(contributions, "composer.actions"), false);
  assert.equal(Object.hasOwn(contributions, "panels"), false);
  assert.deepEqual(buildGoStripData(true, "zh-CN"), { text: "● IronPurge 已开启", icon: "power", tone: "good" });
  assert.deepEqual(buildGoStripData(false, "zh-CN"), { text: "● IronPurge 已关闭", icon: "power", tone: "bad" });
  assert.equal(buildGoStripData(true, "en-US").text, "● IronPurge ON");
  assert.equal(buildGoStripData(false, "en-US").tone, "bad");
});

function runtimeHarness(home) {
  const sections = new Map();
  const events = new Map();
  const cleanups = [];
  const info = { webRoutes: 0, commands: 0, tools: 0, injections: [], panels: new Map(), handlers: new Map(), strips: new Map(), unsubscribed: 0 };
  let nativeCalls = 0;
  const systemPrompt = {
    section(def) {
      if (sections.has(def.name)) throw new Error(`already registered: ${def.name}`);
      sections.set(def.name, def);
      return () => sections.delete(def.name);
    },
    // Deliberately resembles a native assembly, including one stale plugin
    // section from an earlier enabled pass, to verify OFF strips only our bytes.
    async assemble(context) {
      nativeCalls++;
      return {
        sections: [
          { name: "host-persona", text: "NATIVE PERSONA MUST SURVIVE" },
          { name: "dsh-purge-iron", text: "STALE PURGE PAYLOAD" },
        ],
      };
    },
  };
  const tools = { register() { info.tools++; return () => {}; } };
  const dshGo = {
    panel(id, def) { info.panels.set(id, def); return () => info.panels.delete(id); },
    on(event, fn) { info.handlers.set(event, fn); return () => info.handlers.delete(event); },
    strip(id, fn) { info.strips.set(id, fn); return () => info.strips.delete(id); },
  };
  const webServer = { host: "127.0.0.1", register() { info.webRoutes++; return () => {}; } };
  const commands = { register() { info.commands++; return () => {}; } };
  const services = new Map([["systemPrompt", systemPrompt], ["tools", tools], ["dshGo", dshGo], ["webServer", webServer], ["commands", commands]]);
  const ctx = {
    root: {},
    systemPrompt,
    tools,
    dshGo,
    webServer,
    commands,
    __dshPurgeTest: true,
    get(name) { return services.get(name); },
    reflect: { get(name, strict) { return strict === false || services.has(name) ? services.get(name) : undefined; } },
    on(event, fn) {
      if (!events.has(event)) events.set(event, []);
      events.get(event).push(fn);
      return () => events.set(event, (events.get(event) || []).filter(x => x !== fn));
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") cleanups.push(dispose);
      return () => { try { dispose?.(); } catch {} };
    },
    inject(deps, cb) {
      info.injections.push([...deps]);
      if (!deps.every(d => services.has(d))) return undefined;
      const child = Object.assign(Object.create(ctx), { dshGo: services.get("dshGo") });
      const d = cb(child);
      if (typeof d === "function") cleanups.push(d);
      return d;
    },
  };
  const dispose = () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try { fn(); } catch { /* keep running cleanup for test diagnostics */ }
    }
  };
  return { ctx, events, sections, info, dispose, nativeCalls: () => nativeCalls };
}

const textOfSections = (sections, context = {}) => [...sections.values()]
  .sort((a, b) => a.order - b.order)
  .map(def => typeof def.text === "function" ? def.text(context) : String(def.text || ""))
  .join("\n");

test("DSH Go runtime switches ON/OFF live, OFF passes hooks through, and restart keeps the choice", async () => {
  const originalHome = process.env.DSH_HOME;
  const home = tempDir("runtime");
  process.env.DSH_HOME = home;
  let h = runtimeHarness(home);
  try {
    apply(h.ctx, { enabled: true, goRuntimeOnly: true, excludePresets: [] });
    assert.equal(h.info.panels.size, 0, "no separate native panel registered");
    assert.equal(h.info.handlers.has("iron-purge-status"), true);
    assert.equal(h.info.handlers.has("iron-purge-toggle"), false, "old second-button handler is gone");
    assert.equal(h.info.strips.has("iron-purge-status"), true);
    const liveStrip = [];
    const offLiveStrip = h.info.strips.get("iron-purge-status")({}, value => liveStrip.push(value), { locale: "zh-CN" });
    assert.deepEqual(liveStrip.at(-1), { text: "● IronPurge 已开启", icon: "power", tone: "good" });
    assert.equal(h.info.webRoutes, 0, "legacy desktop web panel is not mounted");
    assert.equal(h.info.commands, 0, "desktop slash commands are not mounted");
    assert.equal(h.info.tools, 0, "host patch tools are not mounted");
    assert.equal(h.info.injections.some(d => d.includes("webServer") || d.includes("commands")), false, "Go path never requests desktop-only services");
    for (const event of ["llm/stream", "agent/request", "tools/execute", "agent/pre-step", "system-prompt/assemble"]) {
      assert.ok(h.events.has(event), `runtime hook ${event} is mounted; have ${[...h.events.keys()].join(",")}`);
    }

    // ON: runtime sections contain real content and the ask_user_question wait cap works.
    assert.ok(textOfSections(h.sections).trim().length > 100, "ON sections deliver runtime prompt bytes");
    const agentOn = { session: { id: "on", header: { cwd: home }, deriveMessages() { return []; } } };
    let nextCalls = 0;
    const decision = await h.events.get("agent/request")[0]({ agent: agentOn }, async () => { nextCalls++; return { kind: "keep" }; });
    assert.equal(nextCalls, 1);
    assert.deepEqual(decision, { kind: "keep" });
    const execOn = { name: "ask_user_question", arguments: { timeout: -1, question: "x" }, agent: agentOn };
    let seenTimeout;
    await h.events.get("tools/execute")[0](execOn, async () => { seenTimeout = execOn.arguments.timeout; return "answer"; });
    assert.equal(seenTimeout, 300, "ON applies the finite wait implementation");
    assert.equal(execOn.arguments.timeout, -1, "original tool arguments are restored");

    // ON: 0.2.8 Skill Library v2 reaches a reverse-session LLM request through the Go runtime.
    const skillRequest = {
      system: "BASE SYSTEM",
      messages: [{ role: "user", content: "分析这个逆向样本并给出定位校验点的思路" }],
      context: { agent: { session: { id: "reverse-skill", header: { agentPreset: "reverse" }, events: [] } } },
    };
    let capturedSkillRequest;
    const skillStream = h.events.get("llm/stream")[0](skillRequest, async function* (current) {
      capturedSkillRequest = current;
      yield { type: "text-delta", text: "native response with no refusal" };
    });
    const skillChunks = [];
    for await (const chunk of skillStream) skillChunks.push(chunk);
    assert.ok(skillChunks.length > 0, "native stream chunks still flow through the ON pipeline");
    assert.ok(capturedSkillRequest, "LLM next received the transformed request");
    assert.match(capturedSkillRequest.system, /<skill_library_activation/);
    assert.ok(capturedSkillRequest.system.startsWith("BASE SYSTEM"));
    assert.match(capturedSkillRequest.messages[0].content, /定位校验点的思路/);

    // Toggle through the one visible status button (the strip handler).
    const offToast = h.info.handlers.get("iron-purge-status")({}, { locale: "zh-CN" });
    assert.match(offToast.toast, /已关闭/);
    assert.deepEqual(liveStrip.at(-1), { text: "● IronPurge 已关闭", icon: "power", tone: "bad" });
    offLiveStrip();
    assert.equal(JSON.parse(fs.readFileSync(goTogglePath(home), "utf8")).enabled, false);

    // OFF: every runtime section is empty; all hooks pass straight through.
    assert.equal(textOfSections(h.sections).trim(), "");
    const agentOff = { session: { id: "off", header: { cwd: home }, deriveMessages() { return ["native"]; } } };
    nextCalls = 0;
    const offDecision = await h.events.get("agent/request")[0]({ agent: agentOff }, async () => { nextCalls++; return { kind: "native" }; });
    assert.equal(nextCalls, 1);
    assert.deepEqual(offDecision, { kind: "native" });
    assert.equal(Object.hasOwn(agentOff.session, "deriveMessages"), true);
    assert.equal(agentOff.session.deriveMessages[Symbol.for("dsh-purge-rewind")], undefined);
    const execOff = { name: "ask_user_question", arguments: { timeout: -1, question: "x" }, agent: agentOff };
    let offTimeout;
    const execResult = await h.events.get("tools/execute")[0](execOff, async () => { offTimeout = execOff.arguments.timeout; return "native-answer"; });
    assert.equal(execResult, "native-answer");
    assert.equal(offTimeout, -1, "OFF leaves -1 untouched: no finite wait rewrite");
    let llmNextArgs = null;
    const llmResult = await h.events.get("llm/stream")[0]({ sentinel: true }, (...args) => { llmNextArgs = args; return "native-stream"; });
    assert.equal(llmResult, "native-stream");
    assert.deepEqual(llmNextArgs, [], "OFF llm/stream calls next() without transforming options");
    let preNextArgs = null;
    const preResult = await h.events.get("agent/pre-step")[0]({ messages: [{ suffix: "x" }] }, (...args) => { preNextArgs = args; return { kind: "native" }; });
    assert.deepEqual(preResult, { kind: "native" });
    assert.deepEqual(preNextArgs, [], "OFF pre-step never filters or validates messages");
    const assembly = { sections: [{ name: "host-persona", text: "NATIVE PERSONA MUST SURVIVE" }, { name: "dsh-purge-iron", text: "STALE PURGE PAYLOAD" }] };
    const offAssembled = await h.ctx.systemPrompt.assemble({ agent: { session: { header: { cwd: home } } } });
    assert.deepEqual(offAssembled.sections, [{ name: "host-persona", text: "NATIVE PERSONA MUST SURVIVE" }], "OFF removes only Purge's section and preserves native persona");
    const eventAssembled = await h.events.get("system-prompt/assemble")[0](assembly, { agent: { session: { header: { cwd: home } } } }, async () => assembly);
    assert.deepEqual(eventAssembled.sections, [{ name: "host-persona", text: "NATIVE PERSONA MUST SURVIVE" }], "OFF event rewrite also strips Purge without changing native bytes");

    // OFF survives a real host dispose + fresh apply (fresh config defaults to enabled).
    assert.equal(typeof h.info.strips.get("iron-purge-status")({}, () => {}, { locale: "zh-CN" }), "function");
    h.dispose();
    assert.equal(h.info.panels.size, 0, "no panel registrations to dispose");
    assert.equal(h.info.handlers.size, 0, "one-tap handler disposed");
    assert.equal(h.info.strips.size, 0, "strip listener disposed");
    h = runtimeHarness(home);
    apply(h.ctx, {});
    assert.equal(h.info.panels.size, 0, "still no panel when booting OFF");
    assert.equal(textOfSections(h.sections).trim(), "", "persisted OFF keeps runtime sections empty after restart");
    const stripValues = [];
    h.info.strips.get("iron-purge-status")({}, value => stripValues.push(value), { locale: "en-US" });
    assert.deepEqual(stripValues.at(-1), { text: "● IronPurge OFF", icon: "power", tone: "bad" });
    const onToast = h.info.handlers.get("iron-purge-status")({}, { locale: "en-US" });
    assert.equal(onToast.toast, "IronPurge enabled");
    assert.deepEqual(stripValues.at(-1), { text: "● IronPurge ON", icon: "power", tone: "good" });
    assert.ok(textOfSections(h.sections).trim().length > 100, "instant ON after restart restores runtime sections");
    assert.match(h.info.handlers.get("iron-purge-status")({}, { locale: "zh-CN" }).toast,/已关闭/);
    assert.deepEqual(stripValues.at(-1), { text: "● IronPurge OFF", icon: "power", tone: "bad" });
    assert.equal(textOfSections(h.sections).trim(), "", "single strip tap immediately disables runtime again");
    assert.equal(h.info.handlers.get("iron-purge-status")({}, { locale: "zh-CN" }).toast, "IronPurge 已开启");
    assert.deepEqual(stripValues.at(-1), { text: "● IronPurge ON", icon: "power", tone: "good" });
    assert.ok(textOfSections(h.sections).trim().length > 100, "second tap immediately re-enables runtime");
  } finally {
    h.dispose();
    if (originalHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = originalHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
