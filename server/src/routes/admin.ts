
import { User } from "../models/User.js";
import { ORDER_STATUSES, Order } from "../models/Order.js";
import { Router, Response } from "express";
import { Shop, type IShop } from "../models/Shop.js";
import { AdminSettings } from "../models/AdminSettings.js";
import mongoose from "mongoose";
import {
    ADMIN_ACTIVITY_ACTIONS,
    AdminActivityLog,
    type AdminActivityAction,
} from "../models/AdminActivityLog.js";
import { recordAdminActivity } from "../services/adminActivityLog.js";
import {
    authenticate,
    requireAdmin,
    AuthRequest,
} from "../middleware/auth.js";
import {
    authenticatedUserKey,
    createRateLimitMiddleware,
    requestIpKey,
} from "../utils/rateLimit.js";
import {
    buildAdminOrderSearchPipeline,
    buildAdminShopSearchPipeline,
    createAdminOrderSearchResponse,
    createAdminShopSearchResponse,
    escapeRegExp,
    type AdminSearchFacet,
} from "../utils/adminSearchPipelines.js";
import { AdminSearchConcurrencyLimiter } from "../utils/adminSearchConcurrency.js";

const router = Router();
const MAX_ADMIN_SEARCH_OFFSET = 10_000;
const ADMIN_QUERY_MAX_TIME_MS = 5000;
const adminSearchConcurrencyLimiter = new AdminSearchConcurrencyLimiter();
const adminSearchRateLimit = createRateLimitMiddleware([
    {
        limit: 30,
        windowMs: 60_000,
        key: authenticatedUserKey,
    },
    {
        limit: 60,
        windowMs: 60_000,
        key: requestIpKey,
    },
]);

function sendAdminSearchUnavailable(res: Response) {
    return res
        .set("Retry-After", "2")
        .status(503)
        .json({
            message:
                "Admin search capacity is temporarily unavailable. Please retry shortly.",
        });
}

function isMongoExecutionTimeout(error: unknown): boolean {
    return (
        typeof error === "object" &&
        error !== null &&
        (("code" in error && error.code === 50) ||
            ("codeName" in error &&
                error.codeName === "MaxTimeMSExpired"))
    );
}

type ApprovalStatus = IShop["approvalStatus"];
type ShopMutationOutcome =
    | { type: "success" }
    | { type: "not-found" }
    | { type: "conflict"; approvalStatus: ApprovalStatus };
type AnalyticsPeriod = "7days" | "30days" | "90days" | "12months";
type ActivityLogFilter = {
    action?: AdminActivityAction;
    createdAt?: { $gte?: Date; $lt?: Date };
    $or?: Array<
        | { adminId: mongoose.Types.ObjectId }
        | { $text: { $search: string } }
    >;
};

const ANALYTICS_PERIODS: readonly AnalyticsPeriod[] = [
    "7days",
    "30days",
    "90days",
    "12months",
];
const IN_PROGRESS_ORDER_STATUSES = [
    "pending",
    "placed",
    "accepted",
    "awaiting_payment",
    "payment_submitted",
    "confirmed",
    "printing",
    "ready",
];
type AdminOrderStatus = (typeof ORDER_STATUSES)[number];

function isApprovalStatus(status: string): status is ApprovalStatus {
    return (
        status === "pending" ||
        status === "approved" ||
        status === "rejected"
    );
}

function isAdminOrderStatus(status: string): status is AdminOrderStatus {
    return ORDER_STATUSES.some((allowedStatus) => allowedStatus === status);
}

function isAnalyticsPeriod(period: string): period is AnalyticsPeriod {
    return ANALYTICS_PERIODS.some((allowedPeriod) => allowedPeriod === period);
}

function getAnalyticsRange(
    period: AnalyticsPeriod,
    now = new Date()
): { start: Date; end: Date; interval: "day" | "month" } {
    if (period === "12months") {
        return {
            start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)),
            end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
            interval: "month",
        };
    }

    const days = period === "7days" ? 7 : period === "30days" ? 30 : 90;
    return {
        start: new Date(
            Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                now.getUTCDate() - days + 1
            )
        ),
        end: new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
        ),
        interval: "day",
    };
}

function getAnalyticsBucketKeys(
    start: Date,
    end: Date,
    interval: "day" | "month"
): string[] {
    const keys: string[] = [];
    let cursor = new Date(start);

    while (cursor < end) {
        if (interval === "month") {
            keys.push(
                `${cursor.getUTCFullYear()}-${String(
                    cursor.getUTCMonth() + 1
                ).padStart(2, "0")}`
            );
            cursor = new Date(
                Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1)
            );
        } else {
            keys.push(cursor.toISOString().slice(0, 10));
            cursor = new Date(
                Date.UTC(
                    cursor.getUTCFullYear(),
                    cursor.getUTCMonth(),
                    cursor.getUTCDate() + 1
                )
            );
        }
    }

    return keys;
}

