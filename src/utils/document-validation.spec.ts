import { DocumentValidator } from "./document-validation";

describe("Unity Test Document Validation test", () => {
    it("Should throw an error if document is missing", () => {
        const document = '';
        const validator = new DocumentValidator();

        expect(() => {
            validator.validator(document);
        }).toThrow("Document is required");
    });

    it("Should throw an error if document is invalid", () => {
        const document = '123.456.789-07';
        const validator = new DocumentValidator();

        expect(() => {
            validator.validator(document);
        }).toThrow("Invalid Document");
    });

    it("Should throw an error if document does not have 11 digits", () => {
        const document = '12.456.789-7';
        const validator = new DocumentValidator();

        expect(() => {
            validator.validator(document);
        }).toThrow("Document must have 11 characters");
    });

    it("Should return a valid document with only numbers", () => {
        const document = '403.539.780-60';
        const document2 = '40353978060';
        const validator = new DocumentValidator();

        const output = validator.validator(document);
        const output2 = validator.validator(document2);

        expect(output).toEqual("40353978060");
        expect(output2).toEqual(document2);
    });
});

describe("DocumentValidator CNPJ and repeated digits", () => {
    const validator = new DocumentValidator();

    it("Should reject a CPF with all digits equal", () => {
        expect(() => validator.validator('111.111.111-11')).toThrow("Invalid Document");
    });

    it.each([
        ['11.222.333/0001-81', '11222333000181'],
        ['12.ABC.345/01DE-35', '12ABC34501DE35']
    ])("Should accept the CNPJ %s", (input, expected) => {
        expect(validator.cnpj(input)).toBe(expected);
    });

    it.each(['11222333000180', '11111111111111', '1122233300018', '12ABC34501DE36'])("Should reject the CNPJ %s", (cnpj) => {
        expect(() => validator.cnpj(cnpj)).toThrow("CNPJ inválido");
    });
});

