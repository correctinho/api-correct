import { sendTargetedMegaPromotionPushController } from "../../modules/Ecommerce/Products/usecases/send-targeted-mega-promotion-push";
import { getRankedMegaPromotionsController } from "../../modules/Ecommerce/Products/usecases/get-ranked-mega-promotions";
import { request, Router } from "express";
import { correctIsAuth } from "../../infra/shared/middlewares/CorrectAdmin/correct-admin-auth.middleware";
import { findCategoryController } from "../../modules/Ecommerce/Categories/usecases/findCategory";
import { findAllCategoriesController } from "../../modules/Ecommerce/Categories/usecases/findAllCategories";
import { createProductController } from "../../modules/Ecommerce/Products/usecases/create-product";
import { companyIsAuth } from "../../infra/shared/middlewares/CompanyAdmin/company-admin-auth.middlware";
import multerConfig from "../../infra/shared/multer/multer.config";
import { uploadImage } from "../../infra/shared/multer/multer-memory.config";
import { createProductControllerOnMinio } from "../../modules/Ecommerce/Products/usecases/create-product/index-minio";
import { findBusinessProducts } from "../../modules/Ecommerce/Products/usecases/find-business-products";
import { findProductController } from "../../modules/Ecommerce/Products/usecases/find-product-by-id";
import { uploadProducImageController } from "../../modules/Ecommerce/Products/usecases/upload-product-images";
import multer from "multer";
import uploadConfig from '../../infra/shared/multer/multer.csv.memory.config'
import { deleteProductController } from "../../modules/Ecommerce/Products/usecases/delete-product";
import { deleteProductImagesController } from "../../modules/Ecommerce/Products/usecases/delete-product-image";
import { updateProduct } from "../../modules/Ecommerce/Products/usecases/update-product";
import { appUserIsAuth } from "../../infra/shared/middlewares/AppUser/app-user-auth.middleware";
import { createCategoryController } from "../../modules/Ecommerce/Categories/usecases/createCategory";
import { addItemToCart } from "../../modules/Ecommerce/Carts/usecases/add-item-to-cart";
import { updateCartItem } from "../../modules/Ecommerce/Carts/usecases/update-cart-item-quantity";
import { deleteCartItemController } from "../../modules/Ecommerce/Carts/usecases/delete-cart-item";
import { listCartsController } from "../../modules/Ecommerce/Carts/usecases/list-user-carts";
import { getCartDetailsController } from "../../modules/Ecommerce/Carts/usecases/get-cart-details";
import { lookupProductByEanController } from "../../modules/Ecommerce/Products/usecases/lookup-product-by-ean";
import { quoteCartFreightController } from "../../modules/Ecommerce/Carts/usecases/quote-cart-freight";
import { getAddressFromCoordsController } from "../../modules/Ecommerce/Address/useCases/get-address-from-coords";
import { processCartPaymentController } from "../../modules/Ecommerce/Checkout/usecases/process-cart-payment";
import { orderActionsController } from "../../modules/Ecommerce/Orders/usecases";
import { requireRole } from "../../infra/shared/middlewares/CompanyAdmin/role.middleware";

const ecommerceRouter = Router()
const upload = multer(uploadConfig.upload())

//Create Category by correct admin - Tested
ecommerceRouter.post('/ecommerce/category', correctIsAuth, async (request, response) => {
  await createCategoryController.handle(request, response)
})

//Find categry by uuid
ecommerceRouter.get('/ecommerce/category', async (request, response) => {
  await findCategoryController.handle(request, response)
})

// Find all categories
ecommerceRouter.get('/ecommerce/categories', async (request, response) => {
  await findAllCategoriesController.handle(request, response)
})

//Register product by business user with no image
ecommerceRouter.post("/ecommerce/product/no-image", companyIsAuth, requireRole(['marketing']), async (request, response) => {
  await createProductController.handle(request, response)
})
//REgister product by business user with image
ecommerceRouter.post('/ecommerce/product', companyIsAuth, requireRole(['marketing']), uploadImage.array('file', 5), async (request, response) => {
  await createProductControllerOnMinio.handle(request, response)
})

//upload product images - PRODUCTS ON SUPABASE
ecommerceRouter.post('/ecommerce/product/:product_uuid/images', companyIsAuth, requireRole(['marketing']), uploadImage.array('file', 5), async (request, response) => {
  await uploadProducImageController.handle(request, response)
})

