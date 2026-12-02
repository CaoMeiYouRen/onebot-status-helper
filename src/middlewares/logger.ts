import path from 'path'
import type { MiddlewareHandler } from 'hono'
import { IS_CLOUDFLARE_WORKERS, LOG_LEVEL, LOGFILES } from '@/env'

type LogMethod = (...args: unknown[]) => void

interface AppLogger {
    info: LogMethod
    warn: LogMethod
    error: LogMethod
}

const fallbackLogger: AppLogger = {
    info: (...args) => console.log(...args),
    warn: (...args) => console.warn(...args),
    error: (...args) => console.error(...args),
}

interface GuardableTransport {
    on?: (event: 'error', listener: (error: unknown) => void) => unknown
    logStream?: {
        on?: (event: 'error', listener: (error: unknown) => void) => unknown
    }
}

/**
 * winston-daily-rotate-file 没有监听底层写流的 error 事件，
 * 磁盘写满、日志目录只读或挂载丢失时会抛出未捕获的 'error' 事件并杀掉进程。
 * 这里接管错误并降级为控制台告警，保证服务本身继续运行。
 */
function guardLogTransport(transport: GuardableTransport) {
    const onError = (error: unknown) => {
        console.error('[logger] 日志文件写入失败：', error)
    }
    transport.on?.('error', onError)
    transport.logStream?.on?.('error', onError)
}

async function createLogger(): Promise<AppLogger> {
    if (IS_CLOUDFLARE_WORKERS) {
        return console
    }
    const logDir = path.resolve('logs')
    const winston = await import('winston')
    const DailyRotateFile = (await import('winston-daily-rotate-file')).default

    const format = winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSSZ' }),
        winston.format.splat(),
        winston.format.printf((info: any) => `[${info.timestamp}] ${info.level}: ${info.message}`),
    )

    const dailyRotateFileOption = {
        dirname: logDir,
        datePattern: 'YYYY-MM-DD',
        zippedArchive: false,
        maxSize: '20m',
        maxFiles: '31d',
        format,
        auditFile: path.join(logDir, '.audit.json'),
    }

    const createFileTransport = (options: Record<string, unknown>) => {
        const transport = new DailyRotateFile({
            ...dailyRotateFileOption,
            ...options,
        })
        guardLogTransport(transport as GuardableTransport)
        return transport
    }

    const consoleTransport = new winston.transports.Console({
        format: winston.format.combine(
            winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
            winston.format.ms(),
            winston.format.splat(),
            winston.format.printf((info) => {
                const infoLevel = winston.format.colorize().colorize(info.level, `[${info.timestamp}] ${info.level}`)
                return `${infoLevel}: ${info.message}`
            }),
        ),
    })

    const fileTransports = LOGFILES
        ? [
            createFileTransport({
                filename: '%DATE%.log',
            }),
            createFileTransport({
                level: 'error',
                filename: '%DATE%.errors.log',
            }),
        ]
        : []

    const winstonLogger = winston.createLogger({
        level: LOG_LEVEL,
        exitOnError: false,
        transports: [consoleTransport, ...fileTransports],
        // 不要配置 exceptionHandlers / rejectionHandlers：
        // 1. 锁文件解析到的 stack-trace@0.0.1 没有 parse()，winston 处理未捕获异常时会二次抛错，
        //    进程以退出码 7 结束，原始错误反而不出现在日志里；
        // 2. 即使修好这个问题，winston 默认也只是记录后继续运行，容器会“活着但不可用”。
        // 未捕获异常/未处理拒绝统一由 src/index.ts 记录后以退出码 1 退出，交给 Docker 重启。
    })
    return winstonLogger
}

let logger: AppLogger
try {
    logger = await createLogger()
} catch (error) {
    // 日志初始化失败不应该让服务起不来（例如日志目录不可写）
    console.error('[logger] 初始化失败，已回退到控制台输出：', error)
    logger = fallbackLogger
}

const loggerMiddleware: MiddlewareHandler = async (c, next) => {
    const method = c.req.method
    // 只记录 path：query 里可能带有 OneBot token 与内网 baseUrl，不能进日志
    const requestPath = c.req.path
    logger.info(`<-- ${method} ${requestPath}`)
    const started = Date.now()
    await next()
    logger.info(`--> ${method} ${requestPath} ${c.res.status} ${Date.now() - started}ms`)
}
export { loggerMiddleware }
export default logger
