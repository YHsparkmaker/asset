# 在线签发服务（asset-sign）

`资产盘点助手` 的核对证明由本服务在线签发：服务持有**私有根 CA**（星火智造 电子签章根证书，RSA-3072）与由它签发的**签名证书**（`O=星火智造, CN=星火智造`，RSA-2048），只接受“PDF 摘要 + 签发时间”并返回 PKCS#7 分离签名。**两级私钥都不出服务器**；浏览器端不生成或保存签发私钥。

- 运行时：Node.js 22+，零第三方依赖
- 默认监听：`127.0.0.1:8795`
- 接口前缀：`/api/`（生产由 nginx `asset.sparkmaker.online` 反向代理，同源 HTTPS）
- 签名格式：PKCS#7 SignedData（分离式，`adbe.pkcs7.detached`），签名证书 RSA-2048 / SHA-256
- 证书链（CMS 内嵌两张证书）：
  - 根证书：`O=星火智造, CN=星火智造 电子签章根证书`；BasicConstraints critical `CA:TRUE`；KeyUsage critical `keyCertSign, cRLSign`；有效期 15 年
  - 签名证书：`O=星火智造, CN=星火智造`；BasicConstraints critical `CA:FALSE`；KeyUsage critical `digitalSignature, nonRepudiation`；含 SKI/AKI；有效期 10 年
- 用于：导入台账后即可签发的 PDF 证明（核对数量、手动输入/扫码/手工标记/异常统计；未完成核对的资产按异常情况列示并附 “未核对（未登记）资产清单”；另有 “未登记条码清单”）

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查（生产 nginx 仅允许回环访问） |
| GET | `/api/signing-info` | 签名主体、根证书主体、两级证书 SHA-256 指纹、有效期、算法、预留 CMS 长度、服务器时间 |
| GET | `/api/signing-cert` | **公开**下载根证书 DER（`application/pkix-cert`）；仅含公钥证书，只能用于验签，无法据此签发；页脚“下载签发证书”使用该接口 |
| POST | `/api/sign` | **必须携带 `X-Sign-Passcode: <签发授权码>`**；请求体 `{"digest":"<32字节SHA-256的Base64>","issuedAt":<毫秒时间戳>}`；返回 `{"ok":true,"cms":"<Base64 DER>","cmsLength":N,"signingTime":"..."}`；未带/错误授权码返回 401，未配置 `SIGN_PASSCODE` 返回 503（fail-closed） |

- `digest` 必须是 32 字节的 SHA-256 摘要；服务只看到摘要，看不到台账或 PDF 内容。
- `issuedAt` 必须在服务器当前时间 ±10 分钟内；建议客户端使用 `/api/signing-info` 返回的 `serverTime`。
- 每 IP 每分钟最多 240 次请求，超出返回 429；签发授权码错误每 IP 每分钟最多 10 次，超出暂时返回 429；签名 POST 请求体 ≤4KB。
- 授权码以 SHA-256 哈希与请求头值做常量时间比较，不落日志；浏览器仅在本次签发请求的内存输入中发送，不保存、不写入 PDF、不进入 git。
- CMS 内 `certificates [0]` 同时包含签名证书与根证书；浏览器验签与 OpenSSL 都能完成链校验。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 只监听回环，由 nginx 反代 |
| `PORT` | `8795` | 源站端口 |
| `DATA_DIR` | `<sign-service>/data` | 密钥、证书、元数据目录（只能服务用户读写，700） |
| `SIGN_ORG` | `星火智造` | 根与签名证书 O；仅在首次生成身份时生效 |
| `SIGN_CN` | `星火智造` | 签名证书 CN（Acrobat 签名面板“签名者”显示此名）；仅首次生效 |
| `SIGN_ROOT_ORG` | 同 `SIGN_ORG` | 根证书 O；仅首次生效 |
| `SIGN_ROOT_CN` | `<SIGN_ORG> 电子签章根证书` | 根证书 CN；仅首次生效 |
| `SIGN_PASSCODE` | 无（空则禁止签发） | **签发授权码**；生产通过 `/opt/asset-sign/sign.env`（600，root）提供；建议至少 12 位随机；不要提交到仓库 |

