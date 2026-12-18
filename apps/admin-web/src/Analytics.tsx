import { useCallback, useEffect, useRef, useState } from "react";
import { AdminApiError, adminFetch } from "./api";

type Period = "7days" | "30days" | "90days" | "12months";

type AnalyticsData = {
    period: Period;
    range: {
        start: string;
        end: string;
        interval: "day" | "month";
    };
    summary: {
        totalOrders: number;
        completedOrders: number;
        cancelledOrders: number;
        pendingOrders: number;
        verifiedRevenue: number;
        verifiedPaidOrders: number;
        averageOrderValue: number;
        totalCustomers: number;
        totalApprovedShops: number;
        activeShops: number;
    };
    ordersTrend: Array<{
        key: string;
        orders: number;
        completedOrders: number;
        cancelledOrders: number;
    }>;
    statusDistribution: Array<{
        status: string;
        count: number;
    }>;
    printTypeDistribution: {
        bw: number;
        color: number;
    };
    topShops: Array<{
        shopId: string;
        shopName: string;
        orderCount: number;
        verifiedRevenue: number;
    }>;
};

type AnalyticsProps = {
    onUnauthorized: () => void;
};

const periods: Array<{ value: Period; label: string }> = [
    { value: "7days", label: "Last 7 days" },
    { value: "30days", label: "Last 30 days" },
    { value: "90days", label: "Last 90 days" },
    { value: "12months", label: "Last 12 months" },
];

function formatCurrency(value: number): string {
    return value.toLocaleString(undefined, {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 2,
    });
}

function formatStatus(status: string): string {
    return status
        .split("_")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
}

function formatBucketLabel(key: string, interval: "day" | "month"): string {
    const date = new Date(
        interval === "month" ? `${key}-01T00:00:00Z` : `${key}T00:00:00Z`
    );
    return date.toLocaleDateString(undefined, {
        month: "short",
        ...(interval === "day" ? { day: "numeric" } : { year: "2-digit" }),
        timeZone: "UTC",
    });
}

function OrderTrendChart({
    data,
    interval,
}: {
    data: AnalyticsData["ordersTrend"];
    interval: "day" | "month";
}) {
    const width = 900;
    const height = 300;
    const left = 44;
    const right = 12;
    const top = 14;
    const bottom = 258;
    const chartWidth = width - left - right;
    const chartHeight = bottom - top;
    const slotWidth = chartWidth / Math.max(data.length, 1);
    const barWidth = Math.max(1, Math.min(12, slotWidth * 0.19));
    const maxValue = Math.max(
        1,
        ...data.map((bucket) => bucket.orders)
    );
    const axisMax = Math.max(1, Math.ceil(maxValue / 4) * 4);
    const labelStride =
        data.length <= 12 ? 1 : data.length <= 30 ? 5 : Math.ceil(data.length / 6);
    const series = [
        { key: "orders" as const, label: "All orders", color: "#176a54" },
        { key: "completedOrders" as const, label: "Collected", color: "#3b82f6" },
        { key: "cancelledOrders" as const, label: "Cancelled", color: "#dc2626" },
    ];

    return (
        <div className="analytics-chart-scroll">
            <svg
                className="analytics-trend-svg"
                viewBox={`0 0 ${width} ${height}`}
                role="img"
                aria-label="Orders, collected orders, and cancelled orders over time"
            >
                {Array.from({ length: 5 }, (_, index) => {
                    const value = (axisMax / 4) * index;
                    const y = bottom - (value / axisMax) * chartHeight;
                    return (
                        <g key={index}>
                            <line
                                x1={left}
                                x2={width - right}
                                y1={y}
                                y2={y}
                                className="analytics-grid-line"
                            />
                            <text
                                x={left - 8}
                                y={y + 4}
                                textAnchor="end"
                                className="analytics-axis-label"
                            >
                                {Math.round(value)}
                            </text>
                        </g>
                    );
                })}

                {data.map((bucket, index) => {
                    const groupCenter = left + index * slotWidth + slotWidth / 2;
                    const groupWidth = barWidth * series.length;
                    const labelVisible =
                        index % labelStride === 0 || index === data.length - 1;
                    return (
                        <g key={bucket.key}>
                            {series.map((item, seriesIndex) => {
                                const value = bucket[item.key];
                                const barHeight = (value / axisMax) * chartHeight;
                                const x =
                                    groupCenter -
                                    groupWidth / 2 +
                                    seriesIndex * barWidth;
                                return (
                                    <rect
                                        key={item.key}
                                        x={x}
                                        y={bottom - barHeight}
                                        width={Math.max(1, barWidth - 1)}
                                        height={barHeight}
                                        rx="1"
                                        fill={item.color}
                                    >
                                        <title>
                                            {`${formatBucketLabel(bucket.key, interval)} — ${item.label}: ${value}`}
                                        </title>
                                    </rect>
                                );
                            })}
                            {labelVisible && (
                                <text
                                    x={groupCenter}
                                    y={height - 10}
                                    textAnchor="middle"
                                    className="analytics-axis-label"
                                >
                                    {formatBucketLabel(bucket.key, interval)}
                                </text>
                            )}
                        </g>
                    );
                })}
            </svg>
        </div>
    );
}

