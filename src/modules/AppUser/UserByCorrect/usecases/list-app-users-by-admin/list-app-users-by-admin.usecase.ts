import { DocumentFileStatus, IAppUserInfoRepository } from "../../../AppUserManagement/repositories/app-user-info.repository";

export const APP_USERS_PAGE_SIZE = 15;

export type DocumentsSummary = 'not_sent' | 'under_analysis' | 'approved' | 'denied' | 'incomplete';

/** Resume a situação considerando apenas os arquivos que o usuário enviou. */
export function summarizeDocuments(files: DocumentFileStatus[]): DocumentsSummary {
    const sent = files.filter((file) => !!file.url);

    if (sent.length === 0) return 'not_sent';
    if (sent.some((file) => file.status === 'denied')) return 'denied';
    if (sent.some((file) => file.status === 'under_analysis')) return 'under_analysis';
    if (sent.every((file) => file.status === 'approved')) return 'approved';
    return 'incomplete';
}

export class ListAppUsersByAdminUsecase {
    constructor(private readonly appUserInfoRepository: IAppUserInfoRepository) {}

    async execute(requestedPage: number) {
        const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
        const { users, total } = await this.appUserInfoRepository.listForAdmin(page, APP_USERS_PAGE_SIZE);

        return {
            data: users.map(({ document_files, ...user }) => ({
                ...user,
                documents_status: summarizeDocuments(document_files),
            })),
            meta: {
                total_records: total,
                current_page: page,
                limit: APP_USERS_PAGE_SIZE,
                total_pages: Math.max(1, Math.ceil(total / APP_USERS_PAGE_SIZE)),
            },
        };
    }
}
