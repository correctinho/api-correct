import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import { logger } from '../../logger/winston.logger';

function safeEqual(a: string, b: string): boolean {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// Protege o webhook do Pix com uma chave compartilhada.
// A chave vem no header `x-webhook-secret` ou na URL cadastrada no banco (`?token=...`).
// Enquanto PIX_WEBHOOK_SECRET não estiver definida a rota continua aberta (ativação gradual),
// mas cada chamada gera um aviso no log.
export function ensurePixWebhookSecret(request: Request, response: Response, next: NextFunction) {
    const expected = process.env.PIX_WEBHOOK_SECRET;

    if (!expected) {
        logger.warn('[PixWebhook] PIX_WEBHOOK_SECRET não configurada: webhook do Pix está aberto.');
        return next();
    }

    const header = request.headers['x-webhook-secret'];
    const query = request.query.token;
    const provided =
        (typeof header === 'string' && header) ||
        (typeof query === 'string' && query) ||
        '';

    if (!provided || !safeEqual(provided, expected)) {
        logger.warn(`[PixWebhook] Chamada recusada: chave inválida ou ausente. IP: ${request.ip}`);
        return response.status(401).json({ error: 'Unauthorized' });
    }

    return next();
}