function Analytics({ onUnauthorized }: AnalyticsProps) {
    const [period, setPeriod] = useState<Period>("30days");
    const [data, setData] = useState<AnalyticsData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const requestController = useRef<AbortController | null>(null);

    const fetchAnalytics = useCallback(async () => {
        requestController.current?.abort();
        const controller = new AbortController();
        requestController.current = controller;
        const { signal } = controller;
        setLoading(true);
        setError("");

        try {
            const result = await adminFetch<{
                success: boolean;
                message?: string;
            } & AnalyticsData>(`/admin/analytics?period=${period}`, { signal });

            if (!signal.aborted && requestController.current === controller) {
                setData(result);
            }
        } catch (requestError) {
            if (signal.aborted || requestController.current !== controller) return;

            if (
                requestError instanceof AdminApiError &&
                (requestError.status === 401 || requestError.status === 403)
            ) {
                onUnauthorized();
                return;
            }

            setError(
                requestError instanceof Error
                    ? requestError.message
                    : "Unable to load analytics"
            );
        } finally {
            if (!signal.aborted && requestController.current === controller) {
                setLoading(false);
                requestController.current = null;
            }
        }
    }, [onUnauthorized, period]);

    useEffect(() => {
        void fetchAnalytics();
        return () => requestController.current?.abort();
    }, [fetchAnalytics]);

    const revenuePerShop = new Map(
        data?.topShops.map((shop) => [shop.shopId, shop.verifiedRevenue]) ?? []
    );
    const maxStatusCount = Math.max(
        1,
        ...(data?.statusDistribution.map((item) => item.count) ?? [])
    );
    const printTotal = data
        ? data.printTypeDistribution.bw + data.printTypeDistribution.color
        : 0;
    const topShopMax = Math.max(
        1,
        ...(data?.topShops.map((shop) => shop.orderCount) ?? [])
    );

    return (
        <section className="analytics-page" aria-labelledby="analytics-title">
            <div className="analytics-header">
                <div>
                    <h2 id="analytics-title">Analytics</h2>
                    <p>Platform activity and verified payment performance.</p>
                </div>
                <div className="analytics-actions">
                    <label className="analytics-period">
                        <span>Reporting period</span>
                        <select
                            value={period}
                            onChange={(event) => {
                                const selected = periods.find(
                                    (item) => item.value === event.target.value
                                );
                                if (selected) setPeriod(selected.value);
                            }}
                        >
                            {periods.map((item) => (
                                <option key={item.value} value={item.value}>
                                    {item.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={loading}
                        onClick={() => void fetchAnalytics()}
                    >
                        {loading ? "Refreshing..." : "Refresh"}
                    </button>
                </div>
            </div>

            {error && (
                <div className="analytics-error" role="alert">
                    <p>{error}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={() => void fetchAnalytics()}
                    >
                        Retry
                    </button>
                </div>
            )}

            {loading ? (
                <p className="analytics-loading" role="status">
                    Loading analytics...
                </p>
            ) : error ? null : data ? (
                <>
                    <p className="analytics-range">
                        UTC period: {new Date(data.range.start).toLocaleDateString(
                            undefined,
                            { timeZone: "UTC" }
                        )} –{" "}
                        {new Date(
                            new Date(data.range.end).getTime() - 1
                        ).toLocaleDateString(undefined, { timeZone: "UTC" })}
                    </p>

                    <div className="analytics-summary-grid">
                        <article className="analytics-summary-card">
                            <p>Orders</p>
                            <strong>{data.summary.totalOrders.toLocaleString()}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Completed (collected)</p>
                            <strong>{data.summary.completedOrders.toLocaleString()}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Cancelled</p>
                            <strong>{data.summary.cancelledOrders.toLocaleString()}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Pending / in progress</p>
                            <strong>{data.summary.pendingOrders.toLocaleString()}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Verified revenue</p>
                            <strong>{formatCurrency(data.summary.verifiedRevenue)}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Average paid order value</p>
                            <strong>{formatCurrency(data.summary.averageOrderValue)}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Total customers (current)</p>
                            <strong>{data.summary.totalCustomers.toLocaleString()}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Approved shops (current)</p>
                            <strong>{data.summary.totalApprovedShops.toLocaleString()}</strong>
                        </article>
                        <article className="analytics-summary-card">
                            <p>Active shops (current: approved and open)</p>
                            <strong>{data.summary.activeShops.toLocaleString()}</strong>
                        </article>
                    </div>

                    <p className="analytics-revenue-note">
                        Revenue includes final prices for verified, non-cancelled payments
                        verified during this period. Estimates are excluded; the order
                        schema does not record refunds, so out-of-band refunds cannot be
                        subtracted.
                    </p>

                    <div className="analytics-sections">
                        <section className="analytics-card analytics-trend-card">
                            <h3>Order trends</h3>
                            <p>Orders by UTC creation date from MongoDB ObjectIds.</p>
                            {data.summary.totalOrders === 0 ? (
                                <div className="analytics-empty">No orders in this period.</div>
                            ) : (
                                <>
                                    <div className="analytics-legend">
                                        <span><i className="all-orders" />All orders</span>
                                        <span><i className="completed-orders" />Collected</span>
                                        <span><i className="cancelled-orders" />Cancelled</span>
                                    </div>
                                    <OrderTrendChart
                                        data={data.ordersTrend}
                                        interval={data.range.interval}
                                    />
                                </>
                            )}
                        </section>

                        <section className="analytics-card">
                            <h3>Order status distribution</h3>
                            {data.summary.totalOrders === 0 ? (
                                <div className="analytics-empty">No status data for this period.</div>
                            ) : (
                                <div className="analytics-bar-list">
                                    {data.statusDistribution.map((item) => (
                                        <div className="analytics-bar-item" key={item.status}>
                                            <div>
                                                <span>{formatStatus(item.status)}</span>
                                                <strong>{item.count}</strong>
                                            </div>
                                            <div className="analytics-bar-track">
                                                <span
                                                    style={{
                                                        width: `${(item.count / maxStatusCount) * 100}%`,
                                                    }}
                                                />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </section>

                        <section className="analytics-card">
                            <h3>Print type</h3>
                            <p>Based on each order’s saved color mode.</p>
                            {printTotal === 0 ? (
                                <div className="analytics-empty">No print-type data for this period.</div>
                            ) : (
                                <div className="print-type-chart">
                                    <div className="print-type-stacked-bar" aria-label="Print type proportion">
                                        <span
                                            className="print-type-bw"
                                            style={{
                                                width: `${(data.printTypeDistribution.bw / printTotal) * 100}%`,
                                            }}
                                        />
                                        <span
                                            className="print-type-color"
                                            style={{
                                                width: `${(data.printTypeDistribution.color / printTotal) * 100}%`,
                                            }}
                                        />
                                    </div>
                                    <div className="print-type-legend">
                                        <span><i className="print-type-bw" />Black and white</span>
                                        <strong>{data.printTypeDistribution.bw.toLocaleString()}</strong>
                                        <span><i className="print-type-color" />Colour</span>
                                        <strong>{data.printTypeDistribution.color.toLocaleString()}</strong>
                                    </div>
                                </div>
                            )}
                        </section>

                        <section className="analytics-card">
                            <h3>Top shops by order volume</h3>
                            <p>Verified payment totals are shown only when supported by saved payment records.</p>
                            {data.topShops.length === 0 ? (
                                <div className="analytics-empty">No shop orders in this period.</div>
                            ) : (
                                <div className="top-shops-list">
                                    {data.topShops.map((shop, index) => (
                                        <div className="top-shop-row" key={shop.shopId}>
                                            <div className="top-shop-heading">
                                                <span>{index + 1}. {shop.shopName}</span>
                                                <strong>{shop.orderCount} orders</strong>
                                            </div>
                                            <div className="analytics-bar-track">
                                                <span
                                                    style={{
                                                        width: `${(shop.orderCount / topShopMax) * 100}%`,
                                                    }}
                                                />
                                            </div>
                                            <small>
                                                Verified revenue: {formatCurrency(revenuePerShop.get(shop.shopId) ?? 0)}
                                            </small>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </section>
                    </div>
                </>
            ) : (
                <div className="empty-state">
                    <h3>No analytics available</h3>
                    <p>There is no analytics response to display.</p>
                </div>
            )}
        </section>
    );
}

export default Analytics;
