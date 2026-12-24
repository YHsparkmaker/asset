# 在线签发服务（asset-sign）

`资产盘点助手` 的 PDF 防篡改证明由本服务在线签发：服务持有 RSA-2048 私钥与自签名 X.509 证书，只接受“PDF 摘要 + 签发时间”并返回 PKCS#7 分离签名。**私钥不出服务器**，浏览器端不再生成或保存私钥。

- 运行时：Node.js 22+，零第三方依赖
- 默认监听：`127.0.0.1:8795`
- 接口前缀：`/api/`（生产由 nginx `asset.sparkmaker.online` 反向代理，同源 HTTPS）
- 签名格式：PKCS#7 SignedData（分离式，`adbe.pkcs7.detached`），RSA-2048 / SHA-256
- 证书主体：`O=星火智造, CN=在线签发服务`（自签名，KeyUsage: digitalSignature, nonRepudiation）
- 用于：导入台账后即可签发的 PDF 证明（核对数量、手动输入/扫码/手工标记/异常统计；未完成核对的资产按异常情况列示并附 “未核对（未登记）资产清单”，同样可正常签发；另有 “未登记条码清单”）

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查（生产 nginx 仅允许回环访问） |
| GET | `/api/signing-info` | 签发主体、证书指纹、有效期、签名算法、预留 CMS 长度、服务器时间 |
| POST | `/api/sign` | 请求体 `{"digest":"<32字节SHA-256的Base64>","issuedAt":<毫秒时间戳>}`；返回 `{"ok":true,"cms":"<Base64 DER>","cmsLength":N,"signingTime":"..."}` |

- `digest` 必须是 32 字节的 SHA-256 摘要；服务只看到摘要，看不到台账或 PDF 内容。
- `issuedAt` 必须在服务器当前时间 ±10 分钟内（防止重放旧时间）；建议客户端使用 `/api/signing-info` 返回的 `serverTime`。
- 每 IP 每分钟最多 240 次请求，超出返回 429；接口只接受 JSON ≤ 4KB。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 只监听回环，由 nginx 反代 |
| `PORT` | `8795` | 源站端口 |
| `DATA_DIR` | `<sign-service>/data` | 私钥、证书、元数据目录（只能服务用户读写） |
| `SIGN_ORG` | `星火智造` | 仅在首次生成身份时写入证书与落盘元数据；之后以 `data/meta.json` 为准 |
| `SIGN_CN` | `在线签发服务` | 证书 CN（显示为“在线签发服务”，电子章显示“在线签发服务专用章”） |

> 修改 `SIGN_ORG` / `SIGN_CN` 不会改写已生成的证书；要更换签发主体，请先备份 `data/`，再清空目录重启服务（会生成新密钥，指纹变化，旧 PDF 仍可凭内嵌旧证书验签）。

## 本地运行

```powershell
# 首次启动会在 data/ 生成 key.pem、cert.pem、cert.der、meta.json
$env:PORT='8795'; node sign-service/server.mjs

# 联调前端（把 /api/* 代理到本地签发服务）
$env:ASSET_SIGN_ORIGIN='http://127.0.0.1:8795'; npm start
```

自动化测试 `npm run test:e2e` 会自己在临时目录与随机端口启动本服务。

## 生产部署（115-main，`systemd` + nginx）

文件位置：`/opt/asset-sign/server.mjs`，数据目录 `/opt/asset-sign/data/`。

```ini
# /etc/systemd/system/asset-sign.service
[Unit]
Description=Asset Check Online Signing Service
After=network.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/opt/asset-sign
Environment=HOST=127.0.0.1
Environment=PORT=8795
Environment=DATA_DIR=/opt/asset-sign/data
Environment=SIGN_ORG=星火智造
Environment=SIGN_CN=在线签发服务
ExecStart=/usr/local/bin/node /opt/asset-sign/server.mjs
Restart=always
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=full
ReadWritePaths=/opt/asset-sign/data

[Install]
WantedBy=multi-user.target
```

权限：

```bash
chown -R www-data:www-data /opt/asset-sign/data
chmod 700 /opt/asset-sign/data
chmod 600 /opt/asset-sign/data/key.pem
```

nginx（在 `asset.sparkmaker.online` 的 HTTPS server 中加入）：

```nginx
location = /api/health {
    allow 127.0.0.1; deny all;
    proxy_pass http://127.0.0.1:8795;
}
location ^~ /api/ {
    proxy_pass http://127.0.0.1:8795;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_connect_timeout 3s;
    proxy_read_timeout 10s;
    proxy_send_timeout 10s;
    client_max_body_size 8k;
}
```

验证：

```bash
systemctl status asset-sign
curl -s http://127.0.0.1:8795/api/health
curl -s https://asset.sparkmaker.online/api/signing-info
# 独立验签（可选）：openssl cms -verify -inform DER -in cms.der -content signed.bin -binary -noverify
```

## 备份 / 轮换 / 回滚

- **备份**：备份 `data/`（`key.pem` 是签名私钥，`cert.der`、`meta.json` 需与它一起保留）；丢失后重启会生成新密钥与新指纹，旧 PDF 依然可用其内嵌旧证书验签，但新签发证明的指纹会变化。
- **轮换**：停服务 → 备份并移走 `data/` → 设置新的 `SIGN_ORG`/`SIGN_CN` → 启动服务生成新身份；在页面“签发”弹窗核对新指纹并公告。
- **回滚**：恢复旧 `data/` 后重启 `asset-sign`；服务不保存任何台账或签发记录，回滚不影响前端静态站点与已有 PDF。
- **故障**：服务不可用时页面“签发”弹窗会显示“在线签发服务不可用”，签发按钮禁用；已有 PDF 的验签在本机完成，不受服务影响。

## 安全说明

- 证书为平台自签名证书，不是公共 CA 签发；验签结果证明文件由持有该证书私钥的服务签发且签发后未被修改，接收方应比对页面显示的签发主体与证书指纹。
- 签发接口按 IP 限流，仅接收摘要；如需限制校外调用，可在 nginx 增加来源网段白名单或统一身份鉴权。
- 证书主体默认 `星火智造 / 在线签发服务`，电子章署名“星火智造”。
