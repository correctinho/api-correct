// Deve vir antes de qualquer rota: faz o Express 4 enviar erros de funções async ao errorMiddleware.
// Sem isso, um controller sem try/catch deixava a requisição pendurada para sempre quando algo falhava.
import "express-async-errors";
import * as Sentry from "@sentry/node";
import express, { Response, Request, NextFunction, Router } from 'express'
import { router } from './routes'
import cors from 'cors'
import swaggerUI from 'swagger-ui-express'
import { join } from 'path';

import swaggerDocument from '../swagger.json'
import { errorMiddleware } from "./infra/shared/middlewares/error.middleware";

const app = express()

app.use(express.json({
  limit: '200mb',
  verify: (req: any, res, buf) => {
    req.rawBody = buf;
  }
}))

app.use(express.urlencoded({
  extended: true,
  limit: '200mb',
  verify: (req: any, res, buf) => {
    req.rawBody = buf;
  }
}))
app.use(cors({
  origin: '*', // Permite o URL dinâmico do Bolt
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Origin',
    'X-Requested-With',
    'Content-Type',
    'Accept',
    'Authorization',
    'ngrok-skip-browser-warning',
    'correctisauth',
    'x-portal-origin'
  ]
}));

app.use(router)

app.get('/', (req: Request, res: Response) => {
  res.send("Application running successfully")
})

app.use('/images', express.static(join(process.cwd(), 'src/infra/databases/images')));

app.use('/docs', swaggerUI.serve, swaggerUI.setup(swaggerDocument))

app.get("/debug-sentry", function mainHandler(req, res) {
  throw new Error("Meu primeiro erro capturado pelo Sentry!");
});

Sentry.setupExpressErrorHandler(app);

app.use(errorMiddleware);

export { app }
