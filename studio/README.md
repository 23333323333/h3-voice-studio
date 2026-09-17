# H3 长视频工作室

两个完整网站：
成片网站 http://127.0.0.1:9906 ：只做构思、素材、分段、入队、下载。没有设置表单，没有开机关机。
管理网站 http://127.0.0.1:9907 ：登录后管文字中转站、运行设置、功能开关、开机/关机、单卡队列。
段数跟口播走，不锁 6 段。H3 并发固定 1。直接 /api/submit 已关闭。思维消融不在成片页。
两站共用一台 H3 GPU 和一份运行设置，所以管理网站保存后立刻作用于成片网站。不是两套互不相干的渲染后端。
磁盘上已有 mp4 的任务会回填为已成片并进入播放器。停止只对队列中或进行中的任务生效。/api/status 先探 Comfy，AutoDL 超时只显示一行，不倒 traceback。

启动成片台： node studio/server.mjs
启动管理后台： node studio/admin-server.mjs
首次启动管理后台会打印一次性账号密码，磁盘只存哈希。可用 H3_ADMIN_USER / H3_ADMIN_PASSWORD 覆盖。
测试： node --test studio/runtime-queue.test.mjs studio/admin-features.test.mjs studio/relay-settings.test.mjs studio/pipeline-operator.test.mjs
文字中转站对照 9891：Base URL、API Key、同步 /v1/models。密钥只存服务端加密文件，页面不回显。规划后端选 openai-relay 后，生成分段走中转站。