> 身份生成后以 `data/meta.json` 和 `data/*.der` 为准，修改环境变量不会改写已有证书。要更换签发主体/重建根 CA，请备份并清空 `data/` 后重启（旧 PDF 仍凭内嵌旧证书验签）。

## 本地运行

```powershell
# 首次启动在 data/ 生成根 CA、签名证书与两份私钥（key.pem / root-key.pem，600）
$env:PORT='8795'; $env:SIGN_PASSCODE='本地测试用长授权码'; node sign-service/server.mjs

# 联调前端（把 /api/* 代理到本地签发服务）
$env:ASSET_SIGN_ORIGIN='http://127.0.0.1:8795'; npm start
```

自动化测试 `npm run test:e2e` 会自己在临时目录与随机端口启动本服务，生成临时 CA 链并测试签发、验签、篡改失败与根证书下载指纹一致。

## 生产部署（115-main，`systemd` + nginx）

文件位置：`/opt/asset-sign/server.mjs`，数据目录 `/opt/asset-sign/data/`。

`asset-sign.service`（见同目录文件）：

```ini
[Service]
User=www-data
Group=www-data
WorkingDirectory=/opt/asset-sign
Environment=HOST=127.0.0.1
Environment=PORT=8795
Environment=DATA_DIR=/opt/asset-sign/data
Environment=SIGN_ORG=星火智造
Environment=SIGN_CN=星火智造
Environment=SIGN_ROOT_CN=星火智造 电子签章根证书
EnvironmentFile=/opt/asset-sign/sign.env
ExecStart=/usr/local/bin/node /opt/asset-sign/server.mjs
```

`/opt/asset-sign/sign.env`（**root 所有，600**，不要写进仓库或静态站点）：

```bash
umask 077
printf 'SIGN_PASSCODE=%s\n' "$(openssl rand -base64 18 | tr -d '\n')" > /opt/asset-sign/sign.env
chmod 600 /opt/asset-sign/sign.env
# 查看/修改授权码（修改后需 systemctl restart asset-sign）：
# cat /opt/asset-sign/sign.env
```

权限：

```bash
chown -R www-data:www-data /opt/asset-sign/data
chmod 700 /opt/asset-sign/data
chmod 600 /opt/asset-sign/data/key.pem /opt/asset-sign/data/root-key.pem
```

nginx 已有 `/api/` 反代即可（`/api/signing-cert` 自动通过）；健康检查仅回环：

```nginx
location = /api/health { allow 127.0.0.1; deny all; proxy_pass http://127.0.0.1:8795; }
location ^~ /api/ { proxy_pass http://127.0.0.1:8795; ... client_max_body_size 8k; }
```

验证：

```bash
systemctl restart asset-sign && systemctl status asset-sign
curl -s http://127.0.0.1:8795/api/signing-info | python3 -m json.tool | head -30
curl -s https://asset.sparkmaker.online/api/signing-cert -o /tmp/sparkmaker-root.cer
openssl x509 -inform DER -in /tmp/sparkmaker-root.cer -noout -subject -issuer -dates -fingerprint -sha256
# 未带授权码应返回 401；带正确授权码可请求签名：
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://asset.sparkmaker.online/api/sign -H 'Content-Type: application/json' --data '{"digest":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","issuedAt":0}'
curl -s -X POST http://127.0.0.1:8795/api/sign -H 'Content-Type: application/json' -H "X-Sign-Passcode: $(sed -n 's/^SIGN_PASSCODE=//p' /opt/asset-sign/sign.env)" --data "{\"digest\":\"$(printf '\\0%.0s' {1..32} | base64 -w0)\",\"issuedAt\":$(($(date +%s%3N)))}" | head -c 120; echo
# 签名链与 CMS 独立验签：
openssl verify -CAfile /opt/asset-sign/data/root-cert.pem -purpose any /opt/asset-sign/data/cert.pem
openssl cms -verify -inform DER -in cms.der -content signed.bin -binary -noverify
```

## 旧版身份迁移

服务从旧版（仅 `key.pem`、`cert.der`、`cert.pem`、`meta.json`，自签名一级证书）升级后首次启动：

