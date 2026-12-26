---
name: reverse-protocol-analysis
description: 协议逆向：抓包、TLS 解密、字段推断、序列化格式与重放验证
whenToUse: 客户端与服务端通信、私有二进制协议、WebSocket/gRPC 或加密流量需要还原时
managed-by: dsh-purge-iron
---

# 协议逆向

先建立可重复的抓包与会话基线，再把字段、编码、校验和状态机逐层拆开。不要在没有基线的情况下改包。

## 1. 采集与定位

```text
HOST=
PORT=
CLIENT=
TRANSPORT=      # TCP / UDP / TLS / WebSocket / gRPC / 自定义帧
CREDENTIAL=     # TOKEN / COOKIE / 证书 / 客户端密钥
CAPTURE=        # evidence/capture.pcap
```

```bash
# 全量抓包（受控环境）
tcpdump -i INTERFACE -s 0 -w evidence/capture.pcap host HOST and port PORT
tshark -r evidence/capture.pcap -q -z conv,tcp

# 仅 HTTP/TLS 元数据
tshark -r evidence/capture.pcap -Y 'tls.handshake.type == 1' -T fields -e tls.handshake.extensions_server_name -e ip.dst
```

- 识别连接建立、认证、业务请求、心跳、错误响应和关闭流程。
- 记录 TLS 版本、证书、SNI、ALPN；看是否双向认证或证书固定。
- HTTP 优先用 mitmproxy/Burp/Charles 代理；确认客户端是否校验证书。
- TLS 客户端密钥日志：给目标设置 `SSLKEYLOGFILE=evidence/tls-keys.log`，再让 Wireshark 解密。
- 原生客户端可 Hook `SSL_write`/`SSL_read`、BoringSSL、Schannel 或 `send`/`recv`，先打印明文长度与前缀，再决定是否全量记录。

## 2. 帧与字段推断

- 先看长度字段：1/2/4 字节、大小端、是否包含头。
- 看魔数、版本、消息 ID、序列号、分片标志、校验和、压缩标志。
- 对同一操作抓两次，对比仅变化的字段；再改变输入，观察哪些字节跟输入长度/内容相关。
- 区分“字段”和“会话状态”：时间戳、nonce、序列号、随机填充会掩盖真实差异。
- 对 Base64/Hex/Protobuf/MessagePack/CBOR 先识别编码，再解析结构。
- Protobuf 可用 `protoc --decode_raw` 做初筛；gRPC 需看 HTTP/2 头、路径与方法；WebSocket 看帧类型、掩码和消息边界。
- 对加密载荷，先确认密钥来源：硬编码、握手派生、设备绑定、服务端下发、系统密钥库。Hook 密钥建立函数比盲猜算法更快。

## 3. TLS / 证书固定处理

- 先确认固定对象：是证书、公钥、SPKI 哈希还是 CA 集合。
- Java/Android：检查 `TrustManager`、`NetworkSecurityConfig`、OkHttp `CertificatePinner`、X509TrustManager。
- iOS：检查 `SecTrustEvaluate`、AFNetworking/NSURLSession 的 `pinning` 回调、Info.plist ATS。
- Windows/.NET：检查 `ServicePointManager.ServerCertificateValidationCallback` 与 WinHTTP 证书校验。
- 动态 Hook 只应改变当前测试进程的校验结果，记录 hook 位置、原始返回值与绕过后的连接证据。
- 有双向认证时，记录客户端证书来源和使用范围；不要假设能直接重放其他设备流量。

## 4. 重放与协议模型

- 抓一条成功请求与一条失败请求，剥离时间戳/随机数后比较。
- 用 Python 写最小重放器，把可变字段集中到 `PARAMS`/`TOKEN` 占位符；先复现成功，再改一个字段。
- 对序列化格式记录：字段名/编号、类型、长度、默认值、是否可选。
- 对状态机记录：前置条件、请求序列、服务端返回、失败分支、重试/幂等策略。
- 用至少两条独立会话验证字段推断；只靠一条抓包容易把会话随机值当常量。
- 对协议不一致/错误处理做边界测试：空长度、超长、负数、截断包、重复字段、未知消息 ID。

```python
# 最小重放器骨架：先确认成功，再做单字段变异
import requests
HOST = "HOST"
session = requests.Session()
session.headers.update({"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
r = session.post(f"https://{HOST}/ENDPOINT", json={"field": "value"}, timeout=10)
print(r.status_code, r.text[:500])
```

## 5. 交付

```text
协议：HOST:PORT / TLS / WS / gRPC / 自定义
帧结构：偏移 0..n，字段名，类型，长度，字节序
编码/压缩/加密：
认证与固定：
状态机：
已重放请求：
字段证据（成功/失败对照）：
异常与边界：
下一步验证：
```

每个字段结论都要有抓包序号或明文/密文对照；无法确认的字段标为“未知”，不要强行命名。
