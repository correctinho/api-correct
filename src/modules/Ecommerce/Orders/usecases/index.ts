import { DeliveryProviderSelector } from '../../../../infra/providers/deliveries/DeliveryProviderSelector';
import { AppUserInfoPrismaRepository } from '../../../AppUser/AppUserManagement/repositories/implementations-user-info/app-user-info-prisma.repository';
import { CompanyAddressPrismaRepository } from '../../../Company/CompanyAddress/repositories/implementations/company-address-prisma.repository';
import { PartnerConfigPrismaRepository } from '../../../Company/PartnerConfig/repositories/implementations/prisma/partner-config-prisma.repository';
import { EcommerceOrderPrismaRepository } from '../repositories/ecommerce-order-prisma.repository';
import { ConfirmOrderUseCase } from './confirm-order.usecase';
import { CallCourierUseCase } from './call-courier.usecase';
import { OrderActionsController } from './order-actions.controller';
import { RejectOrderUseCase } from './reject-order.usecase';
import { ListBusinessOrdersUseCase, ListUserOrdersUseCase } from './list-orders.usecase';

const orderRepository = new EcommerceOrderPrismaRepository();
const deliveryProvider = new DeliveryProviderSelector();

const confirmOrderUseCase = new ConfirmOrderUseCase(orderRepository);
const callCourierUseCase = new CallCourierUseCase(
    orderRepository,
    new PartnerConfigPrismaRepository(),
    new CompanyAddressPrismaRepository(),
    new AppUserInfoPrismaRepository(),
    deliveryProvider,
);
const rejectOrderUseCase = new RejectOrderUseCase(orderRepository);

export const orderActionsController = new OrderActionsController(
    confirmOrderUseCase, rejectOrderUseCase, callCourierUseCase, new ListBusinessOrdersUseCase(orderRepository), new ListUserOrdersUseCase(orderRepository),
);
export { orderRepository, deliveryProvider };
