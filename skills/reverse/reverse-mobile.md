---
name: reverse-mobile
description: 移动端逆向：APK/IPA 解包、组件与原生库、Frida 插桩、加固与证书固定
whenToUse: 需要分析 Android APK/AAB 或 iOS IPA，定位客户端逻辑、接口、证书固定或本地校验时
managed-by: dsh-purge-iron
---

# 移动端逆向

移动端分析的核心是“壳/加固 → 入口组件 → Java/Kotlin/Swift/ObjC → JNI/原生库 → 网络与本地存储”。每一步都要留下可重放证据。

## 1. 样本卡与解包

```bash
# Android
apksigner verify --print-certs SAMPLE.apk
aapt2 dump badging SAMPLE.apk
apktool d -f -o work/apktool SAMPLE.apk
jadx -d work/jadx --show-bad-code SAMPLE.apk

# 原生库与资源
unzip -l SAMPLE.apk | sed -n '1,160p'
readelf -h work/jadx/resources/lib/arm64-v8a/libnative.so
strings -a work/jadx/resources/lib/arm64-v8a/libnative.so | sort -u

# iOS
unzip -l SAMPLE.ipa | sed -n '1,80p'
class-dump -H Payload/App.app/App -o work/headers
otool -L Payload/App.app/App
```

- 记录包名、版本、签名证书、最低系统版本、ABI、加固厂商、是否可调试、是否允许明文流量。
- Android：检查 `AndroidManifest.xml` 的 exported 组件、deep link、权限、`networkSecurityConfig`、`usesCleartextTraffic`。
- iOS：检查 `Info.plist` 的 URL Scheme、Associated Domains、ATS、`UIFileSharingEnabled`。
- 先确认是不是 React Native / Flutter / Unity / Cordova，避免在错误的层浪费时间。

## 2. Java/Kotlin 与组件面

- `jadx` 全局搜索：`http`、`https`、`api`、`token`、`secret`、`sign`、`encrypt`、`decrypt`、`WebView`、`JavascriptInterface`。
- 导出 Activity/Service/Receiver/Provider 逐个记录 intent extra、权限和 URI 处理逻辑。
- Deep Link 与 WebView：检查 URL 白名单、`loadUrl`、`addJavascriptInterface`、文件访问、Intent 重定向。
- 本地存储：`shared_prefs`、SQLite、Realm、MMKV、KeyStore、缓存文件。记录路径、加密方式、密钥来源。
- 网络栈：OkHttp Interceptor、Retrofit、HttpURLConnection；检查自定义 `TrustManager`、`HostnameVerifier`、证书固定和请求签名。
- 定位 Root/模拟器/调试检测：`isRooted`、`frida`、`su`、`Build.TAGS`、包管理器检查；对照调用栈确认是否影响目标路径。
- 加固：查看 `libjiagu`、`libshell`、`libprotect` 或壳入口；优先通过内存 dump / 运行时加载类来获取 DEX，而不是静态猜。

## 3. 原生层

```bash
# 定位 JNI 注册与导出
nm -D libnative.so | grep -E 'Java_|JNI_OnLoad|RegisterNatives'
objdump -d libnative.so > evidence/native.asm
rizin -A libnative.so
```

- `JNI_OnLoad` 中常见 `RegisterNatives`，从函数表和签名入手定位 native 方法。
- 关注 `strcmp`/`memcmp`、AES/RSA/ECC、签名计算、设备指纹、反调试 (`ptrace`、`/proc/self/status`、`TracerPid`)。
- ARM64 参数在 `x0..x7`，注意 JNIEnv 与 jobject 的前两个参数。
- 混淆的 JNI 名称可用 Frida `Module.enumerateExports` 和调用栈反查。
- 与网络协议技能配合，Hook `SSL_write/SSL_read` 或 `BoringSSL` 导出函数获取明文。

## 4. Frida 工作流

```javascript
Java.perform(function () {
  const C = Java.use("com.example.app.NetworkClient");
  C.sign.implementation = function (body) {
    const out = this.sign(body);
    console.log("sign", body, "=>", out);
    return out;
  };
});
```

```bash
frida -U -f PACKAGE -l hooks.js --no-pause
frida -U -n APP -l hooks.js
objection -g PACKAGE explore
```

- 先枚举类/方法，再 Hook；不要一次注入大量脚本导致崩溃。
- SSL pinning：定位 `TrustManager`/`CertificatePinner`/`SecTrustEvaluate`，优先替换单个方法并记录原始实现。
- Root/调试检测：定位检测方法，记录返回值和调用者，不要全局隐藏所有文件/进程。
- 原生 Hook 用 `Interceptor.attach(Module.getExportByName(...))`；记录模块基址、偏移与调用栈。
- 加固应用可能需要先脱壳或使用运行时类加载；记录每一步的环境与版本。

## 5. 交付

```text
样本/版本/签名：
保护与壳：
入口组件与导出面：
关键类/方法：
原生库与关键偏移：
网络与证书固定：
本地存储与密钥：
动态 Hook 证据：
已确认/待验证：
复现命令与脚本路径：
```

不要在未确认环境的情况下把“加固”当作不可分析；也不要把单个字符串当成接口证据。