function parsePositiveInteger(
    value: unknown,
    defaultValue: number,
    maximum: number
): number | null {
    if (value === undefined) return defaultValue;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return null;

    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed <= maximum ? parsed : null;
}

function parseAdminSearchPagination(
    rawPage: unknown,
    rawLimit: unknown,
    defaultLimit: number
): { page: number; limit: number; skip: number } | null {
    const page = parsePositiveInteger(
        rawPage,
        1,
        MAX_ADMIN_SEARCH_OFFSET + 1
    );
    const limit = parsePositiveInteger(rawLimit, defaultLimit, 100);
    if (page === null || limit === null) return null;

    const skip = (page - 1) * limit;
    if (skip > MAX_ADMIN_SEARCH_OFFSET) return null;

    return { page, limit, skip };
}

function isAdminActivityAction(action: string): action is AdminActivityAction {
    return ADMIN_ACTIVITY_ACTIONS.some(
        (allowedAction) => allowedAction === action
    );
}

function parseActivityDate(value: unknown): Date | null | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return null;
    }

    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
        ? null
        : date;
}

/* GET: Admin shop directory */
router.get(
    "/shops",
    authenticate,
    requireAdmin,
    adminSearchRateLimit,
    async (req, res) => {
        const requestedStatus = req.query.status;
        let statusFilter: ApprovalStatus | undefined;
        if (requestedStatus !== undefined && requestedStatus !== "all") {
            if (
                typeof requestedStatus !== "string" ||
                !isApprovalStatus(requestedStatus)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid shop approval status",
                });
            }
            statusFilter = requestedStatus;
        }

        const rawSearch = req.query.search;
        if (rawSearch !== undefined && typeof rawSearch !== "string") {
            return res.status(400).json({
                success: false,
                message: "Invalid search query",
            });
        }

        const search = rawSearch?.trim() ?? "";
        if ((rawSearch?.length ?? 0) > 100) {
            return res.status(400).json({
                success: false,
                message: "Search query must be 100 characters or fewer",
            });
        }

        const pagination = parseAdminSearchPagination(
            req.query.page,
            req.query.limit,
            20
        );
        if (!pagination) {
            return res.status(400).json({
                success: false,
                message: "Invalid shop pagination",
            });
        }
        const { page, limit, skip } = pagination;

        const releasePermit = adminSearchConcurrencyLimiter.tryAcquire(1);
        if (!releasePermit) {
            return sendAdminSearchUnavailable(res);
        }

        try {
            const [facet] = await Shop.aggregate<
                AdminSearchFacet<Record<string, unknown>>
            >(
                buildAdminShopSearchPipeline({
                    search,
                    status: statusFilter,
                    skip,
                    limit,
                    userCollection: User.collection.name,
                })
            )
                .allowDiskUse(true)
                .option({ maxTimeMS: 5000 });

            return res
                .status(200)
                .json(createAdminShopSearchResponse(facet, page, limit));
        } catch (error) {
            if (isMongoExecutionTimeout(error)) {
                return sendAdminSearchUnavailable(res);
            }

            console.error("Fetch admin shops error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to fetch shops",
            });
        } finally {
            releasePermit();
        }
    }
);

/* GET: Admin customer directory */
router.get(
    "/customers",
    authenticate,
    requireAdmin,
    adminSearchRateLimit,
    async (req, res) => {
        const rawSearch = req.query.search;
        if (rawSearch !== undefined && typeof rawSearch !== "string") {
            return res.status(400).json({
                success: false,
                message: "Invalid search query",
            });
        }

        const search = rawSearch?.trim() ?? "";
        if (search.length > 100) {
            return res.status(400).json({
                success: false,
                message: "Search query must be 100 characters or fewer",
            });
        }

        const rawStatus = req.query.status;
        if (
            rawStatus !== undefined &&
            (typeof rawStatus !== "string" ||
                !["all", "active", "inactive"].includes(rawStatus))
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid customer status",
            });
        }

        const pagination = parseAdminSearchPagination(
            req.query.page,
            req.query.limit,
            20
        );
        if (!pagination) {
            return res.status(400).json({
                success: false,
                message: "Page or limit is invalid",
            });
        }
        const { page, limit, skip } = pagination;

        const searchRegex = search
            ? new RegExp(escapeRegExp(search), "i")
            : undefined;
        const filter = {
            role: "customer" as const,
            ...(rawStatus === "active"
                ? { isActive: true }
                : rawStatus === "inactive"
                    ? { isActive: false }
                    : {}),
            ...(searchRegex
                ? {
                    $or: [
                        { name: searchRegex },
                        { email: searchRegex },
                        { phone: searchRegex },
                    ],
                }
                : {}),
        };

        const releasePermit = adminSearchConcurrencyLimiter.tryAcquire(2);
        if (!releasePermit) {
            return sendAdminSearchUnavailable(res);
        }

        try {
            const [customersResult, totalRecordsResult] =
                await Promise.allSettled([
                    User.find(filter)
                        .select("name email phone isActive createdAt")
                        .sort({ createdAt: -1, _id: -1 })
                        .skip(skip)
                        .limit(limit)
                        .maxTimeMS(5000)
                        .lean(),
                    User.countDocuments(filter).maxTimeMS(5000),
                ]);
            if (customersResult.status === "rejected") {
                throw customersResult.reason;
            }
            if (totalRecordsResult.status === "rejected") {
                throw totalRecordsResult.reason;
            }
            const customers = customersResult.value;
            const totalRecords = totalRecordsResult.value;

            return res.status(200).json({
                success: true,
                customers,
                pagination: {
                    totalRecords,
                    currentPage: page,
                    pageSize: limit,
                    totalPages: Math.ceil(totalRecords / limit),
                },
            });
        } catch (error) {
            if (isMongoExecutionTimeout(error)) {
                return sendAdminSearchUnavailable(res);
            }

            console.error("Fetch admin customers error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to fetch customers",
            });
        } finally {
            releasePermit();
        }
    }
);