1. 检测到缺少 `root-cert.der`/`root-key.pem`/CA 链版 `meta.json`；
2. 将旧文件归档到 `data/legacy-selfsigned[-时间戳]/`；
3. 生成新的根 CA + 签名证书（新指纹），并开始用新链签发。旧 PDF 内嵌旧证书，浏览器验签继续有效；Acrobat 中旧 PDF 仍显示旧签名者“在线签发服务”。

## Acrobat 中显示“签名有效性未知”

本平台使用自建私有 CA，根证书默认不在 Adobe 受信任证书列表（AATL）。Acrobat 会提示“签名有效性未知 / 签名者身份未知，因为其未包含在可信证书列表中”，同时会显示“受该签名保护的版本内容未被修改”——这是正常的信任链提示，不是篡改。

一次性解决（单机）：

1. 在网站页脚点击 **下载签发证书**（或打开 `https://asset.sparkmaker.online/api/signing-cert`），得到 `星火智造_电子签章根证书.cer`。
2. 用 Acrobat 打开已签名 PDF → 签名面板 → 右键签名 → **显示签名属性** → **显示签名者证书** → **信任** → 将根证书添加为受信任证书（勾选“用于签署文档”/“信任用于签署的文档”）。
3. 回到签名面板重新验证签名，即显示“签名有效”，签名者为 **星火智造**。
4. 学校批量电脑：管理员可将根证书 DER 导入 Windows“受信任的根证书颁发机构”和“受信任人”（GPO 下发），并在 Acrobat 首选项→签名→验证→更多中勾选“Windows 集成：签名验证”。请先核对根证书 SHA-256 指纹后再部署。

> 根证书换发后旧根证书私钥只用于历史证书校验或再签发；旧 PDF 携带旧根证书仍可验证。把新根证书加入信任即可。

## 备份 / 轮换 / 回滚

- **备份**：备份整个 `data/`，尤其是 `key.pem`（签名私钥）、`root-key.pem`（根 CA 私钥）、`root-cert.der`、`cert.der`、`meta.json`；均仅 root 可读。丢失后重启会生成新根 CA 与新证书，指纹变化，旧 PDF 仍可凭内嵌旧链验签，但客户端需要重新信任新根证书。**私钥不进入 git**（`sign-service/data/` 已 ignored）。
- **签发授权码备份**：`/opt/asset-sign/sign.env`（600，root）；另外妥善保存一份，丢失后可在服务器重新生成并重启服务。
- **轮换**：停服务 → 备份并移走 `data/` →（可选调整 `SIGN_ORG/SIGN_CN/SIGN_ROOT_CN`）→ 启动服务生成新根 CA 与签名证书；在页面签发弹窗核对新指纹并下载新的根证书重新信任。
- **回滚**：恢复旧 `data/` 后重启 `asset-sign`；或仅回退 `server.mjs` 时需同时恢复对应的旧数据目录（旧格式没有 root 文件）。已签发 PDF 永远自包含证书链，不受服务端回滚影响。

## 安全说明

- 证书链为平台自建私有 CA（不是公共 CA/AATL 信任机构）。Acrobat 或第三方阅读器只有在信任根证书后才把签名状态显示为有效；浏览器页面验签不依赖系统信任库，会直接校验证书链签名并显示根证书指纹，供人工比对。
- **公开根证书不等于可签发**：根证书与签名证书都只含公钥；签发必须有服务器上的私钥 `key.pem`，且 `/api/sign` 强制校验 `SIGN_PASSCODE`。把根证书交给用户或全部电脑只是让它们能验证本平台签发的 PDF，不能据此伪造签名。签发授权码才是签发权限凭据，请只发给管理员/经办人；泄露后修改 `sign.env` 并重启服务即可立即作废旧授权码。
- 根证书私钥 `root-key.pem` 只用于签发签名证书，平时不参与在线请求；如担心暴露可离线保存并从在线目录移除（但需自行保管用于未来续签）。当前实现为方便自动生成/轮换将两把私钥都放在仅服务用户可读的 data 目录。
- 服务不保存台账、PDF 或签名记录；请求日志只记录摘要前 16 位十六进制与签发时间。接口只接收 32 字节摘要，有按 IP 限流；如需限制校外调用，可在 nginx 增加来源白名单或统一身份鉴权。
