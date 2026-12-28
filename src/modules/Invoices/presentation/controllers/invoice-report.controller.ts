import { Request, Response } from 'express';
import { CustomError } from '../../../../errors/custom.error';
import { GetInvoiceReportUsecase } from '../../application/usecases/get-invoice-report.usecase';
import { buildInvoiceCsv, buildInvoiceHtml } from '../../application/invoice-report-formats';
import { renderPdfFromHtml } from '../../application/invoice-pdf';

// Mesmo controller para o admin da Correct e para o RH. A diferença está só em `scope`:
// 'company' limita à empresa do usuário logado; 'admin' enxerga qualquer fatura.
export class InvoiceReportController {
    constructor(private usecase: GetInvoiceReportUsecase, private scope: 'admin' | 'company') {}

    // Falha fechada: no lado do RH, sem empresa identificada no login não se vê nada (nunca cai no "sem restrição" do admin).
    private restrict(req: Request): string | undefined {
        if (this.scope === 'admin') return undefined;
        const businessUuid = req.companyUser?.businessInfoUuid;
        if (!businessUuid) throw new CustomError('Acesso negado.', 403);
        return businessUuid;
    }

    private fileName(report: { invoice: { company_name: string; reference_month: string } }, ext: string, kind?: string) {
        const safe = report.invoice.company_name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'empresa';
        return `fatura-${safe}-${report.invoice.reference_month.replace('/', '-')}${kind ? `-${kind}` : ''}.${ext}`;
    }

    async json(req: Request, res: Response) {
        try {
            return res.status(200).json(await this.usecase.execute(req.params.uuid, this.restrict(req)));
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });
        }
    }

    async csv(req: Request, res: Response) {
        try {
            const kind = req.query.tipo === 'detalhe' ? 'detalhe' : 'resumo';
            const report = await this.usecase.execute(req.params.uuid, this.restrict(req));
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${this.fileName(report, 'csv', kind)}"`);
            return res.status(200).send(buildInvoiceCsv(report, kind));
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });
        }
    }

    async pdf(req: Request, res: Response) {
        try {
            const report = await this.usecase.execute(req.params.uuid, this.restrict(req));
            const pdf = await renderPdfFromHtml(buildInvoiceHtml(report));
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `attachment; filename="${this.fileName(report, 'pdf')}"`);
            return res.status(200).send(pdf);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Não foi possível gerar o PDF.' });
        }
    }
}
