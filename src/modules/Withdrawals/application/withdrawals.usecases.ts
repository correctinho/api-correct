import { WithdrawalStatus } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { IPasswordCrypto } from '../../../crypto/password.crypto';
import { pinAttemptGuard, remainingAttemptsText } from '../../../infra/security/pin-attempt-guard';
import { IPushNotificationProvider } from '../../../infra/providers/PushNotificationProvider/push-notification.provider';
import { ISlackProvider } from '../../../infra/providers/SlackProvider';
import { IStorage } from '../../../infra/providers/storage/storage';
import { detectProofMime } from '../../Invoices/application/usecases/upload-invoice-proof.usecase';
import { WithdrawalsPrismaRepository } from '../infra/withdrawals.prisma.repository';
import { MAX_DAILY_WITHDRAWAL_CENTS, MAX_WITHDRAWAL_CENTS, MIN_WITHDRAWAL_CENTS, PIX_KEY_TYPES, normalizePixKey, payoutDueAt, startOfDayBrt } from '../domain/withdrawal.rules';

const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
const MAX_PROOF_BYTES = 5 * 1024 * 1024;

const view = (w: any) => ({
  uuid: w.uuid, user_info_uuid: w.user_info_uuid, amount_cents: w.amount, pix_key_type: w.pix_key_type, pix_key: w.pix_key, status: w.status,
  requested_at: w.requested_at, due_at: w.due_at, decided_at: w.decided_at, reject_reason: w.reject_reason, paid_at: w.paid_at, cancelled_at: w.cancelled_at, proof_name: w.proof_name,
});

export class WithdrawalsUsecases {
  constructor(
    private repo: WithdrawalsPrismaRepository,
    private hasher: IPasswordCrypto,
    private push: IPushNotificationProvider,
    private slack: ISlackProvider,
    private storage: IStorage,
  ) {}

  private async notify(userInfoUuid: string, title: string, message: string) {
    try { await this.push.sendPushNotification({ userIds: [userInfoUuid], title, message }); } catch (e: any) { console.error('[Withdrawal] push falhou:', e?.message); }
  }

  /** O usuário pede o saque: valor reservado na hora (sai da carteira), pedido fica Solicitado até o financeiro pagar. */
  async request(input: { user_info_uuid: string; incoming_pin: string; existing_pin: string | null; amount_cents: number; pix_key_type: string; pix_key: string; now?: Date }) {
    const now = input.now ?? new Date();
    if (!input.incoming_pin) throw new CustomError('Informe o PIN.', 400);
    if (!input.existing_pin) throw new CustomError('Cadastre seu PIN de transação antes de sacar.', 403);
    const amount = input.amount_cents;
    if (!Number.isInteger(amount) || amount <= 0) throw new CustomError('Informe um valor válido.', 400);
    if (amount < MIN_WITHDRAWAL_CENTS) throw new CustomError(`O valor mínimo do saque é ${brl(MIN_WITHDRAWAL_CENTS)}.`, 400);
    if (amount > MAX_WITHDRAWAL_CENTS) throw new CustomError(`O valor máximo por saque é ${brl(MAX_WITHDRAWAL_CENTS)}.`, 400);
    if (!(PIX_KEY_TYPES as string[]).includes(input.pix_key_type)) throw new CustomError('Escolha o tipo da chave Pix.', 400);
    const user = await this.repo.getUser(input.user_info_uuid);
    if (!user) throw new CustomError('Usuário não encontrado.', 404);
    const key = normalizePixKey(input.pix_key_type, input.pix_key, user.document);
    if (!key) {
      throw new CustomError(input.pix_key_type === 'CPF' ? 'A chave Pix CPF precisa ser o seu próprio CPF.' : 'Chave Pix inválida. Confira e tente de novo.', 400);
    }

    // O PIN só é conferido depois das validações baratas; errar muitas vezes bloqueia por 15 minutos (mesmo limite dos pagamentos).
    await pinAttemptGuard.verify('transaction', input.user_info_uuid, input.incoming_pin, input.existing_pin, this.hasher,
      (remaining) => new CustomError('PIN inválido.' + remainingAttemptsText(remaining), 403));

    const w = await this.repo.request({ user_info_uuid: input.user_info_uuid, amount, pix_key_type: input.pix_key_type as any, pix_key: key, due_at: payoutDueAt(now), day_start: startOfDayBrt(now) });
    await this.slack.sendWithdrawalAlert(user.full_name, brl(amount), w.uuid).catch((e: any) => console.error('[Withdrawal] Slack falhou:', e?.message));
    return view(w);
  }

