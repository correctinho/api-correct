import { orderRepository, deliveryProvider } from '../../Ecommerce/Orders/usecases';
import { ExpireEcommerceOrdersJob } from './ExpireEcommerceOrdersJob';

export const expireEcommerceOrdersJob = new ExpireEcommerceOrdersJob(orderRepository, deliveryProvider);
