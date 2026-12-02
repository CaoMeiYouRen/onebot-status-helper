import type { Context, MiddlewareHandler } from 'hono'

export interface RateLimitOptions {
    /** 窗口内允许的请求数，<= 0 表示关闭 */
    max: number
    /** 窗口长度（毫秒） */
    windowMs: number
    /** 便于测试的时间源 */
    now?: () => number
    /** 便于测试的限流键 */
    key?: (c: Context) => string
}

interface Bucket {
    count: number
    resetAt: number
}

/** 防止伪造 X-Forwarded-For 造成 Map 无限增长 */
const MAX_BUCKETS = 10000

/** 防止超长请求头把 Map 键撑大 */
const MAX_KEY_LENGTH = 64

function cleanKey(value: string): string {
    return value.trim().slice(0, MAX_KEY_LENGTH)
}

export function clientKey(c: Context): string {
    const cfConnectingIp = c.req.header('cf-connecting-ip')
    if (cfConnectingIp) {
        return cleanKey(cfConnectingIp)
    }
    const realIp = c.req.header('x-real-ip')
    if (realIp) {
        return cleanKey(realIp)
    }
    const forwarded = c.req.header('x-forwarded-for')
    if (forwarded) {
        const first = forwarded.split(',')[0]?.trim()
        if (first) {
            return cleanKey(first)
        }
    }
    return 'unknown'
}

/**
 * 固定窗口限流。计数保存在进程内，适用于单实例；
 * 多实例部署时每个实例各自计数，整体阈值会放大。
 * 放在反向代理后时依赖 X-Forwarded-For / CF-Connecting-IP，
 * 直连暴露且未清洗这些头时可被伪造，仅作为滥用缓解而非强鉴权。
 */
export function createRateLimiter(options: RateLimitOptions): MiddlewareHandler {
    const { max, windowMs } = options
    const now = options.now ?? Date.now
    const keyOf = options.key ?? clientKey
    const buckets = new Map<string, Bucket>()
    let lastPurge = now()

    const purge = (current: number) => {
        for (const [key, bucket] of buckets) {
            if (bucket.resetAt <= current) {
                buckets.delete(key)
            }
        }
        lastPurge = current
    }

    return async (c, next) => {
        if (max <= 0 || windowMs <= 0) {
            return next()
        }
        const current = now()
        if (current - lastPurge >= windowMs || buckets.size >= MAX_BUCKETS) {
            purge(current)
        }
        if (buckets.size >= MAX_BUCKETS) {
            // 极端情况下淘汰最旧的一批，保证内存有界
            let removed = 0
            for (const key of buckets.keys()) {
                buckets.delete(key)
                removed += 1
                if (removed >= Math.ceil(MAX_BUCKETS / 10)) {
                    break
                }
            }
        }
        const key = keyOf(c)
        let bucket = buckets.get(key)
        if (!bucket || bucket.resetAt <= current) {
            bucket = { count: 0, resetAt: current + windowMs }
            buckets.set(key, bucket)
        }
        bucket.count += 1
        if (bucket.count > max) {
            const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - current) / 1000))
            c.header('Retry-After', String(retryAfter))
            return c.json({ action: 'error', message: 'Too many requests' }, 429)
        }
        return next()
    }
}

/** 全局并发上限，<= 0 表示关闭 */
export function createConcurrencyLimiter(max: number): MiddlewareHandler {
    let inFlight = 0
    return async (c, next) => {
        if (max <= 0) {
            return next()
        }
        if (inFlight >= max) {
            return c.json({ action: 'error', message: 'Server is busy' }, 503)
        }
        inFlight += 1
        try {
            await next()
        } finally {
            inFlight -= 1
        }
    }
}
