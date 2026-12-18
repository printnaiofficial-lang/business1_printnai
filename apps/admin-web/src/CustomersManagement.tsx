import { useCallback, useEffect, useRef, useState } from "react";
import { AdminApiError, adminFetch } from "./api";

type Customer = {
    _id: string;
    name: string;
    email: string;
    phone?: string;
    isActive?: boolean;
    createdAt?: string;
};

type CustomerStatus = "all" | "active" | "inactive";

type Pagination = {
    totalRecords: number;
    currentPage: number;
    pageSize: number;
    totalPages: number;
};

type CustomersManagementProps = {
    onUnauthorized: () => void;
};

function CustomersManagement({ onUnauthorized }: CustomersManagementProps) {
    const [customers, setCustomers] = useState<Customer[]>([]);
    const [search, setSearch] = useState("");
    const [debouncedSearch, setDebouncedSearch] = useState("");
    const [status, setStatus] = useState<CustomerStatus>("all");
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

    const fetchCustomers = useCallback(async () => {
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
                customers: Customer[];
                pagination: Pagination;
                message?: string;
            }>(`/admin/customers?${query}`, { signal });

            if (!signal.aborted && requestController.current === controller) {
                setCustomers(data.customers);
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
                    : "Unable to load customers"
            );
        } finally {
            if (!signal.aborted && requestController.current === controller) {
                setLoading(false);
                requestController.current = null;
            }
        }
    }, [debouncedSearch, onUnauthorized, page, pagination.pageSize, status]);

    useEffect(() => {
        void fetchCustomers();
        return () => requestController.current?.abort();
    }, [fetchCustomers]);

    const updateSearch = (value: string) => {
        setSearch(value);
    };

    const updateStatus = (value: CustomerStatus) => {
        setStatus(value);
        setPage(1);
    };

    return (
        <section className="customers-management" aria-labelledby="customers-title">
            <div className="customers-header">
                <div>
                    <h2 id="customers-title">Customers</h2>
                    <p>
                        {pagination.totalRecords.toLocaleString()} customer
                        {pagination.totalRecords === 1 ? "" : "s"} found
                    </p>
                </div>
                <button
                    className="secondary-button"
                    type="button"
                    disabled={loading}
                    onClick={() => void fetchCustomers()}
                >
                    {loading ? "Refreshing..." : "Refresh"}
                </button>
            </div>

            <div className="customers-toolbar">
                <label className="customers-search">
                    <span>Search customers</span>
                    <input
                        type="search"
                        value={search}
                        onChange={(event) => updateSearch(event.target.value)}
                        placeholder="Name, email, or phone"
                    />
                </label>

                <label className="customers-status-filter">
                    <span>Account status</span>
                    <select
                        value={status}
                        onChange={(event) => {
                            switch (event.target.value) {
                                case "all":
                                case "active":
                                case "inactive":
                                    updateStatus(event.target.value);
                                    break;
                            }
                        }}
                    >
                        <option value="all">All customers</option>
                        <option value="active">Active</option>
                        <option value="inactive">Inactive</option>
                    </select>
                </label>
            </div>

            {error && (
                <div className="customers-error" role="alert">
                    <p>{error}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={() => void fetchCustomers()}
                    >
                        Retry
                    </button>
                </div>
            )}

            {loading ? (
                <p className="customers-loading" role="status">
                    Loading customers...
                </p>
            ) : error ? null : customers.length === 0 ? (
                <div className="empty-state customers-empty-state">
                    <h3>No customers found</h3>
                    <p>
                        {debouncedSearch
                            ? "Try a different name, email, or phone number."
                            : "Customer accounts will appear here."}
                    </p>
                </div>
            ) : (
                <>
                    <div className="customers-table-wrapper">
                        <table className="customers-table">
                            <thead>
                                <tr>
                                    <th scope="col">Customer</th>
                                    <th scope="col">Email</th>
                                    <th scope="col">Phone</th>
                                    <th scope="col">Registered</th>
                                    <th scope="col">Status</th>
                                    <th scope="col">Customer ID</th>
                                </tr>
                            </thead>
                            <tbody>
                                {customers.map((customer) => (
                                    <tr key={customer._id}>
                                        <td data-label="Customer">{customer.name}</td>
                                        <td data-label="Email">{customer.email}</td>
                                        <td data-label="Phone">
                                            {customer.phone || "Not available"}
                                        </td>
                                        <td data-label="Registered">
                                            {customer.createdAt
                                                ? new Date(customer.createdAt).toLocaleDateString()
                                                : "Not available"}
                                        </td>
                                        <td data-label="Status">
                                            <span
                                                className={`customer-status-badge ${
                                                    customer.isActive === true
                                                        ? "active"
                                                        : customer.isActive === false
                                                            ? "inactive"
                                                            : "unknown"
                                                }`}
                                            >
                                                {customer.isActive === true
                                                    ? "Active"
                                                    : customer.isActive === false
                                                        ? "Inactive"
                                                        : "Unknown"}
                                            </span>
                                        </td>
                                        <td data-label="Customer ID">
                                            <code title={customer._id}>
                                                #{customer._id.slice(-8)}
                                            </code>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    <div className="customers-pagination">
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

export default CustomersManagement;
