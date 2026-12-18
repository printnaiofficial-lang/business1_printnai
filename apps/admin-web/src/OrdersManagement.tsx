import { useCallback, useEffect, useRef, useState } from "react";
import { AdminApiError, adminFetch } from "./api";

type OrderStatus =
    | "pending"
    | "placed"
    | "accepted"
    | "awaiting_payment"
    | "payment_submitted"
    | "confirmed"
    | "printing"
    | "ready"
    | "collected"
    | "cancelled"
    | "rejected"
    | "failed";

type OrderStatusFilter = "all" | OrderStatus;

type OrderParty = {
    name?: string;
    email?: string;
    city?: string;
} | null;

type AdminOrder = {
    _id: string;
    order_number: string;
    customer_id: OrderParty;
    shop_id: OrderParty;
    status: OrderStatus;
    createdAt: string;
    price_estimate: number;
    final_price?: number;
    estimate_status?: "pending" | "sent";
    estimate_note?: string;
    estimated_time_minutes?: number;
    file_name: string;
    file_type: string;
    file_size: number;
    total_pages: number;
    copies: number;
    paper_size: string;
    sides: string;
    color_mode: string;
    pageSelection?: string;
    customPages?: string;
    colorPages?: string;
    bwPages?: string;
    pagesPerSide?: number;
    special_instructions?: string;
};

type Pagination = {
    totalRecords: number;
    currentPage: number;
    pageSize: number;
    totalPages: number;
};

type OrdersManagementProps = {
    onUnauthorized: () => void;
};

const orderStatuses: readonly OrderStatus[] = [
    "pending",
    "placed",
    "accepted",
    "awaiting_payment",
    "payment_submitted",
    "confirmed",
    "printing",
    "ready",
    "collected",
    "cancelled",
    "rejected",
    "failed",
];

function isOrderStatus(value: string): value is OrderStatus {
    return orderStatuses.some((orderStatus) => orderStatus === value);
}

