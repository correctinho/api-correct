import { OneSignalPushNotificationProvider } from '../../../infra/providers/PushNotificationProvider/implementations/onesignal-push-notification.provider';
import { ManualCreditsPrismaRepository } from '../infra/manual-credits.prisma.repository';
import { ManualCreditsUsecases } from '../application/manual-credits.usecases';
import { ManualCreditsController } from './manual-credits.controller';

export const manualCreditsController = new ManualCreditsController(new ManualCreditsUsecases(new ManualCreditsPrismaRepository(), new OneSignalPushNotificationProvider()));
