import { Request, Response, NextFunction } from "express";

/** Usar depois de `correctIsAuth`: libera apenas administradores, não vendedores. */
export const requireCorrectAdmin = (req: Request, res: Response, next: NextFunction) => {
  if (!req.correctAdmin?.isAdmin) {
    return res.status(403).json({ error: "Acesso permitido apenas a administradores" });
  }

  return next();
};
