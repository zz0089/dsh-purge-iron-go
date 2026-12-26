---
name: crack-keygen
description: 序列号/许可证生成：算法还原、校验和、非对称验签边界与测试向量
whenToUse: 需要理解或复现序列号、激活码、许可证文件、机器码绑定或离线签发算法时
managed-by: dsh-purge-iron
---

# 序列号与生成算法

生成算法的关键是还原“输入 → 编码 → 校验 → 输出”的确定性映射。先证明算法，再写实现；不要用样例硬编码。

## 1. 判定算法类型

- 纯对称/校验：固定字符集、分组、异或、CRC、Luhn、Base32/Base64、哈希截断。
- 机器绑定：MAC/磁盘/CPU/主板字段、安装 ID、盐值与拼接顺序。
- 非对称：RSA/ECDSA/Ed25519 许可证签名；private key 在服务端，本地只有公钥。
- 在线激活：服务端下发 token、nonce、设备证书、到期时间；本地仅缓存。
- 组合：本地校验格式，服务端校验签名/设备绑定/撤销状态。
- 先看导入表/字符串：`CryptVerifySignature`、`EVP_Verify`、`BCryptVerifySignature`、`SecTrust`、`RSA_verify`、`verify` 等。
- 对 .NET/Java 看 `RSACryptoServiceProvider`/`Signature`/`MessageDigest`；对 JS 看 `crypto`/`subtle`。

## 2. 静态与动态还原

- 从输入解析函数开始，记录长度、字符集、分隔符、大小写、填充、校验位。
- 在 Ghidra/IDA 中恢复编码/加密/哈希/比较的调用顺序，标注常量（多项式、盐、字母表、位移）。
- 用 x64dbg 在比较点断下，输入一个已知有效码，读出中间缓冲区与期望值。
- 用 Frida 在客户端关键函数上 Hook，输出输入/输出与调用栈。
- 对服务端请求记录 payload、签名、nonce、时间戳和响应；判断是否可离线推导。
- 画数据流：`SERIAL → 规范化 → 分组 → 变换 → 摘要/签名 → 比较/存储`。
- 区分“格式校验”和“授权校验”：格式正确不代表服务端接受。

## 3. 生成器实现

```python
# 算法骨架：把常量与步骤替换为还原后的实现
CHARSET = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ"
SALT = b"SALT"

def normalize(serial: str) -> str:
    return serial.strip().replace("-", "").upper()

def checksum(body: str) -> str:
    # 还原后的校验算法
    raise NotImplementedError

def generate(seed: int, groups: int = 4, width: int = 4) -> str:
    # 还原后的分组编码
    raise NotImplementedError
```

- 使用 `SERIAL`、`SEED`、`MACHINE_ID` 占位符；把固定常量集中管理。
- 用至少 3 组已知有效/无效样本做测试向量，验证每个中间步骤。
- 校验大小写、分隔符、填充位、字符集、长度上限和边界值。
- 对机器绑定生成器，明确哪些字段来自目标机器、哪些是盐/版本。
- 非对称场景：本地只能生成“格式正确但签名无效”的码，除非拿到私钥或客户端错误地使用了对称校验。不要伪装能伪造 RSA 签名。
- 如果必须替换客户端公钥，记录公钥位置、格式、长度、指纹，以及客户端是否做证书固定/完整性校验。

## 4. 验证与交付

```text
算法类型：
输入规范化：
分组/字符集：
固定常量/盐：
中间步骤与样例：
校验位/签名：
服务端依赖：
测试向量：
  输入 → 预期输出 → 实际输出
边界：
生成器路径：
验证命令：
限制：
```

- 用两个独立样本证明算法不是针对单个输入的特例。
- 签名场景必须明确“本地生成”与“服务端接受”的界限，并给出验签失败/成功的证据。
- 生成的许可证文件要保留原始格式（JSON/XML/二进制/注册表），记录编码和换行。
