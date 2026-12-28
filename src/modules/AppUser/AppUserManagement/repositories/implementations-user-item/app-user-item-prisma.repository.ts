import { applyGroupLimitToMembers, changePostpaidLimit, ChangeLimitResult, creditOnActivation } from '../../../../../infra/databases/postpaid-limit';
import { UserItemEventType, UserItemStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { Uuid } from '../../../../../@shared/ValueObjects/uuid.vo';
import { prismaClient } from '../../../../../infra/databases/prisma.config';
import {
    AppUserItemEntity,
    AppUserItemProps,
} from '../../entities/app-user-item.entity';
import { OutputFindAllAppUserItemsDTO } from '../../usecases/UserItem/find-all-by-employer/dto/find-user-item.dto';
import { ActivateManyResult, AppUserItemWithDetails, IAppUserItemRepository, InputListCollaboratorsRepoDTO } from '../app-user-item-repository';
import { newDateF } from '../../../../../utils/date';
import { CustomError } from '../../../../../errors/custom.error';

export class AppUserItemPrismaRepository implements IAppUserItemRepository {
    async upsert(entity: AppUserItemEntity): Promise<void> {
        console.log("Iniciando upsert do AppUserItemEntity com UUID:", entity.uuid.uuid);
        // 1. Obtém os dados formatados da entidade via toJSON()
        const data = entity.toJSON();
        console.log("Dados extraídos da entidade:", data);
        const now = new Date().toISOString();

        // 2. Chamada do Prisma Upsert
        await prismaClient.userItem.upsert({
            where: {
                uuid: data.uuid, // Chave de busca
            },
            // --- SE FOR CRIAR (Mapear TUDO usando os dados do JSON) ---
            create: {
                uuid: data.uuid,
                user_info_uuid: data.user_info_uuid,
                business_info_uuid: data.business_info_uuid, // Pode ser null (B2C)
                item_uuid: data.item_uuid,
                item_name: data.item_name,
                balance: 0, // saldo só entra por crédito com extrato
                group_uuid: data.group_uuid ? data.group_uuid : null,
                status: data.status,

                blocked_at: data.blocked_at,
                block_reason: data.block_reason,
                cancelled_at: data.cancelled_at,
                cancel_reason: data.cancel_reason,
                cancelling_request_at: data.cancelling_request_at,
                grace_period_end_date: data.grace_period_end_date,
                created_at: data.created_at,
                updated_at: now, // Primeira data de atualização
            },
            // 
            update: {
                // Chaves Estrangeiras (user_info e item geralmente não mudam, mas business e group podem)
                user_info_uuid: data.user_info_uuid,
                business_info_uuid: data.business_info_uuid,
                item_uuid: data.item_uuid,
                group_uuid: data.group_uuid ? data.group_uuid : null,

                item_name: data.item_name,


                // O saldo NUNCA é regravado aqui (poderia apagar um pagamento simultâneo e não deixa extrato).

                status: data.status,

                // Datas e Motivos (podem mudar)
                blocked_at: data.blocked_at,
                block_reason: data.block_reason,
                cancelled_at: data.cancelled_at,
                cancel_reason: data.cancel_reason,
                cancelling_request_at: data.cancelling_request_at,
                grace_period_end_date: data.grace_period_end_date,

                updated_at: now, // Força nova data de atualização
            },
        });
    }
    async findSpecificUserItem(
        userInfoId: string,
        itemId: string,
        businessInfoId: string | null
    ): Promise<AppUserItemEntity | null> {
        const raw = await prismaClient.userItem.findFirst({
            where: {
                user_info_uuid: userInfoId,
                item_uuid: itemId,
                // Aqui está a mágica: se businessInfoId for null, o Prisma busca onde é NULL.
                business_info_uuid: businessInfoId,
            },
            include: {
                Item: true,
                BenefitGroups: true,
            },
        });

        if (!raw) return null;

        // Reutiliza a lógica de mapeamento (veja o método privado abaixo)
        return this.mapToDomain(raw);
    }

    async updateBalanceAndHistory(
        userItemUuid: string,
        newBalanceInCents: number,
        previousBalanceInCents: number,
        transactionUuid: string | null, // Pode ser o UUID da transação de depósito do empregador
        eventType: UserItemEventType
    ): Promise<void> {
        await prismaClient.$transaction(async (tx) => {
            // 1. Atualizar o saldo do UserItem
            await tx.userItem.update({
                where: { uuid: userItemUuid },
                data: {
                    balance: newBalanceInCents,
                    updated_at: newDateF(new Date()),
                },
            });

            // 2. Criar o registro de histórico
            await tx.userItemHistory.create({
                data: {
                    user_item_uuid: userItemUuid,
                    event_type: eventType,
                    amount: newBalanceInCents - previousBalanceInCents, // O valor que foi 'adicionado' ou 'alterado'
                    balance_before: previousBalanceInCents,
                    balance_after: newBalanceInCents,
                    related_transaction_uuid: transactionUuid, // Pode ser null ou o UUID do depósito
                },
            });
        });
    }
    async findUserItemsWithBenefitGroupsByEmployerAndUserInfoIds(
        employerUuid: string,
        userInfoUuids: string[]
    ): Promise<AppUserItemEntity[]> {
        const userItemsData = await prismaClient.userItem.findMany({
            where: {
                // Filtra por empregador E pela lista de user_info_uuids
                business_info_uuid: employerUuid,
                user_info_uuid: { in: userInfoUuids },
                status: UserItemStatus.active, // Exemplo
            },
            include: {
                BenefitGroups: true,
                Item: true,
            },
        });

        if (userItemsData.length === 0) {
            return [];
        }

        // Mapeie os resultados do Prisma para suas AppUserItemEntity
        return userItemsData.map((userItem) => {
            const itemProps: AppUserItemProps = {
                uuid: new Uuid(userItem.uuid),
                user_info_uuid: new Uuid(userItem.user_info_uuid), // Ajuste aqui se user_info_uuid não for o app_user_uuid diretamente
                business_info_uuid: new Uuid(userItem.business_info_uuid), // Adicione este se UserItem tiver employer_uuid
                balance: userItem.balance,
                item_name: userItem.item_name,
                item_type: userItem.Item.item_type,
                item_category: userItem.Item.item_category,
                item_uuid: new Uuid(userItem.item_uuid),
                status: userItem.status,
                group_uuid: userItem.BenefitGroups
                    ? new Uuid(userItem.BenefitGroups.uuid)
                    : null,
                group_name: userItem.BenefitGroups
                    ? userItem.BenefitGroups.group_name
                    : null,
                group_value: userItem.BenefitGroups
                    ? userItem.BenefitGroups.value
                    : null,
                group_is_default: userItem.BenefitGroups
                    ? userItem.BenefitGroups.is_default
                    : null, // Assumindo 'is_default' no BenefitGroups
                created_at: userItem.created_at,
                updated_at: userItem.updated_at,
            };
            return AppUserItemEntity.hydrate(itemProps);
        });
    }
    async findAllUserItemsByEmployer(
        userInfoId: string,
        businessInfoId: string
    ): Promise<AppUserItemEntity[] | []> {
        const userItemsData = await prismaClient.userItem.findMany({
            where: {
                user_info_uuid: userInfoId,
                business_info_uuid: businessInfoId,
            },
            include: {
                Item: true,
                Business: true,
                BenefitGroups: true,
            },
        });

        if (userItemsData.length === 0) {
            return [];
        }

        // Usamos .map para "hidratar" cada resultado em uma instância de classe real
        return userItemsData.map((userItem) => {
            const itemProps: AppUserItemProps = {
                uuid: new Uuid(userItem.uuid),
                business_info_uuid: userItem.Business
                    ? new Uuid(userItem.Business.uuid)
                    : null,
                fantasy_name: userItem.Business
                    ? userItem.Business.fantasy_name
                    : null,
                user_info_uuid: new Uuid(userItem.user_info_uuid),
                item_uuid: new Uuid(userItem.item_uuid),
                item_type: userItem.Item.item_type,
                item_category: userItem.Item.item_category,
                img_url: userItem.Item.img_url,
                item_name: userItem.item_name,
                balance: userItem.balance,
                status: userItem.status,
                blocked_at: userItem.blocked_at,
                cancelled_at: userItem.cancelled_at,
                block_reason: userItem.block_reason,
                cancel_reason: userItem.cancel_reason,
                cancelling_request_at: userItem.cancelling_request_at,
                grace_period_end_date: userItem.grace_period_end_date,
                group_uuid: userItem.BenefitGroups
                    ? new Uuid(userItem.BenefitGroups.uuid)
                    : null,
                group_name: userItem.BenefitGroups
                    ? userItem.BenefitGroups.group_name
                    : null,
                group_value: userItem.BenefitGroups
                    ? userItem.BenefitGroups.value
                    : null,
                group_is_default: userItem.BenefitGroups
                    ? userItem.BenefitGroups.is_default
                    : null,
                created_at: userItem.created_at,
                updated_at: userItem.updated_at,
            };
            return AppUserItemEntity.hydrate(itemProps);
        });
    }
    async findDebitUserItem(
        userInfoId: string
    ): Promise<AppUserItemEntity | null> {
        const correctItemUuidStr = process.env.CORRECT_ITEM_UUID;
        if (!correctItemUuidStr) {
            // Isso é um erro grave de configuração do servidor, deve explodir.
            throw new CustomError("CRITICAL: Environment variable CORRECT_ITEM_UUID is not set.", 500);
        }
        const userItemData = await prismaClient.userItem.findFirst({
            where: {
                item_uuid: correctItemUuidStr,
                user_info_uuid: userInfoId,
            },
            include: {
                Item: true,
                BenefitGroups: true,
            },
        });

        if (!userItemData) return null;
        const userItemProps: AppUserItemProps = {
            uuid: new Uuid(userItemData.uuid),
            user_info_uuid: new Uuid(userItemData.user_info_uuid),
            business_info_uuid: userItemData.business_info_uuid
                ? new Uuid(userItemData.business_info_uuid)
                : null,
            item_uuid: new Uuid(userItemData.item_uuid),
            item_name: userItemData.item_name,
            item_category: userItemData.Item.item_category,
            balance: userItemData.balance, // O valor já vem em centavos do banco
            status: userItemData.status,
            group_uuid: userItemData.group_uuid
                ? new Uuid(userItemData.group_uuid)
                : null,
            // Incluímos os dados do grupo, que são parte do estado da entidade
            group_name: userItemData.BenefitGroups?.group_name,
            group_value: userItemData.BenefitGroups?.value,
            group_is_default: userItemData.BenefitGroups?.is_default,
            // Incluímos outros campos importantes que a entidade precisa
            img_url: userItemData.Item.img_url,
            cancelled_at: userItemData.cancelled_at,
            blocked_at: userItemData.blocked_at,
            block_reason: userItemData.block_reason,
            cancel_reason: userItemData.cancel_reason,
            cancelling_request_at: userItemData.cancelling_request_at,
            grace_period_end_date: userItemData.grace_period_end_date,
            created_at: userItemData.created_at,
            updated_at: userItemData.updated_at,
        };

        // 2. Usamos o método de fábrica `hydrate` para reconstruir a entidade.
        return AppUserItemEntity.hydrate(userItemProps);
    }

    async findByItemUuidAndUserInfo(
        userInfoId: string,
        itemId: string
    ): Promise<AppUserItemEntity | null> {
        const userItemData = await prismaClient.userItem.findFirst({
            // Use this.prisma
            where: {
                item_uuid: itemId,
                user_info_uuid: userInfoId,
            },
            include: {
                Item: true,
                BenefitGroups: true,
            },
        });

        if (!userItemData) return null;
        // Reutiliza a lógica de mapeamento
        return this.mapToDomain(userItemData);
    }

    async findItemByEmployeeAndBusiness(
        userInfoId: string,
        business_info_uuid: string,
        itemId: string
    ): Promise<AppUserItemEntity | null> {
        const userItemData = await prismaClient.userItem.findFirst({
            where: {
                business_info_uuid: business_info_uuid,
                user_info_uuid: userInfoId,
                item_uuid: itemId,
            },
            include: {
                Item: true,
                BenefitGroups: true,
            },
        });

        if (!userItemData) return null;

        const userItemProps: AppUserItemProps = {
            uuid: new Uuid(userItemData.uuid),
            user_info_uuid: new Uuid(userItemData.user_info_uuid),
            business_info_uuid: userItemData.business_info_uuid
                ? new Uuid(userItemData.business_info_uuid)
                : null,
            item_uuid: new Uuid(userItemData.item_uuid),
            item_name: userItemData.item_name,
            item_category: userItemData.Item.item_category,
            balance: userItemData.balance, // O valor já vem em centavos do banco
            status: userItemData.status,
            group_uuid: userItemData.group_uuid
                ? new Uuid(userItemData.group_uuid)
                : null,
            // Incluímos os dados do grupo, que são parte do estado da entidade
            group_name: userItemData.BenefitGroups?.group_name,
            group_value: userItemData.BenefitGroups?.value,
            group_is_default: userItemData.BenefitGroups?.is_default,
            // Incluímos outros campos importantes que a entidade precisa
            img_url: userItemData.Item.img_url,
            cancelled_at: userItemData.cancelled_at,
            blocked_at: userItemData.blocked_at,
            block_reason: userItemData.block_reason,
            cancel_reason: userItemData.cancel_reason,
            cancelling_request_at: userItemData.cancelling_request_at,
            grace_period_end_date: userItemData.grace_period_end_date,
            created_at: userItemData.created_at,
            updated_at: userItemData.updated_at,
        };

        // 2. Usamos o método de fábrica `hydrate` para reconstruir a entidade.
        return AppUserItemEntity.hydrate(userItemProps);
    }
    async create(entity: AppUserItemEntity): Promise<void> {
        await prismaClient.userItem.create({
            data: {
                uuid: entity.uuid.uuid,
                user_info_uuid: entity.user_info_uuid.uuid,
                business_info_uuid: entity.business_info_uuid.uuid,
                item_uuid: entity.item_uuid.uuid,
                item_name: entity.item_name,
                balance: 0, // saldo só entra por crédito com extrato (createActivatedWithCredit / ativação / recarga)
                group_uuid: entity.group_uuid.uuid,
                status: entity.status,
                blocked_at: entity.blocked_at,
                cancelled_at: entity.cancelled_at,
                block_reason: entity.block_reason,
                cancel_reason: entity.cancel_reason,
                grace_period_end_date: entity.grace_period_end_date,
                created_at: entity.created_at,
            },
        });
    }
    async changePostpaidLimit(input: { userItemUuid: string; businessInfoUuid: string; newLimit: number }): Promise<ChangeLimitResult> {
        return prismaClient.$transaction((tx) => changePostpaidLimit(tx, input));
    }

    async updateGroupAndApplyLimitToMembers(input: { groupUuid: string; businessInfoUuid: string; groupName: string; newLimit: number; previousGroupLimit: number }): Promise<{ increased: number; scheduled: number; unchanged: number }> {
        return prismaClient.$transaction(async (tx) => {
            await tx.benefitGroups.update({
                where: { uuid: input.groupUuid },
                data: { group_name: input.groupName, value: input.newLimit, updated_at: newDateF(new Date()) },
            });
            return applyGroupLimitToMembers(tx, input);
        }, { timeout: 60000, maxWait: 10000 });
    }

    async activateWithCredit(entity: AppUserItemEntity, opts: { creditTo: number | null; cycleLimit: number | null }): Promise<void> {
        const d = entity.toJSON();
        await prismaClient.$transaction(async (tx) => {
            // Status e grupo; o saldo só muda pelo crédito abaixo (com a linha travada e extrato).
            await tx.userItem.update({
                where: { uuid: d.uuid },
                data: {
                    status: d.status,
                    group_uuid: d.group_uuid,
                    blocked_at: d.blocked_at,
                    block_reason: d.block_reason,
                    updated_at: newDateF(new Date()),
                },
            });
            if (opts.creditTo !== null) await creditOnActivation(tx, d.uuid, opts.creditTo, opts.cycleLimit);
        });
    }

    async createActivatedWithCredit(entity: AppUserItemEntity, opts: { cycleLimit: number | null }): Promise<void> {
        const d = entity.toJSON();
        await prismaClient.$transaction(async (tx) => {
            await tx.userItem.create({
                data: {
                    uuid: d.uuid,
                    user_info_uuid: d.user_info_uuid,
                    business_info_uuid: d.business_info_uuid,
                    item_uuid: d.item_uuid,
                    item_name: d.item_name,
                    balance: 0,
                    group_uuid: d.group_uuid,
                    status: d.status,
                    created_at: d.created_at,
                },
            });
            await creditOnActivation(tx, d.uuid, d.balance, opts.cycleLimit);
        });
    }

    async updateStatusFields(entity: AppUserItemEntity): Promise<void> {
        const d = entity.toJSON();
        await prismaClient.userItem.update({
            where: { uuid: d.uuid },
            data: {
                status: d.status,
                blocked_at: d.blocked_at,
                cancelled_at: d.cancelled_at,
                block_reason: d.block_reason,
                cancel_reason: d.cancel_reason,
                cancelling_request_at: d.cancelling_request_at,
                grace_period_end_date: d.grace_period_end_date,
                updated_at: d.updated_at,
            },
        });
    }
    async update(entity: AppUserItemEntity): Promise<void> {
        const dataToSave = entity.toJSON();
        await prismaClient.userItem.update({
            where: {
                uuid: dataToSave.uuid,
            },
            data: {
                uuid: dataToSave.uuid,
                user_info_uuid: dataToSave.user_info_uuid,
                group_uuid: dataToSave.group_uuid,
                item_uuid: dataToSave.item_uuid,
                item_name: dataToSave.item_name,
                // saldo não é gravado aqui: só muda por operações atômicas com extrato
                status: dataToSave.status,
                blocked_at: dataToSave.blocked_at,
                cancelled_at: dataToSave.cancelled_at,
                block_reason: dataToSave.block_reason,
                cancel_reason: dataToSave.cancel_reason,
                cancelling_request_at: dataToSave.cancelling_request_at,
                grace_period_end_date: dataToSave.grace_period_end_date,
                updated_at: dataToSave.updated_at,
            },
        });
    }
    async find(id: Uuid): Promise<AppUserItemEntity | null> {
        const userItemData = await prismaClient.userItem.findUnique({
            where: {
                uuid: id.uuid,
            },
            include: {
                Item: true,
                BenefitGroups: true,
                Business: true,
            },
        });

        if (!userItemData) {
            return null;
        }

        // 1. Mapeamos os dados brutos do Prisma para o formato `AppUserItemProps`.
        //    Isso garante que todos os dados necessários para a entidade sejam fornecidos.
        const userItemProps: AppUserItemProps = {
            uuid: new Uuid(userItemData.uuid),
            user_info_uuid: new Uuid(userItemData.user_info_uuid),
            business_info_uuid: userItemData.business_info_uuid
                ? new Uuid(userItemData.business_info_uuid)
                : null,
            item_uuid: new Uuid(userItemData.item_uuid),
            item_name: userItemData.item_name,
            item_category: userItemData.Item.item_category,
            balance: userItemData.balance, // O valor já vem em centavos do banco
            status: userItemData.status,
            group_uuid: userItemData.group_uuid
                ? new Uuid(userItemData.group_uuid)
                : null,
            // Incluímos os dados do grupo, que são parte do estado da entidade
            group_name: userItemData.BenefitGroups?.group_name,
            group_value: userItemData.BenefitGroups?.value,
            group_is_default: userItemData.BenefitGroups?.is_default,
            // Incluímos outros campos importantes que a entidade precisa
            img_url: userItemData.Item.img_url,
            cancelled_at: userItemData.cancelled_at,
            blocked_at: userItemData.blocked_at,
            block_reason: userItemData.block_reason,
            cancel_reason: userItemData.cancel_reason,
            cancelling_request_at: userItemData.cancelling_request_at,
            grace_period_end_date: userItemData.grace_period_end_date,
            created_at: userItemData.created_at,
            updated_at: userItemData.updated_at,
        };

        // 2. Usamos o método de fábrica `hydrate` para reconstruir a entidade.
        return AppUserItemEntity.hydrate(userItemProps);
    }
    findAll(): Promise<AppUserItemEntity[]> {
        throw new Error('Method not implemented.');
    }

    async findItemsWithExpiredGracePeriod(referenceDate: Date): Promise<AppUserItemEntity[]> {
        const expiredItems = await prismaClient.userItem.findMany({
            where: {
                status: 'to_be_cancelled',
                balance: {
                    lte: 0 // Cancela definitivamente qualquer item agendado cujo saldo já tenha zerado
                }
            },
            include: { Item: true } // mapToDomain precisa da categoria do benefício
        });
        return expiredItems.map(item => this.mapToDomain(item));
    }

    async findAllUserItems(userInfoId: string): Promise<AppUserItemEntity[]> {
        const userItemsData = await prismaClient.userItem.findMany({
            where: {
                user_info_uuid: userInfoId,
            },
            include: {
                Item: true,
                Business: true, // Incluímos o BusinessInfo completo
                BenefitGroups: true,
            },
        });
        if (userItemsData.length === 0) {
            return [];
        }

        // Usamos .map para "hidratar" cada resultado em uma instância de classe real
        return userItemsData.map((userItem) => {
            const itemProps: AppUserItemProps = {
                uuid: new Uuid(userItem.uuid),
                business_info_uuid: userItem.Business
                    ? new Uuid(userItem.Business.uuid)
                    : null,
                fantasy_name: userItem.Business
                    ? userItem.Business.fantasy_name
                    : null,
                user_info_uuid: new Uuid(userItem.user_info_uuid),
                item_uuid: new Uuid(userItem.item_uuid),
                item_type: userItem.Item.item_type,
                item_category: userItem.Item.item_category,
                img_url: userItem.Item.img_url,
                item_name: userItem.item_name,
                balance: userItem.balance,
                status: userItem.status,
                blocked_at: userItem.blocked_at,
                cancelled_at: userItem.cancelled_at,
                block_reason: userItem.block_reason,
                cancel_reason: userItem.cancel_reason,
                cancelling_request_at: userItem.cancelling_request_at,
                grace_period_end_date: userItem.grace_period_end_date,
                group_uuid: userItem.BenefitGroups
                    ? new Uuid(userItem.BenefitGroups.uuid)
                    : null,
                group_name: userItem.BenefitGroups
                    ? userItem.BenefitGroups.group_name
                    : null,
                group_value: userItem.BenefitGroups
                    ? userItem.BenefitGroups.value
                    : null,
                group_is_default: userItem.BenefitGroups
                    ? userItem.BenefitGroups.is_default
                    : null,
                created_at: userItem.created_at,
                updated_at: userItem.updated_at,
            };
            return AppUserItemEntity.hydrate(itemProps);
        });
    }

    async updateStatusBulk(uuids: Uuid[], newStatus: string): Promise<void> {
        // 1. Defesa contra array vazio
        if (uuids.length === 0) {
            return;
        }

        // 2. Conversão de VO para string
        const rawUuids = uuids.map(uuidVO => uuidVO.uuid);

        // 3. Execução do updateMany
        const updateData: any = {
            status: newStatus as UserItemStatus,
            updated_at: newDateF(new Date())
        };

        if (newStatus === 'cancelled') {
            updateData.cancelled_at = newDateF(new Date());
        }

        await prismaClient.userItem.updateMany({
            where: {
                uuid: {
                    in: rawUuids
                }
            },
            data: updateData
        });
    }

    async activateManyByBusinessAndItem(
        business_info_uuid: string,
        item_uuid: string,
        users: { user_info_uuid: string, custom_value?: number }[]
    ): Promise<ActivateManyResult> {
        const user_uuids = users.map(u => u.user_info_uuid);
        return await prismaClient.$transaction(async (tx) => {
            const itemsToActivate = await tx.userItem.findMany({
                where: {
                    business_info_uuid: business_info_uuid,
                    item_uuid: item_uuid,
                    user_info_uuid: {
                        in: user_uuids
                    },
                    status: {
                        in: ['inactive', 'blocked', 'active']
                    }
                },
                orderBy: { uuid: 'asc' }, // mesma ordem de travas em todas as rotinas (evita deadlock)
                include: {
                    Item: true,
                    BenefitGroups: true
                }
            });


            if (itemsToActivate.length === 0) return { activated: 0, increased: 0, scheduled: 0, scheduleCancelled: 0, unchanged: 0 };

            const result: ActivateManyResult = { activated: 0, increased: 0, scheduled: 0, scheduleCancelled: 0, unchanged: 0 };
            const countLimit = (r: { outcome: string }) => { if (r.outcome === 'increased') result.increased++; else if (r.outcome === 'scheduled') result.scheduled++; else if (r.outcome === 'schedule_cancelled') result.scheduleCancelled++; else result.unchanged++; };

            for (const item of itemsToActivate) {
                const isPostpaid = item.Item?.item_category === 'pos_pago';
                const groupValue = item.BenefitGroups?.value || 0;
                const reqUser = users.find(u => u.user_info_uuid === item.user_info_uuid);
                const customCents = reqUser && reqUser.custom_value !== undefined ? Math.round(reqUser.custom_value * 100) : undefined;

                if (item.status === 'active') {
                    // Pré-pago ativo não é afetado. Pós-pago ativo só muda se vier um novo limite
                    // (aumento vale na hora; redução fica para o próximo ciclo).
                    if (isPostpaid && customCents !== undefined) {
                        countLimit(await changePostpaidLimit(tx, { userItemUuid: item.uuid, businessInfoUuid: business_info_uuid, newLimit: customCents }));
                    }
                    continue;
                }

                await tx.userItem.update({
                    where: { uuid: item.uuid },
                    data: { status: 'active', updated_at: newDateF(new Date()) }
                });

                if (item.status === 'inactive') {
                    // Primeira ativação do pós-pago: o limite entra como crédito, com extrato.
                    if (isPostpaid) {
                        const limit = customCents !== undefined ? customCents : groupValue;
                        await creditOnActivation(tx, item.uuid, limit, limit);
                    }
                } else if (isPostpaid && customCents !== undefined) {
                    // Reativação de benefício bloqueado: mantém o consumo do ciclo; só ajusta se vier novo limite.
                    countLimit(await changePostpaidLimit(tx, { userItemUuid: item.uuid, businessInfoUuid: business_info_uuid, newLimit: customCents }));
                }

                result.activated++;
            }

            return result;
        });
    }

    async findAllByItemAndBusinessPaginated(
        params: InputListCollaboratorsRepoDTO
    ): Promise<{ items: AppUserItemWithDetails[]; total: number }> {

        // Auto-sync: Garante que todos os colaboradores ativos da empresa possuam registro user_item para este benefício
        try {
            const employees = await prismaClient.employee.findMany({
                where: {
                    business_info_uuid: params.business_info_uuid,
                    status: 'active'
                },
                select: { user_info_uuid: true }
            });

            if (employees.length > 0) {
                const existingUserItems = await prismaClient.userItem.findMany({
                    where: {
                        business_info_uuid: params.business_info_uuid,
                        item_uuid: params.item_uuid,
                        user_info_uuid: { in: employees.map((e) => e.user_info_uuid) }
                    },
                    select: { user_info_uuid: true }
                });

                const existingSet = new Set(existingUserItems.map((ui) => ui.user_info_uuid));
                const missingEmployees = employees.filter((e) => !existingSet.has(e.user_info_uuid));

                if (missingEmployees.length > 0) {
                    const employerItem = await prismaClient.employerItemDetails.findFirst({
                        where: {
                            business_info_uuid: params.business_info_uuid,
                            item_uuid: params.item_uuid
                        },
                        include: {
                            BenefitGroups: {
                                where: { is_default: true }
                            },
                            Item: {
                                select: { name: true }
                            }
                        }
                    });

                    const defaultGroup = employerItem?.BenefitGroups?.[0];
                    const itemName = employerItem?.Item?.name || 'Benefício';
                    const now = newDateF(new Date());

                    await prismaClient.userItem.createMany({
                        data: missingEmployees.map((emp) => ({
                            uuid: randomUUID(),
                            user_info_uuid: emp.user_info_uuid,
                            business_info_uuid: params.business_info_uuid,
                            item_uuid: params.item_uuid,
                            item_name: itemName,
                            // Nenhum benefício nasce com saldo (pós-pago: limite na ativação; pré-pago: só por recarga).
                            balance: 0,
                            group_uuid: defaultGroup ? defaultGroup.uuid : null,
                            status: 'inactive' as UserItemStatus,
                            created_at: now
                        })),
                        skipDuplicates: true
                    });
                }
            }
        } catch (syncError) {
            console.error('Erro ao sincronizar colaboradores para o benefício:', syncError);
        }

        const skip = (params.page - 1) * params.limit;

        // 1. Monta o filtro dinâmico
        const whereClause: any = {
            business_info_uuid: params.business_info_uuid,
            item_uuid: params.item_uuid,
        };

        if (params.status && params.status !== 'all') {
            whereClause.status = params.status;
        }

        if (params.search) {
            whereClause.OR = [
                { UserInfo: { full_name: { contains: params.search, mode: 'insensitive' } } },
                { UserInfo: { document: { contains: params.search } } },
                { UserInfo: { Employee: { some: { company_internal_code: { contains: params.search, mode: 'insensitive' }, business_info_uuid: params.business_info_uuid } } } }
            ];
        }

        // 2. Executa a Transação
        const [total, prismaItems] = await prismaClient.$transaction([

            prismaClient.userItem.count({
                where: whereClause
            }),

            prismaClient.userItem.findMany({
                where: whereClause,
                skip: skip,
                take: params.limit,
                orderBy: {
                    UserInfo: {
                        full_name: 'asc'
                    }
                },
                include: {
                    UserInfo: {
                        include: {
                            Employee: {
                                where: {
                                    business_info_uuid: params.business_info_uuid
                                }
                            }
                        }
                    },
                    // CORREÇÃO DO ERRO: Adicionado 'Item: true'
                    // Sem isso, o mapToDomain falha ao tentar ler item_category
                    Item: true,
                    BenefitGroups: {
                        select: {
                            group_name: true,
                            value: true
                        }
                    }
                }
            })
        ]);

        // 3. Mapeamento Campo a Campo (Sem spread operator)
        const items = prismaItems.map((item) => {
            const entity = this.mapToDomain(item);

            // Retornamos um objeto explícito combinando a Entidade + Detalhes
            // Usamos 'as unknown as' para satisfazer o TypeScript pois estamos 
            // retornando um objeto literal que imita a classe + props extras
            return {
                uuid: entity.uuid,
                user_info_uuid: entity.user_info_uuid,
                business_info_uuid: entity.business_info_uuid,
                item_uuid: entity.item_uuid,
                item_name: entity.item_name,
                item_category: entity.item_category,
                balance: entity.balance,
                status: entity.status,
                group_uuid: entity.group_uuid,

                // Campos Opcionais da Entidade
                group_name: entity.group_name,
                group_value: entity.group_value,
                group_is_default: entity.group_is_default,
                img_url: entity.img_url,

                // Limite do pós-pago (centavos): vigente (ou o do grupo, se ainda não definido) e redução agendada
                current_limit: item.cycle_limit ?? item.BenefitGroups?.value ?? null,
                next_cycle_limit: item.next_cycle_limit ?? null,

                // Datas e Motivos
                blocked_at: entity.blocked_at,
                block_reason: entity.block_reason,
                cancelled_at: entity.cancelled_at,
                cancel_reason: entity.cancel_reason,
                cancelling_request_at: entity.cancelling_request_at,
                grace_period_end_date: entity.grace_period_end_date,
                created_at: entity.created_at,
                updated_at: entity.updated_at,

                // --- CAMPOS EXTRAS (JOIN) ---
                UserInfo: item.UserInfo,
                BenefitGroups: item.BenefitGroups

            } as unknown as AppUserItemWithDetails;
        });

        return { items, total };
    }

    async findAllActiveByBusinessAndItem(
        businessInfoUuid: string,
        itemUuid: string
    ): Promise<AppUserItemEntity[]> {
        const models = await prismaClient.userItem.findMany({
            where: {
                business_info_uuid: businessInfoUuid,
                item_uuid: itemUuid,
                status: 'active' // REGRA: Apenas colaboradores ativos aparecem na recarga
            },
            include: {
                UserInfo: true,      // Necessário para exibir Nome e CPF na tabela
                BenefitGroups: true,  // CRUCIAL: Necessário para pegar o 'value' (valor padrão do grupo)
                Item: true           // Necessário para pegar detalhes do item, se precisar
            },
            orderBy: {
                UserInfo: {
                    full_name: 'asc' // Já traz ordenado alfabeticamente para o RH
                }
            }
        });

        // No arquivo do repositório
        return models.map((model) => {
            // 1. Cria a entidade básica usando o método existente
            const entity = AppUserItemEntity.hydrate({
                uuid: new Uuid(model.uuid),
                user_info_uuid: new Uuid(model.user_info_uuid),
                item_uuid: new Uuid(model.item_uuid),
                business_info_uuid: model.business_info_uuid ? new Uuid(model.business_info_uuid) : null,

                // Passa os valores JÁ EM CENTAVOS (hydrate não multiplica por 100)
                balance: model.balance,
                group_value: model.BenefitGroups?.value || 0, // Se não tiver grupo, zero

                status: model.status,
                item_name: model.item_name,
                item_category: model.Item?.item_category || 'pre_pago', // Fallback seguro
                item_type: model.Item?.item_type || 'programa',         // Fallback seguro

                // ... preencha o resto das props obrigatórias ...
                group_uuid: model.group_uuid ? new Uuid(model.group_uuid) : null,
                group_name: model.BenefitGroups?.group_name || '',

                created_at: model.created_at ? model.created_at : undefined, // Verifique se é Date ou String no seu banco
                updated_at: model.updated_at ? model.updated_at : undefined
            });

            // 2. Injeta os dados extras que buscamos no include
            if (model.UserInfo) {
                entity.UserInfo = {
                    full_name: model.UserInfo.full_name,
                    document: model.UserInfo.document,
                    email: model.UserInfo.email
                };
            }

            if (model.BenefitGroups) {
                entity.BenefitGroups = {
                    uuid: model.BenefitGroups.uuid,
                    group_name: model.BenefitGroups.group_name,
                    value: model.BenefitGroups.value
                };
            }

            return entity;
        });
    }

    async findManyByUuids(uuids: string[]): Promise<AppUserItemEntity[]> {
        const models = await prismaClient.userItem.findMany({
            where: {
                uuid: { in: uuids }
            },
            include: {
                UserInfo: true,      // Traz nome e doc (Vital para o Snapshot)
                BenefitGroups: true, // Traz nome do grupo e valor original
                Item: true           // Traz categoria e tipo
            }
        });

        return models.map((model) => {
            // 1. Hidrata a entidade com todos os campos obrigatórios e opcionais
            const entity = AppUserItemEntity.hydrate({
                uuid: new Uuid(model.uuid),
                user_info_uuid: new Uuid(model.user_info_uuid),
                item_uuid: new Uuid(model.item_uuid),
                business_info_uuid: model.business_info_uuid ? new Uuid(model.business_info_uuid) : null,

                // Valores Financeiros (Mantém em centavos, conforme o banco)
                balance: model.balance,
                group_value: model.BenefitGroups?.value, 
                //employee_salary: model. || undefined,

                // Status e Identificação
                status: model.status,
                item_name: model.item_name,
                fantasy_name: null, // O include não trouxe BusinessInfo, então nulo

                // Dados do Item (Vindos da relação)
                item_category: model.Item?.item_category || 'pre_pago',
                item_type: model.Item?.item_type || 'programa',
                img_url: model.Item?.img_url || null,

                // Dados do Grupo
                group_uuid: model.group_uuid ? new Uuid(model.group_uuid) : null,
                group_name: model.BenefitGroups?.group_name,
                group_is_default: model.BenefitGroups?.is_default,

                // Campos de Controle e Bloqueio
                blocked_at: model.blocked_at,
                cancelled_at: model.cancelled_at,
                cancelling_request_at: model.cancelling_request_at,
                block_reason: model.block_reason,
                cancel_reason: model.cancel_reason,
                grace_period_end_date: model.grace_period_end_date,

                // Datas (Convertendo de Date do Prisma para String da Entity)
                created_at: model.created_at ? model.created_at : undefined,
                updated_at: model.updated_at ? model.updated_at : undefined,
            });

            // 2. Injeta os dados do Usuário na propriedade pública (Vital para o Snapshot)
            if (model.UserInfo) {
                entity.UserInfo = {
                    full_name: model.UserInfo.full_name,
                    document: model.UserInfo.document,
                    email: model.UserInfo.email
                };
            }

            // 3. Injeta os dados do Grupo na propriedade pública
            if (model.BenefitGroups) {
                entity.BenefitGroups = {
                    uuid: model.BenefitGroups.uuid,
                    group_name: model.BenefitGroups.group_name,
                    value: model.BenefitGroups.value
                };
            }

            return entity;
        });
    }
    private mapToDomain(userItemData: any): AppUserItemEntity {
        const userItemProps: AppUserItemProps = {
            uuid: new Uuid(userItemData.uuid),
            user_info_uuid: new Uuid(userItemData.user_info_uuid),
            business_info_uuid: userItemData.business_info_uuid
                ? new Uuid(userItemData.business_info_uuid)
                : null,
            item_uuid: new Uuid(userItemData.item_uuid),
            item_name: userItemData.item_name,
            // Assumindo que sua entidade AppUserItemEntity espera o enum ItemCategory
            item_category: userItemData.Item.item_category,
            balance: userItemData.balance,
            status: userItemData.status,
            group_uuid: userItemData.group_uuid
                ? new Uuid(userItemData.group_uuid)
                : null,
            group_name: userItemData.BenefitGroups?.group_name,
            group_value: userItemData.BenefitGroups?.value,
            group_is_default: userItemData.BenefitGroups?.is_default,
            img_url: userItemData.Item.img_url,
            cancelled_at: userItemData.cancelled_at,
            blocked_at: userItemData.blocked_at,
            block_reason: userItemData.block_reason,
            cancel_reason: userItemData.cancel_reason,
            cancelling_request_at: userItemData.cancelling_request_at,
            grace_period_end_date: userItemData.grace_period_end_date,
            created_at: userItemData.created_at,
            updated_at: userItemData.updated_at,
        };
        return AppUserItemEntity.hydrate(userItemProps);
    }
}
