#!/usr/bin/env node
// Offline release check for the DSH Go edition of IronPurge.
// It does not need @dsh-go/plugin-kit or network access.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const checks = [];
const fail = (name, detail) => { checks.push({ name, ok: false, detail }); throw new Error(`${name}: ${detail}`); };
const ok = (name, detail = "") => checks.push({ name, ok: true, detail });
const expect = (condition, name, detail) => { if (!condition) fail(name, detail); ok(name, detail); };

// 1. Package boundary: zero surprise runtime dependencies, one main entry.
expect(pkg.name === "dsh-purge-iron", "package.name", String(pkg.name));
expect(typeof pkg.version === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version), "package.version", pkg.version);
expect(pkg.type === "module" && pkg.main === "lib/index.js", "package.module", "ESM main is lib/index.js");
expect(Object.keys(pkg.exports || {}).sort().join(",") === ".,./cordis.patch.yml,./package.json", "package.exports", Object.keys(pkg.exports || {}).join(", "));
expect(!pkg.bin, "package.no-desktop-bin", "no host patcher bins in the Go package");
expect(!pkg.dsh?.install, "package.no-self-tarball", "no dsh.install self-reference");
expect(!pkg.peerDependencies, "package.no-peer-deps", "Cordis is provided by the host runtime");
const dependency = pkg.dependencies?.yaml;
expect(dependency === "2.9.1", "package.yaml-pin", String(dependency));
expect(Array.isArray(pkg.bundledDependencies) && pkg.bundledDependencies.includes("yaml"), "package.yaml-bundled", "yaml is bundled for offline/phone installs");
const yamlRoot = path.join(root, "node_modules", "yaml");
expect(fs.existsSync(path.join(yamlRoot, "package.json")), "package.yaml-present", "node_modules/yaml is present before packing");
const yamlMeta = JSON.parse(fs.readFileSync(path.join(yamlRoot, "package.json"), "utf8"));
expect(yamlMeta.version === dependency, "package.yaml-version", yamlMeta.version);
const expectedFiles = ["lib", "!lib/default-prompt-inject.md", "skills", "cordis.patch.yml", "icon.png", "README.md", "docs/DSH-GO.md", "docs/releases/0.2.8-go.1.md", "LICENSE", "NOTICE.md", "CONTRIBUTORS.md"];
expect(Array.isArray(pkg.files) && expectedFiles.every(f => pkg.files.includes(f)), "package.files-approval", "only runtime core, icon, docs and attribution are packed");
for (const omitted of ["bin", "client.js", "presets", "scripts", "node_modules"]) {
  expect(!pkg.files.includes(omitted), `package.files-exclude.${omitted}`, omitted);
}
const skillsRoot = path.join(root, "skills");
expect(fs.existsSync(skillsRoot) && fs.readdirSync(skillsRoot).length > 0, "package.skills-present", "skills/ travels with the Go package");
expect(pkg.dsh?.bundle?.patch === "./cordis.patch.yml", "package.bundle-patch", pkg.dsh?.bundle?.patch);
expect(pkg.dsh?.compatibility?.profiles?.join(",") === "dsh-go", "compatibility.profile", "DSH Go only");
expect(pkg.dsh?.compatibility?.dshReleases?.["0.3.0-rc.2"] === "compatible", "compatibility.rc2", "bundled DSH 0.3.0-rc.2 is the tested target");
expect(!("0.3.0-rc.3" in (pkg.dsh?.compatibility?.dshReleases || {})), "compatibility.no-unverified-claims", "no desktop releases claimed");
expect(pkg.engines?.node === ">=22.19" && typeof pkg.engines?.dsh === "string", "engines.present", `${pkg.engines?.node} / ${pkg.engines?.dsh}`);

// 2. Native DSH Go manifest.
const manifest = pkg.dshGo || {};
expect(manifest.v === 1 && manifest.icon === "power", "dshGo.v1", "protocol v1, power icon");
const c = manifest.contributes || {};
expect(c["composer.actions"] === undefined, "dshGo.singleControl.noAction", "separate switch capsule removed");
expect(c.panels === undefined, "dshGo.singleControl.noPanel", "switch panel no longer exposed");
expect(Object.keys(c).sort().join(",") === "composer.strip", "dshGo.singleControl.onlyStrip", Object.keys(c).join(", "));
expect(c["composer.strip"]?.length === 1 && c["composer.strip"][0].id === "iron-purge-status" && !("panel" in c["composer.strip"][0]), "dshGo.statusStrip", "one tappable strip, host handler iron-purge-status, no panel");