/* GET: Admin order directory */
router.get(
    "/orders",
    authenticate,
    requireAdmin,
    adminSearchRateLimit,
    async (req, res) => {
        const rawSearch = req.query.search;
        if (rawSearch !== undefined && typeof rawSearch !== "string") {
            return res.status(400).json({
                success: false,
                message: "Invalid search query",
            });
        }

        const search = rawSearch?.trim() ?? "";
        if (search.length > 100) {
            return res.status(400).json({
                success: false,
                message: "Search query must be 100 characters or fewer",
            });
        }

        const rawStatus = req.query.status;
        let statusFilter: AdminOrderStatus | undefined;
        if (rawStatus !== undefined && rawStatus !== "all") {
            if (
                typeof rawStatus !== "string" ||
                !isAdminOrderStatus(rawStatus)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid order status",
                });
            }
            statusFilter = rawStatus;
        }

        const pagination = parseAdminSearchPagination(
            req.query.page,
            req.query.limit,
            20
        );
        if (!pagination) {
            return res.status(400).json({
                success: false,
                message: "Page or limit is invalid",
            });
        }
        const { page, limit, skip } = pagination;

        const releasePermit = adminSearchConcurrencyLimiter.tryAcquire(1);
        if (!releasePermit) {
            return sendAdminSearchUnavailable(res);
        }

        try {
            const [facet] = await Order.aggregate<
                AdminSearchFacet<Record<string, unknown> & {
                    _id: mongoose.Types.ObjectId;
                }>
            >(
                buildAdminOrderSearchPipeline({
                    search,
                    status: statusFilter,
                    skip,
                    limit,
                    userCollection: User.collection.name,
                    shopCollection: Shop.collection.name,
                })
            )
                .allowDiskUse(true)
                .option({ maxTimeMS: 5000 });

            return res
                .status(200)
                .json(createAdminOrderSearchResponse(facet, page, limit));
        } catch (error) {
            if (isMongoExecutionTimeout(error)) {
                return sendAdminSearchUnavailable(res);
            }

            console.error("Fetch admin orders error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to fetch orders",
            });
        } finally {
            releasePermit();
        }
    }
);

