import { PasswordBCrypt } from '../../../infra/shared/crypto/password.bcrypt';
import { OneSignalPushNotificationProvider } from '../../../infra/providers/PushNotificationProvider/implementations/onesignal-push-notification.provider';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { StorageSelector } from '../../../infra/providers/storage/storage-selector';
import { WithdrawalsPrismaRepository } from '../infra/withdrawals.prisma.repository';
import { WithdrawalsUsecases } from '../application/withdrawals.usecases';
import { WithdrawalsController } from './withdrawals.controller';

export const withdrawalsController = new WithdrawalsController(
  new WithdrawalsUsecases(new WithdrawalsPrismaRepository(), new PasswordBCrypt(), new OneSignalPushNotificationProvider(), new AxiosSlackProvider(), new StorageSelector()),
);
