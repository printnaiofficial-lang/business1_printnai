import { useCallback, useEffect, useRef, useState } from "react";
import { AdminApiError, adminFetch } from "./api";

type ApprovalStatus = "pending" | "approved" | "rejected";
type StatusFilter = "all" | ApprovalStatus;

type Pagination = {
    totalRecords: number;
    currentPage: number;
    pageSize: number;
    totalPages: number;
};

type Shop = {
    _id: string;
    name: string;
    address: string;
    owner_name?: string;
    owner_id?: { name?: string } | string | null;
    phone?: string;
    city?: string;
    approvalStatus?: ApprovalStatus | null;
    is_open?: boolean;
    createdAt?: string;
};

type ShopsManagementProps = {
    onUnauthorized: () => void;
};

const statusLabels: Record<ApprovalStatus, string> = {
    pending: "Pending",
    approved: "Approved",
    rejected: "Rejected",
};

function ShopsManagement({ onUnauthorized }: ShopsManagementProps) {
    const [shops, setShops] = useState<Shop[]>([]);
    const [search, setSearch] = useState("");
    const [debouncedSearch, setDebouncedSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
    const [page, setPage] = useState(1);
    const [pagination, setPagination] = useState<Pagination>({
        totalRecords: 0,
        currentPage: 1,
        pageSize: 20,
        totalPages: 0,
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const requestController = useRef<AbortController | null>(null);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [deleteError, setDeleteError] = useState("");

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

    const fetchShops = useCallback(async () => {
        requestController.current?.abort();
        const controller = new AbortController();
        requestController.current = controller;
        const { signal } = controller;
        setLoading(true);
        setError("");

        try {
            const query = new URLSearchParams({
                status: statusFilter,
                search: debouncedSearch,
                page: String(page),
                limit: String(pagination.pageSize),
            });
            const data = await adminFetch<{
                success: boolean;
                shops: Shop[];
                pagination: Pagination;
                message?: string;
            }>(`/admin/shops?${query}`, { signal });

            if (!signal.aborted && requestController.current === controller) {
                setShops(data.shops);
                setPagination(data.pagination);
                if (page > Math.max(data.pagination.totalPages, 1)) {
                    setPage(Math.max(data.pagination.totalPages, 1));
                }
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
                    : "Unable to load shops"
            );
        } finally {
            if (!signal.aborted && requestController.current === controller) {
                setLoading(false);
                requestController.current = null;
            }
        }
    }, [debouncedSearch, onUnauthorized, page, pagination.pageSize, statusFilter]);

    useEffect(() => {
        void fetchShops();
        return () => requestController.current?.abort();
    }, [fetchShops]);

    const deleteShop = async (shop: Shop) => {
        const confirmed = window.confirm(
            `Delete "${shop.name}"? The owner will no longer be able to sign in. This cannot be undone.`
        );
        if (!confirmed) return;

        setDeletingId(shop._id);
        setDeleteError("");
        try {
            await adminFetch(`/admin/shops/${shop._id}`, { method: "DELETE" });
            await fetchShops();
        } catch (requestError) {
            if (
                requestError instanceof AdminApiError &&
                (requestError.status === 401 || requestError.status === 403)
            ) {
                onUnauthorized();
                return;
            }
            setDeleteError(
                requestError instanceof Error
                    ? requestError.message
                    : "Unable to delete shop"
            );
        } finally {
            setDeletingId(null);
        }
    };

    return (
        <section className="shops-management" aria-labelledby="shops-title">
            <div className="shops-header">
                <div>
                    <h2 id="shops-title">Shops</h2>
                    <p>
                        {pagination.totalRecords.toLocaleString()} shop
                        {pagination.totalRecords === 1 ? "" : "s"} found
                    </p>
                </div>
                <button
                    className="secondary-button"
                    type="button"
                    disabled={loading}
                    onClick={() => void fetchShops()}
                >
                    {loading ? "Refreshing..." : "Refresh"}
                </button>
            </div>

            <div className="shops-toolbar">
                <label className="shops-search">
                    <span>Search shops</span>
                    <input
                        type="search"
                        value={search}
                        maxLength={100}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Shop, owner, or phone"
                    />
                </label>

                <label className="shops-filter">
                    <span>Approval status</span>
                    <select
                        value={statusFilter}
                        onChange={(event) => {
                            switch (event.target.value) {
                                case "all":
                                case "pending":
                                case "approved":
                                case "rejected":
                                    setStatusFilter(event.target.value);
                                    setPage(1);
                                    break;
                            }
                        }}
                    >
                        <option value="all">All statuses</option>
                        <option value="pending">Pending</option>
                        <option value="approved">Approved</option>
                        <option value="rejected">Rejected</option>
                    </select>
                </label>
            </div>

            {error && (
                <div className="shops-error" role="alert">
                    <p>{error}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={() => void fetchShops()}
                    >
                        Retry
                    </button>
                </div>
            )}

            {deleteError && (
                <div className="shops-error" role="alert">
                    <p>{deleteError}</p>
                </div>
            )}

            {loading ? (
                <p className="shops-loading" role="status">Loading shops...</p>
            ) : error ? null : shops.length === 0 ? (
                <div className="empty-state">
                    <h3>
                        {search
                            ? "No shops match your search"
                            : "No registered shops found"}
                    </h3>
                    <p>
                        {search
                            ? "Try a different shop name, owner, or phone number."
                            : "Registered shops will appear here."}
                    </p>
                </div>
            ) : (
                <div className="shops-table-wrapper">
                    <table className="shops-table">
                        <thead>
                            <tr>
                                <th scope="col">Shop</th>
                                <th scope="col">Owner</th>
                                <th scope="col">Phone</th>
                                <th scope="col">Address</th>
                                <th scope="col">Approval</th>
                                <th scope="col">Shop status</th>
                                <th scope="col">Registered</th>
                                <th scope="col">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shops.map((shop) => {
                                const owner =
                                    shop.owner_id && typeof shop.owner_id === "object"
                                        ? shop.owner_id.name
                                        : undefined;
                                const approvalStatus = shop.approvalStatus;
                                const approvalLabel = approvalStatus
                                    ? statusLabels[approvalStatus]
                                    : "Status unavailable";

                                return (
                                    <tr key={shop._id}>
                                        <td data-label="Shop">{shop.name}</td>
                                        <td data-label="Owner">
                                            {owner || shop.owner_name || "Not available"}
                                        </td>
                                        <td data-label="Phone">{shop.phone || "Not available"}</td>
                                        <td data-label="Address">
                                            {[shop.address, shop.city].filter(Boolean).join(", ")}
                                        </td>
                                        <td data-label="Approval">
                                            <span
                                                className={`shop-status-badge ${approvalStatus || "unavailable"}`}
                                            >
                                                {approvalLabel}
                                            </span>
                                        </td>
                                        <td data-label="Shop status">
                                            <span
                                                className={`shop-open-status ${shop.is_open === undefined ? "unavailable" : shop.is_open ? "open" : "closed"}`}
                                            >
                                                {shop.is_open === undefined
                                                    ? "Not available"
                                                    : shop.is_open
                                                        ? "Open"
                                                        : "Closed"}
                                            </span>
                                        </td>
                                        <td data-label="Registered">
                                            {shop.createdAt
                                                ? new Date(shop.createdAt).toLocaleDateString()
                                                : "Not available"}
                                        </td>
                                        <td data-label="Actions">
                                            <button
                                                className="secondary-button"
                                                type="button"
                                                style={{ color: "#b91c1c" }}
                                                disabled={deletingId !== null}
                                                onClick={() => void deleteShop(shop)}
                                            >
                                                {deletingId === shop._id ? "Deleting..." : "Delete"}
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {!loading && !error && (
                <div className="shops-pagination">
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
            )}
        </section>
    );
}

export default ShopsManagement;
