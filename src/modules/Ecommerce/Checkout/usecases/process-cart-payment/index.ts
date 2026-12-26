import { ProcessCartPaymentUseCase } from "./process-cart-payment.usecase";
import { ProcessCartPaymentController } from "./process-cart-payment.controller";
import { CartPrismaRepository } from "../../../Carts/repositories/implementations/cart-prisma.repository";
import { AppUserItemPrismaRepository } from "../../../../AppUser/AppUserManagement/repositories/implementations-user-item/app-user-item-prisma.repository";
import { PartnerConfigPrismaRepository } from "../../../../Company/PartnerConfig/repositories/implementations/prisma/partner-config-prisma.repository";
import { EcommerceCheckoutPrismaRepository } from "../../repositories/implementations/ecommerce-checkout-prisma.repository";
import { DeliveryProviderSelector } from "../../../../../infra/providers/deliveries/DeliveryProviderSelector";
import { OrderNotifier } from "../../../Orders/services/order-notifier";
import { EcommerceOrderPrismaRepository } from "../../../Orders/repositories/ecommerce-order-prisma.repository";
import { MailProviderSelector } from "../../../../../infra/providers/MailProvider/MailProviderSelector";
import { PasswordBCrypt } from "../../../../../infra/shared/crypto/password.bcrypt";
import { CompanyAddressPrismaRepository } from "../../../../Company/CompanyAddress/repositories/implementations/company-address-prisma.repository";
import { AppUserInfoPrismaRepository } from "../../../../AppUser/AppUserManagement/repositories/implementations-user-info/app-user-info-prisma.repository";

const cartRepository = new CartPrismaRepository();
const userItemRepository = new AppUserItemPrismaRepository();
const partnerConfigRepository = new PartnerConfigPrismaRepository();
const ecommerceCheckoutRepository = new EcommerceCheckoutPrismaRepository();
const deliveryProvider = new DeliveryProviderSelector();
const companyAddressRepository = new CompanyAddressPrismaRepository();
const userInfoRepository = new AppUserInfoPrismaRepository();
const orderNotifier = new OrderNotifier(new EcommerceOrderPrismaRepository(), new MailProviderSelector());

const processCartPaymentUseCase = new ProcessCartPaymentUseCase(
  cartRepository,
  userItemRepository,
  partnerConfigRepository,
  ecommerceCheckoutRepository,
  deliveryProvider,
  companyAddressRepository,
  userInfoRepository,
  new PasswordBCrypt(),
  orderNotifier
);

const processCartPaymentController = new ProcessCartPaymentController(
  processCartPaymentUseCase
);

export { processCartPaymentController };
