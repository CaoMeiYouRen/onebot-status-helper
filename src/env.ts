import dotenv from 'dotenv'
import { getRuntimeKey } from 'hono/adapter'
dotenv.config({
    path: [
        '.env.local',
        '.env',
    ],
    quiet: true,
})

export const __PROD__ = process.env.NODE_ENV === 'production'
export const __DEV__ = process.env.NODE_ENV === 'development'

export const PORT = parseInt(process.env.PORT || '') || 3000

// 是否写入日志到文件
export const LOGFILES = process.env.LOGFILES === 'true'

export const LOG_LEVEL = process.env.LOG_LEVEL || (__DEV__ ? 'silly' : 'http')

// 判断当前运行时 是否是 Cloudflare Workers
export const IS_CLOUDFLARE_WORKERS = process.env.RUNTIME_KEY === 'cloudflare-workers' || getRuntimeKey() === 'workerd'

/**
 * 生产环境的启动期安全提醒。只读取 process.env：
 * Node / Vercel 可用；Cloudflare Workers 的 bindings 不在 process.env 中，需由 wrangler 配置保证。
 */
export function securityWarnings(): string[] {
    if (process.env.NODE_ENV !== 'production') {
        return []
    }
    const warnings: string[] = []
    if (!process.env.AUTH_TOKEN) {
        warnings.push('AUTH_TOKEN 未设置：/status_forward 允许匿名调用，公网部署建议设置 AUTH_TOKEN 或 ALLOWED_HOSTS')
    }
    if (process.env.BLOCK_PRIVATE_NETWORK === 'false') {
        warnings.push('BLOCK_PRIVATE_NETWORK=false：允许访问回环/私网目标，请确认部署环境可信')
    }
    return warnings
}