function formatStatus(status: string): string {
    return status
        .split("_")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ");
}

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function OrdersManagement({ onUnauthorized }: OrdersManagementProps) {
    const [orders, setOrders] = useState<AdminOrder[]>([]);
    const [search, setSearch] = useState("");
    const [debouncedSearch, setDebouncedSearch] = useState("");
    const [status, setStatus] = useState<OrderStatusFilter>("all");
    const [page, setPage] = useState(1);
    const [pagination, setPagination] = useState<Pagination>({
        totalRecords: 0,
        currentPage: 1,
        pageSize: 20,
        totalPages: 0,
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [selectedOrder, setSelectedOrder] = useState<AdminOrder | null>(null);
    const requestController = useRef<AbortController | null>(null);

    useEffect(() => {
        const timeout = window.setTimeout(() => {
            const nextSearch = search.trim();
            if (nextSearch !== debouncedSearch) {
                setPage(1);
                setDebouncedSearch(nextSearch);
            }
        }, 350);
        return () => window.clearTimeout(timeout);
    }, [debouncedSearch, search]);

    useEffect(() => {
        if (!selectedOrder) return;
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setSelectedOrder(null);
        };
        window.addEventListener("keydown", closeOnEscape);
        return () => window.removeEventListener("keydown", closeOnEscape);
    }, [selectedOrder]);

    const fetchOrders = useCallback(async () => {
        requestController.current?.abort();
        const controller = new AbortController();
        requestController.current = controller;
        const { signal } = controller;
        setLoading(true);
        setError("");

        const query = new URLSearchParams({
            search: debouncedSearch,
            status,
            page: String(page),
            limit: String(pagination.pageSize),
        });

        try {
            const data = await adminFetch<{
                success: boolean;
                orders: AdminOrder[];
                pagination: Pagination;
                message?: string;
            }>(`/admin/orders?${query}`, { signal });

            if (!signal.aborted && requestController.current === controller) {
                setOrders(data.orders);
                setPagination(data.pagination);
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
                    : "Unable to load orders"
            );
        } finally {
            if (!signal.aborted && requestController.current === controller) {
                setLoading(false);
                requestController.current = null;
            }
        }
    }, [debouncedSearch, onUnauthorized, page, pagination.pageSize, status]);

    useEffect(() => {
        void fetchOrders();
        return () => requestController.current?.abort();
    }, [fetchOrders]);

    return (
        <section className="orders-management" aria-labelledby="orders-title">
            <div className="orders-header">
                <div>
                    <h2 id="orders-title">Orders</h2>
                    <p>
                        {pagination.totalRecords.toLocaleString()} order
                        {pagination.totalRecords === 1 ? "" : "s"} found
                    </p>
                </div>
                <button
                    className="secondary-button"
                    type="button"
                    disabled={loading}
                    onClick={() => void fetchOrders()}
                >
                    {loading ? "Refreshing..." : "Refresh"}
                </button>
            </div>

            <div className="orders-toolbar">
                <label className="orders-search">
                    <span>Search orders</span>
                    <input
                        type="search"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Order ID, customer, or shop"
                    />
                </label>
                <label className="orders-status-filter">
                    <span>Order status</span>
                    <select
                        value={status}
                        onChange={(event) => {
                            if (event.target.value === "all") {
                                setStatus("all");
                                setPage(1);
                            } else if (isOrderStatus(event.target.value)) {
                                setStatus(event.target.value);
                                setPage(1);
                            }
                        }}
                    >
                        <option value="all">All statuses</option>
                        {orderStatuses.map((orderStatus) => (
                            <option key={orderStatus} value={orderStatus}>
                                {formatStatus(orderStatus)}
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            {error && (
                <div className="orders-error" role="alert">
                    <p>{error}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={() => void fetchOrders()}
                    >
                        Retry
                    </button>
                </div>
            )}

            {loading ? (
                <p className="orders-loading" role="status">Loading orders...</p>
            ) : error ? null : orders.length === 0 ? (
                <div className="empty-state orders-empty-state">
                    <h3>No orders found</h3>
                    <p>
                        {debouncedSearch
                            ? "Try a different order ID, customer, or shop."
                            : "Orders will appear here when customers place them."}
                    </p>
                </div>
            ) : (
                <>
                    <div className="orders-table-wrapper">
                        <table className="orders-table">
                            <thead>
                                <tr>
                                    <th scope="col">Order ID</th>
                                    <th scope="col">Customer</th>
                                    <th scope="col">Shop</th>
                                    <th scope="col">Date</th>
                                    <th scope="col">Status</th>
                                    <th scope="col">Amount</th>
                                </tr>
                            </thead>
                            <tbody>
                                {orders.map((order) => (
                                    <tr key={order._id}>
                                        <td data-label="Order ID">
                                            <button
                                                className="order-details-trigger"
                                                type="button"
                                                onClick={() => setSelectedOrder(order)}
                                            >
                                                {order.order_number}
                                            </button>
                                        </td>
                                        <td data-label="Customer">
                                            {order.customer_id?.name ||
                                                order.customer_id?.email ||
                                                "Not available"}
                                        </td>
                                        <td data-label="Shop">
                                            {order.shop_id?.name || "Not available"}
                                        </td>
                                        <td data-label="Date">
                                            {new Date(order.createdAt).toLocaleString()}
                                        </td>
                                        <td data-label="Status">
                                            <span
                                                className={`order-status-badge ${order.status}`}
                                            >
                                                {formatStatus(order.status)}
                                            </span>
                                        </td>
                                        <td data-label="Amount">
                                            ₹{(order.final_price ?? order.price_estimate).toFixed(2)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="orders-pagination">
                        <span>
                            Page {pagination.currentPage} of{" "}
                            {Math.max(pagination.totalPages, 1)}
                        </span>
                        <div>
                            <button
                                className="secondary-button"
                                type="button"
                                disabled={loading || page <= 1}
                                onClick={() => setPage((current) => current - 1)}
                            >
                                Previous
                            </button>
                            <button
                                className="secondary-button"
                                type="button"
                                disabled={
                                    loading ||
                                    pagination.totalPages === 0 ||
                                    page >= pagination.totalPages
                                }
                                onClick={() => setPage((current) => current + 1)}
                            >
                                Next
                            </button>
                        </div>
                    </div>
                </>
            )}

            {selectedOrder && (
                <div className="order-details-backdrop">
                    <section
                        className="order-details-panel"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="order-details-title"
                    >
                        <header className="order-details-header">
                            <div>
                                <h2 id="order-details-title">
                                    {selectedOrder.order_number}
                                </h2>
                                <p>Order ID: {selectedOrder._id}</p>
                            </div>
                            <button
                                className="secondary-button"
                                type="button"
                                onClick={() => setSelectedOrder(null)}
                                aria-label="Close order details"
                            >
                                Close
                            </button>
                        </header>

                        <div className="order-details-grid">
                            <section>
                                <h3>Order</h3>
                                <p>
                                    <strong>Status:</strong>{" "}
                                    {formatStatus(selectedOrder.status)}
                                </p>
                                <p>
                                    <strong>Date and time:</strong>{" "}
                                    {new Date(selectedOrder.createdAt).toLocaleString()}
                                </p>
                                <p>
                                    <strong>Customer:</strong>{" "}
                                    {selectedOrder.customer_id?.name ||
                                        "Not available"}
                                </p>
                                {selectedOrder.customer_id?.email && (
                                    <p>
                                        <strong>Email:</strong>{" "}
                                        {selectedOrder.customer_id.email}
                                    </p>
                                )}
                                <p>
                                    <strong>Shop:</strong>{" "}
                                    {selectedOrder.shop_id?.name || "Not available"}
                                    {selectedOrder.shop_id?.city
                                        ? ` (${selectedOrder.shop_id.city})`
                                        : ""}
                                </p>
                            </section>

                            <section>
                                <h3>Print specifications</h3>
                                <p>
                                    <strong>Document:</strong> {selectedOrder.file_name}
                                </p>
                                <p>
                                    <strong>File:</strong> {selectedOrder.file_type},{" "}
                                    {formatFileSize(selectedOrder.file_size)}
                                </p>
                                <p>
                                    <strong>Pages / copies:</strong>{" "}
                                    {selectedOrder.total_pages} / {selectedOrder.copies}
                                </p>
                                <p>
                                    <strong>Paper / sides:</strong>{" "}
                                    {selectedOrder.paper_size} / {selectedOrder.sides}
                                </p>
                                <p>
                                    <strong>Color mode:</strong>{" "}
                                    {selectedOrder.color_mode}
                                </p>
                                {selectedOrder.pageSelection && (
                                    <p>
                                        <strong>Page selection:</strong>{" "}
                                        {selectedOrder.pageSelection}
                                    </p>
                                )}
                                {selectedOrder.special_instructions && (
                                    <p>
                                        <strong>Instructions:</strong>{" "}
                                        {selectedOrder.special_instructions}
                                    </p>
                                )}
                            </section>

                            <section>
                                <h3>Pricing</h3>
                                <p>
                                    <strong>Estimate:</strong>{" "}
                                    ₹{selectedOrder.price_estimate.toFixed(2)}
                                </p>
                                <p>
                                    <strong>Final price:</strong>{" "}
                                    {selectedOrder.final_price === undefined
                                        ? "Not set"
                                        : `₹${selectedOrder.final_price.toFixed(2)}`}
                                </p>
                                {selectedOrder.estimate_status && (
                                    <p>
                                        <strong>Estimate status:</strong>{" "}
                                        {formatStatus(selectedOrder.estimate_status)}
                                    </p>
                                )}
                                {selectedOrder.estimated_time_minutes !== undefined && (
                                    <p>
                                        <strong>Estimated time:</strong>{" "}
                                        {selectedOrder.estimated_time_minutes} minutes
                                    </p>
                                )}
                                {selectedOrder.estimate_note && (
                                    <p>
                                        <strong>Estimate note:</strong>{" "}
                                        {selectedOrder.estimate_note}
                                    </p>
                                )}
                            </section>
                        </div>
                        <p className="order-file-privacy-note">
                            Document metadata is shown; the private file location is not exposed.
                        </p>
                    </section>
                </div>
            )}
        </section>
    );
}

export default OrdersManagement;