  /** Histórico do usuário, mais o que ele ainda pode sacar hoje (para o app mostrar antes de confirmar). */
  async listMine(input: { user_info_uuid: string; now?: Date }) {
    const now = input.now ?? new Date();
    const [rows, used] = await Promise.all([this.repo.listByUser(input.user_info_uuid), this.repo.usedToday(input.user_info_uuid, startOfDayBrt(now))]);
    return {
      limits: { min_cents: MIN_WITHDRAWAL_CENTS, max_per_withdrawal_cents: MAX_WITHDRAWAL_CENTS, max_per_day_cents: MAX_DAILY_WITHDRAWAL_CENTS, available_today_cents: Math.max(MAX_DAILY_WITHDRAWAL_CENTS - used, 0), next_due_at: payoutDueAt(now) },
      has_open_request: rows.some((r) => r.status === 'REQUESTED'),
      data: rows.map(view),
    };
  }

  async cancel(input: { user_info_uuid: string; uuid: string; now?: Date }) {
    return view(await this.repo.closeAndRefund(input.uuid, { kind: 'CANCELLED', user_info_uuid: input.user_info_uuid, now: input.now ?? new Date() }));
  }

  async adminList(input: { status?: string; page?: number; limit?: number }) {
    const status = input.status as WithdrawalStatus | undefined;
    if (status && !['REQUESTED', 'PAID', 'REJECTED', 'CANCELLED'].includes(status)) throw new CustomError('Status inválido.', 400);
    const page = Number(input.page) > 0 ? Number(input.page) : 1;
    const limit = Math.min(Number(input.limit) > 0 ? Number(input.limit) : 20, 100);
    const { rows, count, users, admins } = await this.repo.list({ status, page, limit });
    const data = await Promise.all(rows.map(async (r) => ({
      ...view(r),
      user_name: users.get(r.user_info_uuid)?.full_name ?? null,
      user_document: users.get(r.user_info_uuid)?.document ?? null,
      decided_by_name: r.decided_by ? admins.get(r.decided_by) ?? null : null,
      proof_url: r.proof_path && this.storage.getPresignedUrl ? await this.storage.getPresignedUrl(r.proof_path).catch(() => null) : null,
    })));
    return { data, meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
  }

  /** O financeiro fez o Pix por fora: o admin marca como Pago e anexa o comprovante (PDF/JPG/PNG até 5 MB). */
  async pay(input: { uuid: string; admin_uuid: string; file?: { buffer: Buffer; originalname: string; size: number }; now?: Date }) {
    const w = await this.repo.findById(input.uuid);
    if (!w) throw new CustomError('Saque não encontrado.', 404);
    if (w.status !== 'REQUESTED') throw new CustomError('Este saque já foi decidido.', 400);
    const file = input.file;
    if (!file?.buffer?.length) throw new CustomError('Anexe o comprovante do Pix.', 400);
    if (file.size > MAX_PROOF_BYTES || file.buffer.length > MAX_PROOF_BYTES) throw new CustomError('O arquivo é maior que 5 MB.', 400);
    const mime = detectProofMime(file.buffer);
    if (!mime) throw new CustomError('Formato não suportado. Envie PDF, JPG ou PNG.', 400);

    const stored = await this.storage.upload({ ...file, fieldname: 'file', encoding: '7bit', mimetype: mime, originalname: `saque-${w.uuid}-${Date.now()}.${EXT[mime]}` } as any, 'withdrawal-proofs', true, true);
    if (stored.error || !stored.data?.path) throw new CustomError('Falha ao salvar o comprovante. Tente novamente.', 500);
    const safeName = (file.originalname || `comprovante.${EXT[mime]}`).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
    try {
      const paid = await this.repo.markPaid(w.uuid, input.admin_uuid, { path: stored.data.path, name: safeName }, input.now ?? new Date());
      await this.notify(paid.user_info_uuid, 'Saque pago', `Seu saque de ${brl(paid.amount)} foi pago por Pix.`);
      return view(paid);
    } catch (e) {
      // Se o pagamento chegou a ser gravado com este arquivo (a falha foi depois), o comprovante fica e o pedido vale como pago.
      const after = await this.repo.findById(w.uuid).catch(() => null);
      if (after?.status === 'PAID' && after.proof_path === stored.data.path) return view(after);
      await this.storage.delete(stored.data.path, true).catch(() => {}); // perdeu a corrida: não deixa arquivo solto
      throw e;
    }
  }

  async reject(input: { uuid: string; admin_uuid: string; reason: string; now?: Date }) {
    const reason = (input.reason ?? '').toString().trim();
    if (reason.length < 5 || reason.length > 300) throw new CustomError('Informe o motivo da recusa (de 5 a 300 caracteres).', 400);
    const w = await this.repo.closeAndRefund(input.uuid, { kind: 'REJECTED', admin_uuid: input.admin_uuid, reason, now: input.now ?? new Date() });
    await this.notify(w.user_info_uuid, 'Saque recusado', `Seu saque de ${brl(w.amount)} foi recusado e o valor voltou para a sua carteira. Motivo: ${reason}`);
    return view(w);
  }
}
