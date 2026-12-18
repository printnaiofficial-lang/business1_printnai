import { useCallback, useEffect, useRef, useState } from "react";
import { AdminApiError, adminFetch } from "./api";

type Pagination = {
    totalRecords: number;
    currentPage: number;
    pageSize: number;
    totalPages: number;
};

interface Shop {
    _id: string;
    name: string;
    address: string;
    owner_name?: string;
    phone?: string;
    city?: string;
    state?: string;
    pincode?: string;
    shop_photo_url?: string;
    createdAt?: string;
    approvalStatus: string;
    owner_id?: {
        name?: string;
        email?: string;
        phone?: string;
    } | string | null;
}

type Feedback = {
    type: "success" | "error";
    message: string;
};

type ShopApprovalsProps = {
    onUnauthorized: () => void;
};

function ShopApprovals({ onUnauthorized }: ShopApprovalsProps) {
    const [shops, setShops] = useState<Shop[]>([]);
    const [page, setPage] = useState(1);
    const [pagination, setPagination] = useState<Pagination>({
        totalRecords: 0,
        currentPage: 1,
        pageSize: 20,
        totalPages: 0,
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [feedback, setFeedback] = useState<Feedback | null>(null);
    const [processingId, setProcessingId] = useState<string | null>(null);
    const requestController = useRef<AbortController | null>(null);

    const fetchPendingShops = useCallback(async (showLoading = true) => {
        requestController.current?.abort();
        const controller = new AbortController();
        requestController.current = controller;
        const { signal } = controller;

        try {
            if (showLoading) {
                setLoading(true);
                setError("");
            }

            const query = new URLSearchParams({
                page: String(page),
                limit: String(pagination.pageSize),
            });
            const data = await adminFetch<{
                success: boolean;
                shops: Shop[];
                pagination: Pagination;
                message?: string;
            }>(`/admin/shops/pending?${query}`, { signal });

            if (!signal.aborted && requestController.current === controller) {
                setShops(data.shops);
                setPagination(data.pagination);
                if (page > Math.max(data.pagination.totalPages, 1)) {
                    setPage(Math.max(data.pagination.totalPages, 1));
                }
            }
        } catch (err) {
            if (signal.aborted || requestController.current !== controller) return;

            if (
                err instanceof AdminApiError &&
                (err.status === 401 || err.status === 403)
            ) {
                onUnauthorized();
                return;
            }

            setError(
                err instanceof Error
                    ? err.message
                    : "Failed to fetch shops"
            );
        } finally {
            if (!signal.aborted && requestController.current === controller) {
                setLoading(false);
                requestController.current = null;
            }
        }
    }, [onUnauthorized, page, pagination.pageSize]);

    useEffect(() => {
        void fetchPendingShops(false);
        return () => requestController.current?.abort();
    }, [fetchPendingShops]);

    const approveShop = async (shopId: string) => {
        if (!window.confirm("Are you sure you want to approve this shop?")) {
            return;
        }

        try {
            setProcessingId(shopId);
            setFeedback(null);

            await adminFetch(`/admin/shops/${shopId}/approve`, {
                method: "PATCH",
            });

            setFeedback({
                type: "success",
                message: "Shop approved successfully.",
            });
            await fetchPendingShops();
        } catch (err) {
            if (
                err instanceof AdminApiError &&
                (err.status === 401 || err.status === 403)
            ) {
                onUnauthorized();
                return;
            }
            setFeedback({
                type: "error",
                message:
                    err instanceof Error ? err.message : "Failed to approve shop",
            });
        } finally {
            setProcessingId(null);
        }
    };

    const rejectShop = async (shopId: string) => {
        const reason = window.prompt(
            "Enter the reason for rejecting this shop:"
        );

        if (reason === null) return;
        const trimmedReason = reason.trim();
        if (!trimmedReason) {
            setFeedback({
                type: "error",
                message: "A rejection reason is required.",
            });
            return;
        }
        if (trimmedReason.length > 500) {
            setFeedback({
                type: "error",
                message: "The rejection reason must be 500 characters or fewer.",
            });
            return;
        }

        try {
            setProcessingId(shopId);
            setFeedback(null);

            await adminFetch(`/admin/shops/${shopId}/reject`, {
                method: "PATCH",
                body: JSON.stringify({ reason: trimmedReason }),
            });

            setFeedback({
                type: "success",
                message: "Shop rejected successfully.",
            });
            await fetchPendingShops();
        } catch (err) {
            if (
                err instanceof AdminApiError &&
                (err.status === 401 || err.status === 403)
            ) {
                onUnauthorized();
                return;
            }
            setFeedback({
                type: "error",
                message:
                    err instanceof Error ? err.message : "Failed to reject shop",
            });
        } finally {
            setProcessingId(null);
        }
    };

    if (loading) {
        return (
            <div className="approvals-container" aria-live="polite">
                Loading shop applications...
            </div>
        );
    }

    if (error) {
        return (
            <div className="approvals-container">
                <h2>Unable to load applications</h2>
                <p className="error-message" role="alert">{error}</p>
                <button
                    className="secondary-button"
                    onClick={() => void fetchPendingShops()}
                >
                    Retry
                </button>
            </div>
        );
    }

    return (
        <div className="approvals-container">
            <div className="approvals-header">
                <div>
                    <h2>Pending Shop Applications</h2>
                    <p>
                        {pagination.totalRecords.toLocaleString()} pending application
                        {pagination.totalRecords === 1 ? "" : "s"}
                    </p>
                </div>

                <button
                    className="secondary-button"
                    disabled={processingId !== null || loading}
                    onClick={() => void fetchPendingShops()}
                >
                    {loading ? "Refreshing..." : "Refresh"}
                </button>
            </div>

            {feedback && (
                <p
                    className={`approval-feedback ${feedback.type}`}
                    role={feedback.type === "error" ? "alert" : "status"}
                >
                    {feedback.message}
                </p>
            )}

            {shops.length === 0 ? (
                <div className="empty-state">
                    <h3>No pending shop applications</h3>
                    <p>All shop applications have been reviewed.</p>
                </div>
            ) : (
                <div className="shops-list">
                    {shops.map((shop) => {
                        const owner =
                            shop.owner_id && typeof shop.owner_id === "object"
                                ? shop.owner_id
                                : null;

                        return (
                            <article className="shop-approval-card" key={shop._id}>
                                <div className="shop-info">
                                    {shop.shop_photo_url && (
                                        <img
                                            src={shop.shop_photo_url}
                                            alt={`${shop.name} shop`}
                                            className="shop-image"
                                        />
                                    )}

                                    <div className="shop-details">
                                        <h3>{shop.name || "Unnamed Shop"}</h3>
                                        <p>{shop.address || "Address not available"}</p>
                                        <p>
                                            {[shop.city, shop.state, shop.pincode]
                                                .filter(Boolean)
                                                .join(", ") || "Location not available"}
                                        </p>
                                        <p>
                                            <strong>Owner:</strong>{" "}
                                            {owner?.name || shop.owner_name || "Unknown"}
                                        </p>
                                        <p>
                                            <strong>Email:</strong>{" "}
                                            {owner?.email || "Not available"}
                                        </p>
                                        <p>
                                            <strong>Phone:</strong>{" "}
                                            {owner?.phone || shop.phone || "Not available"}
                                        </p>
                                        <p>
                                            <strong>Submitted:</strong>{" "}
                                            {shop.createdAt
                                                ? new Date(shop.createdAt).toLocaleDateString()
                                                : "Not available"}
                                        </p>
                                        <span className="pending-badge">Pending</span>
                                    </div>
                                </div>

                                <div className="shop-actions">
                                    <button
                                        className="approve-button"
                                        disabled={processingId !== null}
                                        onClick={() => void approveShop(shop._id)}
                                    >
                                        {processingId === shop._id
                                            ? "Processing..."
                                            : "Approve"}
                                    </button>
                                    <button
                                        className="reject-button"
                                        disabled={processingId !== null}
                                        onClick={() => void rejectShop(shop._id)}
                                    >
                                        {processingId === shop._id
                                            ? "Processing..."
                                            : "Reject"}
                                    </button>
                                </div>
                            </article>
                        );
                    })}
                </div>
            )}

            <div className="approvals-pagination">
                <span>
                    Page {pagination.currentPage} of{" "}
                    {Math.max(pagination.totalPages, 1)}
                </span>
                <div>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={loading || processingId !== null || page <= 1}
                        onClick={() => setPage((current) => current - 1)}
                    >
                        Previous
                    </button>
                    <button
                        className="secondary-button"
                        type="button"
                        disabled={
                            loading ||
                            processingId !== null ||
                            pagination.totalPages === 0 ||
                            page >= pagination.totalPages
                        }
                        onClick={() => setPage((current) => current + 1)}
                    >
                        Next
                    </button>
                </div>
            </div>
        </div>
    );
}

export default ShopApprovals;
