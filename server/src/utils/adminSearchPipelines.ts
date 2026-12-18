import mongoose, { type PipelineStage } from "mongoose";

export interface AdminSearchFacet<T> {
    totalRecords: Array<{ count: number }>;
    results: T[];
}

interface SearchPipelineOptions {
    search: string;
    status?: string;
    skip: number;
    limit: number;
}

interface ShopSearchPipelineOptions extends SearchPipelineOptions {
    userCollection: string;
}

interface OrderSearchPipelineOptions extends SearchPipelineOptions {
    userCollection: string;
    shopCollection: string;
}

export function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function createLiteralSubstringRegex(
    search: string
): RegExp | undefined {
    return search ? new RegExp(escapeRegExp(search), "i") : undefined;
}

export function buildAdminShopSearchPipeline({
    search,
    status,
    skip,
    limit,
    userCollection,
}: ShopSearchPipelineOptions): PipelineStage[] {
    const searchRegex = createLiteralSubstringRegex(search);
    const pipeline: PipelineStage[] = [];

    if (status) {
        pipeline.push({ $match: { approvalStatus: status } });
    }

    if (searchRegex) {
        pipeline.push(
            {
                $lookup: {
                    from: userCollection,
                    let: { ownerId: "$owner_id" },
                    pipeline: [
                        {
                            $match: {
                                $expr: { $eq: ["$_id", "$$ownerId"] },
                            },
                        },
                        { $match: { name: searchRegex } },
                        { $project: { _id: 1 } },
                    ],
                    as: "__adminSearchOwner",
                },
            },
            {
                $match: {
                    $or: [
                        { name: searchRegex },
                        { owner_name: searchRegex },
                        { phone: searchRegex },
                        { "__adminSearchOwner.0": { $exists: true } },
                    ],
                },
            },
            { $unset: "__adminSearchOwner" }
        );
    }

    pipeline.push({
        $facet: {
            totalRecords: [{ $count: "count" }],
            results: [
                { $sort: { createdAt: -1, _id: -1 } },
                { $skip: skip },
                { $limit: limit },
                {
                    $lookup: {
                        from: userCollection,
                        let: { ownerId: "$owner_id" },
                        pipeline: [
                            {
                                $match: {
                                    $expr: { $eq: ["$_id", "$$ownerId"] },
                                },
                            },
                            { $project: { _id: 1, name: 1 } },
                        ],
                        as: "__adminOwner",
                    },
                },
                {
                    $set: {
                        owner_id: {
                            $ifNull: [
                                {
                                    $arrayElemAt: ["$__adminOwner", 0],
                                },
                                null,
                            ],
                        },
                    },
                },
                { $unset: "__adminOwner" },
                {
                    $project: {
                        _id: 1,
                        name: 1,
                        address: 1,
                        owner_name: 1,
                        phone: 1,
                        city: 1,
                        approvalStatus: 1,
                        is_open: 1,
                        createdAt: 1,
                        owner_id: 1,
                    },
                },
            ],
        },
    });

    return pipeline;
}