// find public business products
ecommerceRouter.get('/ecommerce/business/:business_info_uuid/products', async (request, response) => {
  await findBusinessProducts.handle(request, response)
})
ecommerceRouter.get('/ecommerce/business/products', companyIsAuth, requireRole(['marketing', 'sales']), async (request, response) => {
  await findBusinessProducts.handle(request, response)
})

// lookup product by ean
ecommerceRouter.get('/ecommerce/product/ean/:ean', companyIsAuth, requireRole(['marketing', 'sales']), async (request, response) => {
  await lookupProductByEanController.handle(request, response)
})

// find product by id
ecommerceRouter.get('/ecommerce/product/:product_uuid', async (request, response) => {
  await findProductController.handle(request, response)
})

//delete product
ecommerceRouter.patch('/ecommerce/product/:product_uuid/delete', companyIsAuth, requireRole(['marketing']), async (request, response) => {
  await deleteProductController.handle(request, response)
})

//update product
ecommerceRouter.put('/ecommerce/product/:productId', companyIsAuth, requireRole(['marketing']), async (request, response) => {
  await updateProduct.handle(request, response)
})

//delete product images
ecommerceRouter.patch('/ecommerce/product/:productId/images/delete', companyIsAuth, requireRole(['marketing']), async (request, response) => {
  await deleteProductImagesController.handle(request, response)
})

//add item to cart by appuser
ecommerceRouter.post('/ecommerce/cart/item', appUserIsAuth, async (request, response) => {
  await addItemToCart.handle(request, response)
})

//update item quantity in cart
ecommerceRouter.patch('/ecommerce/cart/item/:itemId', appUserIsAuth, async (request, response) => {
  await updateCartItem.handle(request, response)
})

//delete item from cart
ecommerceRouter.delete('/ecommerce/cart/item/:itemId', appUserIsAuth, async (request, response) => {
  await deleteCartItemController.handle(request, response)
})

//get user carts
ecommerceRouter.get('/ecommerce/user/carts', appUserIsAuth, async (request, response) => {
  await listCartsController.handle(request, response)
})

//get cart details by id
ecommerceRouter.get('/ecommerce/cart/:cartId', appUserIsAuth, async (request, response) => {
  await getCartDetailsController.handle(request, response)
})

//quote cart freight
ecommerceRouter.post('/ecommerce/cart/:uuid/quote-freight', appUserIsAuth, async (request, response) => {
  await quoteCartFreightController.handle(request, response)
})

// reverse geocode
ecommerceRouter.get('/address/reverse', async (request, response) => {
  await getAddressFromCoordsController.handle(request, response)
})

// Pedidos com entrega: lista da loja (tela "Pedidos") e lista do cliente (acompanhamento no app)
ecommerceRouter.get('/ecommerce/orders/business', companyIsAuth, requireRole(['sales']), async (request, response) => {
  await orderActionsController.listForBusiness(request, response)
})
ecommerceRouter.get('/ecommerce/orders/mine', appUserIsAuth, async (request, response) => {
  await orderActionsController.listForUser(request, response)
})

// A loja confirma ou recusa um pedido com entrega (prazo de 10 minutos)
ecommerceRouter.post('/ecommerce/orders/:uuid/confirm', companyIsAuth, requireRole(['sales']), async (request, response) => {
  await orderActionsController.confirm(request, response)
})
ecommerceRouter.post('/ecommerce/orders/:uuid/call-courier', companyIsAuth, requireRole(['sales']), async (request, response) => {
  await orderActionsController.callCourier(request, response)
})
ecommerceRouter.post('/ecommerce/orders/:uuid/reject', companyIsAuth, requireRole(['sales']), async (request, response) => {
  await orderActionsController.reject(request, response)
})

// process cart payment
ecommerceRouter.post('/ecommerce/cart/checkout', appUserIsAuth, async (request, response) => {
  await processCartPaymentController.handle(request, response)
})


// get ranked mega promotions for home carousel feed (AI scoring & recommendation)
ecommerceRouter.get('/ecommerce/mega-promotions/home-feed', appUserIsAuth, async (request, response) => {
  await getRankedMegaPromotionsController.handle(request, response);
});


// dispatch targeted push notification for mega promotion (OneSignal)
ecommerceRouter.post('/ecommerce/mega-promotions/:productUuid/dispatch-push', async (request, response) => {
  await sendTargetedMegaPromotionPushController.handle(request, response);
});

export { ecommerceRouter }
