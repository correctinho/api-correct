import { CustomError } from "../../../../../errors/custom.error";
import { IBusinessFirstRegisterRepository } from "../../repositories/business-first-register.repository";
import { IBusinessContractRepository } from "../../../../Terms/repositories/business-contract.repository";

export class CheckBusinessStatusUseCase {
    constructor(private repository: IBusinessFirstRegisterRepository, private contractRepository: IBusinessContractRepository) {}

    async execute(document: string): Promise<{ status: string; masked_email: string }> {
        const cleanDoc = document.replace(/\D/g, "");

        const result = await this.repository.checkBusinessStatus(cleanDoc);

        if (!result) {
            throw new CustomError("Estabelecimento não encontrado", 404);
        }

        if (result.status === 'active' || result.status === 'pending_approval') {
            const contract = await this.contractRepository.findPendingByBusiness(result.uuid);
            if (contract) {
                result.status = 'pending_contract';
            }
        }

        // Rota pública: não devolve uuid nem nome, só o necessário para pedir o link
        return { status: result.status, masked_email: this.maskEmail(result.email) };
    }

    private maskEmail(email: string): string {
        const [name, domain] = String(email || '').split('@');
        if (!domain) return '';
        return `${name.slice(0, 2)}***@${domain}`;
    }
}