/* GET: Admin analytics */
router.get(
    "/analytics",
    authenticate,
    requireAdmin,
    async (req, res) => {
        const rawPeriod = req.query.period;
        let period: AnalyticsPeriod = "30days";
        if (rawPeriod !== undefined) {
            if (
                typeof rawPeriod !== "string" ||
                !isAnalyticsPeriod(rawPeriod)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid analytics period",
                });
            }
            period = rawPeriod;
        }

        try {
            const range = getAnalyticsRange(period, new Date());
            const startSeconds = Math.floor(range.start.getTime() / 1000);
            const endSeconds = Math.floor(range.end.getTime() / 1000);
            const orderDateMatch = {
                _id: {
                    $gte: mongoose.Types.ObjectId.createFromTime(startSeconds),
                    $lt: mongoose.Types.ObjectId.createFromTime(endSeconds),
                },
            };
            const revenueMatch = {
                payment_status: "verified",
                payment_verified_at: {
                    $gte: range.start,
                    $lt: range.end,
                },
                status: { $nin: ["cancelled", "rejected", "failed"] },
                final_price: { $type: "number" },
            };
            const dateFormat =
                range.interval === "month" ? "%Y-%m" : "%Y-%m-%d";
            // Legacy shops predate approvalStatus and remain visible through GET /shops.
            const shopApprovalExpression = {
                $or: [
                    { $eq: ["$approvalStatus", "approved"] },
                    { $eq: [{ $type: "$approvalStatus" }, "missing"] },
                ],
            };

            const [
                orderSummaryRows,
                trendRows,
                statusRows,
                printTypeRows,
                topShopRows,
                revenueRows,
                totalCustomers,
                shopMetricsRows,
            ] = await Promise.all([
                Order.aggregate([
                    { $match: orderDateMatch },
                    {
                        $group: {
                            _id: null,
                            totalOrders: { $sum: 1 },
                            completedOrders: {
                                $sum: {
                                    $cond: [
                                        { $eq: ["$status", "collected"] },
                                        1,
                                        0,
                                    ],
                                },
                            },
                            cancelledOrders: {
                                $sum: {
                                    $cond: [
                                        { $eq: ["$status", "cancelled"] },
                                        1,
                                        0,
                                    ],
                                },
                            },
                            pendingOrders: {
                                $sum: {
                                    $cond: [
                                        {
                                            $in: [
                                                "$status",
                                                IN_PROGRESS_ORDER_STATUSES,
                                            ],
                                        },
                                        1,
                                        0,
                                    ],
                                },
                            },
                        },
                    },
                ]),
                Order.aggregate([
                    { $match: orderDateMatch },
                    {
                        $group: {
                            _id: {
                                $dateToString: {
                                    format: dateFormat,
                                    date: { $toDate: "$_id" },
                                    timezone: "UTC",
                                },
                            },
                            orders: { $sum: 1 },
                            completedOrders: {
                                $sum: {
                                    $cond: [
                                        { $eq: ["$status", "collected"] },
                                        1,
                                        0,
                                    ],
                                },
                            },
                            cancelledOrders: {
                                $sum: {
                                    $cond: [
                                        { $eq: ["$status", "cancelled"] },
                                        1,
                                        0,
                                    ],
                                },
                            },
                        },
                    },
                    { $sort: { _id: 1 } },
                ]),
                Order.aggregate([
                    { $match: orderDateMatch },
                    { $group: { _id: "$status", count: { $sum: 1 } } },
                ]),
                Order.aggregate([
                    { $match: orderDateMatch },
                    {
                        $group: {
                            _id: "$color_mode",
                            count: { $sum: 1 },
                        },
                    },
                ]),
                Order.aggregate([
                    { $match: orderDateMatch },
                    {
                        $group: {
                            _id: "$shop_id",
                            orderCount: { $sum: 1 },
                        },
                    },
                    { $sort: { orderCount: -1, _id: 1 } },
                    { $limit: 10 },
                    {
                        $lookup: {
                            from: Shop.collection.name,
                            localField: "_id",
                            foreignField: "_id",
                            as: "shop",
                        },
                    },
                    {
                        $unwind: {
                            path: "$shop",
                            preserveNullAndEmptyArrays: true,
                        },
                    },
                    {
                        $project: {
                            _id: 0,
                            shopId: "$_id",
                            shopName: {
                                $ifNull: ["$shop.name", "Shop unavailable"],
                            },
                            orderCount: 1,
                        },
                    },
                ]),
                Order.aggregate([
                    { $match: revenueMatch },
                    {
                        $group: {
                            _id: null,
                            revenue: { $sum: "$final_price" },
                            paidOrderCount: { $sum: 1 },
                        },
                    },
                ]),
                User.countDocuments({ role: "customer" }),
                Shop.aggregate<{
                    totalApprovedShops: number;
                    activeShops: number;
                }>([
                    {
                        $group: {
                            _id: null,
                            totalApprovedShops: {
                                $sum: {
                                    $cond: [shopApprovalExpression, 1, 0],
                                },
                            },
                            activeShops: {
                                $sum: {
                                    $cond: [
                                        {
                                            $and: [
                                                shopApprovalExpression,
                                                { $eq: ["$is_open", true] },
                                            ],
                                        },
                                        1,
                                        0,
                                    ],
                                },
                            },
                        },
                    },
                ]),
            ]);

            const summary = orderSummaryRows[0] ?? {
                totalOrders: 0,
                completedOrders: 0,
                cancelledOrders: 0,
                pendingOrders: 0,
            };
            const revenue = revenueRows[0] ?? {
                revenue: 0,
                paidOrderCount: 0,
            };
            const shopMetrics = shopMetricsRows[0] ?? {
                totalApprovedShops: 0,
                activeShops: 0,
            };
            const trendByKey = new Map(
                trendRows.map((row) => [row._id, row])
            );
            const ordersTrend = getAnalyticsBucketKeys(
                range.start,
                range.end,
                range.interval
            ).map((key) => {
                const bucket = trendByKey.get(key);
                return {
                    key,
                    orders: bucket?.orders ?? 0,
                    completedOrders: bucket?.completedOrders ?? 0,
                    cancelledOrders: bucket?.cancelledOrders ?? 0,
                };
            });

            const statusCounts = new Map(
                statusRows.map((row) => [String(row._id), row.count])
            );
            const printCounts = new Map(
                printTypeRows.map((row) => [String(row._id), row.count])
            );
            let topShopRevenueRows: Array<{
                _id: mongoose.Types.ObjectId;
                revenue: number;
            }> = [];
            if (topShopRows.length > 0) {
                topShopRevenueRows = await Order.aggregate([
                    {
                        $match: {
                            ...revenueMatch,
                            shop_id: {
                                $in: topShopRows.map((shop) => shop.shopId),
                            },
                        },
                    },
                    {
                        $group: {
                            _id: "$shop_id",
                            revenue: { $sum: "$final_price" },
                        },
                    },
                ]);
            }
            const revenueByShop = new Map(
                topShopRevenueRows.map((shop) => [
                    shop._id.toString(),
                    shop.revenue,
                ])
            );

            return res.status(200).json({
                success: true,
                period,
                range: {
                    start: range.start.toISOString(),
                    end: range.end.toISOString(),
                    interval: range.interval,
                },
                summary: {
                    totalOrders: summary.totalOrders,
                    completedOrders: summary.completedOrders,
                    cancelledOrders: summary.cancelledOrders,
                    pendingOrders: summary.pendingOrders,
                    verifiedRevenue: revenue.revenue,
                    verifiedPaidOrders: revenue.paidOrderCount,
                    averageOrderValue:
                        revenue.paidOrderCount > 0
                            ? revenue.revenue / revenue.paidOrderCount
                            : 0,
                    totalCustomers,
                    totalApprovedShops: shopMetrics.totalApprovedShops,
                    activeShops: shopMetrics.activeShops,
                },
                ordersTrend,
                statusDistribution: ORDER_STATUSES.map((status) => ({
                    status,
                    count: statusCounts.get(status) ?? 0,
                })),
                printTypeDistribution: {
                    bw: printCounts.get("bw") ?? 0,
                    color: printCounts.get("color") ?? 0,
                },
                topShops: topShopRows.map((shop) => ({
                    shopId: shop.shopId.toString(),
                    shopName: shop.shopName,
                    orderCount: shop.orderCount,
                    verifiedRevenue:
                        revenueByShop.get(shop.shopId.toString()) ?? 0,
                })),
            });
        } catch (error) {
            console.error("Admin analytics error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to load analytics",
            });
        }
    }
);

