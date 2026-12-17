import { CustomError } from "../errors/custom.error";

export class DocumentValidator {

    validator(document: string) {

        if (!document) throw new CustomError("Document is required", 400)

        const onlyNumberDocument = this.processDocument(document)

        //validate document length
        if (onlyNumberDocument.length !== 11) throw new CustomError(`Document must have 11 characters: ${document}`, 400)

        //validate if document has only numbers
        const documentRegex = /^[0-9]+$/;
        if (!documentRegex.test(onlyNumberDocument)) throw new CustomError("Document must contain only numeric characters", 400);

        const isValid = this.isValidCPF(onlyNumberDocument)
        if (!isValid) throw new CustomError("Invalid Document", 400)

        return onlyNumberDocument
    }

    // Aceita também o CNPJ alfanumérico (12 posições com letras e 2 dígitos verificadores)
    cnpj(document: string) {

        if (!document) throw new CustomError("Document is required", 400)

        const cnpj = String(document).replace(/[.\-\/\s]/g, '').toUpperCase()

        if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj) || /^(.)\1+$/.test(cnpj)) throw new CustomError("CNPJ inválido", 400)

        const checkDigit = (length: number) => {
            let sum = 0
            for (let i = 0; i < length; i++) {
                const weight = ((length - 1 - i) % 8) + 2
                sum += (cnpj.charCodeAt(i) - 48) * weight
            }
            const remainder = sum % 11
            return remainder < 2 ? 0 : 11 - remainder
        }

        if (checkDigit(12) !== Number(cnpj[12]) || checkDigit(13) !== Number(cnpj[13])) {
            throw new CustomError("CNPJ inválido", 400)
        }

        return cnpj
    }

    private processDocument(document: string) {
        const onlyNumbers = document.replace(/\D/g, '');
        return onlyNumbers
    }

    private isValidCPF(document: string) {
        // 111.111.111-11 passa no cálculo dos dígitos, mas não é um CPF
        if (/^(\d)\1+$/.test(document)) return false;

        let sum = 0;
        let remainder;

        for (let i = 1; i <= 9; i++) {
            sum += parseInt(document.substring(i - 1, i)) * (11 - i);
        }
        remainder = (sum * 10) % 11;

        if ((remainder === 10) || (remainder === 11)) remainder = 0;
        if (remainder !== parseInt(document.substring(9, 10))) return false;

        sum = 0;
        for (let i = 1; i <= 10; i++) {
            sum += parseInt(document.substring(i - 1, i)) * (12 - i);
        }
        remainder = (sum * 10) % 11;

        if ((remainder === 10) || (remainder === 11)) remainder = 0;
        if (remainder !== parseInt(document.substring(10, 11))) return false;

        return true;
    }
}
