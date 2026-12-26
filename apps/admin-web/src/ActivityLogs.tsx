import { useCallback, useEffect, useState } from "react";
import { AdminApiError, adminFetch } from "./api";

type ActivityAction =
    | "admin_login"
    | "shop_approved"
    | "shop_rejected"
    | "shop_deleted";
type ActivityActionFilter = "all" | ActivityAction;
type ActivityTargetType = "authentication" | "shop";

type ActivityLog = {
    id: string;
    adminId: string;
    action: ActivityAction;
    description: string;
    targetType: ActivityTargetType | null;
    targetId: string | null;
    createdAt: string;
};

type Pagination = {
    totalRecords: number;
    currentPage: number;
    pageSize: number;
    totalPages: number;
};

type ActivityLogsProps = {
    onUnauthorized: () => void;
};

const activityActions: readonly ActivityAction[] = [
    "admin_login",
    "shop_approved",
    "shop_rejected",
    "shop_deleted",
];

const actionLabels: Record<ActivityAction, string> = {
    admin_login: "Admin login",
    shop_approved: "Shop approved",
    shop_rejected: "Shop rejected",
    shop_deleted: "Shop deleted",
};

function isActivityAction(value: string): value is ActivityAction {
    return activityActions.some((action) => action === value);
}

function ActivityLogs({ onUnauthorized }: ActivityLogsProps) {
    const [logs, setLogs] = useState<ActivityLog[]>([]);
    const [search, setSearch] = useState("");
    const [debouncedSearch, setDebouncedSearch] = useState("");
    const [action, setAction] = useState<ActivityActionFilter>("all");
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [page, setPage] = useState(1);
    const [refreshVersion, setRefreshVersion] = useState(0);
    const [pagination, setPagination] = useState<Pagination>({
        totalRecords: 0,
        currentPage: 1,
        pageSize: 25,
        totalPages: 0,
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        const timeout = window.setTimeout(() => {
            setDebouncedSearch(search.trim());
            setPage(1);
        }, 350);
        return () => window.clearTimeout(timeout);
    }, [search]);

    const fetchActivityLogs = useCallback(
        async (signal: AbortSignal) => {
            setLoading(true);
            setError("");

            const query = new URLSearchParams({
                page: String(page),
                limit: String(pagination.pageSize),
            });
            if (debouncedSearch) query.set("search", debouncedSearch);
            if (action !== "all") query.set("action", action);
            if (from) query.set("from", from);
            if (to) query.set("to", to);

            try {
                const data = await adminFetch<{
                    success: boolean;
                    activityLogs: ActivityLog[];
                    pagination: Pagination;
                    message?: string;
                }>(`/admin/activity-logs?${query}`, { signal });

                if (!signal.aborted) {
                    setLogs(data.activityLogs);
                    setPagination(data.pagination);
                }
            } catch (requestError) {
                if (signal.aborted) return;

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
                        : "Unable to load activity logs"
                );
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        },
        [
            action,
            debouncedSearch,
            from,
            onUnauthorized,
            page,
            pagination.pageSize,
            to,
        ]
    );

    useEffect(() => {
        const controller = new AbortController();
        void fetchActivityLogs(controller.signal);
        return () => controller.abort();
    }, [fetchActivityLogs, refreshVersion]);

    const updateAction = (value: string) => {
        if (value === "all" || isActivityAction(value)) {
            setAction(value);
            setPage(1);
        }
    };

    const updateDate = (field: "from" | "to", value: string) => {
        if (field === "from") setFrom(value);
        else setTo(value);
        setPage(1);
    };

    return (
        <section className="activity-logs" aria-labelledby="activity-logs-title">
            <div className="activity-logs-header">
                <div>
                    <h2 id="activity-logs-title">Activity Logs</h2>
                    <p>
                        {pagination.totalRecords.toLocaleString()} activity log
                        {pagination.totalRecords === 1 ? "" : "s"} found
                    </p>
                </div>
                <button
                    className="secondary-button"
                    type="button"
                    disabled={loading}
                    onClick={() => setRefreshVersion((version) => version + 1)}
                >
                    {loading ? "Refreshing..." : "Refresh"}
                </button>
            </div>

            <div className="activity-logs-toolbar">
                <label className="activity-logs-search">
                    <span>Search administrator ID or description</span>
                    <input
                        type="search"
                        value={search}
                        maxLength={100}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Administrator ID or activity"
                    />
                </label>

                <label className="activity-logs-filter">
                    <span>Action</span>
                    <select
                        value={action}
                        onChange={(event) => updateAction(event.target.value)}
                    >
                        <option value="all">All actions</option>
                        {activityActions.map((activityAction) => (
                            <option key={activityAction} value={activityAction}>
                                {actionLabels[activityAction]}
                            </option>
                        ))}
                    </select>
                </label>

                <label className="activity-logs-date">
                    <span>From</span>
                    <input
                        type="date"
                        value={from}
                        max={to || undefined}
                        onChange={(event) => updateDate("from", event.target.value)}
                    />
                </label>

                <label className="activity-logs-date">
                    <span>To</span>
                    <input
                        type="date"
                        value={to}
                        min={from || undefined}
                        onChange={(event) => updateDate("to", event.target.value)}
                    />
                </label>
            </div>

            {error && (
                <div className="activity-logs-error" role="alert">
                    <p>{error}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={() => setRefreshVersion((version) => version + 1)}
                    >
                        Retry
                    </button>
                </div>
            )}

            {loading ? (
                <p className="activity-logs-loading" role="status">
                    Loading activity logs...
                </p>
            ) : error ? null : logs.length === 0 ? (
                <div className="empty-state activity-logs-empty">
                    <h3>No activity logs found</h3>
                    <p>
                        {debouncedSearch || action !== "all" || from || to
                            ? "Try changing the search or filters."
                            : "Recorded administrator actions will appear here."}
                    </p>
                </div>
            ) : (
                <>
                    <div className="activity-logs-table-wrapper">
                        <table className="activity-logs-table">
                            <thead>
                                <tr>
                                    <th scope="col">Administrator</th>
                                    <th scope="col">Action</th>
                                    <th scope="col">Description</th>
                                    <th scope="col">Target</th>
                                    <th scope="col">Date and time</th>
                                </tr>
                            </thead>
                            <tbody>
                                {logs.map((log) => (
                                    <tr key={log.id}>
                                        <td data-label="Administrator">
                                            <code title={log.adminId}>
                                                {log.adminId}
                                            </code>
                                        </td>
                                        <td data-label="Action">
                                            <span
                                                className={`activity-action-badge ${log.action}`}
                                            >
                                                {actionLabels[log.action]}
                                            </span>
                                        </td>
                                        <td data-label="Description">{log.description}</td>
                                        <td data-label="Target">
                                            {log.targetType
                                                ? log.targetId
                                                    ? `${log.targetType} #${log.targetId.slice(-8)}`
                                                    : log.targetType
                                                : "—"}
                                        </td>
                                        <td data-label="Date and time">
                                            {new Date(log.createdAt).toLocaleString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="activity-logs-pagination">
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
        </section>
    );
}

export default ActivityLogs;