/* GET: Admin activity log */
router.get(
    "/activity-logs",
    authenticate,
    requireAdmin,
    adminSearchRateLimit,
    async (req, res) => {
        const pagination = parseAdminSearchPagination(
            req.query.page,
            req.query.limit,
            25
        );
        if (!pagination) {
            return res.status(400).json({
                success: false,
                message: "Invalid activity log pagination",
            });
        }
        const { page, limit, skip } = pagination;

        const rawAction = req.query.action;
        let action: AdminActivityAction | undefined;
        if (rawAction !== undefined && rawAction !== "all") {
            if (
                typeof rawAction !== "string" ||
                !isAdminActivityAction(rawAction)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid activity log action",
                });
            }
            action = rawAction;
        }

        const fromDate = parseActivityDate(req.query.from);
        const toDate = parseActivityDate(req.query.to);
        if (
            fromDate === null ||
            toDate === null ||
            (fromDate && toDate && fromDate > toDate)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid activity log date range",
            });
        }

        const rawSearch = req.query.search;
        if (
            rawSearch !== undefined &&
            (typeof rawSearch !== "string" || rawSearch.length > 100)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid activity log search",
            });
        }
        const search = typeof rawSearch === "string" ? rawSearch.trim() : "";
        const searchTerms = search.match(/[A-Za-z0-9]+/g)?.slice(0, 12).join(" ");
        const searchConditions: NonNullable<ActivityLogFilter["$or"]> = [];
        if (/^[a-fA-F0-9]{24}$/.test(search)) {
            searchConditions.push({
                adminId: new mongoose.Types.ObjectId(search),
            });
        }
        if (searchTerms) {
            searchConditions.push({ $text: { $search: searchTerms } });
        }
        if (search && searchConditions.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Search must contain letters or numbers",
            });
        }

        const filter: ActivityLogFilter = {};
        if (action) filter.action = action;
        if (fromDate || toDate) {
            const createdAt: { $gte?: Date; $lt?: Date } = {};
            if (fromDate) createdAt.$gte = fromDate;
            if (toDate) {
                createdAt.$lt = new Date(
                    toDate.getTime() + 24 * 60 * 60 * 1000
                );
            }
            filter.createdAt = createdAt;
        }
        if (searchConditions.length > 0) filter.$or = searchConditions;

        const releasePermit = adminSearchConcurrencyLimiter.tryAcquire(2);
        if (!releasePermit) {
            return sendAdminSearchUnavailable(res);
        }

        try {
            const [logsResult, totalRecordsResult] = await Promise.allSettled([
                AdminActivityLog.find(filter)
                    .select("adminId action description targetType targetId createdAt")
                    .sort({ createdAt: -1, _id: -1 })
                    .skip(skip)
                    .limit(limit)
                    .maxTimeMS(5000)
                    .lean(),
                AdminActivityLog.countDocuments(filter).maxTimeMS(5000),
            ]);
            if (logsResult.status === "rejected") {
                throw logsResult.reason;
            }
            if (totalRecordsResult.status === "rejected") {
                throw totalRecordsResult.reason;
            }
            const logs = logsResult.value;
            const totalRecords = totalRecordsResult.value;

            return res.status(200).json({
                success: true,
                activityLogs: logs.map((log) => ({
                    id: log._id.toString(),
                    adminId: log.adminId.toString(),
                    action: log.action,
                    description: log.description,
                    targetType: log.targetType ?? null,
                    targetId: log.targetId?.toString() ?? null,
                    createdAt: log.createdAt.toISOString(),
                })),
                pagination: {
                    totalRecords,
                    currentPage: page,
                    pageSize: limit,
                    totalPages: Math.ceil(totalRecords / limit),
                },
            });
        } catch (error) {
            if (isMongoExecutionTimeout(error)) {
                return sendAdminSearchUnavailable(res);
            }

            console.error("Fetch admin activity logs error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to fetch activity logs",
            });
        } finally {
            releasePermit();
        }
    }
);

