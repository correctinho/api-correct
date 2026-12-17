import { Request, Response, NextFunction } from 'express'
import redisClient from '../../redis/redis.client'

type RateLimitOptions = {
    name: string
    max: number
    windowSeconds: number
    key?: (req: Request) => string
}

// Na Vercel o IP real chega nestes cabeçalhos, preenchidos pela própria plataforma.
const clientIp = (req: Request): string => {
    const forwarded = req.headers['x-real-ip'] || req.headers['x-forwarded-for']
    return String(forwarded || req.ip).split(',')[0].trim()
}

export const rateLimit = ({ name, max, windowSeconds, key = clientIp }: RateLimitOptions) =>
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const redisKey = `rate-limit:${name}:${key(req)}`
            const count = await redisClient.incr(redisKey)
            if (count === 1) await redisClient.expire(redisKey, windowSeconds)

            if (count > max) {
                return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' })
            }
        } catch (err) {
            // Redis fora do ar não pode impedir o cadastro
            console.error(`[rateLimit:${name}] Redis indisponível:`, err)
        }

        return next()
    }
