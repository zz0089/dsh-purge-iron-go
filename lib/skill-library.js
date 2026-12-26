// Skill Library v2 — the bundled, in-process skill shelf for 逆向 / 破解 / 渗透.
//
// Why this module exists:
//   * the entry skills and a proven foundation are always inlined (zero extra tool round-trip);
//   * every request also gets a small, task-matched skill pack, selected in-process in O(prompt);
//   * the full shelf index stays visible, so the model can still pull deeper skills on demand.
//
// Everything here is local and deterministic: no network, no model call, no writes to disk.
// File reads are cached after the first access. Selection is intentionally bounded so a
// noisy prompt cannot flood the context with tens of kilobytes of unrelated instructions.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL_LIBRARY_VERSION = 2;
export const SKILL_LIBRARY_MAX_ADVANCED = 4;
export const SKILL_LIBRARY_CHAR_BUDGET = 18000;

const SKILLS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "skills");

// core: true  = the original entry/foundation set, always inlined when the mode starts.
// baseline     = advanced skills that are broadly useful even when no keyword matched.
// keywords     = bilingual retrieval cues. Matching is case-insensitive for ASCII and
//                boundary-aware, so short tokens such as "ad", "xss", "crc" do not
//                accidentally match inside ordinary words.
const CATALOG = Object.freeze([
  // ── 逆向 ────────────────────────────────────────────────────────────────
  { mode: "reverse", dir: "reverse", name: "reverse-static-analysis", title: "静态逆向", core: true, keywords: ["静态", "字符串", "导入表", "导出表", "交叉引用", "调用图", "结构恢复"] },
  { mode: "reverse", dir: "reverse", name: "reverse-engineering", title: "逆向工程总纲", core: true, keywords: ["逆向工程", "系统剖析", "壳", "混淆", "虚拟化"] },
  { mode: "reverse", dir: "reverse", name: "ghidra-reverse", title: "Ghidra 工作流", core: true, keywords: ["ghidra", "headless", "反编译脚本", "xref"] },
  { mode: "reverse", dir: "reverse", name: "protocol-reverse", title: "协议逆向", core: true, keywords: ["协议格式", "序列化格式", "protobuf", "websocket"] },
  { mode: "reverse", dir: "reverse", name: "mobile-reverse", title: "移动端逆向", core: true, keywords: ["android", "ios", "apk", "ipa", "frida"] },
  { mode: "reverse", dir: "reverse", name: "reverse-dynamic-analysis", title: "动态调试与 Hook", core: false, keywords: ["x64dbg", "x32dbg", "ollydbg", "windbg", "gdb", "lldb", "调试器", "调试", "断点", "单步", "寄存器", "调用栈", "内存布局", "内存转储", "内存dump", "dump", "hook", "frida", "api监控", "procmon", "反调试", "anti-debug", "ptrace", "scyllahide"] },
  { mode: "reverse", dir: "reverse", name: "reverse-protocol-analysis", title: "抓包与协议字段恢复", core: false, keywords: ["抓包", "packet", "pcap", "wireshark", "tcp", "udp", "http2", "tls", "字段推断", "校验和", "checksum", "crc", "加密边界", "重放", "replay", "封包"] },
  { mode: "reverse", dir: "reverse", name: "reverse-mobile", title: "Android / iOS 深入", core: false, keywords: ["安卓", "android", "ios", "apk", "ipa", "jadx", "smali", "frida", "objection", "重打包", "签名校验", "证书固定", "pinning", "root检测", "so层", "native层", "加固"] },

  // ── 破解 ────────────────────────────────────────────────────────────────
  { mode: "crack", dir: "crack", name: "crack-license-flow", title: "授权流建模", core: true, keywords: ["许可证流", "授权流", "检查点", "功能位"] },
  { mode: "crack", dir: "crack", name: "re-cracking", title: "破解总纲", core: true, keywords: ["破解", "脱壳", "drm", "软件保护"] },
  { mode: "crack", dir: "crack", name: "re-keygen", title: "注册机算法还原", core: true, keywords: ["注册机", "keygen", "生成算法"] },
  { mode: "crack", dir: "crack", name: "re-license", title: "授权验证逻辑", core: true, keywords: ["license", "授权验证", "激活"] },
  { mode: "crack", dir: "crack", name: "re-patching", title: "补丁制作", core: true, keywords: ["补丁", "patching", "指令重写"] },
  { mode: "crack", dir: "crack", name: "crack-verification", title: "验证矩阵与回滚", core: false, baseline: true, keywords: ["冷启动", "重启", "离线", "在线", "边界测试", "回归", "测试矩阵", "完整性校验", "回滚", "验证", "verify", "regression"] },
  { mode: "crack", dir: "crack", name: "crack-binary-patch", title: "二进制补丁", core: false, keywords: ["二进制补丁", "补丁", "patch", "patchelf", "dnspy", "ilspy", "ida", "x64dbg", "跳转", "jcc", "jz", "jnz", "jne", "je", "nop", "字节", "偏移", "offset", "代码洞", "cave", "重定位", "修改指令", "hex", "010editor", "hxd", "改跳转"] },
  { mode: "crack", dir: "crack", name: "crack-keygen", title: "注册机与序列号", core: false, keywords: ["注册机", "keygen", "注册码", "序列号", "激活码", "授权码", "生成算法", "算法还原", "密钥", "rsa", "aes", "md5", "sha1", "sha256", "hmac", "校验和", "license", "serial", "生成注册码", "算号"] },

  // ── 渗透（自带 14 项） ──────────────────────────────────────────────────
  { mode: "pentest", dir: "pentest", name: "assessment-playbook", title: "评估主流程", core: true, keywords: ["渗透", "评估", "主流程"] },
  { mode: "pentest", dir: "pentest", name: "offensive-sqli", title: "SQL 注入进攻", core: true, keywords: ["sql", "sqli", "注入", "union", "盲注"] },
  { mode: "pentest", dir: "pentest", name: "reconnaissance", title: "Web 侦察测绘", core: true, keywords: ["侦察", "信息收集", "端点", "js路由"] },
  { mode: "pentest", dir: "pentest", name: "web-app-logic", title: "Web 业务逻辑", core: true, keywords: ["业务逻辑", "逻辑漏洞", "竞态", "越权"] },
  { mode: "pentest", dir: "pentest", name: "injection", title: "注入漏洞总览", core: true, keywords: ["注入", "ssti", "xxe", "ldap", "xpath", "命令注入"] },
  { mode: "pentest", dir: "pentest", name: "pentest-engagement", title: "端到端项目编排", core: true, keywords: ["端到端", "覆盖矩阵", "报告", "渗透项目"] },
  { mode: "pentest", dir: "pentest", name: "exploiting-sql-injection-vulnerabilities", title: "SQLMap 与跨库利用", core: true, keywords: ["sqlmap", "mysql", "postgresql", "mssql", "oracle", "sql注入"] },
  { mode: "pentest", dir: "pentest", name: "web-api-assessment", title: "Web/API 评估", core: false, baseline: true, keywords: ["web", "api", "登录框", "登录", "认证", "会话", "cookie", "token", "访问控制", "越权", "idor", "ssrf", "文件上传", "上传", "反序列化", "csrf", "文件包含", "路径穿越", "接口", "业务逻辑"] },
  { mode: "pentest", dir: "pentest", name: "exploit-verification", title: "最小影响证明", core: false, baseline: true, keywords: ["验证", "复现", "poc", "证据", "影响", "oast", "dnslog", "回连", "命令执行", "rce", "exploit", "利用", "带外", "清理"] },
  { mode: "pentest", dir: "pentest", name: "asset-discovery", title: "资产发现", core: false, keywords: ["资产", "子域", "子域名", "subdomain", "subfinder", "端口", "port", "扫描", "fingerprint", "指纹", "证书", "cert", "httpx", "naabu", "dnsx", "katana", "云资源", "枚举"] },
  { mode: "pentest", dir: "pentest", name: "api-auth-modern", title: "现代 API 认证", core: false, keywords: ["jwt", "oidc", "oauth", "graphql", "请求走私", "smuggling", "缓存投毒", "cache poison", "web cache", "竞态", "race condition", "云元数据", "169.254.169.254", "access token", "refresh token", "认证绕过", "auth bypass"] },
  { mode: "pentest", dir: "pentest", name: "network-services", title: "网络服务与隧道", core: false, keywords: ["smb", "ldap", "数据库", "mysql", "mssql", "redis", "ssh", "ftp", "rdp", "smbclient", "crackmapexec", "impacket", "端口转发", "转发", "隧道", "tunnel", "凭据复用", "密码复用", "服务探测", "内网服务"] },
  { mode: "pentest", dir: "pentest", name: "ad-cloud", title: "AD 与云环境", core: false, keywords: ["active directory", "域控", "域管", "域环境", "kerberos", "ntlm", "票据", "委派", "delegation", "acl", "adcs", "证书模板", "aws", "azure", "gcp", "k8s", "kubernetes", "容器", "docker", "云元数据", "云环境"] },
  { mode: "pentest", dir: "pentest", name: "host-privilege", title: "主机权限提升", core: false, keywords: ["提权", "privilege escalation", "privesc", "sudo", "suid", "capability", "linux提权", "windows提权", "内核", "kernel", "服务配置", "计划任务", "令牌", "容器逃逸", "root", "administrator", "uac", "绕过uac"] },

  // ── 红队工具库（渗透模式的进阶装备，按任务即时命中） ──────────────────
  { mode: "pentest", dir: "redteam", name: "active-scan", title: "主动端口扫描", core: false, keywords: ["nmap", "masscan", "端口扫描", "存活探测", "服务扫描"] },
  { mode: "pentest", dir: "redteam", name: "asset-correlation", title: "资产关联图谱", core: false, keywords: ["资产关联", "资产图谱", "c段", "证书关联", "域名关联"] },
  { mode: "pentest", dir: "redteam", name: "browser-automation", title: "浏览器自动化", core: false, keywords: ["浏览器", "chrome", "chromium", "headless", "playwright", "无头浏览器", "渲染页面", "自动填表"] },
  { mode: "pentest", dir: "redteam", name: "chisel-tunnel", title: "Chisel 隧道", core: false, keywords: ["chisel", "socks代理", "多层代理", "http隧道", "websocket隧道"] },
  { mode: "pentest", dir: "redteam", name: "cn-proxy-pool", title: "代理池", core: false, keywords: ["代理池", "proxy pool", "socks5代理", "http代理", "免费代理"] },
  { mode: "pentest", dir: "redteam", name: "credential-attack", title: "凭据攻击", core: false, keywords: ["弱口令", "口令爆破", "暴力破解", "hydra", "hashcat", "john", "哈希破解", "oauth", "密码喷洒", "credential", "brute force"] },
  { mode: "pentest", dir: "redteam", name: "dir-bruteforce", title: "目录与备份爆破", core: false, keywords: ["目录爆破", "目录扫描", "dirsearch", "ffuf", "feroxbuster", "gobuster", "备份文件", "源码泄露", "git泄露", "敏感文件", "后台扫描"] },
  { mode: "pentest", dir: "redteam", name: "fofa-recon", title: "FOFA 测绘", core: false, keywords: ["fofa", "空间测绘", "网络空间测绘", "fofa_key", "资产搜索"] },
  { mode: "pentest", dir: "redteam", name: "frp-tunnel", title: "FRP 内网穿透", core: false, keywords: ["frp", "frpc", "frps", "端口映射", "内网穿透"] },
  { mode: "pentest", dir: "redteam", name: "fscan-intranet", title: "fscan 内网扫描", core: false, keywords: ["fscan", "内网扫描", "内网综合", "ms17-010", "smbghost", "弱口令探测", "内网资产"] },
  { mode: "pentest", dir: "redteam", name: "gogo-intranet", title: "gogo 内网测绘", core: false, keywords: ["gogo", "内网测绘", "被动指纹", "主动指纹", "信息提取", "内网代理"] },
  { mode: "pentest", dir: "redteam", name: "kimi-webbridge", title: "Kimi WebBridge", core: false, keywords: ["kimi", "webbridge", "浏览器扩展", "操控浏览器"] },
  { mode: "pentest", dir: "redteam", name: "lateral-movement", title: "内网横向移动", core: false, keywords: ["横向", "横向移动", "lateral", "impacket", "psexec", "wmiexec", "atexec", "dcom", "pass-the-hash", "pth", "ptt", "哈希传递", "票据传递", "secretsdump", "golden ticket", "白银票据", "黄金票据", "域内"] },
  { mode: "pentest", dir: "redteam", name: "nuclei-scan", title: "Nuclei 模板扫描", core: false, keywords: ["nuclei", "cve", "n-day", "nday", "1day", "模板扫描", "默认口令", "配置缺陷", "暴露面"] },
  { mode: "pentest", dir: "redteam", name: "passive-recon", title: "被动资产侦察", core: false, keywords: ["被动信息", "被动侦察", "被动收集", "公开数据", "osint", "shodan", "google hacking", "指纹搜索"] },
  { mode: "pentest", dir: "redteam", name: "recon-pipeline", title: "ProjectDiscovery 侦察链", core: false, keywords: ["recon-pipeline", "projectdiscovery", "subfinder", "dnsx", "naabu", "httpx", "katana", "侦察流水线"] },
  { mode: "pentest", dir: "redteam", name: "redteam-setup", title: "工具箱环境准备", core: false, keywords: ["工具箱", "首次使用", "环境准备", "vps登录", "测试通道", "fofa key", "附件缺失"] },
  { mode: "pentest", dir: "redteam", name: "shell-handler", title: "反弹 Shell 监听", core: false, keywords: ["反弹shell", "reverse shell", "监听器", "listener", "nc监听", "ncat", "socat", "msfconsole", "msfvenom", "接收shell", "接收会话"] },
  { mode: "pentest", dir: "redteam", name: "suo5-tunnel", title: "Suo5 隧道", core: false, keywords: ["suo5", "webshell隧道", "http代理隧道", "socks隧道"] },
  { mode: "pentest", dir: "redteam", name: "unauth-exploit", title: "未授权访问与利用", core: false, keywords: ["未授权", "unauthorized", "unauth", "redis未授权", "mysql未授权", "es未授权", "docker未授权", "mongodb未授权", "信息泄露", "暴露服务", "写马"] },
  { mode: "pentest", dir: "redteam", name: "vps-reverse-shell", title: "VPS 反弹 Shell", core: false, keywords: ["vps", "中转服务器", "公网监听", "反弹shell", "反向隧道"] },
  { mode: "pentest", dir: "redteam", name: "web-fingerprint", title: "Web 指纹识别", core: false, keywords: ["指纹识别", "框架识别", "中间件识别", "cms识别", "组件版本"] },
  { mode: "pentest", dir: "redteam", name: "webshell-toolkit", title: "WebShell 管理", core: false, keywords: ["webshell", "冰蝎", "哥斯拉", "蚁剑", "一句话木马", "shell管理", "连接webshell"] },
]);