/* GET: Platform settings */
router.get(
    "/settings",
    authenticate,
    requireAdmin,
    async (_req, res) => {
        try {
            const settings = await AdminSettings.findOne({ scope: "platform" })
                .select("supportEmail supportPhone updatedAt")
                .lean();

            return res.status(200).json({
                success: true,
                settings: settings
                    ? {
                        supportEmail: settings.supportEmail ?? "",
                        supportPhone: settings.supportPhone ?? "",
                        updatedAt: settings.updatedAt ?? null,
                    }
                    : null,
            });
        } catch (error) {
            console.error(
                "Admin settings read failed:",
                error instanceof Error ? error.name : "Unknown error"
            );

            return res.status(500).json({
                success: false,
                message: "Unable to load platform settings",
            });
        }
    }
);

/* PATCH: Platform settings */
router.patch(
    "/settings",
    authenticate,
    requireAdmin,
    async (req, res) => {
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                message: "A settings object is required",
            });
        }

        const submitted = body as Record<string, unknown>;
        const allowedFields = ["supportEmail", "supportPhone"];
        const submittedFields = Object.keys(submitted);
        if (
            submittedFields.length === 0 ||
            submittedFields.some((field) => !allowedFields.includes(field))
        ) {
            return res.status(400).json({
                success: false,
                message: "Only support email and phone can be updated",
            });
        }

        const updates: {
            supportEmail?: string;
            supportPhone?: string;
        } = {};

        if (Object.hasOwn(submitted, "supportEmail")) {
            const value = submitted.supportEmail;
            if (
                typeof value !== "string" ||
                value.trim().length > 254
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Support email must be a string of at most 254 characters",
                });
            }

            const email = value.trim().toLowerCase();
            if (
                email &&
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Enter a valid support email address",
                });
            }
            updates.supportEmail = email;
        }

        if (Object.hasOwn(submitted, "supportPhone")) {
            const value = submitted.supportPhone;
            if (typeof value !== "string" || value.trim().length > 32) {
                return res.status(400).json({
                    success: false,
                    message: "Support phone must be a string of at most 32 characters",
                });
            }

            const phone = value.trim();
            const digitCount = phone.replace(/\D/g, "").length;
            if (
                phone &&
                (!/^\+?[0-9][0-9\s().-]*$/.test(phone) ||
                    digitCount < 7 ||
                    digitCount > 15)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Enter a valid phone number with 7 to 15 digits",
                });
            }
            updates.supportPhone = phone;
        }

        try {
            const settings = await AdminSettings.findOneAndUpdate(
                { scope: "platform" },
                { $set: updates },
                {
                    new: true,
                    upsert: true,
                    runValidators: true,
                    setDefaultsOnInsert: true,
                }
            )
                .select("supportEmail supportPhone updatedAt")
                .lean();

            if (!settings) {
                return res.status(500).json({
                    success: false,
                    message: "Unable to save platform settings",
                });
            }

            return res.status(200).json({
                success: true,
                message: "Platform settings saved",
                settings: {
                    supportEmail: settings.supportEmail ?? "",
                    supportPhone: settings.supportPhone ?? "",
                    updatedAt: settings.updatedAt ?? null,
                },
            });
        } catch (error) {
            console.error(
                "Admin settings update failed:",
                error instanceof Error ? error.name : "Unknown error"
            );

            return res.status(500).json({
                success: false,
                message: "Unable to save platform settings",
            });
        }
    }
);

