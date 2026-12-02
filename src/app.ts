import { Hono, type MiddlewareHandler } from 'hono'
import { timeout } from 'hono/timeout'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'
import { showRoutes } from 'hono/dev'
import { env } from 'hono/adapter'
import { bodyLimit } from 'hono/body-limit'
import { requestId } from 'hono/request-id'
import { __DEV__ } from './env'
import { loggerMiddleware } from './middlewares/logger'
import { createConcurrencyLimiter, createRateLimiter } from './middlewares/rate-limit'
import { parseNonNegativeInt, parsePositiveInt } from './utils/parse'
import { errorhandler, notFoundHandler } from './middlewares/error'
import { Bindings } from './types'
import routes from './routes'

const app = new Hono<{ Bindings: Bindings }>()

const DEFAULT_RATE_LIMIT_MAX = 120
const DEFAULT_RATE_LIMIT_WINDOW = 60000
const DEFAULT_MAX_CONCURRENCY = 64

const rateLimiters = new Map<string, MiddlewareHandler>()
const concurrencyLimiters = new Map<number, MiddlewareHandler>()

function getRateLimiter(max: number, windowMs: number): MiddlewareHandler {
    const key = `${max}:${windowMs}`
    let limiter = rateLimiters.get(key)
    if (!limiter) {
        limiter = createRateLimiter({ max, windowMs })
        rateLimiters.set(key, limiter)
    }
    return limiter
}

function getConcurrencyLimiter(max: number): MiddlewareHandler {
    let limiter = concurrencyLimiters.get(max)
    if (!limiter) {
        limiter = createConcurrencyLimiter(max)
        concurrencyLimiters.set(max, limiter)
    }
    return limiter
}

app.use(requestId())
app.use((c, next) => {
    const BENCHMARKS_TEST = env(c).BENCHMARKS_TEST
    if (BENCHMARKS_TEST === 'true') {
        return next()
    }
    return loggerMiddleware(c, next)
})
app.use((c, next) => {
    if (env(c).BENCHMARKS_TEST === 'true') {
        return next()
    }
    const max = parseNonNegativeInt(env(c).RATE_LIMIT_MAX, DEFAULT_RATE_LIMIT_MAX)
    const windowMs = parsePositiveInt(env(c).RATE_LIMIT_WINDOW, DEFAULT_RATE_LIMIT_WINDOW)
    return getRateLimiter(max, windowMs)(c, next)
})
app.use((c, next) => {
    if (env(c).BENCHMARKS_TEST === 'true') {
        return next()
    }
    const max = parseNonNegativeInt(env(c).MAX_CONCURRENCY, DEFAULT_MAX_CONCURRENCY)
    return getConcurrencyLimiter(max)(c, next)
})
app.use((c, next) => {
    const TIMEOUT = parseInt(env(c).TIMEOUT) || 60000
    return timeout(TIMEOUT)(c, next)
})
app.use((c, next) => {
    const MAX_BODY_SIZE = parseInt(env(c).MAX_BODY_SIZE) || 1024 * 1024 // 默认 1MB
    return bodyLimit({ maxSize: MAX_BODY_SIZE })(c, next)
})

app.use(cors())
app.use(secureHeaders())

app.onError(errorhandler)
app.notFound(notFoundHandler)

app.all('/', (c) => c.json({
    message: 'Hello Hono!',
}))

// app.all('/runtime', (c) => c.json({
//     runtime: getRuntimeKey(),
//     nodeVersion: process?.version,
//     requestId: c.get('requestId'),
//     versions: __DEV__ ? process?.versions : undefined,
// }))

app.route('/', routes)

if (__DEV__) {
    showRoutes(app, {
        verbose: true,
    })
}

export default app
