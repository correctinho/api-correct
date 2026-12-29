import axios from "axios";
import { ISlackProvider, PostTicketSlackInput, PostTicketSlackResult, SlackThreadReply, DocumentAnalysisAlertInput, InvoiceOverdueAlertItem } from "../ISlackProvider";

export class AxiosSlackProvider implements ISlackProvider {

    async sendMessage(channelWebhookUrl: string, message: string): Promise<void> {
        if (!channelWebhookUrl) return;
        try {
            await axios.post(channelWebhookUrl, { text: message });
        } catch (error) {
            console.error("Slack Notification Error:", error);
        }
    }

    async sendInvoiceOverdueAlert(items: InvoiceOverdueAlertItem[]): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS || "";
        const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        const lines = items.slice(0, 20).map((i) => `• ${i.companyName} — fatura ${i.referenceMonth}, ${brl(i.amountCents)}, venceu em ${i.dueDateLabel}`);
        const more = items.length > 20 ? `\n… e mais ${items.length - 20}` : '';
        const message = `⏰ *Faturas de empregadores vencidas (${items.length})*\n${lines.join('\n')}${more}\n\nO vencimento do sistema é referência interna: confira o boleto/Pix emitido e cobre a empresa.`;
        await this.sendMessage(webhookUrl, message);
    }

    async sendMassRegistrationAlert(companyName: string, requestUuid: string): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_REGISTRATIONS || "";
        const message = `🚨 *Nova Planilha de Cadastro em Massa!*\n*Empresa:* ${companyName}\n*ID da Solicitação:* ${requestUuid}\n👉 Acesse o painel Correct Admin para processar.`;
        await this.sendMessage(webhookUrl, message);
    }

    async sendBugAlert(errorContent: any): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_BUGS || "";
        const errorStr = JSON.stringify(errorContent, null, 2).substring(0, 500);
        const message = `🐞 *Alerta de Bug no Sistema (API 500)*\n\`\`\`\n${errorStr}\n\`\`\``;
        await this.sendMessage(webhookUrl, message);
    }

    async sendRechargeOrderAlert(companyName: string, orderUuid: string): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS || "";
        const message = `🚨 *Nova Recarga Aguardando Aprovação!* 🚨\n\n*Empresa:* ${companyName}\n*Pedido:* ${orderUuid}\n\n*Ação:* O comprovante de pagamento foi anexado e o pedido aguarda conferência e liberação pelo painel Admin.`;
        await this.sendMessage(webhookUrl, message);
    }

    async sendInvoiceProofAlert(companyName: string, referenceMonth: string, invoiceUuid: string): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS || "";
        const message = `🧾 *Comprovante de fatura recebido!*\n\n*Empresa:* ${companyName}\n*Fatura:* ${referenceMonth} (${invoiceUuid})\n\n*Ação:* confira o comprovante com o extrato bancário no painel Correct Admin > Faturamento e confirme o pagamento ou recuse com motivo.`;
        await this.sendMessage(webhookUrl, message);
    }

    async sendWithdrawalAlert(userName: string, amountText: string, withdrawalUuid: string): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS || "";
        const message = `💸 *Saque solicitado!*\n\n*Usuário:* ${userName}\n*Valor:* ${amountText}\n*Pedido:* ${withdrawalUuid}\n\n*Ação:* faça o Pix pelo internet banking e marque como pago no painel admin (Saques), anexando o comprovante.`;
        await this.sendMessage(webhookUrl, message);
    }

    async sendDocumentAnalysisAlert(input: DocumentAnalysisAlertInput): Promise<void> {
        const webhookUrl = process.env.SLACK_WEBHOOK_REGISTRATIONS || process.env.SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS || "";
        const cleanDoc = input.document.replace(/\D/g, '');
        const formattedCpf = cleanDoc.length === 11 
            ? cleanDoc.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4")
            : input.document;
        const reasonText = input.reason ? `\n*Motivo / Diagnóstico:* ${input.reason}` : "";
        const message = `🚨 *Atenção: Usuário Aguardando Análise Manual de Documentos!* 🚨\n\n*Nome:* ${input.userName}\n*CPF:* ${formattedCpf}${reasonText}\n\n👉 Acesse o painel Correct Admin para conferir e validar a documentação.`;
        await this.sendMessage(webhookUrl, message);
    }

    async postTicketToSlack(input: PostTicketSlackInput): Promise<PostTicketSlackResult | null> {
        const token = process.env.SLACK_BOT_TOKEN;
        const channel = process.env.SLACK_SUPPORT_CHANNEL_ID;

        const originTag = input.origin === "EMPREGADOR" 
            ? "🏢 [EMPREGADOR]" 
            : input.origin === "PARCEIRO" 
                ? "🤝 [PARCEIRO]" 
                : "📱 [MEGA APP]";

        const originText = input.origin;

        const fields = [
            { type: "mrkdwn", text: `*Autor:*\n${input.userName}` },
            { type: "mrkdwn", text: `*Categoria:*\n${input.category}` },
            { type: "mrkdwn", text: `*Origem:*\n${originText}` },
            { type: "mrkdwn", text: `*Prioridade:*\n${input.priority || "Normal"}` },
        ];

        if (input.companyName) {
            fields.push({ type: "mrkdwn", text: `*Empresa:*\n${input.companyName}` });
        }
        if (input.userEmail) {
            fields.push({ type: "mrkdwn", text: `*E-mail:*\n${input.userEmail}` });
        }

        const blocks: any[] = [
            {
                type: "header",
                text: {
                    type: "plain_text",
                    text: `${originTag} Chamado #${input.protocol}`,
                    emoji: true,
                },
            },
            {
                type: "section",
                fields,
            },
            {
                type: "section",
                text: {
                    type: "mrkdwn",
                    text: `*Assunto:* ${input.subject}\n\n*Mensagem:*\n>${input.message.replace(/\n/g, "\n>")}`,
                },
            },
            {
                type: "actions",
                elements: [
                    {
                        type: "button",
                        text: {
                            type: "plain_text",
                            text: "✅ Finalizar Chamado",
                            emoji: true,
                        },
                        style: "danger",
                        action_id: "close_ticket_action",
                        value: input.protocol,
                    },
                ],
            },
            {
                type: "context",
                elements: [
                    {
                        type: "mrkdwn",
                        text: "💬 *Responda diretamente nesta thread* para enviar uma resposta ao cliente, ou digite `!encerrar` para finalizar o chamado.",
                    },
                ],
            },
        ];

        if (!token || !channel) {
            console.warn("[SlackProvider] SLACK_BOT_TOKEN ou SLACK_SUPPORT_CHANNEL_ID não configurados no .env. Gerando identificador local de teste.");
            return {
                channel: channel || "mock-channel",
                thread_ts: `mock-${Date.now()}.${Math.floor(Math.random() * 1000)}`,
            };
        }

        try {
            const response = await axios.post(
                "https://slack.com/api/chat.postMessage",
                {
                    channel,
                    text: `${originTag} Novo chamado #${input.protocol}: ${input.subject}`,
                    blocks,
                },
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json",
                    },
                }
            );

            if (response.data && response.data.ok) {
                return {
                    channel: response.data.channel,
                    thread_ts: response.data.ts,
                };
            } else {
                console.error("[SlackProvider] Erro ao postar chamado no Slack:", response.data?.error);
                return null;
            }
        } catch (error) {
            console.error("[SlackProvider] Erro na requisição para o Slack:", error);
            return null;
        }
    }

    async postMessageToThread(channel: string, thread_ts: string, message: string): Promise<void> {
        const token = process.env.SLACK_BOT_TOKEN;
        const targetChannel = channel || process.env.SLACK_SUPPORT_CHANNEL_ID;

        if (!token || !targetChannel || !thread_ts || thread_ts.startsWith("mock-")) {
            console.warn(`[SlackProvider] Mensagem para a thread ${thread_ts} simulada localmente: "${message}"`);
            return;
        }

        try {
            await axios.post(
                "https://slack.com/api/chat.postMessage",
                {
                    channel: targetChannel,
                    thread_ts,
                    text: message,
                },
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json",
                    },
                }
            );
        } catch (error) {
            console.error(`[SlackProvider] Erro ao responder na thread ${thread_ts}:`, error);
        }
    }

    async getThreadReplies(channel: string, thread_ts: string): Promise<SlackThreadReply[]> {
        const token = process.env.SLACK_BOT_TOKEN;
        const targetChannel = channel || process.env.SLACK_SUPPORT_CHANNEL_ID;

        if (!token || !targetChannel || !thread_ts || thread_ts.startsWith("mock-")) {
            return [];
        }

        try {
            const response = await axios.get(
                `https://slack.com/api/conversations.replies?channel=${targetChannel}&ts=${thread_ts}`,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                }
            );

            if (!response.data || !response.data.ok || !response.data.messages) {
                return [];
            }

            return response.data.messages.map((m: any) => ({
                ts: m.ts,
                text: m.text || "",
                user: m.user || "",
                isBot: !!(m.bot_id || m.subtype === "bot_message"),
            }));
        } catch (error) {
            console.error(`[SlackProvider] Erro ao buscar respostas da thread ${thread_ts}:`, error);
            return [];
        }
    }
}