export function buildAdminOrderSearchPipeline({
    search,
    status,
    skip,
    limit,
    userCollection,
    shopCollection,
}: OrderSearchPipelineOptions): PipelineStage[] {
    const searchRegex = createLiteralSubstringRegex(search);
    const pipeline: PipelineStage[] = [];

    if (status) {
        pipeline.push({ $match: { status } });
    }

    if (searchRegex) {
        const customerId = mongoose.Types.ObjectId.isValid(search)
            ? new mongoose.Types.ObjectId(search)
            : undefined;
        const orderSearchClauses: Record<string, unknown>[] = [
            { order_number: searchRegex },
            ...(customerId ? [{ _id: customerId }] : []),
            { "__adminSearchCustomer.0": { $exists: true } },
            { "__adminSearchShop.0": { $exists: true } },
        ];

        pipeline.push(
            {
                $lookup: {
                    from: userCollection,
                    let: { customerId: "$customer_id" },
                    pipeline: [
                        {
                            $match: {
                                role: "customer",
                                $expr: {
                                    $eq: ["$_id", "$$customerId"],
                                },
                            },
                        },
                        {
                            $match: {
                                $or: [
                                    { name: searchRegex },
                                    { email: searchRegex },
                                    { phone: searchRegex },
                                ],
                            },
                        },
                        { $project: { _id: 1 } },
                    ],
                    as: "__adminSearchCustomer",
                },
            },
            {
                $lookup: {
                    from: shopCollection,
                    let: { shopId: "$shop_id" },
                    pipeline: [
                        {
                            $match: {
                                $expr: { $eq: ["$_id", "$$shopId"] },
                            },
                        },
                        {
                            $match: {
                                $or: [
                                    { name: searchRegex },
                                    { city: searchRegex },
                                    { phone: searchRegex },
                                ],
                            },
                        },
                        { $project: { _id: 1 } },
                    ],
                    as: "__adminSearchShop",
                },
            },
            { $match: { $or: orderSearchClauses } },
            {
                $unset: [
                    "__adminSearchCustomer",
                    "__adminSearchShop",
                ],
            }
        );
    }

    pipeline.push({
        $facet: {
            totalRecords: [{ $count: "count" }],
            results: [
                { $sort: { _id: -1 } },
                { $skip: skip },
                { $limit: limit },
                {
                    $lookup: {
                        from: userCollection,
                        let: { customerId: "$customer_id" },
                        pipeline: [
                            {
                                $match: {
                                    $expr: {
                                        $eq: ["$_id", "$$customerId"],
                                    },
                                },
                            },
                            {
                                $project: {
                                    _id: 1,
                                    name: 1,
                                    email: 1,
                                },
                            },
                        ],
                        as: "__adminCustomer",
                    },
                },
                {
                    $set: {
                        customer_id: {
                            $ifNull: [
                                {
                                    $arrayElemAt: ["$__adminCustomer", 0],
                                },
                                null,
                            ],
                        },
                    },
                },
                { $unset: "__adminCustomer" },
                {
                    $lookup: {
                        from: shopCollection,
                        let: { shopId: "$shop_id" },
                        pipeline: [
                            {
                                $match: {
                                    $expr: { $eq: ["$_id", "$$shopId"] },
                                },
                            },
                            {
                                $project: {
                                    _id: 1,
                                    name: 1,
                                    city: 1,
                                },
                            },
                        ],
                        as: "__adminShop",
                    },
                },
                {
                    $set: {
                        shop_id: {
                            $ifNull: [
                                { $arrayElemAt: ["$__adminShop", 0] },
                                null,
                            ],
                        },
                    },
                },
                { $unset: "__adminShop" },
                {
                    $project: {
                        _id: 1,
                        order_number: 1,
                        customer_id: 1,
                        shop_id: 1,
                        status: 1,
                        price_estimate: 1,
                        final_price: 1,
                        estimate_status: 1,
                        estimate_note: 1,
                        estimated_time_minutes: 1,
                        file_name: 1,
                        file_type: 1,
                        file_size: 1,
                        total_pages: 1,
                        copies: 1,
                        paper_size: 1,
                        sides: 1,
                        color_mode: 1,
                        pageSelection: 1,
                        customPages: 1,
                        colorPages: 1,
                        bwPages: 1,
                        pagesPerSide: 1,
                        special_instructions: 1,
                    },
                },
            ],
        },
    });

    return pipeline;
}

export function createAdminShopSearchResponse<T>(
    facet: AdminSearchFacet<T>,
    currentPage: number,
    pageSize: number
) {
    const totalRecords = facet.totalRecords[0]?.count ?? 0;

    return {
        success: true,
        count: totalRecords,
        shops: facet.results,
        pagination: {
            totalRecords,
            currentPage,
            pageSize,
            totalPages: Math.ceil(totalRecords / pageSize),
        },
    };
}

export function createAdminOrderSearchResponse<
    T extends { _id: { getTimestamp(): Date } },
>(
    facet: AdminSearchFacet<T>,
    currentPage: number,
    pageSize: number
) {
    const totalRecords = facet.totalRecords[0]?.count ?? 0;

    return {
        success: true,
        orders: facet.results.map((order) => ({
            ...order,
            createdAt: order._id.getTimestamp().toISOString(),
        })),
        pagination: {
            totalRecords,
            currentPage,
            pageSize,
            totalPages: Math.ceil(totalRecords / pageSize),
        },
    };
}
