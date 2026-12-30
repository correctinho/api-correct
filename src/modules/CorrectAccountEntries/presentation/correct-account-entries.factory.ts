import { CorrectAccountEntriesPrismaRepository } from '../infra/correct-account-entries.prisma.repository';
import { CorrectAccountEntriesUsecases } from '../application/correct-account-entries.usecases';
import { CorrectAccountEntriesController } from './correct-account-entries.controller';

export const correctAccountEntriesController = new CorrectAccountEntriesController(new CorrectAccountEntriesUsecases(new CorrectAccountEntriesPrismaRepository()));