/* GET: Pending shop applications */
router.get(
    "/shops/pending",
    authenticate,
    requireAdmin,
    async (req, res) => {
        const pagination = parseAdminSearchPagination(
            req.query.page,
            req.query.limit,
            20
        );
        if (!pagination) {
            return res.status(400).json({
                success: false,
                message: "Invalid pending shop pagination",
            });
        }
        const { page, limit, skip } = pagination;

        try {
            const filter = {
                approvalStatus: "pending",
            } as const;
            const [shops, totalRecords] = await Promise.all([
                Shop.find(filter)
                    .select(
                        "name address owner_name phone city state pincode shop_photo_url createdAt approvalStatus"
                    )
                    .populate({
                        path: "owner_id",
                        select: "name email phone",
                        options: { maxTimeMS: ADMIN_QUERY_MAX_TIME_MS },
                    })
                    .sort({ createdAt: -1, _id: -1 })
                    .skip(skip)
                    .limit(limit)
                    .maxTimeMS(ADMIN_QUERY_MAX_TIME_MS)
                    .lean(),
                Shop.countDocuments(filter).maxTimeMS(
                    ADMIN_QUERY_MAX_TIME_MS
                ),
            ]);

            return res.status(200).json({
                success: true,
                count: totalRecords,
                shops,
                pagination: {
                    totalRecords,
                    currentPage: page,
                    pageSize: limit,
                    totalPages: Math.ceil(totalRecords / limit),
                },
            });
        } catch (error) {
            if (isMongoExecutionTimeout(error)) {
                return sendAdminSearchUnavailable(res);
            }

            console.error("Fetch pending shops error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to fetch pending shop applications",
            });
        }
    }
);

/* GET: Dashboard statistics */
router.get(
    "/dashboard/stats",
    authenticate,
    requireAdmin,
    async (_req, res) => {
        try {
            const [
                totalCustomers,
                totalShops,
                pendingApprovals,
                totalOrders,
            ] = await Promise.all([
                User.countDocuments({
                    role: "customer",
                }).maxTimeMS(ADMIN_QUERY_MAX_TIME_MS),

                Shop.countDocuments().maxTimeMS(ADMIN_QUERY_MAX_TIME_MS),

                Shop.countDocuments({
                    approvalStatus: "pending",
                }).maxTimeMS(ADMIN_QUERY_MAX_TIME_MS),

                Order.countDocuments().maxTimeMS(ADMIN_QUERY_MAX_TIME_MS),
            ]);

            return res.status(200).json({
                success: true,
                stats: {
                    totalCustomers,
                    totalShops,
                    pendingApprovals,
                    totalOrders,
                },
            });
        } catch (error) {
            console.error("Dashboard statistics error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to fetch dashboard statistics",
            });
        }
    }
);

/* PATCH: Approve a pending shop */
router.patch(
    "/shops/:id/approve",
    authenticate,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
        try {
            const shopId = String(req.params.id);

            if (!mongoose.Types.ObjectId.isValid(shopId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid shop ID",
                });
            }

            if (!req.user?.userId) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required",
                });
            }

            const adminId = req.user.userId;
            if (!mongoose.Types.ObjectId.isValid(adminId)) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid admin user ID",
                });
            }

            const approvedAt = new Date();
            const session = await mongoose.startSession();
            let outcome: ShopMutationOutcome | undefined;

            try {
                await session.withTransaction(async () => {
                    outcome = undefined;
                    const shop = await Shop.findOneAndUpdate(
                        {
                            _id: shopId,
                            approvalStatus: "pending",
                        },
                        {
                            $set: {
                                approvalStatus: "approved",
                                approvedAt,
                                approvedBy: new mongoose.Types.ObjectId(adminId),
                                rejectionReason: "",
                            },
                        },
                        {
                            new: true,
                            runValidators: true,
                            session,
                        }
                    );

                    if (!shop) {
                        const existingShop = await Shop.findById(shopId)
                            .session(session);
                        outcome = existingShop
                            ? {
                                type: "conflict",
                                approvalStatus: existingShop.approvalStatus,
                            }
                            : { type: "not-found" };
                        return;
                    }

                    await recordAdminActivity(
                        {
                            adminId,
                            action: "shop_approved",
                            description: "Approved shop application",
                            targetType: "shop",
                            targetId: shop._id.toString(),
                        },
                        session
                    );
                    outcome = { type: "success" };
                });
            } finally {
                await session.endSession();
            }

            if (!outcome) {
                throw new Error("Shop approval transaction completed without an outcome");
            }
            if (outcome.type === "not-found") {
                return res.status(404).json({
                    success: false,
                    message: "Shop not found",
                });
            }
            if (outcome.type === "conflict") {
                return res.status(409).json({
                    success: false,
                    message: `Shop is already ${outcome.approvalStatus}`,
                });
            }

            return res.status(200).json({
                success: true,
                message: "Shop approved successfully",
            });
        } catch (error) {
            console.error("Shop approval error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to approve shop",
            });
        }
    }
);