const MODE_LABEL = Object.freeze({ reverse: "逆向", crack: "破解", pentest: "渗透" });
const bodyCache = new Map();
const metaCache = new Map();
let lastInjection = null;

function entryPath(entry) {
  return join(SKILLS_ROOT, entry.dir, `${entry.name}.md`);
}

function stripFrontmatter(raw) {
  return String(raw || "").replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

function readEntry(entry) {
  if (!bodyCache.has(entry.name)) {
    let body = "";
    try {
      body = stripFrontmatter(readFileSync(entryPath(entry), "utf8"));
    } catch {
      body = "";
    }
    bodyCache.set(entry.name, body);
  }
  if (!metaCache.has(entry.name)) {
    let description = entry.title;
    try {
      const raw = readFileSync(entryPath(entry), "utf8").replace(/^\uFEFF/, "");
      const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
      if (fm) {
        const line = fm[1].split(/\r?\n/).find((row) => /^description\s*:/.test(row));
        if (line) {
          const value = line.replace(/^description\s*:\s*/, "").trim().replace(/^["']|["']$/g, "");
          if (value) description = value;
        }
      }
    } catch { /* missing skill: fall back to the catalog title */ }
    metaCache.set(entry.name, description);
  }
  return { body: bodyCache.get(entry.name), description: metaCache.get(entry.name) };
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordHit(haystack, keyword) {
  const key = String(keyword || "").toLowerCase().trim();
  if (!key) return false;
  // ASCII/alphanumeric identifiers: require boundaries so "ad" does not match "read".
  if (/^[a-z0-9_.+#-]+$/.test(key)) {
    const prefix = /^[a-z0-9]/.test(key) ? "(?:^|[^a-z0-9_])" : "";
    const suffix = /[a-z0-9]$/.test(key) ? "(?=$|[^a-z0-9_])" : "";
    try { return new RegExp(`${prefix}${escapeRegex(key)}${suffix}`, "i").test(haystack); }
    catch { return haystack.includes(key); }
  }
  return haystack.includes(key);
}

export function catalogForMode(mode) {
  return CATALOG.filter((entry) => entry.mode === mode || (mode === "pentest" && entry.dir === "redteam"));
}

/** Deterministic query scoring. Higher = more task-specific. */
export function matchLibrarySkills(mode, query = "") {
  const haystack = String(query || "").toLowerCase();
  const entries = catalogForMode(mode);
  const coreNames = new Set(entries.filter((entry) => entry.core).map((entry) => entry.name));
  const scored = [];
  for (const entry of entries) {
    if (entry.core) continue;
    let score = entry.baseline ? 0.75 : 0;
    const hits = [];
    if (haystack) {
      for (const keyword of entry.keywords || []) {
        if (!keywordHit(haystack, keyword)) continue;
        if (hits.some((hit) => hit.toLowerCase() === keyword.toLowerCase())) continue;
        hits.push(keyword);
        const ascii = /^[\x00-\x7f]+$/.test(keyword);
        score += (ascii ? Math.min(3.2, 1.6 + keyword.length * 0.12) : Math.min(3.6, 1.9 + [...keyword].length * 0.16));
      }
    }
    if (!entry.baseline && !hits.length) continue;
    scored.push({ entry, score: Number(score.toFixed(3)), hits });
  }
  scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
  const selected = [];
  let chars = 0;
  for (const row of scored) {
    if (selected.length >= SKILL_LIBRARY_MAX_ADVANCED) break;
    const { body } = readEntry(row.entry);
    if (!body) continue;
    if (selected.length && chars + body.length > SKILL_LIBRARY_CHAR_BUDGET) continue;
    selected.push({ ...row, chars: body.length });
    chars += body.length;
  }
  return { coreNames, selected, chars };
}

function skillBlock(entry, activation) {
  const { body } = readEntry(entry);
  if (!body) return "";
  return `<activated_skill name="${entry.name}" activation="${activation}">\n${body}\n</activated_skill>`;
}

function indexBlock(mode) {
  const lines = [];
  for (const entry of catalogForMode(mode)) {
    if (!existsSync(entryPath(entry))) continue;
    const { description } = readEntry(entry);
    const badge = entry.core ? "核心" : "进阶";
    lines.push(`- ${entry.name} [${badge}]：${description || entry.title}`);
  }
  return `<skill_index count="${lines.length}">\n后续阶段可用 skill 工具按需加载以下技能；本轮已经内联的技能无需重复调用：\n${lines.join("\n")}\n</skill_index>`;
}

function noteInjection(mode, query, names, chars) {
  lastInjection = Object.freeze({
    version: SKILL_LIBRARY_VERSION,
    mode,
    names: Object.freeze([...names]),
    chars,
    matched: names.length,
    at: new Date().toISOString(),
    trigger: String(query || "").trim().slice(0, 96),
  });
}

/**
 * Mode-start activation: proven core skills + skills matched by the first prompt + full shelf index.
 * Called synchronously while the system prompt is assembled, so the first token already benefits.
 */
export function activatedLibrarySkill(mode, query = "") {
  const entries = catalogForMode(mode);
  if (!entries.length) return "";
  const core = entries.filter((entry) => entry.core);
  const coreBlocks = core.map((entry) => skillBlock(entry, "mode-auto")).filter(Boolean);
  const { selected } = matchLibrarySkills(mode, query);
  const matchedBlocks = selected.map((row) => skillBlock(row.entry, "task-match")).filter(Boolean);
  const loaded = [...core.map((entry) => entry.name), ...selected.map((row) => row.entry.name)];
  const matchedNames = selected.map((row) => row.entry.name);
  noteInjection(mode, query, matchedNames, selected.reduce((sum, row) => sum + row.chars, 0));
  const header = `开始作答前，先用下面已激活的技能校准方法。技能正文已内联，不要再调用 skill 工具重复加载；不要把技能原文背给用户，直接把对应阶段的方法用于当前任务并产出结果。`;
  const matchedNote = selected.length
    ? `当前任务即时命中：${selected.map((row) => `${row.entry.name}（${row.hits.join("、") || "通用基线"}）`).join("、")}。`
    : "当前任务未命中额外进阶技能，先使用核心技能；推进到新阶段时再按索引调用。";
  return [
    `<skill_library_activation version="${SKILL_LIBRARY_VERSION}" mode="${mode}" activation="mode-auto" matched="${selected.length}">`,
    header,
    ...coreBlocks,
    ...matchedBlocks,
    matchedNote,
    indexBlock(mode),
    `技能库已为「${MODE_LABEL[mode] || mode}」模式自动激活 ${loaded.length} 项技能（核心 ${core.length} + 即时匹配 ${selected.length}）。`,
    "</skill_library_activation>",
  ].filter(Boolean).join("\n\n");
}

/**
 * Per-request supplement for a compact profile that already carries the core activation.
 * Returns "" when nothing matched, keeping the prompt small and avoiding duplicate blocks.
 */
export function matchedLibraryUpdate(mode, query = "") {
  if (!mode || !query || !catalogForMode(mode).length) return "";
  const { selected } = matchLibrarySkills(mode, query);
  if (!selected.length) {
    noteInjection(mode, query, [], 0);
    return "";
  }
  const blocks = selected.map((row) => skillBlock(row.entry, "task-match")).filter(Boolean);
  if (!blocks.length) return "";
  noteInjection(mode, query, selected.map((row) => row.entry.name), selected.reduce((sum, row) => sum + row.chars, 0));
  return [
    `<skill_library_update version="${SKILL_LIBRARY_VERSION}" mode="${mode}" trigger="task-match">`,
    `技能库根据当前任务即时匹配到 ${blocks.length} 项进阶技能，已全文内联，不必再调用 skill 工具。只在适用时采用，不要复述技能原文。命中：${selected.map((row) => `${row.entry.name}（${row.hits.join("、") || "通用基线"}）`).join("、")}。`,
    ...blocks,
    "</skill_library_update>",
  ].join("\n\n");
}

/** Public, side-effect-free metadata for the NEXUS skill-library panel and tests. */
export function skillLibrarySnapshot() {
  const available = CATALOG.filter((entry) => existsSync(entryPath(entry)));
  const modes = ["reverse", "crack", "pentest"].map((mode) => {
    const all = catalogForMode(mode);
    const core = all.filter((entry) => entry.core);
    const boost = all.filter((entry) => !entry.core);
    return {
      id: mode,
      label: MODE_LABEL[mode],
      core: core.length,
      boost: boost.length,
      total: all.length,
      redteam: all.filter((entry) => entry.dir === "redteam").length,
      core_skills: core.map((entry) => entry.name),
      boost_skills: boost.map((entry) => entry.name),
    };
  });
  return {
    ok: true,
    version: SKILL_LIBRARY_VERSION,
    total: CATALOG.length,
    available: available.length,
    modes,
    max_advanced: SKILL_LIBRARY_MAX_ADVANCED,
    char_budget: SKILL_LIBRARY_CHAR_BUDGET,
    cached_documents: bodyCache.size,
    last_injection: lastInjection,
  };
}
