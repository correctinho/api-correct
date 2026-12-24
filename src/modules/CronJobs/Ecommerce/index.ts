import { orderRepository, deliveryProvider } from '../../Ecommerce/Orders/usecases';
import { OrderNotifier } from '../../Ecommerce/Orders/services/order-notifier';
import { MailProviderSelector } from '../../../infra/providers/MailProvider/MailProviderSelector';
import { ExpireEcommerceOrdersJob } from './ExpireEcommerceOrdersJob';

export const expireEcommerceOrdersJob = new ExpireEcommerceOrdersJob(orderRepository, deliveryProvider, new OrderNotifier(orderRepository, new MailProviderSelector()));
