<h1 align="center">onebot-status-helper </h1>
<p>
  <img alt="Version" src="https://img.shields.io/github/package-json/v/CaoMeiYouRen/onebot-status-helper.svg" />
  <a href="https://hub.docker.com/r/caomeiyouren/onebot-status-helper" target="_blank">
    <img alt="Docker Pulls" src="https://img.shields.io/docker/pulls/caomeiyouren/onebot-status-helper">
  </a>
  <a href="https://github.com/CaoMeiYouRen/onebot-status-helper/actions?query=workflow%3ARelease" target="_blank">
    <img alt="GitHub Workflow Status" src="https://img.shields.io/github/actions/workflow/status/CaoMeiYouRen/onebot-status-helper/release.yml?branch=master">
  </a>
  <img src="https://img.shields.io/badge/node-%3E%3D24.22.1-blue.svg" />
  <a href="https://github.com/CaoMeiYouRen/onebot-status-helper#readme" target="_blank">
    <img alt="Documentation" src="https://img.shields.io/badge/documentation-yes-brightgreen.svg" />
  </a>
  <a href="https://github.com/CaoMeiYouRen/onebot-status-helper/graphs/commit-activity" target="_blank">
    <img alt="Maintenance" src="https://img.shields.io/badge/Maintained%3F-yes-green.svg" />
  </a>
  <a href="https://github.com/CaoMeiYouRen/onebot-status-helper/blob/master/LICENSE" target="_blank">
    <img alt="License: MIT" src="https://img.shields.io/github/license/CaoMeiYouRen/onebot-status-helper?color=yellow" />
  </a>
</p>


> 转换 onebot 的 /get_status 接口的状态码

## 🏠 主页

[https://github.com/CaoMeiYouRen/onebot-status-helper#readme](https://github.com/CaoMeiYouRen/onebot-status-helper#readme)


## 📦 依赖要求


- node >=24.22.1

## 🚀 安装

```sh
npm install
```

## 👨‍💻 使用

```sh
npm run start
```

`/status_forward` 接口支持 GET/POST：

```sh
# GET
curl 'http://localhost:3000/status_forward?baseUrl=http://127.0.0.1:5700&token=your-token'

# POST（推荐，token 不进入 URL 与代理日志）
curl -X POST 'http://localhost:3000/status_forward' \
  -H 'Content-Type: application/json' \
  -d '{"baseUrl":"http://127.0.0.1:5700","token":"your-token"}'
```

> 上面的示例指向本机/局域网 Bot；默认会阻断私网，需要设置 `BLOCK_PRIVATE_NETWORK=false` 才能访问。公网目标无需调整。

## 🔐 安全配置

`/status_forward` 会以服务端身份请求调用方指定的上游地址，默认已收紧：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BLOCK_PRIVATE_NETWORK` | `true` | 拒绝回环、私网、链路本地、云元数据等目标；只有访问局域网 OneBot 时才设为 `false`。 |
| `AUTH_TOKEN` | 未设置 | 设置后请求必须携带 `Authorization: Bearer <AUTH_TOKEN>`。公网部署建议设置。 |
| `ALLOWED_HOSTS` | 未设置 | 上游主机白名单，逗号分隔，支持 `*.example.com` 与 `host:port`。 |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW` | `120` / `60000` | 单客户端固定窗口限流，`0` 关闭。 |
| `MAX_CONCURRENCY` | `64` | 全局并发上限，`0` 关闭。 |
| `MAX_BODY_SIZE` | `1048576` | 请求体字节上限。 |
| `MAX_UPSTREAM_BYTES` | `1048576` | 上游响应体字节上限。 |
| `MAX_REDIRECTS` | `3` | 上游重定向最大跳数。 |

注意：

- 访问日志只记录 `method + path`，不记录 query，因此不会把 `token` / `baseUrl` 写入日志；仍建议优先使用 POST。
- 响应只返回 `action`、`message`、`online`（错误时附 `status` / `retcode`），不再回显上游原始响应体。
- 部署在反向代理后时，限流依赖 `CF-Connecting-IP` / `X-Forwarded-For` / `X-Real-IP`；直连暴露时这些头可被伪造，限流仅用于缓解滥用。
- Docker 镜像默认以非 root 用户运行，`docker-compose.yml` 默认把日志交给 Docker 轮转；需要文件日志时设置 `LOGFILES=true` 并挂载可写目录。

## 🛠️ 开发

```sh
npm run dev
```

## 🔧 编译

```sh
npm run build
```

## 🧪 测试

```sh
npm run test
```

## 🔍 Lint

```sh
npm run lint
```

## 💾 Commit

```sh
npm run commit
```


## 👤 作者


**CaoMeiYouRen**

* Website: [https://blog.cmyr.ltd/](https://blog.cmyr.ltd/)

* GitHub: [@CaoMeiYouRen](https://github.com/CaoMeiYouRen)


## 🤝 贡献

欢迎 贡献、提问或提出新功能！<br />如有问题请查看 [issues page](https://github.com/CaoMeiYouRen/onebot-status-helper/issues). <br/>贡献或提出新功能可以查看[contributing guide](https://github.com/CaoMeiYouRen/onebot-status-helper/blob/master/CONTRIBUTING.md).

## 💰 支持

如果觉得这个项目有用的话请给一颗⭐️，非常感谢

<a href="https://afdian.com/@CaoMeiYouRen">
  <img src="https://oss.cmyr.dev/images/202306192324870.png" width="312px" height="78px" alt="在爱发电支持我">
</a>


## 🌟 Star History

[![Star History Chart](https://api.star-history.com/svg?repos=CaoMeiYouRen/onebot-status-helper&type=Date)](https://star-history.com/#CaoMeiYouRen/onebot-status-helper&Date)

## 📝 License

Copyright © 2025 [CaoMeiYouRen](https://github.com/CaoMeiYouRen).<br />
This project is [MIT](https://github.com/CaoMeiYouRen/onebot-status-helper/blob/master/LICENSE) licensed.

***
_This README was generated with ❤️ by [cmyr-template-cli](https://github.com/CaoMeiYouRen/cmyr-template-cli)_
