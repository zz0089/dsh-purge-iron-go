---
name: reverse-dynamic-analysis
description: 动态逆向：调试器、内存布局、API/网络监视、Hook 与反调试验证
whenToUse: 静态路径已定位但语义、运行时参数、缓冲区或反调试行为需要实测时
managed-by: dsh-purge-iron
---

# 动态逆向

动态分析用来确认静态推断，不是盲目打断点。先写清要观察的行为，再选择最小探针。

## 1. 基线与环境

```text
TARGET=        # 可执行文件或进程
ARGS=          # 启动参数
ARCH=          # x86 / x64 / arm64
HOST=          # 虚拟机 / 物理机 / 容器
WATCH=         # 要观察的 API、函数、内存区域或网络端点
```

- 用干净快照启动，记录系统时间、样本哈希、模块哈希、ASLR/PIE 状态和加载基址。
- 先在未修改状态下复现目标行为，保存进程输出、窗口状态、网络请求和文件变化。
- 记录模块加载顺序、线程创建、异常与退出码；这些是后续断点的坐标系。
- 调试器、注入器、Hook 框架和样本位数必须一致。

## 2. 调试器与断点

**Windows：x64dbg / WinDbg**

```text
# 常用命令（WinDbg）
lm                  # 模块与基址
!peb                # 进程环境块
bp module!Function  # 函数断点
ba r4 ADDRESS       # 内存访问断点
g                   # 继续
r                   # 寄存器
dq ADDRESS L20      # 查看内存
```

**Linux / macOS：gdb / lldb**

```bash
gdb -q ./TARGET
(gdb) set args ARGS
(gdb) starti
(gdb) info sharedlibrary
(gdb) b *0xADDRESS
(gdb) x/32gx $rsp
(gdb) catch syscall write
```

- 断点优先落在输入解析、比较函数、网络发送、文件写入和错误分支。
- 对 `strcmp`/`memcmp`/`strncmp` 在下断前后比对操作数，确认比较的是哪一段输入。
- 对返回布尔值的校验函数，分别观察真/假分支的调用者和最终状态。
- 在发生崩溃或异常时保存寄存器、栈、模块基址和访问地址，不要只记录“崩了”。

## 3. API、内存与 Hook

- Windows：API Monitor、Process Monitor、Process Explorer、ETW；观察文件、注册表、网络、进程和线程。
- 跨平台 Frida：

```javascript
// 打印函数参数与返回值；先在小范围验证
Interceptor.attach(Module.getExportByName(null, "strcmp"), {
  onEnter(args) {
    this.a = args[0].readUtf8String();
    this.b = args[1].readUtf8String();
  },
  onLeave(ret) {
    console.log(JSON.stringify({ a: this.a, b: this.b, ret: ret.toInt32() }));
  },
});
```

```bash
frida -f ./TARGET --no-pause -l hook.js
frida -n TARGET -l hook.js
```

- Java/Android：`frida -U -f PACKAGE -l hook.js`；.NET：dnSpy 调试或 Harmony；Electron：`--inspect`。
- 对内存缓冲区记录地址、长度、字节和所属模块；需要时转储到 `evidence/mem-<address>.bin`。
- 对收发包记录 TLS/明文、方向、时间戳和线程，先做协议层对照。
- 只用必要的 Hook；全局替换 API 容易制造假象。

## 4. 常见保护与验证

| 现象 | 验证方式 | 处理 |
| --- | --- | --- |
| 反调试 | 调试器附加后进程退出/行为变化 | 对比断点命中与退出路径；查 `IsDebuggerPresent`、`ptrace`、时序检查 |
| 反虚拟机 | 设备名、MAC、进程、注册表、CPUID 特征 | 记录环境指纹，判断是否影响目标行为 |
| 完整性校验 | 修改后启动失败、哈希/签名报错 | 找到校验函数与校验范围，记录原始值 |
| 代码加密/自解密 | 入口先解密再跳转 | 在 OEP 或解密完成后转储，修复节区/导入表 |
| 反 Hook | 内联校验、函数前字节检查 | 先定位检查点，再选择最小修改 |

- 脱壳后记录 OEP、转储方式、重建导入表的步骤和校验结果。
- 如果目标在调试器下拒绝运行，优先理解检测点，不要直接改系统全局配置。
- 反调试/反虚拟机结论要给出具体检测 API 或检查位置，不能只凭“感觉”。

## 5. 对比与交付

- 同一输入、同一环境，比较基线运行与 Hook/调试运行的行为差异。
- 记录运行时参数、返回值、内存变化和网络流量；用 `ADDRESS`/`OFFSET`/`SERIAL` 关联静态分析。
- 结束前恢复环境、终止调试器、清理临时文件，说明哪些结论已确认、哪些仍未验证。

```text
观察目标：
断点/Hook 位置：
运行时证据：
与静态分析的差异：
已确认结论：
待验证项：
复现命令：
```
