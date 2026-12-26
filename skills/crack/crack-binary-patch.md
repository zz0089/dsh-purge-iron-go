---
name: crack-binary-patch
description: 二进制补丁：条件跳转、指令替换、代码 caves、重定位、校验和与签名修复
whenToUse: 已定位校验点，需要在 PE/ELF/Mach-O/.NET/Java 产物上做最小可回滚改动时
managed-by: dsh-purge-iron
---

# 二进制补丁实验

一次只验证一个假设。补丁前后都保留哈希、字节、启动日志和行为证据。

## 1. 补丁前

```text
SAMPLE=
SHA256=
ARCH=
OFFSET=            # 文件偏移
RVA=               # 相对虚拟地址（如适用）
ORIGINAL_BYTES=
PATCHED_BYTES=
```

- 复制原件到 `original/`，补丁写到 `work/`。
- 用 `rizin`/`radare2`、Ghidra、IDA、x64dbg 确认：
  - 指令边界（不要从中间改坏下一条指令）
  - 调用约定与栈平衡
  - 重定位、相对跳转和代码洞可用空间
  - 校验和、签名、PE 校验、CRC、自校验
- 记录补丁点所属函数、分支含义、上游调用者和失败路径。
- 对 PE 用 `pefile`/`lief` 检查节区权限、重定位和校验和；对 ELF 用 `readelf -l -S -r`。

## 2. 最小改动模式

| 目标 | 常用改法 | 注意 |
| --- | --- | --- |
| 强制走成功分支 | 改条件跳转为 `JMP`/`NOP` | 确认失败路径没有必做初始化 |
| 强制返回成功 | 改函数末尾返回值 | 检查调用者是否还读 out 参数 |
| 跳过检查函数 | `CALL` → `NOP` 序列 | 对齐和栈平衡 |
| 改变比较值 | 修改立即数/常量 | 检查后续校验和与缓存 |
| 注入小逻辑 | 代码洞 + `JMP` 往返 | 不要覆盖数据；修复相对偏移 |
| 去掉提示/锁 | 改字符串或分支 | 可能只影响 UI，不影响功能权限 |

- x64dbg 中先改内存验证分支，再在文件上落字节；避免猜。
- 对 C++/Go/Rust 程序注意 vtable、panic 与内联；不要只改符号名。
- 对 .NET 用 dnSpy 修改 IL，记录模块与 token；对 Java 用 smali/ASM，保留 `META-INF` 与签名重打包流程。
- 对 ARM64 注意固定长度指令、`B`/`CBZ` 偏移范围、literal pool。
- 如果必须增加代码，优先找可执行 cave；不要覆盖 `.data`、GOT 或重定位表。
- 补丁完成后重算 PE checksum；需要代码签名时，记录签名/自签名流程，但不要伪称绕过服务端校验。

## 3. 校验和与表面修复

- PE：`lief` 可更新 checksum；同时检查 Authenticode 签名是否被破坏。
- ELF：检查 `.note.gnu.build-id`、`DT_HASH/GNU_HASH`、RELRO/`BIND_NOW`。
- Mach-O：检查 `LC_CODE_SIGNATURE`、页哈希和 `codesign --verify`。
- Java/Android：修改 DEX/资源后需 `zipalign`/重新签名；记录原签名与重打包后的签名。
- .NET：强名称签名与 NuGet 签名分开处理；记录公钥 token。
- 若程序启动后自校验，定位校验范围和哈希位置，先让校验通过，再验证目标功能。

## 4. 回归

- 冷启动、热重启、离线、在线、错误输入、过期/无效许可证、机器码变化。
- 检查崩溃、线程退出、UI 假成功、缓存污染和更新覆盖。
- 检查补丁是否影响其他功能；保存调用栈和日志。
- 记录原文件与补丁文件的 SHA-256、diff 和还原命令。
- 如果补丁不稳定，回退到原件，保留失败日志，不要叠加猜测。

## 5. 交付

```text
补丁目标：
文件：SAMPLE（SHA-256）
架构/格式：
偏移：OFFSET / RVA
原始字节：ORIGINAL_BYTES
修改字节：PATCHED_BYTES
为什么改：分支/返回值/常量语义
校验和/签名处理：
验证结果：冷启动/重启/边界/回归
回滚：cp original/SAMPLE work/SAMPLE
残留限制：
```
