import { getRequestListener } from '@hono/node-server'
import { name } from '../package.json'
import app from './app'
import logger from './middlewares/logger'
import { securityWarnings } from './env'
export const runtime = 'nodejs'

export const config = {
    api: {
        bodyParser: false, // 必须禁用，否则 post 请求中的 body 无法解析
    },
}

logger.info(`${name} 云函数启动成功`)
for (const warning of securityWarnings()) {
    logger.warn(warning)
}

// @hono/node-server v2 已移除 ./vercel 子路径，官方实现等价于 getRequestListener(app.fetch)
export default getRequestListener(app.fetch)
