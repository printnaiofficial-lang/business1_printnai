export interface OwnedFileFilter {
    _id: string;
    user_id: string;
}

export async function findFileOwnedByUser<TFile>(
    fileId: string,
    userId: string,
    findOne: (filter: OwnedFileFilter) => PromiseLike<TFile | null>,
): Promise<TFile | null> {
    return await findOne({ _id: fileId, user_id: userId });
}

export interface OwnerShopFilter {
    owner_id: string;
}

export async function findShopOwnedByUser<TShop>(
    userId: string,
    findOne: (filter: OwnerShopFilter) => PromiseLike<TShop | null>,
): Promise<TShop | null> {
    return await findOne({ owner_id: userId });
}

export async function findOrderInOwnedShop<
    TShop extends { _id: unknown },
    TOrder,
>(
    userId: string,
    orderId: string,
    findShop: (filter: OwnerShopFilter) => PromiseLike<TShop | null>,
    findOrder: (filter: { _id: string; shop_id: TShop["_id"] }) => PromiseLike<TOrder | null>,
): Promise<
    | { reason: "shop_not_found" }
    | { reason: "order_not_found" }
    | { shop: TShop; order: TOrder }
> {
    const shop = await findShopOwnedByUser(userId, findShop);
    if (!shop) return { reason: "shop_not_found" };

    const order = await findOrder({ _id: orderId, shop_id: shop._id });
    if (!order) return { reason: "order_not_found" };

    return { shop, order };
}

export function isShopOwner(role: string): boolean {
    return role === "shop_owner";
}
