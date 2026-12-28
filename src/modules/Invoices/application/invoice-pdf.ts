import puppeteer from 'puppeteer-core';

// Mesmo modelo dos outros PDFs do sistema (comprovante e contrato): Chromium sem tela, feito para a Vercel/Linux.
const chromium = require('@sparticuz/chromium');

export async function renderPdfFromHtml(html: string): Promise<Buffer> {
    let browser: any = null;
    try {
        browser = await puppeteer.launch({
            args: chromium.args,
            defaultViewport: chromium.defaultViewport,
            executablePath: process.env.PDF_CHROME_PATH || (await chromium.executablePath()),
            headless: chromium.headless,
        });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: 'load' });
        return Buffer.from(await page.pdf({ format: 'A4', printBackground: true, margin: { top: '14mm', bottom: '14mm', left: '10mm', right: '10mm' } }));
    } finally {
        if (browser) await browser.close();
    }
}
