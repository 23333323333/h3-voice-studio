# H3 口播成片 / 管理 部署包

两个完整网站，共用一张 H3 GPU 和一份运行设置。

- 成片网站 http://127.0.0.1:9906/ ：构思、素材池、分段、预检、入队、下载。没有设置表，没有开机按钮。
- 管理网站 http://127.0.0.1:9907/ ：登录后管文字中转站、运行设置、功能开关、开机/关机、单卡队列。

## 环境

- Node.js 18+（只用标准库，不要 npm install）
- Python 3 + `pip install -r requirements.txt`
- 本机端口 9906、9907

## 配置

1. 复制 `.env.example` 为 `.env`
2. 填 `AUTODL_TOKEN`
3. 不要把填好的 `.env` 再打进公开包

`H3_ENDPOINT` 是这台实例的 Comfy 地址。实例 UUID 默认 `pro-78921eb593e3`，可用 `H3_INSTANCE` 覆盖。

## 启动

在本目录打开两个终端：

```
.\start-film.ps1
.\start-admin.ps1
```

或：

```
node studio/server.mjs
node studio/admin-server.mjs
```

首次打开管理网站，看管理终端里打印的一次性密码。也可用 `H3_ADMIN_USER` / `H3_ADMIN_PASSWORD` 指定。

成片网站点「入队并渲染」时，如果实例是关机状态，后端会开机并等待 H3 节点。只打开网站、做分段/预检不会开机。

## 校验

```
node --test studio/runtime-queue.test.mjs studio/admin-features.test.mjs studio/relay-settings.test.mjs studio/pipeline-operator.test.mjs studio/media-assets.test.mjs
```

打开成片网站应看到构思/素材，没有设置表，没有开机按钮。关机时状态条应是「已关机 / Comfy 未连接」，不能出现 404 整页。

## 不要写入这个目录后还拿去分发的东西

- `.env`、Token、API Key
- `studio/admin-account.json`、`studio/relay-secret.json`
- `studio/jobs/*.mp4`、`studio/uploads/`
