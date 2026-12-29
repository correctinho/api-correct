import { Request, Response } from "express";
import { PayInvoiceUsecase } from "../../application/usecases/pay-invoice.usecase";

export class PayInvoiceController {
  constructor(private payInvoiceUseCase: PayInvoiceUsecase) {}

  async handle(request: Request, response: Response): Promise<Response> {
    const { uuid } = request.params;

    try {
      const result = await this.payInvoiceUseCase.execute({ uuid, admin_uuid: request.correctAdmin?.correctAdminId });
      return response.status(200).json(result);
    } catch (err: any) {
      return response.status(err.statusCode || 500).json({ error: err.message || "Erro interno" });
    }
  }
}