/* DELETE: Remove a shop. Order history is kept. */
router.delete(
    "/shops/:id",
    authenticate,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
        const shopId = String(req.params.id);
        const adminId = req.user?.userId;

        if (!mongoose.Types.ObjectId.isValid(shopId)) {
            return res.status(400).json({
                success: false,
                message: "Invalid shop ID",
            });
        }
        if (!adminId || !mongoose.Types.ObjectId.isValid(adminId)) {
            return res.status(401).json({
                success: false,
                message: "Authentication required",
            });
        }

        try {
            const session = await mongoose.startSession();
            let outcome: "deleted" | "not-found" | "active-orders" = "not-found";

            try {
                await session.withTransaction(async () => {
                    outcome = "not-found";
                    const shop = await Shop.findById(shopId).session(session);
                    if (!shop) return;

                    const activeOrder = await Order.exists({
                        shop_id: shop._id,
                        status: { $nin: ["collected", "cancelled", "rejected", "failed"] },
                    }).session(session);
                    if (activeOrder) {
                        outcome = "active-orders";
                        return;
                    }

                    await shop.deleteOne({ session });

                    // Block the owner's login and revoke existing sessions.
                    if (
                        shop.owner_id &&
                        !(await Shop.exists({ owner_id: shop.owner_id }).session(session))
                    ) {
                        await User.updateOne(
                            { _id: shop.owner_id, role: "shop_owner" },
                            { $set: { isActive: false }, $inc: { tokenVersion: 1 } },
                            { session }
                        );
                    }

                    await recordAdminActivity(
                        {
                            adminId,
                            action: "shop_deleted",
                            description: "Deleted shop",
                            targetType: "shop",
                            targetId: shop._id.toString(),
                        },
                        session
                    );
                    outcome = "deleted";
                });
            } finally {
                await session.endSession();
            }

            const result = outcome as "deleted" | "not-found" | "active-orders";
            if (result === "not-found") {
                return res.status(404).json({
                    success: false,
                    message: "Shop not found",
                });
            }
            if (result === "active-orders") {
                return res.status(409).json({
                    success: false,
                    message: "This shop has unfinished orders. Complete or reject them before deleting it.",
                });
            }
            return res.status(200).json({
                success: true,
                message: "Shop deleted",
            });
        } catch (error) {
            console.error(
                "Shop deletion failed:",
                error instanceof Error ? error.name : "Unknown error"
            );
            return res.status(500).json({
                success: false,
                message: "Unable to delete shop",
            });
        }
    }
);

/* PATCH: Reject a pending shop */
router.patch(
    "/shops/:id/reject",
    authenticate,
    requireAdmin,
    async (req: AuthRequest, res: Response) => {
        try {
            const shopId = String(req.params.id);
            const { reason } = req.body;

            if (!mongoose.Types.ObjectId.isValid(shopId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid shop ID",
                });
            }

            if (
                typeof reason !== "string" ||
                !reason.trim() ||
                reason.trim().length > 500
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "A rejection reason between 1 and 500 characters is required",
                });
            }

            const session = await mongoose.startSession();
            let outcome: ShopMutationOutcome | undefined;

            try {
                await session.withTransaction(async () => {
                    outcome = undefined;
                    const shop = await Shop.findOneAndUpdate(
                        {
                            _id: shopId,
                            approvalStatus: "pending",
                        },
                        {
                            $set: {
                                approvalStatus: "rejected",
                                rejectionReason: reason.trim(),
                            },
                        },
                        {
                            new: true,
                            runValidators: true,
                            session,
                        }
                    );

                    if (!shop) {
                        const existingShop = await Shop.findById(shopId)
                            .session(session);
                        outcome = existingShop
                            ? {
                                type: "conflict",
                                approvalStatus: existingShop.approvalStatus,
                            }
                            : { type: "not-found" };
                        return;
                    }

                    if (!req.user?.userId) {
                        throw new Error("Missing administrator identity");
                    }
                    await recordAdminActivity(
                        {
                            adminId: req.user.userId,
                            action: "shop_rejected",
                            description: "Rejected shop application",
                            targetType: "shop",
                            targetId: shop._id.toString(),
                        },
                        session
                    );
                    outcome = { type: "success" };
                });
            } finally {
                await session.endSession();
            }

            if (!outcome) {
                throw new Error("Shop rejection transaction completed without an outcome");
            }
            if (outcome.type === "not-found") {
                return res.status(404).json({
                    success: false,
                    message: "Shop not found",
                });
            }
            if (outcome.type === "conflict") {
                return res.status(409).json({
                    success: false,
                    message: `Shop is already ${outcome.approvalStatus}`,
                });
            }

            return res.status(200).json({
                success: true,
                message: "Shop rejected successfully",
            });
        } catch (error) {
            console.error("Shop rejection error:", error);

            return res.status(500).json({
                success: false,
                message: "Unable to reject shop",
            });
        }
    }
);

export default router;
