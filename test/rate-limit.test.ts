import { Hono } from 'hono'
import { expect, test } from 'vitest'
import { clientKey, createConcurrencyLimiter, createRateLimiter } from '../src/middlewares/rate-limit'
import statusApp from '../src/app'

function createRateLimitedApp(limiter: ReturnType<typeof createRateLimiter>) {
    const app = new Hono()
    app.use(limiter)
    app.get('/', (c) => c.text('ok'))
    return app
}

test('超过阈值后返回 429，窗口结束后恢复', async () => {
    let now = 1000
    const app = createRateLimitedApp(createRateLimiter({
        max: 2,
        windowMs: 1000,
        now: () => now,
        key: () => 'test',
    }))

    expect((await app.request('/')).status).toBe(200)
    expect((await app.request('/')).status).toBe(200)

    const limited = await app.request('/')
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('1')
    expect(await limited.json()).toMatchObject({ action: 'error', message: 'Too many requests' })

    now += 1001
    expect((await app.request('/')).status).toBe(200)
})

test('max <= 0 时关闭限流', async () => {
    const app = createRateLimitedApp(createRateLimiter({ max: 0, windowMs: 1000, key: () => 'test' }))
    for (let i = 0; i < 5; i += 1) {
        expect((await app.request('/')).status).toBe(200)
    }
})

test('clientKey 优先使用 CF / X-Real-IP / XFF', async () => {
    const app = new Hono()
    app.get('/', (c) => c.text(clientKey(c)))

    const cf = await app.request('/', {
        headers: {
            'cf-connecting-ip': '1.1.1.1',
            'x-forwarded-for': '2.2.2.2, 3.3.3.3',
            'x-real-ip': '4.4.4.4',
        },
    })
    expect(await cf.text()).toBe('1.1.1.1')

    const real = await app.request('/', {
        headers: { 'x-forwarded-for': '2.2.2.2, 3.3.3.3', 'x-real-ip': '4.4.4.4' },
    })
    expect(await real.text()).toBe('4.4.4.4')

    const forwarded = await app.request('/', { headers: { 'x-forwarded-for': '2.2.2.2, 3.3.3.3' } })
    expect(await forwarded.text()).toBe('2.2.2.2')

    const none = await app.request('/')
    expect(await none.text()).toBe('unknown')
})

test('并发超过上限返回 503，释放后恢复', async () => {
    let releaseGate: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
        releaseGate = resolve
    })
    let markEntered: () => void = () => undefined
    const entered = new Promise<void>((resolve) => {
        markEntered = resolve
    })

    const app = new Hono()
    app.use(createConcurrencyLimiter(1))
    app.get('/', async (c) => {
        markEntered()
        await gate
        return c.text('ok')
    })

    const first = app.request('/')
    await entered

    const second = await app.request('/')
    expect(second.status).toBe(503)
    expect(await second.json()).toMatchObject({ action: 'error', message: 'Server is busy' })

    releaseGate()
    expect((await first).status).toBe(200)
    expect((await app.request('/')).status).toBe(200)
})

test('状态转发超过速率限制返回 429', async () => {
    const previousMax = process.env.RATE_LIMIT_MAX
    const previousWindow = process.env.RATE_LIMIT_WINDOW
    process.env.RATE_LIMIT_MAX = '1'
    process.env.RATE_LIMIT_WINDOW = '60000'
    try {
        const first = await statusApp.request('/status_forward?baseUrl=not-a-url&token=t')
        expect(first.status).toBe(400)
        const second = await statusApp.request('/status_forward?baseUrl=not-a-url&token=t')
        expect(second.status).toBe(429)
        expect(second.headers.get('retry-after')).toBeTruthy()
        expect(await second.json()).toMatchObject({ action: 'error', message: 'Too many requests' })
    } finally {
        if (previousMax === undefined) {
            delete process.env.RATE_LIMIT_MAX
        } else {
            process.env.RATE_LIMIT_MAX = previousMax
        }
        if (previousWindow === undefined) {
            delete process.env.RATE_LIMIT_WINDOW
        } else {
            process.env.RATE_LIMIT_WINDOW = previousWindow
        }
    }
})
