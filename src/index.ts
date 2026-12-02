import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { name } from '../package.json'
import { PORT, securityWarnings } from './env'
import app from './app'
import logger from './middlewares/logger'

let exiting = false

/**
 * 记录错误后以非 0 退出，交给 Docker 的 restart 策略重启。
 * 不能只记录不退出：容器会“活着但不可用”，比直接重启更难发现。
 */
function exitWithFatal(source: string, error: unknown) {
    if (exiting) {
        return
    }
    exiting = true
    const detail = error instanceof Error ? (error.stack || error.message) : String(error)
    const message = `[fatal] ${source}: ${detail}`
    try {
        logger.error(message)
    } catch {
        // 忽略日志组件自身的异常
    }
    try {
        // 即使 winston 写日志失败，也要保证错误出现在 docker logs 里
        process.stderr.write(`${message}\n`)
    } catch {
        // 忽略 stderr 写入异常
    }
    process.exit(1)
}

process.on('uncaughtException', (error) => exitWithFatal('uncaughtException', error))
process.on('unhandledRejection', (reason) => exitWithFatal('unhandledRejection', reason))

// nodejs 运行时添加 静态文件服务。vercel 会自动挂载 public 文件夹为静态文件目录，所以无需添加
app.get('/*', serveStatic({ root: './public' }))

const server = serve({
    fetch: app.fetch,
    port: PORT,
}, () => {
    // 只有 listen 成功后再打印，避免端口被占用时误报“启动成功”
    logger.info(`${name} 启动成功，访问地址：http://localhost:${PORT}`)
    for (const warning of securityWarnings()) {
        logger.warn(warning)
    }
})

server.on('error', (error) => exitWithFatal('server error', error))

// ServerType 是 http/http2 的联合类型，这里没有启用 http2，实际一定是 http.Server
const httpServer = server as Server

let shuttingDown = false

function shutdown(signal: string) {
    if (shuttingDown) {
        return
    }
    shuttingDown = true
    logger.info(`收到 ${signal}，开始关闭服务`)
    const forceExit = setTimeout(() => {
        logger.warn('关闭超时，强制退出')
        process.exit(1)
    }, 5000)
    forceExit.unref()
    httpServer.close(() => {
        logger.info('服务已关闭')
        process.exit(0)
    })
    // 关闭空闲的 keep-alive 连接，避免 server.close() 一直等到超时
    httpServer.closeIdleConnections()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
