---
name: reverse-static-analysis
description: 静态逆向：样本指纹、入口定位、导入/字符串/xref、调用图与结构恢复
whenToUse: 拿到二进制、库、安装包、.NET/Java/JS 产物，先从磁盘静态恢复行为时
managed-by: dsh-purge-iron
---

# 静态逆向

目标是把一个不透明样本变成可验证的调用链与结构体，而不是只看字符串猜结论。

## 1. 建立样本卡

```text
SAMPLE=        # 绝对路径
SHA256=        # sha256sum / Get-FileHash
FORMAT=        # PE / ELF / Mach-O / APK / JAR / DLL / .NET / WASM
ARCH=          # x86 / x64 / arm64 / ANYCPU
PACKER=        # 环境/签名/节区特征
ENTRY=         # OEP / main / 导出函数 / 启动类
```

- 计算哈希，保留原件；所有解包、重命名、补丁都写到派生目录。
- 用 `file`、`diec`（Detect It Easy）、`pestudio`、`exiftool` 识别格式、编译器、打包器和签名。
- 检查节区/段名、熵、时间戳、资源、导入表、TLS 回调、调试目录与重定位。
- 先确认是不是托管代码：.NET 看 CLR 头，Java 看 `META-INF`/class，Electron 看 `app.asar`，Android 看 `AndroidManifest.xml`。

## 2. 快速定位行为

```bash
# 文件与哈希
sha256sum SAMPLE
file SAMPLE
strings -a -n 6 SAMPLE | sort -u > evidence/strings.txt
strings -el SAMPLE | sort -u > evidence/strings-utf16.txt

# PE 导入/导出与节区
objdump -x SAMPLE > evidence/pe-headers.txt
python - <<'PY'
import pefile
pe = pefile.PE("SAMPLE")
for entry in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):
    print(entry.dll.decode(errors="ignore"))
    for imp in entry.imports:
        print("  ", imp.name or imp.ordinal)
PY

# ELF 动态符号与重定位
readelf -h -S -l -s -r SAMPLE > evidence/elf.txt
```

- 对提示性字符串做交叉引用，而不是直接下结论。
- 关注：许可证文本、错误提示、URL、注册表键、文件名、加密算法名、序列化格式、更新地址。
- 对打包样本（UPX/VMProtect/.NET Reactor 等）先记录壳信息，再决定动态脱壳或静态还原。
- FLOSS 可用于恢复被混淆的字符串：`floss -n 6 SAMPLE`。

## 3. 从入口到关键路径

- 用 Ghidra、IDA、Binary Ninja 或 rizin 建工程，先标出 main、WinMain、DllMain、导出函数、TLS 回调和入口。
- 以用户可见行为为终点反推：输入框、错误弹窗、功能按钮、网络请求、文件读写。
- 对每个候选函数记录：

| 地址 | 偏移 | 角色 | 关键调用 | 证据 |
| --- | --- | --- | --- | --- |
| `ADDRESS` | `OFFSET` | 输入解析/校验/渲染 | `strcmp`、`memcmp`、`send` | 字符串 xref / 断点 |

- 对 C++ 还原 `this`、vtable、std::string、std::vector 的语义；对 Go/Rust 识别运行时与 panic 路径。
- 对 .NET 用 dnSpy/ILSpy 导出反编译工程；对 Java 用 jadx/CFR；对 Electron 解包 `resources/app.asar`。
- 校验逻辑通常集中在 `strcmp`/`memcmp`、哈希、RSA/ECC 验签、时间比较、机器码派生、返回值判断。把这些点列成检查点表。

## 4. 校验静态结论

- 每个“这是校验函数”的结论，至少给出一条静态证据（xref、常量、调用约定）+ 一条待验证假设。
- 不清楚的数据结构先按偏移/字段记录，不强行命名。
- 伪代码里标注调用约定、参数顺序、返回值含义和分支条件。
- 用重命名/注释固化发现，保留可复现的 Ghidra/IDA 数据库或脚本。
- 如果样本有完整性校验，列举校验范围、哈希位置和失败路径，避免后续补丁被覆盖。

## 5. 交付格式

```text
样本：SAMPLE（SHA-256 …）
格式/架构：
保护/打包：
关键路径：入口 → 解析 → 校验 → 状态 → 输出
关键地址：
  ADDRESS / OFFSET / 函数 / 证据
结构体与状态机：
静态结论与置信度：
待动态验证：
下一步命令：
```

不要把字符串列表当分析报告；每个结论都要能落到地址、偏移或调用关系上。
