import { Request, Response } from "express";
import { IProductRepository } from "../../repositories/product.repository";
import { FindProductByIdUsecase } from "./find-product-by-id.usecase";

export class FindProductController {
  constructor(
      private readonly productRepository: IProductRepository,
    ) {}

  async handle(req: Request, res: Response) {
    try {
      const product_uuid = req.params.product_uuid;
      const usecase = new FindProductByIdUsecase(this.productRepository)

      const product = await usecase.execute(product_uuid);
      return res.status(200).json(product);

    } catch (err: any) {
      return res.status(err.statusCode || 500).json({
        error: err.message || "Internal Server Error",
      });
    }
  }
}