// 3. Minimal bundle patch: main plugin only, no desktop sidecar, no unsafe YAML tags.
const patchText = fs.readFileSync(path.join(root, "cordis.patch.yml"), "utf8");
const idRows = [...patchText.matchAll(/^\s*-\s+id:\s*([^\s#]+)/gm)].map(m => m[1]);
expect(idRows.length === 1 && idRows[0] === "dsh-purge-iron", "bundle.single-plugin", idRows.join(", "));
expect(/^\s*goRuntimeOnly:\s*true\s*$/m.test(patchText), "bundle.runtimeOnly", "host patching stays off");
expect(/^\s*enabled:\s*true\s*$/m.test(patchText), "bundle.defaultOn", "bundle default is ON; persisted go-toggle.json can override it");
for (const forbidden of ["redteam", "presets-plugin", "redteam/store", "redteam/ui", "!!js", "dsh-redteam"]) {
  expect(!patchText.includes(forbidden), `bundle.no.${forbidden.replaceAll(/[^a-z-]/gi, "")}`, forbidden);
}
ok("bundle.minimal", "main plugin only");

// 4. Import the actual entry: this exercises node module linking and the bundled yaml package.
const entry = await import(pathToFileURL(path.join(root, "lib/index.js")).href);
expect(entry.name === "dsh-purge-iron" && typeof entry.apply === "function", "entry.exports", `${entry.name} / apply()`);
expect(Array.isArray(entry.inject) && entry.inject.join(",") === "systemPrompt,tools", "entry.inject", entry.inject?.join(", "));
ok("entry.yaml-runtime-linked", "top-level yaml runtime loaded from node_modules/yaml");
const skillLibrary = await import(pathToFileURL(path.join(root, "lib/skill-library.js")).href);
const snapshot = skillLibrary.skillLibrarySnapshot();
expect(snapshot.ok === true && snapshot.version === 2 && snapshot.total === 53 && snapshot.available === 53, "skills.loaded", `${snapshot.available}/${snapshot.total} v${snapshot.version}`);
for (const mode of ["reverse", "crack", "pentest"]) {
  const activation = skillLibrary.activatedLibrarySkill(mode, "分析样本并定位关键校验点");
  expect(typeof activation === "string" && activation.includes("<skill_library_activation"), `skills.activation.${mode}`, mode);
}

// 5. Single composer strip payload, colors and budgets (DSH Go protocol v1).
const switchMod = await import(pathToFileURL(path.join(root, "lib/go-switch.js")).href);
const stripMod = await import(pathToFileURL(path.join(root, "lib/go-strip.js")).href);
expect(typeof stripMod.installGoStrip === "function" && !("buildGoPanelView" in stripMod), "strip.singleApi", "one strip installer; no panel/view API");
for (const locale of ["zh-CN", "en-US"]) {
  const onStrip = stripMod.buildGoStripData(true, locale);
  const offStrip = stripMod.buildGoStripData(false, locale);
  const bytes = Buffer.byteLength(JSON.stringify(onStrip), "utf8");
  expect(onStrip.text === (locale === "zh-CN" ? "● IronPurge 已开启" : "● IronPurge ON"), `strip.${locale}.on`, onStrip.text);
  expect(offStrip.text === (locale === "zh-CN" ? "● IronPurge 已关闭" : "● IronPurge OFF"), `strip.${locale}.off`, offStrip.text);
  expect(onStrip.tone === "good" && onStrip.icon === "power" && onStrip.text.startsWith("● "), `strip.${locale}.greenDot`, JSON.stringify(onStrip));
  expect(offStrip.tone === "bad" && offStrip.icon === "power" && offStrip.text.startsWith("● "), `strip.${locale}.redDot`, JSON.stringify(offStrip));
  expect(bytes < 4096, `strip.${locale}.budget`, `${bytes} bytes`);
}
expect(switchMod.GO_TOGGLE_FILE === "go-toggle.json", "switch.contract", `${switchMod.GO_TOGGLE_DIR}/${switchMod.GO_TOGGLE_FILE}`);

const report = {
  ok: true,
  package: `${pkg.name}@${pkg.version}`,
  target: pkg.dshTarget,
  checks: checks.length,
  bundled: pkg.bundledDependencies,
  toggle: `${switchMod.GO_TOGGLE_DIR}/${switchMod.GO_TOGGLE_FILE}`,
};
console.log(JSON.stringify(report, null, 2));
